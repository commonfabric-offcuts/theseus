from __future__ import annotations

from datetime import datetime, timezone
import unittest

from aim_next.contract import Refusal
from aim_next.schedule_timing import plan_local_slot


def utc_ms(iso):
    instant = datetime.fromisoformat(iso.replace("Z", "+00:00"))
    delta = instant - datetime(1970, 1, 1, tzinfo=timezone.utc)
    return (delta.days * 86400 + delta.seconds) * 1000 + delta.microseconds // 1000


class ScheduleTimingCase(unittest.TestCase):
    def plan(self, after, at, zone="America/Los_Angeles", weekday=None):
        timing = {"kind": "daily", "timezone": zone, "at": at}
        if weekday is not None:
            timing.update(kind="weekly", weekday=weekday)
        return plan_local_slot(timing, utc_ms(after))

    def test_daily_spring_gap_skips_the_wall_time_and_reports_the_policies(self):
        expected = {
            "next_due": "2026-03-09T09:30:00.000Z",
            "next_due_ms": utc_ms("2026-03-09T09:30:00Z"),
            "local_time": "2026-03-09T02:30:00.000-07:00",
            "logical_slot": "2026-03-09T02:30:00.000",
            "timezone": "America/Los_Angeles",
            "policies": {"nonexistent": "skip", "ambiguous": "earlier"},
        }
        for after in ("2026-03-08T09:00:00Z", "2026-03-08T09:59:59.999Z"):
            with self.subTest(after=after):
                self.assertEqual(self.plan(after, "02:30:00"), expected)

    def test_weekly_spring_gap_skips_to_the_next_sunday(self):
        found = self.plan("2026-03-08T09:00:00Z", "02:30:00", weekday=7)
        self.assertEqual(found["next_due"], "2026-03-15T09:30:00.000Z")
        self.assertEqual(found["logical_slot"], "2026-03-15T02:30:00.000")

    def test_fall_uses_the_earlier_instant_once_in_both_calendars(self):
        for weekday, following in ((None, "2026-11-02"), (7, "2026-11-08")):
            with self.subTest(weekday=weekday):
                first = self.plan("2026-11-01T08:29:59.999Z", "01:30:00", weekday=weekday)
                self.assertEqual(first["next_due"], "2026-11-01T08:30:00.000Z")
                self.assertEqual(first["local_time"], "2026-11-01T01:30:00.000-07:00")
                for after in ("2026-11-01T08:30:00Z", "2026-11-01T09:15:00Z"):
                    next_slot = self.plan(after, "01:30:00", weekday=weekday)
                    self.assertEqual(next_slot["next_due"], following + "T09:30:00.000Z")

    def test_weekday_uses_the_local_date_when_utc_has_changed_day(self):
        found = self.plan("2026-03-08T06:00:00Z", "23:00:00", weekday=6)
        self.assertEqual(found["next_due"], "2026-03-08T07:00:00.000Z")
        self.assertEqual(found["logical_slot"], "2026-03-07T23:00:00.000")

    def test_the_instant_after_which_to_plan_is_exclusive_to_the_millisecond(self):
        before = self.plan("2026-06-01T12:15:45.124Z", "12:15:45.125", zone="UTC")
        self.assertEqual(before["next_due_ms"], utc_ms("2026-06-01T12:15:45.125Z"))
        equal = self.plan("2026-06-01T12:15:45.125Z", "12:15:45.125", zone="UTC")
        self.assertEqual(equal["next_due"], "2026-06-02T12:15:45.125Z")

    def test_short_wall_clock_fractions_keep_their_millisecond_value(self):
        for fraction, expected in (("1", "100"), ("12", "120")):
            with self.subTest(fraction=fraction):
                result = self.plan("2026-06-01T12:15:45.099Z", "12:15:45." + fraction, zone="UTC")
                self.assertEqual(result["next_due"], "2026-06-01T12:15:45." + expected + "Z")

    def test_half_hour_transitions_are_not_assumed_to_be_an_hour(self):
        zone = "Australia/Lord_Howe"
        first = self.plan("2026-04-04T14:44:59.999Z", "01:45:00", zone=zone)
        self.assertEqual(first["next_due"], "2026-04-04T14:45:00.000Z")
        self.assertEqual(first["local_time"], "2026-04-05T01:45:00.000+11:00")
        gap = self.plan("2026-10-03T15:29:59.999Z", "02:15:00", zone=zone)
        self.assertEqual(gap["next_due"], "2026-10-04T15:15:00.000Z")

    def test_skipped_local_day_and_dates_before_the_epoch(self):
        found = self.plan("2011-12-30T09:00:00Z", "12:00:00", zone="Pacific/Apia")
        self.assertEqual(found["logical_slot"], "2011-12-31T12:00:00.000")
        self.assertEqual(found["next_due"], "2011-12-30T22:00:00.000Z")
        before = self.plan("1969-12-31T10:00:00Z", "11:00:00", zone="UTC")
        self.assertEqual(before["next_due_ms"], -46800000)

    def test_invalid_inputs_are_refused(self):
        daily = {"kind": "daily", "timezone": "UTC", "at": "12:00:00"}
        for changes in (
            {"kind": "elapsed"}, {"at": "12:00"}, {"at": "12:00:00Z"},
            {"at": "25:00:00"}, {"at": "12:00:00.0001"}, {"weekday": 1},
            {"kind": "weekly"}, {"kind": "weekly", "weekday": 0},
            {"kind": "weekly", "weekday": True}, {"timezone": "-08:00"},
            {"timezone": "No/Such_Zone"}, {"timezone": "localtime"},
            {"timezone": "posix/UTC"}, {"timezone": "/usr/share/zoneinfo/UTC"},
        ):
            with self.subTest(changes=changes):
                with self.assertRaises(Refusal) as caught:
                    plan_local_slot(dict(daily, **changes), 0)
                self.assertEqual(caught.exception.code, "INVALID_ARGUMENT")
        with self.assertRaises(Refusal) as caught:
            plan_local_slot(daily, True)
        self.assertEqual(caught.exception.code, "INVALID_ARGUMENT")

    def test_refuses_cutoffs_or_results_outside_the_supported_calendar(self):
        daily = {"kind": "daily", "timezone": "UTC", "at": "12:00:00"}
        for cutoff in (10 ** 25, utc_ms("9999-12-31T12:00:00Z")):
            with self.subTest(cutoff=cutoff):
                with self.assertRaises(Refusal) as caught:
                    plan_local_slot(daily, cutoff)
                self.assertEqual(caught.exception.code, "SCHEDULE_RANGE")
