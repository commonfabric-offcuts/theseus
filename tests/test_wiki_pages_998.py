from __future__ import annotations

import json
import sqlite3

from aim_next.knowledge_pages import DUPLICATE_FACTS, PAGE_VALUES
from reader_fixture import ReaderCase
from test_agent_verbs import AgentVerbCase


class WikiPageCase(ReaderCase):
    def page(self, name="Sam Rivera", kind="Person", topic="t1", actor="owner", op=None):
        return self.command("knowledge.page_create", {"name": name, "kind": kind},
                            {"topic_id": topic}, actor=actor, op=op)

    def fact(self, words, topic="t1"):
        receipt = self.command("knowledge.add", {"subject": "Observation", "words": words, "sources": []},
                               {"topic_id": topic})
        return self.committed(receipt)["fact_id"]

    def place(self, fact, page, revision=1, *, actor="owner", op=None, **overrides):
        args = {"page_id": page, "field": "Allergies", "section": "Health", **overrides}
        return self.command("knowledge.place", args, {"fact_id": fact}, {"fact_revision": revision},
                            actor=actor, op=op)

    def topic(self, workspace_id, topic_id):
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES (?,?,?,'owner',1)",
                       (topic_id, workspace_id, topic_id))

    def show(self, page, **args):
        return self.store.view("owner", "knowledge_page", {"page_id": page, **args})

    def test_place_and_move_keeps_fact_identity_and_many_values(self):
        first = self.committed(self.page())["page_id"]
        second = self.committed(self.page("Alex Rivera"))["page_id"]
        tree, pollen = self.fact("Sam is allergic to walnuts."), self.fact("Sam is allergic to pollen.")
        placed = self.place(tree, first, value="Walnuts", op="place-tree")
        self.assertEqual(placed, self.place(tree, first, value="Walnuts", op="place-tree"))
        self.assertEqual(self.committed(placed)["fact_revision"], 2)
        self.committed(self.place(pollen, first, field="allergies", value="Pollen"))
        values = self.show(first)
        self.assertEqual(values["page"]["name"], "Sam Rivera")
        self.assertCountEqual([(row["fact_id"], row["field"], row["value"]) for row in values["items"]],
                              [(tree, "Allergies", "Walnuts"), (pollen, "Allergies", "Pollen")])
        one = self.show(first, limit=1)
        two = self.show(first, limit=1, cursor=one["next_cursor"])
        self.assertCountEqual([one["items"][0]["fact_id"], two["items"][0]["fact_id"]], [tree, pollen])
        self.assertIsNone(two["next_cursor"])
        self.rejected(self.place(tree, second, 1), "REVISION_CONFLICT")
        moved = self.committed(self.place(tree, second, 2, section="Food", op="move-tree"))
        self.assertEqual((moved["fact_id"], moved["fact_revision"]), (tree, 3))
        self.assertFalse(self.committed(self.place(tree, second, 3, section="Food"))["changed"])
        self.assertEqual([row["fact_id"] for row in self.show(first)["items"]], [pollen])
        self.assertEqual(self.show(second)["items"][0]["value"], "Walnuts")
        self.assertEqual(self.sql("SELECT ref FROM search_documents WHERE source='knowledge' AND source_id=?", (tree,)),
                         [(second,)])
        detail = self.sql("SELECT detail FROM knowledge_history WHERE operation_id='move-tree'")[0][0]
        self.assertEqual(json.loads(detail)["before"]["page_id"], first)

    def test_one_value_replacement_survives_page_retirement(self):
        page = self.committed(self.page())["page_id"]
        old, new = self.fact("Old address in Auburn."), self.fact("New address in Bend.")
        self.committed(self.place(old, page, field="Address", cardinality="one"))
        self.committed(self.place(new, page, field="ADDRESS", section="About", op="replace-value"))
        self.assertEqual([row["fact_id"] for row in self.show(page)["items"]], [new])
        page_target = {"page_id": page}
        self.committed(self.command("knowledge.page_retire", {}, page_target))
        self.assertFalse(self.committed(self.command("knowledge.page_retire", {}, page_target))["changed"])
        self.assertEqual(self.show(page)["page"]["state"], "retired")
        self.assertEqual({row["fact_id"]: row["state"] for row in self.show(page, history=True)["items"]},
                         {old: "superseded", new: "current"})
        self.assertEqual(self.sql("SELECT act,target_revision FROM knowledge_history "
                                  "WHERE target_id=? AND operation_id='replace-value'", (old,)),
                         [("superseded", 3)])
        self.assertEqual(self.store.view("owner", "knowledge_fact", {"fact_id": old})["fact"]["replaced_by"]["fact_id"],
                         new)
        self.assertEqual(self.sql("SELECT source_id FROM search_documents WHERE source='knowledge_page'"), [])
        self.rejected(self.place(new, page, 2, field="Other"), "PAGE_STATE")

    def test_correcting_a_placed_fact_keeps_its_field_and_history(self):
        page = self.committed(self.page())["page_id"]
        old = self.fact("Old address in Auburn.")
        self.committed(self.place(old, page, field="Address", cardinality="one", value="Auburn"))
        args = {"subject": "Address", "words": "The current address is in Bend.", "sources": []}
        target, expected = {"fact_id": old}, {"fact_revision": 2}
        corrected = self.command("knowledge.supersede", args, target, expected, op="correct-address")
        new = self.committed(corrected)["fact_id"]
        self.assertEqual(self.command("knowledge.supersede", args, target, expected, op="correct-address"), corrected)
        self.assertEqual([(row["fact_id"], row["field"], row["section"], row["words"], row["value"])
                          for row in self.show(page)["items"]],
                         [(new, "Address", "Health", "The current address is in Bend.", None)])
        history = {row["fact_id"]: row for row in self.show(page, history=True)["items"]}
        self.assertEqual((history[old]["state"], history[old]["value"], history[old]["superseded_by"]),
                         ("superseded", "Auburn", new))
        self.assertEqual(self.sql("SELECT source_id,ref FROM search_documents WHERE source='knowledge'"), [(new, page)])
        self.assertEqual(self.store.view("owner", "knowledge_fact", {"fact_id": new})["fact"]["supersedes"]["fact_id"],
                         old)

    def test_correcting_a_disputed_fact_cannot_displace_a_newer_one_value_fact(self):
        page = self.committed(self.page())["page_id"]
        disputed = self.fact("An earlier address in Auburn.")
        self.committed(self.place(disputed, page, field="Address", cardinality="one"))
        self.committed(self.command("knowledge.mark_wrong", {}, {"fact_id": disputed}, {"fact_revision": 2}))
        current = self.fact("The house is in Bend.")
        self.committed(self.place(current, page, field="Address"))
        correction = {"subject": "Address", "words": "The corrected address is Eugene.", "sources": []}
        self.rejected(self.command("knowledge.supersede", correction, {"fact_id": disputed}, {"fact_revision": 3}),
                      "FIELD_OCCUPIED")
        self.assertEqual([(row["fact_id"], row["fact_revision"]) for row in self.show(page)["items"]], [(current, 2)])
        self.assertEqual(self.sql("SELECT state,revision FROM knowledge_facts WHERE id=?", (disputed,)), [("wrong", 3)])

    def test_one_value_field_is_shared_across_source_topics(self):
        self.topic("w1", "t3")
        page = self.committed(self.page(topic="t3"))["page_id"]
        old = self.fact("This was the old value.", "t1")
        new = self.fact("This is the current value.", "t3")
        self.committed(self.place(old, page, cardinality="one"))
        self.rejected(self.place(new, page, cardinality="many"), "FIELD_CARDINALITY")
        self.committed(self.place(new, page, field="ALLERGIES"))
        self.assertEqual(self.sql("SELECT id,topic_id,revision,state FROM knowledge_facts ORDER BY topic_id"),
                         [(old, "t1", 3, "superseded"), (new, "t3", 2, "current")])
        earlier = self.store.view("agent-a", "knowledge_fact", {"fact_id": old})["fact"]
        self.assertEqual(earlier["replaced_by"]["fact_id"], new)

    def test_page_values_and_duplicate_facts_use_their_indexes(self):
        page = self.committed(self.page())["page_id"]
        self.committed(self.place(self.fact("Sam Rivera is here."), page))
        plan = self.sql("EXPLAIN QUERY PLAN " + PAGE_VALUES +
                        " AND f.state='current' ORDER BY f.state,f.section,f.created_ms DESC,f.id LIMIT :limit",
                        {"topic": "t1", "page": page, "limit": 11})
        self.assertIn("knowledge_page_facts", str(plan))
        self.assertIn("sqlite_autoindex_knowledge_fields", str(plan))
        self.assertNotIn("TEMP B-TREE", str(plan))
        matches = self.sql("EXPLAIN QUERY PLAN " + DUPLICATE_FACTS, ('"Sam Rivera"', "w1", 11))
        self.assertIn("search_fts VIRTUAL TABLE INDEX", str(matches))
        self.assertIn("sqlite_autoindex_knowledge_facts", str(matches))

    def test_lookup_allows_duplicate_names_and_scopes_fact_matches_to_outcome(self):
        first = self.committed(self.page("Sam Rivera"))["page_id"]
        second = self.committed(self.page("SAM RIVERA", "Project"))["page_id"]
        other = self.fact("Call Sam Rivera tomorrow.")
        word_parts = self.fact("Sam called Jamie Rivera.")
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Private", "team": []}))
        self.topic("w2", "t2")
        self.fact("Sam Rivera in another outcome.", "t2")
        lookup = self.store.view("agent-a", "knowledge_page_duplicates",
                                 {"workspace_id": "w1", "name": "Sam Rivera"})
        self.assertCountEqual([row["id"] for row in lookup["pages"]], [first, second])
        self.assertEqual([row["fact_id"] for row in lookup["facts"]], [other])
        self.assertNotIn(word_parts, [row["fact_id"] for row in lookup["facts"]])
        self.assertFalse(lookup["partial"])
        self.assertEqual(self.sql("SELECT count(*) FROM knowledge_uses"), [(0,)])
        kinds = self.store.view("agent-a", "knowledge_page_kinds", {"workspace_id": "w1"})
        self.assertEqual(kinds["items"], ["Person", "Project"])
        self.committed(self.command("knowledge.page_rename", {"name": "Samuel Rivera"}, {"page_id": first}))
        self.assertEqual(self.show(first)["page"]["name"], "Samuel Rivera")
        kinds = self.store.view("agent-a", "knowledge_page_kinds", {"workspace_id": "w1", "limit": 1})
        self.assertEqual((kinds["items"], kinds["next_cursor"]), (["Person"], "Person"))

    def test_outcome_membership_and_destination_are_checked(self):
        self.participation("outsider", True)
        page = self.committed(self.page())["page_id"]
        fact = self.fact("Recorded observation.")
        self.rejected(self.page(actor="outsider"), "FORBIDDEN")
        self.rejected(self.store.view("outsider", "knowledge_page", {"page_id": page}), "FORBIDDEN")
        self.rejected(self.store.view("outsider", "knowledge_page_duplicates",
                                      {"workspace_id": "w1", "name": "Sam Rivera"}), "FORBIDDEN")
        self.rejected(self.place(fact, page, actor="outsider"), "FORBIDDEN")
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Other", "team": ["agent-a"]}))
        self.topic("w2", "t2")
        other = self.committed(self.page(topic="t2"))["page_id"]
        self.rejected(self.place(fact, other, actor="agent-a"), "INVALID_ARGUMENT")
        self.assertEqual(self.sql("SELECT revision,about FROM knowledge_facts WHERE id=?", (fact,)), [(1, None)])


