from __future__ import annotations

import json
import shlex

from test_agent_verbs import AgentVerbCase


class WikiAuthoringCLICase(AgentVerbCase):
    def checked(self, *argv, actor="agent-a"):
        code, text, error = self.run_cli("--json", *argv, actor=actor)
        self.assertEqual(code, 0, (text, error))
        return [json.loads(line) for line in text.splitlines()]

    def act(self, *argv, actor="agent-a"):
        receipt, = self.checked(*argv, actor=actor)
        return self.committed(receipt)

    def read(self, *argv, actor="agent-a"):
        result, = self.checked(*argv, actor=actor)
        return result

    def make_wiki(self, *flags):
        return self.act("wiki", "create", "t1", "--name", "Bicycles", "--purpose", "keeps", *flags)["wiki_id"]

    def add_page(self, wiki):
        return self.act("page", "new", "--wiki", wiki, "--name", "Kestrel touring bike", "--kind", "Bicycle")["page_id"]

    def test_cli_creates_wiki_settings_and_a_page_in_contents(self):
        wiki = self.make_wiki("--keeps", "Have, sold, and want", "--keeper", "agent-a", "--approve-first",
                              "--operation", "create-bicycle-wiki")
        self.assertEqual(self.make_wiki("--keeps", "Have, sold, and want", "--keeper", "agent-a", "--approve-first",
                                      "--operation", "create-bicycle-wiki"), wiki)
        saved = self.read("wiki", "show", wiki)["wiki"]
        self.assertEqual((saved["purpose"], saved["keeps"], saved["keeper_id"], saved["approve_first"]),
                         ("keeps", "Have, sold, and want", "agent-a", True))
        page = self.add_page(wiki)
        self.assertEqual([item["id"] for item in self.read("wiki", "contents", wiki)["items"]], [page])
        code, output, error = self.run_cli("page", "new", "t1", "--name", "Topic page", "--kind", "Bike")
        self.assertEqual(code, 0, (output, error))
        self.assertIn("saved page is topic-only", error)
        self.assertEqual([item["id"] for item in self.read("wiki", "contents", wiki)["items"]], [page])

    def test_unasked_agent_cannot_create_a_wiki(self):
        code, text, _ = self.run_cli("--json", "wiki", "create", "t1", "--name", "Unasked Wiki",
                                     "--purpose", "keeps", actor="agent-b")
        self.assertEqual(code, 2)
        rejected = json.loads(text)
        self.assertEqual(rejected["error"]["code"], "FORBIDDEN")
        self.assertEqual(self.sql("SELECT count(*) FROM knowledge_wikis"), [(0,)])

    def test_guide_places_a_dated_comment_fact(self):
        guide = self.read("wiki", "guide")["guide"]
        example = next(line.strip() for line in guide.splitlines() if '--field "You can"' in line)
        page = self.add_page(self.make_wiki())
        fact = self.act("know", "add", "t1", "--subject", "Harbor survey",
                        "Send comments to the survey desk.")
        values = {"FACT": fact["fact_id"], "PAGE": page, "SECTION": "Dates",
                  "YYYY-MM-DD": "2030-01-12", "REVISION": str(fact["fact_revision"])}
        self.act(*(values.get(word, word) for word in shlex.split(example)))
        result = self.read("page", "show", page)
        self.assertEqual([(entry["field"], entry["date_ms"]) for entry in result["items"]],
                         [("You can", 1894406400000)])

    def test_guide_moves_one_sourced_notebook_passage_to_the_right_wiki_page(self):
        guide = self.read("wiki", "guide")["guide"]
        code, words, error = self.run_cli("wiki", "guide")
        self.assertEqual(code, 0, error)
        self.assertEqual(words.strip(), guide)
        for command in ("wiki create", "page new --wiki", "wiki contents", "know propose",
                        "note read", "Facts for the front page go on Home."):
            self.assertIn(command, guide)
        wiki = self.make_wiki("--approve-first")
        page = self.add_page(wiki)
        self.committed(self.memory(item="bicycle-notes", body="I think the Kestrel dates from 1994.\nIt needs paint."))
        proposal = self.act("know", "propose", wiki, "t1", "--note", "bicycle-notes",
                            "--quote", "I think the Kestrel dates from 1994.",
                            "--subject", "Kestrel touring bike", "--words", "The owner thinks it dates from 1994.",
                            "--why", "File an estimate from the owner", "--page", page,
                            "--section", "Details", "--field", "Year", "--value", "1994 (guess)")
        self.assertEqual(self.read("page", "show", page)["items"], [])
        self.committed(self.command("knowledge.record_proposed", {
            "facts": [{"fact_id": proposal["fact_id"], "fact_revision": proposal["fact_revision"]}],
        }, {"wiki_id": wiki}))
        fact, = self.read("page", "show", page)["items"]
        self.assertEqual(fact["value"], "1994 (guess)")
        self.assertEqual((fact["source"]["kind"], fact["source"]["ref"],
                          fact["source"]["revision"], fact["source"]["line_start"]),
                         ("page", "bicycle-notes", 1, 1))

    def test_non_chart_authoring_preserves_dates_and_from_names(self):
        wiki = self.make_wiki()
        page = self.add_page(wiki)
        source = json.dumps([{"kind": "message", "ref": self.opening["id"]}])
        fact = self.act("know", "add", "t1", "--subject", "Paint", "--sources", source, "The paint arrived.")
        placed = self.act("fact", "place", fact["fact_id"], "--page", page, "--section", "History",
                          "--field", "Event", "--expected", "1", "--date", "2026-06-16")
        self.assertEqual(placed["fact_id"], fact["fact_id"])
        self.checked("page", "view", page, "--section", "History", "--kind", "timeline")
        timeline, = self.read("page", "view", page, "--section", "History", "--wiki", wiki)["items"]
        self.assertEqual((timeline["date_ms"], timeline["fact_id"]), (1781568000000, fact["fact_id"]))
        code, text, error = self.run_cli("page", "show", page)
        self.assertEqual(code, 0, error)
        self.assertIn("History · 2026-06-16 · message " + self.opening["id"], text)
        task = self.act("task", "add", page, "--section", "Someday", "--subject", "Paint", "--from",
                        "Bicycle painter", "--sources", source, "Paint the bike green or strip it to bare steel.")
        self.assertEqual(task["from_name"], "Bicycle painter")
        code, text, error = self.run_cli("page", "show", page)
        self.assertEqual(code, 0, error)
        self.assertIn("· Task · Paint the bike green or strip it to bare steel.", text)
        self.checked("page", "view", page, "--section", "Someday", "--kind", "checklist")
        task_row, = self.read("page", "view", page, "--section", "Someday", "--wiki", wiki)["items"]
        self.assertEqual(task_row["from_name"], "Bicycle painter")
        proposed = self.act("know", "propose", wiki, "t1", "--message", self.opening["id"],
                            "--subject", "Paint", "--words", "The shop will review it on June 17.",
                            "--why", "Keep the appointment", "--page", page, "--section", "History",
                            "--field", "Event", "--date", "2026-06-17")
        self.committed(self.command("knowledge.record_proposed", {
            "facts": [{"fact_id": proposed["fact_id"], "fact_revision": proposed["fact_revision"]}],
        }, {"wiki_id": wiki}))
        events = self.read("page", "view", page, "--section", "History", "--wiki", wiki)["items"]
        self.assertEqual([event["date_ms"] for event in events], [1781568000000, 1781654400000])
