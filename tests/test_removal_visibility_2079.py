from __future__ import annotations

import json

import reader_fixture as fixtures
import test_message_removal_151 as removal_fixture


class RemovalVisibilityCase(fixtures.ReaderCase):
    post = removal_fixture.RemovalCase.post
    remove = removal_fixture.RemovalCase.remove
    source_view = removal_fixture.RemovalCase.source_view

    def setUp(self):
        super().setUp()
        self.participation("other-reader", True)

    def reference(self, message, kind, sender="other-reader", recipient="agent-a"):
        args = {"reply_to": message} if kind == "reply" else {
            "quotes": [{"source": {"kind": "message", "id": message}, "excerpt": "Original words"}]}
        if recipient:
            args.update(whisper=True, intent=None, addressees=[recipient])
        return self.post("Separate reference", actor=sender, **args)

    def test_hidden_reference_preserves_unsend_and_the_private_message_survives(self):
        for kind in ("reply", "quote"):
            with self.subTest(kind=kind):
                message = self.post("Original words")
                self.assertEqual(self.source_view(message)["removal_action"], "unsend")
                hidden = self.reference(message, kind)
                self.assertEqual(self.source_view(hidden)["error"]["code"], "FORBIDDEN")
                self.assertEqual(self.source_view(message)["removal_action"], "unsend")
                self.assertEqual(self.committed(self.remove(message))["removal"]["kind"], "unsent")
                for actor in ("agent-a", "other-reader"):
                    page = self.store.view(actor, "topic_messages", {"topic_id": "t1", "message_ids": [hidden]})
                    self.assertNotIn("error", page, page)
                    self.assertEqual([item["body"] for item in page["items"]], ["Separate reference"])
                    source = self.source_view(hidden, actor)
                    self.assertEqual(source["body"], "Separate reference")
                    self.assertEqual(source["quotes"], [])
                    for view in (page, source):
                        self.assertNotIn("Original words", json.dumps(view))
                        self.assertNotIn(message, json.dumps(view))

    def test_visible_reference_still_requires_retract_even_alongside_hidden_one(self):
        for kind in ("reply", "quote"):
            for sender, recipient in (("other-reader", None), ("other-reader", "owner"), ("owner", "agent-a")):
                with self.subTest(kind=kind, sender=sender, recipient=recipient):
                    message = self.post("Original words")
                    self.reference(message, kind)
                    self.reference(message, kind, sender, recipient)
                    self.assertEqual(self.source_view(message)["removal_action"], "retract")
                    self.rejected(self.remove(message), "MESSAGE_SEEN")
                    self.assertEqual(self.committed(self.remove(message, "retract"))["removal"]["kind"], "retracted")

    def test_unsent_reference_is_invisible_but_a_retracted_one_still_counts(self):
        for kind in ("reply", "quote"):
            for mode, action in (("unsend", "unsend"), ("retract", "retract")):
                with self.subTest(kind=kind, mode=mode):
                    message = self.post("Original words")
                    reference = self.reference(message, kind, "owner")
                    self.committed(self.remove(reference, mode))
                    self.assertEqual(self.source_view(message)["removal_action"], action)
