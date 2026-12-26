from __future__ import annotations

import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import threading
from unittest.mock import patch

from aim_next import Store
from aim_next.live_attention import LiveAttention
from aim_next.server import create_server
from aim_next.store import _connect
import test_agent_cli
import test_blocking_asks
import test_http_live
import test_message_removal_151


class CommitAttentionCase(test_agent_cli.AgentCLIBase):
    open = test_http_live.LiveStreamTests.open
    line = test_http_live.LiveStreamTests.line
    stop = test_http_live.LiveStreamTests.stop
    remove = test_message_removal_151.RemovalCase.remove

    def socket(self):
        self.connections = []
        root = self.path.parent
        self.server = create_server(lambda: Store(self.path, "test-instance", expected_binding=self.binding),
                                    "test-instance", "owner", root, token="live-session",
                                    live=(self.path, (root / "control" / "authority.json",)))
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self.stop)
        client = self.open()
        self.addCleanup(client.connection.close)
        return client

    def snapshot(self, reader):
        db, _ = _connect(self.path)
        try:
            db.execute("PRAGMA query_only=ON")
            db.execute("BEGIN")
            value = reader.read(db)
        finally:
            db.close()
        view = self.store.view(reader.actor, "attention", {})
        for field in ("unread", "addressed", "waiting_on_me"):
            self.assertEqual(value[field], view[field])
        self.assertEqual(value["waiting_outcomes"], view["waiting_outcomes"]["count"])
        self.assertEqual(value["after"], self.store.view(reader.actor, "capabilities", {})["attention"]["after"])
        return value

    def test_external_cli_keeps_release_and_current_reader_fields_on_the_same_commit(self):
        client = self.socket()
        before = self.line(client)
        self.assertIsNone(before["health"]["release"])
        self.assertEqual(before["attention"]["after"], 0)
        for i, state in enumerate(({"phase": "starting"}, {"phase": "failed", "failed_ms": 12},
                                   {"phase": "starting", "started_ms": 15},
                                   {"phase": "live", "started_ms": 15, "live_ms": 20})):
            # A notifier supplies the public observation. An ordinary external
            # CLI writer must preserve it and never echo unrecognized detail.
            notice = {"number": 14, "commit": "a"*40, "started_ms": 10, **state}
            with sqlite3.connect(self.path) as db:
                db.execute("UPDATE metadata SET value=json_set(value,'$.release',json(?)) WHERE key='health_light'",
                           (json.dumps(dict(notice, private_text="not public")),))
            result = subprocess.run([sys.executable, "-I", str(Path(__file__).resolve().parents[1] / "bin/aim-next"),
                                     "--profile", str(self.profiles["agent-a"]), "--json", "post", "t1",
                                     "--tells", "owner", "--divergence-reason", "A new fixture topic.",
                                     "Direct update %s." % i], capture_output=True, text=True, timeout=20)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            frame = self.line(client)
            light = self.store.view("owner", "health_light", {})
            self.assertEqual(frame["health"], {"seq": frame["seq"], "red": light["red"], "release": notice})
            self.assertEqual(light["release"], notice)
            self.assertEqual(frame["seq"], light["commit_seq"])
            self.assertEqual(frame["attention"], self.snapshot(LiveAttention("owner")))
            self.assertGreater(frame["attention"]["after"], before["attention"]["after"])
            self.assertNotIn("Direct update", json.dumps(frame))
            self.assertLess(len(json.dumps(frame)), 1024)
            before = frame

    def test_coalesced_replacement_of_a_delivery_and_of_a_waiting_card(self):
        reader = LiveAttention("owner")
        def post(body):
            self.committed(self.command("message.post", {"body": body, "addressees": ["owner"], "intent": "tell"},
                                        {"topic_id": "t1"}, actor="agent-a"))

        def update(topic, **fields):
            version = self.store.view("owner", "topic", {"topic_id": topic})["topic"]["version"]
            self.committed(self.command("topic.update", fields, {"topic_id": topic}, {"topic_revision": version}))

        post("First")
        before = self.snapshot(reader)
        self.committed(self.command("topic.read_through", {"seq": 999}, {"topic_id": "t1"}))
        post("Second")
        after = self.snapshot(reader)
        self.assertEqual(before["addressed"], 1)
        self.assertEqual(dict(before, after=after["after"], addressed_marker=after["addressed_marker"]), after)
        self.assertGreater(after["after"], before["after"])
        self.committed(self.command("opening.save", {"workspace_id": "w1", "topic_id": "t2", "title": "Two",
                                    "participants": [], "body": "Another card", "attachments": []},
                                    {"opening_id": "o2"}, {"opening_revision": 0}))
        self.committed(self.command("opening.publish", {}, {"opening_id": "o2"}, {"opening_revision": 1}))
        update("t1", state="waiting", waiting_on=["owner"])
        first = self.snapshot(reader)
        update("t1", state="active")
        update("t2", state="waiting", waiting_on=["owner"])
        second = self.snapshot(reader)
        self.assertEqual(second["waiting_on_me"], 1)
        self.assertEqual(dict(first, waiting_marker=second["waiting_marker"]), second)
        self.assertNotEqual(first["waiting_marker"], second["waiting_marker"])
        update("t2", archived=True)
        self.assertEqual(self.snapshot(reader)["waiting_on_me"], 0)
        update("t2", archived=False)
        self.assertEqual(self.snapshot(reader)["waiting_on_me"], 1)

    def test_sent_rename_edit_and_access_change_without_new_delivery(self):
        actor = "other-reader"
        self.participation(actor, True)
        message = self.committed(self.command("message.post", {"body": "Meet at 5", "addressees": [actor],
                                                                "intent": "tell"}, {"topic_id": "t1"}))["message_id"]
        reader = LiveAttention(actor)

        def check(title, body, readable, previous=None):
            hint = self.snapshot(reader)
            [card] = self.store.view(actor, "attention", {})["latest_addressed"]
            self.assertEqual((card["topic"]["title"], card["message"]["body"], card["topic_readable"]),
                             (title, body, readable))
            if previous:
                self.assertNotEqual(hint["addressed_marker"], previous["addressed_marker"])
                self.assertEqual(hint, dict(previous, addressed_marker=hint["addressed_marker"]))
            return hint

        first = check("Topic", "Meet at 5", True)
        version = self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]["version"]
        self.committed(self.command("topic.update", {"title": "Renamed"}, {"topic_id": "t1"},
                                    {"topic_revision": version}))
        renamed = check("Renamed", "Meet at 5", True, first)
        self.committed(self.command("message.edit", {"body": "Meet at 6"}, {"message_id": message},
                                    {"message_revision": 1}))
        edited = check("Renamed", "Meet at 6", True, renamed)
        self.participation(actor, False)
        lost = check("Renamed", "Meet at 6", False, edited)
        self.participation(actor, True)
        check("Renamed", "Meet at 6", True, lost)

    def test_only_the_mark_owner_sees_the_topic_key_including_an_automatic_clear(self):
        message = self.opening["id"]
        def marks(actor, cursor=None):
            return self.store.view(actor, "changes", {"scope": {"kind": "actor", "id": actor},
                                                       **({"cursor": cursor} if cursor else {})})
        actors = ("owner", "agent-a")
        cursors = [marks(actor)["checkpoint"] for actor in actors]
        self.committed(self.command("message.mark", {"marked": True}, {"message_id": message},
                                    {"mark_revision": 0}, actor="agent-a"))
        self.committed(self.remove(message, mode="retract"))
        for actor, cursor in zip(actors, cursors):
            keys = [(key["topic_id"], key["resource_id"], key["version"]) for key in marks(actor, cursor)["items"]
                    if key["resource_kind"] == "mark"]
            self.assertEqual(keys, [] if actor == "owner" else [("t1", message, 1), ("t1", message, 2)])

    def test_lost_topic_does_not_disclose_a_mark_destination_or_count_it(self):
        self.participation("other-reader", True)
        reader = LiveAttention("other-reader")
        scope = {"kind": "actor", "id": reader.actor}
        cursor = self.store.view(reader.actor, "changes", {"scope": scope})["checkpoint"]
        message = self.opening["id"]
        self.committed(self.command("message.mark", {"marked": True}, {"message_id": message},
                                    {"mark_revision": 0}, actor=reader.actor))
        self.assertEqual(self.snapshot(reader)["unread"], 1)
        self.participation(reader.actor, False)
        self.assertEqual(self.snapshot(reader)["unread"], 0)
        changes = self.store.view(reader.actor, "changes", {"scope": scope, "cursor": cursor})
        self.assertEqual([key["topic_id"] for key in changes["items"] if key["resource_kind"] == "mark"], [None])
        self.participation(reader.actor, True)
        self.assertEqual(self.snapshot(reader)["unread"], 1)

    def test_unrelated_commits_reuse_counts_without_reading_the_full_projection(self):
        reader = LiveAttention("owner")
        original = self.snapshot(reader)
        with patch.object(reader, "_attention_counts", side_effect=AssertionError("recounted")):
            self.committed(self.command("message.star", {"starred": True}, {"message_id": self.opening["id"]},
                                        {"star_revision": 0}, actor="agent-a"))
            self.assertEqual(self.snapshot(reader), original)


