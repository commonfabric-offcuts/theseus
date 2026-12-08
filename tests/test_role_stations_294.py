from __future__ import annotations

from pathlib import Path
import sqlite3
import unittest

from aim_next.contract import LIMITS, _json
import test_store as fixture


class RoleStationsCase(unittest.TestCase):
    setUp_store = fixture.StoreCase.setUp
    workspace = fixture.StoreCase.workspace
    command = fixture.StoreCase.command

    def setUp(self):
        self.setUp_store()
        self.workspace()
        self.store.register_actor("tony", "human", "Reserved owner")
        self.store.register_actor("outside", "agent", "Outside agent")

    def assign(self, actor, roles, revision=0):
        receipt = self.command("agent_roles.set", {"roles": roles}, {"actor_id": actor},
                               {"role_revision": revision}, actor="tony")
        self.assertEqual(receipt["status"], "committed", receipt)

    def read(self, actor="owner"):
        return self.store.view(actor, "role_stations", {"workspace_id": "w1"})

    def holders(self, role):
        roster = self.read()
        return [roster["holders"][position] for position in roster["stations"][role]]

    def test_stations_list_every_eligible_team_holder_and_its_hosted_flag(self):
        self.assign("outside", ["build"])
        self.assertEqual(self.holders("build"), [])
        self.assertEqual(self.read("outside")["error"]["code"], "FORBIDDEN")
        self.assign("agent-a", ["build", "preview"])
        with self.store.runner_guard("work-through-roles") as guard:
            destination = {"kind": "codex-hosted-stdio", "protocol_version": 1,
                           "codex_home": str(Path(self.temp.name).resolve()),
                           "thread_id": "adffa4d9-2008-43e7-9ac8-d7fa8099a273"}
            self.assertEqual(self.store.provision_route_pin(guard, "agent-a", destination)["status"], "provisioned")
        self.assertEqual(self.holders("build"), [{"actor_id": "agent-a", "hosted": True}])
        self.assertEqual(self.holders("preview"), self.holders("build"))
        self.assign("agent-b", ["build"])
        self.assertEqual(self.holders("build"), [
            {"actor_id": "agent-a", "hosted": True}, {"actor_id": "agent-b", "hosted": False},
        ])
        self.assign("agent-a", ["preview"], 1)
        self.assertEqual(self.holders("build"), [{"actor_id": "agent-b", "hosted": False}])

    def test_full_team_with_long_multibyte_ids_fits_the_view_budget(self):
        self.assign("agent-a", ["intake", "build", "preview", "audit", "operate"])
        self.assign("agent-b", ["intake", "build", "preview", "audit", "operate"])
        agents = ["🧪" * 196 + "%04d" % index for index in range(LIMITS["workspace_members"] - 3)]
        with sqlite3.connect(self.path) as db:
            db.execute("PRAGMA foreign_keys=ON")
            db.executemany("INSERT INTO actors(id,kind,name) VALUES (?,'agent','Fixture agent')", [(actor,) for actor in agents])
            db.executemany("INSERT INTO workspace_members VALUES ('w1',?)", [(actor,) for actor in agents])
            db.executemany(
                "INSERT INTO agent_role_versions(actor_id,version,role_mask,editor_id,recorded_ms,operate) "
                "VALUES (?,1,63,'tony',0,1)", [(actor,) for actor in agents])
        roster = self.read()
        self.assertEqual(len(roster["holders"]), LIMITS["workspace_members"] - 1)
        self.assertTrue(all(indices == roster["stations"]["build"] for indices in roster["stations"].values()))
        self.assertLess(len(_json(roster).encode("utf-8")), LIMITS["summary_utf8_bytes"])
