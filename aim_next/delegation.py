from __future__ import annotations

"""Schema 84 storage for outcome grants and durable writer attribution."""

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
