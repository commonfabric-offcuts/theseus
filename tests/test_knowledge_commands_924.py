from __future__ import annotations

import concurrent.futures
import json
from unittest.mock import patch

from aim_next import knowledge
from aim_next.contract import Refusal
from reader_fixture import ReaderCase


class KnowledgeCommandsCase(ReaderCase):
    def add(self, *, actor="owner", topic="t1", op=None, **overrides):
        args = dict({"subject": "Spindle", "words": "Copper rotor", "sources": []}, **overrides)
        return self.command("knowledge.add", args, {"topic_id": topic}, actor=actor, op=op)

    def act(self, verb, fact_id, revision, *, actor="owner", op=None, **args):
        return self.command("knowledge." + verb, args, {"fact_id": fact_id},
                            {"fact_revision": revision}, actor=actor, op=op)

    def history(self, operation):
        return self.sql("SELECT target_id,actor_id,act,target_revision FROM knowledge_history "
                        "WHERE operation_id=? ORDER BY target_id", (operation,))

    def matches(self, words):
        return self.sql("SELECT d.source_id FROM search_fts JOIN search_documents d ON d.id=search_fts.rowid "
                        "WHERE search_fts MATCH ? AND d.source='knowledge' ORDER BY d.source_id", (words,))

    def link_args(self):
        return {"rel": "linked_into", "target_kind": "workspace", "target_id": "w2"}

    def another_outcome(self):
        return self.committed(self.command("workspace.create", {
            "id": "w2", "title": "Another outcome", "purpose": "Test a link",
            "team": ["agent-a", "outsider"],
        }))

    def test_add_stores_pointers_projection_and_actor_history_once(self):
        dossier = self.opening["id"]
        sources = [
            {"kind": "message", "ref": dossier, "label": "Original conversation"},
            {"kind": "page", "ref": "p-not-loaded"},
            {"kind": "file", "ref": "media-not-loaded"},
            {"kind": "path", "ref": "src/auge.py:42"},
            {"kind": "url", "ref": "HTTPS://Example.test/rotor", "label": "Rotor"},
        ]
        first = self.add(actor="agent-a", op="add-1", sources=sources, dossier_id=dossier,
                         kind="decision", unchecked="Not checked outdoors")
        fact = self.committed(first)["fact_id"]
        self.assertEqual(first, self.add(actor="agent-a", op="add-1", sources=sources, dossier_id=dossier,
                                         kind="decision", unchecked="Not checked outdoors"))
        self.rejected(self.add(actor="agent-a", op="add-1", words="Changed"), "OPERATION_PAYLOAD_MISMATCH")
        self.assertEqual(self.sql("SELECT workspace_id,topic_id,dossier_id,kind,subject,words,author_id,unchecked "
                                  "FROM knowledge_facts"),
                         [("w1", "t1", dossier, "decision", "Spindle", "Copper rotor", "agent-a", "Not checked outdoors")])
        self.assertEqual(self.sql("SELECT kind,ref,label FROM knowledge_sources WHERE fact_id=? ORDER BY kind", (fact,)),
                         [("file", "media-not-loaded", ""), ("message", dossier, "Original conversation"),
                          ("page", "p-not-loaded", ""), ("path", "src/auge.py:42", ""),
                          ("url", "https://example.test/rotor", "Rotor")])
        self.assertEqual(self.matches("Copper"), [(fact,)])
        self.assertEqual(self.history("add-1"), [(fact, "agent-a", "added", 1)])
        self.assertEqual(self.sql("SELECT scope_kind,scope_id,resource_id,version FROM changes "
                                  "WHERE resource_kind='knowledge'"), [("workspace", "w1", fact, 1)])

    def test_pin_link_supersede_and_retire_record_only_each_real_change(self):
        self.another_outcome()
        old = self.committed(self.add(kind="decision"))["fact_id"]
        pin = self.act("pin", old, 1, actor="agent-b", pinned=True, op="pin")
        self.assertEqual(self.committed(pin)["fact_revision"], 2)
        self.assertEqual(self.act("pin", old, 1, actor="agent-b", pinned=True, op="pin"), pin)
        self.assertFalse(self.committed(self.act("pin", old, 2, pinned=True, op="pin-again"))["changed"])
        self.rejected(self.act("pin", old, 1, pinned=False), "REVISION_CONFLICT")
        self.assertEqual(self.history("pin"), [(old, "agent-b", "pinned", 2)])
        self.assertEqual(self.history("pin-again"), [])

        self.assertEqual(self.committed(self.act("link", old, 2, actor="agent-a", op="link", **self.link_args()))
                         ["fact_revision"], 3)
        self.assertFalse(self.committed(self.act("link", old, 3, actor="agent-a", op="link-again",
                                                **self.link_args()))["changed"])
        self.assertEqual(self.history("link"), [(old, "agent-a", "linked", 3)])
        self.assertEqual(self.history("link-again"), [])

        fields = {"subject": "Spindle", "words": "Silver rotor", "sources": []}
        first = self.act("supersede", old, 3, actor="agent-a", op="replace", **fields)
        replacement = self.committed(first)
        new = replacement["fact_id"]
        self.assertEqual(first, self.act("supersede", old, 3, actor="agent-a", op="replace", **fields))
        self.assertEqual((replacement["fact_revision"], replacement["superseded_fact_id"],
                          replacement["superseded_fact_revision"]), (1, old, 4))
        self.assertCountEqual(self.history("replace"), [(old, "agent-a", "superseded", 4),
                                                        (new, "agent-a", "added", 1)])
        detail = self.sql("SELECT detail FROM knowledge_history WHERE target_id=? AND act='superseded'", (old,))[0][0]
        self.assertEqual(json.loads(detail)["after"], {"state": "superseded", "superseded_by": new})
        self.assertCountEqual(self.sql("SELECT id,kind,state,pinned,superseded_by,revision FROM knowledge_facts"),
                              [(old, "decision", "superseded", 1, new, 4), (new, "decision", "current", 1, None, 1)])
        self.assertEqual(self.sql("SELECT fact_id,rel,target_kind,target_id FROM knowledge_links"),
                         [(old, "linked_into", "workspace", "w2")])
        self.assertEqual(self.matches("Copper"), [])
        self.assertEqual(self.matches("Silver"), [(new,)])

        self.assertEqual(self.committed(self.act("pin", new, 1, pinned=False, op="unpin"))["fact_revision"], 2)
        self.assertEqual(self.history("unpin"), [(new, "owner", "unpinned", 2)])
        self.assertEqual(self.committed(self.act("retire", new, 2, op="retire"))["fact_revision"], 3)
        self.assertEqual(self.history("retire"), [(new, "owner", "retired", 3)])
        self.assertFalse(self.committed(self.act("retire", new, 3, op="retire-again"))["changed"])
        self.assertEqual(self.history("retire-again"), [])
        self.assertEqual(self.matches("Silver"), [])
        self.assertEqual(self.sql("SELECT state FROM knowledge_facts WHERE id=?", (new,)), [("retired",)])

    def test_outcome_membership_required_for_topic_and_both_link_ends(self):
        self.another_outcome()
        self.participation("other-reader", True)
        self.assertIn("topic", self.store.view("other-reader", "topic", {"topic_id": "t1"}))
        self.rejected(self.add(actor="other-reader"), "FORBIDDEN")
        fact = self.committed(self.add())["fact_id"]
        for actor in ("other-reader", "outsider"):
            with self.subTest(actor=actor):
                forbidden = self.act("retire", fact, 1, actor=actor)
                missing = self.act("retire", "unknown", 1, actor=actor)
                self.rejected(forbidden, "FORBIDDEN")
                self.assertEqual(forbidden["error"], missing["error"])
        self.rejected(self.act("link", fact, 1, actor="agent-b", **self.link_args()), "FORBIDDEN")
        self.assertEqual(self.committed(self.act("link", fact, 1, op="link-1", **self.link_args()))["fact_revision"], 2)
        self.assertEqual(self.committed(self.act("link", fact, 2, op="unlink-1", linked=False,
                                                 **self.link_args()))["fact_revision"], 3)
        self.assertEqual(self.history("unlink-1"), [(fact, "owner", "unlinked", 3)])
        self.assertEqual(self.sql("SELECT fact_id FROM knowledge_links"), [])
        target_fact = self.committed(self.add(words="Related copper"))["fact_id"]
        self.committed(self.act("link", fact, 3, rel="related", target_kind="fact", target_id=target_fact))
        self.assertEqual(self.sql("SELECT fact_id,rel,target_kind,target_id FROM knowledge_links"),
                         [(fact, "related", "fact", target_fact)])

    def test_writes_refuse_bad_sources_dossiers_and_revisions(self):
        root = self.opening["id"]
        reply = self.send("A reply in the dossier")["id"]
        whisper = self.committed(self.command("message.post", {"body": "Fixture whisper", "whisper": True,
                                                               "addressees": ["agent-a"]},
                                              {"topic_id": "t1"}))["message_id"]
        for bad_input in (
            {"subject": " "}, {"words": "ë" * 501}, {"unchecked": False}, {"kind": "unknown-kind"},
            {"sources": [{"kind": "local", "ref": "unavailable"}]},
            {"sources": [{"kind": "path", "ref": "somefile:0"}]},
            {"sources": [{"kind": "url", "ref": "javascript:void(0)"}]},
            {"sources": [{"kind": "message", "ref": root}] * 2},
            {"sources": [{"kind": "path", "ref": f"source:{line}"} for line in range(1, 34)]},
            {"dossier_id": reply}, {"dossier_id": whisper},
        ):
            with self.subTest(bad_input=bad_input):
                self.rejected(self.add(**bad_input), "INVALID_ARGUMENT")
        self.rejected(self.add(dossier_id="fake"), "FORBIDDEN")
        self.assertEqual(self.sql("SELECT count(id) FROM knowledge_history"), [(0,)])
        fact = self.committed(self.add(words="ë" * 500, dossier_id=root))["fact_id"]
        self.rejected(self.command("knowledge.retire", target={"fact_id": fact}), "INVALID_ARGUMENT")

    def test_history_refusal_rolls_back_the_supersede_and_both_search_projections(self):
        old = self.committed(self.add())["fact_id"]
        real_record = knowledge.record_knowledge_change

        def fail_old_fact(db, **row):
            if row["act"] == "superseded":
                raise Refusal("FIXTURE_FAILURE", "The second history row cannot be written")
            return real_record(db, **row)

        with patch.object(knowledge, "record_knowledge_change", side_effect=fail_old_fact):
            receipt = self.act("supersede", old, 1, op="failed-replacement", subject="Spindle",
                               words="Silver rotor", sources=[{"kind": "path", "ref": "src/auge.py:5"}])
        self.rejected(receipt, "FIXTURE_FAILURE")
        self.assertEqual(self.sql("SELECT id,state,revision FROM knowledge_facts"), [(old, "current", 1)])
        self.assertEqual(self.sql("SELECT fact_id FROM knowledge_sources"), [])
        self.assertEqual(self.history("failed-replacement"), [])
        self.assertEqual(self.sql("SELECT resource_id,version FROM changes WHERE resource_kind='knowledge'"), [(old, 1)])
        self.assertEqual(self.matches("Copper"), [(old,)])
        self.assertEqual(self.matches("Silver"), [])

    def test_concurrent_writes_with_one_revision_leave_one_new_history_row(self):
        fact = self.committed(self.add())["fact_id"]
        requests = [self.envelope("knowledge.pin", {"fact_id": fact}, {"pinned": True},
                                  {"fact_revision": 1}, op=op) for op in ("one", "two")]
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            receipts = list(pool.map(lambda request: self.store.command("agent-a", request), requests))
        self.assertCountEqual([receipt["status"] for receipt in receipts], ["committed", "rejected"])
        self.rejected(next(receipt for receipt in receipts if receipt["status"] != "committed"), "REVISION_CONFLICT")
        self.assertEqual(self.sql("SELECT actor_id,act,target_revision FROM knowledge_history WHERE act='pinned'"),
                         [("agent-a", "pinned", 2)])
