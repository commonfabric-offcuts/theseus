from __future__ import annotations

"""The additive Wiki storage step and its transactional search documents."""

from .knowledge import KNOWLEDGE_SEARCH_DOWN, KNOWLEDGE_SEARCH_UP
from .search_index import INSERT as SEARCH_INSERT


PROJECT_WIKI_FACT = SEARCH_INSERT + """
    SELECT source,NEW.id,source,'topic',NEW.topic_id,source,coalesce(NEW.about,''),
           NEW.subject || char(10) || NEW.words || coalesce(char(10) || NEW.value,'')
    FROM (SELECT CASE NEW.state WHEN 'current' THEN 'knowledge'
                                WHEN 'set_aside' THEN 'knowledge_set_aside' END AS source)
    WHERE source IS NOT NULL;
"""

PROJECT_WIKI_PAGE = SEARCH_INSERT + """
    SELECT 'knowledge_page',NEW.id,'knowledge_page','topic',NEW.topic_id,'name',NEW.id,NEW.name
    WHERE NEW.state='current';
"""

WIKI_UP = [
    """CREATE TABLE knowledge_pages (
           id TEXT PRIMARY KEY NOT NULL,
           workspace_id TEXT NOT NULL REFERENCES workspaces(id),
           topic_id TEXT NOT NULL REFERENCES topics(id),
           name TEXT NOT NULL,
           name_key TEXT NOT NULL,
           kind TEXT NOT NULL,
           state TEXT NOT NULL DEFAULT 'current',
           notes_page_id TEXT REFERENCES memory_items(id),
           photo_ref TEXT,
           done_ms INTEGER,
           created_ms INTEGER NOT NULL
       )""",
    "CREATE INDEX knowledge_page_name ON knowledge_pages(workspace_id,name_key,id)",
    "CREATE INDEX knowledge_page_kinds ON knowledge_pages(workspace_id,kind)",
    """CREATE TABLE knowledge_wikis (
           id TEXT PRIMARY KEY NOT NULL,
           workspace_id TEXT NOT NULL REFERENCES workspaces(id),
           topic_id TEXT NOT NULL REFERENCES topics(id),
           name TEXT NOT NULL,
           mode TEXT NOT NULL,
           purpose TEXT NOT NULL DEFAULT '',
           keeper_id TEXT REFERENCES actors(id),
           cadence TEXT,
           last_run_ms INTEGER,
           state TEXT NOT NULL DEFAULT 'current',
           approve_first INTEGER NOT NULL DEFAULT 0 CHECK(approve_first IN (0,1)),
           section_order TEXT NOT NULL DEFAULT '[]'
       )""",
    "CREATE INDEX knowledge_wiki_topic ON knowledge_wikis(topic_id,id)",
    """CREATE TABLE knowledge_wiki_pages (
           wiki_id TEXT NOT NULL REFERENCES knowledge_wikis(id),
           page_id TEXT NOT NULL REFERENCES knowledge_pages(id),
           position INTEGER NOT NULL,
           PRIMARY KEY(wiki_id,page_id)
       )""",
    "CREATE INDEX knowledge_wiki_contents ON knowledge_wiki_pages(wiki_id,position,page_id)",
    "CREATE INDEX knowledge_wiki_pages_page ON knowledge_wiki_pages(page_id)",
    """CREATE TABLE knowledge_fields (
           topic_id TEXT NOT NULL REFERENCES topics(id),
           name TEXT NOT NULL,
           name_key TEXT NOT NULL,
           cardinality TEXT NOT NULL,
           PRIMARY KEY(topic_id,name_key)
       )""",
    """CREATE TABLE knowledge_reading_modes (
           topic_id TEXT NOT NULL REFERENCES topics(id),
           keeper_id TEXT NOT NULL REFERENCES actors(id),
           mode TEXT NOT NULL,
           PRIMARY KEY(topic_id,keeper_id)
       )""",
    "ALTER TABLE knowledge_facts ADD COLUMN about TEXT REFERENCES knowledge_pages(id)",
    "ALTER TABLE knowledge_facts ADD COLUMN field TEXT",
    "ALTER TABLE knowledge_facts ADD COLUMN section TEXT",
    "ALTER TABLE knowledge_facts ADD COLUMN value TEXT",
    "ALTER TABLE knowledge_facts ADD COLUMN date_ms INTEGER",
    "ALTER TABLE knowledge_facts ADD COLUMN done_by TEXT REFERENCES actors(id)",
    "ALTER TABLE knowledge_facts ADD COLUMN done_ms INTEGER",
    "ALTER TABLE knowledge_facts ADD COLUMN why TEXT",
    "ALTER TABLE knowledge_facts ADD COLUMN aside_reason TEXT",
    "ALTER TABLE knowledge_sources ADD COLUMN revision INTEGER",
    "ALTER TABLE knowledge_sources ADD COLUMN line_start INTEGER",
    "ALTER TABLE knowledge_sources ADD COLUMN line_end INTEGER",
    "CREATE INDEX knowledge_page_facts ON knowledge_facts(about,state,section,created_ms DESC,id)",
    "CREATE INDEX knowledge_topic_dates ON knowledge_facts(topic_id,date_ms) WHERE date_ms IS NOT NULL",
    "CREATE INDEX knowledge_source_ref ON knowledge_sources(kind,ref,fact_id)",
    *KNOWLEDGE_SEARCH_DOWN,
    f"""CREATE TRIGGER search_knowledge_add AFTER INSERT ON knowledge_facts BEGIN
           DELETE FROM search_documents WHERE source IN ('knowledge','knowledge_set_aside') AND source_id=NEW.id;
           {PROJECT_WIKI_FACT}
       END""",
    f"""CREATE TRIGGER search_knowledge_edit AFTER UPDATE OF id,topic_id,about,subject,value,words,state ON knowledge_facts
       WHEN NEW.id IS NOT OLD.id OR NEW.topic_id IS NOT OLD.topic_id OR NEW.about IS NOT OLD.about
         OR NEW.subject IS NOT OLD.subject OR NEW.value IS NOT OLD.value OR NEW.words IS NOT OLD.words
         OR NEW.state IS NOT OLD.state
       BEGIN
           DELETE FROM search_documents WHERE source IN ('knowledge','knowledge_set_aside') AND source_id IN (OLD.id,NEW.id);
           {PROJECT_WIKI_FACT}
       END""",
    """CREATE TRIGGER search_knowledge_delete AFTER DELETE ON knowledge_facts BEGIN
           DELETE FROM search_documents WHERE source IN ('knowledge','knowledge_set_aside') AND source_id=OLD.id;
       END""",
    f"""CREATE TRIGGER search_knowledge_page_add AFTER INSERT ON knowledge_pages BEGIN
           DELETE FROM search_documents WHERE source='knowledge_page' AND source_id=NEW.id;
           {PROJECT_WIKI_PAGE}
       END""",
    f"""CREATE TRIGGER search_knowledge_page_edit AFTER UPDATE OF id,topic_id,name,state ON knowledge_pages
       WHEN NEW.id IS NOT OLD.id OR NEW.topic_id IS NOT OLD.topic_id OR NEW.name IS NOT OLD.name OR NEW.state IS NOT OLD.state
       BEGIN
           DELETE FROM search_documents WHERE source='knowledge_page' AND source_id IN (OLD.id,NEW.id);
           {PROJECT_WIKI_PAGE}
       END""",
    """CREATE TRIGGER search_knowledge_page_delete AFTER DELETE ON knowledge_pages BEGIN
           DELETE FROM search_documents WHERE source='knowledge_page' AND source_id=OLD.id;
       END""",
]

