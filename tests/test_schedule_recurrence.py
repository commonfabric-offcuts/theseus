from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import json
import sqlite3
from threading import Barrier
import unittest
from unittest.mock import patch

from aim_next.authority import AuthorityError
from aim_next.contract import Refusal
from aim_next.schedule_timing import plan_recurrence
from reader_fixture import ReaderCase
from test_schedule_timing import utc_ms


def wall_plan(after, through, at, zone="America/Los_Angeles", weekday=None):
    timing = {"kind": "daily", "timezone": zone, "at": at}
    if weekday is not None:
        timing.update(kind="weekly", weekday=weekday)
    return plan_recurrence(timing, utc_ms(after), utc_ms(through))


def skipped_due(plan):
    return [span["first"]["due_ms"] + index * span["interval_ms"]
            for span in plan["skipped"] for index in range(span["count"])]


class RecurrencePlanCase(unittest.TestCase):
    def test_elapsed_slots_use_the_anchor_and_exact_window_boundaries(self):
        timing = {"kind": "elapsed", "anchor_ms": 1000, "interval_ms": 100}
        plan = plan_recurrence(timing, 999, 1400)
        self.assertEqual(plan["latest"], {"due_ms": 1400, "logical_slot": "elapsed:4"})
        self.assertEqual(skipped_due(plan), [1000, 1100, 1200, 1300])
        self.assertEqual(plan["skipped_count"], 4)
        later = plan_recurrence(timing, 1100, 1499)
        self.assertEqual(skipped_due(later), [1200, 1300])
        self.assertEqual(later["latest"], plan["latest"])
        for after, through in ((-100, 999), (1300, 1399), (1400, 1400)):
            with self.subTest(after=after, through=through):
                empty = plan_recurrence(timing, after, through)
                self.assertIsNone(empty["latest"])
                self.assertEqual(empty["skipped"], [])

    def test_a_trillion_elapsed_slots_are_a_single_audit_range(self):
        last = 10 ** 12
        timing = {"kind": "elapsed", "anchor_ms": -500, "interval_ms": 1}
        plan = plan_recurrence(timing, -501, last - 500)
        self.assertEqual(plan["latest"], {"due_ms": last - 500, "logical_slot": "elapsed:%d" % last})
        self.assertEqual(plan["skipped"], [{
            "first": {"due_ms": -500, "logical_slot": "elapsed:0"},
            "last": {"due_ms": last - 501, "logical_slot": "elapsed:%d" % (last - 1)},
            "interval_ms": 1, "count": last,
        }])

    def test_daily_spring_gap_does_not_create_a_skipped_eligible_slot(self):
        plan = wall_plan("2026-03-05T12:00:00Z", "2026-03-10T09:30:00Z", "02:30:00")
        self.assertEqual(plan["latest"]["logical_slot"], "2026-03-10T02:30:00.000")
        self.assertEqual(skipped_due(plan), list(map(utc_ms, (
            "2026-03-06T10:30:00Z", "2026-03-07T10:30:00Z", "2026-03-09T09:30:00Z",
        ))))
        self.assertEqual([span["count"] for span in plan["skipped"]], [2, 1])

    def test_weekly_fall_overlap_has_one_earlier_slot_and_exact_audit(self):
        plan = wall_plan("2026-10-24T00:00:00Z", "2026-11-15T09:30:00Z", "01:30:00", weekday=7)
        self.assertEqual(plan["latest"]["due_ms"], utc_ms("2026-11-15T09:30:00Z"))
        self.assertEqual(skipped_due(plan), list(map(utc_ms, (
            "2026-10-25T08:30:00Z", "2026-11-01T08:30:00Z", "2026-11-08T09:30:00Z",
        ))))
        self.assertEqual([span["count"] for span in plan["skipped"]], [2, 1])
        overlap = wall_plan("2026-11-01T08:30:00Z", "2026-11-01T09:30:00Z", "01:30:00", weekday=7)
        self.assertIsNone(overlap["latest"])
        self.assertEqual(overlap["skipped_count"], 0)

    def test_skipped_calendar_day_splits_ranges_even_with_equal_utc_steps(self):
        plan = wall_plan("2011-12-28T00:00:00Z", "2012-01-01T22:00:00Z", "12:00:00", zone="Pacific/Apia")
        self.assertEqual(plan["latest"]["logical_slot"], "2012-01-02T12:00:00.000")
        self.assertEqual([(span["first"]["logical_slot"], span["last"]["logical_slot"]) for span in plan["skipped"]],
                         [("2011-12-28T12:00:00.000", "2011-12-29T12:00:00.000"),
                          ("2011-12-31T12:00:00.000", "2012-01-01T12:00:00.000")])
        self.assertEqual(skipped_due(plan), list(map(utc_ms, (
            "2011-12-28T22:00:00Z", "2011-12-29T22:00:00Z", "2011-12-30T22:00:00Z", "2011-12-31T22:00:00Z",
        ))))

    def test_midnight_rollback_does_not_hide_a_slot_on_the_following_local_date(self):
        plan = wall_plan("1988-10-30T01:55:00Z", "1988-10-30T02:10:00Z", "00:00:00", zone="America/Goose_Bay")
        self.assertEqual(plan["latest"], {"due_ms": utc_ms("1988-10-30T02:00:00Z"),
                                          "logical_slot": "1988-10-30T00:00:00.000"})
        self.assertEqual(plan["skipped"], [])

    def test_reject_reversed_windows_and_invalid_elapsed_timing(self):
        timing = {"kind": "elapsed", "anchor_ms": 0, "interval_ms": 1}
        for changed, after, through in ((timing, 2, 1), (timing, True, 0),
                                        (dict(timing, interval_ms=0), 0, 1),
                                        (dict(timing, anchor_ms="0"), 0, 1),
                                        ({"kind": "elapsed", "interval_ms": 1}, 0, 1)):
            with self.subTest(timing=changed, after=after, through=through):
                with self.assertRaises(Refusal) as caught:
                    plan_recurrence(changed, after, through)
                self.assertEqual(caught.exception.code, "INVALID_ARGUMENT")


