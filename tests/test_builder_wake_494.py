from __future__ import annotations

import datetime
import json
import subprocess
from types import SimpleNamespace
from unittest.mock import Mock, patch

from aim_next import hosted_notice
from aim_next.codex_host import Dispatch, Host, HostedThread
from aim_next.runner import RunnerError

import test_codex_host as native
from test_queue_wake import BUILDER, QueueWakeFixture


QUIET = 4 * 60 * 1000


class BuilderWakeCase(QueueWakeFixture):
    def setUp(self):
        super().setUp()
        clock = patch("aim_next.topic_state._now_ms", side_effect=lambda: self.now)
        clock.start()
        self.addCleanup(clock.stop)
        self.assign(BUILDER, ["build"])
        self.assign("auditor", ["audit"])
        self.assign("designer", ["preview"])
        opening = {"opening_id": "open-builder-work"}
        self.committed(self.command("opening.save", dict(self.workspace, topic_id="t-queue", title="Builder fixture",
                                   participants=[BUILDER, "auditor", "designer"], body="Begin the piece.", attachments=[]),
                                    opening, {"opening_revision": 0}, actor=BUILDER))
        self.committed(self.command("opening.publish", {}, opening, {"opening_revision": 1}, actor=BUILDER))
        self.move_item(self.next, section="now")
        pipeline = self.store.view("owner", "pipeline", self.workspace)["pipeline"]
        self.committed(self.command("pipeline.stages_set", {
            "stages": [{"stage_id": "build", "name": "Build"}, {"stage_id": "review", "name": "Review"},
                       {"stage_id": "wait", "name": "Wait"}],
        }, self.workspace, {"pipeline_revision": pipeline["version"]}))
        anchor = self.committed(self.command("message.post", {
            "body": "Assign the fixture's builder.", "intent": "tell", "addressees": [BUILDER],
        }, {"topic_id": "t-queue"}))
        self.piece = self.committed(self.command("pipeline.piece_start", {
            "numbers": [self.next], "topic_id": "t-queue", "stage_id": "build", "size": "small",
            "clock": {"lane": BUILDER, "work_class": "core", "forecasts": [],
                      "source": {"kind": "message", "id": anchor["message_id"], "revision": 1}},
        }, self.workspace))["piece_id"]
        claim, = self.claims()
        self.assertNotIn("builder_wake", claim)
        self.hand(claim, "original")
        self.clear_deliveries()

    def schedule(self):
        return self.store.runner_schedule([BUILDER], queue_hint=True)["next_due_ms"]

    def ask(self, actor):
        args = {"body": "Is the fixture ready?", "intent": "ask", "addressees": [actor]}
        if actor == "owner":
            args["ask_wait"] = {"root_id": None, "cover_revision": 0, "questions": [{
                "actor_id": actor, "text": args["body"], "options": ["Proceed", "Wait"], "default": "Wait",
                "reason": None,
            }]}
        self.committed(self.command("message.post", args, {"topic_id": "t-queue"}, actor=BUILDER))

    def test_idle_wakes_once_after_four_minutes_even_with_an_owner_ask(self):
        self.ask("owner")
        self.end("original")
        before = self.now
        self.assertEqual(self.schedule(), before + QUIET)
        self.assertEqual(self.claims(QUIET - 1), [])
        claim, = self.claims(1)
        self.assertEqual(claim["builder_wake"], {
            "kind": "idle", "item": self.next, "topic": "t-queue", "release": None, "with_deliveries": False,
        })
        self.assertEqual(self.claims(), [])
        self.hand(claim, "wake")
        self.assertEqual(self.claims(), [])
        self.end("wake")
        self.assertIsNone(self.schedule())
        self.assertEqual(self.claims(2 * QUIET), [])

        self.committed(self.command("message.post", {
            "body": "Here is the information you asked for.", "intent": "tell", "addressees": [BUILDER],
        }, {"topic_id": "t-queue"}))
        inbox, = self.claims()
        self.assertNotIn("builder_wake", inbox)
        self.hand(inbox, "new-input")
        self.clear_deliveries()
        self.end("new-input")
        follow, = self.claims(QUIET)
        self.assertEqual(follow["builder_wake"]["kind"], "idle")

    def test_a_clock_binding_outside_build_does_not_supply_idle_work(self):
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "wait", "left_outcome": "passed"},
                                    {"piece_id": self.piece}))
        self.end("original")
        self.assertIsNone(self.schedule())
        self.assertEqual(self.claims(QUIET), [])

    def test_a_recorded_hold_survives_the_runner_and_is_not_guessed_from_prose(self):
        self.committed(self.command("message.post", {"body": "Pretend this message is a hold."},
                                    {"topic_id": "t-queue"}, actor=BUILDER))
        self.end("original")
        self.assertEqual(self.schedule(), self.now + QUIET)
        self.state("waiting", note="Waiting for the timed test slot.")
        self.assertIsNone(self.schedule())
        self.assertEqual(self.claims(QUIET), [])
        self.assertIsNone(self.schedule())
        self.state("active")
        claim, = self.claims()
        self.assertEqual(claim["builder_wake"]["kind"], "idle")

    def state(self, state, *, actor=BUILDER, **fields):
        target = {"topic_id": "t-queue"}
        topic = self.store.view(actor, "topic", target)["topic"]
        self.committed(self.command("topic.update", dict(fields, state=state), target,
                                    {"topic_revision": topic["version"]}, actor=actor))

    def return_to_build(self):
        target = {"piece_id": self.piece}
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "review", "left_outcome": "passed"},
                                    target))
        self.now += 1
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "build", "left_outcome": "sent back"},
                                    target))

    def test_a_manual_wait_from_the_previous_build_does_not_hold_a_revived_piece(self):
        self.state("waiting", note="Waiting for the queued render fix before remeasuring.")
        self.return_to_build()
        self.end("original")

        self.assertEqual(self.schedule(), self.now + QUIET)
        self.assertEqual(self.claims(QUIET - 1), [])
        claim, = self.claims(1)
        self.assertEqual(claim["builder_wake"], {
            "kind": "idle", "item": self.next, "topic": "t-queue", "release": None, "with_deliveries": False,
        })
        topic = self.store.view(BUILDER, "topic", {"topic_id": "t-queue"})["topic"]
        self.assertEqual(topic["state"], "waiting")

    def test_a_manual_wait_during_the_revived_build_still_holds(self):
        self.return_to_build()
        self.now += 1
        self.state("waiting", note="Waiting for a new test slot.")
        self.end("original")
        self.assertIsNone(self.schedule())
        self.assertEqual(self.claims(QUIET), [])

    def test_a_manual_wait_naming_a_reviewer_from_the_previous_build_expires(self):
        self.state("waiting", waiting_on=["auditor"])
        self.return_to_build()
        self.end("original")

        self.assertEqual(self.schedule(), self.now + QUIET)
        self.assertEqual(self.claims(QUIET - 1), [])
        claim, = self.claims(1)
        self.assertEqual(claim["builder_wake"]["kind"], "idle")

    def test_a_current_manual_wait_naming_a_reviewer_still_holds(self):
        self.return_to_build()
        self.now += 1
        self.state("waiting", actor="owner", waiting_on=["auditor"])
        self.end("original")
        self.assertIsNone(self.schedule())
        self.assertEqual(self.claims(QUIET), [])

    def test_a_message_linked_review_wait_from_the_previous_build_still_holds(self):
        self.state("waiting", waiting_on=["auditor"])
        self.ask("auditor")
        self.return_to_build()
        self.end("original")
        self.assertIsNone(self.schedule())
        self.assertEqual(self.claims(QUIET), [])

    def test_auditor_ask_prevents_a_wake_in_the_bound_piece(self):
        self.ask("auditor")
        self.end("original")
        self.assertIsNone(self.schedule())
        self.assertEqual(self.claims(QUIET), [])

    def test_designer_wait_invalidates_a_claim_before_its_start(self):
        self.end("original")
        claim, = self.claims(QUIET)
        self.state("waiting", waiting_on=["designer"])
        result = self.store.begin_hosted_observation(self.guard, self.token, BUILDER,
                                                     self.destination, claim["claim_token"], False)
        self.assertEqual(result["status"], "stale")

    def end_after_reattach(self, observed):
        ended = self.store.end_hosted_turn(self.guard, self.token, self.destination["thread_id"],
                                           "original", "lost", observed=observed)
        self.assertEqual(ended["status"], "ended", ended)

    def test_a_child_exit_after_a_successful_reattach_does_not_become_a_restart(self):
        self.now += 31000
        self.start_runner()
        self.end_after_reattach(observed=True)
        self.assertIsNone(self.schedule())
        self.assertEqual(self.claims(QUIET), [])

    def test_pending_unanswered_deliveries_do_not_park_the_builder_lane(self):
        self.committed(self.command("message.post", {
            "body": "An older pending delivery.", "intent": "tell", "addressees": [BUILDER],
        }, {"topic_id": "t-queue"}))
        self.end("original")
        self.sql("UPDATE recipient_schedule SET unanswered_wakes=3,named_seq=last_seq WHERE recipient_id=?", (BUILDER,))
        self.assertIsNone(self.store.runner_schedule([BUILDER])["next_due_ms"])
        self.assertEqual(self.schedule(), self.now + QUIET)
        claim, = self.claims(QUIET)
        self.assertTrue(claim["builder_wake"]["with_deliveries"])

    def test_disabled_pipeline_supplies_no_idle_work(self):
        self.end("original")
        pipeline = self.store.view("owner", "pipeline", self.workspace)["pipeline"]
        self.committed(self.command("pipeline.configure", {"enabled": False}, self.workspace,
                                    {"pipeline_revision": pipeline["version"]}))
        self.assertIsNone(self.schedule())

    def test_an_ask_to_auditor_in_another_topic_defers_the_builder(self):
        opening = {"opening_id": "review-opening"}
        self.committed(self.command("opening.save", dict(self.workspace, topic_id="review-topic", title="Review",
                                    participants=[BUILDER, "auditor"], body="Please inspect the fixture.", attachments=[]),
                                    opening, {"opening_revision": 0}))
        self.committed(self.command("opening.publish", {}, opening, {"opening_revision": 1}))
        self.clear_deliveries()
        self.committed(self.command("message.post", {
            "body": "Can you check this?", "intent": "ask", "addressees": ["auditor"],
        }, {"topic_id": "review-topic"}, actor=BUILDER))
        self.end("original")
        self.assertIsNone(self.schedule())

    def test_an_open_turn_reconciled_after_restart_is_due_immediately(self):
        self.now += 31000
        self.start_runner()
        self.assertEqual(self.claims(), [])
        self.end_after_reattach(observed=False)
        deployed = datetime.datetime.fromtimestamp(self.now / 1000, datetime.timezone.utc).isoformat()
        self.store.record_release({"release": 411, "commit": "a" * 40, "deployed_at": deployed,
                                   "items": [999], "source": "backfill"})
        claim, = self.claims()
        self.assertEqual((claim["builder_wake"]["kind"], claim["builder_wake"]["release"]), ("restart", 411))
        self.hand(claim, "resumed")
        self.end("resumed")
        self.assertEqual(self.claims(31000), [])
        self.assertEqual(self.schedule(), self.now - 31000 + QUIET)

    def test_release_wait_preserves_other_deliveries_and_admits_a_fallback_claim(self):
        self.now += 31000
        self.start_runner()
        self.end_after_reattach(observed=False)
        published = self.store.publish_queue_hosted_routes(self.guard, self.token, self.hosted_routes, "b" * 40)
        self.assertEqual(published["status"], "ok")
        self.committed(self.command("message.post", {
            "body": "Work for both seats.", "intent": "tell", "addressees": [BUILDER, "auditor"],
        }, {"topic_id": "t-queue"}))
        other, = self.claims(routed=[BUILDER, "auditor"])
        self.assertEqual(other["recipient_id"], "auditor")
        self.assertEqual(self.schedule(), self.now + 30000)
        self.assertEqual(self.claims(29999), [])
        claim, = self.claims(1)
        self.assertIsNone(claim["builder_wake"]["release"])
        self.assertTrue(claim["builder_wake"]["with_deliveries"])

        deployed = datetime.datetime.fromtimestamp(self.now / 1000, datetime.timezone.utc).isoformat()
        self.store.record_release({"release": 412, "commit": "b" * 40, "deployed_at": deployed,
                                   "items": [], "source": "deploy"})
        observed = self.store.begin_hosted_observation(self.guard, self.token, BUILDER,
                                                       self.destination, claim["claim_token"], False)
        self.assertEqual(observed["status"], "observed")
        self.hand(claim, "once")
        self.assertEqual(self.claims(), [])

    def test_restart_continuation_is_combined_with_pending_deliveries(self):
        self.committed(self.command("message.post", {
            "body": "New work for the interrupted builder.", "intent": "tell", "addressees": [BUILDER],
        }, {"topic_id": "t-queue"}))
        self.now += 31000
        self.start_runner()
        self.end_after_reattach(observed=False)
        claim, = self.claims()
        self.assertEqual(claim["builder_wake"]["kind"], "restart")
        self.assertTrue(claim["builder_wake"]["with_deliveries"])
        observed = self.store.begin_hosted_observation(self.guard, self.token, BUILDER,
                                                       self.destination, claim["claim_token"], False)
        self.assertEqual(observed["status"], "observed")
        self.hand(claim, "resume-with-deliveries")
        self.assertEqual(self.claims(), [])

    def restart_after_shutdown(self):
        first = self.store.end_hosted_turn(self.guard, self.token, self.destination["thread_id"],
                                           "original", "interrupted", "runner_shutdown")
        self.assertEqual(first["status"], "ended", first)
        self.assertEqual(self.claims(), [])
        self.now += 31000
        self.start_runner()

    def test_shutdown_continuation_is_eligible_while_a_piece_waits_for_review(self):
        self.ask("auditor")
        self.restart_after_shutdown()
        claims = self.claims()
        self.assertEqual(len(claims), 1, claims)
        claim, = claims
        self.assertEqual(claim["builder_wake"]["kind"], "restart")
        self.hand(claim, "continuation")
        self.end("continuation")
        self.now += 31000
        self.start_runner()
        self.assertEqual(self.claims(), [])
        self.assertIsNone(self.schedule())

    def test_restart_without_deliveries_is_claimed_ahead_of_another_seats_inbox(self):
        self.restart_after_shutdown()
        self.committed(self.command("message.post", {
            "body": "An inbox delivery for the other seat.", "intent": "tell", "addressees": ["auditor"],
        }, {"topic_id": "t-queue"}))
        self.clear_deliveries()
        actors = [BUILDER, "auditor"]
        restart, = self.claims(routed=actors)
        self.assertEqual(restart["recipient_id"], BUILDER)
        self.assertEqual(restart["builder_wake"]["kind"], "restart")
        self.assertFalse(restart["builder_wake"]["with_deliveries"])
        self.hand(restart, "continuation")
        ordinary, = self.claims(routed=actors)
        self.assertEqual(ordinary["recipient_id"], "auditor")
        self.assertNotIn("builder_wake", ordinary)

    def test_restart_skip_reports_a_stopped_seat_and_an_unrouted_seat(self):
        provisioned = self.store.provision_route_pin(self.guard, BUILDER, self.destination, owner_id="owner")
        self.assertEqual(provisioned["status"], "existing", provisioned)
        self.committed(self.command("agent.execution", {"desired": "stopped"}, {"actor_id": BUILDER},
                                    {"execution_revision": 1}, actor="owner"))
        self.restart_after_shutdown()
        routed = self.store.runner_schedule([BUILDER], queue_hint=True)
        unrouted = self.store.runner_schedule([], queue_hint=True)
        for schedule, reason in ((routed, "operator_stopped"), (unrouted, "no_hosted_route")):
            self.assertIsNone(schedule["next_due_ms"])
            skip, = schedule["restart_skips"]
            self.assertEqual((skip["lane"], skip["reason"]), (BUILDER, reason))
        self.assertEqual(self.claims(), [])
        self.committed(self.command("agent.execution", {"desired": "running"}, {"actor_id": BUILDER},
                                    {"execution_revision": 2}, actor="owner"))
        claim, = self.claims()
        self.assertEqual(claim["builder_wake"]["kind"], "restart")

    def test_2185_restart_arriving_during_an_older_claim_settles_without_pausing_the_runner(self):
        from aim_next.effects_runner import EffectsLoop, LoopFault
        self.committed(self.command("message.post", {
            "body": "Waiting for the earlier wake.", "intent": "tell", "addressees": [BUILDER],
        }, {"topic_id": "t-queue"}))
        self.now += 31000
        self.start_runner()
        earlier, = self.claims()
        self.assertNotIn("builder_wake", earlier)
        events = []
        loop = EffectsLoop(SimpleNamespace(instance_id="test-instance"), self.store, self.guard,
                           SimpleNamespace(stopped=False), {}, selected_executable=None, emit=events.append)
        loop.token, loop.outstanding = self.token, earlier
        self.end_after_reattach(observed=False)
        # A restart without Core's supersession receipt is still refused.
        with self.assertRaises(LoopFault) as caught:
            loop._hosted_settled("unavailable", None, "builder_restart_pending")
        self.assertEqual(caught.exception.reason, "core_call_refused")
        self.assertEqual(caught.exception.core, {"core_call": "finish_wake", "core_code": "INVALID_ARGUMENT"})
        self.assertIs(loop.outstanding, earlier)
        observed = loop._core("begin_hosted_observation", BUILDER, self.destination, earlier["claim_token"], False)
        self.assertEqual(observed["status"], "restart_pending")
        loop._hosted_settled("unavailable", None, "builder_restart_pending")
        self.assertIsNone(loop.outstanding)
        self.assertEqual(events, [{"event": "settled", "outcome": "unavailable"}])
        self.assertEqual(self.sql("SELECT state FROM runner_state"), [("running",)])
        resume, = self.claims()
        self.assertEqual(resume["builder_wake"]["kind"], "restart")
        self.assertTrue(resume["builder_wake"]["with_deliveries"])
        self.hand(resume, "restart-with-inbox")
        self.assertEqual(self.claims(), [])

    def test_a_fresh_start_rechecks_a_cutoff_discovered_during_attach(self):
        self.committed(self.command("message.post", {
            "body": "Pending while the previous turn is still open.", "intent": "tell", "addressees": [BUILDER],
        }, {"topic_id": "t-queue"}))
        self.now += 31000
        self.start_runner()
        earlier, = self.claims()
        self.assertNotIn("builder_wake", earlier)
        self.end_after_reattach(observed=False)
        with self.assertRaisesRegex(RunnerError, "must have superseded this claim"):
            self.store.finish_wake(self.guard, self.token, earlier["claim_token"],
                                   "unavailable", reason="builder_restart_pending")

        observed = self.store.begin_hosted_observation(self.guard, self.token, BUILDER,
                                                       self.destination, earlier["claim_token"], False)
        self.assertEqual(observed["status"], "restart_pending")
        failed = self.sql("SELECT failed_wakes FROM wake_facts WHERE recipient_id=?", (BUILDER,))
        self.store.finish_wake(self.guard, self.token, earlier["claim_token"],
                               "unavailable", reason="builder_restart_pending")
        self.assertEqual(self.sql("SELECT failed_wakes FROM wake_facts WHERE recipient_id=?", (BUILDER,)), failed)
        resume, = self.claims()
        self.assertEqual(resume["builder_wake"]["kind"], "restart")
        self.assertTrue(resume["builder_wake"]["with_deliveries"])
        self.hand(resume, "resume-with-deliveries")
        self.assertEqual(self.claims(), [])

    def reserve_lost_start(self):
        self.end("original")
        claim, = self.claims(QUIET)
        child = self.store.record_hosted_child(self.guard, self.token, self.destination["codex_home"], 24123, "fixture-start")
        thread = self.destination["thread_id"]

        def prompt(wake, observation=None):
            return self.store.hosted_prompt_for_start(self.guard, self.token, BUILDER, thread,
                                                      wake["claim_token"], child["child_id"], observation)

        self.assertEqual(prompt(claim)["status"], "inspect")
        self.assertEqual(prompt(claim, {"turn_id": "original", "active": False,
                                        "clients": [], "settled_client": None})["status"], "reserved")
        # Keep the original runner lease while leaving the original claim unconfirmed.
        self.now += 21000
        replacement, = self.claims()
        self.assertNotEqual(claim["attempt_id"], replacement["attempt_id"])
        return claim, replacement, child["child_id"], prompt

    def test_a_lost_start_answer_is_reconciled_before_another_builder_start(self):
        claim, replacement, _, prompt = self.reserve_lost_start()
        pending = prompt(replacement)
        client = "theseus:" + claim["attempt_id"]
        self.assertEqual(pending["pending_start"]["client_id"], client)
        self.assertEqual(prompt(replacement, {"turn_id": "original", "active": False,
                                              "clients": [], "settled_client": None})["status"], "unconfirmed")
        reconciled = prompt(replacement, {"turn_id": "actual-start", "active": False,
                                          "clients": [client], "settled_client": None, "turn_status": "completed"})
        self.assertEqual(reconciled["status"], "wake_recorded")
        self.assertEqual(self.sql("SELECT turn_id,final_status FROM hosted_turns WHERE attempt_id=?", (claim["attempt_id"],)),
                         [("actual-start", "completed")])
        self.assertEqual(self.store.finish_wake(self.guard, self.token, replacement["claim_token"],
                                                "queued", reason="builder_wake_delivered")["status"], "settled")
        self.assertEqual(self.sql("SELECT failed_wakes FROM wake_facts WHERE recipient_id=?", (BUILDER,)), [(0,)])
        self.assertIsNone(self.schedule())
        self.assertEqual(self.claims(QUIET), [])

    def test_a_failed_start_that_carried_no_delivery_keeps_older_unanswered_wakes(self):
        self.committed(self.command("message.post", {
            "body": "An older pending delivery.", "intent": "tell", "addressees": [BUILDER],
        }, {"topic_id": "t-queue"}))
        self.end("original")
        self.sql("UPDATE recipient_schedule SET unanswered_wakes=3,named_seq=last_seq WHERE recipient_id=?", (BUILDER,))
        claim, = self.claims(QUIET)
        # Model a claim whose deliveries were handed back before the native
        # start replied. The turn began but counted no delivery wake.
        self.sql("UPDATE recipient_schedule SET captured_seq=NULL WHERE recipient_id=?", (BUILDER,))
        self.hand(claim, "empty-native-start")
        self.end("empty-native-start", status="failed")
        self.assertEqual(self.sql("SELECT unanswered_wakes FROM recipient_schedule WHERE recipient_id=?", (BUILDER,)), [(3,)])

    def test_history_adoption_replays_a_buffered_end_before_starting_again(self):
        claim, replacement, child_id, _ = self.reserve_lost_start()
        client = "theseus:" + claim["attempt_id"]
        thread = HostedThread(BUILDER, SimpleNamespace(destination=self.destination, permission_mode="full"))
        thread.status, thread.applied_mode = "active", "full"
        thread.active_turn = "actual-start"
        host = Host.__new__(Host)
        host.children = {thread.home: SimpleNamespace(child_id=child_id)}
        host.threads = {thread.id: thread}
        host.apply_controls, host.log = Mock(), Mock()
        host._settle, host._start = Mock(), Mock()
        host.core = Mock(side_effect=lambda method, *args: getattr(self.store, method)(self.guard, self.token, *args))

        def delayed_history(work, method, params, answer):
            self.assertEqual(method, "thread/turns/list")
            thread.early_ends["actual-start"] = ("completed", None, {"input_tokens": 123})
            thread.early_seen.add(client)
            answer({"data": [{"id": "actual-start", "status": "inProgress", "items": [
                {"type": "userMessage", "clientId": client},
            ]}]}, None)

        host._request = delayed_history
        notice = hosted_notice.builder_notice(replacement["builder_wake"], replacement["captured_seq"])
        work = Dispatch(replacement, thread, notice, self.now)
        host._send(work)
        host._start.assert_not_called()
        host._settle.assert_called_once_with(work, "queued", None, "builder_wake_delivered")
        self.assertEqual((thread.status, thread.active_turn), ("idle", None))
        self.assertEqual(self.sql("SELECT final_status,input_tokens,seen_ms IS NOT NULL FROM hosted_turns WHERE attempt_id=?",
                                  (claim["attempt_id"],)), [("completed", 123, 1)])
        self.assertEqual(self.store.finish_wake(self.guard, self.token, replacement["claim_token"],
                                                "queued", reason="builder_wake_delivered")["status"], "settled")
        self.assertIsNone(self.schedule())
        self.assertEqual(self.claims(QUIET), [])


