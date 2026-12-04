from __future__ import annotations

"""Outcome grants and durable writer attribution."""

from contextvars import ContextVar
import hashlib
import json
import os
from typing import NamedTuple

from .contract import Refusal, _identifier, _json, _page_size

# Deployment opts in once both command slices are live.
ENABLED = None
POSTING = frozenset({'message.post', 'submission.prepare', 'message.send'})
WORKSPACE_PIPELINE = frozenset({'pipeline.item_add', 'pipeline.source_add', 'pipeline.item_edit',
                                'pipeline.item_move', 'pipeline.piece_start', 'pipeline.combine'})
PIECE_PIPELINE = frozenset({'pipeline.piece_move', 'pipeline.stage_enter',
                            'pipeline.stage_note', 'pipeline.piece_finish'})
CLI_VERBS = frozenset({'post', 'reply', 'add', 'add-source', 'item-edit', 'move', 'piece',
                       'combine', 'move-piece', 'enter-stage', 'stage-note', 'finish'})
DELEGATED_OPERATION = 'delegated-operation:'
DELEGATED_SEND = 'delegated-send:'
OPERATOR_WRITER = 'tony'
current_act = ContextVar('delegated_act', default=None)
SUBMISSION_AUTHOR = "coalesce(json_extract(s.metadata,'$.delegated_send[1]'),s.actor_id)"


class Act(NamedTuple):
    writer: str
    principal: str
    workspace: str
    grant: int


def enabled():
    return ENABLED if ENABLED is not None else os.environ.get('THESEUS_DELEGATED_ACTS') == '1'


def operator_writer(actor):
    return actor["id"] == OPERATOR_WRITER and actor["kind"] == "human"


def writer_for(actor):
    act = current_act.get()
    return act.writer if act is not None and act.principal == actor else None


def storage_id(writer, operation):
    if writer is None:
        return operation
    # A control prefix cannot be supplied as a caller's operation identifier.
    return '\x1f' + hashlib.sha256(_json([writer, operation]).encode('utf-8')).hexdigest()


def submission_author(row):
    act = json.loads(row['metadata']).get('delegated_send')
    return act[1] if act else row['actor_id']


def _key(prefix, writer, operation):
    return prefix + _json([writer, operation])


def _binding(db, prefix, writer, operation):
    row = db.execute('SELECT value FROM metadata WHERE key=?', (_key(prefix, writer, operation),)).fetchone()
    return json.loads(row[0]) if row else None


def _native_id_taken(db, actor, operation):
    return db.execute(
        "SELECT EXISTS (SELECT 1 FROM operations WHERE actor_id=:a AND id=:op) "
        "OR EXISTS (SELECT 1 FROM submissions WHERE actor_id=:a AND send_operation_id=:op) "
        "OR EXISTS (SELECT 1 FROM media_intents WHERE actor_id=:a AND publish_operation_id=:op)",
        {'a': actor, 'op': operation}).fetchone()[0]


def future_id_taken(db, actor, operation):
    return _native_id_taken(db, actor, operation) or db.execute(
        'SELECT 1 FROM metadata WHERE key IN (?,?)',
        (_key(DELEGATED_OPERATION, actor, operation), _key(DELEGATED_SEND, actor, operation))).fetchone() is not None


def check_identity(db, writer, principal, envelope):
    operation = envelope['operation_id']
    authenticated = writer or principal
    previous = _binding(db, DELEGATED_OPERATION, authenticated, operation)
    reserved = _binding(db, DELEGATED_SEND, authenticated, operation)
    expected = [principal, envelope.get('for_workspace')]
    if writer is not None and envelope['kind'] == 'message.send' and reserved is None:
        raise Refusal('FORBIDDEN', 'No prepared send for this writer and operation', recorded=False)
    if ((previous is not None and (writer is None or previous != expected))
            or (reserved is not None and (writer is None or reserved[:2] != expected
                or envelope['kind'] != 'message.send' or envelope['args'] != {'submission_id': reserved[2]}))
            or writer is not None and _native_id_taken(db, writer, operation)):
        raise Refusal('OPERATION_PAYLOAD_MISMATCH', 'This operation already has a different binding', recorded=False)


def record(db, act, operation):
    db.execute('INSERT INTO metadata(key,value) VALUES (?,?)',
               (_key(DELEGATED_OPERATION, act.writer, operation), _json([act.principal, act.workspace])))


