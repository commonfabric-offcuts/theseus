from __future__ import annotations

from unittest.mock import patch

from aim_next import stacks
from test_stacks import StackCase


class KeptStarredDossiersCase(StackCase):
    def read(self, view, actor="owner", **args):
        answer = self.store.view(actor, view, dict(topic_id="t1", **args))
        self.assertNotIn("error", answer, answer)
        return answer

    def archive(self, root, actor="owner", revision=0):
        through = self.sql("SELECT max(seq) FROM messages WHERE topic_id='t1'")[0][0]
        return self.committed(self.command("stack.aside", {"through": through, "clear_new": True},
                                           {"message_id": root}, {"aside_revision": revision}, actor=actor))

    def position(self, root, actor="owner"):
        return self.read("stack_positions", actor, message_ids=[root])["items"][0]["stack_position"]

    def ids(self, answer, group="items", field="root_id"):
        return [row[field] for row in answer[group]]

    def test_kept_archive_preserves_open_order_counts_and_reader_scope(self):
        root = self.post("Keep this dossier")
        reply = self.post("A star on a reply", reply_to=root)
        archived = self.post("Ordinary archive")
        newest = self.post("Still in the feed")
        self.committed(self.star(reply))
        with patch.object(stacks, "starred_in", wraps=stacks.starred_in) as stars:
            before = self.ids(self.read("topic_open_dossiers"))
            self.assertEqual(stars.call_count, 1)
        order = self.position(root)
        self.archive(root)
        self.archive(archived)
        expected = {"open": 2, "archived": 1, "open_dossiers": 3}
        for view, lookups in (("topic_dossiers", 1), ("topic_dossier_counts", 0),
                              ("topic_open_dossiers", 1), ("dossier_archive", 1)):
            # The feed shares the star lookup with its stack positions. The
            # next counts read reuses the classified roots from that feed.
            with patch.object(stacks, "starred_in", wraps=stacks.starred_in) as stars:
                answer = self.read(view)
                self.assertEqual(stars.call_count, lookups, view)
            if view != "dossier_archive":
                self.assertEqual(answer["counts"], expected)
        rail = self.read("topic_open_dossiers")
        self.assertEqual(self.ids(rail), [mid for mid in before if mid != archived])
        self.assertEqual([(row["root_id"], row["starred"]) for row in rail["items"] if row.get("kept")],
                         [(root, True)])
        after = self.position(root)
        keys = ("order_key", "order_tie", "order_entry_key")
        self.assertEqual([after[key] for key in keys], [order[key] for key in keys])
        self.assertTrue(after["below"])

        # The kept row sits between the first rail page and its continuation.
        page = self.read("topic_open_dossiers", limit=1)
        self.assertEqual(self.ids(page), [newest])
        second = self.read("topic_open_dossiers", limit=1, cursor=page["next_cursor"])
        self.assertEqual(self.ids(second), [root])
        self.assertTrue(second["items"][0]["kept"])
        feed = self.read("topic_dossiers", limit=1)
        self.assertEqual(self.ids(feed, "dossiers"), [newest])
        earlier = self.read("topic_dossiers", limit=1, cursor=feed["next_cursor"])
        self.assertEqual(len(earlier["dossiers"]), 1)
        self.assertNotIn(root, self.ids(earlier, "dossiers"))
        self.assertIsNone(earlier["next_cursor"])
        missing = self.read("topic_dossier_counts", window={"root_ids": [newest], "through": None})
        self.assertEqual([gap["count"] for gap in missing["gaps"]], [1])
        shelf = self.read("dossier_archive", limit=1)
        self.assertEqual(self.ids(shelf, field="message_id"), [archived])
        self.assertEqual((shelf["remaining"], shelf["next_cursor"]), (0, None))
        seq = self.sql("SELECT seq FROM messages WHERE id=?", (root,))[0][0]
        legacy = self.read("dossier_archive", limit=1, cursor=[1, order["order_key"], order["order_tie"], seq])
        self.assertEqual(self.ids(legacy, field="message_id"), [archived])

        other = self.read("topic_open_dossiers", "agent-a")
        self.assertIn(root, self.ids(other))
        self.assertFalse(any(row.get("kept") for row in other["items"]))
        self.archive(root, "agent-a")
        self.assertEqual(self.ids(self.read("dossier_archive", "agent-a"), field="message_id"), [root])
        self.assertEqual(self.read("topic_open_dossiers")["counts"], expected)

    def test_reply_and_unstar_reclassify_the_same_saved_archive(self):
        root = self.post("A recurring dossier")
        star = self.post("A remembered reply", reply_to=root)
        self.committed(self.star(star))
        self.archive(root)
        self.post("My own follow-up leaves it kept", actor="owner", reply_to=root)
        self.assertTrue(next(row for row in self.read("topic_open_dossiers")["items"] if row["root_id"] == root)["kept"])
        self.post("A visible reply brings it back", reply_to=root)
        self.assertIn(root, self.ids(self.read("topic_dossiers"), "dossiers"))
        self.assertFalse(next(row for row in self.read("topic_open_dossiers")["items"] if row["root_id"] == root).get("kept"))
        self.assertNotIn("open_dossiers", self.read("topic_dossier_counts")["counts"])

        prior = self.position(root)
        self.archive(root, revision=prior["aside_revision"])
        before = self.position(root)
        self.committed(self.star(star, on=False, revision=1))
        after = self.position(root)
        self.assertEqual((after["through"], after["aside_revision"]), (before["through"], before["aside_revision"]))
        self.assertEqual(self.ids(self.read("dossier_archive"), field="message_id"), [root])
        self.assertNotIn(root, self.ids(self.read("topic_open_dossiers")))
        self.assertEqual(self.read("topic_dossier_counts")["counts"], {"open": 1, "archived": 1})

    def test_unsending_the_only_starred_message_reclassifies_the_archive(self):
        root = self.post("A dossier with private reading acts")
        reply = self.post("My reply", actor="owner", reply_to=root)
        self.committed(self.star(reply))
        self.archive(root)
        self.assertNotIn(root, self.ids(self.read("dossier_archive"), field="message_id"))
        self.committed(self.command("message.unsend", target={"message_id": reply}))
        self.assertEqual(self.ids(self.read("dossier_archive"), field="message_id"), [root])
        self.assertNotIn(root, self.ids(self.read("topic_open_dossiers")))
