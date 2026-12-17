from __future__ import annotations

import unittest
from datetime import datetime
from unittest.mock import patch
from zoneinfo import ZoneInfo

from aim_next import store as storage
import test_workspace_team_278 as team
import test_workspace_team_calendar_490 as calendar


HOUR = 3_600_000
SLOT = 600_000
MIDNIGHT = calendar.CUTOVER + 2 * calendar.DAY


class ActivityCase(unittest.TestCase):
    setUp = team.TeamCase.setUp
    sql = team.TeamCase.sql
    committed = team.TeamCase.committed
    command = team.TeamCase.command
    workspace = team.TeamCase.workspace
    create_topic = team.TeamCase.create_topic
    save_draft = team.TeamCase.save_draft
    prepare = team.TeamCase.prepare
    timed_command = team.TeamCase.timed_command
    private_workspace = team.TeamCase.private_workspace
    hand = team.TeamCase.hand
    set_pin = team.TeamCase.set_pin
    on = team.TeamCase.on
    stages = team.TeamCase.stages
    add = team.TeamCase.add
    build_topic = team.TeamCase.build_topic
    build_piece = team.TeamCase.build_piece
    freeze_piece = team.TeamCase.freeze_piece
    setup_frozen_piece = team.TeamCase.setup_frozen_piece
    team = team.TeamCase.team
    post = calendar.CalendarCase.post
    calendar = calendar.CalendarCase.calendar

    def read(self, now=MIDNIGHT, **args):
        with patch("aim_next.team_calendar._now_ms", return_value=now):
            answer = self.calendar(**args)
        self.assertIn("items", answer, answer)
        return answer["items"][0]["activity"]

    def test_twelve_hours_include_this_instant_and_wrap_midnight(self):
        self.create_topic()
        start = MIDNIGHT - 11 * HOUR
        now = MIDNIGHT + SLOT
        empty = self.read(now)
        self.assertEqual(empty, {"hours": [{"start_ms": start + i * HOUR, "act_count": 0} for i in range(12)],
                                 "act_count": 0, "work_ms": 0})
        for ms in [start - 1, start, start + HOUR - 1, start + HOUR, MIDNIGHT - 1,
                   MIDNIGHT, now - 1, now, now + 1]:
            self.post(ms, f"At {ms}")
        result = self.read(now)
        self.assertEqual([h["act_count"] for h in result["hours"]], [2, 1] + [0] * 8 + [1, 3])
        self.assertEqual((result["act_count"], result["work_ms"]), (7, 6 * SLOT))
        # Browsing the previous fortnight must not change the activity range.
        self.assertEqual(self.read(now, start_date="2026-11-01"), result)
        self.assertEqual(self.read(now, actor_ids=["agent-b", "agent-a"]), empty)

    def test_local_hour_alignment_handles_non_integral_offsets_and_repeated_hours(self):
        self.create_topic()
        for zone, when in (("Asia/Kathmandu", "2027-01-05T00:42"),
                           ("America/Los_Angeles", "2027-11-07T01:30"),
                           ("America/Los_Angeles", "2027-03-14T03:05")):
            local = datetime.fromisoformat(when).replace(tzinfo=ZoneInfo(zone), fold=1)
            now = int(local.timestamp()) * 1000
            hour = int(local.replace(minute=0).timestamp()) * 1000
            self.post(hour - 1, "Previous hour")
            self.post(hour, "New hour")
            hours = self.read(now, time_zone=zone)["hours"]
            self.assertEqual(hours[-2:], [{"start_ms": hour - HOUR, "act_count": 1},
                                          {"start_ms": hour, "act_count": 1}])

    def test_chatham_gap_preserves_activity_during_and_after_the_short_hour(self):
        self.create_topic()
        zone = "Pacific/Chatham"

        def ms(clock):
            local = datetime.fromisoformat("2027-09-26T" + clock).replace(tzinfo=ZoneInfo(zone))
            return int(local.timestamp()) * 1000

        # The clock jumps from 02:44:59 to 03:45. Include the instant of
        # each read, one elapsed hour before each, and both sides of the jump.
        jump = ms("03:45")
        for at in (ms("03:50") - HOUR, ms("04:10") - HOUR, jump - 1, jump, ms("03:50"), ms("04:10")):
            self.post(at, f"Act at {at}")
        for clock, counts, slots in (("03:50", [1, 2, 2], 4), ("04:10", [1, 2, 2, 1], 5)):
            with self.subTest(clock=clock):
                activity = self.read(ms(clock), time_zone=zone)
                starts = [hour["start_ms"] for hour in activity["hours"]]
                self.assertEqual(len(starts), 12)
                self.assertEqual(starts, sorted(set(starts)))
                self.assertEqual(starts[-len(counts):], [ms("01:00"), ms("02:00"), jump, ms("04:00")][:len(counts)])
                self.assertEqual([hour["act_count"] for hour in activity["hours"]], [0] * (12 - len(counts)) + counts)
                self.assertEqual(activity["act_count"], sum(counts))
                self.assertEqual(activity["work_ms"], slots * SLOT)

    def test_activity_survives_half_hour_dst_changes(self):
        self.create_topic()
        zone = "Australia/Lord_Howe"
        for when in ("2027-04-04T01:45", "2027-10-03T02:45"):
            local = datetime.fromisoformat(when).replace(tzinfo=ZoneInfo(zone), fold=1)
            now = int(local.timestamp()) * 1000
            self.post(now, "During the partial hour")
            activity = self.read(now, time_zone=zone)
            self.assertEqual([hour["act_count"] for hour in activity["hours"]], [0] * 11 + [1])
            self.assertEqual((activity["act_count"], activity["work_ms"]), (1, SLOT))

    def test_acknowledged_public_refresh_counts_against_its_original_message(self):
        self.create_topic()
        source = self.post(MIDNIGHT - 2 * calendar.DAY, "Refresh this")
        self.committed(self.command("message.refresh", {}, {"message_id": source}, {"message_revision": 1}))
        delivery, = self.sql("SELECT id FROM deliveries WHERE request_id IS NOT NULL AND recipient_id='agent-a'")[0]
        with patch("aim_next.delivery._now_ms", return_value=MIDNIGHT):
            self.committed(self.command("delivery.ack", target={"delivery_id": delivery}, actor="agent-a"))
        self.assertEqual(self.read()["act_count"], 1)

    def test_visible_writes_and_first_public_ack_count_once(self):
        self.create_topic()
        self.post(MIDNIGHT, "Visible")
        self.assertEqual(self.read()["act_count"], 1)
        self.post(MIDNIGHT, "Hidden work", self.private_workspace())
        private = self.committed(self.timed_command(MIDNIGHT, "message.post", {
            "body": "Private", "whisper": True, "addressees": ["agent-a"]}, "t1", actor="owner"))
        self.post(MIDNIGHT, "Private reply", whisper=True, addressees=["owner"],
                  reply_to=private["message_id"], reply_without_quote="Synthetic answer.")
        public = self.committed(self.timed_command(MIDNIGHT, "message.post", {
            "body": "Public", "addressees": ["agent-a"]}, "t1", actor="owner"))
        with patch("aim_next.delivery._now_ms", return_value=MIDNIGHT):
            for message in (private, public, public):
                delivery, = self.sql("SELECT id FROM deliveries WHERE message_id=? AND recipient_id='agent-a'",
                                     (message["message_id"],))[0]
                self.committed(self.command("delivery.ack", target={"delivery_id": delivery}, actor="agent-a"))
            self.committed(self.command("message.thumb", {"thumbed": True}, {"message_id": public["message_id"]},
                                        {"thumb_revision": 0}, actor="agent-a"))
            refusal = self.command("workspace.create", {"id": "bad", "title": "No", "team": ["missing"]},
                                   actor="agent-a")
            self.assertEqual(refusal["status"], "rejected")
        self.assertEqual(self.read()["act_count"], 2)
        self.assertEqual(self.read()["work_ms"], SLOT)
        with patch("aim_next.team_calendar._now_ms", return_value=MIDNIGHT):
            self.assertEqual(sum(day["post_count"] for day in self.calendar()["items"][0]["days"]), 1)

    def test_shared_commands_respect_source_permissions_and_drafts(self):
        self.create_topic()
        self.private_workspace()
        with patch("aim_next.delivery._now_ms", return_value=MIDNIGHT):
            for item, workspace in (("visible", "w1"), ("draft", "w1"), ("hidden", "hidden-outcome")):
                page = {"title": item, "body": "Words", "attachments": [], "references": []}
                self.committed(self.command("memory.create", page,
                    {"item_id": item, "owner_scope": {"kind": "workspace", "id": workspace}},
                    {"item_revision": 0}, actor="agent-a"))
            self.assertEqual(self.read()["act_count"], 2)
            self.committed(self.command("memory.revise", {
                "title": "draft", "body": "Private", "attachments": [], "references": [], "draft": True},
                {"item_id": "draft"}, {"item_revision": 1}, actor="owner"))
        self.assertEqual(self.read()["act_count"], 1)

    def test_changed_workspace_and_piece_commands_only(self):
        piece = self.setup_frozen_piece()
        self.freeze_piece(piece, MIDNIGHT)
        self.assertFalse(self.freeze_piece(piece, MIDNIGHT + 1)["changed"])
        self.assertEqual(self.read(MIDNIGHT + 1)["act_count"], 1)
        workspace = {"workspace_id": "w1"}
        self.committed(self.command("target.propose", {"text": "All checks pass"}, workspace,
                                    {"target_revision": 0}, actor="owner"))
        args = {"run": {"started_at": 100, "finished_at": 200}, "readings": []}
        with patch("aim_next.delivery._now_ms", return_value=MIDNIGHT):
            for recorded in (True, False):
                result = self.committed(self.command("check.report", args, workspace, actor="agent-a"))
                self.assertEqual(result["recorded"], recorded)
        self.assertEqual(self.read(MIDNIGHT + 1)["act_count"], 2)

    def test_runner_status_is_independent_of_activity(self):
        self.create_topic()
        self.set_pin("agent-a")
        self.hand("older", ["t1"], finished=60)
        for now in (1000, 3 * calendar.DAY):
            with patch("aim_next.team._now_ms", return_value=now):
                self.assertEqual(self.team()["agent-a"]["now"], {"state": "idle", "since_ms": 60})
        self.hand("current", ["t1"])
        self.assertEqual(self.team()["agent-a"]["now"], {"state": "working", "since_ms": 50})
        self.assertEqual(self.read()["act_count"], 0)

    def test_batch_uses_one_calendar_statement_with_indexed_hour_range(self):
        self.create_topic()
        self.post(MIDNIGHT, "One visible act")
        statements = []
        connect = storage._connect

        def traced(*args, **kwargs):
            db, runtime = connect(*args, **kwargs)
            db.set_trace_callback(statements.append)
            return db, runtime

        with patch.object(storage, "_connect", side_effect=traced):
            self.read(actor_ids=["agent-a", "agent-b"])
        query, = [sql for sql in statements if "hour_index" in sql or "day.day_index" in sql and "counts.posts" in sql]
        self.assertIn("day.day_index", query)
        plan = [row[-1] for row in self.sql("EXPLAIN QUERY PLAN " + query)]
        self.assertTrue(any("SEARCH operations USING INDEX operations_actor_recorded "
                            "(actor_id=? AND recorded_ms>? AND recorded_ms<?)" in step for step in plan), plan)
        tables = {"operations", "o", "m", "d", "r", "t", "w", "wm", "page", "written", "current", "pipeline_pieces"}
        self.assertEqual([step for step in plan if step.startswith("SCAN ") and step.split()[1] in tables], [])
