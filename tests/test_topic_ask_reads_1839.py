from __future__ import annotations

from contextlib import closing, nullcontext
from unittest.mock import patch

from aim_next import conversation, outcome_asks, store as storage
from test_pipeline_steering import PipelineCase


class TopicAskReads(PipelineCase):
    def ask(self, text):
        return self.post(text, actor="owner", intent="ask", addressees=["agent-a"])

    def target(self, mid):
        with closing(storage._connect(self.path, write=True)[0]) as db, db:
            db.execute("INSERT OR IGNORE INTO outcome_targets(workspace_id,version) VALUES ('w1',1)")
            db.execute("INSERT INTO outcome_target_revisions(workspace_id,revision,text,proposed_by,"
                       "proposed_ms,ask_message_id) VALUES ('w1',1,'Target','owner',1,?)", (mid,))

    def test_nested_and_standalone_match_exact_reads_with_one_batch(self):
        self.target(self.ask("Propose a target"))
        self.ask("Check the date")
        self.ask("Check the link")
        statements = []
        connect = storage._connect

        def traced(*args, **kwargs):
            db, settings = connect(*args, **kwargs)
            db.set_trace_callback(statements.append)
            return db, settings

        def snapshot(view):
            statements.clear()
            reply = self.store._view("agent-a", view, {"topic_id": "t1"}, marks=False)
            self.assertNotIn("error", reply, reply)
            batches = sum(sql.startswith(("SELECT ask_message_id FROM pipeline_stage_entries",
                                          "SELECT ask_message_id FROM outcome_target_revisions"))
                          for sql in statements)
            exact = sum(sql.startswith("SELECT 1 FROM outcome_target_revisions WHERE workspace_id=")
                        for sql in statements)
            return reply, batches, exact

        with patch.object(storage, "_connect", traced):
            for view in ("topic_opening", "topic_dossiers"):
                with self.subTest(view=view):
                    with patch.object(conversation, "record_asks_read", return_value=nullcontext(), create=True):
                        expected, _, lookups = snapshot(view)
                    self.assertGreater(lookups, 1)
                    for _ in range(2):
                        with patch.object(outcome_asks, "_RecordAskRead", wraps=outcome_asks._RecordAskRead) as new:
                            self.assertEqual(snapshot(view), (expected, 2, 0))
                            self.assertEqual(new.call_count, 1)
                    with patch.object(outcome_asks, "_RECORD_TARGET_LIMIT", 0):
                        self.assertEqual(snapshot(view), (expected, 2, lookups))

    def test_nested_scope_reuses_only_its_connection_and_unwinds_on_error(self):
        active = outcome_asks._record_asks_read.get
        with closing(storage._connect(self.path)[0]) as a, closing(storage._connect(self.path)[0]) as b:
            with outcome_asks.record_asks_read(a):
                outer = active()
                with outcome_asks.record_asks_read(a):
                    self.assertIs(active(), outer)
                with self.assertRaises(ValueError), outcome_asks.record_asks_read(b):
                    self.assertIs(active().db, b)
                    self.assertIsNot(active(), outer)
                    raise ValueError
                self.assertIs(active(), outer)
            self.assertIsNone(active())

    def test_topic_opening_reloads_record_and_held_asks_after_exposure_rollback(self):
        mid = self.ask("Review this proposal")
        phases = []
        header = self.store._view_topic

        def probe(db, actor, args):
            phases.append((db, outcome_asks.record_ask(db, mid, "w1", "t1"),
                           outcome_asks.held_ask(db, "t1", actor)))
            return header(db, actor, args)

        def between():
            self.assertIsNone(outcome_asks._record_asks_read.get())
            self.target(mid)

        with patch.object(self.store, "_view_topic", probe):
            answer = self.store._view("agent-a", "topic_opening", {"topic_id": "t1"}, between=between)
        self.assertNotIn("error", answer, answer)
        self.assertEqual(phases, [(phases[0][0], False, None), (phases[0][0], True, mid)])
        self.assertIsNone(outcome_asks._record_asks_read.get())
