from __future__ import annotations

from contextlib import closing

from aim_next.store import _connect
from reader_fixture import ReaderCase


class TeamInlineSetupCase(ReaderCase):
    def setup_view(self, reader="owner", agent="agent-a", **args):
        return self.store.view(reader, "workspace_team_agent_setup",
                               {"workspace_id": "w1", "actor_id": agent, **args})

    def ready_seat(self, name="Runtime fixture", workspace="w1", owner="owner"):
        target = {"workspace_id": workspace}
        version = self.store.view(owner, "workspace", target)["workspace"]["version"]
        seat = self.committed(self.command("workspace.hosted_seat_add", {"name": name, "role": "Read the work."},
                                           target, {"workspace_revision": version}, actor=owner))["seat"]
        self.sql("UPDATE hosted_seats SET state='ready',stage='ready',thread_id=? WHERE id=?",
                 ("thread-" + seat["agent_id"], seat["id"]))
        return seat

    def set_roles(self, agent, roles, version=0, owner="owner"):
        self.committed(self.command("agent_roles.set", {"roles": roles}, {"actor_id": agent},
                                    {"role_revision": version}, actor=owner))

    def set_member(self, workspace, actor, present, owner="owner"):
        target = {"workspace_id": workspace}
        version = self.store.view(owner, "workspace", target)["workspace"]["version"]
        return self.committed(self.command("workspace.member_set", {"actor_id": actor, "present": present},
                                           target, {"workspace_revision": version}, actor=owner))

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

    def test_own_operate_agent_can_edit_runtime_and_revocation_takes_effect(self):
        seat = self.ready_seat()
        operator = self.ready_seat("Runtime operator")["agent_id"]
        target = {"workspace_id": "w1", "seat_request_id": seat["id"]}
        expected = {"seat_revision": seat["version"]}
        change = {"model": "gpt-6.1-terra"}
        kind = "workspace.hosted_seat_runtime_set"
        self.rejected(self.command(kind, change, target, expected, actor=operator), "FORBIDDEN")
        self.assertFalse(self.setup_view(reader=operator, agent=seat["agent_id"])["runtime"]["may_edit"])

        self.set_roles(operator, ["operate"])
        self.assertNotEqual(self.store.view(operator, "workspace", {"workspace_id": "w1"})["workspace"]["coordinator_id"],
                            operator)
        runtime = self.setup_view(reader=operator, agent=seat["agent_id"])["runtime"]
        self.assertTrue(runtime["may_edit"])
        self.assertFalse(runtime["can_end"])
        roster = self.store.view(operator, "workspace_members", {"workspace_id": "w1"})
        member = next(row for row in roster["items"] if row["actor_id"] == seat["agent_id"])
        self.assertTrue(member["can_edit_setup"])

        changed = self.committed(self.command(kind, change, target, expected, actor=operator))["seat"]
        self.assertEqual(changed["model"], change["model"])
        self.assertEqual(changed.get("reasoning_effort"), seat.get("reasoning_effort"))
        self.assertEqual(changed["version"], seat["version"] + 1)
        self.rejected(self.command(kind, {"reasoning_effort": "high"}, target, expected, actor=operator),
                      "REVISION_CONFLICT")

        # A coordinator still needs to be the human owner for lifecycle actions.
        workspace_target = {"workspace_id": "w1"}
        version = self.store.view("owner", "workspace", workspace_target)["workspace"]["version"]
        self.committed(self.command("workspace.coordinator_set", {"actor_id": operator}, workspace_target,
                                    {"workspace_revision": version}))
        for verb in ("retry", "end"):
            self.rejected(self.command("workspace.hosted_seat_" + verb, {}, target, {"seat_revision": changed["version"]},
                                       actor=operator), "FORBIDDEN")
        version = self.store.view(operator, "workspace", workspace_target)["workspace"]["version"]
        self.rejected(self.command("workspace.hosted_seat_add", {"name": "Forbidden seat", "role": "Read"},
                                   workspace_target, {"workspace_revision": version}, actor=operator), "FORBIDDEN")

        self.set_roles(operator, [], version=1)
        self.assertFalse(self.setup_view(reader=operator, agent=seat["agent_id"])["runtime"]["may_edit"])
        self.rejected(self.command(kind, {"reasoning_effort": "high"}, target, {"seat_revision": changed["version"]},
                                   actor=operator), "FORBIDDEN")
        self.assertEqual(self.store.view(operator, "hosted_seat", target)["seat"], changed)

    def test_operate_runtime_checks_the_origin_team_and_recorded_owner(self):
        seat = self.ready_seat()
        owned = self.ready_seat("Own operator")["agent_id"]
        self.set_roles(owned, ["operate"])
        other = "other-reader"
        self.committed(self.command("workspace.create", {"id": "other-team", "title": "Other team"}, actor=other))
        foreign = self.ready_seat("Foreign operator", "other-team", other)["agent_id"]
        self.set_roles(foreign, ["operate"], owner=other)
        self.set_member("w1", foreign, True)

        target = {"workspace_id": "w1", "seat_request_id": seat["id"]}
        expected = {"seat_revision": seat["version"]}
        change = {"reasoning_effort": "high"}
        kind = "workspace.hosted_seat_runtime_set"
        self.assertFalse(self.setup_view(reader=foreign, agent=seat["agent_id"])["runtime"]["may_edit"])
        self.rejected(self.command(kind, change, target, expected, actor=foreign), "FORBIDDEN")

        self.committed(self.command("workspace.create", {"id": "second", "title": "Second team",
                                                        "team": [owned, seat["agent_id"]]}))
        self.set_member("w1", owned, False)
        self.assertIsNone(self.setup_view(reader=owned, agent=seat["agent_id"], workspace_id="second")["runtime"])
        self.rejected(self.command(kind, change, target, expected, actor=owned), "FORBIDDEN")

    def test_operate_runtime_still_requires_a_ready_active_target(self):
        seat = self.ready_seat()
        operator = self.ready_seat("Runtime operator")["agent_id"]
        self.set_roles(operator, ["operate"])
        target = {"workspace_id": "w1", "seat_request_id": seat["id"]}
        expected = {"seat_revision": seat["version"]}
        for state, end_state, enabled in (("pending", None, 1), ("ready", "ending", 1), ("ready", None, 0)):
            with self.subTest(state=state, end_state=end_state, enabled=enabled):
                self.sql("UPDATE hosted_seats SET state=?,end_state=? WHERE id=?", (state, end_state, seat["id"]))
                self.sql("UPDATE actors SET enabled=? WHERE id=?", (enabled, seat["agent_id"]))
                runtime = self.setup_view(reader=operator, agent=seat["agent_id"])["runtime"]
                self.assertFalse(runtime["may_edit"])
                self.rejected(self.command("workspace.hosted_seat_runtime_set", {"reasoning_effort": "high"},
                                           target, expected, actor=operator), "SEAT_UNAVAILABLE")

    def test_operate_agent_must_have_an_active_seat_when_hosted(self):
        seat = self.ready_seat()
        operator = self.ready_seat("Runtime operator")["agent_id"]
        self.set_roles(operator, ["operate"])
        target = {"workspace_id": "w1", "seat_request_id": seat["id"]}
        expected = {"seat_revision": seat["version"]}
        for state, end_state in (("pending", None), ("ready", "ending"), ("ready", "ended")):
            with self.subTest(state=state, end_state=end_state):
                self.sql("UPDATE hosted_seats SET state=?,end_state=? WHERE agent_id=?", (state, end_state, operator))
                runtime = self.setup_view(reader=operator, agent=seat["agent_id"])["runtime"]
                self.assertFalse(runtime["may_edit"])
                self.rejected(self.command("workspace.hosted_seat_runtime_set", {"reasoning_effort": "high"},
                                           target, expected, actor=operator), "FORBIDDEN")

    def test_owned_operate_agent_without_a_hosted_seat_can_edit_runtime(self):
        owner = "tony"
        self.store.register_actor(owner, "human", "Fixture role owner")
        self.committed(self.command("workspace.create", {"id": "operator-team", "title": "Operator team",
                                                        "team": ["agent-b"]}, actor=owner))
        seat = self.ready_seat("Runtime fixture", "operator-team", owner)
        self.set_roles("agent-b", ["operate"], owner=owner)
        self.assertEqual(self.sql("SELECT id FROM hosted_seats WHERE agent_id='agent-b'"), [])
        runtime = self.setup_view(reader="agent-b", agent=seat["agent_id"], workspace_id="operator-team")["runtime"]
        self.assertTrue(runtime["may_edit"])
        self.assertFalse(runtime["can_end"])
        target = {"workspace_id": "operator-team", "seat_request_id": seat["id"]}
        changed = self.committed(self.command("workspace.hosted_seat_runtime_set", {"reasoning_effort": "high"},
                                             target, {"seat_revision": seat["version"]}, actor="agent-b"))["seat"]
        self.assertEqual(changed["reasoning_effort"], "high")
