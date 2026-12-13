from __future__ import annotations

"""Storage for Wiki read marks, section views, Notebook links, and message subjects."""


WIKI_LATER_UP = [
    """CREATE TABLE wiki_reads (
           actor_id TEXT NOT NULL REFERENCES actors(id),
           wiki_id TEXT NOT NULL REFERENCES knowledge_wikis(id),
           last_read_ms INTEGER NOT NULL,
           PRIMARY KEY(actor_id,wiki_id)
       )""",
    """CREATE TABLE knowledge_page_views (
           page_id TEXT NOT NULL REFERENCES knowledge_pages(id),
           section TEXT NOT NULL,
           kind TEXT NOT NULL,
           config TEXT NOT NULL DEFAULT '{}'
               CHECK(CASE WHEN json_valid(config) THEN json_type(config)='object' ELSE 0 END),
           PRIMARY KEY(page_id,section)
       )""",
    """CREATE TABLE page_links (
           item_id TEXT NOT NULL,
           revision INTEGER NOT NULL,
           page_id TEXT NOT NULL REFERENCES knowledge_pages(id),
           PRIMARY KEY(item_id,revision,page_id),
           FOREIGN KEY(item_id,revision) REFERENCES memory_revisions(item_id,revision)
       )""",
    "CREATE INDEX page_links_page ON page_links(page_id,item_id,revision)",
    """CREATE TABLE message_data_subjects (
           message_id TEXT NOT NULL REFERENCES messages(id),
           workspace_id TEXT NOT NULL REFERENCES workspaces(id),
           kind TEXT NOT NULL CHECK(kind NOT IN ('item','check')),
           ref TEXT NOT NULL,
           PRIMARY KEY(message_id,kind,ref)
       )""",
    "CREATE INDEX message_data_subject_ref ON message_data_subjects(workspace_id,kind,ref,message_id)",
    """CREATE TRIGGER message_data_subjects_stay BEFORE DELETE ON message_data_subjects
       BEGIN SELECT RAISE(ABORT, 'a message keeps its subjects'); END""",
    """CREATE VIEW active_message_subjects AS
       SELECT s.message_id,s.workspace_id,s.kind,s.ref FROM message_subjects s
       WHERE NOT EXISTS (SELECT 1 FROM message_removals r WHERE r.message_id=s.message_id)
       UNION ALL
       SELECT s.message_id,s.workspace_id,s.kind,s.ref FROM message_data_subjects s
       WHERE NOT EXISTS (SELECT 1 FROM message_removals r WHERE r.message_id=s.message_id)""",
]

WIKI_LATER_DOWN = [
    "DROP VIEW active_message_subjects",
    "DROP TABLE message_data_subjects",
    "DROP TABLE page_links",
    "DROP TABLE knowledge_page_views",
    "DROP TABLE wiki_reads",
]

WIKI_LATER_OCCUPIED = """SELECT EXISTS (SELECT 1 FROM message_data_subjects)
    OR EXISTS (SELECT 1 FROM page_links)
    OR EXISTS (SELECT 1 FROM knowledge_page_views)
    OR EXISTS (SELECT 1 FROM wiki_reads)"""
