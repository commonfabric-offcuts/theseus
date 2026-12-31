from __future__ import annotations

import sqlite3
from unittest.mock import patch

from aim_next import store as core
from aim_next.dossier_tags import TAG_SCHEMA
from aim_next.migrations import STEPS, MigrationError, migrate
from aim_next.store import Store
from reader_fixture import ReaderCase
from legacy_assignments import dossier
from tests.historical_fixture import untimed_operation_fixture


class DossierAssignmentHistoryTest(ReaderCase):
    def post(self, body, topic="t1"):
        return self.committed(self.command("message.post", {"body": body}, {"topic_id": topic}))["message_id"]

    def test_acts_page_reads_one_row_per_dossier_despite_cleared_history(self):
        older = self.opening["id"]
        newer = self.post("Another tagged dossier")
        for root in (older, newer):
            self.committed(self.command("message.star", {"starred": True}, {"message_id": root}, {"star_revision": 0}))
        cleared = dossier(self.path, older, "Clear this", state="cleared")
        dossier(self.path, newer, "Keep this")
        original = core._connect

        def read(**args):
            steps = 0
            def tick():
                nonlocal steps
                steps += 1
                return 0
            def connect(*args, **kwargs):
                db, runtime = original(*args, **kwargs)
                db.set_progress_handler(tick, 1)
                return db, runtime
            with patch.object(core, "_connect", connect):
                page = self.store.view("owner", "message_acts", {"topic_id": "t1", **args})
            return page, steps

        baseline, before_steps = read()
        with sqlite3.connect(self.path) as db:
            names = [("cleared-%05d" % i,) * 2 for i in range(10_000)]
            db.executemany("INSERT INTO tag_names(actor_id,workspace_id,name_key,name,dossier_count,holding_count,used_ms) "
                           "VALUES ('owner','w1',?,?,0,0,0)", names)
            db.executemany("INSERT INTO target_tags SELECT 'owner','w1',?,'dossier',id,'t1',seq,'cleared',2,0,NULL "
                           "FROM messages WHERE id=?", [(name, older) for name, _ in names])
        actual, after_steps = read()
        self.assertEqual(actual, baseline)
        self.assertLessEqual(after_steps, before_steps + 100, (before_steps, after_steps))
        self.assertEqual([item["message_id"] for item in actual["items"]], [newer, older])
        self.assertNotIn("tags", actual["items"][1]["acts"])
        self.assertGreater(actual["version"], cleared)
        first, _ = read(limit=1)
        second, _ = read(limit=1, cursor=first["next_cursor"])
        self.assertEqual([item["message_id"] for item in second["items"]], [older])

    def test_schema_75_rolls_back_empty_tables_and_protects_occupied_boards(self):
        def schema():
            return self.sql("SELECT name FROM sqlite_schema WHERE type='table' "
                            "AND name IN ('tag_names','target_tags') ORDER BY name")

        previous, current, *_ = next(step for step in STEPS if step[2] is TAG_SCHEMA)
        untimed_operation_fixture(self.path)
        migrate(self.path, "test-instance", self.binding, previous)
        self.assertEqual(schema(), [])
        migrate(self.path, "test-instance", self.binding, current)
        self.assertEqual(schema(), [("tag_names",), ("target_tags",)])
        migrate(self.path, "test-instance", self.binding)
        self.store = Store(self.path, "test-instance", expected_binding=self.binding)
        root = self.opening["id"]
        dossier(self.path, root, "Historical label")
        self.committed(self.save_draft("pending", {"kind": "message", "id": root}, "t1", "Keep writing"))
        messages, drafts = self.sql("SELECT * FROM messages"), self.sql("SELECT * FROM drafts")
        untimed_operation_fixture(self.path)
        with self.assertRaises(MigrationError) as failure:
            migrate(self.path, "test-instance", self.binding, previous)
        self.assertEqual(failure.exception.code, "RECORDS_WOULD_BE_LOST")
        self.assertEqual(self.sql("SELECT * FROM messages"), messages)
        self.assertEqual(self.sql("SELECT * FROM drafts"), drafts)
        self.assertEqual(self.sql("PRAGMA foreign_key_check"), [])
        self.store = Store(self.path, "test-instance", expected_binding=self.binding)
        self.assertEqual(self.source({"kind": "message", "id": root})["body"], "Opening message")
        self.post("Writing still works")
