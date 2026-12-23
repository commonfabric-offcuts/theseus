from __future__ import annotations

import json
from pathlib import Path

from test_agent_verbs import AgentVerbCase


class WikiAnswersCase(AgentVerbCase):
    def setUp(self):
        super().setUp()
        self.wiki = self.committed(self.command("wiki.create", {
            "name": "Estuary", "purpose": "learns", "keeper_id": "agent-a",
        }, {"topic_id": "t1"}))["wiki_id"]
        self.target = {"wiki_id": self.wiki}
        self.fact = {"subject": "Terns", "words": "Terns return in May."}
        self.pointer = {"kind": "message", "ref": self.opening["id"]}

    def questions(self, *words):
        saved = self.committed(self.command("knowledge.wiki_questions", {"questions": list(words)}, self.target))
        return [q["fact_id"] for q in saved["facts"]]

    def home(self):
        return self.store.view("agent-a", "knowledge_research", self.target)

    def add(self, question, **options):
        return self.command("knowledge.add", dict(self.fact, sources=[self.pointer], answers=question),
                            {"topic_id": "t1"}, **options)

    def snapshot(self):
        return [self.sql("SELECT count(*) FROM " + name) for name in (
            "knowledge_pages", "knowledge_facts", "knowledge_sources", "knowledge_links", "knowledge_history", "changes")]

    def cli(self, *args, stdin=b""):
        code, words, error = self.run_cli(*args, stdin=stdin)
        self.assertEqual(code, 0, (words, error))
        return words

    def test_answer_counts_share_the_header_with_the_keepers_ready_time(self):
        clock = {"at": "08:30", "timezone": "America/New_York", "aim": "ready", "days": [1]}
        revision = self.store.view("owner", "knowledge_wiki", self.target)["topic_revision"]
        self.committed(self.command("wiki.update", {"cadence": "weekly", "schedule": clock},
                                    self.target, {"topic_revision": revision}))
        question, = self.questions("When do terns return?")
        before = self.home()["header"]
        self.assertEqual(before["question_counts"], {"answered": 0, "total": 1})
        self.committed(self.add(question))
        after = self.home()["header"]
        self.assertEqual(after["question_counts"], {"answered": 1, "total": 1})
        self.assertEqual(after["schedule"], clock)
        self.assertTrue(after["schedule_explicit"])
        self.assertEqual(after["ready_by_ms"] - after["next_due_ms"], 3600000)
        self.assertEqual(after["ready_by_ms"], before["ready_by_ms"])

    def test_cli_add_links_and_returns_the_revision_for_placement(self):
        q, = self.questions("When do they return?")
        receipt = json.loads(self.cli("--json", "know", "add", "t1", "--subject", self.fact["subject"],
                                      "--sources", json.dumps([self.pointer]), "--answers", q, self.fact["words"]))
        answer = self.committed(receipt)
        self.assertEqual(answer["fact_revision"], 2)
        self.assertEqual(self.sql("SELECT act,target_revision FROM knowledge_history WHERE target_id=? "
                                  "ORDER BY target_revision", (answer["fact_id"],)), [("added", 1), ("linked", 2)])
        home = self.home()
        self.assertEqual(home["opening_question"]["answer"]["id"], answer["fact_id"])
        self.assertEqual(home["opening_question"]["answer"]["words"], self.fact["words"])
        self.committed(self.command("knowledge.place", {
            "page_id": home["home_page_id"], "section": "Sightings", "field": "Arrival",
        }, {"fact_id": answer["fact_id"]}, {"fact_revision": answer["fact_revision"]}))

    def test_link_closes_a_fielded_question_and_retries_once(self):
        q, = self.questions("Which month?")
        page = self.committed(self.command("knowledge.page_create", {"name": "Birds", "kind": "Record"},
                                           {"topic_id": "t1"}))["page_id"]
        self.committed(self.command("knowledge.place", {"page_id": page, "section": "Terns", "field": "Month"},
                                    {"fact_id": q}, {"fact_revision": 1}))
        receipt = self.add(q, op="arrivals")
        answer = self.committed(receipt)
        after = self.snapshot()
        self.assertEqual(self.add(q, op="arrivals"), receipt)
        self.assertEqual(self.snapshot(), after)
        self.assertEqual(self.sql("SELECT state,superseded_by FROM knowledge_facts WHERE id=?", (q,)),
                         [("superseded", answer["fact_id"])])

    def test_invalid_cross_outcome_and_approval_refusals_leave_no_answer(self):
        q, = self.questions("Which birds?")
        other = self.committed(self.command("knowledge.add", dict(self.fact, sources=[]),
                                            {"topic_id": "t1"}))["fact_id"]
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Second", "team": []}))
        self.sql("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES ('t2','w2','Other','owner',1)")
        foreign = self.committed(self.command("knowledge.add", dict(self.fact, kind="question", sources=[]),
                                              {"topic_id": "t2"}))["fact_id"]
        version = self.store.view("owner", "knowledge_wiki", self.target)["topic_revision"]
        self.committed(self.command("wiki.update", {"approve_first": True}, self.target, {"topic_revision": version}))
        for target, actor, error in [(other, "owner", "INVALID_ARGUMENT"), (foreign, "owner", "FORBIDDEN"),
                                     (q, "agent-a", "FORBIDDEN"), (None, "owner", "INVALID_ARGUMENT")]:
            with self.subTest(target=target):
                before = self.snapshot()
                self.rejected(self.add(target, actor=actor), error)
                self.assertEqual(self.snapshot(), before)
        self.assertIsNone(self.home()["opening_question"]["answer"])

    def spec(self, facts):
        return {"source": self.opening["id"], "pages": [{"name": "Home", "sections": [
            {"name": "Observations", "facts": facts}]}]}

    def test_build_links_new_and_reused_entries_without_duplicate_mutations(self):
        first, second, third = self.questions("When?", "Which birds?", "What month?")
        fact = dict(self.fact, answers=first)
        spec = self.spec([fact])
        result = self.committed(json.loads(self.cli("--json", "wiki", "build", self.wiki, "-",
                                                   stdin=json.dumps(spec).encode())))
        self.assertEqual(result["pages"][0]["facts_added"], 1)
        self.assertEqual(self.home()["opening_question"]["answer"]["words"], self.fact["words"])
        spec = self.spec([dict(fact, answers=second), dict(fact, answers=third)])
        self.assertEqual(self.committed(self.command("wiki.build", spec, self.target))["pages"][0]["facts_kept"], 2)
        self.assertEqual(len({q["answer"]["id"] for q in self.home()["open_questions"]}), 1)
        before = self.snapshot()
        self.committed(self.command("wiki.build", spec, self.target))
        self.assertEqual(self.snapshot(), before)

    def test_build_rolls_back_a_link_on_a_kept_fact_and_the_new_rows_after_it(self):
        q, = self.questions("When?")
        self.committed(self.command("wiki.build", self.spec([self.fact]), self.target))
        existing, = self.sql("SELECT id,revision FROM knowledge_facts WHERE subject='Terns'")
        spec = self.spec([dict(self.fact, answers=q), dict(self.fact, subject="Plovers", answers=existing[0])])
        before = self.snapshot()
        refusal = self.command("wiki.build", spec, self.target)
        self.rejected(refusal, "INVALID_ARGUMENT")
        self.assertEqual(refusal["error"]["message"], "Link an answer to a question")
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(self.sql("SELECT id,revision FROM knowledge_facts WHERE subject='Terns'"), [existing])
        self.assertIsNone(self.home()["opening_question"]["answer"])

    def test_build_rejects_an_invalid_answer_id_or_an_answer_on_a_task(self):
        q, = self.questions("When?")
        for key, value, reason in [("facts", None, "Invalid pages"), ("tasks", q, "Unknown Wiki build key")]:
            with self.subTest(key=key):
                spec = self.spec([])
                spec["pages"][0]["sections"][0][key] = [dict(self.fact, answers=value)]
                before = self.snapshot()
                refusal = self.command("wiki.build", spec, self.target)
                self.rejected(refusal, "INVALID_ARGUMENT")
                self.assertIn(reason, refusal["error"]["message"])
                self.assertIn(".answers", refusal["error"]["message"])
                self.assertEqual(self.snapshot(), before)

    def test_counts_are_scoped_to_the_selected_home_and_use_indexed_lookups(self):
        from aim_next.research_wikis import QUESTION_COUNTS, QUESTION_SECTION
        self.questions("When?")
        other = self.committed(self.command("wiki.create", {
            "name": "Forest", "purpose": "learns", "keeper_id": "agent-a",
        }, {"topic_id": "t1"}))["wiki_id"]
        q = self.committed(self.command("knowledge.wiki_questions", {"questions": ["Which trees?"]},
                                        {"wiki_id": other}))["facts"][0]["fact_id"]
        self.committed(self.add(q))
        self.assertEqual(self.home()["header"]["question_counts"], {"answered": 0, "total": 1})
        self.assertEqual(self.committed(self.command("wiki.ran", {}, {"wiki_id": other},
                                                    actor="agent-a"))["open_questions"], 0)
        plan = self.sql("EXPLAIN QUERY PLAN " + QUESTION_COUNTS, {"wiki": self.wiki, "section": QUESTION_SECTION})
        details = " ".join(row[-1] for row in plan)
        for index in ("knowledge_page_facts", "knowledge_link_target", "knowledge_wiki_contents"):
            self.assertIn(index, details)
        self.assertNotIn("SCAN ", details)

    def test_counts_cover_the_whole_home_and_only_current_answers(self):
        self.assertEqual(self.home()["header"]["question_counts"], {"answered": 0, "total": 0})
        q, = self.questions("When?")
        self.questions(*(f"Bird {i}?" for i in range(100)))
        a, b = [self.committed(self.add(q))["fact_id"] for _ in range(2)]
        home = self.home()
        self.assertTrue(home["partial"]["open_questions"])
        self.assertEqual(home["header"]["question_counts"], {"answered": 1, "total": 101})
        self.committed(self.command("knowledge.mark_wrong", {}, {"fact_id": a}, {"fact_revision": 2}))
        self.assertEqual(self.home()["header"]["question_counts"]["answered"], 1)
        self.committed(self.command("knowledge.retire", {}, {"fact_id": b}, {"fact_revision": 2}))
        self.assertEqual(self.home()["header"]["question_counts"]["answered"], 0)
        self.committed(self.command("knowledge.retire", {}, {"fact_id": q}, {"fact_revision": 1}))
        self.assertEqual(self.home()["header"]["question_counts"], {"answered": 0, "total": 100})
        self.assertEqual(self.committed(self.command("wiki.ran", {}, self.target, actor="agent-a"))["open_questions"], 100)

    def test_ordinary_wiki_run_has_zero_open_questions_and_no_nudge(self):
        ordinary = self.committed(self.command("wiki.create", {
            "name": "Inventory", "purpose": "keeps", "keeper_id": "agent-a",
        }, {"topic_id": "t1"}))["wiki_id"]
        run = self.committed(json.loads(self.cli("--json", "wiki", "ran", ordinary)))
        self.assertEqual(run["open_questions"], 0)
        self.assertEqual(self.cli("wiki", "ran", ordinary).strip(), f"Recorded run for {ordinary}")

    def test_run_nudges_without_refusing_and_replays_its_original_count(self):
        q, r = self.questions("Which birds?", "When?")
        self.assertIn("2 opening questions still have no answer", self.cli("wiki", "ran", self.wiki))
        self.committed(self.add(q))
        self.assertIn("1 opening question still has no answer", self.cli("wiki", "ran", self.wiki))
        report = self.cli("know", "research", self.wiki)
        self.assertIn("1 of 2", report)
        self.assertIn(self.home()["home_page_id"], report)
        run = self.command("wiki.ran", {}, self.target, actor="agent-a", op="afternoon")
        self.assertEqual(self.committed(run)["open_questions"], 1)
        self.committed(self.add(r))
        self.assertEqual(run, self.command("wiki.ran", {}, self.target, actor="agent-a", op="afternoon"))
        self.assertNotIn("no answer", self.cli("wiki", "ran", self.wiki))
        self.assertEqual(self.home()["header"]["question_counts"], {"answered": 2, "total": 2})

    def test_both_guides_link_answers_before_checking_and_recording_the_run(self):
        guide = Path(__file__).resolve().parents[1] / "docs" / "agent-guide.md"
        for source in (self.cli("wiki", "guide"), guide.read_text()):
            self.assertIn("For a Wiki that learns a subject", source)
            steps = source.split("For a Wiki that learns a subject", 1)[-1]
            order = [steps.index(key) for key in ("know research WIKI", "--answers QUESTION",
                                                  "wiki check PAGE", "wiki ran WIKI")]
            self.assertEqual(order, sorted(order))
            self.assertIn("plain English", steps)
            self.assertIn('"answers": "QUESTION_ID"', steps)
            self.assertIn("--wiki-done WIKI", steps)
