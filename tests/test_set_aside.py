from __future__ import annotations

import sqlite3
import unittest

from aim_next import Store
from reader_fixture import ReaderCase

TOPIC = {"kind": "topic", "id": "t1"}


class SetAside(ReaderCase):
    """Upgrading from Set aside to automatic recovery (item 1402)."""

    def reply(self, index, sent=False):
        state = self.store.view("owner", "editor_state", {"source_ref": TOPIC, "topic_id": "t1"})
        draft = state["draft"]
        draft_id, revision, generation = (draft["id"], draft["revision"], draft["generation"]) if draft else ("td", 0, "gA")
        self.committed(self.save_draft(draft_id, TOPIC, "t1", "Message %d" % index, revision=revision, generation=generation))
        self.committed(self.prepare(draft_id, "t1", revision=revision + 1, submission="sub-%02d" % index, send_op="send-%02d" % index))
        if sent:
            self.committed(self.command("message.send", {"submission_id": "sub-%02d" % index}, target={"topic_id": "t1"}, op="send-%02d" % index))
        return "sub-%02d" % index

    def resolve(self, index=0, actor="owner", topic="t1", **changes):
        args = {"submission_id": "sub-%02d" % index, "send_operation_id": "send-%02d" % index}
        return self.command("submission.resolve", dict(args, **changes), target={"topic_id": topic}, actor=actor)

    def test_old_set_aside_and_undo_are_retired_without_writing_history(self):
        first = self.reply(0)
        for choice in (True, False):
            self.rejected(self.command("submission.set_aside", {"submission_id": first, "aside": choice},
                                       op="aside:%s:%s" % (first, choice)), "DRAFT_HISTORY_RETIRED")
        for view in ("editor_state", "submissions"):
            answer = self.store.view("owner", view, {"source_ref": TOPIC, "topic_id": "t1", "limit": 20, "unsent": True})
            page = answer["submissions"] if view == "editor_state" else answer
            self.assertNotIn("aside", page)
            self.assertEqual([item["id"] for item in page["items"]], [first])

    def test_existing_hold_still_prevents_publication_by_an_old_tab(self):
        first = self.reply(0)
        with sqlite3.connect(str(self.path)) as db:
            db.execute("INSERT INTO operations(actor_id,id,fingerprint,kind,outcome) VALUES(?,?,?,?,?)",
                       ("owner", "aside:sub-00:old", "old", "submission.set_aside",
                        '{"status":"committed","result":{"submission_id":"sub-00","aside":true}}'))
        unsent = self.store.view("owner", "submissions", {"source_ref": TOPIC, "topic_id": "t1", "unsent": True})
        self.assertEqual(unsent["items"], [])
        self.assertNotIn("aside", unsent)
        send = self.envelope("message.send", {"topic_id": "t1"}, {"submission_id": first}, op="send-00")
        self.rejected(self.store.command("owner", send), "REPLY_SET_ASIDE")

    def test_only_the_exact_own_reservation_may_be_resolved(self):
        first = self.reply(0)
        self.reply(1)
        self.rejected(self.resolve(actor="other-reader"), "FORBIDDEN")
        self.rejected(self.resolve(topic="t2"), "OPERATION_PAYLOAD_MISMATCH")
        self.rejected(self.resolve(send_operation_id="send-01"), "OPERATION_PAYLOAD_MISMATCH")
        self.rejected(self.resolve(extra=True), "INVALID_ARGUMENT")
        self.assertEqual(self.store.view("owner", "operation", {"operation_id": "send-00"})["status"], "unknown")
        self.committed(self.resolve(1))
        self.committed(self.command("message.send", {"submission_id": first}, target={"topic_id": "t1"}, op="send-00"))

    def test_commit_between_lookup_and_resolution_wins_even_on_a_second_client(self):
        first = self.reply(0)
        original = self.envelope("message.send", {"topic_id": "t1"}, {"submission_id": first}, op="send-00")
        self.assertEqual(self.store.view("owner", "operation", {"operation_id": "send-00"})["status"], "unknown")
        other = Store(self.path, "test-instance", expected_binding=self.binding)
        committed = other.command("owner", original)
        self.committed(committed)
        for _ in range(2):
            self.committed(self.resolve())
            self.assertEqual(self.store.view("owner", "operation", {"operation_id": "send-00"}), committed)
            self.assertEqual(other.command("owner", original), committed)
        self.assertEqual(self.sql("SELECT count(*) FROM messages WHERE operation_id='send-00'"), [(1,)])

    def test_resolution_is_idempotent_and_preserves_the_original_snapshot_and_schema(self):
        first = self.reply(0)
        words = self.store.view("owner", "submission", {"submission_id": first})
        schema = self.sql("SELECT sql FROM sqlite_master ORDER BY name")
        self.committed(self.resolve())
        self.committed(self.resolve())
        after = self.store.view("owner", "submission", {"submission_id": first})
        self.assertIsNotNone(after["send_receipt"])
        self.rejected(after["send_receipt"], "SEND_NOT_RECEIVED")
        late = self.command("message.send", {"submission_id": first}, target={"topic_id": "t1"}, op="send-00")
        self.assertEqual(late, after["send_receipt"])
        self.assertEqual(self.sql("SELECT count(*) FROM messages WHERE operation_id='send-00'"), [(0,)])
        self.assertEqual(after, dict(words, send_receipt=after["send_receipt"]))
        self.assertEqual(schema, self.sql("SELECT sql FROM sqlite_master ORDER BY name"))
        self.rejected(self.command("message.send", {"submission_id": first}, target={"topic_id": "t1"},
                                   op="another-id"), "OPERATION_PAYLOAD_MISMATCH")


if __name__ == "__main__":
    unittest.main()
