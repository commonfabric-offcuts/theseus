from __future__ import annotations

import sqlite3

from test_pipeline_steering import PipelineCase


class TopicFolderCommandsCase(PipelineCase):
    def create(self, name, **kwargs):
        return self.create_in("w1", name, **kwargs)

    def create_in(self, workspace, name, *, actor="owner", op=None, **args):
        return self.command("folder.create", dict(args, name=name),
                            target={"workspace_id": workspace}, actor=actor, op=op)

    def change_folder(self, verb, folder, *, revision=None, actor="owner", workspace="w1", op=None, **args):
        return self.command("folder." + verb, args, target={"workspace_id": workspace, "folder_id": folder["id"]},
                            expected={"folder_revision": folder["revision"] if revision is None else revision},
                            actor=actor, op=op)

    def folder(self, name, **kwargs):
        return self.committed(self.create(name, **kwargs))["folder"]

    def changes(self):
        return self.sql("SELECT scope_kind,scope_id,resource_kind,resource_id,version FROM changes "
                        "WHERE resource_kind='folder' ORDER BY seq")

    def test_owner_and_member_can_write_each_operation_once(self):
        self.rejected(self.create("Forbidden", actor="outsider"), "FORBIDDEN")
        input_words = {"topic_ids": ["t1"]}
        first = self.create("First", op="create-once", **input_words)
        folder = self.committed(first)["folder"]
        self.assertEqual(first["result"]["previous_homes"], [{"topic_id": "t1", "folder_id": None}])
        self.assertEqual(first, self.create("First", op="create-once", **input_words))
        self.assertEqual(folder["revision"], 1)
        self.assertEqual(folder["workspace_id"], "w1")
        for verb, args in (("rename", {"name": "Forbidden"}), ("delete", {})):
            self.rejected(self.change_folder(verb, folder, actor="outsider", **args), "FORBIDDEN")

        rename = self.change_folder("rename", folder, name="Renamed", actor="agent-b", op="rename-once")
        renamed = self.committed(rename)["folder"]
        self.assertEqual(renamed["name"], "Renamed")
        self.assertEqual(rename, self.change_folder("rename", folder, name="Renamed", actor="agent-b", op="rename-once"))
        self.rejected(self.change_folder("delete", folder), "REVISION_CONFLICT")
        deleted = self.change_folder("delete", renamed, actor="agent-b", op="delete-once")
        self.assertEqual(self.committed(deleted)["topics_moved"], 1)
        self.assertEqual(deleted, self.change_folder("delete", renamed, actor="agent-b", op="delete-once"))
        self.assertEqual(self.sql("SELECT id FROM topics WHERE id='t1'"), [("t1",)])
        self.assertEqual(self.sql("SELECT * FROM folder_entries"), [])
        self.assertEqual(self.changes(), [("workspace", "w1", "folder", folder["id"], n) for n in (1, 2, 3)])

    def test_depth_limit_and_cycle_are_refused(self):
        folders = []
        parent = None
        for level in range(1, 9):
            folders.append(self.folder(str(level), parent_id=parent))
            parent = folders[-1]["id"]
        before = self.changes()
        self.rejected(self.create("Ninth", parent_id=parent), "FOLDER_DEPTH")
        # The shipped schema accepts this legacy shape. Core must refuse new
        # writes through a cyclic parent chain without looping or moving it.
        with sqlite3.connect(self.path) as db:
            db.execute("UPDATE topic_folders SET parent_id=? WHERE id=?", (folders[1]["id"], folders[0]["id"]))
        self.rejected(self.create("Cycle", parent_id=folders[0]["id"]), "FOLDER_CYCLE")
        self.rejected(self.change_folder("delete", folders[0]), "FOLDER_CYCLE")
        self.assertEqual(self.changes(), before)
        self.assertEqual(self.sql("SELECT count(*) FROM topic_folders"), [(8,)])

    def test_delete_lifts_ordered_children_and_homes_and_drops_its_aliases(self):
        parent = self.folder("Parent")
        sibling = self.folder("Older sibling", parent_id=parent["id"])
        folder = self.folder("Remove", parent_id=parent["id"], topic_ids=["t1"])
        first = self.folder("First child", parent_id=folder["id"])
        second = self.folder("Second child", parent_id=folder["id"])
        elsewhere = self.folder("Elsewhere")
        with sqlite3.connect(self.path) as db:
            db.executemany("INSERT INTO folder_entries VALUES (?,'t1',1)", [(parent["id"],), (elsewhere["id"],)])
            aliases = db.execute("INSERT INTO folder_entries SELECT ?,id,1 FROM topics "
                                 "WHERE workspace_id='w1' AND kind='conversation'", (folder["id"],))
            self.assertEqual(aliases.rowcount, 1)
        removed = self.committed(self.change_folder("delete", folder))
        self.assertEqual(removed["parent_id"], parent["id"])
        self.assertEqual((removed["topics_moved"], removed["children_moved"]), (1, 2))
        self.assertEqual(self.sql("SELECT id,revision FROM topic_folders WHERE parent_id=? ORDER BY position,id", (parent["id"],)),
                         [(sibling["id"], 1), (first["id"], 2), (second["id"], 2)])
        self.assertEqual(set(self.sql("SELECT folder_id,topic_id,alias FROM folder_entries")),
                         {(parent["id"], "t1", 0), (elsewhere["id"], "t1", 1)})
        self.assertEqual(self.sql("SELECT id FROM topics WHERE id='t1'"), [("t1",)])
        self.assertEqual(self.sql("PRAGMA foreign_key_check"), [])

    def test_creation_moves_existing_homes_and_refuses_cross_outcome_references(self):
        other_workspace = {"id": "other", "title": "Another outcome", "purpose": "A different tree"}
        self.committed(self.command("workspace.create", other_workspace))
        outside = self.committed(self.create_in("other", "Outside"))["folder"]
        self.rejected(self.create("Bad parent", parent_id=outside["id"]), "FOLDER_NOT_FOUND")
        self.rejected(self.change_folder("rename", outside, name="Bad target"), "FOLDER_NOT_FOUND")
        self.rejected(self.create_in("other", "Bad topic", topic_ids=["t1"]), "FOLDER_TOPIC_NOT_FOUND")
        self.rejected(self.create("Bad batch", topic_ids=["t1", "missing"]), "FOLDER_TOPIC_NOT_FOUND")
        self.rejected(self.create("Duplicate", topic_ids=["t1", "t1"]), "INVALID_ARGUMENT")
        self.assertEqual(self.sql("SELECT count(*) FROM topic_folders"), [(1,)])
        former = self.folder("First home", topic_ids=["t1"])
        moved = self.committed(self.create("Second home", actor="agent-b", topic_ids=["t1"]))
        self.assertEqual(moved["previous_homes"], [{"topic_id": "t1", "folder_id": former["id"]}])
        current = moved["folder"]
        self.assertNotEqual(current["id"], former["id"])
        self.assertEqual(self.sql("SELECT folder_id,alias FROM folder_entries WHERE topic_id='t1'"), [(current["id"], 0)])

    def test_folder_creation_refuses_an_unfinished_build_topic_until_done(self):
        self.build_topic("build-topic")
        self.committed(self.on())
        self.stages({"stage_id": "build", "name": "Build"})
        number = self.add("Work", section="now", size="small")
        self.committed(self.command("pipeline.piece_start",
                                    {"numbers": [number], "topic_id": "build-topic", "stage_id": "build"},
                                    target={"workspace_id": "w1"}))
        self.rejected(self.create("Premature", topic_ids=["t1", "build-topic"]), "BUILD_TOPIC")
        self.assertEqual(self.changes(), [])
        target = {"topic_id": "build-topic"}
        version = self.store.view("owner", "topic", target)["topic"]["version"]
        self.committed(self.command("topic.update", {"state": "done"}, target=target, expected={"topic_revision": version}))
        folder = self.folder("Finished", topic_ids=["t1", "build-topic"])
        self.assertEqual(self.sql("SELECT topic_id FROM folder_entries WHERE folder_id=? ORDER BY topic_id", (folder["id"],)),
                         [("build-topic",), ("t1",)])
