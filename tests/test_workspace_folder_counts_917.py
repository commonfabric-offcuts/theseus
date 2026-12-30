from __future__ import annotations

import sqlite3
from unittest import mock

from aim_next.contract import LIMITS, _json
from reader_fixture import ReaderCase
import test_for_you_721 as for_you_fixtures
import test_workspace_topic_folders_916 as fixtures


def badges(asks=0, replies=0, oldest=None, topic=None):
    return {"asks": asks, "replies": replies, "oldest_reply_id": oldest, "oldest_reply_topic_id": topic}


class FolderCountsCase(ReaderCase):
    folder = fixtures.WorkspaceTopicFoldersCase.folder
    update = fixtures.WorkspaceTopicFoldersCase.update
    open_topic = fixtures.WorkspaceTopicFoldersCase.open_topic
    post = for_you_fixtures.ForYouCase.post
    cover = for_you_fixtures.ForYouCase.cover
    preview = for_you_fixtures.ForYouCase.preview

    def counts(self, actor="owner", workspaces=None):
        result = self.store.view(actor, "workspace_counts", {
            "workspace_ids": workspaces or ["w1"], "folder_counts": True,
        })
        self.assertNotIn("error", result, result)
        return result

    def place(self, topic, mode, dest):
        return self.committed(self.command("folder.place", {"topic_ids": [topic], "mode": mode, "dest": dest},
                                          {"workspace_id": "w1"}))

    def ask(self, topic="t1"):
        return self.committed(self.command("message.post", {
            "body": "Can you check this?", "addressees": ["owner"], "intent": "ask",
            "ask_wait": {"root_id": None, "cover_revision": 0, "questions": [{
                "actor_id": "owner", "text": "Can you check this?", "options": ["Proceed", "Wait"], "default": "Wait",
                "reason": None,
            }]},
        }, {"topic_id": topic}, actor="agent-a"))["message_id"]

    def test_open_home_and_alias_share_one_count_at_the_parent(self):
        parent = self.folder("Parent")["id"]
        home = self.folder("Home", parent_id=parent, topic_ids=["t1"])["id"]
        sibling = self.folder("Sibling", parent_id=parent)["id"]
        other = self.folder("Other root")["id"]
        self.place("t1", "alias", sibling)
        self.place("t1", "alias", other)
        ask = self.ask()
        self.open_topic("t2")
        self.place("t2", "move", sibling)
        self.ask("t2")
        self.update("t2", state="done")

        ordinary = self.store.view("owner", "workspace_counts", {"workspace_ids": ["w1"]})
        with mock.patch.object(self.store, "_unread", wraps=self.store._unread) as unread, \
                mock.patch.object(self.store, "_reader_wait_counts", wraps=self.store._reader_wait_counts) as waits:
            rolled = self.counts()
        self.assertEqual(unread.call_count, 1)
        self.assertEqual(waits.call_count, 1)
        self.assertEqual(rolled["items"], ordinary["items"])
        one = {"unread": 1, "addressed": 1, "needs_you": 1, "wait_counts": {"questions": 1, "to_accept": 0},
               "rail_badges": badges(asks=1)}
        self.assertEqual(rolled["folder_counts"]["w1"], dict.fromkeys((parent, home, sibling, other), one))
        self.assertNotIn("folder_ask_topics", ordinary)
        self.assertEqual(rolled["folder_ask_topics"], {"w1": {
            "t1": {"asks": 1, "folders": sorted([parent, home, sibling, other])},
            "t2": {"asks": 1, "folders": []},
        }})

        self.update("t2", state="active")
        two = {"unread": 2, "addressed": 2, "needs_you": 2, "wait_counts": {"questions": 2, "to_accept": 0},
               "rail_badges": badges(asks=2)}
        self.assertEqual(self.counts()["folder_counts"]["w1"], {parent: two, home: one, sibling: two, other: one})
        self.update("t2", archived=True)
        self.assertEqual(self.counts()["folder_counts"]["w1"], dict.fromkeys((parent, home, sibling, other), one))

        seq = self.sql("SELECT seq FROM messages WHERE id=?", (ask,))[0][0]
        self.committed(self.command("topic.read_through", {"from_seq": seq, "seq": seq}, {"topic_id": "t1"}))
        wait = {"unread": 0, "addressed": 0, "needs_you": 1, "wait_counts": {"questions": 1, "to_accept": 0},
                "rail_badges": badges(asks=1)}
        self.assertEqual(self.counts()["folder_counts"]["w1"], dict.fromkeys((parent, home, sibling, other), wait))
        self.committed(self.command("message.thumb", {"thumbed": True}, {"message_id": ask}, {"thumb_revision": 0}))
        self.assertEqual(self.counts()["folder_counts"]["w1"], {})

    def test_folder_ask_topics_take_only_spare_bytes_and_only_for_the_reader(self):
        folder = self.folder("Pack", topic_ids=["t1"])["id"]
        self.ask()
        self.assertNotIn("folder_ask_topics", self.counts(actor="agent-a"))
        full = self.counts()
        self.assertEqual(full.pop("folder_ask_topics"), {"w1": {"t1": {"asks": 1, "folders": [folder]}}})
        with mock.patch.dict(LIMITS, summary_utf8_bytes=len(_json(full).encode("utf-8"))):
            self.assertEqual(self.counts(), full)

    def test_folder_writes_and_reader_marks_feed_the_same_read(self):
        parent = self.folder("Parent")["id"]
        home = self.folder("Home", parent_id=parent, topic_ids=["t1"])["id"]
        marked = self.committed(self.command("message.post", {
            "body": "Saved for later.", "addressees": ["owner"], "intent": "tell",
        }, {"topic_id": "t1"}, actor="agent-a"))["message_id"]
        seq = self.sql("SELECT seq FROM messages WHERE id=?", (marked,))[0][0]
        self.committed(self.command("topic.read_through", {"from_seq": seq, "seq": seq}, {"topic_id": "t1"}))
        agent_before = self.counts(actor="agent-a")["folder_counts"]["w1"]
        self.committed(self.command("message.mark", {"marked": True}, {"message_id": marked}, {"mark_revision": 0}))
        one = {"unread": 1, "addressed": 0, "needs_you": 0, "wait_counts": {"questions": 0, "to_accept": 0},
               "rail_badges": badges()}
        self.assertEqual(self.counts()["folder_counts"]["w1"], {parent: one, home: one})
        self.assertEqual(self.counts(actor="agent-a")["folder_counts"]["w1"], agent_before)
        self.committed(self.command("folder.rename", {"name": "Renamed"}, {"workspace_id": "w1", "folder_id": home},
                                    {"folder_revision": 1}))
        self.assertEqual(self.counts()["folder_counts"]["w1"], {parent: one, home: one})
        self.committed(self.command("folder.delete", {}, {"workspace_id": "w1", "folder_id": home},
                                    {"folder_revision": 2}))
        self.assertEqual(self.counts()["folder_counts"]["w1"], {parent: one})
        moved = self.place("t1", "move", None)
        self.assertEqual(self.counts()["folder_counts"]["w1"], {})
        self.committed(self.command("folder.place_undo", {}, {
            "workspace_id": "w1", "operation_id": moved["undo"]["operation_id"],
        }))
        self.assertEqual(self.counts()["folder_counts"]["w1"], {parent: one})

    def test_folded_folders_roll_up_asks_and_replies_in_message_order(self):
        parent = self.folder("Parent")["id"]
        child = self.folder("Child", parent_id=parent, topic_ids=["t1"])["id"]
        self.open_topic("t2")
        self.place("t2", "move", parent)
        self.place("t2", "alias", child)
        own_first = self.post("My first note", actor="owner")
        own_second = self.post("My other note", "t2", actor="owner")
        oldest = self.post("First reply", "t2", reply_to=own_second)
        newer = self.post("Second reply", reply_to=own_first)
        self.ask()
        counts = self.counts()
        before = badges(asks=1, replies=2, oldest=oldest, topic="t2")
        for row in (counts["items"][0], counts["folder_counts"]["w1"][parent], counts["folder_counts"]["w1"][child]):
            self.assertEqual(row["rail_badges"], before)
        seq = self.sql("SELECT seq FROM messages WHERE id=?", (oldest,))[0][0]
        self.committed(self.command("topic.read_through", {"from_seq": seq, "seq": seq}, {"topic_id": "t2"}))
        after = badges(asks=1, replies=1, oldest=newer, topic="t1")
        self.assertEqual(self.counts()["folder_counts"]["w1"][parent]["rail_badges"], after)

    def test_preview_acceptance_counts_without_a_question(self):
        home = self.folder("Home", topic_ids=["t1"])["id"]
        self.preview("Isolated draft", "Preview for review")
        folder = self.counts()["folder_counts"]["w1"][home]
        self.assertEqual(folder["wait_counts"], {"questions": 0, "to_accept": 1})
        self.assertEqual(folder["needs_you"], 2, "the preview Tell is not an Ask")

    def test_moving_a_folder_preserves_topic_totals_and_rolls_counts_up_the_new_tree(self):
        old = self.folder("Old ancestor")["id"]
        new = self.folder("New ancestor")["id"]
        home = self.folder("Home", parent_id=old, topic_ids=["t1"])["id"]
        self.ask()
        before = self.counts()
        moved = self.committed(self.command("folder.move", {"parent_id": new},
                                            {"workspace_id": "w1", "folder_id": home}, {"folder_revision": 1}))
        after = self.counts()
        self.assertEqual(after["items"], before["items"])
        one = {"unread": 1, "addressed": 1, "needs_you": 1, "wait_counts": {"questions": 1, "to_accept": 0},
               "rail_badges": badges(asks=1)}
        self.assertEqual(after["folder_counts"]["w1"], dict.fromkeys((new, home), one))
        self.committed(self.command("folder.move_undo", {}, {
            "workspace_id": "w1", "operation_id": moved["undo"]["operation_id"],
        }))
        self.assertEqual(self.counts()["folder_counts"], before["folder_counts"])

    def test_folder_rollups_are_opt_in_bounded_and_outcome_scoped(self):
        target = {"workspace_id": "private"}
        self.committed(self.command("workspace.create", {"id": "private", "title": "Private"}, actor="agent-b"))
        self.committed(self.command("folder.create", {"name": "Private folder"}, target, actor="agent-b"))
        with mock.patch.object(self.store, "_folder_counts", create=True, side_effect=AssertionError("count scope was widened")):
            refusal = self.store.view("owner", "workspace_counts", {
                "workspace_ids": ["w1", "private"], "folder_counts": True,
            })
            self.assertEqual(refusal["error"]["code"], "FORBIDDEN")
            plain = self.store.view("owner", "workspace_counts", {"workspace_ids": ["w1"]})
            self.assertEqual(set(plain), {"instance_id", "items"})
            self.assertEqual(self.store.view("owner", "workspace_counts", {
                "workspace_ids": ["w1"], "folder_counts": "yes",
            })["error"]["code"], "INVALID_ARGUMENT")
        with sqlite3.connect(self.path) as db:
            db.executemany(
                "INSERT INTO topic_folders VALUES (?,'w1',NULL,'Fixture',?,1,'owner',1)",
                [(f"f-{index}", index) for index in range(LIMITS["folder_tree_rows"] + 1)],
            )
        result = self.counts()
        self.assertEqual(result["folder_counts"], {})
        self.assertEqual(result["items"], plain["items"])

    def test_large_batch_keeps_complete_maps_and_all_the_ordinary_counts(self):
        for workspace in ("w2", "w3"):
            self.committed(self.command("workspace.create", {"id": workspace, "title": workspace}))
        requested = ["w3", "w1", "w2"]
        one = {"unread": 1, "addressed": 1, "needs_you": 1, "wait_counts": {"questions": 0, "to_accept": 0}}
        large = {f"f-{index:032x}": one for index in range(LIMITS["folder_tree_rows"])}
        with mock.patch.object(self.store, "_folder_counts", return_value=large) as read:
            rolled = self.counts(workspaces=requested)
            self.assertEqual(len(read.call_args_list), 3)
            single = self.counts(workspaces=["w2"])
        self.assertLessEqual(len(_json(rolled).encode("utf-8")), LIMITS["summary_utf8_bytes"])
        self.assertEqual(rolled["folder_counts"], {"w3": large, "w1": large})
        self.assertEqual(single["folder_counts"], {"w2": large})
        self.assertEqual(rolled["items"], self.store.view("owner", "workspace_counts", {"workspace_ids": requested})["items"])

    def test_many_long_outcome_keys_keep_ordinary_counts(self):
        workspaces = [f"{index:03}" + "🪴" * 197 for index in range(LIMITS["page_max"])]
        for workspace in workspaces:
            self.committed(self.command("workspace.create", {"id": workspace, "title": "Long key"}))
        with mock.patch.object(self.store, "_folder_counts", return_value=None):
            rolled = self.counts(workspaces=workspaces)
        plain = self.store.view("owner", "workspace_counts", {"workspace_ids": workspaces})
        self.assertEqual(rolled["items"], plain["items"])
        self.assertEqual(rolled["folder_counts"], {})
        self.assertLessEqual(len(_json(rolled).encode("utf-8")), LIMITS["summary_utf8_bytes"])
