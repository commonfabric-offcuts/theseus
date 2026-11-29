from __future__ import annotations

"""The rebuildable search projection. Triggers touch only the changed source."""

from .message_edit import words
from .search_query import SEARCH_TOKENIZER


def rows(body, source='message', kind='dossier', field='message', ref="''"):
    return f"SELECT '{source}',m.id,'{kind}','topic',m.topic_id,'{field}',{ref},{body}"


CURRENT_MESSAGE = """NOT EXISTS (SELECT 1 FROM message_removals x WHERE x.message_id=m.id)
                     AND NOT EXISTS (SELECT 1 FROM message_withdrawals x WHERE x.message_id=m.id)"""
MESSAGE_FROM = ' FROM messages m WHERE ' + CURRENT_MESSAGE
MESSAGES = rows(words(plain=True)) + MESSAGE_FROM
# Post and edit triggers already have the accepted words in the inserted row.
WRITTEN_MESSAGE = rows('NEW.body') + MESSAGE_FROM
MESSAGE_FILES = (rows('f.name', kind='file', field='file', ref='f.id')
                 + """ FROM messages m JOIN json_each(m.attachments) a
                       JOIN media_intents f ON f.id=json_extract(a.value,'$.id') AND f.state='ready'
                       WHERE """ + CURRENT_MESSAGE)
COVER_FROM = """ FROM messages m JOIN message_acts a ON a.message_id=m.id AND a.kind='cover' AND a.owner=''
                 AND a.revision=(SELECT max(c.revision) FROM message_acts c
                                 WHERE c.message_id=m.id AND c.kind='cover' AND c.owner='')
                 WHERE """ + CURRENT_MESSAGE
COVER_FIELDS = {
    'stands': "json_extract(a.value,'$.stands')",
    'waiting': """(SELECT group_concat(json_extract(w.value,'$.text')||' '||json_extract(w.value,'$.default'),' ')
                    FROM json_each(a.value,'$.waiting') w)""",
    'payload': "json_extract(a.value,'$.payload.text')",
    'done': "CASE WHEN json_extract(a.value,'$.payload.message_id') IS NOT NULL THEN 'Done' END",
}
COVERS = [rows(f"coalesce({words},'')", source='cover', field=field) + COVER_FROM
          for field, words in COVER_FIELDS.items()]
NAMES = (rows("coalesce(json_extract(a.value,'$.text'),'')", source='cover', field='name')
         + """ FROM messages m JOIN message_acts a ON a.message_id=m.id AND a.kind='name' AND a.owner=''
               AND a.revision=(SELECT max(n.revision) FROM message_acts n
                               WHERE n.message_id=m.id AND n.kind='name' AND n.owner='')
               WHERE """ + CURRENT_MESSAGE)
RELEASES = (rows("""coalesce(json_extract(k.value,'$.payload.title'),'') || ' ' ||
                    coalesce(json_extract(k.value,'$.payload.summary'),'')""", source='release',
                 kind='release', field='release')
            + """ FROM messages m JOIN metadata k ON k.key='release_card.v1:message:' || m.id
                  WHERE """ + CURRENT_MESSAGE)
# The landing kit's earlier release dossiers use its stable actor-prefixed
# operation id. Require the corresponding release and its recorded item.
LEGACY_RELEASES = (rows('d.words', source='release', kind='release', field='release')
                   + """ FROM messages m JOIN releases r ON r.number=CAST(substr(m.operation_id,length(m.author_id)+10) AS INTEGER)
                         JOIN search_documents d ON d.source='message' AND d.source_id=m.id
                                                  AND d.scope_id=m.topic_id AND d.field='message'
                         WHERE m.reply_to IS NULL
                           AND EXISTS (SELECT 1 FROM json_each(r.items) i
                                       WHERE m.operation_id=m.author_id||'-dossier-'||r.number||'-'||i.value)
                           AND """ + CURRENT_MESSAGE)
PAGES_FROM = """ FROM memory_items i JOIN memory_revisions r
                 ON r.item_id=i.id AND r.revision=i.current_revision"""
