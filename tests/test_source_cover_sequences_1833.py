from __future__ import annotations

"""Compare visible source clocks with the original grouped history on scratch Core data."""
import json

from aim_next import source_item_covers as covers
from aim_next.store import _connect
from aim_next.whispers import VISIBLE
from test_source_item_covers import Fixture


GROUPED = ("SELECT c.resource_id,max(c.seq) AS seq FROM changes c INDEXED BY source_cover_changes "
           "CROSS JOIN messages m ON m.id=c.resource_id WHERE c.scope_kind='actor' AND c.scope_id=:actor "
           "AND c.resource_kind='source_cover_read' AND m.topic_id=:topic AND " + VISIBLE +
           " GROUP BY c.resource_id")


class SourceSequencesCase(Fixture):
    def scratch(self):
        db, _ = _connect(self.path, write=True)
        self.addCleanup(db.close)
        db.execute("BEGIN IMMEDIATE")
        return db

    def compare(self, db, actor, topic):
        expected = db.execute(GROUPED, {'actor': actor, 'topic': topic}).fetchall()
        rows = covers._sequence_rows(db, actor, topic).fetchall()
        self.assertEqual(rows, expected)  # sqlite3.Row compares column names and values in order.
        return [(row['resource_id'], row['seq']) for row in rows]

    def test_historical_members_obey_scope_topic_whispers_and_removals(self):
        root = self.post('Report')
        reply = self.post('Former source', reply_to=root)
        private = self.post('Private source', reply_to=root, whisper=True, addressees=['agent-a'])
        gone = self.post('Unsent', reply_to=root)
        self.topic('elsewhere')
        other = self.post('Another topic', topic='elsewhere')
        db = self.scratch()
        db.executemany("INSERT INTO message_removals VALUES (?,?, 'owner',1,?)",
                       [(gone, 'unsent', 'remove'), (reply, 'retracted', 'retract')])
        self.assertEqual(self.compare(db, 'owner', 't1'), [])
        clocks = {}
        for actor in ('owner', 'agent-a', 'agent-b'):
            clocks[actor] = latest = {}
            for mid in (reply, root, reply, private, gone, other, 'missing'):
                latest[mid] = db.execute("INSERT INTO changes(scope_kind,scope_id,resource_kind,resource_id,version) "
                                         "VALUES ('actor',?,'source_cover_read',?,1)", (actor, mid)).lastrowid
            db.execute("INSERT INTO changes(scope_kind,scope_id,resource_kind,resource_id,version) VALUES "
                       "('workspace',?,'source_cover_read',?,1), ('actor',?,'source_cover',?,1)",
                       (actor, root, actor, root))
        for actor, latest in clocks.items():
            visible = [root, reply] if actor == 'agent-b' else [root, reply, private]
            self.assertEqual(self.compare(db, actor, 't1'), sorted((mid, latest[mid]) for mid in visible))
            self.assertEqual(self.compare(db, actor, 'elsewhere'), [(other, latest[other])])
            self.assertEqual(self.compare(db, actor, 'empty'), [])
            self.assertEqual(covers.read_sequence(db, actor, root), max(latest[mid] for mid in visible))
        self.assertEqual(self.compare(db, 'absent', 't1'), [])

    def test_binary_order_across_more_than_a_thousand_distinct_keys(self):
        db = self.scratch()
        keys = ['', 'a', 'A', 'aa', 'é', 'e\u0301', '🧭'] + ['key-%d' % n for n in range(1100)]
        db.executemany("INSERT INTO messages(id,topic_id,author_id,body,attachments,quotes,addressees,operation_id) "
                       "VALUES (?,'t1','owner','Report','[]','[]','[]',?)", [(mid, mid) for mid in keys])
        db.executemany("INSERT INTO changes(scope_kind,scope_id,resource_kind,resource_id,version) "
                       "VALUES ('actor','owner','source_cover_read',?,1)", [(mid,) for mid in reversed(keys)])
        self.assertEqual([mid for mid, seq in self.compare(db, 'owner', 't1')], sorted(keys))

    def test_superseded_history_costs_key_seeks(self):
        keys = [self.post('Source %d' % n) for n in range(6)]
        db = self.scratch()
        db.execute("WITH RECURSIVE history(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM history WHERE n<10000) "
                   "INSERT INTO changes(scope_kind,scope_id,resource_kind,resource_id,version) "
                   "SELECT 'actor','owner','source_cover_read',value,1 FROM history CROSS JOIN json_each(?)",
                   (json.dumps(keys),))
        self.assertEqual(len(self.compare(db, 'owner', 't1')), len(keys))
        statements = []
        ticks = 0

        def tick():
            nonlocal ticks
            ticks += 1
            return 0

        db.set_trace_callback(statements.append)
        db.set_progress_handler(tick, 100)
        try:
            covers._sequence_rows(db, 'owner', 't1').fetchall()
        finally:
            db.set_progress_handler(None, 0)
            db.set_trace_callback(None)
        self.assertLess(ticks, 100, 'six keys should take fewer than 10,000 VM instructions')
        self.assertEqual(len(statements), 1)
        plan = [r[3] for r in db.execute('EXPLAIN QUERY PLAN ' + statements[0])]
        seeks = [line for line in plan if 'SEARCH' in line and 'USING COVERING INDEX source_cover_changes' in line]
        self.assertGreaterEqual(len(seeks), 3, plan)
