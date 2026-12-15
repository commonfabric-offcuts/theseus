from __future__ import annotations

from reader_fixture import ReaderCase


DAY = 86_400_000


class WikiTimelineQuestionCase(ReaderCase):
    def setUp(self):
        super().setUp()
        self.wiki = self.committed(self.command(
            "wiki.create", {"name": "Timeline", "purpose": "keeps", "keeper_id": "agent-a"}, {"topic_id": "t1"},
        ))["wiki_id"]
        self.page = self.committed(self.command("knowledge.wiki_page_create", {
            "name": "Harbor", "kind": "Place", "allow_duplicate": False, "instructions": "",
            "attachments": [], "photo_ref": None,
        }, {"wiki_id": self.wiki}))["page_id"]

    def setting(self, order="date", *, expected=0, **fields):
        self.committed(self.command("knowledge.page_view_set", {
            "section": "Dates", "kind": "timeline", "order": order, "filter": fields,
        }, {"page_id": self.page}, {"view_revision": expected}))

    def read(self, **args):
        scope = {"wiki_id": self.wiki, "page_id": self.page, "section": "Dates", "timeline_day_ms": DAY}
        return self.store.view("owner", "knowledge_page_view", dict(scope, **args))

    def fact(self, title, date, *, field="Date", cardinality="many"):
        added = self.committed(self.command("knowledge.add", {
            "subject": title, "words": title, "sources": [],
        }, {"topic_id": "t1"}))
        return self.committed(self.command("knowledge.place", {
            "page_id": self.page, "field": field, "section": "Dates", "date_ms": date, "cardinality": cardinality,
        }, {"fact_id": added["fact_id"]}, {"fact_revision": added["fact_revision"]}))

    def question(self, title="When does the bridge open?", *, field="Date"):
        proposal = self.committed(self.command("knowledge.propose", {
            "subject": title, "kind": "question", "words": title, "why": "Missing date",
            "source": {"kind": "message", "ref": self.opening["id"]},
            "placement": {"page_id": self.page, "field": field, "section": "Dates"},
        }, {"wiki_id": self.wiki, "topic_id": "t1"}, actor="agent-a"))
        selection = {key: proposal[key] for key in ("fact_id", "fact_revision")}
        recorded = self.committed(self.command("knowledge.record_proposed", {"facts": [selection]},
                                               {"wiki_id": self.wiki}))
        return recorded["facts"][0]

    def test_questions_page_between_past_and_future_in_both_orders(self):
        past = self.fact("Survey", 12)
        dated_today = self.fact("Permit", DAY)
        future = self.fact("Inspection", DAY * 2)
        self.committed(self.command("knowledge.confirm", {}, {"fact_id": past["fact_id"]},
                                    {"fact_revision": past["fact_revision"]}))
        question = self.question()
        self.setting(field="DATE", from_ms=0, through_ms=DAY * 2)

        first = self.read(limit=1)
        self.assertEqual(first["items"][0]["fact_id"], past["fact_id"])
        self.assertEqual(first["items"][0]["validation_status"], "validated")
        second = self.read(cursor=first["next_cursor"], limit=1)
        step, = second["items"]
        self.assertEqual(step["fact_id"], question["fact_id"])
        self.assertEqual(step["answer_options"], {"inline": True, "existing": True})
        self.assertIsNone(step["date_ms"])
        rest = self.read(cursor=second["next_cursor"])
        self.assertEqual([row["fact_id"] for row in rest["items"]], [dated_today["fact_id"], future["fact_id"]])
        self.rejected(self.read(cursor=first["next_cursor"], timeline_day_ms=DAY * 2), "REVISION_CONFLICT")
        self.rejected(self.read(timeline_day_ms=DAY + 1), "INVALID_ARGUMENT")
        old = self.store.view("owner", "knowledge_page_view", {"page_id": self.page, "section": "Dates"})
        self.assertEqual([row["fact_id"] for row in old["items"]], [past["fact_id"], dated_today["fact_id"], future["fact_id"]])

        self.setting("reverse_date", expected=1, field="Date")
        self.assertEqual([row["fact_id"] for row in self.read()["items"]],
                         [future["fact_id"], dated_today["fact_id"], question["fact_id"], past["fact_id"]])

    def test_answer_writes_date_atomically_and_undo_reopens_step(self):
        self.setting()
        past = self.fact("Plan", 10)
        question = self.question()
        args = {"subject": "When does the bridge open?", "kind": "fact", "words": "Bridge opening", "sources": []}
        target = {"fact_id": question["fact_id"]}
        expected = {"fact_revision": question["fact_revision"]}
        self.rejected(self.command("knowledge.supersede", dict(args, date_ms=-1), target, expected), "INVALID_ARGUMENT")
        self.assertEqual([row["fact_id"] for row in self.read()["items"]], [past["fact_id"], question["fact_id"]])

        answer = self.command("knowledge.supersede", dict(args, date_ms=0), target, expected, op="answer")
        replacement = self.committed(answer)
        self.assertEqual(self.command("knowledge.supersede", dict(args, date_ms=0), target, expected, op="answer"), answer)
        self.assertEqual([(row["fact_id"], row["date_ms"]) for row in self.read()["items"]],
                         [(replacement["fact_id"], 0), (past["fact_id"], 10)])
        self.assertEqual(self.sql("SELECT target_id FROM knowledge_links WHERE fact_id=? AND rel='answers'",
                                  (replacement["fact_id"],)), [(question["fact_id"],)])
        self.committed(self.command("knowledge.retire", target={"fact_id": replacement["fact_id"]},
                                    expected={"fact_revision": replacement["fact_revision"]}))
        self.assertEqual([row["fact_id"] for row in self.read()["items"]], [past["fact_id"], question["fact_id"]])

    def test_dated_disputes_are_visible_but_disputed_questions_are_not_open(self):
        self.setting()
        unchecked = self.fact("Survey", 10)
        disputed = self.fact("Opening", DAY * 2)
        closed = self.question("Has the opening changed?")
        for fact in (disputed, closed):
            self.committed(self.command("knowledge.mark_wrong", {}, {"fact_id": fact["fact_id"]},
                                        {"fact_revision": fact["fact_revision"]}))
        self.assertEqual([(row["fact_id"], row["validation_status"]) for row in self.read()["items"]],
                         [(unchecked["fact_id"], "unchecked"), (disputed["fact_id"], "disputed")])
        legacy = self.store.view("owner", "knowledge_page_view", {"page_id": self.page, "section": "Dates"})
        self.assertEqual([row["fact_id"] for row in legacy["items"]], [unchecked["fact_id"]])

        self.committed(self.command("knowledge.mark_wrong", {}, {"fact_id": unchecked["fact_id"]},
                                    {"fact_revision": unchecked["fact_revision"]}))
        sections = self.store.view("owner", "knowledge_wiki_sections", {"wiki_id": self.wiki, "page_id": self.page})
        self.assertEqual([section["name"] for section in sections["items"]], ["Dates"])
