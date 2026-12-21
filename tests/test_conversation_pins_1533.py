from __future__ import annotations

"""Personal pins on the existing outcome Conversation feed."""

from unittest.mock import patch

from reader_fixture import ReaderCase
import test_topic_images as images
import test_topic_pins_1260 as originals


class ConversationPinsCase(ReaderCase):
    ready = images.TopicImagesCase.ready
    pins = originals.TopicPinsCase.pins
    set_pin = originals.TopicPinsCase.set_pin

    def setUp(self):
        super().setUp()
        self.topic = self.conversation()["topic_id"]
        self.ready("coast", "one.png")
        self.root = self.committed(self.command("message.post", {
            "body": "When does the ferry sail?", "addressees": ["agent-a"], "intent": "ask",
            "attachments": [{"id": "coast"}],
        }, target={"topic_id": self.topic}))["message_id"]

    def conversation(self, actor="owner"):
        return self.store.view(actor, "conversation", {"workspace_id": "w1"})["conversation"]

    def test_each_kind_is_private_and_neither_answers_nor_reads_the_item(self):
        version = self.sql("SELECT version FROM workspaces WHERE id='w1'")[0][0]
        self.committed(self.command("workspace.member_set", {"actor_id": "other-reader", "present": True},
                                    {"workspace_id": "w1"}, {"workspace_revision": version}))
        self.committed(self.memory("schedule", scope={"kind": "workspace", "id": "w1"}, actor="owner"))
        reply = self.committed(self.command("message.post", {"body": "First sailing at noon."},
                                            target={"topic_id": self.topic}, actor="agent-a"))["message_id"]
        targets = {"dossier": {"message_id": self.root}, "cover": {"message_id": self.root},
                   "message": {"message_id": reply}, "picture": {"message_id": self.root, "attachment_id": "coast"},
                   "page": {"item_id": "schedule"}}
        before = self.conversation()
        self.assertEqual(before["new_items"], 1)
        self.assertGreater(before["unread"], 0)
        public = self.public_state()
        for pinned in (True, False):
            for kind, target in targets.items():
                for changed in (True, False):
                    result = self.committed(self.command("topic_pin.set", {"kind": kind, "pinned": pinned},
                                                         dict(target, topic_id=self.topic)))
                    self.assertIs(result["changed"], changed)
            self.assertEqual(self.pins("other-reader", self.topic), [])
            self.assertEqual(self.pins(topic="t1"), [])
            pins = self.pins(topic=self.topic)
            self.assertEqual([pin["kind"] for pin in pins], list(targets) if pinned else [])
            self.assertEqual(self.conversation(), before)
            self.assertEqual(self.public_state(), public)

    def test_person_and_readable_conversation_required_for_both_paths(self):
        for actor in ("agent-a", "other-reader"):
            with self.subTest(actor=actor):
                self.rejected(self.set_pin(self.root, actor=actor, topic=self.topic), "FORBIDDEN")
                self.rejected(self.store.view(actor, "topic_pins", {"topic_id": self.topic}), "FORBIDDEN")
        self.rejected(self.set_pin(self.root, topic="t1"), "FORBIDDEN")
        self.rejected(self.set_pin(self.opening["id"], topic=self.topic), "FORBIDDEN")

    def test_non_feed_kinds_are_still_refused(self):
        # The current schema has only two kinds. Keep admission explicit if a third is added.
        with patch.object(self.store, "_topic", return_value={"kind": "direct", "id": self.topic}):
            self.rejected(self.set_pin(self.root, topic=self.topic), "INVALID_ARGUMENT")
            self.rejected(self.store.view("owner", "topic_pins", {"topic_id": self.topic}), "INVALID_ARGUMENT")