def recover(db, writer, principal, workspace, operation):
    if _binding(db, DELEGATED_OPERATION, writer, operation) != [principal, workspace]:
        return None
    return db.execute('SELECT outcome,fingerprint FROM operations WHERE actor_id=? AND id=? AND writer_id=?',
                      (principal, storage_id(writer, operation), writer)).fetchone()


def reserve_send(db, act, submission, send_op):
    db.execute('INSERT INTO metadata(key,value) VALUES (?,?)',
               (_key(DELEGATED_SEND, act.writer, send_op), _json([act.principal, act.workspace, submission])))


def check_prepared_send(db, actor, row, operation, act):
    metadata = json.loads(row['metadata'])
    sealed = metadata.get('delegated_send')
    if sealed is None and act is None:
        return
    if act is None or sealed != list(act) or actor != act.principal:
        raise Refusal('DELEGATION_SCOPE', 'Use the writer, person and grant that prepared this send', recorded=False)
    if _binding(db, DELEGATED_SEND, act.writer, operation) != [actor, act.workspace, row['id']]:
        raise Refusal('OPERATION_PAYLOAD_MISMATCH', 'This act is reserved for its exact prepared send', recorded=False)


def public_message(store, db, writer, workspace, identity):
    row = store._message_access(db, writer, identity)
    topic = store._topic(db, writer, row['topic_id'])
    if row['private_to'] is not None or topic['workspace_id'] != workspace:
        raise Refusal('FORBIDDEN', 'The delegated act needs a readable public message in its outcome')
    from .delivery import _now_ms
    from .message_edit import is_held
    if is_held(db, row['id'], _now_ms()):
        raise Refusal('MESSAGE_HELD', 'Read the message again before using it')
    return row


def check_writing(store, db, actor, topic, snapshot):
    writer = writer_for(actor)
    if writer is None:
        return actor
    workspace = current_act.get().workspace
    if topic['workspace_id'] != workspace or snapshot.get('whisper') or snapshot.get('opening'):
        raise Refusal('DELEGATION_SCOPE', 'The grant covers public writing in its outcome', recorded=False)
    for key in ('reply_to', 'about_id'):
        if snapshot.get(key):
            public_message(store, db, writer, workspace, snapshot[key])
    source_ref = snapshot.get('source_ref')
    if source_ref is not None:
        if source_ref.get('kind') == 'message':
            public_message(store, db, writer, workspace, source_ref.get('id'))
        elif source_ref.get('kind') != 'topic' or source_ref.get('id') != topic['id']:
            raise Refusal('DELEGATION_SCOPE', 'The prepared writing needs a public source in its outcome', recorded=False)
    for quote in snapshot['quotes']:
        source = quote.get('source') if isinstance(quote, dict) else None
        if not isinstance(source, dict) or source.get('kind') not in ('message', 'cover'):
            raise Refusal('DELEGATION_SCOPE', 'Delegated quotes name public messages or their covers')
        if source.get('kind') == 'message':
            public_message(store, db, writer, workspace, source.get('id'))
        elif not snapshot.get('reply_to'):
            raise Refusal('DELEGATION_SCOPE', 'A delegated cover quote needs its public reply target')
    return writer


