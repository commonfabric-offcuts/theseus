from __future__ import annotations

"""Durable retirement holds and the Core half of Undo and finalization."""

import json
from collections import Counter

from . import owner_signal
from .contract import LIMITS, Refusal, _identifier, _json
from .delivery import _now_ms
from .message_edit import holding
from .operation_records import spent_confirmation
from .removal import ACTIVE
from .retirement_handoff import PLAN_PREFIX, RetirementHandoff

UNDO_MS = 60_000
STATE_PREFIX = 'retirement_state.v1:'
DUE_PREFIX = 'retirement_due.v1:'
HOLDING_PREFIX = 'retirement_holding.v1:'
COORDINATOR_PREFIX = 'retirement_coordinator.v1:'
TOPIC_STATE = 'state,state_note,state_by,state_ms,state_message_id'
FINALIZED_AGENT = (
    "(a.kind='agent' AND a.enabled=0 AND EXISTS (SELECT 1 FROM retirements r "
    "LEFT JOIN metadata s ON s.key='" + STATE_PREFIX + "'||r.id WHERE r.actor_id=a.id "
    "AND (s.key IS NULL OR json_extract(s.value,'$.state')='finalized')))"
)


def _due_key(retirement_id, deadline):
    return f'{DUE_PREFIX}{deadline:020d}:{retirement_id}'


def retirement_state(db, retirement_id):
    row = db.execute('SELECT value FROM metadata WHERE key=?', (STATE_PREFIX + retirement_id,)).fetchone()
    # A record made before durable holds had no Undo deadline.
    return json.loads(row['value']) if row else {'state': 'finalized', 'undo_until_ms': None}


def held_retirement(db, agent):
    row = db.execute('SELECT value FROM metadata WHERE key=?', (HOLDING_PREFIX + agent,)).fetchone()
    return row[0] if row else None


