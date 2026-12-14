from __future__ import annotations

import json
from unittest.mock import patch

from aim_next.contract import LIMITS
from test_agent_verbs import AgentVerbCase


class WikiAuthoringCLICase(AgentVerbCase):
    def lines(self, *argv):
        code, text, error = self.run_cli("--json", *argv)
        self.assertEqual(code, 0, (text, error))
        return [json.loads(line) for line in text.splitlines()]

    def act(self, *argv):
        receipt, = self.lines(*argv)
        return self.committed(receipt)

    def read(self, *argv):
        result, = self.lines(*argv)
        return result

    def field_fact(self, page, subject, words, section, field, *flags, unchecked=None):
        source = json.dumps([{"kind": "message", "ref": self.opening["id"]}])
        extra = ("--unchecked", unchecked) if unchecked is not None else ()
        fact = self.act("know", "add", "t1", "--subject", subject, "--sources", source, *extra, words)
        return self.act("fact", "place", fact["fact_id"], "--page", page, "--field", field,
                        "--section", section, "--expected", "1", *flags)["fact_id"]

    def test_guide_builds_a_page_with_no_check_findings(self):
        guide = self.read("wiki", "guide")["guide"]
        for command in ("wiki contents", "know add", "fact place", "page view", "know propose", "task add", "wiki check"):
            self.assertIn(command, guide)
        wiki = self.committed(self.command("wiki.create", {
            "name": "Field journal", "keeper_id": "agent-a", "purpose": "keeps",
        }, {"topic_id": "t1"}))["wiki_id"]

        proposed = self.act("know", "propose", wiki, "t1", "--message", self.opening["id"],
                            "--subject", "Kickoff", "--words", "The team began work.",
                            "--why", "Project record", "--new-page", "Project", "--page-kind", "Project",
                            "--section", "Milestones", "--field", "Event", "--value", "Kickoff", "--date", "2027-01-15")
        self.committed(self.command("knowledge.record_proposed", {
            "facts": [{"fact_id": proposed["fact_id"], "fact_revision": proposed["fact_revision"]}],
        }, {"wiki_id": wiki}))
        contents = self.read("wiki", "contents", wiki)
        page, = [row["id"] for row in contents["items"]]

        review = self.field_fact(page, "Review", "The team reviewed progress.", "Milestones", "Event",
                                 "--value", "Review", "--date", "2027-02-12")
        timeline = self.lines("page", "view", page, "--section", "Milestones", "--kind", "timeline")
        self.assertEqual(self.committed(timeline[0])["view"], timeline[1]["view"])
        rows = self.read("page", "view", page, "--section", "Milestones", "--wiki", wiki)["items"]
        self.assertEqual([row["fact_id"] for row in rows], [proposed["fact_id"], review])
        self.assertLess(rows[0]["date_ms"], rows[1]["date_ms"])
        first = self.read("page", "view", page, "--section", "Milestones", "--wiki", wiki, "--limit", "1")
        resumed = self.read("page", "view", page, "--section", "Milestones", "--wiki", wiki,
                            "--cursor", json.dumps(first["next_cursor"]))
        self.assertEqual(first["items"] + resumed["items"], rows)

        task = self.act("task", "add", page, "--section", "Supplies", "--subject", "Sample",
                        "--from", "Casey Lane", "Get the sample.")
        self.assertIsNone(task["owner_id"])
        self.assertEqual(task["from_name"], "Casey Lane")
        self.lines("page", "view", page, "--section", "Supplies", "--kind", "checklist")
        checklist = self.read("page", "view", page, "--section", "Supplies", "--wiki", wiki)
        self.assertEqual([(row["fact_id"], row["from_name"]) for row in checklist["items"]],
                         [(task["fact_id"], "Casey Lane")])
        self.assertFalse(any(self.read("wiki", "check", page)["counts"].values()))
        code, shown, error = self.run_cli("page", "show", page)
        self.assertEqual(code, 0, error)
        self.assertIn("Milestones · 2027-01-15 · message " + self.opening["id"], shown)
        self.assertIn("Milestones · 2027-02-12 · message " + self.opening["id"], shown)

    def test_check_finds_all_five_problems_and_pages_current_facts(self):
        page = self.act("page", "new", "t1", "--name", "Project", "--kind", "Project")["page_id"]
        self.field_fact(page, "Price", "The original estimate is $200.", "Costs", "Price", "--value", "Estimate by 2027-05")
        self.field_fact(page, "Visit", "He visited on 14 February 2027.", "Dates", "Visit")
        self.field_fact(page, "Return", "He returned in 2027-05.", "Dates", "Visit")
        self.field_fact(page, "Note", "The identity is not confirmed.", "Notes", "Note",
                        "--value", "A short word " * 5, unchecked="  	")
        self.field_fact(page, "Other", "The identity is not verified.", "Notes", "Note",
                        unchecked="Source has not responded")
        retired = self.field_fact(page, "Old", "The quote was unconfirmed.", "Notes", "Old")
        self.act("know", "retire", retired, "--expected", "2")
        with patch.dict(LIMITS, {"summary_utf8_bytes": 1100}):
            self.assertIsNotNone(self.read("page", "show", page)["next_cursor"])
            self.assertEqual(self.read("wiki", "check", page)["counts"], {
                "long_values": 1, "dates_in_words": 2, "amounts_in_words": 1,
                "single_use_fields": 1, "uncertainty_in_words": 1,
            })
        code, _, error = self.run_cli("wiki", "check", page, actor="outsider")
        self.assertEqual(code, 2)
        self.assertIn("FORBIDDEN", error)

    def test_page_view_settings_read_and_exact_retry_work_without_a_wiki(self):
        page = self.act("page", "new", "t1", "--name", "Project", "--kind", "Project")["page_id"]
        view = ("page", "view", page, "--section", "Summary")
        self.assertIsNone(self.read(*view)["view"])
        first = self.lines(*view, "--kind", "table", "--column", "Price", "--operation", "set-table")
        self.assertEqual(first, self.lines(*view, "--kind", "table", "--column", "Price", "--operation", "set-table"))
        self.assertEqual(self.read(*view)["view"]["columns"], ["Price"])

        code, _, error = self.run_cli(*view, "--kind", "checklist")
        self.assertEqual(code, 2)
        self.assertIn("REVISION_CONFLICT", error)
        second = self.lines(*view, "--kind", "checklist", "--expected", "1")
        self.assertEqual(second[1]["view"]["view_revision"], 2)
        self.assertEqual(self.read(*view)["view"]["kind"], "checklist")
        code, retry, error = self.run_cli(*view, "--kind", "table", "--column", "Price", "--operation", "set-table")
        self.assertEqual(code, 0, error)
        self.assertIn("returned revision 1", retry)
        self.assertIn("checklist · revision 2", retry)

    def test_from_name_is_plain_text_and_survives_task_correction(self):
        page = self.act("page", "new", "t1", "--name", "Project", "--kind", "Project")["page_id"]
        task = self.act("task", "add", page, "--section", "Supplies", "--subject", "Sample",
                        "--from", "  Casey  Lane  ", "--date", "1970-01-01", "Get the sample.")
        self.assertEqual((task["owner_id"], task["date_ms"]), (None, 0))
        self.assertEqual(self.sql("SELECT rel,target_kind,target_id FROM knowledge_links WHERE fact_id=?", (task["fact_id"],)),
                         [("task_from", "name", "Casey Lane")])
        replacement = self.act("know", "supersede", task["fact_id"], "--expected", "1",
                               "--subject", "Sample", "Get the blue sample.")
        self.lines("page", "view", page, "--section", "Supplies", "--kind", "checklist")
        answer = self.store.view("agent-a", "knowledge_page_view", {"page_id": page, "section": "Supplies"})
        self.assertEqual([(row["fact_id"], row["date_ms"], row["from_name"]) for row in answer["items"]],
                         [(replacement["fact_id"], 0, "Casey Lane")])