class BlockingMarkerCase(test_blocking_asks.BlockingCase):
    create_topic = test_blocking_asks.test_pipeline_stages.StagesCase.create_topic
    snapshot = CommitAttentionCase.snapshot

    def test_older_blocking_ask_changes_beneath_a_newer_open_wait(self):
        piece = self.committed(self.start())["piece_id"]
        self.one_second_apart()
        def ask(body, **args):
            return self.asked(body, ask_wait={"root_id": None, "cover_revision": 0, "questions": [{
                "actor_id": "owner", "text": body, "options": ["Proceed", "Hold"],
                "default": "Hold", "reason": None}]}, **args)
        held = ask("Can we ship?", blocks={"kind": "piece", "ref": piece})
        ask("Can we use blue?")
        self.committed(self.command("topic.read_through", {"seq": 999}, {"topic_id": "t1"}))
        reader = LiveAttention("owner")
        first = self.snapshot(reader)
        self.assertEqual([item[0] for item in self.blocking()], [held])
        self.thumb(held)
        self.assertEqual(self.blocking(), [])
        second = self.snapshot(reader)
        self.assertEqual(second["waiting_on_me"], 1)
        self.assertEqual(second, dict(first, waiting_marker=second["waiting_marker"]))
        self.assertNotEqual(first["waiting_marker"], second["waiting_marker"])
