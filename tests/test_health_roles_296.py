from __future__ import annotations

from test_wake_contract import HostedFixture, own_cases


@own_cases
class RoleSummaryCase(HostedFixture):
    def agents(self):
        return {agent["actor_id"]: agent for agent in self.store.view("owner", "health", {})["agents"]}

    def test_health_reads_the_current_role_set_on_each_agent(self):
        self.store.register_actor("tony", "human", "Reserved owner")
        self.assertEqual(self.agents()["agent-a"]["roles"], [])
        for revision, roles in enumerate((["audit", "build"], ["preview"], [])):
            receipt = self.command("agent_roles.set", {"roles": roles}, {"actor_id": "agent-a"},
                                   {"role_revision": revision}, actor="tony")
            self.assertEqual(receipt["status"], "committed", receipt)
            agents = self.agents()
            self.assertEqual(set(agents["agent-a"]["roles"]), set(roles))
            self.assertNotIn("role_revision", agents["agent-a"])
            self.assertNotIn("history", agents["agent-a"])
            self.assertEqual(agents["agent-b"]["roles"], [])
