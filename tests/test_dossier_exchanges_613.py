from __future__ import annotations

import json
import sqlite3
import time

from aim_next.migrations import MigrationError, migrate
from reader_fixture import ReaderCase
from tests.historical_fixture import post_fields


class ExchangeCase(ReaderCase):
    def reply(self, parent, body="Check complete.", actor="agent-a", topic="t1", **args):
        fields = post_fields(self, actor, dict(body=body, reply_to=parent, **args))
        return self.command("message.post", fields, target={"topic_id": topic}, actor=actor)

    def test_label_is_a_shared_act_in_the_same_post(self):
        root = self.opening["id"]
        message = self.committed(self.reply(root, exchange="  Google  sign-ins  "))["message_id"]
        self.assertEqual(self.sql("SELECT owner,revision,value FROM message_acts WHERE kind='exchange' AND message_id=?",
                                  (message,)), [("", 1, '{"label":"Google  sign-ins"}')])
        page = self.store.view("owner", "topic_messages", {"topic_id": "t1"})
        item = next(item for item in page["items"] if item["id"] == message)
        self.assertEqual(item["exchange"], "Google  sign-ins")
        self.assertEqual(item["acts"]["exchange_revision"], 1)

    def test_only_agent_public_replies_can_label_one_line(self):
        root = self.opening["id"]
        before = self.public_state()
        for label in (None, "", "  ", "g" * 41, "one\ntwo", "one\u2028two", 1):
            with self.subTest(label=label):
                self.rejected(self.reply(root, exchange=label), "INVALID_ARGUMENT")
        self.rejected(self.reply(root, actor="owner", exchange="Google"), "INVALID_ARGUMENT")
        self.rejected(self.reply(root, continues=root), "INVALID_ARGUMENT")
        self.rejected(self.reply(root, exchange="Google", continues=root), "INVALID_CONTINUATION")
        self.assertEqual(self.public_state(), before)
        self.assertEqual(self.sql("SELECT id FROM message_acts WHERE kind='exchange'"), [])
        self.committed(self.reply(root, exchange="🐠" * 40))

    def test_migration_rehearsal_preserves_rows_and_sequence_and_fences_rollback(self):
        root = self.opening["id"]
        self.assertEqual(migrate(self.path, "test-instance", self.binding, "90")["schema_version"], "90")
        acts = 21667
        with sqlite3.connect(self.path) as db:
            db.executemany(
                "INSERT INTO message_acts(kind,message_id,topic_id,seq,owner,actor_id,value,at_ms,revision) "
                "SELECT 'star',id,topic_id,seq,'owner','owner',?,0,? FROM messages WHERE id=?",
                ((json.dumps({"starred": bool(index % 2)}), index, root) for index in range(1, acts + 1)),
            )
            # A reserved cursor may be above every remaining physical act.
            db.execute("UPDATE sqlite_sequence SET seq=seq+100 WHERE name='message_acts'")
        before = self.sql("SELECT * FROM message_acts ORDER BY id")
        seq = self.sql("SELECT seq FROM sqlite_sequence WHERE name='message_acts'")
        self.assertGreaterEqual(len(before), acts)
        start = time.perf_counter()
        self.assertEqual(migrate(self.path, "test-instance", self.binding)["schema_version"], "91")
        print("exchange migration rehearsal: %d rows in %.3fs" % (len(before), time.perf_counter() - start))
        self.assertEqual(self.sql("SELECT * FROM message_acts ORDER BY id"), before)
        self.assertEqual(self.sql("SELECT seq FROM sqlite_sequence WHERE name='message_acts'"), seq)
        self.assertEqual(self.sql("PRAGMA foreign_key_check"), [])
        plan = self.sql("EXPLAIN QUERY PLAN SELECT id FROM message_acts "
                        "WHERE kind='exchange' AND json_extract(value,'$.continues')=?", (root,))
        self.assertTrue(any("exchange_continues" in row[3] for row in plan), plan)
        migrate(self.path, "test-instance", self.binding, "90")
        self.assertEqual(self.sql("SELECT * FROM message_acts ORDER BY id"), before)
        self.assertEqual(self.sql("SELECT seq FROM sqlite_sequence WHERE name='message_acts'"), seq)
        self.assertEqual(self.sql("SELECT name FROM sqlite_master WHERE name='exchange_continues'"), [])
        migrate(self.path, "test-instance", self.binding)
        message = self.committed(self.reply(root, exchange="Google"))["message_id"]
        with self.assertRaises(MigrationError) as error:
            migrate(self.path, "test-instance", self.binding, "90")
        self.assertEqual(error.exception.code, "RECORDS_WOULD_BE_LOST")
        self.assertEqual(self.sql("SELECT count(*) FROM message_acts WHERE message_id=? AND kind='exchange'",
                                  (message,)), [(1,)])