class RetirementUndo(RetirementHandoff):
    def _retirement_snapshot(self, db, agent, teams):
        membership = [dict(db.execute('SELECT id,owner_id,coordinator_id FROM workspaces WHERE id=?', (identity,)).fetchone())
                      for identity in teams]
        participants = [dict(row) for row in db.execute(
            'SELECT topic_id,epoch FROM topic_participants WHERE actor_id=? AND active=1', (agent,))]
        waiting = [dict(row) for row in db.execute('SELECT * FROM topic_waiting WHERE actor_id=?', (agent,))]
        questions = [dict(row) for row in db.execute(
            'SELECT q.ask_id,m.topic_id FROM conversation_waits q JOIN messages m ON m.id=q.ask_id WHERE q.actor_id=?', (agent,))]
        linked = [dict(row) for row in db.execute(
            'SELECT ask_id,topic_id FROM ask_cover_links WHERE actor_id=? AND active=1', (agent,))]
        signals = []
        topics = {row['topic_id'] for row in participants + waiting + questions + linked}
        for source in self._retirement_signal_sources(db, agent):
            topic_id, ask = source['topic_id'], source['id']
            recipient = source['recipient']
            wait = db.execute('SELECT * FROM topic_waiting WHERE topic_id=? AND actor_id=?', (topic_id, recipient)).fetchone()
            conversation = db.execute('SELECT 1 FROM conversation_waits WHERE ask_id=? AND actor_id=?', (ask, recipient)).fetchone()
            link = db.execute('SELECT active FROM ask_cover_links WHERE ask_id=? AND actor_id=?', (ask, recipient)).fetchone()
            signals.append(dict(source, wait=dict(wait) if wait else None, conversation=conversation is not None,
                                linked=bool(link and link['active'])))
            topics.add(topic_id)
        state = [dict(db.execute('SELECT id,state,state_note,state_by,state_ms,state_message_id FROM topics WHERE id=?',
                                 (topic,)).fetchone()) for topic in sorted(topics)]
        return {'teams': membership, 'participants': participants, 'waiting': waiting, 'questions': questions,
                'linked': linked, 'signals': signals, 'topics': state}

    def _save_retirement_hold(self, db, retirement_id, agent, now, snapshot):
        deadline = now + UNDO_MS
        for topic in snapshot['topics']:
            after = db.execute('SELECT version,' + TOPIC_STATE + ' FROM topics WHERE id=?', (topic['id'],)).fetchone()
            topic['after_version'] = after['version']
            topic['after_state'] = list(after)[1:]
        for source in snapshot['signals']:
            source['after_slot'] = self._signal_wait_slot(db, source['topic_id'], source['recipient'])
        state = {'state': 'holding', 'undo_until_ms': deadline, 'snapshot': snapshot}
        db.executemany('INSERT INTO metadata(key,value) VALUES (?,?)', [
            (STATE_PREFIX + retirement_id, _json(state)), (_due_key(retirement_id, deadline), retirement_id),
            (HOLDING_PREFIX + agent, retirement_id),
        ])
        for team in snapshot['teams']:
            if team['coordinator_id'] == agent:
                db.execute('INSERT INTO metadata(key,value) VALUES (?,?)', (COORDINATOR_PREFIX + team['id'], retirement_id))
        return deadline

    def _retirement_reservations(self, db, identity, *, team=False):
        path, field = ('teams', 'id') if team else ('participants', 'topic_id')
        return db.execute('SELECT count(*) FROM metadata h JOIN metadata s ON s.key=?||h.value '
                          'JOIN json_each(s.value,?) saved WHERE h.key>=? AND h.key<? AND json_extract(saved.value,?)=?',
                          (STATE_PREFIX, '$.snapshot.' + path, HOLDING_PREFIX, HOLDING_PREFIX[:-1] + ';',
                           '$.' + field, identity)).fetchone()[0]

    def _retirement_topic_removed(self, db, agent, topic):
        identity = held_retirement(db, agent)
        if identity is None:
            return
        hold = retirement_state(db, identity)
        snapshot = hold['snapshot']
        for member in snapshot['participants']:
            if member['topic_id'] == topic:
                self._cancel_subscription(db, agent, topic, member['epoch'])
                snapshot['participants'].remove(member)
                db.execute('UPDATE metadata SET value=? WHERE key=?', (_json(hold), STATE_PREFIX + identity))
                return

    def _retirement_coordinator_changed(self, db, workspace):
        db.execute('DELETE FROM metadata WHERE key=?', (COORDINATOR_PREFIX + workspace,))

    def _retirement_team_removed(self, db, agent, workspace):
        identity = held_retirement(db, agent)
        if identity is None:
            return
        hold = retirement_state(db, identity)
        snapshot = hold['snapshot']
        teams = [team for team in snapshot['teams'] if team['id'] != workspace]
        if len(teams) != len(snapshot['teams']):
            snapshot['teams'] = teams
            db.execute('DELETE FROM metadata WHERE key=? AND value=?', (COORDINATOR_PREFIX + workspace, identity))
            conversation = self._conversation_of(db, workspace)
            if conversation is not None:
                for member in snapshot['participants']:
                    if member['topic_id'] == conversation['id']:
                        self._cancel_subscription(db, agent, conversation['id'], member['epoch'])
                snapshot['participants'] = [member for member in snapshot['participants']
                                            if member['topic_id'] != conversation['id']]
            db.execute('UPDATE metadata SET value=? WHERE key=?', (_json(hold), STATE_PREFIX + identity))

    def _finish_retirement_hold(self, db, retirement, hold, state):
        identity, deadline = retirement['id'], hold['undo_until_ms']
        db.execute('UPDATE metadata SET value=? WHERE key=?',
                   (_json({'state': state, 'undo_until_ms': deadline}), STATE_PREFIX + identity))
        db.execute('DELETE FROM metadata WHERE key=?', (_due_key(identity, deadline),))
        db.execute('DELETE FROM metadata WHERE key=?', (HOLDING_PREFIX + retirement['actor_id'],))
        db.executemany('DELETE FROM metadata WHERE key=? AND value=?',
                       [(COORDINATOR_PREFIX + team['id'], identity) for team in hold['snapshot']['teams']])
        self._change(db, 'actor', retirement['actor_id'], 'retirement', identity, 2)
        self._change(db, 'actor', retirement['retired_by'], 'retirement', identity, 2)

    def _retirement_for_owner(self, db, actor, identity):
        retirement = db.execute('SELECT * FROM retirements WHERE id=? AND retired_by=?', (identity, actor)).fetchone()
        if retirement is None:
            raise Refusal('FORBIDDEN', 'No readable retirement')
        return retirement

    def _view_retirement(self, db, actor, args):
        identity = _identifier(args.get('retirement_id'), 'retirement_id')
        retirement = self._retirement_for_owner(db, actor, identity)
        state = retirement_state(db, identity)
        return {'instance_id': self.instance_id, 'retirement_id': identity, 'actor_id': retirement['actor_id'],
                'state': state['state'], 'undo_until_ms': state['undo_until_ms'],
                'remaining_ms': max(0, state['undo_until_ms'] - _now_ms()) if state['state'] == 'holding' else 0}

    def _restore_retirement_teams(self, db, retirement, snapshot):
        agent = retirement['actor_id']
        for team in snapshot['teams']:
            identity = team['id']
            current = db.execute('SELECT owner_id,coordinator_id FROM workspaces WHERE id=?', (identity,)).fetchone()
            count = db.execute('SELECT count(*) FROM workspace_members WHERE workspace_id=?', (identity,)).fetchone()[0]
            if current is None or current['owner_id'] != team['owner_id'] or count >= LIMITS['workspace_members']:
                raise Refusal('RETIREMENT_UNDO_CONFLICT', 'A team changed and cannot restore the retired membership',
                              recorded=False)
            db.execute('INSERT INTO workspace_members VALUES (?,?)', (identity, agent))
            restore_coordinator = team['coordinator_id'] == agent and db.execute(
                'SELECT 1 FROM metadata WHERE key=? AND value=?', (COORDINATOR_PREFIX + identity, retirement['id'])).fetchone()
            db.execute('UPDATE workspaces SET version=version+1,coordinator_id=coalesce(coordinator_id,?) WHERE id=?',
                       (agent if restore_coordinator else None, identity))
            self._refresh_tag_access(db, agent, workspace=identity)
        for member in snapshot['participants']:
            topic = member['topic_id']
            context = db.execute('SELECT t.kind,w.coordinator_id FROM topics t JOIN workspaces w ON w.id=t.workspace_id '
                                 'WHERE t.id=?', (topic,)).fetchone()
            conversation = context['kind'] == 'conversation'
            if conversation and context['coordinator_id'] != agent:
                self._cancel_subscription(db, agent, topic, member['epoch'])
                continue
            restored = db.execute('UPDATE topic_participants SET active=1,epoch=? '
                                  'WHERE topic_id=? AND actor_id=? AND active=0 AND epoch=?',
                                  (member['epoch'], topic, agent, member['epoch'] + 1)).rowcount
            if restored:
                count = db.execute('SELECT count(*) FROM topic_participants WHERE topic_id=? AND active=1', (topic,)).fetchone()[0]
                if count > LIMITS['workspace_members' if conversation else 'topic_participants']:
                    raise Refusal('RETIREMENT_UNDO_CONFLICT', 'The topic cannot restore its retired participant because it is full',
                                  recorded=False)
                self._refresh_tag_access(db, agent, topic=topic)
        for team in snapshot['teams']:
            self._sync_participants(db, team['id'])

    @staticmethod
    def _retirement_open_ask(db, ask, topic):
        if spent_confirmation(db, ask):
            return False
        return db.execute(
            "SELECT 1 FROM messages m WHERE m.id=? AND m.topic_id=? AND m.intent='ask' AND " + ACTIVE +
            ' AND NOT EXISTS (SELECT 1 FROM question_closures c WHERE c.message_id=m.id) '
            'AND NOT EXISTS (SELECT 1 FROM message_withdrawals x WHERE x.message_id=m.id)', (ask, topic)).fetchone() is not None

    def _restore_retirement_wait(self, db, row, *, said, replace=False):
        ask = row['ask_message_id']
        if ask is not None and not self._retirement_open_ask(db, ask, row['topic_id']):
            ask = None
        if ask is None and not said:
            return
        topic = db.execute('SELECT archived FROM topics WHERE id=?', (row['topic_id'],)).fetchone()
        insert = 'INSERT OR REPLACE' if replace else 'INSERT OR IGNORE'
        db.execute(insert + ' INTO topic_waiting(topic_id,actor_id,state_ms,archived,said,ask_message_id) '
                   'VALUES (?,?,?,?,?,?)',
                   (row['topic_id'], row['actor_id'], row['state_ms'], topic['archived'], int(said), ask))

    @staticmethod
    def _signal_wait_slot(db, topic, recipient):
        row = db.execute('SELECT * FROM topic_waiting WHERE topic_id=? AND actor_id=?', (topic, recipient)).fetchone()
        return {'wait': dict(row) if row else None, 'source': owner_signal.wait_source(db, topic, recipient)}

    def _signal_wait_can_restore(self, db, source, recipient, unchanged, legacy_unchanged):
        identity = source['topic_id']
        if 'after_slot' not in source:
            return identity in legacy_unchanged
        if identity not in unchanged or source['after_slot'] != self._signal_wait_slot(db, identity, recipient):
            return False
        try:
            topic = self._topic(db, recipient, identity)
        except Refusal:
            return False
        ask = source['id']
        if topic['replaced_by'] is not None or self._closed(db, topic['workspace_id']) is not None:
            return False
        if not self._retirement_open_ask(db, ask, identity):
            return False
        from .reactions import answered_yes
        message = db.execute('SELECT id,author_id,seq,go_ahead FROM messages WHERE id=?', (ask,)).fetchone()
        return not (answered_yes(self._reaction_row(db, recipient, ask, 'thumb'))
                    or self._answered_since(db, topic, recipient, message))

    def _restore_retirement_waits(self, db, retirement, snapshot, unchanged, legacy_signal_unchanged):
        agent, owner = retirement['actor_id'], retirement['retired_by']
        readable = set()
        for source in snapshot['topics']:
            try:
                self._topic(db, agent, source['id'])
            except Refusal:
                continue
            readable.add(source['id'])
        conversations, linked = set(), set()
        for source in snapshot['questions']:
            ask, topic = source['ask_id'], source['topic_id']
            if topic in readable and self._retirement_open_ask(db, ask, topic):
                db.execute('INSERT OR IGNORE INTO conversation_waits VALUES (?,?)', (ask, agent))
                conversations.add(topic)
        for source in snapshot['linked']:
            ask, topic = source['ask_id'], source['topic_id']
            if topic in readable and self._retirement_open_ask(db, ask, topic):
                self._set_linked_wait(db, agent, ask, True, by=owner, notify_writer=False)
                linked.add(topic)
        for wait in snapshot['waiting']:
            if wait['topic_id'] in readable:
                self._restore_retirement_wait(db, wait, said=bool(wait['said'] and wait['topic_id'] in unchanged))
        for identity in sorted(conversations):
            topic = db.execute('SELECT * FROM topics WHERE id=?', (identity,)).fetchone()
            self._sync_waits(db, topic, [agent])
        for identity in sorted(linked - conversations):
            topic = db.execute('SELECT * FROM topics WHERE id=?', (identity,)).fetchone()
            self._sync_linked_attention(db, topic, agent)
        restored_signals = {}
        for source in snapshot['signals']:
            topic, ask = source['topic_id'], source['id']
            recipient = source.get('recipient', owner_signal.RECIPIENT)
            if source['wait'] is None or not self._signal_wait_can_restore(
                    db, source, recipient, unchanged, legacy_signal_unchanged):
                continue
            if source['author_id'] == agent and not self._retirement_open_ask(db, ask, topic):
                continue
            db.execute('INSERT OR IGNORE INTO metadata(key,value) VALUES (?,?)', (source['key'], source['value']))
            if source['conversation']:
                db.execute('INSERT OR IGNORE INTO conversation_waits VALUES (?,?)', (ask, recipient))
            if source['linked']:
                self._set_linked_wait(db, recipient, ask, True, by=owner, notify_writer=False)
            self._restore_retirement_wait(db, source['wait'], said=bool(source['wait']['said']), replace=True)
            restored_signals.setdefault(topic, set()).add(recipient)
        for topic_id in sorted(readable | restored_signals.keys()):
            self._sync_blocked_pieces_in_topic(db, topic_id)
        return readable, restored_signals

    def _restore_retired_deliveries(self, db, retirement, now):
        agent, identity = retirement['actor_id'], retirement['id']
        rows = db.execute("SELECT d.*,g.active FROM deliveries d INDEXED BY recipient_deliveries "
                          "JOIN delivery_groups g ON g.id=d.group_id WHERE d.recipient_id=? "
                          "AND d.state IN ('retired_pending','retired_held') AND d.retirement_id=? AND g.active=1 "
                          "AND (g.kind<>'subscription' OR g.topic_id=d.topic_id) ORDER BY d.seq",
                          (agent, identity)).fetchall()
        return self._open_retirement_deliveries(db, rows, now, restore=True)

    def _open_retirement_deliveries(self, db, rows, now, *, restore):
        groups, agents, oldest, count = Counter(), Counter(), {}, 0
        for row in rows:
            actor = row['recipient_id']
            try:
                if row['request_id'] is not None:
                    readable = self._request_readable(db, actor, row)
                elif row['retraction_id'] is not None:
                    readable = self._retraction_readable(db, actor, row)
                else:
                    self._message_access(db, actor, row['message_id'])
                    readable = True
                if readable:
                    readable = self._retirement_copy_readable(db, row)
                if readable and row['message_id'] is not None:
                    readable = db.execute('SELECT 1 FROM messages m WHERE m.id=? AND ' + ACTIVE,
                                          (row['message_id'],)).fetchone() is not None
            except Refusal:
                readable = False
            if not readable:
                db.execute("UPDATE deliveries SET state='cancelled' WHERE id=?", (row['id'],))
                continue
            held = row['message_id'] is not None and row['answer_id'] is None and holding(db, row['message_id'])
            db.execute('UPDATE deliveries SET state=?,retirement_id=? WHERE id=?',
                       ('held' if held else 'pending', None if restore else row['retirement_id'], row['id']))
            self._ensure_recipient_schedule(db, actor)
            if not held:
                groups[row['group_id']] += 1
                agents[actor] += 1
                oldest.setdefault(actor, row['seq'])
                self._change(db, 'actor', actor, 'delivery', row['id'], row['revision'])
            count += 1
        for group, added in groups.items():
            db.execute("UPDATE delivery_groups SET pending_count=pending_count+?,first_pending_seq="
                       "(SELECT min(seq) FROM deliveries INDEXED BY pending_group_deliveries "
                       "WHERE group_id=? AND state='pending') WHERE id=?", (added, group, group))
        for actor, added in agents.items():
            last = db.execute("SELECT max(seq) FROM deliveries WHERE recipient_id=? AND state='pending'", (actor,)).fetchone()[0]
            high = db.execute('SELECT last_seq FROM recipient_schedule WHERE recipient_id=?', (actor,)).fetchone()[0]
            self._eligibility_changed(db, actor, added, max(high, last))
            self._rearm_released_deliveries(db, actor, oldest[actor], now)
        return count

    def _undo_staged_handoff(self, db, retirement):
        recipient = retirement['handoff_to']
        if recipient is not None:
            rows = db.execute("SELECT id FROM deliveries INDEXED BY recipient_deliveries "
                              "WHERE recipient_id=? AND state='retirement_held' AND retirement_id=?",
                              (recipient, retirement['id'])).fetchall()
            db.executemany('DELETE FROM delivery_reasons WHERE delivery_id=?', rows)
            db.executemany('DELETE FROM deliveries WHERE id=?', rows)
        db.execute('DELETE FROM metadata WHERE key=?', (PLAN_PREFIX + retirement['id'],))

    def _command_agent_retire_undo(self, db, actor, envelope):
        if set(envelope['target']) != {'retirement_id'} or envelope['args']:
            raise Refusal('INVALID_ARGUMENT', 'Name one retirement to undo')
        identity = _identifier(envelope['target']['retirement_id'], 'retirement_id')
        retirement = self._retirement_for_owner(db, actor, identity)
        hold = retirement_state(db, identity)
        if hold['state'] != 'holding' or _now_ms() >= hold['undo_until_ms']:
            raise Refusal('RETIREMENT_UNDO_CLOSED', 'The retirement’s Undo minute has ended')
        agent, snapshot = retirement['actor_id'], hold['snapshot']
        from .outside_agents import require_admission
        if snapshot['teams']:
            require_admission(db, actor, agent)
        for member in snapshot['participants']:
            require_admission(db, actor, agent, member['topic_id'])
        unchanged, legacy_signal_unchanged = set(), set()
        for source in snapshot['topics']:
            row = db.execute('SELECT version,' + TOPIC_STATE + ' FROM topics WHERE id=?', (source['id'],)).fetchone()
            state = list(row)[1:]
            # A second retirement may have removed the final wait on the same
            # topic. An automatic clear does not replace the earlier wait's note.
            if state == source['after_state'] or source['state'] == 'waiting' and state == ['active', '', None, None, None]:
                unchanged.add(source['id'])
            if row['version'] == source['after_version']:
                legacy_signal_unchanged.add(source['id'])
        db.execute('UPDATE actors SET enabled=1 WHERE id=?', (agent,))
        self._restore_retirement_teams(db, retirement, snapshot)
        readable, restored_signals = self._restore_retirement_waits(
            db, retirement, snapshot, unchanged, legacy_signal_unchanged)
        count = self._restore_retired_deliveries(db, retirement, _now_ms())
        self._remove_retired_teams(db, agent, snapshot)
        self._undo_staged_handoff(db, retirement)
        for topic in snapshot['topics']:
            own_wait = topic['id'] in readable and db.execute(
                'SELECT 1 FROM topic_waiting WHERE topic_id=? AND actor_id=?', (topic['id'], agent)).fetchone()
            if topic['id'] in unchanged and (own_wait or topic['id'] in restored_signals):
                db.execute('UPDATE topics SET state=?,state_note=?,state_by=?,state_ms=?,state_message_id=? WHERE id=?',
                           (topic['state'], topic['state_note'], topic['state_by'], topic['state_ms'], topic['state_message_id'],
                            topic['id']))
            version = self._touch_topic(db, topic)
            self._mark_retired_topic(db, topic['id'], version)
            if topic['id'] in readable:
                self._change(db, 'actor', agent, 'waiting', topic['id'], version)
            for recipient in sorted(restored_signals.get(topic['id'], ())):
                self._change(db, 'actor', recipient, 'waiting', topic['id'], version)
        for member in snapshot['participants']:
            version = db.execute('SELECT version FROM topics WHERE id=?', (member['topic_id'],)).fetchone()[0]
            self._change(db, 'actor', agent, 'participation', member['topic_id'], version)
        for team in snapshot['teams']:
            version = db.execute('SELECT version FROM workspaces WHERE id=?', (team['id'],)).fetchone()[0]
            self._outcome_change(db, team['id'], version)
            self._change(db, 'actor', agent, 'workspace', team['id'], version)
        self._finish_retirement_hold(db, retirement, hold, 'undone')
        self._resume_retired_seat(db, agent)
        return {'retirement_id': identity, 'state': 'undone', 'restored_deliveries': count}, [
            {'kind': 'retirement', 'id': identity, 'version': 2}]

    def _finalize_retirement(self, db, retirement, now):
        """Called under the finalizer's writer transaction; Undo uses the same state."""
        hold = retirement_state(db, retirement['id'])
        if hold['state'] != 'holding' or now < hold['undo_until_ms']:
            return None
        successor = retirement['handoff_to']
        delivered = 0
        if successor is not None:
            try:
                self._retirement_successor(db, retirement['actor_id'], successor)
            except Refusal:
                db.execute("UPDATE deliveries SET state='cancelled' WHERE recipient_id=? "
                           "AND state='retirement_held' AND retirement_id=?", (successor, retirement['id']))
            else:
                self._stage_retired_messages(db, retirement['actor_id'], successor, retirement['id'], finalize=True)
                rows = db.execute("SELECT * FROM deliveries INDEXED BY recipient_deliveries "
                                  "WHERE recipient_id=? AND state='retirement_held' AND retirement_id=? ORDER BY seq",
                                  (successor, retirement['id'])).fetchall()
                delivered = self._open_retirement_deliveries(db, rows, now, restore=False)
        counts = self._finalize_retired_asks_and_lanes(db, retirement)
        self._record_retired_message_counts(db, retirement)
        self._finish_retirement_hold(db, retirement, hold, 'finalized')
        self._bump_retired_roster(db, hold['snapshot'].get('roster_workspaces', ()))
        return dict(counts, deliveries=delivered)
