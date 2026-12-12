from __future__ import annotations

from reader_fixture import ReaderCase


class ClearDraftHistoryCase(ReaderCase):
    def setUp(self):
        super().setUp()
        self.scope = {"source_ref": self.opening, "topic_id": "t1"}

    def prepare_history(self, name, actor="owner", scope=None, attachments=()):
        scope = self.scope if scope is None else scope
        state = self.store.view(actor, "editor_state", scope)
        draft = state["draft"]
        draft_id = draft["id"] if draft else "draft-" + name
        saved = self.committed(self.command("draft.save", dict(
            scope, body="Saved words " + name, generation=draft["generation"] if draft else "gA",
            attachments=list(attachments)),
            target={"draft_id": draft_id}, expected={"draft_revision": draft["revision"] if draft else 0},
            actor=actor))
        return self.committed(self.command("submission.prepare", {
            "draft_id": draft_id, "submission_id": "submission-" + name, "send_operation_id": "send-" + name,
            "visible_reply": {"source_ref": scope["source_ref"], "body": "Sent words " + name},
        }, target={"topic_id": scope["topic_id"]},
            expected={"draft_revision": saved["draft_revision"], "reply_through": state["submissions"]["reply_through"]},
            actor=actor))

    def send_history(self, prep, actor="owner", topic_id="t1"):
        return self.command("message.send", {"submission_id": prep["submission_id"]},
                            target={"topic_id": topic_id}, op=prep["send_operation_id"], actor=actor)

    def history(self, actor="owner", scope=None, **page):
        return self.store.view(actor, "reply_draft_history", dict(self.scope if scope is None else scope, **page))

    def editor(self, actor="owner", scope=None):
        return self.store.view(actor, "editor_state", self.scope if scope is None else scope)["submissions"]

    def yours(self, actor="owner"):
        page = self.store.view(actor, "topic_messages", {"topic_id": "t1"})
        return next(item["yours"] for item in page["items"] if item["id"] == self.opening["id"])

    def clear(self, op, scope=None):
        return self.command("reply_draft_history.clear", self.scope if scope is None else scope, op=op)

    def restore(self, clear_id, actor="owner", scope=None, op=None):
        return self.command("reply_draft_history.restore",
                            dict(self.scope if scope is None else scope, clear_operation_id=clear_id),
                            actor=actor, op=op)

    def test_history_labels_attachments_kept_as_ids_in_a_saved_draft(self):
        attachments = [
            {"id": "history-image", "name": "photo.png", "content_type": "image/png"},
            {"id": "history-file", "name": "notes.txt", "content_type": "text/plain"},
        ]
        for ref in attachments:
            self.committed(self.command("media.begin", {
                "name": ref["name"], "content_type": ref["content_type"], "size_bytes": 3,
                "sha256": "0" * 64, "publish_operation_id": "publish-" + ref["id"],
            }, target={"media_id": ref["id"]}, expected={"media_revision": 0}))
        prepared = self.prepare_history("labelled", attachments=[{"id": ref["id"]} for ref in attachments])
        self.committed(self.send_history(prepared))
        versions = self.history()["items"][0]["versions"]
        self.assertEqual(versions[0]["attachments"], attachments)

    def test_clear_changes_three_readers_and_preserves_receipts_and_other_editors(self):
        self.participation("other-reader", True)
        first = self.prepare_history("first")
        sent = self.send_history(first)
        self.committed(sent)
        self.committed(self.send_history(self.prepare_history("other-reader", "other-reader"), "other-reader"))
        other_scope = {"source_ref": {"kind": "message", "id": sent["result"]["message_id"]}, "topic_id": "t1"}
        self.committed(self.send_history(self.prepare_history("other-source", scope=other_scope)))
        pending = self.prepare_history("pending")
        other_history = self.history("other-reader")
        other_yours = self.yours("other-reader")
        other_source_history = self.history(scope=other_scope)
        self.assertTrue(other_history["items"])
        self.assertTrue(other_source_history["items"])
        before = self.yours()["version"]
        self.assertEqual(self.yours()["discarded_reply_topics"], ["t1"])
        self.assertTrue(self.editor()["discarded_reply"])
        changes = {"scope": {"kind": "actor", "id": "owner"}}
        checkpoint = self.store.view("owner", "changes", changes)["checkpoint"]

        clear = self.clear("clear-one")
        result = self.committed(clear)
        self.assertEqual(result["cleared_through"], first["seq"])
        self.assertEqual(result["previous_cleared_through"], 0)
        self.assertEqual(self.history()["items"], [])
        self.assertFalse(self.editor().get("discarded_reply", False))
        self.assertEqual(self.editor()["reply_through"], pending["seq"])
        self.assertNotIn("t1", self.yours().get("discarded_reply_topics", []))
        self.assertEqual(self.yours()["version"], before + 1)
        notices = self.store.view("owner", "changes", dict(changes, cursor=checkpoint))["items"]
        self.assertEqual([(row["resource_kind"], row["resource_id"], row["version"]) for row in notices],
                         [("yours", self.opening["id"], before + 1)])
        self.assertEqual(self.history("other-reader"), other_history)
        self.assertEqual(self.yours("other-reader"), other_yours)
        self.assertEqual(self.history(scope=other_scope), other_source_history)
        self.assertEqual(self.send_history(first), sent)
        self.rejected(self.restore("clear-one", "other-reader"), "FORBIDDEN")
        self.rejected(self.restore("clear-one", scope=other_scope), "FORBIDDEN")

        self.committed(self.send_history(pending))
        self.assertEqual([row["id"] for row in self.history()["items"]], [pending["submission_id"]])
        self.assertTrue(self.editor()["discarded_reply"])
        self.assertEqual(self.yours()["discarded_reply_topics"], ["t1"])
        self.assertEqual(self.clear("clear-one"), clear)
        before_undo = self.yours()["version"]
        undo = self.restore("clear-one", op="restore-one")
        self.assertEqual(self.committed(undo)["cleared_through"], 0)
        self.assertEqual(self.restore("clear-one", op="restore-one"), undo)
        self.assertEqual(self.yours()["version"], before_undo + 1)
        page = self.history(limit=1)
        self.assertEqual([row["id"] for row in page["items"]], [first["submission_id"]])
        self.assertEqual([row["id"] for row in self.history(cursor=page["next_cursor"])["items"]],
                         [pending["submission_id"]])

    def test_restore_only_the_latest_clear_returns_to_its_previous_cutoff(self):
        first = self.prepare_history("first")
        self.committed(self.send_history(first))
        self.committed(self.clear("clear-first"))
        second = self.prepare_history("second")
        self.committed(self.send_history(second))
        self.committed(self.clear("clear-second"))
        self.rejected(self.restore("clear-first"), "REVISION_CONFLICT")
        self.assertEqual(self.history()["items"], [])
        self.assertEqual(self.committed(self.restore("clear-second"))["cleared_through"], first["seq"])
        self.assertEqual([row["id"] for row in self.history()["items"]], [second["submission_id"]])
        self.rejected(self.restore("clear-second"), "REVISION_CONFLICT")

    def test_an_older_preparation_accepted_after_clear_appears_in_history(self):
        older = self.prepare_history("older")
        newer = self.prepare_history("newer")
        self.assertLess(older["seq"], newer["seq"])
        newer_send = self.send_history(newer)
        self.committed(newer_send)
        self.assertEqual(self.committed(self.clear("clear-newer"))["cleared_through"], newer["seq"])
        self.assertFalse(self.editor().get("discarded_reply", False))
        self.assertNotIn("t1", self.yours().get("discarded_reply_topics", []))

        older_send = self.send_history(older)
        self.committed(older_send)
        self.assertEqual([row["id"] for row in self.history()["items"]], [older["submission_id"]])
        self.assertTrue(self.editor()["discarded_reply"])
        self.assertEqual(self.yours()["discarded_reply_topics"], ["t1"])
        self.assertEqual(self.send_history(older), older_send)
        self.assertEqual(self.send_history(newer), newer_send)

        self.committed(self.clear("clear-older"))
        self.assertEqual(self.history()["items"], [])
        self.committed(self.restore("clear-older"))
        self.assertEqual([row["id"] for row in self.history()["items"]], [older["submission_id"]])

    def test_topic_composer_clear_and_undo_retain_its_separate_history(self):
        scope = {"source_ref": {"kind": "topic", "id": "t1"}, "topic_id": "t1"}
        prepared = self.prepare_history("composer", scope=scope)
        self.committed(self.send_history(prepared))
        self.committed(self.send_history(self.prepare_history("reply")))
        before = self.history(scope=scope)
        self.assertTrue(before["items"])
        self.committed(self.clear("clear-composer", scope=scope))
        self.assertEqual(self.history(scope=scope)["items"], [])
        self.assertFalse(self.editor(scope=scope).get("discarded_reply", False))
        self.assertEqual(self.yours()["discarded_reply_topics"], ["t1"])
        self.committed(self.restore("clear-composer", scope=scope))
        self.assertEqual(self.history(scope=scope), before)
        self.assertTrue(self.editor(scope=scope)["discarded_reply"])
