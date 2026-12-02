from __future__ import annotations

"""Outcome grants and durable writer attribution."""

from contextvars import ContextVar

from .contract import Refusal, _identifier

# Enable only after both public and pipeline acts have their paired-send and retry fences.
ENABLED = False
POSTING = frozenset({'message.post'})
current_act = ContextVar('delegated_act', default=None)


def writer_for(actor):
    act = current_act.get()
    return act[0] if act is not None and act[1] == actor else None


def _public_message(store, db, writer, workspace, identity):
    row = store._message_access(db, writer, identity)
    topic = store._topic(db, writer, row['topic_id'])
    if row['private_to'] is not None or topic['workspace_id'] != workspace:
        raise Refusal('FORBIDDEN', 'The delegated act needs a readable public message in its outcome')
    return row


def check_writing(store, db, actor, topic, snapshot):
    writer = writer_for(actor)
    if writer is None:
        return actor
    workspace = current_act.get()[2]
    if topic['workspace_id'] != workspace or snapshot.get('whisper') or snapshot.get('opening'):
        raise Refusal('DELEGATION_SCOPE', 'The grant covers public writing in its outcome', recorded=False)
    for key in ('reply_to', 'about_id'):
        if snapshot.get(key):
            _public_message(store, db, writer, workspace, snapshot[key])
    for quote in snapshot['quotes']:
        source = quote.get('source') if isinstance(quote, dict) else None
        if not isinstance(source, dict) or source.get('kind') not in ('message', 'cover'):
            raise Refusal('DELEGATION_SCOPE', 'Delegated quotes name public messages or their covers')
        if source.get('kind') == 'message':
            _public_message(store, db, writer, workspace, source.get('id'))
        elif not snapshot.get('reply_to'):
            raise Refusal('DELEGATION_SCOPE', 'A delegated cover quote needs its public reply target')
    return writer


class DelegatedActs:
    def _command_workspace_delegation_set(self, db, actor, envelope):
        from .delivery import _now_ms
        target, args = envelope['target'], envelope['args']
        if set(target) != {'workspace_id'} or set(args) != {'writer_id', 'present'} or type(args['present']) is not bool:
            raise Refusal('INVALID_ARGUMENT', 'Name an outcome, the writer, and whether the grant is present')
        workspace = self._workspace(db, actor, target['workspace_id'])
        writer = _identifier(args['writer_id'], 'writer_id')
        if self._actor(db, actor)['kind'] != 'human':
            raise Refusal('FORBIDDEN', 'Only a person can grant their own acts')
        if args['present'] and not ENABLED:
            raise Refusal('DELEGATION_DISABLED', 'Delegated commands are unavailable', recorded=False)
        row = db.execute("SELECT seq,granted_ms FROM delegation_grants WHERE workspace_id=? AND principal_id=? "
                         "AND writer_id=? AND revoked_ms IS NULL", (workspace['id'], actor, writer)).fetchone()
        if args['present']:
            self._refuse_if_closed(db, actor, workspace['id'])
            member = db.execute('SELECT 1 FROM workspace_members WHERE workspace_id=? AND actor_id=?',
                                (workspace['id'], writer)).fetchone()
            if member is None or self._actor(db, writer)['kind'] != 'agent':
                raise Refusal('FORBIDDEN', 'Choose an active agent on this outcome’s team')
            if row is None:
                db.execute('INSERT INTO delegation_grants(workspace_id,principal_id,writer_id,granted_ms) VALUES (?,?,?,?)',
                           (workspace['id'], actor, writer, _now_ms()))
        elif row is not None:
            db.execute('UPDATE delegation_grants SET revoked_ms=? WHERE seq=?', (max(row['granted_ms'], _now_ms()), row['seq']))
        return {'workspace_id': workspace['id'], 'principal_id': actor, 'writer_id': writer, 'present': args['present']}, []

    def _delegation_workspace(self, db, writer, envelope):
        if envelope['kind'] in POSTING:
            return self._topic(db, writer, envelope['target'].get('topic_id'))['workspace_id']
        raise Refusal('DELEGATION_SCOPE', 'This command is outside the delegated acts', recorded=False)

    def _delegation_scope(self, db, writer, principal, envelope):
        if self._actor(db, writer)['kind'] != 'agent' or self._actor(db, principal)['kind'] != 'human':
            raise Refusal('DELEGATION_REQUIRED', 'This act needs an agent writer and a person’s grant', recorded=False)
        workspace = self._delegation_workspace(db, writer, envelope)
        self._workspace(db, principal, workspace)
        # Check current membership even if a direct delivery once let the writer read a topic.
        grant = db.execute("SELECT 1 FROM delegation_grants g JOIN workspace_members m "
                           "ON m.workspace_id=g.workspace_id AND m.actor_id=g.writer_id "
                           "WHERE g.workspace_id=? AND g.principal_id=? AND g.writer_id=? AND g.revoked_ms IS NULL",
                           (workspace, principal, writer)).fetchone()
        if grant is None:
            raise Refusal('DELEGATION_REQUIRED', 'The writer has no active grant for this outcome', recorded=False)
        return workspace


WRITE_TABLES = ('operations', 'pipeline_events', 'pipeline_stage_entries', 'messages')
WRITER_COLLISIONS = (
    'old.rowid=NEW.rowid OR (old.actor_id=NEW.actor_id AND old.id=NEW.id)',
    'old.seq=NEW.seq',
    'old.seq=NEW.seq OR (old.piece_id=NEW.piece_id AND old.left_ms IS NULL AND NEW.left_ms IS NULL)',
    'old.seq=NEW.seq OR old.id=NEW.id OR (old.author_id=NEW.author_id AND old.operation_id=NEW.operation_id)',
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
    'CREATE TRIGGER grant_people_and_agents BEFORE INSERT ON delegation_grants '
    "WHEN NOT EXISTS (SELECT 1 FROM actors WHERE id=NEW.principal_id AND kind='human') "
    "OR NOT EXISTS (SELECT 1 FROM actors WHERE id=NEW.writer_id AND kind='agent') "
    "BEGIN SELECT RAISE(ABORT,'a grant binds a human principal and agent writer'); END",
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
        f'CREATE TRIGGER {table}_keep_writer_on_replace BEFORE INSERT ON {table} '
        "WHEN (NEW.writer_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM actors WHERE id=NEW.writer_id AND kind='agent')) "
        f'OR EXISTS (SELECT 1 FROM {table} old WHERE old.writer_id IS NOT NULL AND ({conflict})) '
        "BEGIN SELECT RAISE(ABORT,'invalid delegated writer or replacement'); END",
    ])

DELEGATION_DOWN = tuple(
    sql for table in reversed(WRITE_TABLES)
    for sql in (f'DROP TRIGGER {table}_keep_writer', f'DROP TRIGGER {table}_keep_writer_on_delete',
                f'DROP TRIGGER {table}_keep_writer_on_replace', f'ALTER TABLE {table} DROP COLUMN writer_id')
) + ('DROP TABLE delegation_grants',)

DELEGATION_OCCUPIED = 'SELECT EXISTS (SELECT 1 FROM delegation_grants)' + ''.join(
    f' OR EXISTS (SELECT 1 FROM {table} WHERE writer_id IS NOT NULL)' for table in WRITE_TABLES)
