from __future__ import annotations

from contextlib import closing
import http.client
import json
import sqlite3
import threading
from unittest.mock import patch

from aim_next import store
from aim_next.server import create_server
from reader_fixture import ReaderCase


class SendPlacement(ReaderCase):
    def setUp(self):
        super().setUp()
        self.server = create_server(lambda: self.store, "test-instance", "owner", self.path.parent, token="fixture")
        thread = threading.Thread(target=self.server.serve_forever, args=(0.01,), daemon=True)
        thread.start()
        self.addCleanup(thread.join, 2)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def request(self, envelope, placement="1"):
        headers = {"Authorization": "Bearer fixture", "Origin": self.server.origin, "Content-Type": "application/json"}
        if placement is not None:
            headers["X-AIM-Send-Placement"] = placement
        with closing(http.client.HTTPConnection(*self.server.server_address, timeout=4)) as connection:
            connection.request("POST", "/api/command", json.dumps(envelope), headers)
            response = connection.getresponse()
            self.assertEqual(response.status, 200)
            return json.load(response)

    def prepared(self, key="sent"):
        self.committed(self.save_draft(key, self.opening, "t1", "Synthetic reply"))
        self.committed(self.prepare(key, "t1", submission=key, send_op=key + "-send"))
        return self.envelope("message.send", {"topic_id": "t1"}, {"submission_id": key}, op=key + "-send")

    def assert_bare_receipt(self, placement):
        send = self.prepared()
        with patch.object(self.store, "_view_topic_messages") as render:
            first = self.request(send, placement=placement)
            self.committed(first)
            render.assert_not_called()
        self.assertNotIn("placed", first)
        self.assertEqual(self.request(send), first)
        self.assertEqual(self.store.view("owner", "operation", {"operation_id": "sent-send"}), first)

    def test_legacy_client_only_receives_the_durable_receipt(self):
        self.assert_bare_receipt(None)

    def test_unknown_placement_version_does_not_opt_in(self):
        self.assert_bare_receipt("2")

    def test_one_canonical_item_after_commit_no_wait_no_receipt_change(self):
        send = self.prepared()
        seen = []
        real_view = self.store._view_topic_messages

        def observe(db, actor, args, **options):
            # A different connection can write and read the durable receipt
            # before the page is rendered. Do not rely on wall-clock timing.
            with closing(sqlite3.connect(self.path, timeout=0)) as writer:
                writer.execute("BEGIN IMMEDIATE")
                saved, = writer.execute("SELECT outcome FROM operations WHERE id='sent-send'").fetchone()
                seen.append((db.execute("PRAGMA busy_timeout").fetchone()[0], actor, args, json.loads(saved)))
            return real_view(db, actor, args, **options)

        with patch.object(self.store, "_view_topic_messages", observe):
            first = self.request(send)
            replay = self.request(send)
        result = self.committed(first)
        page = first.pop("placed")
        args = dict(topic_id="t1", direction="before", audience="all", cursor=result["seq"] + 1, limit=1)
        self.assertEqual(seen, [(0, "owner", args, first)])
        self.assertEqual(replay, first)
        self.assertEqual(self.store.view("owner", "operation", {"operation_id": "sent-send"}), first)
        self.assertEqual(page.pop("previous")["id"], self.opening["id"])
        self.assertEqual(page, self.store.view("owner", "topic_messages", args))
        self.assertEqual([item["id"] for item in page["items"]], [result["message_id"]])

    def test_lookahead_skips_private_messages_between_others(self):
        self.participation("other-reader", True)
        hidden = self.committed(self.command("message.post", {
            "body": "Hidden message", "whisper": True, "addressees": ["agent-a"]
        }, target={"topic_id": "t1"}, actor="other-reader"))
        answer = self.request(self.prepared())
        self.assertEqual(answer["placed"]["previous"]["id"], self.opening["id"])
        self.assertLess(answer["placed"]["previous"]["seq"], hidden["seq"])
        self.assertNotIn(hidden["message_id"], json.dumps(answer))
        self.assertNotIn("Hidden message", json.dumps(answer))

    def test_busy_read_cannot_undo_the_commit(self):
        send = self.prepared()
        view, results = self.store._view, []

        def locked(*args, **kwargs):
            with closing(sqlite3.connect(self.path, timeout=0)) as blocker:
                blocker.execute("PRAGMA locking_mode=EXCLUSIVE")
                blocker.execute("BEGIN EXCLUSIVE")
                answer = view(*args, **kwargs)
                results.append(answer["error"]["code"])
                return answer

        with patch.object(self.store, "_view", locked):
            receipt = self.request(send)
        self.committed(receipt)
        self.assertEqual(results, ["DATABASE_BUSY"])
        self.assertNotIn("placed", receipt)
        self.assertEqual(self.request(send), receipt)

    def test_placement_unavailable_without_any_retry_or_write_promotion(self):
        send = self.prepared()
        with patch.object(store.removal, "first_exposures", return_value=["private"]) as exposures, \
                patch.object(store, "_write_wait") as promote:
            receipt = self.request(send)
        self.committed(receipt)
        exposures.assert_called_once()
        promote.assert_not_called()
        self.assertNotIn("placed", receipt)
        self.assertEqual(self.request(send), receipt)

    def test_render_failure_keeps_only_the_receipt(self):
        send = self.prepared()
        with patch.object(self.store, "_view_topic_messages", side_effect=RuntimeError("unavailable")) as render:
            receipt = self.request(send)
        self.committed(receipt)
        render.assert_called_once()
        self.assertNotIn("placed", receipt)
        self.assertEqual(self.request(send), receipt)

    def test_session_revoked_after_commit_cannot_receive_a_projection(self):
        send = self.prepared()
        scoped = self.store._scope_person_session("synthetic-token", "owner")
        self.server.store_factory = lambda: scoped
        with patch.object(store, "require_person_session",
                          side_effect=[{"person_id": "owner"}, store.session_refusal()]) as check, \
                patch.object(scoped, "_view_topic_messages") as render:
            receipt = self.request(send)
        self.committed(receipt)
        self.assertEqual(check.call_count, 2)
        render.assert_not_called()
        self.assertEqual(receipt, self.store.view("owner", "operation", {"operation_id": "sent-send"}))

    def test_rejected_and_direct_sends_do_not_run_a_placement_read(self):
        send = self.prepared()
        with patch.object(self.store, "_view_topic_messages") as render:
            rejected = self.request(dict(send, operation_id="wrong-send"))
            self.assertEqual(rejected["status"], "rejected")
            receipt = self.store.command("owner", send)
            self.committed(receipt)
            self.assertNotIn("placed", receipt)
            render.assert_not_called()
