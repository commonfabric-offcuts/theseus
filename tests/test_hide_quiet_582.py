from __future__ import annotations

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
        self.post("New reply that returns the dossier", reply_to=returned)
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
