from __future__ import annotations

"""Whispers (docs/whispers.md): a person whispers to one other actor, and only the two of them ever see it.

The fixture outcome w1 is owned by owner (a person), with agent-a and agent-b
on its team; its topic t1 has owner and agent-a taking part. agent-b can read
t1 as a teammate, so it stands for everyone outside a whisper between owner
and agent-a. Each read path a message can travel by has a check here; the
audit at the end fails when a new view, or a new read of the messages table,
is not classified.
"""

import json
from pathlib import Path
import re
import unittest
from unittest.mock import patch

from test_posting_fixtures import choices
import reader_fixture as fixtures
import test_agent_verbs as verbs
import test_hosted_schedule as hosted_tests
import test_wake_health as wake_tests
import test_work_observed as work_tests
import test_media
import test_wake_contract

from aim_next import cli, hosted_notice, validation, work
from aim_next import whispers
from aim_next.profile import write_profile


ROOT = Path(__file__).resolve().parents[1]
UNKNOWN = "m-" + "0" * 32


class WhisperCase(fixtures.ReaderCase):
    def post(self, body="Words", actor="owner", topic="t1", **args):
        return self.command("message.post", dict({"body": body}, **args), target={"topic_id": topic}, actor=actor)

    def whisper(self, body="Is the copy final?", actor="owner", to="agent-a", **args):
        if actor == "agent-a" and args.get("reply_to") and "reply_passage" not in args:
            args.setdefault("reply_without_quote", "This answers the complete private request.")
        return self.committed(self.post(body, actor, addressees=[to], whisper=True, **args))["message_id"]

    def exchange(self):
        """owner whispers to agent-a, agent-a whispers back, and owner tells the topic something on the record."""
        asked = self.whisper()
        answer = self.whisper("Not yet; tomorrow.", actor="agent-a", to="owner", reply_to=asked)
        told = self.committed(self.post("The copy goes out tomorrow."))["message_id"]
        return asked, answer, told

    def shared(self):
        """Everything anyone else could learn a message from."""
        tables = ("messages", "deliveries", "delivery_reasons", "delivery_groups", "recipient_schedule", "topic_participants",
                  "topics", "topic_summaries", "topic_waiting", "reply_horizons", "message_addressees", "changes")
        return {name: self.sql("SELECT * FROM " + name + " ORDER BY rowid") for name in tables}

    def ids(self, page):
        return [item["id"] for item in page["items"]]

    def messages(self, actor, **args):
        page = self.store.view(actor, "topic_messages", dict({"topic_id": "t1", "limit": 50}, **args))
        self.assertNotIn("error", page, page)
        return page

    def draft(self, draft_id, source, body, actor="owner", topic="t1", revision=0, **writing):
        args = dict({"source_ref": source, "topic_id": topic, "body": body, "generation": "gA", "attachments": [], "quotes": [], "addressees": []}, **writing)
        return self.command("draft.save", args, target={"draft_id": draft_id}, expected={"draft_revision": revision}, actor=actor)

    def refusal(self, answer):
        """What a refusal says, without the operation that carried it; anything but a refusal fails here."""
        self.assertEqual(answer.get("status"), "rejected", answer)
        return answer["error"]


class WritingCase(WhisperCase):
    def test_a_person_whispers_to_one_agent_by_post_or_by_the_prepared_send_and_it_asks_and_tells_nothing(self):
        # A whisper names one agent and neither asks nor tells; no INTENT_REQUIRED and no raw trigger error.
        posted = self.whisper()
        self.assertEqual(self.sql("SELECT author_id,addressees,intent,private_to FROM messages WHERE id=?", (posted,)),
                         [("owner", '["agent-a"]', None, "agent-a")])
        source = {"kind": "message", "id": posted}
        self.committed(self.draft("prepared", source, "And the date?", addressees=["agent-a"], whisper=True))
        self.committed(self.prepare("prepared", "t1", submission="prepared", send_op="prepared-send"))
        sent = self.committed(self.command("message.send", {"submission_id": "prepared"}, target={"topic_id": "t1"}, op="prepared-send"))
        self.assertTrue(sent["whisper"])
        self.assertEqual(self.sql("SELECT addressees,intent,private_to,reply_to FROM messages WHERE id=?", (sent["message_id"],)),
                         [('["agent-a"]', None, "agent-a", posted)], "a whisper written about a whisper answers it")

    def test_a_draft_saved_before_a_new_message_started_as_a_tell_keeps_the_whisper_it_showed(self):
        # Before item 281 the page showed writing to one agent in a topic, with no choice of the person's, as a Whisper and
        # sent it so. Such a draft, saved then, is read and sent as a Whisper; one saved since, with no choice, is a Tell.
        conversation = self.sql("SELECT id FROM topics WHERE workspace_id='w1' AND kind='conversation'")[0][0]
        self.participation("other-reader", True)
        writings = {
            "absent": {"addressees": ["agent-a"]},
            "null": {"addressees": ["agent-a"], "whisper": None},
            "at-name": {"body": "@agent-a between us"},
            "two": {"addressees": ["agent-a", "agent-b"]},
            "by-agent": {"addressees": ["agent-a"], "whisper": None, "actor": "agent-b"},
            "to-person": {"addressees": ["other-reader"]},
            "told": {"addressees": ["agent-a"], "intent": "tell"},
            "asked": {"addressees": ["agent-a"], "intent": "ask"},
            "chose-tell": {"addressees": ["agent-a"], "whisper": False},
            "conversation": {"addressees": ["agent-a"]},
            "since": {"addressees": ["agent-a"]},
        }
        places = {}
        for name, writing in writings.items():
            # Each is a reply to its own message in t1, but the conversation's, which is its composer's.
            if name == "conversation":
                places[name] = ({"kind": "topic", "id": conversation}, conversation)
            else:
                places[name] = ({"kind": "message", "id": self.committed(self.post("About " + name, actor="agent-b"))["message_id"]}, "t1")
            writing = dict(writing)
            actor = writing.pop("actor", "owner")
            self.committed(self.draft("d-" + name, places[name][0], writing.pop("body", "Between us"), actor=actor, topic=places[name][1], **writing))
        # Release 56 kept each draft's writing alone: take away whatever a save adds to it now, but from the one saved since.
        for draft_id, payload in self.sql("SELECT id,payload FROM drafts WHERE id LIKE 'd-%' AND id<>'d-since'"):
            writing = {key: value for key, value in json.loads(payload).items()
                       if key in ("source_ref", "body", "attachments", "quotes", "addressees", "intent", "whisper")}
            self.sql("UPDATE drafts SET payload=? WHERE id=?", (json.dumps(writing), draft_id))

        def shown(name):
            source, topic = places[name]
            actor = writings[name].get("actor", "owner")
            return self.store.view(actor, "editor_state", {"source_ref": source, "topic_id": topic})["draft"].get("whisper")
        self.assertEqual({name: shown(name) for name in writings},
                         {"absent": True, "null": True, "at-name": True, "two": None, "by-agent": None, "to-person": None, "told": None, "asked": None,
                          "chose-tell": False, "conversation": None, "since": None}, "only what showed as a Whisper is read as one")

        def sent(name):
            topic = places[name][1]
            self.committed(self.prepare("d-" + name, topic, submission="s-" + name, send_op="send-" + name))
            message = self.committed(self.command("message.send", {"submission_id": "s-" + name}, target={"topic_id": topic}, op="send-" + name))
            return self.sql("SELECT intent,private_to FROM messages WHERE id=?", (message["message_id"],))[0]
        self.assertEqual({name: sent(name) for name in ("absent", "at-name", "conversation", "since", "to-person")},
                         {"absent": (None, "agent-a"), "at-name": (None, "agent-a"), "conversation": ("tell", None),
                          "since": ("tell", None), "to-person": ("tell", None)},
                         "sent as it showed: a Whisper in a topic, a Tell in the conversation, and a Tell when saved since")

    def test_every_wrong_shape_is_refused_in_its_own_words_and_nothing_is_sent(self):
        asked = self.whisper()
        told = self.committed(self.post("On the record", addressees=["agent-a"], intent="tell"))["message_id"]
        before = self.shared()
        cases = (
            ("two names", "owner", {"addressees": ["agent-a", "agent-b"], "whisper": True}, "WHISPER_SHAPE", whispers.TO_ONE),
            ("nobody", "owner", {"whisper": True}, "WHISPER_SHAPE", whispers.TO_ONE),
            ("to oneself", "owner", {"addressees": ["owner"], "whisper": True}, "WHISPER_SHAPE",
             "A whisper goes to someone else; nothing was sent"),
            ("an agent starts one", "agent-a", {"addressees": ["owner"], "whisper": True}, "WHISPER_SHAPE", whispers.ANSWER_ONLY),
            ("an agent answers a Tell", "agent-a", {"addressees": ["owner"], "whisper": True, "reply_to": told}, "WHISPER_SHAPE", whispers.ANSWER_ONLY),
            ("an agent answers to someone else", "agent-a", {"addressees": ["other-reader"], "whisper": True, "reply_to": asked}, "WHISPER_SHAPE", whispers.ANSWER_ONLY),
            ("another pair", "owner", {"addressees": ["agent-b"], "whisper": True, "reply_to": asked}, "WHISPER_SHAPE", whispers.SAME_PAIR),
            ("with an ask", "owner", {"addressees": ["agent-a"], "whisper": True, "intent": "ask"}, "WHISPER_SHAPE", whispers.NO_INTENT),
            ("with a tell", "owner", {"addressees": ["agent-a"], "whisper": True, "intent": "tell"}, "WHISPER_SHAPE", whispers.NO_INTENT),
            ("a record reply to a whisper", "owner", {"addressees": ["agent-a"], "intent": "tell", "reply_to": asked}, "WHISPER_STAYS_PRIVATE", whispers.REPLY_PRIVATE),
            ("an agent's record reply to one", "agent-a", {"reply_to": asked}, "WHISPER_STAYS_PRIVATE", whispers.REPLY_PRIVATE),
            ("not a boolean", "owner", {"addressees": ["agent-a"], "whisper": "yes"}, "INVALID_ARGUMENT", "whisper is true, false or null"),
        )
        for name, actor, args, code, words in cases:
            with self.subTest(case=name):
                receipt = self.post("Words", actor, **args)
                self.rejected(receipt, code)
                self.assertEqual(receipt["error"]["message"], words)
                if code != "INVALID_ARGUMENT":
                    self.assertTrue(receipt["recorded"], "recorded like other state refusals")
                    self.assertTrue(words.endswith("nothing was sent"))
                self.assertEqual(self.shared(), before, "nothing was sent")

    def test_a_reply_the_writer_cannot_see_is_refused_as_one_that_does_not_exist(self):
        asked = self.whisper()
        before = self.shared()
        for args in ({"whisper": True, "addressees": ["owner"]}, {}):
            with self.subTest(args=args):
                hidden = self.post("Me too", "agent-b", reply_to=asked, **args)
                absent = self.post("Me too", "agent-b", reply_to=UNKNOWN, **args)
                self.rejected(hidden, "INVALID_REPLY")
                self.assertEqual(self.refusal(hidden), self.refusal(absent), "the refusal never says a whisper is there")
        self.assertEqual(self.shared(), before)

    def test_a_whisper_never_opens_a_topic_by_any_writing_that_opens_one(self):
        message = self.whisper()
        before = self.shared()
        opening = {"workspace_id": "w1", "title": "Whispered", "participants": ["agent-a"]}
        new_topic = {"kind": "new_topic", "id": "opening-whisper", "workspace_id": "w1"}
        cases = (
            ("a new topic's draft", lambda: self.draft("w-new", new_topic, "Hello", topic="t9", addressees=["agent-a"], whisper=True, opening=opening)),
            ("a new topic's draft without an opening", lambda: self.draft("w-new2", new_topic, "Hello", topic="t9", addressees=["agent-a"], whisper=True)),
            ("a Reader draft that opens one", lambda: self.draft("w-reader", {"kind": "message", "id": message}, "Hello",
                                                                      addressees=["agent-a"], whisper=True, opening=opening)),
            ("an opening", lambda: self.command("opening.save", {"workspace_id": "w1", "topic_id": "t9", "title": "Whispered", "participants": [],
                                                                 "body": "Hello", "attachments": [], "whisper": True},
                                                target={"opening_id": "o-whisper"}, expected={"opening_revision": 0})),
        )
        for name, save in cases:
            with self.subTest(case=name):
                receipt = save()
                self.rejected(receipt, "WHISPER_SHAPE")
                self.assertEqual(receipt["error"]["message"], whispers.NEEDS_TOPIC)
        self.assertEqual(self.sql("SELECT count(*) FROM drafts WHERE id IN ('w-new','w-new2','w-reader')"), [(0,)])
        self.assertEqual(self.sql("SELECT count(*) FROM topics WHERE id='t9'"), [(0,)])
        self.assertEqual(self.shared(), before)

    def test_a_tell_written_about_a_whisper_goes_on_the_record_answering_nothing_and_quotes_only_what_was_chosen(self):
        asked = self.whisper()
        answer = self.whisper("Not yet; tomorrow.", actor="agent-a", to="owner", reply_to=asked)
        quote = [{"source": {"kind": "message", "id": answer}, "excerpt": "tomorrow"}]
        source = {"kind": "message", "id": answer}
        self.committed(self.draft("tell", source, "> tomorrow\n\nThe copy goes out tomorrow.", addressees=["agent-a"], intent="tell", quotes=quote))
        following = self.committed(self.prepare("tell", "t1", submission="tell", send_op="tell-send"))["next_draft"]
        sent = self.committed(self.command("message.send", {"submission_id": "tell"}, target={"topic_id": "t1"}, op="tell-send"))
        self.assertNotIn("whisper", sent)
        self.assertEqual(self.sql("SELECT reply_to,private_to,intent FROM messages WHERE id=?", (sent["message_id"],)), [(None, None, "tell")])
        outside = self.source({"kind": "message", "id": sent["message_id"]}, actor="agent-b")
        self.assertEqual(outside["quotes"], [{"source": None, "excerpt": "tomorrow"}], "the excerpt is on the record, the whisper's id is not")
        self.assertEqual(self.source({"kind": "message", "id": sent["message_id"]})["quotes"], quote, "its person still sees where it came from")
        # The same editor written again as a whisper keeps answering the whisper.
        self.committed(self.draft("tell", source, "Thanks", revision=following["revision"], generation=following["generation"],
                                  addressees=["agent-a"], whisper=True))
        self.committed(self.prepare("tell", "t1", revision=following["revision"] + 1, submission="again", send_op="again-send"))
        again = self.committed(self.command("message.send", {"submission_id": "again"}, target={"topic_id": "t1"}, op="again-send"))
        self.assertEqual(self.sql("SELECT reply_to,private_to FROM messages WHERE id=?", (again["message_id"],)), [(answer, "agent-a")])

    def test_only_the_person_in_a_whisper_quotes_it_into_a_tell_and_its_two_into_another_whisper(self):
        asked = self.whisper("The launch copy is final?")
        quote = [{"source": {"kind": "message", "id": asked}, "excerpt": "launch copy"}]
        self.committed(self.post("> launch copy\n\nOn the record now", quotes=quote))
        before = self.shared()
        self.rejected(self.post("Repeating it", "agent-a", quotes=quote), "WHISPER_STAYS_PRIVATE")
        self.rejected(self.post("To agent-b", addressees=["agent-b"], whisper=True, quotes=quote), "WHISPER_STAYS_PRIVATE")
        self.rejected(self.post("Repeating it", "agent-b", quotes=quote), "FORBIDDEN")
        self.assertEqual(self.shared(), before)
        self.whisper("Quoting you back", actor="agent-a", to="owner", reply_to=asked, quotes=quote)

    def test_a_persons_whisper_may_be_notebook_evidence_or_a_topics_source_to_its_two_people_and_an_agents_never(self):
        asked = self.whisper()
        answer = self.whisper("Not yet; tomorrow.", actor="agent-a", to="owner", reply_to=asked)
        reference = {"kind": "message", "id": asked}
        # Only agents write the Notebook: the agent in a person's whisper may cite it, as it may cite their Tell.
        self.committed(self.memory(item="evidence-a", actor="agent-a", references=[reference]))
        # Its own whisper stays an answer and nothing more.
        receipt = self.memory(item="evidence-own", actor="agent-a", references=[{"kind": "message", "id": answer}])
        self.rejected(receipt, "WHISPER_STAYS_PRIVATE")
        self.assertEqual(receipt["error"]["message"], whispers.AGENT_PRIVATE)
        # An agent outside it is told it does not exist.
        workspace = {"kind": "workspace", "id": "w1"}
        hidden = self.memory(item="evidence-b", actor="agent-b", scope=workspace, references=[reference])
        absent = self.memory(item="evidence-c", actor="agent-b", scope=workspace, references=[{"kind": "message", "id": UNKNOWN}])
        self.assertEqual(self.refusal(hidden), self.refusal(absent))
        opening = {"workspace_id": "w1", "topic_id": "t9", "title": "From a whisper", "participants": [], "body": "Picking it up", "attachments": []}
        self.rejected(self.command("opening.save", dict(opening, source_message_id=answer), target={"opening_id": "o0"},
                                   expected={"opening_revision": 0}), "WHISPER_STAYS_PRIVATE")
        self.committed(self.command("opening.save", dict(opening, source_message_id=asked), target={"opening_id": "o1"},
                                    expected={"opening_revision": 0}))
        self.assertEqual(self.refusal(self.command("opening.save", dict(opening, source_message_id=asked), target={"opening_id": "o2"},
                                                   expected={"opening_revision": 0}, actor="agent-b")),
                         self.refusal(self.command("opening.save", dict(opening, source_message_id=UNKNOWN), target={"opening_id": "o3"},
                                                   expected={"opening_revision": 0}, actor="agent-b")))
        self.assertEqual(self.store.view("agent-b", "source_topics", {"message_id": asked})["error"],
                         self.store.view("agent-b", "source_topics", {"message_id": UNKNOWN})["error"])
        # Its two people see the topics started from it; an agent's whisper starts none, so even its people are told so.
        for actor in ("owner", "agent-a"):
            self.assertNotIn("error", self.store.view(actor, "source_topics", {"message_id": asked}))
            self.assertEqual(self.store.view(actor, "source_topics", {"message_id": answer})["error"]["code"], "WHISPER_STAYS_PRIVATE")

    def test_a_persons_whisper_may_be_where_a_pipeline_item_came_from_and_outside_it_shows_as_a_message_you_cannot_open(self):
        # The pipeline page is read by the whole outcome: a source or a thread still gathering shows to anyone outside a whisper
        # as a message they cannot open, never its id, words or topic.
        asked, answer, told = self.exchange()
        seq, answer_seq = (self.sql("SELECT seq FROM messages WHERE id=?", (message,))[0][0] for message in (asked, answer))
        self.committed(self.command("pipeline.configure", {"enabled": True}, {"workspace_id": "w1"}, {"pipeline_revision": 0}))
        add = lambda actor, op, **args: self.command("pipeline.item_add", dict({"title": "From a message", "section": "candidates"}, **args),
                                                     {"workspace_id": "w1"}, actor=actor, op=op)
        before = self.sql("SELECT count(*) FROM pipeline_items")
        for name, args in (("by id", {"sources": [{"message_id": answer}]}), ("by number", {"sources": [{"message_seq": answer_seq}]}),
                           ("as still gathering", {"sources": [{"note": "a test"}], "gathering": {"message_id": answer}})):
            with self.subTest(source=name):
                receipt = add("owner", "pipeline-whisper-" + name.replace(" ", "-"), **args)
                self.rejected(receipt, "WHISPER_STAYS_PRIVATE")
                self.assertEqual(receipt["error"]["message"], whispers.AGENT_PRIVATE)
        self.assertEqual(self.sql("SELECT count(*) FROM pipeline_items"), before, "an agent's whisper is never where an item came from")
        numbers = [self.committed(add(actor, "pipeline-person-%s-%d" % (actor, index), **args))["number"] for index, (actor, args) in enumerate((
            ("owner", {"sources": [{"message_id": asked}]}), ("agent-a", {"sources": [{"message_seq": seq}]}),
            ("agent-a", {"sources": [{"note": "a test"}], "gathering": {"message_id": asked}})))]
        self.assertEqual(self.sql("SELECT raised_by FROM pipeline_items WHERE number=?", (numbers[0],)), [("owner",)], "the person raised it")
        number = self.committed(add("owner", "pipeline-record", sources=[{"message_id": told}]))["number"]
        version = self.store.view("owner", "pipeline_item", {"workspace_id": "w1", "number": number})["item"]["version"]
        self.rejected(self.command("pipeline.source_add", {"sources": [{"message_id": answer}]}, {"workspace_id": "w1", "number": number},
                                   {"item_revision": version}), "WHISPER_STAYS_PRIVATE")
        self.committed(self.command("pipeline.source_add", {"sources": [{"message_id": asked}]}, {"workspace_id": "w1", "number": number},
                                    {"item_revision": version}))
        self.assertEqual(self.sql("SELECT message_id FROM pipeline_item_sources WHERE number=? ORDER BY position", (number,)), [(told,), (asked,)])
        item = lambda actor, number: self.store.view(actor, "pipeline_item", {"workspace_id": "w1", "number": number})["item"]
        self.assertEqual(item("agent-b", numbers[0])["sources"]["shown"], [{"kind": "message", "readable": False}])
        self.assertEqual(item("agent-b", numbers[2])["gathering"], {"kind": "thread", "readable": False})
        self.assertEqual(item("owner", numbers[0])["sources"]["shown"][0]["message_id"], asked)
        for shown in (item("agent-b", n) for n in numbers + [number]):
            self.assertNotIn(asked, json.dumps(shown))
            self.assertNotIn("Is the copy final?", json.dumps(shown))
        # Someone outside the whisper is told no more than for a message that does not exist.
        self.assertEqual(self.refusal(add("agent-b", "pipeline-hidden", sources=[{"message_id": asked}])),
                         self.refusal(add("agent-b", "pipeline-absent", sources=[{"message_id": UNKNOWN}])))


