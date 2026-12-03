from concurrent.futures import ThreadPoolExecutor

from reader_fixture import ReaderCase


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
