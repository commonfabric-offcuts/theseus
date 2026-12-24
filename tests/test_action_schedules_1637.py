from __future__ import annotations

"""Scheduled cover actions in temporary Core stores, including the live renewal path."""

from contextlib import ExitStack, contextmanager
from datetime import datetime, timezone
import json
import sqlite3
from unittest.mock import patch

from aim_next import action_schedules as schedules, delegation
from aim_next.contract import Refusal
from aim_next.cadence_plan import HOUR_MS as HOUR, MINUTE_MS as MINUTE
from test_cover_actions_1449 import CHECK, SEND
from test_dossier_covers import CoverCase


def utc(when):
    return int(datetime.fromisoformat(when).replace(tzinfo=timezone.utc).timestamp() * 1000)


NOW = utc("2026-12-18T06:00")
DAILY = dict(kind="morning", time="07:00", tz="UTC")
HOURLY = dict(kind="every_hours", every_hours=1, tz="UTC")


class ScheduleCase(CoverCase):
    def setUp(self):
        super().setUp()
        self.root = self.post("Friday sailing")
        self.target = {"message_id": self.root}
        self.committed(self.cover(self.root, {"actions": [CHECK, SEND]}))

    @contextmanager
    def clock(self, now):
        with ExitStack() as stack:
            for module in ("delivery", "conversation", "cover_runs"):
                stack.enter_context(patch("aim_next." + module + "._now_ms", return_value=now))
            yield

    def config(self, value, action="check", actor="owner", revision=1, now=NOW, op=None):
        with self.clock(now):
            return self.command("action.schedule", {"action_id": action, "schedule": value}, self.target,
                                {"cover_revision": revision}, actor, op)

    def action(self, now=NOW, index=0):
        with self.clock(now):
            return self.store.view("owner", "dossier_cover", self.target)["cover"]["actions"][index]

    def renew(self, now):
        with self.clock(now), self.store.runner_guard("cover-schedule-test") as guard:
            runner = self.store.acquire_runner(guard, lease_ms=1000)
            self.assertEqual(runner["status"], "acquired")
            self.assertEqual(self.store.renew_runner(guard, runner["runner_token"], lease_ms=1000)["status"], "renewed")

    def tick(self, now):
        with self.clock(now), sqlite3.connect(self.path) as db:
            db.row_factory = sqlite3.Row
            statements = []
            db.set_trace_callback(statements.append)
            schedules.tick(self.store, db, now)
            return statements

    def notices(self):
        return self.sql("SELECT id,author_id,body FROM messages WHERE reply_to=? AND author_id='theseus' ORDER BY seq",
                        (self.root,))

    def finish(self, run, now, outcome="done"):
        with self.clock(now):
            reply = self.post("Result", actor="agent-a", reply_to=run, exchange="Scheduled action result")
            return self.committed(self.command("action.result", dict(action_id="check", run_message_id=run,
                                                                    reply_message_id=reply, outcome=outcome),
                                               self.target, actor="agent-a"))

    def state(self, action="check"):
        rows = self.sql("SELECT value FROM metadata WHERE key=?", ("action-schedule:" + self.root + ":" + action,))
        return json.loads(rows[0][0]) if rows else {}