class WikiPageCLICase(AgentVerbCase):
    def rows(self, *args):
        code, output, error = self.run_cli("--json", *args, actor="agent-a")
        self.assertEqual(code, 0, (output, error))
        return [json.loads(line) for line in output.splitlines()]

    def test_cli_creates_places_shows_and_retires(self):
        page = self.committed(self.rows("page", "new", "t1", "--name", "Rivera", "--kind", "Person")[0])["page_id"]
        fact = self.committed(self.rows("know", "add", "t1", "--subject", "Name", "Rivera household")[0])["fact_id"]
        placed = self.rows("fact", "place", fact, "--page", page, "--field", "Name", "--section", "About",
                           "--expected", "1")
        self.assertEqual(self.committed(placed[0])["fact_id"], fact)
        self.assertEqual(self.rows("page", "show", page)[0]["items"][0]["fact_id"], fact)
        self.assertEqual(self.rows("page", "kinds", "w1")[0]["items"], ["Person"])
        self.assertEqual(self.rows("page", "duplicates", "w1", "Rivera")[0]["pages"][0]["id"], page)
        self.committed(self.rows("page", "rename", page, "--name", "Rivera family")[0])
        self.assertEqual(self.rows("page", "show", page)[0]["page"]["name"], "Rivera family")
        self.committed(self.rows("page", "done", page)[0])
        self.assertIsNotNone(self.rows("page", "show", page)[0]["page"]["done_ms"])
        self.committed(self.rows("page", "done", page, "--clear")[0])
        self.assertIsNone(self.rows("page", "show", page)[0]["page"]["done_ms"])
        self.committed(self.rows("page", "retire", page)[0])
        self.assertEqual(self.rows("page", "show", page, "--history")[0]["page"]["state"], "retired")
