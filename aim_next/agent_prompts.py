from __future__ import annotations

"""Versioned prompt records and their deterministic hosted-seat baseline."""


PROMPT_SCHEMA = [
    "CREATE TABLE agent_prompt_versions ("
    "actor_id TEXT NOT NULL REFERENCES actors(id), version INTEGER NOT NULL CHECK(version>=1), "
    "body TEXT NOT NULL, editor_id TEXT NOT NULL REFERENCES actors(id), recorded_ms INTEGER NOT NULL, "
    "source_kind TEXT NOT NULL CHECK(source_kind IN ('seat_role','seat_file','notebook','edit')), "
    "source_item_id TEXT, source_revision INTEGER, "
    "CHECK(source_kind<>'seat_role' OR version=1), "
    "CHECK((source_kind='notebook' AND source_item_id IS NOT NULL AND source_revision IS NOT NULL) "
    "OR (source_kind<>'notebook' AND source_item_id IS NULL AND source_revision IS NULL)), "
    "PRIMARY KEY(actor_id,version), "
    "FOREIGN KEY(source_item_id,source_revision) REFERENCES memory_revisions(item_id,revision))",
    "CREATE UNIQUE INDEX agent_prompt_import_once ON agent_prompt_versions(actor_id) WHERE source_kind='seat_file'",
    # REPLACE can delete a conflicting row without invoking delete triggers.
    "CREATE TRIGGER agent_prompt_append_only BEFORE INSERT ON agent_prompt_versions WHEN EXISTS ("
    "SELECT 1 FROM agent_prompt_versions WHERE actor_id=NEW.actor_id AND version=NEW.version) OR "
    "(NEW.source_kind='seat_file' AND EXISTS (SELECT 1 FROM agent_prompt_versions "
    "WHERE actor_id=NEW.actor_id AND source_kind='seat_file')) "
    "BEGIN SELECT RAISE(ABORT,'prompt version or seat import already exists'); END",
    "CREATE TRIGGER agent_prompt_immutable_update BEFORE UPDATE ON agent_prompt_versions "
    "BEGIN SELECT RAISE(ABORT,'immutable prompt version'); END",
    "CREATE TRIGGER agent_prompt_immutable_delete BEFORE DELETE ON agent_prompt_versions "
    "BEGIN SELECT RAISE(ABORT,'immutable prompt version'); END",
    "CREATE TRIGGER hosted_seat_prompt_baseline AFTER INSERT ON hosted_seats WHEN NEW.role<>'' "
    "BEGIN INSERT INTO agent_prompt_versions(actor_id,version,body,editor_id,recorded_ms,source_kind) "
    "VALUES(NEW.agent_id,1,NEW.role,NEW.inviter_id,NEW.created_ms,'seat_role'); END",
    "INSERT INTO agent_prompt_versions(actor_id,version,body,editor_id,recorded_ms,source_kind) "
    "SELECT agent_id,1,role,inviter_id,created_ms,'seat_role' FROM hosted_seats WHERE role<>''",
]

PROMPT_DOWN = ["DROP TRIGGER hosted_seat_prompt_baseline", "DROP TABLE agent_prompt_versions"]
PROMPT_OCCUPIED = (
    "SELECT EXISTS (SELECT 1 FROM agent_prompt_versions p WHERE NOT EXISTS ("
    "SELECT 1 FROM hosted_seats s WHERE s.agent_id=p.actor_id AND p.source_kind='seat_role' "
    "AND p.version=1 AND p.body=s.role AND p.editor_id=s.inviter_id AND p.recorded_ms=s.created_ms))"
)
