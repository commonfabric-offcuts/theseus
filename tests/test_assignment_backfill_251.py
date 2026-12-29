from __future__ import annotations

from aim_next.dossier_tags import TAG_COUNTS_UP
from aim_next.migrations import STEPS, migrate
from aim_next.store import SCHEMA_VERSION, Store
from legacy_assignments import dossier
from reader_fixture import ReaderCase


BEFORE, AFTER = next(step[:2] for step in STEPS if step[2] is TAG_COUNTS_UP)


class AssignmentBackfillTest(ReaderCase):
    def post(self, text, topic="t1"):
        return self.committed(self.command("message.post", {"body": text}, {"topic_id": topic}))["message_id"]

    def test_backfill_and_rollback_keep_content_access_and_trash(self):
        shown, resting = self.opening["id"], self.post("Held dossier")
        dossier(self.path, shown, "Keep")
        dossier(self.path, resting, "Keep")
        self.committed(self.save_draft("pending", {"kind": "message", "id": shown}, "t1", "Still writing"))
        request = self.envelope("stack.trash", {"message_id": resting}, {"trashed": True}, {"trash_revision": 0})
        receipt = self.store.command("owner", request)
        self.committed(receipt)

        def records():
            return {table: self.sql("SELECT * FROM " + table + " ORDER BY rowid")
                    for table in ("messages", "drafts", "topic_participants", "operations")}

        original = records()
        for version in (BEFORE, AFTER, BEFORE, SCHEMA_VERSION):
            with self.subTest(version=version):
                result = migrate(self.path, "test-instance", self.binding, version)
                self.assertEqual(result["schema_version"], version)
                self.assertEqual(self.sql("PRAGMA foreign_key_check"), [])
                self.assertEqual(records(), original)

        board = Store(self.path, "test-instance", expected_binding=self.binding)
        self.assertEqual(board.command("owner", request), receipt)
        self.assertEqual(records(), original)
        scope = {"topic_id": "t1"}
        self.assertEqual([row["message_id"] for row in board.view("owner", "dossier_trash", scope)["items"]], [resting])
        self.assertEqual(board.view("agent-a", "dossier_trash", scope)["items"], [])
        self.rejected(board.view("outsider", "dossier_trash", scope), "FORBIDDEN")
