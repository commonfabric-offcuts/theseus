from __future__ import annotations

from aim_next import media_removal
from reader_fixture import ReaderCase
import test_topic_images


class VisibleDossierCase(ReaderCase):
    ready = test_topic_images.TopicImagesCase.ready
    ref = {"kind": "topic", "id": "t1"}
    scope = {"source_ref": ref, "topic_id": "t1"}

    def visible(self, device, body, through=0, **writing):
        return self.envelope("submission.prepare", {"topic_id": "t1"}, {
            "draft_id": device,
            "submission_id": "submission-" + device,
            "send_operation_id": "send-" + device,
            "visible_reply": {"source_ref": self.ref, "body": body, **writing},
        }, expected={"draft_revision": 0, "reply_through": through}, op="prepare-" + device)

    def send(self, prepared):
        return self.envelope("message.send", {"topic_id": "t1"},
                             {"submission_id": prepared["submission_id"]}, op=prepared["send_operation_id"])

    def history(self, actor="owner"):
        return self.store.view(actor, "reply_draft_history", self.scope)["items"]

    def test_visible_dossier_sends_once_and_keeps_other_writing_privately(self):
        self.committed(self.save_draft("desktop", self.ref, "t1", "Desktop saved these words"))
        phone = self.visible("phone", "Phone sends these words")
        prepared = self.committed(self.store.command("owner", phone))
        self.assertEqual(self.history(), [])
        pending = self.store.view("owner", "editor_state", self.scope)
        self.assertEqual(pending["draft"]["body"], "Desktop saved these words")
        self.assertEqual(pending["submissions"]["reply_through"], 0)
        self.committed(self.save_draft("desktop", self.ref, "t1", "Desktop edited while Send waits", revision=1))
        self.rejected(self.store.command("owner", self.visible("peer", "Desktop sends too", prepared["seq"])),
                      "REPLY_ALREADY_PREPARED")
        send = self.send(prepared)
        receipt = self.store.command("owner", send)
        sent = self.committed(receipt)
        self.assertEqual(self.store.command("owner", send), receipt)
        self.assertEqual(self.store.command("owner", phone)["result"], prepared)
        message = self.source({"kind": "message", "id": sent["message_id"]})
        self.assertEqual(message["body"], "Phone sends these words")
        self.assertIsNone(message["reply_to"])
        self.assertEqual(self.sql("SELECT count(*) FROM messages WHERE topic_id='t1' AND operation_id='send-phone'"), [(1,)])
        self.rejected(self.store.command("owner", self.visible("late", "Desktop sends too")), "REPLY_ALREADY_PREPARED")
        self.assertEqual(self.store.view("owner", "editor_state", self.scope)["draft"]["body"], "")
        self.assertEqual(self.history("agent-a"), [])
        retained = self.history()[0]
        self.assertEqual(retained["replaced_by"]["id"], sent["message_id"])
        self.assertEqual([item["body"] for item in retained["versions"]],
                         ["Desktop saved these words", "Desktop edited while Send waits"])

        keep = self.envelope("submission.keep_discarded_reply", {}, {
            "submission_id": prepared["submission_id"], "writing": {"body": "Desktop kept typing"},
        }, expected={"reply_through": 0}, op="discarded:submission-phone:desktop")
        self.committed(self.store.command("owner", keep))
        self.assertEqual([(item["body"], item["saved"]) for item in self.history()[0]["versions"]],
                         [("Desktop saved these words", True), ("Desktop edited while Send waits", True),
                          ("Desktop kept typing", False)])

    def test_refusal_and_retry_keep_the_other_draft(self):
        self.committed(self.save_draft("desktop", self.ref, "t1", "Desktop kept these words"))
        through = 0
        for media in ("first-file", "second-file"):
            self.ready(media, "notes.txt", content_type="text/plain", data=b"Draft reference")
            self.committed(self.command("message.post", {
                "body": "Existing reference", "attachments": [{"id": media}],
            }, target={"topic_id": "t1"}))
            prepared = self.committed(self.store.command("owner", self.visible(
                media, "Phone sends these words", through, attachments=[{"id": media}])))
            approved = media_removal.plan(self.store, "owner", {"media_ids": [media]})
            media_removal.remove(self.store, "owner", dict(approved, operation_id="remove-" + media))
            receipt = self.store.command("owner", self.send(prepared))
            self.rejected(receipt, "MEDIA_REMOVED")
            self.assertEqual(self.history(), [])
            state = self.store.view("owner", "editor_state", self.scope)
            self.assertEqual(state["draft"]["body"], "Desktop kept these words")
            self.assertEqual(state["submissions"]["reply_through"], 0)
            self.assertEqual(self.store.command("owner", self.send(prepared)), receipt)
            through = prepared["seq"]
        # The desktop did not reload or learn either failed reservation.
        retried = self.committed(self.store.command("owner", self.visible("retry", "Phone sends these words")))
        sent = self.committed(self.store.command("owner", self.send(retried)))
        self.assertEqual(self.source({"kind": "message", "id": sent["message_id"]})["body"], "Phone sends these words")
        self.assertEqual([item["body"] for item in self.history()[0]["versions"]], ["Desktop kept these words"])

    def test_visible_dossier_keeps_its_topic_and_validates_root_fields(self):
        operation = self.visible("phone", "Not a reply", reply_to=self.opening["id"])
        self.rejected(self.store.command("owner", operation), "INVALID_ARGUMENT")
        operation = self.visible("other-topic", "Still in this topic")
        operation["target"]["topic_id"] = "elsewhere"
        self.rejected(self.store.command("owner", operation), "INVALID_ARGUMENT")
        operation["args"]["visible_reply"]["source_ref"] = {"kind": "topic"}
        operation["operation_id"] = "missing-source-id"
        self.rejected(self.store.command("owner", operation), "INVALID_ARGUMENT")

    def test_undo_set_aside_does_not_reopen_a_superseded_send(self):
        first = self.committed(self.store.command("owner", self.visible("first", "Already sent by the other device")))
        submission = first["submission_id"]
        self.committed(self.command("submission.set_aside", {"submission_id": submission, "aside": True},
                                    op="aside:" + submission + ":put"))
        second = self.committed(self.store.command(
            "owner", self.visible("second", "Already sent by the other device", first["seq"])))
        self.committed(self.store.command("owner", self.send(second)))
        self.committed(self.command("submission.set_aside", {"submission_id": submission, "aside": False},
                                    op="aside:" + submission + ":undo"))
        self.rejected(self.store.command("owner", self.send(first)), "REPLY_ALREADY_PREPARED")
        self.assertEqual(self.sql("SELECT count(*) FROM messages WHERE topic_id='t1' AND operation_id IN ('send-first','send-second')"),
                         [(1,)])

    def test_first_peer_save_can_arrive_during_preparation(self):
        prepared = self.committed(self.store.command("owner", self.visible("phone", "The phone publishes this")))
        pending = self.store.view("owner", "editor_state", self.scope)
        self.assertIsNone(pending["draft"])
        self.assertEqual(pending["submissions"]["reply_through"], 0)
        self.committed(self.save_draft("desktop", self.ref, "t1", "The desktop saves its first draft"))
        result = self.committed(self.store.command("owner", self.send(prepared)))
        self.assertEqual(result["next_draft"]["id"], "desktop")
        self.assertEqual(self.store.view("owner", "editor_state", self.scope)["draft"]["body"], "")
        self.assertEqual([item["body"] for item in self.history()[0]["versions"]],
                         ["The desktop saves its first draft"])
