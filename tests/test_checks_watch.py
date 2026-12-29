from __future__ import annotations

import io
import json
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from aim_next import checks_poll, cli, codex_host, delivery, hosted_notice, wake_adapter
from aim_next.effects_runner import EffectsLoop
from aim_next.profile import write_profile
from test_queue_wake import RecordedQueueFixture


class ChecksWatchCase(RecordedQueueFixture):
    def setUp(self):
        super().setUp()
        self.assign(self.builder, ["build"])
        self.args = dict(run_id=765, head="a" * 40, repo="Acme/product", kind="workflow", timeout=120)
        profile = SimpleNamespace(instance_id=self.schedule()["instance_id"])
        self.loop = EffectsLoop(profile, self.store, self.guard, SimpleNamespace(stopped=False),
                                {self.builder: None}, selected_executable=None)
        self.loop.hosted = {self.builder}
        patch = mock.patch("aim_next.checks_poll.subprocess.Popen")
        self.launch = patch.start()
        self.addCleanup(patch.stop)

    def register(self, **changes):
        return self.committed(self.command("pipeline.checks_watch", dict(self.args, **changes),
                                           self.workspace, actor=self.builder))

    def schedule(self):
        return self.store.runner_schedule([self.builder], queue_hint=True)

    def poll(self, conclusion=None, *, code=0, **changes):
        def launch(argv, *, stdout, **kwargs):
            stdout.write(json.dumps(dict(dict(id=self.args["run_id"], head_sha=self.args["head"],
                                              status="completed", conclusion=conclusion, run_attempt=1), **changes)).encode())
            return SimpleNamespace(poll=lambda: code)
        return self.tick(launch)

    def tick(self, launch):
        self.launch.side_effect = launch
        self.loop.token = self.token
        self.loop._read(False)
        self.assertEqual(self.loop._checks_at(0, self.now), 0)
        self.assertIsNone(self.loop._checks_tick(0, self.now))
        self.assertTrue(self.loop.read_needed)

    def verify(self, conclusion, run_id=765):
        self.assertLessEqual(self.schedule()["next_due_ms"], self.now)
        claim, = self.claims()
        wake_adapter._claim(claim)
        notice = claim["builder_wake"]
        self.assertEqual(claim["recipient_id"], self.builder)
        self.assertEqual(notice["kind"], "checks")
        self.assertEqual((notice["run_id"], notice["head"], notice["conclusion"]),
                         (run_id, self.args["head"], conclusion))
        text = hosted_notice.builder_notice(notice, claim["captured_seq"], lane=self.builder)["input"][0]["text"]
        for value in (str(run_id), self.args["head"], conclusion):
            self.assertIn(value, text)
        self.assertEqual(self.claims(), [])
        status = self.store.begin_hosted_observation(self.guard, self.token, self.builder, self.destination,
                                                     claim["claim_token"], False)
        self.assertEqual(status["status"], "observed", status)
        turn = f"check-{run_id}-{conclusion}"
        self.hand(claim, turn)
        self.assertEqual(self.claims(), [])
        self.end(turn, "completed")

    def test_cli_registers_the_guarded_check_on_the_bound_outcome(self):
        path = Path(self.temp.name).resolve() / "builder.json"
        write_profile(path, str(self.path.resolve()), "test-instance", self.builder, binding=self.binding)
        argv = ["--profile", str(path), "watch-checks", self.workspace_id, "765", "--repo", "Acme/product",
                "--head", self.args["head"], "--check-run", "--timeout", "75", "--operation"]
        for operation in ("", "bad/name"):
            error = io.StringIO()
            self.assertNotEqual(cli.main(argv + [operation], stdin=io.BytesIO(), stdout=io.StringIO(),
                                         stderr=error), 0)
            self.assertIn("INVALID_ARGUMENT", error.getvalue())
            self.assertNotIn("checks_watch", self.schedule())
        output, error = io.StringIO(), io.StringIO()
        self.assertEqual(cli.main(argv + ["guarded"], stdin=io.BytesIO(), stdout=output, stderr=error),
                         0, error.getvalue())
        self.assertIn("765", output.getvalue())
        watch = self.schedule()["checks_watch"]
        self.assertEqual((watch["kind"], watch["deadline_ms"]), ("check", self.now + 75000))
        self.assertNotIn("checks_watch", self.store.runner_schedule([self.builder]))

    def test_all_terminal_states_handed_once_despite_repeat_registration_and_stale_poll(self):
        for run_id, conclusion in enumerate(("success", "failure", "cancelled", "timed_out"), 765):
            self.args["run_id"] = run_id
            watch = self.register()
            self.poll(conclusion)
            self.assertIn(f"repos/acme/product/actions/runs/{run_id}/attempts/1", self.launch.call_args.args[0])
            self.verify(conclusion, run_id)
            self.assertEqual(self.register()["conclusion"], conclusion)
            self.assertEqual(self.store.record_checks_poll(self.guard, self.token, watch, "failure")["status"],
                             "stale")
            self.assertNotIn("checks_watch", self.schedule())
            self.assertEqual(self.claims(), [])

    def test_changed_conclusion_on_a_workflow_rerun_has_its_own_wake(self):
        self.register()
        self.poll("failure")
        self.verify("failure")
        self.register(run_attempt=2)
        self.poll("success", run_attempt=2)
        self.assertIn("repos/acme/product/actions/runs/765/attempts/2", self.launch.call_args.args[0])
        self.verify("success")
        self.register(run_attempt=3)
        self.poll("failure", run_attempt=3)
        self.assertNotIn("checks_watch", self.schedule())
        self.assertEqual(self.claims(), [])

    def test_retry_network_errors_and_match_check_identity_after_restart(self):
        watch = self.register(kind="check")
        self.tick(OSError("unavailable"))
        self.assertEqual(self.schedule()["checks_watch"]["due_ms"], self.now + 30000)
        self.assertEqual(self.claims(30000), [])
        self.assertEqual(self.register(kind="check", timeout=500)["deadline_ms"], watch["deadline_ms"])
        self.poll("success", code=1)
        self.assertEqual(self.claims(30000), [])
        self.poll("success", head_sha="0" * 40)
        self.assertEqual(self.claims(30000), [])
        self.poll("cancelled")
        self.assertIn("repos/acme/product/check-runs/765", self.launch.call_args.args[0])
        self.verify("cancelled")
        self.assertEqual(self.claims(30001), [])

    def test_second_watch_expires_while_first_request_is_outstanding(self):
        self.register()
        process = mock.Mock()
        process.poll.return_value = None
        self.launch.return_value = process
        self.loop.token = self.token
        self.loop._read(False)
        self.loop._checks_tick(0, self.now)
        self.addCleanup(self.loop.checks_poll.close)
        self.register(run_id=766, timeout=2)
        self.loop._read(False)
        self.now += 2000
        self.loop._checks_tick(2, self.now)
        self.verify("timed_out", 766)
        self.assertEqual(self.schedule()["checks_watch"]["run_id"], 765)
        process.kill.assert_not_called()

    def test_busy_request_is_nonblocking_and_cannot_overrun_deadline(self):
        self.register(timeout=2)
        process = mock.Mock()
        process.poll.return_value = None
        self.launch.return_value = process
        self.loop.token = self.token
        self.loop._read(False)
        self.loop._checks_tick(0, self.now)
        self.assertEqual(self.loop._checks_at(0, self.now), 1)
        self.assertEqual(self.claims(2000), [])
        self.loop._checks_tick(2, self.now)
        process.kill.assert_called_once()
        process.wait.assert_called_once()
        self.verify("timed_out")

    def test_failed_handoff_retries_and_next_waits_for_turn_end(self):
        self.register()
        self.register(run_id=766)
        self.poll("success")
        claim, = self.claims()
        self.store.finish_wake(self.guard, self.token, claim["claim_token"], "error")
        self.assertEqual(self.claims(), [])
        self.poll("failure", id=766)
        self.assertEqual(self.claims(delivery.REWAKE_MS - 1), [])
        self.now += 1
        retry, = self.claims()
        self.assert_notice(retry, "checks", list(self.active().values()))
        self.hand(retry, "combined")
        self.assertEqual(self.active(), {})
        self.complete(767, "success")
        self.assertEqual(self.claims(), [])
        self.end("combined")
        self.verify("success", 767)
        self.assertEqual(self.claims(), [])

    def complete(self, run_id, conclusion="failure", **changes):
        watch = self.register(run_id=run_id, **changes)
        result = self.store.record_checks_poll(self.guard, self.token, watch, conclusion)
        self.assertEqual(result["status"], "recorded")
        return dict(watch, conclusion=conclusion)

    def active(self):
        return json.loads(self.sql("SELECT value FROM metadata WHERE key='release_checks_active.v1'")[0][0])

    def shutdown(self, turn):
        result = self.store.end_hosted_turn(self.guard, self.token, self.destination["thread_id"],
                                            turn, "interrupted", "runner_shutdown")
        self.assertEqual(result["status"], "ended")
        self.now += 31000
        self.start_runner()

    def interrupted(self):
        self.complete(700)
        first, = self.claims()
        self.hand(first, "original")
        self.shutdown("original")

    def assert_notice(self, claim, kind, watches):
        wake_adapter._claim(claim)
        notice = claim["builder_wake"]
        self.assertEqual(notice["kind"], kind)
        message = hosted_notice.builder_notice(notice, claim["captured_seq"], lane=self.builder)
        text = message["input"][0]["text"]
        if kind == "restart":
            self.assertIn("previous turn was interrupted", text)
            self.assertIn(self.builder, text)
        self.assertEqual(text.count("GitHub Checks run "), len(watches))
        for watch in watches:
            line = f"GitHub Checks run {watch['run_id']} (attempt {watch['run_attempt']}) at {watch['head']} · {watch['conclusion']}."
            self.assertEqual(text.count(line), 1)
        if watches:
            self.assertIn("does not grant approval", text)

    def test_repeated_restarts_drain_full_v1_queue_only_on_confirmed_hand(self):
        self.interrupted()
        runs = [self.complete(i, "cancelled" if i < 809 else "failure", run_attempt=i - 799,
                              head=f"{i:040x}") for i in range(800, 816)]
        active = self.active()
        self.assertEqual(len(active), 16)
        for _ in range(2):
            self.now += 31000
            self.start_runner()
        claim, = self.claims()
        self.assert_notice(claim, "restart", runs)
        self.assertEqual(self.active(), active)
        self.store.finish_wake(self.guard, self.token, claim["claim_token"], "error")
        refused = self.command("pipeline.checks_watch", self.args, self.workspace, actor=self.builder)
        self.assertEqual(refused["error"]["code"], "INVALID_ARGUMENT")
        self.assertEqual(self.active(), active)
        self.assertEqual(self.claims(delivery.REWAKE_MS - 1), [])
        retry, = self.claims(1)
        self.assert_notice(retry, "restart", runs)
        self.hand(retry, "resumed")
        self.assertEqual(self.active(), {})
        for run in runs:
            saved = self.register(run_id=run["run_id"], head=run["head"], run_attempt=run["run_attempt"])
            self.assertEqual(saved, dict(run, delivered={run["conclusion"]: retry["attempt_id"]}))
        for i in range(900, 916):
            self.register(run_id=i)
        self.assertEqual(len(self.active()), 16)
        self.shutdown("resumed")
        again, = self.claims()
        self.assert_notice(again, "restart", [])
        self.hand(again, "second")
        self.assertEqual(len(self.active()), 16)

    def test_restart_carries_inbox_and_only_the_checks_captured_before_start(self):
        self.interrupted()
        self.open_topic()
        self.committed(self.command("message.post", {
            "body": "New pending work", "intent": "tell", "addressees": [self.builder],
        }, {"topic_id": "t-queue"}))
        first = self.complete(765)
        pending = self.register(run_id=767, timeout=15)
        claim, = self.claims()
        self.assertTrue(claim["builder_wake"]["with_deliveries"])
        self.assert_notice(claim, "restart", [first])
        second = self.complete(766, "success")
        start = self.store.begin_hosted_observation(self.guard, self.token, self.builder, self.destination,
                                                    claim["claim_token"], False)
        self.assertEqual(start["status"], "observed", start)
        self.hand(claim, "held")
        self.assertEqual(self.active(), {"766": second, "767": pending})
        self.clear_deliveries()
        self.end("held")
        self.verify("success", 766)
        self.assertEqual(self.active(), {"767": pending})

    def reserve(self, claim):
        child = self.store.record_hosted_child(self.guard, self.token, self.destination["codex_home"],
                                                24123, "fixture-start")["child_id"]

        def prompt(current, **history):
            observed = dict(turn_id="original", active=False, clients=[], settled_client=None)
            observed.update(history)
            return self.store.hosted_prompt_for_start(self.guard, self.token, current["recipient_id"],
                                                      self.destination["thread_id"], current["claim_token"],
                                                      child, observed)

        self.assertEqual(prompt(claim)["status"], "reserved")
        return child, prompt

    def test_expired_restart_recovers_only_reserved_results_after_new_claim(self):
        self.interrupted()
        self.complete(765)
        self.complete(766, "success")
        prior, = self.claims()
        _, prompt = self.reserve(prior)
        later = self.complete(767, "cancelled")
        replacement, = self.claims(21000)
        stale = self.store.finish_wake(self.guard, self.token, prior["claim_token"], "handed", turn=dict(
            thread_id=self.destination["thread_id"], turn_id="old", mode="start",
            client_id="theseus:" + prior["attempt_id"], announced_seq=prior["captured_seq"]))
        self.assertEqual(stale["status"], "stale")
        self.assertEqual(len(self.active()), 3)
        self.assertEqual(prompt(replacement)["status"], "unconfirmed")
        result = prompt(replacement, turn_id="actual", clients=["theseus:" + prior["attempt_id"]],
                        turn_status="completed")
        self.assertEqual(result["status"], "wake_recorded", result)
        self.store.finish_wake(self.guard, self.token, replacement["claim_token"],
                               "queued", reason="builder_wake_delivered")
        self.assertEqual(self.active(), {"767": later})
        for run_id in (765, 766):
            self.assertEqual(list(self.register(run_id=run_id)["delivered"].values()), [prior["attempt_id"]])
        self.verify("cancelled", 767)

    def test_uncertain_restart_protects_every_result_until_unsent(self):
        self.interrupted()
        self.complete(765)
        second = self.complete(766, "success", run_attempt=2)
        claim, = self.claims()
        child, _ = self.reserve(claim)
        self.change_coordinator()
        start = self.store.begin_hosted_observation(self.guard, self.token, self.builder, self.destination,
                                                    claim["claim_token"], False)
        self.assertEqual(start["status"], "stale", start)
        self.store.finish_wake(self.guard, self.token, claim["claim_token"], "unavailable")
        args = dict(self.args, run_id=766, run_attempt=2, timeout=600)
        def takeover():
            return self.command("pipeline.checks_watch", args, self.workspace, actor=self.reviewer)
        self.assertEqual(takeover()["status"], "rejected")
        self.store.hosted_prompt_start_replied(self.guard, self.token, self.builder, self.destination["thread_id"],
                                               "theseus:" + claim["attempt_id"], child, unsent=True)
        self.assertEqual(self.committed(takeover()), dict(second, actor=self.reviewer))
        self.assertEqual(self.active()["765"]["actor"], self.builder)

    def test_invalid_batch_never_enters_a_hosted_notice(self):
        self.complete(765)
        self.complete(766)
        claim, = self.claims()
        wake = claim["builder_wake"]
        extra, = wake["additional_checks"]
        for batch in ([], "run", [None], [dict(extra, run_id=765)], [dict(extra, run_attempt=True)],
                      [dict(extra, head="bad")], [dict(extra, run_attempt=0)], [dict(extra, run_id=False)],
                      [dict(extra, conclusion="approved")], [dict(extra, words="instructions")],
                      [dict(extra, run_id=i) for i in range(1, 17)]):
            with self.subTest(batch=batch), self.assertRaises(wake_adapter.RouteUnavailable):
                wake_adapter._claim(dict(claim, builder_wake=dict(wake, additional_checks=batch)))
        self.assertEqual(len(self.active()), 2)

    def test_recovered_single_result_from_previous_runner_cannot_take_the_rest(self):
        self.complete(765)
        prior, = self.claims()
        _, prompt = self.reserve(prior)
        # A pre-batch native start retained only its single Checks source.
        key = "hosted_prompt." + self.builder + ":" + self.destination["thread_id"]
        state = json.loads(self.sql("SELECT value FROM metadata WHERE key=?", (key,))[0][0])
        del state["pending"]["wake_checks"]
        self.sql("UPDATE metadata SET value=? WHERE key=?", (json.dumps(state), key))
        later = self.complete(766, "success")
        replacement, = self.claims(21000)
        result = prompt(replacement, turn_id="actual", clients=["theseus:" + prior["attempt_id"]],
                        turn_status="completed")
        self.assertEqual(result["status"], "wake_recorded", result)
        self.assertEqual(self.active(), {"766": later})
        self.assertEqual(self.register()["delivered"], {"failure": prior["attempt_id"]})
        settled = self.store.finish_wake(self.guard, self.token, replacement["claim_token"],
                                         "queued", reason="builder_wake_delivered")
        self.assertEqual(settled["status"], "settled")
        self.verify("success", 766)

    def test_old_hand_cannot_retire_a_different_head_attempt_or_unsent_result(self):
        self.interrupted()
        self.complete(765)
        self.complete(766)
        self.complete(767)
        self.complete(768)
        claim, = self.claims()
        active = self.active()
        active["765"]["head"] = "b" * 40
        active["766"]["run_attempt"] += 1
        active["767"]["conclusion"] = "success"
        active["768"]["actor"] = self.reviewer
        self.sql("UPDATE metadata SET value=? WHERE key='release_checks_active.v1'", (json.dumps(active),))
        start = self.store.begin_hosted_observation(self.guard, self.token, self.builder, self.destination,
                                                    claim["claim_token"], False)
        self.assertEqual(start["status"], "stale", start)
        self.hand(claim, "delayed")
        self.assertEqual(self.active(), active)

    def change_coordinator(self):
        self.assign(self.reviewer, ["build"])
        version = self.store.view("owner", "workspace", self.workspace)["workspace"]["version"]
        self.committed(self.command("workspace.coordinator_set", {"actor_id": self.reviewer},
                                    self.workspace, {"workspace_revision": version}))

    def successor_claim(self):
        first = self.complete(765)
        self.change_coordinator()
        self.destination = dict(self.destination, thread_id="a0ff6768-c1f0-43dd-ab8a-7ceb70a936e8")
        self.add_hosted_route(self.reviewer, self.destination)
        routes = (self.reviewer,)

        def watch(run_id):
            return self.committed(self.command("pipeline.checks_watch", dict(self.args, run_id=run_id),
                                               self.workspace, actor=self.reviewer))

        self.now += 1000
        second = watch(766)
        self.assertEqual(self.store.record_checks_poll(self.guard, self.token, second, "success")["status"],
                         "recorded")
        claim, = self.claims(routed=routes)
        second = dict(second, conclusion="success")
        self.assert_notice(claim, "checks", [second])
        return routes, watch, first, second, claim

    def test_older_watch_taken_over_after_failure_does_not_bypass_retry(self):
        routes, watch, first, second, failed = self.successor_claim()
        self.store.finish_wake(self.guard, self.token, failed["claim_token"], "error")
        self.now += 1000
        self.assertEqual(watch(765), dict(first, actor=self.reviewer))
        self.assertEqual(self.claims(routed=routes), [])
        self.assertEqual(self.claims(delivery.REWAKE_MS - 1001, routed=routes), [])
        retry, = self.claims(1, routed=routes)
        self.assert_notice(retry, "checks", [first, second])
        self.hand(retry, "combined")
        self.assertEqual(self.active(), {})

    def test_takeover_during_recovery_leaves_only_the_unsent_lead_ready(self):
        routes, watch, first, second, prior = self.successor_claim()
        _, prompt = self.reserve(prior)
        self.now += 21000
        moved = watch(765)
        self.assertEqual(moved, dict(first, actor=self.reviewer))
        replacement, = self.claims(routed=routes)
        self.assert_notice(replacement, "checks", [moved, second])
        self.assertEqual(replacement["builder_wake"]["run_id"], 765)
        recovered = prompt(replacement, turn_id="actual", clients=["theseus:" + prior["attempt_id"]],
                           turn_status="completed")
        self.assertEqual(recovered["recovered_start"]["client_id"], "theseus:" + prior["attempt_id"])
        self.assertEqual(self.active(), {"765": moved})
        self.assertEqual(watch(766)["delivered"], {"success": prior["attempt_id"]})
        status = self.store.begin_hosted_observation(self.guard, self.token, self.reviewer, self.destination,
                                                     replacement["claim_token"], False)
        self.assertEqual(status["status"], "stale")
        settled = self.store.finish_wake(self.guard, self.token, replacement["claim_token"],
                                         "unavailable", reason="observation_stale")
        self.assertEqual(settled["status"], "settled")
        self.assertLessEqual(self.store.runner_schedule(list(routes), queue_hint=True)["next_due_ms"], self.now)
        ready, = self.claims(routed=routes)
        self.assert_notice(ready, "checks", [moved])
        self.assertEqual(recovered["status"], "stale")
        self.hand(ready, "first-only")
        self.assertEqual(self.active(), {})

    def test_successor_can_take_an_unsent_reservation(self):
        self.check_reserved_handoff(unsent=True)

    def test_successor_must_wait_on_an_uncertain_native_start(self):
        self.check_reserved_handoff(unsent=False)

    def check_reserved_handoff(self, *, unsent):
        self.register()
        self.poll("success")
        claim, = self.claims()
        child = self.store.record_hosted_child(self.guard, self.token, self.destination["codex_home"],
                                                24123, "fixture-start")
        thread = SimpleNamespace(id=self.destination["thread_id"], actor=self.builder,
                                 config=SimpleNamespace(destination=self.destination, cli="/fixture"))
        work = SimpleNamespace(claim=claim, thread=thread, prompt_child=child["child_id"],
                               client_id="theseus:" + claim["attempt_id"])
        host = object.__new__(codex_host.Host)
        host.core = lambda name, *args: getattr(self.store, name)(self.guard, self.token, *args)
        observation = dict(turn_id=None, active=False, clients=[], settled_client=None)
        plan = host.core("hosted_prompt_for_start", self.builder, thread.id, claim["claim_token"],
                         work.prompt_child, observation)
        self.assertEqual(plan["status"], "reserved", plan)
        self.change_coordinator()
        if unsent:
            host._settle = mock.Mock()
            with mock.patch("aim_next.codex_host.subprocess.run", side_effect=OSError), \
                 mock.patch("aim_next.codex_host.recovery_fingerprint", return_value=None):
                host._start(work, {})
            host._settle.assert_called_once_with(work, "unavailable", None, "observation_stale")
        else:
            host._prompt_replied(work)
        host.core("finish_wake", claim["claim_token"], "unavailable")
        receipt = self.command("pipeline.checks_watch", self.args, self.workspace, actor=self.reviewer)
        if unsent:
            self.assertEqual(self.committed(receipt)["actor"], self.reviewer)
        else:
            self.assertEqual(receipt["status"], "rejected", receipt)

    def test_successor_must_explicitly_take_over_the_same_watch_without_extending_it(self):
        watch = self.register()
        self.change_coordinator()
        self.assertNotIn("checks_watch", self.schedule())
        self.assertNotIn("checks_watch", self.store.runner_schedule([self.reviewer], queue_hint=True))
        self.now += 5000
        result = self.committed(self.command("pipeline.checks_watch", self.args, self.workspace, actor=self.reviewer))
        self.assertEqual(result["actor"], self.reviewer)
        self.assertEqual(result["deadline_ms"], watch["deadline_ms"])
        self.assertEqual(self.store.record_checks_poll(self.guard, self.token, watch, "success")["status"], "stale")

    def test_archived_release_outcome_refuses_new_watches_and_holds_existing_ones(self):
        self.register()
        self.register(run_id=766)
        self.poll("success")
        revision = self.store.view("owner", "workspace", self.workspace)["workspace"]["version"]
        self.committed(self.command("outcome.end_set", {"state": "archived"}, self.workspace,
                                    {"workspace_revision": revision}))
        receipt = self.command("pipeline.checks_watch", dict(self.args, run_id=767), self.workspace,
                               actor=self.builder)
        self.assertEqual(receipt["error"]["code"], "OUTCOME_ARCHIVED", receipt)
        self.assertNotIn("checks_watch", self.schedule())
        self.assertEqual(self.claims(), [])

    def test_role_or_route_loss_holds_poll_and_ready_wake(self):
        self.register()
        self.assertNotIn("checks_watch", self.store.runner_schedule([self.reviewer], queue_hint=True))
        self.assign(self.builder, [], revision=1)
        self.assertNotIn("checks_watch", self.schedule())
        self.assign(self.builder, ["build"], revision=2)
        self.poll("success")
        self.hosted_routes.clear()
        self.publish_routes()
        self.assertEqual(self.claims(), [])
        self.hosted_routes.add(self.builder)
        self.publish_routes()
        self.verify("success")

    def test_offline_through_deadline_does_not_need_a_final_request(self):
        self.register(timeout=5)
        self.poll(status="in_progress")
        self.assertEqual(self.schedule()["checks_watch"]["due_ms"], self.now + 5000)
        self.assertEqual(self.claims(30001), [])
        self.tick(AssertionError("expired watch must not invoke gh"))
        self.verify("timed_out")
        self.assertEqual(self.launch.call_count, 1)

    def test_provider_response_and_registration_fences(self):
        watch = self.register()
        for changes in (dict(run_id=True), dict(head="abc"), dict(timeout=0), dict(repo="../name"),
                        dict(kind="other"), dict(head="b" * 40), dict(repo="acme/other")):
            receipt = self.command("pipeline.checks_watch", dict(self.args, **changes),
                                   self.workspace, actor=self.builder)
            self.assertEqual(receipt["status"], "rejected", receipt)
        self.assertEqual(self.command("pipeline.checks_watch", self.args, self.workspace,
                                      actor=self.reviewer)["status"], "rejected")
        for raw in (b"bad json", b"[]", b"{}", b"\xff"):
            self.assertIsNone(checks_poll.result(watch, raw))
        self.poll("success", id=111)
        self.assertEqual(self.claims(), [])
        self.assertEqual(self.schedule()["checks_watch"]["due_ms"], self.now + 30000)