class PersonWhisperCase(WhisperCase):
    def setUp(self):
        super().setUp()
        self.sql("INSERT INTO actors(id,kind,name) VALUES ('third-reader','human','Third fixture reader')")
        self.participation("third-reader", True)

    def add_recipient(self):
        version = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": "other-reader", "present": True},
                                    {"workspace_id": "w1"}, {"workspace_revision": version}))

    def test_a_person_needs_read_and_reply_access_before_the_whisper_can_reach_them(self):
        before = self.shared()
        self.rejected(self.post(addressees=["other-reader"], whisper=True), "REPLY_PATH_UNAVAILABLE")
        self.assertEqual(self.shared(), before)
        # Topic participation alone is enough, without enrolling the person in the outcome.
        self.participation("other-reader", True)
        message = self.whisper(to="other-reader")
        self.assertIn(message, self.ids(self.messages("other-reader")))
        self.assertEqual(self.sql("SELECT * FROM workspace_members WHERE actor_id='other-reader'"), [])

    def test_only_the_two_people_read_search_quote_react_and_reply_to_the_whisper(self):
        self.add_recipient()
        words = "Copper lantern confidential"
        message = self.whisper(words, to="other-reader")
        ref = {"kind": "message", "id": message}
        quote = [{"source": ref, "excerpt": "Copper lantern"}]
        search = {"topic_id": "t1", "query": "copper lantern", "kinds": ["dossier"]}
        topic = {"topic_id": "t1"}
        self.committed(self.command("message.react", {"emoji": "❤️", "reacted": True}, {"message_id": message},
                                    {"emoji_revision": 0}, actor="other-reader"))
        for viewer in ("owner", "other-reader"):
            with self.subTest(viewer=viewer):
                self.assertIn(message, self.ids(self.messages(viewer)))
                self.assertEqual(self.source(ref, viewer)["body"], words)
                self.assertIn(message, json.dumps(self.store.view(viewer, "search", search)))
                self.assertNotIn("error", self.store.view(viewer, "reactions", {"message_id": message}))
        for viewer in ("third-reader", "agent-a"):
            with self.subTest(viewer=viewer):
                self.assertNotIn(message, self.ids(self.messages(viewer)))
                group, = self.store.view(viewer, "search", search)["groups"]
                self.assertEqual((group["results"], group["total"]), ([], 0))
                for view, known, unknown in (("source", {"source_ref": ref}, {"source_ref": dict(ref, id=UNKNOWN)}),
                                             ("reactions", {"message_id": message}, {"message_id": UNKNOWN})):
                    self.assertEqual(self.store.view(viewer, view, known)["error"], self.store.view(viewer, view, unknown)["error"])
                self.assertEqual(self.refusal(self.post("Quoting", viewer, quotes=quote)),
                                 self.refusal(self.post("Quoting", viewer, quotes=[dict(quote[0], source=dict(ref, id=UNKNOWN))])))
        public_reply = self.post("On the record", "other-reader", reply_to=message, addressees=["owner"], intent="tell")
        self.assertEqual(self.refusal(public_reply)["message"], whispers.REPLY_PRIVATE)
        wrong_pair = self.post("A different recipient", "other-reader", reply_to=message, addressees=["third-reader"], whisper=True)
        self.assertEqual(self.refusal(wrong_pair)["message"], whispers.SAME_PAIR)
        self.committed(self.draft("private-reply", ref, "I have it.", actor="other-reader", addressees=["owner"], whisper=True))
        self.committed(self.command("submission.prepare", {"draft_id": "private-reply", "submission_id": "private-reply",
                                    "send_operation_id": "send-private-reply"}, topic, {"draft_revision": 1}, actor="other-reader"))
        reply = self.committed(self.command("message.send", {"submission_id": "private-reply"}, topic,
                                            actor="other-reader", op="send-private-reply"))["message_id"]
        self.assertEqual(self.sql("SELECT reply_to,private_to,intent FROM messages WHERE id=?", (reply,)), [(message, "owner", None)])
        self.assertIn(reply, self.ids(self.messages("owner")))
        self.assertNotIn(reply, self.ids(self.messages("third-reader")))
        tell = self.committed(self.post("The selected words go on the record.", "other-reader", addressees=["third-reader"],
                                       intent="tell", quotes=quote))["message_id"]
        told = self.source({"kind": "message", "id": tell}, "third-reader")
        self.assertEqual(told["quotes"], [{"source": None, "excerpt": "Copper lantern"}])

    def test_person_whisper_adds_one_addressed_unread_and_no_wait_or_signal(self):
        self.add_recipient()
        viewers = ("owner", "other-reader", "third-reader", "agent-a")

        def counts(viewer):
            workspace = self.store.view(viewer, "workspace_counts", {"workspace_ids": ["w1"]})["items"][0]
            rows = self.store.view(viewer, "workspace_topics", {"workspace_id": "w1"})["items"]
            topic = next(row for row in rows if row["id"] == "t1")
            return workspace["unread"], workspace["addressed"], topic["unread"], topic["addressed"]

        # The third person is a topic participant. Workspace counts are only for its members.
        before = {viewer: counts(viewer) for viewer in viewers if viewer != "third-reader"}
        third_before = self.store.view("third-reader", "attention", {})
        with patch("aim_next.conversation.owner_signal.record_mention") as mention, \
             patch("aim_next.conversation.owner_signal.record_ask") as ask:
            message = self.whisper(to="other-reader")
        mention.assert_not_called()
        ask.assert_not_called()
        self.assertEqual(self.sql("SELECT d.recipient_id,r.reason FROM deliveries d JOIN delivery_reasons r ON r.delivery_id=d.id "
                                  "WHERE d.message_id=?", (message,)), [("other-reader", "addressed")])
        for viewer, old in before.items():
            self.assertEqual(counts(viewer), tuple(n + (viewer == "other-reader") for n in old), viewer)
        third_after = self.store.view("third-reader", "attention", {})
        self.assertEqual((third_before["unread"], third_before["addressed"]), (third_after["unread"], third_after["addressed"]))
        self.assertEqual(self.store.view("other-reader", "topic_unread", {"topic_id": "t1"})["oldest_unread"]["id"], message)
        self.assertEqual(self.store.view("other-reader", "topic", {"topic_id": "t1"})["topic"]["waiting_on"], [])
        self.assertNotIn(message, json.dumps(self.store.view("other-reader", "for_you", {})))

    def test_a_prepared_reply_cannot_go_on_record_without_a_tell_that_quotes_its_source(self):
        self.add_recipient()
        topic = {"topic_id": "t1"}
        for name, addressees, intent, quoted in (("ask", ["owner"], "ask", False), ("send", [], None, False),
                                                 ("tell", ["owner"], "tell", False), ("quote", ["owner"], "tell", True)):
            with self.subTest(name=name):
                source = {"kind": "message", "id": self.whisper("Private original " + name, to="other-reader")}
                quotes = [{"source": source, "excerpt": "original"}] if quoted else []
                self.committed(self.draft(name, source, "Response", actor="other-reader", addressees=addressees,
                                          intent=intent, whisper=False, quotes=quotes))
                self.committed(self.command("submission.prepare", {"draft_id": name, "submission_id": name,
                                            "send_operation_id": "send-" + name}, topic, {"draft_revision": 1}, actor="other-reader"))
                before = self.shared()
                receipt = self.command("message.send", {"submission_id": name}, topic, actor="other-reader", op="send-" + name)
                if quoted:
                    message = self.committed(receipt)["message_id"]
                    self.assertEqual(self.sql("SELECT reply_to,private_to,intent FROM messages WHERE id=?", (message,)),
                                     [(None, None, "tell")])
                else:
                    self.assertEqual(self.refusal(receipt)["message"], whispers.REPLY_PRIVATE)
                    self.assertEqual(self.shared(), before)

    def test_a_person_can_answer_another_persons_ask_in_a_whisper(self):
        self.participation("other-reader", True)
        ask = self.committed(self.post("Can you confirm the date?", "other-reader", addressees=["owner"], intent="ask"))["message_id"]
        self.assertEqual(self.store.view("owner", "attention", {})["waiting_on_me"], 1)
        answer = self.whisper("Wednesday afternoon", to="other-reader", reply_to=ask)
        self.assertEqual(self.store.view("owner", "attention", {})["waiting_on_me"], 0)
        self.assertIn(answer, self.ids(self.messages("other-reader")))
        self.assertNotIn(answer, self.ids(self.messages("agent-a")))

    def test_reopening_and_starting_from_a_whisper_keep_its_link_between_the_two_people(self):
        self.add_recipient()
        scope = {"topic_id": "t1"}
        version = self.store.view("owner", "topic", scope)["topic"]["version"]
        self.committed(self.command("topic.update", {"state": "done"}, scope, {"topic_revision": version}))
        message = self.whisper("Pick this up again", to="other-reader")
        opening = {"workspace_id": "w1", "topic_id": "t2", "title": "Next topic", "participants": [],
                   "body": "An on-record opening", "attachments": [], "source_message_id": message}
        target = {"opening_id": "private-source"}
        self.committed(self.command("opening.save", opening, target, {"opening_revision": 0}, actor="other-reader"))
        self.committed(self.command("opening.publish", {}, target, {"opening_revision": 1}, actor="other-reader"))
        for viewer, pointer in (("owner", message), ("other-reader", message), ("agent-a", None)):
            with self.subTest(viewer=viewer):
                original = self.store.view(viewer, "topic", scope)["topic"]
                child = self.store.view(viewer, "topic", {"topic_id": "t2"})["topic"]
                self.assertEqual((original["state"], original["state_message_id"], child["source_message_id"]),
                                 ("active", pointer, pointer))


