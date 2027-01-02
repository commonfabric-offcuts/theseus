"""Browser stamps distinguish an idle lease from other work in its transaction."""
from __future__ import annotations

import json
from unittest.mock import patch

import test_action_schedules_1637 as schedules
import test_pipeline_steering as pipeline
from test_wake_contract import own_cases


def light(case):
    return json.loads(case.sql("SELECT value FROM metadata WHERE key='health_light'")[0][0])


@own_cases
class RenewalCase(pipeline.PipelineCase):
    def start(self, now):
        self.now = now
        clock = patch("aim_next.delivery._now_ms", side_effect=lambda: self.now)
        clock.start()
        self.addCleanup(clock.stop)
        self.guard = self.store.runner_guard("renewal-test")
        self.guard.__enter__()
        self.addCleanup(self.guard.close)
        self.token = self.store.acquire_runner(self.guard)["runner_token"]
        self.renew()  # Drain first-run cadence setup before measuring the next tick.

    def renew(self):
        result = self.store.renew_runner(self.guard, self.token)
        self.assertEqual(result["status"], "renewed")
        return result["lease_until_ms"]

    def test_only_the_commit_and_health_deadline_advance_until_expiry(self):
        self.start(1000)
        self.post("Update the list", actor="owner", intent="tell", addressees=["agent-a"])
        before = light(self)
        self.assertGreater(before["browser_content"], before["browser_for_you"])
        for _ in range(2):
            self.now += 9000
            until = self.renew()
            self.assertEqual(until, self.now + 30000)
            self.assertEqual(self.sql("SELECT value FROM metadata WHERE key='health_due'"), [(str(until),)])
            after = light(self)
            self.assertEqual(after, dict(before, seq=before["seq"] + 1))
            before = after

        self.now = until - 1
        self.assertEqual(self.store.settle_health_due(until)["status"], "early")
        self.assertEqual(light(self)["red"], [])
        self.now = until
        self.assertEqual(self.store.settle_health_due(until)["status"], "settled")
        self.assertEqual(light(self)["red"], ["runner"])
        self.assertEqual(self.store.renew_runner(self.guard, self.token)["status"], "lost")
        self.assertEqual(self.store.acquire_runner(self.guard)["status"], "acquired")
        self.assertEqual(light(self)["red"], [])

    def test_a_write_before_the_lease_also_advances_content(self):
        def prune(store, db, plan):
            db.execute("INSERT INTO metadata VALUES ('renewal-test', 'pruned')")

        self.start(1000)
        self.store._day_cover_pruning = True
        with patch("aim_next.day_cover_history.prune", prune):
            self.renew()
        self.assertEqual(self.sql("SELECT value FROM metadata WHERE key='renewal-test'"), [("pruned",)])
        after = light(self)
        self.assertEqual(after["browser_content"], after["seq"])

    def test_renewal_that_settles_a_health_deadline_refreshes_even_without_a_notice(self):
        self.committed(self.on(ships_in_releases=True))
        sent = self.store.view("owner", "health", {})["read_ms"]
        asks = []
        for offset in (0, 9000):
            with patch("aim_next.conversation._now_ms", return_value=sent + offset):
                asks.append(self.post("Please check this", actor="owner", intent="ask", addressees=["agent-a"]))

        self.start(sent + 300000 - 9000)
        self.assertEqual(light(self)["red"], [])
        # The second Ask changes the open Health page even though it is already red.
        for count in (1, 2):
            self.now += 9000
            self.assertEqual(self.sql("SELECT value FROM metadata WHERE key='health_due'"), [(str(self.now),)])
            self.renew()
            after = light(self)
            self.assertIn("owner_posts", after["red"])
            posts = self.store.view("agent-a", "health", {})["owner_posts"]["items"]
            self.assertCountEqual([row["message_id"] for row in posts], asks[:count])
            self.assertEqual(self.sql("SELECT id FROM messages WHERE author_id='theseus' AND body LIKE 'Health: %'"), [])
            self.assertEqual(self.store.settle_health_due(self.now)["status"], "unchanged")
            self.assertEqual(after["browser_content"], after["seq"])

    def test_a_health_notice_due_during_renewal_still_reaches_readers(self):
        self.committed(self.on(ships_in_releases=True))
        ask = self.post("Check this drop", actor="owner", intent="ask", addressees=["agent-a"])
        sent = self.sql("SELECT sent_ms FROM messages WHERE id=?", (ask,))[0][0]
        self.start(sent + 900000 - 9000)
        notices = "SELECT body FROM messages WHERE author_id='theseus' AND body LIKE 'Health: %'"
        self.assertEqual(self.sql(notices), [])
        self.now += 9000
        commit = self.store._health_commit

        def check_lease_only(db, *args, **kwargs):
            self.assertEqual(db.total_changes, 1, "Only the lease was written before Health ran")
            return commit(db, *args, **kwargs)

        with patch.object(self.store, "_health_commit", check_lease_only):
            self.renew()
        (body,), = self.sql(notices)
        self.assertIn("has not answered this post after fifteen minutes", body)
        self.assertIn(ask, body)
        after = light(self)
        self.assertEqual((after["browser_content"], after["browser_for_you"]), (after["seq"], after["seq"]))


@own_cases
class ScheduledRenewalCase(schedules.ScheduleCase):
    def test_due_schedule_in_the_same_renewal_advances_content(self):
        self.committed(self.config(schedules.DAILY))
        self.renew(schedules.NOW + schedules.HOUR - 9000)
        self.assertEqual(self.notices(), [])
        self.renew(schedules.NOW + schedules.HOUR)
        self.assertEqual([body for _, _, body in self.notices()], ["Scheduled: Check the draft"])
        after = light(self)
        self.assertEqual(after["browser_content"], after["seq"])
