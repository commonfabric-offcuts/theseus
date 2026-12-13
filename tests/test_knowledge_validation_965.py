from __future__ import annotations

import json
import sqlite3
from unittest.mock import patch

from aim_next import knowledge
from aim_next.contract import Refusal
from reader_fixture import ReaderCase


class KnowledgeValidationCase(ReaderCase):
    def fact(self):
        receipt = self.command("knowledge.add", {"subject": "Spindle", "words": "Copper rotor", "sources": []},
                               {"topic_id": "t1"})
        return self.committed(receipt)["fact_id"]

    def change(self, verb, fact, revision, *, actor="owner", op=None):
        return self.command("knowledge." + verb, target={"fact_id": fact}, expected={"fact_revision": revision},
                            actor=actor, op=op)

    def history(self, fact):
        return self.sql("SELECT actor_id,act,target_revision,at_ms,detail FROM knowledge_history "
                        "WHERE target_kind='fact' AND target_id=? ORDER BY target_revision", (fact,))

    def use(self, fact, *dossiers, actor="owner"):
        with sqlite3.connect(self.path) as db:
            db.execute("PRAGMA foreign_keys=ON")
            db.executemany("INSERT INTO knowledge_uses(fact_id,user_id,dossier_id,at_ms) VALUES (?,?,?,1)",
                           [(fact, actor, dossier) for dossier in dossiers])

    def citation(self, fact, dossier, actor="owner"):
        return self.store.view(actor, "knowledge_citation", {"fact_id": fact, "dossier_id": dossier})

    def post(self, title, *, topic="t1", **args):
        return self.committed(self.command("message.post", dict(body=title, **args), {"topic_id": topic}))["message_id"]

    def test_each_person_and_agent_can_confirm_once(self):
        fact = self.fact()
        root = self.opening["id"]
        self.use(fact, root)
        self.assertEqual(self.citation(fact, root)["validation_status"], "unchecked")
        with patch.object(knowledge, "_now_ms", return_value=100):
            receipt = self.change("confirm", fact, 1, op="confirm-person")
        person = self.committed(receipt)
        self.assertEqual((person["fact_revision"], person["validation_status"], person["confirmed_by"],
                          person["confirmed_ms"]), (2, "validated", "owner", 100))
        with patch.object(knowledge, "_now_ms", return_value=200):
            agent = self.committed(self.change("confirm", fact, 2, actor="agent-a", op="confirm-agent"))
        self.assertEqual((agent["fact_revision"], agent["confirmed_by"], agent["confirmed_ms"]), (3, "agent-a", 200))
        self.assertEqual(self.change("confirm", fact, 1, op="confirm-person"), receipt)
        no_change = self.committed(self.change("confirm", fact, 3, op="confirm-person-again"))
        self.assertEqual((no_change["changed"], no_change["fact_revision"], no_change["confirmed_by"]),
                         (False, 3, "agent-a"))
        self.rejected(self.change("confirm", fact, 2, actor="agent-a"), "REVISION_CONFLICT")
        rows = self.history(fact)
        self.assertEqual([row[:4] for row in rows[1:]], [("owner", "confirmed", 2, 100),
                                                         ("agent-a", "confirmed", 3, 200)])
        self.assertEqual(json.loads(rows[-1][-1])["before"], {"confirmed_by": "owner", "confirmed_ms": 100})
        self.assertEqual(self.citation(fact, root)["validation_status"], "validated")

    def test_dispute_reaches_each_distinct_citation_without_exposing_either_outcome(self):
        fact = self.fact()
        public = self.opening["id"]
        another = self.post("Another citing dossier")
        unrelated = self.post("A dossier without a citation")
        private = self.post("A private citation", whisper=True, addressees=["agent-a"])
        self.committed(self.command("workspace.create", {
            "id": "w2", "title": "Another outcome", "team": ["agent-a", "outsider"],
        }))
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT INTO topics(id,workspace_id,title,creator_id,version) "
                       "VALUES ('t2','w2','A different topic','owner',1)")
        foreign = self.post("A cross-outcome citation", topic="t2")
        self.use(fact, public, private, foreign, another, public, None)
        self.use(self.fact(), unrelated)
        self.participation("other-reader", True)

        topic = self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]["version"]
        old_messages = self.sql("SELECT count(id) FROM messages")
        scope = {"kind": "actor", "id": "agent-a"}
        cursor = self.store.view("agent-a", "changes", {"scope": scope})["checkpoint"]
        self.rejected(self.change("mark_wrong", fact, 1, actor="other-reader"), "FORBIDDEN")
        self.rejected(self.change("confirm", fact, 1, actor="outsider"), "FORBIDDEN")
        self.committed(self.change("confirm", fact, 1, actor="agent-a"))
        with patch.object(knowledge, "_now_ms", return_value=300):
            marked = self.change("mark_wrong", fact, 2, actor="agent-b", op="wrong-once")
        result = self.committed(marked)
        self.assertEqual((result["fact_revision"], result["validation_status"], result["wrong_by"],
                          result["wrong_ms"], result["confirmed_by"]), (3, "disputed", "agent-b", 300, "agent-a"))
        self.assertEqual(self.change("mark_wrong", fact, 2, actor="agent-b", op="wrong-once"), marked)
        self.assertFalse(self.committed(self.change("mark_wrong", fact, 3))["changed"])
        self.rejected(self.change("confirm", fact, 3), "FACT_STATE")
        self.assertEqual([row[:4] for row in self.history(fact) if row[1] == "marked_wrong"],
                         [("agent-b", "marked_wrong", 3, 300)])
        self.assertEqual(self.sql("SELECT source_id FROM search_documents WHERE source='knowledge' AND source_id=?",
                                  (fact,)), [])

        local_keys = {public, another}
        expected = {(actor, root) for actor in ("owner", "agent-a") for root in local_keys | {private, foreign}}
        expected.update(("agent-b", root) for root in local_keys)
        self.assertCountEqual(self.sql("SELECT scope_id,json_extract(resource_id,'$[1]') FROM changes "
                                       "WHERE scope_kind='actor' AND resource_kind='knowledge_dispute'"), expected)
        reply = self.store.view("agent-a", "changes", {"scope": scope, "cursor": cursor})
        live_keys = {row["resource_id"] for row in reply["items"] if row["resource_kind"] == "knowledge_dispute"}
        self.assertEqual(live_keys, local_keys | {private, foreign})
        self.assertEqual(self.sql("SELECT count(id) FROM messages"), old_messages)
        self.assertEqual(self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]["version"], topic)
        for root in (public, another, foreign, private):
            reading = self.citation(fact, root, "agent-a")
            self.assertEqual((reading["state"], reading["validation_status"]), ("wrong", "disputed"))
        self.assertEqual(self.citation(fact, unrelated)["error"]["code"], "KNOWLEDGE_USE_NOT_FOUND")
        for actor, root in (("outsider", foreign), ("agent-b", foreign), ("agent-b", private), ("other-reader", public)):
            self.assertEqual(self.citation(fact, root, actor)["error"]["code"], "FORBIDDEN")

    def test_queued_disputes_recheck_both_ends_and_advance_the_change_cursor(self):
        fact = self.fact()
        here = self.opening["id"]
        self.committed(self.command("workspace.create", {
            "id": "w2", "title": "Another outcome", "team": ["agent-a", "agent-b"],
        }))
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT INTO topics(id,workspace_id,title,creator_id,version) "
                       "VALUES ('t2','w2','A different topic','owner',1)")
        there = self.post("A cross-outcome citation", topic="t2")
        self.use(fact, there, here)
        actors = ("agent-a", "agent-b")
        scopes = {actor: {"kind": "actor", "id": actor} for actor in actors}
        before = {actor: self.store.view(actor, "changes", {"scope": scopes[actor]})["checkpoint"] for actor in actors}
        self.committed(self.change("mark_wrong", fact, 1))

        for actor, workspace in (("agent-a", "w2"), ("agent-b", "w1")):
            version = self.store.view("owner", "workspace", {"workspace_id": workspace})["workspace"]["version"]
            self.committed(self.command("workspace.member_set", {"actor_id": actor, "present": False},
                                        {"workspace_id": workspace}, {"workspace_revision": version}))
        self.assertEqual(self.source({"kind": "message", "id": there}, "agent-b")["source_ref"]["id"], there)
        for actor, expected in (("agent-a", [here]), ("agent-b", [])):
            cursor, received = before[actor], []
            for _ in range(30):
                page = self.store.view(actor, "changes", {"scope": scopes[actor], "cursor": cursor, "limit": 1})
                self.assertNotIn("error", page)
                received.extend(item["resource_id"] for item in page["items"] if item["resource_kind"] == "knowledge_dispute")
                if not page["has_more"]:
                    self.assertGreater(page["checkpoint"]["after_seq"], before[actor]["after_seq"])
                    break
                cursor = page["continuation"]
            else:
                self.fail("The actor window did not reach its checkpoint")
            self.assertEqual(received, expected)

    def test_history_refusal_rolls_back_dispute_search_and_citation_changes(self):
        fact = self.fact()
        root = self.opening["id"]
        self.use(fact, root)
        with patch.object(knowledge, "record_knowledge_change",
                          side_effect=Refusal("FIXTURE_REFUSAL", "This history write failed")):
            receipt = self.change("mark_wrong", fact, 1)
        self.rejected(receipt, "FIXTURE_REFUSAL")
        self.assertEqual(self.citation(fact, root)["validation_status"], "unchecked")
        self.assertEqual(self.sql("SELECT state,revision,wrong_by FROM knowledge_facts WHERE id=?", (fact,)),
                         [("current", 1, None)])
        self.assertEqual(self.sql("SELECT source_id FROM search_documents WHERE source='knowledge' AND source_id=?",
                                  (fact,)), [(fact,)])
        self.assertEqual(self.sql("SELECT resource_id FROM changes WHERE resource_kind='knowledge_dispute'"), [])
        self.assertEqual(len(self.history(fact)), 1)

    def test_citation_lookup_and_fanout_use_the_fact_dossier_index(self):
        fact = self.fact()
        root = self.opening["id"]
        self.use(fact, root)
        with sqlite3.connect(self.path) as db:
            fanout = db.execute("EXPLAIN QUERY PLAN " + knowledge.DISPUTED_DOSSIERS,
                                {"fact": fact, "workspace": "w1", "version": 2}).fetchall()
            lookup = db.execute(
                "EXPLAIN QUERY PLAN SELECT 1 FROM knowledge_uses WHERE fact_id=? AND dossier_id=? LIMIT 1",
                (fact, root)).fetchall()
        self.assertTrue(any("knowledge_use_dossiers" in row[-1] and "fact_id=?" in row[-1] for row in fanout), fanout)
        self.assertTrue(any("knowledge_use_dossiers" in row[-1] for row in lookup), lookup)
