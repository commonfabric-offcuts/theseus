from __future__ import annotations

import json
import sqlite3
from unittest.mock import patch

from aim_next import pulse_cadence
from aim_next.contract import Refusal
from reader_fixture import ReaderCase
import test_build_topics as builds
import test_pipeline_stages as stages
import test_topic_pulse_cadence_1300 as schedules
from test_topic_pulse_cadence_1300 import HOUR, START, clock


class TopicDefaultCase(ReaderCase):
    schedule = schedules.HeartbeatCase.schedule
    heartbeat = schedules.HeartbeatCase.heartbeat
    post = schedules.HeartbeatCase.post
    renew = schedules.HeartbeatCase.renew
    notices = schedules.HeartbeatCase.notices
    write = schedules.HeartbeatCase.write

    def setUp(self):
        with clock(START):
            super().setUp()

    def state(self):
        rows = self.sql("SELECT value FROM metadata WHERE key='pulse-cadence:t1'")
        return json.loads(rows[0][0]) if rows else {}

    def test_unset_and_previous_manual_default_are_quiet_until_public_activity(self):
        self.sql("DELETE FROM metadata WHERE key LIKE 'pulse-due:%' OR key='pulse-cadence:t1'")
        self.assertEqual(self.heartbeat()["cadence"], "after_activity")
        self.assertFalse(self.state())
        with clock(START):
            self.write()
        previous = dict(self.state(), cadence="hand", revision=0)
        self.sql("UPDATE metadata SET value=? WHERE key='pulse-cadence:t1'", (json.dumps(previous),))
        self.assertEqual(self.heartbeat()["cadence"], "after_activity")
        self.assertEqual(self.state(), previous)
        with clock(START + 1):
            self.post(whisper=True, addressees=["agent-b"])
        self.renew(START + HOUR)
        self.assertEqual(self.notices(), [])
        with clock(START + HOUR + 1):
            self.post()
            self.post()
        self.renew(START + HOUR + 1000)
        self.assertEqual(self.notices(), [("agent-b",)])

    def test_first_choice_is_explicit_even_if_it_matches_and_subsequent_repeats_are_idle(self):
        self.assertEqual(self.heartbeat()["cadence"], "after_activity")
        first = self.committed(self.schedule("after_activity"))
        self.assertEqual((first["changed"], first["revision"]), (True, 1))
        self.assertFalse(self.committed(self.schedule("after_activity", 1))["changed"])
        self.committed(self.schedule("hand", 1))
        self.post()
        self.write()
        self.assertEqual(self.heartbeat()["cadence"], "hand")
        self.assertNotIn("due", self.state())

    def test_conversation_is_a_topic_and_does_not_change_the_outcome_default(self):
        topic = self.sql("SELECT id FROM topics WHERE kind='conversation'")[0][0]
        self.assertEqual(self.store.view("owner", "topic_pulse", {"topic_id": topic})["heartbeat"]["cadence"],
                         "after_activity")
        self.assertEqual(self.store.view("owner", "outcome_pulse", {"workspace_id": "w1"})["heartbeat"]["cadence"],
                         "hand")
        with clock(START):
            self.committed(self.command("message.post", {"body": "A public conversation"}, {"topic_id": topic}))
        self.assertEqual(self.sql("SELECT value FROM metadata WHERE key LIKE 'pulse-due:%' ORDER BY value"),
                         sorted([(topic,), ("t1",)]))

    def test_no_writer_clears_the_default_until_new_public_writing(self):
        self.sql("UPDATE actors SET enabled=0 WHERE id='agent-a'")
        self.renew(START)
        self.assertNotIn("due", self.state())
        self.assertEqual(self.notices(), [])
        with clock(START + 1):
            self.post(whisper=True, addressees=["agent-b"])
        self.assertNotIn("due", self.state())
        self.sql("UPDATE actors SET enabled=1 WHERE id='agent-a'")
        self.renew(START + HOUR)
        self.assertEqual(self.notices(), [])
        with clock(START + HOUR + 1):
            self.post()
        self.assertEqual(self.state().get("due"), START + HOUR + 1)
        self.renew(START + HOUR + 1000)
        self.assertEqual(self.notices(), [("agent-a",)])

    def test_other_refusals_retry_in_an_hour(self):
        with clock(START):
            self.committed(self.schedule("after_activity"))
        with patch.object(self.store, "_request_pulse_refresh", side_effect=Refusal("OTHER", "Other refusal")):
            self.renew(START)
        self.assertEqual(self.state().get("due"), START + HOUR)
        self.renew(START + HOUR - 1000)
        self.assertEqual(self.notices(), [])
        self.renew(START + HOUR)
        self.assertEqual(self.notices(), [("agent-a",)])


