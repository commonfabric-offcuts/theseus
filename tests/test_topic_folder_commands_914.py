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

    def place(self, topic_ids, dest, mode="move", *, actor="owner", workspace="w1", op=None):
        return self.command("folder.place", {"topic_ids": topic_ids, "dest": dest, "mode": mode},
                            target={"workspace_id": workspace}, actor=actor, op=op)

    def undo_place(self, forward_id, *, actor="owner", workspace="w1", op=None):
        return self.command("folder.place_undo", {}, target={"workspace_id": workspace, "operation_id": forward_id},
                            actor=actor, op=op)

    def entries(self):
        return set(self.sql("SELECT folder_id,topic_id,alias FROM folder_entries"))

    def test_place_move_promotes_alias_and_undo_restores_exact_batch(self):
        self.build_topic("t2")
        home = self.folder("Home", topic_ids=["t1"])["id"]
        dest = self.folder("Destination")["id"]
        elsewhere = self.folder("Elsewhere")["id"]
        self.committed(self.place(["t1"], dest, "alias"))
        self.committed(self.place(["t1", "t2"], elsewhere, "alias"))
        before, signals = self.entries(), self.changes()
        move = self.place(["t2", "t1"], dest, op="move-once")
        result = self.committed(move)
        self.assertEqual(move, self.place(["t2", "t1"], dest, op="move-once"))
        self.assertEqual([row["topic_id"] for row in result["changes"]], ["t2", "t1"])
        self.assertEqual(result["changes"][1]["before"], {"home": home, "alias": True})
        self.assertEqual(result["changes"][1]["after"], {"home": dest, "alias": False})
        self.assertEqual(result["undo"], {"operation_id": "move-once"})
        self.assertEqual(self.entries(), {(elsewhere, topic, 1) for topic in ("t1", "t2")} |
                         {(dest, topic, 0) for topic in ("t1", "t2")})
        self.assertEqual(self.changes()[len(signals):], [("workspace", "w1", "folder", "placements", 3)])
        undo = self.undo_place(result["undo"]["operation_id"], op="undo-once")
        self.assertEqual(self.committed(undo)["undo_of"], "move-once")
        self.assertEqual(undo, self.undo_place("move-once", op="undo-once"))
        self.rejected(self.undo_place("move-once"), "REVISION_CONFLICT")
        self.assertEqual(self.entries(), before)
        self.assertEqual(self.changes()[-1], ("workspace", "w1", "folder", "placements", 4))

    def test_place_move_to_outermost_and_alias_at_home_are_separate(self):
        home = self.folder("Home", topic_ids=["t1"])["id"]
        other = self.folder("Other")["id"]
        self.committed(self.place(["t1"], other, "alias", actor="agent-b", op="add-alias"))
        self.committed(self.undo_place("add-alias", actor="agent-b"))
        self.assertEqual(self.entries(), {(home, "t1", 0)})
        self.committed(self.place(["t1"], other, "alias"))
        signals = self.changes()
        for mode in ("alias", "unalias", "move"):
            result = self.committed(self.place(["t1"], home, mode))
            self.assertEqual(result["changes"], [])
            self.assertEqual(result["unchanged"], ["t1"])
            self.assertIsNone(result["undo"])
        self.assertEqual(self.changes(), signals)
        self.committed(self.place(["t1"], other, "unalias", op="remove-alias"))
        self.assertEqual(self.entries(), {(home, "t1", 0)})
        self.committed(self.undo_place("remove-alias"))
        self.committed(self.place(["t1"], None, op="outermost"))
        self.assertEqual(self.entries(), {(other, "t1", 1)})
        self.committed(self.undo_place("outermost"))
        self.assertEqual(self.entries(), {(home, "t1", 0), (other, "t1", 1)})

    def test_place_refuses_invalid_selection_and_open_build_without_a_partial_write(self):
        other = {"id": "other", "title": "Other outcome", "purpose": "Separate tree"}
        self.committed(self.command("workspace.create", other))
        outside = self.committed(self.create_in("other", "Outside"))["folder"]["id"]
        dest = self.folder("Destination")["id"]
        self.build_topic("build-topic")
        self.committed(self.on())
        self.stages({"stage_id": "build", "name": "Build"})
        number = self.add("Work", section="now", size="small")
        self.committed(self.command("pipeline.piece_start",
                                    {"numbers": [number], "topic_id": "build-topic", "stage_id": "build"},
                                    target={"workspace_id": "w1"}))
        signals = self.changes()
        for ids in ([], ["t1", "t1"], ["t1"] * 101, "t1"):
            self.rejected(self.place(ids, dest), "INVALID_ARGUMENT")
        self.rejected(self.place(["t1"], None, "alias"), "INVALID_ARGUMENT")
        self.rejected(self.place(["t1"], dest, {"mode": 1}), "INVALID_ARGUMENT")
        self.rejected(self.place(["t1"], outside), "FOLDER_NOT_FOUND")
        self.rejected(self.place(["t1", "missing"], dest), "FOLDER_TOPIC_NOT_FOUND")
        self.rejected(self.place(["t1"], dest, actor="outsider"), "FORBIDDEN")
        for mode in ("move", "alias", "unalias"):
            refusal = self.place(["t1", "build-topic"], dest, mode)
            self.rejected(refusal, "BUILD_TOPIC")
            self.assertEqual(refusal["error"]["message"], "Build topics file themselves when their item ships")
        self.assertEqual(self.entries(), set())
        self.assertEqual(self.changes(), signals)
        target = {"topic_id": "build-topic"}
        version = self.store.view("owner", "topic", target)["topic"]["version"]
        self.committed(self.command("topic.update", {"state": "done"}, target=target, expected={"topic_revision": version}))
        self.committed(self.place(["t1", "build-topic"], dest))
        self.assertEqual(self.entries(), {(dest, "t1", 0), (dest, "build-topic", 0)})

    def test_place_undo_is_scoped_and_detects_later_writes_even_after_an_aba(self):
        self.build_topic("t2")
        dest = self.folder("Destination")["id"]
        other = self.folder("Other")["id"]
        self.committed(self.place(["t1"], dest, "alias", op="old-alias"))
        self.rejected(self.undo_place("old-alias", actor="agent-b"), "FORBIDDEN")
        self.committed(self.place(["t2"], other, "alias"))
        self.committed(self.undo_place("old-alias"))
        self.assertEqual(self.entries(), {(other, "t2", 1)})

        self.committed(self.place(["t1", "t2"], dest, op="move-two"))
        self.committed(self.place(["t2"], other))
        self.committed(self.place(["t2"], dest))
        before, signals = self.entries(), self.changes()
        self.rejected(self.undo_place("move-two"), "REVISION_CONFLICT")
        self.assertEqual(self.entries(), before)
        self.assertEqual(self.changes(), signals)

    def test_create_with_selection_undo_restores_each_home_and_preserves_other_aliases(self):
        self.build_topic("t2")
        prior = self.folder("Prior", topic_ids=["t1"])
        alias = self.folder("Alias")
        self.committed(self.place(["t1", "t2"], alias["id"], "alias"))
        before = self.entries()
        result = self.committed(self.create("New folder", topic_ids=["t1", "t2"], op="selection-create"))
        folder = result["folder"]
        self.assertEqual(result["undo"], {"operation_id": "selection-create"})
        self.assertEqual([row["before"]["home"] for row in result["changes"]], [prior["id"], None])
        self.committed(self.change_folder("rename", folder, name="Renamed"))
        self.rejected(self.undo_place("selection-create", actor="agent-b"), "FORBIDDEN")
        undone = self.undo_place("selection-create", op="undo-creation")
        self.committed(undone)
        self.assertEqual(self.undo_place("selection-create", op="undo-creation"), undone)
        self.assertEqual(self.entries(), before)
        self.assertEqual(self.sql("SELECT id FROM topic_folders WHERE id=?", (folder["id"],)), [])

    def test_create_with_selection_undo_leaves_a_folder_used_by_someone_else(self):
        self.build_topic("t2")
        folder = self.folder("New folder", topic_ids=["t1"], op="selection-create")
        self.committed(self.place(["t2"], folder["id"], "alias"))
        before, signals = self.entries(), self.changes()
        self.rejected(self.undo_place("selection-create"), "REVISION_CONFLICT")
        self.assertEqual(self.entries(), before)
        self.assertEqual(self.changes(), signals)

    def test_undo_empty_folder_creation_is_actor_scoped_and_replays_once(self):
        parent = self.folder("Parent")
        result = self.committed(self.create("New folder", parent_id=parent["id"], op="create-empty"))
        folder = result["folder"]
        self.assertEqual(result["undo"], {"operation_id": "create-empty"})
        self.assertEqual(result["changes"], [])
        self.committed(self.change_folder("rename", folder, name="Renamed"))
        self.rejected(self.undo_place("create-empty", actor="agent-b"), "FORBIDDEN")
        undone = self.undo_place("create-empty", op="undo-empty")
        self.assertEqual(self.committed(undone)["changes"], [])
        self.assertEqual(self.undo_place("create-empty", op="undo-empty"), undone)
        self.assertEqual(self.sql("SELECT id FROM topic_folders WHERE parent_id=?", (parent["id"],)), [])
        self.assertEqual(self.changes()[-1], ("workspace", "w1", "folder", folder["id"], 3))

    def test_undo_empty_folder_creation_preserves_later_topics_and_children(self):
        parent = self.folder("Parent")
        used = self.folder("Used", parent_id=parent["id"], op="create-for-topic")
        nested = self.folder("Holds a folder", parent_id=parent["id"], op="create-for-child")
        self.committed(self.place(["t1"], used["id"], actor="agent-b"))
        child = self.folder("Child", parent_id=nested["id"], actor="agent-b")
        before, signals = self.entries(), self.changes()
        self.rejected(self.undo_place("create-for-topic"), "REVISION_CONFLICT")
        self.rejected(self.undo_place("create-for-child"), "REVISION_CONFLICT")
        self.assertEqual(self.entries(), before)
        self.assertEqual(self.changes(), signals)
        self.assertEqual(self.sql("SELECT parent_id FROM topic_folders WHERE id=?", (child["id"],)), [(nested["id"],)])

    def test_place_undo_checks_folder_delete_and_create_with_topics(self):
        self.build_topic("t2")
        home = self.folder("Home", topic_ids=["t1"])
        dest = self.folder("Destination")
        other = self.folder("Other")
        self.committed(self.place(["t1"], dest["id"], op="move-from-home"))
        self.committed(self.change_folder("delete", home))
        self.rejected(self.undo_place("move-from-home"), "REVISION_CONFLICT")
        self.committed(self.place(["t1", "t2"], other["id"], "alias", op="alias-two"))
        self.folder("New home", topic_ids=["t2"])
        self.rejected(self.undo_place("alias-two"), "REVISION_CONFLICT")
        self.assertIn((other["id"], "t1", 1), self.entries())
        self.committed(self.place(["t1"], dest["id"], "alias"))
        self.committed(self.place(["t1"], other["id"], "unalias", op="remove-t1-alias"))
        self.committed(self.change_folder("delete", dest))
        self.rejected(self.undo_place("remove-t1-alias"), "REVISION_CONFLICT")
