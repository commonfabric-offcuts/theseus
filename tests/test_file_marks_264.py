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

    def test_unavailable_image_is_absent_from_both_image_modes(self):
        self.ready("removed-image", "one.png")
        post = self.post("removed-image")
        self.tag("removed-image", "Keep")
        self.assertIn("removed-image", self.images(files=False))
        self.committed(self.command("message.edit_open", {"holder": "fixture"}, {"message_id": post}))
        for files in (True, False):
            self.assertNotIn("removed-image", self.images(files=files))
        self.committed(self.command("message.edit_close", {"holder": "fixture"}, {"message_id": post}))
        self.assertIn("removed-image", self.images(files=False))
        # The operator currently removes document types. Exercise the stored
        # removal marker separately so a projection cannot offer the image.
        self.sql("INSERT INTO attachment_removals VALUES (?,?,?,?)",
                 ("removed-image", "owner", 1234, "remove-image"))
        for files in (True, False):
            self.assertNotIn("removed-image", self.images(files=files))
        message = self.messages()[post]
        self.assertEqual(message["unavailable_file_ids"], ["removed-image"])
        self.assertEqual([(file["id"], file["name"]) for file in message["attachments"]],
                         [("removed-image", "one.png")])

    def test_large_personal_marks_respect_the_shared_response_size(self):
        for media in ("a", "b", "c"):
            self.ready(media, "one.png")
            self.post(media)
            for number in range(12):
                self.tag(media, "資料" * 17 + str(number))
        with patch.dict(LIMITS, summary_utf8_bytes=4096):
            answer = self.store.view("owner", "topic_images", {"topic_id": "t1", "include_pdfs": True})
        self.assertNotIn("error", answer, answer)
        self.assertEqual([item["attachment"]["id"] for item in answer["items"]], ["c", "b", "a"])
        self.assertTrue(all(item["tag_count"] == 12 for item in answer["items"]))
        self.assertLessEqual(self.json_size(answer), 4096)

    def test_full_files_page_keeps_all_descriptors_when_every_file_has_dense_tags(self):
        ids = [f"image-{number:02d}" for number in range(24)]
        for media in ids:
            self.ready(media, "one.png")
            self.post(media)
            for number in range(20):
                self.tag(media, "\U0001f4c1" * 38 + f"{number:02d}")
        for include_pdfs in (True, False):
            with self.subTest(include_pdfs=include_pdfs):
                answer = self.store.view("owner", "topic_images", {
                    "topic_id": "t1", "limit": 24, "include_pdfs": include_pdfs,
                })
                self.assertNotIn("error", answer, answer)
                self.assertEqual([item["attachment"]["id"] for item in answer["items"]], ids[::-1])
                self.assertTrue(all(0 < len(item["tags"]) <= 2 and item["tag_count"] == 20
                                    for item in answer["items"]))
                self.assertLessEqual(self.json_size(answer), LIMITS["summary_utf8_bytes"])

        rail = self.store.view("owner", "topic_images", {"topic_id": "t1", "limit": 24, "include_files": True})
        self.assertNotIn("error", rail, rail)
        self.assertEqual([item["attachment"]["id"] for item in rail["items"]], ids[::-1])
        expected = ["\U0001f4c1" * 38 + f"{number:02d}" for number in range(20)]
        for item in rail["items"]:
            self.assertEqual(item["file_tag_labels"], expected)
            self.assertNotIn("tags", item)
        self.assertLessEqual(self.json_size(rail), LIMITS["summary_utf8_bytes"])
        agent = self.store.view("agent-a", "topic_images", {"topic_id": "t1", "include_files": True})
        self.assertEqual(len(agent["items"]), 24)
        self.assertTrue(all("file_tag_labels" not in item for item in agent["items"]))

    def test_files_rail_bounds_long_descriptors_and_keeps_whole_labels(self):
        ids = [f"long-image-{number:02d}" for number in range(24)]
        names = ["\U0001f4c1" * 38 + f"{number:02d}" for number in range(20)]
        image = (test_topic_images.MEDIA / "one.png").read_bytes()
        for media in ids:
            self.ready(media, '"' * 1020 + ".png", data=image)
            self.post(media)
            for name in names:
                self.tag(media, name)
        rail = self.store.view("owner", "topic_images", {"topic_id": "t1", "include_files": True})
        self.assertNotIn("error", rail, rail)
        count = len(rail["items"])
        self.assertLess(count, 24)
        self.assertGreater(count, 0)
        self.assertEqual([item["attachment"]["id"] for item in rail["items"]], ids[::-1][:count])
        self.assertTrue(all(item["file_tag_labels"] == names for item in rail["items"]))
        self.assertLessEqual(self.json_size(rail), LIMITS["summary_utf8_bytes"])

    def test_named_message_keeps_all_downloads_when_full_marks_overflow(self):
        media = ["notes-a", "notes-b", "notes-c"]
        for file in media:
            self.ready(file, file + ".txt", content_type="text/plain", data=b"Fixture notes")
        message = self.post(*media)
        for file in media:
            for number in range(20):
                self.tag(file, "\U0001f4c1" * 38 + f"{number:02d}")
        with patch.dict(LIMITS, summary_utf8_bytes=7000):
            answer = self.store.view("owner", "topic_messages", {"topic_id": "t1", "message_ids": [message]})
        self.assertNotIn("error", answer, answer)
        result = answer["items"][0]
        self.assertEqual([item["id"] for item in result["attachments"]], media)
        self.assertEqual(result["file_tag_counts"], dict.fromkeys(media, 20))
        self.assertLessEqual(self.json_size(answer), 7000)

    def test_private_reply_with_an_attachment_refreshes_only_the_recipient(self):
        self.participation("other-reader", True)
        question = self.committed(self.command("message.post", {
            "body": "Send me the plan.", "whisper": True, "addressees": ["agent-a"],
        }, {"topic_id": "t1"}))["message_id"]
        self.ready("private", "one.png", actor="agent-a")
        version = self.sql("SELECT version FROM topics WHERE id='t1'")
        reply = self.committed(self.command("message.post", {
            "body": "The plan.", "whisper": True, "addressees": ["owner"], "reply_to": question,
            "reply_without_quote": "The attachment answers the question.", "attachments": [{"id": "private"}],
        }, {"topic_id": "t1"}, actor="agent-a"))["message_id"]
        self.assertEqual(self.sql("SELECT version FROM topics WHERE id='t1'"), version)
        self.assertEqual(self.sql("SELECT scope_kind,scope_id,resource_id FROM changes WHERE resource_kind='file_carriers'"),
                         [("actor", "owner", "t1")])
        self.assertEqual(self.images()["private"]["source_ref"]["id"], reply)
        self.assertNotIn("private", self.images("other-reader"))

    def test_moving_a_private_file_refreshes_both_topics_for_the_private_reader(self):
        self.participation("other-reader", True)
        self.committed(self.command("opening.save", {
            "workspace_id": "w1", "topic_id": "second", "title": "Another", "participants": ["agent-a"],
            "body": "", "attachments": [],
        }, {"opening_id": "open-second"}, {"opening_revision": 0}))
        self.committed(self.command("opening.publish", target={"opening_id": "open-second"},
                                    expected={"opening_revision": 1}))
        self.ready("private", "one.png")
        private = self.committed(self.command("message.post", {
            "body": "Private plan.", "whisper": True, "addressees": ["agent-a"], "attachments": [{"id": "private"}],
        }, {"topic_id": "t1"}))["message_id"]
        versions = self.sql("SELECT id,version FROM topics WHERE id IN ('t1','second') ORDER BY id")
        before = self.sql("SELECT max(seq) FROM changes")[0][0]
        self.committed(self.command("stack.move", {"topic_id": "second"}, {"message_id": private},
                                    {"source_topic_id": "t1", "move_revision": 0}))
        self.assertEqual(self.sql("SELECT id,version FROM topics WHERE id IN ('t1','second') ORDER BY id"), versions)
        self.assertEqual(self.sql("SELECT scope_id,resource_id FROM changes WHERE resource_kind='file_carriers' "
                                  "AND seq>? ORDER BY resource_id", (before,)), [("owner", "second"), ("owner", "t1")])
        self.assertNotIn("private", self.images())
        self.assertEqual(self.images(topic="second")["private"]["source_ref"]["id"], private)

    def test_holding_a_message_with_only_removed_files_emits_no_file_change(self):
        self.participation("other-reader", True)
        self.ready("removed", "removed.txt", content_type="text/plain", data=b"Removed file")
        post = self.post("removed")
        approved = media_removal.plan(self.store, "owner", {"media_ids": ["removed"]})
        media_removal.remove(self.store, "owner", dict(approved, operation_id="remove-fixture-file"))
        before = self.sql("SELECT seq FROM changes WHERE resource_kind='file_carriers' ORDER BY seq")
        target = {"message_id": post}
        self.committed(self.command("message.edit_open", {"holder": "fixture"}, target=target))
        self.committed(self.command("message.edit_close", {"holder": "fixture"}, target=target))
        self.assertEqual(self.sql("SELECT seq FROM changes WHERE resource_kind='file_carriers' ORDER BY seq"), before)

    def test_retracting_after_a_hold_lapses_does_not_refresh_files_again(self):
        self.participation("other-reader", True)
        self.ready("image", "one.png")
        post = self.post("image")
        target = {"message_id": post}
        with patch("aim_next.delivery._now_ms", return_value=1_000):
            self.committed(self.command("message.edit_open", {"holder": "fixture"}, target=target))
        released = 1_000 + LIMITS["edit_hold_ms"]
        with patch("aim_next.delivery._now_ms", return_value=released):
            with self.store.runner_guard("file-marks-runner") as guard:
                runner = self.store.acquire_runner(guard)["runner_token"]
                self.assertEqual(self.store.claim_wakes(guard, runner, ["agent-a"])["status"], "ok")
        self.assertEqual(self.sql("SELECT state,released_ms FROM message_edit_sessions WHERE message_id=?", (post,)),
                         [("open", released)])
        self.assertIn("image", self.images("other-reader"))
        before = self.sql("SELECT seq FROM changes WHERE resource_kind='file_carriers' ORDER BY seq")
        self.committed(self.command("message.retract", target=target))
        self.assertEqual(self.sql("SELECT seq FROM changes WHERE resource_kind='file_carriers' ORDER BY seq"), before)
        self.assertIn("image", self.images("other-reader"))
