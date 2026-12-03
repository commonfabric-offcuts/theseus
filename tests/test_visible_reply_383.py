from concurrent.futures import ThreadPoolExecutor
import io

from reader_fixture import ReaderCase
import test_media as media_fixtures


class VisibleReplyCase(ReaderCase):
    def preparation(self, name, body, through=0, *, draft_id=None, revision=0):
        return self.envelope("submission.prepare", {"topic_id": "t1"}, {
            "draft_id": draft_id or name,
            "submission_id": "submission-" + name,
            "send_operation_id": "send-" + name,
            "visible_reply": {"source_ref": self.opening, "body": body},
        }, expected={"draft_revision": revision, "reply_through": through}, op="prepare-" + name)

    def test_two_devices_can_prepare_the_same_cycle_only_once(self):
        replies = {"desktop": "Desktop sends these words", "phone": "Phone sends these words"}
        operations = [self.preparation(name, body) for name, body in replies.items()]
        with ThreadPoolExecutor(max_workers=2) as devices:
            results = list(devices.map(lambda op: self.store.command("owner", op), operations))
        self.assertCountEqual([result["status"] for result in results], ["committed", "rejected"])
        winner = next(result for result in results if result["status"] == "committed")
        self.rejected(next(result for result in results if result["status"] == "rejected"), "REPLY_ALREADY_PREPARED")
        submission = winner["result"]["submission_id"]
        sent = self.committed(self.command("message.send", {"submission_id": submission},
                                           target={"topic_id": "t1"}, op=winner["result"]["send_operation_id"]))
        message = self.store.view("owner", "source", {"kind": "message", "id": sent["message_id"]})
        self.assertEqual(message["body"], replies[submission.removeprefix("submission-")])
        self.assertEqual(message["reply_to"], self.opening["id"])
        self.assertEqual(self.store.command("owner", operations[results.index(winner)]), winner)
        self.assertEqual(self.sql("SELECT count(*) FROM messages WHERE reply_to=?", (self.opening["id"],)), [(1,)])

    def test_distinct_visible_reply_follows_one_committed_reply_from_a_stale_editor(self):
        before = self.committed(self.store.command("owner", self.preparation("desktop", "Already sent from Mac")))
        previous_send = self.committed(self.command("message.send", {"submission_id": before["submission_id"]},
                                                     target={"topic_id": "t1"}, op=before["send_operation_id"]))
        older = self.preparation("older", "Written before the Mac sent")
        older["expected"]["reply_edit_commit"] = previous_send["reply_commit_seq"] - 1
        self.rejected(self.store.command("owner", older), "REPLY_ALREADY_PREPARED")
        successor = before["next_draft"]
        self.committed(self.save_draft(successor["id"], self.opening, "t1", "The next Mac draft",
                                       revision=successor["revision"], generation=successor["generation"]))

        phone = self.preparation("phone", "Words visible on iPhone")
        phone["expected"]["reply_edit_commit"] = previous_send["reply_commit_seq"]
        receipt = self.store.command("owner", phone)
        prepared = self.committed(receipt)
        sent = self.committed(self.command("message.send", {"submission_id": prepared["submission_id"]},
                                           target={"topic_id": "t1"}, op=prepared["send_operation_id"]))
        self.assertEqual(self.store.command("owner", phone), receipt)
        self.assertEqual(self.source({"kind": "message", "id": sent["message_id"]})["body"], "Words visible on iPhone")

        args = {"source_ref": self.opening, "topic_id": "t1"}
        entries = self.store.view("owner", "submissions", args)["items"]
        self.assertEqual(entries[-1]["reply_through"], before["seq"])
        self.assertEqual(self.store.view("owner", "editor_state", args)["draft"]["body"], "")
        versions = self.store.view("owner", "reply_draft_history", args)["items"][-1]["versions"]
        self.assertEqual([version["body"] for version in versions], ["The next Mac draft"])

    def test_stale_editor_cannot_duplicate_a_committed_reply_or_cross_two_cycles(self):
        first = self.committed(self.store.command("owner", self.preparation("first", "Already sent")))
        first_send = self.committed(self.command("message.send", {"submission_id": first["submission_id"]},
                                                  target={"topic_id": "t1"}, op=first["send_operation_id"]))
        duplicate = self.preparation("duplicate", "Already sent")
        duplicate["expected"]["reply_edit_commit"] = first_send["reply_commit_seq"]
        self.rejected(self.store.command("owner", duplicate), "REPLY_ALREADY_PREPARED")

        second = self.committed(self.store.command("owner", self.preparation("second", "One more", first["seq"])))
        second_send = self.committed(self.command("message.send", {"submission_id": second["submission_id"]},
                                                   target={"topic_id": "t1"}, op=second["send_operation_id"]))
        old = self.preparation("old", "Too far behind")
        old["expected"]["reply_edit_commit"] = second_send["reply_commit_seq"]
        self.rejected(self.store.command("owner", old), "REPLY_ALREADY_PREPARED")

    def test_a_removed_publication_does_not_advance_a_stale_editor(self):
        previous = self.committed(self.store.command("owner", self.preparation("desktop", "Removed reply")))
        sent = self.committed(self.command("message.send", {"submission_id": previous["submission_id"]},
                                           target={"topic_id": "t1"}, op=previous["send_operation_id"]))
        self.committed(self.command("message.unsend", target={"message_id": sent["message_id"]}))
        stale = self.preparation("phone", "Phone reply")
        stale["expected"]["reply_edit_commit"] = sent["reply_commit_seq"]
        self.rejected(self.store.command("owner", stale), "REPLY_ALREADY_PREPARED")

    def test_stale_editor_cannot_duplicate_a_reply_with_the_same_ready_attachment(self):
        data = b"A shared attachment"
        publish = media_fixtures.MediaCase.begin(self, "shared-file", data)
        self.committed(self.store.publish_media("owner", publish, io.BytesIO(data)))
        first = self.preparation("desktop", "Words on both devices")
        first["args"]["visible_reply"]["attachments"] = [{"id": "shared-file"}]
        previous = self.committed(self.store.command("owner", first))
        sent = self.committed(self.command("message.send", {"submission_id": previous["submission_id"]},
                                            target={"topic_id": "t1"}, op=previous["send_operation_id"]))

        stale = self.preparation("phone", "Words on both devices")
        stale["expected"]["reply_edit_commit"] = sent["reply_commit_seq"]
        stale["args"]["visible_reply"]["attachments"] = [{"id": "shared-file"}]
        self.rejected(self.store.command("owner", stale), "REPLY_ALREADY_PREPARED")
        invalid = self.preparation("invalid", "Distinct phone words")
        invalid["expected"]["reply_edit_commit"] = sent["reply_commit_seq"]
        invalid["args"]["visible_reply"]["attachments"] = [{"id": "shared-file", "name": "wrong.txt"}]
        self.rejected(self.store.command("owner", invalid), "INVALID_ARGUMENT")
        self.assertEqual(self.sql("SELECT count(*) FROM messages WHERE reply_to=?", (self.opening["id"],)), [(1,)])

    def test_discarded_writing_is_kept_privately_and_idempotently(self):
        self.committed(self.save_draft("desktop", self.opening, "t1", "Saved on the desktop"))
        prepared = self.committed(self.store.command(
            "owner", self.preparation("phone", "Sent from the phone", draft_id="desktop", revision=1)))
        args = {"source_ref": self.opening, "topic_id": "t1"}
        self.assertEqual(self.store.view("owner", "reply_draft_history", args)["items"], [])
        self.assertFalse(self.store.view("owner", "editor_state", args)["submissions"].get("discarded_reply"))

        sent = self.committed(self.command("message.send", {"submission_id": prepared["submission_id"]},
                                           target={"topic_id": "t1"}, op=prepared["send_operation_id"]))
        keep = self.envelope("submission.keep_discarded_reply", {}, {
            "submission_id": prepared["submission_id"],
            "writing": {"source_ref": self.opening, "body": "Desktop before its next autosave"},
        }, expected={"reply_through": 0}, op="discarded:submission-phone:desktop")
        kept = self.store.command("owner", keep)
        self.committed(kept)
        self.assertEqual(self.store.command("owner", keep), kept)
        history = self.store.view("owner", "reply_draft_history", args)
        self.assertEqual(history["items"][0]["replaced_by"]["id"], sent["message_id"])
        self.assertEqual([version["body"] for version in history["items"][0]["versions"]],
                         ["Saved on the desktop", "Desktop before its next autosave"])
        self.assertEqual([version["saved"] for version in history["items"][0]["versions"]], [True, False])
        self.assertEqual(self.store.view("agent-a", "reply_draft_history", args)["items"], [])
        editor = self.store.view("owner", "editor_state", args)
        self.assertTrue(editor["submissions"]["discarded_reply"])
        self.assertEqual(editor["draft"]["body"], "")
        page = self.store.view("owner", "topic_messages", {"topic_id": "t1"})
        source = next(item for item in page["items"] if item["id"] == self.opening["id"])
        self.assertEqual(source["yours"]["discarded_reply_topics"], ["t1"])
