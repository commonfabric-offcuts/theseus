from __future__ import annotations

"""The order a person keeps their outcomes and topics in: theirs alone, fenced on its revision,
naming only what they can place, and read back on every outcome list and topic list."""

import sqlite3
import unittest

import test_store as fixtures


def topic_entry(topic_id):
    return {"kind": "topic", "id": topic_id}


def folder_entry(folder_id):
    return {"kind": "folder", "id": folder_id}


class OutlineOrderCase(fixtures.StoreCase):
    # Three outcomes the owner made (agent-a on the first two) and three topics in the first.
    def world(self):
        for workspace, title, team in (("w1", "First", ["agent-a"]), ("w2", "Second", ["agent-a"]), ("w3", "Third", [])):
            self.committed(self.command("workspace.create", {"id": workspace, "title": title, "purpose": "", "team": team}))
        for topic in ("t1", "t2", "t3"):
            self.topic(topic)

    def topic(self, topic_id, workspace="w1"):
        prefix = "topic-" + topic_id
        self.committed(self.command("draft.save", {
            "source_ref": {"kind": "new_topic", "id": prefix, "workspace_id": workspace}, "topic_id": topic_id,
            "generation": prefix + "-g", "body": "Opening " + topic_id,
            "opening": {"workspace_id": workspace, "title": "Topic " + topic_id, "participants": []}},
            {"draft_id": prefix + "-d"}, {"draft_revision": 0}))
        self.committed(self.command("submission.prepare", {"draft_id": prefix + "-d", "submission_id": prefix + "-s", "send_operation_id": prefix + "-send"},
                                    {"topic_id": topic_id}, {"draft_revision": 1}))
        self.committed(self.command("topic.create_and_send", {"submission_id": prefix + "-s"}, {"topic_id": topic_id}, op=prefix + "-send"))

    def place(self, ids, expected, workspace=None, actor="owner", op=None):
        return self.command("outline.order_set", {"ids": ids}, target={"workspace_id": workspace} if workspace else {},
                            expected={"order_revision": expected}, actor=actor, op=op)

    def committed(self, receipt):
        self.assertEqual(receipt.get("status"), "committed", receipt)
        return receipt["result"]

    def refused(self, receipt, code):
        self.assertEqual(receipt.get("error", {}).get("code"), code, receipt)
        self.assertNotEqual(receipt.get("status"), "committed", receipt)
        return receipt["error"]

    def outcomes(self, actor="owner"):
        answer = self.store.view(actor, "workspaces", {"limit": 100})
        self.assertNotIn("error", answer, answer)
        return answer

    def topics(self, workspace="w1", actor="owner", **args):
        answer = self.store.view(actor, "workspace_topics", dict(args, workspace_id=workspace, limit=100))
        self.assertNotIn("error", answer, answer)
        return answer

    def test_an_outcome_order_is_the_placers_own_and_every_outcome_list_carries_it(self):
        self.world()
        self.assertEqual(self.outcomes()["order"], {"ids": [], "revision": 0}, "nothing placed yet")
        result = self.committed(self.place(["w3", "w1", "w2"], 0))
        self.assertEqual(result, {"workspace_id": None, "ids": ["w3", "w1", "w2"], "order_revision": 1, "changed": True})
        listed = self.outcomes()
        self.assertEqual(listed["order"], {"ids": ["w3", "w1", "w2"], "revision": 1})
        self.assertEqual([item["id"] for item in listed["items"]], ["w1", "w2", "w3"], "Core's own list keeps its order; the page places them")
        # Every page of the list carries it, so whichever page a client reads first knows it.
        first = self.store.view("owner", "workspaces", {"limit": 1})
        self.assertEqual(first["order"], listed["order"])
        self.assertEqual(self.store.view("owner", "workspaces", {"limit": 1, "cursor": first["next_cursor"]})["order"], listed["order"])
        # Another viewer on the same outcomes keeps their own.
        self.assertEqual(self.outcomes("agent-a")["order"], {"ids": [], "revision": 0})
        self.committed(self.place(["w2", "w1"], 0, actor="agent-a"))
        self.assertEqual(self.outcomes("agent-a")["order"]["ids"], ["w2", "w1"])
        self.assertEqual(self.outcomes()["order"]["ids"], ["w3", "w1", "w2"], "one viewer's order never moves another's")
        # Each tells only its own placer's scope, and nothing to an outcome's or topic's.
        self.assertEqual(self.sql("SELECT scope_kind,scope_id,resource_kind,resource_id,version FROM changes WHERE resource_kind IN ('outcome_order','topic_order') ORDER BY seq"),
                         [("actor", "owner", "outcome_order", "owner", 1), ("actor", "agent-a", "outcome_order", "agent-a", 1)])

    def test_a_topic_order_is_per_outcome_and_the_topic_list_carries_it(self):
        self.world()
        self.assertEqual(self.topics()["order"], {"ids": [], "revision": 0})
        self.committed(self.place(["t1", "t3", "t2"], 0, workspace="w1"))
        for args in ({}, {"done": True}, {"archived": True}):
            with self.subTest(args=args):
                self.assertEqual(self.topics(**args)["order"], {"ids": ["t1", "t3", "t2"], "revision": 1}, "every list of the outcome carries it")
        self.assertEqual([item["id"] for item in self.topics()["items"]], ["t3", "t2", "t1"], "the list itself keeps stable creation positions")
        self.assertEqual(self.topics("w2")["order"], {"ids": [], "revision": 0}, "another outcome's topics keep their own")
        self.assertEqual(self.outcomes()["order"], {"ids": [], "revision": 0}, "and the outcomes theirs")
        self.assertEqual(self.topics(actor="agent-a")["order"], {"ids": [], "revision": 0}, "and another viewer theirs")

    def test_an_order_naming_an_outcome_the_viewer_is_not_on_is_refused(self):
        self.world()
        # agent-b is on none of them; agent-a is not on w3.
        error = self.refused(self.place(["w1"], 0, actor="agent-b"), "FORBIDDEN")
        self.assertEqual(error["message"], "You can only place the outcomes you are on")
        self.refused(self.place(["w1", "w3"], 0, actor="agent-a"), "FORBIDDEN")
        self.assertEqual(self.refused(self.place(["w1", "nowhere"], 0), "FORBIDDEN")["message"], error["message"],
                         "an outcome that does not exist reads the same, so the refusal tells nobody it does")
        # Topics: only those of the named outcome, which the viewer must be able to read.
        self.topic("t9", workspace="w2")
        self.refused(self.place(["t1", "t9"], 0, workspace="w1"), "INVALID_ARGUMENT")
        self.refused(self.place(["t1"], 0, workspace="w3", actor="agent-a"), "FORBIDDEN")
        self.refused(self.place(["t1"], 0, workspace="w1", actor="agent-b"), "FORBIDDEN")
        self.assertEqual(self.sql("SELECT count(*) FROM outline_orders"), [(0,)], "a refused order keeps nothing")

    def test_only_a_list_of_distinct_ids_within_the_limit_is_taken(self):
        self.world()
        for ids in (["w1", "w1"], "w1", {"ids": ["w1"]}, [1], [""], ["w\n1"], ["w" * 201], [None]):
            with self.subTest(ids=ids):
                self.refused(self.place(ids, 0), "INVALID_ARGUMENT")
        self.refused(self.place(["w%d" % n for n in range(501)], 0), "INVALID_ARGUMENT")
        # However few, never more bytes than leave every list that carries it room for its items.
        self.refused(self.place(["%03d" % n + "é" * 196 for n in range(100)], 0), "INVALID_ARGUMENT")
        self.refused(self.command("outline.order_set", {"ids": ["w1"], "more": True}, expected={"order_revision": 0}), "INVALID_ARGUMENT")
        self.refused(self.command("outline.order_set", {"ids": ["w1"]}, target={"topic_id": "t1"}, expected={"order_revision": 0}), "INVALID_ARGUMENT")
        self.refused(self.command("outline.order_set", {"ids": ["w1"]}), "INVALID_ARGUMENT")
        self.assertEqual(self.sql("SELECT count(*) FROM outline_orders"), [(0,)])

    def test_a_late_order_never_undoes_a_newer_one_and_a_retry_is_one_order(self):
        self.world()
        first = self.place(["w2", "w1"], 0, op="once")
        self.assertEqual(self.place(["w2", "w1"], 0, op="once"), first, "the same operation is answered as it was recorded")
        self.committed(self.place(["w1", "w2", "w3"], 1, op="other-device"))
        error = self.refused(self.place(["w3", "w2"], 1, op="late"), "REVISION_CONFLICT")
        self.assertEqual(error["current_versions"], {"order_revision": 2})
        self.assertEqual(self.outcomes()["order"], {"ids": ["w1", "w2", "w3"], "revision": 2})
        self.assertEqual(self.committed(self.place(["w1", "w2", "w3"], 2)), {"workspace_id": None, "ids": ["w1", "w2", "w3"], "order_revision": 2, "changed": False},
                         "the same order changes nothing")
        # An emptied order places nothing, and its revision keeps growing.
        self.assertEqual(self.committed(self.place([], 2))["order_revision"], 3)
        self.assertEqual(self.outcomes()["order"], {"ids": [], "revision": 3})

    def test_what_the_viewer_can_no_longer_place_drops_out_as_it_is_read(self):
        self.world()
        self.committed(self.place(["w3", "w2", "w1"], 0, actor="owner"))
        self.committed(self.place(["w2", "w1"], 0, actor="agent-a"))
        self.committed(self.place(["t3", "t2", "t1"], 0, workspace="w1"))
        saved_version = self.store.view("agent-a", "capabilities", {})["outline_version"]
        unrelated_version = self.store.view("agent-b", "capabilities", {})["outline_version"]
        # agent-a leaves w2: its order no longer names w2, in the order it kept.
        version = self.store.view("owner", "workspace", {"workspace_id": "w2"})["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": "agent-a", "present": False}, {"workspace_id": "w2"}, {"workspace_revision": version}))
        self.assertEqual(self.outcomes("agent-a")["order"], {"ids": ["w1"], "revision": 1})
        self.assertNotEqual(self.store.view("agent-a", "capabilities", {})["outline_version"], saved_version)
        self.assertEqual(self.store.view("agent-b", "capabilities", {})["outline_version"], unrelated_version)
        # So the order a client reads is one Core takes back as it is.
        self.committed(self.place(self.outcomes("agent-a")["order"]["ids"], 1, actor="agent-a"))
        # An archived topic is still one of the outcome's: it stays placed, in the archived list's order.
        self.committed(self.command("topic.update", {"archived": True}, {"topic_id": "t2"},
                                    {"topic_revision": self.store.view("owner", "topic", {"topic_id": "t2"})["topic"]["version"]}))
        self.assertEqual(self.topics(archived=True)["order"]["ids"], ["t3", "t2", "t1"])

    def test_placing_changes_no_count_light_or_topic(self):
        self.world()
        before = (self.outcomes()["items"], self.topics()["items"], self.sql("SELECT id,version,activity_ms FROM topics ORDER BY id"),
                  self.sql("SELECT id,version FROM workspaces ORDER BY id"))
        self.committed(self.place(["w3", "w2", "w1"], 0))
        self.committed(self.place(["t2", "t1", "t3"], 0, workspace="w1"))
        after = (self.outcomes()["items"], self.topics()["items"], self.sql("SELECT id,version,activity_ms FROM topics ORDER BY id"),
                 self.sql("SELECT id,version FROM workspaces ORDER BY id"))
        self.assertEqual(after, before)
        self.assertEqual(self.sql("SELECT count(*) FROM changes WHERE scope_kind IN ('topic','workspace','outcome') AND seq>(SELECT max(seq)-2 FROM changes)"), [(0,)])

    def folder(self, name, workspace="w1", **args):
        return self.committed(self.command("folder.create", dict(args, name=name),
                                           {"workspace_id": workspace}))["folder"]

    def place_level(self, entries, revision, *, folder=None, workspace="w1", actor="owner", op=None):
        target = {"workspace_id": workspace}
        target.update({"folder_id": folder} if folder is not None else {"scope": "root"})
        return self.command("outline.order_set", {"entries": entries}, target,
                            {"order_revision": revision}, actor=actor, op=op)

    def test_positioned_placement_and_undo_keep_membership_and_personal_ranks_together(self):
        self.world()
        parent = self.folder("Destination", topic_ids=["t1", "t2"])["id"]
        source = self.folder("Source", topic_ids=["t3"])["id"]
        child = self.folder("Child", parent_id=source)["id"]
        scope = {"folder_id": parent, "order_scope": "level"}
        original = [topic_entry("t1"), topic_entry("t2")]
        source_order = [topic_entry("t3"), folder_entry(child)]
        self.committed(self.place_level(original, 0, folder=parent))
        self.committed(self.place_level(source_order, 0, folder=source))
        target = {"workspace_id": "w1"}
        for cycle, (position, wanted) in enumerate((
                ({"before": "topic:t1"}, [folder_entry(child), topic_entry("t3")] + original),
                ({"after": "topic:t1"}, [original[0], folder_entry(child), topic_entry("t3"), original[1]]),
                ({"after": "topic:t2"}, original + [folder_entry(child), topic_entry("t3")]))):
            with self.subTest(position=position):
                command = dict(position, dest=parent, mode="move", topic_ids=["t3"], folder_ids=[child])
                expected = {"order_revision": 1 + cycle * 2}
                operation = f"positioned-{cycle}"
                moved = self.command("folder.place", command, target, expected, op=operation)
                receipt = self.committed(moved)
                self.assertEqual(self.command("folder.place", command, target, expected, op=operation), moved)
                self.assertEqual(receipt["order"]["entries"], wanted)
                self.assertEqual(self.topics(**scope)["order"], receipt["order"])
                self.assertEqual(self.topics(actor="agent-a", **scope)["order"], {"entries": [], "revision": 0})
                self.assertEqual({row["id"] for row in self.topics(**scope)["items"]}, {"t1", "t2", "t3"})
                undo_target = dict(target, operation_id=receipt["undo"]["operation_id"])
                undone = self.committed(self.command("folder.place_undo", {}, undo_target))
                self.assertEqual(undone["order"], {"entries": original, "revision": 3 + cycle * 2})
                self.assertEqual([row["id"] for row in self.topics(folder_id=source)["items"]], ["t3"])
                self.assertEqual(self.topics(folder_id=source, order_scope="level")["order"],
                                 {"entries": source_order, "revision": 1})
                self.assertEqual(self.sql("SELECT parent_id FROM topic_folders WHERE id=?", (child,)), [(source,)])

    def test_positioned_alias_and_move_to_root_preserve_the_home_and_legacy_order(self):
        self.world()
        home = self.folder("Home", topic_ids=["t3"])["id"]
        dest = self.folder("Destination", topic_ids=["t2"])["id"]
        target = {"workspace_id": "w1"}
        alias = self.committed(self.command("folder.place", {
            "topic_ids": ["t3"], "mode": "alias", "dest": dest, "before": "topic:t2"}, target))
        self.assertEqual(alias["order"]["entries"], [topic_entry("t3"), topic_entry("t2")])
        self.assertEqual([row["id"] for row in self.topics(folder_id=home)["items"]], ["t3"])
        alias_undo = dict(target, operation_id=alias["undo"]["operation_id"])
        unaliased = self.committed(self.command("folder.place_undo", {}, alias_undo))
        self.assertEqual(unaliased["order"]["entries"], [])
        self.assertEqual([row["id"] for row in self.topics(folder_id=dest)["items"]], ["t2"])

        self.committed(self.place(["t1", "t2", "t3"], 0, workspace="w1"))
        root_args = {"scope": "root", "order_scope": "level"}
        root_before = self.topics(**root_args)["order"]
        root = self.committed(self.command("folder.place", {
            "topic_ids": ["t3"], "mode": "move", "dest": None, "before": f"folder:{home}"},
            target, {"order_revision": root_before["revision"]}))
        entries = root["order"]["entries"]
        self.assertEqual(entries[entries.index(folder_entry(home)) - 1], topic_entry("t3"))
        undone = self.committed(self.command("folder.place_undo", {}, dict(target, operation_id=root["undo"]["operation_id"])))
        self.assertEqual(undone["order"]["entries"], root_before["entries"])
        self.assertEqual(self.topics()["order"], {"ids": ["t1", "t2", "t3"], "revision": 1})

    def test_positioned_placement_ranks_only_open_topics(self):
        self.world()
        self.topic("hidden-archived")
        self.topic("hidden-done")
        self.topic("archive-source")
        target = {"workspace_id": "w1"}
        folder = self.folder("Destination", topic_ids=["t1", "hidden-archived"])["id"]
        for id_, args in (("hidden-archived", {"archived": True}), ("hidden-done", {"state": "done"}),
                          ("archive-source", {"archived": True})):
            topic = {"topic_id": id_}
            version = self.store.view("owner", "topic", topic)["topic"]["version"]
            self.committed(self.command("topic.update", args, topic, {"topic_revision": version}))
        initial = [topic_entry("hidden-archived"), topic_entry("t1")]
        self.committed(self.place_level(initial, 0, folder=folder))
        dest = {"folder_id": folder, "order_scope": "level"}
        for mode in ("move", "alias"):
            for id_, view in (("hidden-done", {"done": True}), ("archive-source", {"archived": True})):
                with self.subTest(mode=mode, topic=id_):
                    moved = self.committed(self.command("folder.place", {
                        "dest": folder, "mode": mode, "topic_ids": [id_], "before": "topic:t1"}, target))
                    self.assertNotIn("order", moved)
                    self.assertEqual(self.topics(**dest)["order"], {"entries": initial, "revision": 1})
                    self.assertEqual(self.sql("SELECT alias FROM folder_entries WHERE folder_id=? AND topic_id=?",
                                              (folder, id_)), [(int(mode == "alias"),)])
                    projected = [t["id"] for t in self.topics(folder_id=folder, **view)["items"]]
                    self.assertEqual(id_ in projected, mode == "move")
                    self.committed(self.command("folder.place_undo", {}, dict(target, operation_id=moved["undo"]["operation_id"])))
                    self.assertEqual(self.sql("SELECT alias FROM folder_entries WHERE folder_id=? AND topic_id=?",
                                              (folder, id_)), [])
        moved = self.committed(self.command("folder.place", {
            "dest": folder, "mode": "move", "topic_ids": ["t2", "hidden-done"], "before": "topic:t1"}, target))
        self.assertEqual(moved["order"]["entries"], [initial[0], topic_entry("t2"), initial[1]])
        self.committed(self.command("folder.place_undo", {}, dict(target, operation_id=moved["undo"]["operation_id"])))
        self.assertEqual(self.topics(**dest)["order"]["entries"], initial)

    def test_positioned_placement_refuses_stale_anchor_and_newer_order_atomically(self):
        self.world()
        dest = self.folder("Destination", topic_ids=["t2"])["id"]
        home = self.folder("Source", topic_ids=["t3"])["id"]
        target = {"workspace_id": "w1"}
        request = {"topic_ids": ["t3"], "mode": "move", "dest": dest}
        scope = {"folder_id": dest, "order_scope": "level"}
        self.refused(self.command("folder.place", dict(request, before="topic:t1"), target), "INVALID_ARGUMENT")
        self.refused(self.command("folder.place", dict(request, after="topic:t2"), target, {"order_revision": 1}),
                     "REVISION_CONFLICT")
        self.assertEqual(self.topics(**scope)["order"], {"entries": [], "revision": 0})
        self.assertEqual([row["id"] for row in self.topics(folder_id=home)["items"]], ["t3"])
        moved = self.committed(self.command("folder.place", dict(request, after="topic:t2"), target))
        entries = moved["order"]["entries"][::-1]
        self.committed(self.place_level(entries, moved["order"]["revision"], folder=dest))
        undo_target = dict(target, operation_id=moved["undo"]["operation_id"])
        self.refused(self.command("folder.place_undo", {}, undo_target), "REVISION_CONFLICT")
        self.assertEqual({row["id"] for row in self.topics(**scope)["items"]}, {"t2", "t3"})
        self.assertEqual(self.topics(**scope)["order"]["entries"], entries)

    def test_stale_positioned_folder_drag_preserves_the_new_parent_and_destination_order(self):
        self.world()
        moving = self.folder("Moving folder", topic_ids=["t3"])
        child = self.folder("Subfolder", parent_id=moving["id"])["id"]
        dest = self.folder("Destination", topic_ids=["t1", "t2"])["id"]
        other = self.folder("New parent")["id"]
        initial = [topic_entry("t1"), topic_entry("t2")]
        self.committed(self.place_level(initial, 0, folder=dest))
        target = {"workspace_id": "w1"}
        scope = {"folder_id": dest, "order_scope": "level"}
        stale = {"folder_revision": moving["revision"], "order_revision": 1}
        drop = {"folder_ids": [moving["id"]], "dest": dest, "mode": "move", "before": "topic:t1"}
        self.committed(self.command("folder.move", {"parent_id": other},
                                    dict(target, folder_id=moving["id"]),
                                    {"folder_revision": moving["revision"]}, actor="agent-a"))

        self.refused(self.command("folder.place", drop, target, stale), "REVISION_CONFLICT")
        self.assertEqual(self.topics(**scope)["order"], {"entries": initial, "revision": 1})
        self.assertEqual(self.sql("SELECT parent_id FROM topic_folders WHERE id=?", (moving["id"],)), [(other,)])
        self.assertEqual(self.sql("SELECT parent_id FROM topic_folders WHERE id=?", (child,)), [(moving["id"],)])
        self.assertEqual([row["id"] for row in self.topics(folder_id=moving["id"])["items"]], ["t3"])

        fresh = dict(stale, folder_revision=moving["revision"] + 1)
        moved = self.committed(self.command("folder.place", drop, target, fresh))
        self.assertEqual(moved["order"]["entries"], [folder_entry(moving["id"])] + initial)
        undo = dict(target, operation_id=moved["undo"]["operation_id"])
        restored = self.committed(self.command("folder.place_undo", {}, undo))
        self.assertEqual(restored["order"]["entries"], initial)
        self.assertEqual(self.sql("SELECT parent_id FROM topic_folders WHERE id=?", (moving["id"],)), [(other,)])

    def test_mixed_levels_have_personal_orders_and_independent_revisions(self):
        self.world()
        home = self.folder("Home", topic_ids=["t2"])["id"]
        child = self.folder("Child", parent_id=home)["id"]
        self.committed(self.command("folder.place", {"topic_ids": ["t3"], "dest": home, "mode": "alias"},
                                    {"workspace_id": "w1"}))
        root = [folder_entry(home), topic_entry("t3"), topic_entry("t1")]
        inside = [topic_entry("t2"), folder_entry(child), topic_entry("t3")]
        target = {"scope": "root", "order_scope": "level"}
        self.committed(self.place_level(root, 0))
        first = self.place_level(inside, 0, folder=home, op="folder-order")
        self.assertEqual(self.committed(first), {"workspace_id": "w1", "folder_id": home, "entries": inside,
                                                "order_revision": 1, "changed": True})
        self.assertEqual(self.place_level(inside, 0, folder=home, op="folder-order"), first)
        self.refused(self.place_level(inside[::-1], 0, folder=home), "REVISION_CONFLICT")

        root_page = self.topics(**target)
        self.assertEqual(root_page["order"], {"entries": root, "revision": 1})
        page_args = {"workspace_id": "w1", "folder_id": home, "order_scope": "level", "limit": 1}
        folder_page = self.store.view("owner", "workspace_topics", page_args)
        self.assertEqual(folder_page["order"], {"entries": inside, "revision": 1})
        second = self.store.view("owner", "workspace_topics", dict(page_args, cursor=folder_page["next_cursor"]))
        self.assertEqual(second["order"], folder_page["order"])
        other = self.topics(actor="agent-a", **target)
        self.assertEqual(other["order"], {"entries": [], "revision": 0})
        self.assertEqual(other["folders"], root_page["folders"], "personal ordering leaves shared positions alone")
        self.assertEqual(self.topics(actor="agent-a", folder_id=home, order_scope="level")["order"],
                         {"entries": [], "revision": 0})

    def test_legacy_and_mixed_root_writes_keep_each_others_order(self):
        self.world()
        home = self.folder("Home", topic_ids=["t1", "t3"])["id"]
        saved = ["t1", "t3", "t2"]
        self.committed(self.place(saved, 0, workspace="w1"))
        root = {"scope": "root", "order_scope": "level"}
        self.assertEqual(self.topics(**root)["order"], {"entries": [topic_entry("t2")], "revision": 1})

        # The mixed root derives its revision from the old order until first saved.
        unchanged = self.committed(self.place_level([topic_entry("t2")], 1))
        self.assertEqual((unchanged["changed"], unchanged["order_revision"]), (False, 1))
        self.committed(self.place(saved[::-1], 1, workspace="w1"))
        self.refused(self.place_level([folder_entry(home), topic_entry("t2")], 1), "REVISION_CONFLICT")
        self.committed(self.place_level([folder_entry(home), topic_entry("t2")], 2))
        self.assertEqual(self.topics(folder_id=home)["order"], {"ids": saved[::-1], "revision": 2})

        self.committed(self.place(saved, 2, workspace="w1"))
        self.assertEqual(self.topics(folder_id=home)["order"], {"ids": saved, "revision": 3})
        self.assertEqual(self.topics(**root)["order"], {"entries": [folder_entry(home), topic_entry("t2")], "revision": 3})
        self.committed(self.place_level([topic_entry("t2"), folder_entry(home)], 3))
        self.assertEqual(self.topics(**root)["order"], {"entries": [topic_entry("t2"), folder_entry(home)], "revision": 4})
        self.assertEqual(self.topics(folder_id=home)["order"], {"ids": saved, "revision": 3})

    def test_legacy_outcome_order_does_not_seed_its_folders(self):
        self.world()
        saved = ["t1", "t2", "t3"]
        self.committed(self.place(saved, 0, workspace="w1"))
        home = self.folder("Home", topic_ids=["t1", "t3"])["id"]
        self.assertEqual(self.topics(scope="root", order_scope="level")["order"], {"entries": [topic_entry("t2")], "revision": 1})
        inside = self.topics(folder_id=home, order_scope="level")
        self.assertEqual(inside["order"], {"entries": [], "revision": 0})
        self.assertEqual([row["id"] for row in inside["items"]], ["t3", "t1"])
        self.assertEqual(self.topics()["order"], {"ids": saved, "revision": 1})

    def test_order_validates_its_level_and_read_drops_deleted_folders(self):
        self.world()
        home = self.folder("Home", topic_ids=["t2"])
        child = self.folder("Child", parent_id=home["id"])
        sibling = self.folder("Other outcome", workspace="w2")["id"]
        for malformed in ("t1", {}, {"kind": "workspace", "id": "w1"}, topic_entry(23)):
            with self.subTest(malformed=malformed):
                self.refused(self.place_level([malformed], 0), "INVALID_ARGUMENT")
        self.refused(self.place_level([topic_entry("t2")], 0), "INVALID_ARGUMENT")
        self.refused(self.place_level([folder_entry(child["id"])], 0), "INVALID_ARGUMENT")
        self.refused(self.place_level([topic_entry("t1")], 0, folder=home["id"]), "INVALID_ARGUMENT")
        self.refused(self.place_level([folder_entry(sibling)], 0, folder=home["id"]), "INVALID_ARGUMENT")
        self.refused(self.place_level([], 0, folder=sibling), "FOLDER_NOT_FOUND")
        self.refused(self.place_level([], 0, workspace="w3", folder=sibling, actor="agent-a"), "FORBIDDEN")
        self.committed(self.place_level([folder_entry(child["id"]), topic_entry("t2")], 0, folder=home["id"]))
        self.committed(self.command("folder.delete", {}, {"workspace_id": "w1", "folder_id": child["id"]},
                                    {"folder_revision": child["revision"]}))
        checked = self.topics(folder_id=home["id"], order_scope="level")["order"]
        self.assertEqual(checked, {"entries": [topic_entry("t2")], "revision": 1})
        self.assertEqual(self.committed(self.place_level(checked["entries"], checked["revision"], folder=home["id"]))["entries"],
                         [topic_entry("t2")])

    def test_legacy_rank_drops_a_filed_topic_even_if_a_root_folder_has_its_id(self):
        self.world()
        shared = self.folder("Same ID")["id"]
        self.topic(shared)
        self.committed(self.place([shared, "t1"], 0, workspace="w1"))
        self.folder("Topic home", topic_ids=[shared])

        root = self.topics(scope="root", order_scope="level")
        self.assertIn(shared, [folder["id"] for folder in root["folders"]])
        self.assertEqual(root["order"], {"entries": [topic_entry("t1")], "revision": 1})
        self.assertEqual(self.topics()["order"], {"ids": [shared, "t1"], "revision": 1})

    def test_mixed_order_keeps_same_id_topic_and_folder_as_distinct_rows(self):
        self.world()
        shared = self.folder("Same ID")["id"]
        self.topic(shared)
        first = [topic_entry(shared), folder_entry(shared), topic_entry("t1")]
        second = [folder_entry(shared), topic_entry(shared), topic_entry("t1")]
        root = {"scope": "root", "order_scope": "level"}
        self.refused(self.place_level([topic_entry(shared), topic_entry(shared)], 0), "INVALID_ARGUMENT")
        self.assertEqual(self.committed(self.place_level(first, 0))["entries"], first)
        self.assertEqual(self.topics(**root)["order"], {"entries": first, "revision": 1})
        self.assertEqual(self.committed(self.place_level(second, 1))["entries"], second)
        self.assertEqual(self.topics(**root)["order"], {"entries": second, "revision": 2})

        self.folder("Topic home", topic_ids=[shared])
        self.assertEqual(self.topics(**root)["order"],
                         {"entries": [folder_entry(shared), topic_entry("t1")], "revision": 2})
        self.refused(self.place_level([topic_entry(shared)], 2), "INVALID_ARGUMENT")

    def test_a_full_legacy_order_can_be_saved_as_mixed_entries(self):
        self.world()
        saved = [f"t-{number:03d}-" + "x" * 52 for number in range(500)]
        with sqlite3.connect(self.path) as db:
            db.executemany("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES (?,'w1','Topic','owner',1)",
                           [(topic_id,) for topic_id in saved])
        self.committed(self.place(saved, 0, workspace="w1"))
        root = {"scope": "root", "order_scope": "level"}
        order = self.topics(**root)["order"]
        self.assertEqual(order, {"entries": [topic_entry(topic_id) for topic_id in saved], "revision": 1})
        reversed_entries = order["entries"][::-1]
        self.assertEqual(self.committed(self.place_level(reversed_entries, 1))["entries"], reversed_entries)
        self.assertEqual(self.topics(**root)["order"], {"entries": reversed_entries, "revision": 2})
        self.refused(self.place_level(reversed_entries + [topic_entry("t1")], 2), "INVALID_ARGUMENT")
        long_ids = [topic_entry(f"{number:03d}" + "é" * 196) for number in range(100)]
        too_large = self.refused(self.place_level(long_ids, 2), "INVALID_ARGUMENT")
        self.assertIn("32768 bytes", too_large["message"])

    def test_the_command_is_recorded_once_in_the_ledger(self):
        self.world()
        self.committed(self.place(["w1"], 0, op="ledger"))
        self.assertEqual(self.sql("SELECT actor_id,id,kind FROM operations WHERE id='ledger'"), [("owner", "ledger", "outline.order_set")])


# The store fixture's own checks run once, from test_store, not again here.
for _name in list(fixtures.StoreCase.__dict__):
    if _name.startswith("test_") and _name not in OutlineOrderCase.__dict__:
        setattr(OutlineOrderCase, _name, None)


if __name__ == "__main__":
    unittest.main()
