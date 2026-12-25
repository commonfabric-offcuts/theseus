from __future__ import annotations

import json

from reader_fixture import ReaderCase


class RetiredDraftHistoryCase(ReaderCase):
    def test_old_history_clients_get_a_plain_refusal_without_changing_the_editor(self):
        for ref in (self.opening, {"kind": "topic", "id": "t1"}):
            scope = {"source_ref": ref, "topic_id": "t1"}
            self.committed(self.save_draft("draft-" + ref["kind"], ref, "t1", "Still writing"))
            before = self.store.view("owner", "editor_state", scope)
            for result in (
                self.store.view("owner", "reply_draft_history", scope),
                self.command("reply_draft_history.clear", scope),
                self.command("reply_draft_history.restore", dict(scope, clear_operation_id="old-clear")),
            ):
                self.rejected(result, "DRAFT_HISTORY_RETIRED")
                self.assertEqual(result["error"]["message"], "Draft history is no longer available.")
            self.assertEqual(self.store.view("owner", "editor_state", scope), before)
        self.assertEqual(self.sql("SELECT key FROM metadata WHERE key LIKE 'reply-draft-history:%'"), [])

    def test_two_visible_sends_leave_no_displaced_words_or_file_refs_in_core(self):
        self.committed(self.command("media.begin", {
            "name": "notes.txt", "content_type": "text/plain", "size_bytes": 3,
            "sha256": "0" * 64, "publish_operation_id": "upload",
        }, target={"media_id": "old-file"}, expected={"media_revision": 0}))
        for ref in (self.opening, {"kind": "topic", "id": "t1"}):
            scope = {"source_ref": ref, "topic_id": "t1"}
            for n in range(2):
                name = ref["kind"] + str(n)
                state = self.store.view("owner", "editor_state", scope)
                draft = state["draft"] or {"id": "draft-" + name, "generation": "gA", "revision": 0}
                saved = self.committed(self.command("draft.save", dict(
                    scope, body="Displaced " + name, generation=draft["generation"], attachments=[{"id": "old-file"}]),
                    target={"draft_id": draft["id"]}, expected={"draft_revision": draft["revision"]}))
                prepared = self.committed(self.command("submission.prepare", {
                    "draft_id": draft["id"], "submission_id": "sub-" + name, "send_operation_id": "send-" + name,
                    "visible_reply": {"source_ref": ref, "body": "Sent " + name},
                }, target={"topic_id": "t1"}, expected={"draft_revision": saved["draft_revision"],
                                                        "reply_through": state["submissions"]["reply_through"]}))
                send = self.envelope("message.send", {"topic_id": "t1"}, {"submission_id": prepared["submission_id"]},
                                     op=prepared["send_operation_id"])
                receipt = self.store.command("owner", send)
                result = self.committed(receipt)
                self.assertEqual(self.store.command("owner", send), receipt)
                self.assertEqual(self.source({"kind": "message", "id": result["message_id"]})["body"], "Sent " + name)
                state = self.store.view("owner", "editor_state", scope)
                self.assertEqual(state["draft"]["body"], "")
                self.assertEqual(state["draft"]["attachments"], [])
                self.assertNotIn("discarded_reply", state["submissions"])
                self.assertNotIn("discarded_dossier_draft", result)
                self.assertEqual(len(state["submissions"]["items"]), n + 1)
        self.assertEqual(self.sql("SELECT count(*) FROM messages WHERE operation_id LIKE 'send-%'"), [(4,)])
        for (payload,) in self.sql("SELECT metadata FROM submissions UNION ALL SELECT snapshot FROM submissions "
                                   "UNION ALL SELECT outcome FROM operations UNION ALL SELECT payload FROM drafts"):
            self.assertNotIn("Displaced ", payload)
            self.assertNotIn("discarded_reply", json.loads(payload))
            if json.loads(payload).get("kind") != "media.begin":
                self.assertNotIn("old-file", payload)

    def test_live_writing_version_cannot_go_backwards_when_old_history_is_ignored(self):
        # Existing tabs already saw a version raised by private history writes.
        self.sql("INSERT INTO changes(scope_kind,scope_id,resource_kind,resource_id,version) "
                 "VALUES ('actor','owner','yours',?,9)", (self.opening["id"],))

        def mine(actor="owner"):
            page = self.store.view(actor, "topic_messages", {"topic_id": "t1"})
            return next(item["yours"] for item in page["items"] if item["id"] == self.opening["id"])

        self.assertEqual(mine()["version"], 9)
        self.assertEqual(mine("agent-a")["version"], 0)
        self.committed(self.save_draft("new", self.opening, "t1", "New writing"))
        self.assertEqual(mine()["version"], 10)
        self.assertTrue(mine()["reply"])
        self.committed(self.save_draft("new", self.opening, "t1", "", revision=1))
        self.assertEqual(mine()["version"], 11)
        self.assertFalse(mine()["reply"])
        self.assertEqual(self.sql("SELECT version FROM changes WHERE resource_kind='yours' AND resource_id=? "
                                  "ORDER BY seq", (self.opening["id"],)), [(9,), (10,), (11,)])

    def test_pre_upgrade_history_is_inert_and_never_projected(self):
        # An older client once recorded these fields. Leave the immutable rows in place.
        key = json.dumps(["message", self.opening["id"]], separators=(",", ":"))
        mark = "reply-draft-history:" + b"owner".hex().upper() + ":" + key.encode().hex().upper() + ":t1"
        self.sql("INSERT INTO metadata(key,value) VALUES (?,?)", (mark, "unreadable legacy mark"))
        self.sql("INSERT INTO submissions(id,actor_id,source_key,topic_id,prepare_operation_id,send_operation_id,"
                 "send_kind,authority_id,authority_epoch,metadata,snapshot) "
                 "VALUES ('old','owner',?,'t1','old-prep','old-send','message.send','id','epoch',?,'{}')",
                 (key, json.dumps({"id": "old", "reply_through": 0, "discarded_reply": {"body": "old writing"}})))
        scope = {"source_ref": self.opening, "topic_id": "t1"}
        state = self.store.view("owner", "editor_state", scope)
        self.assertNotIn("discarded_reply", state["submissions"]["items"][0])
        self.assertNotIn("old writing", json.dumps(state))
        self.committed(self.save_draft("active", self.opening, "t1", "Current draft"))
        page = self.store.view("owner", "topic_messages", {"topic_id": "t1"})
        yours = next(item["yours"] for item in page["items"] if item["id"] == self.opening["id"])
        self.assertTrue(yours["reply"])
        self.assertNotIn("discarded_reply_topics", yours)
        self.assertEqual(self.sql("SELECT value FROM metadata WHERE key=?", (mark,)), [("unreadable legacy mark",)])