class RecurrenceAuditCase(ReaderCase):
    def request(self):
        return self.envelope("schedule.plan", {"recurrence_id": "fixture-daily"},
                             {"timing": {"kind": "daily", "timezone": "America/Los_Angeles", "at": "02:30:00"},
                              "after_ms": utc_ms("2026-03-05T12:00:00Z"),
                              "through_ms": utc_ms("2026-03-10T09:30:00Z")}, op="fixture-plan")

    def audits(self):
        return [json.loads(row[0]) for row in self.sql(
            "SELECT outcome FROM operations WHERE actor_id='theseus' AND kind='schedule.plan' ORDER BY id")]

    def test_audit_is_durable_and_planning_releases_the_lock(self):
        request = self.request()
        before = self.public_state()

        def plan_with_probe(*args):
            with sqlite3.connect(str(self.path), timeout=0, isolation_level=None) as probe:
                probe.execute("BEGIN IMMEDIATE")
                probe.rollback()
            return plan_recurrence(*args)

        with patch("aim_next.schedule_timing.plan_recurrence", side_effect=plan_with_probe):
            receipt = self.store._record_recurrence_plan("owner", request)
        result = self.committed(receipt)
        self.assertEqual((result["recurrence_id"], result["actor_id"]), ("fixture-daily", "owner"))
        self.assertEqual(result["latest"]["due_ms"], request["args"]["through_ms"])
        self.assertEqual(result["skipped_count"], 3)
        self.assertEqual(self.audits(), [receipt])
        self.assertEqual(self.public_state(), before)
        self.assertEqual(self.sql("SELECT id FROM schedule_runs"), [])
        reopened = type(self.store)(self.path, "test-instance", expected_binding=self.binding)
        with patch("aim_next.schedule_timing.plan_recurrence", side_effect=AssertionError("already planned")):
            self.assertEqual(reopened._record_recurrence_plan("owner", request), receipt)
        changed = dict(request, args=dict(request["args"], through_ms=request["args"]["through_ms"] + 1))
        with self.assertRaises(Refusal) as caught:
            reopened._record_recurrence_plan("owner", changed)
        self.assertEqual(caught.exception.code, "OPERATION_PAYLOAD_MISMATCH")

    def test_concurrent_plans_keep_one_audit_receipt(self):
        request = self.request()
        reopened = type(self.store)(self.path, "test-instance", expected_binding=self.binding)
        barrier = Barrier(2)

        def plan_at_same_time(*args):
            barrier.wait(timeout=5)
            return plan_recurrence(*args)

        with patch("aim_next.schedule_timing.plan_recurrence", side_effect=plan_at_same_time):
            with ThreadPoolExecutor(max_workers=2) as pool:
                first, second = pool.map(lambda store: store._record_recurrence_plan("owner", request),
                                         (self.store, reopened))
        self.assertEqual(first, second)
        self.assertEqual(self.audits(), [first])

    def test_audit_requires_its_bound_authority_and_has_no_public_route(self):
        request = self.request()
        wrong = dict(request, expected={"authority": dict(self.pin, authority_epoch="another-fixture-epoch")})
        with self.assertRaises(AuthorityError) as caught:
            self.store._record_recurrence_plan("owner", wrong)
        self.assertEqual(caught.exception.code, "AUTHORITY_CHANGED")
        self.rejected(self.store.command("owner", request), "UNKNOWN_COMMAND")
        self.rejected(self.store.view("owner", "schedule_plan", {"recurrence_id": "fixture-daily"}), "UNKNOWN_VIEW")
        self.assertEqual(self.audits(), [])
        self.committed(self.store._record_recurrence_plan("owner", request))
        self.committed(self.store._record_recurrence_plan("agent-a", request))
        self.assertEqual({row["result"]["actor_id"] for row in self.audits()}, {"owner", "agent-a"})
        self.rejected(self.store.command("owner", request), "UNKNOWN_COMMAND")
