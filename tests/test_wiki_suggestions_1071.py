from __future__ import annotations

from unittest.mock import patch

from aim_next.contract import Refusal
from aim_next.wiki_suggestions import WikiSuggestions

from reader_fixture import ReaderCase


class WikiSuggestionsCase(ReaderCase):
    def setUp(self):
        super().setUp()
        self.wiki = self.committed(self.create("Household"))["wiki_id"]

    def create(self, name, source=None, *, actor="owner", op=None, **settings):
        args = {"name": name, "purpose": "keeps", **settings}
        if source is not None:
            args["from_suggestion"] = source
        return self.command("wiki.create", args, {"topic_id": "t1"}, actor=actor, op=op)

    def propose(self, name=None, *, wiki=None, op=None, **fields):
        suggestion = {"new_wiki": {"name": name}} if name is not None else {}
        return self.command("knowledge.propose", {
            "subject": "Coast surveys", "words": "A survey counted ten shorebirds.",
            "why": "Outside Keeps", "source": {"kind": "message", "ref": self.opening["id"]},
            **suggestion, **fields,
        }, {"wiki_id": wiki or self.wiki, "topic_id": "t1"}, actor="agent-a", op=op)

    def suggestions(self, *, wiki=None, **args):
        result = self.store.view("owner", "knowledge_wiki_suggestions", {"wiki_id": wiki or self.wiki, **args})
        self.assertNotIn("error", result, result)
        return result

    def queue(self, **args):
        result = self.store.view("owner", "knowledge_proposed", {"wiki_id": args.pop("wiki_id", self.wiki), **args})
        self.assertNotIn("error", result, result)
        return result

    def not_now(self, item, *, op=None, actor="owner"):
        return self.command("knowledge.dismiss_wiki_suggestion", {"open_facts": item["open_facts"]},
                            {"wiki_id": self.wiki, "suggestion_id": item["id"]}, op=op, actor=actor)

    def undo(self, operation, *, actor="owner"):
        return self.command("knowledge.undo_wiki_suggestion_dismiss", {},
                            {"wiki_id": self.wiki, "operation_id": operation}, actor=actor)

    def states(self):
        return dict(self.sql("SELECT id,state FROM knowledge_facts"))

    def test_open_suggestions_are_separate_from_the_proposed_queue_and_search(self):
        first = self.committed(self.propose("Shorebirds"))
        second = self.committed(self.propose(" shorebirds "))
        self.assertEqual(first["suggestion_id"], second["suggestion_id"])
        self.assertEqual(self.states(), {first["fact_id"]: "suggested", second["fact_id"]: "suggested"})
        self.assertEqual(self.queue()["count"], 0)
        self.assertEqual(self.queue(tonight=True)["count"], 0)
        self.assertEqual(self.queue(dossier_id=self.opening["id"])["count"], 0)
        self.assertEqual(self.queue(set_aside=True)["count"], 0)
        self.assertEqual(self.sql("SELECT source_id FROM search_documents WHERE source LIKE 'knowledge%'"), [])
        self.assertEqual(self.suggestions()["count"], 1)
        self.assertEqual(self.suggestions()["items"][0]["count"], 2)
        self.assertEqual(self.suggestions()["items"][0]["name"].lower(), "shorebirds")
        recorded = self.command("knowledge.record_proposed",
                                {"facts": [{"fact_id": first["fact_id"], "fact_revision": 1}]}, {"wiki_id": self.wiki})
        self.rejected(recorded, "FORBIDDEN")
        self.rejected(self.propose("Research", placement={"new_page": {"name": "Birds", "kind": "Project"},
                                                           "field": "Count", "section": "Trips"}),
                      "INVALID_ARGUMENT")
        other = self.committed(self.create("Other"))["wiki_id"]
        self.committed(self.propose("Shorebirds", wiki=other))
        self.assertEqual(self.suggestions()["items"][0]["count"], 2)
        self.assertEqual(self.suggestions(wiki=other)["items"][0]["count"], 1)

    def record(self, fact):
        return self.committed(self.command("knowledge.record_proposed", {
            "facts": [{"fact_id": fact["fact_id"], "fact_revision": fact["fact_revision"]}],
        }, {"wiki_id": self.wiki}))

    def record_survey_page(self):
        survey = self.committed(self.propose(placement={
            "new_page": {"name": "Survey", "kind": "Project"},
            "field": "Date", "section": "Observations",
        }))
        return self.record(survey)["created_page_ids"][0]

    def test_new_wiki_suggestion_cannot_answer_an_open_question(self):
        page = self.record_survey_page()
        question = self.committed(self.propose(kind="question", words="How many shorebirds were counted?",
                                              placement={"page_id": page, "field": "Count", "section": "Observations"}))
        self.record(question)
        before = self.states()

        self.rejected(self.propose("Shorebirds", answers={"fact_id": question["fact_id"]}), "INVALID_ARGUMENT")
        self.assertEqual(self.states(), before)
        self.assertEqual(self.suggestions()["count"], 0)

    def test_new_wiki_suggestion_cannot_be_a_table_offer(self):
        page = self.record_survey_page()
        table = {"page_id": page, "section": "Observations"}
        self.committed(self.command("knowledge.page_view_set", {
            "kind": "table", "section": table["section"], "columns": ["Date"],
        }, {"page_id": page}, {"view_revision": 0}))
        before = self.states()

        self.rejected(self.propose("Shorebirds", offered_for=table), "INVALID_ARGUMENT")
        self.assertEqual(self.states(), before)
        self.assertEqual(self.suggestions()["count"], 0)

    def test_not_now_only_parks_facts_from_the_read_and_undo_brings_them_back(self):
        first = self.committed(self.propose("Shorebirds"))
        earlier = self.suggestions()["items"][0]
        later = self.committed(self.propose("Shorebirds"))
        forward = self.not_now(earlier, op="park-first")
        self.committed(forward)
        self.assertEqual(self.not_now(earlier, op="park-first"), forward)
        item = self.suggestions()["items"][0]
        self.assertEqual(item["count"], 2)
        self.assertEqual(item["open_facts"], [{"fact_id": later["fact_id"], "fact_revision": 1}])
        parked = self.queue(set_aside=True)["groups"][0]["facts"][0]
        self.assertEqual((parked["fact_id"], parked["aside_reason"]), (first["fact_id"], "outside Keeps"))
        self.rejected(self.undo("park-first", actor="agent-a"), "FORBIDDEN")
        self.committed(self.undo("park-first"))
        self.assertEqual(self.queue(set_aside=True)["count"], 0)
        self.assertEqual(self.suggestions()["items"][0]["count"], 2)
        self.assertEqual(len(self.suggestions()["items"][0]["open_facts"]), 2)

    def test_hidden_suggestion_reappears_and_keep_removes_the_fact_from_it(self):
        first = self.committed(self.propose("Shorebirds"))
        self.committed(self.not_now(self.suggestions()["items"][0], op="park-all"))
        self.assertEqual(self.suggestions()["count"], 0)
        self.committed(self.propose("Shorebirds"))
        self.assertEqual(self.suggestions()["items"][0]["count"], 2)
        self.committed(self.command("knowledge.keep_set_aside", {},
                                   {"wiki_id": self.wiki, "fact_id": first["fact_id"]}, {"fact_revision": 2}))
        self.assertEqual(self.queue()["count"], 1)
        self.assertEqual(self.suggestions()["items"][0]["count"], 1)
        self.rejected(self.undo("park-all"), "FORBIDDEN")

    def test_create_moves_open_and_earlier_parked_facts_atomically(self):
        first = self.committed(self.propose("Shorebirds"))
        self.committed(self.not_now(self.suggestions()["items"][0]))
        second = self.committed(self.propose("Shorebirds"))
        source = {"wiki_id": self.wiki, "suggestion_id": first["suggestion_id"]}
        self.rejected(self.create("Birds renamed", source, keeper_id="owner"), "INVALID_RECIPIENT")
        self.assertEqual(self.states(), {first["fact_id"]: "set_aside", second["fact_id"]: "suggested"})
        self.assertEqual(self.sql("SELECT name FROM knowledge_wikis"), [("Household",)])

        move = WikiSuggestions._move_wiki_suggestion

        def interrupted(store, *args):
            move(store, *args)
            raise Refusal("INVALID_ARGUMENT", "Abort after moving the facts")

        with patch.object(WikiSuggestions, "_move_wiki_suggestion", interrupted):
            self.rejected(self.create("Birds renamed", source, op="aborted-create"), "INVALID_ARGUMENT")
        self.assertEqual(self.states(), {first["fact_id"]: "set_aside", second["fact_id"]: "suggested"})
        self.assertEqual(self.suggestions()["items"][0]["count"], 2)
        self.assertEqual(self.sql("SELECT name FROM knowledge_wikis"), [("Household",)])

        receipt = self.create("Birds renamed", source, op="create-birds")
        result = self.committed(receipt)
        self.assertEqual(self.create("Birds renamed", source, op="create-birds"), receipt)
        self.assertEqual({row["fact_id"] for row in result["moved_facts"]}, {first["fact_id"], second["fact_id"]})
        self.assertEqual(self.queue(wiki_id=result["wiki_id"])["count"], 2)
        self.assertEqual(self.queue(set_aside=True)["count"], 0)
        self.assertEqual(self.suggestions()["count"], 0)
        self.rejected(self.create("Duplicate", source), "FACT_STATE")
        self.assertEqual(len(self.sql("SELECT id FROM knowledge_wikis")), 2)

    def test_suggestions_are_ordered_and_read_in_bounded_pages(self):
        for i in range(7):
            with patch("aim_next.wiki_proposals._now_ms", return_value=1000 + i):
                self.committed(self.propose("Suggestion " + str(i)))
        first = self.suggestions()
        self.assertEqual(first["count"], 7)
        self.assertEqual([item["name"] for item in first["items"]],
                         ["Suggestion " + str(i) for i in range(6, 1, -1)])
        second = self.suggestions(cursor=first["next_cursor"])
        self.assertEqual(second["count"], 7)
        self.assertEqual([item["name"] for item in second["items"]], ["Suggestion 1", "Suggestion 0"])
        self.assertIsNone(second["next_cursor"])

    def test_one_suggestion_has_at_most_twenty_five_open_facts(self):
        for _ in range(25):
            self.committed(self.propose("Shorebirds"))
        self.rejected(self.propose("Shorebirds"), "LIMIT")
        item = self.suggestions()["items"][0]
        self.assertEqual((len(item["open_facts"]), item["count"]), (25, 25))
        self.committed(self.not_now(item, op="park-a-full-group"))
        self.committed(self.propose("Shorebirds"))
        self.assertEqual(self.suggestions()["items"][0]["count"], 26)
        self.rejected(self.undo("park-a-full-group"), "LIMIT")
        self.assertEqual(self.queue(set_aside=True)["count"], 25)

    def test_create_prioritizes_open_facts_when_older_decisions_exceed_the_transfer_limit(self):
        for _ in range(4):
            for _ in range(25):
                self.committed(self.propose("Shorebirds"))
            self.committed(self.not_now(self.suggestions()["items"][0]))
        open_fact = self.committed(self.propose("Shorebirds"))
        source = {"wiki_id": self.wiki, "suggestion_id": open_fact["suggestion_id"]}
        result = self.committed(self.create("Birds", source))
        moved = {entry["fact_id"] for entry in result["moved_facts"]}
        self.assertEqual(len(moved), 100)
        self.assertIn(open_fact["fact_id"], moved)
        self.assertEqual(self.queue(wiki_id=result["wiki_id"])["count"], 100)
        self.assertEqual(self.queue(set_aside=True)["count"], 1)
        self.assertEqual(self.suggestions()["count"], 0)