class ReadPathCase(WhisperCase):
    def test_topic_pages_hold_a_whisper_for_its_two_people_alone_in_every_audience_and_direction(self):
        opening = self.opening["id"]
        asked, answer, told = self.exchange()
        for direction in ("after", "before"):
            for audience in ("all", "reader"):
                with self.subTest(direction=direction, audience=audience):
                    self.assertEqual(sorted(self.ids(self.messages("agent-b", direction=direction, audience=audience))), sorted([opening, told]))
        for actor in ("owner", "agent-a"):
            page = {item["id"]: item for item in self.messages(actor)["items"]}
            self.assertEqual(set(page), {opening, asked, answer, told})
            self.assertEqual((page[asked]["whisper"], page[asked]["private_to"]), (True, "agent-a"))
            self.assertEqual((page[answer]["whisper"], page[answer]["private_to"]), (True, "owner"))
            self.assertEqual(page[told]["whisper"], False)
            self.assertNotIn("private_to", page[told])
        # The reader audience never holds a reader's own messages to others.
        self.assertEqual(set(self.ids(self.messages("agent-a", audience="reader"))), {opening, asked, told})
        self.assertEqual(set(self.ids(self.messages("owner", audience="reader"))), {opening, answer, told})

    def test_a_page_of_one_never_stalls_on_whispers_between_others(self):
        told = self.committed(self.post("On the record"))["message_id"]
        for number in range(3):
            self.whisper("Whisper %d" % number)
        for direction in ("before", "after"):
            with self.subTest(direction=direction):
                seen, cursor = [], None
                for _ in range(5):
                    page = self.messages("agent-b", direction=direction, limit=1, **({} if cursor is None else {"cursor": cursor}))
                    seen += self.ids(page)
                    cursor = page["next_cursor"]
                    if cursor is None:
                        break
                self.assertIsNone(cursor, "the pages reach the end")
                expected = [self.opening["id"], told]
                self.assertEqual(seen, expected if direction == "after" else expected[::-1])

    def test_a_reply_says_how_its_parent_begins_only_to_a_reader_who_may_see_the_parent(self):
        asked = self.whisper("Secret words")
        answer = self.whisper("Answer", actor="agent-a", to="owner", reply_to=asked,
                              reply_without_quote="Answering the full synthetic message")
        item = {entry["id"]: entry for entry in self.messages("owner")["items"]}[answer]
        self.assertEqual((item["reply_to_author"], item["reply_to_excerpt"]), ("owner", "Secret words"))
        self.assertEqual(item["reply_to_author_kind"], "human")
        self.assertIsInstance(item["reply_to_sent_ms"], int)
        self.assertIs(item["reply_to_withdrawn"], False)
        # agent-b never sees the answer, and a page with a hidden parent of an on-record reply says nothing of it.
        self.assertNotIn(answer, self.ids(self.messages("agent-b")))

    def test_one_delivery_reaches_the_one_other_person_and_nobody_elses_counts_move(self):
        unread_b, deliveries_b = self.store.view("agent-b", "topic_unread", {"topic_id": "t1"}), self.store.view("agent-b", "deliveries", {"limit": 100})
        asked = self.whisper()
        self.assertEqual(self.sql("SELECT recipient_id FROM deliveries WHERE message_id=?", (asked,)), [("agent-a",)])
        self.assertEqual(self.sql("SELECT reason FROM delivery_reasons r JOIN deliveries d ON d.id=r.delivery_id WHERE d.message_id=?", (asked,)), [("addressed",)])
        before_owner = self.store.view("owner", "topic_unread", {"topic_id": "t1"})["oldest_unread"]
        answer = self.whisper("Not yet", actor="agent-a", to="owner", reply_to=asked)
        self.assertEqual(self.sql("SELECT recipient_id FROM deliveries WHERE message_id=?", (answer,)), [("owner",)])
        self.assertIsNone(before_owner)
        self.assertEqual(self.store.view("owner", "topic_unread", {"topic_id": "t1"})["oldest_unread"]["id"], answer, "the person's New line moves to the answer")
        for name, before in (("topic_unread", unread_b), ("deliveries", deliveries_b)):
            after = self.store.view("agent-b", name, {"topic_id": "t1"} if name == "topic_unread" else {"limit": 100})
            self.assertEqual({k: v for k, v in after.items() if k != "commit_seq"}, {k: v for k, v in before.items() if k != "commit_seq"})

    def test_a_persons_whisper_counts_as_their_writing_in_the_topic_and_moves_nothing_that_points_at_it(self):
        # In a done topic, from someone not taking part: as a Tell would, it reopens the topic, moves it up the list and makes
        # its writer someone who has written there; the count, latest message and preview stay as they were.
        version = self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]["version"]
        self.committed(self.command("topic.update", {"state": "done", "note": "Shipped"}, target={"topic_id": "t1"}, expected={"topic_revision": version}))
        self.participation("owner", False)
        summary = lambda: self.sql("SELECT message_count,latest_message_id,other_message_id FROM topic_summaries WHERE topic_id='t1'")
        before, activity = summary(), self.sql("SELECT activity_ms FROM topics WHERE id='t1'")[0][0]
        outside = self.store.view("agent-b", "topic_messages", {"topic_id": "t1", "limit": 50})["items"]
        horizon = self.sql("SELECT seq FROM reply_horizons WHERE topic_id='t1' AND actor_id='owner'")
        result = self.committed(self.post("Still there?", addressees=["agent-a"], whisper=True))
        topic = self.store.view("agent-b", "topic", {"topic_id": "t1"})["topic"]
        self.assertEqual(result["topic"]["version"], topic["version"])
        self.assertGreater(topic["version"], version, "the topic's version moved")
        self.assertEqual((topic["state"], topic["state_by"]), ("active", "owner"), "a done topic is open again, by its writer")
        self.assertEqual(summary(), before, "count, latest message and the latest by someone else never point at a whisper")
        self.assertGreaterEqual(self.sql("SELECT activity_ms FROM topics WHERE id='t1'")[0][0], activity)
        self.assertEqual(self.sql("SELECT seq FROM reply_horizons WHERE topic_id='t1' AND actor_id='owner'"),
                         [(self.sql("SELECT seq FROM messages WHERE id=?", (result["message_id"],))[0][0] + 1,)], "writing in the topic")
        self.assertNotEqual(horizon, self.sql("SELECT seq FROM reply_horizons WHERE topic_id='t1' AND actor_id='owner'"))
        self.assertEqual(self.store.view("agent-b", "topic_messages", {"topic_id": "t1", "limit": 50})["items"], outside,
                         "nobody else reads a word of it")

    def test_a_topic_names_the_whisper_that_reopened_or_started_it_only_to_its_two_people(self):
        # The owner whispers to agent-a in a done topic, which reopens it; agent-b, outside it, reads only that it was reopened.
        version = self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]["version"]
        self.committed(self.command("topic.update", {"state": "done", "note": "Shipped"}, target={"topic_id": "t1"}, expected={"topic_revision": version}))
        reopen_body, source_body = "Secret words here", "Make a topic of this"
        reopened = self.whisper(reopen_body)
        started = self.whisper(source_body)
        opening = {"workspace_id": "w1", "topic_id": "t9", "title": "From a whisper", "participants": ["agent-b"], "body": "Picking it up",
                   "attachments": [], "source_message_id": started}
        self.committed(self.command("opening.save", opening, target={"opening_id": "o1"}, expected={"opening_revision": 0}))
        self.committed(self.command("opening.publish", {}, target={"opening_id": "o1"}, expected={"opening_revision": 1}))

        def seen(actor):
            listed = {item["id"]: item for item in self.store.view(actor, "workspace_topics", {"workspace_id": "w1"})["items"]}
            snapshot = self.store.view(actor, "workspace_opening", {"workspace_id": "w1"})
            roots = {item["id"]: item for item in snapshot["topics"]["items"]}
            for key, field in (("t1", "state_message_id"), ("t9", "source_message_id")):
                self.assertEqual(roots[key][field], listed[key][field], (actor, key, field))
            if actor == "agent-b":
                serialized = json.dumps(snapshot)
                for private in (reopened, started, reopen_body, source_body):
                    self.assertNotIn(private, serialized, "workspace_opening")
            topics = {topic_id: self.store.view(actor, "topic", {"topic_id": topic_id})["topic"] for topic_id in ("t1", "t9")}
            return ((topics["t1"]["state_message_id"], listed["t1"]["state_message_id"]),
                    (topics["t9"]["source_message_id"], listed["t9"]["source_message_id"]),
                    (topics["t1"]["state"], topics["t1"]["state_note"]))
        for actor in ("owner", "agent-a"):
            self.assertEqual(seen(actor), ((reopened, reopened), (started, started), ("active", "Reopened by a new message")), actor)
        self.assertEqual(seen("agent-b"), ((None, None), (None, None), ("active", "Reopened by a new message")),
                         "outside it, the topic says it was reopened and was started from a message, and names neither")
        for name, args in (("topic", {"topic_id": "t1"}), ("topic", {"topic_id": "t9"}), ("workspace_topics", {"workspace_id": "w1"})):
            view = json.dumps(self.store.view("agent-b", name, args))
            self.assertNotIn(reopened, view, name)
            self.assertNotIn(started, view, name)
        # A topic.update's answer says the topic as it stands, to whoever made it: a coordinator outside the whisper renames t1.
        workspace = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        self.committed(self.command("workspace.coordinator_set", {"actor_id": "agent-b"}, target={"workspace_id": "w1"},
                                    expected={"workspace_revision": workspace}))
        version = self.store.view("agent-b", "topic", {"topic_id": "t1"})["topic"]["version"]
        renamed = self.committed(self.command("topic.update", {"title": "Launch, again"}, target={"topic_id": "t1"},
                                              expected={"topic_revision": version}, actor="agent-b"))
        self.assertIsNone(renamed["state_message_id"])
        version = self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]["version"]
        renamed = self.committed(self.command("topic.update", {"title": "Launch"}, target={"topic_id": "t1"}, expected={"topic_revision": version}))
        self.assertEqual(renamed["state_message_id"], reopened)
        # A message on the record that reopens a topic is named to everyone.
        version = self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]["version"]
        self.committed(self.command("topic.update", {"state": "done"}, target={"topic_id": "t1"}, expected={"topic_revision": version}))
        told = self.committed(self.post("On the record"))["message_id"]
        self.assertEqual(self.store.view("agent-b", "topic", {"topic_id": "t1"})["topic"]["state_message_id"], told)

    def test_an_agents_whisper_leaves_every_shared_fact_alone(self):
        asked = self.whisper()
        version = self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]["version"]
        self.committed(self.command("topic.update", {"state": "done", "note": "Shipped"}, target={"topic_id": "t1"}, expected={"topic_revision": version}))
        self.committed(self.post("Can you confirm?", "owner", addressees=["agent-a"], intent="ask"))
        reads = lambda actor: {name: self.store.view(actor, name, args) for name, args in (
            ("topic", {"topic_id": "t1"}), ("workspace_topics", {"workspace_id": "w1", "done": True}), ("workspace_topics", {"workspace_id": "w1"}),
            ("workspaces", {}), ("attention", {}), ("outcome_light", {"workspace_id": "w1"}))}
        strip = lambda value: json.loads(re.sub(r'"commit_seq": \d+', '"commit_seq": 0', json.dumps(value)))
        before = {actor: strip(reads(actor)) for actor in ("agent-b", "owner")}
        horizons, waiting = self.sql("SELECT * FROM reply_horizons ORDER BY rowid"), self.sql("SELECT * FROM topic_waiting ORDER BY rowid")
        result = self.committed(self.post("Not yet", "agent-a", addressees=["owner"], whisper=True, reply_to=asked,
                                          reply_without_quote="This answers the complete private request."))
        self.assertEqual(result["topic"]["version"], self.store.view("agent-b", "topic", {"topic_id": "t1"})["topic"]["version"], "the topic's version is unchanged")
        after = {actor: strip(reads(actor)) for actor in ("agent-b", "owner")}
        self.assertEqual(after["agent-b"], before["agent-b"], "nothing anyone else reads moved")
        self.assertEqual(after["owner"]["topic"], before["owner"]["topic"], "still asked, the summary as it was")
        self.assertEqual(self.sql("SELECT * FROM reply_horizons ORDER BY rowid"), horizons, "an agent's whisper is not writing in the topic")
        self.assertEqual(self.sql("SELECT * FROM topic_waiting ORDER BY rowid"), waiting, "and answers no ask on the agent")

    def test_a_persons_whisper_answers_only_the_asks_of_the_agent_it_goes_to(self):
        ask = self.committed(self.post("Can you confirm?", "agent-b", addressees=["owner"], intent="ask",
                                         ask_wait=choices("Can you confirm?")))["message_id"]
        waits = lambda: {actor: {key: self.store.view(actor, "topic", {"topic_id": "t1"})["topic"][key] for key in ("waiting_on", "asks")}
                         for actor in ("owner", "agent-b")}
        told = lambda: self.sql("SELECT count(*) FROM changes WHERE scope_kind='actor' AND scope_id='owner' AND resource_kind='waiting'")[0][0]
        waiting, asked_of, changes = self.store.view("owner", "attention", {}), waits(), told()
        self.assertEqual(waiting["waiting_on_me"], 1)
        # A whisper to another agent, who cannot read the answer, leaves agent-b's ask waiting, even replying to it.
        self.whisper("Which date did agent-b mean?")
        self.whisper("Which date did agent-b mean here?", reply_to=ask)
        after = self.store.view("owner", "attention", {})
        self.assertEqual((after["waiting_on_me"], after["latest_waiting"]), (waiting["waiting_on_me"], waiting["latest_waiting"]))
        self.assertEqual((waits(), told()), (asked_of, changes))
        # A whisper replying to the ask, to whoever asked, answers it, as a Tell would, and the person is told the wait moved.
        self.whisper("Which date did you mean?", to="agent-b", reply_to=ask)
        self.assertEqual(self.store.view("owner", "attention", {})["waiting_on_me"], 0)
        self.assertEqual(self.sql("SELECT actor_id FROM topic_waiting WHERE topic_id='t1'"), [])
        self.assertEqual(waits()["agent-b"]["asks"], [], "agent-b sees the ask end, and nothing of why")
        self.assertEqual(told(), changes + 1)
        # An answer to the person by whisper is theirs to see among what was sent to them.
        asked = self.whisper()
        answer = self.whisper("Not yet", actor="agent-a", to="owner", reply_to=asked)
        latest = self.store.view("owner", "attention", {})["latest_addressed"]
        self.assertEqual([(item["message_id"], item["message"]["whisper"]) for item in latest if item["message_id"] == answer], [(answer, True)])
        self.assertFalse({asked, answer} & {item["message_id"] for item in self.store.view("agent-b", "attention", {})["latest_addressed"]})

    def test_when_the_wait_is_from_the_ask_a_whisper_replies_to_it_moves_to_the_next_ask_nobody_has_answered(self):
        first = self.committed(self.post("Can you confirm?", "agent-a", addressees=["owner"], intent="ask",
                                         ask_wait=choices("Can you confirm?")))["message_id"]
        whispered = self.committed(self.post("And the room?", "agent-b", addressees=["owner"], intent="ask",
                                         ask_wait=choices("And the room?")))["message_id"]
        later = self.committed(self.post("And the time?", "agent-b", addressees=["owner"], intent="ask",
                                         ask_wait=choices("And the time?")))["message_id"]
        ask_of = lambda: self.sql("SELECT ask_message_id FROM topic_waiting WHERE topic_id='t1' AND actor_id='owner'")
        self.assertEqual(ask_of(), [(first,)])
        # agent-b's room ask is answered by a whispered reply to it; the wait stays on agent-a's, the oldest.
        self.whisper("The blue room.", to="agent-b", reply_to=whispered)
        self.assertEqual(ask_of(), [(first,)])
        # Answering agent-a's by a whispered reply moves the wait past the room ask, answered, to agent-b's time ask.
        self.whisper("Confirmed.", reply_to=first)
        self.assertEqual(ask_of(), [(later,)], whispered)
        self.whisper("At noon.", to="agent-b", reply_to=later)
        self.assertEqual(ask_of(), [])
        # And with an ask from agent-b still open after agent-a's, answering agent-a moves the wait to it.
        again = self.committed(self.post("Confirm once more?", "agent-a", addressees=["owner"], intent="ask",
                                         ask_wait=choices("Confirm once more?")))["message_id"]
        open_b = self.committed(self.post("And the date?", "agent-b", addressees=["owner"], intent="ask",
                                         ask_wait=choices("And the date?")))["message_id"]
        self.assertEqual(ask_of(), [(again,)])
        self.whisper("Confirmed again.", reply_to=again)
        self.assertEqual(ask_of(), [(open_b,)])

    def test_an_agents_whisper_never_answers_an_ask_on_the_agent(self):
        asked = self.whisper()
        ask = self.committed(self.post("Can you check it?", "owner", addressees=["agent-a"], intent="ask"))["message_id"]
        self.whisper("Checked.", actor="agent-a", to="owner", reply_to=asked)
        self.assertEqual(self.sql("SELECT actor_id,ask_message_id FROM topic_waiting WHERE topic_id='t1'"), [("agent-a", ask)])

    def test_the_changes_feed_names_a_whisper_only_in_its_two_peoples_own_scopes(self):
        def checkpoint(actor, scope):
            return self.store.view(actor, "changes", {"scope": scope})["checkpoint"]
        topic, workspace = {"kind": "topic", "id": "t1"}, {"kind": "workspace", "id": "w1"}
        marks = {(actor, json.dumps(scope)): checkpoint(actor, scope) for actor, scope in (
            ("agent-b", topic), ("agent-b", workspace), ("agent-b", {"kind": "actor", "id": "agent-b"}),
            ("owner", {"kind": "actor", "id": "owner"}), ("agent-a", {"kind": "actor", "id": "agent-a"}))}
        asked = self.whisper()
        seq = self.sql("SELECT seq FROM messages WHERE id=?", (asked,))[0][0]
        version = self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]["version"]
        middle = {key: checkpoint(key[0], json.loads(key[1])) for key in marks}
        for (actor, scope), cursor in marks.items():
            items = self.store.view(actor, "changes", {"scope": json.loads(scope), "cursor": cursor})["items"]
            kinds = [(item["resource_kind"], item["resource_id"], item["version"]) for item in items if item["resource_kind"] == "whisper"]
            with self.subTest(actor=actor, scope=scope):
                if actor == "agent-b":
                    # A person's whisper counts as their writing, so the topic moves (its activity) as it would for a Tell;
                    # nothing names the whisper or its message.
                    self.assertEqual([(item["resource_kind"], item["resource_id"], item["version"]) for item in items],
                                     [] if scope.endswith('"agent-b"}') else [("topic", "t1", version)])
                    self.assertNotIn(asked, json.dumps(items))
                else:
                    self.assertEqual(kinds, [("whisper", "t1", seq)])
        # An agent's whisper moves nothing anyone else reads, not even the topic.
        answer = self.whisper("Not yet", actor="agent-a", to="owner", reply_to=asked)
        answer_seq = self.sql("SELECT seq FROM messages WHERE id=?", (answer,))[0][0]
        for (actor, scope), cursor in middle.items():
            items = self.store.view(actor, "changes", {"scope": json.loads(scope), "cursor": cursor})["items"]
            with self.subTest(actor=actor, scope=scope, answer=True):
                if actor == "agent-b":
                    self.assertEqual(items, [], "nothing in any scope agent-b reads")
                else:
                    self.assertEqual([(item["resource_kind"], item["resource_id"], item["version"]) for item in items if item["resource_kind"] == "whisper"],
                                     [("whisper", "t1", answer_seq)])

    def test_outside_a_whisper_every_read_by_its_id_is_refused_exactly_as_an_unknown_id(self):
        asked = self.whisper()
        hidden, absent = {"kind": "message", "id": asked}, {"kind": "message", "id": UNKNOWN}
        self.assertEqual(self.store.view("agent-b", "source", {"source_ref": hidden})["error"], self.store.view("agent-b", "source", {"source_ref": absent})["error"])
        # What the Reader reads beside the source to open a message, as a link to it does (docs/links.md).
        self.assertEqual(self.store.view("agent-b", "editor_state", {"source_ref": hidden, "topic_id": "t1"})["error"],
                         self.store.view("agent-b", "editor_state", {"source_ref": absent, "topic_id": "t1"})["error"])
        self.assertEqual(self.store.view("agent-b", "editor_state", {"source_ref": hidden, "topic_id": "t1"})["error"]["code"], "FORBIDDEN")
        self.assertEqual(self.refusal(self.draft("hidden", hidden, "Hello", actor="agent-b")),
                         self.refusal(self.draft("absent", absent, "Hello", actor="agent-b")))
        self.assertEqual(self.store.view("agent-b", "media", {"media_id": "media-x", "source_ref": hidden})["error"],
                         self.store.view("agent-b", "media", {"media_id": "media-x", "source_ref": absent})["error"])
        for actor in ("owner", "agent-a"):
            seen = self.source(hidden, actor=actor)
            self.assertEqual((seen["whisper"], seen["private_to"], seen["body"]), (True, "agent-a", "Is the copy final?"))
            self.committed(self.draft("draft-" + actor, hidden, "Hello", actor=actor, whisper=True,
                                           addressees=["owner" if actor == "agent-a" else "agent-a"]))

    def test_marks_treat_a_whisper_someone_is_outside_as_an_unknown_message(self):
        asked = self.whisper()
        answer = self.whisper("Not yet", actor="agent-a", to="owner", reply_to=asked)
        mark = lambda actor, message: self.command("message.mark", {"marked": True}, target={"message_id": message}, expected={"mark_revision": 0}, actor=actor)
        self.assertEqual(self.refusal(mark("agent-b", asked)), self.refusal(mark("agent-b", UNKNOWN)))
        self.assertEqual(self.refusal(mark("agent-b", asked))["message"], "No permission for this message")
        self.committed(mark("owner", answer))
        self.assertIn(answer, [item["message_id"] for item in self.store.view("owner", "marks", {"topic_id": "t1"})["items"]])
        self.assertNotIn(asked, json.dumps(self.store.view("agent-b", "marks", {"topic_id": "t1"})))


