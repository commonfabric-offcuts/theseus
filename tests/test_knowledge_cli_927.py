from __future__ import annotations

import json
import sqlite3
from unittest.mock import patch

from aim_next import knowledge
from aim_next.contract import _json
from test_agent_verbs import AgentVerbCase


class KnowledgeCLICase(AgentVerbCase):
    def test_cli_sets_replaces_and_clears_the_outcome_research_agent(self):
        [first] = self.cli_rows("research-agent", "w1", "agent-b")
        self.assertEqual(self.committed(first), {
            "workspace_id": "w1", "previous_agent_id": None, "agent_id": "agent-b",
        })
        [replacement] = self.cli_rows("research-agent", "w1", "agent-a")
        self.assertEqual(self.committed(replacement)["previous_agent_id"], "agent-b")
        [cleared] = self.cli_rows("research-agent", "w1", "--clear")
        self.assertEqual(self.committed(cleared), {
            "workspace_id": "w1", "previous_agent_id": "agent-a", "agent_id": None,
        })
        for args in ((), ("agent-b", "--clear")):
            code, _, _ = self.run_cli("research-agent", "w1", *args)
            self.assertEqual(code, 2)

    def cli_rows(self, *args, **kwargs):
        code, output, error = self.run_cli("--json", *args, **kwargs)
        self.assertEqual(code, 0, (output, error))
        return [json.loads(line) for line in output.splitlines()]

    def add(self, subject, words, *, topic="t1", when=10):
        with patch.object(knowledge, "_now_ms", return_value=when):
            return self.committed(self.command("knowledge.add", {
                "subject": subject, "words": words, "sources": [],
            }, {"topic_id": topic}))["fact_id"]

    def other_topic(self, workspace, topic, team=()):
        self.committed(self.command("workspace.create", {
            "id": workspace, "title": workspace, "team": list(team),
        }))
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES (?,?,?,'owner',1)",
                       (topic, workspace, topic))

    def search(self, operation, *args, actor="agent-a"):
        rows = self.cli_rows("know", "search", "copper", "--operation", operation, *args, actor=actor)
        receipt = next(row for row in rows if row.get("kind") == "knowledge.recall")
        answer = next(row for row in rows if "items" in row)
        return receipt, answer

    def uses(self):
        return self.sql("SELECT fact_id,user_id,message_id,dossier_id FROM knowledge_uses ORDER BY rowid")

    def test_cli_adds_research_questions_and_links_and_reads_them(self):
        wiki = self.committed(self.command("wiki.create", {
            "name": "Research", "purpose": "learns", "keeper_id": "agent-b",
        }, {"topic_id": "t1"}))["wiki_id"]
        [created] = self.cli_rows("know", "questions", wiki, "--question", "Why?", "--question", "When?")
        questions = self.committed(created)["facts"]
        self.assertEqual(len(questions), 2)
        question = questions[0]["fact_id"]
        answer = self.add("Why", "The sourced explanation.")
        [linked] = self.cli_rows("know", "link", answer, "--answers", question)
        self.assertEqual(self.committed(linked)["fact_revision"], 2)
        [read] = self.cli_rows("know", "research", wiki)
        self.assertEqual({row["id"]: row["status"] for row in read["open_questions"]}[question], "answered")
        code, output, error = self.run_cli("know", "research", wiki)
        self.assertEqual(code, 0, error)
        self.assertIn("Open questions", output)
        self.assertIn("The sourced explanation.", output)
        [unlinked] = self.cli_rows("know", "link", answer, "--answers", question, "--off", "--expected", "2")
        self.assertEqual(self.committed(unlinked)["fact_revision"], 3)
        [read] = self.cli_rows("know", "research", wiki)
        self.assertEqual({row["id"]: row["status"] for row in read["open_questions"]}[question], "open")

    def test_cli_accepts_a_research_section_cursor_as_json(self):
        wiki = self.committed(self.command("wiki.create", {"name": "Research", "purpose": "learns"},
                                           {"topic_id": "t1"}))["wiki_id"]
        [started] = self.cli_rows("know", "questions", wiki, "--question", "Why?", "--question", "When?")
        self.committed(started)
        with patch("aim_next.research_wikis.HOME_LIMIT", 1):
            [first] = self.cli_rows("know", "research", wiki)
            [second] = self.cli_rows("know", "research", wiki, "--section", "open_questions", "--cursor",
                                     json.dumps(first["next_cursor"]["open_questions"]))
        self.assertTrue(first["partial"]["open_questions"])
        self.assertNotEqual(first["open_questions"][0]["id"], second["open_questions"][0]["id"])
        self.assertFalse(second["partial"]["open_questions"])
        self.assertNotIn("header", second)

    def test_cli_add_supersede_retire_and_reuse_the_search_projection(self):
        [added] = self.cli_rows("know", "add", "t1", "--subject", "Rotor",
                                "--sources", '[{"kind":"path","ref":"spec.md:4"}]',
                                "--kind", "decision", "-", stdin=b"Steel rotor")
        original = self.committed(added)["fact_id"]
        [replaced] = self.cli_rows("know", "supersede", original, "--expected", "1",
                                   "--subject", "Rotor", "Copper rotor")
        current = self.committed(replaced)["fact_id"]
        self.assertEqual(self.store.view("agent-a", "knowledge_fact", {"fact_id": original})["fact"]["sources"][0]["ref"],
                         "spec.md:4")
        self.assertEqual(self.sql("SELECT source_id FROM search_documents WHERE source='knowledge'"), [(current,)])
        receipt, answer = self.search("remember-rotor")
        self.assertEqual(self.committed(receipt)["matches"], [[current, 1]])
        self.assertEqual([(row["id"], row["kind"], row["words"]) for row in answer["items"]],
                         [(current, "decision", "Copper rotor")])
        self.assertNotIn("Copper rotor", _json(receipt))
        self.assertEqual(self.search("remember-rotor"), (receipt, answer))
        self.assertEqual(self.uses(), [(current, "agent-a", None, None)])
        uses = self.store.view("agent-a", "knowledge_fact", {"fact_id": current})["fact"]["used_by"]
        self.assertEqual([use["actor"]["id"] for use in uses], ["agent-a"])

        [retired] = self.cli_rows("know", "retire", current, "--expected", "1")
        self.assertEqual(self.committed(retired)["fact_revision"], 2)
        self.assertEqual(self.search("after-retire")[1]["items"], [])
        repeated, recovered = self.search("remember-rotor")
        self.assertEqual(repeated, receipt)
        self.assertEqual(recovered["items"], [])
        self.assertTrue(recovered["partial"])
        self.assertEqual(self.uses(), [(current, "agent-a", None, None)])

    def test_search_scope_limit_and_membership_at_recall_and_read_back(self):
        local = self.add("Local", "Copper bearing")
        self.other_topic("w2", "t2", ["agent-b"])
        second = self.add("Shared", "Copper blade", when=40, topic="t2")
        self.other_topic("w3", "t3")
        hidden = self.add("Private", "Copper spindle", when=50, topic="t3")
        # A topic participant can open t3 without gaining its Knowledge.
        self.committed(self.command("participation.set", {"actor_id": "agent-b", "present": True},
                                    {"topic_id": "t3"}, {"topic_revision": 1}))
        self.assertEqual(self.search("default")[1]["scope"], {"outcome": "w1"})
        code, _, problem = self.run_cli("know", "search", "copper", actor="agent-b")
        self.assertEqual(code, 2)
        self.assertIn("Choose --outcome or --all", problem)
        self.assertEqual([row["id"] for row in self.search("all-a", "--all")[1]["items"]], [local])
        all_b = self.search("all-b", "--all", actor="agent-b")[1]
        self.assertEqual([row["id"] for row in all_b["items"]], [second, local])
        limited = self.search("one", "--all", "--limit", "1", actor="agent-b")[1]
        self.assertTrue(limited["partial"])
        self.assertEqual([row["id"] for row in limited["items"]], [second])
        self.assertNotIn(hidden, [use[0] for use in self.uses()])
        self.assertEqual(len(self.uses()), 5)

        with sqlite3.connect(self.path) as db:
            db.execute("DELETE FROM workspace_members WHERE workspace_id='w2' AND actor_id='agent-b'")
        reread = self.search("all-b", "--all", actor="agent-b")[1]
        self.assertEqual([row["id"] for row in reread["items"]], [local])
        self.assertTrue(reread["partial"])
        self.assertEqual(len(self.uses()), 5)
        self.rejected(self.store.view("agent-a", "knowledge_recall", {"operation_id": "all-b"}), "NOT_FOUND")
        self.rejected(self.store.view("agent-b", "work_context", {"topic_id": "t3"}), "FORBIDDEN")

    def test_work_context_preserves_topic_scopes_and_uses_the_card_budget(self):
        pinned = self.add("Pinned", "Old fact")
        self.committed(self.command("knowledge.pin", {"pinned": True}, {"fact_id": pinned}, {"fact_revision": 1}))
        large = self.add("📚" * 500, "🧭" * 500, when=99)
        recent = [self.add("Recent", "📚" * 250, when=when) for when in range(20, 24)]
        retired = self.add("Retired", "Old words", when=100)
        self.committed(self.command("knowledge.retire", {}, {"fact_id": retired}, {"fact_revision": 1}))
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES ('t2','w1','Other','owner',1)")
        other = self.add("Other topic", "Different fact", topic="t2")

        result = self.store.view("agent-a", "work_context", {"topic_ids": ["t1", "t2"]})
        self.assertEqual(len(result["contexts"]), 1)
        topics = result["contexts"][0]["knowledge"]
        self.assertEqual([entry["topic_id"] for entry in topics], ["t1", "t2"])
        facts = topics[0]["facts"]
        self.assertEqual([row["id"] for row in facts], [pinned, recent[3], recent[2]])
        self.assertLessEqual(len(_json(facts).encode("utf-8")), 3072)
        self.assertNotIn(large, _json(facts))
        self.assertEqual([row["id"] for row in topics[1]["facts"]], [other])
        listing = self.store.view("agent-a", "knowledge", {"topic_id": "t1"})
        self.assertEqual(listing["in_context_count"], len(facts))
        [cli_context] = self.cli_rows("work-context", "--topic", "t1")
        self.assertEqual(cli_context["contexts"][0]["knowledge"], topics[:1])
        outcome = self.store.view("agent-a", "work_context", {"workspace_id": "w1"})
        self.assertNotIn("knowledge", outcome["contexts"][0])
        self.assertEqual(self.uses(), [])
