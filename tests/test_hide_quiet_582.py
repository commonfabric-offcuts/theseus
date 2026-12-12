from __future__ import annotations

from unittest.mock import patch

from test_stacks import StackCase


class HideQuietCase(StackCase):
    def hide(self, *roots, actor="owner", operation=None):
        return self.command("stack.hide", {"root_ids": list(roots)}, {"topic_id": "t1"},
                            actor=actor, op=operation)

    def undo(self, receipt, actor="owner"):
        return self.command("stack.batch_undo", {}, {"topic_id": "t1", "operation_id": receipt["operation_id"]},
                            actor=actor)

    def rail(self, actor="owner"):
        view = self.store.view(actor, "topic_open_dossiers", {"topic_id": "t1"})
        self.assertNotIn("error", view, view)
        return {row["root_id"]: row for row in view["items"]}

    def test_conversation_refusals_point_to_the_topic_dock(self):
        conversation = self.store.view("owner", "conversation", {"workspace_id": "w1"})["conversation"]
        topic_id = conversation["topic_id"]
        root = self.post("Conversation dossier", actor="owner", topic=topic_id)
        through = self.sql("SELECT seq FROM messages WHERE id=?", (root,))[0][0]
        before = self.rows("aside")

        for _ in range(2):
            for receipt, words in (
                (self.command("stack.hide", {"quiet": True}, {"topic_id": topic_id}),
                 "Hide quiet belongs to the Dock in a topic"),
                (self.command("stack.aside", {"through": through, "keep": True},
                              {"message_id": root}, {"aside_revision": 0}),
                 "A closed dossier belongs to the Dock in a topic"),
            ):
                with self.subTest(words=words):
                    self.rejected(receipt, "INVALID_ARGUMENT")
                    self.assertEqual(receipt["error"]["message"], words)
            self.assertEqual(self.rows("aside"), before)

    def test_named_root_hide_publishes_once_and_one_undo_restores_both(self):
        first, second = self.post("First"), self.post("Second")
        reply = self.post("Newest member of first", reply_to=first)
        self.committed(self.star(first))
        replied_seq = self.sql("SELECT seq FROM messages WHERE id=?", (reply,))[0][0]
        checkpoint = self.sql("SELECT max(seq) FROM changes")[0][0]

        receipt = self.hide(first, second, operation="hide-once")
        result = self.committed(receipt)
        self.assertTrue(result["changed"])
        self.assertEqual(result["hidden"], 2)
        self.assertEqual([row["message_id"] for row in result["changes"]], [first, second])
        self.assertEqual(self.told(after=checkpoint), [("actor", "owner")])
        self.assertEqual(receipt["affected"], [{"kind": "acts", "id": "t1", "version": result["acts_version"]}])
        self.assertEqual(self.hide(first, second, operation="hide-once"), receipt)
        self.assertEqual(self.acts(first)["aside"], replied_seq)
        self.assertTrue(self.acts(first)["aside_keep"])
        self.assertTrue(self.rail()[first]["kept"])
        self.assertTrue(self.rail()[second]["kept"])
        self.assertGreater(self.rail()[first]["unread"], 0)
        self.assertFalse(self.rail("agent-a")[first].get("kept", False))

        again = self.committed(self.hide(first, second))
        self.assertEqual(again["hidden"], 0)
        self.assertFalse(again["changed"])
        self.assertEqual(again["changes"], [])

        self.rejected(self.undo(receipt, actor="agent-a"), "FORBIDDEN")
        undo = self.committed(self.undo(receipt))
        self.assertEqual(len(undo["changes"]), 2)
        self.assertIsNone(self.acts(first)["aside"])
        self.assertIsNone(self.acts(second)["aside"])
        self.assertTrue(self.acts(first)["starred"])
        self.assertFalse(any(row.get("kept") for row in self.rail().values()))

    def test_named_hide_preflights_all_roots_and_rejects_malformed_lists(self):
        first = self.post("First")
        reply = self.post("Reply", reply_to=first)
        self.rejected(self.hide(first, reply), "BATCH_REFUSED")
        self.assertIsNone(self.acts(first)["aside"])
        self.rejected(self.hide(first, "missing"), "BATCH_REFUSED")
        self.assertIsNone(self.acts(first)["aside"])
        for targets in ([], [first, first], [f"root-{number}" for number in range(101)]):
            self.rejected(self.hide(*targets), "INVALID_ARGUMENT")

    def test_named_hide_never_overwrites_an_archive_and_undo_respects_newer_actions(self):
        first, second = self.post("First"), self.post("Second")
        through = self.sql("SELECT seq FROM messages WHERE id=?", (second,))[0][0]
        self.committed(self.command("stack.aside", {"through": through}, {"message_id": first},
                                    {"aside_revision": 0}))
        receipt = self.hide(first, second)
        hide = self.committed(receipt)
        self.assertEqual(hide["hidden"], 1)
        self.assertEqual(hide["unchanged"], [first])
        self.assertFalse(self.acts(first).get("aside_keep", False))
        self.assertTrue(self.acts(second)["aside_keep"])

        self.committed(self.command("stack.aside", {"through": through}, {"message_id": second},
                                    {"aside_revision": 1}))
        self.rejected(self.undo(receipt), "BATCH_REFUSED")
        self.assertFalse(self.acts(second).get("aside_keep", False))

    def test_undo_hide_keeps_the_order_of_a_dossier_returned_by_a_reply(self):
        returned, still_hidden = self.post("Returns first"), self.post("Stays hidden")
        receipt = self.hide(returned, still_hidden)
        self.committed(receipt)
        self.post("New reply that returns the dossier", reply_to=returned, addressees=["owner"], intent="tell")
        self.assertFalse(self.rail()[returned].get("kept"))
        self.assertTrue(self.rail()[still_hidden]["kept"])

        def order():
            position = self.store.view("owner", "stack_positions", {
                "topic_id": "t1", "message_ids": [returned],
            })["items"][0]["stack_position"]
            return position["order_key"], position["order_tie"]

        returned_order = order()
        self.committed(self.undo(receipt))
        self.assertEqual(order(), returned_order)
        self.assertFalse(self.rail()[still_hidden].get("kept"))
        self.assertIsNone(self.acts(returned)["aside"])

    def hide_quiet(self):
        return self.command("stack.hide", {"quiet": True}, {"topic_id": "t1"})

    def test_quiet_selection_matches_open_dossier_metadata(self):
        quiet = self.post("Quiet and starred", actor="owner")
        kept = self.post("Already hidden", actor="owner")
        archive = self.post("Already archived", actor="owner")
        marked = self.post("A dossier with a local mark", actor="owner")
        marked_reply = self.post("Locally marked reply", reply_to=marked)
        asked = self.post("A dossier with a question", actor="owner")
        self.post("May we proceed?", reply_to=asked, addressees=["owner"], intent="ask", go_ahead=True)
        cover_wait = self.post("Waiting on the reader from the cover")
        through = self.sql("SELECT seq FROM messages WHERE id=?", (cover_wait,))[0][0]
        self.committed(self.command("topic.read_through", {"seq": through}, {"topic_id": "t1"}))
        self.committed(self.star(quiet))
        self.committed(self.hide(kept))
        self.committed(self.command("stack.aside", {"through": through}, {"message_id": archive},
                                    {"aside_revision": 0}))
        self.committed(self.command("message.mark", {"marked": True}, {"message_id": marked_reply},
                                    {"mark_revision": 0}))
        self.committed(self.command("stack.cover", {
            "waiting": [{"text": "Choose a date", "default": "Friday"}],
        }, {"message_id": cover_wait}, {"cover_revision": self.acts(cover_wait)["cover_revision"]}, actor="agent-a"))
        busy = self.post("Unread by delivery")

        before = self.rail()
        self.assertTrue(before[quiet]["starred"])
        self.assertTrue(before[kept]["kept"])
        self.assertNotIn(archive, before)
        self.assertGreater(before[marked]["unread"], 0)
        self.assertGreater(before[busy]["unread"], 0)
        self.assertEqual(before[asked]["unread"], 0)
        self.assertTrue(before[asked]["waits"])
        self.assertEqual(before[cover_wait]["unread"], 0)
        self.assertTrue(before[cover_wait]["waits"])
        wanted = {root for root, row in before.items()
                  if not row["unread"] and not row["waits"] and not row.get("kept")}
        self.assertIn(quiet, wanted)
        receipt = self.hide_quiet()
        result = self.committed(receipt)
        self.assertEqual(result["hidden"], len(wanted))
        self.assertEqual({row["message_id"] for row in result["changes"]}, wanted)
        self.assertEqual({root for root, row in self.rail().items() if row.get("kept")}, wanted | {kept})
        self.assertEqual(self.committed(self.hide_quiet())["hidden"], 0)
        self.committed(self.undo(receipt))
        # Undo restores the visible state and leaves the new placement fences.
        for root in wanted:
            before[root]["placement"]["aside_revision"] += 2
        self.assertEqual(self.rail(), before)

    def test_back_to_feed_clears_the_hide_with_the_existing_aside_command(self):
        root = self.post("A quiet dossier")
        self.committed(self.hide(root))
        self.assertTrue(self.rail()[root]["kept"])
        self.committed(self.command("stack.aside", {"through": None}, {"message_id": root},
                                    {"aside_revision": 1}))
        self.assertFalse(self.rail()[root].get("kept"))
        acts = self.acts(root)
        self.assertFalse(acts.get("aside_keep"))
        self.assertIsNone(acts["aside"])

    def position(self, root):
        view = self.store.view("owner", "stack_positions", {"topic_id": "t1", "message_ids": [root]})
        self.assertNotIn("error", view, view)
        return view["items"][0]["stack_position"]

    def archived(self):
        view = self.store.view("owner", "dossier_archive", {"topic_id": "t1"})
        self.assertNotIn("error", view, view)
        return {row["message_id"] for row in view["items"]}

    def test_hide_keeps_tags_and_search_without_counting_as_archived(self):
        hidden = self.post("Hawthorn hidden notes")
        archived = self.post("Hawthorn archived notes")
        for root in (hidden, archived):
            self.committed(self.command("stack.tag", {"name": "Plans", "applied": True},
                                        {"message_id": root}, {"tag_revision": 0}))
        self.committed(self.hide(hidden))
        self.committed(self.command("stack.aside", {"through": self.position(archived)["order_tie"]},
                                    {"message_id": archived}, {"aside_revision": 0}))

        def read(kind, **args):
            view = self.store.view("owner", kind, {"topic_id": "t1", **args})
            self.assertNotIn("error", view, view)
            return view

        def found(query, kind):
            group = read("search", query=query, kinds=[kind])["groups"][0]
            return {row["id"]: row["archived"] for row in group["results"]}

        self.assertEqual(found("Hawthorn", "dossier"), {hidden: False, archived: True})
        self.assertEqual(found("tag:Plans Hawthorn", "dossier"), {hidden: False, archived: True})
        self.assertEqual(found("Hawthorn", "archived"), {archived: True})
        self.assertEqual(found("tag:Archived", "dossier"), {archived: True})

        shelf = read("dossier_archive_by_tag", name="Plans")
        self.assertEqual([item["message_id"] for item in shelf["items"]], [archived])
        self.assertEqual(shelf["remaining"], 0)
        opened = read("topic_open_dossiers_by_tag", name="Plans")
        self.assertEqual([(item["root_id"], item.get("kept")) for item in opened["items"]], [(hidden, True)])
        self.assertEqual(read("dossier_topic_tags")["items"][0]["count"], 2)

    def test_undo_back_to_feed_restores_the_hidden_row_and_its_order(self):
        root = self.post("Hidden")
        archived = self.post("Ordinary archive")
        through_archive = self.position(archived)["order_tie"]
        self.committed(self.command("stack.aside", {"through": through_archive}, {"message_id": archived},
                                    {"aside_revision": 0}))
        initial_entry = self.position(root)["order_entry_key"]
        self.committed(self.act("stack.place", root, {"key": 99}))
        self.committed(self.hide(root))
        prior = self.position(root)
        restore = self.committed(self.command("stack.aside", {"through": None}, {"message_id": root},
                                             {"aside_revision": prior["aside_revision"]}))
        self.assertFalse(self.rail()[root].get("kept"))
        self.assertNotEqual(self.position(root)["order_key"], prior["order_key"])

        undo_args = {"through": prior["through"], "key": prior["order_key"], "keep": True}
        self.rejected(self.command("stack.aside", undo_args, {"message_id": root},
                                   {"aside_revision": prior["aside_revision"]}), "REVISION_CONFLICT")
        undo = self.committed(self.command("stack.aside", undo_args, {"message_id": root},
                                           {"aside_revision": restore["aside_revision"]}))
        restored = self.position(root)
        self.assertTrue(prior["aside_keep"])
        self.assertTrue(restored["aside_keep"])
        self.assertTrue(undo["keep"])
        self.assertTrue(self.rail()[root]["kept"])
        for field in ("through", "order_key", "order_tie", "order_entry_key"):
            self.assertEqual(restored[field], prior[field], field)
        self.assertEqual(self.archived(), {archived})
        self.assertFalse(self.rail("agent-a")[root].get("kept"))

        reopened = self.committed(self.command("stack.aside", {"through": None}, {"message_id": root},
                                              {"aside_revision": undo["aside_revision"]}))
        self.committed(self.command("stack.aside", undo_args, {"message_id": root},
                                    {"aside_revision": reopened["aside_revision"]}))
        self.assertEqual(self.position(root)["order_key"], prior["order_key"])
        self.assertTrue(self.rail()[root]["kept"])
        self.assertEqual(self.archived(), {archived})
        self.committed(self.act("stack.place", root, {"key": None}, revision=1))
        self.assertEqual(self.position(root)["order_key"], initial_entry)

    def test_undo_trash_preserves_the_previous_hide(self):
        root = self.post("Hidden")
        self.committed(self.hide(root))
        prior = self.position(root)
        trashed = self.command("stack.batch", {
            "act": "stack.trash", "trashed": True,
            "targets": [{"message_id": root, "through": prior["through"], "revision": 0}],
        }, {"topic_id": "t1"})
        act = self.committed(trashed)["changes"][0]["acts"][0]
        self.assertEqual(act["previous_placement"]["aside"], {"through": prior["through"], "keep": True})
        self.assertNotIn(root, self.rail())

        self.committed(self.undo(trashed))
        self.assertTrue(self.position(root)["aside_keep"])
        self.assertTrue(self.rail()[root]["kept"])
        self.assertNotIn(root, self.archived())

    def test_keep_requires_true_and_a_saved_boundary(self):
        root = self.post("Hidden")
        through = self.position(root)["order_tie"]
        for args in ({"through": None, "keep": True}, {"through": through, "keep": False},
                     {"through": through, "keep": 1}):
            self.rejected(self.command("stack.aside", args, {"message_id": root},
                                       {"aside_revision": 0}), "INVALID_ARGUMENT")

    def test_back_to_feed_undo_refuses_a_newer_reply_order(self):
        root = self.post("Hidden")
        self.committed(self.hide(root))
        prior = self.position(root)
        restore = self.committed(self.command("stack.aside", {"through": None}, {"message_id": root},
                                             {"aside_revision": prior["aside_revision"]}))
        self.post("New reply after Back to the feed", reply_to=root)
        newer = self.position(root)
        self.rejected(self.command("stack.aside",
                                   {"through": prior["through"], "key": prior["order_key"], "keep": True},
                                   {"message_id": root}, {"aside_revision": restore["aside_revision"]}),
                      "REVISION_CONFLICT")
        self.assertEqual(self.position(root)["order_key"], newer["order_key"])
        self.assertFalse(self.rail()[root].get("kept"))

    def test_hidden_and_restored_asides_do_not_fill_archived_search_candidates(self):
        ordinary = self.post("A dossier in Archived")
        returned = self.post("An archived dossier returning to the feed")
        for root in (ordinary, returned):
            self.committed(self.command("stack.aside", {"through": self.position(root)["order_tie"]},
                                        {"message_id": root}, {"aside_revision": 0}))
        self.committed(self.command("stack.aside", {"through": None}, {"message_id": returned},
                                    {"aside_revision": 1}))

        quiet = [self.post(f"Quiet dossier {number}") for number in range(3)]
        first = self.hide(*quiet)
        self.committed(first)
        self.committed(self.undo(first))
        self.committed(self.hide(*quiet))

        with patch("aim_next.search.MAX_MATCH_ROWS", 2):
            answer = self.store.view("owner", "search", {
                "query": "tag:Archived", "topic_id": "t1", "kinds": ["dossier"],
            })
        self.assertNotIn("error", answer, answer)
        self.assertEqual({row["id"] for group in answer["groups"] for row in group["results"]}, {ordinary})
        self.assertFalse(answer["partial"])
