from __future__ import annotations

"""Carry the exact Ask and lane sources until a retirement can be finalized."""

import json
import uuid
from urllib.parse import urlencode

from .contract import Refusal, _json
from .message_edit import current_words, holding
from .piece_clock import PREFIX as CLOCK_PREFIX
from .removal import ACTIVE

PLAN_PREFIX = 'retirement_handoff.v1:'


class RetirementHandoff:
    def _retirement_ask_topic(self, db, actor, successor, topic_id):
        try:
            topic = self._topic(db, actor, topic_id)
            self._topic(db, successor, topic_id)
            self._workspace(db, successor, topic['workspace_id'])
        except Refusal:
            return None
        if (topic['archived'] or topic['replaced_by'] is not None
                or self._closed(db, topic['workspace_id']) is not None
                or not self._may_say(db, topic, actor)):
            return None
        return topic

    def _retiring_asks(self, db, actor, agent, successor):
        asks = []
        topics = db.execute(
            'SELECT topic_id FROM topic_waiting INDEXED BY reader_waiting '
            'WHERE actor_id=? AND archived=0 AND ask_message_id IS NOT NULL ORDER BY topic_id', (agent,)).fetchall()
        for row in topics:
            topic = self._retirement_ask_topic(db, actor, successor, row['topic_id'])
            if topic is None:
                continue
            for ask in self._iter_waiting_asks(db, topic, agent):
                if ask['private_to'] is None and successor not in json.loads(ask['addressees']):
                    revision = db.execute('SELECT coalesce(max(revision),1) FROM message_revisions WHERE message_id=?',
                                          (ask['id'],)).fetchone()[0]
                    asks.append({'id': ask['id'], 'revision': revision, 'topic_id': topic['id']})
        return asks

    def _retiring_lanes(self, db, actor, agent, successor):
        rows = db.execute(
            'SELECT DISTINCT p.id,p.workspace_id FROM pipeline_stage_entries e INDEXED BY open_entries '
            'JOIN pipeline_pieces p ON p.id=e.piece_id JOIN workspaces w ON w.id=p.workspace_id '
            'JOIN workspace_members m ON m.workspace_id=w.id AND m.actor_id=? '
            'JOIN metadata clock ON clock.key=?||p.id '
            "WHERE e.left_ms IS NULL AND p.kind='piece' AND (w.owner_id=? OR w.coordinator_id=?) ORDER BY p.id",
            (successor, CLOCK_PREFIX, actor, actor)).fetchall()
        lanes = []
        for row in rows:
            if self._closed(db, row['workspace_id']) is not None:
                continue
            state = self._clock_state(db, row['id'])
            if state['lane'] == agent and state['lanes']:
                lanes.append({'piece_id': row['id'], 'source': state['lanes'][-1]['source']})
        return lanes

    def _stage_retired_asks_and_lanes(self, db, actor, agent, successor, retirement_id):
        asks = self._retiring_asks(db, actor, agent, successor)
        lanes = self._retiring_lanes(db, actor, agent, successor)
        if asks or lanes:
            db.execute('INSERT INTO metadata(key,value) VALUES (?,?)',
                       (PLAN_PREFIX + retirement_id, _json({'asks': asks, 'lanes': lanes})))
        return len(asks), len(lanes)

    def _retirement_reask(self, db, retirement, planned):
        actor, successor = retirement['retired_by'], retirement['handoff_to']
        source = db.execute(
            "SELECT m.id,m.topic_id FROM messages m WHERE m.id=? AND m.intent='ask' "
            "AND m.private_to IS NULL AND m.topic_id=? AND " + ACTIVE +
            " AND NOT EXISTS (SELECT 1 FROM message_withdrawals x WHERE x.message_id=m.id) "
            "AND NOT EXISTS (SELECT 1 FROM question_closures c WHERE c.message_id=m.id)",
            (planned['id'], planned['topic_id'])).fetchone()
        if source is None or holding(db, source['id']):
            return False
        topic = self._retirement_ask_topic(db, actor, successor, source['topic_id'])
        if topic is None:
            return False
        body, revision, _ = current_words(db, source['id'], plain=True)
        if revision != planned['revision']:
            return False
        args = {
            'body': 'Please take over this question.',
            'intent': 'ask',
            'addressees': [successor],
            'divergence_reason': 'A new question for the successor to a retired agent',
        }
        if body.strip():
            args['quotes'] = [{'source': {'kind': 'message', 'id': source['id'], 'revision': revision}, 'excerpt': body}]
        else:
            query = urlencode({'topic': topic['id'], 'message': source['id']})
            args['body'] = f'Please take over [the original question](?{query}).'
        block = db.execute('SELECT kind,ref FROM message_blocks WHERE message_id=?', (source['id'],)).fetchone()
        if block is not None:
            args['blocks'] = dict(block)
        self._command_message_post(db, actor, {
            'kind': 'message.post', 'target': {'topic_id': topic['id']}, 'args': args, 'expected': {},
            'operation_id': 'retirement-ask-' + uuid.uuid4().hex,
        })
        if topic['kind'] == 'conversation':
            # The fresh item carries this work. Keep any independent wait
            # on the original item and never record a fictitious answer.
            db.execute('UPDATE conversation_items SET settled=1 WHERE message_id=? AND settled=0 '
                       'AND NOT EXISTS (SELECT 1 FROM conversation_waits WHERE ask_id=?)',
                       (source['id'], source['id']))
        return True

    def _retirement_move_lane(self, db, retirement, planned):
        actor, successor = retirement['retired_by'], retirement['handoff_to']
        piece, workspace = self._piece(db, actor, planned['piece_id'])
        state = self._clock_state(db, piece['id'])
        if state['lane'] != retirement['actor_id'] or not state['lanes'] or state['lanes'][-1]['source'] != planned['source']:
            return False
        if self._closed(db, workspace['id']) is not None or not db.execute(
                'SELECT 1 FROM workspace_members WHERE workspace_id=? AND actor_id=? '
                'AND EXISTS (SELECT 1 FROM pipeline_stage_entries WHERE piece_id=? AND left_ms IS NULL)',
                (workspace['id'], successor, piece['id'])).fetchone():
            return False
        self._clock_event(db, actor, piece, workspace, state,
                          {'kind': 'lane', 'lane': successor, 'work_class': state['work_class'], 'source': planned['source']},
                          'retirement-lane-' + uuid.uuid4().hex)
        return True

    def _finalize_retired_asks_and_lanes(self, db, retirement):
        """Apply the staged acts in the retirement finalizer's transaction."""
        key = PLAN_PREFIX + retirement['id']
        stored = db.execute('SELECT value FROM metadata WHERE key=?', (key,)).fetchone()
        counts = {'asks': 0, 'lanes': 0}
        if stored is None:
            return counts
        try:
            self._actor(db, retirement['retired_by'])
            self._retirement_successor(db, retirement['actor_id'], retirement['handoff_to'])
        except Refusal:
            db.execute('DELETE FROM metadata WHERE key=?', (key,))
            return counts
        plan = json.loads(stored['value'])
        for kind, apply in (('asks', self._retirement_reask), ('lanes', self._retirement_move_lane)):
            for entry in plan[kind]:
                db.execute('SAVEPOINT retirement_handoff')
                try:
                    counts[kind] += int(apply(db, retirement, entry))
                except Refusal:
                    # A now-closed or moved record can invalidate one handoff.
                    # Roll back that act while retaining the other eligible work.
                    db.execute('ROLLBACK TO retirement_handoff')
                db.execute('RELEASE retirement_handoff')
        db.execute('DELETE FROM metadata WHERE key=?', (key,))
        return counts
