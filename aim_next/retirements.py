from __future__ import annotations

"""Durable retirement and settlement of the agent's instance-wide work."""

import json
import uuid

from . import owner_signal
from .agent_roles import role_holders
from .contract import READABLE, Refusal, _bounded_page, _identifier, _json, _page_size, _prefix, organises
from .delivery import _now_ms
from .removal import ACTIVE
from .releases import release_workspace_id
from .retirement_undo import FINALIZED_AGENT, HOLDING_PREFIX, STATE_PREFIX, RetirementUndo, held_retirement, retirement_state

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

LEGACY_ROSTER_END = 'retirement_roster_legacy_end.v1'
LEGACY_ROSTER_SCAN = 32
ACTOR_LABEL_REVISION = 'retirement_actor_label.v1:'
TOPIC_LABEL_REVISION = 'retirement_topic_label.v1:'
MESSAGE_OUTCOMES_PREFIX = 'retirement_message_outcomes.v1:'


def _roster_prefix(workspace):
    return 'retirement_roster.v1:' + workspace.encode('utf-8').hex() + ':'


VISIBLE_RETIRED = "(a.kind='agent' AND a.enabled=0 AND (EXISTS (SELECT 1 FROM metadata WHERE key='" + HOLDING_PREFIX + "'||a.id) OR " + FINALIZED_AGENT + '))'


