from __future__ import annotations

from unittest.mock import patch

from aim_next import media_removal
from aim_next.contract import LIMITS
from reader_fixture import ReaderCase
import test_topic_images


class FileMarksCase(ReaderCase):
    ready = test_topic_images.TopicImagesCase.ready

    def post(self, *media_ids, topic="t1"):
        return self.committed(self.command("message.post", {
            "body": "File carriers", "attachments": [{"id": media} for media in media_ids],
        }, target={"topic_id": topic}))["message_id"]

    def tag(self, media, name, actor="owner", topic="t1"):
        self.committed(self.command("stack.tag", {"name": name, "applied": True},
                                    target={"media_id": media, "topic_id": topic},
                                    expected={"tag_revision": 0}, actor=actor))

    def messages(self, actor="owner", *, topic="t1"):
        result = self.store.view(actor, "topic_messages", {"topic_id": topic})
        self.assertNotIn("error", result, result)
        return {item["id"]: item for item in result["items"]}

    def images(self, actor="owner", *, topic="t1", files=True):
        result = self.store.view(actor, "topic_images", {"topic_id": topic, "include_pdfs": files})
        self.assertNotIn("error", result, result)
        return {item["attachment"]["id"]: item for item in result["items"] if item["topic_id"] == topic}

    def test_tags_are_personal_on_images_pdfs_and_downloads(self):
        self.ready("image", "one.png")
        self.ready("plan", "plan.pdf", content_type="application/pdf", data=b"%PDF-1.4\n%%EOF\n")
        self.ready("notes", "notes.txt", content_type="text/plain", data=b"fixture notes")
        self.participation("other-reader", True)
        post = self.post("image", "plan", "notes")
        for media in ("image", "plan", "notes"):
            self.tag(media, "My tag")
            self.tag(media, "Other tag", "other-reader")
        for actor, name in (("owner", "My tag"), ("other-reader", "Other tag"), ("agent-a", None)):
            message = self.messages(actor)[post]
            images = self.images(actor)
            self.assertEqual(set(images), {"image", "plan"})
            for attachment in message["attachments"]:
                media = attachment["id"]
                with self.subTest(actor=actor, media=media):
                    if name:
                        expected = [{"key": name.lower(), "name": name, "tag_revision": 1}]
                        self.assertEqual(message["file_tags"][media], expected)
                        if media in images:
                            self.assertEqual(images[media]["tags"], expected)
                    else:
                        self.assertNotIn("file_tags", message)
                        if media in images:
                            self.assertNotIn("tags", images[media])
                    if media in images:
                        self.assertEqual(images[media]["attachment"], attachment)
        gallery = self.images(files=False)["image"]
        self.assertEqual(gallery["tags"][0]["name"], "My tag")
        self.committed(self.command("message.post", {
            "body": "Same verified descriptor", "attachments": [gallery["attachment"]],
        }, target={"topic_id": "t1"}))

    def test_eligible_carrier_and_operator_removal_drive_both_reads(self):
        self.ready("plan", "plan.pdf", content_type="application/pdf", data=b"%PDF-1.4\n%%EOF\n")
        self.ready("notes", "notes.txt", content_type="text/plain", data=b"fixture notes")
        first = self.post("plan")
        second = self.post("plan", "notes")
        self.tag("plan", "Keep")
        self.tag("notes", "Keep")
        self.assertEqual(self.images()["plan"]["source_ref"]["id"], second)
        target = {"message_id": second}
        self.committed(self.command("message.edit_open", {"holder": "fixture"}, target=target))
        self.assertEqual(self.images()["plan"]["source_ref"]["id"], first)
        self.assertEqual(self.images()["plan"]["tags"][0]["tag_revision"], 1)
        message = self.messages()[second]
        self.assertEqual(message["unavailable_file_ids"], ["plan", "notes"])
        self.assertNotIn("file_tags", message)
        self.committed(self.command("message.edit_close", {"holder": "fixture"}, target=target))
        self.assertEqual(self.images()["plan"]["source_ref"]["id"], second)
        self.assertEqual(self.messages()[second]["file_tags"]["notes"][0]["tag_revision"], 3)
        approved = media_removal.plan(self.store, "owner", {"media_ids": ["notes"]})
        media_removal.remove(self.store, "owner", dict(approved, operation_id="remove-notes"))
        message = self.messages()[second]
        self.assertEqual(message["unavailable_file_ids"], ["notes"])
        self.assertNotIn("notes", message["file_tags"])

    def test_same_image_in_conversation_cannot_displace_the_topics_carrier(self):
        self.ready("image", "one.png")
        topic_post = self.post("image")
        self.tag("image", "Topic tag")
        conversation = self.sql("SELECT id FROM topics WHERE workspace_id='w1' AND kind='conversation'")[0][0]
        conversation_post = self.post("image", topic=conversation)
        self.tag("image", "Conversation tag", topic=conversation)
        images = self.images()
        self.assertEqual(images["image"]["source_ref"]["id"], topic_post)
        self.assertEqual(images["image"]["tags"][0]["name"], "Topic tag")
        gallery = self.store.view("owner", "topic_images", {"topic_id": "t1"})["items"]
        self.assertEqual([item["source_ref"]["id"] for item in gallery], [conversation_post])
        self.assertEqual(gallery[0]["tags"][0]["name"], "Conversation tag")

    def test_gallery_uses_the_older_eligible_carrier_before_a_held_duplicate(self):
        self.ready("image", "one.png")
        first, second = self.post("image"), self.post("image")
        self.tag("image", "Keep")
        self.committed(self.command("message.edit_open", {"holder": "fixture"}, {"message_id": second}))
        for files in (True, False):
            item = self.images(files=files)["image"]
            self.assertEqual(item["source_ref"]["id"], first)
            self.assertEqual(item["tags"][0]["name"], "Keep")

    def test_large_personal_marks_respect_the_shared_response_size(self):
        for media in ("a", "b", "c"):
            self.ready(media, "one.png")
            self.post(media)
            for number in range(12):
                self.tag(media, "資料" * 17 + str(number))
        with patch.dict(LIMITS, summary_utf8_bytes=4096):
            answer = self.store.view("owner", "topic_images", {"topic_id": "t1", "include_pdfs": True})
        self.assertNotIn("error", answer, answer)
        self.assertEqual([item["attachment"]["id"] for item in answer["items"]], ["c"])
        self.assertLessEqual(self.json_size(answer), 4096)
