from __future__ import annotations

"""Publication must agree with the reader's Archive and New counts."""

import sqlite3
from unittest.mock import patch

from aim_next import dossier_order
import test_stack_aside
import test_stacks


class ArchivedPublicationCase(test_stacks.StackCase):
    aside = test_stack_aside.AsideCase.aside
    latest = test_stack_aside.AsideCase.latest
    position = test_stack_aside.AsideCase.position

    def steady(self):
        self.committed(self.command("dossier_order.set", {"enabled": True}, expected={"order_revision": 0}))

    def archive(self, root):
        self.committed(self.command("stack.aside", {"through": self.latest(), "clear_new": True},
                                    target={"message_id": root}, expected={"aside_revision": 0}))
        self.assertTrue(self.position(root)["below"])

    def deliveries(self, message):
        return dict(self.sql("SELECT recipient_id,state FROM deliveries WHERE message_id=?", (message,)))

    def assert_counts(self, unread, archived):
        rail = self.store.view("owner", "workspace_counts", {"workspace_ids": ["w1"]})["items"]
        topics = self.store.view("owner", "workspace_topics", {"workspace_id": "w1"})["items"]
        shelf = self.store.view("owner", "dossier_archive", {"topic_id": "t1"})["items"]
        topic = next(item for item in topics if item["id"] == "t1")
        self.assertEqual((rail[0]["unread"], topic["unread"],
                          {item["message_id"]: item["unread"] for item in shelf}), (unread, unread, archived))

    def check_broadcast(self, root, parent):
        self.post("Before archiving", reply_to=parent)
        self.archive(root)
        self.assert_counts(0, {root: 0})
        for body in ("First general update", "Second general update"):
            update = self.post(body, reply_to=parent)
            self.assertTrue(self.position(update)["below"])
            self.assert_counts(0, {root: 0})
            self.assertEqual(self.deliveries(update)["owner"], "acknowledged")
        self.committed(self.aside(root, None, revision=1))
        self.assertFalse(self.position(root)["below"])
        self.assert_counts(0, {})
        self.assertIsNone(self.store.view("owner", "topic_unread", {"topic_id": "t1"})["oldest_unread"])
        later = self.post("After Bring back", reply_to=parent)
        self.assertEqual(self.deliveries(later)["owner"], "pending")
        self.assert_counts(1, {})

    def test_topic_creator_does_not_accrue_hidden_new(self):
        root = self.post("An agent's dossier")
        self.check_broadcast(root, root)

    def test_dossier_starter_in_anothers_topic_with_steady_order(self):
        self.sql("UPDATE topics SET creator_id='agent-a' WHERE id='t1'")
        self.steady()
        root = self.post("My dossier", actor="owner")
        parent = self.post("Another writer", reply_to=root)
        self.check_broadcast(root, parent)

    def check_return(self, named):
        root = self.post("Archive this")
        mine = self.post("A question", actor="owner", reply_to=root)
        self.archive(root)
        newer = self.post("Another dossier", actor="owner")
        if named:
            update = self.post("By name", reply_to=root, addressees=["owner"], intent="tell")
        else:
            update = self.post("A direct answer", reply_to=mine)
        self.assertEqual(self.deliveries(update)["owner"], "pending")
        self.assertFalse(self.position(root)["below"])
        self.assertGreater(self.position(root)["order_key"], self.position(newer)["order_key"])
        self.assert_counts(1, {})
        # The saved aside boundary survives a return. It no longer suppresses New.
        later = self.post("General update after return", reply_to=root)
        self.assertEqual(self.deliveries(later)["owner"], "pending")
        self.assert_counts(2, {})

    def test_named_return(self):
        self.check_return(named=True)

    def test_direct_reply_return_with_steady_order(self):
        self.steady()
        self.check_return(named=False)

    def test_joined_reply_obeys_the_readers_canonical_root_and_leaves_agent_work_pending(self):
        self.participation("agent-b", True)
        self.participation("other-reader", True)
        source = self.post("Source")
        root = self.post("Destination", actor="other-reader")
        self.committed(self.join(source, root))
        self.archive(root)
        self.committed(self.aside(root, self.latest(), actor="agent-b"))
        update = self.post("General reply under the source", reply_to=source)
        self.assertEqual(self.position(update)["root_id"], root)
        self.assertEqual(self.deliveries(update), {"owner": "acknowledged", "other-reader": "pending",
                                                   "agent-b": "pending"})
        self.assert_counts(0, {root: 0})

    def test_close_keeps_existing_new_and_a_reply_to_me_still_returns_when_it_names_another(self):
        root = self.post("A dossier")
        mine = self.post("My message", actor="owner", reply_to=root)
        earlier = self.post("Already unread", reply_to=root)
        self.committed(self.aside(root, self.latest()))
        update = self.post("General update", reply_to=root)
        self.assertEqual(self.deliveries(update)["owner"], "acknowledged")
        self.assertEqual(self.deliveries(earlier)["owner"], "pending")
        self.assert_counts(1, {root: 1})
        answer = self.post("A reply to me", reply_to=mine, addressees=["agent-b"], intent="tell")
        self.assertEqual(self.deliveries(answer)["owner"], "pending")
        self.assert_counts(2, {})

    def grow_other_dossier(self, other, start, count):
        with sqlite3.connect(str(self.path)) as db:
            db.executemany(
                "INSERT INTO messages(id,topic_id,author_id,body,attachments,quotes,addressees,reply_to,operation_id) "
                "VALUES (?,'t1','agent-a','Earlier reply','[]','[]','[]',?,?)",
                [(f"history-{i}", other, f"history-op-{i}") for i in range(start, start + count)])

    def test_prior_return_survives_rank_reset_and_unrelated_history(self):
        root, other = self.post("Returned"), self.post("Other")
        self.archive(root)
        self.post("Return by name", reply_to=root, addressees=["owner"], intent="tell")
        self.steady()  # Clears saved ranks, including the one pointing at the return.
        recent = self.post("Still open after reset", reply_to=root)
        self.assertEqual(self.deliveries(recent)["owner"], "pending")
        self.grow_other_dossier(other, 0, 80)
        update = self.post("Still open beyond the window", reply_to=root)
        self.assertEqual(self.deliveries(update)["owner"], "pending")
        self.assertFalse(self.position(root)["below"])

    def test_publication_seeks_only_the_affected_dossier_beyond_the_recent_window(self):
        root, other = self.post("Archived"), self.post("Other")
        self.archive(root)
        self.post("Mention in another dossier", reply_to=other, addressees=["owner"], intent="tell")
        original = dossier_order.published

        def steps():
            ticks = []

            def measured(db, *args, **kwargs):
                db.set_progress_handler(lambda: ticks.append(1) or 0, 100)
                try:
                    return original(db, *args, **kwargs)
                finally:
                    db.set_progress_handler(None, 0)

            with patch.object(dossier_order, "published", measured):
                update = self.post("Quiet reply", reply_to=root)
            self.assertEqual(self.deliveries(update)["owner"], "acknowledged")
            self.assertTrue(ticks)
            return len(ticks)

        steps()  # A recent mention in a different dossier also stays separate.
        self.grow_other_dossier(other, 0, 80)
        before = steps()
        self.grow_other_dossier(other, 80, 1500)
        after = steps()
        self.assertLessEqual(after, before + 10, (before, after))
