from __future__ import annotations

from unittest.mock import patch

from test_conversation import ConversationCase


class EditPlacementCase(ConversationCase):
    def send_at(self, text, at, parent=None, **args):
        with patch("aim_next.conversation._now_ms", return_value=at):
            return self.posted(text, topic="t1", **({"reply_to": parent} if parent else {}), **args)

    def edit_at(self, message, text, at, revision=1, actor="owner"):
        with patch("aim_next.delivery._now_ms", return_value=at):
            self.committed(self.command("message.edit", {"body": text}, target={"message_id": message},
                                        expected={"message_revision": revision}, actor=actor))

    def item_placement(self, message, actor="owner"):
        response = self.store.view(actor, "topic_messages", {"topic_id": "t1", "message_ids": [message]})
        self.assertNotIn("error", response)
        return response["items"][0].get("edit_placement")

    def test_replacements_in_one_echo_group_keep_one_marker_at_the_previous_move(self):
        root = self.send_at("Planning", 1000)
        changed = self.send_at("The address is Suite 9.", 2000, root)
        self.send_at("Use the front stairs.", 3000, root)
        self.edit_at(changed, "The address is Suite 8.", 4000)
        first = self.item_placement(changed)
        self.assertIsNotNone(first)
        self.assertEqual(first["at_ms"], 4000)
        self.assertEqual(first["previous_ms"], 2000)

        self.edit_at(changed, "The address is Suite 7.", 4500, revision=2)
        still_last = self.item_placement(changed)
        self.assertEqual(still_last, first)

        self.send_at("We will use the side door.", 5000, root)
        self.edit_at(changed, "The address is Suite 6.", 5500, revision=3)
        moved_again = self.item_placement(changed)
        self.assertEqual(moved_again["at_ms"], 5500)
        self.assertEqual(moved_again["previous_ms"], 4000)
        self.assertEqual(moved_again["previous"], first["position"])

        self.edit_at(changed, "the address is Suite 6.", 5600, revision=4)
        self.assertEqual(self.item_placement(changed), moved_again)

    def test_only_activity_visible_in_the_same_dossier_can_create_a_move(self):
        root = self.send_at("Planning", 1000)
        a = self.send_at("The room is Maple.", 2000, root)
        self.send_at("Use the stairs.", 3000, root, whisper=True, addressees=["agent-a"])
        self.send_at("Another subject", 3100)
        self.edit_at(root, "Planning and logistics", 3200)
        self.edit_at(a, "The room is Birch.", 4000)
        self.assertIsNone(self.item_placement(root))
        self.assertIsNone(self.item_placement(a, "agent-b"))
        self.assertEqual(self.item_placement(a)["at_ms"], 4000)

    def test_same_millisecond_uses_recorded_order_and_later_moves_count(self):
        root = self.send_at("Planning", 1000)
        a = self.send_at("The room is Maple.", 2000, root)
        self.edit_at(a, "The room is Birch.", 2500)
        b = self.send_at("Use the stairs.", 2500, root)
        self.assertIsNone(self.item_placement(a))
        self.edit_at(a, "The room is Elm.", 2500, revision=2)
        before_b_moves = self.item_placement(a)
        self.assertEqual(before_b_moves["previous_ms"], 2000)
        self.edit_at(b, "Use the elevator.", 2500)
        self.assertGreater(self.item_placement(b)["position"], before_b_moves["position"])

    def test_dossier_preview_adds_an_old_reply_that_moved_without_skipping_history(self):
        root = self.send_at("Planning", 1000)
        skipped = self.send_at("Use the stairs.", 1700, root)
        changed = self.send_at("The room is Maple.", 2000, root)
        retained = self.send_at("The first door is unlocked.", 4000, root)
        self.send_at("Coffee will be ready.", 5000, root)
        self.edit_at(changed, "The room is Birch.", 6000)
        page = self.store.view("owner", "topic_dossiers", {"topic_id": "t1"})
        self.assertNotIn("error", page)
        cards = {item["id"]: item for item in page["items"]}
        self.assertEqual(cards[changed]["edit_placement"]["at_ms"], 6000)
        self.assertNotIn(skipped, cards)
        dossier = next(item for item in page["dossiers"] if item["root_id"] == root)
        self.assertEqual(dossier["message_cursor"], cards[retained]["seq"])
        earlier = self.store.view("owner", "topic_messages", {
            "topic_id": "t1", "dossier_id": root, "cursor": dossier["message_cursor"]})
        self.assertIn(skipped, [item["id"] for item in earlier["items"]])

    def test_changes_pages_grouped_revisions_with_existing_source_permissions(self):
        root = self.send_at("Planning", 1000)
        card = self.send_at("Room 1 is reserved.", 2000, root)
        for revision in range(2, 37):
            self.edit_at(card, f"Room {revision} is reserved.", 2000 + revision, revision=revision - 1)
        self.edit_at(card, "room 36 is reserved.", 2050, revision=36)

        def source(actor="owner", **args):
            return self.store.view(actor, "source", {"source_ref": {"kind": "message", "id": card, **args}})

        first = source(edit_history_before=38)["edit_history"]
        self.assertEqual([row[0] for row in first["items"]], list(range(37, 5, -1)))
        earlier = source(edit_history_before=first["before"])["edit_history"]
        self.assertEqual([row[0] for row in earlier["items"]], [5, 4, 3, 2])
        self.assertIsNone(earlier["before"])
        self.assertEqual(source(edit_echo_revision=2)["edit_echo"]["revision"], 2)
        self.assertNotIn("edit_echo", source("agent-a", edit_echo_revision=2))

    def test_history_diffs_are_exact_even_around_mechanical_edits(self):
        root = self.send_at("Planning", 1000)
        card = self.send_at("The room is Maple.", 2000, root)
        self.send_at("Please use the stairs.", 3000, root)
        self.edit_at(card, "the room is Maple.", 4000)
        self.edit_at(card, "The room is Birch.", 5000, revision=2)
        self.edit_at(card, "the room is Birch.", 6000, revision=3)

        def source(actor="owner", **args):
            return self.store.view(actor, "source", {"source_ref": {"kind": "message", "id": card, **args}})

        self.assertEqual([row[0] for row in source(edit_history_before=5)["edit_history"]["items"]], [4, 3, 2])
        for number in [2, 3, 4]:
            diff = source(edit_history_revision=number)["edit_history_diff"]
            self.assertEqual((diff["from_revision"], diff["to_revision"]), (number - 1, number))
        self.assertNotIn("edit_history_diff", source("agent-a", edit_history_revision=3))
        self.assertEqual(source("agent-a", edit_history_revision=4)["edit_history_diff"]["cuts"], [])
