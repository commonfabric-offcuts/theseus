from __future__ import annotations

import sqlite3
from datetime import datetime
from unittest.mock import patch
from zoneinfo import ZoneInfo

from aim_next import delivery
from reader_fixture import ReaderCase


HOUR = 3_600_000
DAY = 24 * HOUR
TOPIC = {"topic_id": "t1"}


class PulseActivityCase(ReaderCase):
    def setUp(self):
        # Keep the original opening outside every simulated window.
        with patch("aim_next.conversation._now_ms", return_value=1):
            super().setUp()

    def read(self, now, actor="owner"):
        with patch("aim_next.delivery._now_ms", return_value=now):
            value = self.store.view(actor, "topic_pulse", TOPIC)
        self.assertNotIn("error", value, value)
        return value

    def post(self, sent, **args):
        with patch("aim_next.conversation._now_ms", return_value=sent):
            return self.committed(self.command("message.post", dict(body="Ready", **args), TOPIC))["message_id"]

    def plant(self, times, prefix="sample"):
        # Synthetic history in the isolated fixture. Every tenth message is a root.
        with sqlite3.connect(str(self.path)) as db:
            db.executemany(
                "INSERT INTO messages(id,topic_id,author_id,body,attachments,quotes,addressees,operation_id,"
                "sent_ms,reply_to) VALUES (?,'t1','owner','History','[]','[]','[]',?,?,?)",
                ((f"m-{prefix}-{i}", f"op-{prefix}-{i}", ms,
                  self.opening["id"] if i % 10 else None) for i, ms in enumerate(times)))

    def test_elapsed_hours_across_local_midnight_and_dst(self):
        zone = ZoneInfo("America/Los_Angeles")
        # The spring day skips 02:00. The fall day has two distinct 01:00s.
        for month, day, local_hours in [(3, 8, [0, 1, 3, 4]), (11, 1, [0, 1, 1, 2])]:
            start = int(datetime(2037, month, day, tzinfo=zone).timestamp() * 1000)
            now = start + DAY
            self.assertEqual([datetime.fromtimestamp((start + i * HOUR) / 1000, zone).hour
                              for i in range(4)], local_hours)
            # 500 older messages, 2,000 in the window, including both endpoints.
            times = [start - 6 * HOUR + i * 6 * HOUR // 499 for i in range(499)] + [start - 1]
            times += [start + i * DAY // 1999 for i in range(2000)]
            self.plant(times, str(month))
            value = self.read(now)
            self.assertIsNone(value["pulse"])
            expected = [sum(start + i * HOUR <= ms < start + (i + 1) * HOUR for ms in times)
                        for i in range(24)]
            expected[-1] += 1
            self.assertEqual(value["activity"], {"start_ms": start, "end_ms": now, "buckets": expected,
                             "dossier_births_ms": times[500::10], "capped": False})

    def test_boundary_hours_join_unsend_and_ask_lifetimes(self):
        start = 2_200_000_000_000
        now = start + DAY
        ask = self.post(start - 1, intent="ask", addressees=["agent-a"])
        root = self.post(start)
        self.post(start + HOUR - 1, reply_to=root)
        joined = self.post(start + HOUR)
        self.committed(self.command("stack.join", {"into": root}, {"message_id": joined}, {"join_revision": 0}))
        removed = self.post(now - 1)
        self.committed(self.command("message.unsend", target={"message_id": removed}))
        self.post(now, intent="ask", addressees=["agent-b"])
        self.post(now + 1)
        answer = self.read(now, "agent-a")
        self.assertEqual(answer["activity"]["buckets"], [2, 1] + [0] * 21 + [1])
        self.assertEqual(answer["activity"]["dossier_births_ms"], [start, now])
        other = self.store.view("agent-a", "topic", TOPIC)["topic"]["asks"]
        self.assertEqual(answer["asks"], [q for q in other if q["actor_id"] == "agent-a"])
        self.assertEqual([(q["message_id"], q["since_ms"]) for q in answer["asks"]], [(ask, start - 1)])
        self.assertEqual(self.read(now)["asks"], [])
        self.committed(self.command("message.post", {"body": "Yes", "reply_to": ask,
                                                     "reply_without_quote": "Answering the whole question"}, TOPIC,
                                    actor="agent-a"))
        self.assertEqual(self.read(now, "agent-a")["asks"], [])

    def test_cap_skips_private_messages_even_at_the_edge(self):
        now = 2_200_000_000_000
        self.plant([now - 3000 + i for i in range(3000)])
        before = self.read(now, "agent-b")
        self.assertEqual(sum(before["activity"]["buckets"]), 3000)
        self.assertFalse(before["activity"]["capped"])
        self.post(now, whisper=True, addressees=["agent-a"])
        self.assertEqual(self.read(now, "agent-b"), before)
        self.assertEqual(self.read(now, "owner")["activity"], before["activity"])
        recipient = self.read(now, "agent-a")["activity"]
        self.assertTrue(recipient["capped"])
        self.assertEqual(sum(recipient["buckets"]), 3000)
        self.assertEqual(recipient["dossier_births_ms"], before["activity"]["dossier_births_ms"][1:] + [now])
        self.post(now, reply_to=self.opening["id"])
        self.assertTrue(self.read(now, "agent-b")["activity"]["capped"])

    def test_live_activity_expires_without_rewriting_the_summary(self):
        now = 2_200_000_000_000
        self.committed(self.command("topic.pulse", {"headline": "Ready."}, TOPIC,
                                    {"pulse_revision": 0}, actor="agent-a"))
        self.post(now - HOUR)
        self.post(now, whisper=True, addressees=["agent-a"])
        recipient = self.read(now, "agent-a")
        public = self.read(now, "agent-b")
        self.assertEqual(recipient["activity"]["dossier_births_ms"], [now - HOUR, now])
        self.assertEqual(public["activity"]["dossier_births_ms"], [now - HOUR])
        self.assertEqual(recipient["activity"]["buckets"], [0] * 23 + [2])
        self.assertEqual(public["activity"]["buckets"], [0] * 23 + [1])
        later = self.read(now + DAY + 1, "agent-a")
        self.assertEqual(later["activity"]["buckets"], [0] * 24)
        self.assertEqual(later["activity"]["dossier_births_ms"], [])
        for field in ("pulse", "relevant_versions"):
            self.assertEqual(recipient[field], public[field])
            self.assertEqual(later[field], recipient[field])

    def test_reader_asks_respect_held_words_and_do_not_expose_other_readers_asks(self):
        now = delivery._now_ms()
        one = self.post(now, intent="ask", addressees=["agent-a"])
        two = self.post(now, intent="ask", addressees=["agent-b"])
        self.committed(self.command("message.edit_open", {"holder": "desk"}, {"message_id": one}))
        asks = self.read(now, "agent-a")["asks"]
        self.assertEqual([ask["message_id"] for ask in asks], [one])
        self.assertTrue(asks[0]["withheld"])
        self.assertFalse(asks[0]["excerpt"])
        self.assertEqual(self.sql("SELECT message_id FROM message_first_exposures WHERE message_id IN (?,?)",
                                  (one, two)), [])

    def test_scan_uses_topic_sequence_index_without_sort(self):
        from aim_next.topic_pulse import ACTIVITY
        plan = self.sql("EXPLAIN QUERY PLAN " + ACTIVITY,
                        {"actor": "owner", "topic": "t1", "start": 1, "now": DAY + 1, "probe": 3001})
        self.assertTrue(any("SEARCH m USING INDEX topic_messages (topic_id=?)" in row[3] for row in plan), plan)
        self.assertFalse(any("TEMP B-TREE" in row[3] for row in plan), plan)
