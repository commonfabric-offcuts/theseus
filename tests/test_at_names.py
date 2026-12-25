from __future__ import annotations

"""Writing from the page can add recipients by @name in prose (item 1137,
docs/reader.md "Naming who a message is to", aim_next/addressing.py).

The fixture outcome w1 is owned by owner (a person), with agent-a and agent-b
on its team and agent-a its coordinator; its topic t1 has owner and agent-a
taking part, and its conversation has owner and agent-a."""

import json
from pathlib import Path
import sqlite3
import unittest

import test_conversation



class AtNamesCase(test_conversation.ConversationCase):
    def page_reply(self, source_id, body, addressees=(), topic="t1"):
        """A reply written in the Reader about source_id (a fresh message of agent-a's when None),
        saved, frozen and sent as the page does."""
        if source_id is None:
            source_id = self.agent_message()
        key = "at-%s" % (self.serial + 1)
        source = {"kind": "message", "id": source_id}
        self.committed(self.command("draft.save", dict(
            {"source_ref": source, "topic_id": topic, "generation": "gA", "body": body,
             "attachments": [], "quotes": [], "addressees": list(addressees)},
            **({"intent": "tell"} if addressees else {})), target={"draft_id": key}, expected={"draft_revision": 0}))
        self.committed(self.prepare(key, topic, submission=key, send_op=key + "-send"))
        return self.committed(self.command("message.send", {"submission_id": key}, target={"topic_id": topic}, op=key + "-send"))["message_id"]

    def agent_message(self, topic="t1"):
        return self.committed(self.command("message.post", {"body": "Seen", "addressees": ["owner"], "intent": "tell"},
                                           target={"topic_id": topic}, actor="agent-a"))["message_id"]

    def topic_message(self, body, topic="t1", **writing):
        """A message from the topic's composer (no message above it), sent as the page does."""
        key = "topic-%s" % (self.serial + 1)
        self.committed(self.command("draft.save", {"source_ref": {"kind": "topic", "id": topic}, "topic_id": topic, "generation": "gA",
                                                    "body": body, "attachments": [], "quotes": [], "addressees": [], **writing},
                                    target={"draft_id": key}, expected={"draft_revision": 0}))
        self.committed(self.prepare(key, topic, submission=key, send_op=key + "-send"))
        return self.committed(self.command("message.send", {"submission_id": key}, target={"topic_id": topic}, op=key + "-send"))["message_id"]

    def recorded(self, message_id):
        body, addressees, intent = self.sql("SELECT body,addressees,intent FROM messages WHERE id=?", (message_id,))[0]
        return body, json.loads(addressees), intent

    def addressed_deliveries(self, message_id):
        return sorted(row[0] for row in self.sql(
            "SELECT d.recipient_id FROM deliveries d JOIN delivery_reasons r ON r.delivery_id=d.id "
            "WHERE d.message_id=? AND r.reason='addressed'", (message_id,)))

    def test_a_trailing_name_adds_the_outcome_member_to_the_reply_author(self):
        status = self.posted("The wake check is in.", actor="agent-a")
        words = "Can you reply here when your tool is running @agent-b?"
        reply = self.page_reply(status, words, addressees=["agent-a"], topic=self.conversation)
        self.assertEqual(self.recorded(reply), (words, ["agent-a", "agent-b"], "tell"))
        self.assertEqual(self.addressed_deliveries(reply), ["agent-a", "agent-b"])
        self.committed(self.post("It is running now.", actor="agent-b", reply_to=reply, addressees=["owner"], intent="tell"))

    def test_knowledge_url_preserves_recipients_and_cannot_broadcast(self):
        from aim_next import addressing
        words = "Look here\n\n[\\@agent-b](https://example.org/#\\@agent-b)\n[Pier](https://example.org/#\\@everyone)"
        reply = self.page_reply(None, words, addressees=["agent-a"])
        self.assertEqual(self.recorded(reply), (words, ["agent-a"], "tell"))
        self.assertEqual(self.addressed_deliveries(reply), ["agent-a"])
        self.assertFalse(addressing.broadcasts(words))
        self.assertTrue(addressing.broadcasts("@everyone\n" + words))
        unfinished = "Check `line @agent-b\n\n[Use \\`x\\`](https://example.org/)"
        self.assertEqual(addressing.prose_names(unfinished, [("agent-b", "Finn")]), ["agent-b"])

    def test_prose_names_keep_named_people_and_ignore_nonmembers(self):
        self.sql_write("UPDATE actors SET name='Builder' WHERE id='agent-b'")
        for words in ("  @AGENT-B, @agent-a: both of you, please", "@builder. Over to you",
                      "@nobody hello @agent-b", "@owner note and @agent-b!"):
            with self.subTest(words=words):
                reply = self.page_reply(None, words, addressees=["agent-a"])
                self.assertEqual(self.recorded(reply), (words, ["agent-a", "agent-b"], "tell"))
                self.assertEqual(self.addressed_deliveries(reply), ["agent-a", "agent-b"])
        for words in ("@outsider hello", "@agent-b's tool is down", "agent-b@example.com",
                      "`@agent-b`\n> @agent-b\n```\n@agent-b\n```"):
            with self.subTest(words=words):
                reply = self.page_reply(None, words, addressees=["agent-a"])
                self.assertEqual(self.recorded(reply), (words, ["agent-a"], "tell"))
        self.sql_write("UPDATE actors SET enabled=0 WHERE id='agent-b'")
        self.assertEqual(self.recorded(self.page_reply(None, "Hello @agent-b", addressees=["agent-a"]))[1], ["agent-a"])

    def test_prose_after_pasted_code_adds_its_recipient_on_send(self):
        words = "```text\nKeep @owner out of the code audience```\nCan you look @agent-b?"
        reply = self.page_reply(None, words, addressees=["agent-a"])
        self.assertEqual(self.recorded(reply), (words, ["agent-a", "agent-b"], "tell"))
        self.assertEqual(self.addressed_deliveries(reply), ["agent-a", "agent-b"])

    def test_visiting_agent_receives_the_ask_without_joining_the_topic(self):
        words = "When will you start on this @agent-b?"
        participants = "SELECT actor_id FROM topic_participants WHERE topic_id='t1' AND active=1 ORDER BY actor_id"
        revision = self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]["version"]
        self.committed(self.command("participation.set", {"actor_id": "agent-a", "present": False},
                                    {"topic_id": "t1"}, {"topic_revision": revision}))
        before = self.sql(participants)
        self.assertEqual(before, [("owner",)])
        schedule = "SELECT recipient_id,wake_generation FROM recipient_schedule ORDER BY recipient_id"
        wake_before = dict(self.sql(schedule))
        sent = self.topic_message(words, intent="ask")
        self.assertEqual(self.recorded(sent), (words, ["agent-b"], "ask"))
        self.assertEqual(self.addressed_deliveries(sent), ["agent-b"])
        self.assertEqual(self.sql(participants), before)
        self.assertEqual([actor for actor, generation in self.sql(schedule) if generation != wake_before.get(actor, 0)],
                         ["agent-b"])

    def test_saved_everyone_choice_survives_prepare_and_send(self):
        words = "Some context @agent-b and @agent-a."
        self.assertEqual(self.recorded(self.topic_message(words, mention_exclusions=["agent-a", "agent-b"])), (words, [], None))

    def test_visible_draft_recipient_removal_survives_prepare_and_send(self):
        words = "Some context @agent-b and @agent-a."
        self.committed(self.command("submission.prepare", {
            "draft_id": "visible-exclusion", "submission_id": "exclusion-send", "send_operation_id": "exclusion-publish",
            "visible_reply": {"source_ref": {"kind": "topic", "id": "t1"}, "body": words,
                              "intent": "ask", "mention_exclusions": ["agent-b"]},
        }, {"topic_id": "t1"}, {"draft_revision": 0, "reply_through": 0}))
        sent = self.committed(self.command("message.send", {"submission_id": "exclusion-send"},
                                           {"topic_id": "t1"}, op="exclusion-publish"))["message_id"]
        self.assertEqual(self.recorded(sent), (words, ["agent-a"], "ask"))
        self.assertEqual(self.addressed_deliveries(sent), ["agent-a"])

    def test_agent_page_prepares_the_agent_and_the_additional_leading_recipients(self):
        words = "@agent-b @agent-a Please review"
        source = {"kind": "topic", "id": "t1"}
        self.committed(self.command("draft.save", {
            "source_ref": source, "topic_id": "t1", "generation": "gA", "body": words,
            "addressees": ["agent-a"], "intent": "tell",
        }, {"draft_id": "agent-page"}, {"draft_revision": 0}))

        def prepare():
            return self.command("submission.prepare", {
                "draft_id": "agent-page", "submission_id": "agent-page-send",
                "send_operation_id": "agent-page-publish", "agent_page_addressee": "agent-a",
            }, {"topic_id": "t1"}, {"draft_revision": 1})

        self.sql_write("UPDATE actors SET enabled=0 WHERE id='agent-a'")
        self.refusal(prepare(), "FORBIDDEN")
        self.sql_write("UPDATE actors SET enabled=1 WHERE id='agent-a'")
        self.committed(prepare())
        sent = self.committed(self.command("message.send", {"submission_id": "agent-page-send"},
                                           {"topic_id": "t1"}, op="agent-page-publish"))["message_id"]
        self.assertEqual(self.recorded(sent), (words, ["agent-a", "agent-b"], "tell"))
        self.assertEqual(self.addressed_deliveries(sent), ["agent-a", "agent-b"])

    def test_visible_agent_page_composer_keeps_the_selected_agent(self):
        words = "@agent-b Please check this too"
        self.committed(self.command("submission.prepare", {
            "draft_id": "visible-agent-page", "submission_id": "visible-agent-page-send",
            "send_operation_id": "visible-agent-page-publish", "agent_page_addressee": "agent-a",
            "visible_reply": {"source_ref": {"kind": "topic", "id": "t1"}, "body": words,
                              "intent": "tell", "whisper": False, "addressees": ["agent-a"]},
        }, {"topic_id": "t1"}, {"draft_revision": 0, "reply_through": 0}))
        sent = self.committed(self.command("message.send", {"submission_id": "visible-agent-page-send"},
                                           {"topic_id": "t1"}, op="visible-agent-page-publish"))["message_id"]
        self.assertEqual(self.recorded(sent), (words, ["agent-a", "agent-b"], "tell"))

    def test_whisper_preparation_keeps_its_named_recipient_even_when_a_prose_name_changes(self):
        # The person chose Whisper to agent-a. The prose @name is only words.
        words = "@newname These words are private."
        writing = {"source_ref": {"kind": "topic", "id": "t1"}, "body": words,
                   "addressees": ["agent-a"], "whisper": True}
        draft_id = "private-address"
        self.committed(self.command("draft.save", dict(writing, topic_id="t1", generation="gA"),
                                    {"draft_id": draft_id}, {"draft_revision": 0}))
        args = {"draft_id": draft_id, "submission_id": "private-prepared",
                "send_operation_id": "private-publish", "whisper_addressee": "agent-a"}
        target = {"topic_id": "t1"}
        self.sql_write("UPDATE actors SET name='newname' WHERE id='agent-b'")
        wrong = dict(args, whisper_addressee="agent-b")
        self.refusal(self.command("submission.prepare", wrong, target, {"draft_revision": 1}),
                     "WHISPER_RECIPIENT_CHANGED")
        self.refusal(self.command("submission.prepare", dict(wrong, visible_reply=writing),
                                  target, {"draft_revision": 1, "reply_through": 0}), "WHISPER_RECIPIENT_CHANGED")
        self.committed(self.command("submission.prepare", args, target, {"draft_revision": 1}))
        frozen = self.store.view("owner", "submission", {"submission_id": "private-prepared"})
        self.assertEqual((frozen["body"], frozen["addressees"], frozen["whisper"]), (words, ["agent-a"], True))
        sent = self.committed(self.command("message.send", {"submission_id": "private-prepared"}, target,
                                           op="private-publish"))["message_id"]
        self.assertEqual(self.sql("SELECT private_to FROM messages WHERE id=?", (sent,)), [("agent-a",)])
        self.assertEqual(self.addressed_deliveries(sent), ["agent-a"])

    def test_without_a_leading_name_the_message_keeps_todays_addressee(self):
        self.assertEqual(self.recorded(self.page_reply(None, "Thanks", addressees=["agent-a"])), ("Thanks", ["agent-a"], "tell"))
        self.assertEqual(self.recorded(self.topic_message("To everyone")), ("To everyone", [], None))

    def test_an_agents_post_keeps_the_addressees_it_names(self):
        posted = self.posted("@agent-b over to you", addressees=["owner"], intent="ask", topic="t1", actor="agent-a")
        self.assertEqual(self.recorded(posted)[1:], (["owner"], "ask"))

    def sql_write(self, statement):
        with sqlite3.connect(str(self.path)) as db:
            db.execute(statement)


class LeadingNamesRule(unittest.TestCase):
    """The rule itself, from the cases tests/ui_at_names.test.mjs reads too, so Core and the page agree word for word."""

    def test_the_leading_and_prose_rules(self):
        from aim_next import addressing
        with open(str(Path(__file__).resolve().parent / "fixtures" / "at_names.json"), encoding="utf-8") as cases:
            table = json.load(cases)
        members = [(member["id"], member["name"]) for member in table["members"]]
        for body, named in table["cases"]:
            with self.subTest(body=body):
                self.assertEqual(addressing.leading_names(body, members), named)
        for body, named in table["prose_cases"]:
            with self.subTest(body=body):
                self.assertEqual(addressing.prose_names(body, members), named)


if __name__ == "__main__":
    unittest.main()
