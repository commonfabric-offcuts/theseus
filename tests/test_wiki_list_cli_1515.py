from __future__ import annotations

import json
import shlex
from pathlib import Path
from unittest.mock import patch

from aim_next import Store, cli
from aim_next.contract import LIMITS
from test_agent_verbs import AgentVerbCase


class OutcomeWikiListCase(AgentVerbCase):
    def wiki(self, name, topic="t1", **settings):
        return self.committed(self.command("wiki.create", {"name": name, "purpose": "keeps", **settings},
                                           {"topic_id": topic}))["wiki_id"]

    def read(self, *args):
        code, text, error = self.run_cli("--json", "wiki", *args, actor="agent-b")
        self.assertEqual(code, 0, error[:200])
        return [json.loads(line) for line in text.splitlines()]

    def test_outcome_member_finds_wikis_across_topics_even_when_mine_is_empty(self):
        self.sql("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES ('t2','w1','Other','owner',1)")
        self.sql("UPDATE actors SET name='Lee' WHERE id='agent-a'")
        direct = self.wiki("Transit", keeper_id="agent-a")
        ask = self.wiki("Course notes", "t2", approve_first=True)
        archived = self.wiki("Old")
        revision = self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]["version"]
        self.committed(self.command("wiki.archive", {}, {"wiki_id": archived}, {"topic_revision": revision}))
        self.assertEqual(self.read("mine")[0]["wikis"]["items"], [])
        expected = [f"{direct} · Transit · Topic t1 · Keeper Lee (agent-a) · Direct recording",
                    f"{ask} · Course notes · Topic t2 · No available keeper · Ask before recording"]
        with patch.dict(LIMITS, page_default=1):
            for _ in range(2):
                code, text, error = self.run_cli("wiki", "list", "w1", actor="agent-b")
                self.assertEqual(code, 0, error[:200])
                self.assertEqual(text.splitlines(), expected)
            first, second = self.read("list", "w1")
        self.assertEqual(first["wiki_count"], 2)
        self.assertEqual(first["next_cursor"], ["t1", direct])
        self.assertIsNone(second["next_cursor"])
        self.assertEqual([(row["id"], row["topic_id"], row["keeper"], row["approve_first"])
                          for page in (first, second) for row in page["items"]],
                         [(direct, "t1", {"id": "agent-a", "name": "Lee"}, False), (ask, "t2", None, True)])

    def test_explicit_pages_resume_inside_a_topic(self):
        ids = sorted([self.wiki("Rail"), self.wiki("Bus")])
        first, = self.read("list", "w1", "--limit", "1")
        self.assertEqual(first["next_cursor"], ["t1", ids[0]])
        second, = self.read("list", "w1", "--cursor", json.dumps(first["next_cursor"]))
        self.assertEqual([row["id"] for page in (first, second) for row in page["items"]], ids)
        self.assertIsNone(second["next_cursor"])

    def test_listing_uses_the_effective_keeper_for_research(self):
        self.committed(self.command("knowledge.research_agent", {"agent_id": "agent-a"}, {"workspace_id": "w1"}))
        self.wiki("Research", purpose="learns")
        page, = self.read("list", "w1")
        self.assertEqual(page["items"][0]["keeper"]["id"], "agent-a")
        self.sql("UPDATE actors SET enabled=0 WHERE id='agent-a'")
        page, = self.read("list", "w1")
        self.assertIsNone(page["items"][0]["keeper"])

    def test_empty_outcome_has_a_distinct_success_result(self):
        self.assertEqual(self.run_cli("wiki", "list", "w1"), (0, "No Wikis in w1.\n", ""))
        page, = self.read("list", "w1")
        self.assertEqual((page["items"], page["wiki_count"], page["next_cursor"]), ([], 0, None))

    def test_invalid_or_unreadable_outcome_and_bad_cursor_are_refused(self):
        self.wiki("Private name")
        self.participation("outsider", True)
        for actor, args, reason in (("outsider", ["w1"], "FORBIDDEN"), ("agent-b", ["unknown"], "FORBIDDEN"),
                                    ("agent-b", [""], "INVALID_ARGUMENT"),
                                    ("agent-b", ["w1", "--cursor", "[]"], "INVALID_ARGUMENT"),
                                    ("agent-b", ["w1", "--cursor", "null"], "INVALID_ARGUMENT"),
                                    ("agent-b", ["w1", "--limit", "1", "--cursor", "null"], "INVALID_ARGUMENT")):
            with self.subTest(actor=actor, args=args):
                code, text, error = self.run_cli("--json", "wiki", "list", *args, actor=actor)
                self.assertEqual(code, 2)
                self.assertTrue(text, error[:200])
                self.assertNotIn("Private name", text + error)
                self.assertEqual(json.loads(text)["error"]["code"], reason)

    def test_refused_mode_read_does_not_assume_direct_recording(self):
        self.wiki("Private name", approve_first=True)
        view = Store.view

        def revoke(store, actor, name, args, **kwargs):
            if name == "knowledge_wiki":
                return {"error": {"code": "FORBIDDEN", "message": "Access changed"}}
            return view(store, actor, name, args, **kwargs)

        with patch.object(Store, "view", revoke):
            code, text, error = self.run_cli("wiki", "list", "w1")
        self.assertEqual((code, text), (2, ""))
        self.assertIn("FORBIDDEN", error)

    def test_guide_offer_uses_the_source_topic_for_a_wiki_elsewhere(self):
        self.sql("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES ('t2','w1','Other','owner',1)")
        wiki = self.wiki("Courses", "t2", approve_first=True)
        guide, = self.read("guide")
        examples = [line for line in guide["guide"].splitlines() if line.startswith("know propose WIKI TOPIC --message")]
        self.assertEqual(len(examples), 1)
        example = examples[0]
        example = example.replace("--page PAGE", "--new-page NAME --page-kind KIND")
        values = {"WIKI": wiki, "TOPIC": "t1", "MESSAGE": self.opening["id"], "NAME": "Algebra", "KIND": "Course",
                  "SUBJECT": "Algebra", "WORDS": "Class meets on Fridays.", "SECTION": "About", "FIELD": "Day",
                  "REASON": "Course schedule"}
        args = [values.get(word, word) for word in shlex.split(example)]
        code, _, error = self.run_cli(*args, actor="agent-b")
        self.assertEqual(code, 0, error)
        offers, = self.read("proposed", wiki)
        self.assertEqual(offers["groups"][0]["facts"][0]["new_page"]["name"], "Algebra")
        self.assertEqual(self.read("contents", wiki)[0]["items"], [])

    def test_guides_agree_on_discovery_filing_and_manager_fallback(self):
        guide, = self.read("guide")
        docs = Path(__file__).resolve().parents[1] / "docs"
        for reference in (cli.USAGE, (docs / "agent-cli.md").read_text()):
            self.assertIn("wiki list OUTCOME", reference)
        for text in (guide["guide"], (docs / "agent-guide.md").read_text()):
            words = " ".join(text.split())
            for step in ("wiki list OUTCOME", "wiki mine", "wiki show WIKI", "know propose WIKI TOPIC",
                         "--new-page", "wiki create TOPIC --name NAME --purpose keeps --asked-in MESSAGE",
                         "WIKI_NOT_ASKED", "Start a wiki:", "Keep as a note", "Add to <Wiki A>", "Add to <Wiki B>",
                         "Added to", "Offered to", "?topic=TOPIC&wiki=WIKI&page=PAGE"):
                self.assertIn(step, words, step)
