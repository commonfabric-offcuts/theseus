"""The published reply owns the writing. The saved decision keeps only its label."""
from __future__ import annotations

from aim_next.contract import LIMITS
import reader_fixture as fixtures
import test_ask_choice as choices
import test_media as media


class CoverNoteCase(fixtures.ReaderCase):
    ask = choices.AskChoiceCase.ask
    link = choices.AskChoiceCase.link
    waiting = choices.AskChoiceCase.waiting
    archive_roots = choices.AskChoiceCase.archive_roots
    png_fixture = media.MediaCase.png_fixture
    begin = media.MediaCase.begin
    publish = media.MediaCase.publish
    ready = media.MediaCase.ready

    def answer(self, ask, args, *, op=None, revision=0):
        go = "answer" in args
        return self.command("message.answer" if go else "message.choose", args, {"message_id": ask},
                            {"message_revision": 1, **({"answer_revision": revision} if go else {})}, op=op)

    def message(self, reply):
        return self.source({"kind": "message", "id": reply}, actor="agent-a")

    def test_choice_note_image_replay_and_close(self):
        self.ready(data=self.png_fixture(), content_type="image/png")
        for closes in (None, 1):
            label = "Second · Mark done" if closes == 1 else "Second"
            ask = self.ask(options=("First", label), closes=closes)
            args = {"ordinal": 1, "note": "  Friday\nworks.  ", "attachments": [{"id": "media-one"}]}
            op = "pick-" + ask
            receipt = self.answer(ask, args, op=op)
            result = self.committed(receipt)
            self.assertEqual(self.answer(ask, args, op=op), receipt)
            self.rejected(self.answer(ask, dict(args, note="Another"), op=op), "OPERATION_PAYLOAD_MISMATCH")
            reply = result["choice"]["reply_id"]
            self.assertEqual(result["choice"], {"reply_id": reply, "option": label, "ordinal": 1})
            self.assertEqual(self.link(ask)[1]["choice"], result["choice"])
            self.assertEqual(self.waiting(ask), set())
            self.assertEqual(ask in self.archive_roots(), closes == 1)
            self.assertEqual(self.sql("SELECT id FROM messages WHERE reply_to=?", (ask,)), [(reply,)])
            sent = self.message(reply)
            self.assertEqual(sent["body"], label + "\n\nFriday\nworks.")
            self.assertEqual([ref["id"] for ref in sent["attachments"]], ["media-one"])

    def test_go_ahead_note_and_image_only_refusal_of_silent_noop(self):
        self.ready(data=self.png_fixture(), content_type="image/png")
        for answer, label in (("yes", "✅ Go ahead"), ("no", "🚫 Don't")):
            ask = self.ask(options=(), go_ahead=True)
            writing = {"note": "  Good to go. "} if answer == "yes" else {"attachments": [{"id": "media-one"}]}
            args = {"answer": answer, **writing}
            receipt = self.answer(ask, args, op=answer + "-one")
            result = self.committed(receipt)
            self.assertEqual(self.answer(ask, args, op=answer + "-one"), receipt)
            self.assertEqual(result["answer"], answer)
            sent = self.message(result["reply_id"])
            self.assertEqual(sent["body"], label + ("\n\nGood to go." if answer == "yes" else ""))
            self.assertEqual([ref["id"] for ref in sent["attachments"]], [] if answer == "yes" else ["media-one"])
            self.rejected(self.answer(ask, args, revision=1), "INVALID_ARGUMENT")
            self.assertFalse(self.committed(self.answer(ask, {"answer": answer}, revision=1))["changed"])
            self.assertEqual(self.sql("SELECT id FROM messages WHERE reply_to=?", (ask,)), [(result["reply_id"],)])

    def test_unusable_writing_leaves_both_decisions_open(self):
        self.ready("private-image", self.png_fixture(), actor="agent-a", content_type="image/png")
        self.begin("still-uploading")
        for command in ({"ordinal": 0}, {"answer": "yes"}):
            ask = self.ask(options=(), go_ahead=True) if "answer" in command else self.ask()
            for writing, error in (
                ({"note": " \n", "attachments": []}, "INVALID_ARGUMENT"),
                ({"note": None}, "INVALID_ARGUMENT"),
                ({"attachments": []}, "INVALID_ARGUMENT"),
                ({"note": "x" * LIMITS["body_utf8_bytes"]}, "BODY_TOO_LARGE"),
                ({"attachments": [{"id": "private-image"}]}, "FORBIDDEN"),
                ({"attachments": [{"id": "still-uploading"}]}, "ATTACHMENT_NOT_READY"),
            ):
                with self.subTest(command=command, error=error):
                    self.rejected(self.answer(ask, {**command, **writing}), error)
                    self.assertEqual(self.sql("SELECT id FROM messages WHERE reply_to=?", (ask,)), [])
                    self.assertIn((ask, "owner"), self.waiting(ask))
            self.committed(self.answer(ask, command))

    def test_readable_file_from_another_writer_is_not_a_cover_upload(self):
        self.ready("shared", self.png_fixture(), actor="agent-a", content_type="image/png")
        refs = [{"id": "shared"}]
        sent = self.committed(self.command("message.post", {"body": "The route", "attachments": refs},
                                           {"topic_id": "t1"}, actor="agent-a"))
        carrier = self.source({"kind": "message", "id": sent["message_id"]})
        self.assertEqual(carrier["attachments"][0]["id"], "shared")
        for args in ({"ordinal": 0}, {"answer": "yes"}):
            ask = self.ask(options=(), go_ahead=True) if "answer" in args else self.ask()
            self.rejected(self.answer(ask, dict(args, attachments=refs)), "FORBIDDEN")
            self.assertIn((ask, "owner"), self.waiting(ask))

    def test_stale_closure_stays_strict(self):
        ask = self.ask()
        for writing in ({"note": "An explanation"}, {"attachments": [{"id": "media-one"}]}):
            self.rejected(self.command("message.close_stale", {"generation": 0, **writing},
                                       {"message_id": ask}, {"message_revision": 1}), "INVALID_ARGUMENT")
        self.assertIn((ask, "owner"), self.waiting(ask))