PAGES = """SELECT 'page',i.id,'page',i.scope_kind,i.scope_id,'page','',r.title || char(10) || r.body
           """ + PAGES_FROM + ' WHERE r.deleted=0'
DRAFT_TITLES = """SELECT 'page',i.id,'page',i.scope_kind,i.scope_id,'draft_title','',r.title
                 """ + PAGES_FROM + ' WHERE r.deleted=0 AND r.draft=1'
PAGE_FILES = """SELECT 'page',i.id,'file',i.scope_kind,i.scope_id,'file',f.id,f.name
                """ + PAGES_FROM + """
                JOIN json_each(r.attachments) a
                JOIN media_intents f ON f.id=json_extract(a.value,'$.id') AND f.state='ready'
                WHERE r.deleted=0"""
PAGE_DOCUMENTS = (PAGES, DRAFT_TITLES, PAGE_FILES)
TOPICS = """SELECT 'topic',t.id,'topic','topic',t.id,'title','',t.title FROM topics t WHERE 1"""
OUTCOMES = """SELECT 'outcome',w.id,'outcome','workspace',w.id,'outcome','',
                     w.title || char(10) || w.purpose FROM workspaces w WHERE 1"""
LINKS = """SELECT 'link',CAST(l.seq AS TEXT),'link','workspace',l.workspace_id,'link','',
                  l.title || char(10) || l.url FROM workspace_links l WHERE l.removed=0"""
PEOPLE = """SELECT 'person',a.id,'person','instance','','person','',a.name || ' ' || a.id
             FROM actors a WHERE a.enabled=1"""
ITEMS = """SELECT 'item',CAST(i.number AS TEXT),'item','workspace',i.workspace_id,'item','',
                  i.title || char(10) || i.description FROM pipeline_items i WHERE i.section<>'dropped'"""

PROJECTIONS = (MESSAGES, MESSAGE_FILES, *COVERS, NAMES, RELEASES, LEGACY_RELEASES, *PAGE_DOCUMENTS,
               TOPICS, OUTCOMES, LINKS, PEOPLE, ITEMS)
INSERT = """INSERT INTO search_documents(source,source_id,kind,scope_kind,scope_id,field,ref,words) """
TOKENIZER_SQL = SEARCH_TOKENIZER.replace("'", "''")
SEARCH_SCHEMA = [
    """CREATE TABLE search_documents (
           id INTEGER PRIMARY KEY, source TEXT NOT NULL, source_id TEXT NOT NULL,
           kind TEXT NOT NULL, scope_kind TEXT NOT NULL, scope_id TEXT NOT NULL,
           field TEXT NOT NULL, ref TEXT NOT NULL, words TEXT NOT NULL
       )""",
    "CREATE INDEX search_document_source ON search_documents(source,source_id,scope_id)",
    f"""CREATE VIRTUAL TABLE search_fts USING fts5(words,content='search_documents',content_rowid='id',
                                                 tokenize='{TOKENIZER_SQL}', prefix='2 3')""",
    """CREATE TRIGGER search_index_insert AFTER INSERT ON search_documents BEGIN
           INSERT INTO search_fts(rowid,words) VALUES (NEW.id,NEW.words);
       END""",
    """CREATE TRIGGER search_index_delete AFTER DELETE ON search_documents BEGIN
           INSERT INTO search_fts(search_fts,rowid,words) VALUES ('delete',OLD.id,OLD.words);
       END""",
]


def _refresh(source, key, projections, where, extra=''):
    # Keys and predicates here are fixed SQL fragments owned by the schema.
    delete = f"DELETE FROM search_documents WHERE source='{source}' AND source_id=({key}){extra};"
    return delete + ''.join(INSERT + projection + ' AND ' + where + ';' for projection in projections)


def _trigger(name, event, table, sql, when=''):
    condition = ' WHEN ' + when if when else ''
    return f'CREATE TRIGGER search_{name} AFTER {event} ON {table}{condition} BEGIN {sql} END'


