from __future__ import annotations

from contextlib import closing
import sqlite3
from unittest.mock import patch

from aim_next import owner_signal
from reader_fixture import ReaderCase
import test_ask_choice
import test_for_you_721
import test_message_edit
import test_question_resolution_932


class NoResponseCase(ReaderCase):
    ask = test_question_resolution_932.QuestionResolution932.ask
    question = test_question_resolution_932.QuestionResolution932.question
    member = test_message_edit.EditCase.member
    for_you = test_for_you_721.ForYouCase.for_you
    reopen = test_ask_choice.AskChoiceCase.reopen_stale

    def setUp(self):
        super().setUp()
        with closing(sqlite3.connect(str(self.path))) as db, db:
            db.execute("INSERT INTO actors(id,kind,name) VALUES ('third','human','Third reader')")
        for person in ("other-reader", "third"):
            self.member(person, True)
            self.participation(person, True)

    def close(self, ask, actor="other-reader", revision=1, op=None):
        return self.command("message.no_response", {}, {"message_id": ask},
                            {"message_revision": revision}, actor=actor, op=op)

    def rows(self, ask, waiting):
        page = self.store.view("other-reader", "person", {"person_id": "owner", "part": "waiting_on_me"})
        people = [row["question"] for row in page["items"] if row["message_id"] == ask]
        inbox = [row["wait"] for row in self.for_you("other-reader")["items"] if row.get("wait", {}).get("ask_id") == ask]
        for rows in (people, inbox):
            self.assertEqual(len(rows), int(waiting), rows)
            if waiting:
                self.assertTrue(rows[0]["can_close_no_response"])
        if waiting:
            self.assertEqual(inbox[0]["revision"], 1)

    def test_quiet_per_person_and_exact_replay(self):
        ask = self.ask("owner", ["other-reader", "third"])
        self.assertNotIn("can_close_no_response", self.question(ask))
        self.assertTrue(self.question(ask, "other-reader")["can_close_no_response"])
        self.rows(ask, True)
        with patch.object(owner_signal, "record_mention") as signal:
            saved = self.committed(self.close(ask, op="quiet"))
            reply = saved["reply_id"]
            self.assertEqual(self.committed(self.close(ask, op="quiet"))["reply_id"], reply)
            signal.assert_not_called()
        self.assertEqual(self.sql("SELECT id,author_id,intent,addressees,private_to FROM messages WHERE reply_to=?", (ask,)),
                         [(reply, "other-reader", "tell", "[]", None)])
        record = self.source({"kind": "message", "id": reply})
        self.assertEqual(record["body"], "Other fixture reader marked this as needing no reply. Reopen if that's wrong.")
        for actor in ("owner", "other-reader"):
            q = self.question(ask, actor)
            self.assertEqual(q["waiting_on"], ["third"])
            self.assertTrue(q["can_reopen"])
            self.assertEqual(q["no_response"], dict(reply_id=reply, by="other-reader", at_ms=record["sent_ms"]))
        self.rejected(self.close(ask), "QUESTION_NOT_WAITING")
        self.rows(ask, False)
        self.rejected(self.reopen(ask, reply, actor="third"), "FORBIDDEN")
        other = self.committed(self.close(ask, actor="third"))["reply_id"]
        self.assertEqual({entry["reply_id"] for entry in self.question(ask)["no_responses"]}, {reply, other})
        self.assertEqual(self.committed(self.reopen(ask, reply))["removal"]["kind"], "retracted")
        self.assertEqual(self.question(ask)["waiting_on"], ["other-reader"])
        self.rows(ask, True)
        self.assertEqual(self.question(ask, "other-reader")["no_response_retracted_through"], saved["reply_commit_seq"])
        self.rejected(self.reopen(ask, reply), "STALE_ANSWER_CHANGED")
        self.committed(self.reopen(ask, other, actor="third"))
        self.assertNotIn("no_response", self.question(ask))

    def test_manual_cover_actions_require_a_visible_plain_ask_for_the_reader(self):
        ask = self.ask("other-reader")
        waits = [{"message_id": ask, "text": "Question?", "default": "Later"}]
        self.committed(self.command("stack.cover", {"nature": "Question", "waiting": waits},
                                    {"message_id": ask}, {"cover_revision": 0}, actor="agent-a"))

        def cover(actor="owner"):
            return self.store.view(actor, "dossier_cover", {"message_id": ask})["cover"]["waiting"]

        self.assertFalse(cover("third")[0].get("can_close_no_response"))
        self.assertTrue(cover()[0]["can_close_no_response"])
        self.assertEqual((cover()[0]["ask_id"], cover()[0]["revision"]), (ask, 1))
        reply = self.committed(self.close(ask, "owner"))["reply_id"]
        self.assertEqual(cover(), [])
        for actor in ("owner", "other-reader", "third"):
            value = self.store.view(actor, "dossier_cover", {"message_id": ask})["cover"]
            if actor == "third":
                self.assertNotIn("no_responses", value)
            else:
                self.assertEqual(value["no_responses"][0]["reply_id"], reply)
                self.assertTrue(value["no_responses"][0]["can_reopen"])
        self.committed(self.reopen(ask, reply, actor="other-reader"))
        self.assertTrue(cover()[0]["can_close_no_response"])

    def test_explicit_cover_waits_for_two_people_close_independently(self):
        ask = self.ask("other-reader", ["owner", "third"])
        waits = [{"message_id": ask, "text": name, "default": "Later"} for name in ("Owner", "Third")]
        self.committed(self.command("stack.cover", {"nature": "Question", "waiting": waits},
                                    {"message_id": ask}, {"cover_revision": 0}, actor="agent-a"))
        # Authored manual waits default to the owner. Exercise a carried,
        # explicitly addressed wait without allowing that field on writes.
        self.sql("UPDATE message_acts SET value=json_set(value,'$.waiting[1].actor_id','third') "
                 "WHERE message_id=? AND kind='cover' AND revision=1", (ask,))

        def cover(who):
            return self.store.view(who, "dossier_cover", {"message_id": ask})["cover"]

        first = self.committed(self.close(ask, "owner"))["reply_id"]
        third = cover("third")
        self.assertEqual([row["text"] for row in third["waiting"]], ["Third"])
        self.assertTrue(third["waiting"][0]["can_close_no_response"])
        self.assertNotIn("no_responses", third)
        second = self.committed(self.close(ask, "third"))["reply_id"]
        self.assertEqual(cover("third")["no_responses"][0]["reply_id"], second)
        self.assertEqual({r["reply_id"] for r in cover("other-reader")["no_responses"]}, {first, second})
        self.committed(self.reopen(ask, second, actor="third"))
        self.assertEqual([row["text"] for row in cover("third")["waiting"]], ["Third"])

    def test_unavailable_and_record_questions_do_not_offer_reopen(self):
        ask = self.ask("owner", ["other-reader"])
        self.committed(self.close(ask))
        self.assertTrue(self.question(ask)["can_reopen"])
        archive = test_question_resolution_932.QuestionResolution932.archive
        archive(self, True)
        self.assertFalse(self.question(ask).get("can_reopen"))
        archive(self, False)
        self.sql("UPDATE topics SET replaced_by='replacement' WHERE id='t1'")
        self.assertFalse(self.question(ask).get("can_reopen"))
        self.sql("UPDATE topics SET replaced_by=NULL WHERE id='t1'")
        with patch("aim_next.outcome_asks.record_ask", return_value=True), patch("aim_next.no_response.record_ask", return_value=True):
            self.assertFalse(self.question(ask).get("can_reopen"))

    def test_conversation_reopens_for_closer_and_asker(self):
        topic = self.store.view("owner", "conversation", {"workspace_id": "w1"})["conversation"]["topic_id"]
        ask = self.ask("owner", ["other-reader"], topic=topic)
        for actor in ("other-reader", "owner"):
            reply = self.committed(self.close(ask))["reply_id"]
            self.assertEqual(self.sql("SELECT actor_id FROM conversation_waits WHERE ask_id=?", (ask,)), [])
            self.rows(ask, False)
            self.committed(self.reopen(ask, reply, actor=actor))
            self.assertEqual(self.sql("SELECT actor_id FROM conversation_waits WHERE ask_id=?", (ask,)), [("other-reader",)])
            self.rows(ask, True)

    def test_only_plain_current_human_asks_and_internal_quiet_tells(self):
        ask = self.ask("owner", ["other-reader"])
        for actor in ("owner", "third", "agent-a"):
            self.rejected(self.close(ask, actor), "NOT_ASKED")
        self.rejected(self.close(ask, revision=2), "REVISION_CONFLICT")
        self.rejected(self.command("message.post", {"intent": "tell", "reply_to": ask, "body": "No."},
                                   {"topic_id": "t1"}, actor="other-reader"), "INVALID_ARGUMENT")
        linked = self.ask("agent-a", ["other-reader"])
        self.assertEqual(self.sql("SELECT active FROM ask_cover_links WHERE ask_id=? AND actor_id='other-reader'",
                                  (linked,)), [(1,)])
        for excluded in (self.ask("owner", ["other-reader"], go_ahead=True), linked):
            self.assertNotIn("can_close_no_response", self.question(excluded, "other-reader"))
            self.rejected(self.close(excluded), "QUESTION_NOT_WAITING")

    def test_revision_authority_and_open_edit_are_fenced(self):
        ask = self.ask("owner", ["other-reader"])
        target = {"message_id": ask}
        self.rejected(self.command("message.no_response", {}, target, actor="other-reader"), "INVALID_ARGUMENT")
        self.rejected(self.command("message.no_response", {"body": "Arbitrary words"}, target,
                                   {"message_revision": 1}, actor="other-reader"), "INVALID_ARGUMENT")
        stale = self.envelope("message.no_response", target, {}, {"message_revision": 1})
        stale["expected"]["authority"]["authority_epoch"] = "other-epoch"
        self.rejected(self.store.command("other-reader", stale), "AUTHORITY_CHANGED")
        self.committed(self.command("message.edit", {"body": "What time tomorrow?"}, target,
                                    {"message_revision": 1}))
        self.rejected(self.close(ask), "REVISION_CONFLICT")
        self.assertEqual(self.for_you("other-reader")["items"][0]["wait"]["revision"], 2)
        reply = self.committed(self.close(ask, revision=2))["reply_id"]
        self.committed(self.command("message.edit_open", {"holder": "draft"}, {"message_id": reply},
                                    actor="other-reader"))
        self.rejected(self.reopen(ask, reply), "MESSAGE_HELD")
        self.assertFalse(self.question(ask).get("can_reopen"))
        self.committed(self.command("message.edit_close", {"holder": "draft"}, {"message_id": reply},
                                    actor="other-reader"))
        self.assertTrue(self.question(ask)["can_reopen"])
        self.committed(self.reopen(ask, reply, op="first-reopen"))
        replacement = self.committed(self.close(ask, revision=2))["reply_id"]
        self.assertNotEqual(reply, replacement)
        self.assertEqual(self.committed(self.reopen(ask, reply, op="first-reopen"))["reply_id"], reply)
        self.rejected(self.reopen(ask, reply), "STALE_ANSWER_CHANGED")
        self.assertEqual(self.question(ask)["no_response"]["reply_id"], replacement)

    def test_reopen_cannot_retract_edited_forged_or_superseded_reply(self):
        for case in ("edited", "forged", "another answer"):
            ask = self.ask("owner", ["other-reader"])
            def written():
                return self.committed(self.command("message.post", {
                    "reply_to": ask, "body": "Other fixture reader marked this as needing no reply. Reopen if that's wrong."
                }, {"topic_id": "t1"}, actor="other-reader"))["message_id"]
            reply = written() if case == "forged" else self.committed(self.close(ask))["reply_id"]
            if case == "edited":
                self.committed(self.command("message.edit", {"body": "My answer changed."}, {"message_id": reply},
                                            {"message_revision": 1}, actor="other-reader"))
            if case == "another answer":
                written()
            self.assertFalse(self.question(ask).get("can_reopen"))
            self.rejected(self.reopen(ask, reply), "STALE_ANSWER_CHANGED")
            self.assertEqual(self.sql("SELECT 1 FROM message_removals WHERE message_id=?", (reply,)), [])
