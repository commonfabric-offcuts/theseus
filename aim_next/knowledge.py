from __future__ import annotations

"""Storage, history and the transactional search projection for Knowledge."""

import uuid

from .contract import Refusal, _identifier, _json

from .search_index import INSERT as SEARCH_INSERT

PROJECT_FACT = SEARCH_INSERT + """
    SELECT 'knowledge',NEW.id,'knowledge','topic',NEW.topic_id,'knowledge','',NEW.subject || char(10) || NEW.words
    WHERE NEW.state='current';
"""

KNOWLEDGE_UP = [
    """CREATE TABLE knowledge_facts (
           id TEXT PRIMARY KEY NOT NULL,
           workspace_id TEXT NOT NULL REFERENCES workspaces(id),
           topic_id TEXT NOT NULL REFERENCES topics(id),
           dossier_id TEXT REFERENCES messages(id),
           kind TEXT NOT NULL DEFAULT 'fact',
           subject TEXT NOT NULL,
           words TEXT NOT NULL,
           state TEXT NOT NULL DEFAULT 'current',
           superseded_by TEXT REFERENCES knowledge_facts(id),
           pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0,1)),
           author_id TEXT NOT NULL REFERENCES actors(id),
           created_ms INTEGER NOT NULL,
           revision INTEGER NOT NULL DEFAULT 1,
           unchecked TEXT NOT NULL DEFAULT '',
           confirmed_by TEXT,
           confirmed_ms INTEGER,
           wrong_by TEXT REFERENCES actors(id),
           wrong_ms INTEGER
       )""",
    "CREATE INDEX knowledge_topic_recent ON knowledge_facts(topic_id,state,pinned DESC,created_ms DESC,id)",
    "CREATE INDEX knowledge_workspace_recent ON knowledge_facts(workspace_id,state,created_ms DESC,id)",
    """CREATE INDEX knowledge_dossier_current ON knowledge_facts(dossier_id,kind,created_ms DESC,id)
       WHERE dossier_id IS NOT NULL AND state='current'""",
    """CREATE TABLE knowledge_sources (
           fact_id TEXT NOT NULL REFERENCES knowledge_facts(id),
           kind TEXT NOT NULL,
           ref TEXT NOT NULL,
           label TEXT NOT NULL DEFAULT '',
           PRIMARY KEY(fact_id,kind,ref)
       )""",
    """CREATE TABLE knowledge_links (
           fact_id TEXT NOT NULL REFERENCES knowledge_facts(id),
           rel TEXT NOT NULL,
           target_kind TEXT NOT NULL,
           target_id TEXT NOT NULL,
           PRIMARY KEY(fact_id,rel,target_kind,target_id)
       )""",
    "CREATE INDEX knowledge_link_target ON knowledge_links(target_kind,target_id,rel,fact_id)",
    """CREATE TABLE knowledge_uses (
           fact_id TEXT NOT NULL REFERENCES knowledge_facts(id),
           user_id TEXT NOT NULL REFERENCES actors(id),
           message_id TEXT REFERENCES messages(id),
           dossier_id TEXT REFERENCES messages(id),
           at_ms INTEGER NOT NULL
       )""",
    "CREATE INDEX knowledge_use_recent ON knowledge_uses(fact_id,at_ms DESC)",
    """CREATE INDEX knowledge_use_dossiers ON knowledge_uses(fact_id,dossier_id)
       WHERE dossier_id IS NOT NULL""",
    # REPLACE need not fire the old row's DELETE trigger. Clean the old
    # projection at the insert as well, using the existing source index.
    f"""CREATE TRIGGER search_knowledge_add AFTER INSERT ON knowledge_facts BEGIN
           DELETE FROM search_documents WHERE source='knowledge' AND source_id=NEW.id;
           {PROJECT_FACT}
       END""",
    f"""CREATE TRIGGER search_knowledge_edit AFTER UPDATE OF id,topic_id,subject,words,state ON knowledge_facts
       WHEN NEW.id IS NOT OLD.id OR NEW.topic_id IS NOT OLD.topic_id OR NEW.subject IS NOT OLD.subject
         OR NEW.words IS NOT OLD.words OR NEW.state IS NOT OLD.state
       BEGIN
           DELETE FROM search_documents WHERE source='knowledge' AND source_id IN (OLD.id,NEW.id);
           {PROJECT_FACT}
       END""",
    """CREATE TRIGGER search_knowledge_delete AFTER DELETE ON knowledge_facts BEGIN
           DELETE FROM search_documents WHERE source='knowledge' AND source_id=OLD.id;
       END""",
]

KNOWLEDGE_DOWN = [
    "DROP TRIGGER search_knowledge_delete",
    "DROP TRIGGER search_knowledge_edit",
    "DROP TRIGGER search_knowledge_add",
    "DELETE FROM search_documents WHERE source='knowledge'",
    "DROP TABLE knowledge_uses",
    "DROP TABLE knowledge_links",
    "DROP TABLE knowledge_sources",
    "DROP TABLE knowledge_facts",
]

