from __future__ import annotations

import sqlite3
from unittest.mock import patch

from aim_next.contract import LIMITS, Refusal
from aim_next.data_subjects import _FACT_THREAD_COUNTS
from aim_next.knowledge_pages import ANSWERED_QUESTIONS
from aim_next.research_wikis import (
    FRONTIER, FRONTIER_AFTER, HOME_PAGE, OPENING_QUESTION, OPEN_QUESTIONS, OPEN_QUESTIONS_AFTER, READING_FIELDS,
    RECORDED_BY_KEEPER, RESEARCH_PAGES,
)
from reader_fixture import ReaderCase
import test_media


class ResearchWikiCase(ReaderCase):
    begin = test_media.MediaCase.begin
    publish = test_media.MediaCase.publish
    ready = test_media.MediaCase.ready

    def setUp(self):
        super().setUp()
        self.wiki = self.make_wiki()
        self.committed(self.command("knowledge.research_agent", {"agent_id": "agent-b"}, {"workspace_id": "w1"}))

    def make_wiki(self, purpose="learns", *, keeper="agent-b"):
        return self.committed(self.command("wiki.create", {
            "name": "Research", "purpose": purpose, "keeper_id": keeper, "cadence": "weekly",
        }, {"topic_id": "t1"}))["wiki_id"]

    def questions(self, *words, wiki=None, actor="owner", op=None):
        return self.command("knowledge.wiki_questions", {"questions": list(words)}, {"wiki_id": wiki or self.wiki},
                            actor=actor, op=op)

    def home(self, actor="owner", **page):
        result = self.store.view(actor, "knowledge_research", {"wiki_id": self.wiki, **page})
        self.assertNotIn("error", result, result)
        return result

    def add_answer(self, topic="t1", sources=(), actor="owner"):
        return self.committed(self.command("knowledge.add", {
            "subject": "A field observation", "words": "A sourced result.", "sources": list(sources),
        }, {"topic_id": topic}, actor=actor))["fact_id"]

    def link(self, fact, target, rel="answers", *, actor="owner", revision=1, linked=True):
        return self.command("knowledge.link", {
            "rel": rel, "target_kind": "fact" if rel == "answers" else "dossier", "target_id": target, "linked": linked,
        }, {"fact_id": fact}, {"fact_revision": revision}, actor=actor)

    def research(self, workspace="w1"):
        return self.committed(self.command("knowledge.research", {"query": "What happened?"},
                                           {"workspace_id": workspace}))

    def propose(self, actor="agent-b", wiki=None):
        return self.command("knowledge.propose", {
            "kind": "question", "subject": "Does it recur?", "words": "Does it recur each spring?",
            "why": "Follow up the trend", "source": {"kind": "message", "ref": self.opening["id"]},
        }, {"wiki_id": wiki or self.wiki, "topic_id": "t1"}, actor=actor)

    def test_starting_questions_commit_together_and_reuse_home(self):
        self.rejected(self.questions("Does it recur?", wiki=self.make_wiki("keeps")), "WIKI_MODE")
        self.rejected(self.questions("Does it recur?", "  "), "INVALID_ARGUMENT")
        self.rejected(self.questions("Does it recur?", actor="outsider"), "FORBIDDEN")
        self.assertEqual(self.sql("SELECT id FROM knowledge_pages"), [])
        first = self.questions("What changed?", "When did it start?", op="start-questions")
        home = self.committed(first)["home_page_id"]
        self.assertEqual(first, self.questions("What changed?", "When did it start?", op="start-questions"))
        self.assertEqual(self.committed(self.questions("Why did it change?"))["home_page_id"], home)
        self.assertEqual(self.sql("SELECT p.name,p.kind,m.position FROM knowledge_pages p "
                                  "JOIN knowledge_wiki_pages m ON m.page_id=p.id"), [("Home", "home", 0)])
        self.assertEqual(self.sql("SELECT kind,state,about,section FROM knowledge_facts"),
                         [("question", "current", home, "Open questions")] * 3)
        self.assertEqual(self.sql("SELECT count(*) FROM knowledge_history WHERE act='added'"), [(3,)])

    def test_topic_wiki_cards_resolve_only_current_position_zero_homes_in_the_outcome(self):
        other = self.make_wiki()
        empty = self.make_wiki("keeps")
        home = self.committed(self.questions("Where?"))["home_page_id"]
        second = self.committed(self.questions("When?", wiki=other))["home_page_id"]

        def homes():
            page = self.store.view("agent-a", "knowledge_wikis", {"topic_id": "t1"})
            return {item["id"]: item["home_page_id"] for item in page["items"]}

        self.assertEqual(homes(), {self.wiki: home, other: second, empty: None})
        self.sql("UPDATE knowledge_pages SET state='retired' WHERE id=?", (home,))
        self.sql("UPDATE knowledge_wiki_pages SET position=1 WHERE page_id=?", (second,))
        self.assertEqual(homes(), {self.wiki: None, other: None, empty: None})
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Private"}))
        self.sql("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES ('t2','w2','Private','owner',1)")
        self.sql("UPDATE knowledge_pages SET state='current',workspace_id='w2',topic_id='t2' WHERE id=?", (home,))
        self.sql("UPDATE knowledge_wiki_pages SET position=0 WHERE page_id=?", (second,))
        self.sql("UPDATE knowledge_pages SET kind='place' WHERE id=?", (second,))
        self.assertEqual(homes(), {self.wiki: None, other: None, empty: None})

    def test_topic_wiki_home_lookups_stop_at_the_page_and_skip_marks_and_outcome_cards(self):
        self.make_wiki()
        self.committed(self.questions("Where?"))
        view = self.store.view
        with patch.object(self.store, "_research_home", wraps=self.store._research_home) as lookup:
            first = view("owner", "knowledge_wikis", {"topic_id": "t1", "limit": 1})
            self.assertIsNotNone(first["next_cursor"])
            self.assertEqual(lookup.call_count, 1)
            self.assertEqual(lookup.call_args[0][1]["id"], first["items"][0]["id"])
            marks = view("owner", "knowledge_wikis", {"topic_id": "t1", "unread_refs": [self.wiki]})
            self.assertIn("unread_counts", marks)
            outcome = view("owner", "outcome_knowledge_wikis", {"workspace_id": "w1"})
            self.assertEqual(len(outcome["items"]), 2)
            for item in outcome["items"]:
                self.assertNotIn("home_page_id", item)
            self.assertEqual(lookup.call_count, 1)

    def test_opening_question_keeps_its_first_saved_slot_through_rewording(self):
        self.assertIsNone(self.home()["opening_question"])
        with patch("aim_next.research_wikis._now_ms", return_value=1000):
            ids = [item["fact_id"] for item in self.committed(
                self.questions(*(f"Question {i}?" for i in range(6))))["facts"]]
        self.assertEqual(self.home()["opening_question"]["id"], ids[0])
        first = ids[0]
        for now, words in ((2000, "Where exactly?"), (3000, "Where by the pier?")):
            with patch("aim_next.knowledge._now_ms", return_value=now):
                first = self.committed(self.command("knowledge.supersede", {
                    "subject": words, "words": words, "sources": [],
                }, {"fact_id": first}, {"fact_revision": 1}))["fact_id"]
            self.assertEqual(self.home()["opening_question"]["id"], first)
        self.committed(self.command("knowledge.pin", {"pinned": True}, {"fact_id": ids[5]}, {"fact_revision": 1}))
        self.assertEqual(self.home()["opening_question"]["id"], ids[5])
        self.committed(self.command("knowledge.pin", {"pinned": False}, {"fact_id": ids[5]}, {"fact_revision": 2}))
        self.assertEqual(self.home()["opening_question"]["id"], first)

    def test_opening_answer_uses_its_record_time_and_keeps_readable_sources(self):
        started = self.committed(self.questions("When does the pier reopen?"))
        question = started["facts"][0]["fact_id"]
        with patch("aim_next.wiki_proposals._now_ms", return_value=2000):
            proposal = self.committed(self.command("knowledge.propose", {
                "kind": "fact", "subject": "Pier reopening", "words": "The pier reopens in spring.",
                "why": "The schedule is posted.", "source": {"kind": "message", "ref": self.opening["id"]},
                "placement": {"page_id": started["home_page_id"], "section": "About", "field": "Opening"},
                "answers": {"fact_id": question},
            }, {"wiki_id": self.wiki, "topic_id": "t1"}, actor="agent-b"))["fact_id"]
        self.assertIsNone(self.home()["opening_question"]["answer"])
        with patch("aim_next.wiki_proposals._now_ms", return_value=3000):
            self.committed(self.command("knowledge.record_proposed", {
                "facts": [{"fact_id": proposal, "fact_revision": 1}],
            }, {"wiki_id": self.wiki}))
        response = self.home()
        current = response["opening_question"]
        self.assertEqual(current["status"], "answered")
        self.assertEqual(current["answer"]["id"], proposal)
        self.assertEqual(current["answer"]["recorded_ms"], 3000)
        self.assertEqual(current["answer"]["sources"][0]["ref"], self.opening["id"])
        self.assertNotIn("recorded_ms", response["open_questions"][0]["answer"])

    def test_opening_answer_uses_the_link_time_for_its_question(self):
        with patch("aim_next.research_wikis._now_ms", return_value=1000):
            questions = self.committed(self.questions("When does it open?", "What changed?"))["facts"]
        opening, other = (question["fact_id"] for question in questions)
        with patch("aim_next.knowledge._now_ms", return_value=500):
            answer = self.add_answer()
        with patch("aim_next.knowledge._now_ms", return_value=9000):
            self.committed(self.link(answer, opening))
        with patch("aim_next.knowledge._now_ms", return_value=10000):
            self.committed(self.link(answer, other, revision=2))
        self.assertEqual(self.home()["opening_question"]["answer"]["recorded_ms"], 9000)

        with patch("aim_next.knowledge._now_ms", return_value=11000):
            revised = self.committed(self.command("knowledge.supersede", {
                "subject": "When does the pier open?", "words": "When does the pier open?", "sources": [],
            }, {"fact_id": opening}, {"fact_revision": 1}))["fact_id"]
        current = self.home()["opening_question"]
        self.assertEqual(current["id"], revised)
        self.assertEqual(current["answer"]["id"], answer)
        self.assertEqual(current["answer"]["recorded_ms"], 9000)

    def test_frontier_is_for_the_wiki_researcher_and_uses_record_dismiss(self):
        self.rejected(self.propose(actor="agent-a"), "FORBIDDEN")
        self.rejected(self.propose(wiki=self.make_wiki("keeps")), "WIKI_MODE")
        fact = self.committed(self.propose())["fact_id"]
        before = self.home()
        self.assertEqual(before["open_questions"], [])
        self.assertEqual([(f["id"], f["why"]) for f in before["frontier"]], [(fact, "Follow up the trend")])
        other = self.committed(self.propose())["fact_id"]
        self.committed(self.command("knowledge.record_proposed", {
            "facts": [{"fact_id": fact, "fact_revision": 1}],
        }, {"wiki_id": self.wiki}))
        self.committed(self.command("knowledge.dismiss_proposed", {"reason": "Already researched"},
                                    {"wiki_id": self.wiki, "fact_id": other}, {"fact_revision": 1}))
        after = self.home()
        self.assertEqual(after["frontier"], [])
        self.assertEqual([(q["id"], q["status"], q["revision"]) for q in after["open_questions"]],
                         [(fact, "open", 2)])

    def test_frontier_prefers_the_set_keeper_with_or_without_an_outcome_default(self):
        for default in ("agent-a", None):
            with self.subTest(default=default):
                self.committed(self.command("knowledge.research_agent", {"agent_id": default},
                                            {"workspace_id": "w1"}))
                self.assertEqual(self.home()["header"]["research_agent_id"], "agent-b")
                question = self.committed(self.propose())["fact_id"]
                self.rejected(self.propose(actor="agent-a"), "FORBIDDEN")
                self.assertIn(question, [row["id"] for row in self.home()["frontier"]])

    def test_keeperless_learns_wiki_uses_the_outcome_researcher_to_finish_a_run(self):
        self.wiki = self.make_wiki(keeper=None)
        target = {"wiki_id": self.wiki}
        self.assertEqual(self.home()["header"]["research_agent_id"], "agent-b")
        self.committed(self.propose())
        self.rejected(self.command("wiki.ran", target=target, actor="agent-a"), "FORBIDDEN")
        result = self.committed(self.command("wiki.ran", target=target, actor="agent-b"))
        self.assertEqual(self.home()["header"]["last_run_ms"], result["last_run_ms"])
        records = self.make_wiki("keeps", keeper="agent-a")
        self.rejected(self.command("wiki.ran", target={"wiki_id": records}, actor="agent-b"), "FORBIDDEN")
        self.committed(self.command("wiki.ran", target={"wiki_id": records}, actor="agent-a"))

    def find_out(self, question, *, actor="owner", workspace="w1", op=None):
        return self.command("knowledge.research", {"question_id": question}, {"workspace_id": workspace},
                            actor=actor, op=op)

    def test_research_question_links_one_dossier_and_reuses_it_with_a_new_operation(self):
        self.committed(self.command("knowledge.research_agent", {"agent_id": "agent-a"}, {"workspace_id": "w1"}))
        words = "What changed in the field notes? " * 12
        question = self.committed(self.questions(words))["facts"][0]["fact_id"]
        before = self.public_state()
        with patch.object(self.store, "_command_knowledge_link", side_effect=Refusal("FORBIDDEN", "Fixture refusal")):
            self.rejected(self.find_out(question), "FORBIDDEN")
        self.assertEqual(self.public_state(), before)
        self.assertEqual(self.home()["open_questions"][0]["status"], "open")
        self.assertEqual(self.home()["open_questions"][0]["revision"], 1)

        first = self.find_out(question, op="find-out")
        dossier = self.committed(first)
        after = self.public_state()
        self.assertEqual(self.find_out(question, op="find-out"), first)
        self.assertEqual(self.committed(self.find_out(question, actor="agent-a")), dossier)
        self.assertEqual(self.public_state(), after)
        row = self.home()["open_questions"][0]
        self.assertEqual(row["revision"], 2)
        self.assertEqual(row["find_out"], {"id": dossier["message_id"], "topic_id": dossier["topic"]["id"]})
        message = self.source({"kind": "message", "id": dossier["message_id"]}, actor="agent-b")
        self.assertTrue(message["body"].startswith(words.strip() + "\n\n"))
        self.assertIn(question, message["body"])
        self.assertEqual(self.sql("SELECT intent,addressees FROM messages WHERE id=?", (dossier["message_id"],)),
                         [('ask', '["agent-b"]')])

    def test_unsent_find_out_can_be_replaced_or_fall_back_to_an_older_link(self):
        first, second = [q["fact_id"] for q in self.committed(self.questions("Why?", "Where?"))["facts"]]
        older = self.committed(self.find_out(second))
        unsent = self.committed(self.find_out(first))
        self.committed(self.link(second, unsent["message_id"], "find_out", revision=2))
        self.committed(self.command("message.unsend", {}, {"message_id": unsent["message_id"]}))

        questions = {question["id"]: question for question in self.home()["open_questions"]}
        self.assertIsNone(questions[first]["find_out"])
        self.assertEqual(questions[first]["status"], "open")
        self.assertEqual(questions[second]["find_out"]["id"], older["message_id"])
        self.assertEqual(self.committed(self.find_out(second)), older)

        replacement = self.committed(self.find_out(first))
        self.assertNotEqual(replacement["message_id"], unsent["message_id"])
        self.assertEqual(self.committed(self.find_out(first)), replacement)
        questions = {question["id"]: question for question in self.home()["open_questions"]}
        self.assertEqual(questions[first]["find_out"]["id"], replacement["message_id"])

    def test_research_question_checks_reach_state_and_existing_link_before_creating(self):
        question = self.committed(self.questions("Where?"))["facts"][0]["fact_id"]
        proposed = self.committed(self.propose())["fact_id"]
        ordinary = self.add_answer()
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Adjacent outcome",
                                                         "team": ["agent-b"]}))
        self.committed(self.command("knowledge.research_agent", {"agent_id": "agent-b"}, {"workspace_id": "w2"}))
        hidden = self.research("w2")
        self.committed(self.link(question, hidden["message_id"], "find_out"))
        before = self.public_state()
        self.rejected(self.find_out(question, actor="outsider"), "FORBIDDEN")
        self.rejected(self.find_out(question, actor="agent-a"), "FORBIDDEN")
        self.rejected(self.find_out(question, workspace="w2"), "INVALID_ARGUMENT")
        self.rejected(self.find_out(proposed), "INVALID_ARGUMENT")
        self.rejected(self.find_out(ordinary), "INVALID_ARGUMENT")
        self.rejected(self.command("knowledge.research", {"query": "Where?", "question_id": question},
                                   {"workspace_id": "w1"}), "INVALID_ARGUMENT")
        self.assertEqual(self.public_state(), before)

    def test_digest_uses_the_current_keepers_latest_visible_wiki_ask(self):
        self.committed(self.command("knowledge.research_agent", {"agent_id": "agent-a"}, {"workspace_id": "w1"}))
        other = self.make_wiki()

        def post(author="agent-b", *, wiki=self.wiki, intent="ask", whisper=False):
            body = "The review is complete." if intent == "tell" else "Anything to correct?"
            args = {"body": body, "intent": intent, "addressees": ["owner"], "go_ahead": False}
            if wiki:
                args["subjects"] = [{"kind": "wiki", "ref": wiki}]
            if whisper:
                origin = self.committed(self.command("message.post", {
                    "body": "A private note", "addressees": [author], "whisper": True,
                }, {"topic_id": "t1"}))["message_id"]
                args.pop("intent")
                args.pop("go_ahead")
                args.update(whisper=True, reply_to=origin, reply_without_quote="Answering the private note")
            elif intent == "ask":
                args["ask_wait"] = {"root_id": None, "cover_revision": 0, "questions": [{
                    "actor_id": "owner", "text": args["body"], "options": ["Looks good", "Review contested"],
                    "default": "Looks good", "reason": None,
                }]}
            return self.committed(self.command("message.post", args, {"topic_id": "t1"}, actor=author))["message_id"]

        self.assertIsNone(self.home()["header"]["digest"])
        older = post()
        latest = post()
        post(wiki=other)
        post(author="agent-a")
        post(intent="tell")
        post(wiki=None)
        post(whisper=True)
        self.assertEqual(self.home()["header"]["digest"], {"id": latest, "topic_id": "t1"})
        self.assertEqual(self.home("agent-a")["header"]["digest"]["id"], latest)
        self.sql("INSERT INTO message_removals VALUES (?,'retracted','agent-b',1,'fixture-removal')", (latest,))
        self.assertEqual(self.home()["header"]["digest"]["id"], older)
        self.rejected(self.store.view("outsider", "knowledge_research", {"wiki_id": self.wiki}), "FORBIDDEN")

    def test_selected_researcher_owns_frontier_and_home(self):
        self.wiki = self.make_wiki(keeper="agent-a")
        self.rejected(self.propose(actor="agent-b"), "FORBIDDEN")
        self.rejected(self.propose(actor="outsider"), "FORBIDDEN")
        fact = self.committed(self.propose(actor="agent-a"))["fact_id"]
        home = self.home()
        self.assertEqual(home["header"]["research_agent_id"], "agent-a")
        self.assertEqual([row["id"] for row in home["frontier"]], [fact])
        self.sql("DELETE FROM workspace_members WHERE workspace_id='w1' AND actor_id='agent-a'")
        self.assertIsNone(self.home()["header"]["research_agent_id"])
        self.rejected(self.propose(actor="agent-a"), "FORBIDDEN")
        self.rejected(self.propose(actor="agent-b"), "FORBIDDEN")
        self.sql("INSERT INTO workspace_members(workspace_id,actor_id) VALUES ('w1','agent-a')")
        self.committed(self.command("knowledge.research_agent", {"agent_id": None}, {"workspace_id": "w1"}))
        self.assertEqual(self.home()["header"]["research_agent_id"], "agent-a")
        self.committed(self.propose(actor="agent-a"))

    def test_keeperless_research_uses_the_configured_agent_while_available(self):
        self.wiki = self.make_wiki(keeper=None)
        self.assertIsNone(self.home()["header"]["keeper_id"])
        self.assertEqual(self.home()["header"]["research_agent_id"], "agent-b")
        self.rejected(self.propose(actor="agent-a"), "FORBIDDEN")
        self.committed(self.propose())
        self.committed(self.command("wiki.ran", target={"wiki_id": self.wiki}, actor="agent-b"))
        self.assertGreater(self.home()["header"]["last_run_ms"], 0)
        self.committed(self.command("knowledge.research_agent", {"agent_id": None}, {"workspace_id": "w1"}))
        self.assertIsNone(self.home()["header"]["research_agent_id"])
        self.rejected(self.propose(), "FORBIDDEN")

    def test_starting_questions_recover_after_create_without_a_second_wiki(self):
        args = {"name": "New research", "purpose": "learns"}
        create = self.command("wiki.create", args, {"topic_id": "t1"}, op="make-one-wiki")
        wiki = self.committed(create)["wiki_id"]
        self.rejected(self.questions("  ", wiki=wiki, op="rejected-questions"), "INVALID_ARGUMENT")
        self.assertIsNone(self.store.view("owner", "knowledge_research", {"wiki_id": wiki})["home_page_id"])
        self.assertEqual(create, self.command("wiki.create", args, {"topic_id": "t1"}, op="make-one-wiki"))
        saved = self.questions("Why?", wiki=wiki, op="save-starting-questions")
        home = self.committed(saved)["home_page_id"]
        self.assertEqual(saved, self.questions("Why?", wiki=wiki, op="save-starting-questions"))
        self.assertEqual(self.sql("SELECT id FROM knowledge_wikis WHERE name='New research'"), [(wiki,)])
        self.assertEqual(self.sql("SELECT words FROM knowledge_facts WHERE about=?", (home,)), [("Why?",)])

    def test_status_and_numbered_readable_sources(self):
        open_q, working, answered, contested = [q["fact_id"] for q in self.committed(
            self.questions("Open?", "Looking?", "Known?", "Disputed?"))["facts"]]
        dossier = self.research()
        self.committed(self.link(working, dossier["message_id"], "find_out"))
        self.committed(self.memory())
        answer = self.add_answer(sources=[
            {"kind": "url", "ref": "https://example.org/z"},
            {"kind": "url", "ref": "https://example.org/a"},
            {"kind": "page", "ref": "memory-one"},
            {"kind": "message", "ref": self.opening["id"]},
        ])
        self.committed(self.link(answer, answered))
        self.committed(self.link(answer, contested, revision=2))
        corrected = self.add_answer()
        self.committed(self.link(corrected, answered))
        view = self.store.view("owner", "knowledge_fact", {"fact_id": answer})["fact"]
        self.committed(self.command("knowledge.mark_wrong", {}, {"fact_id": answer},
                                    {"fact_revision": view["fact_revision"]}))
        rows = {q["id"]: q for q in self.home()["open_questions"]}
        self.assertEqual([rows[q]["status"] for q in (open_q, working, answered, contested)],
                         ["open", "in_progress", "answered", "contested"])
        self.assertEqual(rows[working]["find_out"], {"id": dossier["message_id"], "topic_id": dossier["topic"]["id"]})
        self.assertEqual(rows[answered]["answer"]["id"], corrected)
        self.assertEqual(rows[answered]["answer"]["source_count"], 0)
        self.assertEqual(rows[contested]["answer"]["source_count"], 4)
        self.assertEqual([(s["kind"], s["ref"], s["number"]) for s in rows[contested]["answer"]["sources"]],
                         [("message", self.opening["id"], 1), ("page", "memory-one", 2),
                          ("url", "https://example.org/a", 3)])
        self.committed(self.link(working, dossier["message_id"], "find_out", revision=2, linked=False))
        self.assertEqual({q["id"]: q["status"] for q in self.home()["open_questions"]}[working], "open")

    def test_shared_file_sources_keep_their_readable_carriers(self):
        self.ready()
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Adjacent outcome",
                                                        "team": ["agent-a", "agent-b"]}))
        self.committed(self.command("knowledge.research_agent", {"agent_id": "agent-b"}, {"workspace_id": "w2"}))
        topic = self.research("w2")["topic"]["id"]
        carrier = self.committed(self.command("message.post", {
            "body": "Source file", "attachments": [{"id": "media-one"}],
        }, {"topic_id": topic}))["message_id"]
        question = self.committed(self.questions("Why?"))["facts"][0]["fact_id"]
        answer = self.add_answer(sources=[{"kind": "file", "ref": "media-one"}])
        self.committed(self.link(answer, question))
        source = self.home("agent-a")["open_questions"][0]["answer"]["sources"][0]
        self.assertEqual(source["source_ref"], {"kind": "message", "id": carrier})
        file = self.store.view("agent-a", "media", {"media_id": source["ref"], "source_ref": source["source_ref"]})
        self.assertEqual(file["state"], "ready")
        with sqlite3.connect(self.path) as db:
            db.execute("DELETE FROM workspace_members WHERE workspace_id='w2' AND actor_id='agent-a'")
        hidden = self.home("agent-a")["open_questions"][0]["answer"]
        self.assertEqual(hidden["sources"], [])
        self.assertEqual(hidden["source_count"], 0)
        self.assertEqual(self.home()["open_questions"][0]["answer"]["source_count"], 1)
        self.assertNotIn("source_ref", self.home()["open_questions"][0]["answer"]["sources"][0])

    def test_a_message_citation_returns_after_its_edit_hold_expires(self):
        message = self.send("Original source")["id"]
        question = self.committed(self.questions("Why?"))["facts"][0]["fact_id"]
        answer = self.add_answer(sources=[{"kind": "message", "ref": message}])
        self.committed(self.link(answer, question))
        self.committed(self.command("message.edit_open", {"holder": "laptop"}, {"message_id": message}))
        held = self.home("agent-a")["open_questions"][0]["answer"]
        self.assertEqual(held["sources"], [])
        self.assertEqual(held["source_count"], 0)
        self.assertEqual(self.home()["open_questions"][0]["answer"]["sources"][0]["ref"], message)
        renewed = self.sql("SELECT renewed_ms FROM message_edit_sessions WHERE message_id=?", (message,))[0][0]
        with patch("aim_next.delivery._now_ms", return_value=renewed + LIMITS["edit_hold_ms"] + 1):
            self.assertEqual(self.home("agent-a")["open_questions"][0]["answer"]["sources"][0]["ref"], message)

    def test_linked_home_question_shows_its_answer_and_keeps_its_position(self):
        starting = self.committed(self.questions("Who maintains the pier?"))
        question = starting["facts"][0]["fact_id"]
        args = {"wiki_id": self.wiki, "page_id": starting["home_page_id"]}
        before = self.store.view("owner", "knowledge_page", args)["items"][0]
        self.assertEqual(before["answer_options"], {"inline": True, "existing": False})
        answer = self.add_answer()
        self.committed(self.link(answer, question))
        after = self.store.view("owner", "knowledge_page", args)["items"][0]
        self.assertEqual((after["fact_id"], after["state"]), (question, "current"))
        self.assertNotIn("answer_options", after)
        self.assertEqual(after["answer"], {
            "fact_id": answer, "fact_revision": 2, "created_ms": after["answer"]["created_ms"],
            "words": "A sourced result.", "value": None, "validation_status": "unchecked", "count": 1,
        })
        ordinary = self.store.view("owner", "knowledge_page", {"page_id": starting["home_page_id"]})["items"][0]
        self.assertNotIn("answer", ordinary)
        self.assertNotIn("answer_options", ordinary)
        self.committed(self.command("knowledge.mark_wrong", {}, {"fact_id": question},
                                    {"fact_revision": after["fact_revision"]}))
        def fields(words):
            return self.store.view("owner", "knowledge_page", dict(args, disputed=True, fields={"filter": words}))
        unknown, = fields("not known")["items"]
        self.assertEqual((unknown["fact_id"], unknown["validation_status"]), (question, "disputed"))
        self.assertTrue(unknown["field_match"]["value"])

    def test_current_and_disputed_answers_page_newest_first_over_indexed_links(self):
        starting = self.committed(self.questions("Where can we moor?", "Is there a fee?"))
        question, open_question = (fact["fact_id"] for fact in starting["facts"])
        args = {"wiki_id": self.wiki, "page_id": starting["home_page_id"]}
        self.sql("INSERT INTO topics(id,workspace_id,title,creator_id,version) "
                 "VALUES ('survey','w1','Survey results','owner',1)")
        with patch("aim_next.knowledge._now_ms", return_value=1000):
            older = self.add_answer()
        with patch("aim_next.knowledge._now_ms", return_value=2000):
            newer = self.add_answer(topic="survey")
            retired = self.add_answer()
        for fact in (older, newer, retired):
            self.committed(self.link(fact, question))

        def changes_at():
            return self.sql("SELECT max(seq) FROM changes")[0][0]

        def changed_topics(after):
            return self.sql("SELECT scope_id FROM changes WHERE seq>? AND resource_kind='topic_knowledge' "
                            "ORDER BY scope_id", (after,))

        before = changes_at()
        self.committed(self.command("knowledge.mark_wrong", {}, {"fact_id": newer}, {"fact_revision": 2}))
        self.assertEqual(changed_topics(before), [("survey",), ("t1",)])
        self.committed(self.command("knowledge.retire", {}, {"fact_id": retired}, {"fact_revision": 2}))

        page = {item["fact_id"]: item for item in self.store.view("owner", "knowledge_page", args)["items"]}
        self.assertIn("answer_options", page[open_question])
        self.assertEqual(page[question]["answer"]["fact_id"], newer)
        self.assertEqual(page[question]["answer"]["validation_status"], "disputed")
        self.assertEqual(page[question]["answer"]["count"], 2)
        view = "knowledge_question_answers"
        first = self.store.view("owner", view, dict(args, fact_id=question, limit=1))
        second = self.store.view("owner", view, dict(args, fact_id=question, limit=1, cursor=first["next_cursor"]))
        self.assertEqual([item["fact_id"] for item in first["items"] + second["items"]], [newer, older])
        self.assertEqual(first["items"][0]["validation_status"], "disputed")
        self.assertIsNone(second["next_cursor"])
        self.assertEqual(self.store.view("outsider", view, dict(args, fact_id=question))["error"]["code"], "FORBIDDEN")

        plan = [row[3] for row in self.sql("EXPLAIN QUERY PLAN " + ANSWERED_QUESTIONS,
                                           {"questions": '["' + question + '"]', "workspace": "w1"})]
        self.assertTrue(any("SEARCH link USING COVERING INDEX knowledge_link_target" in line for line in plan), plan)
        self.assertTrue(any(line.startswith("SEARCH answer USING INDEX") for line in plan), plan)
        self.assertFalse(any(line.startswith(("SCAN link", "SCAN answer", "SCAN knowledge_")) for line in plan), plan)

        before = changes_at()
        replacement = self.committed(self.command("knowledge.supersede", {
            "subject": "A second survey", "words": "The later survey resolved the dispute.", "sources": [],
        }, {"fact_id": newer}, {"fact_revision": 3}))["fact_id"]
        self.assertEqual(changed_topics(before), [("survey",), ("t1",)])
        refreshed = {item["fact_id"]: item for item in self.store.view("owner", "knowledge_page", args)["items"]}
        self.assertEqual(refreshed[question]["answer"]["fact_id"], replacement)
        self.assertEqual(refreshed[question]["answer"]["count"], 2)

        answer_page = self.committed(self.command("knowledge.page_create", {
            "name": "Survey observations", "kind": "Record",
        }, {"topic_id": "survey"}))["page_id"]
        before = changes_at()
        self.committed(self.command("knowledge.place", {
            "page_id": answer_page, "field": "Mooring", "section": "About", "value": "East berth", "cardinality": "one",
        }, {"fact_id": replacement}, {"fact_revision": 1}))
        self.assertEqual(changed_topics(before), [("survey",), ("t1",)])
        refreshed = {item["fact_id"]: item for item in self.store.view("owner", "knowledge_page", args)["items"]}
        self.assertEqual(refreshed[question]["answer"]["value"], "East berth")

        new_value = self.add_answer(topic="survey")
        before = changes_at()
        self.committed(self.command("knowledge.place", {
            "page_id": answer_page, "field": "Mooring", "section": "About", "value": "West berth", "replace": True,
        }, {"fact_id": new_value}, {"fact_revision": 1}))
        self.assertEqual(changed_topics(before).count(("t1",)), 1)
        refreshed = {item["fact_id"]: item for item in self.store.view("owner", "knowledge_page", args)["items"]}
        self.assertEqual(refreshed[question]["answer"]["fact_id"], older)
        self.assertEqual(refreshed[question]["answer"]["count"], 1)

    def test_linking_an_existing_answer_closes_a_newly_placed_question(self):
        query = self.committed(self.questions("What happened?"))
        question = query["facts"][0]["fact_id"]
        answer = self.add_answer()
        self.committed(self.link(answer, question))
        self.assertEqual(self.home()["open_questions"][0]["answer"]["id"], answer)
        page = self.committed(self.command("knowledge.page_create", {"name": "Findings", "kind": "Record"},
                                           {"topic_id": "t1"}))["page_id"]
        self.committed(self.command("knowledge.place", {"page_id": page, "field": "Findings", "section": "Notes"},
                                    {"fact_id": question}, {"fact_revision": 1}))
        self.assertTrue(self.committed(self.link(answer, question, revision=2))["changed"])
        self.assertEqual(self.sql("SELECT state,superseded_by FROM knowledge_facts WHERE id=?", (question,)),
                         [("superseded", answer)])
        self.assertFalse(self.committed(self.link(answer, question, revision=2))["changed"])

    def test_superseding_a_question_or_disputed_answer_keeps_its_links(self):
        question = self.committed(self.questions("Why?"))["facts"][0]["fact_id"]
        dossier = self.research()
        self.committed(self.link(question, dossier["message_id"], "find_out"))
        answer = self.add_answer()
        self.committed(self.link(answer, question))
        self.committed(self.command("knowledge.mark_wrong", {}, {"fact_id": answer}, {"fact_revision": 2}))
        revised_q = self.committed(self.command("knowledge.supersede", {
            "subject": "Why now?", "words": "Why has it started now?", "sources": [],
        }, {"fact_id": question}, {"fact_revision": 2}))["fact_id"]
        previous = self.home()["open_questions"][0]
        self.assertEqual((previous["id"], previous["status"]), (revised_q, "contested"))
        self.assertEqual(previous["find_out"]["id"], dossier["message_id"])
        replacement = self.committed(self.command("knowledge.supersede", {
            "subject": "Correction", "words": "A corrected explanation.", "sources": [],
        }, {"fact_id": answer}, {"fact_revision": 3}))["fact_id"]
        current = self.home()["open_questions"][0]
        self.assertEqual((current["answer"]["id"], current["status"]), (replacement, "answered"))

    def test_joined_find_out_can_be_unlinked_but_cannot_be_added_as_a_root(self):
        question, other = [row["fact_id"] for row in self.committed(self.questions("Why?", "How?"))["facts"]]
        dossier = self.research()
        old_root = dossier["message_id"]
        self.committed(self.link(question, old_root, "find_out"))
        into = self.committed(self.command("message.post", {"body": "Related fieldwork"},
                                           {"topic_id": dossier["topic"]["id"]}))["message_id"]
        self.committed(self.command("stack.join", {"into": into}, {"message_id": old_root}, {"join_revision": 0}))

        self.rejected(self.link(other, old_root, "find_out"), "INVALID_ARGUMENT")
        rows = {row["id"]: row for row in self.home()["open_questions"]}
        self.assertEqual(rows[question]["status"], "in_progress")
        removed = self.committed(self.link(question, old_root, "find_out", revision=2, linked=False))
        self.assertEqual(removed["fact_revision"], 3)
        self.assertTrue(removed["changed"])
        remaining = self.committed(self.link(question, old_root, "find_out", revision=3, linked=False))
        self.assertFalse(remaining["changed"])
        self.assertEqual(self.sql("SELECT count(*) FROM knowledge_history WHERE target_id=? AND act='unlinked'",
                                  (question,)), [(1,)])
        rows = {row["id"]: row for row in self.home()["open_questions"]}
        self.assertEqual(rows[question]["status"], "open")
        self.assertIsNone(rows[question]["find_out"])

    def test_links_check_each_outcome_and_recheck_dossier_visibility(self):
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Adjacent outcome",
                                                        "team": ["agent-b"]}))
        self.committed(self.command("knowledge.research_agent", {"agent_id": "agent-b"}, {"workspace_id": "w2"}))
        hidden = self.research("w2")
        answer = self.add_answer(hidden["topic"]["id"])
        question = self.committed(self.questions("Where?"))["facts"][0]["fact_id"]
        self.rejected(self.link(answer, question), "FORBIDDEN")
        self.rejected(self.link(question, hidden["message_id"], "find_out", actor="agent-a"), "FORBIDDEN")
        self.committed(self.link(question, hidden["message_id"], "find_out"))
        self.assertEqual(self.home()["open_questions"][0]["status"], "in_progress")
        self.assertEqual(self.home("agent-a")["open_questions"][0]["status"], "open")
        self.assertIsNone(self.home("agent-a")["open_questions"][0]["find_out"])
        self.rejected(self.store.view("outsider", "knowledge_research", {"wiki_id": self.wiki}), "FORBIDDEN")

    def test_open_questions_report_scoped_discussion_counts(self):
        first, second = [row["fact_id"] for row in self.committed(self.questions("Why?", "Where?"))["facts"]]
        subjects = [{"kind": "fact", "ref": first}]
        opening = self.committed(self.command("message.post", {
            "body": "What evidence supports that answer?", "subjects": subjects,
        }, {"topic_id": "t1"}))["message_id"]
        self.committed(self.command("message.post", {
            "body": "The survey explains it.", "reply_to": opening,
        }, {"topic_id": "t1"}))
        for args in ({}, {"section": "open_questions"}):
            rows = {item["id"]: item for item in self.home(**args)["open_questions"]}
            self.assertEqual((rows[first]["topic_id"], rows[first]["thread_count"]), ("t1", 1))
            self.assertEqual(rows[second]["thread_count"], 0)
            self.assertEqual((rows[first]["message_count"], rows[first]["unread_count"]), (2, 0))
            self.assertEqual((rows[second]["message_count"], rows[second]["unread_count"]), (0, 0))

    def test_sections_stay_bounded_and_read_through_existing_indexes(self):
        def count_reads():
            with sqlite3.connect(self.path) as db:
                db.row_factory = sqlite3.Row
                reads = []
                db.set_trace_callback(reads.append)
                result = self.store._view_knowledge_research(db, "owner", {"wiki_id": self.wiki})
                return result, reads

        _, no_home = count_reads()
        home = self.committed(self.questions("What changed?"))["home_page_id"]
        _, one = count_reads()
        self.committed(self.questions(*(f"Question {index}?" for index in range(100))))
        research, many = count_reads()
        self.assertEqual(len(one), len(no_home) + 3, "Research Home adds the opening read and two bounded discussion batches")
        self.assertEqual(len(many), len(one), "Adding more questions does not add individual reads")
        self.assertEqual(sum("ancestors(ref,id,parent)" in sql for sql in many), 1)
        self.assertLessEqual(len(research["open_questions"]), 100)
        self.assertTrue(research["partial"]["open_questions"])
        with sqlite3.connect(self.path) as db:
            db.row_factory = sqlite3.Row
            args = {"actor": "owner", "agent": False, "home": home, "section": "Open questions", "workspace": "w1",
                    "limit": 101, "wiki": self.wiki, "kind": "concept", "keeper": "agent-b", "since": 0, "hold_since": 0,
                    "after": 2**63 - 1, "after_id": "continue-after"}
            for query, parameters, indexes in (
                (HOME_PAGE, (self.wiki, "w1"), ["knowledge_wiki_contents"]),
                (OPEN_QUESTIONS, args, ["knowledge_page_facts", "knowledge_link_target"]),
                (OPENING_QUESTION, args, ["knowledge_page_facts", "knowledge_link_target", "knowledge_history_target",
                                          r"opening USING INDEX sqlite_autoindex_knowledge_facts_1 \(id=\?\)"]),
                (FRONTIER, args, ["knowledge_page_facts"]),
                (OPEN_QUESTIONS_AFTER, args, [r"knowledge_page_facts .*created_ms=\? AND id>\?"]),
                (FRONTIER_AFTER, args, [r"knowledge_page_facts .*created_ms=\? AND id>\?"]),
                ("SELECT p.id" + RESEARCH_PAGES, args, ["knowledge_wiki_contents"]),
                ("SELECT p.id," + READING_FIELDS + RESEARCH_PAGES, {**args, "kind": "source"},
                 ["knowledge_wiki_contents", "knowledge_page_facts"]),
                (RECORDED_BY_KEEPER, args, ["knowledge_history_actor"]),
                (_FACT_THREAD_COUNTS, {**args, "kind": "fact", "refs": '["question"]', "held_after": None},
                 ["message_data_subject_ref"]),
            ):
                with self.subTest(query=query[:80]):
                    details = "\n".join(row["detail"] for row in db.execute("EXPLAIN QUERY PLAN " + query, parameters))
                    if query == OPENING_QUESTION:
                        # The final detail projection scans the one-row questions CTE as q.
                        self.assertNotRegex(details, r"(?m)^SCAN (?:q USING|fact\b|opening\b|a\b|answer\b|knowledge_facts\b)",
                                            details)
                    for index in indexes:
                        self.assertRegex(details, r"SEARCH .*" + index, details)
                    if query == _FACT_THREAD_COUNTS:
                        self.assertNotRegex(details, r"SCAN (?:f|s|m|p|h)\b", details)

    def test_byte_and_row_cuts_keep_every_question_in_key_order(self):
        seeded = self.committed(self.questions(*(f"Question {idx}?" for idx in range(100))))["facts"]
        seeded += self.committed(self.questions(*(f"Question {idx}?" for idx in range(100, 150))))["facts"]
        ids = [question["fact_id"] for question in seeded]
        with sqlite3.connect(self.path) as db:
            db.executemany("UPDATE knowledge_facts SET created_ms=? WHERE id=?",
                           [(index // 5, fact) for index, fact in enumerate(ids)])
            db.executemany("INSERT INTO knowledge_facts(id,workspace_id,topic_id,subject,words,author_id,created_ms) "
                           "VALUES (?,'w1','t1','Answer',?,'owner',1)",
                           [(f"answer-{index}", "田" * 500) for index in range(150)])
            db.executemany("INSERT INTO knowledge_links(fact_id,rel,target_kind,target_id) VALUES (?,'answers','fact',?)",
                           [(f"answer-{index}", fact) for index, fact in enumerate(ids)])
            db.executemany("INSERT INTO knowledge_sources(fact_id,kind,ref,label) VALUES (?,'path',?,?)",
                           [(f"answer-{index}", f"survey/{source}/" + "x" * 950 + ":1", "田" * 500)
                            for index in range(150) for source in range(3)])
        expected = [fact for fact, in self.sql(
            "SELECT id FROM knowledge_facts WHERE kind='question' ORDER BY created_ms DESC,id")]
        key = "open_questions"
        self.committed(self.command("message.post", {
            "body": "What supports the first answer?", "subjects": [{"kind": "fact", "ref": ids[0]}],
        }, {"topic_id": "t1"}))
        page = self.home()
        self.assertEqual(page["opening_question"]["id"], ids[0])
        self.assertEqual(page["opening_question"]["thread_count"], 1)
        self.assertNotIn(ids[0], {question["id"] for question in page[key]})
        self.assertTrue(page["partial"][key])
        self.assertLess(len(page[key]), 100)
        first_cursor = page["next_cursor"][key]
        for choice in ({"wiki_id": self.make_wiki(), "section": key, "cursor": first_cursor},
                       {"wiki_id": self.wiki, "section": "frontier", "cursor": first_cursor}):
            self.rejected(self.store.view("owner", "knowledge_research", choice), "INVALID_ARGUMENT")

        seen = [question["id"] for question in page[key]]
        for _ in range(len(expected)):
            if not page["partial"][key]:
                break
            page = self.home(section=key, cursor=page["next_cursor"][key])
            self.assertTrue(page[key], "A continuation must make progress")
            self.assertNotIn("frontier", page)
            self.assertNotIn("header", page)
            self.assertNotIn("opening_question", page)
            self.assertLessEqual(self.json_size(page), LIMITS["summary_utf8_bytes"])
            for question in page[key]:
                self.assertEqual(len(question["answer"]["sources"]), 3)
                seen.append(question["id"])
        self.assertEqual(seen, expected)
        self.assertFalse(page["partial"][key])
        self.assertIsNone(page["next_cursor"][key])

    def test_a_first_question_larger_than_its_home_share_can_be_continued(self):
        question = self.committed(self.questions("Why?"))["facts"][0]["fact_id"]
        # JSON escaping makes these three valid path sources larger than
        # the share allocated to Open questions on the first Home read.
        answer = self.add_answer(sources=[
            {"kind": "path", "ref": "\\" * 4090 + f"{index}:1", "label": "\x01" * 500}
            for index in range(3)
        ])
        self.committed(self.link(answer, question))
        first = self.home()
        cursor = first["next_cursor"]["open_questions"]
        self.assertEqual(first["open_questions"], [])
        self.assertTrue(first["partial"]["open_questions"])
        self.assertEqual(cursor, [self.wiki, "open_questions", None, None])
        second = self.home(section="open_questions", cursor=cursor)
        self.assertEqual([item["id"] for item in second["open_questions"]], [question])
        self.assertFalse(second["partial"]["open_questions"])
        self.assertIsNone(second["next_cursor"]["open_questions"])

    def test_frontier_continuation_handles_questions_with_the_same_creation_time(self):
        with patch("aim_next.wiki_proposals._now_ms", return_value=4000):
            facts = [self.committed(self.propose())["fact_id"] for _ in range(3)]
        with patch("aim_next.research_wikis.HOME_LIMIT", 2):
            first = self.home()
            cursor = first["next_cursor"]["frontier"]
            second = self.home(section="frontier", cursor=cursor)
        self.assertTrue(first["partial"]["frontier"])
        self.assertEqual([item["id"] for item in first["frontier"] + second["frontier"]], sorted(facts))
        self.assertFalse(second["partial"]["frontier"])
        self.assertIsNone(second["next_cursor"]["frontier"])

    def test_page_continuation_seeks_by_position_and_id_within_one_section(self):
        with sqlite3.connect(self.path) as db:
            for kind in ("concept", "source"):
                ids = [f"{kind}-{index:03d}" for index in range(105)]
                db.executemany("INSERT INTO knowledge_pages(id,workspace_id,topic_id,name,name_key,kind,created_ms) "
                               "VALUES (?,'w1','t1',?,?,?,1)", [(page, page, page, kind) for page in ids])
                db.executemany("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,?)",
                               [(self.wiki, page, index // 3) for index, page in enumerate(ids)])
        initial = self.home()
        for key, kind in (("concepts", "concept"), ("reading_list", "source")):
            with self.subTest(section=key):
                self.assertEqual(len(initial[key]), 100)
                self.assertTrue(initial["partial"][key])
                with sqlite3.connect(self.path) as db:
                    db.row_factory = sqlite3.Row
                    statements = []
                    db.set_trace_callback(statements.append)
                    args = {"wiki_id": self.wiki, "section": key, "cursor": initial["next_cursor"][key]}
                    tail = self.store._view_knowledge_research(db, "owner", args)
                self.assertEqual([p["id"] for p in initial[key] + tail[key]],
                                 [f"{kind}-{index:03d}" for index in range(105)])
                self.assertFalse(tail["partial"][key])
                self.assertIsNone(tail["next_cursor"][key])
                section_reads = [sql for sql in statements if "knowledge_wiki_contents" in sql]
                self.assertEqual(len(section_reads), 1)
                self.assertIn("(member.position,member.page_id) >", section_reads[0])

    def test_header_and_fields_describe_current_wiki(self):
        home = self.committed(self.questions("Why?"))["home_page_id"]
        with sqlite3.connect(self.path) as db:
            db.executemany("INSERT INTO knowledge_pages(id,workspace_id,topic_id,name,name_key,kind,created_ms) "
                           "VALUES (?,'w1','t1',?,?,?,1)",
                           [("concept", "Migration", "migration", "concept"),
                            ("reading", "Field notes", "field notes", "source")])
            db.executemany("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,?)",
                           [(self.wiki, "concept", 1), (self.wiki, "reading", 2)])
        answer = self.add_answer(actor="agent-b")
        with sqlite3.connect(self.path) as db:
            db.execute("UPDATE knowledge_facts SET about=? WHERE id=?", (home, answer))
            db.executemany("INSERT INTO knowledge_facts(id,workspace_id,topic_id,subject,words,author_id,created_ms,"
                           "about,field,value) VALUES (?,'w1','t1',?,'Observation','owner',1,'reading',?,?)",
                           [("summary", "Summary", "summary", "First survey"), ("year", "Year", "year", "2025")])
        self.committed(self.command("wiki.ran", target={"wiki_id": self.wiki}, actor="agent-b"))
        view = self.home()
        self.assertEqual(view["header"]["keeper_id"], "agent-b")
        self.assertEqual(view["header"]["research_agent_id"], "agent-b")
        self.assertEqual(view["header"]["cadence"], "weekly")
        self.assertGreater(view["header"]["last_run_ms"], 0)
        self.assertEqual(view["header"]["recorded_last_week"], 1)
        self.assertEqual([page["id"] for page in view["concepts"]], ["concept"])
        self.assertEqual([(page["year"], page["summary"]) for page in view["reading_list"]], [("2025", "First survey")])
        with patch("aim_next.research_wikis._now_ms", return_value=view["header"]["last_run_ms"] + 8 * 86400000):
            self.assertEqual(self.home()["header"]["recorded_last_week"], 0)
