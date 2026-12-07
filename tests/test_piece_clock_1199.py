from __future__ import annotations

import datetime
import io
import json
from pathlib import Path
import sys
import unittest
from unittest import mock

from aim_next import Store
from aim_next.contract import Refusal
from aim_next.profile import write_profile
from aim_next.release_chart import snapshot, update_stands
import test_pipeline_steering as steering


class ClockCase(steering.PipelineCase):
    def setUp(self):
        super().setUp()
        self.now = 1_800_000_000_000
        for module in ("delivery", "pipeline", "conversation", "store"):
            patch = mock.patch("aim_next.%s._now_ms" % module, side_effect=lambda: self.now)
            patch.start(); self.addCleanup(patch.stop)
        if hasattr(self.store, "_clock_state"):
            patch = mock.patch("aim_next.piece_clock._now_ms", side_effect=lambda: self.now)
            patch.start(); self.addCleanup(patch.stop)
        self.committed(self.on(ships_in_releases=True))
        self.stages({"stage_id": "build", "name": "Build", "rounds": "split"}, {"stage_id": "review", "name": "Review"})
        self.build_topic("clock-work")
        self.add("Clock fixture", section="now", size="small")
        self.assignment = {"kind": "message", "id": self.post("Assign clock fixture", actor="agent-a"), "revision": 1}
        self.lane_source = {"kind": "message", "id": self.post("My explicit estimate", actor="agent-b"), "revision": 1}
        self.piece = self.committed(self.command("pipeline.piece_start", {"numbers": [1], "topic_id": "clock-work", "stage_id": "build"}, {"workspace_id": "w1"}))["piece_id"]

    def first_release_forecast(self, number):
        rows = self.sql("SELECT value FROM metadata WHERE key=?", (f"piece_clock.v1:chart_first_live:w1:{number}",))
        return json.loads(rows[0][0])

    def clock(self, actor="owner", piece=None):
        result = self.store.view(actor, "pipeline_clock", {"piece_id": piece or self.piece})
        self.assertNotIn("error", result, result)
        return result

    def event(self, kind, actor="agent-b", revision=None, source=None, **fields):
        if revision is None:
            revision = self.clock()["record"]["revision"]
        return self.command("pipeline.clock_record", dict(kind=kind, source=source or self.lane_source, **fields),
                            {"piece_id": self.piece}, {"clock_revision": revision}, actor=actor)

    def bind(self, lane="agent-b", work_class="page"):
        return self.committed(self.event("lane", actor="agent-a", source=self.assignment, lane=lane, work_class=work_class))

    def forecast(self, id="live-one", milestone="live", deadline=None, anchor="build"):
        return self.committed(self.event("forecast", id=id, milestone=milestone, anchor=anchor,
                                           deadline_ms=self.now+60000 if deadline is None else deadline, reason="Own explicit forecast"))

    def push(self, occurred=None, id="push-one", head="4" * 40):
        return self.committed(self.event("push", id=id, head=head, occurred_ms=self.now if occurred is None else occurred,
                             receipt={"remote": "origin", "ref": "refs/heads/fixture", "observed_ms": self.now,
                                      "evidence": "isolated receipt", "uncertainty_ms": 0}))

    def live(self, numbers=(1,), number=1):
        moment = datetime.datetime.fromtimestamp(self.now/1000, datetime.timezone.utc).isoformat()
        return self.store.record_release({"release": number, "commit": str(number % 10) * 40, "deployed_at": moment,
                                          "items": list(numbers), "source": "backfill"})

    def cohort(self, pieces=None, **args):
        result = self.store.view("owner", "pipeline_predictions", dict(workspace_id="w1", piece_ids=pieces or [self.piece], **args))
        self.assertNotIn("error", result, result)
        return result

    def notices(self):
        return self.sql("SELECT id,body,addressees FROM messages WHERE author_id='theseus' AND body LIKE 'Forecast for piece %' ORDER BY seq")

    def test_missing_lane_estimate_and_original_are_explicit_without_guessing_the_creator(self):
        result = self.clock()
        self.assertIsNone(result["clock"]["lane"])
        self.assertEqual(result["clock"]["estimate_status"], "no estimate yet")
        self.assertEqual(result["clock"]["original_prediction_status"], "unavailable")
        self.assertEqual(result["clock"]["first_build"]["entered_ms"], self.now)
        self.assertIsNone(result["clock"]["first_push"])
        self.assertIsNone(result["clock"]["first_live"])
        self.assertNotIn("median", json.dumps(result).lower())

    def test_only_authenticated_steerers_bind_and_lane_history_survives_reassignment(self):
        self.rejected(self.event("lane", revision=0, lane="agent-b", work_class="core"), "FORBIDDEN")
        first = self.bind(work_class="core")
        self.rejected(self.event("segment", revision=0, id="stale", mode="source", start_ms=self.now), "REVISION_CONFLICT")
        self.now += 1000
        second = self.bind(lane="agent-a", work_class="core")
        self.assertEqual([r["lane"] for r in second["record"]["lanes"]], ["agent-b", "agent-a"])
        self.assertEqual(first["clock_revision"], 1)
        self.rejected(self.event("segment", actor="agent-b", id="old-lane", mode="resume", start_ms=self.now), "FORBIDDEN")
        self.committed(self.event("segment", actor="agent-a", id="new-lane", mode="resume", start_ms=self.now))
        self.assertEqual(self.store.view("outsider", "pipeline_clock", {"piece_id": self.piece})["error"]["code"], "FORBIDDEN")

    def test_same_operation_replay_keeps_the_complete_original_record_and_new_id_cannot_rewrite_an_event(self):
        self.bind()
        revision = self.clock()["record"]["revision"]
        envelope = self.envelope("pipeline.clock_record", {"piece_id": self.piece},
                                 {"kind": "segment", "id": "physical-source", "mode": "source", "start_ms": self.now, "source": self.lane_source},
                                 {"clock_revision": revision}, op="clock-original")
        first = self.store.command("agent-b", envelope)
        self.committed(first)
        self.now += 5000
        restored = Store(self.path, "test-instance", expected_binding=self.binding)
        self.assertEqual(restored.command("agent-b", envelope), first)
        self.assertEqual(self.clock()["record"]["revision"], revision+1)
        self.rejected(self.event("segment", id="physical-source", mode="source", start_ms=self.now), "CLOCK_EVENT_EXISTS")

    def test_atomic_build_prediction_is_original_and_revisions_keep_separate_accuracy(self):
        self.build_topic("atomic-clock")
        self.add("Atomic original", section="now", size="small")
        self.now += 1000
        start = self.now
        forecast = {"kind": "forecast", "id": "original-live", "milestone": "live", "anchor": "build", "deadline_ms": start+120000,
                    "reason": "Lane's original live estimate", "source": self.lane_source}
        original_piece = self.piece
        self.piece = self.committed(self.command("pipeline.piece_start", {
            "numbers": [2], "topic_id": "atomic-clock", "stage_id": "build",
            "clock": {"lane": "agent-b", "work_class": "page", "source": self.assignment, "forecasts": [forecast]}}, {"workspace_id": "w1"}))["piece_id"]
        self.now += 60000
        self.committed(self.event("revise", id="original-live", deadline_ms=start+240000, reason="Actual remaining work changed"))
        self.assertEqual(self.first_release_forecast(2), start+120000)
        self.now = start+180000
        self.live(numbers=(2,))
        clock = self.clock()["clock"]
        self.assertEqual(clock["build_to_live_ms"], 180000)
        revisions = clock["original_live_prediction"]["revisions"]
        self.assertEqual([r["signed_error_ms"] for r in revisions], [60000, -60000])
        self.assertEqual([r["absolute_error_ms"] for r in revisions], [60000, 60000])
        self.assertEqual(revisions[0]["recorded_ms"], start)
        cohort = self.cohort([self.piece, original_piece])
        self.assertEqual(cohort["counts"]["prediction_scored"], 1)
        self.assertEqual(cohort["counts"]["prediction_within_target"], 1)

    def test_chart_baseline_is_the_build_entry_plus_measured_lead_even_after_a_return(self):
        minute = 60000
        self.now += 45 * minute
        self.live()
        self.build_topic("medium-work")
        group = [self.add(f"Part {i} of a different-sized build", section="now", size="medium") for i in range(64)]
        self.committed(self.command("pipeline.piece_start", {
            "numbers": group, "topic_id": "medium-work", "stage_id": "build"}, {"workspace_id": "w1"}))
        self.now += 75 * minute
        self.live(numbers=group, number=2)

        self.build_topic("keeper-work")
        keeper = self.add("A keeper sets a card's kind", section="now", size="small")
        queued = self.add("Queued behind the keeper", size="small")
        self.now += minute
        start = self.now
        self.piece = self.committed(self.command("pipeline.piece_start", {
            "numbers": [keeper], "topic_id": "keeper-work", "stage_id": "build"}, {"workspace_id": "w1"}))["piece_id"]
        self.bind()
        self.now += minute
        self.forecast(deadline=start + 48 * minute)
        for stage in ("review", "build"):
            self.now += minute
            self.committed(self.command("pipeline.stage_enter", {
                "stage_id": stage, "round": 2 if stage == "build" else 1, "left_outcome": "passed"},
                {"piece_id": self.piece}, {"piece_revision": self.item(keeper)["piece"]["version"]}))
        self.assertEqual(self.first_release_forecast(keeper), start + 45 * minute)

        self.now = start + 51 * minute + 55169
        self.live(numbers=(keeper,), number=3)
        current = datetime.datetime.fromtimestamp((start + 48 * minute) / 1000, datetime.timezone.utc).isoformat()
        card = {"release": 3, "commit": "3" * 40, "attempt_id": "release-404-replay", "state": "live",
                "title": "Keeper", "forecasts": {"push_at": None, "live_at": current}}
        posted = self.committed(self.command("release_card.create", {
            "payload": card, "divergence_reason": "A release fixture"}, {"topic_id": "keeper-work"}))
        words = self.store.view("owner", "source", {"kind": "message", "id": posted["message_id"]})["body"]
        self.assertIn("Build-entry forecast: 7 min late", words)
        self.assertIn(f"Current live forecast: {current} · 4 min late", words)

        view = lambda name, args: self.store.view("owner", name, args)
        with mock.patch("aim_next.release_chart._now_ms", return_value=self.now):
            chart = snapshot(view, "w1", version=6)
        words = update_stands("", chart)
        self.assertNotIn("forecast:", words)
        saved = json.loads(words.split("```theseus-chart\n", 1)[1].splitlines()[0])
        next_row = saved["day"]["up_next"][0]
        self.assertEqual(next_row["number"], queued)
        self.assertEqual(next_row["first_ms"], self.now + (self.now - start + 45 * minute) // 2)
        self.assertIsNone(next_row["late_minutes"])

        self.build_topic("next-returned")
        self.committed(self.move(queued, section="now"))
        self.now += minute
        deadline = self.now + 10 * minute
        self.committed(self.command("pipeline.piece_start", {
            "numbers": [queued], "topic_id": "next-returned", "stage_id": "build",
            "clock": {"lane": "agent-b", "work_class": "core", "source": self.assignment, "forecasts": [
                {"kind": "forecast", "id": "next-live", "milestone": "live", "anchor": "build",
                 "deadline_ms": deadline, "reason": "Builder estimates ten minutes", "source": self.lane_source}
            ]}}, {"workspace_id": "w1"}))
        self.committed(self.move(queued, section="next", note="Return to Next"))
        self.now = deadline + 7 * minute
        with mock.patch("aim_next.release_chart._now_ms", return_value=self.now):
            next_chart = snapshot(view, "w1", version=6, previous_stands=words)
        refreshed = update_stands(words, next_chart)
        data = json.loads(refreshed.split("```theseus-chart\n", 1)[1].splitlines()[0])
        self.assertEqual(data["day_predictions"], [[deadline, [queued]]])
        self.assertEqual(data["day"]["up_next"][0]["late_minutes"], 7)
        self.assertEqual(update_stands(refreshed, next_chart), refreshed)

    def test_chart_allowance_samples_releases_available_at_the_snapshot_time(self):
        minute = 60_000
        self.add("A small item in Next", size="small")
        self.now += 70 * minute
        self.live()
        snapshot_time = self.now
        self.now += minute
        deployed_at = datetime.datetime.fromtimestamp(self.now / 1000, datetime.timezone.utc).isoformat()
        for number in range(2, 42):
            self.store.record_release({"release": number, "commit": f"{number + 100:040x}",
                                       "items": [], "source": "backfill", "deployed_at": deployed_at})
        projection = self.store.view("owner", "pipeline", {"workspace_id": "w1", "section": "next",
                                                            "chart_forecast_at_ms": snapshot_time})
        self.assertEqual(projection["items"][0]["chart_build_allowance_ms"], 70 * minute)

    def test_release_number_does_not_grade_a_local_clock_in_a_nonshipping_pipeline(self):
        minute = 60_000
        self.committed(self.on(ships_in_releases=False))
        self.build_topic("planning-only")
        number = self.add("Local planning task", section="now", size="small")
        self.add("Next local task", size="small")
        self.committed(self.command("pipeline.piece_start", {
            "numbers": [number], "topic_id": "planning-only", "stage_id": "build",
            "clock": {"lane": "agent-b", "work_class": "core", "source": self.assignment, "forecasts": [
                {"kind": "forecast", "id": "planning-live", "milestone": "live", "anchor": "build",
                 "deadline_ms": self.now + 30 * minute, "reason": "Local target", "source": self.lane_source}
            ]}}, {"workspace_id": "w1"}))
        self.now += 70 * minute
        self.live(numbers=(number,))
        card = {"release": 1, "commit": "1" * 40, "attempt_id": "other-pipeline", "state": "live",
                "title": "A global release", "forecasts": {"push_at": None, "live_at": None}}
        posted = self.committed(self.command("release_card.create", {
            "payload": card, "divergence_reason": "A release fixture"}, {"topic_id": "planning-only"}))
        words = self.store.view("owner", "source", {"kind": "message", "id": posted["message_id"]})["body"]
        self.assertNotIn("Build-entry forecast", words)
        projection = self.store.view("owner", "pipeline", {"workspace_id": "w1", "section": "next",
                                                            "chart_forecast_at_ms": self.now})
        self.assertEqual(projection["items"][0]["chart_build_allowance_ms"], 45 * minute)

    def test_chart_forecast_uses_the_atomic_estimate_for_first_members_beside_returning_work(self):
        first = self.now
        self.committed(self.move(1, section="next", note="Rejoin the queue"))
        self.committed(self.move(1, section="now"))
        self.build_topic("mixed-clock")
        added = self.add("A first-time member", section="now", size="small")
        self.now += 120000
        deadline = self.now + 600000
        self.committed(self.command("pipeline.piece_start", {
            "numbers": [1, added], "topic_id": "mixed-clock", "stage_id": "build",
            "clock": {"lane": "agent-b", "work_class": "core", "source": self.assignment, "forecasts": [
                {"kind": "forecast", "id": "mixed-live", "milestone": "live", "anchor": "build",
                 "deadline_ms": deadline, "reason": "An explicit estimate for both items", "source": self.lane_source}
            ]}}, {"workspace_id": "w1"}))
        forecasts = [self.first_release_forecast(number) for number in (1, added)]
        self.assertEqual(forecasts, [first + 45 * 60000, deadline])

    def test_a_later_build_anchored_forecast_never_fills_missing_original_or_wins_the_denominator(self):
        self.bind()
        self.now += 1000
        self.forecast()
        self.now += 1000
        self.live()
        clock = self.clock()["clock"]
        self.assertEqual(clock["estimate_status"], "provided")
        self.assertIsNone(clock["original_live_prediction"])
        self.assertFalse(clock["forecasts"][0]["at_build"])
        counts = self.cohort()["counts"]
        self.assertEqual((counts["completed"], counts["prediction_eligible"], counts["prediction_scored"], counts["missing_original_prediction"]), (1, 1, 0, 1))
        self.assertEqual(counts["prediction_within_target"], 0)

    def test_coordinator_cannot_invent_the_lanes_build_entry_forecast_from_its_own_words(self):
        self.build_topic("bad-estimate")
        self.add("No invented estimate", section="now", size="small")
        result = self.command("pipeline.piece_start", {
            "numbers": [2], "topic_id": "bad-estimate", "stage_id": "build",
            "clock": {"lane": "agent-b", "work_class": "core", "source": self.assignment, "forecasts": [
                {"kind": "forecast", "id": "invented", "milestone": "live", "anchor": "build", "deadline_ms": self.now+60000,
                 "reason": "Coordinator substitute", "source": self.assignment}]}}, {"workspace_id": "w1"})
        self.rejected(result, "INVALID_CLOCK_SOURCE")
        self.assertEqual(self.sql("SELECT count(*) FROM pipeline_pieces WHERE topic_id='bad-estimate'"), [(0,)])

    def test_resumed_segments_and_stage_rounds_keep_the_first_machine_build(self):
        self.bind()
        start = self.now
        self.committed(self.event("segment", id="source-one", mode="source", start_ms=start))
        self.now += 60000
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "review", "left_outcome": "passed"}, {"piece_id": self.piece}, {"piece_revision": self.item(1)["piece"]["version"]}))
        self.now += 60000
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "build", "round": 2, "left_outcome": "passed"}, {"piece_id": self.piece}, {"piece_revision": self.item(1)["piece"]["version"]}))
        self.committed(self.event("segment", id="source-resume", mode="resume", start_ms=self.now))
        self.forecast(id="resumed", milestone="push", anchor="source-resume")
        clock = self.clock()
        self.assertEqual(clock["clock"]["first_build"]["entered_ms"], start)
        self.assertEqual(clock["clock"]["elapsed_since_build_ms"], 120000)
        self.assertEqual(clock["clock"]["forecasts"][0]["anchor"]["ms"], self.now)
        self.assertEqual([s["mode"] for s in clock["record"]["segments"]], ["source", "resume"])

    def test_late_push_receipt_keeps_occurrence_observation_and_recording_separate(self):
        self.bind()
        start = self.now
        self.now += 20000
        self.push(occurred=start+5000)
        self.now += 20000
        self.push(id="push-two", head="5"*40)
        self.now += 10000
        self.live()
        clock = self.clock()["clock"]
        self.assertEqual(clock["build_to_push_ms"], 5000)
        self.assertEqual(clock["push_to_live_ms"], 45000)
        self.assertEqual(clock["first_push"]["recorded_ms"], start+20000)
        self.assertEqual(clock["first_push"]["receipt"]["observed_ms"], start+20000)
        self.assertEqual(clock["first_push"]["head"], "4"*40)

    def test_a_wall_clock_rollback_on_resume_cannot_replace_the_first_build_event(self):
        self.bind()
        original = self.clock()["clock"]["first_build"]
        self.now += 1000
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "review", "left_outcome": "passed"},
                                   {"piece_id": self.piece}, {"piece_revision": self.item(1)["piece"]["version"]}))
        # Real public stage entry under an earlier wall reading; no immutable
        # row is edited and no private record is fabricated.
        self.now = original["entered_ms"]-1000
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "build", "round": 2, "left_outcome": "passed"},
                                   {"piece_id": self.piece}, {"piece_revision": self.item(1)["piece"]["version"]}))
        self.now = original["entered_ms"]+2000
        self.assertEqual(self.clock()["clock"]["first_build"], original)

    def test_a_verified_push_before_late_machine_build_is_retained_as_distinct_chronology(self):
        self.bind(work_class="core")
        build = self.now
        self.now += 2000
        self.push(occurred=build-5000)
        self.now += 1000
        self.live()
        clock = self.clock()["clock"]
        self.assertEqual(clock["first_build"]["entered_ms"], build)
        self.assertEqual(clock["first_push"]["occurred_ms"], build-5000)
        self.assertEqual(clock["build_to_push_ms"], -5000)
        self.assertTrue(clock["push_precedes_build"])
        self.assertEqual(clock["first_push"]["recorded_ms"], build+2000)

    def test_push_or_an_unrelated_release_cannot_mark_the_live_prediction_achieved(self):
        self.bind()
        self.forecast()
        self.push()
        self.now += 1000
        self.live(numbers=(99,))
        self.assertEqual(self.clock()["clock"]["forecasts"][0]["status"], "unfinished")
        self.live(numbers=(1,), number=2)
        self.assertEqual(self.clock()["clock"]["forecasts"][0]["status"], "achieved")

    def test_a_prior_release_is_reconciled_by_exact_number_without_backfilling_from_a_message(self):
        self.bind()
        self.now += 1000
        record = self.live()
        self.sql("SELECT number FROM releases WHERE number=1")
        # Model a release predating this capability by removing only its derived
        # exact-key index in this isolated store; immutable releases stay intact.
        import sqlite3
        with sqlite3.connect(str(self.path)) as db:
            db.execute("DELETE FROM metadata WHERE key='piece_clock.v1:live:1'")
        self.assertIsNone(self.clock()["clock"]["first_live"])
        self.rejected(self.event("release", release=1), "FORBIDDEN")
        self.committed(self.event("release", actor="agent-a", release=1, source=self.assignment))
        self.assertEqual(self.clock()["clock"]["first_live"]["recorded_ms"], record["release"]["recorded_ms"])

    def test_interval_unions_preserve_overlaps_and_unclassified_time(self):
        self.bind()
        start = self.now
        self.now += 20000
        for id, phase, a, b in (("write", "writing", 0, 15000), ("fix", "repair", 5000, 12000), ("test-1", "test", 8000, 10000), ("hold", "wait", 0, 18000)):
            fields = {"imposed_by": "agent-a", "rule": "named fixture hold"} if phase == "wait" else {}
            self.committed(self.event("interval", id=id, phase=phase, start_ms=start+a, end_ms=start+b, terminal="complete", **fields))
        total = self.clock()["clock"]["timings"]
        self.assertEqual([total[k] for k in ("writing_ms", "repair_ms", "test_ms", "wait_ms")], [15000, 7000, 2000, 18000])
        self.assertEqual((total["classified_ms"], total["overlap_excess_ms"], total["unclassified_ms"]), (18000, 24000, 2000))
        self.assertFalse(self.clock()["clock"]["stage_chronology_is_labor"])

    def test_interrupted_attempt_remains_open_and_its_final_failure_cannot_be_replaced_with_pass(self):
        self.bind()
        start = self.now
        self.committed(self.event("interval", id="physical-1", phase="test", start_ms=start, end_ms=None))
        self.now += 2000
        self.assertEqual(self.clock()["clock"]["timings"]["incomplete_attempts"], ["physical-1"])
        self.committed(self.event("interval", id="physical-1", phase="test", start_ms=start, end_ms=self.now, terminal="cancelled"))
        self.rejected(self.event("interval", id="physical-1", phase="test", start_ms=start, end_ms=self.now, terminal="passed"), "CLOCK_EVENT_EXISTS")
        self.assertEqual(self.clock()["record"]["intervals"][0]["terminal"], "cancelled")

    def test_small_page_target_is_separate_from_core_and_cohort_window_is_explicit(self):
        self.bind(work_class="core")
        self.now += 60000
        self.live()
        cohort = self.cohort()
        self.assertEqual(cohort["counts"]["completed"], 1)
        self.assertEqual(cohort["counts"]["small_page_eligible"], 0)
        self.assertEqual(cohort["worst"]["piece_id"], self.piece)
        self.assertEqual(cohort["cohort"]["selection"], "explicit_pieces")
        self.assertEqual(self.cohort(until_ms=self.now)["counts"]["completed"], 0)
        self.assertEqual(self.cohort(work_class="page")["items"], [])

    def test_slip_is_strictly_over_one_hour_and_emitted_once_across_restart_and_revision(self):
        self.bind()
        deadline = self.now+1000
        self.forecast(deadline=deadline)
        self.now = deadline+3600000
        self.store.settle_health_due(self.now)
        self.assertEqual(self.notices(), [])
        self.now += 1
        self.store.settle_health_due(self.now)
        self.assertEqual(len(self.notices()), 1)
        self.assertEqual(json.loads(self.notices()[0][2]), ["owner"])
        self.store = Store(self.path, "test-instance", expected_binding=self.binding)
        self.committed(self.event("revise", id="live-one", deadline_ms=self.now+1000, reason="Revised after original slip"))
        self.now += 7200000
        self.store.settle_health_due(self.now)
        self.assertEqual(len(self.notices()), 1)
        self.assertEqual(self.clock()["record"]["forecasts"][0]["notice"]["message_id"], self.notices()[0][0])

    def test_applied_publication_failure_rolls_back_the_message_then_restoration_publishes_once(self):
        self.bind()
        deadline = self.now+1000
        self.forecast(deadline=deadline)
        self.now = deadline+3600001
        publish = self.store._publish
        applied = []
        def fail_after_mutation(*args, **kwargs):
            result = publish(*args, **kwargs)
            if args[1] == "theseus" and args[4]["body"].startswith("Forecast for piece"):
                applied.append(result[0]["message_id"])
                raise Refusal("CLOCK_TEST_AFTER_PUBLICATION", "Applied isolated publication fault")
            return result
        with mock.patch.object(self.store, "_publish", side_effect=fail_after_mutation):
            self.store.settle_health_due(self.now)
        self.assertEqual(len(applied), 1, "the fault follows a real inserted message/delivery")
        self.assertEqual(self.notices(), [], "the whole notice and delivery effect rolled back")
        self.assertEqual(self.clock()["record"]["forecasts"][0]["notice_error"]["code"], "CLOCK_TEST_AFTER_PUBLICATION")
        self.now += 60000
        self.store = Store(self.path, "test-instance", expected_binding=self.binding)
        self.store.settle_health_due(self.now)
        self.assertEqual(len(self.notices()), 1)
        self.assertIsNotNone(self.clock()["record"]["forecasts"][0]["notice"])

    def test_linked_previously_communicated_slip_prevents_an_automatic_duplicate(self):
        self.bind()
        deadline = self.now+1000
        self.forecast(deadline=deadline)
        said = self.post("The original forecast slipped; current cause retained.", actor="agent-b", addressees=["owner"], intent="tell")
        self.committed(self.event("notice_link", id="live-one", message_id=said, reason="Already communicated original slip"))
        self.now = deadline+7200000
        self.store.settle_health_due(self.now)
        self.assertEqual(self.notices(), [])
        self.assertEqual(self.clock()["record"]["forecasts"][0]["notice"]["message_id"], said)

    def test_clock_reads_are_exact_key_scoped_and_schema_does_not_change(self):
        before = self.sql("SELECT name,sql FROM sqlite_master ORDER BY name")
        self.bind()
        import aim_next.store as storage
        original, trace = storage._connect, []
        def traced(*args, **kwargs):
            db, settings = original(*args, **kwargs)
            db.set_trace_callback(trace.append)
            return db, settings
        with mock.patch.object(storage, "_connect", side_effect=traced):
            self.clock()
        metadata = [q for q in trace if "FROM metadata" in q]
        self.assertTrue(metadata)
        self.assertTrue(all("WHERE key" in q for q in metadata), metadata)
        self.assertFalse(any("FROM releases" in q and "WHERE number=" not in q for q in trace), trace)
        self.assertEqual(self.sql("SELECT name,sql FROM sqlite_master ORDER BY name"), before)
        self.assertEqual(self.sql("SELECT value FROM metadata WHERE key='schema_version'"), [(storage.SCHEMA_VERSION,)])

    def cli(self, *args, actor="agent-b"):
        from aim_next.cli import main
        profile = Path(self.temp.name).resolve() / (actor + "-clock.json")
        if not profile.exists():
            write_profile(profile, str(self.path.resolve()), "test-instance", actor, binding=self.binding)
        out, err = io.StringIO(), io.StringIO()
        result = main(["--profile", str(profile)] + list(args), stdin=io.BytesIO(), stdout=out, stderr=err)
        return result, out.getvalue(), err.getvalue()

    def test_cli_records_reads_and_predictions_use_the_same_core_contract(self):
        event = Path(self.temp.name) / "lane-event.json"
        event.write_text(json.dumps({"kind": "lane", "lane": "agent-b", "work_class": "core", "source": self.assignment}))
        result, out, err = self.cli("clock-record", self.piece, "--expected", "0", str(event), actor="owner")
        self.assertEqual((result, err), (0, ""), out)
        self.assertIn("recorded clock revision1", out)
        code, out, err = self.cli("clock", self.piece)
        self.assertEqual((code, err), (0, ""))
        self.assertIn("no estimate yet", out)
        self.assertIn("lane agent-b", out)
        code, out, err = self.cli("predictions", "w1", "--pieces", self.piece)
        self.assertEqual((code, err), (0, ""))
        self.assertIn("Explicit cohort", out)
        self.assertNotIn("median", out.lower())

    def test_clock_run_records_actual_child_effect_and_never_relaunches_the_same_physical_attempt(self):
        self.bind()
        marker = Path(self.temp.name) / "child-effect.txt"
        code = "from pathlib import Path\np=Path(%r)\np.write_text((p.read_text() if p.exists() else '')+'ran\\n')\n" % str(marker)
        args = ("clock-run", self.piece, "--attempt", "physical-child", "--source", self.lane_source["id"], "--source-revision", "1", "--argv", json.dumps([sys.executable, "-I", "-c", code]))
        with mock.patch("aim_next.cli_clock._ms", side_effect=lambda: self.now):
            status, out, err = self.cli(*args)
        self.assertEqual((status, err), (0, ""), out)
        self.assertEqual(marker.read_text(), "ran\n")
        self.assertEqual(self.clock()["record"]["intervals"][0]["terminal"], "exit:0")
        status, _, err = self.cli(*args)
        self.assertEqual(status, 2)
        self.assertIn("CLOCK_EVENT_EXISTS", err)
        self.assertEqual(marker.read_text(), "ran\n", "the same physical attempt did not run twice")

    def test_clock_source_rejects_future_and_stale_revisions_without_mutating(self):
        self.bind()
        before = self.clock()["record"]
        future = dict(self.lane_source, revision=999)
        self.rejected(self.event("segment", source=future, id="forged", mode="source", start_ms=self.now), "INVALID_CLOCK_SOURCE")
        self.assertEqual(self.clock()["record"], before)
        self.committed(self.command("message.edit", {"body": "My revised estimate source"},
                                   {"message_id": self.lane_source["id"]}, {"message_revision": 1}, actor="agent-b"))
        self.rejected(self.event("segment", id="stale-source", mode="source", start_ms=self.now), "INVALID_CLOCK_SOURCE")
        current = dict(self.lane_source, revision=2)
        self.committed(self.event("segment", source=current, id="current-source", mode="source", start_ms=self.now))
        self.assertEqual(self.clock()["record"]["segments"][0]["source"], current)

    def test_actual_live_without_a_build_stays_completed_with_a_missing_build_metric(self):
        self.build_topic("review-only")
        self.add("Missing historical Build", section="now", size="small")
        review = self.committed(self.command("pipeline.piece_start", {
            "numbers": [2], "topic_id": "review-only", "stage_id": "review"}, {"workspace_id": "w1"}))["piece_id"]
        self.now += 1000
        self.live(numbers=(2,))
        clock = self.clock(piece=review)["clock"]
        self.assertIsNone(clock["first_build"])
        self.assertEqual(clock["first_live"]["release"], 1)
        self.assertIsNone(clock["build_to_live_ms"])
        counts = self.cohort([review])["counts"]
        self.assertEqual((counts["completed"], counts["eligible"], counts["missing_build"]), (1, 0, 1))

    def test_restart_after_late_completion_keeps_one_notice_with_actual_elapsed(self):
        self.bind()
        start = self.now
        deadline = start+1000
        self.forecast(deadline=deadline)
        self.now = deadline+3600001
        # The actual release commits while notice settling is unavailable.
        with mock.patch.object(self.store, "_clock_settle_due", return_value=False):
            self.live()
        self.assertEqual(self.notices(), [])
        actual = self.now
        self.now += 7200000
        self.store = Store(self.path, "test-instance", expected_binding=self.binding)
        self.store.settle_health_due(self.now)
        self.assertEqual(len(self.notices()), 1)
        self.assertIn("was more than one hour late", self.notices()[0][1])
        self.assertIn(str(actual-start)+"ms", self.notices()[0][1])
        self.assertEqual(self.clock()["clock"]["first_live"]["occurred_ms"], actual)
        self.store = Store(self.path, "test-instance", expected_binding=self.binding)
        self.now += 60000
        self.store.settle_health_due(self.now)
        self.assertEqual(len(self.notices()), 1)

    def test_timely_push_and_live_do_not_send_slips_on_a_later_restart(self):
        self.bind()
        deadline = self.now+1000
        self.forecast(id="timely-live", deadline=deadline)
        self.forecast(id="timely-push", milestone="push", deadline=deadline)
        self.now = deadline+3600000
        self.push()
        self.live()
        self.now += 7200000
        self.store = Store(self.path, "test-instance", expected_binding=self.binding)
        self.store.settle_health_due(self.now)
        self.assertEqual(self.notices(), [])
        self.assertEqual([f["status"] for f in self.clock()["clock"]["forecasts"]], ["achieved", "achieved"])

    def test_invalid_event_and_cohort_types_refuse_before_any_clock_mutation(self):
        self.bind()
        before = self.clock()["record"]
        self.rejected(self.event([], id="bad"), "INVALID_ARGUMENT")
        result = self.store.view("owner", "pipeline_predictions", {"workspace_id": "w1", "piece_ids": [{}]})
        self.assertEqual(result["error"]["code"], "INVALID_ARGUMENT")
        self.assertEqual(self.clock()["record"], before)


