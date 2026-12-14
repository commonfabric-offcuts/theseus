from __future__ import annotations

import sqlite3
from unittest.mock import patch

from aim_next import store
from aim_next.contract import LIMITS, _json

from aim_next.wiki_proposals import (
    PROPOSAL_AFTER, PROPOSAL_COUNTS, PROPOSAL_FROM, PROPOSAL_ORDER, RETIRE_EMPTY_RECORDED_PAGES, SET_ASIDE_FROM,
)
from reader_fixture import ReaderCase


class WikiProposalsCase(ReaderCase):
    def setUp(self):
        super().setUp()
        with sqlite3.connect(self.path) as db:
            db.executemany("INSERT INTO knowledge_wikis(id,workspace_id,topic_id,name,mode) "
                           "VALUES (?,'w1','t1',?,'keeps')", [("wiki-main", "Main Wiki"), ("wiki-other", "Other Wiki")])

    def propose(self, *, wiki="wiki-main", actor="agent-a", op=None, **changes):
        args = {"subject": "Address", "words": "Sam’s address is in Bend.", "why": "Fits Keeps",
                "source": {"kind": "message", "ref": self.opening["id"]}, **changes}
        return self.command("knowledge.propose", args, {"wiki_id": wiki, "topic_id": "t1"}, actor=actor, op=op)

    def queue(self, wiki="wiki-main", actor="owner", **args):
        result = self.store.view(actor, "knowledge_proposed", {"wiki_id": wiki, **args})
        self.assertNotIn("error", result, result)
        return result

    def record(self, ids, *, op=None, actor="owner"):
        return self.command("knowledge.record_proposed", {
            "facts": [{"fact_id": fact_id, "fact_revision": revision} for fact_id, revision in ids],
        }, {"wiki_id": "wiki-main"}, actor=actor, op=op)

    def undo(self, forward, *, op=None):
        return self.command("knowledge.record_undo", {}, {"wiki_id": "wiki-main", "operation_id": forward}, op=op)

    @staticmethod
    def named_page(name, kind="Project", field="Observation"):
        return {"new_page": {"name": name, "kind": kind}, "field": field, "section": "Research", "value": "Local"}

    def test_record_groups_new_pages_and_undo_retires_them(self):
        first, second, third = [
            self.committed(self.propose(placement=placement, why="new page: Keep em Out!"))["fact_id"]
            for placement in [self.named_page(" Keep em  Out! "), self.named_page("keep em out!"),
                              self.named_page("Keep em Out!", kind="Campaign")]
        ]
        self.assertEqual(self.sql("SELECT id FROM knowledge_pages"), [])
        queue = self.queue()
        self.assertEqual((queue["count"], queue["new_page_count"], queue["groups"][0]["new_page_count"]),
                         (3, 2, 2))
        self.assertEqual(self.queue(limit=1)["new_page_count"], 2)
        item = next(fact for fact in queue["groups"][0]["facts"] if fact["fact_id"] == first)
        self.assertIsNone(item["page_id"])
        self.assertEqual(item["new_page"], {"name": "Keep em Out!", "name_key": "keep em out!", "kind": "Project"})
        self.assertEqual((item["field"], item["section"], item["value"]), ("Observation", "Research", "Local"))
        self.rejected(self.record([(first, 1), (second, 2)]), "REVISION_CONFLICT")
        self.assertEqual(self.sql("SELECT id FROM knowledge_pages"), [])

        targets = [(first, 1), (second, 1), (third, 1)]
        receipt = self.record(targets, op="new-page-record")
        page, campaign = self.committed(receipt)["created_page_ids"]
        self.assertEqual(self.record(targets, op="new-page-record"), receipt)
        self.assertEqual(self.sql("SELECT page_id,position FROM knowledge_wiki_pages ORDER BY position"),
                         [(page, 0), (campaign, 1)])
        self.assertEqual(self.sql("SELECT about,field,state FROM knowledge_facts WHERE id IN (?,?) ORDER BY id",
                                  (first, second)), [(page, "observation", "current")] * 2)
        self.assertEqual(self.sql("SELECT about FROM knowledge_facts WHERE id=?", (third,)), [(campaign,)])
        self.assertEqual(self.queue()["new_page_count"], 0)

        undo = self.undo("new-page-record", op="new-page-undo")
        self.committed(undo)
        self.assertEqual(self.undo("new-page-record", op="new-page-undo"), undo)
        self.assertEqual(self.sql("SELECT state FROM knowledge_pages"), [("retired",)] * 2)
        self.assertEqual(self.sql("SELECT about,field,state,revision FROM knowledge_facts"),
                         [(None, "Observation", "proposed", 3)] * 3)
        self.assertEqual(self.sql("SELECT id FROM search_documents WHERE source='knowledge_page'"), [])
        self.assertEqual(self.queue()["new_page_count"], 2)

    def test_record_reuses_the_page_from_an_earlier_batch_in_the_same_wiki(self):
        for wiki in ("wiki-other", "wiki-main"):
            fact = self.committed(self.propose(wiki=wiki, placement=self.named_page("Birds")))["fact_id"]
            receipt = self.command("knowledge.record_proposed", {"facts": [{"fact_id": fact, "fact_revision": 1}]},
                                   {"wiki_id": wiki}, op=f"record-{wiki}")
            page, = self.committed(receipt)["created_page_ids"]
        later = self.committed(self.propose(placement=self.named_page("birds")))["fact_id"]
        queue = self.queue()
        self.assertEqual(queue["new_page_count"], 0)
        self.assertEqual(queue["groups"][0]["facts"][0]["page_id"], page)
        self.assertNotIn("created_page_ids", self.committed(self.record([(later, 1)])))
        self.committed(self.undo("record-wiki-main"))
        self.assertEqual(self.sql("SELECT state FROM knowledge_pages WHERE id=?", (page,)), [("current",)])
        self.assertEqual(self.sql("SELECT about,state FROM knowledge_facts WHERE id=?", (later,)), [(page, "current")])

    def test_undo_keeps_a_new_page_that_gained_notes(self):
        fact = self.committed(self.propose(placement=self.named_page("Keep em Out!")))["fact_id"]
        page, = self.committed(self.record([(fact, 1)], op="record-for-notes"))["created_page_ids"]
        notes = self.committed(self.command("knowledge.page_notes_open", target={"page_id": page}))["item_id"]
        self.committed(self.undo("record-for-notes"))
        self.assertEqual(self.sql("SELECT state,notes_page_id FROM knowledge_pages WHERE id=?", (page,)),
                         [("current", notes)])
        self.assertEqual(self.sql("SELECT about,state FROM knowledge_facts WHERE id=?", (fact,)), [(None, "proposed")])
        self.assertEqual(self.queue()["new_page_count"], 0)

    def test_recorded_page_does_not_take_the_research_home_position(self):
        wiki = self.committed(self.command("wiki.create", {
            "name": "Research", "purpose": "learns", "keeper_id": "agent-a",
        }, {"topic_id": "t1"}))["wiki_id"]
        fact = self.committed(self.propose(wiki=wiki, placement=self.named_page("Field Observations", kind="home")))["fact_id"]
        page, = self.committed(self.command("knowledge.record_proposed", {
            "facts": [{"fact_id": fact, "fact_revision": 1}],
        }, {"wiki_id": wiki}, op="record-before-research"))["created_page_ids"]
        home = self.committed(self.command("knowledge.wiki_questions", {"questions": ["What changed?"]},
                                           {"wiki_id": wiki}))["home_page_id"]
        self.assertNotEqual(home, page)
        self.assertEqual(self.sql("SELECT page_id,position FROM knowledge_wiki_pages WHERE wiki_id=? ORDER BY position",
                                  (wiki,)), [(home, 0), (page, 1)])
        self.committed(self.command("knowledge.record_undo", {}, {
            "wiki_id": wiki, "operation_id": "record-before-research",
        }))
        self.assertEqual(self.sql("SELECT state FROM knowledge_pages WHERE id=?", (home,)), [("current",)])
        self.assertEqual(self.sql("SELECT about FROM knowledge_facts WHERE kind='question'"), [(home,)])

    def test_new_page_requires_a_single_destination_and_a_name_and_kind(self):
        placement = self.named_page("Birds")
        for invalid in ({**placement, "page_id": "some-page"}, {**placement, "new_page": {"name": "Birds"}},
                        {**placement, "new_page": {"name": " ", "kind": "Bird"}}):
            self.rejected(self.propose(placement=invalid), "INVALID_ARGUMENT")
        self.rejected(self.propose(placement=placement, task={}), "INVALID_ARGUMENT")

    def test_stale_undo_leaves_recorded_pages_and_facts_alone(self):
        first, second = [
            self.committed(self.propose(placement=self.named_page(name)))["fact_id"]
            for name in ("Birds", "Trees")
        ]
        pages = self.committed(self.record([(first, 1), (second, 1)], op="record-before-edit"))["created_page_ids"]
        self.committed(self.command("knowledge.pin", {"pinned": True}, {"fact_id": second}, {"fact_revision": 2}))
        self.rejected(self.undo("record-before-edit"), "REVISION_CONFLICT")
        for fact, page in zip((first, second), pages):
            self.assertEqual(self.sql("SELECT about,state FROM knowledge_facts WHERE id=?", (fact,)), [(page, "current")])
            self.assertEqual(self.sql("SELECT state FROM knowledge_pages WHERE id=?", (page,)), [("current",)])

    def test_proposals_are_scoped_and_grouped_with_their_source(self):
        answer = self.propose(op="proposal-replay")
        fact = self.committed(answer)["fact_id"]
        self.assertEqual(answer, self.propose(op="proposal-replay"))
        listed = self.queue()
        self.assertEqual(listed["count"], 1)
        self.assertEqual(listed["groups"][0]["dossier_id"], self.opening["id"])
        self.assertEqual(listed["groups"][0]["facts"][0]["fact_id"], fact)
        self.assertEqual(listed["groups"][0]["facts"][0]["source"]["ref"], self.opening["id"])
        self.assertEqual(self.queue("wiki-other")["count"], 0)
        self.assertEqual(self.sql("SELECT id FROM search_documents WHERE source='knowledge'"), [])
        self.rejected(self.propose(why="x" * 61), "INVALID_ARGUMENT")
        self.rejected(self.propose(actor="owner"), "FORBIDDEN")
        self.rejected(self.store.view("outsider", "knowledge_proposed", {"wiki_id": "wiki-main"}), "FORBIDDEN")
        self.rejected(self.record([(fact, 1)], actor="agent-a"), "FORBIDDEN")

    def test_proposed_labels_supply_the_page_and_readable_dossier(self):
        before = self.committed(self.propose(placement=self.named_page("Birds")))["fact_id"]
        page, = self.committed(self.record([(before, 1)]))["created_page_ids"]
        self.committed(self.propose(placement={"page_id": page, "section": "Health", "field": "Diet"}))
        self.committed(self.command("stack.name", {"name": "Mice in cars"}, {"message_id": self.opening["id"]},
                                    {"name_revision": 0}))
        regular = self.queue()["groups"][0]
        labeled = self.queue(include_labels=True)["groups"][0]
        self.assertNotIn("dossier_title", regular)
        self.assertNotIn("page_title", regular["facts"][0])
        self.assertEqual((labeled["dossier_title"], labeled["topic_id"]), ("Mice in cars", "t1"))
        self.assertEqual(labeled["facts"][0]["page_title"], "Birds")
        self.rejected(self.store.view("outsider", "knowledge_proposed", {
            "wiki_id": "wiki-main", "include_labels": True,
        }), "FORBIDDEN")

    def test_exact_notebook_revision_and_tonight_filter(self):
        self.committed(self.memory(body="First\nSecond\nThird"))
        source = {"kind": "page", "ref": "memory-one", "revision": 1, "line_start": 2, "line_end": 3}
        first = self.committed(self.propose(source=source))["fact_id"]
        self.rejected(self.propose(source={**source, "line_end": 4}), "INVALID_ARGUMENT")
        with sqlite3.connect(self.path) as db:
            db.execute("UPDATE knowledge_wikis SET last_run_ms=9223372036854775807 WHERE id='wiki-main'")
        self.assertEqual(self.queue(tonight=True)["count"], 0)
        result = self.queue()["groups"][0]["facts"][0]
        self.assertEqual(result["fact_id"], first)
        self.assertEqual({k: result["source"][k] for k in source}, source)
        self.committed(self.memory(revision=1, title="Renamed Notebook"))
        group = self.queue(include_labels=True)["groups"][0]
        self.assertEqual(group["notebook"], {"ref": "memory-one", "revision": 1, "title": "Notebook"})
        self.assertNotIn("notebook", self.queue()["groups"][0])
        self.committed(self.record([(first, 1)]))
        recorded = self.store.view("owner", "knowledge_fact", {"fact_id": first})["fact"]
        self.assertEqual({k: recorded["sources"][0][k] for k in source}, source)

    def test_tonight_uses_the_first_keeper_run(self):
        wiki = self.committed(self.command("wiki.create", {
            "name": "Keeper journal", "purpose": "keeps", "keeper_id": "agent-a",
        }, {"topic_id": "t1"}))["wiki_id"]
        with patch("aim_next.wiki_proposals._now_ms", return_value=1000):
            earlier = self.committed(self.propose(wiki=wiki))["fact_id"]

        def tonight_ids():
            result = self.queue(wiki, tonight=True)
            return [fact["fact_id"] for group in result["groups"] for fact in group["facts"]]

        self.assertEqual(tonight_ids(), [earlier])
        with patch("aim_next.wiki_records._now_ms", return_value=2000):
            recorded = self.committed(self.command("wiki.ran", target={"wiki_id": wiki}, actor="agent-a"))
        self.assertEqual(recorded["last_run_ms"], 2000)
        self.assertEqual(tonight_ids(), [])
        with patch("aim_next.wiki_proposals._now_ms", return_value=3000):
            later = self.committed(self.propose(wiki=wiki, words="Moved to Bend last week."))["fact_id"]
        self.assertEqual(tonight_ids(), [later])
        self.assertEqual(self.queue(wiki)["count"], 2)

    def test_a_restored_notebook_cannot_supply_its_deletion_revision(self):
        self.committed(self.memory(body="First line.\nPublished second line."))
        target = {"item_id": "memory-one"}
        self.committed(self.command("memory.delete", {"deleted": True}, target, {"item_revision": 1}))
        self.committed(self.command("memory.delete", {"deleted": False}, target, {"item_revision": 2}))
        source = {"kind": "page", "ref": "memory-one", "revision": 2, "line_start": 1, "line_end": 2}
        self.rejected(self.propose(source=source), "FORBIDDEN")
        accepted = self.committed(self.propose(source={**source, "revision": 1}))["fact_id"]
        proposals = self.queue()
        self.assertEqual(proposals["count"], 1)
        fact = proposals["groups"][0]["facts"][0]
        self.assertEqual((fact["fact_id"], fact["source"]["revision"]), (accepted, 1))

    def test_recorded_history_does_not_grow_open_queue_scan_work(self):
        open_fact = self.committed(self.propose())["fact_id"]
        with sqlite3.connect(self.path) as db:
            db.row_factory = sqlite3.Row

            def view_steps():
                steps = []
                db.set_progress_handler(lambda: steps.append(1) or 0, 1)
                try:
                    queue = self.store._view_knowledge_proposed(db, "owner", {"wiki_id": "wiki-main", "limit": 1})
                finally:
                    db.set_progress_handler(None, 0)
                self.assertEqual(queue["count"], 1)
                self.assertEqual(queue["groups"][0]["facts"][0]["fact_id"], open_fact)
                return len(steps)

            before = view_steps()
            history = [f"history-{index:05d}" for index in range(2000)]
            db.executemany("INSERT INTO knowledge_facts(id,workspace_id,topic_id,subject,words,state,author_id,created_ms) "
                           "VALUES (?,'w1','t1','Recorded','Earlier observation','current','agent-a',1)",
                           [(fact,) for fact in history])
            db.executemany("INSERT INTO knowledge_links(fact_id,rel,target_kind,target_id) "
                           "VALUES (?,'proposed_for','wiki','wiki-main')", [(fact,) for fact in history])
            after = view_steps()
        self.assertLessEqual(after, before + 80, (before, after))

    def test_two_bounded_batches_record_all_and_undo_only_the_named_batch(self):
        facts = [self.committed(self.propose(words=f"Address observation {i}."))["fact_id"] for i in range(50)]
        rows = [(fact, 1) for fact in facts]
        self.rejected(self.record(rows), "INVALID_ARGUMENT")
        first = self.record(rows[:25], op="first-record")
        self.committed(first)
        self.assertEqual(first, self.record(rows[:25], op="first-record"))
        self.assertEqual(self.queue()["count"], 25)
        self.committed(self.record(rows[25:], op="second-record"))
        self.assertEqual(self.queue()["count"], 0)
        self.assertEqual(self.sql("SELECT count(*) FROM knowledge_history WHERE act='recorded'"), [(50,)])
        undo = self.undo("first-record", op="undo-first")
        self.committed(undo)
        self.assertEqual(undo, self.undo("first-record", op="undo-first"))
        self.assertEqual(self.queue()["count"], 25)
        self.assertEqual(self.sql("SELECT count(*) FROM search_documents WHERE source='knowledge'"), [(25,)])

    def test_dismiss_and_keep_search_set_aside_only_on_request(self):
        fact = self.committed(self.propose())["fact_id"]
        target = {"wiki_id": "wiki-main", "fact_id": fact}
        self.committed(self.command("knowledge.dismiss_proposed", {"reason": "Repeated note"}, target, {"fact_revision": 1}))
        self.assertEqual(self.queue()["count"], 0)
        self.assertEqual(self.queue(set_aside=True, query="Bend")["groups"][0]["facts"][0]["aside_reason"], "Repeated note")
        self.assertEqual(self.queue("wiki-other", set_aside=True, query="Bend")["count"], 0)
        self.assertEqual(self.queue(set_aside=True, query="Repeated")["count"], 0)
        answer = self.store.view("owner", "search", {"workspace_id": "w1", "query": "Bend", "kinds": ["knowledge"]})
        self.assertEqual(answer["groups"][0]["results"], [])
        self.committed(self.command("knowledge.keep_set_aside", {}, target, {"fact_revision": 2}))
        self.assertEqual(self.queue()["count"], 1)
        self.assertEqual(self.queue(set_aside=True, query="Bend")["count"], 0)

    def test_normal_wiki_search_paginates_an_opt_in_set_aside_group(self):
        facts = [self.committed(self.propose(words=f"Bend observation {index}."))["fact_id"] for index in range(2)]
        for fact in facts:
            self.committed(self.command("knowledge.dismiss_proposed", {"reason": "Repeated"},
                                        {"wiki_id": "wiki-main", "fact_id": fact}, {"fact_revision": 1}))
        page = self.committed(self.command("knowledge.page_create", {"name": "Bend", "kind": "Place"},
                                           {"topic_id": "t1"}))["page_id"]
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES ('wiki-main',?,0)", (page,))
        scope = {"wiki_id": "wiki-main", "query": "Bend", "limit": 1}
        default = self.store.view("owner", "search", scope)
        default_results = {group["kind"]: [hit["id"] for hit in group["results"]] for group in default["groups"]}
        self.assertEqual(default_results, {"knowledge": [], "knowledge_page": [page]})
        first = self.store.view("owner", "search", {**scope, "include_set_aside": True})
        self.assertFalse(first["partial"])
        page_results = next(group["results"] for group in first["groups"] if group["kind"] == "knowledge_page")
        self.assertEqual([hit["id"] for hit in page_results], [page])
        group = next(group for group in first["groups"] if group["kind"] == "knowledge_set_aside")
        self.assertEqual(group["total"], 2)
        cursor = group["more"]
        self.assertIsNotNone(cursor)
        second = self.store.view("owner", "search", {**scope, "include_set_aside": True, "more": cursor})
        self.assertCountEqual([group["results"][0]["id"], second["groups"][0]["results"][0]["id"]], facts)
        self.rejected(self.store.view("owner", "search", {**scope, "more": cursor}), "INVALID_ARGUMENT")
        self.rejected(self.store.view("outsider", "search", {**scope, "include_set_aside": True}), "FORBIDDEN")

    def test_agents_can_set_aside_at_proposal_time_and_people_can_keep_it(self):
        offered = self.propose(aside="Repeated observation", op="aside-initial")
        fact = self.committed(offered)["fact_id"]
        self.assertEqual(offered, self.propose(aside="Repeated observation", op="aside-initial"))
        self.assertEqual(offered["result"]["state"], "set_aside")
        self.assertEqual(self.queue()["count"], 0)
        self.rejected(self.record([(fact, 1)]), "FACT_STATE")
        target = {"wiki_id": "wiki-main", "fact_id": fact}
        result = self.queue(set_aside=True, query="Bend", set_by="agent")
        self.assertEqual(result["set_aside_counts"], {"agent": 1, "person": 0})
        row = result["groups"][0]["facts"][0]
        self.assertEqual(row["aside_reason"], "Repeated observation")
        self.assertEqual(row["source"]["ref"], self.opening["id"])
        scope = {"wiki_id": "wiki-main", "query": "Bend", "kinds": ["knowledge"]}
        default = self.store.view("owner", "search", scope)
        self.assertEqual(default["groups"][0]["results"], [])
        included = self.store.view("owner", "search", {**scope, "include_set_aside": True})
        group = next(group for group in included["groups"] if group["kind"] == "knowledge_set_aside")
        self.assertEqual([row["id"] for row in group["results"]], [fact])
        self.rejected(self.command("knowledge.keep_set_aside", {}, target, {"fact_revision": 1},
                                   actor="agent-a"), "FORBIDDEN")
        self.committed(self.command("knowledge.keep_set_aside", {}, target, {"fact_revision": 1}))
        self.assertEqual(self.queue()["count"], 1)
        self.assertIsNone(self.queue()["groups"][0]["facts"][0]["aside_reason"])
        self.committed(self.command("knowledge.dismiss_proposed", {"reason": "Duplicate"}, target,
                                    {"fact_revision": 2}))
        self.assertEqual(self.queue(set_aside=True)["set_aside_counts"], {"agent": 0, "person": 1})

    def test_set_aside_counts_both_lists_while_each_pages_its_own_rows(self):
        def facts(result):
            return [row["fact_id"] for group in result["groups"] for row in group["facts"]]

        agent_facts = [self.committed(self.propose(aside="Repeat"))["fact_id"] for _ in range(2)]
        person_fact = self.committed(self.propose())["fact_id"]
        self.committed(self.command("knowledge.dismiss_proposed", {"reason": "Duplicate"},
                                    {"wiki_id": "wiki-main", "fact_id": person_fact}, {"fact_revision": 1}))
        self.committed(self.propose(wiki="wiki-other", aside="Repeat"))
        counts = {"agent": 2, "person": 1}
        first = self.queue(set_aside=True, set_by="agent", limit=1)
        self.assertEqual(first["count"], 2)
        self.assertEqual(first["set_aside_counts"], counts)
        self.assertIsNotNone(first["next_cursor"])
        self.assertNotIn("page_title", first["groups"][0]["facts"][0])
        second = self.queue(set_aside=True, set_by="agent", include_labels=True,
                            limit=1, cursor=first["next_cursor"])
        self.assertEqual(second["set_aside_counts"], counts)
        self.assertIsNone(second["next_cursor"])
        self.assertIn("page_title", second["groups"][0]["facts"][0])
        self.assertCountEqual(facts(first) + facts(second), agent_facts)
        dismissed = self.queue(set_aside=True, set_by="person", limit=1)
        self.assertEqual(facts(dismissed), [person_fact])
        self.assertEqual(dismissed["set_aside_counts"], counts)
        self.assertIsNone(dismissed["next_cursor"])
        self.rejected(self.propose(aside="   "), "INVALID_ARGUMENT")
        for args in ({"set_by": "agent"}, {"set_aside": True, "set_by": "owner"}):
            self.rejected(self.store.view("owner", "knowledge_proposed", {"wiki_id": "wiki-main", **args}),
                          "INVALID_ARGUMENT")

    def test_unsearched_set_aside_read_completes_without_search_deadline(self):
        for _ in range(30):
            self.committed(self.propose(aside="Repeated fact"))
        with patch("aim_next.wiki_proposals.RECALL_SECONDS", -1):
            unsearched = self.queue(set_aside=True, set_by="agent")
            searched = self.queue(set_aside=True, set_by="agent", query="Bend")
        self.assertEqual(unsearched["set_aside_counts"], {"agent": 30, "person": 0})
        self.assertFalse(unsearched["partial"])
        self.assertTrue(searched["partial"])

    def test_grouped_proposals_bound_the_final_response_with_a_cursor(self):
        fact_ids = [self.committed(self.propose(words="🧭" * 100 + str(index)))["fact_id"] for index in range(3)]
        full = self.queue()
        maximum = len(_json(full).encode("utf-8")) - 1
        with patch.dict(LIMITS, {"summary_utf8_bytes": maximum}):
            first = self.queue()
            self.assertLessEqual(len(_json(first).encode("utf-8")), maximum)
            self.assertIsNotNone(first["next_cursor"])
            second = self.queue(cursor=first["next_cursor"])
        returned = [fact["fact_id"] for result in (first, second) for group in result["groups"] for fact in group["facts"]]
        self.assertCountEqual(returned, fact_ids)
        self.assertIsNone(second["next_cursor"])

    def test_queue_and_set_aside_search_use_their_indexes(self):
        self.committed(self.propose())
        params = {"actor": "owner", "wiki": "wiki-main", "workspace": "w1", "state": "proposed"}
        plan = self.sql("EXPLAIN QUERY PLAN SELECT f.id" + PROPOSAL_FROM + PROPOSAL_AFTER + PROPOSAL_ORDER,
                        {**params, "limit": 25, "created_ms": 2**63 - 1, "fact_id": "fixture-cursor"})
        self.assertIn("knowledge_workspace_recent", str(plan))
        self.assertIn("sqlite_autoindex_knowledge_links", str(plan))
        self.assertNotIn("TEMP B-TREE", str(plan))
        counts = str(self.sql("EXPLAIN QUERY PLAN " + PROPOSAL_COUNTS + PROPOSAL_FROM, {
            "wiki": "wiki-main", "workspace": "w1", "state": "proposed", "actor": "owner",
        }))
        self.assertIn("knowledge_page_name (workspace_id=? AND name_key=?)", counts)
        self.assertIn("sqlite_autoindex_knowledge_wiki_pages", counts)
        retirement = str(self.sql("EXPLAIN QUERY PLAN " + RETIRE_EMPTY_RECORDED_PAGES, {
            "ids": _json(["fixture-page"]), "wiki": "wiki-main", "workspace": "w1",
        }))
        self.assertIn("knowledge_page_facts (about=?)", retirement)
        search = self.sql("EXPLAIN QUERY PLAN SELECT f.id" + SET_ASIDE_FROM,
                          {**params, "state": "set_aside", "expression": "Bend"})
        self.assertIn("search_fts VIRTUAL TABLE INDEX", str(search))
        self.assertIn("sqlite_autoindex_knowledge_links", str(search))

    def test_a_stale_record_or_undo_leaves_every_other_fact_unchanged(self):
        first = self.committed(self.propose())["fact_id"]
        second = self.committed(self.propose(words="The former address was in Auburn."))["fact_id"]
        self.rejected(self.record([(first, 1), (second, 2)]), "REVISION_CONFLICT")
        self.assertEqual(self.queue()["count"], 2)
        self.committed(self.record([(first, 1), (second, 1)], op="record-pair"))
        self.committed(self.command("knowledge.pin", {"pinned": True}, {"fact_id": second}, {"fact_revision": 2}))
        self.rejected(self.undo("record-pair"), "REVISION_CONFLICT")
        self.assertEqual(self.queue()["count"], 0)
        self.assertEqual(self.sql("SELECT state,revision FROM knowledge_facts WHERE id=?", (first,)), [("current", 2)])

    def test_record_and_undo_restore_a_displaced_wiki_value(self):
        page = self.committed(self.command("knowledge.page_create", {"name": "Sam", "kind": "Person"},
                                           {"topic_id": "t1"}))["page_id"]
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES ('wiki-main',?,0)", (page,))
        fact = self.committed(self.command("knowledge.add", {"subject": "Address", "words": "In Auburn.", "sources": []},
                                           {"topic_id": "t1"}))["fact_id"]
        placement = {"page_id": page, "field": "Address", "section": "About"}
        self.committed(self.command("knowledge.place", {**placement, "cardinality": "one"},
                                    {"fact_id": fact}, {"fact_revision": 1}))
        proposed = self.committed(self.propose(placement=placement))["fact_id"]
        self.committed(self.record([(proposed, 1)], op="replace-address"))
        current = self.store.view("owner", "knowledge_page", {"page_id": page})
        self.assertEqual([row["fact_id"] for row in current["items"]], [proposed])
        self.committed(self.undo("replace-address"))
        current = self.store.view("owner", "knowledge_page", {"page_id": page})
        self.assertEqual([row["fact_id"] for row in current["items"]], [fact])
        self.assertEqual(self.queue()["count"], 1)

    def test_record_batch_preserves_selection_refusals_and_their_order(self):
        good = self.committed(self.propose())["fact_id"]
        other_wiki = self.committed(self.propose(wiki="wiki-other"))["fact_id"]
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Other outcome", "team": []}))
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES ('t2','w2','Other topic','owner',1)")
        foreign = self.committed(self.command("knowledge.add", {"subject": "Other", "words": "Separate.", "sources": []},
                                              {"topic_id": "t2"}))["fact_id"]
        # Even a legacy cross-Wiki link cannot grant access to a foreign fact.
        with sqlite3.connect(self.path) as db:
            db.execute("UPDATE knowledge_facts SET state='proposed' WHERE id=?", (foreign,))
            db.execute("INSERT INTO knowledge_links VALUES (?,'proposed_for','wiki','wiki-main')", (foreign,))
        cases = [
            ([(good, 1), (other_wiki, 1)], "FORBIDDEN", "No permission for this proposal"),
            ([(good, 1), (foreign, 1)], "FORBIDDEN", "No permission for this proposal"),
            ([(good, 1), ("missing", 1)], "FORBIDDEN", "No permission for this workspace"),
            ([(good, 1), (good, 1)], "FACT_STATE", "Select each current proposal once"),
            ([(good, 2), ("", 1)], "REVISION_CONFLICT", "Writing changed; preserve this attempt and reconcile"),
        ]
        for targets, code, words in cases:
            with self.subTest(targets=targets):
                receipt = self.record(targets)
                self.rejected(receipt, code)
                self.assertEqual(receipt["error"]["message"], words)
        with sqlite3.connect(self.path) as db:
            db.execute("UPDATE workspaces SET owner_id='other-reader' WHERE id='w2'")
            db.execute("DELETE FROM workspace_members WHERE workspace_id='w2' AND actor_id='owner'")
        inaccessible = self.record([(good, 1), (foreign, 1)])
        self.rejected(inaccessible, "FORBIDDEN")
        self.assertEqual(inaccessible["error"]["message"], "No permission for this workspace")
        self.assertEqual(self.sql("SELECT state,revision FROM knowledge_facts WHERE id=?", (good,)), [("proposed", 1)])

    def test_record_rechecks_page_membership_and_normalizes_the_one_value_slot(self):
        page = self.committed(self.command("knowledge.page_create", {"name": "Person", "kind": "Person"},
                                           {"topic_id": "t1"}))["page_id"]
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES ('wiki-main',?,0)", (page,))
            db.execute("INSERT INTO knowledge_fields(topic_id,name,name_key,cardinality) VALUES ('t1','Address','address','one')")
        placement = {"page_id": page, "field": "Address", "section": "About"}
        first = self.committed(self.propose(placement=placement))["fact_id"]
        second = self.committed(self.propose(placement={**placement, "field": "address"}))["fact_id"]
        targets = [(first, 1), (second, 1)]
        conflict = self.record(targets)
        self.rejected(conflict, "FIELD_OCCUPIED")
        self.assertEqual(conflict["error"]["message"], "Choose only one proposal per one-value field")
        with sqlite3.connect(self.path) as db:
            db.execute("DELETE FROM knowledge_wiki_pages WHERE wiki_id='wiki-main' AND page_id=?", (page,))
        unlinked = self.record(targets)
        self.rejected(unlinked, "PAGE_STATE")
        self.assertEqual(unlinked["error"]["message"], "Choose a current page in this Wiki")
        self.assertEqual(self.queue()["count"], 2)

    def test_record_and_undo_read_the_batch_and_shared_placement_once(self):
        page = self.committed(self.command("knowledge.page_create", {"name": "Person", "kind": "Person"},
                                           {"topic_id": "t1"}))["page_id"]
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES ('wiki-main',?,0)", (page,))
        placement = {"page_id": page, "field": "Address", "section": "About"}
        targets = [(self.committed(self.propose(placement={**placement, "field": field}))["fact_id"], 1)
                   for field in ["Address", "address"] + ["Address"] * 23]
        statements = []
        connect = store._connect

        def trace(*args, **kwargs):
            db, runtime = connect(*args, **kwargs)
            db.set_trace_callback(statements.append)
            return db, runtime

        def reads(prefix):
            return sum(" ".join(sql.lower().split()).startswith(prefix) for sql in statements)

        with patch.object(store, "_connect", side_effect=trace):
            self.committed(self.record(targets, op="record-25-placed"))
            self.assertEqual(reads("select f.id,f.workspace_id"), 1)
            self.assertEqual(reads("select * from workspaces where id="), 1)
            self.assertEqual(reads("select id,workspace_id,topic_id,name"), 1)
            self.assertEqual(reads("select 1 from knowledge_wiki_pages"), 1)
            self.assertEqual(reads("select cardinality from knowledge_fields"), 1)
            statements.clear()
            self.committed(self.undo("record-25-placed"))
            self.assertEqual(reads("select f.id,f.workspace_id"), 1)
            self.assertEqual(reads("select * from workspaces where id="), 1)
        self.assertEqual(self.queue()["count"], 25)