class ActionSchedules(ScheduleCase):
    def test_runner_starts_once_and_records_owner_result(self):
        self.committed(self.config(DAILY))
        self.renew(NOW + HOUR)
        self.assertEqual(len(self.notices()), 1)
        run, author, body = self.notices()[0]
        self.assertEqual((author, body), ("theseus", "Scheduled: Check the draft"))
        self.assertEqual(self.sql("SELECT recipient_id,state FROM deliveries WHERE message_id=?", (run,)),
                         [("agent-a", "pending")])
        self.assertEqual(self.action(NOW + HOUR)["open"]["credit"], "scheduled")
        self.renew(NOW + HOUR + MINUTE)
        self.assertEqual(len(self.notices()), 1)
        result = self.finish(run, NOW + HOUR + 3 * MINUTE)
        self.assertEqual(result["credit"], "scheduled")
        self.assertEqual(result["started_ms"], NOW + HOUR)
        self.assertEqual(self.action()["runs"][0]["reply_message_id"], result["reply_message_id"])
        self.assertEqual(self.action()["schedule"]["next_ms"], NOW + 25 * HOUR)

    def test_calendar_days_local_dst_and_ready(self):
        for schedule, expected in [
            (DAILY, "2026-12-18T07:00"),
            (dict(DAILY, kind="nightly", time="23:45"), "2026-12-18T23:45"),
            (dict(DAILY, kind="weekdays", time="05:45"), "2026-12-21T05:45"),
            (dict(DAILY, kind="weekly", days=[1]), "2026-12-21T07:00"),
            (dict(DAILY, kind="custom", days=[1, 7, 7]), "2026-12-20T07:00"),
            (dict(DAILY, time="08:00", aim="ready"), "2026-12-18T07:00"),
        ]:
            with self.subTest(schedule=schedule):
                result = self.committed(self.config(schedule))["schedule"]
                self.assertEqual(result["next_ms"], utc(expected))
                self.assertEqual(result["set_by"], "owner")
                self.assertTrue(result["tell_when_done"])
                self.assertFalse(result["confirm_first"])
                self.assertEqual(result, self.action()["schedule"])
                self.assertEqual(len(self.sql("SELECT key FROM metadata WHERE key GLOB 'action-schedule-due:*'")), 1)
        self.assertEqual(self.state()["ready_by_ms"], NOW + 2 * HOUR)
        spring = dict(DAILY, kind="custom", days=[7, 1], time="02:30", tz="America/New_York")
        plan = self.committed(self.config(spring, now=utc("2027-03-13T19:00")))["schedule"]
        self.assertEqual(plan["next_ms"], utc("2027-03-15T06:30"))

    def test_ready_replans_from_last_three_without_repeating_target(self):
        self.committed(self.config(dict(DAILY, time="08:00", aim="ready")))
        for i, duration in enumerate((40, 10, 15, 12)):
            due = self.state()["next_due_ms"]
            self.tick(due)
            self.finish(self.notices()[-1][0], due + duration * MINUTE)
            state = self.state()
            self.assertEqual(state["ready_by_ms"], NOW + ((i + 1) * 24 + 2) * HOUR)
            self.assertEqual(state["ready_by_ms"] - state["next_due_ms"], (55 if i < 3 else 30) * MINUTE)
        self.assertEqual(state["durations_ms"], [10 * MINUTE, 15 * MINUTE, 12 * MINUTE])

    def test_schedule_requires_human_write_access_and_fence(self):
        before = self.rows()
        self.rejected(self.config(DAILY, actor="agent-a"), "FORBIDDEN")
        self.rejected(self.config(DAILY, actor="other-reader"), "FORBIDDEN")
        self.rejected(self.config(DAILY, revision=0), "REVISION_CONFLICT")
        args = {"action_id": "check", "schedule": DAILY}
        self.rejected(self.command("action.schedule", args, self.target), "INVALID_ARGUMENT")
        self.rejected(self.config(DAILY, action="gone"), "INVALID_ARGUMENT")
        self.assertTrue(self.committed(self.config(DAILY, action="send"))["schedule"]["confirm_first"])
        value = dict(DAILY, confirm_first=True, tell_when_done=False)
        first = self.config(value, "send", op="set-once")
        self.committed(first)
        self.assertEqual(first, self.config(value, "send", op="set-once"))
        self.rejected(self.config({"confirm_first": False}, "send", actor="agent-a"), "FORBIDDEN")
        self.rejected(self.config(None, "send", actor="agent-b"), "FORBIDDEN")
        self.assertEqual(self.rows(), before)
        self.tick(NOW + HOUR)
        self.assertFalse(self.notices())
        self.assertEqual(self.action(index=1)["waiting_on"], "owner")
        self.assertFalse(self.action(index=1)["schedule"]["tell_when_done"])

    def test_direct_uncheck_survives_reload_partial_changes_and_runs_without_an_ask(self):
        self.committed(self.config(DAILY, "send"))
        saved = self.committed(self.config({"confirm_first": False}, "send"))["schedule"]
        self.assertFalse(saved["confirm_first"])
        self.assertEqual(self.action(index=1)["schedule"], saved)
        self.assertNotIn("auto_run_fingerprint", saved)
        for edit in ({"paused": True}, {"paused": False}, HOURLY):
            self.assertFalse(self.committed(self.config(edit, "send"))["schedule"]["confirm_first"])
        self.committed(self.cover(self.root, {"actions": [SEND, CHECK], "stands": "No action edits"}, 1))
        self.renew(NOW + HOUR)
        self.tick(NOW + HOUR)
        self.assertEqual([n[2] for n in self.notices()], ["Scheduled: Send the draft"])
        self.assertEqual(self.action()["open"]["credit"], "scheduled")
        self.assertNotIn("ask_id", self.action())

    def test_delegated_and_agent_writes_cannot_create_or_uncheck_a_warned_schedule(self):
        with patch.object(delegation, "ENABLED", True):
            self.committed(self.command("workspace.delegation_set", {"writer_id": "agent-a", "present": True},
                                        {"workspace_id": "w1"}))
            for n, value in enumerate((dict(DAILY, confirm_first=False), {"confirm_first": False})):
                before = self.state("send")
                self.rejected(self.config(value, "send", actor="agent-a"), "FORBIDDEN")
                request = dict(v=1, instance_id="test-instance", operation_id=f"delegated-{n}", kind="action.schedule",
                               target=self.target, expected=dict(authority=self.pin, cover_revision=1),
                               args=dict(action_id="send", schedule=value))
                code, _, err = self.run_cli("--for", "owner", "command", "-",
                                            stdin=json.dumps(self.request("command", request)).encode())
                self.assertEqual(code, 2)
                self.assertIn("usage:", err)
                delegated = dict(request, for_actor="owner", for_workspace="w1")
                self.rejected(self.store.command("agent-a", delegated), "DELEGATION_SCOPE")
                token = delegation.current_act.set(delegation.Act("agent-a", "owner", "w1", 1))
                try:
                    self.rejected(self.config(value, "send"), "FORBIDDEN")
                finally:
                    delegation.current_act.reset(token)
                self.assertEqual(self.state("send"), before)
                self.committed(self.config(DAILY, "send"))

    def test_definition_edit_requires_fresh_consent_even_if_undone_or_reintroduced(self):
        revised = [dict(SEND, text="Send the report"), dict(SEND, owner="agent-a"),
                   dict(SEND, risky="Publishes immediately"), {k: v for k, v in SEND.items() if k != "risky"}, None]
        revision = 1
        for changed in revised:
            with self.subTest(changed=changed):
                self.committed(self.config(dict(DAILY, confirm_first=False), "send", revision=revision))
                self.committed(self.cover(self.root, {"actions": [CHECK, changed] if changed else [CHECK]}, revision))
                self.assertTrue(self.state("send")["confirm_first"])
                self.committed(self.cover(self.root, {"actions": [CHECK, SEND]}, revision + 1))
                revision += 2
                self.rejected(self.config({"confirm_first": False}, "send", revision=revision - 2), "REVISION_CONFLICT")
                schedule = self.action(index=1)["schedule"]
                self.assertTrue(schedule["confirm_first"])
                self.assertTrue(schedule["confirmation_reset"])
        self.tick(NOW + HOUR)
        self.assertFalse(self.notices())
        self.assertEqual(self.action(index=1)["waiting_on"], "owner")
        saved = self.committed(self.config({"confirm_first": False}, "send", revision=revision + 1,
                                           now=NOW + HOUR))["schedule"]
        self.assertFalse(saved["confirm_first"])
        self.assertNotIn("confirmation_reset", saved)
        self.assertNotIn("ask_id", self.action(index=1))

    def test_fingerprint_detects_edits_even_if_the_edit_hook_did_not_run(self):
        self.committed(self.config(dict(HOURLY, confirm_first=False), "send"))
        original = self.state("send")
        with patch("aim_next.action_confirmations.definitions_changed"):
            for revision, edit in enumerate([dict(SEND, text="Send an update"), dict(SEND, owner="agent-a"),
                                             dict(SEND, risky="Sends to all readers")], 1):
                self.committed(self.cover(self.root, {"actions": [CHECK, edit]}, revision))
                self.assertEqual(self.state("send"), original)
                self.assertTrue(self.action(index=1)["schedule"]["confirmation_reset"])
        self.tick(NOW + HOUR)
        self.assertFalse(self.notices())
        self.assertEqual(self.action(index=1)["waiting_on"], "owner")

    def test_stale_or_missing_definition_is_checked_on_read_partial_save_and_fire(self):
        self.committed(self.config(dict(HOURLY, confirm_first=False), "send"))
        original = self.state("send")
        self.assertIn("auto_run_fingerprint", original)
        for key in (None, "outdated"):
            stale = dict(original)
            if key is None:
                del stale["auto_run_fingerprint"]
            else:
                stale["auto_run_fingerprint"] = key
            self.sql("UPDATE metadata SET value=? WHERE key=?", (json.dumps(stale), schedules.STATE + self.root + ":send"))
            self.assertTrue(self.action(index=1)["schedule"]["confirm_first"])
            saved = self.committed(self.config({"tell_when_done": False}, "send"))["schedule"]
            self.assertTrue(saved["confirmation_reset"])
            self.assertTrue(saved["confirm_first"])
        self.sql("UPDATE metadata SET value=? WHERE key=?", (json.dumps(stale), schedules.STATE + self.root + ":send"))
        self.tick(NOW + HOUR)
        self.assertFalse(self.notices())
        self.assertEqual(self.action(index=1)["waiting_on"], "owner")
        self.assertTrue(self.state("send")["confirm_first"])

    def test_invalid_fields_do_not_overwrite_plan(self):
        self.committed(self.config(DAILY))
        before = self.state()
        for value in [[], {}, {"kind": "daily"}, {"time": "08:01"}, {"time": "24:00"}, {"tz": "Not/Here"},
                      {"kind": "weekly", "days": [True], "tz": "UTC", "time": "07:00"}, {"aim": "ready-ish"},
                      {"paused": 1}, {"confirm_first": 1}, {"tell_when_done": "no"}, {"set_by": "agent-a"},
                      {"history": []}, {"auto_run_fingerprint": "fake"}, {"confirmation_reset": False},
                      {"next_due_ms": 0}, {"skip_next_ms": NOW}, dict(HOURLY, every_hours=True),
                      dict(HOURLY, every_hours=25), dict(HOURLY, kind="after_activity", min_gap_hours=0),
                      dict(kind="once", once_at=NOW, tz="UTC")]:
            with self.subTest(value=value):
                self.rejected(self.config(value), "INVALID_ARGUMENT")
                self.assertEqual(self.state(), before)

    def test_first_idle_read_and_future_deadline_are_one_indexed_lookup(self):
        for schedule in (None, DAILY, None):
            self.committed(self.config(schedule))
            statements = self.tick(NOW)
            self.assertEqual(len(statements), 1, statements)
            self.assertIn("WHERE key='action-schedule-next-due'", statements[0])
        self.assertFalse(self.state())
        self.assertNotIn("schedule", self.action())
        self.assertFalse(self.sql("SELECT key FROM metadata WHERE key GLOB 'action-schedule-due:*'"))

    def test_once_clears_without_losing_run_credit_or_replaying(self):
        self.committed(self.config(dict(kind="once", once_at=NOW + HOUR, tz="UTC")))
        self.tick(NOW + HOUR)
        self.tick(NOW + 2 * HOUR)
        self.assertFalse(self.state())
        self.assertEqual(len(self.notices()), 1)
        active = self.action(NOW + HOUR)["open"]
        self.assertTrue(active["tell_when_done"])
        self.assertEqual(active["set_by"], "owner")
        self.assertEqual(self.finish(active["run_message_id"], NOW + HOUR + MINUTE, "failed")["credit"], "scheduled")
        self.assertNotIn("schedule", self.action())

    def test_refused_activity_consumes_trigger_once_and_respects_gap(self):
        self.committed(self.config(dict(kind="after_activity", min_gap_hours=2, tz="UTC")))
        mid = self.post("Try once", reply_to=self.root)
        first = NOW + MINUTE
        with patch.object(self.store, "_record_cover", side_effect=Refusal("INVALID_RECIPIENT", "Revoked")):
            self.tick(first)
            self.assertEqual(self.state()["activity_seq"], self.sql("SELECT seq FROM messages WHERE id=?", (mid,))[0][0])
            self.assertEqual(self.state()["next_due_ms"], first + 2 * HOUR)
            self.tick(first + MINUTE)
            self.tick(first + 2 * HOUR)
        self.assertFalse(self.notices())
        self.assertEqual([r["reason"] for r in self.action()["runs"]], ["unavailable"])
        self.post("Try again", reply_to=self.root)
        self.tick(first + 2 * HOUR + MINUTE)
        self.assertEqual(len(self.notices()), 1)

    def test_projection_edits_and_skips_force_refresh_without_a_cover_revision(self):
        def current_clock():
            with self.clock(NOW):
                page = self.store.view("agent-b", "message_acts", {"topic_id": "t1", "limit": 10})
            return next(row["acts"] for row in page["items"] if row["message_id"] == self.root)["cover_read_seq"]

        before = self.rows()
        previous = current_clock()
        for change in (DAILY, {"paused": True}, None, {"paused": False}):
            if change is None:
                self.tick(NOW + HOUR)
            else:
                self.committed(self.config(change))
            current = current_clock()
            self.assertGreater(current, previous)
            self.assertEqual(self.sql("SELECT resource_kind FROM changes WHERE scope_kind='actor' AND scope_id='agent-b' "
                                      "AND resource_id='t1' AND seq=?", (current[1],)), [("source_cover",)])
            previous = current
        self.assertEqual(before, self.rows())

    def test_partial_notice_rolls_back_and_next_slot_recovers(self):
        self.committed(self.config(HOURLY))
        before = self.rows()
        with patch.object(self.store, "_record_cover", side_effect=Refusal("INVALID_RECIPIENT", "Revoked")):
            self.tick(NOW + HOUR)
        self.assertFalse(self.notices())
        self.assertEqual(self.rows(), before)
        self.assertFalse(self.sql("SELECT id FROM operations WHERE actor_id='theseus' AND kind='action.run'"))
        self.assertEqual(self.action()["runs"][0]["reason"], "unavailable")
        self.tick(NOW + 2 * HOUR)
        self.assertEqual(len(self.notices()), 1)

    def test_private_schedule_and_lost_write_access_cannot_launch(self):
        private = self.post("Private", whisper=True, addressees=["agent-a"])
        self.committed(self.cover(private, {"actions": [CHECK]}))
        self.rejected(self.command("action.schedule", {"action_id": "check", "schedule": DAILY},
                                   {"message_id": private}, {"cover_revision": 1}), "WHISPER_SHAPE")
        self.committed(self.config(DAILY))
        with patch.object(self.store, "_may_say", return_value=False):
            self.tick(NOW + HOUR)
        self.assertFalse(self.notices())
        self.assertFalse(self.state())

    def test_once_is_an_instant_and_confirm_first_applies_to_safe_actions_too(self):
        due = NOW + 83_492
        self.committed(self.config(dict(kind="once", once_at=due, tz="UTC", confirm_first=True)))
        self.tick(due - 1)
        self.assertEqual(self.action()["schedule"]["next_ms"], due)
        self.tick(due)
        self.assertFalse(self.notices())
        self.assertNotIn("schedule", self.action())
        self.assertEqual(self.action()["waiting_on"], "owner")

    def test_activity_skip_survives_empty_polls_and_cursor_is_bounded(self):
        plan = self.committed(self.config(dict(kind="after_activity", min_gap_hours=48, tz="UTC")))["schedule"]
        self.committed(self.config({"skip_next_ms": plan["next_due_ms"]}))
        for i in range(65):
            self.post("Private", whisper=True, addressees=["agent-a"], reply_to=self.root)
        self.post("Activity", reply_to=self.root)
        self.tick(NOW + MINUTE)
        self.assertEqual(self.action()["runs"], [])
        self.tick(NOW + 2 * MINUTE)
        self.assertFalse(self.notices())
        self.assertEqual(self.action()["runs"][0]["reason"], "skip next")
        self.post("More activity", reply_to=self.root)
        self.tick(NOW + 3 * MINUTE)
        self.assertEqual(len(self.notices()), 1)
        self.assertEqual(self.state()["next_due_ms"], NOW + 3 * MINUTE + 48 * HOUR)

    def test_paused_skip_next_running_and_elapsed_anchor(self):
        self.committed(self.config(HOURLY))
        self.committed(self.config({"paused": True}))
        self.assertIsNone(self.action()["schedule"]["next_ms"])
        self.tick(NOW + HOUR + MINUTE)
        self.assertEqual(self.state()["next_due_ms"], NOW + 2 * HOUR)
        self.committed(self.config({"paused": False, "skip_next_ms": NOW + 2 * HOUR}, now=NOW + HOUR + MINUTE))
        self.tick(NOW + 2 * HOUR)
        self.assertIsNone(self.state()["skip_next_ms"])
        with self.clock(NOW + 3 * HOUR - MINUTE):
            self.committed(self.command("action.run", {"action_id": "check"}, self.target, {"cover_revision": 1}))
        self.tick(NOW + 3 * HOUR)
        self.assertFalse(self.notices())
        self.assertEqual([r["reason"] for r in self.action(NOW + 3 * HOUR)["runs"]], ["running", "skip next", "paused"])
        self.tick(NOW + 6 * HOUR + MINUTE)
        self.assertEqual(len(self.notices()), 1)
        self.assertEqual(self.state()["next_due_ms"], NOW + 7 * HOUR)

    def test_after_activity_counts_only_other_authors_in_same_dossier_and_throttles(self):
        self.post("Earlier", reply_to=self.root)
        self.committed(self.config(dict(kind="after_activity", min_gap_hours=2, tz="UTC")))
        self.post("Another topic thread")
        other = self.post("Owner response", actor="agent-a", reply_to=self.root)
        self.post("Private words", whisper=True, addressees=["agent-a"], reply_to=self.root)
        self.tick(NOW + MINUTE)
        self.assertFalse(self.notices())
        self.post("New report", reply_to=other)
        self.tick(NOW + 2 * MINUTE)
        self.assertEqual(len(self.notices()), 1)
        self.finish(self.notices()[0][0], NOW + 3 * MINUTE)
        self.tick(NOW + 2 * HOUR + 2 * MINUTE)
        self.assertEqual(len(self.notices()), 1)
        self.post("One", reply_to=self.root)
        self.post("Two", reply_to=self.root)
        self.tick(NOW + 2 * HOUR + 3 * MINUTE)
        self.assertEqual(len(self.notices()), 2)
        self.post("Queued", reply_to=self.root)
        self.tick(NOW + 4 * HOUR)
        self.assertEqual(len(self.notices()), 2)
        self.tick(NOW + 4 * HOUR + 3 * MINUTE)
        self.assertEqual(len(self.notices()), 3)

    def test_rewrite_preserves_schedule_rechecks_risk_and_drops_missing_id(self):
        self.committed(self.config(DAILY))
        state = self.state()
        self.committed(self.cover(self.root, {"actions": [SEND, dict(CHECK, risky="New warning")]}, 1))
        self.assertEqual(state["next_due_ms"], self.state()["next_due_ms"])
        self.assertTrue(self.action(index=1)["schedule"]["confirmation_reset"])
        self.assertEqual(self.action(index=1)["schedule"]["next_ms"], NOW + HOUR)
        self.tick(NOW + HOUR)
        self.assertFalse(self.notices())
        self.assertEqual(self.action(index=1)["waiting_on"], "owner")
        self.committed(self.cover(self.root, {"actions": [SEND]}, 3))
        self.tick(NOW + 25 * HOUR)
        self.assertFalse(self.state())
        self.assertFalse(self.notices())

    def test_manual_activity_start_moves_pending_skip_to_first_eligible_trigger(self):
        plan = self.committed(self.config(dict(kind="after_activity", min_gap_hours=2, tz="UTC")))["schedule"]
        self.committed(self.config({"skip_next_ms": plan["next_due_ms"]}))
        start = NOW + 30_000
        with self.clock(start):
            run = self.committed(self.command("action.run", {"action_id": "check"}, self.target, {"cover_revision": 1}))
        self.finish(run["message_id"], NOW + 3 * MINUTE)
        with self.clock(NOW + HOUR):
            self.post("Activity during the gap", reply_to=self.root)
        due = start + 2 * HOUR
        self.tick(due)
        self.assertFalse(self.notices())
        self.assertIsNone(self.state()["skip_next_ms"])
        self.tick(due + MINUTE)
        self.assertEqual([r.get("reason") for r in self.action(due + MINUTE)["runs"]], ["skip next", None])
        self.post("Another trigger", reply_to=self.root)
        self.tick(due + 2 * MINUTE)
        self.assertEqual(len(self.notices()), 1)

    def test_once_timeout_survives_manual_retry_until_late_reply(self):
        self.committed(self.config(dict(kind="once", once_at=NOW + HOUR, tz="UTC")))
        self.tick(NOW + HOUR)
        self.assertFalse(self.state())
        run = self.notices()[0][0]
        now = NOW + 2 * HOUR + MINUTE
        timeout = self.action(now)["runs"]
        self.assertEqual([(r["run_message_id"], r["outcome"]) for r in timeout], [(run, "no_result")])
        with self.clock(now):
            retry = self.committed(self.command("action.run", {"action_id": "check"}, self.target, {"cover_revision": 2}))
        self.assertEqual(self.action(now)["runs"], timeout)
        self.assertNotIn("schedule", self.action(now))
        self.finish(run, now + MINUTE)
        action = self.action(now + MINUTE)
        self.assertEqual(action["open"]["run_message_id"], retry["message_id"])
        self.assertEqual([(r["run_message_id"], r["outcome"]) for r in action["runs"]], [(run, "done")])
        self.assertFalse(self.state())

    def test_old_timeout_cannot_displace_any_of_ten_newer_skips_on_retry(self):
        with self.clock(NOW):
            self.committed(self.command("action.run", {"action_id": "check"}, self.target, {"cover_revision": 1}))
        self.committed(self.config(dict(HOURLY, paused=True), revision=2, now=NOW + 5 * MINUTE))
        times = [NOW + n * HOUR + 5 * MINUTE for n in range(1, 11)]
        for due in times:
            self.tick(due)
        retry_at = times[-1] + 5 * MINUTE
        before = self.action(retry_at)["runs"]
        self.assertEqual([r["at_ms"] for r in before], times[::-1])
        with self.clock(retry_at):
            self.committed(self.command("action.run", {"action_id": "check"}, self.target, {"cover_revision": 2}))
        self.assertEqual(self.action(retry_at)["runs"], before)
        self.assertEqual(self.state()["history"], before)

    def test_stale_superseded_and_late_result_keeps_credit(self):
        self.committed(self.config(HOURLY))
        self.tick(NOW + HOUR)
        run = self.notices()[0][0]
        self.assertEqual(self.action(NOW + 2 * HOUR)["runs"][0]["outcome"], "no_result")
        self.tick(NOW + 2 * HOUR)
        second = self.notices()[1][0]
        self.assertEqual(self.action(NOW + 2 * HOUR)["runs"][0]["run_message_id"], run)
        self.committed(self.cover(self.root, {"actions": [CHECK]}, 3))
        late = self.finish(run, NOW + 2 * HOUR + MINUTE)
        self.assertEqual((late["credit"], late["started_ms"]), ("scheduled", NOW + HOUR))
        action = self.action(NOW + 2 * HOUR + MINUTE)
        self.assertEqual(action["open"]["run_message_id"], second)
        self.assertEqual([r["outcome"] for r in action["runs"]], ["done"])

    def test_one_range_read_for_merged_ten_and_no_reply_needed_in_cli(self):
        self.committed(self.config(dict(HOURLY, paused=True)))
        for n in range(1, 13):
            self.tick(NOW + n * HOUR)
        self.assertEqual(len(self.state()["history"]), 10)
        with self.clock(NOW + 12 * HOUR + MINUTE):
            run = self.committed(self.command("action.run", {"action_id": "check"}, self.target, {"cover_revision": 1}))
        self.finish(run["message_id"], NOW + 12 * HOUR + 2 * MINUTE)
        statements = []
        original = sqlite3.connect

        def capture(*args, **kwargs):
            db = original(*args, **kwargs)
            db.set_trace_callback(statements.append)
            return db

        with patch("sqlite3.connect", side_effect=capture):
            runs = self.action()["runs"]
        self.assertEqual(len([s for s in statements if "action-schedule:" in s]), 1)
        self.assertEqual(len(runs), 10)
        self.assertEqual(runs[0]["credit"], {"by": "owner"})
        self.assertEqual(runs[-1]["at_ms"], NOW + 4 * HOUR)
        code, out, err = self.run_cli("cover", self.root)
        self.assertEqual(code, 0, err)
        self.assertIn("skipped", out)
        self.assertIn("done", out)
