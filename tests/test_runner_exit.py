from __future__ import annotations

"""Noticing when the agent runner stops (pipeline item 35), in Core.

A runner that stops cleanly records it and frees its lease; a supervisor that
saw its runner exit records how, for exactly that process; and the wakes view
tells an outcome's owner, from those facts, that wakes are not going out while
work waits for a routed agent.
"""

import os
import unittest

from aim_next.runner import RunnerError
import test_hosted_schedule as hosted_tests
from test_wake_contract import own_cases


@own_cases
class RunnerExitCase(hosted_tests.HostedCase):
    """agent-a is routed here (a hosted pin) and has the topic's opening waiting; the owner owns its outcome."""

    def state(self):
        return dict(zip(("state", "reason_code", "lease_until_ms", "ended_ms"),
                        self.sql("SELECT state,reason_code,lease_until_ms,ended_ms FROM runner_state")[0]))

    def wakes(self, actor="owner"):
        view = self.store.view(actor, "wakes", {})
        self.assertNotIn("error", view, view)
        return view

    def test_a_clean_stop_is_recorded_and_frees_the_lease_at_once(self):
        self.now += 5000
        result = self.store.stop_runner(self.hosting, self.runner)
        self.assertEqual(result["status"], "stopped", result)
        self.assertEqual(self.state(), {"state": "stopped", "reason_code": None, "lease_until_ms": self.now, "ended_ms": self.now})
        # The next runner takes over at once rather than waiting out a lease no one holds.
        self.hosting.close()
        successor = self.guard("successor")
        self.assertEqual(self.store.acquire_runner(successor)["status"], "acquired")
        self.assertEqual(self.state()["ended_ms"], None)

    def test_release_grace_tracks_the_stop_and_ends_on_acquisition(self):
        self.store.stop_runner(self.hosting, self.runner, reason="release")
        since = self.now
        self.assertEqual(self.state()["reason_code"], "release")
        for elapsed in (0, 600_000, 1_740_000, 1_799_999, 1_800_000, 1_860_000):
            with self.subTest(elapsed=elapsed):
                self.now = since + elapsed
                view = self.wakes()
                self.assertEqual(view["runner"], {"live": False, "state": "stopped", "since_ms": since, "reason": "release"})
                self.assertEqual(view["quiet"], [{"actor_id": "agent-a", "waiting": 1, "why": "wakes_paused"}])
                self.assertEqual("notice" in view, elapsed >= 1_800_000)
        self.assertEqual(self.wakes()["notice"], {"waiting_agents": 1})
        self.assertNotIn("notice", self.wakes("agent-b"))
        self.hosting.close()
        self.token(self.guard("successor"))
        self.assertIsNone(self.state()["reason_code"])
        self.assertEqual(self.wakes()["runner"], {"live": True})
        self.assertNotIn("notice", self.wakes())

    def test_stop_reasons_are_bounded_and_fenced(self):
        before = self.state()
        with self.assertRaises(RunnerError):
            self.store.stop_runner(self.hosting, self.runner, reason="unknown")
        self.assertEqual(self.store.stop_runner(self.hosting, "r-not-mine", reason="release")["status"], "lost")
        self.assertEqual(self.state(), before)

    def test_a_plain_stop_gives_the_runner_five_minutes_to_return(self):
        self.store.stop_runner(self.hosting, self.runner)
        self.assertEqual(self.wakes()["runner"], {"live": False, "state": "stopped", "since_ms": self.now})
        self.now += 240_000
        self.assertNotIn("notice", self.wakes())
        self.now += 60_000
        self.assertEqual(self.wakes()["notice"], {"waiting_agents": 1})

    def test_unknown_stop_time_does_not_hide_the_notice(self):
        self.store.stop_runner(self.hosting, self.runner)
        self.sql("UPDATE runner_state SET ended_ms=NULL WHERE id=1")
        self.assertEqual(self.wakes()["notice"], {"waiting_agents": 1})

    def test_recovery_during_grace_cancels_the_deadline_and_the_next_stop_is_ordinary(self):
        self.store.stop_runner(self.hosting, self.runner, reason="release")
        self.now += 60_000
        self.hosting.close()
        guard = self.guard("successor")
        token = self.token(guard)
        self.assertIsNone(self.state()["reason_code"])
        self.assertNotIn("notice", self.wakes())
        self.store.stop_runner(guard, token)
        self.now += 300_000
        self.assertEqual(self.wakes()["notice"], {"waiting_agents": 1})

    def test_open_pages_get_a_commit_at_the_release_notice_deadline_without_other_work(self):
        self.store.stop_runner(self.hosting, self.runner, reason="release")
        deadline = self.now + 1_800_000
        def due():
            return int(self.sql("SELECT value FROM metadata WHERE key='health_due'")[0][0])
        self.now = due()  # the separate Health handover
        self.assertLess(self.now, deadline)
        self.assertEqual(self.store.settle_health_due(self.now)["status"], "settled")
        self.assertEqual(due(), deadline)
        self.assertNotIn("notice", self.wakes())
        self.now = deadline
        self.assertEqual(self.store.settle_health_due(deadline)["status"], "settled")
        self.assertEqual(self.wakes()["notice"], {"waiting_agents": 1})
        self.assertEqual(self.store.settle_health_due(deadline)["status"], "unchanged")

    def test_a_stale_token_cannot_record_a_stop(self):
        before = self.state()
        self.assertEqual(self.store.stop_runner(self.hosting, "r-not-mine")["status"], "lost")
        self.assertEqual(self.state(), before)

    def test_an_exit_is_recorded_only_for_the_process_that_holds_the_runner(self):
        holder = os.getpid()
        before = self.state()
        self.assertEqual(self.store.record_runner_exit(holder + 1, 1)["status"], "not_holder")
        self.assertEqual(self.state(), before)
        self.now += 7000
        recorded = self.store.record_runner_exit(holder, -9)
        self.assertEqual(recorded["status"], "recorded", recorded)
        self.assertEqual(self.state(), {"state": "exited", "reason_code": "killed", "lease_until_ms": self.now, "ended_ms": self.now})
        self.assertEqual(self.store.record_runner_exit(holder, -9)["status"], "not_holder")
        with self.assertRaises(RunnerError):
            self.store.record_runner_exit(holder, "9")

    def test_an_end_the_server_saw_is_recorded_at_once_and_the_supervisors_account_still_counts(self):
        """The server sees the runner's process end but not how; the supervisor's later account names how, and counts as recorded."""
        holder = os.getpid()
        self.assertEqual(self.store.record_runner_exit(holder + 1, None)["status"], "not_holder")
        self.now += 7000
        seen = self.now
        self.assertEqual(self.store.record_runner_exit(holder, None)["status"], "recorded")
        self.assertEqual(self.state(), {"state": "exited", "reason_code": "ended", "lease_until_ms": seen, "ended_ms": seen})
        self.assertEqual(self.wakes()["runner"], {"live": False, "state": "exited", "reason": "ended", "since_ms": seen})
        self.assertEqual(self.store.record_runner_exit(holder, None)["status"], "not_holder")
        self.now += 50
        # A supervisor that restarts only on a recorded exit still restarts.
        self.assertEqual(self.store.record_runner_exit(holder, -9)["status"], "recorded")
        self.assertEqual(self.state(), {"state": "exited", "reason_code": "killed", "lease_until_ms": seen, "ended_ms": seen})
        # Once the supervisor has said how, nobody says it again.
        self.assertEqual(self.store.record_runner_exit(holder, None)["status"], "not_holder")
        self.assertEqual(self.store.record_runner_exit(holder, 1)["status"], "not_holder")
        self.assertEqual(self.state()["reason_code"], "killed")

    def test_the_server_never_records_an_end_over_a_clean_stop_or_a_pause(self):
        self.store.stop_runner(self.hosting, self.runner)
        before = self.state()
        self.assertEqual(self.store.record_runner_exit(os.getpid(), None)["status"], "not_holder")
        self.assertEqual(self.state(), before)
        self.runner = self.token(self.hosting)
        self.store.pause_runner(self.hosting, self.runner, "operator_pause")
        before = self.state()
        self.assertEqual(self.store.record_runner_exit(os.getpid(), None)["status"], "not_holder")
        self.assertEqual(self.state(), before)

    def test_each_exit_is_named_by_how_it_ended(self):
        for code, reason in ((75, "lease_lost"), (-9, "killed"), (1, "failed"), (0, "stopped_unrecorded")):
            with self.subTest(code=code):
                self.store.renew_runner(self.hosting, self.runner)
                self.assertEqual(self.store.record_runner_exit(os.getpid(), code)["status"], "recorded")
                self.assertEqual(self.state()["reason_code"], reason)
                self.runner = self.token(self.hosting)

    def test_a_paused_runner_that_exits_stays_paused(self):
        self.store.pause_runner(self.hosting, self.runner, "operator_pause")
        before = self.state()
        self.assertEqual(self.store.record_runner_exit(os.getpid(), 2)["status"], "not_holder")
        self.assertEqual(self.state(), before)

    def test_the_owner_is_told_wakes_are_not_going_out_while_work_waits(self):
        self.assertEqual(self.wakes()["runner"], {"live": True})
        self.assertNotIn("notice", self.wakes())
        self.now += 2000
        self.store.record_runner_exit(os.getpid(), -9)
        view = self.wakes()
        self.assertEqual(view["runner"], {"live": False, "state": "exited", "reason": "killed", "since_ms": self.now})
        self.now += 299_999
        self.assertNotIn("notice", self.wakes())
        self.now += 1
        self.assertEqual(self.wakes()["notice"], {"waiting_agents": 1})
        # Someone who owns no outcome is not told.
        self.assertNotIn("notice", self.wakes("agent-b"))

    def test_only_the_owner_of_an_outcome_where_the_work_waits_is_told(self):
        # agent-b owns an outcome of its own, where nothing waits for agent-a.
        created = self.command("workspace.create", {"id": "w-b", "title": "Its own", "purpose": "Elsewhere",
                                                    "team": ["agent-a"]}, actor="agent-b")
        self.assertEqual(created["status"], "committed", created)
        self.send_next("A second for agent-a")
        self.store.record_runner_exit(os.getpid(), -9)
        self.now += 300_000
        # One agent, however many deliveries wait for it.
        self.assertEqual(self.wakes()["notice"], {"waiting_agents": 1})
        self.assertNotIn("notice", self.wakes("agent-b"))

    def test_a_runner_that_stopped_renewing_is_said_to_have_stopped_when_its_lease_ended(self):
        lease = self.state()["lease_until_ms"]
        self.now = lease
        view = self.wakes()
        self.assertEqual(view["runner"], {"live": False, "state": "unrenewed", "since_ms": lease})
        self.now += 299_999
        self.assertNotIn("notice", self.wakes())
        self.now += 1
        self.assertEqual(self.wakes()["notice"], {"waiting_agents": 1})

    def test_no_notice_while_nothing_waits_for_a_routed_agent(self):
        for item in self.pending()["items"]:
            self.ack(item["id"])
        self.store.stop_runner(self.hosting, self.runner)
        self.now += 300_000
        view = self.wakes()
        self.assertEqual(view["runner"]["live"], False)
        self.assertNotIn("notice", view)

    def test_a_paused_runner_says_why(self):
        self.store.pause_runner(self.hosting, self.runner, "cleanup_failed")
        self.assertEqual(self.wakes()["notice"], {"waiting_agents": 1})
        self.assertEqual(self.wakes()["runner"], {"live": False, "state": "paused", "reason": "cleanup_failed"})


if __name__ == "__main__":
    unittest.main()
