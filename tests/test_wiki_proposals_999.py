from __future__ import annotations

import sqlite3
from unittest.mock import patch

from aim_next import store
from aim_next.contract import LIMITS, _json

from aim_next.wiki_proposals import (
    PROPOSAL_AFTER, PROPOSAL_COUNTS, PROPOSAL_FROM, PROPOSAL_ORDER, RETIRE_EMPTY_RECORDED_PAGES, SET_ASIDE_FROM,
    TABLE_PROPOSALS,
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

    def propose_move(self, fact, placement, **changes):
        return self.command("knowledge.propose", {
            "kind": "move", "move": {"fact_id": fact}, "placement": placement, "why": "Fits Travel",
            "source": {"kind": "message", "ref": self.opening["id"]}, **changes,
        }, {"wiki_id": "wiki-main", "topic_id": "t1"}, actor="agent-a")

    def wiki_page(self, name, position):
        page = self.committed(self.command("knowledge.page_create", {"name": name, "kind": "Record"},
                                           {"topic_id": "t1"}))["page_id"]
        self.sql("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES ('wiki-main',?,?)", (page, position))
        return page

    def current_fact(self, placement, *, cardinality="many"):
        fact = self.committed(self.command("knowledge.add", {
            "subject": "Passport", "words": "Passport is current.", "sources": [],
        }, {"topic_id": "t1"}))["fact_id"]
        self.committed(self.command("knowledge.place", {**placement, "cardinality": cardinality},
                                    {"fact_id": fact}, {"fact_revision": 1}))
        return fact

    @staticmethod
    def named_page(name, kind="Project", field="Observation"):
        return {"new_page": {"name": name, "kind": kind}, "field": field, "section": "Research", "value": "Local"}

    def test_placement_queue_pages_open_facts_and_finds_exact_row(self):
        page = self.wiki_page("Travel", 0)
        other = self.wiki_page("Home", 1)
        placement = {"page_id": page, "section": "Travel"}
        at = dict(placement, field="Address")
        ids = []
        for index, place in enumerate([at, at, dict(at, section="About"), dict(at, page_id=other), None], 1):
            with patch("aim_next.wiki_proposals._now_ms", return_value=index):
                ids.append(self.committed(self.propose(placement=place))["fact_id"])
        self.committed(self.propose(kind="question", placement=at))
        def fact_ids(queue):
            return [fact["fact_id"] for group in queue["groups"] for fact in group["facts"]]

        first = self.queue(placement=placement, limit=1)
        self.assertEqual(first["placement"], placement)
        self.assertEqual(first["count"], 2)
        self.assertEqual(fact_ids(first), [ids[1]])
        self.assertEqual(fact_ids(self.queue(placement=placement, cursor=first["next_cursor"])), [ids[0]])
        self.assertEqual(fact_ids(self.queue(placement=placement, fact_id=ids[0])), [ids[0]])
        self.assertEqual(fact_ids(self.queue(placement=placement, fact_id=ids[2])), [])
        self.assertEqual(fact_ids(self.queue(request_page_id=page)), [])
        self.assertEqual(self.queue()["count"], 6)
        sections = {"wiki_id": "wiki-main", "page_id": page}
        self.assertEqual(self.store.view("owner", "knowledge_wiki_sections", sections)["items"], [])
        shown = self.store.view("owner", "knowledge_wiki_sections", dict(sections, proposed=True, limit=1))
        after = self.store.view("owner", "knowledge_wiki_sections",
                                dict(sections, proposed=True, cursor=shown["next_cursor"]))
        self.assertEqual([row["name"] for row in shown["items"] + after["items"]], ["Travel", "About"])
        self.rejected(self.store.view("owner", "knowledge_proposed", {"wiki_id": "wiki-other", "placement": placement}),
                      "FORBIDDEN")
        self.committed(self.record([(ids[0], 1)]))
        self.assertEqual(fact_ids(self.queue(placement=placement, fact_id=ids[0])), [])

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
            "name": "Research", "purpose": "learns", "keeper_id": "agent-a", "approve_first": True,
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

    def test_author_can_withdraw_pending_offers_without_recording(self):
        page = self.wiki_page("Travel", 0)
        self.sql("UPDATE knowledge_wikis SET approve_first=1 WHERE id='wiki-main'")
        placed = {"page_id": page, "field": "Address", "section": "About"}
        for index, placement in enumerate([placed, None, self.named_page("Other travel")]):
            with self.subTest(placement=placement):
                fact = self.committed(self.propose(placement=placement))["fact_id"]
                self.assertEqual(self.queue()["count"], 1)

                def retire(revision, op=None):
                    return self.command("knowledge.retire", {}, {"fact_id": fact}, {"fact_revision": revision},
                                        actor="agent-a", op=op)

                before = self.sql("SELECT max(seq) FROM changes")[0][0]
                op = f"withdraw-{index}"
                first = retire(1, op)
                self.assertEqual(self.committed(first), {"fact_id": fact, "fact_revision": 2, "changed": True})
                self.assertEqual(retire(1, op), first)
                self.rejected(retire(1), "REVISION_CONFLICT")
                self.assertFalse(self.committed(retire(2))["changed"])
                queue = self.queue()
                self.assertEqual((queue["count"], queue["new_page_count"], queue["groups"]), (0, 0, []))
                self.assertEqual(self.sql("SELECT state,revision FROM knowledge_facts WHERE id=?", (fact,)),
                                 [("retired", 2)])
                detail = _json({"before": {"state": "proposed"}, "after": {"state": "retired"}})
                self.assertEqual(self.sql("SELECT actor_id,target_revision,detail FROM knowledge_history "
                                          "WHERE target_id=? AND act='retired'", (fact,)),
                                 [("agent-a", 2, detail)])
                self.assertEqual(self.sql("SELECT scope_id FROM changes WHERE seq>? AND resource_kind='topic_knowledge'",
                                          (before,)), [("t1",)])
        self.assertEqual(self.sql("SELECT id,state FROM knowledge_pages"), [(page, "current")])

    def test_withdrawal_checks_revision_and_author_and_keeps_decisions_person_only(self):
        fact = self.committed(self.propose())["fact_id"]
        target = {"fact_id": fact}
        expected = {"fact_revision": 1}
        for actor in ("agent-b", "owner", "outsider"):
            self.rejected(self.command("knowledge.retire", {}, target, expected, actor=actor), "FORBIDDEN")
        self.rejected(self.command("knowledge.retire", {}, target, {"fact_revision": 2}, actor="agent-b"),
                      "REVISION_CONFLICT")
        self.rejected(self.record([(fact, 1)], actor="agent-a"), "FORBIDDEN")
        self.rejected(self.command("knowledge.dismiss_proposed", {"reason": "Duplicate"},
                                   dict(target, wiki_id="wiki-main"), expected, actor="agent-a"), "FORBIDDEN")
        self.assertEqual(self.queue()["count"], 1)
        self.committed(self.command("knowledge.dismiss_proposed", {"reason": "Duplicate"},
                                    dict(target, wiki_id="wiki-main"), expected))
        self.rejected(self.command("knowledge.retire", {}, target, {"fact_revision": 2}, actor="agent-a"), "FACT_STATE")

    def test_recording_first_protects_the_offer_from_withdrawal(self):
        page = self.wiki_page("Travel", 0)
        self.sql("UPDATE knowledge_wikis SET approve_first=1 WHERE id='wiki-main'")
        placement = {"page_id": page, "field": "Address", "section": "About"}
        fact = self.committed(self.propose(placement=placement))["fact_id"]
        self.committed(self.record([(fact, 1)]))
        for revision, error in ((1, "REVISION_CONFLICT"), (2, "FORBIDDEN")):
            self.rejected(self.command("knowledge.retire", {}, {"fact_id": fact}, {"fact_revision": revision},
                                       actor="agent-a"), error)
        self.assertEqual(self.sql("SELECT state,revision,about FROM knowledge_facts WHERE id=?", (fact,)),
                         [("current", 2, page)])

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

        table = {**params, "table": _json(["fixture-page", "Quotes"]), "limit": 25,
                 "created_ms": 2**63 - 1, "fact_id": "fixture-cursor"}
        for sql in (PROPOSAL_COUNTS + PROPOSAL_FROM + TABLE_PROPOSALS,
                    "SELECT f.id" + PROPOSAL_FROM + TABLE_PROPOSALS + PROPOSAL_AFTER + PROPOSAL_ORDER):
            plan = str(self.sql("EXPLAIN QUERY PLAN " + sql, table))
            self.assertIn("knowledge_workspace_recent", plan)
            self.assertIn("SEARCH offer USING COVERING INDEX sqlite_autoindex_knowledge_links_1 "
                          "(fact_id=? AND rel=? AND target_kind=? AND target_id=?)", plan)
            self.assertNotIn("SCAN offer", plan)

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

    def test_keeps_question_records_and_undoes_without_becoming_a_table_value(self):
        page = self.committed(self.command("knowledge.page_create", {"name": "Travel", "kind": "Record"},
                                           {"topic_id": "t1"}))["page_id"]
        self.sql("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES ('wiki-main',?,0)", (page,))
        placement = {"page_id": page, "field": "Passport", "section": "Documents"}
        question = self.committed(self.propose(kind="question", words="When does it expire?",
                                               placement=placement))["fact_id"]
        passport = self.committed(self.propose(words="Passport is current.", placement={
            **placement, "value": "Current",
        }))["fact_id"]
        offered = {fact["fact_id"]: fact for group in self.queue()["groups"] for fact in group["facts"]}
        self.assertEqual(offered[question]["kind"], "question")
        self.assertTrue(offered[question]["available"])
        self.committed(self.command("knowledge.page_view_set", {
            "kind": "table", "section": "Documents", "columns": ["Passport"],
        }, {"page_id": page}, {"view_revision": 0}))
        self.committed(self.record([(question, 1), (passport, 1)], op="record-travel-question"))
        documents = self.store.view("owner", "knowledge_page", {"page_id": page, "section": "Documents"})
        self.assertEqual({fact["fact_id"] for fact in documents["items"]}, {question, passport})
        table = self.store.view("owner", "knowledge_page_view", {
            "wiki_id": "wiki-main", "page_id": page, "section": "Documents",
        })
        self.assertEqual(table["items"][0]["cells"][0]["values"], [{"fact_id": passport, "value": "Current"}])
        self.committed(self.undo("record-travel-question"))
        self.assertEqual(self.queue()["count"], 2)

    def test_keeps_question_cannot_displace_an_existing_single_value(self):
        page = self.committed(self.command("knowledge.page_create", {"name": "Travel", "kind": "Record"},
                                           {"topic_id": "t1"}))["page_id"]
        self.sql("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES ('wiki-main',?,0)", (page,))
        original = self.committed(self.command("knowledge.add", {"subject": "Passport", "words": "Current",
                                                                "sources": []}, {"topic_id": "t1"}))["fact_id"]
        placement = {"page_id": page, "field": "Passport", "section": "Documents"}
        self.committed(self.command("knowledge.place", {**placement, "cardinality": "one"},
                                    {"fact_id": original}, {"fact_revision": 1}))
        question = self.committed(self.propose(kind="question", placement=placement))["fact_id"]
        second = self.committed(self.propose())["fact_id"]
        offered = {fact["fact_id"]: fact for group in self.queue()["groups"] for fact in group["facts"]}
        self.assertFalse(offered[question]["available"])
        self.rejected(self.record([(second, 1), (question, 1)]), "FIELD_OCCUPIED")
        self.assertEqual(self.queue()["count"], 2)
        self.assertEqual(self.sql("SELECT state,revision FROM knowledge_facts WHERE id=?", (original,)),
                         [("current", 2)])
        self.rejected(self.propose(kind="question", placement={**placement, "value": "Current"}), "INVALID_ARGUMENT")
        self.rejected(self.propose(kind="question", placement=placement, task={}), "INVALID_ARGUMENT")

    def test_recording_or_moving_a_non_answer_preserves_the_open_question(self):
        for position, action in enumerate(("record", "move")):
            with self.subTest(action=action):
                page = self.wiki_page("Travel " + action, position)
                placement = {"page_id": page, "field": "Loyalty program", "section": "Accounts"}
                seed = self.current_fact(placement, cardinality="one")
                self.committed(self.command("knowledge.retire", {}, {"fact_id": seed}, {"fact_revision": 2}))
                question = self.committed(self.propose(kind="question", words="What is the United account number?",
                                                       placement=placement))["fact_id"]
                self.committed(self.record([(question, 1)]))
                if action == "move":
                    value = self.committed(self.command("knowledge.add", {
                        "subject": "Loyalty program", "words": "Delta Gold", "sources": [],
                    }, {"topic_id": "t1"}))["fact_id"]
                    proposal = self.committed(self.propose_move(value, placement))["fact_id"]
                else:
                    value = self.committed(self.propose(words="Delta Gold", placement=placement))["fact_id"]
                    proposal = value
                operation = "non-answer-" + action
                receipt = self.committed(self.record([(proposal, 1)], op=operation))
                self.assertEqual(receipt["displaced"], [])
                current = self.store.view("owner", "knowledge_page", {"page_id": page, "section": "Accounts"})
                self.assertEqual({row["fact_id"]: row["fact_revision"] for row in current["items"]},
                                 {question: 2, value: 2})
                self.committed(self.undo(operation))
                current = self.store.view("owner", "knowledge_page", {"page_id": page, "section": "Accounts"})
                self.assertEqual([(row["fact_id"], row["fact_revision"]) for row in current["items"]], [(question, 2)])

    def test_move_undo_restores_a_value_beside_an_open_question(self):
        old, new = self.wiki_page("Identity", 0), self.wiki_page("Travel", 1)
        origin = {"page_id": old, "field": "Passport", "section": "ID"}
        value = self.current_fact(origin, cardinality="one")
        move = self.committed(self.propose_move(value, {**origin, "page_id": new}))["fact_id"]
        self.committed(self.record([(move, 1)], op="move-before-question"))
        question = self.committed(self.propose(kind="question", placement=origin))["fact_id"]
        self.committed(self.record([(question, 1)]))
        self.committed(self.undo("move-before-question"))
        current = self.store.view("owner", "knowledge_page", {"page_id": old, "section": "ID"})
        self.assertEqual({row["fact_id"]: row["fact_revision"] for row in current["items"]}, {value: 4, question: 2})

    def open_question(self, placement):
        question = self.committed(self.propose(kind="question", subject="United account",
                                              words="What is the United account number?",
                                              placement=placement))["fact_id"]
        self.committed(self.record([(question, 1)]))
        return question

    def test_question_controls_use_the_field_across_sections(self):
        page = self.wiki_page("Travel identity", 0)
        outside = self.wiki_page("Another identity", 1)
        one = {"page_id": page, "field": "Passport", "section": "Documents"}
        many = {"page_id": page, "field": "Account", "section": "Documents"}
        retired = self.current_fact(one, cardinality="one")
        self.committed(self.command("knowledge.retire", {}, {"fact_id": retired}, {"fact_revision": 2}))
        question = self.open_question(one)
        other_question = self.open_question(many)
        answer = self.current_fact(dict(one, section="Other"), cardinality="one")
        with patch("aim_next.knowledge._now_ms", return_value=100):
            earlier = self.current_fact(dict(many, section="Old"))
        with patch("aim_next.knowledge._now_ms", return_value=200):
            later = self.current_fact(dict(many, section="Latest"))
        args = {"wiki_id": "wiki-main", "page_id": page}
        panel = self.store.view("owner", "knowledge_page", dict(args, section="Documents"))
        options = {row["fact_id"]: row["answer_options"] for row in panel["items"]}
        self.assertEqual(options, {question: {"inline": False, "existing": True},
                                   other_question: {"inline": True, "existing": True}})
        with_sources = self.store.view("owner", "knowledge_page", dict(args, section="Documents", sources=True))
        self.assertEqual({item["fact_id"]: item["answer_options"] for item in with_sources["items"]}, options)
        self.assertTrue(all("source" in item for item in with_sources["items"]))
        view = "knowledge_question_answers"
        one_answer = self.store.view("owner", view, dict(args, fact_id=question))
        self.assertEqual([item["fact_id"] for item in one_answer["items"]], [answer])
        first = self.store.view("owner", view, dict(args, fact_id=other_question, limit=1))
        second = self.store.view("owner", view, dict(args, fact_id=other_question, limit=1, cursor=first["next_cursor"]))
        self.assertEqual([item["fact_id"] for item in first["items"] + second["items"]], [later, earlier])
        self.rejected(self.store.view("owner", view, dict(args, page_id=outside, fact_id=question)), "FORBIDDEN")
        self.rejected(self.store.view("outsider", view, dict(args, fact_id=question)), "FORBIDDEN")

    def answer_link(self, answer, question, *, revision, linked=True):
        return self.command("knowledge.link", {
            "rel": "answers", "target_kind": "fact", "target_id": question, "linked": linked,
        }, {"fact_id": answer}, {"fact_revision": revision})

    def question_state(self, question):
        return self.sql("SELECT state,superseded_by FROM knowledge_facts WHERE id=?", (question,))[0]

    def test_explicit_links_reopen_only_after_the_last_answer_is_removed(self):
        page = self.wiki_page("Travel", 0)
        placement = {"page_id": page, "field": "Loyalty program", "section": "Accounts"}
        question = self.open_question(placement)
        answers = [self.current_fact(placement) for _ in range(2)]
        for answer in answers:
            self.committed(self.answer_link(answer, question, revision=2))
        self.assertEqual(self.question_state(question), ("superseded", answers[0]))
        self.committed(self.command("knowledge.retire", {}, {"fact_id": answers[0]}, {"fact_revision": 3}))
        self.assertEqual(self.question_state(question), ("superseded", answers[1]))
        self.committed(self.answer_link(answers[1], question, revision=3, linked=False))
        self.assertEqual(self.question_state(question), ("current", None))

    def test_disputed_answer_keeps_its_question_closed_when_another_answer_is_retired(self):
        page = self.wiki_page("Travel", 0)
        placement = {"page_id": page, "field": "Loyalty program", "section": "Accounts"}
        question = self.open_question(placement)
        first, disputed = [self.current_fact(placement) for _ in range(2)]
        for answer in (first, disputed):
            self.committed(self.answer_link(answer, question, revision=2))
        self.committed(self.command("knowledge.mark_wrong", {}, {"fact_id": disputed}, {"fact_revision": 3}))
        self.committed(self.command("knowledge.retire", {}, {"fact_id": first}, {"fact_revision": 3}))
        self.assertEqual(self.question_state(question), ("superseded", disputed))
        self.committed(self.command("knowledge.retire", {}, {"fact_id": disputed}, {"fact_revision": 4}))
        self.assertEqual(self.question_state(question), ("current", None))

    def test_inline_answer_reopens_on_retire_but_a_reworded_question_stays_closed(self):
        page = self.wiki_page("Travel", 0)
        placement = {"page_id": page, "field": "Loyalty program", "section": "Accounts"}
        question = self.open_question(placement)
        words = {"subject": "United", "words": "The account number is 123.", "sources": []}
        answer = self.committed(self.command("knowledge.supersede", {**words, "kind": "fact"},
                                            {"fact_id": question}, {"fact_revision": 2}))["fact_id"]
        self.assertEqual(self.question_state(question), ("superseded", answer))
        self.committed(self.command("knowledge.mark_wrong", {}, {"fact_id": answer}, {"fact_revision": 1}))
        self.assertEqual(self.question_state(question), ("superseded", answer))
        self.committed(self.command("knowledge.retire", {}, {"fact_id": answer}, {"fact_revision": 2}))
        self.assertEqual(self.question_state(question), ("current", None))
        reworded = self.committed(self.command("knowledge.supersede", words, {"fact_id": question},
                                              {"fact_revision": 4}))["fact_id"]
        self.committed(self.command("knowledge.retire", {}, {"fact_id": reworded}, {"fact_revision": 1}))
        self.assertEqual(self.question_state(question), ("superseded", reworded))

    def test_a_stale_offer_records_without_a_link(self):
        page = self.wiki_page("Travel", 0)
        placement = {"page_id": page, "field": "Loyalty program", "section": "Accounts"}
        answer = self.current_fact(placement)
        question = self.open_question(placement)
        proposed = self.committed(self.propose(placement=placement, answers={"fact_id": question}))["fact_id"]
        rows = self.queue()["groups"][0]["facts"]
        self.assertEqual(rows[0]["answers"], {"fact_id": question, "words": "What is the United account number?"})
        self.committed(self.answer_link(answer, question, revision=2))
        self.assertNotIn("answers", self.queue()["groups"][0]["facts"][0])
        receipt = self.committed(self.record([(proposed, 1)]))
        self.assertEqual(receipt["displaced"], [])
        self.assertNotIn("answer_links", receipt)
        self.assertEqual(self.question_state(question), ("superseded", answer))
        self.rejected(self.propose(answers={"fact_id": question}), "FACT_STATE")

    def test_record_two_answers_closes_the_question_once_and_undo_removes_both_links(self):
        page = self.wiki_page("Travel", 0)
        placement = {"page_id": page, "field": "Loyalty program", "section": "Accounts"}
        question = self.open_question(placement)
        first = self.committed(self.propose(placement=placement, answers={"fact_id": question}))["fact_id"]
        second = self.current_fact({"page_id": page, "field": "Alternate", "section": "Accounts"})
        move = self.committed(self.propose_move(second, placement, answers={"fact_id": question}))["fact_id"]
        operation = "record-two-answers"
        receipt = self.committed(self.record([(first, 1), (move, 1)], op=operation))
        self.assertEqual(receipt["displaced"], [{"fact_id": question, "fact_revision": 3, "replacement": first}])
        self.assertEqual(set(self.sql("SELECT fact_id FROM knowledge_links WHERE rel='answers' AND target_id=?", (question,))),
                         {(first,), (second,)})
        self.committed(self.undo(operation))
        self.assertEqual(self.question_state(question), ("current", None))
        self.assertEqual(self.sql("SELECT fact_id FROM knowledge_links WHERE rel='answers'"), [])
        self.assertEqual(self.queue()["count"], 2)

    def test_question_can_move_and_close_in_one_record_and_return_open_on_undo(self):
        old, new = self.wiki_page("Identity", 0), self.wiki_page("Travel", 1)
        placement = {"page_id": old, "field": "Loyalty program", "section": "Accounts"}
        question = self.open_question(placement)
        move = self.committed(self.propose_move(question, {**placement, "page_id": new}))["fact_id"]
        answer = self.committed(self.propose(placement=placement, answers={"fact_id": question}))["fact_id"]
        receipt = self.committed(self.record([(move, 1), (answer, 1)], op="move-and-answer-question"))
        self.assertEqual(receipt["displaced"], [{"fact_id": question, "fact_revision": 3, "replacement": answer}])
        self.assertEqual(self.sql("SELECT about,state FROM knowledge_facts WHERE id=?", (question,)), [(new, "superseded")])
        self.committed(self.undo("move-and-answer-question"))
        self.assertEqual(self.sql("SELECT about,state FROM knowledge_facts WHERE id=?", (question,)), [(old, "current")])

    def test_direct_placement_and_correction_distinguish_questions_from_values(self):
        page = self.wiki_page("Travel", 0)
        placement = {"page_id": page, "field": "Loyalty program", "section": "Accounts"}
        value = self.current_fact(placement, cardinality="one")
        question = self.committed(self.propose(kind="question", words="What is the account number?",
                                               placement={**placement, "field": "Open items"}))["fact_id"]
        self.committed(self.record([(question, 1)]))
        self.committed(self.command("knowledge.place", placement, {"fact_id": question}, {"fact_revision": 2}))
        current = self.store.view("owner", "knowledge_page", {"page_id": page, "section": "Accounts"})
        self.assertEqual({row["fact_id"] for row in current["items"]}, {value, question})
        correction = {"kind": "fact", "subject": "Loyalty program", "words": "Delta Gold", "sources": []}
        self.rejected(self.command("knowledge.supersede", correction, {"fact_id": question},
                                   {"fact_revision": 3}), "FIELD_OCCUPIED")
        self.committed(self.command("knowledge.mark_wrong", {}, {"fact_id": value}, {"fact_revision": 2}))
        new_value = self.committed(self.command("knowledge.supersede", correction, {"fact_id": value},
                                                {"fact_revision": 3}))["fact_id"]
        current = self.store.view("owner", "knowledge_page", {"page_id": page, "section": "Accounts"})
        self.assertEqual({row["fact_id"]: row["fact_revision"] for row in current["items"]},
                         {new_value: 1, question: 3})

    def test_travel_move_and_questions_record_and_undo_together(self):
        old, new = self.wiki_page("Identity", 0), self.wiki_page("Travel", 1)
        origin = {"page_id": old, "field": "Passport", "section": "ID"}
        destination = {"page_id": new, "field": "Passport", "section": "Documents"}
        fact = self.current_fact({**origin, "value": "Current", "date_ms": 23})
        self.committed(self.command("knowledge.pin", {"pinned": True}, {"fact_id": fact}, {"fact_revision": 2}))
        move = self.committed(self.propose_move(fact, destination))["fact_id"]
        questions = [self.committed(self.propose(kind="question", words=words, placement=destination))["fact_id"]
                     for words in ("Where is it stored?", "When does it expire?")]
        offered = {row["fact_id"]: row for group in self.queue()["groups"] for row in group["facts"]}
        self.assertEqual(offered[move]["words"], "Passport is current.")
        self.assertTrue(offered[move]["available"])
        self.assertEqual(offered[move]["move"], {"fact_id": fact, "from": {
            "page_id": old, "page_title": "Identity", "field": "Passport", "section": "ID",
        }})
        with patch.object(self.store, "_signal_wiki_page", wraps=self.store._signal_wiki_page) as signal:
            result = self.committed(self.record([(questions[0], 1), (move, 1), (questions[1], 1)], op="record-travel"))
            self.assertEqual(sorted(call.args[1] for call in signal.call_args_list), sorted([old, new]))
        self.assertEqual(result["moved"], [{
            "proposal_id": move, "proposal_revision": 2, "fact_id": fact, "fact_revision": 4,
            "before": {**origin, "field": "passport"}, "after": {**destination, "field": "passport"},
        }])
        self.assertEqual([answer["fact_id"] for answer in result["facts"]], questions)
        self.assertEqual(self.queue()["count"], 0)
        documents = self.store.view("owner", "knowledge_page", {"page_id": new, "section": "Documents"})
        self.assertEqual({row["fact_id"] for row in documents["items"]}, {fact, *questions})
        self.assertEqual(self.sql(
            "SELECT about,field,section,value,pinned,date_ms FROM knowledge_facts WHERE id=?", (fact,),
        ), [(new, "passport", "Documents", "Current", 1, 23)])
        self.assertEqual(self.sql("SELECT act FROM knowledge_history WHERE target_id=? AND operation_id='record-travel'",
                                  (fact,)), [("placed",)])
        with patch.object(self.store, "_signal_wiki_page", wraps=self.store._signal_wiki_page) as signal:
            self.committed(self.undo("record-travel"))
            self.assertEqual(sorted(call.args[1] for call in signal.call_args_list), sorted([old, new]))
        self.assertEqual(self.queue()["count"], 3)
        self.assertEqual(self.sql("SELECT about,section,revision FROM knowledge_facts WHERE id=?", (fact,)), [(old, "ID", 5)])
        self.assertFalse(self.store.view("owner", "knowledge_page", {"page_id": new, "section": "Documents"})["items"])

    def test_duplicate_and_crossing_moves_refuse_before_changing_facts(self):
        old, new = self.wiki_page("Identity", 0), self.wiki_page("Travel", 1)
        origin = {"page_id": old, "field": "Passport", "section": "ID"}
        destination = {"page_id": new, "field": "Passport", "section": "Travel"}
        fact = self.current_fact(origin, cardinality="one")
        other_fact = self.current_fact(destination, cardinality="one")
        first = self.committed(self.propose_move(fact, destination))["fact_id"]
        other = self.committed(self.propose_move(fact, {**destination, "field": "Other"}))["fact_id"]
        crossing = self.committed(self.propose_move(other_fact, origin))["fact_id"]
        replaces = self.committed(self.propose(placement=origin))["fact_id"]
        self.rejected(self.record([(first, 1), (other, 1)]), "FACT_STATE")
        self.rejected(self.record([(first, 1), (crossing, 1)]), "FIELD_OCCUPIED")
        self.assertEqual(self.sql("SELECT about,revision FROM knowledge_facts WHERE id=?", (fact,)), [(old, 2)])
        self.assertEqual(self.queue()["count"], 4)
        self.committed(self.command("knowledge.retire", {}, {"fact_id": fact}, {"fact_revision": 2}))
        offered = {row["fact_id"]: row for group in self.queue()["groups"] for row in group["facts"]}
        self.assertFalse(offered[first]["available"])
        self.rejected(self.record([(replaces, 1), (first, 1)]), "FACT_STATE")
        self.committed(self.record([(replaces, 1)]))
        self.assertEqual(self.queue()["count"], 3)

    def test_record_can_fill_the_slot_a_move_vacates(self):
        page = self.wiki_page("Medical", 0)
        dentist = {"page_id": page, "field": "Dentist", "section": "Contacts"}
        old = self.current_fact(dentist, cardinality="one")
        move = self.committed(self.propose_move(old, {**dentist, "field": "Past dentists"}))["fact_id"]
        new = self.committed(self.propose(words="Dr. B", placement=dentist))["fact_id"]
        result = self.committed(self.record([(new, 1), (move, 1)], op="change-dentist"))
        self.assertEqual(result["displaced"], [])
        self.assertEqual(self.sql("SELECT field FROM knowledge_facts WHERE id=?", (old,)), [("past dentists",)])
        self.committed(self.undo("change-dentist"))
        self.assertEqual(self.sql("SELECT field FROM knowledge_facts WHERE id=?", (old,)), [("dentist",)])
        self.assertEqual(self.queue()["count"], 2)

    def test_moving_a_question_cannot_replace_an_existing_answer(self):
        old, new = self.wiki_page("Identity", 0), self.wiki_page("Travel", 1)
        placement = {"page_id": old, "field": "Expiry", "section": "ID"}
        question = self.committed(self.propose(kind="question", placement=placement))["fact_id"]
        self.committed(self.record([(question, 1)]))
        target = {"page_id": new, "field": "Passport", "section": "Documents"}
        answer = self.current_fact(target, cardinality="one")
        move = self.committed(self.propose_move(question, target))["fact_id"]
        self.assertFalse(self.queue()["groups"][0]["facts"][0]["available"])
        self.rejected(self.record([(move, 1)]), "FIELD_OCCUPIED")
        self.assertEqual(self.sql("SELECT state,revision FROM knowledge_facts WHERE id=?", (answer,)), [("current", 2)])
        self.assertEqual(self.sql("SELECT about,revision FROM knowledge_facts WHERE id=?", (question,)), [(old, 2)])

    def test_frontier_questions_cannot_be_proposed_or_recorded_as_moves(self):
        page = self.wiki_page("Travel", 0)
        learns = self.committed(self.command("wiki.create", {"name": "Research", "purpose": "learns"},
                                             {"topic_id": "t1"}))["wiki_id"]
        frontier = self.committed(self.command("knowledge.wiki_questions", {"questions": ["What is up next?"]},
                                               {"wiki_id": learns}))
        placement = {"page_id": page, "field": "Research", "section": "Travel"}
        self.rejected(self.propose_move(frontier["facts"][0]["fact_id"], placement), "FACT_STATE")
        question = self.committed(self.propose(kind="question", placement=placement))["fact_id"]
        self.committed(self.record([(question, 1)]))
        move = self.committed(self.propose_move(question, {**placement, "section": "Another section"}))["fact_id"]
        self.committed(self.command("knowledge.place", {
            "page_id": frontier["home_page_id"], "field": "Questions", "section": "Open questions",
        }, {"fact_id": question}, {"fact_revision": 2}))
        self.assertFalse(self.queue()["groups"][0]["facts"][0]["available"])
        self.rejected(self.record([(move, 1)]), "FACT_STATE")
        self.assertEqual(self.sql("SELECT about,section FROM knowledge_facts WHERE id=?", (question,)),
                         [(frontier["home_page_id"], "Open questions")])

    def test_a_move_to_a_retired_page_is_unavailable(self):
        old, new = self.wiki_page("Identity", 0), self.wiki_page("Travel", 1)
        fact = self.current_fact({"page_id": old, "field": "Passport", "section": "ID"})
        move = self.committed(self.propose_move(fact, {"page_id": new, "field": "Passport", "section": "Documents"}))
        self.committed(self.command("knowledge.page_retire", {}, {"page_id": new}))
        self.assertFalse(self.queue()["groups"][0]["facts"][0]["available"])
        self.rejected(self.record([(move["fact_id"], 1)]), "PAGE_STATE")

    def test_move_undo_refuses_when_the_previous_field_has_been_filled(self):
        old, new = self.wiki_page("Identity", 0), self.wiki_page("Travel", 1)
        origin = {"page_id": old, "field": "Passport", "section": "ID"}
        destination = {"page_id": new, "field": "Details", "section": "Travel"}
        fact = self.current_fact(origin, cardinality="one")
        moved = self.committed(self.propose_move(fact, destination))["fact_id"]
        question = self.committed(self.propose(kind="question", placement=destination))["fact_id"]
        self.committed(self.record([(moved, 1), (question, 1)], op="record-and-fill"))
        self.current_fact(origin, cardinality="one")
        self.rejected(self.undo("record-and-fill"), "FIELD_OCCUPIED")
        self.assertEqual(self.sql("SELECT state,about,revision FROM knowledge_facts WHERE id=?", (fact,)),
                         [("current", new, 3)])
        self.assertEqual(self.sql("SELECT state,revision FROM knowledge_facts WHERE id=?", (question,)), [("current", 2)])
        self.assertEqual(self.queue()["count"], 0)

    def test_move_undo_refuses_a_changed_fact_or_retired_old_page(self):
        for action in ("changed", "retired"):
            with self.subTest(action=action):
                offset = 0 if action == "changed" else 2
                old = self.wiki_page("Identity " + action, offset)
                new = self.wiki_page("Travel " + action, offset + 1)
                fact = self.current_fact({"page_id": old, "field": "Passport", "section": "ID"})
                moved = self.committed(self.propose_move(fact, {
                    "page_id": new, "field": "Passport", "section": "Travel",
                }))["fact_id"]
                operation = "record-before-" + action
                self.committed(self.record([(moved, 1)], op=operation))
                if action == "changed":
                    self.committed(self.command("knowledge.pin", {"pinned": True},
                                                {"fact_id": fact}, {"fact_revision": 3}))
                    self.rejected(self.undo(operation), "REVISION_CONFLICT")
                else:
                    self.committed(self.command("knowledge.page_retire", {}, {"page_id": old}))
                    self.rejected(self.undo(operation), "PAGE_STATE")
                self.assertEqual(self.sql("SELECT about FROM knowledge_facts WHERE id=?", (fact,)), [(new,)])
                self.assertEqual(self.queue()["count"], 0)

    def test_undo_unplaces_a_linked_fact_and_keeps_its_preexisting_page(self):
        page = self.wiki_page("Travel", 0)
        fact = self.committed(self.command("knowledge.add", {
            "subject": "Passport", "words": "Passport is current.", "sources": [],
        }, {"topic_id": "t1"}))["fact_id"]
        placement = {"new_page": {"name": " travel ", "kind": "Record"}, "field": "Passport", "section": "Documents"}
        move = self.committed(self.propose_move(fact, placement))["fact_id"]
        offer = self.queue()["groups"][0]["facts"][0]
        self.assertEqual(offer["page_id"], page)
        self.assertEqual(offer["move"]["from"], {"page_id": None, "page_title": None, "field": None, "section": None})
        recorded = self.committed(self.record([(move, 1)], op="place-linked-fact"))
        self.assertNotIn("created_page_ids", recorded)
        self.assertEqual(recorded["moved"][0]["after"]["page_id"], page)
        self.committed(self.undo("place-linked-fact"))
        self.assertEqual(self.sql("SELECT about,field,section FROM knowledge_facts WHERE id=?", (fact,)), [(None, None, None)])
        self.assertEqual(self.sql("SELECT state FROM knowledge_pages WHERE id=?", (page,)), [("current",)])

    def test_move_and_undo_restore_the_destination_value(self):
        old, new = self.wiki_page("Old", 0), self.wiki_page("New", 1)
        initial = {"page_id": old, "field": "Passport", "section": "ID"}
        destination = {"page_id": new, "field": "Passport", "section": "Documents"}
        fact = self.current_fact(initial, cardinality="one")
        displaced = self.current_fact(destination, cardinality="one")
        move = self.committed(self.propose_move(fact, destination))["fact_id"]
        recorded = self.committed(self.record([(move, 1)], op="move-displaces-fact"))
        self.assertEqual(recorded["displaced"], [{"fact_id": displaced, "fact_revision": 3, "replacement": fact}])
        self.assertEqual(self.sql("SELECT state,superseded_by FROM knowledge_facts WHERE id=?", (displaced,)),
                         [("superseded", fact)])
        self.committed(self.undo("move-displaces-fact"))
        self.assertEqual(self.sql("SELECT about,state,revision FROM knowledge_facts WHERE id=?", (fact,)),
                         [(old, "current", 4)])
        self.assertEqual(self.sql("SELECT about,state,revision FROM knowledge_facts WHERE id=?", (displaced,)),
                         [(new, "current", 4)])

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