def _source_triggers():
    message = (WRITTEN_MESSAGE, MESSAGE_FILES)
    cover = (*COVERS, NAMES)
    release = (RELEASES, LEGACY_RELEASES)
    related = ((message, 'message'), (cover, 'cover'), (release, 'release'))
    yield _trigger('message_add', 'INSERT', 'messages',
                   ''.join(_refresh(source, 'NEW.id', projections, 'm.id=NEW.id')
                           for projections, source in related))
    yield _trigger('message_move', 'UPDATE OF topic_id', 'messages',
                   "UPDATE search_documents SET scope_id=NEW.topic_id "
                   "WHERE source IN ('message','cover','release') AND source_id=NEW.id AND scope_id=OLD.topic_id;")
    yield _trigger('message_edit', 'INSERT', 'message_revisions',
                   _refresh('message', 'NEW.message_id', message, 'm.id=NEW.message_id')
                   + _refresh('release', 'NEW.message_id', release, 'm.id=NEW.message_id'))
    for table in ('message_removals', 'message_withdrawals'):
        yield _trigger(table, 'INSERT', table,
                       "DELETE FROM search_documents WHERE source IN ('message','cover','release') "
                       "AND source_id=NEW.message_id;")
    yield _trigger('cover', 'INSERT', 'message_acts',
                   _refresh('cover', 'NEW.message_id', cover, 'm.id=NEW.message_id'),
                   "NEW.kind IN ('cover','name')")
    yield _trigger('page_revision', 'INSERT', 'memory_revisions',
                   _refresh('page', 'NEW.item_id', PAGE_DOCUMENTS, 'i.id=NEW.item_id'),
                   'NEW.revision=(SELECT current_revision FROM memory_items WHERE id=NEW.item_id)')
    for suffix, event in (('add', 'INSERT'), ('edit', 'UPDATE OF value')):
        yield _trigger('release_' + suffix, event, 'metadata',
                       _refresh('release', 'substr(NEW.key,25)', release, 'm.id=substr(NEW.key,25)'),
                       "NEW.key GLOB 'release_card.v1:message:*'")
    for source, table, identifier, columns, projections in (
        ('page', 'memory_items', 'i.id', 'current_revision,scope_id,scope_kind', PAGE_DOCUMENTS),
        ('topic', 'topics', 't.id', 'title,workspace_id', (TOPICS,)),
        ('outcome', 'workspaces', 'w.id', 'title,purpose', (OUTCOMES,)),
        ('link', 'workspace_links', 'l.seq', 'title,url,removed', (LINKS,)),
        ('person', 'actors', 'a.id', 'name,enabled', (PEOPLE,)),
    ):
        key = 'NEW.seq' if source == 'link' else 'NEW.id'
        sql = _refresh(source, key, projections, identifier + '=' + key)
        yield _trigger(source + '_add', 'INSERT', table, sql)
        yield _trigger(source + '_edit', 'UPDATE OF ' + columns, table, sql)
    item = _refresh('item', 'NEW.number', (ITEMS,), 'i.workspace_id=NEW.workspace_id AND i.number=NEW.number',
                    ' AND scope_id=NEW.workspace_id')
    yield _trigger('item_add', 'INSERT', 'pipeline_items', item)
    yield _trigger('item_edit', 'UPDATE OF title,description,section', 'pipeline_items', item)


SEARCH_SOURCE_TRIGGERS = list(_source_triggers())
# Install source triggers on an empty store before the first actor is inserted.
SEARCH_FRESH = SEARCH_SCHEMA + SEARCH_SOURCE_TRIGGERS
SEARCH_UP = SEARCH_SCHEMA + [INSERT + projection for projection in PROJECTIONS] + SEARCH_SOURCE_TRIGGERS
SEARCH_DOWN = [
    'DROP TRIGGER ' + sql.split()[2] for sql in reversed(SEARCH_SOURCE_TRIGGERS + SEARCH_SCHEMA[3:])
] + ['DROP TABLE search_fts', 'DROP TABLE search_documents']
