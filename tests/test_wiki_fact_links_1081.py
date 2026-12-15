from __future__ import annotations

import sqlite3

from aim_next.knowledge_pages import PAGE_VALUES
from aim_next.wiki_fact_links import LINKED_FROM, LINK_WINDOW_MIN, NAME_CANDIDATE_LIMIT, NAME_TARGETS
from reader_fixture import ReaderCase


class WikiFactLinksCase(ReaderCase):
    def page(self, name, topic="t1"):
        return self.committed(self.command("knowledge.page_create", {
            "name": name, "kind": "Person",
        }, {"topic_id": topic}))["page_id"]

    def add(self, topic="t1", **args):
        return self.command("knowledge.add", {
            "subject": "Visit", "words": "Sam visited Dr. Blair and Kim.", "sources": [], **args,
        }, {"topic_id": topic})

    def place(self, fact, page):
        return self.committed(self.command("knowledge.place", {
            "page_id": page, "field": "Dentist", "section": "Health", "value": "Practice",
        }, {"fact_id": fact}, {"fact_revision": 1}))["fact_revision"]

    def link(self, page, facts, linked=True, *, actor="owner", op=None):
        return self.command("knowledge.page_link", {
            "facts": [{"fact_id": fact, "fact_revision": revision} for fact, revision in facts],
            "linked": linked,
        }, {"page_id": page}, actor=actor, op=op)

    def undo(self, page, batch, *, actor="owner", op=None):
        return self.command("knowledge.page_link_undo", {}, {
            "page_id": page, "operation_id": batch,
        }, actor=actor, op=op)

    def linked(self, page, actor="owner", **args):
        return self.store.view(actor, "knowledge_page_linked_from", {"page_id": page, **args})

    def private_topic(self):
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Private", "team": []}))
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT INTO topics(id,workspace_id,title,creator_id,version) "
                       "VALUES ('t-private','w2','Private','owner',1)")
        return "t-private"

    def test_link_and_unlink_batches_replay_and_undo_only_changed_edges(self):
        original, target = self.page("Sam"), self.page("Dr. Blair")
        first, second, unplaced = (self.committed(self.add())["fact_id"] for _ in range(3))
        for fact in first, second:
            self.place(fact, original)
        self.committed(self.link(target, [(first, 2)]))
        selection = [(first, 3), (second, 2), (unplaced, 1)]
        receipt = self.link(target, selection, op="link-batch")
        self.assertEqual(self.committed(receipt)["facts"], [
            {"fact_id": second, "fact_revision": 3}, {"fact_id": unplaced, "fact_revision": 2},
        ])
        self.assertEqual(self.link(target, selection, op="link-batch"), receipt)
        repeats = [(first, 3), (second, 3), (unplaced, 2)]
        self.assertFalse(self.committed(self.link(target, repeats))["changed"])
        self.assertEqual(self.sql("SELECT act FROM knowledge_history WHERE operation_id='link-batch'"),
                         [("linked",), ("linked",)])

        one = self.linked(target, limit=2)
        two = self.linked(target, limit=2, cursor=one["next_cursor"])
        rows = {fact["fact_id"]: fact["original_page"] for fact in one["items"] + two["items"]}
        placed = {"page_id": original, "name": "Sam", "topic_id": "t1"}
        self.assertEqual(rows, {first: placed, second: placed, unplaced: None})
        self.assertIsNone(two["next_cursor"])
        self.rejected(self.undo(target, "link-batch", actor="agent-b"), "FORBIDDEN")
        self.rejected(self.undo(original, "link-batch"), "FORBIDDEN")
        undo = self.undo(target, "link-batch", op="undo-batch")
        self.assertEqual(self.committed(undo)["undo_of"], "link-batch")
        self.assertEqual(self.undo(target, "link-batch", op="undo-batch"), undo)
        self.rejected(self.undo(target, "link-batch"), "REVISION_CONFLICT")
        self.assertEqual([row["fact_id"] for row in self.linked(target)["items"]], [first])

        selection = [(first, 3), (second, 4)]
        self.committed(self.link(target, selection, False, op="unlink-batch"))
        self.assertFalse(self.committed(self.link(target, [(first, 4), (second, 4)], False))["changed"])
        self.assertEqual(self.linked(target)["items"], [])
        self.committed(self.undo(target, "unlink-batch"))
        self.assertEqual([row["fact_id"] for row in self.linked(target)["items"]], [first])
        self.assertEqual(self.sql("SELECT about,field,section,value FROM knowledge_facts WHERE id IN (?,?)",
                                  (first, second)), [(original, "dentist", "Health", "Practice")] * 2)
        self.assertEqual(self.sql("SELECT about FROM knowledge_facts WHERE id=?", (unplaced,)), [(None,)])

    def test_batch_access_and_revision_checks_are_atomic(self):
        page = self.page("Dr. Blair")
        readable = self.committed(self.add())["fact_id"]
        second = self.committed(self.add())["fact_id"]
        private = self.private_topic()
        hidden = self.committed(self.add(private))["fact_id"]
        hidden_page = self.page("Private doctor", private)
        self.rejected(self.link(page, [(readable, 1), (hidden, 99)], actor="agent-a"), "FORBIDDEN")
        self.rejected(self.link(page, [(readable, 1), (hidden, 1)]), "FORBIDDEN")
        self.rejected(self.link(hidden_page, [(readable, 1)], actor="agent-a"), "FORBIDDEN")
        self.rejected(self.link(page, [(readable, 1), (second, 2)]), "REVISION_CONFLICT")
        self.rejected(self.link(page, [(readable, 1)] * 2), "INVALID_ARGUMENT")
        self.rejected(self.link(page, [(readable, 1)] * 26), "INVALID_ARGUMENT")
        self.rejected(self.link(page, [(readable, 1)], "false"), "INVALID_ARGUMENT")
        self.assertEqual(self.linked(page)["items"], [])
        self.assertEqual(self.sql("SELECT DISTINCT revision FROM knowledge_facts"), [(1,)])
        self.assertEqual(self.linked(hidden_page, "agent-a")["error"]["code"], "FORBIDDEN")
        self.assertEqual(self.linked(page, "outsider")["error"]["code"], "FORBIDDEN")
        self.committed(self.link(page, [(readable, 1), (second, 1)], op="link-before-edit"))
        self.committed(self.command("knowledge.retire", {}, {"fact_id": second}, {"fact_revision": 2}))
        self.rejected(self.undo(page, "link-before-edit"), "REVISION_CONFLICT")
        self.assertEqual([row["fact_id"] for row in self.linked(page)["items"]], [readable])
        self.assertEqual(self.sql("SELECT count(*) FROM knowledge_links WHERE rel='page_link'"), [(2,)])

    def test_reads_suppress_outcome_mismatches_even_if_an_edge_exists(self):
        page = self.page("Target")
        private = self.private_topic()
        hidden_page = self.page("Unshared", private)
        hidden = self.committed(self.add(private))["fact_id"]
        visible = self.committed(self.add())["fact_id"]
        # Simulate mixed-scope rows already in storage; the public writer refuses them.
        with sqlite3.connect(self.path) as db:
            db.executemany("INSERT INTO knowledge_links VALUES (?,'page_link','page',?)",
                           [(hidden, page), (visible, page)])
            db.execute("UPDATE knowledge_facts SET about=? WHERE id=?", (hidden_page, visible))
        rows = self.linked(page, "agent-a", limit=1)
        self.assertIsNone(rows["next_cursor"])
        self.assertEqual([(row["fact_id"], row["original_page"]) for row in rows["items"]], [(visible, None)])
        self.assertNotIn(hidden_page, str(rows))

    def test_only_explicit_names_resolve_in_add_and_recorded_proposals(self):
        sam, blair = self.page("Sam"), self.page("Dr. Blair")
        private = self.private_topic()
        self.page("Kim", private)
        marked = self.committed(self.add(names=["DR.  BLAIR", "Kim"]))["fact_id"]
        legacy = self.committed(self.add())["fact_id"]
        self.place(marked, sam)
        self.place(legacy, sam)
        wiki = self.committed(self.command("wiki.create", {
            "name": "Family records", "purpose": "keeps",
        }, {"topic_id": "t1"}))["wiki_id"]
        proposed = self.committed(self.command("knowledge.propose", {
            "subject": "Another visit", "words": "Sam visited Dr. Blair and Kim.", "why": "From the visit record",
            "source": {"kind": "message", "ref": self.opening["id"]}, "names": ["Kim", "Dr. Blair"],
        }, {"wiki_id": wiki, "topic_id": "t1"}, actor="agent-a"))["fact_id"]
        self.committed(self.command("knowledge.record_proposed", {
            "facts": [{"fact_id": proposed, "fact_revision": 1}],
        }, {"wiki_id": wiki}))
        self.committed(self.command("knowledge.place", {
            "page_id": sam, "field": "Family", "section": "About",
        }, {"fact_id": proposed}, {"fact_revision": 2}))

        def names():
            items = self.store.view("agent-a", "knowledge_page", {"page_id": sam})["items"]
            return {item["fact_id"]: item["names"] for item in items}

        self.assertEqual(names(), {marked: [
            {"name": "DR.  BLAIR", "page_id": blair}, {"name": "Kim", "page_id": None},
        ], proposed: [
            {"name": "Kim", "page_id": None}, {"name": "Dr. Blair", "page_id": blair},
        ], legacy: []})
        duplicate = self.page("Dr. Blair")
        self.assertIsNone(names()[marked][0]["page_id"])
        self.committed(self.command("knowledge.page_retire", {}, {"page_id": duplicate}))
        self.assertEqual(names()[marked][0]["page_id"], blair)
        kim = self.page("Kim")
        self.assertEqual(names()[proposed][0]["page_id"], kim)
        self.rejected(self.add(names=["Sam"] * 9), "INVALID_ARGUMENT")
        self.rejected(self.add(names=[{"name": "Sam"}]), "INVALID_ARGUMENT")
        self.rejected(self.add(names=[" "]), "INVALID_ARGUMENT")
        self.assertEqual(self.sql("SELECT count(*) FROM knowledge_facts"), [(3,)])

    def test_new_page_undo_keeps_incoming_fact_links(self):
        wiki = self.committed(self.command("wiki.create", {
            "name": "Family records", "purpose": "keeps",
        }, {"topic_id": "t1"}))["wiki_id"]
        page = self.committed(self.command("knowledge.wiki_page_create", {
            "name": "Dr. Blair", "kind": "Person", "allow_duplicate": False, "instructions": "",
            "attachments": [], "photo_ref": None,
        }, {"wiki_id": wiki}, op="create"))["page_id"]
        fact = self.committed(self.add())["fact_id"]
        self.committed(self.link(page, [(fact, 1)], op="link-to-new"))
        target = {"wiki_id": wiki, "operation_id": "create"}
        self.rejected(self.command("knowledge.wiki_page_create_undo", {}, target), "REVISION_CONFLICT")
        self.committed(self.undo(page, "link-to-new"))
        self.committed(self.command("knowledge.wiki_page_create_undo", {}, target))

    def test_footer_can_continue_after_an_entire_window_of_retired_facts(self):
        page = self.page("Destination")
        retired = [("k-old-%03d" % index,) for index in range(LINK_WINDOW_MIN)]
        current = "k-young"
        with sqlite3.connect(self.path) as db:
            db.executemany("INSERT INTO knowledge_facts(id,workspace_id,topic_id,state,subject,words,author_id,created_ms) "
                           "VALUES (?,'w1','t1','retired','Visit','An older fact','owner',1)", retired)
            db.execute("INSERT INTO knowledge_facts(id,workspace_id,topic_id,subject,words,author_id,created_ms) "
                       "VALUES (?,'w1','t1','Visit','A current fact','owner',2)", (current,))
            db.executemany("INSERT INTO knowledge_links VALUES (?,'page_link','page',?)",
                           [(fact_id, page) for fact_id, in retired + [(current,)]])
        first = self.linked(page, limit=1)
        self.assertEqual(first["items"], [])
        self.assertEqual(first["next_cursor"], retired[-1][0])
        second = self.linked(page, limit=1, cursor=first["next_cursor"])
        self.assertEqual([row["fact_id"] for row in second["items"]], [current])
        self.assertIsNone(second["next_cursor"])

    def test_busy_exact_name_remains_unresolved_at_the_candidate_bound(self):
        sam, doctor = self.page("Sam"), self.page("Dr. Blair")
        fact = self.committed(self.add(names=["Dr. Blair"]))["fact_id"]
        self.place(fact, sam)
        with sqlite3.connect(self.path) as db:
            db.executemany("INSERT INTO knowledge_pages(id,workspace_id,topic_id,name,name_key,kind,state,created_ms) "
                           "VALUES (?,'w1','t1','Dr. Blair','dr. blair','Person','retired',1)",
                           [("kp-old-%03d" % index,) for index in range(NAME_CANDIDATE_LIMIT)])
        item, = self.store.view("owner", "knowledge_page", {"page_id": sam})["items"]
        self.assertEqual(item["names"], [{"name": "Dr. Blair", "page_id": None}])
        self.assertNotIn(doctor, str(item["names"]))

    def test_reads_seek_on_the_link_and_name_indexes(self):
        links = self.sql("EXPLAIN QUERY PLAN " + LINKED_FROM, {
            "workspace": "w1", "page": "kp-1", "after": "k-1", "limit": 2,
        })
        self.assertIn("knowledge_link_target (target_kind=? AND target_id=? AND rel=? AND fact_id>?)", str(links))
        self.assertNotIn("TEMP B-TREE", str(links))
        matches = self.sql("EXPLAIN QUERY PLAN " + NAME_TARGETS, {
            "workspace": "w1", "keys": '["sam"]', "budget": NAME_CANDIDATE_LIMIT,
            "lookahead": NAME_CANDIDATE_LIMIT + 1,
        })
        self.assertIn("knowledge_page_name (workspace_id=? AND name_key=?)", str(matches))
        self.assertNotIn("TEMP B-TREE", str(matches))
        page = self.sql("EXPLAIN QUERY PLAN " + PAGE_VALUES, {"topic": "t1", "page": "kp-1"})
        self.assertIn("sqlite_autoindex_knowledge_links", str(page))
