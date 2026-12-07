from contextlib import nullcontext
from datetime import date, timedelta
import unittest
from unittest.mock import patch

from aim_next import Store
from aim_next.operation_records import record_operation
from aim_next.team_calendar import (
    FIRST_TIMED_POST, LEGACY_DAY_COUNTS, LEGACY_POSTS, TIMED_DAY_COUNTS, TIMED_POST_BOUND,
    TIMED_POSTS, calendar_zone, day_start_ms,
)
import test_workspace_team_278 as team_fixture


ZONE = "America/Los_Angeles"
DECEMBER = date(2026, 12, 1)
CUTOVER = day_start_ms(DECEMBER, calendar_zone(ZONE))
DAY = 24 * 60 * 60 * 1000


def record_legacy_operation(db, actor, operation, fingerprint, kind, receipt, _, *, writer=None):
    record_operation(db, actor, operation, fingerprint, kind, receipt, None, writer=writer)


class CalendarCase(unittest.TestCase):
    setUp = team_fixture.TeamCase.setUp
    sql = team_fixture.TeamCase.sql
    committed = team_fixture.TeamCase.committed
    command = team_fixture.TeamCase.command
    workspace = team_fixture.TeamCase.workspace
    create_topic = team_fixture.TeamCase.create_topic
    save_draft = team_fixture.TeamCase.save_draft
    prepare = team_fixture.TeamCase.prepare
    timed_command = team_fixture.TeamCase.timed_command
    private_workspace = team_fixture.TeamCase.private_workspace

    def post(self, timestamp, body, topic="t1", legacy=False, **words):
        journal = patch("aim_next.store.record_operation", record_legacy_operation) if legacy else nullcontext()
        with journal, patch("aim_next.conversation._now_ms", return_value=timestamp):
            result = self.committed(self.timed_command(timestamp, "message.post", {"body": body, **words}, topic))
        return result["message_id"]

    def day_view(self, reader="owner", **args):
        return self.store.view(reader, "workspace_team_card_day", {
            "workspace_id": "w1", "actor_id": "agent-a", "date": DECEMBER.isoformat(), "time_zone": ZONE, **args
        })

    def calendar(self, reader="owner", **args):
        return self.store.view(reader, "workspace_team_card_calendar", {
            "workspace_id": "w1", "actor_ids": ["agent-a"], "start_date": "2026-11-22", "time_zone": ZONE, **args
        })

    def test_midnight_cutover_and_first_readable_post_by_topic(self):
        with patch("aim_next.store.record_operation", record_legacy_operation):
            self.create_topic()
        self.post(CUTOVER - 6 * DAY, "Before legacy history", legacy=True)
        self.post(CUTOVER - 5 * DAY + 900_000, "First legacy calendar day", legacy=True)
        prior = self.post(CUTOVER - 1, "Last legacy post", legacy=True)
        first = self.post(CUTOVER + 2, "First timed post")
        self.post(CUTOVER + 1, "Second timed post")
        self.post(CUTOVER - 2, "Legacy-shaped row after the first timed publication", legacy=True)
        midnight = self.post(CUTOVER, "Clock went backwards after cutover")
        self.post(CUTOVER + DAY, "At the next midnight")
        whisper = self.committed(self.timed_command(CUTOVER + 9, "message.post", {
            "body": "Private question", "whisper": True, "addressees": ["agent-a"],
        }, "t1", "owner"))
        self.post(CUTOVER + 10, "Private post", whisper=True, addressees=["owner"],
                  reply_to=whisper["message_id"], reply_without_quote="Synthetic private answer.")
        hidden = self.private_workspace()
        self.post(CUTOVER + 10, "Hidden post", hidden)

        with (patch("aim_next.team_calendar._now_ms", return_value=CUTOVER + 2 * DAY),
              patch.object(Store, "_team_card_day_outputs", create=True, return_value={"outputs": [], "releases": []}) as outputs):
            response = self.calendar()
            days = {row["date"]: row["post_count"] for row in response["items"][0]["days"]}
            self.assertEqual(response["records_begin"], "2026-11-26")
            self.assertEqual(len(days), 14)
            self.assertEqual([days[day] for day in ("2026-11-25", "2026-11-30", "2026-12-01", "2026-12-02")],
                             [0, 1, 3, 1])
            detail = self.day_view()
            self.assertEqual(detail["post_count"], 3)
            self.assertEqual([row["post"]["id"] for row in detail["topics"]], [midnight])
            self.assertNotEqual(midnight, first)
            self.assertEqual(outputs.call_args.args[-2:], (CUTOVER, CUTOVER + DAY))
            detail = self.day_view(date="2026-11-30")
            self.assertEqual(detail["post_count"], 1)
            self.assertEqual([row["post"]["id"] for row in detail["topics"]], [prior])
            hawaii = self.calendar(time_zone="Pacific/Honolulu")
            self.assertEqual(hawaii["records_begin"], "2026-11-25")
            self.assertEqual(hawaii["items"][0]["days"][3]["post_count"], 1)

    def test_time_zone_day_bounds_follow_wall_midnight_and_dst(self):
        day = date(2027, 3, 14)
        zone = calendar_zone(ZONE)
        first = day_start_ms(day, zone)
        following = day_start_ms(day + timedelta(days=1), zone)
        self.assertEqual(following - first, 23 * 60 * 60 * 1000)
        self.create_topic()
        self.post(following - 1, "Last instant of Sunday")
        self.post(following, "First instant of Monday")
        with patch("aim_next.team_calendar._now_ms", return_value=following):
            counts = self.calendar(start_date=day.isoformat())["items"][0]["days"]
        self.assertEqual([row["post_count"] for row in counts[:3]], [1, 1, 0])

    def test_first_timed_publication_before_calendar_cutover_fences_the_legacy_rows(self):
        with patch("aim_next.store.record_operation", record_legacy_operation):
            self.create_topic()
        self.post(CUTOVER - 3, "Prior legacy publication", legacy=True)
        self.post(CUTOVER - 1, "First journal-timed publication before midnight")
        self.post(CUTOVER - 2, "Later row with a legacy shape", legacy=True)
        self.post(CUTOVER, "Next day")
        with patch("aim_next.team_calendar._now_ms", return_value=CUTOVER):
            days = self.calendar(start_date="2026-11-30")["items"][0]["days"]
        self.assertEqual([row["post_count"] for row in days[:2]], [2, 1])

    def test_scope_validation_and_indexed_paths(self):
        self.create_topic()
        self.assertEqual(self.calendar(actor_ids=["agent-a", "agent-a"])["error"]["code"], "INVALID_ARGUMENT")
        self.assertEqual(self.calendar(actor_ids=["owner"])["error"]["code"], "FORBIDDEN")
        self.assertEqual(self.calendar(reader="agent-b", workspace_id="hidden-outcome")["error"]["code"], "FORBIDDEN")
        self.assertEqual(self.day_view(date="2026-02-30")["error"]["code"], "INVALID_ARGUMENT")
        self.assertEqual(self.day_view(time_zone="../UTC")["error"]["code"], "INVALID_ARGUMENT")
        scope = {"actor": "owner", "member": "agent-a", "members": '["agent-a"]',
                 "since": CUTOVER - 1, "until": CUTOVER + 1, "before_seq": 20, "last_row": 20,
                 "days": f"[[{CUTOVER - 1},{CUTOVER + 1}]]"}
        plans = []
        for sql in (TIMED_POSTS, LEGACY_POSTS, TIMED_POST_BOUND, FIRST_TIMED_POST,
                    TIMED_DAY_COUNTS, LEGACY_DAY_COUNTS):
            plans.append("\n".join(row[-1] for row in self.sql("EXPLAIN QUERY PLAN " + sql, scope)))
        self.assertIn("operations_actor_recorded (actor_id=? AND recorded_ms>? AND recorded_ms<?)", plans[0])
        self.assertIn("sqlite_autoindex_messages_2 (author_id=? AND operation_id=?)", plans[0])
        self.assertIn("SEARCH m USING INTEGER PRIMARY KEY (rowid<?)", plans[1])
        self.assertIn("operations_recorded (recorded_ms>?)", plans[2])
        self.assertIn("SEARCH o USING INTEGER PRIMARY KEY (rowid<?)", plans[3])
        self.assertIn("operations_actor_recorded (actor_id=? AND recorded_ms>? AND recorded_ms<?)", plans[4])
        self.assertIn("SEARCH m USING INTEGER PRIMARY KEY (rowid<?)", plans[5])
        for plan in plans:
            self.assertNotIn("SCAN m\n", plan + "\n")
