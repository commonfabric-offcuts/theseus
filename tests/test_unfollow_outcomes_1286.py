from __future__ import annotations

import json
import sqlite3
import unittest

import test_http_store as http
import test_store as fixtures
from aim_next.store import SCHEMA_VERSION


class UnfollowOutcomesCase(unittest.TestCase):
    command = fixtures.StoreCase.command
    sql = fixtures.StoreCase.sql

    def setUp(self):
        fixtures.StoreCase.setUp(self)
        self.sql("INSERT INTO actors(id,kind,name) VALUES ('reader','human','Second reader')")
        for workspace, team in (("w1", ["reader", "agent-a"]), ("w2", ["reader"]), ("private", [])):
            self.committed(self.command("workspace.create", {"id": workspace, "title": workspace, "team": team}))

    def committed(self, receipt):
        self.assertEqual(receipt.get("status"), "committed", receipt)
        return receipt["result"]

    def read(self, actor="owner"):
        return self.store.view(actor, "unfollowed_outcomes", {})

    def write(self, unfollowed, revision=0, workspace="w1", actor="owner", op=None):
        return self.command("outcome.unfollow_set", {"unfollowed": unfollowed}, {"workspace_id": workspace},
                            {"unfollow_revision": revision}, actor=actor, op=op)

    def changes(self, actor, **args):
        return self.store.view(actor, "changes", dict(args, scope={"kind": "actor", "id": actor}))

    def test_default_round_trip_metadata_and_dim_are_independent(self):
        schema = self.sql("SELECT type,name,sql FROM sqlite_schema ORDER BY type,name")
        settings = "SELECT value FROM metadata WHERE key='unfollowed_outcomes:owner'"
        self.assertEqual(self.read(), {"stand_ins": {}, "last_stand_in": None, "instance_id": "test-instance", "outcomes": [], "unfollow_revision": 0})
        self.assertEqual(self.committed(self.write(False)),
                         {"workspace_id": "w1", "unfollowed": False, "unfollow_revision": 0, "changed": False})
        self.assertEqual(self.sql(settings), [])
        dim = self.store.view("owner", "rail_dimming", {"version": 2})["value"]
        dim["sets"][0]["outcomes"] = [["w1", True]]
        self.committed(self.command("rail.dimming_set", {"value": dim}, expected={"dim_revision": 0}))
        self.assertEqual(self.committed(self.write(True, workspace="w2")),
                         {"workspace_id": "w2", "unfollowed": True, "unfollow_revision": 1, "changed": True})
        self.committed(self.write(True, 1))
        self.assertEqual(self.read()["outcomes"], ["w1", "w2"])
        self.assertEqual([json.loads(row[0]) for row in self.sql(settings)],
                         [{"outcomes": ["w1", "w2"], "revision": 2}])
        self.assertEqual(self.committed(self.write(False, 2)),
                         {"workspace_id": "w1", "unfollowed": False, "unfollow_revision": 3, "changed": True})
        self.assertEqual(self.read()["outcomes"], ["w2"])
        self.committed(self.write(False, 3, "w2"))
        self.assertEqual(self.read(), {"stand_ins": {}, "last_stand_in": None, "instance_id": "test-instance", "outcomes": [], "unfollow_revision": 4})
        self.assertEqual(self.store.view("owner", "rail_dimming", {"version": 2}),
                         {"instance_id": "test-instance", "value": dim, "dim_revision": 1})
        self.assertEqual(self.sql("SELECT value FROM metadata WHERE key='schema_version'"), [(SCHEMA_VERSION,)])
        self.assertEqual(self.sql("SELECT type,name,sql FROM sqlite_schema ORDER BY type,name"), schema)

    def test_stale_noop_replay_and_private_change_stream(self):
        cursors = {actor: self.changes(actor)["checkpoint"] for actor in ("owner", "reader", "agent-a")}
        first = self.write(True, op="first")
        self.committed(first)
        self.assertEqual(first["affected"], [{"kind": "unfollowed_outcomes", "id": "owner", "version": 1}])
        noop = self.write(True, 1)
        self.assertEqual(self.committed(noop), dict(first["result"], changed=False))
        self.assertEqual(noop["affected"], [])
        for workspace in ("w1", "w2"):
            error = self.write(True, 0, workspace)["error"]
            self.assertEqual(error["code"], "REVISION_CONFLICT")
            self.assertEqual(error["current_versions"], {"unfollow_revision": 1})
        for actor in ("reader", "agent-a"):
            self.assertEqual(self.read(actor), {"stand_ins": {}, "last_stand_in": None, "instance_id": "test-instance", "outcomes": [], "unfollow_revision": 0})
        self.committed(self.write(False, 1))
        self.assertEqual(self.write(True, op="first"), first)
        self.assertEqual(self.read(), {"stand_ins": {}, "last_stand_in": None, "instance_id": "test-instance", "outcomes": [], "unfollow_revision": 2})
        self.assertEqual(self.sql("SELECT scope_kind,scope_id,resource_id,version FROM changes "
                                  "WHERE resource_kind='unfollowed_outcomes' ORDER BY seq"),
                         [("actor", "owner", "owner", 1), ("actor", "owner", "owner", 2)])
        for actor, cursor in cursors.items():
            keys = self.changes(actor, cursor=cursor)["items"]
            self.assertEqual([(row["resource_kind"], row["resource_id"], row["version"]) for row in keys],
                             [("unfollowed_outcomes", "owner", n) for n in (1, 2)] if actor == "owner" else [])

    def test_only_readable_ids_in_view_and_internal_helper(self):
        for workspace in ("private", "unknown"):
            self.assertEqual(self.write(True, workspace=workspace, actor="reader")["error"]["code"], "FORBIDDEN")
        self.committed(self.write(True, actor="reader"))
        self.committed(self.write(True, 1, "w2", actor="reader"))
        self.assertEqual(self.read("reader")["outcomes"], ["w1", "w2"])
        removed = self.committed(self.command("workspace.member_set", {"actor_id": "reader", "present": False},
                                              {"workspace_id": "w1"}, {"workspace_revision": 1}))
        self.assertEqual(self.read("reader"), {"stand_ins": {}, "last_stand_in": None, "instance_id": "test-instance", "outcomes": ["w2"], "unfollow_revision": 2})
        from aim_next.unfollow import unfollowed_outcomes
        with sqlite3.connect(self.path) as db:
            self.assertEqual(unfollowed_outcomes(db, "reader"), {"w2"})
            self.assertEqual(unfollowed_outcomes(db, "owner"), set())
        self.assertEqual(self.write(True, 2, actor="reader")["error"]["code"], "FORBIDDEN")
        self.committed(self.write(False, 2, "w2", actor="reader"))
        self.assertEqual(self.read("reader")["outcomes"], [])
        self.committed(self.command("workspace.member_set", {"actor_id": "reader", "present": True},
                                    {"workspace_id": "w1"}, {"workspace_revision": removed["version"]}))
        self.assertEqual(self.read("reader"), {"stand_ins": {}, "last_stand_in": None, "instance_id": "test-instance", "outcomes": ["w1"], "unfollow_revision": 3})
        self.assertEqual(self.read()["unfollow_revision"], 0)

    def test_strict_shapes_and_no_other_reader_override(self):
        target, args, fence = {"workspace_id": "w1"}, {"unfollowed": True}, {"unfollow_revision": 0}
        for bad_target, bad_args, bad_fence in [
            ({}, args, fence), ({"workspace_id": 1}, args, fence), (dict(target, actor="reader"), args, fence),
            (target, {}, fence), (target, {"unfollowed": 1}, fence), (target, dict(args, actor="reader"), fence),
            (target, args, {}), (target, args, {"unfollow_revision": False}), (target, args, {"unfollow_revision": -1}),
        ]:
            with self.subTest(target=bad_target, args=bad_args, expected=bad_fence):
                result = self.command("outcome.unfollow_set", bad_args, bad_target, bad_fence)
                self.assertEqual(result["error"]["code"], "INVALID_ARGUMENT")
        self.assertEqual(self.store.view("reader", "unfollowed_outcomes", {"actor": "owner"})["error"]["code"],
                         "INVALID_ARGUMENT")
        self.assertEqual(self.read()["unfollow_revision"], 0)


class UnfollowHTTPCase(unittest.TestCase):
    setUp = http.SharedStoreHTTPTests.setUp
    tearDown = http.SharedStoreHTTPTests.tearDown
    request = http.SharedStoreHTTPTests.request
    workspace_command = http.SharedStoreHTTPTests.workspace_command

    def test_web_round_trip(self):
        self.request("/api/command", self.workspace_command())
        view = {"name": "unfollowed_outcomes", "args": {}}
        for revision, enabled in enumerate((True, False)):
            current = self.request("/api/view", view)
            self.assertEqual(current["unfollow_revision"], revision)
            receipt = self.request("/api/command", {
                "v": 1, "instance_id": "isolated-test", "operation_id": "toggle-%s" % revision,
                "kind": "outcome.unfollow_set", "target": {"workspace_id": "w-test"},
                "expected": {"authority": self.command_pin, "unfollow_revision": revision},
                "args": {"unfollowed": enabled}})
            self.assertTrue(receipt["result"]["changed"])
            self.assertEqual(self.request("/api/view", view), {
                "stand_ins": {}, "last_stand_in": None, "instance_id": "isolated-test", "outcomes": ["w-test"] if enabled else [], "unfollow_revision": revision + 1})