KNOWLEDGE_OCCUPIED = """SELECT EXISTS (SELECT 1 FROM knowledge_facts)
    OR EXISTS (SELECT 1 FROM knowledge_sources)
    OR EXISTS (SELECT 1 FROM knowledge_links)
    OR EXISTS (SELECT 1 FROM knowledge_uses)"""

KNOWLEDGE_HISTORY_UP = [
    """CREATE TABLE knowledge_history (
           id TEXT PRIMARY KEY NOT NULL,
           workspace_id TEXT NOT NULL REFERENCES workspaces(id),
           target_kind TEXT NOT NULL,
           target_id TEXT NOT NULL,
           actor_id TEXT NOT NULL REFERENCES actors(id),
           operation_id TEXT NOT NULL,
           act TEXT NOT NULL,
           target_revision INTEGER NOT NULL,
           at_ms INTEGER NOT NULL,
           detail TEXT NOT NULL DEFAULT '{}',
           UNIQUE(actor_id,operation_id,target_kind,target_id)
       ) WITHOUT ROWID""",
    "CREATE INDEX knowledge_history_target ON knowledge_history(target_kind,target_id,at_ms)",
    "CREATE INDEX knowledge_history_actor ON knowledge_history(workspace_id,actor_id,at_ms DESC)",
    "CREATE INDEX knowledge_history_recent ON knowledge_history(workspace_id,at_ms DESC)",
    """CREATE TRIGGER immutable_knowledge_history_update BEFORE UPDATE ON knowledge_history
       BEGIN SELECT RAISE(ABORT,'immutable Knowledge history'); END""",
    """CREATE TRIGGER immutable_knowledge_history_delete BEFORE DELETE ON knowledge_history
       BEGIN SELECT RAISE(ABORT,'immutable Knowledge history'); END""",
    # An INSERT OR REPLACE may skip the delete trigger. Refuse either
    # conflicting key before SQLite can replace an existing history row.
    """CREATE TRIGGER immutable_knowledge_history_replace BEFORE INSERT ON knowledge_history
       WHEN EXISTS (SELECT 1 FROM knowledge_history WHERE id=NEW.id)
         OR EXISTS (SELECT 1 FROM knowledge_history WHERE actor_id=NEW.actor_id AND operation_id=NEW.operation_id
                    AND target_kind=NEW.target_kind AND target_id=NEW.target_id)
       BEGIN SELECT RAISE(ABORT,'immutable Knowledge history'); END""",
]

KNOWLEDGE_HISTORY_DOWN = [
    "DROP TRIGGER immutable_knowledge_history_replace",
    "DROP TRIGGER immutable_knowledge_history_delete",
    "DROP TRIGGER immutable_knowledge_history_update",
    "DROP INDEX knowledge_history_recent",
    "DROP INDEX knowledge_history_actor",
    "DROP INDEX knowledge_history_target",
    "DROP TABLE knowledge_history",
]

KNOWLEDGE_HISTORY_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM knowledge_history)"

FACT_HISTORY_ACTS = ("added", "superseded", "retired", "pinned", "unpinned", "linked", "unlinked",
                     "confirmed", "marked_wrong")


def record_knowledge_change(db, *, workspace_id, target_kind, target_id, actor_id, operation_id,
                            act, target_revision, at_ms, detail=None):
    """Append the history of a checked mutation using the caller's active transaction."""
    if not db.in_transaction:
        raise Refusal("INVALID_ARGUMENT", "Record Knowledge history inside its caller's transaction")
    if target_kind != "fact" or act not in FACT_HISTORY_ACTS:
        raise Refusal("INVALID_ARGUMENT", "Choose a known Knowledge history target and act")
    if (type(target_revision) is not int or not 1 <= target_revision < 2**63
            or type(at_ms) is not int or not 0 <= at_ms < 2**63):
        raise Refusal("INVALID_ARGUMENT", "Give the target revision and time of the Knowledge change")
    if detail is None:
        detail = {}
    if not isinstance(detail, dict):
        raise Refusal("INVALID_ARGUMENT", "Knowledge history detail is a JSON object")
    try:
        detail_json = _json(detail)
    except (ValueError, TypeError):
        raise Refusal("INVALID_ARGUMENT", "Knowledge history detail is a JSON object") from None
    history_id = "kh-" + uuid.uuid4().hex
    db.execute(
        "INSERT INTO knowledge_history(id,workspace_id,target_kind,target_id,actor_id,operation_id,act,"
        "target_revision,at_ms,detail) VALUES (?,?,?,?,?,?,?,?,?,?)",
        (history_id, _identifier(workspace_id, "workspace_id"), target_kind, _identifier(target_id, "target_id"),
         _identifier(actor_id, "actor_id"), _identifier(operation_id, "operation_id"), act,
         target_revision, at_ms, detail_json))
    return history_id