class PieceDefaultCase(stages.PipelineCase):
    create_topic = builds.BuildTopicsCase.create_topic
    topic = builds.BuildTopicsCase.topic
    start = stages.StagesCase.start
    schedule = schedules.HeartbeatCase.schedule
    heartbeat = schedules.HeartbeatCase.heartbeat
    renew = schedules.HeartbeatCase.renew
    notices = schedules.HeartbeatCase.notices

    def setUp(self):
        with clock(START):
            super().setUp()
            self.committed(self.on())
            self.stages(*stages.STAGES)
            self.add("Test", section="now", size="small")

    def test_piece_projection_and_tick_cache_without_a_publish_scan(self):
        self.committed(self.start((1,)))
        self.assertEqual(self.heartbeat()["cadence"], "hand")
        self.assertIsNone(self.heartbeat()["next_due_ms"])
        with sqlite3.connect(str(self.path)) as db:
            db.row_factory = sqlite3.Row
            reads = []
            db.set_trace_callback(lambda sql: reads.append(sql) if "pipeline_pieces" in sql else None)
            pulse_cadence.published(db, "t1", "w1", START)
            self.assertEqual(reads, [])
            pulse_cadence.tick(self.store, db, START)
            self.assertEqual(len(reads), 1)
            pulse_cadence.published(db, "t1", "w1", START + HOUR)
            pulse_cadence.tick(self.store, db, START + HOUR)
            self.assertEqual(len(reads), 1)
            self.assertIsNone(db.execute("SELECT key FROM metadata WHERE key LIKE 'pulse-due:%'").fetchone())
        self.assertEqual(self.notices(), [])
        self.assertEqual(self.heartbeat()["cadence"], "hand")
        with clock(START + HOUR):
            self.assertTrue(self.committed(self.schedule("after_activity"))["changed"])
        self.renew(START + HOUR)
        self.assertEqual(self.notices(), [("agent-a",)])

    def test_explicit_manual_choice_survives_the_piece_default_and_writing(self):
        self.committed(self.start((1,)))
        self.renew(START)
        self.assertEqual(self.heartbeat()["cadence"], "hand")
        self.assertEqual(self.committed(self.schedule("hand"))["revision"], 1)
        self.assertFalse(self.committed(self.schedule("hand", 1))["changed"])
        self.committed(self.command("topic.pulse", {"headline": "Ready"}, {"topic_id": "t1"},
                                    {"pulse_revision": 0}, actor="agent-a"))
        self.assertEqual(self.heartbeat()["revision"], 1)
        self.assertEqual(self.heartbeat()["cadence"], "hand")

    def test_first_choice_of_hourly_before_first_tick_overrides_piece_default(self):
        self.committed(self.start((1,)))
        with clock(START):
            self.assertEqual(self.committed(self.schedule("after_activity"))["revision"], 1)
        self.renew(START)
        self.assertEqual(self.heartbeat()["cadence"], "after_activity")
        self.assertEqual(self.notices(), [("agent-a",)])

    def test_cached_default_tracks_piece_start_and_move(self):
        with clock(START):
            self.topic("second")
        self.renew(START)
        piece = self.committed(self.start((1,)))["piece_id"]
        self.assertEqual(self.heartbeat()["cadence"], "hand")
        with clock(START + HOUR):
            self.committed(self.command("message.post", {"body": "Progress"}, {"topic_id": "t1"}))
        self.renew(START + HOUR)
        saved = self.sql("SELECT value FROM metadata WHERE key='pulse-cadence:t1'")
        self.assertEqual(len(saved), 1)
        self.assertEqual(json.loads(saved[0][0])["cadence"], "hand")
        revision = self.sql("SELECT version FROM pipeline_pieces WHERE id=?", (piece,))[0][0]
        self.committed(self.command("pipeline.piece_move", {"topic_id": "second"}, {"piece_id": piece},
                                    {"piece_revision": revision}))
        self.assertEqual(self.heartbeat()["cadence"], "after_activity")
        self.assertEqual(self.store.view("owner", "topic_pulse", {"topic_id": "second"})["heartbeat"]["cadence"],
                         "hand")
