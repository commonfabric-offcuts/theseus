from __future__ import annotations

from contextlib import ExitStack
import json
import sqlite3
from threading import Thread
import unittest
from unittest.mock import patch

from aim_next import store as core
from aim_next.people_http import bearer
from aim_next.profile import write_profile
from aim_next.serve import server_for_profile
import test_people_http_352 as people
import test_store


class StartupReads(unittest.TestCase):
    sql = test_store.StoreCase.sql
    request = people.PeopleHTTPCase.request
    stop = people.PeopleHTTPCase.stop
    call = people.PeopleHTTPCase.call
    seed_session = people.PeopleHTTPCase.seed_session

    def setUp(self):
        test_store.StoreCase.setUp(self)
        self.store.register_actor("guest", "human", "Guest")
        self.profile = self.path.parent / "profile.json"
        self.web = self.path.parent / "web"
        self.web.mkdir()
        (self.web / "index.html").write_text('<meta name="aim-next-session" content="__AIM_SESSION_TOKEN__">')

    def launch(self, actor="owner", signed=False):
        write_profile(self.profile, self.path, self.store.instance_id, actor, binding=self.binding)
        options = dict(people_port=people.free_port(), tailnet_origin=people.ORIGIN) if signed else {}
        with patch("aim_next.serve.verify_tailnet_route"), patch("aim_next.server.LiveFeed", side_effect=OSError):
            self.local = server_for_profile(self.profile, 0, self.web, **options)
        self.addCleanup(self.local.server_close)
        self.people = self.local.people_listener
        for server in (self.local, self.people) if signed else (self.local,):
            thread = Thread(target=server.serve_forever, kwargs={"poll_interval": .01}, daemon=True)
            thread.start()
            self.addCleanup(self.stop, server, thread)

    def local_request(self, payload=None, status=200):
        path = "/api/view" if payload is not None else "/api/bootstrap"
        code, _, body = self.request(self.local, path, host=self.local.authority, origin=self.local.origin,
                                     payload=payload, token=False, extra=[("Authorization", "Bearer " + self.local.session_token)])
        self.assertEqual(code, status, body)
        return json.loads(body)

    def test_one_checked_connection_per_read_without_loading_tool_files(self):
        opened = []
        connect, check = core._connect, core.Store._check_instance

        def observe(*args, **kwargs):
            db, runtime = connect(*args, **kwargs)
            opened.append(db)
            return db, runtime

        def closed_after_shutdown():
            if opened:
                with self.assertRaises(sqlite3.ProgrammingError):
                    opened[0].execute("SELECT 1")

        self.addCleanup(closed_after_shutdown)  # Runs after the server cleanups in launch.
        self.launch()
        for revision in ("10", "11"):
            self.sql("INSERT OR REPLACE INTO metadata VALUES ('outcome_list:owner', ?)", (revision,))
            expected = self.store.view("owner", "capabilities", {})
            for payload in (None, {"name": "capabilities", "args": {}}):
                with self.subTest(revision=revision, payload=payload):
                    with ExitStack() as stack:
                        stack.enter_context(patch.object(core, "_connect", observe))
                        read = stack.enter_context(patch.object(core, "_read_connect", wraps=core._read_connect))
                        checked = stack.enter_context(patch.object(core.Store, "_check_instance", autospec=True, side_effect=check))
                        tools = stack.enter_context(patch.object(core, "ToolRecords", wraps=core.ToolRecords))
                        answer = self.local_request(payload)
                    self.assertEqual(answer["outline_version"], revision)
                    if payload:
                        self.assertEqual(answer, expected)
                    else:
                        self.assertTrue(answer["people_admin"])
                        for key in ("limits", "authority", "attention", "actor_kind", "dossier_rail_view", "read_formats", "steady_dossier_order", "prose", "dossier_settings"):
                            self.assertEqual(answer[key], expected[key])
                    self.assertEqual(len(opened), 1)
                    read.assert_called_once()
                    checked.assert_called_once()
                    self.assertIs(checked.call_args.args[1], opened[0])
                    self.assertIsNone(opened[0].owner)
                    self.assertFalse(opened[0].in_transaction)
                    tools.assert_not_called()

    def test_agent_and_invalid_arguments_still_use_core_rules(self):
        self.launch("agent-a")
        self.assertEqual(self.local_request({"name": "capabilities", "args": {}}), self.store.view("agent-a", "capabilities", {}))
        answer = self.local_request()
        self.assertEqual(answer["actor_kind"], "agent")
        for key in ("people_admin", "operator_delegation", "dossier_rail_view", "prose", "steady_dossier_order", "dossier_settings"):
            self.assertNotIn(key, answer)
        invalid = self.local_request({"name": "capabilities", "args": {"actor": "owner"}})
        self.assertEqual(invalid["error"]["code"], "INVALID_ARGUMENT")
        self.sql("UPDATE actors SET enabled=0 WHERE id='agent-a'")
        self.assertEqual(self.local_request({"name": "capabilities", "args": {}})["error"]["code"], "INVALID_ACTOR")
        self.assertEqual(self.local_request(status=503)["error"]["code"], "CAPABILITIES_UNAVAILABLE")

    def test_opening_failures_stay_distinct_from_view_refusals(self):
        self.launch()
        self.assertEqual(self.local_request()["actor"], "owner")
        self.sql("UPDATE metadata SET value='stale' WHERE key='authority_epoch'")
        for payload in (None, {"name": "capabilities", "args": {}}):
            error = self.local_request(payload, status=409)["error"]
            self.assertEqual(error["code"], "AUTHORITY_CHANGED")
            self.assertFalse(error["retryable"])

    def test_session_is_checked_again_in_the_view_snapshot(self):
        self.launch(signed=True)
        cookie = self.seed_session("guest", 21)
        session = dict(cookie=cookie, authorization=bearer(self.people.people_bearer_key, cookie.partition(".")[0]))
        code, _, body = self.call("/api/bootstrap", **session)
        self.assertEqual(code, 200, body)
        self.assertEqual(json.loads(body)["actor"], "guest")
        self.assertNotIn("people_admin", json.loads(body))
        authenticate = core.Store.read_person_session

        def end_session(store, *args, **kwargs):
            facts = authenticate(store, *args, **kwargs)
            self.sql("UPDATE person_sessions SET ended_ms=last_used_ms,end_reason='signed out' WHERE id=?", (facts["session_id"],))
            return facts

        with patch.object(core.Store, "read_person_session", end_session):
            code, _, body = self.call("/api/bootstrap", **session)
        self.assertEqual(code, 401, body)
        self.assertEqual(json.loads(body)["error"]["code"], "PERSON_SESSION_REQUIRED")
