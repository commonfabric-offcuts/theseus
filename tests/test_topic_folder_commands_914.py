from __future__ import annotations

import sqlite3

from aim_next.contract import LIMITS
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

    def undo_edit(self, forward_id, *, actor="owner", workspace="w1", op=None):
        return self.command("folder.edit_undo", {}, target={"workspace_id": workspace, "operation_id": forward_id},
                            actor=actor, op=op)

    def test_rename_undo_restores_the_full_name_and_checks_the_revision(self):
        original = self.folder("Original " + "x" * 295)
        rename = self.change_folder("rename", original, name="Updated", op="rename-first")
        changed = self.committed(rename)
        self.assertEqual(changed["previous_name"], original["name"])
        self.assertEqual(changed["undo"], {"operation_id": "rename-first"})
        self.rejected(self.undo_edit("rename-first", actor="agent-b"), "FORBIDDEN")
        undo = self.undo_edit("rename-first", op="undo-rename")
        self.assertEqual(self.committed(undo)["folder"], dict(original, revision=3))
        self.assertEqual(self.undo_edit("rename-first", op="undo-rename"), undo)
        self.rejected(self.undo_edit("rename-first"), "REVISION_CONFLICT")
        again = self.committed(self.change_folder("rename", original, revision=3, name="Recent", op="rename-later"))
        self.committed(self.change_folder("rename", again["folder"], name="Concurrent"))
        self.rejected(self.undo_edit("rename-later"), "REVISION_CONFLICT")
        self.assertEqual(self.sql("SELECT name FROM topic_folders"), [("Concurrent",)])

    def test_delete_undo_restores_tree_homes_and_aliases(self):
        for topic in ("t2", "t3", "t4"):
            self.build_topic(topic)
        parent = self.folder("Parent")["id"]
        other = self.folder("Other home", topic_ids=["t4"])["id"]
        self.folder("Before", parent_id=parent)
        folder = self.folder("Folder to restore", parent_id=parent, topic_ids=["t3", "t1", "t2"])
        self.folder("After", parent_id=parent)
        for name in ("First child", "Second child"):
            self.folder(name, parent_id=folder["id"])
        self.committed(self.place(["t4"], folder["id"], "alias"))
        self.committed(self.place(["t1", "t4"], parent, "alias"))
        self.committed(self.place(["t1"], other, "alias"))
        def rows():
            return self.sql("SELECT id,parent_id,name,position,created_by,created_ms FROM topic_folders ORDER BY id")
        tree, entries = rows(), self.entries()
        delete = self.change_folder("delete", folder, op="delete-restore")
        result = self.committed(delete)
        self.assertEqual(result["undo"], {"operation_id": "delete-restore"})
        self.assertEqual(result["topics_moved"], 3)
        self.assertEqual(result["children_moved"], 2)
        self.assertEqual(self.change_folder("delete", folder, op="delete-restore"), delete)
        self.rejected(self.undo_edit("delete-restore", actor="agent-b"), "FORBIDDEN")
        undo = self.undo_edit("delete-restore", op="restore-contents")
        restored = self.committed(undo)
        self.assertEqual(restored["folder"], dict(folder, revision=3))
        self.assertEqual(self.undo_edit("delete-restore", op="restore-contents"), undo)
        self.assertEqual(self.entries(), entries)
        self.assertEqual(rows(), tree)
        self.assertEqual(self.sql("PRAGMA foreign_key_check"), [])
        self.committed(self.change_folder("delete", restored["folder"], op="deleted-again"))
        self.rejected(self.undo_edit("delete-restore"), "REVISION_CONFLICT")
        self.committed(self.undo_edit("deleted-again"))
        self.assertEqual(self.entries(), entries)

    def test_delete_undo_refuses_if_a_lifted_topic_was_moved_and_returned(self):
        target = self.folder("Root folder", topic_ids=["t1"])
        child = self.folder("Lifted child", parent_id=target["id"])
        other = self.folder("Other folder")
        self.committed(self.change_folder("delete", target, op="delete-root"))
        self.committed(self.place(["t1"], other["id"]))
        self.committed(self.place(["t1"], None))
        rows, signals = self.folder_locations(None), self.changes()
        self.rejected(self.undo_edit("delete-root"), "REVISION_CONFLICT")
        self.assertEqual(self.entries(), set())
        self.assertEqual(self.folder_locations(None), rows)
        self.assertIn((child["id"], other["position"] + 1, 2), rows)
        self.assertEqual(self.changes(), signals)

    def test_delete_undo_checks_the_original_slot_and_preserves_existing_ties(self):
        first = self.folder("First")
        last = self.folder("Last")
        with sqlite3.connect(self.path) as db:
            db.execute("UPDATE topic_folders SET position=? WHERE id=?", (first["position"], last["id"]))
        last["position"] = first["position"]
        rows = self.folder_locations(None)
        self.committed(self.change_folder("delete", last, op="delete-tied"))
        restored = self.committed(self.undo_edit("delete-tied"))["folder"]
        self.assertEqual([(folder_id, position) for folder_id, position, _ in self.folder_locations(None)],
                         [(folder_id, position) for folder_id, position, _ in rows])

        self.committed(self.change_folder("delete", restored, op="delete-later"))
        self.committed(self.change_folder("delete", first))
        self.folder("Occupies the original slot")
        rows, signals = self.folder_locations(None), self.changes()
        self.rejected(self.undo_edit("delete-later"), "REVISION_CONFLICT")
        self.assertEqual(self.folder_locations(None), rows)
        self.assertEqual(self.changes(), signals)

    def test_delete_undo_refuses_if_lifted_subtree_has_grown_too_deep(self):
        target = self.folder("Root folder", topic_ids=["t1"])
        child = self.folder("Lifted child", parent_id=target["id"])
        self.committed(self.change_folder("delete", target, op="delete-for-depth"))
        parent = child["id"]
        for level in range(7):
            parent = self.folder(f"Level {level}", parent_id=parent)["id"]
        rows, signals = self.folder_locations(None), self.changes()
        self.rejected(self.undo_edit("delete-for-depth"), "REVISION_CONFLICT")
        self.assertEqual(self.entries(), set())
        self.assertEqual(self.folder_locations(None), rows)
        self.assertEqual(self.changes(), signals)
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

    def place(self, topic_ids, dest, mode="move", *, actor="owner", workspace="w1", op=None, **selection):
        return self.command("folder.place", dict(selection, topic_ids=topic_ids, dest=dest, mode=mode),
                            target={"workspace_id": workspace}, actor=actor, op=op)

    def undo_place(self, forward_id, *, actor="owner", workspace="w1", op=None):
        return self.command("folder.place_undo", {}, target={"workspace_id": workspace, "operation_id": forward_id},
                            actor=actor, op=op)

    def prepare_folder_opening(self, topic, folder, *, prepared):
        if prepared:
            self.committed(self.command("draft.save", {
                "source_ref": {"kind": "new_topic", "id": topic, "workspace_id": "w1"},
                "topic_id": topic, "generation": topic, "body": "First words",
                "opening": {"workspace_id": "w1", "title": "Field notes", "folder_id": folder},
            }, {"draft_id": topic}, {"draft_revision": 0}))
            self.committed(self.command("submission.prepare", {
                "draft_id": topic, "submission_id": topic, "send_operation_id": "publish-" + topic,
            }, {"topic_id": topic}, {"draft_revision": 1}))
            return lambda: self.command("topic.create_and_send", {"submission_id": topic},
                                        {"topic_id": topic}, op="publish-" + topic)
        self.committed(self.command("opening.save", {
            "workspace_id": "w1", "topic_id": topic, "title": "Field notes",
            "participants": [], "body": "", "attachments": [], "folder_id": folder,
        }, {"opening_id": topic}, {"opening_revision": 0}))
        saved = self.store.view("owner", "opening", {"opening_id": topic})
        self.assertEqual(saved["opening"]["folder_id"], folder)
        return lambda: self.command("opening.publish", {}, {"opening_id": topic},
                                    {"opening_revision": 1}, op="publish-" + topic)

    def test_new_topic_appears_in_its_folder_at_publication_and_undo_keeps_the_topic(self):
        folder = self.folder("Fieldwork")["id"]
        for prepared in (True, False):
            topic = "t-folder-" + str(prepared)
            with self.subTest(prepared=prepared):
                publish = self.prepare_folder_opening(topic, folder, prepared=prepared)
                signals = self.changes()
                receipt = publish()
                result = self.committed(receipt)
                self.assertEqual(publish(), receipt)
                folder_items = self.store.view("owner", "workspace_topics", {"workspace_id": "w1", "folder_id": folder})
                self.assertEqual(next(row for row in folder_items["items"] if row["id"] == topic)["home"], folder)
                root_items = self.store.view("owner", "workspace_topics", {"workspace_id": "w1", "scope": "root"})
                self.assertNotIn(topic, [row["id"] for row in root_items["items"]])
                placement = result["placement"]
                self.assertEqual(placement["changes"], [{
                    "topic_id": topic, "revision": 1, "before": {"home": None, "alias": False},
                    "after": {"home": folder, "alias": False},
                }])
                added = self.changes()[len(signals):]
                self.assertEqual([row[:4] for row in added], [("workspace", "w1", "folder", "placements")])
                self.assertIn({"kind": "folder", "id": "placements", "version": added[0][4]}, receipt["affected"])
                operation = placement["undo"]["operation_id"]
                self.rejected(self.undo_place(operation, actor="agent-b"), "FORBIDDEN")
                self.committed(self.undo_place(operation))
                self.rejected(self.undo_place(operation), "REVISION_CONFLICT")
                root_items = self.store.view("owner", "workspace_topics", {"workspace_id": "w1", "scope": "root"})
                self.assertIn(topic, [row["id"] for row in root_items["items"]])
                self.assertEqual(self.sql("SELECT id FROM messages WHERE topic_id=?", (topic,)),
                                 [(result["message_id"],)] if prepared else [])

    def test_opening_refuses_a_folder_that_is_gone_or_in_another_outcome(self):
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Outside"}))
        outside = self.committed(self.create_in("w2", "Other outcome"))["folder"]["id"]
        for prepared in (True, False):
            local = self.folder("Soon gone")
            cases = [("elsewhere", outside), ("removed", local["id"])]
            publications = [(name, self.prepare_folder_opening("t-" + name + str(prepared), folder, prepared=prepared))
                            for name, folder in cases]
            self.committed(self.change_folder("delete", local))
            signals = self.changes()
            for name, publish in publications:
                with self.subTest(prepared=prepared, folder=name):
                    self.rejected(publish(), "FOLDER_NOT_FOUND")
                    topic = "t-" + name + str(prepared)
                    self.assertEqual(self.sql("SELECT id FROM topics WHERE id=?", (topic,)), [])
                    self.assertEqual(self.sql("SELECT id FROM messages WHERE topic_id=?", (topic,)), [])
                    if not prepared:
                        opening = self.store.view("owner", "opening", {"opening_id": topic})
                        self.assertEqual(opening["opening"]["state"], "open")
            self.assertEqual(self.changes(), signals)

    def undo_move(self, forward_id, *, actor="owner", workspace="w1", op=None):
        return self.command("folder.move_undo", {}, target={"workspace_id": workspace, "operation_id": forward_id},
                            actor=actor, op=op)

    def folder_locations(self, parent):
        return self.sql("SELECT id,position,revision FROM topic_folders WHERE workspace_id='w1' "
                        "AND parent_id IS ? ORDER BY position,id", (parent,))

    def test_drag_count_of_folder_subtree_deduplicates_aliases(self):
        parent = self.folder("Parent", topic_ids=["t1"])
        child = self.folder("Child", parent_id=parent["id"])
        elsewhere = self.folder("Elsewhere")
        self.committed(self.place(["t1"], child["id"], "alias"))
        self.committed(self.place(["t1"], elsewhere["id"], "alias"))
        def count(folder, actor="owner"):
            return self.store.view(actor, "folder_topic_count", {"workspace_id": "w1", "folder_id": folder["id"]})
        self.assertEqual(count(parent)["topic_count"], 1)
        self.assertEqual(count(parent)["revision"], parent["revision"])
        self.assertEqual(count(child)["topic_count"], 1)
        self.assertEqual(count(parent, "outsider")["error"]["code"], "FORBIDDEN")
        moved = self.committed(self.change_folder("move", child, parent_id=elsewhere["id"]))["folder"]
        self.assertEqual(count(parent)["topic_count"], 1)
        self.assertEqual(count(elsewhere)["topic_count"], 1)
        self.assertEqual(count(moved)["revision"], moved["revision"])

    def test_folder_move_preserves_contents_and_undo_restores_sibling_positions(self):
        parent = self.folder("New parent")["id"]
        first = self.folder("First", parent_id=parent)
        second = self.folder("Second", parent_id=parent)
        moved = self.folder("To move", topic_ids=["t1"])
        child = self.folder("Child", parent_id=moved["id"])
        self.committed(self.place(["t1"], first["id"], "alias"))
        before, contents, signals = self.folder_locations(None), self.entries(), self.changes()
        request = {"parent_id": parent, "before_id": first["id"], "op": "move-tree", "actor": "agent-b"}
        receipt = self.change_folder("move", moved, **request)
        result = self.committed(receipt)
        self.assertEqual(self.change_folder("move", moved, **request), receipt)
        self.assertEqual(self.folder_locations(parent), [(moved["id"], 1, 2), (first["id"], 2, 2), (second["id"], 3, 2)])
        self.assertEqual(self.folder_locations(moved["id"]), [(child["id"], 1, 1)])
        self.assertEqual(self.entries(), contents)
        self.assertEqual(result["undo"], {"operation_id": "move-tree"})
        self.assertEqual(self.changes()[len(signals):],
                         [("workspace", "w1", "folder", row["id"], 2) for row in (moved, first, second)])
        self.rejected(self.undo_move("move-tree"), "FORBIDDEN")

        undo = self.undo_move("move-tree", actor="agent-b", op="undo-tree")
        restored = self.committed(undo)["folder"]
        self.assertEqual(restored["position"], moved["position"])
        self.assertEqual(self.folder_locations(None),
                         [(folder_id, position, 3 if folder_id == moved["id"] else revision)
                          for folder_id, position, revision in before])
        self.assertEqual(self.folder_locations(parent), [(first["id"], 1, 3), (second["id"], 2, 3)])
        self.assertEqual(self.entries(), contents)
        self.assertEqual(self.undo_move("move-tree", actor="agent-b", op="undo-tree"), undo)
        self.rejected(self.undo_move("move-tree", actor="agent-b"), "REVISION_CONFLICT")

    def test_folder_move_reorders_with_ties_then_appends_at_root(self):
        parent = self.folder("Parent")["id"]
        siblings = sorted([self.folder(name, parent_id=parent) for name in ("A", "B", "C")], key=lambda row: row["id"])
        first, second, last = siblings
        with sqlite3.connect(self.path) as db:
            db.execute("UPDATE topic_folders SET position=1 WHERE parent_id=?", (parent,))
        self.rejected(self.change_folder("move", first, parent_id=parent, before_id=second["id"]), "INVALID_ARGUMENT")
        earlier = self.committed(self.change_folder("move", last, parent_id=parent, before_id=second["id"]))["folder"]
        self.assertEqual([row[0] for row in self.folder_locations(parent)], [first["id"], last["id"], second["id"]])
        root = self.committed(self.change_folder("move", earlier, parent_id=None))["folder"]
        self.assertEqual(self.folder_locations(None)[-1], (root["id"], root["position"], root["revision"]))
        self.assertIsNone(root["parent_id"])
        self.rejected(self.change_folder("move", root, parent_id=None), "INVALID_ARGUMENT")

    def test_folder_move_refusals_leave_placement_and_signals_unchanged(self):
        moving = self.folder("Moving folder")
        child = self.folder("Child", parent_id=moving["id"])["id"]
        self.folder("Grandchild", parent_id=child)
        parent = None
        for position in range(6):
            parent = self.folder("Destination %d" % position, parent_id=parent)["id"]
        signals = self.changes()
        for args, code in (
            ({"parent_id": moving["id"]}, "FOLDER_CYCLE"),
            ({"parent_id": child}, "FOLDER_CYCLE"),
            ({"parent_id": parent}, "FOLDER_DEPTH"),
            ({"parent_id": None, "before_id": child}, "INVALID_ARGUMENT"),
            ({"parent_id": None, "revision": 0}, "REVISION_CONFLICT"),
            ({"parent_id": None, "actor": "outsider"}, "FORBIDDEN"),
        ):
            with self.subTest(args=args):
                self.rejected(self.change_folder("move", moving, **args), code)
        self.assertEqual(self.changes(), signals)
        self.assertIn((moving["id"], moving["position"], 1), self.folder_locations(None))

    def test_folder_move_undo_refuses_a_later_move_or_an_invalid_old_parent(self):
        old_parent = self.folder("Old parent")
        folder = self.folder("Child", parent_id=old_parent["id"])
        outside = self.folder("Outside")
        moved = self.committed(self.change_folder("move", folder, parent_id=outside["id"], op="first-move"))["folder"]
        self.committed(self.change_folder("move", moved, parent_id=None, op="second-move"))
        self.rejected(self.undo_move("first-move"), "REVISION_CONFLICT")
        self.committed(self.change_folder("move", outside, parent_id=moved["id"]))
        signals = self.changes()
        self.rejected(self.undo_move("second-move"), "REVISION_CONFLICT")
        self.assertEqual(self.changes(), signals)

        self.committed(self.change_folder("delete", old_parent))
        folder = self.folder("Other child", parent_id=moved["id"])
        self.committed(self.change_folder("move", folder, parent_id=None, op="leave-parent"))
        parent_now = self.committed(self.change_folder("rename", moved, revision=3, name="Parent before deletion"))["folder"]
        self.committed(self.change_folder("delete", parent_now))
        signals = self.changes()
        self.rejected(self.undo_move("leave-parent"), "REVISION_CONFLICT")
        self.assertEqual(self.changes(), signals)

    def test_folder_move_rejects_a_subtree_beyond_the_folder_row_cap(self):
        moving = self.folder("Wide folder")
        destination = self.folder("New parent")
        with sqlite3.connect(self.path) as db:
            db.executemany("INSERT INTO topic_folders VALUES (?,'w1',?,'Child',?,1,'owner',0)",
                           [(f"f-wide-{position}", moving["id"], position)
                            for position in range(LIMITS["folder_tree_rows"])])
        signals = self.changes()
        self.rejected(self.change_folder("move", moving, parent_id=destination["id"]), "INVALID_ARGUMENT")
        self.assertEqual(self.changes(), signals)
        self.assertEqual(self.folder_locations(destination["id"]), [])

    def test_folder_move_undo_cannot_overwrite_shifted_siblings_or_a_closed_outcome(self):
        parent = self.folder("Parent")["id"]
        sibling = self.folder("Sibling", parent_id=parent)
        moving = self.folder("Moving")
        moved = self.committed(self.change_folder("move", moving, parent_id=parent,
                                                  before_id=sibling["id"], op="shift-sibling"))["folder"]
        self.committed(self.change_folder("rename", sibling, revision=2, name="Updated sibling"))
        placements, signals = self.folder_locations(parent), self.changes()
        self.rejected(self.undo_move("shift-sibling"), "REVISION_CONFLICT")
        self.assertEqual(self.folder_locations(parent), placements)
        revision = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        self.committed(self.command("outcome.end_set", {"state": "archived"}, {"workspace_id": "w1"},
                                    {"workspace_revision": revision}))
        self.rejected(self.change_folder("move", moved, parent_id=None, actor="agent-b"), "OUTCOME_ARCHIVED")
        self.rejected(self.undo_move("shift-sibling"), "OUTCOME_ARCHIVED")
        self.assertEqual(self.changes(), signals)

    def test_folder_move_undo_refuses_when_the_original_parent_is_now_too_deep(self):
        old_parent = self.folder("Old parent")
        moving = self.folder("Moving", parent_id=old_parent["id"])
        self.committed(self.change_folder("move", moving, parent_id=None, op="leave-old-branch"))
        deepest = None
        for level in range(7):
            deepest = self.folder("Level %d" % level, parent_id=deepest)["id"]
        self.committed(self.change_folder("move", old_parent, parent_id=deepest))
        rows, signals = self.folder_locations(None), self.changes()
        self.rejected(self.undo_move("leave-old-branch"), "REVISION_CONFLICT")
        self.assertEqual(self.folder_locations(None), rows)
        self.assertEqual(self.changes(), signals)

    def entries(self):
        return set(self.sql("SELECT folder_id,topic_id,alias FROM folder_entries"))

    def test_mixed_place_and_create_undo_restore_folder_positions_and_topic_home(self):
        home = self.folder("Home", topic_ids=["t1"])
        first = self.folder("First", parent_id=home["id"])
        second = self.folder("Second", parent_id=home["id"])
        child = self.folder("Child", parent_id=first["id"])
        dest = self.folder("Destination")
        self.committed(self.place(["t1"], dest["id"], "alias"))
        folder_ids = [second["id"], child["id"], first["id"]]
        for create in (False, True):
            with self.subTest(create=create):
                operation = "create-mixed" if create else "place-mixed"
                before = self.entries()
                old_rows = self.folder_locations(home["id"])
                kind = "folder.create" if create else "folder.place"
                destination = {"name": "New destination"} if create else {"dest": dest["id"], "mode": "move"}
                args = dict(destination, topic_ids=["t1"], folder_ids=folder_ids)
                target = {"workspace_id": "w1"}
                receipt = self.command(kind, args, target, op=operation)
                result = self.committed(receipt)
                self.assertEqual(receipt, self.command(kind, args, target, op=operation))
                self.assertEqual([change["folder_id"] for change in result["folder_changes"]],
                                 [second["id"], first["id"]])
                self.assertEqual([row[0] for row in self.folder_locations(result["dest"])],
                                 [second["id"], first["id"]])
                self.assertEqual(self.folder_locations(first["id"]), [(child["id"], child["position"], 1)])
                self.assertIn((result["dest"], "t1", 0), self.entries())
                undo = self.undo_place(result["undo"]["operation_id"], op="undo-" + operation)
                self.assertEqual(self.committed(undo)["undo_of"], operation)
                self.assertEqual(undo, self.undo_place(operation, op="undo-" + operation))
                self.assertEqual(self.entries(), before)
                self.assertEqual([row[:2] for row in self.folder_locations(home["id"])],
                                 [row[:2] for row in old_rows])
                if create:
                    self.assertFalse(self.sql("SELECT id FROM topic_folders WHERE id=?", (result["dest"],)))

    def test_mixed_place_refusals_leave_topics_folders_and_change_rows_untouched(self):
        parent = self.folder("Parent")["id"]
        child = self.folder("Child", parent_id=parent)["id"]
        self.committed(self.command("workspace.create", {"id": "other", "title": "Other", "purpose": "Test"}))
        outside = self.committed(self.create_in("other", "Outside"))["folder"]["id"]
        deepest = None
        for level in range(LIMITS["folder_depth"] - 1):
            deepest = self.folder("Depth %d" % level, parent_id=deepest)["id"]
        before = self.sql("SELECT id,parent_id,revision FROM topic_folders ORDER BY id")
        entries, changes = self.entries(), self.changes()
        for dest, mode, folders, code in (
                (parent, "move", [parent], "FOLDER_CYCLE"),
                (child, "move", [parent], "FOLDER_CYCLE"),
                (child, "move", [outside], "FOLDER_NOT_FOUND"),
                (child, "alias", [parent], "INVALID_ARGUMENT"),
                (child, "unalias", [parent], "INVALID_ARGUMENT"),
                (deepest, "move", [parent], "FOLDER_DEPTH"),
                (child, "move", ["extra-" + str(n) for n in range(LIMITS["folder_topic_ids"])], "INVALID_ARGUMENT"),
        ):
            with self.subTest(dest=dest, mode=mode, code=code):
                self.rejected(self.place(["t1"], dest, mode, folder_ids=folders), code)
        self.rejected(self.create("Nested into itself", parent_id=child, folder_ids=[parent], topic_ids=["t1"]),
                      "FOLDER_CYCLE")
        self.rejected(self.create("Too deep", parent_id=deepest, folder_ids=[child], topic_ids=["t1"]), "FOLDER_DEPTH")
        self.assertEqual(self.sql("SELECT id,parent_id,revision FROM topic_folders ORDER BY id"), before)
        self.assertEqual(self.entries(), entries)
        self.assertEqual(self.changes(), changes)

    def test_folder_only_place_counts_all_moved_subtrees_together(self):
        first, second = [self.folder(name)["id"] for name in ("First", "Second")]
        dest = self.folder("Destination")["id"]
        cap = LIMITS["folder_tree_rows"]
        with sqlite3.connect(self.path) as db:
            db.executemany("INSERT INTO topic_folders VALUES (?,'w1',?,'Child',?,1,'owner',0)",
                           [(f"child-{position}", first if position % 2 else second, position)
                            for position in range(cap - 1)])
        before = self.changes()
        self.rejected(self.place([], dest, folder_ids=[first, second]), "INVALID_ARGUMENT")
        self.assertEqual(self.folder_locations(dest), [])
        self.assertEqual(self.changes(), before)
        with sqlite3.connect(self.path) as db:
            db.execute("DELETE FROM topic_folders WHERE id='child-0'")
        placed = self.committed(self.command("folder.place", {"folder_ids": [first, second], "dest": dest,
                                                               "mode": "move"}, {"workspace_id": "w1"}))
        self.assertEqual([row[0] for row in self.folder_locations(dest)], [first, second])
        self.committed(self.undo_place(placed["undo"]["operation_id"]))
        self.assertEqual(self.folder_locations(dest), [])

    def test_mixed_undo_refuses_a_cycle_from_restoring_two_parents_together(self):
        old_first, old_second = [self.folder(name) for name in ("First parent", "Second parent")]
        first = self.folder("First", parent_id=old_first["id"])["id"]
        second = self.folder("Second", parent_id=old_second["id"])["id"]
        dest = self.folder("Destination")["id"]
        self.committed(self.place(["t1"], dest, folder_ids=[first, second], op="move-together"))
        self.committed(self.change_folder("move", old_first, parent_id=second))
        self.committed(self.change_folder("move", old_second, parent_id=first))
        before, entries, signals = self.folder_locations(dest), self.entries(), self.changes()
        self.rejected(self.undo_place("move-together"), "REVISION_CONFLICT")
        self.assertEqual(self.folder_locations(dest), before)
        self.assertEqual(self.entries(), entries)
        self.assertEqual(self.changes(), signals)

    def test_mixed_undo_refuses_if_a_moved_folder_changes_or_created_folder_gets_a_child(self):
        first = self.folder("First")
        second = self.folder("Second")
        move = self.committed(self.create("Wrapper", topic_ids=["t1"], folder_ids=[first["id"], second["id"]],
                                          op="create-wrapper"))
        self.folder("Added later", parent_id=move["dest"])
        same = self.committed(self.place([], move["dest"], folder_ids=[second["id"]]))
        self.assertIsNone(same["undo"])
        before, entries, changes = self.folder_locations(move["dest"]), self.entries(), self.changes()
        self.rejected(self.undo_place("create-wrapper"), "REVISION_CONFLICT")
        self.assertEqual(self.folder_locations(move["dest"]), before)
        self.assertEqual(self.entries(), entries)
        self.assertEqual(self.changes(), changes)

        dest = self.folder("Destination")["id"]
        self.committed(self.place(["t1"], dest, folder_ids=[first["id"]], op="mixed-place"))
        self.committed(self.change_folder("rename", first, revision=3, name="Changed later"))
        before, entries, changes = self.folder_locations(dest), self.entries(), self.changes()
        self.rejected(self.undo_place("mixed-place"), "REVISION_CONFLICT")
        self.assertEqual(self.folder_locations(dest), before)
        self.assertEqual(self.entries(), entries)
        self.assertEqual(self.changes(), changes)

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
