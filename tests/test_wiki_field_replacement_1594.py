from __future__ import annotations

import json

from reader_fixture import ReaderCase
from test_agent_verbs import AgentVerbCase


class WikiFieldReplacementCase(ReaderCase):
    def setUp(self):
        super().setUp()
        self.page = self.committed(self.command("knowledge.page_create", {
            "name": "Stations", "kind": "Log",
        }, {"topic_id": "t1"}))["page_id"]
        self.slot = {"page_id": self.page, "section": "Readings", "field": "Status"}
        self.old = self.add("North Dock", "The north dock is closed.")
        self.new = self.add("West Dock", "The west dock is open.")
        self.previous = {"fact_id": self.old, "subject": "North Dock", "words": "The north dock is closed."}

    def add(self, subject, words):
        return self.committed(self.command("knowledge.add", {
            "subject": subject, "words": words, "sources": [],
        }, {"topic_id": "t1"}))["fact_id"]

    def place(self, fact, *, revision=1, op=None, actor="owner", **args):
        return self.command("knowledge.place", {**self.slot, **args}, {"fact_id": fact},
                            {"fact_revision": revision}, actor=actor, op=op)

    def occupy(self):
        first = self.committed(self.place(self.old, cardinality="one", value="Closed"))
        self.assertNotIn("displaced", first)

    def snapshot(self):
        return self.sql("SELECT id,subject,words,revision,state,superseded_by,about,section,field,value "
                        "FROM knowledge_facts ORDER BY id")

    def test_occupied_page_refuses_a_different_subject_without_moving_either_fact(self):
        self.occupy()
        before = self.snapshot()
        refused = self.place(self.new, op="occupied", actor="agent-a")
        self.rejected(refused, "FIELD_OCCUPIED")
        self.assertEqual(refused["error"]["message"],
                         "Status already holds North Dock's value on this page. "
                         "Make Readings a records table first, or place with replace.")
        self.assertEqual(refused, self.place(self.new, op="occupied", actor="agent-a"))
        self.rejected(self.place(self.new, section="Another section", replace=False), "FIELD_OCCUPIED")
        self.assertEqual(self.snapshot(), before)

    def test_explicit_replacement_returns_old_words_and_replays_the_receipt_once(self):
        self.occupy()
        receipt = self.place(self.new, replace=True, op="intentional")
        self.assertEqual(self.committed(receipt)["displaced"], [self.previous])
        self.assertEqual(receipt, self.place(self.new, replace=True, op="intentional"))
        self.assertEqual(self.sql("SELECT state,revision,superseded_by FROM knowledge_facts WHERE id=?", (self.old,)),
                         [("superseded", 3, self.new)])
        self.assertEqual(self.sql("SELECT state,revision,about FROM knowledge_facts WHERE id=?", (self.new,)),
                         [("current", 2, self.page)])
        repeat = self.committed(self.place(self.new, revision=2, replace=True))
        self.assertFalse(repeat["changed"])
        self.assertNotIn("displaced", repeat)

    def test_same_normalized_subject_reports_displacement_without_the_flag(self):
        self.occupy()
        update = self.add("  NORTH   dock ", "The north dock reopened.")
        receipt = self.committed(self.place(update, field="STATUS", section="Dispatch"))
        self.assertEqual(receipt["displaced"], [self.previous])
        self.assertEqual(self.sql("SELECT superseded_by FROM knowledge_facts WHERE id=?", (self.old,)), [(update,)])

    def test_records_can_keep_both_subjects_and_update_just_one(self):
        self.committed(self.command("knowledge.page_view_set", {
            "section": "Readings", "kind": "table", "rows": "records", "columns": ["Status"],
        }, {"page_id": self.page}, {"view_revision": 0}))
        self.occupy()
        self.assertNotIn("displaced", self.committed(self.place(self.new)))
        update = self.add("North Dock", "The north dock reopened.")
        self.assertEqual(self.committed(self.place(update))["displaced"], [self.previous])
        current = self.store.view("owner", "knowledge_page", {"page_id": self.page})["items"]
        self.assertEqual({row["fact_id"] for row in current}, {update, self.new})

    def test_replace_respects_approval_and_recording_an_accepted_proposal_stays_explicit(self):
        self.occupy()
        wiki = self.committed(self.command("wiki.create", {
            "name": "Dock log", "purpose": "keeps", "keeper_id": "agent-a", "approve_first": True,
        }, {"topic_id": "t1"}, actor="agent-a"))["wiki_id"]
        self.sql("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,1)", (wiki, self.page))
        before = self.snapshot()
        for flags in ({}, {"replace": True}):
            denied = self.place(self.new, actor="agent-a", **flags)
            self.rejected(denied, "FORBIDDEN")
            self.assertNotIn(self.previous["subject"], denied["error"]["message"])
        self.assertEqual(self.snapshot(), before)
        proposed = self.committed(self.command("knowledge.propose", {
            "subject": "South Dock", "words": "Ready for use.", "placement": self.slot, "why": "Updated log",
            "source": {"kind": "message", "ref": self.opening["id"]},
        }, {"wiki_id": wiki, "topic_id": "t1"}, actor="agent-a"))
        choice = {key: proposed[key] for key in ("fact_id", "fact_revision")}
        recorded = self.committed(self.command("knowledge.record_proposed", {"facts": [choice]}, {"wiki_id": wiki}))
        self.assertEqual(recorded["displaced"], [
            {"fact_id": self.old, "fact_revision": 3, "replacement": proposed["fact_id"]},
        ])

    def test_replace_requires_a_boolean_and_does_not_change_many_fields(self):
        self.committed(self.place(self.old, cardinality="many"))
        for bad in (1, 0, None, "true", []):
            with self.subTest(bad=bad):
                self.rejected(self.place(self.new, replace=bad), "INVALID_ARGUMENT")
        self.assertNotIn("displaced", self.committed(self.place(self.new, replace=True)))
        self.assertEqual(self.sql("SELECT count(*) FROM knowledge_facts WHERE state='current' AND about=?",
                                  (self.page,)), [(2,)])


class WikiFieldReplacementCLICase(AgentVerbCase):
    def test_plain_cli_reports_explicit_and_automatic_replacements(self):
        def create(*args):
            code, output, error = self.run_cli("--json", *args)
            self.assertEqual(code, 0, (output, error))
            return self.committed(json.loads(output.splitlines()[0]))

        page = create("page", "new", "t1", "--name", "Stations", "--kind", "Log")["page_id"]
        args = ("--page", page, "--field", "Status", "--section", "Readings", "--expected", "1")
        north, west, update = [
            create("know", "add", "t1", "--subject", subject, words)["fact_id"]
            for subject, words in (("North", "Closed today."), ("West", "Open now."), ("WEST", "Closing soon."))
        ]
        create("fact", "place", north, *args, "--cardinality", "one", "--value", "Closed")
        code, output, error = self.run_cli("fact", "place", west, *args)
        self.assertNotEqual(code, 0)
        self.assertIn("FIELD_OCCUPIED", error)
        for fact, flags, line in ((west, ("--replace",), "Replaced North: Closed today."),
                                  (update, (), "Replaced West: Open now.")):
            code, output, error = self.run_cli("fact", "place", fact, *args, *flags)
            self.assertEqual((code, error), (0, ""), output)
            self.assertEqual(output.splitlines(), [f"Placed {fact} revision 2", line])
