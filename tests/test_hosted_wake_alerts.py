from __future__ import annotations

"""A temporary Core, a synthetic clock and Signal intents only. No sender process."""

import json
from types import SimpleNamespace
from unittest import mock

from aim_next import Store, hosted_wake_alerts as alerts, owner_signal
from aim_next.contract import Refusal
from aim_next.store import _connect
import test_health
from test_hosted_schedule import OTHER_THREAD, THREAD
from test_wake_contract import own_cases


@own_cases
class HostedWakeAlertCase(test_health.AttemptFixture):
    def setUp(self):
        super().setUp()
        sender = SimpleNamespace(revision="fixture", activated_ms=0, origin="https://board.example", ask_text=False)
        patch = mock.patch.object(owner_signal, "active_sender", return_value=sender)
        self.sender = patch.start()
        self.addCleanup(patch.stop)
        self.store.register_actor("tony-hands", "agent", "Fixture operator")
        record = self.command("workspace.create", dict(id="ops", title="Operations", team=["tony-hands"],
                                                        coordinator="tony-hands"))
        self.assertEqual(record["status"], "committed", record)
        self.store.provision_route_pin(self.hosting, "agent-a", self.destination(), owner_id="owner")
        self.start = self.now

    def destination(self, thread=THREAD, kind="codex-hosted-stdio"):
        return dict(kind=kind, protocol_version=1, codex_home=str(self.home), thread_id=thread)

    def everyone(self):
        return ["agent-a"]

    def refuse(self, reason="mcp_settings_not_applied"):
        claim = self.claim_now()
        self.settle(claim, "unavailable", reason)
        return claim

    def operator(self):
        return [body for body, in self.sql(
            "SELECT body FROM messages WHERE private_to='tony-hands' AND author_id='theseus' ORDER BY seq")]

    def intents(self):
        return [json.loads(raw) for raw, in self.sql(
            "SELECT value FROM metadata WHERE key GLOB 'owner_signal.notice.hosted-wake:*' ORDER BY key")]

    def visible(self, recipient):
        db, _ = _connect(self.path)
        try:
            return owner_signal._visible_notices(db, [n["id"] for n in self.intents()], lambda *_: False, 0, recipient)
        finally:
            db.close()

    def before_deadline(self):
        self.now = self.start + 900_000 - 1
        self.fresh_lease()
        self.assertEqual((self.operator(), self.intents()), ([], []))
        self.assertEqual(int(self.sql("SELECT value FROM metadata WHERE key='health_due'")[0][0]), self.now + 1)

    def tick(self, when):
        if when > self.now + 15_000:
            # Keep the runner handover alarm from creating unrelated work.
            self.now = when - 1
            self.fresh_lease()
        self.now = when
        return self.store.settle_health_due(when)["status"]

    def page(self):
        self.refuse()
        self.before_deadline()
        self.tick(self.now + 1)
        return self.now

    def signal(self, when, outcome=None):
        self.assertGreaterEqual(when, self.now)
        self.now = when
        self.fresh_lease()
        result = self.store.claim_owner_signal(self.hosting, self.runner, {"owner": "fixture"})
        if outcome is None:
            self.assertEqual(result["status"], "idle", result)
            return
        self.assertEqual(result["status"], "claimed", result)
        batch = result["batch"]
        self.assertTrue(batch.get("allow_start", True), batch)
        self.assertEqual(batch["recipient"], "owner")
        if outcome != "hold":
            receipt = self.store.finish_owner_signal(self.hosting, self.runner, batch["id"], batch["attempt"], outcome)
            self.assertEqual(receipt["status"], "recorded")
        return batch

    def test_deadline_survives_runner_and_store_restart_and_only_a_reached_turn_recovers(self):
        stale = self.refuse("start_failed")
        self.now += 60_000
        self.refuse()
        self.assertEqual(self.store.finish_wake(self.hosting, self.runner, stale["claim_token"], "accepted")["status"],
                         "stale")
        self.store = Store(self.path, "test-instance", expected_binding=self.binding)
        self.before_deadline()
        self.assertEqual(self.tick(self.now + 1), "settled")
        self.assertEqual(self.tick(self.now), "unchanged")
        notice, = self.intents()
        words, = self.operator()
        self.assertEqual((notice["recipient"], notice["wake_alert"]), ("owner", words))
        for phrase in ("agent-a", "15 minutes", "2 failed wakes", "1 on-record delivery waiting",
                       "Codex could not confirm the connectors"):
            self.assertIn(phrase, words)
        self.assertEqual(self.deliveries_of("agent-a could not be woken"), [("tony-hands", "pending")])
        self.assertEqual(self.visible("owner"), [notice])
        self.assertEqual(self.visible("tony-hands"), [])
        self.assertEqual(owner_signal.format_batch([notice], "https://board.example", ask_text=False),
                         ([notice["id"]], words + "\nhttps://board.example/?health="))
        self.refuse("resume_failed")
        self.now += 60_000
        self.hand(self.claim_now())
        self.assertEqual((self.operator(), self.intents()), ([words], [notice]))
        self.end("completed")
        self.fresh_lease()
        recovered = "agent-a received a wake again."
        self.assertEqual(self.operator(), [words, recovered])
        self.assertEqual([n["wake_alert"] for n in self.intents()], [words, words + "\n" + recovered])
        self.assertEqual(self.sql("SELECT key FROM metadata WHERE key GLOB 'hosted_wake_alert.v1:*'"), [])

    def test_definite_refusal_coalesces_with_recovery_before_the_old_retry(self):
        zero = self.page() + 60_000
        alert, = self.operator()
        first = self.signal(zero, "not_sent")
        second = self.signal(zero + 60_000, "not_sent")
        self.assertEqual((first["id"], second["attempt"]), (second["id"], 2))
        self.now = zero + 61_000
        self.hand(self.claim_now())
        self.end("completed")
        recovery = "agent-a received a wake again."
        self.assertEqual(self.operator(), [alert, recovery])
        self.store = Store(self.path, "test-instance", expected_binding=self.binding)
        batch = self.signal(zero + 121_000, "sent")
        self.assertEqual(batch["body"], alert + "\n" + recovery + "\nhttps://board.example/?health=")
        self.signal(zero + 180_000)
        self.signal(self.now)

    def test_retry_of_old_recovery_cannot_clear_the_next_outage(self):
        first = self.signal(self.page() + 60_000, "sent")
        self.hand(self.claim_now())
        self.end("completed")
        zero = self.now + 60_000
        recovery = "agent-a received a wake again."
        for seconds in (0, 60, 180, 420, 900):
            if seconds == 180:
                self.now = zero + 61_000
                self.refuse("resume_failed")
            batch = self.signal(zero + seconds * 1000, "not_sent")
            self.assertEqual(batch["body"], recovery + "\nhttps://board.example/?health=")
        self.tick(zero + 961_000)
        before, closed, after = self.operator()
        self.assertEqual(closed, recovery)
        self.assertNotEqual(before, after)
        self.assertTrue(first["body"].startswith(before))
        latest = self.signal(zero + 1_021_000, "sent")
        self.assertEqual(latest["body"], after + "\nhttps://board.example/?health=")
        self.signal(zero + 1_860_000)
        self.signal(self.now)

    def test_blocked_operator_recovery_is_superseded_before_its_next_retry(self):
        zero = self.page()
        old, = self.operator()
        self.hand(self.claim_now())
        with mock.patch.object(alerts, "_tell", return_value=False) as blocked:
            self.end("completed")
            self.tick(zero + 60_000)
            self.now = zero + 61_000
            self.refuse("resume_failed")
            for seconds in range(120, 961, 60):
                self.tick(zero + seconds * 1000)
            self.assertEqual(blocked.call_count, 17)
        self.assertEqual(self.operator(), [old])
        self.tick(zero + 961_000)
        before, after = self.operator()
        self.assertEqual(before, old)
        self.assertNotEqual(after, old)
        self.assertIn("could not be woken", after)
        self.tick(zero + 1_020_000)
        self.assertEqual(self.operator(), [old, after])

    def test_inflight_alert_cannot_restart_or_replay_its_uncertain_receipt(self):
        first = self.signal(self.page() + 60_000, "hold")
        self.hand(self.claim_now())
        self.end("completed")
        resumed = self.store.claim_owner_signal(self.hosting, self.runner, {"owner": "fixture"})["batch"]
        self.assertEqual(resumed, dict(first, allow_start=False))
        db, _ = _connect(self.path)
        try:
            self.assertIsNone(owner_signal.startable_body(db, first["id"], first["attempt"],
                                                          self.sender.return_value, lambda *_: False, 0,
                                                          recipient="owner"))
        finally:
            db.close()
        receipt = self.store.finish_owner_signal(self.hosting, self.runner, first["id"], first["attempt"], "unknown")
        self.assertEqual(receipt["status"], "recorded")
        batch = self.signal(self.now + 60_000, "sent")
        self.assertEqual(batch["body"], "agent-a received a wake again.\nhttps://board.example/?health=")
        self.signal(self.now + 3_600_000)
        self.assertEqual(self.sql("SELECT json_extract(value,'$.state') FROM metadata WHERE key=?",
                                  (owner_signal.ACTIVE + first["id"],)), [("unknown",)])

    def test_mixed_retry_retains_the_other_seats_alert(self):
        self.store.provision_route_pin(self.hosting, "agent-b", self.destination(OTHER_THREAD), owner_id="owner")
        self.command("message.post", dict(body="Work for B", addressees=["agent-b"]), target={"topic_id": "t1"})
        other, = self.store.claim_wakes(self.hosting, self.runner, ["agent-b"])["claims"]
        self.settle(other, "error", "start_failed")
        zero = self.page() + 60_000
        first = self.signal(zero, "not_sent")
        self.assertEqual(len(first["notice_ids"]), 2)
        self.now += 1000
        self.hand(self.claim_now())
        self.end("completed")
        unrelated = self.signal(zero + 60_000, "sent")
        self.assertEqual(unrelated["id"], first["id"])
        self.assertIn("agent-b could not be woken", unrelated["body"])
        self.assertNotIn("agent-a", unrelated["body"])
        recovered = self.signal(zero + 61_000, "sent")
        self.assertIn("agent-a received a wake again.", recovered["body"])
        self.assertNotIn("agent-b", recovered["body"])

    def test_private_only_work_counts_for_eligibility_without_exposing_private_counts_or_unknown_codes(self):
        self.ack(self.pending()["items"][0]["id"])
        for i in range(3):
            result = self.command("message.post", dict(body=f"Hidden message {i}", whisper=True, addressees=["agent-a"]),
                                  target={"topic_id": "t1"})
            self.assertEqual(result["status"], "committed", result)
        self.refuse("arbitrary_private_code")
        self.before_deadline()
        self.tick(self.now + 1)
        words, = self.operator()
        self.assertEqual(words, "agent-a could not be woken for at least 15 minutes. 1 failed wake, "
                         "0 on-record deliveries waiting. The runner could not deliver the wake.")
        self.assertEqual(self.intents()[0]["wake_alert"], words)
        self.assertEqual(self.schedule()["pending_count"], 3)

    def test_empty_before_deadline_resets_age_but_drain_after_page_never_claims_recovery(self):
        self.refuse()
        self.now += 60_000
        self.fresh_lease()
        self.ack(self.pending()["items"][0]["id"])
        self.tick(self.start + 900_000)
        self.assertEqual((self.operator(), self.intents()), ([], []))
        self.fresh_lease()
        self.command("message.post", {"body": "New work"}, target={"topic_id": "t1"})
        self.start = self.now
        self.refuse()
        self.before_deadline()
        self.tick(self.now + 1)
        self.ack(self.pending()["items"][0]["id"])
        self.command("message.post", {"body": "More work"}, target={"topic_id": "t1"})
        self.refuse()
        self.tick(self.now + 900_000)
        self.assertEqual((len(self.operator()), len(self.intents())), (1, 1))
        self.hand(self.claim_now())
        self.ack(self.pending()["items"][0]["id"])
        self.assertEqual(len(self.operator()), 2)
        self.end("completed")
        self.assertEqual((len(self.operator()), len(self.intents())), (2, 2))

    def test_failed_operator_publication_rolls_back_just_that_channel_and_retries_once(self):
        self.refuse()
        self.before_deadline()
        publish = self.store._publish

        def refused_after_insert(*args, **kwargs):
            result = publish(*args, **kwargs)
            if kwargs.get("private_agent_notice"):
                raise Refusal("FORBIDDEN", "Synthetic private notice refusal")
            return result

        with mock.patch.object(self.store, "_publish", side_effect=refused_after_insert):
            self.tick(self.now + 1)
        notice, = self.intents()
        self.assertEqual(self.operator(), [])
        self.tick(self.now + alerts.RETRY_MS)
        self.assertEqual(self.operator(), [notice["wake_alert"]])
        self.assertEqual(self.intents(), [notice])
        self.fresh_lease()
        batch = self.store.claim_owner_signal(self.hosting, self.runner, {"owner": "fixture"})["batch"]
        self.assertEqual(batch["notice_ids"], [notice["id"]])
        recorded = self.store.finish_owner_signal(self.hosting, self.runner, batch["id"], batch["attempt"], "unknown")
        self.assertEqual(recorded["status"], "recorded")
        self.now += 60_000
        self.refuse()
        self.assertIsNone(self.store.claim_owner_signal(self.hosting, self.runner, {"owner": "fixture"})["batch"])
        self.assertEqual(len(self.operator()), 1)

    def test_missing_sender_does_not_duplicate_operator_or_retarget_the_owner(self):
        self.store.register_actor("tony", "human", "Instance owner")
        self.refuse()
        self.before_deadline()
        with mock.patch.object(owner_signal, "active_sender", return_value=None):
            self.tick(self.now + 1)
        self.assertEqual((len(self.operator()), self.intents()), (1, []))
        self.tick(self.now + alerts.RETRY_MS)
        self.assertEqual([n["recipient"] for n in self.intents()], ["owner"])
        self.assertEqual(self.visible("tony"), [])
        self.assertEqual(len(self.operator()), 1)
        self.sql("UPDATE metadata SET value=json_set(value,'$.owner_id','tony') WHERE key='hosted_control.v1:agent-a'")
        self.assertEqual(self.visible("owner"), [])
        self.assertEqual(self.visible("tony"), [])
        self.hand(self.claim_now())
        self.end("completed")
        self.assertEqual((len(self.operator()), len(self.intents())), (2, 1))

    def test_actual_recovery_rearms_a_fresh_incident_even_if_operator_recovery_needs_retry(self):
        self.refuse()
        self.before_deadline()
        self.tick(self.now + 1)
        self.hand(self.claim_now())
        with mock.patch.object(alerts, "_tell", return_value=False):
            self.end("completed")
        self.assertEqual((len(self.operator()), len(self.intents())), (1, 2))
        self.now += 60_000
        self.start = self.now
        self.refuse()
        self.assertEqual((len(self.operator()), len(self.intents())), (2, 2))
        self.tick(self.start + 900_000)
        self.assertEqual((len(self.operator()), len(self.intents())), (3, 3))
        self.assertEqual(len({n["id"] for n in self.intents()}), 3)

    def test_busy_and_traffic_to_a_running_turn_are_not_refusals(self):
        self.settle(self.claim_now(), "busy", "not_steerable")
        self.now += 60_000
        self.hand(self.claim_now(), turn_id="busy")
        self.traffic_during("busy", [("unavailable", "child_exited", "busy")])
        self.end("failed", turn_id="busy")
        self.tick(self.now + 900_000)
        self.assertEqual((self.operator(), self.intents()), ([], []))

    def test_stop_before_threshold_cancels_and_early_success_has_no_recovery(self):
        self.refuse()
        stop = self.command("agent.execution", {"desired": "stopped"}, {"actor_id": "agent-a"},
                            {"execution_revision": 1})
        self.assertEqual(stop["status"], "committed", stop)
        self.tick(self.start + 900_000)
        resume = self.command("agent.execution", {"desired": "running"}, {"actor_id": "agent-a"},
                              {"execution_revision": 2})
        self.assertEqual(resume["status"], "committed", resume)
        self.refuse()
        self.now += 60_000
        self.hand(self.claim_now())
        self.end("completed")
        self.tick(self.now + 900_000)
        self.assertEqual((self.operator(), self.intents()), ([], []))
        self.assertEqual(self.sql("SELECT key FROM metadata WHERE key GLOB 'hosted_wake_alert.v1:*'"), [])

    def test_a_queue_pin_and_a_claim_that_lost_its_work_never_start_an_incident(self):
        claim = self.claim_now()
        self.ack(self.pending()["items"][0]["id"])
        self.settle(claim, "error", "start_failed")
        self.store.provision_route_pin(self.hosting, "agent-b", self.destination(OTHER_THREAD, "codex-queue-stdio"))
        self.command("message.post", dict(body="Only the queued agent", addressees=["agent-b"]),
                     target={"topic_id": "t1"})
        queued, = self.store.claim_wakes(self.hosting, self.runner, ["agent-b"])["claims"]
        self.settle(queued, "error", "broker_exit")
        self.assertEqual(self.sql("SELECT key FROM metadata WHERE key GLOB 'hosted_wake_alert.v1:*'"), [])

    def test_a_new_thread_does_not_restart_the_clock_and_the_bound_messaging_seat_goes_first(self):
        from aim_next import imessage_intake, route_pins

        self.store.provision_route_pin(self.hosting, "agent-b", self.destination(OTHER_THREAD), owner_id="owner")
        imessage_intake.configure(self.store, relay="fixture-relay", assistant="agent-b", topic="t1")
        result = self.command("message.post", dict(body="Both agents", addressees=["agent-a", "agent-b"]),
                              target={"topic_id": "t1"})
        self.assertEqual(result["status"], "committed", result)
        self.refuse()
        other, = self.store.claim_wakes(self.hosting, self.runner, ["agent-b"])["claims"]
        self.settle(other, "error", "start_failed")
        # Model a verified pin replacement in this disposable database only.
        key, _, _ = route_pins._request(self.store, "agent-a", self.destination())
        new_thread = "33333333-3333-4333-8333-333333333333"
        self.sql("UPDATE metadata SET value=json_set(value,'$.destination.thread_id',?) WHERE key=?", (new_thread, key))
        self.assertEqual(self.sql("SELECT json_extract(value,'$.destination.thread_id') FROM metadata WHERE key=?",
                                  (key,)), [(new_thread,)])
        self.before_deadline()
        self.tick(self.now + 1)
        self.assertEqual([n["agent"] for n in self.intents()], ["agent-b", "agent-a"])
        self.assertEqual([words.split()[0] for words in self.operator()], ["agent-b", "agent-a"])
