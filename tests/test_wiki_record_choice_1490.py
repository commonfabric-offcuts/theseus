from __future__ import annotations

import json
from unittest.mock import patch

from aim_next.contract import Refusal
from reader_fixture import ReaderCase
import test_wiki_keeper_cli_1086 as keeper


class RecordChoiceCase(ReaderCase):
    def setUp(self):
        super().setUp()
        self.topic = {"topic_id": "t1"}
        self.wiki = self.committed(self.command("wiki.create", {
            "name": "Field notes", "keeper_id": "agent-a", "purpose": "keeps",
            "keeps": "Rail services", "approve_first": True,
        }, self.topic))["wiki_id"]
        self.words = "The station opens on Friday."
        self.owner = self.post(self.words, actor="owner")
        self.findings = self.post("The station may open on Friday.")
        self.placement = {"new_page": {"name": "Station", "kind": "Place"}, "field": "Hours", "section": "Travel"}

    def post(self, body, actor="agent-a"):
        return self.committed(self.command("message.post", {"body": body}, self.topic, actor=actor))["message_id"]

    def update(self, **args):
        version = self.store.view("owner", "topic", self.topic)["topic"]["version"]
        self.committed(self.command("wiki.update", args, {"wiki_id": self.wiki}, {"topic_revision": version}))

    def offer(self, source=None, actor="agent-a", op=None, **updates):
        args = {"subject": "Station", "words": self.words, "why": "Opening hours",
                "source": {"kind": "message", "ref": source or self.findings}, "placement": self.placement, **updates}
        return self.committed(self.command("knowledge.propose", args, dict(self.topic, wiki_id=self.wiki),
                                           actor=actor, op=op))

    def ask(self, fact, *, options=("Record", "Leave proposed"), wiki=True, person="owner"):
        subjects = [{"kind": "fact", "ref": fact}] if fact else []
        if fact and wiki:
            subjects.append({"kind": "wiki", "ref": self.wiki})
        question = {"actor_id": person, "text": "Record the opening date?", "options": list(options),
                    "default": options[0], "reason": None}
        return self.committed(self.command("message.post", {
            "body": question["text"], "intent": "ask", "addressees": [person], "subjects": subjects,
            "ask_wait": {"root_id": None, "cover_revision": 0, "questions": [question]},
        }, self.topic, actor="agent-a"))["message_id"]

    def choose(self, ask, ordinal=0, actor="owner", op=None):
        return self.command("message.choose", {"ordinal": ordinal}, {"message_id": ask},
                            {"message_revision": 1}, actor=actor, op=op)

    def undo(self, op, actor="owner"):
        return self.command("knowledge.record_undo", {}, {"wiki_id": self.wiki, "operation_id": op}, actor=actor)

    def proposed(self):
        result = self.store.view("owner", "knowledge_proposed", {"wiki_id": self.wiki})
        return [row["fact_id"] for group in result["groups"] for row in group["facts"]]

    def check_page(self, fact):
        self.assertNotIn(fact, self.proposed())
        self.assertEqual(self.sql("SELECT f.words,p.name FROM knowledge_facts f JOIN knowledge_pages p ON f.about=p.id "
                                  "JOIN knowledge_wiki_pages m ON m.page_id=p.id WHERE f.id=? AND f.state='current' "
                                  "AND p.state='current' AND m.wiki_id=?", (fact, self.wiki)), [(self.words, "Station")])

    def check_unanswered(self, ask):
        self.assertEqual(self.sql("SELECT active FROM ask_cover_links WHERE ask_id=?", (ask,)), [(1,)])
        self.assertFalse(self.sql("SELECT id FROM messages WHERE reply_to=?", (ask,)))

    def test_owner_statement_records_once_while_inference_waits(self):
        offered = self.offer(self.owner, op="statement")
        self.assertEqual(self.offer(self.owner, op="statement"), offered)
        self.assertEqual((offered["state"], offered["fact_revision"]), ("current", 1))
        self.assertEqual(self.sql("SELECT act,target_revision FROM knowledge_history WHERE target_id=?",
                                  (offered["fact_id"],)), [("added", 1)])
        self.check_page(offered["fact_id"])
        speculative = self.offer(self.owner, words="The station opens on Saturday.")
        self.assertEqual(self.proposed(), [speculative["fact_id"]])
        self.assertEqual(self.offer(self.owner, placement=dict(self.placement, value="Saturday"))["state"], "proposed")

    def test_owner_statement_cannot_authorize_a_shorter_display_value(self):
        for words, value in [("The budget is $100.", "$10"), ("The flight is not confirmed.", "confirmed")]:
            with self.subTest(words=words):
                source = self.post(words, actor="owner")
                offered = self.offer(source, words=words, placement=dict(self.placement, value=value))
                self.assertEqual(offered["state"], "proposed")
                self.assertIn(offered["fact_id"], self.proposed())
        self.assertFalse(self.sql("SELECT id FROM knowledge_pages WHERE name='Station'"))

    def test_owner_statement_with_the_same_display_value_can_record(self):
        offered = self.offer(self.owner, placement=dict(self.placement, value=self.words))
        self.check_page(offered["fact_id"])

    def test_owner_statement_does_not_authorize_a_keeper_supplied_date(self):
        words = "Departure date is unknown."
        source = self.post(words, actor="owner")
        for date in (1798761600000, 0):
            with self.subTest(date=date):
                offered = self.offer(source, words=words, date_ms=date)
                self.assertEqual(offered["state"], "proposed")
                fact = offered["fact_id"]
                self.assertIn(fact, self.proposed())
                self.committed(self.choose(self.ask(fact)))
                self.assertEqual(self.sql("SELECT state,date_ms FROM knowledge_facts WHERE id=?", (fact,)),
                                 [("current", date)])

    def test_direct_keeper_can_still_record_a_value_and_date(self):
        self.update(approve_first=False)
        offered = self.offer(placement=dict(self.placement, value="Friday"), date_ms=1798761600000)
        self.check_page(offered["fact_id"])
        self.assertEqual(self.sql("SELECT value,date_ms FROM knowledge_facts WHERE id=?", (offered["fact_id"],)),
                         [("Friday", 1798761600000)])

    def test_direct_keeper_and_shared_page_policy(self):
        self.update(approve_first=False)
        first = self.offer()
        self.check_page(first["fact_id"])
        page = self.sql("SELECT about FROM knowledge_facts WHERE id=?", (first["fact_id"],))[0][0]
        place = {"page_id": page, "field": "Hours", "section": "Travel"}
        self.check_page(self.offer(placement=place)["fact_id"])
        other = self.committed(self.command("wiki.create", {
            "name": "Private", "purpose": "keeps", "keeper_id": "agent-a", "approve_first": True,
        }, self.topic))["wiki_id"]
        self.sql("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,0)", (other, page))
        self.assertEqual(self.offer(placement=place)["state"], "proposed")
        self.assertEqual(self.offer()["state"], "proposed")

    def test_only_the_assigned_keeper_can_auto_record(self):
        self.assertEqual(self.offer(self.owner, actor="agent-b")["state"], "proposed")
        self.update(approve_first=False)
        self.assertEqual(self.offer(self.owner, actor="agent-b")["state"], "proposed")

    def test_direct_placement_leaves_an_occupied_one_value_field_for_review(self):
        self.update(approve_first=False)
        page = self.committed(self.command("knowledge.wiki_page_create", {
            "name": "Station", "kind": "Place", "allow_duplicate": False, "instructions": "",
            "attachments": [], "photo_ref": None,
        }, {"wiki_id": self.wiki}))["page_id"]
        old = self.committed(self.command("knowledge.add", {
            "subject": "Station", "words": "Saturday", "sources": []}, self.topic))["fact_id"]
        self.committed(self.command("knowledge.place", {
            "page_id": page, "field": "Hours", "section": "Travel", "cardinality": "one",
        }, {"fact_id": old}, {"fact_revision": 1}))
        incoming = self.offer()["fact_id"]
        self.assertEqual(self.proposed(), [incoming])
        self.assertEqual(self.sql("SELECT state FROM knowledge_facts WHERE id=?", (old,)), [("current",)])

    def test_renamed_wiki_does_not_confirm_old_name(self):
        fact = self.offer()["fact_id"]
        ask = self.ask(fact, options=("Record in Field notes", "Leave proposed"))
        self.update(name="Other notes")
        self.rejected(self.choose(ask), "FACT_STATE")
        self.check_unanswered(ask)
        self.assertEqual(self.proposed(), [fact])

    def test_two_new_page_offers_resolve_one_page_and_clear_individually(self):
        first, second = (self.offer()["fact_id"] for _ in range(2))
        self.assertCountEqual(self.proposed(), [first, second])
        for fact in (first, second):
            self.committed(self.command("knowledge.record_proposed", {
                "facts": [{"fact_id": fact, "fact_revision": 1}]}, {"wiki_id": self.wiki}))
            self.check_page(fact)
            self.assertEqual(self.proposed(), [second] if fact == first else [])
        self.assertEqual(self.sql("SELECT count(*) FROM knowledge_wiki_pages WHERE wiki_id=?", (self.wiki,)), [(1,)])

    def test_publish_refusal_rolls_back_the_page_and_record(self):
        fact = self.offer()["fact_id"]
        ask = self.ask(fact)
        with patch.object(type(self.store), "_publish", side_effect=Refusal("FORBIDDEN", "Cannot publish")):
            self.rejected(self.choose(ask), "FORBIDDEN")
        self.check_unanswered(ask)
        self.assertEqual(self.proposed(), [fact])
        self.assertFalse(self.sql("SELECT page_id FROM knowledge_wiki_pages WHERE wiki_id=?", (self.wiki,)))

    def test_only_the_addressed_member_can_record_and_undo_their_own_choice(self):
        version = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": "other-reader", "present": True},
                                    {"workspace_id": "w1"}, {"workspace_revision": version}))
        self.participation("other-reader", True)
        fact = self.offer()["fact_id"]
        ask = self.ask(fact, person="other-reader")
        self.rejected(self.choose(ask), "NOT_ASKED")
        self.rejected(self.choose(ask, actor="agent-a"), "NOT_ASKED")
        self.assertEqual(self.proposed(), [fact])
        self.committed(self.choose(ask, actor="other-reader", op="by-member"))
        self.check_page(fact)
        self.rejected(self.undo("by-member"), "FORBIDDEN")
        self.committed(self.undo("by-member", actor="other-reader"))
        self.assertEqual(self.proposed(), [fact])

    def test_old_tagged_ask_without_a_revision_cannot_record_or_claim_success(self):
        fact = self.offer()["fact_id"]
        ask = self.ask(fact)
        self.sql("UPDATE ask_cover_links SET value=json_remove(value,'$.record_proposal') WHERE ask_id=?", (ask,))
        self.rejected(self.choose(ask), "FACT_STATE")
        self.check_unanswered(ask)
        self.assertEqual(self.proposed(), [fact])

    def test_untagged_record_is_an_ordinary_choice(self):
        fact = self.offer()["fact_id"]
        ask = self.ask(None)
        self.assertNotIn("wiki_record", self.committed(self.choose(ask)))
        self.assertEqual(self.proposed(), [fact])

    def test_owner_citation_does_not_record_quoted_or_held_words(self):
        quote = self.post("> " + self.words, "owner")
        self.assertEqual(self.offer(quote)["state"], "proposed")
        embedded = "A traveler guessed\n  > " + self.words
        self.assertEqual(self.offer(self.post(embedded, "owner"), words=embedded)["state"], "proposed")
        offered = self.offer(self.post(embedded, "owner"), words=embedded,
                             placement=dict(self.placement, value="Friday"))
        self.assertEqual(offered["state"], "proposed")
        self.committed(self.command("message.edit_open", {"holder": "h-owner"}, {"message_id": self.owner}))
        self.assertEqual(self.offer(self.owner)["state"], "proposed")

    def test_record_choice_retries_and_undo_repeats(self):
        for index, label in enumerate(("Record", "Recorded in Field notes", "Recorded")):
            fact = self.offer()["fact_id"]
            ask = self.ask(fact, options=("Leave proposed", label), wiki=not index)
            operation = "choose-%d" % index
            choice = self.committed(self.choose(ask, 1, op=operation))
            self.assertEqual(self.committed(self.choose(ask, 1, op=operation)), choice)
            self.assertEqual(choice["wiki_record"]["facts"][0]["fact_id"], fact)
            self.assertEqual(choice["wiki_record"]["page_name"], "Station")
            self.assertEqual(self.sql("SELECT body FROM messages WHERE reply_to=?", (ask,)), [(label,)])
            self.check_page(fact)
            undone = self.committed(self.undo(operation))
            reply = choice["choice"]["reply_id"]
            self.assertEqual(undone["reopened"]["message_id"], reply)
            self.assertEqual(self.sql("SELECT kind FROM message_removals WHERE message_id=?", (reply,)), [("retracted",)])
            self.assertIn(fact, self.proposed())
            self.assertEqual(self.sql("SELECT active FROM ask_cover_links WHERE ask_id=?", (ask,)), [(1,)])
            again = self.committed(self.choose(ask, 1))
            self.assertNotEqual(again["choice"]["reply_id"], reply)
            self.check_page(fact)
            self.rejected(self.undo(operation), "REVISION_CONFLICT")

    def test_undo_cannot_retract_an_edited_reply_or_partially_restore_the_offer(self):
        fact = self.offer()["fact_id"]
        ask = self.ask(fact)
        reply = self.committed(self.choose(ask, op="edit-original"))["choice"]["reply_id"]
        self.committed(self.command("message.edit", {"body": "I changed my mind."},
                                    {"message_id": reply}, {"message_revision": 1}))
        self.rejected(self.undo("edit-original"), "FACT_STATE")
        self.assertFalse(self.sql("SELECT 1 FROM message_removals WHERE message_id=?", (reply,)))
        self.check_page(fact)

    def test_undo_fails_if_another_answer_keeps_the_ask_closed(self):
        fact = self.offer()["fact_id"]
        ask = self.ask(fact)
        reply = self.committed(self.choose(ask, op="answered"))["choice"]["reply_id"]
        self.committed(self.command("message.post", {"body": "Also keep this.", "reply_to": ask}, self.topic))
        self.rejected(self.undo("answered"), "FACT_STATE")
        self.assertFalse(self.sql("SELECT 1 FROM message_removals WHERE message_id=?", (reply,)))
        self.check_page(fact)

    def test_stale_revision_even_after_undo_does_not_send_a_choice(self):
        fact = self.offer()["fact_id"]
        ask = self.ask(fact)
        self.committed(self.command("knowledge.record_proposed", {"facts": [{"fact_id": fact, "fact_revision": 1}]},
                                    {"wiki_id": self.wiki}, op="elsewhere"))
        self.rejected(self.choose(ask), "REVISION_CONFLICT")
        self.check_unanswered(ask)
        self.committed(self.undo("elsewhere"))
        self.rejected(self.choose(ask), "REVISION_CONFLICT")
        self.check_unanswered(ask)
        self.assertIn(fact, self.proposed())

    def test_dismissed_offer_stays_unanswered_and_another_option_is_safe(self):
        fact = self.offer()["fact_id"]
        ask = self.ask(fact)
        self.committed(self.command("knowledge.dismiss_proposed", {"reason": "Unconfirmed"},
                                    {"wiki_id": self.wiki, "fact_id": fact}, {"fact_revision": 1}))
        self.rejected(self.choose(ask), "REVISION_CONFLICT")
        self.check_unanswered(ask)
        self.assertNotIn("wiki_record", self.committed(self.choose(ask, 1)))

    def test_ordinary_choice_and_typed_answer_never_record(self):
        fact = self.offer()["fact_id"]
        ask = self.ask(fact, options=("Consider", "Leave proposed"))
        self.assertNotIn("wiki_record", self.committed(self.choose(ask, op="ordinary")))
        self.rejected(self.undo("ordinary"), "FORBIDDEN")
        ask = self.ask(fact)
        self.committed(self.command("message.post", {"body": "Record", "reply_to": ask}, self.topic))
        self.assertIn(fact, self.proposed())