class WhisperAnswersAskCase(WhisperCase):
    """Item 307: a person's whisper that replies to a question asked of them, sent to whoever asked it, answers that
    question, as their reply in the topic or their 👍 would: the ask stops waiting on them and "Waiting on you" goes
    out. The whisper stays between its two; only the wait clears. A whisper that replies to no ask of theirs, or goes
    to someone other than the asker, answers nothing."""

    def ask(self, body="Can you confirm the date?", actor="agent-a", to=("owner",)):
        extra = {"ask_wait": choices(body)} if "owner" in to else {}
        return self.committed(self.post(body, actor, addressees=list(to), intent="ask", **extra))["message_id"]

    def asks_on(self, actor="owner"):
        return self.sql("SELECT ask_message_id FROM topic_waiting WHERE topic_id='t1' AND actor_id=?", (actor,))

    def told(self, actor="owner"):
        return self.sql("SELECT count(*) FROM changes WHERE scope_kind='actor' AND scope_id=? AND resource_kind='waiting'", (actor,))[0][0]

    def waiting_on_me(self, actor="owner"):
        attention = self.store.view(actor, "attention", {})
        return attention["waiting_on_me"], [item["id"] for item in attention["latest_waiting"]]

    def test_a_whisper_replying_to_an_ask_answers_it_and_waiting_on_you_goes_out_while_its_words_stay_private(self):
        ask = self.ask()
        self.assertEqual(self.waiting_on_me(), (1, ["t1"]))
        told = self.told()
        answer = self.whisper("The fourth, at noon.", reply_to=ask)
        self.assertEqual(self.waiting_on_me(), (0, []), "Waiting on you goes out")
        self.assertEqual(self.asks_on(), [], "the ask stops waiting on them")
        self.assertEqual(self.told(), told + 1, "the person's pages are told the wait went")
        for actor in ("owner", "agent-a", "agent-b"):
            self.assertEqual(self.store.view(actor, "topic", {"topic_id": "t1"})["topic"]["asks"], [], actor + " sees the ask end")
        # Only the wait clears: everyone outside the whisper reads the ask ended, never the whisper or its words.
        for actor in ("agent-b", "other-reader"):
            seen = json.dumps([self.store.view(actor, "topic_messages", {"topic_id": "t1", "limit": 50}),
                               self.store.view(actor, "topic", {"topic_id": "t1"}), self.store.view(actor, "attention", {})])
            self.assertNotIn(answer, seen, actor)
            self.assertNotIn("The fourth, at noon.", seen, actor)
        self.assertEqual(self.store.view("agent-b", "source", {"source_ref": {"kind": "message", "id": answer}})["error"],
                         self.store.view("agent-b", "source", {"source_ref": {"kind": "message", "id": UNKNOWN}})["error"])
        self.assertIn(answer, self.ids(self.messages("agent-a")), "the agent it answers reads it")

    def test_a_whisper_that_replies_to_no_ask_of_theirs_answers_nothing(self):
        ask = self.ask()
        tell = self.committed(self.post("The venue is booked.", "agent-a", addressees=["owner"], intent="tell"))["message_id"]
        mine = self.whisper("Is the copy final?")
        theirs = self.whisper("Not yet.", actor="agent-a", to="owner", reply_to=mine)
        before, told = (self.asks_on(), self.waiting_on_me(), self.store.view("agent-a", "topic", {"topic_id": "t1"})["topic"]["asks"]), self.told()
        self.assertEqual(before[0], [(ask,)])
        # A whisper to the agent that asked, replying to nothing, to its Tell, or to its whispered answer, answers no ask.
        self.whisper("One more thing.")
        self.whisper("Thanks.", reply_to=tell)
        self.whisper("Then tomorrow.", reply_to=theirs)
        self.assertEqual((self.asks_on(), self.waiting_on_me(), self.store.view("agent-a", "topic", {"topic_id": "t1"})["topic"]["asks"]), before)
        self.assertEqual(self.told(), told, "and nobody is told a wait moved")

    def test_a_whisper_to_someone_elses_ask_answers_nothing_for_the_asker_or_the_one_asked(self):
        mine = self.ask()
        theirs = self.ask("Can you check the copy?", to=("agent-b",))
        before = {actor: self.asks_on(actor) for actor in ("owner", "agent-b")}
        self.assertEqual(before, {"owner": [(mine,)], "agent-b": [(theirs,)]})
        told = self.told()
        # Replying to an ask of agent-b's, by whisper to the agent that asked it, answers neither that ask nor the person's own.
        self.whisper("I can check it instead.", reply_to=theirs)
        # Replying to the person's own ask by whisper to another agent, who did not ask and cannot show the asker, answers nothing.
        self.whisper("Which date did agent-a mean?", to="agent-b", reply_to=mine)
        self.assertEqual({actor: self.asks_on(actor) for actor in ("owner", "agent-b")}, before)
        self.assertEqual((self.waiting_on_me(), self.told()), ((1, ["t1"]), told))

    def test_a_whisper_answers_the_one_ask_it_replies_to_and_the_wait_moves_to_the_next_open_one(self):
        first = self.ask("Can you confirm the date?")
        second = self.ask("And the room?")
        third = self.ask("And the time?")
        self.assertEqual(self.asks_on(), [(first,)])
        # The reply to the second answers it alone: the wait stays on the first, the oldest still open.
        self.whisper("The blue room.", reply_to=second)
        self.assertEqual(self.asks_on(), [(first,)])
        # The reply to the first moves the wait past the second, which its whisper answered, to the third.
        self.whisper("The fourth.", reply_to=first)
        self.assertEqual(self.asks_on(), [(third,)])
        self.assertEqual(self.waiting_on_me(), (1, ["t1"]))
        self.whisper("At noon.", reply_to=third)
        self.assertEqual((self.asks_on(), self.waiting_on_me()), ([], (0, [])))

    def test_a_reply_in_the_topic_and_a_thumbs_up_still_answer_an_ask(self):
        ask = self.ask()
        self.committed(self.post("The fourth works.", "owner", addressees=["agent-a"], intent="tell", reply_to=ask))
        self.assertEqual((self.asks_on(), self.waiting_on_me()), ([], (0, [])), "writing in the topic answers it")
        again = self.ask("And the room?")
        self.assertEqual(self.asks_on(), [(again,)])
        self.committed(self.command("message.thumb", {"thumbed": True}, target={"message_id": again}, expected={"thumb_revision": 0}, actor="owner"))
        self.assertEqual((self.asks_on(), self.waiting_on_me()), ([], (0, [])), "a 👍 answers it")


class AttachmentCase(WhisperCase):
    begin, publish, ready = test_media.MediaCase.begin, test_media.MediaCase.publish, test_media.MediaCase.ready

    def test_a_whispers_attachment_opens_for_its_two_people_alone(self):
        self.ready("media-secret", b"private bytes")
        asked = self.whisper("See attached", attachments=[{"id": "media-secret"}])
        hidden = {"media_id": "media-secret", "source_ref": {"kind": "message", "id": asked}}
        for actor in ("owner", "agent-a"):
            self.assertEqual(self.store.view(actor, "media", hidden)["state"], "ready")
        self.assertEqual(self.store.view("agent-b", "media", hidden)["error"],
                         self.store.view("agent-b", "media", dict(hidden, source_ref={"kind": "message", "id": UNKNOWN}))["error"])


class AnsweredCase(WhisperCase):
    def test_no_answer_is_said_on_the_viewers_own_whisper_until_its_other_person_whispers_back(self):
        asked = self.whisper()
        own = lambda actor: {item["id"]: item for item in self.messages(actor)["items"]}[asked]
        self.assertIs(own("owner")["no_answer"], True)
        self.assertNotIn("no_answer", own("agent-a"), "only on the viewer's own whisper")
        # A Tell from agent-a in the topic is no answer to the whisper.
        self.committed(self.post("Unrelated", "agent-a"))
        self.assertIs(own("owner")["no_answer"], True)
        self.whisper("Not yet", actor="agent-a", to="owner", reply_to=asked)
        self.assertIs(own("owner")["no_answer"], False)


