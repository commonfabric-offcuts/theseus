from __future__ import annotations

from contextlib import contextmanager
from datetime import datetime, timezone
from io import BytesIO, StringIO
import json
from pathlib import Path
from unittest.mock import patch

from aim_next import audit_handoff, cli, speed_checks
from aim_next.profile import write_profile
import test_piece_clock_1199 as clock_fixture
from test_pipeline_steering import PipelineCase


DAY = "2026-03-08"
MIDNIGHT = int(datetime(2026, 3, 8, 8, tzinfo=timezone.utc).timestamp() * 1000)
MINUTE = 60_000
STARTUP_TIMINGS = {
    "speed-window-card": 200, "speed-cold-card": 100, "speed-switch-card": 80,
    "speed-cold-ready": 28, "speed-outcome-card": 196, "speed-reader-body": 96,
    "speed-topic-link": 156,
}


class PipelineReportCase(PipelineCase):
    event = clock_fixture.ClockCase.event
    bind = clock_fixture.ClockCase.bind
    clock = clock_fixture.ClockCase.clock
    forecast = clock_fixture.ClockCase.forecast
    push = clock_fixture.ClockCase.push
    live = clock_fixture.ClockCase.live

    def setUp(self):
        super().setUp()
        self.at(-60)
        for module in ("audit_handoff", "delivery", "pipeline", "conversation", "store", "piece_clock"):
            change = patch("aim_next.%s._now_ms" % module, side_effect=lambda: self.now)
            change.start()
            self.addCleanup(change.stop)
        self.committed(self.on(ships_in_releases=True))
        self.stages({"stage_id": "build", "name": "Build", "rounds": "split"},
                    {"stage_id": "wait", "name": "Wait to combine"},
                    {"stage_id": "review", "name": "Review"})
        self.assignment = {"kind": "message", "id": self.post("Assign daily report fixture"), "revision": 1}
        self.lane_source = {"kind": "message", "id": self.post("Forecast for the fixture", actor="agent-b"), "revision": 1}
        self.profile = Path(self.temp.name).resolve() / "report-agent.json"
        write_profile(self.profile, str(self.path.resolve()), "test-instance", "agent-b", binding=self.binding)

    def at(self, minutes):
        self.now = MIDNIGHT + minutes * MINUTE

    def start(self, title, *, needs=(), stage="build"):
        item = self.add(title, size="small", section="now", needs=list(needs))
        topic = f"report-work-{item}"
        self.build_topic(topic)
        piece = self.committed(self.command("pipeline.piece_start", {
            "numbers": [item], "topic_id": topic, "stage_id": stage,
        }, {"workspace_id": "w1"}))["piece_id"]
        return item, piece

    def wait(self, piece):
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "wait", "left_outcome": "passed"},
                                    {"piece_id": piece}))

    def audit_window(self, minute, opened):
        self.at(minute)
        target = {"workspace_id": "w1"}
        current = self.store.view("owner", "pipeline_audit_window", target)
        return self.committed(self.command("pipeline.audit_window_set", {"open": opened}, target,
                                           {"audit_window_revision": current["revision"]}))

    def report(self, day=DAY, actor="agent-b", workspace="w1", **fields):
        return self.store.view(actor, "pipeline_report", {"day": day, "workspace_id": workspace, **fields})

    def invoke(self, *flags, window=None):
        output, error = StringIO(), StringIO()
        args = ["--profile", str(self.profile), *flags, "pipeline-report", "w1", "--day", DAY]
        if window is not None:
            args.extend(["--window", window])
        code = cli.main(args, stdin=BytesIO(), stdout=output, stderr=error)
        self.assertEqual(code, 0, (output.getvalue(), error.getvalue()))
        return output.getvalue()

    def startup_run(self, number, minute, *, load=1, drift=0, missing=None, zero=None):
        values = {check: value * load for check, value in STARTUP_TIMINGS.items()}
        values["speed-window-card"] += drift
        if zero is not None:
            values[zero] = 0
        readings = [{"check_id": check, "result": "measured", "value": value, "words": "Recorded timing"}
                    for check, value in values.items() if check != missing]
        return {"commit": f"{number:040x}", "started_at": MIDNIGHT + minute * MINUTE,
                "finished_at": MIDNIGHT + minute * MINUTE + 1000,
                "tools": {}, "steps": [], "readings": readings}

    def startup_history(self, shifts, *, missing=None, zero_at=()):
        target = {"workspace_id": "w1"}
        for check in speed_checks.definitions():
            if check["check_id"] in STARTUP_TIMINGS:
                revision = self.store.view("owner", "outcome_checks", target)["relevant_versions"]["checks"]
                self.committed(self.command("check.define", {"check": check}, target,
                                            {"checks_revision": revision}, actor="agent-a"))
        for number in range(1, 13):
            minute = number - 8
            recent = number >= 9
            run = self.startup_run(number, minute, load=1.25 if recent else 1,
                                   drift=shifts[number - 9] if recent else 0,
                                   missing=missing if number == 12 else None,
                                   zero="speed-cold-ready" if number in zero_at else None)
            self.store.record_checks(dict(run, outcome="w1"), "agent-b")
            deployed = datetime.fromtimestamp((run["finished_at"] + 1000) / 1000, timezone.utc)
            self.store.record_release({"release": number, "commit": run["commit"],
                                       "deployed_at": deployed.isoformat(), "items": [], "source": "backfill"})

    def test_startup_report_warns_with_the_residual_difference_ranges_and_standard_error(self):
        self.startup_history([12, 14, 16, 18])
        # Even a newer base rerun or unshipped candidate belongs to no landing in the report.
        base = self.startup_run(12, 4, drift=100)
        base["started_at"] += 500
        base["finished_at"] += 500
        self.store.record_checks(dict(self.startup_run(13, 6, drift=100), outcome="w1",
                                      base=base), "agent-b")
        # A same-commit restart inside the report window must not replace the deployment readings.
        self.store.record_checks(dict(self.startup_run(12, 7, drift=100), outcome="w1"), "agent-b")
        window = "00:00-00:10"
        report = self.report(window=window)
        drift = report["speed_window_card_drift"]
        self.assertEqual(drift["status"], "warning")
        self.assertEqual(drift["threshold_ms"], 10)
        self.assertEqual(drift["drift_ms"], 15)
        self.assertAlmostEqual(drift["standard_error_ms"], (5 / 3) ** 0.5)
        self.assertEqual(drift["recent"], {"first_release": 9, "last_release": 12, "count": 4,
                                           "mean_residual_ms": 15})
        self.assertEqual(drift["baseline"], {"first_release": 1, "last_release": 8, "count": 8,
                                             "mean_residual_ms": 0})
        self.assertEqual(json.loads(self.invoke("--json", window=window)), report)
        text = self.invoke(window=window)
        self.assertIn("WARNING · Load-adjusted speed-window-card drift +15.00 ms", text)
        self.assertIn("SE 1.29 ms · R9–R12 (4 measured) vs R1–R8 (8 measured)", text)
        earlier = self.report(window="00:00-00:04")["speed_window_card_drift"]
        self.assertEqual((earlier["recent"]["last_release"], earlier["baseline"]["count"]), (11, 7))

    def test_shared_slowdown_does_not_warn(self):
        self.startup_history([0, 0, 0, 0])
        drift = self.report()["speed_window_card_drift"]
        self.assertEqual((drift["status"], drift["drift_ms"]), ("ok", 0))
        self.assertNotIn("WARNING", self.invoke())

    def test_a_ten_ms_residual_warns(self):
        self.startup_history([10, 10, 10, 10])
        drift = self.report()["speed_window_card_drift"]
        self.assertEqual((drift["status"], drift["drift_ms"]), ("warning", 10))

    def test_zero_ms_counts_as_a_measurement(self):
        self.startup_history([15, 15, 15, 15], zero_at=(12,))
        drift = self.report()["speed_window_card_drift"]
        self.assertEqual((drift["status"], drift["recent"]["count"]), ("warning", 4))

    def test_zero_companion_median_cannot_supply_a_reference_scale(self):
        self.startup_history([15, 15, 15, 15], zero_at=range(1, 9))
        drift = self.report()["speed_window_card_drift"]
        self.assertEqual((drift["status"], drift["baseline"]["count"]), ("insufficient_data", 8))

    def test_missing_recent_companion_does_not_pull_a_baseline_release_into_recent(self):
        self.startup_history([15, 15, 15, 15], missing="speed-topic-link")
        drift = self.report()["speed_window_card_drift"]
        self.assertEqual((drift["status"], drift["drift_ms"], drift["standard_error_ms"]),
                         ("insufficient_data", None, None))
        self.assertEqual((drift["recent"]["count"], drift["baseline"]["count"]), (3, 8))
        self.assertIn("Load-adjusted speed-window-card drift · insufficient data", self.invoke())
        self.committed(self.on(ships_in_releases=False))
        self.assertNotIn("speed_window_card_drift", self.report())

    def test_populated_report_matches_transition_times_and_forecast_receipts(self):
        self.at(-30)
        prerequisite, first = self.start("Prerequisite")
        self.at(-5)
        self.live(numbers=(), number=1)
        self.at(5)
        item, self.piece = self.start("Started on approved source", needs=[prerequisite])
        self.bind()
        self.forecast("push", "push", deadline=MIDNIGHT + 8 * MINUTE)
        self.forecast("live", "live", deadline=MIDNIGHT + 34 * MINUTE)
        self.at(7)
        self.committed(self.event("revise", id="push", deadline_ms=MIDNIGHT + 11 * MINUTE,
                                  reason="Updated before push"))
        self.at(10)
        self.push()
        self.wait(first)
        self.at(12)
        self.committed(self.event("revise", id="push", deadline_ms=MIDNIGHT + 20 * MINUTE,
                                  reason="Entered after the actual push"))
        self.at(15)
        self.live(numbers=(prerequisite,), number=2)
        self.wait(self.piece)
        self.at(20)
        follower, follower_piece = self.start("Started after the release", needs=[prerequisite])
        self.start("Started directly in Review", stage="review")
        self.at(25)
        self.committed(self.edit(follower, needs=[item]))
        self.at(40)
        self.live(numbers=(item,), number=3)
        self.at(23 * 60)
        tomorrow, _ = self.start("Next day's work")
        self.live(numbers=(tomorrow,), number=4)

        before = {name: self.sql("SELECT * FROM " + name) for name in
                  ("pipeline_facts", "pipeline_stage_entries", "releases", "operations")}
        result = self.report()
        self.assertNotIn("error", result, result)
        self.assertEqual((result["start_ms"], result["end_ms"]), (MIDNIGHT, MIDNIGHT + 23 * 60 * MINUTE))
        self.assertEqual(result["counts"], {
            "shipped_items": 2, "wait_arrivals": 2, "build_starts": 2, "forecasts_scored": 2,
            "original_forecast_misses": 2, "latest_forecast_misses": 1,
        })
        self.assertEqual([(row["release"], row["items"]) for row in result["shipments"]],
                         [(2, [prerequisite]), (3, [item])])
        self.assertEqual([(row["piece_id"], row["items"]) for row in result["wait_arrivals"]],
                         [(first, [prerequisite]), (self.piece, [item])])
        starts = result["build_starts"]
        self.assertEqual([(row["piece_id"], row["live_release"]) for row in starts],
                         [(self.piece, 1), (follower_piece, 2)])
        self.assertEqual([(row["items"][0]["number"], row["items"][0]["start_minus_ready_ms"]) for row in starts],
                         [(item, -10 * MINUTE), (follower, 5 * MINUTE)])
        self.assertEqual([row["items"][0]["requires"] for row in starts],
                         [[{"number": prerequisite, "release": 2, "deployed_ms": MIDNIGHT + 15 * MINUTE}]] * 2)
        stages = {row["stage_id"]: (row["count"], row["median_ms"], row["worst_ms"]) for row in result["stages"]}
        self.assertEqual(stages, {"build": (2, 25 * MINUTE, 40 * MINUTE), "wait": (2, 15 * MINUTE, 25 * MINUTE),
                                  "review": (0, 0, 0)})
        self.assertEqual([(row["milestone"], row["original_error_ms"], row["latest_error_ms"])
                          for row in result["forecasts"]], [("push", 2 * MINUTE, -MINUTE), ("live", 6 * MINUTE, 6 * MINUTE)])
        self.assertEqual(self.report(), result)
        self.assertEqual(json.loads(self.invoke("--json")), result)
        plain = self.invoke()
        self.assertIn("Shipped 2 items", plain)
        self.assertIn("median 25.00 min", plain)
        self.assertIn("original 2026-03-08 00:08:00 PST", plain)
        self.assertIn("2 original misses · 1 latest misses", plain)
        self.assertEqual(before, {name: self.sql("SELECT * FROM " + name) for name in before})

    def test_empty_day_access_and_date_validation(self):
        result = self.report()
        self.assertNotIn("error", result, result)
        self.assertTrue(all(count == 0 for count in result["counts"].values()))
        self.assertEqual([result[key] for key in ("shipments", "wait_arrivals", "build_starts", "forecasts")], [[]] * 4)
        self.assertTrue(all((row["count"], row["median_ms"], row["worst_ms"]) == (0, 0, 0) for row in result["stages"]))
        self.assertEqual(self.report(), result)
        self.rejected(self.report(actor="outsider"), "FORBIDDEN")
        self.rejected(self.report(day="2026-3-8"), "INVALID_ARGUMENT")

    def test_window_keeps_lifetime_wait_and_cycle_history_and_splits_stage_time(self):
        self.at(-35)
        old, old_piece = self.start("Started before the window")
        self.at(-20)
        self.wait(old_piece)
        self.at(5)
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "review", "left_outcome": "passed"},
                                    {"piece_id": old_piece}))
        self.audit_window(5, True)
        self.at(10)
        fresh, fresh_piece = self.start("Started at the inclusive lower bound")
        self.audit_window(15, False)
        self.at(16)
        self.wait(old_piece)
        self.at(20)
        self.wait(fresh_piece)
        self.audit_window(20, True)
        self.audit_window(20, False)
        self.audit_window(20, True)
        self.audit_window(25, False)
        self.audit_window(29, True)
        self.at(30)
        self.live(numbers=(fresh,), number=1)
        self.at(35)
        self.live(numbers=(old,), number=2)
        self.at(40)
        self.start("Started at the exclusive upper bound")

        result = self.report(window="00:10-00:40")
        self.assertEqual((result["start_ms"], result["end_ms"]), (MIDNIGHT + 10 * MINUTE, MIDNIGHT + 40 * MINUTE))
        self.assertEqual([row["items"] for row in result["shipments"]], [[fresh], [old]])
        self.assertEqual(result["counts"]["build_starts"], 1)
        self.assertEqual(result["counts"]["wait_arrivals"], 2)
        self.assertEqual(result["first_wait_arrivals"], [{"number": fresh, "entered_ms": MIDNIGHT + 20 * MINUTE}])
        splits = {row["stage_id"]: (row["inside_audit_ms"], row["outside_audit_ms"]) for row in result["stages"]}
        self.assertEqual(splits, {"build": (5 * MINUTE, 5 * MINUTE), "wait": (17 * MINUTE, 12 * MINUTE),
                                  "review": (10 * MINUTE, MINUTE)})
        self.assertEqual(result["build_to_live"], {
            "count": 1, "median_ms": 20 * MINUTE, "total_ms": 20 * MINUTE, "unrecorded_ms": 0,
            "stages": [{"stage_id": stage, "duration_ms": 10 * MINUTE, "share": 0.5} for stage in ("build", "wait")],
        })
        self.assertEqual(json.loads(self.invoke("--json", window="00:10-00:40")), result)
        plain = self.invoke(window="00:10-00:40")
        self.assertIn("First Wait arrivals 1", plain)
        self.assertIn("Build to Live · 1 item · median 20.00 min", plain)

    def assert_audit_close_survives_release_setting(self, workspace_id):
        self.at(0)
        _, piece = self.start("Build crossing the selected Audit slot")
        self.audit_window(10, True)
        close = self.audit_window(20, False)
        self.assertEqual(close.get("workspace_id"), workspace_id)
        self.committed(self.on(ships_in_releases=False))
        self.at(30)
        self.wait(piece)
        stage = next(row for row in self.report()["stages"] if row["stage_id"] == "build")
        self.assertEqual((stage["inside_audit_ms"], stage["outside_audit_ms"]), (10 * MINUTE, 20 * MINUTE))

    def test_audit_close_and_release_setting_at_the_same_time_keep_the_closed_interval(self):
        self.assert_audit_close_survives_release_setting("w1")

    @contextmanager
    def without_audit_workspace(self):
        original = type(self.store)._command_pipeline_audit_window_set
        save = audit_handoff._save

        def legacy(store, db, actor, envelope):
            result, affected = original(store, db, actor, envelope)
            result.pop("workspace_id")
            return result, affected

        def legacy_save(db, key, record):
            if key.startswith(audit_handoff.WINDOW):
                record = {field: value for field, value in record.items() if field != "workspace_id"}
            save(db, key, record)

        with patch.object(type(self.store), "_command_pipeline_audit_window_set", legacy), \
                patch.object(audit_handoff, "_save", legacy_save):
            yield

    def test_legacy_audit_close_at_the_release_setting_time_keeps_the_closed_interval(self):
        with self.without_audit_workspace():
            self.assert_audit_close_survives_release_setting(None)

    def open_legacy_audit_at_release_transfer(self):
        target = {"workspace_id": "alternate"}
        self.committed(self.command("workspace.create", {"id": "alternate", "title": "Alternate pipeline"}))
        self.at(0)
        _, piece = self.start("Build crossing legacy Audit window")
        with self.without_audit_workspace():
            opened = self.audit_window(10, True)
        self.committed(self.on(ships_in_releases=False))
        alternate = self.committed(self.command("pipeline.configure", {"enabled": True, "ships_in_releases": True},
                                                target, {"pipeline_revision": 0}))
        self.at(19)
        self.committed(self.command("pipeline.configure", {"enabled": True, "ships_in_releases": False},
                                    target, {"pipeline_revision": alternate["pipeline_revision"]}))
        self.committed(self.on(ships_in_releases=True))
        self.assertEqual(self.audit_window(19, True), opened)
        return piece

    def test_legacy_audit_open_at_a_release_transfer_can_be_attributed_by_its_close(self):
        piece = self.open_legacy_audit_at_release_transfer()
        self.assertEqual(self.audit_window(20, False)["workspace_id"], "w1")
        self.at(30)
        self.wait(piece)
        stage = next(row for row in self.report()["stages"] if row["stage_id"] == "build")
        self.assertEqual((stage["inside_audit_ms"], stage["outside_audit_ms"]), (10 * MINUTE, 20 * MINUTE))

    def test_short_window_matches_a_legacy_open_with_a_later_close(self):
        piece = self.open_legacy_audit_at_release_transfer()
        self.at(25)
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "review", "left_outcome": "passed"},
                                    {"piece_id": piece}))
        self.audit_window(30, False)

        for window in (None, "00:00-00:26"):
            with self.subTest(window=window):
                stage = next(row for row in self.report(window=window)["stages"] if row["stage_id"] == "build")
                self.assertEqual((stage["inside_audit_ms"], stage["outside_audit_ms"]), (15 * MINUTE, 10 * MINUTE))

    def test_window_is_local_and_accepts_the_next_midnight_only_as_the_end(self):
        self.assertEqual(self.report(window="00:00-24:00")["end_ms"], MIDNIGHT + 23 * 60 * MINUTE)
        for window in ("9:00-18:00", "18:00-09:00", "09:00-09:00", "09:00-24:01", "02:30-03:30", 17):
            with self.subTest(window=window):
                self.rejected(self.report(window=window), "INVALID_ARGUMENT")

    def test_other_pipelines_do_not_inherit_shared_release_item_numbers(self):
        self.at(5)
        item, _ = self.start("Release pipeline item")
        self.live(numbers=(item,), number=1)
        self.committed(self.command("workspace.create", {"id": "separate", "title": "Separate pipeline"}))
        self.committed(self.command("pipeline.configure", {"enabled": True}, {"workspace_id": "separate"},
                                    {"pipeline_revision": 0}))
        result = self.report(workspace="separate", actor="owner")
        self.assertNotIn("error", result, result)
        self.assertEqual(result["shipments"], [])
        self.assertEqual(result["counts"]["shipped_items"], 0)

    def test_plain_output_retains_a_valid_deadline_outside_the_calendar(self):
        self.at(5)
        _, self.piece = self.start("Distant forecast")
        self.bind()
        deadline = 1_000_000_000_000_000
        self.forecast("distant", "push", deadline=deadline)
        self.at(10)
        self.push()
        self.at(11)
        self.forecast("entered-late", "push", deadline=MIDNIGHT + 12 * MINUTE)
        answer = json.loads(self.invoke("--json"))
        self.assertEqual([row["id"] for row in answer["forecasts"]], ["distant"])
        self.assertIn(f"original {deadline} ms since epoch", self.invoke())

    def test_build_prerequisites_are_unknown_when_an_edit_shares_the_timestamp(self):
        first = self.add("First prerequisite", size="small", section="now")
        replacement = self.add("Replacement prerequisite", size="small", section="now")
        self.at(5)
        item, _ = self.start("Started just before its edit", needs=[first])
        self.committed(self.edit(item, needs=[replacement]))

        answer = json.loads(self.invoke("--json"))
        self.assertEqual(answer["build_starts"][0]["items"], [
            {"number": item, "requires": None, "start_minus_ready_ms": None},
        ])
        self.assertIn(f"{item} · prerequisites uncertain", self.invoke())

    def test_forecast_revisions_sharing_the_push_timestamp_follow_clock_order(self):
        self.at(5)
        _, self.piece = self.start("Same-millisecond forecast revisions")
        self.bind()
        self.forecast("push", "push", deadline=MIDNIGHT + 5 * MINUTE)

        def revise(actor, minute, reason):
            self.committed(self.command(
                "pipeline.clock_record",
                {"kind": "revise", "id": "push", "source": self.lane_source,
                 "deadline_ms": MIDNIGHT + minute * MINUTE, "reason": reason},
                {"piece_id": self.piece}, {"clock_revision": self.clock()["record"]["revision"]},
                actor=actor, op="report-shared-op",
            ))

        self.at(10)
        revise("agent-b", 8, "Updated just before push")
        self.push()
        revise("owner", 11, "Updated just after push")

        answer = self.report()
        self.assertEqual(answer["forecasts"][0]["latest_error_ms"], 2 * MINUTE)
        self.assertEqual(answer["counts"]["latest_forecast_misses"], 1)

    def test_a_review_start_and_same_timestamp_build_entry_are_distinct(self):
        self.at(5)
        _, piece = self.start("Started in Review", stage="review")
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "build", "left_outcome": "passed"},
                                    {"piece_id": piece}))
        answer = self.report()
        self.assertEqual(answer["counts"]["build_starts"], 0)
        self.assertEqual(answer["build_starts"], [])