class DelegatedActs:
    def _command_workspace_delegation_set(self, db, actor, envelope):
        from .delivery import _now_ms
        target, args = envelope['target'], envelope['args']
        required = {'writer_id', 'present'}
        if (set(target) != {'workspace_id'} or not required <= set(args)
                or set(args) - required - {'principal_id', 'grant_seq'} or type(args['present']) is not bool):
            raise Refusal('INVALID_ARGUMENT', 'Name an outcome, the writer, and whether the grant is present')
        workspace = self._workspace(db, actor, target['workspace_id'])
        writer = _identifier(args['writer_id'], 'writer_id')
        identity = self._actor(db, actor)
        if identity['kind'] != 'human':
            raise Refusal('FORBIDDEN', 'Only a person can grant their own acts')
        principal = actor
        operator_grant = 'principal_id' in args
        if operator_grant:
            principal = _identifier(args['principal_id'], 'principal_id')
            if (not operator_writer(identity) or writer != actor or principal == actor
                    or principal != workspace['owner_id'] or self._actor(db, principal)['kind'] != 'human'):
                raise Refusal('FORBIDDEN', 'Only the operator can grant themselves writing for the person who owns this outcome')
        if args['present'] and not (operator_grant or enabled()):
            raise Refusal('DELEGATION_DISABLED', 'Delegated commands are unavailable', recorded=False)
        row = db.execute("SELECT seq,granted_ms FROM delegation_grants WHERE workspace_id=? AND principal_id=? "
                         "AND writer_id=? AND revoked_ms IS NULL", (workspace['id'], principal, writer)).fetchone()
        if 'grant_seq' in args:
            seq = args['grant_seq']
            if args['present'] or type(seq) is not int or seq < 1:
                raise Refusal('INVALID_ARGUMENT', 'Choose the active grant to end')
            if row is not None and row['seq'] != seq:
                raise Refusal('REVISION_CONFLICT', 'The active grant changed. Read it again before ending it.')
        if args['present']:
            self._refuse_if_closed(db, actor, workspace['id'])
            member = db.execute('SELECT 1 FROM workspace_members WHERE workspace_id=? AND actor_id=?',
                                (workspace['id'], writer)).fetchone()
            if member is None or not operator_grant and self._actor(db, writer)['kind'] != 'agent':
                raise Refusal('FORBIDDEN', 'The writer must be on this outcome’s team' if operator_grant
                              else 'Choose an active agent on this outcome’s team')
            if row is None:
                db.execute('INSERT INTO delegation_grants(workspace_id,principal_id,writer_id,granted_ms) VALUES (?,?,?,?)',
                           (workspace['id'], principal, writer, _now_ms()))
        elif row is not None:
            db.execute('UPDATE delegation_grants SET revoked_ms=? WHERE seq=?', (max(row['granted_ms'], _now_ms()), row['seq']))
        return {'workspace_id': workspace['id'], 'principal_id': principal, 'writer_id': writer, 'present': args['present']}, []

    def _view_operator_delegation(self, db, actor, args):
        workspace = self._workspace(db, actor, args.get('workspace_id'))
        principal = workspace['owner_id']
        if not operator_writer(self._actor(db, actor)) or principal == actor:
            raise Refusal('FORBIDDEN', 'Only the operator can look up writing for another person here')
        person = self._actor(db, principal)
        if person['kind'] != 'human':
            raise Refusal('FORBIDDEN', 'The outcome needs a person as its owner')
        present = db.execute('SELECT 1 FROM delegation_grants WHERE workspace_id=? AND principal_id=? '
                             'AND writer_id=? AND revoked_ms IS NULL',
                             (workspace['id'], principal, actor)).fetchone() is not None
        return {'instance_id': self.instance_id, 'workspace_id': workspace['id'], 'principal_id': principal,
                'principal_name': person['name'], 'present': present}

    def _view_my_operator_grants(self, db, actor, args):
        limit = _page_size(args)
        rows = db.execute(
            'SELECT w.id AS workspace_id,w.title,g.seq,g.writer_id,a.name AS writer_name FROM workspaces w '
            'JOIN delegation_grants g ON g.workspace_id=w.id AND g.principal_id=w.owner_id '
            'JOIN actors a ON a.id=g.writer_id WHERE w.owner_id=? AND g.writer_id=? '
            "AND g.revoked_ms IS NULL AND a.kind='human' AND g.seq>? ORDER BY g.seq LIMIT ?",
            (actor, OPERATOR_WRITER, args.get('cursor', 0), limit + 1)).fetchall()
        return {'instance_id': self.instance_id, 'items': [dict(row) for row in rows[:limit]],
                'next_cursor': rows[limit - 1]['seq'] if len(rows) > limit else None}

    def _delegation_workspace(self, db, writer, envelope):
        kind, target = envelope['kind'], envelope['target']
        if kind in POSTING:
            return self._topic(db, writer, target.get('topic_id'))['workspace_id']
        if kind in WORKSPACE_PIPELINE:
            return self._workspace(db, writer, target.get('workspace_id'))['id']
        if kind in PIECE_PIPELINE:
            _, workspace = self._piece(db, writer, target.get('piece_id'))
            return workspace['id']
        raise Refusal('DELEGATION_SCOPE', 'This command is outside the delegated acts', recorded=False)

    def _delegation_scope(self, db, writer, principal, envelope):
        identity = self._actor(db, writer)
        operator = operator_writer(identity)
        if (not (operator or identity['kind'] == 'agent') or self._actor(db, principal)['kind'] != 'human'
                or writer == principal):
            raise Refusal('DELEGATION_REQUIRED', 'This act needs an eligible writer and a person’s grant', recorded=False)
        if operator and envelope['kind'] != 'message.post':
            raise Refusal('DELEGATION_SCOPE', 'The operator can post a message for the outcome owner', recorded=False)
        workspace = self._delegation_workspace(db, writer, envelope)
        outcome = self._workspace(db, principal, workspace)
        if operator and outcome['owner_id'] != principal:
            raise Refusal('DELEGATION_REQUIRED', 'The operator writes for the person who owns this outcome', recorded=False)
        if workspace != envelope.get('for_workspace'):
            raise Refusal('DELEGATION_SCOPE', 'The actual destination changed from the captured outcome', recorded=False)
        # Check current membership even if a direct delivery once let the writer read a topic.
        grant = db.execute("SELECT g.seq FROM delegation_grants g JOIN workspace_members m "
                           "ON m.workspace_id=g.workspace_id AND m.actor_id=g.writer_id "
                           "WHERE g.workspace_id=? AND g.principal_id=? AND g.writer_id=? AND g.revoked_ms IS NULL",
                           (workspace, principal, writer)).fetchone()
        if grant is None:
            raise Refusal('DELEGATION_REQUIRED', 'The writer has no active grant for this outcome', recorded=False)
        args = envelope['args']
        if envelope['kind'] in WORKSPACE_PIPELINE | PIECE_PIPELINE:
            for field in ('ask_message_id', 'because_message_id'):
                if args.get(field) is not None:
                    public_message(self, db, writer, workspace, args[field])
        return Act(writer, principal, workspace, grant['seq'])


