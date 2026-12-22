from __future__ import annotations

from unittest.mock import patch

from test_topic_dossiers import placement_counts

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

    def test_open_row_can_quiet_return_and_trash_with_its_own_fences(self):
        root = self.post("The field report", addressees=["owner"], intent="tell")
        reply = self.post("Follow-up", reply_to=root)
        self.post("A later, unrelated dossier")
        seq = self.sql("SELECT seq FROM messages WHERE id=?", (reply,))[0][0]
        def row(actor="owner"):
            return next(item for item in self.read("topic_open_dossiers", actor)["items"] if item["root_id"] == root)
        def place(projection, **args):
            return self.command("stack.aside", args, {"message_id": root},
                                {"aside_revision": projection["placement"]["aside_revision"]})

        before = row()
        self.assertGreater(before["unread"], 0)
        self.assertEqual(before["placement"], {"observed_through": seq, "through": None,
                                              "aside_revision": 0, "aside_keep": False, "trash_revision": 0,
                                              "place_revision": 0, "order_key": self.position(root)["order_key"]})
        self.committed(place(before, through=seq, keep=True))
        quiet = row()
        self.assertTrue(quiet["kept"])
        self.assertEqual(quiet["unread"], before["unread"])
        self.assertEqual(quiet["placement"], {**before["placement"], "through": seq,
                                             "aside_keep": True, "aside_revision": 1})
        self.assertEqual(row("agent-b")["placement"]["aside_revision"], 0)
        self.rejected(place(before, through=None), "REVISION_CONFLICT")
        self.committed(place(quiet, through=None))
        back = row()
        self.assertNotIn("kept", back)
        self.assertEqual(back["placement"]["aside_revision"], 2)
        self.assertFalse(back["placement"]["aside_keep"])
        self.committed(place(back, through=seq, keep=True, key=quiet["placement"]["order_key"]))
        projection = row()["placement"]
        self.committed(self.command("stack.trash", {"trashed": True, "through": projection["observed_through"]},
                                    {"message_id": root}, {"trash_revision": projection["trash_revision"]}))
        self.assertNotIn(root, self.ids(self.read("topic_open_dossiers")))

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
        expected = {"open": 2, "archived": 1, "done": 0, "open_dossiers": 3}
        for view, lookups in (("topic_dossiers", 1), ("topic_dossier_counts", 0),
                              ("topic_open_dossiers", 1), ("dossier_archive", 1)):
            # The feed shares the star lookup with its stack positions. The
            # next counts read reuses the classified roots from that feed.
            with patch.object(stacks, "starred_in", wraps=stacks.starred_in) as stars:
                answer = self.read(view)
                self.assertEqual(stars.call_count, lookups, view)
            if view != "dossier_archive":
                self.assertEqual(placement_counts(answer["counts"]), expected)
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
        self.assertEqual(self.read("topic_open_dossiers")["counts"], dict(expected, trashed=0))

    def test_quiet_work_preserves_the_archive_and_only_relevant_replies_return_it(self):
        for starred in (False, True):
            for intent in ("ask", "tell", "reply"):
                with self.subTest(starred=starred, intent=intent):
                    root = self.post("A dossier from an agent")
                    own = self.post("A note from the reader", actor="owner", reply_to=root)
                    if starred:
                        self.committed(self.star(root))
                    self.archive(root)
                    before = self.position(root)
                    self.post("Quiet agent coordination", reply_to=root, addressees=["agent-b"], intent="tell")
                    location = "topic_open_dossiers" if starred else "dossier_archive"
                    id_field = "root_id" if starred else "message_id"
                    quiet_row = next(row for row in self.read(location)["items"] if row[id_field] == root)
                    self.assertEqual(quiet_row["unread"], 0)
                    self.post("Undirected progress for the topic", reply_to=root)
                    cover_revision = self.acts(root)["cover_revision"]
                    self.committed(self.command("stack.cover", {"stands": "The agent updated the cover."},
                                               {"message_id": root}, {"cover_revision": cover_revision}, actor="agent-a"))
                    after = self.position(root)
                    self.assertTrue(after["below"])
                    self.assertEqual(after["order_key"], before["order_key"])
                    self.assertEqual(after["through"], before["through"])
                    self.assertGreater(after["at"]["messages"], before["at"]["messages"])
                    self.assertNotIn(root, self.ids(self.read("topic_dossiers"), "dossiers"))
                    rail = {row["root_id"]: row for row in self.read("topic_open_dossiers")["items"]}
                    self.assertEqual(root in rail, starred)
                    if starred:
                        self.assertTrue(rail[root]["kept"])
                        self.assertEqual(rail[root]["unread"], 1)
                    shelf = {row["message_id"]: row for row in self.read("dossier_archive")["items"]}
                    self.assertEqual(root in shelf, not starred)
                    if not starred:
                        self.assertEqual(shelf[root]["unread"], 1)

                    if intent == "reply":
                        self.post("An answer to the reader's note", reply_to=own)
                    else:
                        self.post("A message naming the reader", reply_to=root, addressees=["owner"], intent=intent)
                    self.post("A newer quiet agent reply", reply_to=root, addressees=["agent-b"], intent="tell")
                    self.assertFalse(self.position(root)["below"])
                    self.assertIn(root, self.ids(self.read("topic_dossiers"), "dossiers"))
                    self.assertNotIn(root, self.ids(self.read("dossier_archive"), field="message_id"))

    def test_agents_keep_the_existing_archive_return_rule(self):
        root = self.post("An agent's archived dossier")
        self.archive(root, actor="agent-b")
        self.post("A visible reply naming a different reader", reply_to=root,
                  addressees=["owner"], intent="tell")
        self.assertFalse(self.position(root, "agent-b")["below"])

    def test_a_returning_reply_older_than_the_recent_topic_window_still_counts(self):
        root = self.post("An older archived dossier")
        self.archive(root)
        visible = self.post("For the reader", reply_to=root, addressees=["owner"], intent="tell")
        # Move the returning reply out of the shared descending window.
        unrelated = self.post("An unrelated dossier")
        for _ in range(64):
            self.post("Unrelated coordination", reply_to=unrelated, addressees=["agent-b"], intent="tell")
        counts = self.read("topic_dossier_counts")["counts"]
        self.assertEqual(counts["archived"], 0)
        self.assertFalse(self.position(visible)["below"])
        self.assertNotIn(root, self.ids(self.read("dossier_archive"), field="message_id"))

    def test_reply_and_unstar_reclassify_the_same_saved_archive(self):
        root = self.post("A recurring dossier")
        star = self.post("A remembered reply", reply_to=root)
        self.committed(self.star(star))
        self.archive(root)
        own = self.post("My own follow-up leaves it kept", actor="owner", reply_to=root)
        self.assertTrue(next(row for row in self.read("topic_open_dossiers")["items"] if row["root_id"] == root)["kept"])
        self.post("A reply to the reader brings it back", reply_to=own)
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
        self.assertEqual(placement_counts(self.read("topic_dossier_counts")["counts"]), {"open": 1, "archived": 1, "done": 0})

    def test_unsending_the_only_starred_message_reclassifies_the_archive(self):
        root = self.post("A dossier with private reading acts")
        reply = self.post("My reply", actor="owner", reply_to=root)
        self.committed(self.star(reply))
        self.archive(root)
        self.assertNotIn(root, self.ids(self.read("dossier_archive"), field="message_id"))
        self.committed(self.command("message.unsend", target={"message_id": reply}))
        self.assertEqual(self.ids(self.read("dossier_archive"), field="message_id"), [root])
        self.assertNotIn(root, self.ids(self.read("topic_open_dossiers")))

    def saved_hide(self, root):
        self.archive(root)
        self.sql("UPDATE message_acts SET value=json_set(value,'$.keep',json('true')) "
                 "WHERE message_id=? AND kind='aside' AND owner='owner'", (root,))

    def test_hidden_unstarred_dossier_is_kept_for_its_reader(self):
        root = self.post("A quiet unstarred dossier")
        self.saved_hide(root)

        self.assertNotIn(root, self.ids(self.read("topic_dossiers"), "dossiers"))
        rail = self.read("topic_open_dossiers")
        self.assertEqual(rail["counts"], {"open": 1, "archived": 0, "done": 0, "trashed": 0, "open_dossiers": 2})
        row = next(row for row in rail["items"] if row["root_id"] == root)
        self.assertTrue(row.get("kept"))
        self.assertFalse(row["starred"])
        self.assertTrue(self.acts(root).get("aside_keep"))
        self.assertFalse(self.acts(root, actor="agent-a").get("aside_keep"))
        self.assertIn(root, self.ids(self.read("topic_dossiers", "agent-a"), "dossiers"))

    def test_hidden_dossier_survives_unstar_and_own_reply(self):
        root = self.post("A quiet starred dossier")
        self.committed(self.star(root))
        self.saved_hide(root)
        self.committed(self.star(root, on=False, revision=1))
        self.post("My own note leaves it hidden", actor="owner", reply_to=root)

        self.assertNotIn(root, self.ids(self.read("topic_dossiers"), "dossiers"))
        row = next((row for row in self.read("topic_open_dossiers")["items"] if row["root_id"] == root), {})
        self.assertTrue(row.get("kept"))
        self.assertFalse(row["starred"])

        self.archive(root, revision=1)
        self.assertFalse(self.acts(root).get("aside_keep"))
        self.assertNotIn(root, self.ids(self.read("topic_open_dossiers")))
        self.assertEqual(placement_counts(self.read("topic_dossier_counts")["counts"]), {"open": 1, "archived": 1, "done": 0})

    def test_an_eligible_reply_or_ask_returns_a_hidden_dossier(self):
        for intent in ("tell", "ask"):
            with self.subTest(intent=intent):
                root = self.post(f"Hidden until a new {intent}")
                self.saved_hide(root)
                self.post("A quiet coordination reply", reply_to=root, addressees=["agent-b"], intent="tell")
                self.post("An undirected update", reply_to=root)
                self.assertNotIn(root, self.ids(self.read("topic_dossiers"), "dossiers"))
                kept = {row["root_id"]: row for row in self.read("topic_open_dossiers")["items"]}
                self.assertTrue(kept.get(root, {}).get("kept"))
                self.assertGreater(kept[root]["unread"], 0)

                self.post("A reply for the reader", reply_to=root, addressees=["owner"], intent=intent)
                self.assertIn(root, self.ids(self.read("topic_dossiers"), "dossiers"))
                row = next(row for row in self.read("topic_open_dossiers")["items"] if row["root_id"] == root)
                self.assertFalse(row.get("kept"))
                self.assertGreater(row["unread"], 0)

    def test_batch_archive_replaces_hide_even_at_the_same_boundary(self):
        root = self.post("A quiet dossier moving to Archived")
        self.saved_hide(root)
        through = self.position(root)["through"]

        result = self.committed(self.command("stack.batch", {
            "act": "stack.aside",
            "targets": [{"message_id": root, "through": through, "revision": 1}],
        }, {"topic_id": "t1"}))
        self.assertTrue(result["changed"])
        self.assertFalse(self.acts(root).get("aside_keep"))
        self.assertNotIn(root, self.ids(self.read("topic_open_dossiers")))
        self.assertEqual(placement_counts(self.read("topic_dossier_counts")["counts"]), {"open": 1, "archived": 1, "done": 0})
