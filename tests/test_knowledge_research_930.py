from __future__ import annotations

from unittest.mock import patch

from aim_next.contract import Refusal
from reader_fixture import ReaderCase


class ResearchCase(ReaderCase):
    def setUp(self):
        super().setUp()
        self.sql("INSERT INTO actors(id,kind,name) VALUES ('swati','agent','Fixture research agent')")
        self.sql("INSERT INTO hosted_seats(id,workspace_id,agent_id,inviter_id,owner_id,role,state,stage,version,created_ms) "
                 "VALUES ('fixture-seat','w1','swati','owner','owner','Study sources','ready','ready',1,0)")
        self.committed(self.command("workspace.create", {
            "id": "w2", "title": "Field notes", "team": ["swati"],
        }))
        self.committed(self.set_research_agent("swati"))

    def set_research_agent(self, agent, workspace="w2", actor="owner"):
        return self.command("knowledge.research_agent", {"agent_id": agent}, {"workspace_id": workspace}, actor=actor)

    def research(self, workspace="w2", query="Estuary birds", actor="owner", op=None):
        return self.command("knowledge.research", {"query": query}, {"workspace_id": workspace}, actor=actor, op=op)

    def test_research_wakes_the_member_and_findings_stay_in_that_outcome(self):
        first = self.research(op="research-1")
        result = self.committed(first)
        self.assertEqual(first, self.research(op="research-1"))
        self.rejected(self.research(query="Different birds", op="research-1"), "OPERATION_PAYLOAD_MISMATCH")
        topic, dossier = result["topic"]["id"], result["message_id"]
        request = self.source({"kind": "message", "id": dossier}, actor="swati")
        self.assertEqual(request["intent"], "ask")
        self.assertEqual(request["addressees"], ["swati"])
        heading, instructions = request["body"].split("\n\n", 1)
        self.assertEqual(heading, "Estuary birds")
        self.assertIn("Record sourced facts in this dossier", instructions)
        self.assertEqual(self.sql("SELECT workspace_id,title FROM topics WHERE id=?", (topic,)),
                         [("w2", "Find out: Estuary birds")])
        self.assertTrue(self.sql("SELECT 1 FROM topic_participants WHERE topic_id=? AND actor_id='swati'", (topic,)))
        self.assertEqual(self.sql("SELECT recipient_id,state FROM deliveries WHERE message_id=?", (dossier,)),
                         [("swati", "pending")])
        with self.store.runner_guard("fixture-research") as guard:
            token = self.store.acquire_runner(guard)["runner_token"]
            claims = self.store.claim_wakes(guard, token, ["swati"])["claims"]
            self.assertEqual([claim["recipient_id"] for claim in claims], ["swati"])

        fact = self.committed(self.command("knowledge.add", {
            "subject": "Birds", "words": "Herons use the estuary.",
            "sources": [{"kind": "url", "ref": "https://example.test/survey"}], "dossier_id": dossier,
        }, {"topic_id": topic}, actor="swati"))["fact_id"]
        self.committed(self.memory("findings-page", "swati", {"kind": "workspace", "id": "w2"},
                                   body="Estuary survey findings", title="Findings"))
        card = self.store.view("owner", "knowledge_fact", {"fact_id": fact})["fact"]
        self.assertEqual(card["outcome"]["id"], "w2")
        self.assertEqual(self.source(self.memory_ref("findings-page"))["body"], "Estuary survey findings")
        self.assertEqual(self.store.view("other-reader", "knowledge_fact", {"fact_id": fact})["error"]["code"], "FORBIDDEN")
        self.assertEqual(self.store.view("other-reader", "source", {"source_ref": self.memory_ref("findings-page")})["error"]["code"], "FORBIDDEN")

    def test_research_refuses_nonmembers_and_ended_seats_before_writing(self):
        self.participation("swati", True)
        before = self.public_state()
        unset = self.research("w1")
        self.rejected(unset, "FORBIDDEN")
        self.assertEqual(unset["error"]["message"], "The research agent is unavailable in this outcome")
        self.rejected(self.research(actor="other-reader"), "FORBIDDEN")
        self.rejected(self.research(actor="swati"), "FORBIDDEN")
        self.assertEqual(self.public_state(), before)
        version = self.store.view("owner", "workspace", {"workspace_id": "w2"})["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": "swati", "present": False},
                                    {"workspace_id": "w2"}, {"workspace_revision": version}))
        removed = self.public_state()
        left = self.research()
        self.rejected(left, "FORBIDDEN")
        self.assertEqual(left["error"]["message"], "No permission for this workspace")
        self.assertEqual(self.public_state(), removed)
        self.committed(self.command("workspace.member_set", {"actor_id": "swati", "present": True},
                                    {"workspace_id": "w2"}, {"workspace_revision": version + 1}))
        before = self.public_state()
        self.sql("UPDATE hosted_seats SET end_state='ended' WHERE id='fixture-seat'")
        ended = self.research()
        self.rejected(ended, "FORBIDDEN")
        self.assertEqual(ended["error"]["message"], "The research agent is unavailable in this outcome")
        self.assertEqual(self.public_state(), before)
        self.assertEqual(self.sql("SELECT count(*) FROM knowledge_facts"), [(0,)])

    def test_only_an_organiser_can_choose_an_enabled_agent_on_the_team(self):
        for actor, agent in (("swati", None), ("owner", "owner"), ("owner", "outsider")):
            with self.subTest(actor=actor, agent=agent):
                self.rejected(self.set_research_agent(agent, actor=actor), "FORBIDDEN")
        self.sql("UPDATE actors SET enabled=0 WHERE id='swati'")
        self.rejected(self.set_research_agent("swati"), "FORBIDDEN")
        self.sql("UPDATE actors SET enabled=1 WHERE id='swati'")
        self.sql("UPDATE hosted_seats SET end_state='ended' WHERE id='fixture-seat'")
        previous = self.committed(self.set_research_agent(None))
        self.assertEqual(previous, {"workspace_id": "w2", "previous_agent_id": "swati", "agent_id": None})
        configured = self.committed(self.set_research_agent("swati"))
        self.assertEqual(configured, {"workspace_id": "w2", "previous_agent_id": None, "agent_id": "swati"})
        self.rejected(self.research(), "FORBIDDEN")

    def test_cleared_setting_does_not_fall_back_to_the_legacy_agent(self):
        self.store.register_actor("researcher", "agent", "Legacy fixture name")
        self.committed(self.command("workspace.create", {
            "id": "w3", "title": "Older outcome", "team": ["researcher", "swati"],
        }))
        self.committed(self.set_research_agent("swati", workspace="w3"))
        self.committed(self.set_research_agent(None, workspace="w3"))
        before = self.public_state()
        self.rejected(self.research("w3"), "FORBIDDEN")
        self.assertEqual(self.public_state(), before)
        self.committed(self.research("w2"))

    def test_archiving_an_outcome_keeps_its_research_agent_setting(self):
        workspace = {"workspace_id": "w2"}
        version = self.store.view("owner", "workspace", workspace)["workspace"]["version"]
        self.committed(self.command("outcome.end_set", {"state": "archived"}, workspace,
                                    {"workspace_revision": version}))
        self.rejected(self.set_research_agent(None), "OUTCOME_ARCHIVED")
        version = self.store.view("owner", "workspace", workspace)["workspace"]["version"]
        self.committed(self.command("outcome.end_set", {"state": "open"}, workspace,
                                    {"workspace_revision": version}))
        self.assertEqual(self.committed(self.set_research_agent(None))["previous_agent_id"], "swati")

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
                source = self.source({"kind": "message", "id": result["message_id"]}, actor="swati")
                heading, instructions = source["body"].split("\n\n", 1)
                self.assertEqual(heading, f"“{query}”")
                self.assertTrue(instructions.startswith("Record sourced facts"))
