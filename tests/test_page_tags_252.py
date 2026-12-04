from __future__ import annotations

from unittest.mock import patch

from aim_next.migrations import MigrationError, STEPS, migrate
from aim_next.page_tags import PAGE_TAG_UP
from aim_next.store import SCHEMA_VERSION
from reader_fixture import ReaderCase


BEFORE, AFTER = next(step[:2] for step in STEPS if step[2] is PAGE_TAG_UP)


class PageTagsTest(ReaderCase):
    def tag(self, page="page", name="Keep", *, actor="owner", topic="t1", applied=True, revision=0):
        with patch.object(self.store, "_page_tag_writes_enabled", True):
            return self.command("stack.tag", {"name": name, "applied": applied}, {"page_id": page, "topic_id": topic},
                                {"tag_revision": revision}, actor=actor)

    def test_page_tags_stay_off_until_moves_settle_assignments(self):
        self.committed(self.memory("page"))
        result = self.command("stack.tag", {"name": "Keep", "applied": True},
                              {"page_id": "page", "topic_id": "t1"}, {"tag_revision": 0})
        self.rejected(result, "FORBIDDEN")
        self.assertEqual(self.counts(), [])

    def read_view(self, view, actor="owner", **args):
        answer = self.store.view(actor, view, args)
        self.assertNotIn("error", answer, answer)
        return answer

    def pages(self, actor="owner", topic="t1"):
        return {row["id"]: row for row in self.read_view("memory_items", actor,
                                                   owner_scope={"kind": "topic", "id": topic})["items"]}

    def counts(self):
        return self.sql("SELECT actor_id,workspace_id,name_key,dossier_count,shown_count,holding_count "
                        "FROM tag_names ORDER BY actor_id,workspace_id,name_key")

    def test_page_only_name_in_picker_panel_and_search_is_private(self):
        self.participation("other-reader", True)
        self.committed(self.memory("page", actor="owner", draft=True))
        first = self.committed(self.tag(name="Fieldwork"))
        self.assertEqual(first["tag_revision"], 1)
        self.assertFalse(self.committed(self.tag(name="Fieldwork", revision=1))["changed"])
        self.committed(self.tag(name="Personal", actor="other-reader"))
        self.rejected(self.tag(name="Denied", actor="agent-a"), "FORBIDDEN")
        self.rejected(self.tag(name="Denied", actor="outsider"), "FORBIDDEN")
        rows = self.sql("SELECT scope_kind,scope_id,resource_id FROM changes WHERE resource_kind='memory_tags' ORDER BY seq")
        self.assertEqual(rows, [("actor", "owner", "t1"), ("actor", "other-reader", "t1")])
        self.assertEqual(self.counts(), [("other-reader", "w1", "personal", 0, 1, 1),
                                         ("owner", "w1", "fieldwork", 0, 1, 1)])
        self.assertEqual(self.pages()["page"]["tags"], [{"key": "fieldwork", "name": "Fieldwork", "tag_revision": 1}])
        self.assertEqual([r["name"] for r in self.pages("other-reader")["page"]["tags"]], ["Personal"])
        self.assertNotIn("tags", self.pages("agent-a")["page"])

        names = self.read_view("dossier_tag_names", workspace_id="w1", page_id="page", topic_id="t1")["items"]
        self.assertEqual([(r["name"], r["shown_count"], r["applied"], r["tag_revision"]) for r in names],
                         [("Fieldwork", 1, True, 1)])
        outsider = self.read_view("dossier_tag_names", "other-reader", workspace_id="w1", page_id="page", topic_id="t1")
        self.assertEqual([r["name"] for r in outsider["items"]], ["Personal"])
        self.rejected(self.store.view("agent-a", "dossier_tag_names", dict(workspace_id="w1", page_id="page", topic_id="t1")),
                      "FORBIDDEN")
        self.assertEqual(self.read_view("dossier_topic_tags", topic_id="t1")["items"][0]["count"], 1)
        suggestions = self.read_view("search", query="tag:", topic_id="t1")["tag_suggestions"]
        self.assertNotIn("Fieldwork", [item["name"] for item in suggestions])
        self.assertNotIn("tag_suggestion", self.read_view("search", query="field", workspace_id="w1"))
        self.assertNotIn("tag_suggestion", self.read_view("search", "agent-a", query="field", topic_id="t1"))

        self.rejected(self.tag(name="Fieldwork", applied=False, revision=0), "REVISION_CONFLICT")
        self.committed(self.tag(name="FIELDWORK", applied=False, revision=1))
        self.assertEqual(self.pages()["page"]["tags"], [])
        self.assertNotIn("tag_suggestion", self.read_view("search", query="field", topic_id="t1"))
        cleared = self.read_view("dossier_tag_names", workspace_id="w1", page_id="page", topic_id="t1", prefix="fieldwork")
        self.assertFalse(cleared["exact"]["applied"])
        self.assertEqual(cleared["exact"]["tag_revision"], 2)
        self.committed(self.tag(name="fieldwork", revision=2))
        self.assertEqual(self.pages()["page"]["tags"][0]["name"], "Fieldwork")

    def test_delete_restore_batch_undo_and_copy_undo_settle_all_readers(self):
        self.participation("other-reader", True)
        self.committed(self.memory("page"))
        for actor in ("owner", "other-reader"):
            self.committed(self.tag(actor=actor))
        self.committed(self.command("memory.delete", {"deleted": True}, {"item_id": "page"}, {"item_revision": 1}))
        self.assertEqual(self.pages(), {})
        self.assertTrue(all(row[4:] == (0, 1) for row in self.counts()))
        self.rejected(self.tag(revision=2), "PAGE_DELETED")
        self.committed(self.command("memory.delete", {"deleted": False}, {"item_id": "page"}, {"item_revision": 2}))
        self.assertTrue(all(row[4:] == (1, 1) for row in self.counts()))

        self.committed(self.command("memory.batch", {"act": "memory.delete", "value": True,
            "targets": [{"item_id": "page", "revision": 3}]}, {"topic_id": "t1"}, op="delete-batch"))
        self.assertEqual(self.pages("other-reader"), {})
        self.assertTrue(all(row[4:] == (0, 1) for row in self.counts()))
        self.committed(self.command("memory.batch_undo", target={"topic_id": "t1", "operation_id": "delete-batch"}))
        self.assertEqual(self.pages()["page"]["tags"][0]["tag_revision"], 5)

        self.committed(self.command("memory.copy", {"owner_scope": {"kind": "topic", "id": "t1"}, "copy_id": "copy"},
                                   {"item_id": "page"}, {"item_revision": 5, "copy_revision": 0}, op="copy-page"))
        self.assertEqual(self.pages()["copy"]["tags"], [])
        self.committed(self.tag("copy"))
        self.committed(self.command("memory.transfer.undo", target={"transfer_id": "copy-page"},
                                   expected={"item_revision": 6, "copy_revision": 1}))
        self.assertEqual(list(self.pages()), ["page"])
        self.assertEqual(self.counts(), [("other-reader", "w1", "keep", 0, 1, 1), ("owner", "w1", "keep", 0, 1, 2)])
        self.assertEqual(self.sql("SELECT state,revision FROM resource_tags WHERE target_id='copy'"), [("resting", 2)])

    def test_losing_and_regaining_notebook_access_reuses_the_held_assignment(self):
        self.committed(self.memory("page"))
        self.participation("other-reader", True)
        self.committed(self.tag(actor="other-reader"))
        self.participation("other-reader", False)
        self.rejected(self.store.view("other-reader", "memory_items", {"owner_scope": {"kind": "topic", "id": "t1"}}),
                      "FORBIDDEN")
        self.rejected(self.tag(actor="other-reader", revision=2), "FORBIDDEN")
        self.assertEqual(self.counts(), [("other-reader", "w1", "keep", 0, 0, 1)])
        for present, count in ((True, 1), (False, 0)):
            version = self.read_view("workspace", workspace_id="w1")["workspace"]["version"]
            self.committed(self.command("workspace.member_set", {"actor_id": "other-reader", "present": present},
                                       {"workspace_id": "w1"}, {"workspace_revision": version}))
            self.assertEqual(self.counts(), [("other-reader", "w1", "keep", 0, count, 1)])
        self.participation("other-reader", True)
        self.assertEqual(self.pages("other-reader")["page"]["tags"][0]["tag_revision"], 5)

    def test_transfer_to_outcome_notebook_and_its_undo_keep_counts_eligible(self):
        self.committed(self.memory("page"))
        self.committed(self.tag())
        scope = {"kind": "workspace", "id": "w1"}
        self.committed(self.command("memory.move", {"owner_scope": scope}, {"item_id": "page"},
                                   {"item_revision": 1}, op="move-out"))
        self.assertEqual(self.pages(), {})
        self.assertNotIn("tags", self.read_view("memory_items", owner_scope=scope)["items"][0])
        self.assertEqual(self.counts(), [("owner", "w1", "keep", 0, 0, 1)])
        self.rejected(self.tag(revision=2), "FORBIDDEN")
        self.committed(self.command("memory.transfer.undo", target={"transfer_id": "move-out"}, expected={"item_revision": 2}))
        self.assertEqual(self.pages()["page"]["tags"][0]["tag_revision"], 3)
        self.assertEqual(self.counts(), [("owner", "w1", "keep", 0, 1, 1)])

    def test_schema_round_trip_preserves_rows_and_refuses_once_any_page_tag_exists(self):
        self.committed(self.memory("page"))
        initial = self.sql("SELECT * FROM memory_items")
        self.assertEqual(migrate(self.path, "test-instance", self.binding, BEFORE)["schema_version"], BEFORE)
        self.assertEqual(migrate(self.path, "test-instance", self.binding, AFTER)["schema_version"], AFTER)
        self.assertEqual(self.sql("SELECT * FROM memory_items"), initial)
        self.assertEqual(self.sql("PRAGMA foreign_key_check"), [])
        self.assertEqual(migrate(self.path, "test-instance", self.binding, SCHEMA_VERSION)["schema_version"], SCHEMA_VERSION)
        self.committed(self.tag())
        self.committed(self.tag(applied=False, revision=1))
        with self.assertRaises(MigrationError) as refusal:
            migrate(self.path, "test-instance", self.binding, BEFORE)
        self.assertEqual(refusal.exception.code, "RECORDS_WOULD_BE_LOST")
        self.assertEqual(self.sql("SELECT state,revision FROM resource_tags"), [("cleared", 2)])
