from __future__ import annotations

"""Durable retirement and settlement of the agent's instance-wide work."""

import uuid

from . import owner_signal
from .contract import READABLE, Refusal, _identifier
from .delivery import _now_ms
from .removal import ACTIVE
from .retirement_undo import RetirementUndo

RETIREMENT_UP = [
    "CREATE TABLE retirements ("
    "id TEXT PRIMARY KEY NOT NULL, "
    "actor_id TEXT NOT NULL REFERENCES actors(id), "
    "retired_ms INTEGER NOT NULL, "
    "retired_by TEXT NOT NULL REFERENCES actors(id), "
    "scope TEXT NOT NULL CHECK(scope='instance'), "
    "handoff_to TEXT REFERENCES actors(id) CHECK(handoff_to<>actor_id))",
    "CREATE INDEX retirements_actor_time ON retirements(actor_id,retired_ms)",
    "ALTER TABLE deliveries ADD COLUMN retirement_id TEXT REFERENCES retirements(id)",
]

RETIREMENT_DOWN = (
    "ALTER TABLE deliveries DROP COLUMN retirement_id",
    "DROP TABLE retirements",
)

RETIREMENT_OCCUPIED = (
    "SELECT EXISTS (SELECT 1 FROM retirements) "
    "OR EXISTS (SELECT 1 FROM deliveries WHERE retirement_id IS NOT NULL)"
)

# These identities still select work in the fixed Dev queue. The role-based
# queue can remove this dependency when it lands.
ROUTED_AGENTS = frozenset({'build-master', 'auditor', 'designer'})