WIKI_DOWN = [
    "DROP TRIGGER search_knowledge_page_delete",
    "DROP TRIGGER search_knowledge_page_edit",
    "DROP TRIGGER search_knowledge_page_add",
    *KNOWLEDGE_SEARCH_DOWN,
    "DELETE FROM search_documents WHERE source IN ('knowledge_page','knowledge_set_aside')",
    "DROP INDEX knowledge_source_ref",
    "DROP INDEX knowledge_topic_dates",
    "DROP INDEX knowledge_page_facts",
    "ALTER TABLE knowledge_sources DROP COLUMN line_end",
    "ALTER TABLE knowledge_sources DROP COLUMN line_start",
    "ALTER TABLE knowledge_sources DROP COLUMN revision",
    "ALTER TABLE knowledge_facts DROP COLUMN aside_reason",
    "ALTER TABLE knowledge_facts DROP COLUMN why",
    "ALTER TABLE knowledge_facts DROP COLUMN done_ms",
    "ALTER TABLE knowledge_facts DROP COLUMN done_by",
    "ALTER TABLE knowledge_facts DROP COLUMN date_ms",
    "ALTER TABLE knowledge_facts DROP COLUMN value",
    "ALTER TABLE knowledge_facts DROP COLUMN section",
    "ALTER TABLE knowledge_facts DROP COLUMN field",
    "ALTER TABLE knowledge_facts DROP COLUMN about",
    "DROP TABLE knowledge_reading_modes",
    "DROP TABLE knowledge_fields",
    "DROP TABLE knowledge_wiki_pages",
    "DROP TABLE knowledge_wikis",
    "DROP TABLE knowledge_pages",
    *KNOWLEDGE_SEARCH_UP,
]

WIKI_OCCUPIED = """SELECT EXISTS (SELECT 1 FROM knowledge_pages)
    OR EXISTS (SELECT 1 FROM knowledge_wikis)
    OR EXISTS (SELECT 1 FROM knowledge_wiki_pages)
    OR EXISTS (SELECT 1 FROM knowledge_fields)
    OR EXISTS (SELECT 1 FROM knowledge_reading_modes)
    OR EXISTS (SELECT 1 FROM knowledge_facts WHERE state='set_aside')
    OR EXISTS (SELECT 1 FROM knowledge_facts WHERE about IS NOT NULL OR field IS NOT NULL
               OR section IS NOT NULL OR value IS NOT NULL OR date_ms IS NOT NULL
               OR done_by IS NOT NULL OR done_ms IS NOT NULL OR why IS NOT NULL OR aside_reason IS NOT NULL)
    OR EXISTS (SELECT 1 FROM knowledge_sources WHERE revision IS NOT NULL
               OR line_start IS NOT NULL OR line_end IS NOT NULL)"""

WIKI_PLACEMENT_INDEX_UP = [
    """CREATE INDEX knowledge_history_placement_page ON knowledge_history (
    workspace_id, json_extract(detail,'$.after.page_id'), at_ms
) WHERE target_kind='fact' AND act='placed'""",
]

WIKI_PLACEMENT_INDEX_DOWN = ["DROP INDEX knowledge_history_placement_page"]
