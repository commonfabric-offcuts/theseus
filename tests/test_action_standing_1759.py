from __future__ import annotations

"""All runs, approvals and destinations here belong to disposable fixture stores."""

import json
from unittest.mock import patch

from aim_next import delegation
from aim_next.action_standing import publish_routes
from test_action_schedules_1637 import ScheduleCase, DAILY, HOUR, NOW, CHECK, SEND

A = {"channel": "imessage", "to": "a" * 64}
B = dict(A, to="b" * 64)
ROUTES = [dict(A, label="Sailing crew"), dict(B, label="Marina")]
GRANT = dict(DAILY, confirm_first=False, scope=[A])


class Standing(ScheduleCase):
    def setUp(self):
        super().setUp()
        publish_routes(self.store, "agent-b", "owner", ROUTES)

    def grant(self, value=GRANT):
        return self.committed(self.config(value, "send"))["schedule"]

    def launch(self):
        self.grant()
        self.tick(NOW + HOUR)
        return self.action(NOW + HOUR, 1)["open"]["run_message_id"]

    def allows(self, run, dest=A, actor="agent-b", now=NOW + HOUR):
        with self.clock(now):
            answer = self.store.view(actor, "action_run_authority", {"run_id": run, "destination": dest})
            self.assertNotIn("error", answer)
            return answer["authorized"]

    def test_registered_sender_requires_an_exact_nonempty_set_and_direct_setter(self):
        self.assertTrue(self.grant(DAILY)["confirm_first"])
        for scope in ([], [None], [dict(A, extra=True)], [dict(A, to="unknown")], [A, A], {}, None):
            with self.subTest(scope=scope):
                self.rejected(self.config(dict(GRANT, scope=scope), "send"), "INVALID_ARGUMENT")
        self.rejected(self.config(GRANT, "send", "agent-b"), "FORBIDDEN")
        self.participation("other-reader", True)
        for change in (GRANT, {"paused": True}, None):
            self.rejected(self.config(change, "send", "other-reader"), "FORBIDDEN")
        with patch.object(delegation, "ENABLED", True):
            self.committed(self.command("workspace.delegation_set", {"writer_id": "agent-a", "present": True},
                                        {"workspace_id": "w1"}))
            req = self.envelope("action.schedule", self.target, dict(action_id="send", schedule=GRANT),
                                {"cover_revision": 1})
            self.rejected(self.store.command("agent-a", dict(req, for_actor="owner", for_workspace="w1")),
                          "DELEGATION_SCOPE")
        self.assertTrue(self.state("send")["confirm_first"])

    def test_unscoped_untick_never_confers_send_authority(self):
        self.grant(dict(DAILY, confirm_first=False))
        self.tick(NOW + HOUR)
        active = self.action(NOW + HOUR, 1)["open"]
        self.assertEqual(active["credit"], "scheduled")
        self.assertFalse(self.allows(active["run_message_id"]))

    def test_optional_routes_are_specific_to_one_person_and_can_be_disabled(self):
        self.participation("other-reader", True)
        other = self.store.view("other-reader", "dossier_cover", self.target)["cover"]["actions"][1]
        self.assertNotIn("send_destinations", other)
        plain = dict(DAILY, confirm_first=False)
        self.committed(self.config(plain, "send", "other-reader"))
        self.committed(self.config(None, "send", "other-reader"))
        self.grant()
        publish_routes(self.store, "agent-b", "owner", [])
        self.assertNotIn("send_destinations", self.action(index=1))
        publish_routes(self.store, "agent-b", "owner", ROUTES)
        self.assertTrue(self.action(index=1)["schedule"]["confirm_first"])
        self.assertNotIn("standing", self.grant(plain))

    def test_route_changes_only_invalidate_the_affected_grants(self):
        run = self.launch()
        publish_routes(self.store, "agent-b", "owner", ROUTES[:1])
        self.assertTrue(self.allows(run))
        publish_routes(self.store, "agent-b", "owner", ROUTES[1:])
        self.assertFalse(self.allows(run))
        publish_routes(self.store, "agent-b", "owner", ROUTES)
        self.assertFalse(self.allows(run))

    def test_deleted_schedule_rejects_stale_grant_even_after_recreation(self):
        grant = self.grant()
        self.committed(self.config(None, "send"))
        fresh = self.action(index=1)
        self.assertNotIn("schedule", fresh)
        self.assertNotEqual(fresh["approval_revision"], grant["approval_revision"])
        self.rejected(self.config(GRANT, "send"), "INVALID_ARGUMENT")
        self.grant(DAILY)
        self.rejected(self.config(GRANT, "send"), "INVALID_ARGUMENT")
        self.grant(dict(GRANT, approval_revision=fresh["approval_revision"]))
        self.assertIn("standing", self.state("send"))

    def test_expired_claim_does_not_consume_the_route(self):
        from aim_next.action_standing import claim
        run = self.launch()
        with self.clock(NOW + HOUR):
            self.assertFalse(claim(self.store, "agent-b", "owner", run, A, registered=ROUTES, expires=1))
            self.assertTrue(self.allows(run))

    def test_revoke_during_run_then_regrant_does_not_restore_old_run(self):
        run = self.launch()
        self.assertTrue(self.allows(run))
        self.assertFalse(self.allows(run, B))
        self.assertFalse(self.allows(run, actor="agent-a"))
        self.assertFalse(self.allows(run, now=NOW + 2 * HOUR))
        with patch.object(self.store, "_may_say", return_value=False):
            self.assertFalse(self.allows(run))
        self.rejected(self.config({"confirm_first": True}, "send", "agent-b", 2), "FORBIDDEN")
        plan = self.committed(self.config({"confirm_first": True}, "send", revision=2))["schedule"]
        self.assertNotIn("standing", plan)
        self.assertEqual(self.state("send")["history"][0]["outcome"], "approval_revoked")
        self.assertFalse(self.allows(run))
        self.rejected(self.config(GRANT, "send", revision=2), "INVALID_ARGUMENT")
        self.committed(self.config(dict(GRANT, approval_revision=plan["approval_revision"]), "send", revision=2))
        self.assertFalse(self.allows(run))

    def test_projection_and_timing_edits(self):
        plan = self.grant()
        self.assertEqual(plan["standing"]["scope"], [A])
        self.assertEqual(self.action(index=1)["send_destinations"], ROUTES)
        other = self.store.view("agent-a", "dossier_cover", self.target)["cover"]["actions"][1]
        self.assertNotIn("send_destinations", other)
        self.assertEqual(other["schedule"]["standing"], dict(by="owner", at_ms=NOW))
        self.grant({"time": "07:15"})
        self.assertEqual(self.state("send")["standing"]["scope"], [A])
        self.tick(NOW + HOUR + 900000)
        active = self.action(NOW + HOUR + 900000, 1)["open"]
        self.assertEqual(active["credit"]["standing_id"], self.state("send")["standing"]["id"])

    def test_scope_change_revokes_before_granting_another_destination(self):
        plan = self.grant()
        self.grant(dict(GRANT, scope=[B], approval_revision=plan["approval_revision"]))
        self.assertCleared()

    def assertCleared(self):
        state = self.state("send")
        self.assertTrue(state["confirmation_reset"])
        self.assertNotIn("standing", state)
        self.assertEqual(state["history"][0]["outcome"], "approval_cleared")
        self.tick(NOW + HOUR)
        self.assertEqual(self.action(NOW + HOUR, 1)["waiting_on"], "owner")
        self.assertFalse(self.notices())

    def test_changed_definition_cannot_be_restored(self):
        self.grant()
        self.committed(self.cover(self.root, {"actions": [CHECK, dict(SEND, text="Send new words")]}, 1))
        self.committed(self.cover(self.root, {"actions": [CHECK, SEND]}, 2))
        self.assertCleared()

    def test_missing_destination_at_fire_restores_confirmation(self):
        self.grant()
        self.sql("DELETE FROM metadata WHERE key='action-sender:agent-b'")
        self.tick(NOW + HOUR)
        self.assertCleared()

    def test_consumption_is_atomic_per_run_destination_and_survives_timing_edits(self):
        from concurrent.futures import ThreadPoolExecutor
        from aim_next.action_standing import claim
        self.grant(dict(GRANT, scope=[B, A]))
        self.tick(NOW + HOUR)
        run = self.action(NOW + HOUR, 1)["open"]["run_message_id"]
        with self.clock(NOW + HOUR), ThreadPoolExecutor(max_workers=2) as pool:
            self.assertFalse(claim(self.store, "agent-b", "other-reader", run, A, registered=ROUTES))
            taken = list(pool.map(lambda _: claim(self.store, "agent-b", "owner", run, A, registered=ROUTES), range(2)))
            self.assertEqual(sorted(taken), [False, True])
            self.committed(self.config({"time": "09:30"}, "send", revision=2, now=NOW + HOUR))
            self.assertFalse(self.allows(run))
            self.assertTrue(self.allows(run, B))
            self.assertTrue(claim(self.store, "agent-b", "owner", run, B, registered=ROUTES))
            self.assertFalse(claim(self.store, "agent-b", "owner", run, A, registered=ROUTES))
            self.assertEqual(self.action(NOW + HOUR, 1)["last_destinations"], [A, B])

    def test_changed_warning_or_owner_or_deleted_action_makes_old_grant_unusable(self):
        revision = 1
        for action in (dict(SEND, risky="A new warning"), dict(SEND, owner="agent-a"), None):
            with self.subTest(action=action):
                grant = dict(GRANT, approval_revision=self.action(index=1).get("approval_revision"))
                self.committed(self.config(grant, "send", revision=revision))
                self.committed(self.cover(self.root, {"actions": [CHECK] + ([action] if action else [])}, revision))
                revision += 1
                self.assertNotIn("standing", self.state("send"))
                self.assertTrue(self.state("send")["confirm_first"])
                self.committed(self.cover(self.root, {"actions": [CHECK, SEND]}, revision))
                revision += 1
                self.committed(self.config(None, "send", revision=revision))

    def test_run_result_and_access_loss_fail_closed(self):
        run = self.launch()
        with self.clock(NOW + HOUR):
            reply = self.post("Sent", actor="agent-b", reply_to=run, exchange="Result")
            result = self.committed(self.command("action.result", dict(action_id="send", run_message_id=run,
                reply_message_id=reply, outcome="done"), self.target, actor="agent-b"))
        self.assertFalse(self.allows(run))
        self.assertEqual(result["credit"]["approved_by"], "owner")
        with patch.object(self.store, "_may_say", return_value=False):
            self.tick(NOW + 25 * HOUR)
        self.assertNotIn("standing", self.state("send"))
        self.assertTrue(self.state("send")["confirmation_reset"])

    def start_bridge(self, *, direct_only=False):
        from concurrent.futures import ThreadPoolExecutor
        from pathlib import Path
        import time
        from threading import Thread
        from unittest.mock import Mock
        from aim_next.profile import read_binding
        from tools import imessage_helper as helper, imessage_send_mcp as mcp
        from tools.imessage_authority import Authority

        spool = Path(self.temp.name).resolve()
        state = spool / "private"
        for folder in ("private", "authority", "receipts", "requests"):
            (spool / folder).mkdir(mode=0o700)
        phone, email = "+15550100101", "crew@example.test"
        for name, data in (("approved-recipients", phone + "\n" + email + "\n"),
                           ("approved-groups.json", json.dumps({"crew": [phone, email]})),
                           ("standing-destinations.json", json.dumps([{"label": "Boat", "recipient": phone},
                                                                    {"label": "Crew", "group": "crew"}]))):
            path = state / name
            path.write_text(data)
            path.chmod(0o600)
        runner = Mock()
        server = Authority(spool, read_binding(self.profiles["agent-b"]), "owner")
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        helper.drain(spool, state, runner=runner)
        routes = self.action(index=1)["send_destinations"]
        self.assertEqual([r["label"] for r in routes], ["Boat", "Crew"])
        self.assertNotIn(phone, json.dumps(routes))
        self.assertNotIn(email, json.dumps(routes))
        scope = [dict(channel=r["channel"], to=r["to"]) for r in routes]
        self.grant(dict(GRANT, scope=scope[:1] if direct_only else scope))
        choices = state / "standing-destinations.json"
        saved = choices.read_text()
        choices.write_text("[")
        with self.assertRaises(ValueError):
            helper.announce(spool, state)
        self.assertIn("standing", self.action(index=1)["schedule"])
        choices.write_text(saved)
        helper.announce(spool, state)
        self.tick(NOW + HOUR)
        run = self.action(NOW + HOUR, 1)["open"]["run_message_id"]

        def send(key, before=None, *, scheduled=True, **to):
            args = dict(id=key, text="Fixture", **to)
            if scheduled:
                args["run_id"] = self.run_id
            with ThreadPoolExecutor(max_workers=1) as pool:
                pending = pool.submit(mcp.send_imessage, args, spool=spool, timeout=4)
                deadline = time.monotonic() + 3
                while not any((spool / "requests").glob("*.json")) and not pending.done():
                    self.assertLess(time.monotonic(), deadline)
                    time.sleep(.01)
                if before:
                    before()
                helper.drain(spool, state, runner=runner)
                return pending.result()

        self.run_id, self.scope = run, scope
        self.send, self.runner = send, runner
        self.phone, self.email, self.choices = phone, email, choices

    def test_rejected_labels_block_claim_and_dispatch_until_repaired(self):
        from aim_next import action_standing
        self.start_bridge()
        saved = self.choices.read_text()
        with self.clock(NOW + HOUR):
            for key, label in (("empty", ""), ("duplicate", "  cReW ")):
                with self.subTest(key=key), patch.object(action_standing, "claim", wraps=action_standing.claim) as claim:
                    rows = json.loads(saved)
                    rows[0]["label"] = label
                    self.choices.write_text(json.dumps(rows))
                    target = dict(recipients=[self.phone]) if key == "empty" else dict(group="crew")
                    result = self.send(key, **target)
                    self.assertEqual((result, claim.call_count, len(self.runner.mock_calls)), ("refused", 0, 0))
                    for destination in self.scope:
                        self.assertTrue(self.allows(self.run_id, destination))
            self.assertEqual(self.send("manual", scheduled=False, recipients=[self.phone]), "sent")
            self.choices.write_text(saved)
            self.assertEqual(self.send("repaired", recipients=[self.phone]), "sent")
            self.assertEqual(self.runner.call_count, 2)

    def test_lost_registration_reply_requires_fresh_acceptance(self):
        from tools import imessage_helper as helper
        self.start_bridge(direct_only=True)
        saved = self.choices.read_text()
        rows = json.loads(saved)
        rows[1]["label"] = "New crew"
        self.choices.write_text(json.dumps(rows))
        decide = helper._decision

        def lose_reply(spool, data):
            if "run_id" in data:
                return decide(spool, data)
            self.assertTrue(decide(spool, data))
            raise OSError("lost registration reply")

        with self.clock(NOW + HOUR):
            with patch.object(helper, "_decision", lose_reply):
                self.assertEqual(self.send("lost", recipients=[self.phone]), "refused")
            self.runner.assert_not_called()
            self.assertTrue(self.allows(self.run_id, self.scope[0]))
            self.choices.write_text(saved)
            self.assertEqual(self.send("restored", recipients=[self.phone]), "sent")
            self.assertEqual(self.action(index=1)["send_destinations"][1]["label"], "Crew")
            self.assertEqual(self.runner.call_count, 1)

    def test_staged_list_must_match_the_whole_registration(self):
        from aim_next import action_standing
        from tools import imessage_helper as helper
        self.start_bridge(direct_only=True)
        deliver = helper.deliver

        def change_after_registration(*args, **kwargs):
            changed = json.loads(self.choices.read_text())
            changed[1]["label"] = "New crew"
            self.choices.write_text(json.dumps(changed))
            return deliver(*args, **kwargs)

        with self.clock(NOW + HOUR), patch.object(helper, "deliver", change_after_registration), \
                patch.object(action_standing, "claim", wraps=action_standing.claim) as claim:
            self.assertEqual(self.send("changed", recipients=[self.phone]), "refused")
            claim.assert_not_called()
            self.runner.assert_not_called()
            self.assertTrue(self.allows(self.run_id, self.scope[0]))

    def test_registration_change_before_claim_preserves_the_allowance(self):
        from tools import imessage_helper as helper
        self.start_bridge(direct_only=True)
        registered = self.action(index=1)["send_destinations"]
        decide = helper._decision

        def change_before_claim(spool, data):
            if "run_id" in data:
                publish_routes(self.store, "agent-b", "owner", [registered[0], dict(registered[1], label="Other crew")])
            return decide(spool, data)

        with self.clock(NOW + HOUR), patch.object(helper, "_decision", change_before_claim):
            self.assertEqual(self.send("superseded", recipients=[self.phone]), "refused")
            self.runner.assert_not_called()
            self.assertTrue(self.allows(self.run_id, self.scope[0]))

    def test_imessage_bridge_checks_the_actual_destination_at_dispatch(self):
        self.start_bridge()
        send, runner, phone, email = self.send, self.runner, self.phone, self.email
        choices, run, scope = self.choices, self.run_id, self.scope
        state, saved = choices.parent, choices.read_text()
        spool = state.parent
        with self.clock(NOW + HOUR):
            self.assertEqual(send("wrong", recipients=[email]), "refused")
            self.assertEqual(send("many", recipients=[phone, email]), "refused")
            self.assertEqual(send("forged", recipients=[phone], standing_id="claimed"), "refused")
            choices.write_text("[")
            self.assertEqual(send("unreadable", recipients=[phone]), "refused")
            choices.write_text(saved)
            image = spool / "proof.png"
            image.write_bytes(bytes.fromhex("89504e470d0a1a0a") + b"fixture")
            self.assertEqual(send("image", recipients=[email], attachments=[str(image)]), "refused")
            self.assertEqual(list((state / "outbox").iterdir()), [])
            self.assertEqual(send("one", recipients=[phone]), "sent")
            self.assertEqual(send("duplicate", recipients=[phone]), "refused")
            self.assertEqual(runner.call_count, 1)
            self.assertEqual(send("crew", group="crew"), "sent")
            runner.send_group.assert_called_once_with([phone, email], "Fixture", [])
            self.assertEqual(send("crew-again", group="crew"), "refused")
            self.assertEqual(runner.send_group.call_count, 1)
            reply = self.post("Delivered", actor="agent-b", reply_to=run, exchange="Result")
            self.committed(self.command("action.result", dict(action_id="send", run_message_id=run,
                reply_message_id=reply, outcome="done"), self.target, actor="agent-b"))
        self.tick(NOW + 25 * HOUR)
        with self.clock(NOW + 25 * HOUR):
            self.run_id = run = self.action(NOW + 25 * HOUR, 1)["open"]["run_message_id"]
            self.assertTrue(self.allows(run, scope[1], now=NOW + 25 * HOUR))
            self.assertEqual(send("queued", group="crew", before=lambda:
                self.committed(self.config({"confirm_first": True}, "send", revision=4, now=NOW + 25 * HOUR))), "refused")
            self.assertEqual(runner.send_group.call_count, 1)
