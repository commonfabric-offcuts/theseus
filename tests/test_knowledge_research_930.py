from __future__ import annotations

from unittest.mock import patch

from aim_next.contract import Refusal
from reader_fixture import ReaderCase


class ResearchCase(ReaderCase):
    def setUp(self):
        super().setUp()
        self.sql("INSERT INTO actors(id,kind,name) VALUES ('researcher','agent','Fixture researcher')")
        self.sql("INSERT INTO hosted_seats(id,workspace_id,agent_id,inviter_id,owner_id,role,state,stage,version,created_ms) "
                 "VALUES ('fixture-seat','w1','researcher','owner','owner','Study sources','ready','ready',1,0)")
        self.committed(self.command("workspace.create", {
            "id": "w2", "title": "Field notes", "team": ["researcher"],
        }))

    def research(self, workspace="w2", query="Estuary birds", actor="owner", op=None):
        return self.command("knowledge.research", {"query": query}, {"workspace_id": workspace}, actor=actor, op=op)

    def test_research_wakes_the_member_and_findings_stay_in_that_outcome(self):
        first = self.research(op="research-1")
        result = self.committed(first)
        self.assertEqual(first, self.research(op="research-1"))
        self.rejected(self.research(query="Different birds", op="research-1"), "OPERATION_PAYLOAD_MISMATCH")
        topic, dossier = result["topic"]["id"], result["message_id"]
        request = self.source({"kind": "message", "id": dossier}, actor="researcher")
        self.assertEqual(request["intent"], "ask")
        self.assertEqual(request["addressees"], ["researcher"])
        heading, instructions = request["body"].split("\n\n", 1)
        self.assertEqual(heading, "Estuary birds")
        self.assertIn("Record sourced facts in this dossier", instructions)
        self.assertEqual(self.sql("SELECT workspace_id,title FROM topics WHERE id=?", (topic,)),
                         [("w2", "Find out: Estuary birds")])
        self.assertEqual(self.sql("SELECT recipient_id,state FROM deliveries WHERE message_id=?", (dossier,)),
                         [("researcher", "pending")])
        with self.store.runner_guard("fixture-research") as guard:
            token = self.store.acquire_runner(guard)["runner_token"]
            claims = self.store.claim_wakes(guard, token, ["researcher"])["claims"]
            self.assertEqual([claim["recipient_id"] for claim in claims], ["researcher"])

        fact = self.committed(self.command("knowledge.add", {
            "subject": "Birds", "words": "Herons use the estuary.",
            "sources": [{"kind": "url", "ref": "https://example.test/survey"}], "dossier_id": dossier,
        }, {"topic_id": topic}, actor="researcher"))["fact_id"]
        self.committed(self.memory("findings-page", "researcher", {"kind": "workspace", "id": "w2"},
                                   body="Estuary survey findings", title="Findings"))
        card = self.store.view("owner", "knowledge_fact", {"fact_id": fact})["fact"]
        self.assertEqual(card["outcome"]["id"], "w2")
        self.assertEqual(self.source(self.memory_ref("findings-page"))["body"], "Estuary survey findings")
        self.assertEqual(self.store.view("other-reader", "knowledge_fact", {"fact_id": fact})["error"]["code"], "FORBIDDEN")
        self.assertEqual(self.store.view("other-reader", "source", {"source_ref": self.memory_ref("findings-page")})["error"]["code"], "FORBIDDEN")

    def test_research_refuses_nonmembers_and_ended_seats_before_writing(self):
        self.participation("researcher", True)
        before = self.public_state()
        self.rejected(self.research("w1"), "FORBIDDEN")
        self.rejected(self.research(actor="other-reader"), "FORBIDDEN")
        self.rejected(self.research(actor="researcher"), "FORBIDDEN")
        self.assertEqual(self.public_state(), before)
        self.sql("UPDATE hosted_seats SET end_state='ended' WHERE id='fixture-seat'")
        self.rejected(self.research(), "FORBIDDEN")
        self.assertEqual(self.public_state(), before)
        self.assertEqual(self.sql("SELECT count(*) FROM knowledge_facts"), [(0,)])

    def test_research_rolls_back_opening_when_publication_is_refused(self):
        before = self.public_state()
        with patch.object(self.store, "_publish", side_effect=Refusal("FORBIDDEN", "Fixture send refusal")):
            self.rejected(self.research(), "FORBIDDEN")
        self.assertEqual(self.public_state(), before)
        self.rejected(self.research(query=" " * 10), "INVALID_ARGUMENT")
        self.rejected(self.research(query="x" * 257), "INVALID_ARGUMENT")
        self.assertEqual(self.public_state(), before)

    def test_research_query_can_start_with_pasted_markdown_without_hiding_the_heading(self):
        for query in ("> Estuary birds", "``` Estuary birds", "~~~ Estuary birds"):
            with self.subTest(query=query):
                result = self.committed(self.research(query=query))
                source = self.source({"kind": "message", "id": result["message_id"]}, actor="researcher")
                heading, instructions = source["body"].split("\n\n", 1)
                self.assertEqual(heading, f"“{query}”")
                self.assertTrue(instructions.startswith("Record sourced facts"))