WRITE_TABLES = ('operations', 'pipeline_events', 'pipeline_stage_entries', 'messages')
WRITER_COLLISIONS = (
    'old.rowid=NEW.rowid OR (old.actor_id=NEW.actor_id AND old.id=NEW.id)',
    'old.seq=NEW.seq',
    'old.seq=NEW.seq OR (old.piece_id=NEW.piece_id AND old.left_ms IS NULL AND NEW.left_ms IS NULL)',
    'old.seq=NEW.seq OR old.id=NEW.id OR (old.author_id=NEW.author_id AND old.operation_id=NEW.operation_id)',
)


def _writer_type(allow_operator):
    if allow_operator:
        return f"(kind='agent' OR (kind='human' AND id='{OPERATOR_WRITER}'))"
    return "kind='agent'"


def _grant_actor_trigger(allow_operator=False):
    error = ('a grant binds a human principal and an eligible writer' if allow_operator
             else 'a grant binds a human principal and agent writer')
    return (
        'CREATE TRIGGER grant_people_and_agents BEFORE INSERT ON delegation_grants '
        "WHEN NOT EXISTS (SELECT 1 FROM actors WHERE id=NEW.principal_id AND kind='human') "
        f"OR NOT EXISTS (SELECT 1 FROM actors WHERE id=NEW.writer_id AND {_writer_type(allow_operator)}) "
        f"BEGIN SELECT RAISE(ABORT,'{error}'); END"
    )


def _keep_writer_on_replace_trigger(table, conflict, allow_operator=False):
    return (
        f'CREATE TRIGGER {table}_keep_writer_on_replace BEFORE INSERT ON {table} '
        f"WHEN (NEW.writer_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM actors WHERE id=NEW.writer_id AND {_writer_type(allow_operator)})) "
        f'OR EXISTS (SELECT 1 FROM {table} old WHERE old.writer_id IS NOT NULL AND ({conflict})) '
        "BEGIN SELECT RAISE(ABORT,'invalid delegated writer or replacement'); END"
    )