class Retirements(RetirementUndo):
    def _retired_agent(self, db, agent):
        return db.execute("SELECT 1 FROM actors a JOIN retirements r ON r.actor_id=a.id "
                          "WHERE a.id=? AND a.enabled=0 LIMIT 1", (agent,)).fetchone() is not None

    def _retirement_subject(self, db, actor, agent):
        row = db.execute(
            "SELECT a.enabled,coalesce(s.owner_id,inviter.id,"
            "(SELECT id FROM actors WHERE id=? AND kind='human')) AS owner_id "
            "FROM actors a LEFT JOIN hosted_seats s ON s.agent_id=a.id "
            "LEFT JOIN agent_invitations i ON i.agent_id=a.id "
            "LEFT JOIN actors inviter ON inviter.id=i.inviter_id AND inviter.kind='human' "
            "WHERE a.id=? AND a.kind='agent'", (owner_signal.RECIPIENT, agent)).fetchone()
        if row is None or row['owner_id'] != actor:
            raise Refusal('FORBIDDEN', 'Only the recorded owner can retire this agent')
        if not row['enabled']:
            raise Refusal('AGENT_UNAVAILABLE', 'This agent is already unavailable')
        if agent in ROUTED_AGENTS:
            raise Refusal('AGENT_HAS_FIXED_ROUTE', 'This agent has a fixed runtime role')
        if db.execute('SELECT 1 FROM workspaces WHERE owner_id=? LIMIT 1', (agent,)).fetchone():
            raise Refusal('AGENT_OWNS_OUTCOME', 'Hand on the agent’s outcomes before retiring it')
        return [team['workspace_id'] for team in db.execute(
            'SELECT workspace_id FROM workspace_members INDEXED BY actor_workspaces '
            'WHERE actor_id=? ORDER BY workspace_id', (agent,))]

    def _retirement_successor(self, db, agent, value):
        if value is None:
            return None
        successor = _identifier(value, 'handoff_to')
        if successor == agent or not db.execute(
                "SELECT 1 FROM actors a LEFT JOIN hosted_seats s ON s.agent_id=a.id "
                "WHERE a.id=? AND a.kind='agent' AND a.enabled=1 AND s.end_state IS NULL",
                (successor,)).fetchone():
            raise Refusal('INVALID_RECIPIENT', 'Choose another available agent to take the work')
        return successor

    def _stage_retired_messages(self, db, agent, successor, retirement_id, *, finalize=False):
        rows = db.execute(
            "SELECT d.message_id,d.topic_id,d.revision,received.id AS existing FROM deliveries d INDEXED BY recipient_deliveries "
            "JOIN messages m ON m.id=d.message_id JOIN topics t ON t.id=m.topic_id "
            "JOIN workspaces w ON w.id=t.workspace_id "
            "LEFT JOIN deliveries received INDEXED BY ordinary_message_delivery ON received.answer_id IS NULL "
            "AND received.message_id=d.message_id AND received.recipient_id=:actor AND received.revision=d.revision "
            "WHERE d.recipient_id=:retiring "
            "AND d.state IN ('retired_pending','retired_held') AND d.retirement_id=:retirement "
            "AND d.request_id IS NULL AND d.answer_id IS NULL AND d.retraction_id IS NULL "
            "AND m.private_to IS NULL AND " + ACTIVE + " AND " + READABLE + " "
            "AND (w.owner_id=:actor OR EXISTS (SELECT 1 FROM workspace_members member "
            "WHERE member.workspace_id=w.id AND member.actor_id=:actor)) "
            "AND NOT (m.intent='ask' AND EXISTS (SELECT 1 FROM message_addressees asked "
            "WHERE asked.topic_id=m.topic_id AND asked.actor_id=:retiring AND asked.seq=m.seq)) "
            "AND (received.id IS NULL OR (:finalize AND received.state='retirement_held')) ORDER BY d.seq",
            {'actor': successor, 'retiring': agent, 'retirement': retirement_id, 'finalize': finalize}).fetchall()
        for row in rows:
            if row['existing'] is None:
                self._queue_delivery(db, row['message_id'], successor, row['topic_id'], {'retirement': None},
                                     revision=row['revision'], staged_retirement=retirement_id)
            else:
                # Two overlapping retirements can share one staged copy. The
                # first one to finalize owns it, even if the other is undone.
                db.execute('UPDATE deliveries SET retirement_id=? WHERE id=?', (retirement_id, row['existing']))
        return len(rows)

    def _retire_deliveries(self, db, agent, retirement_id):
        # An inactive subscription already closed its work. Keep its history
        # outside this retirement, and keep the flags of original groups so
        # restoring marked deliveries does not revive a cancelled subscription.
        count = db.execute(
            "UPDATE deliveries SET state='retired_'||state,retirement_id=? "
            "WHERE recipient_id=? AND state IN ('pending','held') "
            "AND EXISTS (SELECT 1 FROM delivery_groups g WHERE g.id=deliveries.group_id AND g.active=1)",
            (retirement_id, agent)).rowcount
        db.execute("UPDATE delivery_groups SET pending_count=0,first_pending_seq=NULL "
                   "WHERE recipient_id=? AND active=1", (agent,))
        db.execute(
            'UPDATE recipient_schedule SET pending_count=0,wake_generation=wake_generation+1,'
            'next_due_ms=NULL,retry_count=0,handed_seq=NULL,named_seq=NULL,unanswered_wakes=0,'
            'unanswered_since_ms=NULL,captured_generation=NULL,captured_seq=NULL,claim_token=NULL,claim_until_ms=NULL '
            'WHERE recipient_id=?', (agent,))
        return count

    def _retirement_signal_sources(self, db, agent):
        return db.execute(
            "SELECT m.id,m.seq,m.topic_id,m.author_id,k.key,k.value FROM metadata k "
            "JOIN messages m ON m.id=json_extract(k.value,'$.message_id') "
            "JOIN topics t ON t.id=m.topic_id WHERE k.key>=? AND k.key<? AND (m.author_id=? OR t.state_by=?)",
            (*owner_signal._range(owner_signal.WAIT_SOURCE), agent, agent)).fetchall()

    def _retire_waits(self, db, actor, agent):
        waiting = {row[0] for row in db.execute('SELECT topic_id FROM topic_waiting WHERE actor_id=?', (agent,))}
        waiting.update(row[0] for row in db.execute(
            'SELECT m.topic_id FROM conversation_waits q JOIN messages m ON m.id=q.ask_id WHERE q.actor_id=?',
            (agent,)))
        for row in db.execute('SELECT ask_id,topic_id FROM ask_cover_links WHERE actor_id=? AND active=1 '
                              'ORDER BY topic_id,ask_seq', (agent,)).fetchall():
            self._set_linked_wait(db, agent, row['ask_id'], False, by=actor, notify_writer=False)
            waiting.add(row['topic_id'])
        db.execute('DELETE FROM conversation_waits WHERE actor_id=?', (agent,))
        db.execute('DELETE FROM topic_waiting WHERE actor_id=?', (agent,))

        explicit = self._retirement_signal_sources(db, agent)
        signal_topics = set()
        for message in explicit:
            topic = db.execute('SELECT * FROM topics WHERE id=?', (message['topic_id'],)).fetchone()
            recipient = owner_signal.RECIPIENT
            if message['author_id'] == agent:
                self._set_linked_wait(db, recipient, message['id'], False, by=actor, notify_writer=False)
                db.execute('DELETE FROM conversation_waits WHERE ask_id=? AND actor_id=?', (message['id'], recipient))
                self._topic_ask_answered(db, topic, recipient, message)
            else:
                owner_signal.clear_said_wait(db, topic['id'], message['id'])
            if topic['kind'] == 'conversation':
                self._sync_waits(db, topic, [recipient])
            else:
                self._sync_linked_attention(db, topic, recipient)
                db.execute('DELETE FROM topic_waiting WHERE topic_id=? AND actor_id=? '
                           'AND said=0 AND ask_message_id IS NULL', (topic['id'], recipient))
            signal_topics.add(topic['id'])
        return waiting, signal_topics

    def _command_agent_retire(self, db, actor, envelope):
        target = envelope['target']
        args = envelope['args']
        if set(target) != {'actor_id'} or set(args) - {'handoff_to'}:
            raise Refusal('INVALID_ARGUMENT', 'Choose one agent to retire and an optional successor')
        agent = _identifier(target['actor_id'], 'actor_id')
        teams = self._retirement_subject(db, actor, agent)
        successor = self._retirement_successor(db, agent, args.get('handoff_to'))
        now = _now_ms()
        if db.execute("SELECT 1 FROM hosted_seats s JOIN runner_state r ON r.id=1 AND r.runner_token=s.runner_token "
                      "WHERE s.agent_id=? AND s.state='preparing' AND s.end_state IS NULL "
                      "AND r.state='running' AND r.lease_until_ms>?", (agent, now)).fetchone():
            raise Refusal('AGENT_BUSY', 'Retire after the host finishes the seat’s current setup', recorded=False)
        if db.execute('SELECT 1 FROM recipient_schedule WHERE recipient_id=? '
                      'AND claim_token IS NOT NULL AND claim_until_ms>?', (agent, now)).fetchone():
            # The runner owns an admitted claim. Revoking it during dispatch can
            # stop the shared runner rather than settle just this seat's work.
            raise Refusal('AGENT_BUSY', 'Retire after the agent’s current wake is handed or settled', recorded=False)
        snapshot = self._retirement_snapshot(db, agent, teams)
        retirement_id = 'ret-' + uuid.uuid4().hex
        db.execute("INSERT INTO retirements(id,actor_id,retired_ms,retired_by,scope,handoff_to) "
                   "VALUES (?,?,?,?,'instance',?)", (retirement_id, agent, now, actor, successor))
        asks, lanes = (self._stage_retired_asks_and_lanes(db, actor, agent, successor, retirement_id)
                       if successor is not None else (0, 0))
        db.execute('UPDATE actors SET enabled=0 WHERE id=?', (agent,))
        deliveries = self._retire_deliveries(db, agent, retirement_id)
        staged = self._stage_retired_messages(db, agent, successor, retirement_id) if successor is not None else 0

        participation = {row[0] for row in db.execute(
            'SELECT topic_id FROM topic_participants WHERE actor_id=? AND active=1', (agent,))}
        db.execute('UPDATE topic_participants SET active=0,epoch=epoch+1 WHERE actor_id=? AND active=1', (agent,))
        db.execute('DELETE FROM workspace_members WHERE actor_id=?', (agent,))
        for identity in teams:
            db.execute('UPDATE workspaces SET version=version+1,'
                       'coordinator_id=CASE WHEN coordinator_id=? THEN NULL ELSE coordinator_id END WHERE id=?',
                       (agent, identity))
            self._refresh_tag_access(db, agent, workspace=identity)
            self._sync_participants(db, identity)
        waiting, signal_topics = self._retire_waits(db, actor, agent)
        for topic in sorted(waiting | participation | signal_topics):
            if topic in waiting or topic in signal_topics:
                db.execute("UPDATE topics SET state='active',state_note='',state_by=NULL,state_ms=NULL,state_message_id=NULL "
                           "WHERE id=? AND state='waiting' AND NOT EXISTS (SELECT 1 FROM topic_waiting WHERE topic_id=topics.id)", (topic,))
            if topic in participation:
                self._refresh_tag_access(db, agent, topic=topic)
            version = self._touch_topic(db, {'id': topic})
            if topic in participation:
                self._change(db, 'actor', agent, 'participation', topic, version)
            if topic in waiting:
                self._change(db, 'actor', agent, 'waiting', topic, version)
            if topic in signal_topics:
                self._change(db, 'actor', owner_signal.RECIPIENT, 'waiting', topic, version)
        for identity in teams:
            version = db.execute('SELECT version FROM workspaces WHERE id=?', (identity,)).fetchone()[0]
            self._outcome_change(db, identity, version)
            self._change(db, 'actor', agent, 'workspace', identity, version)
        deadline = self._save_retirement_hold(db, retirement_id, agent, now, snapshot)
        self._change(db, 'actor', agent, 'retirement', retirement_id, 1)
        self._change(db, 'actor', actor, 'retirement', retirement_id, 1)
        return {'retirement_id': retirement_id, 'actor_id': agent, 'deliveries_closed': deliveries,
                'undo_until_ms': deadline,
                'handoff_to': successor, 'deliveries_staged': staged, 'asks_staged': asks, 'lanes_staged': lanes}, [
            {'kind': 'retirement', 'id': retirement_id, 'version': 1}]
