from contextlib import contextmanager
import sqlite3
from unittest.mock import patch

from aim_next import store as store_module
from aim_next.health import HEALTH_ACTOR
from reader_fixture import ReaderCase
from test_schedule_timing import utc_ms


TOPIC = {"topic_id": "t1"}
HOUR = 3600000
START = utc_ms("2027-03-13T16:00:00Z")


@contextmanager
def clock(ms):
    with patch("aim_next.delivery._now_ms", return_value=ms), patch("aim_next.conversation._now_ms", return_value=ms):
        yield


class HeartbeatCase(ReaderCase):
    def schedule(self, value, revision=0, topic="t1", **kwargs):
        return self.command("topic.pulse_cadence", {"cadence": value}, {"topic_id": topic},
                            {"cadence_revision": revision}, **kwargs)

    def heartbeat(self, actor="owner"):
        return self.store.view(actor, "topic_pulse", TOPIC)["heartbeat"]

    def write(self, revision=0):
        return self.committed(self.command("topic.pulse", {"headline": f"Update {revision}."}, TOPIC,
                                           {"pulse_revision": revision}, actor="agent-b"))

    def post(self, **extra):
        return self.committed(self.command("message.post", dict(body="New public information", **extra), TOPIC))

    def renew(self, ms):
        with clock(ms), self.store.runner_guard("heartbeat-test") as guard:
            runner = self.store.acquire_runner(guard, lease_ms=1000)
            self.assertEqual(runner["status"], "acquired")
            self.assertEqual(self.store.renew_runner(guard, runner["runner_token"], lease_ms=1000)["status"], "renewed")

    def notices(self):
        return self.sql("SELECT private_to FROM messages WHERE author_id=? AND operation_id LIKE 'pulse-refresh:%' "
                        "ORDER BY seq", (HEALTH_ACTOR,))

    def test_activity_default_shared_permission_fence_and_unschedule(self):
        self.assertEqual(self.heartbeat(), dict(cadence="after_activity", revision=0, writer_id="agent-a",
                                                coordinator=True, can_change=True, next_due_ms=None))
        self.participation("other-reader", True)
        self.assertFalse(self.heartbeat("other-reader")["can_change"])
        self.rejected(self.schedule("morning", actor="other-reader"), "FORBIDDEN")
        self.rejected(self.schedule("weekly"), "INVALID_ARGUMENT")
        self.rejected(self.schedule(["morning"]), "INVALID_ARGUMENT")
        # The public opening arms the new default. A summary clears it.
        with clock(START):
            self.write()
        self.renew(START)
        self.assertEqual(self.notices(), [])
        with clock(START):
            first = self.schedule("after_activity", op="change")
            self.assertEqual(self.committed(first), dict(topic_id="t1", cadence="after_activity", revision=1, changed=True))
            self.assertEqual(self.heartbeat("other-reader")["cadence"], "after_activity")
            self.assertFalse(self.committed(self.schedule("after_activity", 1))["changed"])
            self.rejected(self.schedule("morning"), "REVISION_CONFLICT")
            self.committed(self.schedule("hand", 1))
            self.assertEqual(self.schedule("after_activity", op="change"), first)
        self.renew(START + 24 * HOUR)
        self.assertEqual(self.notices(), [])
        self.assertEqual(self.heartbeat()["revision"], 2)
        self.assertEqual(self.sql("SELECT version FROM changes WHERE resource_kind='topic_pulse_cadence' ORDER BY seq"),
                         [(1,), (2,)])
        self.sql("UPDATE topics SET archived=1 WHERE id='t1'")
        self.rejected(self.schedule("morning", 2), "PULSE_TOPIC_UNAVAILABLE")

    def test_activity_coalesces_and_respects_each_changed_summary_and_shared_pending(self):
        with clock(START):
            self.write()
            self.committed(self.schedule("after_activity"))
            self.assertEqual(self.heartbeat()["next_due_ms"], START + HOUR)
            self.assertEqual(self.heartbeat()["writer_id"], "agent-b")
            # A post in the same millisecond after publication is new.
            self.post()
        self.renew(START + HOUR - 1000)
        self.assertEqual(self.notices(), [])
        self.renew(START + HOUR)
        self.assertEqual(self.notices(), [("agent-b",)])
        with clock(START + HOUR + 1000):
            self.assertFalse(self.committed(self.command("topic.pulse_refresh", {}, TOPIC))["requested"])
            self.post()
        self.renew(START + 2 * HOUR)
        self.assertEqual(len(self.notices()), 1)
        with clock(START + 2 * HOUR):
            self.write(1)
        self.renew(START + 3 * HOUR)
        self.assertEqual(len(self.notices()), 1)
        with clock(START + 4 * HOUR):
            self.post()
        self.renew(START + 4 * HOUR)
        self.assertEqual(len(self.notices()), 2)

    def test_quiet_private_removed_and_held_messages_do_not_prompt_a_writer(self):
        with clock(START):
            self.write()
            self.committed(self.schedule("after_activity"))
        with clock(START + 1):
            self.post(whisper=True, addressees=["agent-b"])
            removed = self.post()["message_id"]
            self.committed(self.command("message.unsend", {}, {"message_id": removed}))
            held = self.post()["message_id"]
        with patch("aim_next.message_edit.is_held", side_effect=lambda db, ident, now: ident == held):
            self.renew(START + HOUR)
        self.assertEqual(self.notices(), [])
        self.renew(START + HOUR + 60000)
        self.assertEqual(self.notices(), [("agent-b",)])

    def test_morning_tracks_pacific_spring_and_fall_with_quiet_and_missed_days(self):
        with clock(START):
            self.write()
            self.committed(self.schedule("morning"))
        spring = utc_ms("2027-03-14T14:00:00Z")
        self.assertEqual(self.heartbeat()["next_due_ms"], spring)
        self.renew(spring)
        self.assertEqual(self.notices(), [])
        with clock(spring + 1):
            self.post()
        self.renew(spring + 24 * HOUR - 1000)
        self.assertEqual(self.notices(), [])
        self.renew(spring + 24 * HOUR)
        self.assertEqual(self.notices(), [("agent-b",)])
        self.renew(utc_ms("2027-11-06T16:00:00Z"))
        fall = utc_ms("2027-11-07T15:00:00Z")
        self.assertEqual(self.heartbeat()["next_due_ms"], fall)
        with clock(fall - HOUR):
            self.write(1)
            self.post()
        self.renew(fall - 1000)
        self.assertEqual(len(self.notices()), 1)
        self.renew(fall)
        self.assertEqual(len(self.notices()), 2)

    def test_unavailable_writer_waits_for_another_post_and_archived_topic_stays_quiet(self):
        with clock(START):
            self.committed(self.schedule("after_activity"))
        self.sql("UPDATE actors SET enabled=0 WHERE id='agent-a'")
        self.assertIsNone(self.heartbeat()["writer_id"])
        self.renew(START)
        self.assertEqual(self.notices(), [])
        self.assertEqual(self.sql("SELECT key FROM metadata WHERE key LIKE 'pulse-due:%'"), [])
        self.sql("UPDATE actors SET enabled=1 WHERE id='agent-a'")
        self.renew(START + HOUR)
        self.assertEqual(self.notices(), [])
        with clock(START + HOUR):
            self.post()
        self.renew(START + HOUR + 1000)
        self.assertEqual(self.notices(), [("agent-a",)])
        with clock(START + HOUR + 1000):
            self.write()
            self.post()
        self.sql("UPDATE topics SET archived=1 WHERE id='t1'")
        self.renew(START + 2 * HOUR + 1000)
        self.assertEqual(self.notices(), [("agent-a",)])

    def test_existing_summary_ignores_older_messages_and_idle_tick_reads_only_the_index(self):
        with clock(START):
            self.write()
            # Simulate a summary written before cadence metadata existed.
            self.sql("DELETE FROM metadata WHERE key='pulse-cadence:t1'")
            self.committed(self.schedule("after_activity"))
        self.renew(START + HOUR)
        self.assertEqual(self.notices(), [])
        statements = []
        connect = store_module._connect

        def traced(*args, **kwargs):
            db, settings = connect(*args, **kwargs)
            db.set_trace_callback(statements.append)
            return db, settings

        with patch.object(store_module, "_connect", new=traced):
            self.renew(START + 2 * HOUR)
        reads = [s for s in statements if "pulse-due:" in s or "pulse-cadence:" in s or "topic_pulses" in s]
        self.assertEqual(len(reads), 1)
        self.assertIn("pulse-due:", reads[0])
        self.assertIn("SEARCH metadata USING INDEX", self.sql("EXPLAIN QUERY PLAN " + reads[0])[0][-1])
        with clock(START + 2 * HOUR):
            self.post()
        self.renew(START + 2 * HOUR + 1000)
        self.assertEqual(self.notices(), [("agent-b",)])

    def test_morning_retries_a_hold_and_unavailable_writer_then_returns_to_seven(self):
        with clock(START):
            self.committed(self.schedule("morning"))
        due = utc_ms("2027-03-14T14:00:00Z")
        with patch("aim_next.message_edit.is_held", return_value=True):
            self.renew(due)
        self.assertEqual(self.notices(), [])
        self.assertEqual(self.heartbeat()["next_due_ms"], due + 60000)
        self.sql("UPDATE actors SET enabled=0 WHERE id='agent-a'")
        self.renew(due + 60000)
        self.assertEqual(self.notices(), [])
        self.assertEqual(self.heartbeat()["next_due_ms"], due + 60000 + HOUR)
        self.sql("UPDATE actors SET enabled=1 WHERE id='agent-a'")
        self.renew(due + 60000 + HOUR)
        self.assertEqual(self.notices(), [("agent-a",)])
        tomorrow = due + 24 * HOUR
        self.assertEqual(self.heartbeat()["next_due_ms"], tomorrow)
        # A delayed check just before seven must keep today's slot.
        with clock(tomorrow - HOUR):
            self.write()
            self.post()
        with patch("aim_next.message_edit.is_held", return_value=True):
            self.renew(tomorrow + 24 * HOUR - 30000)
        self.assertEqual(self.heartbeat()["next_due_ms"], tomorrow + 24 * HOUR)
        self.renew(tomorrow + 24 * HOUR)
        self.assertEqual(self.notices(), [("agent-a",), ("agent-b",)])

    def test_lease_tick_reads_only_due_topics_in_batches_of_twenty(self):
        with sqlite3.connect(self.path) as db:
            db.executemany("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES (?,'w1','Other','owner',1)",
                           [(f"extra-{i}",) for i in range(24)])
        with clock(START):
            self.committed(self.schedule("morning"))
            for i in range(24):
                self.committed(self.schedule("morning" if i < 20 else "hand", topic=f"extra-{i}"))
        due = utc_ms("2027-03-14T14:00:00Z")
        from aim_next import pulse_cadence
        with patch.object(pulse_cadence, "_check", wraps=pulse_cadence._check) as check:
            self.renew(due - 1000)
            self.assertEqual(check.call_count, 0)
            self.renew(due)
            self.assertEqual(check.call_count, 20)
            self.renew(due + 1000)
            self.assertEqual(check.call_count, 21)
            self.renew(due + 2000)
            self.assertEqual(check.call_count, 21)
        self.assertEqual(self.notices(), [("agent-a",)])
