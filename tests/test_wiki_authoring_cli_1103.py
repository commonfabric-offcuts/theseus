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
        code, words, error = self.run_cli("wiki", "show", wiki)
        self.assertEqual(code, 0, error)
        self.assertIn("Ask before recording", words.splitlines()[1])
        self.assertIn(f"know propose {wiki} t1", words.splitlines()[1])
        code, output, error = self.run_cli("page", "new", "--wiki", wiki,
                                           "--name", "Kestrel touring bike", "--kind", "Bicycle")
        self.assertEqual(code, 2, (output, error))
        self.assertIn("know propose WIKI TOPIC", error)
        page = self.committed(self.command("knowledge.wiki_page_create", {
            "name": "Kestrel touring bike", "kind": "Bicycle", "allow_duplicate": False,
            "instructions": "", "attachments": [], "photo_ref": None,
        }, {"wiki_id": wiki}))["page_id"]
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
                        "note read", "Facts for the front page go on Home.", "Ask before recording",
                        "Put the one-sentence answer on the first line, details below.",
                        "On a concept page, file each claim in Evidence with `--field Strength --value Strong`, "
                        "or Moderate or Early."):
            self.assertIn(command, guide)
        wiki = self.make_wiki("--approve-first")
        self.committed(self.memory(item="bicycle-notes", body="I think the Kestrel dates from 1994.\nIt needs paint."))
        proposal = self.act("know", "propose", wiki, "t1", "--note", "bicycle-notes",
                            "--quote", "I think the Kestrel dates from 1994.",
                            "--subject", "Kestrel touring bike", "--words", "The owner thinks it dates from 1994.",
                            "--why", "File an estimate from the owner", "--new-page", "Kestrel touring bike",
                            "--page-kind", "Bicycle", "--section", "Details", "--field", "Year",
                            "--value", "1994 (guess)")
        self.assertEqual(self.read("wiki", "contents", wiki)["items"], [])
        self.committed(self.command("knowledge.record_proposed", {
            "facts": [{"fact_id": proposal["fact_id"], "fact_revision": proposal["fact_revision"]}],
        }, {"wiki_id": wiki}))
        page, = self.read("wiki", "contents", wiki)["items"]
        self.assertEqual(page["name"], "Kestrel touring bike")
        fact, = self.read("page", "show", page["id"])["items"]
        self.assertEqual(fact["value"], "1994 (guess)")
        self.assertEqual((fact["source"]["kind"], fact["source"]["ref"],
                          fact["source"]["revision"], fact["source"]["line_start"]),
                         ("page", "bicycle-notes", 1, 1))

    def test_wiki_check_counts_only_the_opening_answers_first_line(self):
        wiki = self.act("wiki", "create", "t1", "--name", "Station research", "--purpose", "learns")["wiki_id"]
        self.assertIsNone(self.read("wiki", "check", wiki)["opening_answer"])
        questions = self.act("know", "questions", wiki, "--question", "When does it open?",
                             "--question", "What is there?")["facts"]
        opening, later = (question["fact_id"] for question in questions)
        unchecked = self.read("wiki", "check", wiki)["opening_answer"]
        self.assertEqual(unchecked["question_id"], opening)
        self.assertIsNone(unchecked["fact_id"])

        changed = self.act("know", "supersede", opening, "--subject", "When can we visit?",
                           "--expected", "1", "When can we visit?")["fact_id"]
        short_line = "📍" * 159 + "."
        answer = self.act("know", "add", "t1", "--subject", "Station opening",
                          short_line + "\n" + "More detail. " * 18)["fact_id"]
        self.act("know", "link", answer, "--answers", changed)
        check = self.read("wiki", "check", wiki)["opening_answer"]
        self.assertEqual(check, {"question_id": changed, "fact_id": answer, "first_line_characters": 160,
                                 "limit": 160, "fits": True})

        longer = self.act("know", "supersede", answer, "--subject", "Station opening",
                          "--expected", "2", "📍" + short_line + "\nShorter details.")["fact_id"]
        check = self.read("wiki", "check", wiki)["opening_answer"]
        self.assertEqual((check["fact_id"], check["first_line_characters"], check["fits"]), (longer, 161, False))
        code, words, error = self.run_cli("wiki", "check", wiki)
        self.assertEqual(code, 0, error)
        self.assertIn("first line 161 characters", words)
        self.assertIn("Put the one-sentence answer on the first line, details below.", words)

        self.committed(self.command("knowledge.pin", {"pinned": True}, {"fact_id": later}, {"fact_revision": 1}))
        self.assertEqual(self.read("wiki", "check", wiki)["opening_answer"]["question_id"], later)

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
