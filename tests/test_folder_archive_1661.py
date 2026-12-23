"""Subtree deletion and its exact, all-or-nothing inverse on temporary records."""
import json
import sqlite3
from unittest import mock

from aim_next import topic_folders
from aim_next.contract import LIMITS, Refusal
import test_build_topics
import test_topic_folder_commands_914 as folders
import test_topic_state


class ArchiveFolderCase(folders.PipelineCase):
    create = folders.TopicFolderCommandsCase.create
    create_in = folders.TopicFolderCommandsCase.create_in
    folder = folders.TopicFolderCommandsCase.folder
    change_folder = folders.TopicFolderCommandsCase.change_folder
    place = folders.TopicFolderCommandsCase.place
    entries = folders.TopicFolderCommandsCase.entries
    undo_edit = folders.TopicFolderCommandsCase.undo_edit
    update = test_topic_state.TopicStateCase.update

    def delete_tree(self, folder, actor="owner", op="delete-tree"):
        return self.change_folder("delete", folder, actor=actor, op=op, archive_topics=True)

    def snapshot(self):
        return (self.sql("SELECT id,parent_id,name,position,created_by,created_ms FROM topic_folders ORDER BY id"),
                self.entries(), self.sql("SELECT id,archived FROM topics ORDER BY id"),
                self.sql("SELECT topic_id,actor_id,archived FROM topic_waiting ORDER BY topic_id,actor_id"))

    def test_mixed_subtree_archives_only_managed_homes_and_undo_restores_every_entry(self):
        for topic in ("managed", "old"):
            test_build_topics.BuildTopicsCase.topic(self, topic, actor="agent-b")
        self.build_topic("shortcut")
        self.committed(self.update({"archived": True}, topic="old"))
        parent = self.folder("Parent")["id"]
        root = self.folder("Delete", parent_id=parent, topic_ids=["t1"])
        child = self.folder("Nested", parent_id=root["id"], topic_ids=["managed"])
        leaf = self.folder("Leaf", parent_id=child["id"], topic_ids=["old"])
        outside = self.folder("Elsewhere", topic_ids=["shortcut"])["id"]
        self.committed(self.place(["managed", "t1"], parent, "alias"))
        self.committed(self.place(["shortcut", "managed"], root["id"], "alias"))
        self.committed(self.place(["shortcut", "t1"], leaf["id"], "alias"))
        self.committed(self.place(["managed"], outside, "alias"))
        # Normal placement excludes Conversation. Exercise a pre-existing home.
        conversation, = self.sql("SELECT id FROM topics WHERE workspace_id='w1' AND kind='conversation'")[0]
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT INTO folder_entries VALUES (?,?,0)", (leaf["id"], conversation))
        before = self.snapshot()
        receipt = self.delete_tree(root, actor="agent-b")
        result = self.committed(receipt)
        self.assertEqual([result[k] for k in ("folders_deleted", "topics_archived", "topics_kept")], [3, 1, 3])
        self.assertEqual(self.entries(), {(parent, "t1", 0), (parent, "old", 0), (parent, conversation, 0),
                                          (parent, "managed", 1), (outside, "managed", 1), (outside, "shortcut", 0)})
        self.assertEqual({row[0] for row in self.sql("SELECT id FROM topics WHERE archived=1")}, {"managed", "old"})
        self.assertEqual(self.sql("SELECT id FROM topic_folders ORDER BY name"), [(outside,), (parent,)])
        self.assertEqual(self.delete_tree(root, actor="agent-b"), receipt)
        key = topic_folders.ARCHIVE_DELETION_INVERSE + json.dumps(["agent-b", "delete-tree"], separators=(",", ":"))
        saved = json.loads(self.sql("SELECT value FROM metadata WHERE key=?", (key,))[0][0])
        self.assertEqual(saved["archived_topics"], ["managed"])
        self.assertEqual(len(saved["entries"]), 8)
        self.rejected(self.undo_edit("delete-tree"), "FORBIDDEN")
        undo = self.undo_edit("delete-tree", actor="agent-b", op="restore-tree")
        self.committed(undo)
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(self.sql("SELECT revision FROM topic_folders WHERE id=?", (leaf["id"],)), [(3,)])
        self.assertEqual(self.sql("PRAGMA foreign_key_check"), [])
        self.assertEqual(self.undo_edit("delete-tree", actor="agent-b", op="restore-tree"), undo)
        self.rejected(self.undo_edit("delete-tree", actor="agent-b"), "REVISION_CONFLICT")

    def test_rollback_cannot_consume_a_subtree_as_ungroup(self):
        root = self.folder("Root")
        self.folder("Child", parent_id=root["id"], topic_ids=["t1"])
        before = self.snapshot()
        self.committed(self.delete_tree(root))
        # The Ungroup-only reader looks up this exact key, commits a partial
        # restore if it exists and refuses without writing if it is absent.
        legacy_key = 'folder_deletion_inverse:["owner","delete-tree"]'
        self.assertEqual(self.sql("SELECT 1 FROM metadata WHERE key=?", (legacy_key,)), [])
        self.committed(self.undo_edit("delete-tree"))
        self.assertEqual(self.snapshot(), before)

        # Plain Ungroup must remain readable after the same rollback.
        revision = self.sql("SELECT revision FROM topic_folders WHERE id=?", (root["id"],))[0][0]
        self.committed(self.change_folder("delete", root, revision=revision, op="ungroup"))
        legacy_key = 'folder_deletion_inverse:["owner","ungroup"]'
        self.assertEqual(self.sql("SELECT 1 FROM metadata WHERE key=?", (legacy_key,)), [(1,)])
        self.committed(self.undo_edit("ungroup"))
        self.assertEqual(self.snapshot(), before)

    def test_root_undo_skips_an_independent_unarchive_and_restores_waits(self):
        self.build_topic("other")
        self.committed(self.update({"state": "waiting", "waiting_on": ["agent-a"]}))
        root = self.folder("Root", topic_ids=["t1"])
        self.folder("Child", parent_id=root["id"], topic_ids=["other"])
        before = self.snapshot()
        with mock.patch.object(self.store, "_sync_blocked_pieces_in_topic",
                               wraps=self.store._sync_blocked_pieces_in_topic) as sync:
            self.assertEqual(self.committed(self.delete_tree(root))["topics_archived"], 2)
            self.assertEqual(self.sql("SELECT archived FROM topic_waiting WHERE topic_id='t1'"), [(1,)])
            self.assertEqual(self.entries(), set())
            self.committed(self.update({"archived": False}, topic="other", actor="agent-a"))
            version = self.sql("SELECT version FROM topics WHERE id='other'")
            self.committed(self.undo_edit("delete-tree"))
            self.assertEqual(self.sql("SELECT version FROM topics WHERE id='other'"), version)
            self.assertCountEqual([call.args[1] for call in sync.call_args_list], ["t1", "other"] * 2)
        self.assertEqual(self.snapshot(), before)

    def test_placement_move_and_return_or_alias_change_fences_the_whole_undo(self):
        self.build_topic("other")
        root = self.folder("Delete")
        child = self.folder("Child", parent_id=root["id"], topic_ids=["t1"])
        self.committed(self.place(["other"], child["id"], "alias"))
        elsewhere = self.folder("Elsewhere")["id"]
        self.committed(self.delete_tree(root))
        self.committed(self.place(["other"], elsewhere))
        self.committed(self.place(["other"], None))
        after = self.snapshot()
        self.rejected(self.undo_edit("delete-tree"), "REVISION_CONFLICT")
        self.assertEqual(self.snapshot(), after)
        self.assertEqual(self.sql("SELECT archived FROM topics WHERE id='t1'"), [(1,)])

    def test_moving_an_archived_home_blocks_undo_without_unarchiving_it(self):
        elsewhere = self.folder("Elsewhere")
        root = self.folder("Delete")
        self.folder("Child", parent_id=root["id"], topic_ids=["t1"])
        self.committed(self.delete_tree(root))
        self.committed(self.place(["t1"], elsewhere["id"]))
        after = self.snapshot()
        self.rejected(self.undo_edit("delete-tree"), "REVISION_CONFLICT")
        self.assertEqual(self.snapshot(), after)

    def test_lost_management_permission_cannot_unarchive_through_undo(self):
        root = self.folder("Delete", topic_ids=["t1"])
        self.committed(self.delete_tree(root, actor="agent-a"))
        self.assertEqual(self.sql("SELECT archived FROM topics WHERE id='t1'"), [(1,)])
        version, = self.sql("SELECT version FROM workspaces WHERE id='w1'")[0]
        self.committed(self.command("workspace.coordinator_set", {"actor_id": "agent-b"},
                                    {"workspace_id": "w1"}, {"workspace_revision": version}))
        after = self.snapshot()
        self.rejected(self.undo_edit("delete-tree", actor="agent-a"), "FORBIDDEN")
        self.assertEqual(self.snapshot(), after)

    def test_changed_parent_slot_or_depth_refuses_all_restoration(self):
        parent = self.folder("Parent")["id"]
        root = self.folder("Delete", parent_id=parent)
        self.folder("Child", parent_id=root["id"], topic_ids=["t1"])
        self.committed(self.delete_tree(root))
        occupant = self.folder("Replacement", parent_id=parent)
        after = self.snapshot()
        self.rejected(self.undo_edit("delete-tree"), "REVISION_CONFLICT")
        self.assertEqual(self.snapshot(), after)
        self.committed(self.change_folder("delete", occupant))
        with mock.patch.dict(LIMITS, folder_depth=2):
            self.rejected(self.undo_edit("delete-tree"), "REVISION_CONFLICT")
        self.committed(self.undo_edit("delete-tree"))

    def test_bounds_and_bad_arguments_do_not_partially_delete(self):
        root = self.folder("Root", topic_ids=["t1"])
        self.folder("Child", parent_id=root["id"])
        before = self.snapshot()
        for args in ({"archive_topics": 1}, {"archive_topics": None}, {"archive_topics": "yes"},
                     {"archive_topics": True, "extra": True}):
            self.rejected(self.change_folder("delete", root, **args), "INVALID_ARGUMENT")
        self.rejected(self.change_folder("delete", root, revision=2, archive_topics=True), "REVISION_CONFLICT")
        with mock.patch.dict(LIMITS, folder_tree_rows=1):
            self.rejected(self.delete_tree(root, op="too-many"), "INVALID_ARGUMENT")
        with mock.patch.dict(LIMITS, folder_depth=1):
            self.rejected(self.delete_tree(root, op="too-deep"), "FOLDER_DEPTH")
        self.assertEqual(self.snapshot(), before)
        result = self.committed(self.change_folder("delete", root, archive_topics=False))
        self.assertNotIn("topics_archived", result)
        self.assertEqual((result["topics_moved"], result["children_moved"]), (1, 1))
        self.assertEqual(self.sql("SELECT archived FROM topics WHERE id='t1'"), [(0,)])

    def test_state_failure_midway_rolls_back_delete_and_undo(self):
        self.build_topic("other")
        root = self.folder("Delete", topic_ids=["t1", "other"])
        original = self.store._set_topic_state

        def fail_second(*args):
            original(*args)
            if change.call_count == 2:
                raise Refusal("REVISION_CONFLICT", "Injected state conflict")

        before = self.snapshot()
        with mock.patch.object(self.store, "_set_topic_state", side_effect=fail_second) as change:
            self.rejected(self.delete_tree(root, op="failed"), "REVISION_CONFLICT")
            self.assertEqual(change.call_count, 2)
        self.assertEqual(self.snapshot(), before)
        self.committed(self.delete_tree(root))
        after = self.snapshot()
        with mock.patch.object(self.store, "_set_topic_state", side_effect=fail_second) as change:
            self.rejected(self.undo_edit("delete-tree"), "REVISION_CONFLICT")
            self.assertEqual(change.call_count, 2)
        self.assertEqual(self.snapshot(), after)
        self.committed(self.undo_edit("delete-tree"))
        self.assertEqual(self.snapshot(), before)
