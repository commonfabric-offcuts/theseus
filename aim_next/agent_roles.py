from __future__ import annotations

"""Instance-wide agent role revisions."""


# Positions are persisted by schema 83. Preserve the meaning of existing bits.
AGENT_ROLES = ('design', 'triage', 'filing', 'build', 'preview', 'audit', 'coordinate')

ROLE_SCHEMA = [
    "CREATE TABLE agent_role_versions ("
    "actor_id TEXT NOT NULL REFERENCES actors(id), "
    "version INTEGER NOT NULL CHECK(typeof(version)='integer' AND version>=1), "
    "role_mask INTEGER NOT NULL CHECK(typeof(role_mask)='integer' AND role_mask BETWEEN 0 AND %d), "
    "editor_id TEXT NOT NULL REFERENCES actors(id), "
    "recorded_ms INTEGER NOT NULL CHECK(typeof(recorded_ms)='integer' AND recorded_ms>=0), "
    "PRIMARY KEY(actor_id,version))" % ((1 << len(AGENT_ROLES)) - 1),
    "CREATE TRIGGER agent_roles_only_agents BEFORE INSERT ON agent_role_versions "
    "WHEN NOT EXISTS (SELECT 1 FROM actors WHERE id=NEW.actor_id AND kind='agent') "
    "BEGIN SELECT RAISE(ABORT,'role versions require an agent'); END",
    "CREATE TRIGGER agent_roles_append_only BEFORE INSERT ON agent_role_versions WHEN EXISTS ("
    "SELECT 1 FROM agent_role_versions WHERE actor_id=NEW.actor_id AND version=NEW.version) "
    "BEGIN SELECT RAISE(ABORT,'role version already exists'); END",
    "CREATE TRIGGER agent_roles_immutable_update BEFORE UPDATE ON agent_role_versions "
    "BEGIN SELECT RAISE(ABORT,'immutable role version'); END",
    "CREATE TRIGGER agent_roles_immutable_delete BEFORE DELETE ON agent_role_versions "
    "BEGIN SELECT RAISE(ABORT,'immutable role version'); END",
]

ROLE_DOWN = ("DROP TABLE agent_role_versions",)
ROLE_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM agent_role_versions)"
