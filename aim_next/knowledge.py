from __future__ import annotations

"""Storage and the transactional search projection for Knowledge."""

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
