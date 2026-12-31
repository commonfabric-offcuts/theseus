from __future__ import annotations

from aim_next.migrations import MigrationError, STEPS, migrate
from aim_next.page_tags import PAGE_TAG_UP
from aim_next.store import SCHEMA_VERSION
from reader_fixture import ReaderCase
from legacy_assignments import resource


BEFORE, AFTER = next(step[:2] for step in STEPS if step[2] is PAGE_TAG_UP)


class PageAssignmentHistoryTest(ReaderCase):
    def read_view(self, view, actor="owner", **args):
        answer = self.store.view(actor, view, args)
        self.assertNotIn("error", answer, answer)
        return answer

    def pages(self, actor="owner", topic="t1"):
        return {row["id"]: row for row in self.read_view("memory_items", actor,
                                                   owner_scope={"kind": "topic", "id": topic})["items"]}

    def test_delete_restore_batch_undo_and_copy_undo_for_both_readers(self):
        self.participation("other-reader", True)
        self.committed(self.memory("page"))
        for actor in ("owner", "other-reader"):
            resource(self.path, "page", "page", actor=actor)
        self.committed(self.command("memory.delete", {"deleted": True}, {"item_id": "page"}, {"item_revision": 1}))
        self.assertEqual(self.pages(), {})
        self.assertEqual(self.pages("other-reader"), {})
        self.committed(self.command("memory.delete", {"deleted": False}, {"item_id": "page"}, {"item_revision": 2}))
        for actor in ("owner", "other-reader"):
            self.assertNotIn("tags", self.pages(actor)["page"])

        self.committed(self.command("memory.batch", {"act": "memory.delete", "value": True,
            "targets": [{"item_id": "page", "revision": 3}]}, {"topic_id": "t1"}, op="delete-batch"))
        self.assertEqual(self.pages("other-reader"), {})
        self.assertEqual(self.pages(), {})
        self.committed(self.command("memory.batch_undo", target={"topic_id": "t1", "operation_id": "delete-batch"}))
        self.assertNotIn("tags", self.pages()["page"])

        self.committed(self.command("memory.copy", {"owner_scope": {"kind": "topic", "id": "t1"}, "copy_id": "copy"},
                                   {"item_id": "page"}, {"item_revision": 5, "copy_revision": 0}, op="copy-page"))
        self.assertNotIn("tags", self.pages()["copy"])
        self.assertEqual(set(self.pages("other-reader")), {"page", "copy"})
        resource(self.path, "page", "copy")
        self.committed(self.command("memory.transfer.undo", target={"transfer_id": "copy-page"},
                                   expected={"item_revision": 6, "copy_revision": 1}))
        self.assertEqual(list(self.pages()), ["page"])
        self.assertEqual(list(self.pages("other-reader")), ["page"])

    def test_losing_and_regaining_notebook_access_by_workspace_or_participation(self):
        self.committed(self.memory("page"))
        self.participation("other-reader", True)
        resource(self.path, "page", "page", actor="other-reader")
        self.participation("other-reader", False)
        scope = {"owner_scope": {"kind": "topic", "id": "t1"}}
        self.rejected(self.store.view("other-reader", "memory_items", scope), "FORBIDDEN")
        for present in (True, False):
            version = self.read_view("workspace", workspace_id="w1")["workspace"]["version"]
            self.committed(self.command("workspace.member_set", {"actor_id": "other-reader", "present": present},
                                       {"workspace_id": "w1"}, {"workspace_revision": version}))
            if present:
                self.assertNotIn("tags", self.pages("other-reader")["page"])
            else:
                self.rejected(self.store.view("other-reader", "memory_items", scope), "FORBIDDEN")
        self.participation("other-reader", True)
        self.assertNotIn("tags", self.pages("other-reader")["page"])

    def test_transfer_to_outcome_notebook_and_undo_leave_one_visible_page(self):
        self.committed(self.memory("page"))
        resource(self.path, "page", "page")
        scope = {"kind": "workspace", "id": "w1"}
        self.committed(self.command("memory.move", {"owner_scope": scope}, {"item_id": "page"},
                                   {"item_revision": 1}, op="move-out"))
        self.assertEqual(self.pages(), {})
        page, = self.read_view("memory_items", owner_scope=scope)["items"]
        self.assertEqual(page["id"], "page")
        self.assertNotIn("tags", page)
        self.committed(self.command("memory.transfer.undo", target={"transfer_id": "move-out"}, expected={"item_revision": 2}))
        self.assertNotIn("tags", self.pages()["page"])
        self.assertEqual(self.read_view("memory_items", owner_scope=scope)["items"], [])

    def test_schema_round_trip_preserves_rows_and_refuses_once_any_page_tag_exists(self):
        self.committed(self.memory("page"))
        initial = self.sql("SELECT * FROM memory_items")
        self.assertEqual(migrate(self.path, "test-instance", self.binding, BEFORE)["schema_version"], BEFORE)
        self.assertEqual(migrate(self.path, "test-instance", self.binding, AFTER)["schema_version"], AFTER)
        self.assertEqual(self.sql("SELECT * FROM memory_items"), initial)
        self.assertEqual(self.sql("PRAGMA foreign_key_check"), [])
        self.assertEqual(migrate(self.path, "test-instance", self.binding, SCHEMA_VERSION)["schema_version"], SCHEMA_VERSION)
        resource(self.path, "page", "page", cleared=True)
        with self.assertRaises(MigrationError) as refusal:
            migrate(self.path, "test-instance", self.binding, BEFORE)
        self.assertEqual(refusal.exception.code, "RECORDS_WOULD_BE_LOST")
        self.assertEqual(self.sql("SELECT state,revision FROM resource_tags"), [("cleared", 2)])
        self.assertEqual(self.sql("SELECT * FROM memory_items"), initial)
        self.assertNotIn("tags", self.pages()["page"])
