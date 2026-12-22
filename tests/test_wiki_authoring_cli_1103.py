from __future__ import annotations

import json
import shlex
from contextlib import redirect_stdout
from io import StringIO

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

    def owner_enables_approval(self, wiki):
        current = self.read("wiki", "show", wiki)
        self.committed(self.command("wiki.update", {"approve_first": True}, {"wiki_id": wiki},
                                    {"topic_revision": current["topic_revision"]}))

    def add_page(self, wiki):
        return self.act("page", "new", "--wiki", wiki, "--name", "Kestrel touring bike", "--kind", "Bicycle")["page_id"]

    def owner_page(self, wiki):
        return self.committed(self.command("knowledge.wiki_page_create", {
            "name": "Kestrel touring bike", "kind": "Bicycle", "allow_duplicate": False,
            "instructions": "", "attachments": [], "photo_ref": None,
        }, {"wiki_id": wiki}))["page_id"]

    def guide_example(self, guide, prefix, contains=""):
        lines = [line.strip() for line in guide.splitlines() if line.strip().startswith(prefix) and contains in line]
        self.assertTrue(lines, f"Missing guide example for {prefix} {contains}")
        return shlex.split(lines[0])

    def test_only_a_person_can_enable_approval_with_a_valid_request_or_as_manager(self):
        request = self.committed(self.command("message.post", {
            "body": "Create a Wiki for bicycles.", "addressees": ["agent-b"], "intent": "ask",
        }, {"topic_id": "t1"}))["message_id"]
        for actor, flags in (("agent-a", ()), ("agent-b", ("--asked-in", request))):
            with self.subTest(actor=actor):
                args = ("wiki", "create", "t1", "--name", "Bicycles", "--purpose", "keeps", *flags)
                code, text, error = self.run_cli("--json", *args, "--approve-first", actor=actor)
                self.assertEqual(code, 2, (text, error))
                refused = json.loads(text)
                self.rejected(refused, "FORBIDDEN")
                for words in ("Only a person", "Wiki settings", "know add", "page new", "fact place", "task add"):
                    self.assertIn(words, refused["error"]["message"])
                wiki = self.act(*args, actor=actor)["wiki_id"]
                self.act("page", "new", "--wiki", wiki, "--name", actor, "--kind", "Bicycle", actor=actor)

    def test_wiki_create_help_and_guide_leave_approval_to_people(self):
        with redirect_stdout(StringIO()) as output, self.assertRaises(SystemExit) as exit_status:
            self.run_cli("wiki", "create", "--help")
        self.assertEqual(exit_status.exception.code, 0)
        self.assertIn("--asked-in", output.getvalue())
        self.assertNotIn("--approve-first", output.getvalue())
        guide = self.read("wiki", "guide")["guide"]
        self.assertNotIn("--approve-first", guide)
        self.assertIn("Only a person", guide)
        self.assertIn("Wiki settings", guide)

    def test_cli_creates_wiki_settings_and_a_page_in_contents(self):
        wiki = self.make_wiki("--keeps", "Have, sold, and want", "--keeper", "agent-a",
                              "--operation", "create-bicycle-wiki")
        self.assertEqual(self.make_wiki("--keeps", "Have, sold, and want", "--keeper", "agent-a",
                                      "--operation", "create-bicycle-wiki"), wiki)
        self.owner_enables_approval(wiki)
        saved = self.read("wiki", "show", wiki)["wiki"]
        self.assertEqual((saved["purpose"], saved["keeps"], saved["keeper_id"], saved["approve_first"]),
                         ("keeps", "Have, sold, and want", "agent-a", True))
        code, words, error = self.run_cli("wiki", "show", wiki)
        self.assertEqual(code, 0, error)
        self.assertIn("Recording: ask first", words.splitlines()[1])
        self.assertIn("If proposed, a person records", words.splitlines()[1])
        self.assertNotIn("know add", words)
        self.assertIn(f"know propose {wiki} t1", words.splitlines()[1])
        code, output, error = self.run_cli("page", "new", "--wiki", wiki,
                                           "--name", "Kestrel touring bike", "--kind", "Bicycle")
        self.assertEqual(code, 2, (output, error))
        self.assertIn("know propose WIKI TOPIC", error)
        page = self.owner_page(wiki)
        self.assertEqual([item["id"] for item in self.read("wiki", "contents", wiki)["items"]], [page])
        code, output, error = self.run_cli("page", "new", "t1", "--name", "Topic page", "--kind", "Bike")
        self.assertEqual(code, 0, (output, error))
        self.assertIn("saved page is topic-only", error)
        self.assertEqual([item["id"] for item in self.read("wiki", "contents", wiki)["items"]], [page])

    def test_wiki_show_names_direct_recording_and_its_topic(self):
        wiki = self.make_wiki("--keeps", "Keep dates and paint colors.")
        self.assertFalse(self.read("wiki", "show", wiki)["wiki"]["approve_first"])
        code, words, error = self.run_cli("wiki", "show", wiki)
        self.assertEqual(code, 0, error)
        self.assertEqual(words.splitlines()[1], "Recording: the keeper records directly")
        self.assertIn("know add t1", words)
        self.assertIn("fact place", words)
        self.assertNotIn("know propose", words)
        self.assertIn("Keep dates and paint colors.", words)

    def test_guide_files_owner_and_notebook_facts_directly(self):
        guide = self.read("wiki", "guide")["guide"]
        wiki = self.make_wiki("--keeper", "agent-a")
        page = self.add_page(wiki)
        statement = "My Kestrel is from 1990."
        message = self.committed(self.command("message.post", {"body": statement}, {"topic_id": "t1"}))["message_id"]
        note = "The frame is red."
        self.committed(self.memory(item="bicycle-notes", body=note))
        place = self.guide_example(guide, "fact place FACT ", "--value VALUE")
        for kind, token, ref, words, field, value in (
            ("message", "MESSAGE", message, statement, "Year", "1990"),
            ("page", "ITEM", "bicycle-notes", note, "Color", "Red"),
        ):
            with self.subTest(kind=kind):
                add = self.guide_example(guide, "know add TOPIC ", f'"kind":"{kind}"')
                values = {"TOPIC": "t1", "SUBJECT": "Kestrel", "WORDS": words}
                fact = self.act(*(values.get(word, word.replace(token, ref)) for word in add))
                self.assertNotIn(fact["fact_id"], [row["fact_id"] for row in self.read("page", "show", page)["items"]])
                values = {"FACT": fact["fact_id"], "REVISION": str(fact["fact_revision"]), "PAGE": page,
                          "SECTION": "About", "FIELD": field, "VALUE": value}
                self.act(*(values.get(word, word) for word in place))
                row, = [row for row in self.read("page", "show", page)["items"] if row["fact_id"] == fact["fact_id"]]
                self.assertEqual((row["field"], row["value"], row["source"]["kind"], row["source"]["ref"]),
                                 (field, value, kind, ref))
        self.assertEqual(self.read("wiki", "proposed", wiki)["groups"], [])

    def test_keeper_adds_and_places_a_sourced_open_question_directly(self):
        wiki = self.make_wiki("--keeper", "agent-a")
        page = self.add_page(wiki)
        words = "When was the Kestrel built?"
        message = self.committed(self.command("message.post", {"body": words}, {"topic_id": "t1"}))["message_id"]
        guide = self.read("wiki", "guide")["guide"]
        add = self.guide_example(guide, "know add TOPIC ", "--kind question")
        values = {"TOPIC": "t1", "SUBJECT": "Kestrel", "WORDS": words,
                  "JSON": json.dumps([{"kind": "message", "ref": message}])}
        question = self.act(*(values.get(word, word) for word in add))
        place = self.guide_example(guide, "fact place FACT ", "--field FIELD --expected REVISION")
        values = {"FACT": question["fact_id"], "PAGE": page, "SECTION": "About",
                  "FIELD": "Year", "REVISION": str(question["fact_revision"])}
        self.act(*(values.get(word, word) for word in place))
        row, = self.read("page", "show", page)["items"]
        self.assertEqual((row["fact_id"], row["kind"], row["words"], row["source"]["ref"]),
                         (question["fact_id"], "question", words, message))
        self.assertEqual(self.read("wiki", "proposed", wiki)["groups"], [])

    def test_guide_offers_an_agent_estimate_when_the_wiki_asks_first(self):
        wiki = self.make_wiki()
        self.owner_enables_approval(wiki)
        page = self.owner_page(wiki)
        words = "The frame details suggest 1990."
        message = self.committed(self.command("message.post", {"body": words}, {"topic_id": "t1"},
                                              actor="agent-a"))["message_id"]
        guide = self.read("wiki", "guide")["guide"]
        offer = self.guide_example(guide, "know propose WIKI TOPIC ", "--message MESSAGE")
        values = {"WIKI": wiki, "TOPIC": "t1", "MESSAGE": message, "SUBJECT": "Kestrel", "WORDS": words,
                  "PAGE": page, "SECTION": "About", "FIELD": "Year", "REASON": "The model year needs review."}
        fact = self.act(*(values.get(word, word) for word in offer))
        self.assertEqual(fact["state"], "proposed")
        group, = self.read("wiki", "proposed", wiki)["groups"]
        self.assertEqual([entry["fact_id"] for entry in group["facts"]], [fact["fact_id"]])
        self.assertEqual(self.read("page", "show", page)["items"], [])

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
                        "Recording: the keeper records directly", "Recording: ask first",
                        "Check the returned state", "If it is proposed", "Verify any current fact",
                        "plain Ask", "Recorded", "page show PAGE",
                        "Put the one-sentence answer on the first line, details below.",
                        "On a concept page, file each claim in Evidence with `--field Strength --value Strong`, "
                        "or Moderate or Early."):
            self.assertIn(command, guide)
        wiki = self.make_wiki()
        self.owner_enables_approval(wiki)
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

    def test_timeline_clock_inputs_and_page_readback(self):
        wiki = self.make_wiki()
        page = self.add_page(wiki)
        source = json.dumps([{"kind": "message", "ref": self.opening["id"]}])
        fact = self.act("know", "add", "t1", "--subject", "Arrival", "--sources", source, "At the dock")
        self.act("fact", "place", fact["fact_id"], "--page", page, "--section", "Trip",
                 "--field", "Event", "--expected", "1", "--date", "2027-06-11T15:30")
        self.act("task", "add", page, "--section", "Trip", "--subject", "Check in",
                 "--sources", source, "--date", "2027-06-11T00:00", "Check in at the desk")
        offer = self.act("know", "propose", wiki, "t1", "--message", self.opening["id"],
                         "--subject", "Boarding", "--words", "Board at the pier", "--why", "Trip plan",
                         "--page", page, "--section", "Trip", "--field", "Event", "--date", "2027-06-11T08:10")
        self.committed(self.command("knowledge.record_proposed", {
            "facts": [{"fact_id": offer["fact_id"], "fact_revision": offer["fact_revision"]}],
        }, {"wiki_id": wiki}))
        self.checked("page", "view", page, "--section", "Trip", "--kind", "timeline")
        rows = self.read("page", "view", page, "--section", "Trip", "--wiki", wiki)["items"]
        self.assertEqual([row["date_ms"] for row in rows], [1812672000000, 1812701400000, 1812727800000])
        code, text, error = self.run_cli("page", "show", page)
        self.assertEqual(code, 0, error)
        for when in ("2027-06-11", "2027-06-11 08:10", "2027-06-11 15:30"):
            self.assertIn(f"Trip · {when} ·", text)

    def test_wiki_date_rejects_zones_seconds_and_invalid_calendar_or_clock(self):
        for when in ("2027-06-11T08:10Z", "2027-06-11T08:10+02:00", "2027-06-11T08:10-08:00",
                     "2027-06-11T08:10:00", "2027-06-11T24:00", "2027-06-11T25:00", "2027-06-11T08:60",
                     "2027-06-11T8:10", "2027-06-11 08:10", "2027-02-29T08:10", "1969-12-31T23:59"):
            with self.subTest(when=when):
                code, text, error = self.run_cli("task", "add", "page", "--section", "Trip",
                                                 "--subject", "Check in", "--date", when, "At the desk")
                self.assertEqual(code, 2)
                self.assertIn("YYYY-MM-DDTHH:MM", text + error)
                self.assertNotIn(when, text + error)
        self.assertEqual(self.saved(), [])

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

    def place_quality_fact(self, page, subject, words, field, value, *flags, unchecked=None):
        uncertainty = ("--unchecked", unchecked) if unchecked else ()
        fact = self.act("know", "add", "t1", "--subject", subject, *uncertainty, words)
        return self.act("fact", "place", fact["fact_id"], "--page", page, "--section", "Findings",
                        "--field", field, "--value", value, "--expected", "1", *flags)

    def test_chart_cli_saves_field_and_unit_and_reads_dated_offers(self):
        wiki = self.make_wiki()
        page = self.add_page(wiki)
        recorded = self.place_quality_fact(page, "Repair shop", "The first quote.", "Price", "$25",
                                          "--date", "2030-01-11")
        offer = self.act("know", "propose", wiki, "t1", "--message", self.opening["id"],
                         "--subject", "Repair shop", "--words", "A newer quote.", "--why", "Track the quote",
                         "--page", page, "--section", "Findings", "--field", "Price", "--value", "$35",
                         "--date", "2030-01-12")
        setting_command = ("page", "view", page, "--section", "Findings")
        _, read_back = self.checked(*setting_command, "--kind", "chart", "--field", "Price", "--expected-unit", "$")
        self.assertEqual(read_back["view"]["filter"], {"field": "Price"})
        self.assertEqual(read_back["view"]["expected_unit"], "$")
        first = self.read(*setting_command, "--wiki", wiki, "--limit", "1")
        second = self.read(*setting_command, "--wiki", wiki, "--cursor", json.dumps(first["next_cursor"]))
        self.assertEqual([(point["fact_id"], point["amount"], point["proposed"])
                          for point in first["items"] + second["items"]],
                         [(recorded["fact_id"], 25, False), (offer["fact_id"], 35, True)])
        unitless = ("page", "view", page, "--section", "Quantities")
        self.checked(*unitless, "--kind", "chart", "--field", "Count", "--expected-unit", "")
        self.assertEqual(self.read(*unitless)["view"]["expected_unit"], "")
        code, _, error = self.run_cli(*unitless, "--kind", "table", "--field", "Count")
        self.assertEqual(code, 2)
        self.assertIn("with --kind chart", error)

    def test_records_wiki_check_counts_current_fact_quality(self):
        wiki = self.make_wiki()
        page = self.add_page(wiki)
        self.place_quality_fact(page, "Bicycles", "A draft quote.", "Price",
                                "The shop quoted $25 on April 13. " + "More detail. " * 10)
        self.place_quality_fact(page, "Bicycles", "The opening was not confirmed.", "Status", "Open")
        self.place_quality_fact(page, "Bicycles", "Another source says otherwise.", "Status", "Closed")
        self.place_quality_fact(page, "Bicycles", "The source has not yet confirmed the weight.",
                                "Weight", "25 kg", unchecked="Waiting for the scale record")
        check = self.read("wiki", "check", page)
        self.assertEqual(check["wiki_id"], wiki)
        self.assertEqual(check["counts"], {
            "long_values": 1, "dates_in_prose": 1, "amounts_in_prose": 1, "fields_used_once": 2,
            "unconfirmed_in_words": 1,
        })
        code, output, error = self.run_cli("wiki", "check", page, "--wiki", wiki)
        self.assertEqual(code, 0, error)
        self.assertIn("Fields used once · 2", output)

    def test_learns_wiki_check_pages_questions_and_reaches_zero_after_shaping(self):
        from unittest.mock import patch

        wiki = self.act("wiki", "create", "t1", "--name", "Station research", "--purpose", "learns")["wiki_id"]
        opening = self.act("know", "questions", wiki, "--question", "When does it open?",
                           "--question", "Is admission free?", "--question", "Is it accessible?")
        page = opening["home_page_id"]
        first, second, third = [question["fact_id"] for question in opening["facts"]]
        short_line = "📍" * 159 + "."
        long = self.act("know", "add", "t1", "--subject", "Station opening", "📍" + short_line)
        long_link = self.act("know", "link", long["fact_id"], "--answers", second)
        short = self.act("know", "add", "t1", "--subject", "Accessibility",
                         short_line + "\n" + ("Details on a second line. " * 12))
        self.act("know", "link", short["fact_id"], "--answers", third)

        broad = self.place_quality_fact(page, "STATION research", "The report covers several places.", "Status", "Open")
        self.place_quality_fact(page, "North station", "The entrance opened.", "Status", "Open")
        conflict = self.place_quality_fact(page, "North station", "The south door remains closed.", "Status", "Closed")
        self.place_quality_fact(page, "South station", "There are spaces by the gate.", "Parking", "By the gate")
        with patch("aim_next.research_wikis.HOME_LIMIT", 1):
            check = self.read("wiki", "check", page)["counts"]
        self.assertEqual(check["opening_questions_without_short_answer"], 2)
        self.assertEqual(check["subjects_named_for_wiki"], 1)
        self.assertEqual(check["subjects_with_conflicting_status"], 1)
        self.assertEqual(check["fields_used_once"], 0)

        self.act("know", "retire", broad["fact_id"], "--expected", str(broad["fact_revision"]))
        self.committed(self.command("knowledge.mark_wrong", {}, {"fact_id": conflict["fact_id"]},
                                    {"fact_revision": conflict["fact_revision"]}))
        self.act("know", "supersede", long["fact_id"], "--subject", "Station opening",
                 "--expected", str(long_link["fact_revision"]), "Free on weekdays.\nSee the notes.")
        brief = self.act("know", "add", "t1", "--subject", "Opening", "The doors open Monday.")
        self.act("know", "link", brief["fact_id"], "--answers", first)
        with patch("aim_next.research_wikis.HOME_LIMIT", 1):
            shaped = self.read("wiki", "check", page)["counts"]
        self.assertEqual(set(shaped.values()), {0})

    def test_research_wiki_check_requires_text_on_the_first_line(self):
        wiki = self.act("wiki", "create", "t1", "--name", "Station research", "--purpose", "learns")["wiki_id"]
        opening = self.act("know", "questions", wiki, "--question", "When do doors open?",
                           "--question", "When do gates open?")
        for question, words in zip(opening["facts"], ("\nThe doors open Monday.", "   \nThe gates open Tuesday.")):
            answer = self.act("know", "add", "t1", "--subject", "Opening hours", words)
            self.act("know", "link", answer["fact_id"], "--answers", question["fact_id"])

        result = self.read("wiki", "check", opening["home_page_id"])
        self.assertEqual(result["counts"]["opening_questions_without_short_answer"], 2)

    def test_research_wiki_check_counts_a_contested_opening_answer(self):
        wiki = self.act("wiki", "create", "t1", "--name", "Station research", "--purpose", "learns")["wiki_id"]
        opening = self.act("know", "questions", wiki, "--question", "When does it open?")
        answer = self.act("know", "add", "t1", "--subject", "Opening hours", "The doors open Monday.")
        linked = self.act("know", "link", answer["fact_id"], "--answers", opening["facts"][0]["fact_id"])
        page = opening["home_page_id"]
        count_key = "opening_questions_without_short_answer"
        self.assertEqual(self.read("wiki", "check", page)["counts"][count_key], 0)

        self.committed(self.command("knowledge.mark_wrong", {}, {"fact_id": answer["fact_id"]},
                                    {"fact_revision": linked["fact_revision"]}))
        self.assertEqual(self.read("wiki", "check", page)["counts"][count_key], 1)

    def test_wiki_check_requires_a_wiki_page(self):
        self.make_wiki()
        page = self.act("page", "new", "t1", "--name", "Unfiled page", "--kind", "Bike")["page_id"]
        self.place_quality_fact(page, "A bicycle", "The weight is not confirmed.", "Weight", "25 kg",
                                unchecked="Waiting for the scale record")
        code, output, _ = self.run_cli("--json", "wiki", "check", page)
        self.assertEqual(code, 2)
        error = json.loads(output)["error"]
        self.assertEqual(error["code"], "INVALID_ARGUMENT")
        self.assertIn("belongs to a Wiki", error["message"])

    def test_wiki_check_reports_opening_questions_only_on_research_home(self):
        wiki = self.act("wiki", "create", "t1", "--name", "Station research", "--purpose", "learns")["wiki_id"]
        opening = self.act("know", "questions", wiki, "--question", "When does it open?")
        concept = self.act("page", "new", "--wiki", wiki, "--name", "North entrance", "--kind", "Concept")["page_id"]
        count_key = "opening_questions_without_short_answer"
        home_counts = self.read("wiki", "check", opening["home_page_id"])["counts"]
        self.assertEqual(home_counts[count_key], 1)
        self.assertNotIn(count_key, self.read("wiki", "check", concept)["counts"])
        code, output, error = self.run_cli("wiki", "check", concept, "--wiki", wiki)
        self.assertEqual(code, 0, error)
        self.assertNotIn("Opening questions without a short answer", output)

    def test_schedule_create_show_update_and_pause(self):
        wiki = self.make_wiki("--keeper", "agent-b", "--cadence", "daily", "--at", "07:15",
                              "--ready-by", "--tz", "Asia/Tokyo")
        shown = self.read("wiki", "show", wiki)
        record = shown["wiki"]
        self.assertEqual(record["schedule"], {"at": "07:15", "timezone": "Asia/Tokyo", "aim": "ready"})
        self.assertEqual(record["ready_by_ms"] - record["next_due_ms"], 3600000)
        command = ("wiki", "update", wiki, "--cadence", "weekly", "--days", "5,1,5", "--start",
                   "--at", "09:15", "--tz", "Europe/London", "--expected", str(shown["topic_revision"]),
                   "--operation", "set-wiki-clock")
        self.assertEqual(self.act(*command), self.act(*command))
        shown = self.read("wiki", "show", wiki)["wiki"]
        self.assertEqual(shown["schedule"], {"at": "09:15", "timezone": "Europe/London",
                                             "aim": "start", "days": [1, 5]})
        self.assertIsNone(shown["ready_by_ms"])
        self.act("wiki", "update", wiki, "--cadence", "paused")
        self.assertIsNone(self.read("wiki", "show", wiki)["wiki"]["next_due_ms"])
        self.act("wiki", "update", wiki, "--resume")
        self.assertEqual(self.read("wiki", "show", wiki)["wiki"]["schedule"], shown["schedule"])
        code, text, error = self.run_cli("wiki", "show", wiki)
        self.assertEqual(code, 0, error)
        self.assertIn("09:15 Europe/London", text)
        self.assertIn("Next", text)

    def test_schedule_update_requires_manager_and_current_revision(self):
        wiki = self.make_wiki("--keeper", "agent-b")
        original = self.read("wiki", "show", wiki)
        for actor, extra, refusal in (
                ("agent-a", ("--expected", "0"), "REVISION_CONFLICT"),
                ("agent-b", (), "FORBIDDEN"),
                ("agent-a", ("--operation", "unstable"), "INVALID_ARGUMENT"),
                ("agent-a", ("--at", "99:99"), "INVALID_ARGUMENT")):
            with self.subTest(actor=actor, extra=extra):
                code, text, error = self.run_cli("--json", "wiki", "update", wiki, "--cadence", "daily",
                                                 *extra, actor=actor)
                self.assertEqual(code, 2, (text, error))
                self.assertEqual(json.loads(text)["error"]["code"], refusal)
        self.assertEqual(self.read("wiki", "show", wiki), original)