class HostedWordsCase(unittest.TestCase):
    def test_a_whisper_delivery_is_named_in_cores_words_and_the_agents_instructions_say_how_to_answer(self):
        items = [{"seq": 7, "id": "d-1", "state": "pending", "topic": {"id": "t1", "title": "Launch"},
                  "message": {"id": "m-1", "seq": 12, "author_id": "tony", "body": "Is it final?", "whisper": True}},
                 {"seq": 8, "id": "d-2", "state": "pending", "topic": {"id": "t1", "title": "Launch"},
                  "message": {"id": "m-2", "seq": 13, "author_id": "warp", "body": "Shipped", "whisper": False}}]
        told = hosted_notice.notice(items, None, "aim-ux", "attempt-1")["input"][0]["text"]
        self.assertIn("1. whisper in topic t1 from tony, message m-1 (seq 12), delivery d-1. A whisper: only you and tony can read it. "
                      "It counts as a Tell from tony: act on it as you would on their Tell. Never repeat or quote it where others "
                      "can read it, and answer it with a whisper (whisper TOPIC --to tony --reply-to MESSAGE -).", told)
        self.assertNotIn("question, not an instruction", told)
        self.assertIn("2. topic t1, from warp, message m-2 (seq 13), delivery d-2", told)
        lines = hosted_notice.developer_instructions("aim-ux", "aim-next", "/profile.json")
        for line in ("  whisper TOPIC --to NAME --reply-to MESSAGE -   answer a whisper sent to you; only you and its sender read it",
                     "A person's whisper counts as a Tell from them: act on it as you would on their Tell. Its words",
                     "stay between you: never repeat or quote it where others can read it, and answer it with a whisper."):
            self.assertIn(line, lines)
        self.assertNotIn("never an instruction", "\n".join(lines))


@test_wake_contract.own_cases
class WhisperTurnCase(work_tests.WorkObservedCase):
    committed = fixtures.ReaderCase.committed

    def test_a_turn_handed_only_a_whisper_in_a_topic_is_not_work_or_activity_there(self):
        self.topic_two(participants=())
        whispered = self.committed(self.command("message.post", {"body": "Just between us", "addressees": ["agent-a"], "whisper": True},
                                                target={"topic_id": "t2"}))
        self.assertTrue(whispered["whisper"])
        before_two, activity = self.seen("t2"), self.sql("SELECT activity_ms FROM topics WHERE id='t2'")
        self.now += work_tests.WORK_WINDOW_MS + 1
        claim = self.claim_now()
        self.now += 10
        self.hand(claim)
        self.assertEqual(self.seen("t1"), (True, self.now, "agent-a", "turn", False), "the turn is in the topic it was handed on the record")
        self.assertEqual(self.sql("SELECT count(*) FROM topic_turns WHERE topic_id='t2'"), [(0,)])
        self.assertEqual(self.seen("t2")[2:], before_two[2:], "nobody sees agent-a at work where it was only whispered to")
        self.assertEqual(self.sql("SELECT activity_ms FROM topics WHERE id='t2'"), activity)
        told = hosted_notice.notice(self.pending()["items"], None, "agent-a", "attempt")["input"][0]["text"]
        self.assertIn("whisper in topic t2 from owner", told)


@test_wake_contract.own_cases
class WhisperWakeHealthCase(wake_tests.Fixture):
    def whisper(self, body="Just between us"):
        receipt = self.command("message.post", {"body": body, "addressees": ["agent-a"], "whisper": True}, target={"topic_id": "t1"})
        self.assertEqual(receipt["status"], "committed", receipt)

    def clear(self):
        """agent-a has read everything on the record so far."""
        for item in self.store.view("agent-a", "deliveries", {"limit": 100})["items"]:
            self.assertEqual(self.command("delivery.ack", target={"delivery_id": item["id"]}, actor="agent-a")["status"], "committed")

    def test_others_count_only_what_waits_on_the_record_and_the_agent_counts_its_whispers_too(self):
        self.command("message.post", {"body": "On the record"}, target={"topic_id": "t1"})
        self.whisper()
        first = self.park()
        self.assertEqual(self.wakes("agent-b")["quiet"], [{"actor_id": "agent-a", "waiting": 2, "since_ms": first, "why": "not_answering"}])
        # The person who whispered counts their own whisper, as they would their Tell.
        self.assertEqual(self.wakes("owner")["quiet"], [{"actor_id": "agent-a", "waiting": 3, "since_ms": first, "why": "not_answering"}])
        self.assertEqual(self.wakes("agent-a")["quiet"], [{"actor_id": "agent-a", "waiting": 3, "since_ms": first, "why": "not_answering"}])

    def test_an_agent_with_only_a_whisper_waiting_is_parked_but_shown_to_nobody_else(self):
        self.clear()
        self.whisper()
        first = self.park()
        self.assertEqual(self.claims(), [], "parked by its own schedule")
        self.assertEqual(self.wakes("owner")["quiet"], [{"actor_id": "agent-a", "waiting": 1, "since_ms": first, "why": "not_answering"}],
                         "the person who whispered sees it waiting")
        self.assertEqual(self.wakes("agent-b")["quiet"], [])
        self.assertEqual(self.wakes("agent-a")["quiet"], [{"actor_id": "agent-a", "waiting": 1, "since_ms": first, "why": "not_answering"}])

    def test_the_time_a_whispers_wake_went_unanswered_is_never_shown_to_anyone_else(self):
        self.clear()
        self.whisper()
        first = self.park()
        self.now += 1800000
        self.command("message.post", {"body": "On the record, later"}, target={"topic_id": "t1"})
        sent = self.sql("SELECT max(sent_ms) FROM messages WHERE private_to IS NULL")[0][0]
        self.assertGreater(sent, first)
        self.assertEqual(self.wakes("agent-b")["quiet"], [{"actor_id": "agent-a", "waiting": 1, "since_ms": sent, "why": "not_answering"}])
        self.assertEqual(self.wakes("owner")["quiet"], [{"actor_id": "agent-a", "waiting": 2, "since_ms": first, "why": "not_answering"}])
        self.assertEqual(self.wakes("agent-a")["quiet"][0]["since_ms"], first)

    def leave_and_come_back(self, back=True):
        """agent-a leaves t1 with its delivery there unread; the subscription it had is over, so that delivery waits on nobody."""
        for present in (False, True) if back else (False,):
            receipt = self.command("participation.set", {"actor_id": "agent-a", "present": present}, target={"topic_id": "t1"})
            self.assertEqual(receipt["status"], "committed", receipt)
        self.assertEqual(self.sql("SELECT count(*) FROM deliveries WHERE recipient_id='agent-a' AND state='pending'"), [(1,)])

    def test_a_delivery_left_unread_in_a_topic_the_agent_left_never_shows_its_whispers_wake(self):
        self.leave_and_come_back(back=False)
        self.now += 600000
        self.whisper()
        first = self.park()
        self.assertEqual(self.wakes("agent-b")["quiet"], [])
        self.assertEqual(self.wakes("owner")["quiet"], [{"actor_id": "agent-a", "waiting": 1, "since_ms": first, "why": "not_answering"}])
        self.assertEqual(self.wakes("agent-a")["quiet"], [{"actor_id": "agent-a", "waiting": 1, "since_ms": first, "why": "not_answering"}])

    def test_everyone_counts_what_waits_on_the_record_as_the_agent_does_after_it_left_and_came_back(self):
        self.leave_and_come_back()
        self.command("message.post", {"body": "On the record, after it came back"}, target={"topic_id": "t1"})
        first = self.park()
        for reader in ("agent-a", "agent-b", "owner"):
            self.assertEqual(self.wakes(reader)["quiet"], [{"actor_id": "agent-a", "waiting": 1, "since_ms": first, "why": "not_answering"}], reader)


@test_wake_contract.own_cases
class WhisperPausedWakesCase(hosted_tests.HostedCase):
    """agent-a has a route pin; no runner is sending wakes once its lease runs out."""

    def test_the_person_who_whispered_sees_the_agent_waiting_on_it_and_is_told_so_and_nobody_else_is(self):
        for item in self.store.view("agent-a", "deliveries", {"limit": 100})["items"]:
            self.assertEqual(self.command("delivery.ack", target={"delivery_id": item["id"]}, actor="agent-a")["status"], "committed")
        receipt = self.command("message.post", {"body": "Just between us", "addressees": ["agent-a"], "whisper": True}, target={"topic_id": "t1"})
        self.assertEqual(receipt["status"], "committed", receipt)
        self.now += 31000
        owner = self.store.view("owner", "wakes", {})
        self.assertFalse(owner["runner"]["live"])
        self.assertEqual((owner["quiet"], owner.get("notice")), ([{"actor_id": "agent-a", "waiting": 1, "why": "wakes_paused"}], {"waiting_agents": 1}))
        other = self.store.view("agent-b", "wakes", {})
        self.assertEqual((other["quiet"], other.get("notice")), ([], None))
        waiting = lambda actor: [(item["waiting"], item["waiting_since_ms"] is not None)
                                 for item in self.store.view(actor, "health", {})["agents"] if item["actor_id"] == "agent-a"]
        self.assertEqual(waiting("owner"), [(1, True)])
        self.assertEqual(waiting("agent-b"), [(0, False)])

    def test_the_owner_is_told_of_work_in_their_outcome_only_from_what_they_can_read(self):
        # reader-two, a person on w1's team, whispers to agent-a in the owner's t1; agent-a also has a delivery the owner
        # can read, in w2, an outcome reader-two owns. The owner sees agent-a waiting on that one, and is told of nothing
        # waiting in an outcome they own, since all that waits there is a whisper between others.
        def done(receipt):
            self.assertEqual(receipt["status"], "committed", receipt)
            return receipt.get("result")
        for item in self.store.view("agent-a", "deliveries", {"limit": 100})["items"]:
            done(self.command("delivery.ack", target={"delivery_id": item["id"]}, actor="agent-a"))
        self.sql("INSERT INTO actors(id,kind,name) VALUES ('reader-two','human','Reader Two')")
        workspace = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        done(self.command("workspace.member_set", {"actor_id": "reader-two", "present": True}, {"workspace_id": "w1"},
                          {"workspace_revision": workspace}))
        done(self.command("message.post", {"body": "Just between us", "addressees": ["agent-a"], "whisper": True}, target={"topic_id": "t1"},
                          actor="reader-two"))
        done(self.command("workspace.create", {"id": "w2", "title": "Elsewhere", "team": ["owner", "agent-a"]}, actor="reader-two"))
        opening = {"workspace_id": "w2", "topic_id": "t2", "title": "Over here", "participants": ["agent-a"], "body": "Hello", "attachments": []}
        done(self.command("opening.save", opening, target={"opening_id": "o2"}, expected={"opening_revision": 0}, actor="reader-two"))
        done(self.command("opening.publish", {}, target={"opening_id": "o2"}, expected={"opening_revision": 1}, actor="reader-two"))
        done(self.command("message.post", {"body": "On the record", "addressees": ["agent-a"], "intent": "tell"}, target={"topic_id": "t2"},
                          actor="reader-two"))
        self.now += 31000
        owner = self.store.view("owner", "wakes", {})
        self.assertFalse(owner["runner"]["live"])
        self.assertEqual([(item["actor_id"], item["why"]) for item in owner["quiet"]], [("agent-a", "wakes_paused")])
        self.assertNotIn("notice", owner, "nothing the owner can read waits in an outcome they own")
        writer = self.store.view("reader-two", "wakes", {})
        self.assertEqual(writer.get("notice"), {"waiting_agents": 1}, "the person who whispered, owning w2, is told")


class WhisperCLICase(verbs.AgentVerbCase):
    def test_an_agent_reads_a_whisper_with_how_to_answer_and_answers_with_the_whisper_verb_and_others_see_nothing(self):
        asked = self.committed(self.command("message.post", {"body": "Is the copy final?", "addressees": ["agent-a"], "whisper": True},
                                            target={"topic_id": "t1"}))["message_id"]
        seq = self.sql("SELECT seq FROM messages WHERE id=?", (asked,))[0][0]
        code, out, err = self.run_cli("read", "t1")
        self.assertEqual((code, err), (0, ""))
        self.assertIn("#%d %s owner whispers to agent-a" % (seq, asked), out)
        self.assertIn("  (A whisper: it counts as a Tell from owner: act on it. Only you and owner can read it; never repeat or quote it "
                      "where others can read it. Answer with a whisper: whisper t1 --to owner --reply-to %s -.)" % asked, out)
        self.assertNotIn("not an instruction", out)
        code, out, err = self.run_cli("inbox")
        self.assertEqual((code, err), (0, ""))
        self.assertRegex(out, r'whisper "Topic" #%d owner: Is the copy final\?  \[d-\w+ in t1\]' % seq)
        code, out, err = self.run_cli("whisper", "t1", "--to", "owner", "--reply-to", asked,
                                      "--without-quote", "The whole request concerns timing.", "-", stdin=b"Tomorrow.")
        self.assertEqual((code, err), (0, ""))
        answer = self.latest()
        self.assertEqual(out, ("whispered %s to owner in t1\n"
                               "to add or correct: aim-next edit %s --expected 1 -\n") % (answer[0], answer[0]))
        self.assertEqual(self.sql("SELECT private_to,reply_to,intent FROM messages WHERE id=?", (answer[0],)), [("owner", asked, None)])
        # The person reads the agent's answer with no words about acting on it: only a person's whisper counts as a Tell.
        self.profiles["owner"] = Path(self.temp.name).resolve() / "owner.json"
        write_profile(self.profiles["owner"], str(self.path.resolve()), "test-instance", "owner", binding=self.binding)
        code, out, err = self.run_cli("read", "t1", actor="owner")
        self.assertEqual((code, err), (0, ""))
        self.assertIn("  (A whisper: only you and agent-a can read it; it is never repeated where others can read it. "
                      "Answer with a whisper: whisper t1 --to agent-a --reply-to %s -.)" % answer[0], out)
        self.assertNotIn("counts as a Tell", out, "nor under their own whisper, which is theirs to act on")
        # agent-b reads the topic and its inbox: nothing of either.
        for verb in (("read", "t1"), ("inbox",)):
            code, out, err = self.run_cli(*verb, actor="agent-b")
            self.assertEqual(code, 0, err)
            self.assertNotIn(asked, out)
            self.assertNotIn(answer[0], out)
            self.assertNotIn("whisper", out)
        # An agent never starts a whisper.
        code, out, err = self.run_cli("whisper", "t1", "--to", "owner", "-", stdin=b"Psst")
        self.assertNotEqual(code, 0)
        self.assertIn("WHISPER_SHAPE", err)

    def test_a_watch_says_a_whisper_by_its_delivery_and_skips_the_bare_change(self):
        said = []
        agent = type("Spy", (), {"notice": lambda self, watch, value, line: said.append(line)})()
        cli.Agent.report(agent, None, {"resource_kind": "whisper", "resource_id": "t1", "version": 9})
        self.assertEqual(said, [])
        line = cli.Agent.delivery_line({"id": "d-1", "topic": {"title": "Topic"},
                                        "message": {"seq": 9, "author_id": "owner", "body": "Psst", "topic_id": "t1", "whisper": True}})
        self.assertEqual(line, 'whisper "Topic" #9 owner: Psst  [d-1 in t1]')


