from __future__ import annotations

import json
from unittest import mock

from aim_next import Store
from aim_next.contract import Refusal
from test_agent_verbs import AgentVerbCase


class FolderCLICase(AgentVerbCase):
    def receipt(self, kind, *args, actor="agent-b", exit_code=0):
        code, output, error = self.run_cli(*args, "--json", actor=actor)
        self.assertEqual(code, exit_code, (output, error))
        receipt = next((row for row in map(json.loads, output.splitlines())
                        if row.get("kind") == kind), None)
        self.assertIsNotNone(receipt, (kind, output, error))
        return receipt

    def entries(self, topic):
        return set(self.sql("SELECT folder_id,alias FROM folder_entries WHERE topic_id=?", (topic,)))

    def create_folder(self, name, **args):
        return self.committed(self.command("folder.create", dict(args, name=name),
                                          {"workspace_id": "w1"}))["folder"]["id"]

    def place(self, mode, dest):
        return self.committed(self.command("folder.place", {"topic_ids": ["t1"], "dest": dest, "mode": mode},
                                          {"workspace_id": "w1"}))

    def test_member_can_create_rename_delete_and_place_through_cli(self):
        create = ("folder", "new", "w1", "Rails", "--topic", "t1", "--operation", "create-rails")
        first = self.receipt("folder.create", *create)
        self.assertEqual(self.receipt("folder.create", *create), first)
        rails = self.committed(first)["folder"]
        self.assertEqual((rails["revision"], rails["created_by"]), (1, "agent-b"))
        home = rails["id"]
        alias = self.committed(self.receipt("folder.create", "folder", "new", "w1", "Side",
                                          "--parent", home))["folder"]
        self.assertEqual(alias["parent_id"], home)
        side = alias["id"]

        for verb, option, dest, entries in (
            ("alias", "--to", side, {(home, 0), (side, 1)}),
            ("unalias", "--from", side, {(home, 0)}),
            ("move", "--to", side, {(side, 0)}),
        ):
            with self.subTest(verb=verb):
                self.committed(self.receipt("folder.place", "folder", verb, "w1", "t1", option, dest))
                self.assertEqual(self.entries("t1"), entries)

        renamed = self.receipt("folder.rename", "folder", "rename", "w1", side, "Renamed", "--expected", "1")
        self.assertEqual(self.committed(renamed)["folder"]["name"], "Renamed")
        self.rejected(self.receipt("folder.delete", "folder", "delete", "w1", side,
                                  "--expected", "1", exit_code=2), "REVISION_CONFLICT")
        self.committed(self.receipt("folder.delete", "folder", "delete", "w1", side, "--expected", "2"))
        self.assertEqual(self.entries("t1"), {(home, 0)})
        self.committed(self.receipt("folder.place", "folder", "move", "w1", "t1", "--root"))
        self.assertEqual(self.entries("t1"), set())

    def test_topic_participation_does_not_grant_outcome_folder_access(self):
        self.participation("outsider", True)
        rails = self.create_folder("Rails")
        for kind, args in (
            ("folder.create", ("new", "w1", "Outside")),
            ("folder.place", ("move", "w1", "t1", "--to", rails)),
            ("folder.place", ("alias", "w1", "t1", "--to", rails)),
            ("folder.place", ("unalias", "w1", "t1", "--from", rails)),
            ("folder.rename", ("rename", "w1", rails, "Outside", "--expected", "1")),
            ("folder.delete", ("delete", "w1", rails, "--expected", "1")),
        ):
            with self.subTest(verb=args[0]):
                self.rejected(self.receipt(kind, "folder", *args, actor="outsider", exit_code=2), "FORBIDDEN")
        self.assertEqual(self.sql("SELECT name FROM topic_folders"), [("Rails",)])
        self.assertEqual(self.entries("t1"), set())

    def test_agent_can_move_and_undo_a_folder_through_cli(self):
        parent = self.create_folder("Destination")
        before = self.create_folder("Sibling", parent_id=parent)
        moving = self.create_folder("Move me", topic_ids=["t1"])
        command = ("folder", "move", "w1", "--folder", moving, "--to", parent,
                   "--before", before, "--expected", "1", "--operation", "cli-move-a-folder")
        moved = self.receipt("folder.move", *command)
        self.assertEqual(self.receipt("folder.move", *command), moved)
        self.assertEqual(self.committed(moved)["folder"]["parent_id"], parent)
        self.assertEqual(self.entries("t1"), {(moving, 0)})
        self.rejected(self.receipt("folder.move", "folder", "move", "w1", "--folder", moving,
                                   "--root", "--expected", "1", exit_code=2), "REVISION_CONFLICT")
        undone = self.receipt("folder.move_undo", "folder", "undo-move", "w1", "cli-move-a-folder")
        self.assertIsNone(self.committed(undone)["folder"]["parent_id"])
        code, output, error = self.run_cli("folder", "move", "w1", "t1", "--folder", moving,
                                           "--root", "--expected", "3", actor="agent-b")
        self.assertEqual(code, 2, (output, error))
        self.assertEqual(self.entries("t1"), {(moving, 0)})

    def test_cli_start_copies_the_home_and_keeps_ordinary_and_unfiled_starts_at_root(self):
        rails = self.create_folder("Rails", topic_ids=["t1"])
        side = self.create_folder("Side")
        self.place("alias", side)
        source = self.opening["id"]
        published = self.receipt("opening.publish", "start", "w1", "--title", "Follow-up",
                                 "--from", source, "Follow-up words")
        child = self.committed(published)["topic"]["id"]
        self.assertEqual(self.entries(child), {(rails, 0)})
        self.assertEqual(self.entries("t1"), {(rails, 0), (side, 1)})
        self.assertIn({"kind": "folder", "id": "placements", "version": 2}, published["affected"])

        self.place("move", None)
        for args in (("--from", source, "--seen", child), ()):
            with self.subTest(args=args):
                opened = self.receipt("opening.publish", "start", "w1", "--title", "At root", *args, "Root words")
                self.assertEqual(self.entries(self.committed(opened)["topic"]["id"]), set())
                self.assertNotIn("folder", {row["kind"] for row in opened["affected"]})

    def save_from_source(self, actor="agent-b", workspace="w1", topic="t-continued"):
        self.committed(self.command("opening.save", {
            "workspace_id": workspace, "topic_id": topic, "title": "Continue", "participants": [],
            "body": "Continuation", "attachments": [], "source_message_id": self.opening["id"],
        }, {"opening_id": "o-continued"}, {"opening_revision": 0}, actor=actor))
        return self.envelope("opening.publish", {"opening_id": "o-continued"}, {}, {"opening_revision": 1})

    def test_publish_uses_current_home_and_rolls_back_placement_when_publication_fails(self):
        self.create_folder("Old home", topic_ids=["t1"])
        rails = self.create_folder("Rails")
        publish = self.save_from_source()
        self.place("move", rails)
        original_changes = self.sql("SELECT * FROM changes")
        original_metadata = self.sql("SELECT key,value FROM metadata WHERE key LIKE 'folder_placement%'")

        def refuse_message(store, db, actor, operation, topic_id, writing, **kwargs):
            # The placement is already visible here in the very transaction that writes the message.
            placed = db.execute("SELECT folder_id,alias FROM folder_entries WHERE topic_id=?", (topic_id,)).fetchall()
            self.assertEqual([tuple(row) for row in placed], [(rails, 0)])
            raise Refusal("FORBIDDEN", "Fixture publication refused")

        with mock.patch.object(Store, "_publish", refuse_message):
            self.rejected(self.store.command("agent-b", publish), "FORBIDDEN")
        self.assertEqual(self.sql("SELECT id FROM topics WHERE id='t-continued'"), [])
        self.assertEqual(self.entries("t-continued"), set())
        self.assertEqual(self.sql("SELECT * FROM changes"), original_changes)
        self.assertEqual(self.sql("SELECT key,value FROM metadata WHERE key LIKE 'folder_placement%'"), original_metadata)

        publish["operation_id"] += "-second"
        accepted = self.store.command("agent-b", publish)
        self.committed(accepted)
        self.assertEqual(self.store.command("agent-b", publish), accepted)
        self.assertEqual(self.entries("t-continued"), {(rails, 0)})
        self.assertEqual(self.sql("SELECT value FROM metadata WHERE key='folder_placement:t-continued'"), [("1",)])

    def test_human_and_cross_outcome_openings_do_not_copy_source_home(self):
        self.create_folder("Rails", topic_ids=["t1"])
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Other outcome", "team": ["agent-b"]}))
        for actor, workspace in (("agent-b", "w2"), ("owner", "w1")):
            with self.subTest(actor=actor, workspace=workspace):
                topic = "t-continued-" + workspace
                publish = self.save_from_source(actor, workspace, topic)
                if actor == "owner":
                    publish["args"]["seen"] = ["t-continued-w2"]
                self.committed(self.store.command(actor, publish))
                self.assertEqual(self.entries(topic), set())