DELEGATION_UP = [
    'CREATE TABLE delegation_grants ('
    'seq INTEGER PRIMARY KEY AUTOINCREMENT, '
    'workspace_id TEXT NOT NULL REFERENCES workspaces(id), '
    'principal_id TEXT NOT NULL REFERENCES actors(id), '
    'writer_id TEXT NOT NULL REFERENCES actors(id), '
    "granted_ms INTEGER NOT NULL CHECK(typeof(granted_ms)='integer' AND granted_ms>=0), "
    "revoked_ms INTEGER CHECK(revoked_ms IS NULL OR (typeof(revoked_ms)='integer' AND revoked_ms>=granted_ms)))",
    'CREATE UNIQUE INDEX one_live_delegation ON delegation_grants(workspace_id,principal_id,writer_id) WHERE revoked_ms IS NULL',
    _grant_actor_trigger(),
    'CREATE TRIGGER grant_scope_kept BEFORE UPDATE OF seq,workspace_id,principal_id,writer_id,granted_ms ON delegation_grants '
    "BEGIN SELECT RAISE(ABORT,'immutable grant scope'); END",
    'CREATE TRIGGER grant_revoked_once BEFORE UPDATE OF revoked_ms ON delegation_grants '
    "WHEN OLD.revoked_ms IS NOT NULL OR NEW.revoked_ms IS NULL BEGIN SELECT RAISE(ABORT,'a revoked grant stays revoked'); END",
    'CREATE TRIGGER grant_history_kept BEFORE DELETE ON delegation_grants '
    "BEGIN SELECT RAISE(ABORT,'immutable grant history'); END",
    'CREATE TRIGGER grant_history_no_replace BEFORE INSERT ON delegation_grants WHEN EXISTS ('
    'SELECT 1 FROM delegation_grants old WHERE old.seq=NEW.seq OR (old.workspace_id=NEW.workspace_id '
    'AND old.principal_id=NEW.principal_id AND old.writer_id=NEW.writer_id AND old.revoked_ms IS NULL AND NEW.revoked_ms IS NULL)) '
    "BEGIN SELECT RAISE(ABORT,'immutable grant history'); END",
]
for table, conflict in zip(WRITE_TABLES, WRITER_COLLISIONS):
    DELEGATION_UP.extend([
        f'ALTER TABLE {table} ADD COLUMN writer_id TEXT REFERENCES actors(id)',
        f'CREATE TRIGGER {table}_keep_writer BEFORE UPDATE OF writer_id ON {table} '
        "WHEN NEW.writer_id IS NOT OLD.writer_id BEGIN SELECT RAISE(ABORT,'immutable delegated writer'); END",
        f'CREATE TRIGGER {table}_keep_writer_on_delete BEFORE DELETE ON {table} '
        "WHEN OLD.writer_id IS NOT NULL BEGIN SELECT RAISE(ABORT,'immutable delegated writer'); END",
        # REPLACE does not fire DELETE triggers on the default connection.
        _keep_writer_on_replace_trigger(table, conflict),
    ])

DELEGATION_DOWN = tuple(
    sql for table in reversed(WRITE_TABLES)
    for sql in (f'DROP TRIGGER {table}_keep_writer', f'DROP TRIGGER {table}_keep_writer_on_delete',
                f'DROP TRIGGER {table}_keep_writer_on_replace', f'ALTER TABLE {table} DROP COLUMN writer_id')
) + ('DROP TABLE delegation_grants',)

DELEGATION_OCCUPIED = 'SELECT EXISTS (SELECT 1 FROM delegation_grants)' + ''.join(
    f' OR EXISTS (SELECT 1 FROM {table} WHERE writer_id IS NOT NULL)' for table in WRITE_TABLES)


def _replace_writer_triggers(allow_operator):
    yield 'DROP TRIGGER grant_people_and_agents'
    yield _grant_actor_trigger(allow_operator)
    for table, conflict in zip(WRITE_TABLES, WRITER_COLLISIONS):
        yield f'DROP TRIGGER {table}_keep_writer_on_replace'
        yield _keep_writer_on_replace_trigger(table, conflict, allow_operator)


DELEGATION_OPERATOR_UP = list(_replace_writer_triggers(True))
DELEGATION_OPERATOR_DOWN = tuple(_replace_writer_triggers(False))
DELEGATION_OPERATOR_OCCUPIED = 'SELECT ' + ' OR '.join(
    f"EXISTS (SELECT 1 FROM {table} r JOIN actors a ON a.id=r.writer_id WHERE a.kind='human')"
    for table in ('delegation_grants', *WRITE_TABLES)
)