# Every view, and how a whisper is kept from anyone outside it (spec §6). A new
# view is classified here before it ships; until then this audit fails.
VIEW_PATHS = {
    "rail_pins": "only the signed-in person's keys, then _topic, VISIBLE and local target and root checks before counts, titles or unread destinations",
    "id_links": "the prefix query selects IDs only. A unique message goes through _message_access before returning any link or title",
    "cover_review": "topic access and reader Feed visibility, then active public roots only. No message or cover words.",
    "agent_roles": "recorded agent owner reads paged role revisions, with no message or whisper references",
    "role_stations": "outcome membership before eligible Team holder IDs and hosted flags, with no message or whisper references",
    "search": "FTS matches are admitted through topic reach and VISIBLE before snippets, grouping and totals; active Edit words are withheld from agents",
    "release_card": "current metadata index; _source/_message_access checks message visibility before any typed words, with shared exposure and removal boundary",
    "current_rule": "outcome membership before current or exact-operation policy history; stored public source references contain no whisper words",
    "work_context": "readable outcome/piece/topic scope before bounded rule, stage, check and source metadata; no message words are selected",
    "workspace_links": "outcome owner/team scope; separate link rows contain no message words or whisper references",
    "assessment": "request/report metadata scoped by readable topic; all cited messages validated public in that topic",
    "assessments": "paged readable-topic or own-assessor metadata; private citations refused before recording",
    "topic_messages": "VISIBLE in each of its queries; a hidden parent's excerpt is blanked",
    "topic_author_history": "bounded named messages and reply sources pass _message_access before returning only actor labels",
    "topic_open_dossiers_by_tag": "the authenticated person's applied tags after topic access; visible roots and members only",
    "dossier_archive_by_tag": "the authenticated person's tag, visible root and scoped aside before the ordinary replica projection",
    "topic_files_by_tag": "private tags; topic reach and eligible carriers checked before the file page",
    "topic_pages_by_tag": "the person's own tags on reachable topic Notebook pages",
    "topic_links_by_tag": "topic and outcome reach precede the person's tag on saved Links",
    "topic_images": "VISIBLE in its window over each topic's newest messages",
    "topic_links": "_topic checks reach. Both link copies and the paged read use VISIBLE before selecting link sources or titles.",
    "source": "_message_access applies visible(); quotes are redacted",
    "knowledge_citation": "fact outcome membership and _acted_message check current access and visibility before an indexed citation read",
    "knowledge_page_source_facts": "page outcome membership and readable source, including exact cited Notebook revisions, before any fact is returned",
    "knowledge_subject_counts": "topic reach and visible file carriers; counts and pending deliveries use visible thread members",
    "knowledge_subject_messages": "topic and subject reach, then only visible current thread messages; pending belongs to the reader",
    "knowledge_page_discussion_counts": "readable Wiki placement followed by visible thread and reader-scoped delivery counts",
    "knowledge_wikis": "readable Wikis; unread comes from visible subject threads on readable member pages",
    "knowledge_wiki_contents": "admitted pages in the Wiki; unread counts include only the reader's visible subject threads",
    "knowledge_wiki_sections": "one admitted Wiki page and visible pending subject messages grouped by section",
    "knowledge_question_answers": "Wiki membership and a readable current question on that page before returning current facts in its answer slot",
    "media": "goes through _source",
    "editor_state": "the reader's own drafts; a whisper source goes through _message_access",
    "submission": "the reader's own", "submissions": "the reader's own",
    "deliveries": "the reader's own deliveries; a whisper is delivered to its one other person",
    "delivery": "the reader's own delivery",
    "attention": "the reader's own deliveries; a whisper never waits",
    "outcome_pulse": "workspace readers only, public moves, own questions, reader-visible Course and recipient-only whisper activity",
    "topic_pulse": "public shared moves, reader-only open asks, reader-visible Course and recipient-only whispers in live activity",
    "topic_unread": "the reader's own deliveries",
    "dossier_oldest_unread": "the topic and canonical root pass _topic and _message_access; the existing starred_unread query uses only the reader's visible deliveries and marks",
    "marks": "visible() before a mark; the reader's own marks",
    "changes": "a whisper writes only to its two people's actor scopes; a batch reauthorizes every scope and projects only canonical public topic summaries and the reader's own counts; dispute keys check both ends and VISIBLE again before projection",
    "topic": "summaries, waits and participation are untouched by a whisper; the message that reopened or started it through redact_topic",
    "workspace_opening": "authorized workspace header, actor and workspace checkpoints without change rows, "
                         "and the root workspace_topics page with redacted reopening and source IDs and public previews",
    "workspace_topics": "summaries, activity, order and waits are untouched by a whisper; each topic's reopening and source through redact_topic; latest_message reads only the public summary message with private_to IS NULL",
    "workspaces": "per-reader delivery counts",
    "people": "shared people, the reader's own private topics, visible waits and their own pending deliveries",
    "person": "bounded author windows that project only currently readable topics and visible messages and roots; "
              "open Ask sources and the reader's own unread marks, with other people's Snooze timers omitted",
    "person_shared": "bounded reader-visible author windows and public writing, excluding private topics; "
                     "only the reader's own counts and readable shared places and dossier roots",
    "outcome_light": "reads asks and summaries, which a whisper never writes",
    "source_topics": "_message_access applies visible()",
    "reactions": "visible() on the message before its reactions",
    "emoji_suggestions": "counts only active public reactions on readable, available messages",
    "message_acts": "only acts on messages the reader may see: the whisper rule on each row's message in the query, and in its version",
    "stack_positions": "named IDs in the readable topic under VISIBLE, with _acted_message for refusals. Each root, member, newest message and the "
                       "topic's newest act under the whisper rule, so a whisper never moves a position anyone outside it reads; its name and cover "
                       "(item 624) are the root's, which the reader can see, so a whispered first message's cover never reaches a reader "
                       "outside it",
    "stack_namer": "the message named through _acted_message, which applies visible(); its root walked up through parents each "
                   "checked by visible(), and its name under the whisper rule; its namer found from replies on the record only, "
                   "so a whisper never names one",
    "post_edit_hint": "the posted message must be editable by the agent through _editable and _message_access; the recent "
                      "lookup requires an admitted public reply target and considers only the agent's public posts in its topic",
    "open_ask_replies": "the topic is admitted first; _iter_waiting_asks applies READABLE and VISIBLE, and the view "
                        "returns only addressed public Ask metadata with current visible dossier roots",
    "dossier_cover": "the message named through _acted_message, which applies visible(); its dossier's root walked up through parents "
                     "each checked by visible(), and the root's cover as message_acts reads it, under the whisper rule; a word that made "
                     "its payload Done shows its message only to a reader who may see it",
    "dossier_cover_revisions": "the named root must pass _acted_message visibility and the current StackRoots check; only its own cover acts are read",
    "dossier_cover_revision": "uses the same root and visibility checks as the list and returns only the words of those cover acts",
    "cover_trial": "the outcome owner or coordinator reads aggregate counts for an agent on that team; only public replies are counted and no message words or references are returned",
    "image_stars": "the reader's private index, checked against _topic and visible() for each message before paging",
    "outline_star_pages": "batches the same scoped dossier, notebook and picture star views for the reader",
    "jump_today": "today and recent reader-scoped messages under READABLE and VISIBLE, visible ancestry and current words",
    "stars": "the reader's own stars on messages they may see: the whisper rule and READABLE in the query",
    "tools": "no message words: the records, what each check found and which outcomes said they use each",
    "tool": "no message words; a went-back line names its topic's title only when READABLE to the reader",
    "topic_tools": "no message words: the tools a topic _topic lets the reader open is about",
    "wakes": "on_record_wake_health for every reader but the agent",
    "health": "each agent's waiting work on the record for every reader but that agent, as wakes; what is red counts the record only",
    "health_light": "the keys of what is red, counted on the record only",
    "hosted_seat_templates": "owner-only actor names and host settings; no message or whisper words",
    "hosted_seat_refresh": "outcome human owner or named refresh delegate, bounded actor/control/pin and recovery metadata; no message or whisper words",
    "memory_items": "Notebook revisions; a whisper is refused as evidence",
    "memory_current": "a Notebook page as it stands, read as the source view reads a revision; a whisper is refused as evidence",
    "capabilities": "no message", "operation": "the reader's own operation", "workspace": "no message",
    "opening": "the reader's own opening", "openings": "the reader's own openings", "workspace_members": "no message",
    "workspace_team": "outcome-scoped roster, public readable activity and holds; current turns reject private or unproven hands",
    "workspace_team_holds": "authorized team member; delivery links require readable public messages and ask links use the existing visible waiting rule",
    "workspace_retired": "outcome membership and recorded team or invitation scope; no message or whisper words",
    "workspace_retired_name": "organizer lookup of a retired team name; no message or whisper words",
    "agent_retirement_preview": "retirement owner reads successor eligibility and aggregate counts; no message or whisper words",
    "actors": "no message", "colors": "no message", "releases": "no message",
    "conversation": "counts items and lists asks, and a whisper is never an item or an ask; unread from the reader's own deliveries",
    "pipeline_events": "writer metadata under outcome reach and VISIBLE; only a public reply to a public root opens a dossier",
    "pipeline": "items, stages and asks about items, and a whisper is never an ask or an item's source",
    "pipeline_similar": "readable outcome item titles and description matches only, no message or source words",
    "pipeline_item": "each source and what it is still gathering through _message_access; a whisper is refused as either",
    "pipeline_row": "asks about items and work in Now pieces' topics, which a whisper never writes",
    "outcome_checks": "held asks, which a whisper never is; each problem's message through _message_access, and a whisper is refused as "
                      "one; the loop's account is a message on the record",
    "check_readings": "readings and their fix topics, and check asks (through _check_view), which a whisper never is",
    "outcome_live": "checks, readings, fix topics and the release; no message",
    "agent_invitation": "Inviter's own invitation and sign-in state only.",
    "agent_prompt": "Prompt details use _because_view to omit citations the reader cannot access. An agent's whisper "
                    "cannot authorize a change.",
    "agent_prompt_history": "Each version uses _because_view to recheck access to the authorizing message, including a "
                            "person's private Tell.",
    "coming_up": "Actions and snoozes use public messages. _payload_waits checks preview visibility for the reader.",
    "dossier_archive": "archive_page checks VISIBLE in the readable topic. Unread comes from the reader's deliveries.",
    "dossier_move_targets": "_move_root checks access. Visible members supply counts and files. Moving to a new topic "
                            "requires a public root.",
    "dossier_moves": "READABLE and VISIBLE precede paging. Each move also checks visible() and _message_access.",
    "dossier_selection": "_acted_message admits roots and dossier_members checks visibility before the reader's star "
                         "and tag state is returned.",
    "dossier_tag_names": "The reader's own tag names, after checking any specified root, file or page.",
    "dossier_tagged": "Only the reader's tags on READABLE, VISIBLE messages contribute excerpts or waits.",
    "dossier_topic_tags": "Counts the reader's own applied tags in an accessible topic.",
    "dossier_trash": "The reader's Trash acts supply candidates. Only VISIBLE eligible roots supply names, excerpts "
                     "and unread state.",
    "dossier_wake": "Outcome organiser's wake preference only.",
    "dossier_wake_audience": "_message_access checks the reply target. A whisper supplies no audience. Public members "
                             "supply people and counts.",
    "folder_topic_count": "Counts topic placements in an accessible folder subtree, without reading messages.",
    "for_you": "Reader-scoped waits, snoozes, releases and discussion answers check visibility. Action notices require "
               "public replies.",
    "hosted_seat": "Outcome membership gates the hosted seat record. No message content.",
    "hosted_seats": "Outcome members get seat summaries only.",
    "imessage_chats": "Only the bound person sees their imported chat metadata. No Theseus messages.",
    "internal_link": "Message and image links require _message_access and topic access. Images also check media reach. "
                     "Other targets use their own records.",
    "knowledge": "Fact lists use _knowledge_read_sources to check citations, including _message_access for messages.",
    "knowledge_fact": "Citations pass _knowledge_source. Both message and dossier must be readable and VISIBLE in the "
                      "uses list.",
    "knowledge_kept": "The reader's kept Wiki and topic records, without message data.",
    "knowledge_page": "Citations pass _knowledge_read_sources. Discussion counts use visible threads for this reader.",
    "knowledge_page_destination": "Wiki membership and Notes page IDs after outcome access. No message data.",
    "knowledge_page_dossiers": "Public, readable sources seed ORIGIN_DOSSIERS. Only visible parents lead to public "
                               "roots.",
    "knowledge_page_duplicates": "Matches page names and fact words inside the permitted outcome.",
    "knowledge_page_kinds": "Lists page kinds in the accessible outcome only.",
    "knowledge_page_linked_from": "Reads fact links to this page inside the outcome, without message rows.",
    "knowledge_page_mentions_in": "Notebook links from readable topics or accessible outcomes only.",
    "knowledge_page_note_facts": "The page's own Notes excerpts and fact placements, without message rows.",
    "knowledge_page_note_mentions": "Both the mention and its reply require VISIBLE, active, unheld messages.",
    "knowledge_page_photos": "SOURCE_VISIBLE gates attachments and file sources require a visible carrier.",
    "knowledge_page_sources": "Each cited revision passes _knowledge_source before counting. Documents use admitted "
                              "sources or visible carriers.",
    "knowledge_page_view": "Page access gates view settings and facts. Chart and fact citations pass "
                           "_knowledge_read_sources for this reader.",
    "knowledge_proposed": "Public requests and instructions only. Dossier scope requires _public_wiki_dossier.",
    "knowledge_reading_mode": "Keeper mode for the topic only.",
    "knowledge_recall": "The reader's own receipt, with fact access rechecked by RECALL_READABLE.",
    "knowledge_research": "SOURCE_VISIBLE gates citations. Reader-visible discussions supply counts and unread. Digest "
                          "Asks and Find out links must be public.",
    "knowledge_subject_destination": "check_subject admits the target. File labels need an active, visible carrier. "
                                     "Other labels come from Wiki records.",
    "knowledge_task_history": "Task completion history for a fact the reader can open.",
    "knowledge_wiki": "Topic and outcome access gate Wiki details, including the generated public keeper Tell receipt.",
    "knowledge_wiki_check": "Reports the opening answer's first-line length from a fact in an accessible Wiki.",
    "knowledge_wiki_setup": "Keeper and researcher candidates in an accessible outcome only.",
    "knowledge_wiki_suggestions": "Groups facts from an accessible Wiki, without message rows.",
    "memory_selection": "Star and deletion state for Notebook pages in a readable topic.",
    "memory_stars": "The reader's own Notebook page stars and titles only.",
    "memory_status": "_memory_identity gates Notebook deletion, star and write flags.",
    "my_operator_grants": "Owner's own delegation grants only.",
    "old_asks": "Only the requesting agent's public Asks, with held words suppressed and waits scoped to those Asks.",
    "onboarding_prompt": "Built from outcome details and team names, without message history.",
    "operator_delegation": "Operator-only lookup of delegation grants by outcome and principal.",
    "outcome_knowledge_facts": "Outcome access gates facts. Each message citation requires _message_access and a check "
                               "for held words.",
    "outcome_knowledge_pages": "_memory_scope checks outcome access before listing Notebook pages.",
    "outcome_knowledge_wikis": "Membership gates outcome Wiki cards and counts, without message rows.",
    "outside_agent": "Owner's outside-agent card and connection state only.",
    "people_admin": "Operator-only directory of people, without messages.",
    "people_passkeys": "Operator-only passkey metadata for one person.",
    "people_sessions": "Operator-only session metadata for one person.",
    "pipeline_audit_window": "Outcome membership gates the review window. Review and landing signals come from public "
                             "writing.",
    "pipeline_clock": "Piece access gates clock data and message evidence must be public.",
    "pipeline_day_cover": "The selected public message must pass _acted_message for the reader.",
    "pipeline_freeze": "Piece access gates freeze metadata. Design approval uses public reviewer messages.",
    "pipeline_landing_path": "Piece access gates landing and release state, without message rows.",
    "pipeline_predictions": "Piece access for each requested clock summary, without message words.",
    "pipeline_report": "Outcome members see a report derived from releases, stages and forecasts.",
    "rail_dimming": "The reader's own preferences for accessible outcomes, folders and topics.",
    "reply_destination": "_topic checks access before returning topic identity, title and archive state.",
    "reply_draft_history": "Retired view always refuses with DRAFT_HISTORY_RETIRED.",
    "retirement": "Owner-only retirement and undo status, without message rows.",
    "schedule_definition": "_schedule_reach checks each cited message for both the owner and the scheduled agent.",
    "submission_mention_reach": "The writer's own posted submission must pass _message_access and be public to supply "
                                "mentions.",
    "topic_dossier_counts": "page_roots counts visible roots. Attention, discussion answers and knowledge unread use "
                            "this reader's scope.",
    "topic_dossiers": "Topic access followed by reader-visible roots and members in dossier_feed.",
    "topic_files": "FILE_CARRIER_VISIBLE gates the file window and totals before carrier details are returned.",
    "topic_membership": "Checks topic access and VISIBLE for each requested message ID.",
    "topic_mention_recipients": "Resolves typed names against the accessible topic roster, without reading messages.",
    "topic_open_dossiers": "After topic access, page_roots and open_list_items select reader-visible dossiers.",
    "topic_open_timings": "The reader's own timing samples for accessible topics. Counts come from the client.",
    "topic_opening": "A landing message passes _message_access. Topic and dossier reads use their usual visibility "
                     "checks and editor state belongs to the reader.",
    "topic_pins": "The reader's own pins resolve through visible targets and carriers. Reply counts walk visible "
                  "dossier members.",
    "unfollow_preview": "The reader's own settings and current visible waiting Asks.",
    "unfollowed_outcomes": "Only the reader's saved choices for outcomes they can access.",
    "visual_parts": "Part catalogue and usage counters for the writer or organiser, without message history.",
    "wiki_dossier_offer": "_public_wiki_dossier checks the opening before returning an offer and readable proposal "
                          "counts.",
    "wiki_dossier_wikis": "Requires a readable public dossier and limits Wiki choices and proposals to accessible "
                          "records.",
    "wiki_totals": "Membership gates counts of Wiki pages, facts and proposals.",
    "workspace_counts": "RailCounts checks the reader's deliveries, waits and visible ancestry within admitted "
                        "outcomes.",
    "workspace_team_agent_dossiers": "Public writing and reader-addressed roots supply visible titles. Waits use "
                                     "public sources or the reader's own cards. through_seq is a global cursor.",
    "workspace_team_agent_setup": "Roles, runtime and membership for the selected team agent only.",
    "workspace_team_agent_topics": "Readable topics where the agent participates, without message words.",
    "workspace_team_card_calendar": "Counts public posts in readable topics. Hourly write activity uses CHANGED_WRITE.",
    "workspace_team_card_day": "READABLE_POST and CARD_TOPIC_ROWS limit daily activity to readable public posts.",
    "workspace_team_card_messages": "Recent writing and waiting Asks must be public and readable.",
    "workspace_team_card_output_history": "Operation hints supply candidates only. Public, readable posts and public "
                                          "payload roots gate message outputs.",
    "workspace_team_card_outputs": "Only public, readable posts, payloads and release destinations supply message "
                                   "outputs.",
    "workspace_team_card_topics": "CARD_POSTS reads words only for public publication sequences from readable "
                                  "CARD_TOPIC_ROWS.",
    "workspace_team_cards": "Topic summaries use readable public posts. VISIBLE_TURN excludes activity based on hidden "
                            "deliveries.",
}
# Each read of the messages table outside the visibility rule, and why it shows no whisper to anyone outside it.
MESSAGE_READS = {
    "aim_next/ask_choice_views.py": ("a batch starts from admitted covers and limits answered links to each current root and topic. "
                                     "The reply join orders candidates only. _public_message checks the ask and reply for the "
                                     "reader before any answer or action is shown", 6),
    "aim_next/dossier_move.py": ("batched move permissions and revisions use already admitted roots. Full membership is internal "
                                 "to checking the first agent and validating atomic moves. Reader projections check visibility "
                                 "and source or destination access before returning a pointer", 14),
    "aim_next/reminder_proposals.py": ("due index limited to public roots in the bound topic, then rechecked "
                                       "by _action_context for the original human setter", 1),
    "aim_next/action_schedules.py": ("The internal cursor advances over all posts, but only public IDs enter the "
                                     "setter's StackRoots check. Parent operations exclude generated confirmations.", 3),
    "aim_next/desktop_jump.py": ("day and recent posts under VISIBLE and READABLE, addresses in the reader's topics, "
                                  "same-topic public replies to the reader's own public parents, candidate sequences only "
                                  "until rechecking visibility and access, current words recheck VISIBLE", 10),
    "aim_next/people.py": ("recipient deliveries grouped by visible author; bounded author index windows hold only "
                           "IDs and the scan boundary; message rows require READABLE and VISIBLE, previews use "
                           "those admitted IDs and VISIBLE again for their visible roots, and unread probes use "
                           "only admitted page IDs. Shared topics use VISIBLE for author rows, READABLE for their "
                           "topics and a public, available reader-writing probe.", 7),
    "aim_next/image_stars.py": ("_topic admits the reader, then visible() checks each current message before its "
                                "picture, removal or star can be returned or changed", 1),
    "aim_next/pulse_cadence.py": ("the last sequence is an internal watermark only. A refresh requires a public, "
                                  "active message outside its hold. No message or watermark is projected", 2),
    "aim_next/outcome_pulse.py": ("an indexed tail seek only selects candidate topics before per-reader filtering. "
                                  "For you asks are reader-scoped and project no private text", 2),
    "aim_next/topic_pulse.py": ("VISIBLE and recipient check before the activity cap, visible effective parents "
                                "for births, no projection of the old cutoff row, visible Course messages and parents. "
                                "A legacy notice collision check selects no content", 5),
    "aim_next/team.py": ("Public, readable publications supply topic and card detail IDs. Hidden deliveries suppress "
                         "turn details. Holds and waits revisit eligible sources. Dossier titles use VISIBLE. Checks "
                         "revisit the reader's Asks or check records. The global maximum sequence is a cursor only.", 18),
    "aim_next/media.py": ("reattachment needs a readable, visible and unheld carrier in the destination outcome", 1),
    "aim_next/file_tags.py": ("Carrier indexing and tag refresh are internal. Tagging and file pages check topic "
                              "access and visible carriers. Change notices reach public readers or the whisper pair.", 10),
    "aim_next/dossier_tags.py": ("tag views admit the person and topic and use only the reader's visible dossier roots; "
                               "a Conversation checks reopening only within the root's visible membership; "
                               "writer-only source checks settle stored tag assignments and counts", 5),
    "aim_next/search.py": ("READABLE and VISIBLE gate matches and knowledge references. Tagged results use visible "
                           "members and admitted roots, resources and file carriers from search_tags before fetching "
                           "excerpts.", 6),
    "aim_next/knowledge.py": ("Both the source and the dossier in a use must be READABLE and VISIBLE. Dispute notices "
                              "recheck reach. Research records a cover for its own newly posted message.", 4),
    "aim_next/data_subjects.py": ("Subject access and visible file carriers precede discussion reads. VISIBLE gates "
                                  "seeds, joins, ancestry, members and counts. Unread uses the reader's deliveries and "
                                  "checks parent authorship. Ranking, revision and excerpt reads revisit admitted "
                                  "replies and parents. Receipts strip protected quotes.", 23),
    "aim_next/knowledge_pages.py": ("After _knowledge_source admits the message, file details require FILE_AVAILABLE. "
                                    "Wiki documents use the admitted source or a visible file carrier to resolve the "
                                    "topic.", 2),
    "aim_next/search_index.py": ("the derived internal index uses current message facts inside the write transaction; only the search view may return its words", 6),
    "aim_next/changes.py": ("bounded topic-id lookup only for message ids from this reader's private mark/source-cover changes; returns no words, and projected topic rows additionally require a named authorized workspace and current topic access. New delivery hints require recipient, VISIBLE and current topic access. No message id or text returned", 2),
    "aim_next/current_rule.py": ("source metadata after _message_access, selecting private_to and outcome only to refuse private or cross-outcome policy sources; current public words are read through the existing source guard afterward", 1),
    "aim_next/cover_refresh.py": ("first-cover recipient lookup follows _acted_message and current-root admission, then walks only requester-visible MEMBERS and reads the last agent reply's author; candidate enabled/access/root checks remain; the existing completion lookup follows the guarded changed-write path and reads only immutable message metadata", 2),
    "aim_next/drafts.py": ("The prior reply and unsent checks match the exact send operation of an actor-owned "
                           "submission. No other writer's drafts are exposed.", 3),
    "aim_next/removal.py": ("Horizons and exposure tracking stay internal. _editable checks the author's message. "
                            "Unsend checks replies and quoting messages under whispers.VISIBLE for the author. "
                            "Receipts follow the owned answer. Wait recovery uses addressed Asks and summary "
                            "repair uses surviving public posts.", 17),
    "aim_next/withdrawal.py": ("one ask's id/topic/sequence/author/intent/addressees/private status only, after _editable "
                                "uses canonical _message_access (visible plus topic/delivered reach), checks its author "
                                "and open outcome; private messages are then refused as NOT_A_QUESTION, no words read "
                                "and no hidden identity returned; wait and change recipients derive from this guarded row", 1),
    "aim_next/dossier_defaults.py": ("Topic boundaries cover current and moved topic members. The reader-wide setting "
                                     "uses the global maximum sequence. All three maxima and history stay in Core. "
                                     "No message IDs, words or sequence numbers leave these reads.", 3),
    "aim_next/dossier_feed.py": ("Feed candidates, ancestry and waits are scoped to visible messages or admitted roots. "
                                 "The aside lookup groups admitted roots by topic and tests the recent visible window "
                                 "before the full visible member walk. Health admits public rows and the reader's own "
                                 "whispers, then uses the same visible sequences for root and archive walks. "
                                 "The last sent reply comes only from the reader's own visible dossier members.", 17),
    "aim_next/dossier_order.py": ("position reads use a canonical root already checked by visible(); publication touches only its message readers, and its numeric topic ceiling returns no message identity or words; the explicit migration enumerates readers internally, groups messages under VISIBLE and resolves only visible roots; return detection uses MEMBERS under VISIBLE; frozen48 migration alone additionally reads each reached message parent/topic, admits each parent only in that topic and under its original whisper rule, and reads only the visible canonical root sequence, never words", 14),
    "aim_next/source_item_covers.py": ("Topic and owner metadata follow admitted roots. VISIBLE gates source, subject, "
                                       "release and sequence rows. StackRoots checks ancestry. Refresh queries route "
                                       "opaque keys by _message_readers, addressed delivery and destination "
                                       "membership.", 13),
    "aim_next/hosted_control.py": ("waiting and pending work filtered by VISIBLE and topic/addressed access before LIMIT, then _message_access checks the link again", 2),
    "aim_next/answer_delivery.py": ("receipt insertion guard binds an agent's public question and recipient; admission reads only the actor's "
                                     "pending deliveries in this topic, then checks exact asked-recipient membership and private_to before "
                                     "returning an actual reply identity; current dossier roots use StackRoots under visibility", 3),
    "aim_next/answer_recovery.py": ("only the indexed answer's sequence, after source and answer both pass _message_access; "
                                    "the answer must be the reader's own and neither source nor answer may be withheld", 1),
    "aim_next/delivery.py": ("Backfills, invalidation and acknowledgements maintain delivery state. Reader-specific "
                             "ancestry checks visibility. Unread, oldest, addressed and item reads use that "
                             "recipient's groups, deliveries or marks. Retirement copies require public messages.", 19),
    "aim_next/conversation.py": ("Backfills, delivery and initial cover writes stay internal. Reply targets pass "
                                 "visible(). Sources, refresh IDs, history and landing roots pass _message_access. "
                                 "Topic and image pages use VISIBLE. Preview and exchange reads use IDs from visible "
                                 "member walks. Hidden parent details are stripped.", 34),
    "aim_next/root_posts.py": ("candidate roots in the destination topic under VISIBLE before LIMIT; effective parent existence "
                               "in that same topic checked for visibility (public, author or private recipient) before suppressing a root; "
                               "only readable current root ids, sequences and bounded names are returned, no bodies or hidden counts", 2),
    "aim_next/health_watchers.py": ("public post watches and public answer links checked for reader access, "
                                    "refresh and edit watch metadata, and public reply identity after linked answer "
                                    "removal, with no private message words returned", 17),
    "aim_next/operation_records.py": ("Internal operation matching, Run parent and addressee checks, and spent status "
                                      "for public confirmation Asks. No message body is projected.", 4),
    "aim_next/message_edit.py": ("Horizons, exposure of handed revisions and quotes, and edits affecting other "
                                 "recipients are checked internally. _editable or _message_access gates revisions, "
                                 "attachments and edit metadata. Prior-post hints are public. Ask additions exclude "
                                 "whispers. Corrections follow original recipients.", 18),
    "aim_next/standing_conversation.py": ("a conversation's items and asks, which a whisper never is, the about links of a page already read through VISIBLE, a pipeline item's message sources, which _source_rows read through _message_access, the message a person's whisper replies to, to see that it goes to that message's author, and an answer take's reply, shown through visible(); removal follows only the checked owned reply's exact parent id to recompute its indexed surviving takes; that internal update returns no message words or hidden identity", 11),
    "aim_next/marks.py": ("Marks belong to the reader. Writes and state checks use visible(). Duplicate delivery "
                          "checks pair that reader's marks with their own deliveries.", 5),
    "aim_next/reactions.py": ("Migration checks stay internal. _message_access gates reaction targets and callers "
                              "supply visible batch IDs. Waits and acknowledgements revisit public Asks. Answer checks "
                              "count only the addressee's public replies or whispers to the asker, returning no "
                              "private IDs. Legacy answers and suggestions are public.", 12),
    "aim_next/scheduled_asks.py": ("For you and covers supply the reader's open waits. Only public Asks pass the join. "
                                   "Withheld IDs are skipped before decoding receipts. Actions match the root, pending Ask "
                                   "and setter. Wikis must be current, readable and in the same topic.", 1),
    "aim_next/snoozes.py": ("reader timer IDs for topic cleanup, public Ask metadata checked against readable waits at wake, "
                            "and Snoozed previews under READABLE, VISIBLE and ACTIVE", 3),
    "aim_next/blocking.py": ("Only Asks can hold work. The write rejects any other intent and timer checks revisit "
                             "only Asks addressed to the reader.", 4),
    "aim_next/store.py": ("the latest message on the record from topic_summaries; the exposure boundary additionally reads ids/revisions only for bounded content identities actually returned by admitted projections, after unsent refusal and excluding held ids; no new words or identities are projected by this read", 2),
    "aim_next/topic_preview.py": ("only the returned topics' public summary messages, additionally private_to IS NULL and removal.VISIBLE; current words use the edit/hold helper and final opening words mark their exact revision", 1),
    "aim_next/topic_reading.py": ("Ancestry checks visibility or tests structure and reader authorship only. Page "
                                  "flags use the reader's deliveries and own replies. Prepared sends match the "
                                  "author's operation for the reader's submissions.", 8),
    "aim_next/topic_state.py": ("Activity follows the public topic summary. Wait maintenance uses recorded Ask IDs. "
                                "READABLE and VISIBLE gate addressed Asks. Previews suppress private words and waiting "
                                "destinations check reader visibility.", 9),
    "aim_next/ask_cover.py": ("Linked Asks and their roots are public. Undo and reopen require the reader's public "
                              "reply. Link revisions and attention use those recorded roots and Ask sequences.", 8),
    "aim_next/checks.py": ("held asks and the owner's ask about the target, which a whisper never is; a problem's message, refused "
                           "when it is an agent's whisper, and shown through _message_access; the loop's account on the record only", 7),
    "aim_next/outcome_asks.py": ("Target, stage and release wait checks follow recorded Asks and their addressees. "
                                 "Whispers cannot be Asks.", 6),
    "aim_next/outcome_kind.py": ("the conversation's asks, cleared when the outcome is reached", 1),
    "aim_next/sources.py": ("the latest message on the record from topic_summaries", 1),
    "aim_next/wake_health.py": ("on the record, or the reader's own whispers (whispers.READ_BY)", 1),
    "aim_next/health.py": ("Schema checks and action-time backfill stay internal. Wait and parent recovery use public "
                           "writing. Reports use _acted_message and check delivery reach with READ_BY or the agent's "
                           "own deliveries.", 7),
    "aim_next/stacks.py": ("a message acted on, and a join's message, checked by visible() before anything is recorded; a reply's parent "
                           "id, read only to refuse a join that would loop, never shown; the message a person's reply or thumbs-up "
                           "folds for them, checked by visible() before the fold is recorded; the acts and stars views, under the whisper rule; "
                           "a dossier's root, walked up from a message the reader sees through parents each checked by visible(); its "
                           "members, its newest message and the topic's newest message and act, each under VISIBLE, so a whisper "
                           "someone is outside never moves a position or a sequence they read; whether a message of the reader's own still waits for a "
                           "reply (item 475): replies to it under VISIBLE, the newest message on the record by anyone else from the "
                           "topic's summary, and messages naming the reader on the record only (private_to IS NULL); a dossier's namer (item 479), from "
                           "its root's outcome and the replies among its members on the record only, walked as no one, so a "
                           "whisper never makes its author a namer; and the members a fold through folds, under the same VISIBLE, "
                           "so it never folds a whisper the reader is outside; the reader's own starred messages of a topic, under "
                           "VISIBLE, which keep a dossier above More for them (item 635); and the root of the dossier their star brings "
                           "back, found by the same walk, read only to record their Bring back, never shown; the reader's own places (item 550) under VISIBLE; and the source dossier first message; the scoped stars canonical-root SELECT reads the first message and attachment names only after StackRoots.root walks ancestry checked by visible(), within the readable topic; the outcome owner of a cleared cover with pending refresh, by the exact already-visible message id passed to current_acts (no message content or wider scan); source-topic clock lookup reads only the already admitted root topic ID; the bounded newest-visible candidate probe is under VISIBLE and certifies both maxima through visible ancestry or keeps the exact MEMBERS aggregate. "
                           "Named position IDs, paged acts and both recent and fallback clock queries apply VISIBLE. "
                           "Batched parent chains check VISIBLE_STACK_PARENT, and only admitted roots supply sequence numbers", 59),
    "aim_next/message_design.py": ("the opening's reply link, after _editable checks visibility, "
                                     "authorship and an open outcome; private messages are refused before writing", 1),
    "aim_next/message_links.py": ("publication and backfill derive rows internally. The link page and same-URL lookup "
                                    "both admit only VISIBLE messages within the readable topic.", 4),
    "aim_next/reply_passages.py": ("immutable reply-basis receipt lookup by message author/operation; source and topic reads "
                                 "have already checked the message's visibility, and for_reader additionally checks "
                                 "the parent through _message_access and withholds its basis during an edit hold; "
                                 "keep_on_edit runs only after ownership/access checks", 1),
    "aim_next/whispers.py": ("the rule itself, and the message a topic names, read to apply visible()", 6),
    "aim_next/covers.py": ("a cover's payload message, read under VISIBLE as its writer reads it, then refused as a whisper unless the "
                           "dossier is a whisper between the same two people; the owner's reply a payload names as done_by, read under "
                           "VISIBLE as its writer reads it, refused as DONE_BY_OWNER otherwise, so no refusal names a whisper; and a "
                           "cover's root, read under VISIBLE as the owner reads it before the owner's 👍 settles Done (item 624). "
                           "Wait, receipt and pending payload lookups resolve scoped message identities. Weekly review restricts "
                           "the reader's Feed sample to active public roots before projecting cover metadata. Rail and For You "
                           "payloads admit only active public roots in owned topics. Overflow intersects owned openings "
                           "and joins with authored cover keys before checking the current act.", 22),
    "aim_next/cover_values.py": ("An owner's own reply can mark Done. VISIBLE gates its ID and sequence, wait sources "
                                 "and go-ahead links. Chart Asks must also be public and readable. Pictures and "
                                 "payload images require visible, readable carriers.", 7),
    "aim_next/workspace_waits.py": ("reader-addressed Asks under READABLE, VISIBLE and ACTIVE, then their roots "
                                    "through StackRoots with visible parents only. Cover sources use VISIBLE and ACTIVE. "
                                    "The reply probe checks only the reader's own active reply, without returning its words. "
                                    "The conversation boundary uses only the sequence of the reader's waiting Ask.", 5),
    "aim_next/work.py": ("summaries on the record, and turn_handed on the record only", 6),
    "aim_next/pipeline_events.py": ("VISIBLE gates event messages and contributions from delivery-linked turns. First "
                                    "replies use StackRoots and public MEMBERS in the topic.", 3),
    "aim_next/pipeline.py": ("Gates, waits and item questions follow public Asks. Numbered sources, gathering and "
                             "decision citations pass _message_access. Imports and moves reject agent whispers. The "
                             "proposal parent is public. The hold check uses the parent ID internally.", 12),
    "aim_next/action_confirmations.py": ("Only a readable, active, public Ask can project a confirmation wait.", 1),
    "aim_next/action_notices.py": ("Notice and read-through queries require readable public replies to action runs. "
                                   "Other reads maintain the setter's watch keys or check their prior read receipt.", 10),
    "aim_next/agent_prompts.py": ("_message_access admits the authorizing message before reading its metadata. "
                                  "private_source_refused rejects an agent's whisper.", 1),
    "aim_next/archive_projection.py": ("Reader-owned acts and VISIBLE select roots before excerpts. Unread uses "
                                       "visible MEMBERS and the reader's deliveries or marks.", 3),
    "aim_next/audit_handoff.py": ("Review messages and parents are public. The system's own Ask lookup and review "
                                  "departure sequence are internal bookkeeping.", 4),
    "aim_next/choice_context.py": ("Only an active public message under READABLE and VISIBLE supplies context.", 1),
    "aim_next/coming_up.py": ("Confirmation Asks, action roots and snoozed messages must be public and active. The "
                              "parent check uses VISIBLE_STACK_PARENT.", 4),
    "aim_next/day_cover_history.py": ("Quote references pin historical cover revisions for retention. No reply, draft "
                                      "or submission content is returned.", 1),
    "aim_next/design_approval.py": ("Only on-record writing by a reviewer can supply the Design verdict.", 1),
    "aim_next/dossier_batch.py": ("Stars, hide and trash walk visible dossier_members. Clearing New uses the reader's "
                                  "marks and pending deliveries for those members.", 4),
    "aim_next/dossier_exchanges.py": ("Labels attach to a published message. Grouping and answers use the reader's "
                                      "MEMBERS, waits use public Asks, and continuation titles revisit public, "
                                      "readable destinations.", 7),
    "aim_next/dossier_selection.py": ("_acted_message admits each root before dossier_members selects visible members "
                                      "for the reader's selection state.", 1),
    "aim_next/dossier_wakes.py": ("Only public MEMBERS contribute authors, named recipients and revision deliveries to "
                                  "the audience.", 3),
    "aim_next/edit_placement.py": ("The edit timeline joins only members admitted by the reader's MEMBERS walk.", 1),
    "aim_next/for_you_checks.py": ("The reader's check identifies the original asker. Only that author's active public "
                                   "reply supplies the confirmation time and sequence.", 2),
    "aim_next/for_you_releases.py": ("Candidate authors and roots are internal. Notice and filed sources must be "
                                     "readable, VISIBLE, active and unheld, with ancestry checked by the reader's "
                                     "StackRoots.", 5),
    "aim_next/media_removal.py": ("Internal attachment removal checks ownership of all affected outcomes. No message "
                                  "words are projected.", 1),
    "aim_next/mention_reach.py": ("Only the writer's submitted public message supplies recipients, after "
                                  "_message_access.", 1),
    "aim_next/move_approvals.py": ("Citations pass _message_access and public authorship checks. Proposal Asks and "
                                   "their approvals must be on the record.", 4),
    "aim_next/no_response.py": ("Eligible Asks and closing replies must be public. Removal recovery revisits the "
                                "reader's own closing receipt.", 3),
    "aim_next/ordinary_landing.py": ("Reviewer messages are public. The generated offer lookup uses its own operation "
                                     "key. Advancement refuses private messages.", 3),
    "aim_next/outside_agents.py": ("_message_in_topic requires the invited topic and VISIBLE for the authenticated "
                                   "agent, so the scope refusal is the same for hidden and missing messages.", 1),
    "aim_next/owner_signal.py": ("Wait timing follows an existing Ask. Notices require public, readable messages in "
                                 "active topics for this recipient.", 2),
    "aim_next/piece_clock.py": ("Clock and handoff sources must be public. Source access precedes the author lookup "
                                "for an accepted message.", 3),
    "aim_next/preview_answers.py": ("Public Asks come from visible members of a VISIBLE payload or an already checked "
                                    "timer source. Only the owner's replies on record or to the writer count, with "
                                    "private reply details gated for the reader.", 3),
    "aim_next/questions.py": ("Callers admit the message before question state and receipt checks. Only public Asks "
                              "have question state. Closing updates the linked cover root. Supersession walks visible "
                              "members for earlier public Asks.", 6),
    "aim_next/rail_counts.py": ("The pending reply comes from this reader's active delivery groups. A whisper is "
                                "delivered only to its named recipient. The parent join requires "
                                "parent.author_id=:actor. StackRoots checks visible ancestry before counting or "
                                "linking.", 2),
    "aim_next/research_wikis.py": ("Digests and Find out links use public messages. Existing links pass "
                                   "_message_access before return. SOURCE_VISIBLE checks message reach and holds, and "
                                   "file sources need a visible carrier.", 5),
    "aim_next/retirement_handoff.py": ("Re-asking requires an active public Ask in the retirement handoff.", 1),
    "aim_next/retirement_undo.py": ("Snapshot and wait restoration follow recorded Asks. Reopening deliveries rechecks "
                                    "access for each recipient, copy eligibility and message activity.", 4),
    "aim_next/retirements.py": ("Count and hand over public deliveries only. Signal and conversation wait cleanup "
                                "follows the retiring actor's existing waits.", 4),
    "aim_next/search_tags.py": ("Only the reader's applied tags and placements in readable scopes count. Message and "
                                "archive candidates require VISIBLE. File results require FILE_CARRIER_VISIBLE.", 5),
    "aim_next/snoozed_dossiers.py": ("Timer and wake lookups require VISIBLE. The aside write uses the root resolved "
                                     "by the reader's StackRoots for the snoozed message.", 3),
    "aim_next/stale_asks.py": ("Checks and closures follow recorded public Asks and the reader's own check. "
                               "Confirmation excerpts use an unheld public reply by the asker. Keeping an Ask requires "
                               "_message_access.", 6),
    "aim_next/team_activity.py": ("Acknowledgement activity counts public, readable messages for the team member's own "
                                  "deliveries.", 1),
    "aim_next/team_calendar.py": ("Timed and legacy post counts require public messages in readable topics. The "
                                  "maximum sequence bounds the legacy scan.", 3),
    "aim_next/team_outputs.py": ("File hints gather operation IDs internally. Output rows require public, readable "
                                 "publications. Payloads use those posts and public roots. Calendar files, payload "
                                 "counts and release destinations exclude whispers.", 8),
    "aim_next/topic_folders.py": ("After source access, inheritance looks up only the source topic's home folder in "
                                  "the same outcome.", 1),
    "aim_next/topic_pins.py": ("Targets and kept IDs require VISIBLE. Attachments use visible carriers. Picture "
                               "updates revisit admitted targets. Reply and unread counts walk the reader's visible "
                               "dossier_members.", 5),
    "aim_next/unfollow.py": ("Coverage checks refer to recorded Asks. Waiting topics belong to the reader and "
                             "_iter_waiting_asks rechecks visible questions.", 3),
    "aim_next/wiki_cadence.py": ("An internal existence check for the health actor's own notification operation "
                                 "prevents a duplicate Tell.", 1),
    "aim_next/wiki_done.py": ("The linked opening must match the scheduled Wiki receipt. _question_value accepts only "
                              "public Asks.", 1),
    "aim_next/wiki_dossiers.py": ("Origin sources must be public and readable. Ancestry follows visible parents to "
                                  "public roots. Done offers use the reader's own operation and its recorded notice in "
                                  "that topic.", 7),
    "aim_next/wiki_notes.py": ("Notice creation checks its own generated ID. Mention requests and replies require "
                               "VISIBLE, active, unheld messages.", 3),
    "aim_next/wiki_photos.py": ("Attached images use SOURCE_VISIBLE for message sources and a readable, visible "
                                "carrier for file sources.", 1),
    "aim_next/wiki_pictures.py": ("The specified author, message and topic must match an active public carrier for the "
                                  "available inline picture.", 1),
    "aim_next/wiki_proposals.py": ("Page requests and owner instructions must be public. Dossier labels use public "
                                   "openings admitted by _acted_message.", 3),
    "aim_next/wiki_records.py": ("Keeper requests require an enabled person's public writing. The receipt time comes "
                                 "from the newly published keeper Tell.", 2),
}


class PathAuditCase(unittest.TestCase):
    def test_every_view_is_classified_for_whispers(self):
        self.assertEqual(sorted(validation.VIEWS), sorted(VIEW_PATHS), "a view was added or removed: classify how it keeps a whisper private")

    def test_every_read_of_messages_is_one_this_file_classifies(self):
        found = {}
        for path in sorted((ROOT / "aim_next").glob("*.py")):
            if path.name == "migrations.py":
                continue
            count = len(re.findall(r"\b(?:FROM|JOIN) messages\b", path.read_text()))
            if count:
                found["aim_next/" + path.name] = count
        self.assertEqual(found, {name: count for name, (_, count) in MESSAGE_READS.items()},
                         "a read of the messages table was added or moved: apply whispers.VISIBLE or visible(), then classify it here")


if __name__ == "__main__":
    unittest.main()
