from __future__ import annotations

from contextlib import closing
import json
import math
from unittest.mock import patch

from aim_next import wiki_views
from aim_next.store import _connect
from reader_fixture import ReaderCase


class WikiViewsCase(ReaderCase):
    def setUp(self):
        super().setUp()
        self.page = self.make_page("Field log")
        self.wiki = self.committed(self.command("wiki.create", {"name": "Field notes", "purpose": "keeps"},
                                                {"topic_id": "t1"}))["wiki_id"]
        self.include(self.page, 1)

    def make_page(self, title, kind="Project", *, topic="t1", actor="owner"):
        return self.committed(self.command("knowledge.page_create", {"name": title, "kind": kind},
                                            {"topic_id": topic}, actor=actor))["page_id"]

    def include(self, page, position):
        self.sql("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,?)",
                 (self.wiki, page, position))

    def setting(self, kind, section, *, expected=0, actor="owner", **options):
        return self.command("knowledge.page_view_set", dict(options, kind=kind, section=section),
                            {"page_id": self.page}, {"view_revision": expected}, actor=actor)

    def read_view(self, section, *, actor="owner", **options):
        return self.store.view(actor, "knowledge_page_view", dict(options, page_id=self.page, section=section))

    def propose_status(self, subject, value, source):
        return self.committed(self.command("knowledge.propose", {
            "subject": subject, "words": value, "why": "Vendor update",
            "source": {"kind": "message", "ref": source},
            "placement": {"page_id": self.page, "field": "Status", "section": "Quotes"},
        }, {"wiki_id": self.wiki, "topic_id": "t1"}, actor="agent-a"))

    def task(self, subject, date=None, owner="agent-a"):
        return self.committed(self.command("knowledge.task_add", {
            "subject": subject, "words": subject, "sources": [], "section": "Tasks",
            "date_ms": date, "owner_id": owner,
        }, {"page_id": self.page}))["fact_id"]

    def complete(self, task, done, revision, actor="owner", op=None):
        return self.command("knowledge.task_done_set", {"done": done}, {"fact_id": task},
                            {"fact_revision": revision}, actor=actor, op=op)

    def fact(self, page, subject, section, field, *, date=None, value=None, cardinality=None, topic="t1", actor="owner"):
        fact = self.committed(self.command("knowledge.add", {"subject": subject, "words": subject, "sources": []},
                                            {"topic_id": topic}, actor=actor))["fact_id"]
        placement = {"page_id": page, "field": field, "section": section, "date_ms": date, "value": value}
        if cardinality is not None:
            placement["cardinality"] = cardinality
        self.committed(self.command("knowledge.place", placement,
                                    {"fact_id": fact}, {"fact_revision": 1}, actor=actor))
        return fact

    def test_ticking_and_unticking_record_two_changes_of_the_same_fact(self):
        task = self.task("Read the survey", 500)
        self.committed(self.setting("checklist", "Tasks", actor="agent-a"))
        self.assertEqual(self.read_view("Tasks")["items"][0]["owner_id"], "agent-a")
        with patch("aim_next.wiki_views._now_ms", return_value=1000):
            receipt = self.complete(task, True, 1, actor="agent-b", op="tick")
            ticked = self.committed(receipt)
            self.assertEqual(ticked["done_by"], "agent-b")
            self.assertEqual(ticked["done_ms"], 1000)
            self.assertEqual(self.complete(task, True, 1, actor="agent-b", op="tick"), receipt)
            self.assertFalse(self.committed(self.complete(task, True, 2))["changed"])
            self.rejected(self.complete(task, False, 1), "REVISION_CONFLICT")
            self.committed(self.complete(task, False, 2))
        self.assertEqual(self.sql("SELECT id,kind,state,revision,done_by,done_ms FROM knowledge_facts"),
                         [(task, "task", "current", 3, None, None)])
        history = {"fact_id": task, "limit": 1}
        first = self.store.view("owner", "knowledge_task_history", history)
        second = self.store.view("owner", "knowledge_task_history", dict(history, cursor=first["next_cursor"]))
        self.assertEqual([(x["act"], x["actor_id"]) for x in first["items"] + second["items"]],
                         [("task_unchecked", "owner"), ("task_checked", "agent-b")])
        self.assertEqual(first["items"][0]["detail"]["before"], {"done_ms": 1000, "done_by": "agent-b"})
        self.assertEqual(second["next_cursor"], None)
        self.rejected(self.store.view("outsider", "knowledge_task_history", history), "FORBIDDEN")
        self.rejected(self.complete(task, True, 3, actor="outsider"), "FORBIDDEN")

    def test_field_add_places_the_fact_with_its_source_and_replays_once(self):
        args = {"field": "Contact", "section": "Crew", "subject": "Field log", "words": "Ana at the desk",
                "sources": [{"kind": "message", "ref": self.opening["id"], "label": "Work log"}]}
        target = {"page_id": self.page}
        self.rejected(self.command("knowledge.field_add", args, target, actor="outsider"), "FORBIDDEN")
        first = self.command("knowledge.field_add", args, target, op="add-contact")
        fact = self.committed(first)["fact_id"]
        self.assertEqual(self.command("knowledge.field_add", args, target, op="add-contact"), first)
        self.committed(self.command("knowledge.field_add", dict(args, words="Ben at the gate"), target))
        read = self.store.view("owner", "knowledge_page", {"wiki_id": self.wiki, "page_id": self.page,
                                                          "section": "Crew", "fields": {}, "sources": True})
        self.assertEqual([(row["words"], row["field_many"]) for row in read["items"]],
                         [("Ana at the desk", True), ("Ben at the gate", True)])
        self.assertEqual(read["items"][0]["fact_id"], fact)
        self.assertEqual(read["items"][0]["source"]["label"], "Work log")
        self.assertEqual(self.sql("SELECT count(*) FROM knowledge_facts"), [(2,)])

    def test_field_add_refuses_an_occupied_one_value_slot_without_leaving_a_fact(self):
        fact = self.fact(self.page, "Field log", "About", "Phone", cardinality="one")
        args = {"field": "Phone", "section": "About", "subject": "Field log", "words": "0423 555", "sources": []}
        before = self.sql("SELECT id,state,revision FROM knowledge_facts")
        refusal = self.command("knowledge.field_add", args, {"page_id": self.page})
        self.rejected(refusal, "FIELD_OCCUPIED")
        self.assertEqual(refusal["error"]["details"], {"fact_id": fact})
        self.assertEqual(self.sql("SELECT id,state,revision FROM knowledge_facts"), before)
        read = self.store.view("owner", "knowledge_page", {"page_id": self.page, "fields": {}})
        self.assertEqual([(row["fact_id"], row["field_many"]) for row in read["items"]], [(fact, False)])

    def test_timeline_minutes_are_projected_in_clock_order_across_pages(self):
        day = 21_000 * 86_400_000
        for minutes in (930, 0, 690, 490):
            self.fact(self.page, str(minutes), "Trip", "Event", date=day + minutes * 60_000)
        self.fact(self.page, "Undated", "Trip", "Event")
        self.committed(self.setting("timeline", "Trip"))
        expected = [("0", "day"), ("490", "minute"), ("690", "minute"), ("930", "minute")]

        def precisions(rows):
            return [(row["subject"], row.get("date_precision", "day")) for row in rows]

        for options in ({}, {"timeline_day_ms": day, "wiki_id": self.wiki}):
            first = self.read_view("Trip", limit=2, **options)
            second = self.read_view("Trip", cursor=first["next_cursor"], **options)
            self.assertEqual(precisions(first["items"] + second["items"]), expected)
            self.assertIsNone(second["next_cursor"])
        preview = self.read_view("Trip", timeline_day_ms=day, wiki_id=self.wiki, preview=True)
        self.assertEqual(precisions(preview["items"]), expected[::-1])
        page = self.store.view("owner", "knowledge_page", {"page_id": self.page, "wiki_id": self.wiki})
        self.assertCountEqual(precisions(page["items"]), expected + [("Undated", "day")])

    def test_timeline_includes_dated_facts_and_tasks_in_keyset_order(self):
        task = self.task("Check the reading", 300)
        early = self.fact(self.page, "First record", "Tasks", "Reading", date=100)
        late = self.fact(self.page, "Second record", "Tasks", "Reading", date=500)
        self.fact(self.page, "No date", "Tasks", "Notes")
        self.fact(self.page, "Outside section", "Health", "Reading", date=200)
        self.committed(self.setting("timeline", "Tasks"))
        one = self.read_view("Tasks", limit=1)
        self.assertEqual([x["fact_id"] for x in one["items"]], [early])
        two = self.read_view("Tasks", cursor=one["next_cursor"])
        self.assertEqual([x["fact_id"] for x in two["items"]], [task, late])
        self.committed(self.setting("timeline", "Tasks", expected=1, order="reverse_date",
                                    filter={"field": "READING", "from_ms": 101}))
        self.assertEqual([x["fact_id"] for x in self.read_view("Tasks")["items"]], [late])
        self.rejected(self.read_view("Tasks", cursor=one["next_cursor"]), "REVISION_CONFLICT")

    def test_chart_value_parser_reads_a_complete_amount_and_unit(self):
        for value, expected in (
            ("$212", (212, "$")), ("-€1,200.50", (-1200.5, "€")), ("+.5 kg/m", (0.5, "kg/m")),
            ("$-21", (-21, "$")), ("-$-21", None),
            ("12.5%", (12.5, "%")), ("1,234.00", (1234, "")), (" 0 ", (0, "")),
            (None, None), ("about $212", None), ("1,20 kg", None), ("$212 USD", None),
            ("4.2 kg each", None), ("9" * 400, None),
        ):
            with self.subTest(value=value):
                self.assertEqual(wiki_views.parse_chart_value(value), expected)
        self.assertEqual(math.copysign(1, wiki_views.parse_chart_value("-$0")[0]), 1)

    def chart_offer(self, wiki, title, field, date, value):
        return self.committed(self.command("knowledge.propose", {
            "subject": title, "words": "Quoted amount", "why": "A sourced estimate",
            "source": {"kind": "message", "ref": self.opening["id"]},
            "placement": {"page_id": self.page, "field": field, "section": "Prices", "value": value},
            "date_ms": date,
        }, {"wiki_id": wiki, "topic_id": "t1"}, actor="agent-b"))["fact_id"]

    def test_chart_pages_one_basis_and_keeps_the_fact_when_an_offer_is_recorded(self):
        recorded = self.fact(self.page, "Recorded", "Prices", "Price since April", date=100, value="$212")
        offer = self.chart_offer(self.wiki, "Estimate", "Price since April", 200, "$250")
        self.fact(self.page, "Different basis", "Prices", "Price since March", date=150, value="€500")
        self.fact(self.page, "Different section", "Other", "Price since April", date=75, value="€305")
        self.fact(self.page, "Undated", "Prices", "Price since April", value="€602")
        self.chart_offer(self.wiki, "Undated offer", "Price since April", None, "€800")
        other = self.committed(self.command("wiki.create", {"name": "Other Wiki", "purpose": "keeps"},
                                            {"topic_id": "t1"}))["wiki_id"]
        self.sql("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,0)", (other, self.page))
        self.chart_offer(other, "Different Wiki", "Price since April", 125, "€100")

        options = {"filter": {"field": "PRICE since April"}, "expected_unit": "$"}
        view = self.committed(self.setting("chart", "Prices", **options))["view"]
        self.assertEqual(view["expected_unit"], "$")
        self.assertEqual(view["filter"], options["filter"])
        saved_again = self.committed(self.setting("chart", "Prices", expected=1, **options))
        self.assertFalse(saved_again["changed"])
        first = self.read_view("Prices", wiki_id=self.wiki, limit=1)
        preview = self.read_view("Prices", wiki_id=self.wiki, limit=1, preview=True)
        self.assertEqual(preview["items"], first["items"])
        self.assertEqual(preview["total"], 2)
        self.assertIsNone(preview["next_cursor"])
        second = self.read_view("Prices", wiki_id=self.wiki, cursor=first["next_cursor"], limit=1)
        points = first["items"] + second["items"]
        self.assertEqual([(p["fact_id"], p["date_ms"], p["amount"], p["unit"], p["proposed"]) for p in points],
                         [(recorded, 100, 212, "$", False), (offer, 200, 250, "$", True)])
        self.assertEqual(points[1]["sources"][0]["ref"], self.opening["id"])
        self.assertEqual(points[1]["words"], "Quoted amount")
        self.assertIsNone(second["next_cursor"])
        self.rejected(self.read_view("Prices", wiki_id=self.wiki, actor="outsider"), "FORBIDDEN")

        self.committed(self.command("knowledge.record_proposed", {
            "facts": [{"fact_id": offer, "fact_revision": points[1]["fact_revision"]}],
        }, {"wiki_id": self.wiki}))
        current = self.read_view("Prices", wiki_id=self.wiki)["items"]
        self.assertEqual([(p["fact_id"], p["proposed"]) for p in current], [(recorded, False), (offer, False)])
        self.assertEqual(current[1]["sources"][0]["ref"], self.opening["id"])

        bounded = {"field": "Price since April", "from_ms": 200, "through_ms": 200}
        self.committed(self.setting("chart", "Prices", expected=1, filter=bounded, expected_unit="$"))
        self.assertEqual([p["fact_id"] for p in self.read_view("Prices", wiki_id=self.wiki)["items"]], [offer])
        self.rejected(self.read_view("Prices", wiki_id=self.wiki, cursor=first["next_cursor"]), "REVISION_CONFLICT")

    def test_chart_refuses_a_bad_value_before_returning_any_page(self):
        self.fact(self.page, "First", "Prices", "Price", date=100, value="$100")
        wrong_unit = self.fact(self.page, "Different currency", "Prices", "Price", date=200, value="€200")
        self.rejected(self.setting("chart", "Prices", filter={"field": "Price"}), "INVALID_ARGUMENT")
        self.rejected(self.setting("chart", "Prices", expected_unit="$"), "INVALID_ARGUMENT")
        self.rejected(self.setting("timeline", "Prices", expected_unit="$"), "INVALID_ARGUMENT")
        self.committed(self.setting("chart", "Prices", filter={"field": "Price"}, expected_unit="$"))
        refused = self.read_view("Prices", wiki_id=self.wiki, limit=1)["error"]
        self.assertEqual(refused["code"], "CHART_VALUE_INVALID")
        self.assertIn(wrong_unit, refused["message"])
        self.assertIn("Different currency", refused["message"])

        bad_text = self.chart_offer(self.wiki, "Unclear offer", "Price", 300, "about $300")
        self.committed(self.setting("chart", "Prices", expected=1,
                                    filter={"field": "Price", "from_ms": 300}, expected_unit="$"))
        refused = self.read_view("Prices", wiki_id=self.wiki)["error"]
        self.assertEqual(refused["code"], "CHART_VALUE_INVALID")
        self.assertIn(bad_text, refused["message"])

    def test_changing_only_the_chart_unit_advances_revision_and_repairs_read(self):
        filters = {"field": "Price"}
        original = self.committed(self.setting("chart", "Prices", filter=filters, expected_unit="$"))
        self.assertEqual(original["view"]["view_revision"], 1)
        fact = self.fact(self.page, "Price in euros", "Prices", "Price", date=100, value="€212")
        self.rejected(self.read_view("Prices", wiki_id=self.wiki), "CHART_VALUE_INVALID")

        edited = self.committed(self.setting("chart", "Prices", expected=1, filter=filters, expected_unit="€"))
        self.assertTrue(edited["changed"])
        self.assertEqual(edited["view"]["view_revision"], 2)
        self.assertEqual(edited["view"]["expected_unit"], "€")
        view = self.read_view("Prices", wiki_id=self.wiki)
        point, = view["items"]
        self.assertEqual((point["fact_id"], point["amount"], point["unit"]), (fact, 212, "€"))

        repeated = self.committed(self.setting("chart", "Prices", expected=2, filter=filters, expected_unit="€"))
        self.assertFalse(repeated["changed"])
        self.assertEqual(repeated["view"]["view_revision"], 2)

    def test_chart_selects_its_indexed_page_section_and_offer_link(self):
        params = dict(page=self.page, workspace="w1", section="Prices", wiki=self.wiki, field="price",
                      from_ms=0, through_ms=1000)
        with closing(_connect(self.path)[0]) as db:
            plan = " ".join(row[-1] for row in db.execute(
                "EXPLAIN QUERY PLAN SELECT f.id,f.value " + wiki_views.CHART_FACTS, params))
        self.assertIn("SEARCH f USING INDEX knowledge_page_facts (about=? AND state=? AND section=?)", plan)
        self.assertIn("SEARCH l USING COVERING INDEX", plan)
        self.assertNotIn("SCAN f", plan)
        self.assertNotIn("SCAN l", plan)

    def test_table_keeps_configured_columns_after_rename_and_reads_ordered_wiki_rows(self):
        first = self.make_page("First vendor", "Vendor")
        second = self.make_page("Second vendor", "Vendor")
        excluded = self.make_page("Outside the Wiki", "Vendor")
        self.include(first, 4)
        self.include(second, 3)
        alpha = self.fact(first, "pending", "About", "Status", value="Pending")
        self.fact(first, "one hundred", "Pricing", "Price", value="$100")
        self.fact(excluded, "private row", "About", "Status", value="No match")
        view = self.committed(self.setting("table", "Quotes", columns=["Price", "Status"],
                                           filter={"page_kind": "vendor"}))
        self.assertEqual(view["view"]["view_revision"], 1)
        self.committed(self.command("knowledge.page_rename", {"name": "Renamed field log"}, {"page_id": self.page}))
        front = self.read_view("Quotes", wiki_id=self.wiki, limit=1)
        rest = self.read_view("Quotes", wiki_id=self.wiki, cursor=front["next_cursor"])
        self.assertEqual([x["page_id"] for x in front["items"] + rest["items"]], [second, first])
        self.assertEqual(rest["view"]["columns"], ["Price", "Status"])
        self.assertEqual(rest["items"][0]["cells"][0]["values"][0]["value"], "$100")
        self.assertEqual(rest["items"][0]["cells"][1]["values"], [{"fact_id": alpha, "value": "Pending"}])
        self.assertFalse(rest["items"][0]["cells"][1]["more"])

    def test_table_name_order_can_page_past_a_casefold_expansion(self):
        expanded = self.make_page("ﬃ" * 300)
        later = self.make_page("Later")
        self.include(expanded, 2)
        self.include(later, 3)
        self.committed(self.setting("table", "Quotes", order="name"))
        page = self.read_view("Quotes", wiki_id=self.wiki, limit=1)
        self.assertEqual(page["items"][0]["page_id"], expanded)
        next_page = self.read_view("Quotes", wiki_id=self.wiki, cursor=page["next_cursor"])
        self.assertEqual([item["page_id"] for item in next_page["items"]], [self.page, later])

    def test_section_records_page_by_normalized_subject_and_ignore_page_facts(self):
        settings = {"rows": "records", "columns": ["Status", "Price", "Lead"], "order": "name"}
        self.committed(self.setting("table", "Quotes", **settings))
        self.assertFalse(self.committed(self.setting("table", "Quotes", expected=1, **settings))["changed"])
        acme = self.fact(self.page, "  AcMe\t North ", "Quotes", "Status", value="Pending")
        price = self.fact(self.page, "acme North", "Quotes", "Price", value="$100")
        birch = self.fact(self.page, "Birch", "Quotes", "Status", value="Ready")
        sentence = self.fact(self.page, "Field  LOG", "Quotes", "Status", value="Review next month")
        self.fact(self.page, "Other section", "Archive", "Status")
        other = self.make_page("Other page")
        self.include(other, 2)
        self.fact(other, "Other page row", "Quotes", "Status")

        statements = []

        def connect(*args, **kwargs):
            db, runtime = _connect(*args, **kwargs)
            db.set_trace_callback(statements.append)
            return db, runtime

        with patch("aim_next.store._connect", side_effect=connect):
            first = self.read_view("Quotes", wiki_id=self.wiki, limit=1)
        second = self.read_view("Quotes", wiki_id=self.wiki, limit=1, cursor=first["next_cursor"])
        self.assertIsNone(second["next_cursor"])
        rows = first["items"] + second["items"]
        self.assertEqual([row["subject_key"] for row in rows], ["acme north", "birch"])
        self.assertEqual(rows[0]["cells"], [
            {"column": "Status", "values": [{"fact_id": acme, "value": "Pending"}], "more": False},
            {"column": "Price", "values": [{"fact_id": price, "value": "$100"}], "more": False},
            {"column": "Lead", "values": [], "more": False},
        ])
        self.assertEqual(rows[1]["cells"][0]["values"], [{"fact_id": birch, "value": "Ready"}])
        self.assertIn(rows[0]["fact_id"], {acme, price})
        self.assertEqual(rows[1]["fact_id"], birch)
        prose_args = {"wiki_id": self.wiki, "page_id": self.page, "section": "Quotes",
                      "page_subject": True, "limit": 1}
        page = self.store.view("owner", "knowledge_page", prose_args)
        self.assertEqual([item["fact_id"] for item in page["items"]], [sentence])
        self.assertIsNone(page["next_cursor"])
        self.rejected(self.store.view("outsider", "knowledge_page", prose_args), "FORBIDDEN")
        self.rejected(self.read_view("Quotes", wiki_id=self.wiki, actor="outsider"), "FORBIDDEN")

        db, _ = _connect(self.path)
        try:
            record_reads = [statement for statement in statements if "INDEXED BY knowledge_page_facts" in statement]
            self.assertEqual(len(record_reads), 2)
            for statement in record_reads:
                plan = [row[3] for row in db.execute("EXPLAIN QUERY PLAN " + statement)]
                self.assertTrue(any("SEARCH f USING INDEX knowledge_page_facts (about=? AND state=? AND section=?)"
                                    in line for line in plan), plan)
                self.assertFalse(any(line.startswith("SCAN f") for line in plan), plan)
        finally:
            db.close()

        default = self.committed(self.setting("table", "Quotes", expected=1, rows="pages"))
        self.assertNotIn("rows", default["view"])
        self.rejected(self.read_view("Quotes", wiki_id=self.wiki, cursor=first["next_cursor"]), "REVISION_CONFLICT")

    def test_section_record_places_and_corrections_keep_other_subjects(self):
        for section in ("Quotes", "Archive"):
            self.committed(self.setting("table", section, rows="records", columns=["Status"]))
        acme = self.fact(self.page, "Acme", "Quotes", "Status", value="Waiting", cardinality="one")
        birch = self.fact(self.page, "Birch", "Quotes", "Status", value="Ready")
        prior_year = self.fact(self.page, "Acme", "Archive", "Status", value="Declined")
        page_fact = self.fact(self.page, "Field log", "About", "Status", value="In progress")
        acme_new = self.fact(self.page, "\tACME ", "Quotes", "sTATUS", value="Accepted")
        self.assertEqual(dict(self.sql("SELECT id,state FROM knowledge_facts")), {
            acme: "superseded", birch: "current", prior_year: "current", page_fact: "current", acme_new: "current",
        })
        self.rejected(self.command("knowledge.supersede", {"subject": "BIRCH", "words": "Moved", "sources": []},
                                  {"fact_id": acme_new}, {"fact_revision": 2}), "FIELD_OCCUPIED")
        self.committed(self.command("knowledge.mark_wrong", {}, {"fact_id": acme_new}, {"fact_revision": 2}))
        self.committed(self.command("knowledge.supersede", {"subject": "Acme", "words": "Corrected", "sources": []},
                                    {"fact_id": acme_new}, {"fact_revision": 3}))
        rows = self.read_view("Quotes", wiki_id=self.wiki)["items"]
        self.assertEqual({row["subject_key"]: row["cells"][0]["values"][0]["value"] for row in rows},
                         {"acme": "Corrected", "birch": "Ready"})
        timeline = self.committed(self.setting("timeline", "Quotes", expected=1))
        self.assertTrue(timeline["view"]["record_section"])
        updated = self.fact(self.page, "Field log", "About", "Status", value="Scheduled")
        self.committed(self.setting("table", "Page table", columns=["Status"]))
        page_row = self.read_view("Page table", wiki_id=self.wiki)["items"][0]
        self.assertEqual(page_row["cells"][0]["values"], [{"fact_id": updated, "value": "Scheduled"}])
        rename = self.command("knowledge.page_rename", {"name": " birch "}, {"page_id": self.page})
        self.rejected(rename, "FIELD_OCCUPIED")
        self.committed(self.command("knowledge.page_rename", {"name": "Quotes log"}, {"page_id": self.page}))

    def test_question_controls_follow_the_record_and_page_slots(self):
        self.committed(self.setting("table", "Quotes", rows="records", columns=["Status"]))
        seed = self.fact(self.page, "Birch", "Quotes", "Status", value="Old", cardinality="one")
        self.committed(self.command("knowledge.retire", {}, {"fact_id": seed}, {"fact_revision": 2}))

        def question(subject, section):
            offered = self.committed(self.command("knowledge.propose", {
                "kind": "question", "subject": subject, "words": "Is this quote ready?",
                "why": "The status is missing", "source": {"kind": "message", "ref": self.opening["id"]},
                "placement": {"page_id": self.page, "field": "Status", "section": section},
            }, {"wiki_id": self.wiki, "topic_id": "t1"}, actor="agent-a"))["fact_id"]
            self.committed(self.command("knowledge.record_proposed", {
                "facts": [{"fact_id": offered, "fact_revision": 1}],
            }, {"wiki_id": self.wiki}))
            return offered

        acme = question("Acme", "Quotes")
        birch = question("Birch Supply", "Quotes")
        page_question = question("Field log", "About")
        birch_value = self.fact(self.page, "  BIRCH  Supply ", "Quotes", "Status", value="Ready")
        scope = {"wiki_id": self.wiki, "page_id": self.page}

        def check_options():
            facts = self.store.view("owner", "knowledge_page", scope)["items"]
            options = {row["fact_id"]: row["answer_options"] for row in facts if row["kind"] == "question"}
            self.assertEqual(options, {
                acme: {"inline": True, "existing": False},
                birch: {"inline": False, "existing": True},
                page_question: {"inline": True, "existing": False},
            })
            for fact_id, candidates in ((acme, []), (birch, [birch_value]), (page_question, [])):
                with self.subTest(fact_id=fact_id):
                    rows = self.store.view("owner", "knowledge_question_answers", dict(scope, fact_id=fact_id))["items"]
                    self.assertEqual([row["fact_id"] for row in rows], candidates)

        check_options()
        self.assertTrue(self.committed(self.setting("timeline", "Quotes", expected=1))["view"]["record_section"])
        check_options()

        answer = self.committed(self.command("knowledge.supersede", {
            "kind": "fact", "subject": "Acme", "words": "Acme is preparing.", "sources": [],
        }, {"fact_id": acme}, {"fact_revision": 2}))["fact_id"]
        self.assertEqual(dict(self.sql("SELECT id,state FROM knowledge_facts WHERE id IN (?,?,?)",
                                      (acme, birch_value, answer))),
                         {acme: "superseded", birch_value: "current", answer: "current"})

    def test_record_and_undo_replace_only_the_same_normalized_subject(self):
        self.committed(self.setting("table", "Quotes", rows="records", columns=["Status"]))
        acme = self.fact(self.page, "Acme", "Quotes", "Status", value="Waiting", cardinality="one")
        birch = self.fact(self.page, "Birch", "Quotes", "Status", value="Queued")
        message = self.committed(self.command("message.post", {
            "body": "Vendor quote update", "divergence_reason": "A source for these vendor quotes.",
        }, {"topic_id": "t1"}))["message_id"]

        new_a = self.propose_status(" ACME ", "Accepted", message)
        new_b = self.propose_status("birch", "Ready", message)
        duplicate = self.propose_status("acme", "Declined", message)
        targets = [{key: item[key] for key in ("fact_id", "fact_revision")} for item in (new_a, new_b, duplicate)]
        self.rejected(self.command("knowledge.record_proposed", {"facts": [targets[0], targets[2]]},
                                  {"wiki_id": self.wiki}), "FIELD_OCCUPIED")
        recorded = self.committed(self.command("knowledge.record_proposed", {"facts": targets[:2]},
                                               {"wiki_id": self.wiki}, op="record-quotes"))
        self.assertEqual({row["fact_id"]: row["replacement"] for row in recorded["displaced"]},
                         {acme: new_a["fact_id"], birch: new_b["fact_id"]})
        self.committed(self.command("knowledge.record_undo", {}, {"wiki_id": self.wiki, "operation_id": "record-quotes"}))
        rows = self.read_view("Quotes", wiki_id=self.wiki)["items"]
        self.assertEqual({row["subject_key"]: row["cells"][0]["values"][0]["value"] for row in rows},
                         {"acme": "Waiting", "birch": "Queued"})

    def test_undo_from_before_records_mode_leaves_a_newer_record_value_intact(self):
        acme = self.fact(self.page, "Acme", "Quotes", "Status", value="Old", cardinality="one")
        message = self.committed(self.command("message.post", {
            "body": "Birch sent a quote", "divergence_reason": "A source for the vendor quote.",
        }, {"topic_id": "t1"}))["message_id"]
        birch = self.propose_status("Birch", "Ready", message)
        chosen = {key: birch[key] for key in ("fact_id", "fact_revision")}
        self.committed(self.command("knowledge.record_proposed", {"facts": [chosen]},
                                    {"wiki_id": self.wiki}, op="record-on-page"))
        self.committed(self.setting("table", "Quotes", rows="records", columns=["Status"]))
        new = self.fact(self.page, "Acme", "Quotes", "Status", value="New")
        self.rejected(self.command("knowledge.record_undo", {}, {
            "wiki_id": self.wiki, "operation_id": "record-on-page",
        }), "FIELD_OCCUPIED")
        self.assertEqual(dict(self.sql("SELECT id,state FROM knowledge_facts")), {
            acme: "superseded", birch["fact_id"]: "current", new: "current",
        })

    def test_moving_a_record_value_and_undo_keep_other_subjects_on_both_pages(self):
        self.committed(self.setting("table", "Quotes", rows="records", columns=["Status"]))
        other = self.make_page("Saved quotes")
        self.include(other, 2)
        self.committed(self.command("knowledge.page_view_set", {
            "kind": "table", "section": "Quotes", "rows": "records", "columns": ["Status"],
        }, {"page_id": other}, {"view_revision": 0}))
        birch = self.fact(self.page, "Birch", "Quotes", "Status", value="Waiting", cardinality="one")
        source = self.fact(self.page, "Acme", "Quotes", "Status", value="Move me")
        other_birch = self.fact(other, "Birch", "Quotes", "Status", value="Ready")
        old = self.fact(other, "ACME", "Quotes", "Status", value="Replace me")
        message = self.committed(self.command("message.post", {
            "body": "Move the Acme quote", "divergence_reason": "A source for this move.",
        }, {"topic_id": "t1"}))["message_id"]
        move = self.committed(self.command("knowledge.propose", {
            "kind": "move", "move": {"fact_id": source}, "why": "File with saved quotes",
            "source": {"kind": "message", "ref": message},
            "placement": {"page_id": other, "field": "Status", "section": "Quotes"},
        }, {"wiki_id": self.wiki, "topic_id": "t1"}, actor="agent-a"))
        target = {"wiki_id": self.wiki}
        chosen = {key: move[key] for key in ("fact_id", "fact_revision")}
        recorded = self.committed(self.command("knowledge.record_proposed", {"facts": [chosen]},
                                               target, op="move-acme"))
        self.assertEqual([row["fact_id"] for row in recorded["displaced"]], [old])
        self.assertEqual(self.sql("SELECT about FROM knowledge_facts WHERE id=?", (source,)), [(other,)])
        self.committed(self.command("knowledge.record_undo", {}, dict(target, operation_id="move-acme")))
        self.assertEqual(self.sql("SELECT about,state FROM knowledge_facts WHERE id=?", (source,)),
                         [(self.page, "current")])
        self.assertEqual(self.sql("SELECT count(*) FROM knowledge_facts WHERE state='current' AND id IN (?,?,?)",
                                  (birch, other_birch, old)), [(3,)])

    def test_section_record_research_offers_fields_on_the_table_page(self):
        self.committed(self.setting("table", "Quotes", rows="records", columns=["Status"]))
        self.committed(self.command("knowledge.research_agent", {"agent_id": "agent-b"}, {"workspace_id": "w1"}))
        offer = self.committed(self.command("knowledge.research", {
            "query": "Find another supplier",
            "table": {"wiki_id": self.wiki, "page_id": self.page, "section": "Quotes"},
        }, {"workspace_id": "w1"}))
        body = self.source({"kind": "message", "id": offer["message_id"]})["body"]
        self.assertIn('"rows":"records"', body)
        self.assertIn("option's name as args.subject", body)
        self.assertIn("placement={page_id, section, field, value}", body)
        table = {"page_id": self.page, "section": "Quotes"}
        for subject in ("Atlas Supply", "ATLAS   SUPPLY", "Brook Supply"):
            self.committed(self.command("knowledge.propose", {
                "subject": subject, "words": "Quoted $140.", "why": "Fits the budget",
                "source": {"kind": "message", "ref": self.opening["id"]},
                "placement": {**table, "field": "Status"},
                "offered_for": table,
            }, {"wiki_id": self.wiki, "topic_id": "t1"}, actor="agent-b"))
        queue = self.store.view("owner", "knowledge_proposed", {"wiki_id": self.wiki, "table": table})
        self.assertEqual({fact["subject"]: fact["subject_key"]
                          for group in queue["groups"] for fact in group["facts"]},
                         {"Atlas Supply": "atlas supply", "ATLAS   SUPPLY": "atlas supply",
                          "Brook Supply": "brook supply"})

    def test_learns_table_uses_its_keeper_with_or_without_an_outcome_research_agent(self):
        records = self.wiki
        learns = self.committed(self.command("wiki.create", {
            "name": "Research", "purpose": "learns", "keeper_id": "agent-a",
        }, {"topic_id": "t1"}))["wiki_id"]
        self.wiki = learns
        self.include(self.page, 1)
        self.committed(self.setting("table", "Quotes"))
        for default in ("agent-b", None):
            with self.subTest(default=default):
                self.committed(self.command("knowledge.research_agent", {"agent_id": default}, {"workspace_id": "w1"}))
                self.assertEqual(self.read_view("Quotes", wiki_id=learns)["research_agent"]["id"], "agent-a")
                record_agent = self.read_view("Quotes", wiki_id=records)["research_agent"]
                self.assertEqual(record_agent["id"] if record_agent else None, default)
                self.assertIsNone(self.read_view("Quotes", wiki_id=learns, actor="agent-a")["research_agent"])
                request = self.committed(self.command("knowledge.research", {
                    "query": "Find another supplier",
                    "table": {"wiki_id": learns, "page_id": self.page, "section": "Quotes"},
                }, {"workspace_id": "w1"}))
                self.assertEqual(self.sql("SELECT addressees FROM messages WHERE id=?", (request["message_id"],)),
                                 [('["agent-a"]',)])

    def test_table_research_routes_sourced_options_to_the_originating_table(self):
        self.committed(self.setting("table", "Quotes", columns=["Price", "Status"],
                                    filter={"page_kind": "Vendor"}))
        self.committed(self.setting("table", "Alternatives", columns=["Price"]))
        self.assertIsNone(self.read_view("Quotes", wiki_id=self.wiki)["research_agent"])
        self.committed(self.command("knowledge.research_agent", {"agent_id": "agent-b"},
                                    {"workspace_id": "w1"}))
        result = self.read_view("Quotes", wiki_id=self.wiki)
        self.assertEqual(result["research_agent"]["id"], "agent-b")
        self.assertTrue(result["research_agent"]["name"])
        self.assertIsNone(self.read_view("Quotes", wiki_id=self.wiki, actor="agent-b")["research_agent"])

        pencil = self.committed(self.command("knowledge.research", {"query": "Find another supplier"},
                                             {"workspace_id": "w1"}))["message_id"]
        self.assertIn("a findings page in this outcome's Notebook",
                      self.source({"kind": "message", "id": pencil})["body"])
        cover = self.store.view("owner", "dossier_cover", {"message_id": pencil})["cover"]
        self.assertEqual(cover["birth"]["done_when"], "The outcome has sourced facts and a Notebook page with the findings.")

        quotes = {"page_id": self.page, "section": "Quotes"}
        alternatives = dict(quotes, section="Alternatives")
        invalid_request = {"query": "Find another supplier", "table": dict(quotes, wiki_id=self.wiki)}
        self.rejected(self.command("knowledge.research", invalid_request,
                                   {"workspace_id": "w1"}, actor="outsider"), "FORBIDDEN")
        invalid_request["table"]["section"] = "No Table"
        self.rejected(self.command("knowledge.research", invalid_request, {"workspace_id": "w1"}), "INVALID_ARGUMENT")
        question = self.committed(self.command("knowledge.propose", {
            "kind": "question", "subject": "Price", "words": "How much is an Atlas quote?",
            "why": "Current supplier quote is missing", "source": {"kind": "message", "ref": self.opening["id"]},
            "placement": {"page_id": self.page, "field": "Price", "section": "Quotes"},
        }, {"wiki_id": self.wiki, "topic_id": "t1"}, actor="agent-b"))["fact_id"]
        self.committed(self.command("knowledge.record_proposed", {
            "facts": [{"fact_id": question, "fact_revision": 1}],
        }, {"wiki_id": self.wiki}))
        offers = {}
        for table, name in ((quotes, "Atlas"), (alternatives, "Brook")):
            request = self.committed(self.command("knowledge.research", {
                "query": "Find another supplier", "table": dict(table, wiki_id=self.wiki),
            }, {"workspace_id": "w1"}))
            topic, dossier = request["topic"]["id"], request["message_id"]
            opening = self.source({"kind": "message", "id": dossier})
            self.assertEqual(opening["addressees"], ["agent-b"])
            self.assertIn(self.page, opening["body"])
            self.assertIn(table["section"], opening["body"])
            self.assertIn("Price", opening["body"])
            self.assertIn("offered_for", opening["body"])
            self.assertNotIn("Notebook", opening["body"])
            source = self.committed(self.command("message.post", {
                "body": f"{name} quoted $140.", "reply_to": dossier,
                "reply_without_quote": "This reply supplies the supplier's own quote.",
            }, {"topic_id": topic}, actor="agent-b"))["message_id"]
            proposal = {
                "subject": name, "words": f"{name} quoted $140.", "why": "Meets the requested budget",
                "source": {"kind": "message", "ref": source}, "offered_for": table,
                "placement": {"new_page": {"name": name, "kind": "Vendor"}, "field": "Price", "section": "Pricing"},
            }
            target = {"wiki_id": self.wiki, "topic_id": topic}
            if table == quotes:
                proposal["answers"] = {"fact_id": question}
            option_fields = [self.committed(self.command("knowledge.propose", proposal, target, actor="agent-b"))["fact_id"]]
            if table == quotes:
                quote_status = dict(proposal, words="Quote is open",
                                    placement=dict(proposal["placement"], field="Status"))
                quote_status.pop("answers")
                option_fields.append(self.committed(self.command("knowledge.propose", quote_status,
                                                                 target, actor="agent-b"))["fact_id"])
            offers[table["section"]] = option_fields, source

        for table in (quotes, alternatives):
            fields, source = offers[table["section"]]
            args = {"wiki_id": self.wiki, "table": table, "limit": 1}
            queue = self.store.view("owner", "knowledge_proposed", args)
            rows = queue["groups"][0]["facts"]
            self.assertEqual((queue["count"], queue["new_page_count"]), (len(fields), 1))
            if table == quotes:
                self.assertIsNotNone(queue["next_cursor"])
                next_page = self.store.view("owner", "knowledge_proposed", dict(args, cursor=queue["next_cursor"]))
                self.assertEqual((next_page["count"], next_page["new_page_count"]), (2, 1))
                self.assertIsNone(next_page["next_cursor"])
                rows += next_page["groups"][0]["facts"]
            else:
                self.assertIsNone(queue["next_cursor"])
            self.assertCountEqual([row["fact_id"] for row in rows], fields)
            self.assertTrue(all(row["source"]["ref"] == source and row["section"] == "Pricing" for row in rows))
            self.rejected(self.store.view("outsider", "knowledge_proposed", args), "FORBIDDEN")
        self.assertEqual(self.store.view("owner", "knowledge_proposed", {"wiki_id": self.wiki})["count"], 3)
        self.rejected(self.store.view("owner", "knowledge_proposed", {
            "wiki_id": self.wiki, "table": quotes, "dossier_id": self.opening["id"],
        }), "INVALID_ARGUMENT")

        self.rejected(self.store.view("owner", "knowledge_proposed", {
            "wiki_id": self.wiki, "table": quotes, "notes_page_id": self.page,
        }), "INVALID_ARGUMENT")
        fields, source = offers["Quotes"]
        page, = self.committed(self.command("knowledge.record_proposed", {
            "facts": [{"fact_id": fact, "fact_revision": 1} for fact in fields],
        }, {"wiki_id": self.wiki}, op="record-table-option"))["created_page_ids"]
        for fact in fields:
            self.assertEqual(self.sql("SELECT ref FROM knowledge_sources WHERE fact_id=?", (fact,)), [(source,)])
            self.assertEqual(self.sql("SELECT about FROM knowledge_facts WHERE id=?", (fact,)), [(page,)])
        scope = {"wiki_id": self.wiki, "table": quotes}
        self.assertEqual(self.store.view("owner", "knowledge_proposed", scope)["count"], 0)
        self.assertEqual(self.sql("SELECT state FROM knowledge_facts WHERE id=?", (question,)), [("superseded",)])
        self.assertEqual(self.sql("SELECT target_id FROM knowledge_links WHERE fact_id=? AND rel='answers'",
                                  (fields[0],)), [(question,)])
        self.committed(self.command("knowledge.record_undo", {}, {"wiki_id": self.wiki,
                                                                  "operation_id": "record-table-option"}))
        self.assertEqual(self.sql("SELECT state FROM knowledge_pages WHERE id=?", (page,)), [("retired",)])
        self.assertEqual(self.sql("SELECT state FROM knowledge_facts WHERE id=?", (question,)), [("current",)])
        queue = self.store.view("owner", "knowledge_proposed", scope)
        self.assertEqual((queue["count"], queue["new_page_count"]), (2, 1))
        self.assertEqual({row["source"]["ref"] for row in queue["groups"][0]["facts"]}, {source})

    def test_frontier_questions_cannot_be_offered_to_a_table(self):
        self.committed(self.setting("table", "Quotes"))
        self.committed(self.command("knowledge.research_agent", {"agent_id": "agent-b"}, {"workspace_id": "w1"}))
        learns = self.committed(self.command("wiki.create", {"name": "Research", "purpose": "learns"},
                                            {"topic_id": "t1"}))["wiki_id"]
        self.sql("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,1)", (learns, self.page))
        question = {"kind": "question", "subject": "Price", "words": "What does it cost?", "why": "Frontier",
                    "source": {"kind": "message", "ref": self.opening["id"]}}
        target = {"wiki_id": learns, "topic_id": "t1"}
        self.rejected(self.command("knowledge.propose", dict(question, offered_for={
            "page_id": self.page, "section": "Quotes",
        }), target, actor="agent-b"), "INVALID_ARGUMENT")
        self.committed(self.command("knowledge.propose", question, target, actor="agent-b"))

    def test_table_reads_a_shared_page_and_its_origin_fields_until_origin_access_is_revoked(self):
        origin = {"workspace_id": "w2"}
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Independent field team",
                                                        "team": ["agent-a"]}, actor="other-reader"))
        self.sql("INSERT INTO topics(id,workspace_id,title,creator_id,version) "
                 "VALUES ('t2','w2','Shared field records','other-reader',1)")
        shared = self.make_page("Shared observation", topic="t2", actor="other-reader")
        last = self.make_page("Next local record")
        self.include(shared, 2)
        self.include(last, 3)
        observation = self.fact(shared, "Observation", "About", "Status", value="Recorded at the source",
                                topic="t2", actor="other-reader")
        self.committed(self.setting("table", "About", columns=["Status"]))
        request = {"wiki_id": self.wiki, "limit": 1}
        front = self.read_view("About", actor="agent-a", **request)
        self.assertEqual(front["items"][0]["page_id"], self.page)
        second = self.read_view("About", actor="agent-a", cursor=front["next_cursor"], **request)
        self.assertEqual(second["items"][0]["page_id"], shared)
        self.assertEqual(second["items"][0]["cells"][0]["values"],
                         [{"fact_id": observation, "value": "Recorded at the source"}])

        direct = {"page_id": shared, "section": "About", "wiki_id": self.wiki}
        self.committed(self.command("knowledge.page_view_set", {"kind": "table", "section": "About"},
                                    {"page_id": shared}, {"view_revision": 0}, actor="other-reader"))
        self.committed(self.command("knowledge.research_agent", {"agent_id": "agent-b"}, {"workspace_id": "w1"}))
        shared_view = self.store.view("agent-a", "knowledge_page_view", direct)
        self.assertEqual([row["page_id"] for row in shared_view["items"]], [self.page, shared, last])
        self.assertIsNone(shared_view["research_agent"])
        self.rejected(self.store.view("other-reader", "knowledge_page_view", direct), "FORBIDDEN")
        self.rejected(self.command("knowledge.research", {"query": "More shared records", "table": direct},
                                   {"workspace_id": "w1"}, actor="agent-a"), "FORBIDDEN")
        self.rejected(self.command("knowledge.research", {"query": "More shared records", "table": direct},
                                   {"workspace_id": "w1"}), "FORBIDDEN")

        version = self.store.view("other-reader", "workspace", origin)["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": "agent-b", "present": True},
                                    origin, {"workspace_revision": version}, actor="other-reader"))
        with self.subTest("authorized shared Table reads have no Research action"):
            for actor in ("agent-a", "agent-b"):
                readable = self.store.view(actor, "knowledge_page_view", direct)
                self.assertEqual([row["page_id"] for row in readable["items"]], [self.page, shared, last])
                self.assertIsNone(readable["research_agent"])
        with self.subTest("shared Table Research creates no public records"):
            before = self.public_state()
            self.rejected(self.command("knowledge.research", {"query": "More shared records", "table": direct},
                                       {"workspace_id": "w1"}, actor="agent-a"), "FORBIDDEN")
            self.assertEqual(self.public_state(), before)

        version = self.store.view("other-reader", "workspace", origin)["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": "agent-a", "present": False},
                                    origin, {"workspace_revision": version}, actor="other-reader"))
        rest = self.read_view("About", actor="agent-a", cursor=front["next_cursor"], **request)
        self.assertEqual([row["page_id"] for row in rest["items"]], [last])
        self.assertIsNone(rest["next_cursor"])
        self.assertNotIn("Recorded at the source", str(rest))
        self.rejected(self.store.view("agent-a", "knowledge_page_view", direct), "FORBIDDEN")

    def test_view_filters_preserve_a_long_label_when_casefold_expands_it(self):
        label = "ﬃ" * 300
        fact = self.fact(self.page, "Filter match", "Tasks", label, date=100)
        self.committed(self.setting("timeline", "Tasks", filter={"field": label}))
        result = self.read_view("Tasks")
        self.assertEqual(result["view"]["filter"], {"field": label})
        self.assertEqual([item["fact_id"] for item in result["items"]], [fact])
        self.committed(self.setting("timeline", "Tasks", expected=1))

    def test_invalid_config_and_unreadable_page_refuse_before_writing(self):
        self.rejected(self.setting("checklist", "Tasks", filter={"done": 1}), "INVALID_ARGUMENT")
        self.rejected(self.setting("table", "Tasks", columns=["Price", "price"]), "INVALID_ARGUMENT")
        self.rejected(self.setting("timeline", "Tasks", actor="outsider"), "FORBIDDEN")
        self.rejected(self.read_view("Tasks", actor="outsider"), "FORBIDDEN")
        self.assertIsNone(self.read_view("Tasks")["view"])
        self.committed(self.setting("checklist", "Tasks"))
        self.rejected(self.setting("timeline", "Tasks"), "REVISION_CONFLICT")
        self.assertEqual(self.read_view("Tasks")["view"]["kind"], "checklist")

    def test_checklist_filters_and_keeps_undated_open_tasks_ahead_of_done_tasks(self):
        future = self.task("Dated", 400)
        undated = self.task("Undated")
        done = self.task("Completed", 100)
        self.committed(self.complete(done, True, 1))
        self.committed(self.setting("checklist", "Tasks"))
        self.assertEqual([x["fact_id"] for x in self.read_view("Tasks")["items"]], [future, undated, done])
        self.committed(self.setting("checklist", "Tasks", expected=1, filter={"done": False, "owner_id": "agent-a"}))
        self.assertEqual([x["fact_id"] for x in self.read_view("Tasks")["items"]], [future, undated])

    def test_checklist_due_cursor_round_trips_through_browser_json(self):
        due = self.task("Due first", 400)
        far_due = self.task("Due beyond the JSON safe integer range", 2**53 + 1)
        undated = sorted([self.task("Undated one"), self.task("Undated two")])
        done = self.task("Completed", 100)
        self.committed(self.complete(done, True, 1))
        self.committed(self.setting("checklist", "Tasks"))

        page = self.read_view("Tasks", limit=1)
        for fact_id in [due, far_due, *undated, done]:
            self.assertNotIn("error", page)
            self.assertEqual([item["fact_id"] for item in page["items"]], [fact_id])
            if fact_id == done:
                self.assertIsNone(page["next_cursor"])
                break
            cursor = page["next_cursor"]
            # JSON.parse rounds numeric values to a browser Number before JSON.stringify sends them back.
            browser_cursor = json.loads(json.dumps(cursor), parse_int=lambda number: int(float(number)))
            page = self.read_view("Tasks", limit=1, cursor=browser_cursor)
            if isinstance(cursor[2], str):
                legacy_cursor = [*cursor[:2], int(cursor[2]), cursor[3]]
                self.assertEqual(self.read_view("Tasks", limit=1, cursor=legacy_cursor), page)

    def test_dated_fact_proposal_keeps_date_in_proposed_record_and_undo(self):
        args = {
            "subject": "First observation", "words": "The first reading was recorded.",
            "why": "From the opening message", "source": {"kind": "message", "ref": self.opening["id"]},
            "placement": {"page_id": self.page, "field": "Reading", "section": "Observations"}, "date_ms": 0,
        }
        target = {"wiki_id": self.wiki, "topic_id": "t1"}
        for invalid in (-1, True, 1.5, "0", 2**63):
            with self.subTest(date_ms=invalid):
                self.rejected(self.command("knowledge.propose", dict(args, date_ms=invalid), target, actor="agent-a"),
                              "INVALID_ARGUMENT")
        self.rejected(self.command("knowledge.propose", dict(args, task={"date_ms": 5}), target, actor="agent-a"),
                      "INVALID_ARGUMENT")
        queue = {"wiki_id": self.wiki}
        self.assertEqual(self.store.view("owner", "knowledge_proposed", queue)["count"], 0)

        def offered():
            return self.store.view("owner", "knowledge_proposed", queue)["groups"][0]["facts"][0]

        proposal = self.committed(self.command("knowledge.propose", args, target, actor="agent-a", op="dated-offer"))
        self.assertEqual(self.committed(self.command("knowledge.propose", args, target, actor="agent-a",
                                                    op="dated-offer")), proposal)
        fact_id = proposal["fact_id"]
        self.assertEqual(offered()["date_ms"], 0)
        self.assertNotIn("task", offered())
        self.committed(self.setting("timeline", "Observations"))
        self.assertEqual(self.read_view("Observations")["items"], [])
        self.committed(self.command("knowledge.record_proposed", {
            "facts": [{"fact_id": fact_id, "fact_revision": 1}],
        }, queue, op="record-dated-offer"))
        self.assertEqual([(item["fact_id"], item["date_ms"], item["kind"])
                          for item in self.read_view("Observations")["items"]], [(fact_id, 0, "fact")])
        self.committed(self.command("knowledge.record_undo", {}, dict(queue, operation_id="record-dated-offer")))
        self.assertEqual(self.read_view("Observations")["items"], [])
        self.assertEqual((offered()["fact_id"], offered()["date_ms"]), (fact_id, 0))

    def test_recording_a_task_proposal_preserves_date_and_owner(self):
        proposal = self.committed(self.command("knowledge.propose", {
            "subject": "Send report", "words": "Send the weekend report.",
            "why": "Follow-up from these notes",
            "source": {"kind": "message", "ref": self.opening["id"]},
            "placement": {"page_id": self.page, "field": "Tasks", "section": "Tasks"},
            "task": {"date_ms": 500, "owner_id": "agent-a"},
        }, {"wiki_id": self.wiki, "topic_id": "t1"}, actor="agent-a"))
        self.committed(self.setting("checklist", "Tasks"))
        self.assertEqual(self.read_view("Tasks")["items"], [])
        queue = {"wiki_id": self.wiki}
        self.assertEqual(self.store.view("owner", "knowledge_proposed", queue)["groups"][0]["facts"][0]["task"],
                         {"date_ms": 500, "owner_id": "agent-a"})
        self.committed(self.command("knowledge.record_proposed", {
            "facts": [{"fact_id": proposal["fact_id"], "fact_revision": 1}],
        }, {"wiki_id": self.wiki}, op="record-task"))
        item = self.read_view("Tasks")["items"][0]
        self.assertEqual({key: item[key] for key in ("fact_id", "date_ms", "owner_id")},
                         {"fact_id": proposal["fact_id"], "date_ms": 500, "owner_id": "agent-a"})
        self.committed(self.command("knowledge.record_undo", {}, {"wiki_id": self.wiki, "operation_id": "record-task"}))
        self.assertEqual(self.read_view("Tasks")["items"], [])
        restored = self.store.view("owner", "knowledge_proposed", queue)["groups"][0]["facts"][0]
        self.assertEqual(restored["fact_id"], proposal["fact_id"])
        self.assertEqual(restored["task"], {"date_ms": 500, "owner_id": "agent-a"})

    def test_correcting_a_task_keeps_its_date_owner_and_link_to_completion_history(self):
        original = self.task("Finish notes", 300)
        self.committed(self.complete(original, True, 1))
        corrected = self.committed(self.command("knowledge.supersede", {
            "subject": "Finish the final notes", "words": "Finish the final notes.", "sources": [],
        }, {"fact_id": original}, {"fact_revision": 2}))["fact_id"]
        self.committed(self.setting("checklist", "Tasks"))
        item = self.read_view("Tasks")["items"][0]
        self.assertEqual((item["fact_id"], item["date_ms"], item["owner_id"], item["done_by"]),
                         (corrected, 300, "agent-a", "owner"))
        history = self.store.view("owner", "knowledge_task_history", {"fact_id": corrected})
        self.assertEqual(history["supersedes_fact_id"], original)
        old = self.store.view("owner", "knowledge_task_history", {"fact_id": original})
        self.assertEqual([event["act"] for event in old["items"]], ["task_checked"])