class FreeLaneCase(steering.PipelineCase):
    def setUp(self):
        super().setUp()
        self.committed(self.on(ships_in_releases=True))
        self.stages({"stage_id": "build", "name": "Build"}, {"stage_id": "review", "name": "Review"})
        self.build_topic("first-build")
        self.build_topic("second-build")
        self.source = {"kind": "message", "id": self.post("Assign the next independent build"), "revision": 1}

    def start_next(self, item, *, actor="agent-a", source=None, topic="first-build"):
        return self.command("pipeline.piece_start", {
            "numbers": [item], "topic_id": topic, "stage_id": "build", "size": "small", "take_next": True,
            "clock": {"lane": "agent-b", "work_class": "core", "source": source or self.source, "forecasts": []},
        }, {"workspace_id": "w1"}, actor=actor)

    def test_free_lane_skips_only_unfinished_prerequisites_and_records_why(self):
        dependency = self.add("Prerequisite", section="later")
        blocked = self.add("Waiting first", needs=[dependency])
        ready = self.add("First independent item")
        following = self.add("Second independent item")
        self.rejected(self.move(ready, actor="agent-a", section="now"), "OWNER_PLACED")
        refused = self.start_next(following)
        self.rejected(refused, "NEXT_ITEM_REQUIRED")
        self.assertIn(f"item {ready}", refused["error"]["message"])
        self.rejected(self.start_next(ready, actor="agent-b"), "FORBIDDEN")
        started = self.committed(self.start_next(ready))
        self.assertEqual(started["clock"]["lane"], "agent-b")
        self.assertEqual(started["lane_advance"], {"lane": "agent-b", "passed": [
            {"number": blocked, "unfinished_needs": [dependency]},
        ]})
        self.assertEqual(self.item(ready)["events"][-1]["payload"]["lane_advance"], started["lane_advance"])
        self.assertEqual(self.section("next"), [blocked, following])
        self.rejected(self.start_next(following, topic="second-build"), "LANE_BUSY")
        self.assertEqual(self.section("next"), [blocked, following])
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "review", "left_outcome": "passed"},
                                    {"piece_id": started["piece_id"]}, actor="agent-a"))
        second = self.committed(self.start_next(following, topic="second-build"))
        self.assertEqual(second["clock"]["lane"], "agent-b")

    def test_cli_takes_an_earlier_item_once_its_recorded_prerequisite_ships(self):
        from aim_next.cli import main

        path = Path(self.temp.name)
        for actor in ("owner", "agent-a"):
            write_profile(path / f"{actor}.json", str(self.path.resolve()), "test-instance",
                          actor, binding=self.binding)

        def call(actor, *args):
            out, err = io.StringIO(), io.StringIO()
            status = main(["--profile", str(path / f"{actor}.json"), *args],
                          stdin=io.BytesIO(), stdout=out, stderr=err)
            return status, out.getvalue(), err.getvalue()

        prerequisite = self.add("Prerequisite", section="later")
        status, out, err = call("owner", "add", "w1", "--title", "Wait first", "--size", "small",
                                "--section", "next", "--needs", str(prerequisite),
                                "--note", "Test item", "Wait for the first change to ship")
        self.assertEqual((status, err), (0, ""), out)
        waiting, = self.section("next")
        later = self.add("Later independent")
        clock = path / "initial-clock.json"
        clock.write_text(json.dumps({"lane": "agent-b", "work_class": "core",
                                     "source": self.source, "forecasts": []}))
        start = ("piece", "w1", str(waiting), "--topic", "first-build", "--stage", "build",
                 "--take-next", "--clock", str(clock))
        status, _, err = call("agent-a", *start)
        self.assertEqual(status, 2)
        self.assertIn(f"NEXT_ITEM_REQUIRED: Take item {later}", err)
        self.store.record_release({"release": 1, "commit": "a" * 40, "items": [prerequisite],
                                   "source": "backfill", "deployed_at": "2026-11-06T05:28:35-08:00"})
        status, out, err = call("agent-a", *start)
        self.assertEqual((status, err), (0, ""), out)
        self.assertIn(f"with {waiting} in build", out)
        self.assertEqual(self.section("next"), [later])
        self.assertEqual(self.item(waiting)["events"][-1]["payload"]["lane_advance"],
                         {"lane": "agent-b", "passed": []})

    def test_advance_rolls_back_if_the_lane_cannot_be_bound(self):
        dependency = self.add("Prerequisite", section="later")
        blocked = self.add("Waiting first", needs=[dependency])
        ready = self.add("First independent item")
        before = self.item(ready)
        self.rejected(self.start_next(ready, source=dict(self.source, revision=100)), "INVALID_CLOCK_SOURCE")
        self.assertEqual(self.section("next"), [blocked, ready])
        self.assertEqual(self.item(ready)["events"], before["events"])
        self.assertIsNone(self.item(ready)["piece"])


if __name__ == "__main__":
    unittest.main()