class Retirements(RetirementUndo):
    def _view_agent_retirement_preview(self, db, actor, args):
        workspace = self._workspace(db, actor, args.get('workspace_id'))
        agent = _identifier(args.get('actor_id'), 'actor_id')
        if not db.execute('SELECT 1 FROM workspace_members WHERE workspace_id=? AND actor_id=?',
                          (workspace['id'], agent)).fetchone():
            raise Refusal('FORBIDDEN', 'No retirement preview for this team member')
        self._retirement_subject(db, actor, agent)
        requests = db.execute("SELECT count(*) FROM deliveries d INDEXED BY recipient_deliveries "
                              "JOIN delivery_groups g ON g.id=d.group_id WHERE d.recipient_id=? AND g.active=1 "
                              "AND d.state IN ('pending','held') AND (d.request_id IS NOT NULL OR d.answer_id IS NOT NULL)",
                              (agent,)).fetchone()[0]
        rows = db.execute("SELECT a.id,substr(CAST(a.name AS BLOB),1,1025) AS name_prefix FROM workspace_members m "
                          "JOIN actors a ON a.id=m.actor_id WHERE m.workspace_id=? AND a.id<>? AND a.kind='agent' AND a.enabled=1 "
                          "AND NOT EXISTS (SELECT 1 FROM hosted_seats WHERE agent_id=a.id AND end_state IS NOT NULL) "
                          "ORDER BY a.id", (workspace['id'], agent))
        successors = [{'actor_id': row['id'], 'name': _prefix(row['name_prefix'])[0]} for row in rows]
        result = {'instance_id': self.instance_id, 'workspace_id': workspace['id'], 'actor_id': agent,
                  'requests_and_answers': requests, 'successors': successors}
        if 'handoff_to' in args:
            successor = self._retirement_successor(db, agent, args['handoff_to'])
            if successor not in {row['actor_id'] for row in successors}:
                raise Refusal('TEAM_CHANGED', 'Choose an available agent on this Team')
            result['handoff'] = {
                'actor_id': successor,
                'asks': len(self._retiring_asks(db, actor, agent, successor)),
                'deliveries': len(self._retired_message_rows(db, agent, successor, None)),
            }
        return result

    def _view_workspace_retired_name(self, db, actor, args):
        from .invite import NAME_MAX, _holders, _name, agent_id, name_key
        workspace = self._workspace(db, actor, args.get('workspace_id'))
        name = _name(args.get('name'))
        prior = None
        if organises(workspace, actor) and 0 < len(name) <= NAME_MAX and agent_id(name) and not _holders(db, name, agent_id(name)):
            prior = db.execute('SELECT r.retired_ms FROM retirements r JOIN actors a ON a.id=r.actor_id '
                               'LEFT JOIN metadata state ON state.key=?||r.id '
                               'WHERE actor_name_key(a.name)=? AND ' + FINALIZED_AGENT +
                               " AND (state.key IS NULL OR json_extract(state.value,'$.state')='finalized') "
                               ' AND (EXISTS (SELECT 1 FROM metadata WHERE key=?||a.id AND value=r.id) OR EXISTS ('
                               'SELECT 1 FROM agent_invitations i WHERE i.agent_id=a.id AND i.workspace_id=?)) '
                               'ORDER BY r.retired_ms DESC LIMIT 1',
                               (STATE_PREFIX, name_key(name), _roster_prefix(workspace['id']), workspace['id'])).fetchone()
        return {'instance_id': self.instance_id, 'workspace_id': workspace['id'], 'name': name,
                'retired_ms': prior['retired_ms'] if prior else None}

    def _historical_agent(self, db, agent):
        row = db.execute('SELECT substr(CAST(a.name AS BLOB),1,1025) AS name_prefix,v.value AS revision,' +
                         VISIBLE_RETIRED + ' AS retired FROM actors a LEFT JOIN metadata v ON v.key=?||a.id WHERE a.id=?',
                         (ACTOR_LABEL_REVISION, agent)).fetchone()
        if row is None or not row['retired'] and row['revision'] is None:
            return None
        name, truncated = _prefix(row['name_prefix'])
        return {'actor_id': agent, 'name': name, 'name_truncated': truncated, 'retired': bool(row['retired']),
                'revision': int(row['revision'] or 0)}

    def _mark_retired_topic(self, db, topic, version):
        db.execute('INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
                   (TOPIC_LABEL_REVISION + topic, version))

    def _retired_label_revision(self, db, topic):
        row = db.execute('SELECT value FROM metadata WHERE key=?', (TOPIC_LABEL_REVISION + topic['id'],)).fetchone()
        roster = self._retired_roster_revision(db, topic['workspace_id'])
        return f'{roster}/{int(row[0]) if row else 0}' if roster or row else None

    def _advance_retired_label(self, db, agent):
        db.execute("INSERT INTO metadata(key,value) VALUES (?,'1') ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1",
                   (ACTOR_LABEL_REVISION + agent,))

    def _index_retired_teams(self, db, agent, teams, identity):
        workspaces = set(teams)
        invitation = db.execute('SELECT workspace_id FROM agent_invitations WHERE agent_id=?', (agent,)).fetchone()
        if invitation is not None:
            workspaces.add(invitation['workspace_id'])
        db.executemany('INSERT INTO metadata(key,value) VALUES (?,?)',
                       [(_roster_prefix(workspace) + agent, identity) for workspace in sorted(workspaces)])
        db.execute('INSERT OR IGNORE INTO metadata(key,value) '
                   'SELECT ?,rowid-1 FROM retirements WHERE id=?', (LEGACY_ROSTER_END, identity))
        self._bump_retired_roster(db, workspaces)
        self._advance_retired_label(db, agent)
        return sorted(workspaces)

    def _remove_retired_teams(self, db, agent, snapshot):
        workspaces = snapshot.get('roster_workspaces')
        if workspaces is None:
            invitation = db.execute('SELECT workspace_id FROM agent_invitations WHERE agent_id=?', (agent,)).fetchone()
            workspaces = [invitation['workspace_id']] if invitation else []
        db.executemany('DELETE FROM metadata WHERE key=?', [(_roster_prefix(workspace) + agent,) for workspace in workspaces])
        self._bump_retired_roster(db, workspaces)
        self._advance_retired_label(db, agent)

    def _bump_retired_roster(self, db, workspaces):
        db.executemany("INSERT INTO metadata(key,value) VALUES (?,'1') ON CONFLICT(key) "
                       'DO UPDATE SET value=CAST(value AS INTEGER)+1',
                       [('retirement_roster_revision.v1:' + workspace,) for workspace in sorted(workspaces)])

    def _retired_roster_revision(self, db, workspace):
        row = db.execute('SELECT value FROM metadata WHERE key=?', ('retirement_roster_revision.v1:' + workspace,)).fetchone()
        # Names are allocated across the instance. A new actor can take a
        # retired name even when its invitation belongs to another team.
        newest_actor = db.execute('SELECT coalesce(max(rowid),0) FROM actors').fetchone()[0]
        return newest_actor + (int(row[0]) if row else 0)

    def _view_workspace_retired(self, db, actor, args):
        workspace = self._workspace(db, actor, args.get('workspace_id'))
        limit, cursor = _page_size(args), args.get('cursor', '')
        prefix = _roster_prefix(workspace['id'])
        cutoff = db.execute('SELECT value FROM metadata WHERE key=?', (LEGACY_ROSTER_END,)).fetchone()
        legacy_end = int(cutoff[0]) if cutoff else db.execute('SELECT max(rowid) FROM retirements').fetchone()[0] or 0
        answer = {'instance_id': self.instance_id, 'workspace_id': workspace['id'],
                  'retired_revision': self._retired_roster_revision(db, workspace['id'])}
        if not cursor.startswith('h:'):
            rows = db.execute('SELECT a.id AS actor_id,substr(CAST(a.name AS BLOB),1,1025) AS name_prefix,'
                              'r.id,r.retired_ms,r.retired_by,r.handoff_to '
                              'FROM metadata k JOIN retirements r ON r.id=k.value JOIN actors a ON a.id=r.actor_id '
                              'WHERE k.key>? AND k.key<? ORDER BY k.key LIMIT ?',
                              (prefix + cursor[2:], prefix[:-1] + ';', limit + 1)).fetchall()
            if rows or not legacy_end:
                page = _bounded_page(answer, rows, limit,
                                     lambda row: self._retired_member(db, actor, workspace['id'], row), 'actor_id')
                last = page['next_cursor']
                page['next_cursor'] = 'a:' + last if last is not None else 'h:0' if legacy_end else None
                return page
        return self._legacy_retired_page(db, actor, workspace['id'], legacy_end, int(cursor[2:]) if cursor.startswith('h:') else 0,
                                         limit, answer)

    def _retired_member(self, db, actor, workspace, row):
        from .invite import agent_id, _holders
        name, truncated = _prefix(row['name_prefix'])
        base_id = agent_id(name)
        state = retirement_state(db, row['id'])
        result = {'actor_id': row['actor_id'], 'kind': 'agent', 'name': name, 'name_truncated': truncated,
                  'enabled': False, 'retired': True, 'retired_ms': row['retired_ms'],
                  'name_free': bool(not truncated and base_id and not _holders(db, name, base_id))}
        holding = state['state'] == 'holding'
        result['waiting_messages'] = self._retired_message_summary(db, workspace, row, holding)
        if holding and row['retired_by'] == actor:
            remaining = state['undo_until_ms'] - _now_ms()
            if remaining > 0:
                result['undo'] = {'retirement_id': row['id'], 'remaining_ms': remaining}
        return result

    def _retired_message_counts(self, db, retirement, workspace=None):
        # Only ordinary public deliveries enter the summary. The recipient
        # index narrows this to work settled by the specified retirement.
        in_workspace = 'AND t.workspace_id=:workspace ' if workspace is not None else ''
        return db.execute(
            "SELECT t.workspace_id,count(*),count(copy.id) FROM deliveries d INDEXED BY recipient_deliveries "
            "JOIN messages m ON m.id=d.message_id JOIN topics t ON t.id=m.topic_id "
            "LEFT JOIN deliveries copy INDEXED BY ordinary_message_delivery "
            "ON copy.answer_id IS NULL AND copy.message_id=d.message_id AND copy.revision=d.revision "
            "AND copy.recipient_id=:successor AND copy.retirement_id=:retirement "
            "AND copy.state IN ('pending','held','acknowledged') "
            "WHERE d.recipient_id=:agent AND d.state IN ('retired_pending','retired_held') "
            "AND d.retirement_id=:retirement AND m.private_to IS NULL "
            "AND d.request_id IS NULL AND d.answer_id IS NULL AND d.retraction_id IS NULL "
            + in_workspace + "GROUP BY t.workspace_id",
            {'agent': retirement['actor_id'], 'retirement': retirement['id'],
             'successor': retirement['handoff_to'], 'workspace': workspace})

    def _record_retired_message_counts(self, db, retirement):
        key = MESSAGE_OUTCOMES_PREFIX + retirement['id']
        counts = [(key + ':' + workspace, _json((total, handed)))
                  for workspace, total, handed in self._retired_message_counts(db, retirement)]
        # The default marks a finalized receipt even for outcomes without work.
        db.executemany('INSERT INTO metadata(key,value) VALUES (?,?)', [(key, '[0,0]'), *counts])

    def _retired_message_summary(self, db, workspace, retirement, holding):
        key = MESSAGE_OUTCOMES_PREFIX + retirement['id']
        saved = db.execute('SELECT value FROM metadata WHERE key IN (?,?) ORDER BY key DESC LIMIT 1',
                           (key, key + ':' + workspace)).fetchone()
        if saved is None:
            _, total, handed = next(self._retired_message_counts(db, retirement, workspace), (workspace, 0, 0))
        else:
            total, handed = json.loads(saved['value'])
        if holding:
            return {'held': total, 'handed': 0, 'closed': 0, 'successor': None}
        name = None
        if handed:
            row = db.execute('SELECT substr(CAST(a.name AS BLOB),1,1025) FROM workspace_members member '
                             'JOIN actors a ON a.id=member.actor_id WHERE member.workspace_id=? AND a.id=?',
                             (workspace, retirement['handoff_to'])).fetchone()
            if row is not None:
                name = _prefix(row[0])[0]
        return {'held': 0, 'handed': handed, 'closed': total - handed, 'successor': name}

    def _legacy_retired_page(self, db, actor, workspace, end, position, limit, answer):
        # Older records can prove the original invitation scope. Bound work
        # before filtering so an unrelated invitation history stays off the read path.
        cursor = db.execute('SELECT rowid AS position,id,actor_id,retired_ms,retired_by,handoff_to FROM retirements '
                            'WHERE rowid>? AND rowid<=? ORDER BY rowid LIMIT ?',
                            (position, end, LEGACY_ROSTER_SCAN))
        rows = []
        for candidate in cursor:
            position = candidate['position']
            row = db.execute('SELECT a.id AS actor_id,substr(CAST(a.name AS BLOB),1,1025) AS name_prefix '
                             'FROM agent_invitations i JOIN actors a ON a.id=i.agent_id '
                             'WHERE i.agent_id=? AND i.workspace_id=? AND ' + VISIBLE_RETIRED,
                             (candidate['actor_id'], workspace)).fetchone()
            if row is not None and retirement_state(db, candidate['id'])['state'] != 'undone':
                rows.append(dict(row, id=candidate['id'], retired_ms=candidate['retired_ms'], retired_by=candidate['retired_by'],
                                 handoff_to=candidate['handoff_to'], position=position))
                if len(rows) == limit:
                    break
        page = _bounded_page(answer, rows, limit, lambda row: self._retired_member(db, actor, workspace, row), 'actor_id')
        if len(page['items']) < len(rows):
            position = rows[len(page['items']) - 1]['position']
        page['next_cursor'] = f'h:{position}' if position < end and position >= 1 else None
        return page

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
        release_workspace = release_workspace_id(db)
        if release_workspace and any(agent in role_holders(db, release_workspace, role)
                                     for role in ('build', 'audit', 'preview')):
            raise Refusal('AGENT_HAS_FIXED_ROUTE', 'Clear the agent’s release role before retiring it')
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

    def _retired_message_rows(self, db, agent, successor, retirement_id, *, finalize=False):
        if retirement_id is None:
            scope = ("AND d.state IN ('pending','held') AND EXISTS "
                     "(SELECT 1 FROM delivery_groups g WHERE g.id=d.group_id AND g.active=1) ")
        else:
            scope = "AND d.state IN ('retired_pending','retired_held') AND d.retirement_id=:retirement "
        return db.execute(
            "SELECT d.message_id,d.topic_id,d.revision,received.id AS existing FROM deliveries d INDEXED BY recipient_deliveries "
            "JOIN messages m ON m.id=d.message_id JOIN topics t ON t.id=m.topic_id "
            "JOIN workspaces w ON w.id=t.workspace_id "
            "LEFT JOIN deliveries received INDEXED BY ordinary_message_delivery ON received.answer_id IS NULL "
            "AND received.message_id=d.message_id AND received.recipient_id=:actor AND received.revision=d.revision "
            "WHERE d.recipient_id=:retiring " + scope +
            "AND d.request_id IS NULL AND d.answer_id IS NULL AND d.retraction_id IS NULL "
            "AND m.private_to IS NULL AND " + ACTIVE + " AND " + READABLE + " "
            "AND (w.owner_id=:actor OR EXISTS (SELECT 1 FROM workspace_members member "
            "WHERE member.workspace_id=w.id AND member.actor_id=:actor)) "
            "AND NOT (m.intent='ask' AND EXISTS (SELECT 1 FROM message_addressees asked "
            "WHERE asked.topic_id=m.topic_id AND asked.actor_id=:retiring AND asked.seq=m.seq)) "
            "AND (received.id IS NULL OR (:finalize AND received.state='retirement_held')) ORDER BY d.seq",
            {'actor': successor, 'retiring': agent, 'retirement': retirement_id, 'finalize': finalize}).fetchall()

    def _stage_retired_messages(self, db, agent, successor, retirement_id, *, finalize=False):
        rows = self._retired_message_rows(db, agent, successor, retirement_id, finalize=finalize)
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
        # Older finalized retirements may only have their original copy link.
        # Preserve what can still be read before this retirement replaces it.
        previous = db.execute(
            "SELECT DISTINCT r.id,r.actor_id,r.handoff_to FROM deliveries copy INDEXED BY recipient_deliveries "
            "JOIN retirements r ON r.id=copy.retirement_id AND r.handoff_to=copy.recipient_id "
            "WHERE copy.recipient_id=? AND copy.state IN ('pending','held') "
            "AND EXISTS (SELECT 1 FROM delivery_groups g WHERE g.id=copy.group_id AND g.active=1) "
            "AND NOT EXISTS (SELECT 1 FROM metadata k WHERE k.key=?||r.id)",
            (agent, MESSAGE_OUTCOMES_PREFIX)).fetchall()
        for earlier in previous:
            self._record_retired_message_counts(db, earlier)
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
            "SELECT m.id,m.seq,m.topic_id,m.author_id,k.key,k.value,"
            "coalesce(json_extract(k.value,'$.recipient'),?) AS recipient FROM metadata k "
            "JOIN messages m ON m.id=json_extract(k.value,'$.message_id') "
            "JOIN topics t ON t.id=m.topic_id "
            "WHERE ((k.key>=? AND k.key<?) OR (k.key>=? AND k.key<?)) "
            "AND (m.author_id=? OR coalesce(json_extract(k.value,'$.by'),t.state_by)=?)",
            (owner_signal.RECIPIENT, *owner_signal._range(owner_signal.WAIT_SOURCE),
             *owner_signal._range(owner_signal.PERSON_WAIT_SOURCE), agent, agent)).fetchall()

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
        signal_topics = {}
        for message in explicit:
            topic = db.execute('SELECT * FROM topics WHERE id=?', (message['topic_id'],)).fetchone()
            recipient = message['recipient']
            if message['author_id'] == agent:
                self._set_linked_wait(db, recipient, message['id'], False, by=actor, notify_writer=False)
                db.execute('DELETE FROM conversation_waits WHERE ask_id=? AND actor_id=?', (message['id'], recipient))
                self._topic_ask_answered(db, topic, recipient, message)
            else:
                owner_signal.clear_said_wait(db, topic['id'], recipient, message['id'])
            if topic['kind'] == 'conversation':
                self._sync_waits(db, topic, [recipient])
            else:
                self._sync_linked_attention(db, topic, recipient)
                db.execute('DELETE FROM topic_waiting WHERE topic_id=? AND actor_id=? '
                           'AND said=0 AND ask_message_id IS NULL', (topic['id'], recipient))
            signal_topics.setdefault(topic['id'], set()).add(recipient)
        return waiting, signal_topics

    def _command_agent_retire(self, db, actor, envelope):
        target = envelope['target']
        args = envelope['args']
        if set(target) != {'actor_id'} or set(args) - {'handoff_to', 'workspace_id'}:
            raise Refusal('INVALID_ARGUMENT', 'Choose one agent to retire and an optional successor')
        agent = _identifier(target['actor_id'], 'actor_id')
        teams = self._retirement_subject(db, actor, agent)
        successor = self._retirement_successor(db, agent, args.get('handoff_to'))
        if 'workspace_id' in args:
            workspace = self._workspace(db, actor, args['workspace_id'])
            if workspace['id'] not in teams or successor is not None and not db.execute(
                    'SELECT 1 FROM workspace_members WHERE workspace_id=? AND actor_id=?',
                    (workspace['id'], successor)).fetchone():
                raise Refusal('TEAM_CHANGED', 'Team membership changed. Reopen Retire to see the current team')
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
        for topic in sorted(waiting | participation | signal_topics.keys()):
            if topic in waiting or topic in signal_topics:
                db.execute("UPDATE topics SET state='active',state_note='',state_by=NULL,state_ms=NULL,state_message_id=NULL "
                           "WHERE id=? AND state='waiting' AND NOT EXISTS (SELECT 1 FROM topic_waiting WHERE topic_id=topics.id)", (topic,))
            if topic in participation:
                self._refresh_tag_access(db, agent, topic=topic)
            version = self._touch_topic(db, {'id': topic})
            self._sync_blocked_pieces_in_topic(db, topic, now=now)
            self._mark_retired_topic(db, topic, version)
            if topic in participation:
                self._change(db, 'actor', agent, 'participation', topic, version)
            if topic in waiting:
                self._change(db, 'actor', agent, 'waiting', topic, version)
            for recipient in sorted(signal_topics.get(topic, ())):
                self._change(db, 'actor', recipient, 'waiting', topic, version)
        for identity in teams:
            version = db.execute('SELECT version FROM workspaces WHERE id=?', (identity,)).fetchone()[0]
            self._outcome_change(db, identity, version)
            self._change(db, 'actor', agent, 'workspace', identity, version)
        snapshot['roster_workspaces'] = self._index_retired_teams(db, agent, teams, retirement_id)
        deadline = self._save_retirement_hold(db, retirement_id, agent, now, snapshot)
        self._change(db, 'actor', agent, 'retirement', retirement_id, 1)
        self._change(db, 'actor', actor, 'retirement', retirement_id, 1)
        return {'retirement_id': retirement_id, 'actor_id': agent, 'deliveries_closed': deliveries,
                'undo_until_ms': deadline,
                'handoff_to': successor, 'deliveries_staged': staged, 'asks_staged': asks, 'lanes_staged': lanes}, [
            {'kind': 'retirement', 'id': retirement_id, 'version': 1}]