class KeeperCLI(keeper.AgentVerbCase):
    wiki = keeper.WikiKeeperCLICase.wiki
    wiki_page = keeper.WikiKeeperCLICase.wiki_page
    propose = keeper.WikiKeeperCLICase.propose
    read = keeper.WikiKeeperCLICase.read

    def test_keeper_direct_result_is_current(self):
        wiki = self.wiki()
        source = self.committed(self.command("message.post", {
            "body": "Open at nine. Please add this to the wiki."}, {"topic_id": "t1"}))["message_id"]
        code, out, error = self.propose(wiki, "--new-page", "Transit", "--page-kind", "Place",
                                        "--field", "Time", "--section", "Hours", "--subject", "Opening",
                                        "--words", "Open at nine.", source=("--message", source))
        self.assertEqual(code, 0, error)
        result = self.committed(json.loads(out))
        self.assertEqual(result["state"], "current")
        page, = self.read("wiki", "contents", wiki)["items"]
        fact, = self.read("page", "show", page["id"])["items"]
        self.assertEqual((page["name"], fact["fact_id"], fact["words"]), ("Transit", result["fact_id"], "Open at nine."))
        self.assertEqual(fact["source"]["ref"], source)
        self.assertFalse(self.read("wiki", "proposed", wiki)["groups"])

    def test_tagged_cli_question_records_on_choice(self):
        wiki = self.committed(self.command("wiki.create", {
            "name": "Timetables", "purpose": "keeps", "keeper_id": "agent-a", "approve_first": True,
        }, {"topic_id": "t1"}))["wiki_id"]
        code, out, error = self.propose(wiki, "--new-page", "Transit", "--page-kind", "Place",
                                        "--field", "Time", "--section", "Hours",
                                        "--subject", "Opening", "--words", "Open at nine.")
        self.assertEqual(code, 0, error)
        fact = self.committed(json.loads(out))["fact_id"]
        self.assertTrue(self.read("wiki", "proposed", wiki)["groups"])
        code, out, error = self.run_cli("--json", "post", "t1", "--asks", "owner", "--option", "Record",
                                        "--option", "Leave proposed", "--default", "Record",
                                        "--subject", f"wiki:{wiki},fact:{fact}", "--divergence-reason",
                                        "Check the hours", "Record the hours?")
        self.assertEqual(code, 0, (out, error))
        ask = self.committed(json.loads(out.splitlines()[-1]))["message_id"]
        result = self.committed(self.command("message.choose", {"ordinal": 0}, {"message_id": ask},
                                             {"message_revision": 1}))
        self.assertEqual(result["wiki_record"]["facts"][0]["fact_id"], fact)
        page, = self.read("wiki", "contents", wiki)["items"]
        self.assertEqual(self.read("page", "show", page["id"])["items"][0]["fact_id"], fact)
        self.assertFalse(self.read("wiki", "proposed", wiki)["groups"])
