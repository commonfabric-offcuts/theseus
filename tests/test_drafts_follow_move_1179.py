from __future__ import annotations

import json

from aim_next import drafts
from reader_fixture import ReaderCase
import test_dossier_lift_1166


class DraftsFollowMove(ReaderCase):
    post = test_dossier_lift_1166.DossierLiftCase.post
    move = test_dossier_lift_1166.DossierLiftCase.move
    offer = test_dossier_lift_1166.DossierLiftCase.offer
    lift = test_dossier_lift_1166.DossierLiftCase.lift

    def destination(self):
        self.committed(self.command("opening.save", {
            "workspace_id": "w1", "topic_id": "destination", "title": "Destination",
            "participants": [], "body": "", "attachments": [],
        }, target={"opening_id": "opening-destination"}, expected={"opening_revision": 0}))
        self.committed(self.command("opening.publish", target={"opening_id": "opening-destination"},
                                    expected={"opening_revision": 1}))
        return "destination"

    def draft(self, source, topic, actor="owner"):
        result = self.store.view(actor, "editor_state", {"source_ref": source, "topic_id": topic})
        self.assertNotIn("error", result, result)
        return result["draft"]

    def test_move_preserves_identity_and_notifies_only_the_writer(self):
        destination = self.destination()
        root = self.post("Plan")
        nested = {"kind": "message", "id": self.post("Detail", reply_to=root)}
        unrelated = {"kind": "message", "id": self.post("Another plan")}
        self.committed(self.save_draft("draft", nested, "t1", "Private reply"))
        self.committed(self.save_draft("unrelated", unrelated, "t1", "Stays here"))
        self.committed(self.command("draft.save", {
            "source_ref": nested, "topic_id": "t1", "generation": "ga", "body": "Agent's private reply",
        }, target={"draft_id": "agent-draft"}, expected={"draft_revision": 0}, actor="agent-a"))
        original = self.draft(nested, "t1")

        moved = self.move(root, {"topic_id": destination}, op="move-dossier")
        self.committed(moved)
        self.assertEqual(self.move(root, {"topic_id": destination}, op="move-dossier"), moved)

        self.assertEqual(self.draft(nested, destination), dict(original, revision=2))
        self.assertIsNone(self.draft(nested, "t1"))
        self.assertEqual(self.draft(unrelated, "t1")["revision"], 1)
        self.assertEqual(self.draft(nested, destination, "agent-a")["body"], "Agent's private reply")
        self.assertEqual(self.sql(
            "SELECT scope_kind,scope_id,version FROM changes WHERE resource_kind='draft' AND resource_id=? ORDER BY seq",
            ("draft",),
        ), [("actor", "owner", 1), ("actor", "owner", 2)])
        stale = self.save_draft("draft", nested, "t1", "Typed in the old tab", revision=1)
        self.rejected(stale, "REVISION_CONFLICT")
        self.assertEqual(self.draft(nested, destination), dict(original, revision=2))

    def test_existing_destination_slot_preserves_both_drafts(self):
        destination = self.destination()
        root = self.post("Plan")
        source = {"kind": "message", "id": root}
        self.committed(self.save_draft("here", source, "t1", "Private words here"))
        self.committed(self.save_draft("there", source, destination, "Private words there"))
        before = [self.draft(source, topic) for topic in ("t1", destination)]

        self.committed(self.move(root, {"topic_id": destination}))

        self.assertEqual([self.draft(source, topic) for topic in ("t1", destination)], before)

    def test_lift_and_undo_move_a_draft_twice(self):
        root = self.post("Plan")
        source = {"kind": "message", "id": root}
        self.committed(self.save_draft("draft", source, "t1", "Private note to reply with"))
        original = self.draft(source, "t1")
        destination = self.lift(root, op="lift")["topic_id"]
        self.assertEqual(self.draft(source, destination), dict(original, revision=2))

        self.committed(self.move(root, {"undo": "lift"}, source=destination, revision=1))

        self.assertEqual(self.draft(source, "t1"), dict(original, revision=3))
        self.assertIsNone(self.draft(source, destination))

    def test_prepare_and_send_the_moved_draft_in_its_destination(self):
        root = self.post("Plan")
        source = {"kind": "message", "id": root}
        self.committed(self.save_draft("draft", source, "t1", "A reply"))
        destination = self.lift(root)["topic_id"]
        self.committed(self.prepare("draft", destination, revision=2))
        sent = self.committed(self.command("message.send", {"submission_id": "s1"},
                                          target={"topic_id": destination}, op="send-1"))
        self.assertEqual(self.sql("SELECT topic_id,reply_to,body FROM messages WHERE id=?", (sent["message_id"],)),
                         [(destination, root, "A reply")])

    def test_implicit_prepared_reply_refuses_after_move_with_words_retained(self):
        root = self.post("Plan")
        source = {"kind": "message", "id": root}
        self.committed(self.save_draft("draft", source, "t1", "Prepared reply"))
        self.committed(self.prepare("draft", "t1"))
        self.lift(root)

        attempt = self.command("message.send", {"submission_id": "s1"}, target={"topic_id": "t1"}, op="send-1")

        self.rejected(attempt, "INVALID_REPLY")
        self.assertEqual(self.sql("SELECT id FROM messages WHERE body='Prepared reply'"), [])
        unsent = self.store.view("owner", "submissions", {"unsent": True})["items"]
        self.assertEqual([(entry["id"], entry["send_status"]) for entry in unsent], [("s1", "rejected")])
        snapshot = self.store.view("owner", "submission", {"submission_id": "s1"})
        self.assertEqual((snapshot["topic_id"], snapshot["body"]), ("t1", "Prepared reply"))

    def test_visible_prepared_reply_also_keeps_the_original_destination(self):
        root = self.post("Plan")
        source = {"kind": "message", "id": root}
        self.committed(self.command("submission.prepare", {
            "draft_id": "draft", "submission_id": "reply", "send_operation_id": "send-visible",
            "visible_reply": {"source_ref": source, "body": "Visible reply"},
        }, target={"topic_id": "t1"}, expected={"draft_revision": 0, "reply_through": 0}))
        self.lift(root)

        refused = self.command("message.send", {"submission_id": "reply"},
                               target={"topic_id": "t1"}, op="send-visible")

        self.rejected(refused, "INVALID_REPLY")
        snapshot = self.store.view("owner", "submission", {"submission_id": "reply"})
        self.assertEqual((snapshot["topic_id"], snapshot["body"]), ("t1", "Visible reply"))

    def test_draft_lookup_uses_exact_slot_indexes(self):
        plan = self.sql("EXPLAIN QUERY PLAN " + drafts.MOVED_REPLY_DRAFTS, {
            "people": json.dumps(["owner", "agent-a"]), "keys": json.dumps(['["message","m-one"]']),
            "source": "t1", "destination": "destination",
        })
        details = [row[-1] for row in plan]
        for table in ("d", "taken"):
            self.assertTrue(any(f"SEARCH {table} USING" in detail and
                                "(actor_id=? AND source_key=? AND topic_id=?)" in detail
                                for detail in details), details)
