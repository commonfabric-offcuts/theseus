from __future__ import annotations

from contextlib import closing

from aim_next.store import _connect
from reader_fixture import ReaderCase


class TeamInlineSetupCase(ReaderCase):
    def setup_view(self, reader="owner", agent="agent-a", **args):
        return self.store.view(reader, "workspace_team_agent_setup",
                               {"workspace_id": "w1", "actor_id": agent, **args})

    def ready_seat(self):
        version = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        seat = self.committed(self.command("workspace.hosted_seat_add", {"name": "Runtime fixture", "role": "Read the work."},
                                           {"workspace_id": "w1"}, {"workspace_revision": version}))["seat"]
        self.sql("UPDATE hosted_seats SET state='ready',stage='ready',thread_id='thread-runtime-fixture' WHERE id=?",
                 (seat["id"],))
        return seat

    def test_setup_facts_only_show_team_agents_and_the_readers_outcomes(self):
        self.committed(self.command("workspace.create", {"id": "other-outcome", "title": "Other outcome"}))
        self.committed(self.command("workspace.create", {"id": "private-outcome", "title": "Private outcome", "team": ["agent-a"]},
                                    actor="other-reader"))
        answer = self.setup_view()
        self.assertNotIn("error", answer, answer)
        entries = {row["workspace_id"]: row for row in answer["items"]}
        self.assertEqual(set(entries), {"w1", "other-outcome"})
        self.assertTrue(entries["w1"]["present"])
        self.assertFalse(entries["other-outcome"]["present"])
        self.assertTrue(entries["other-outcome"]["may_edit"])
        self.assertEqual(answer["resolved_roles"], ["build", "audit", "preview"])
        self.assertEqual(self.setup_view(agent="outsider").get("error", {}).get("code"), "FORBIDDEN")
        self.assertEqual(self.setup_view(reader="outsider").get("error", {}).get("code"), "FORBIDDEN")
        self.assertEqual(self.setup_view(reader="agent-b")["roles"], answer["roles"])
        self.assertFalse(self.setup_view(reader="agent-b")["can_edit_roles"])

    def test_outcomes_cursor_round_trips_the_outcome_id(self):
        self.committed(self.command("workspace.create", {"id": "another", "title": "Another outcome"}))
        first = self.setup_view(limit=1)
        self.assertEqual(first["next_cursor"], "another")
        next_page = self.setup_view(limit=1, cursor=first["next_cursor"])
        self.assertEqual([row["workspace_id"] for row in next_page["items"]], ["w1"])
        self.assertIsNone(next_page["next_cursor"])

    def test_setup_menu_permission_follows_outcome_handoff_without_role_editing(self):
        target = {"workspace_id": "w1"}
        version = self.store.view("owner", "workspace", target)["workspace"]["version"]
        version = self.committed(self.command("workspace.member_set", {"actor_id": "other-reader", "present": True},
                                              target, {"workspace_revision": version}))["version"]
        self.committed(self.command("workspace.create", {"id": "earlier", "title": "Earlier outcome", "team": ["other-reader"]}))
        self.assertFalse(self.setup_view(reader="other-reader")["can_edit_setup"])
        self.committed(self.command("workspace.owner_set", {"owner_id": "other-reader"},
                                    target, {"workspace_revision": version}))
        roster = self.store.view("other-reader", "workspace_members", target)
        agent = next(item for item in roster["items"] if item["actor_id"] == "agent-a")
        first = self.setup_view(reader="other-reader", limit=1)
        next_page = self.setup_view(reader="other-reader", cursor=first["next_cursor"])
        self.assertFalse(first["can_edit_roles"])
        self.assertFalse(first["items"][0]["may_edit"])
        self.assertTrue(next_page["items"][0]["may_edit"])
        self.assertTrue(first["can_edit_setup"])
        self.assertTrue(agent["can_edit_setup"])

    def test_runtime_changes_require_the_seat_owner_and_the_read_revision(self):
        seat = self.ready_seat()
        target = {"workspace_id": "w1", "seat_request_id": seat["id"]}
        desired = {"model": "gpt-6.3-astra", "reasoning_effort": "high"}
        kind = "workspace.hosted_seat_runtime_set"
        expected = {"seat_revision": seat["version"]}
        for reader in ("agent-a", "outsider"):
            denied = self.command(kind, desired, target, expected, actor=reader)
            self.assertEqual(denied.get("error", {}).get("code"), "FORBIDDEN", denied)
        invalid = self.command(kind, {"model": "fixture-unsupported"}, target, expected)
        self.assertEqual(invalid.get("error", {}).get("code"), "INVALID_ARGUMENT")
        result = self.committed(self.command(kind, desired, target, expected))["seat"]
        self.assertEqual({key: result[key] for key in desired}, desired)
        changed = self.setup_view(agent=seat["agent_id"])["runtime"]
        self.assertEqual(changed["models"], ["gpt-6.2-sol", "gpt-6.1-terra", "gpt-6.3-astra"])
        self.assertEqual({key: changed[key] for key in desired}, desired)
        self.assertEqual(changed["seat_revision"], seat["version"] + 1)
        self.assertTrue(changed["may_edit"])
        self.assertFalse(self.setup_view(reader="agent-a", agent=seat["agent_id"])["runtime"]["may_edit"])
        stale = self.command(kind, {"reasoning_effort": "low"}, target, expected)
        self.assertEqual(stale.get("error", {}).get("code"), "REVISION_CONFLICT", stale)
        with closing(_connect(self.path)[0]) as db:
            self.assertEqual(self.store._seat_turn_runtime(db, seat["agent_id"]), desired)
            self.assertEqual(self.store._seat_turn_runtime(db, "agent-a"), {})

    def test_new_seat_rejects_an_unknown_model(self):
        target = {"workspace_id": "w1"}
        version = self.store.view("owner", "workspace", target)["workspace"]["version"]
        reply = self.command("workspace.hosted_seat_add", {
            "name": "Invalid model seat", "role": "Read the work.", "model": "fixture-unsupported",
        }, target, {"workspace_revision": version})
        self.rejected(reply, "INVALID_ARGUMENT")
        self.assertEqual(self.sql("SELECT count(*) FROM hosted_seats"), [(0,)])

    def test_runtime_permissions_follow_the_seats_origin(self):
        seat = self.ready_seat()
        actor = seat["agent_id"]
        self.committed(self.command("workspace.create", {"id": "second", "title": "Second Team", "team": [actor]}))
        version = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": actor, "present": False},
                                    {"workspace_id": "w1"}, {"workspace_revision": version}))
        facts = self.setup_view(agent=actor, workspace_id="second")
        self.assertFalse(facts["runtime"]["may_edit"])
        self.assertTrue(facts["runtime"]["can_end"])