class TwoSeatBuilderRestartCase(native.HostCase):
    turns = [{"hold": "interrupt"}, {"hold": "interrupt"}, {}, {}]
    workspace = {"workspace_id": "first-steps"}

    def prepare_builders(self, *, ships_in_releases=False):
        other = "fixture-coder"
        profile, _ = self.second_agent(other)
        config = self.root / "second-builder.route.json"
        second = self.provision(config, profile)
        self.assertEqual(second["status"], "provisioned", second)
        self.map.write_text(json.dumps({"v": 1, "routes": {native.AGENT: str(self.config), other: str(config)}}))
        self.act("workspace.create", {"id": self.workspace["workspace_id"], "title": "Builder restart fixture",
                                      "team": [native.AGENT, other]}, {})
        self.act("pipeline.configure", {"enabled": True, "ships_in_releases": ships_in_releases},
                 self.workspace, {"pipeline_revision": 0})
        pipeline = self.store.view("lead", "pipeline", self.workspace)["pipeline"]
        self.act("pipeline.stages_set", {"stages": [{"stage_id": "build", "name": "Build"}]},
                 self.workspace, {"pipeline_revision": pipeline["version"]})
        return {native.AGENT: self.thread, other: second["thread_id"]}

    def start_piece(self, actor, *, bound=True):
        topic = "build-" + actor
        opening = {"opening_id": "open-" + actor}
        self.act_as(actor, "opening.save", dict(self.workspace, topic_id=topic, title="Work for a bound builder",
                                                participants=[actor], body="A bound builder's work.", attachments=[]),
                    opening, {"opening_revision": 0})
        root = self.act_as(actor, "opening.publish", {}, opening, {"opening_revision": 1})
        number = None
        if bound:
            item = self.act("pipeline.item_add", {"title": "Finish the builder fixture", "section": "now",
                                                 "size": "small", "sources": [{"note": "Restart test"}]}, self.workspace)
            number = item["number"]
            self.act("pipeline.piece_start", {"numbers": [number], "topic_id": topic, "stage_id": "build",
                     "clock": {"lane": actor, "work_class": "core", "forecasts": [],
                               "source": {"kind": "message", "id": root["message_id"], "revision": 1}}}, self.workspace)
        self.act("message.post", {"body": "Start a long turn.", "intent": "tell", "addressees": [actor]},
                 {"topic_id": topic})
        return number

    def act_as(self, actor, kind, args, target, revision):
        self.serial += 1
        receipt = self.store.command(actor, {"v": 1, "instance_id": native.INSTANCE,
            "operation_id": f"fixture-builder-{self.serial}", "kind": kind, "target": target,
            "args": args, "expected": dict(revision, authority=self.pin)})
        self.assertEqual(receipt["status"], "committed", receipt)
        return receipt["result"]

    def clear_builder_deliveries(self, actor):
        for index, item in enumerate(self.store.view(actor, "deliveries", {})["items"]):
            receipt = self.store.command(actor, {"v": 1, "instance_id": native.INSTANCE,
                "operation_id": f"ack-before-restart-{index}", "kind": "delivery.ack",
                "target": {"delivery_id": item["id"]}, "args": {}, "expected": {"authority": self.pin}})
            self.assertEqual(receipt["status"], "committed", receipt)

    def test_two_interrupted_seats_each_get_one_bound_wake_from_a_fresh_runner(self):
        self.check_two_interrupted_seats()

    def test_two_seats_wait_for_their_release_record_after_runner_start(self):
        self.check_release_record()

    def test_restart_resumes_a_shipped_seat_and_a_seat_without_a_piece(self):
        self.check_release_record(ship_on_restart=True)

    def check_release_record(self, *, ship_on_restart=False):
        live = self.root / "live"
        live.mkdir()
        subprocess.run(["git", "init", "-q", str(live)], check=True, capture_output=True)
        broker = live / "bin" / "aim-next-codex-broker"
        broker.parent.mkdir()
        broker.write_text("#!/bin/sh\nexit 1\n")
        broker.chmod(0o700)

        def commit(label):
            git = ["git", "-C", str(live), "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test"]
            subprocess.run(git + ["commit", "-qm", label, "--allow-empty"], check=True, capture_output=True)
            return subprocess.check_output(git + ["rev-parse", "HEAD"], text=True).strip()

        prior, deployed = commit("prior release"), commit("deployed release")
        self.check_two_interrupted_seats(broker=broker, prior=prior, deployed=deployed, ship_on_restart=ship_on_restart)

    def check_two_interrupted_seats(self, *, broker=None, prior="a" * 40, deployed=None, ship_on_restart=False):
        threads = self.prepare_builders(ships_in_releases=ship_on_restart)
        runner = self.runner()
        items = {}
        for actor in threads:
            items[actor] = self.start_piece(actor, bound=not ship_on_restart or actor == native.AGENT)
            runner.event("host_dispatch", outcome="handed", mode="start", actor_id=actor)
            if actor == native.AGENT or ship_on_restart:
                self.clear_builder_deliveries(actor)
        self.stopped_cleanly(runner)
        self.assertEqual([(row["final_status"], row["error_code"]) for row in self.turns_rows()],
                         [("interrupted", "runner_shutdown")] * 2)
        released_at = datetime.datetime.now(datetime.timezone.utc).isoformat()
        self.store.record_release({"release": 411, "commit": prior, "deployed_at": released_at,
                                   "items": [999], "source": "backfill"})

        if broker is None:
            resumed = self.runner()
        else:
            resumed = self.runner("--broker-executable", str(broker))
            if ship_on_restart:
                def waiting_for_release(_):
                    attached = {event["thread"] for event in resumed.events if event["event"] == "host_resume"}
                    deferred = {event["lane"] for event in resumed.events if event["event"] == "host_restart_resume"
                                and event["outcome"] == "skipped" and event["reason"] == "awaiting_release"}
                    return attached == set(threads.values()) and deferred == set(threads)

                resumed.until(waiting_for_release, "both seats attached and waiting for the release record")
            else:
                for _ in threads:
                    resumed.event("host_resume")
            started, = self.sql("SELECT runner_started_ms FROM runner_state")[0]
            schedule = self.store.runner_schedule(list(threads), queue_hint=True)
            self.assertEqual(schedule["next_due_ms"], started + 30000)
            self.assertEqual(len(self.turn_rpcs()), 2)
            self.store.record_release({"release": 412, "commit": deployed, "previous": prior,
                                       "deployed_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                                       "items": [items[native.AGENT]] if ship_on_restart else [], "source": "deploy"})
        starts = [resumed.event("host_dispatch", outcome="handed", mode="start") for _ in threads]
        self.assertEqual({event["actor_id"] for event in starts}, set(threads))
        completed = sum(event.get("event") == "host_turn_end" and event.get("status") == "completed"
                        for event in resumed.events)
        for _ in range(len(threads) - completed):
            resumed.event("host_turn_end", status="completed")
        self.stopped_cleanly(resumed)

        requests = [entry["in"]["params"] for entry in self.wire()
                    if entry.get("in", {}).get("method") == "turn/start"]
        self.assertEqual(len(requests), 4)
        sources = {}
        for actor, thread in threads.items():
            first, recovery = [request for request in requests if request["threadId"] == thread]
            self.assertNotEqual(first["clientUserMessageId"], recovery["clientUserMessageId"])
            sources[actor] = first["clientUserMessageId"].removeprefix("theseus:")
            text = recovery["input"][0]["text"]
            self.assertIn("runner restarted", text)
            self.assertIn(f"Live is Release {412 if broker else 411}", text)
            self.assertIn(f"Your seat is in lane {actor}.", text)
            if ship_on_restart:
                self.assertIn("Continue the interrupted work using your bound inbox.", text)
            else:
                self.assertIn(f"bound item {items[actor]}", text)
                self.assertIn(f"aim-next read build-{actor}", text)
                if actor != native.AGENT:
                    self.assertIn(f"topic build-{actor}", text)

        if ship_on_restart:
            self.assertEqual(self.sql("SELECT left_outcome FROM pipeline_stage_entries"), [("shipped",)])
            decisions = [line for line in self.host_events() if line["event"] == "restart_resume"]
            self.assertCountEqual([(row["lane"], row["source"], row["release"], row["item"], row["reason"])
                                   for row in decisions if row["outcome"] == "woken"],
                                  [(actor, sources[actor], 412, None, "started") for actor in threads])
            again = self.runner("--broker-executable", str(broker))
            for actor in threads:
                again.event("host_resume")
            self.assertIsNone(self.store.runner_schedule(list(threads), queue_hint=True)["next_due_ms"])
            self.stopped_cleanly(again)
            self.assertEqual(len(self.turn_rpcs()), 4)
