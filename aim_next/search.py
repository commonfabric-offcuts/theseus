from __future__ import annotations

import base64
import hashlib
import json
from functools import lru_cache
from itertools import chain
from operator import itemgetter
import secrets
import sqlite3
import time
from urllib.parse import urlencode

from .contract import LIMITS, READABLE, Refusal, _bounded_page, _identifier, _json
from .dossier_tags import PLACE_NAMES, _normalize, _tag_name, shown_tags
from .file_tags import FILE_AVAILABLE, visible_file_carrier
from .invite import name_key
from .knowledge import RECALL_READABLE, SOURCE_LIMIT
from .knowledge_pages import wiki_record_key
from .message_edit import mark, plain, withheld
from .notebook_cards import searchable_cards
from .outcome_end import ENDED
from .search_index import CURRENT_MESSAGE
from .search_query import (
    MAX_EXCERPT_CHARACTERS, QUERY_PARTS, SEARCH_TOKENIZER, marked_excerpt, match_expression, tag_filter,
)
from .search_tags import (
    archived_query, outcome_filter, place_candidates, place_query, resource_query, suggestions,
    tagged_candidates, tagged_query, tagged_resources, word_suggestion,
)
from .stacks import StackRoots, current_acts, dossier_members
from .unfollow import unfollowed_outcomes
from .whispers import VISIBLE
from .wiki_proposals import PROPOSAL_PAGE_ACCESS


KINDS = ('knowledge', 'dossier', 'page', 'file', 'link', 'topic', 'outcome', 'person', 'release', 'item', 'trash')
DEFAULT_KINDS = KINDS[:-2]
WIKI_KINDS = ('knowledge', 'knowledge_page')
FACT_KINDS = ('knowledge', 'knowledge_set_aside')
TAG_RESOURCE_KINDS = ('page', 'file', 'link')
MAX_RESULTS = 30
MAX_MATCH_ROWS = 1536
KNOWLEDGE_SOURCE_PREVIEW = 2
WIKI_PAGE_MATCH_PREVIEW = 4
BUDGET_SECONDS = .075
TAG_SUGGESTION_SECONDS = .005
# A message's source remains fenced by the same topic and whisper rules as a
# normal read. Counts, grouping and cursors are built from the projected rows.
RESULT_COLUMNS = """
       t.title AS topic_title,t.archived,w.id AS workspace_id,w.title AS workspace_title,
       m.author_id,coalesce(edited.edited_ms,m.sent_ms) AS sent_ms
"""
# Search titles only. Looking through the message index first can exhaust the
# general search budget on the first letter. Build follows Pipeline._build_topics:
# only agent-created topics with a piece in an enabled pipeline are Build topics.
_DESTINATION_QUERY = f'''
WITH builds AS (
    SELECT p.topic_id FROM pipeline_pieces p JOIN pipelines l ON l.workspace_id=p.workspace_id
    WHERE l.enabled=1
)
SELECT CASE t.kind WHEN 'topic' THEN 'topic' ELSE 'outcome' END AS kind,
       t.id AS topic_id, w.id AS workspace_id, w.title AS outcome,
       CASE t.kind WHEN 'topic' THEN t.title ELSE 'Conversation' END AS topic,
       destination_match(CASE t.kind WHEN 'topic' THEN t.title ELSE w.title END) AS title_rank,
       t.state='done' AS is_done,
       CASE WHEN t.creator_id IN (SELECT id FROM actors WHERE kind='agent') THEN t.id IN builds ELSE 0 END AS is_build
FROM {{source}}
WHERE t.archived=0 AND t.replaced_by IS NULL AND title_rank>0 AND {READABLE}
  AND (t.id=:current_topic_id OR {outcome_filter()})
  AND (t.kind='topic' OR (t.kind='conversation' AND w.coordinator_id IS NOT NULL
      AND (w.owner_id=:actor OR EXISTS (
          SELECT 1 FROM workspace_members m WHERE m.workspace_id=w.id AND m.actor_id=:actor))))
  AND NOT ({ENDED}) AND NOT EXISTS (SELECT 1 FROM outcome_reached r WHERE r.workspace_id=w.id)
ORDER BY (t.id=:current_topic_id) DESC, is_done, is_build, title_rank DESC, t.activity_ms DESC, t.id
LIMIT :limit
'''
POST_DESTINATIONS = _DESTINATION_QUERY.format(source='workspaces w CROSS JOIN topics t ON t.workspace_id=w.id')
# Include the current topic even if it is old. The other candidates use the
# exact same final tie-breakers as the complete listing.
RECENT_DESTINATIONS = _DESTINATION_QUERY.format(source='''
    (SELECT rowid FROM topics WHERE archived=0 AND replaced_by IS NULL
     ORDER BY (id=:current_topic_id) DESC, activity_ms DESC, id LIMIT 192) recent
    CROSS JOIN topics t ON t.rowid=recent.rowid JOIN workspaces w ON w.id=t.workspace_id''')
LATEST_EDIT = """
LEFT JOIN message_revisions edited ON edited.message_id=m.id AND edited.revision=(
    SELECT r.revision FROM message_revisions r WHERE r.message_id=m.id ORDER BY r.revision DESC LIMIT 1)
"""
SEARCH_FIELDS = f"""
d.id,d.source,d.source_id,d.kind,d.scope_kind,d.scope_id,d.field,d.ref,{RESULT_COLUMNS},
CASE WHEN d.field='waiting' THEN d.words END AS waiting_words,coalesce(edited.revision,1) AS revision
"""
NOTEBOOK_FIELDS = """
saved.title AS page_title,saved.author_id AS page_author,saved.revision AS page_revision,
saved.deleted AS page_deleted
"""
NOTEBOOK_JOIN = """
LEFT JOIN memory_items notebook ON d.source='page' AND notebook.id=d.source_id
LEFT JOIN memory_revisions saved ON saved.item_id=notebook.id AND saved.revision=notebook.current_revision
"""
SEARCH_COLUMNS = f"""
SELECT {SEARCH_FIELDS},
       CASE WHEN d.source='page' AND d.field='page' THEN
            CASE WHEN instr(d.words,'<!-- theseus-card: ') = 0
                 THEN highlight(search_fts,0,:open,:close) END
            ELSE snippet(search_fts,0,:open,:close,'…',24) END AS marked
"""
NOTEBOOK_COLUMNS = SEARCH_COLUMNS + ", " + NOTEBOOK_FIELDS
MATCH_FROM = f"""
FROM search_fts CROSS JOIN search_documents d ON d.id=search_fts.rowid
LEFT JOIN topics t ON d.scope_kind='topic' AND t.id=d.scope_id
LEFT JOIN workspaces w ON w.id=CASE d.scope_kind WHEN 'topic' THEN t.workspace_id WHEN 'workspace' THEN d.scope_id END
LEFT JOIN messages m ON d.source IN ('message','cover','release') AND m.id=d.source_id AND m.topic_id=t.id
{LATEST_EDIT}
{NOTEBOOK_JOIN}
WHERE search_fts MATCH :expression
  AND (d.source NOT IN ('message','cover','release') OR (m.id IS NOT NULL AND {VISIBLE}))
  AND (d.scope_kind='instance' OR (d.scope_kind='topic' AND t.id IS NOT NULL AND {READABLE})
       OR (d.scope_kind='workspace' AND w.id IS NOT NULL AND (w.owner_id=:actor OR EXISTS (
           SELECT 1 FROM workspace_members s WHERE s.workspace_id=w.id AND s.actor_id=:actor))))
  AND (:topic IS NULL OR t.id=:topic OR (d.source='person' AND (
       EXISTS (SELECT 1 FROM topic_participants p WHERE p.topic_id=:topic AND p.actor_id=d.source_id AND p.active=1)
       OR EXISTS (SELECT 1 FROM topics x JOIN workspaces y ON y.id=x.workspace_id
          WHERE x.id=:topic AND (d.source_id IN (x.creator_id,y.owner_id) OR EXISTS (
              SELECT 1 FROM workspace_members b WHERE b.workspace_id=y.id AND b.actor_id=d.source_id))))))
  AND (:workspace IS NULL OR w.id=:workspace OR (d.source='person' AND (
       EXISTS (SELECT 1 FROM workspace_members p WHERE p.workspace_id=:workspace AND p.actor_id=d.source_id)
       OR EXISTS (SELECT 1 FROM workspaces x WHERE x.id=:workspace AND x.owner_id=d.source_id))))
  AND (d.source<>'page' OR CASE
       WHEN d.field='draft_title' THEN :agent
       WHEN NOT :agent THEN 1
       ELSE saved.draft IS NOT 1
       END)
"""
MATCH = NOTEBOOK_COLUMNS + MATCH_FROM + ' AND ' + outcome_filter()

# Fact keys use a separate allowance so new Knowledge hits cannot crowd out
# existing groups. Fetch snippets and source previews only for returned hits.
KNOWLEDGE_FROM = """
FROM search_fts CROSS JOIN search_documents d ON d.id=search_fts.rowid
CROSS JOIN knowledge_facts f ON f.id=d.source_id AND f.topic_id=d.scope_id
CROSS JOIN workspaces w ON w.id=f.workspace_id
"""
WIKI_FACT_SCOPE = """
  AND EXISTS (SELECT 1 FROM knowledge_wiki_pages member
      JOIN knowledge_pages p ON p.id=member.page_id
      JOIN workspaces origin ON origin.id=p.workspace_id
      WHERE member.wiki_id=:wiki AND member.page_id=d.ref
      AND (origin.owner_id=:actor OR EXISTS (
           SELECT 1 FROM workspace_members m WHERE m.workspace_id=origin.id AND m.actor_id=:actor)))
"""
KNOWLEDGE_MATCH = KNOWLEDGE_FROM + """
WHERE search_fts MATCH :expression AND d.source=:fact_kind AND d.kind=:fact_kind
  AND f.state=:fact_state
  AND (:topic IS NULL OR f.topic_id=:topic OR f.workspace_id<>:linked_home AND EXISTS (
      SELECT 1 FROM knowledge_links link WHERE link.fact_id=f.id AND link.target_kind='workspace'
        AND link.rel='linked_into' AND link.target_id=:linked_home))
  AND (:workspace IS NULL OR f.workspace_id=:workspace OR EXISTS (
      SELECT 1 FROM knowledge_links link WHERE link.fact_id=f.id AND link.target_kind='workspace'
        AND link.rel='linked_into' AND link.target_id=:workspace))
  AND search_fts.rowid BETWEEN :fact_floor AND :fact_ceiling
  AND (w.owner_id=:actor OR EXISTS (
       SELECT 1 FROM workspace_members s WHERE s.workspace_id=w.id AND s.actor_id=:actor))
"""
KNOWLEDGE_KEYS = "SELECT d.id,d.source_id " + KNOWLEDGE_MATCH + ' AND ' + outcome_filter()
WIKI_PAGE_COLUMNS = """
SELECT d.id,d.source,d.source_id,d.kind,d.scope_id,d.field,0 AS archived,
       p.name AS wiki_page_name,p.created_ms AS wiki_page_created,
       t.title AS topic_title,w.title AS workspace_title,
"""
WIKI_PAGE_MATCH = WIKI_PAGE_COLUMNS + """
       0 AS exact_name,snippet(search_fts,0,:open,:close,'…',24) AS marked
FROM search_fts CROSS JOIN search_documents d ON d.id=search_fts.rowid
CROSS JOIN knowledge_wiki_pages member ON member.wiki_id=:wiki AND member.page_id=d.ref
CROSS JOIN knowledge_pages p ON p.id=member.page_id AND p.state='current' AND p.name_key<>:page_name_key
CROSS JOIN topics t ON t.id=p.topic_id
CROSS JOIN workspaces w ON w.id=p.workspace_id
WHERE search_fts MATCH :expression AND d.source='knowledge_page'
  AND (w.owner_id=:actor OR EXISTS (
       SELECT 1 FROM workspace_members m WHERE m.workspace_id=w.id AND m.actor_id=:actor))
"""
# The name key folds some Unicode forms that the FTS tokenizer keeps distinct.
# Read exact names from the index, and use FTS for the remaining name and fact matches.
NAMED_WIKI_PAGES = """
FROM workspace_members origin INDEXED BY actor_workspaces
CROSS JOIN knowledge_pages p INDEXED BY knowledge_page_name
  ON p.workspace_id=origin.workspace_id AND p.name_key=:page_name_key AND p.state='current'
CROSS JOIN search_documents d INDEXED BY search_document_source
  ON d.source='knowledge_page' AND d.source_id=p.id
"""
WIKI_PAGE_EXACT = WIKI_PAGE_COLUMNS + """
       1 AS exact_name,:open || p.name || :close AS marked
""" + NAMED_WIKI_PAGES + """
CROSS JOIN knowledge_wiki_pages member ON member.wiki_id=:wiki AND member.page_id=p.id
CROSS JOIN topics t ON t.id=p.topic_id
CROSS JOIN workspaces w ON w.id=p.workspace_id
WHERE origin.actor_id=:actor
ORDER BY d.id DESC LIMIT :matches
"""
# One topic's pages, each with the current Wiki in that topic that shows it.
TOPIC_PAGE_WIKI = """
CROSS JOIN knowledge_wikis home ON home.id=(
    SELECT min(k.id) FROM knowledge_wiki_pages member INDEXED BY knowledge_wiki_pages_page
    CROSS JOIN knowledge_wikis k ON k.id=member.wiki_id AND k.state='current' AND k.topic_id=:topic
    WHERE member.page_id=p.id)
CROSS JOIN topics t ON t.id=p.topic_id
CROSS JOIN workspaces w ON w.id=p.workspace_id
"""
TOPIC_PAGE_COLUMNS = WIKI_PAGE_COLUMNS + "       home.id AS wiki_id,home.name AS wiki_name,"
TOPIC_PAGE_MATCH = TOPIC_PAGE_COLUMNS + """
       0 AS exact_name,snippet(search_fts,0,:open,:close,'…',24) AS marked
FROM search_fts CROSS JOIN search_documents d ON d.id=search_fts.rowid
CROSS JOIN knowledge_pages p ON p.id=d.ref AND p.state='current' AND p.name_key<>:page_name_key
""" + TOPIC_PAGE_WIKI + """
WHERE search_fts MATCH :expression AND d.source='knowledge_page'
  AND (w.owner_id=:actor OR EXISTS (
       SELECT 1 FROM workspace_members m WHERE m.workspace_id=w.id AND m.actor_id=:actor))
"""
TOPIC_PAGE_EXACT = TOPIC_PAGE_COLUMNS + """
       1 AS exact_name,:open || p.name || :close AS marked
""" + NAMED_WIKI_PAGES + TOPIC_PAGE_WIKI + """
WHERE origin.actor_id=:actor
ORDER BY d.id DESC LIMIT :matches
"""
OUTCOME_PAGE_WIKI = f"""
CROSS JOIN knowledge_wikis home ON home.id=(
    SELECT min(k.id) FROM knowledge_wiki_pages member INDEXED BY knowledge_wiki_pages_page
    CROSS JOIN knowledge_wikis k ON k.id=member.wiki_id AND k.state='current' AND k.workspace_id=:workspace
    CROSS JOIN topics t ON t.id=k.topic_id AND t.workspace_id=k.workspace_id
    CROSS JOIN workspaces w ON w.id=t.workspace_id
    WHERE member.page_id=p.id AND {READABLE})
CROSS JOIN topics t ON t.id=p.topic_id AND t.workspace_id=p.workspace_id
CROSS JOIN workspaces w ON w.id=p.workspace_id
"""
OUTCOME_PAGE_COLUMNS = WIKI_PAGE_COLUMNS + " home.id AS wiki_id,home.name AS wiki_name,home.topic_id AS wiki_topic_id,"
OUTCOME_PAGE_MATCH = OUTCOME_PAGE_COLUMNS + """
       0 AS exact_name,snippet(search_fts,0,:open,:close,'…',24) AS marked
FROM search_fts CROSS JOIN search_documents d ON d.id=search_fts.rowid
CROSS JOIN knowledge_pages p ON p.id=d.ref AND p.state='current' AND p.name_key<>:page_name_key
""" + OUTCOME_PAGE_WIKI + f"""
WHERE search_fts MATCH :expression AND d.source='knowledge_page' AND {RECALL_READABLE} AND {READABLE}
"""
OUTCOME_PAGE_EXACT = OUTCOME_PAGE_COLUMNS + """
       1 AS exact_name,:open || p.name || :close AS marked
""" + NAMED_WIKI_PAGES + OUTCOME_PAGE_WIKI + f"""
WHERE origin.actor_id=:actor AND {READABLE}
ORDER BY d.id DESC LIMIT :matches
"""
# Workspace creation and owner transfer keep the owner on the team. Start
# the exact count at that actor's membership index, as the Keeper list does.
READABLE_WIKI_COUNT = """
SELECT count(*) FROM workspace_members reader INDEXED BY actor_workspaces
CROSS JOIN topics t INDEXED BY workspace_topics ON t.workspace_id=reader.workspace_id
CROSS JOIN knowledge_wikis k INDEXED BY knowledge_wiki_topic
  ON k.topic_id=t.id AND k.workspace_id=reader.workspace_id
WHERE reader.actor_id=:actor AND k.state='current'
"""
ALL_WIKI_COLUMNS = """
SELECT d.id AS ordinal,d.source AS kind,d.source_id,p.id AS page_id,p.name AS page_name,
       p.topic_id,k.id AS wiki_id,k.name AS wiki_name,k.topic_id AS wiki_topic_id,
"""
ALL_WIKI_DESTINATION = """
CROSS JOIN knowledge_wikis k ON k.id=(
    SELECT coalesce(min(CASE WHEN candidate.topic_id=p.topic_id THEN candidate.id END),min(candidate.id))
    FROM knowledge_wiki_pages member INDEXED BY knowledge_wiki_pages_page
    CROSS JOIN knowledge_wikis candidate ON candidate.id=member.wiki_id AND candidate.state='current'
    CROSS JOIN workspace_members reader ON reader.workspace_id=candidate.workspace_id AND reader.actor_id=:actor
    WHERE member.page_id=p.id
)
"""
ALL_WIKI_EXACT = ALL_WIKI_COLUMNS + """
       p.name AS title,1 AS exact_name,:open || p.name || :close AS marked
""" + NAMED_WIKI_PAGES + ALL_WIKI_DESTINATION + """
WHERE origin.actor_id=:actor
ORDER BY d.id DESC LIMIT :matches
"""
ALL_WIKI_MATCH = ALL_WIKI_COLUMNS + """
       coalesce(f.subject,p.name) AS title,p.name_key=:page_name_key AS exact_name,
       snippet(search_fts,0,:open,:close,'…',24) AS marked
FROM search_fts CROSS JOIN search_documents d ON d.id=search_fts.rowid
CROSS JOIN knowledge_pages p ON p.id=d.ref AND p.state='current'
CROSS JOIN workspace_members origin ON origin.workspace_id=p.workspace_id AND origin.actor_id=:actor
LEFT JOIN knowledge_facts f ON d.source='knowledge' AND f.id=d.source_id AND f.topic_id=d.scope_id
""" + ALL_WIKI_DESTINATION + """
WHERE search_fts MATCH :expression
  AND ((d.source=:page_kind AND p.name_key<>:page_name_key)
       OR (d.source=:fact_kind AND f.state='current' AND f.about=p.id
       AND EXISTS (SELECT 1 FROM workspace_members reader
                   WHERE reader.workspace_id=f.workspace_id AND reader.actor_id=:actor)))
"""
WIKI_MATCH_ORDER = ' ORDER BY search_fts.rowid DESC LIMIT :matches'
WIKI_SET_ASIDE_SCOPE = """
  AND EXISTS (SELECT 1 FROM knowledge_links link
      WHERE link.fact_id=f.id AND link.rel='proposed_for'
        AND link.target_kind='wiki' AND link.target_id=:wiki)
""" + PROPOSAL_PAGE_ACCESS
KNOWLEDGE_ORDER = " ORDER BY search_fts.rowid DESC"
KNOWLEDGE_HIT = """
SELECT d.id AS document,f.id,f.topic_id,f.subject,f.words,f.revision,f.author_id,f.created_ms,
       w.id AS workspace_id,w.title AS workspace_title,
       (SELECT title FROM topics WHERE id=f.topic_id) AS topic_title,
       snippet(search_fts,0,:open,:close,'…',24) AS marked
""" + KNOWLEDGE_FROM + """
WHERE search_fts MATCH :expression
"""

KNOWLEDGE_SOURCES = """
SELECT s.fact_id,s.kind,s.ref,s.label
FROM json_each(:facts) f CROSS JOIN knowledge_sources s ON s.rowid IN (
    SELECT rowid FROM knowledge_sources WHERE fact_id=f.value ORDER BY kind,ref LIMIT :source_limit
)
ORDER BY s.fact_id,s.kind,s.ref
"""

# Match _message_access, including a source delivered directly to a reader
# who cannot see the rest of the topic.
KNOWLEDGE_SOURCE_MESSAGES = f"""
SELECT m.id,m.topic_id FROM json_each(:refs) r CROSS JOIN messages m ON m.id=r.value
LEFT JOIN topics t ON t.id=m.topic_id LEFT JOIN workspaces w ON w.id=t.workspace_id
WHERE {VISIBLE} AND ((w.id IS NOT NULL AND {READABLE}) OR EXISTS (
    SELECT 1 FROM deliveries d INDEXED BY ordinary_message_delivery
    CROSS JOIN delivery_reasons reason ON reason.delivery_id=d.id
    WHERE d.message_id=m.id AND d.recipient_id=:actor AND d.answer_id IS NULL AND reason.reason='addressed'
))
"""

KNOWLEDGE_SOURCE_PAGES = f"""
SELECT p.id,p.scope_id FROM json_each(:refs) r CROSS JOIN memory_items p ON p.id=r.value
CROSS JOIN memory_revisions v ON v.item_id=p.id AND v.revision=p.current_revision
LEFT JOIN topics t ON p.scope_kind='topic' AND t.id=p.scope_id
JOIN workspaces w ON w.id=CASE p.scope_kind WHEN 'topic' THEN t.workspace_id WHEN 'workspace' THEN p.scope_id END
WHERE v.deleted=0 AND (:agent=0 OR v.draft=0)
  AND ((p.scope_kind='topic' AND {READABLE}) OR (p.scope_kind='workspace' AND {RECALL_READABLE}))
"""


TAG_MATCH_FROM = f"""
FROM members p CROSS JOIN messages m ON m.id=p.id
CROSS JOIN search_documents d INDEXED BY search_document_source
  ON d.source IN ('message','cover') AND d.source_id=m.id AND d.scope_id=m.topic_id
CROSS JOIN search_fts ON search_fts.rowid=d.id
JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id
{LATEST_EDIT}
WHERE search_fts MATCH :expression AND d.kind='dossier'
"""
TAG_MATCH = dossier_members("SELECT value FROM json_each(:tagged)") + SEARCH_COLUMNS + TAG_MATCH_FROM
TAG_ONLY_FROM = f"""
JOIN messages m ON m.id=p.value
JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id
{LATEST_EDIT}
"""
TAG_ONLY = f"""
SELECT m.seq AS id,'message' AS source,m.id AS source_id,'dossier' AS kind,
       'topic' AS scope_kind,m.topic_id AS scope_id,'tag' AS field,'' AS ref,
       {RESULT_COLUMNS},
       CASE WHEN {CURRENT_MESSAGE}
            THEN substr(coalesce(edited.body,m.body),1,{MAX_EXCERPT_CHARACTERS})
            ELSE '' END AS marked
FROM json_each(:tagged) p {TAG_ONLY_FROM}
"""


TAG_RESOURCE_FROM = f"""
FROM json_each(:tagged_resources) chosen
CROSS JOIN search_documents d INDEXED BY search_document_source
  ON d.source=json_extract(chosen.value,'$[0]') AND d.source_id=json_extract(chosen.value,'$[1]')
  AND d.scope_id=json_extract(chosen.value,'$[2]') AND d.kind=json_extract(chosen.value,'$[3]')
  AND d.ref=json_extract(chosen.value,'$[4]') AND d.field<>'draft_title'
LEFT JOIN topics t ON d.scope_kind='topic' AND t.id=d.scope_id
JOIN workspaces w ON w.id=CASE d.scope_kind WHEN 'topic' THEN t.workspace_id ELSE d.scope_id END
LEFT JOIN messages m ON d.source='message' AND m.id=d.source_id AND m.topic_id=t.id
{LATEST_EDIT}
{NOTEBOOK_JOIN}
"""
TAG_RESOURCE_MATCH = NOTEBOOK_COLUMNS + TAG_RESOURCE_FROM + """
CROSS JOIN search_fts ON search_fts.rowid=d.id WHERE search_fts MATCH :expression
"""
TAG_RESOURCE_ONLY = f"""
SELECT {SEARCH_FIELDS},{NOTEBOOK_FIELDS},
       CASE WHEN d.source!='page' OR instr(d.words,'<!-- theseus-card: ')=0
            THEN substr(d.words,1,{MAX_EXCERPT_CHARACTERS}) END AS marked
{TAG_RESOURCE_FROM}
"""


# Withdrawal or retraction can remove a message from the writing index while
# its attachment remains openable. Match the eligible attachment's own name.
TAG_FILE_ROWS = f"""
SELECT m.seq AS id,'message' AS source,m.id AS source_id,'file' AS kind,
       'topic' AS scope_kind,t.id AS scope_id,'file' AS field,i.id AS ref,
       {RESULT_COLUMNS},i.name AS filename
FROM json_each(:tagged_files) chosen
CROSS JOIN messages m ON m.id=json_extract(chosen.value,'$[1]')
CROSS JOIN topics t ON t.id=m.topic_id AND t.id=json_extract(chosen.value,'$[2]')
JOIN workspaces w ON w.id=t.workspace_id
CROSS JOIN media_intents i ON i.id=json_extract(chosen.value,'$[4]')
{LATEST_EDIT}
"""


def _local_fts(expire):
    db = sqlite3.connect(':memory:')
    try:
        db.set_progress_handler(expire, 250)
        tokenizer = SEARCH_TOKENIZER.replace("'", "''")
        db.execute(f"CREATE VIRTUAL TABLE local_fts USING fts5(words,tokenize='{tokenizer}')")
    except sqlite3.Error:
        db.close()
        raise
    return db


def _tagged_file_rows(db, params, expire):
    rows = [dict(row) for row in db.execute(TAG_FILE_ROWS, params)]
    if params['expression'] is None:
        for row in rows:
            yield dict(row, marked=row['filename'][:MAX_EXCERPT_CHARACTERS])
        return
    fts = _local_fts(expire)
    try:
        fts.executemany('INSERT INTO local_fts(rowid,words) VALUES (?,?)',
                        ((index, row['filename']) for index, row in enumerate(rows, 1)))
        for index, marked in fts.execute(
            "SELECT rowid,snippet(local_fts,0,:open,:close,'…',24) FROM local_fts WHERE local_fts MATCH :expression",
            params,
        ):
            yield dict(rows[index - 1], marked=marked)
    finally:
        fts.close()


def _page_token(fingerprint, kind, ordinal, identity, exact_name=False):
    payload = [fingerprint, kind, ordinal, identity]
    if exact_name:
        payload.append(True)
    raw = _json(payload).encode('utf-8')
    return base64.urlsafe_b64encode(raw).decode('ascii').rstrip('=')


def _read_token(value, fingerprint, kinds):
    try:
        if not isinstance(value, str) or not value.isascii() or not 1 <= len(value) <= 2048:
            raise ValueError()
        payload = base64.b64decode(value + '=' * (-len(value) % 4), altchars=b'-_', validate=True)
        parts = json.loads(payload)
        key, kind, ordinal, identity = parts[:4]
        exact_name = len(parts) == 5 and parts[4] is True and kind == 'knowledge_page'
        if (key != fingerprint or kind not in kinds or type(ordinal) is not int or not 1 <= ordinal < 2**63
                or not isinstance(identity, str) or not 1 <= len(identity) <= 450):
            raise ValueError()
        if _page_token(key, kind, ordinal, identity, exact_name) != value:
            raise ValueError()
        return kind, (-int(exact_name), -ordinal, identity)
    except (ValueError, TypeError, UnicodeError, RecursionError):
        raise Refusal('INVALID_ARGUMENT', 'Use a cursor from this search and scope') from None


def _result_order(row):
    return -row.get('_exact_name', 0), -row['_ordinal'], row['id']


def _wiki_name_key(query):
    name = query.strip()
    part = QUERY_PARTS.fullmatch(name)
    if part is not None and part[1] is not None:
        name = part[1]
    return wiki_record_key(name)


def _wiki_matches(db, exact, other, params):
    if params['page_kind']:
        yield from db.execute(exact, params)
    yield from db.execute(other + WIKI_MATCH_ORDER, params)


def _snippet(raw, opening, closing):
    before, found, after = raw.partition(opening)
    match, ended, rest = after.partition(closing)
    if not found or not ended or not match:
        return None
    tail = rest.replace(opening, '').replace(closing, '')
    return marked_excerpt(before + match + tail, len(before), len(before) + len(match))


class NotebookMatches:
    """Check saved cards of a matched, readable page with the same FTS grammar."""

    def __init__(self, expire):
        self.expire = expire
        self.db = None

    def close(self):
        if self.db is not None:
            self.db.close()

    def read(self, title, body, params):
        projected = searchable_cards(body, self.expire)
        if projected is None:
            return None, None
        visible, cards = projected
        if self.db is None:
            self.db = _local_fts(self.expire)
        self.db.execute('DELETE FROM local_fts')
        self.db.executemany('INSERT INTO local_fts(rowid,words) VALUES (?,?)',
                            ((number, text) for number, (_, text) in enumerate(cards, 1)))
        match = """SELECT rowid,highlight(local_fts,0,:open,:close)
                   FROM local_fts WHERE local_fts MATCH :expression ORDER BY rowid LIMIT 1"""
        found = self.db.execute(match, params).fetchone()
        if found:
            return found[1], cards[found[0] - 1][0]
        # All words can occur across cards or in the page title. Keep a page
        # hit when the complete query has no single saved card destination.
        self.db.execute('INSERT INTO local_fts(rowid,words) VALUES (0,?)', (title + '\n' + visible,))
        found = self.db.execute(match, params).fetchone()
        return (found[1] if found else None), None


def _label(text):
    return ' '.join((text or '').split())[:160]


def _unfollowed(db, actor):
    ids = unfollowed_outcomes(db, actor)
    return _json(sorted(ids)) if ids else None


class SearchResults:
    def __init__(self, db, actor):
        self.db, self.actor = db, actor
        self.roots = StackRoots(db, actor)
        self.acts = {}

    def _acts(self, identity):
        if identity not in self.acts:
            self.acts[identity] = current_acts(self.db, self.actor, [identity], source_items=False).get(identity, {})
        return self.acts[identity]

    def message_state(self, mid, source, field, waiting_words, topic_archived):
        """Shared by result projection and the empty-search existence check."""
        if withheld(mid):
            return None
        root = self.roots.root(mid)
        acts = self._acts(root)
        if source == 'cover' and field != 'name':
            cover = self._acts(mid).get('cover') or {}
            if field == 'done':
                shown = (cover.get('payload') or {}).get('done')
            elif field == 'waiting':
                waits = plain(cover.get('waiting') or [])
                shown = waits and waiting_words == ' '.join(w['text'] + ' ' + w['default'] for w in waits)
            else:
                shown = cover.get(field)
            if not shown:
                return None
        archived = bool(topic_archived or (acts.get('aside') is not None and not acts.get('aside_keep')))
        return root, acts, archived

    def _message(self, row, *, tagged_file=False):
        mid, topic = row['source_id'], row['scope_id']
        waiting = row['waiting_words'] if row['field'] == 'waiting' else None
        state = self.message_state(mid, row['source'], row['field'], waiting, row['archived'])
        if state is None:
            return None
        root, acts, archived = state
        trashed = bool(acts.get('trashed'))
        title = (acts.get('name') or {}).get('text') or row['topic_title']
        group = 'trash' if trashed and not tagged_file else row['kind']
        identity = root if group in ('dossier', 'trash') else (row['ref'] or mid)
        match = {'field': row['field'], 'message_id': mid, 'dossier_id': root}
        if row['kind'] == 'release':
            from .release_cards import card_value
            card = card_value(self.db, mid)
            title = (card or {}).get('payload', {}).get('title') or title
        if tagged_file:
            title = row['filename']
            match['media_id'] = row['ref']
        elif group == 'file':
            media = self.db.execute('SELECT name FROM media_intents WHERE id=?', (row['ref'],)).fetchone()
            title = media['name'] if media else title
            match['media_id'] = row['ref']
        return group, identity, title, row['author_id'], row['sent_ms'], archived, match, {
            'topic': topic, 'message': mid,
        }

    def _page(self, row):
        identity = row['source_id']
        if row['page_revision'] is None or row['page_deleted']:
            return None
        location = {row['scope_kind']: row['scope_id'], 'page': identity}
        field = 'title' if row['field'] == 'draft_title' else row['field']
        match = {'field': field, 'page_id': identity, 'revision': row['page_revision']}
        if row['kind'] == 'file':
            found = self.db.execute('SELECT name FROM media_intents WHERE id=?', (row['ref'],)).fetchone()
            if found is None:
                return None
            match['media_id'] = row['ref']
            return 'file', row['ref'], found['name'], row['page_author'], None, False, match, location
        return 'page', identity, row['page_title'], row['page_author'], None, False, match, location

    def read(self, row, *, tagged_file=False):
        source, key, scope = (row[name] for name in ('source', 'source_id', 'scope_id'))
        if source in ('message', 'cover', 'release'):
            return self._message(row, tagged_file=tagged_file)
        if source == 'page':
            return self._page(row)
        match = {'field': row['field']}
        author, updated, archived = None, None, False
        if source == 'topic':
            title, location = row['topic_title'], {'topic': key}
            archived = bool(row['archived'])
        elif source == 'outcome':
            title, location = row['workspace_title'], {'workspace': key}
        elif source == 'knowledge_page':
            title, location = row['wiki_page_name'], {'topic': scope}
            updated = row['wiki_page_created']
            match['page_id'] = key
            if 'wiki_id' in row.keys():
                match.update(wiki_id=row['wiki_id'], wiki_name=_label(row['wiki_name']))
            if 'wiki_topic_id' in row.keys():
                match['wiki_topic_id'] = row['wiki_topic_id']
                location = {'topic': row['wiki_topic_id'], 'wiki': row['wiki_id'], 'wiki_page': key}
        elif source == 'person':
            person = self.db.execute('SELECT name,kind FROM actors WHERE id=? AND enabled=1', (key,)).fetchone()
            if person is None:
                return None
            title, location = person['name'], {}
            match.update(actor_id=key, actor_kind=person['kind'])
        elif source == 'link':
            link = self.db.execute('SELECT title,url,by_actor,ms FROM workspace_links WHERE seq=? AND removed=0',
                                   (int(key),)).fetchone()
            if link is None:
                return None
            title, location = link['title'] or link['url'], {'workspace': scope}
            author, updated = link['by_actor'], link['ms']
            match['address'] = link['url']
        else:
            item = self.db.execute('SELECT title,raised_by FROM pipeline_items WHERE workspace_id=? AND number=?',
                                   (scope, int(key))).fetchone()
            if item is None:
                return None
            title, location = item['title'], {'pipeline': scope, 'item': key}
            author = item['raised_by']
            key = scope + ':' + key
        return row['kind'], key, title, author, updated, archived, match, location


# The existence check shares the search predicates. In particular, an FTS
# hit is insufficient for a trashed dossier, a held message or hidden card
# markup. Apply these projection rules before the single outer LIMIT.
_PROBE_MESSAGE = """search_message(m.id,d.source,d.field,
                     CASE WHEN d.field='waiting' THEN d.words END,t.archived,d.kind)"""
_PROBE_PAGE = """(d.source<>'page' OR d.field<>'page' OR instr(d.words,'<!-- theseus-card: ')=0
                  OR search_cards(saved.title,saved.body))"""


def _probe_roots(params, place):
    if not place:
        return tagged_query(params, hidden=True)
    acts = place_query(place, hidden=True)
    roots = f"SELECT search_root(message_id) AS target_id FROM ({acts}) WHERE eligible"
    if place != 'Starred':
        roots += " AND message_id=search_root(message_id)"
    if place == 'Archived':
        roots += f" UNION ALL SELECT search_root(id) FROM ({archived_query(hidden=True)})"
    return roots


def _probe_tagged(params, groups, place):
    if 'dossier' in groups or 'trash' in groups:
        roots = _probe_roots(params, place)
        if params['expression']:
            yield f"SELECT 1 FROM ({dossier_members(roots)} SELECT 1 {TAG_MATCH_FROM} AND {_PROBE_MESSAGE})"
        else:
            yield f"""SELECT 1 FROM (SELECT target_id AS value FROM ({roots})) p {TAG_ONLY_FROM}
                WHERE search_message(m.id,'message','tag',NULL,t.archived,'dossier')"""
    for kind in TAG_RESOURCE_KINDS:
        if kind not in groups:
            continue
        targets = resource_query(params, kind, hidden=True)
        source = f"(WITH targets(id,source,source_id,scope_id,ref) AS ({targets}) SELECT * FROM targets) p"
        if kind == 'file':
            # A retracted carrier can still have a visible, tagged file.
            yield f"""SELECT 1 FROM {source} JOIN media_intents i ON i.id=p.ref
                WHERE :expression IS NULL OR search_filename(i.name)"""
        else:
            query = f"""SELECT 1 FROM {source}
                CROSS JOIN search_documents d INDEXED BY search_document_source
                  ON d.source=p.source AND d.source_id=p.source_id AND d.scope_id=p.scope_id
                  AND d.kind='{kind}' AND d.ref=p.ref AND d.field<>'draft_title'"""
            if params['expression']:
                query += f""" {NOTEBOOK_JOIN} CROSS JOIN search_fts ON search_fts.rowid=d.id
                    WHERE search_fts MATCH :expression AND {_PROBE_PAGE}"""
            yield query


def _unfollowed_matches(db, params, projector, groups, placeholders, tag, place, archived_only, expire):
    if tag is None or (place in ('Archived', 'Trash') and params['expression']):
        queries = []
        if placeholders:
            queries.append(f"""SELECT 1 {MATCH_FROM} AND {outcome_filter(hidden=True)}
                AND d.kind IN ({placeholders}) AND {_PROBE_PAGE}
                AND CASE WHEN m.id IS NOT NULL THEN {_PROBE_MESSAGE}
                         ELSE d.kind<>'file' OR :want_files END""")
        if 'knowledge' in groups:
            if 'fact_floor' not in params:
                # The fact index was empty. Use an empty interval in this branch.
                params = dict(params, fact_floor=1, fact_ceiling=0, fact_kind='knowledge', fact_state='current')
            queries.append(f"SELECT 1 {KNOWLEDGE_MATCH} AND {outcome_filter(hidden=True)}")
    else:
        queries = list(_probe_tagged(params, groups, place))
    if not queries:
        return False

    def shown(mid, source, field, waiting, archived, kind):
        state = projector.message_state(mid, source, field, waiting, archived)
        if state is None:
            return False
        _, acts, archived = state
        group = 'trash' if acts.get('trashed') else kind
        return group in groups and (group != 'dossier' or not archived_only or archived)

    notebook = NotebookMatches(expire)
    filenames = None

    def filename(name):
        nonlocal filenames
        if filenames is None:
            filenames = _local_fts(expire)
        filenames.execute('DELETE FROM local_fts')
        filenames.execute('INSERT INTO local_fts(words) VALUES (?)', (name,))
        match = filenames.execute('SELECT 1 FROM local_fts WHERE local_fts MATCH :expression', params)
        return match.fetchone() is not None

    def cards(title, body):
        return notebook.read(title, body, params)[0] is not None

    functions = [('search_root', 1, projector.roots.root), ('search_message', 6, shown),
                 ('search_cards', 2, cards), ('search_filename', 1, filename)]
    try:
        for name, arity, callback in functions:
            db.create_function(name, arity, callback)
        sql = 'SELECT 1 /* unfollowed_matches */ FROM (' + ' UNION ALL '.join(queries) + ') LIMIT 1'
        bindings = dict(params, place_limit=MAX_MATCH_ROWS, want_files='file' in groups)
        return db.execute(sql, bindings).fetchone() is not None
    finally:
        for name, arity, _ in functions:
            db.create_function(name, arity, None)
        notebook.close()
        if filenames is not None:
            filenames.close()


class Search:
    def _search_scope(self, db, actor, args, *, default_hint=None):
        if len({'topic_id', 'workspace_id', 'wiki_id', 'all_wikis', 'everywhere'} & args.keys()) > 1:
            raise Refusal('INVALID_ARGUMENT', 'Choose one search scope')
        if 'wiki_id' in args:
            wiki = self._wiki(db, actor, args['wiki_id'])
            return {'wiki': wiki['id']}
        if 'all_wikis' in args:
            if args['all_wikis'] is not True:
                raise Refusal('INVALID_ARGUMENT', 'Choose all Wikis explicitly')
            return {'all_wikis': True}
        if 'topic_id' in args:
            topic = self._topic(db, actor, args['topic_id'])
            return {'topic': topic['id']}
        if 'workspace_id' in args:
            workspace = self._workspace(db, actor, args['workspace_id'])
            return {'outcome': workspace['id']}
        if 'everywhere' in args:
            if args['everywhere'] is not True:
                raise Refusal('INVALID_ARGUMENT', 'Choose everywhere explicitly')
            return {'everywhere': True}
        hosted = db.execute(
            "SELECT s.workspace_id FROM hosted_seats s JOIN workspaces w ON w.id=s.workspace_id "
            "WHERE s.agent_id=? AND s.state='ready' AND s.end_state IS NULL AND (w.owner_id=? OR EXISTS ("
            "SELECT 1 FROM workspace_members m WHERE m.workspace_id=s.workspace_id AND m.actor_id=?))",
            (actor, actor, actor)).fetchone()
        if hosted:
            return {'outcome': hosted['workspace_id']}
        workspaces = db.execute(
            'SELECT id FROM workspaces WHERE owner_id=? UNION SELECT workspace_id FROM workspace_members WHERE actor_id=? LIMIT 2',
            (actor, actor)).fetchall()
        if len(workspaces) != 1:
            raise Refusal('INVALID_ARGUMENT', default_hint or
                          'Choose --outcome, --topic, or --everywhere when there is no single outcome')
        return {'outcome': workspaces[0][0]}

    def _search_fact_sources(self, db, actor, actor_kind, hits, topics):
        # Read at most SOURCE_LIMIT candidates per fact in the selected page.
        sources = db.execute(KNOWLEDGE_SOURCES, {'facts': _json(list(hits)), 'source_limit': SOURCE_LIMIT}).fetchall()
        refs = {'message': set(), 'page': set()}
        for source in sources:
            kind, ref = source['kind'], source['ref']
            if kind not in refs or kind == 'message' and withheld(ref):
                continue
            try:
                refs[kind].add(_identifier(ref))
            except Refusal:
                continue
        visible = {'message': set(), 'page': set()}
        if refs['message']:
            for row in db.execute(KNOWLEDGE_SOURCE_MESSAGES, {'refs': _json(sorted(refs['message'])), 'actor': actor}):
                try:
                    _identifier(row['topic_id'])
                except Refusal:
                    # A malformed stored topic cannot grant access. An
                    # addressed delivery can still grant access to its source.
                    try:
                        self._message_access(db, actor, row['id'])
                    except Refusal:
                        continue
                visible['message'].add(row['id'])
        if refs['page']:
            params = {'refs': _json(sorted(refs['page'])), 'actor': actor, 'agent': actor_kind == 'agent'}
            for row in db.execute(KNOWLEDGE_SOURCE_PAGES, params):
                try:
                    _identifier(row['scope_id'])
                except Refusal:
                    continue
                visible['page'].add(row['id'])
        for source in sources:
            fact_id, kind, ref = source['fact_id'], source['kind'], source['ref']
            preview = hits[fact_id]['sources']
            if len(preview) == KNOWLEDGE_SOURCE_PREVIEW or (kind in visible and ref not in visible[kind]):
                continue
            if kind == 'file':
                owned = db.execute("SELECT 1 FROM media_intents i WHERE i.id=? AND i.actor_id=? AND " +
                                   FILE_AVAILABLE, (ref, actor)).fetchone()
                if not owned and not visible_file_carrier(db, actor, topics[fact_id], ref):
                    continue
            preview.append({'kind': kind, 'ref': ref, 'label': _label(source['label'])})

    def _search_fact_page(self, db, documents, params):
        first, last = min(documents), max(documents)
        if last - first <= MAX_MATCH_ROWS:
            # Use one posting-list seek for nearby hits, while keeping just
            # the keys selected by the authorized scan and cursor.
            return db.execute(
                KNOWLEDGE_HIT + " AND search_fts.rowid BETWEEN :first AND :last "
                "AND d.id IN (SELECT value FROM json_each(:documents)) ORDER BY search_fts.rowid DESC",
                dict(params, first=first, last=last, documents=_json(documents)))
        return (db.execute(KNOWLEDGE_HIT + " AND search_fts.rowid=:document",
                           dict(params, document=document)).fetchone() for document in documents)

    def _search_fact_hit(self, fact, params, kind):
        if fact is None:
            return None
        excerpt = _snippet(fact['marked'], params['open'], params['close'])
        if excerpt is None:
            return None
        return {
            'id': fact['id'], 'title': _label(fact['subject']), 'words': _label(fact['words']),
            'path': [_label(fact['workspace_title']), _label(fact['topic_title'])],
            'outcome': {'id': fact['workspace_id'], 'title': _label(fact['workspace_title'])},
            'excerpt': excerpt['text'], 'match': {
                'field': kind, 'fact_id': fact['id'], 'revision': fact['revision'],
                'count': 1, 'start': excerpt['start'], 'end': excerpt['end'],
            },
            'archived': False, 'updated_at': fact['created_ms'], 'author': fact['author_id'],
            'url': '?' + urlencode({'topic': fact['topic_id']}),
            'sources': [],
        }

    def _search_all_wikis(self, db, actor, query, expression, scope, kinds, limit, args):
        group_kind = 'knowledge_page'
        page_name_key = _wiki_name_key(query)
        fingerprint = hashlib.sha256(
            _json([self.instance_id, actor, expression, scope, kinds, page_name_key]).encode()).hexdigest()
        cursor = _read_token(args['more'], fingerprint, (group_kind,)) if 'more' in args else None
        marker = secrets.token_hex(8)
        params = dict(actor=actor, expression=expression, open='‹' + marker + '‹', close='›' + marker + '›',
                      page_name_key=page_name_key, page_kind=group_kind if group_kind in kinds else None,
                      fact_kind='knowledge' if 'knowledge' in kinds else None, matches=MAX_MATCH_ROWS + 1)
        answer = dict(instance_id=self.instance_id, query=query, scope=scope, wiki_count=None, partial=False)
        pages = {}
        deadline = time.monotonic() + BUDGET_SECONDS

        def expired():
            return int(time.monotonic() >= deadline)

        db.set_progress_handler(expired, 250)
        try:
            answer['wiki_count'] = db.execute(READABLE_WIKI_COUNT, params).fetchone()[0]
            if answer['wiki_count'] and expression is not None:
                for offset, row in enumerate(_wiki_matches(db, ALL_WIKI_EXACT, ALL_WIKI_MATCH, params)):
                    if offset == MAX_MATCH_ROWS or expired():
                        answer['partial'] = True
                        break
                    excerpt = _snippet(row['marked'], params['open'], params['close'])
                    if excerpt is None:
                        continue
                    page_id = row['page_id']
                    if page_id not in pages:
                        wiki = dict(id=row['wiki_id'], name=_label(row['wiki_name']), topic_id=row['wiki_topic_id'])
                        pages[page_id] = dict(id=page_id, title=_label(row['page_name']), topic_id=row['topic_id'],
                                              wiki=wiki, match_count=0, matches=[], _ordinal=row['ordinal'],
                                              _exact_name=row['exact_name'])
                    page = pages[page_id]
                    page['_ordinal'] = max(page['_ordinal'], row['ordinal'])
                    page['match_count'] += 1
                    matches = page['matches']
                    if len(matches) < WIKI_PAGE_MATCH_PREVIEW or row['ordinal'] > matches[-1][0]:
                        match = dict(kind=row['kind'], id=row['source_id'], title=_label(row['title']),
                                     excerpt=excerpt['text'], match=dict(start=excerpt['start'], end=excerpt['end']))
                        matches.append((row['ordinal'], match))
                        matches.sort(key=itemgetter(0), reverse=True)
                        del matches[WIKI_PAGE_MATCH_PREVIEW:]
        except sqlite3.OperationalError as error:
            if str(error) != 'interrupted' or not expired():
                raise
            answer['partial'] = True
        finally:
            db.set_progress_handler(None, 0)

        remaining = sorted((row for row in pages.values() if not cursor or _result_order(row) > cursor[1]),
                           key=_result_order)

        def project(row):
            result = {key: value for key, value in row.items() if key not in ('_ordinal', '_exact_name')}
            result['matches'] = [match for _, match in row['matches']]
            return result

        def pack(page):
            return dict(answer, groups=[dict(
                kind=group_kind,
                results=[project(row) for row in page['items']],
                total=None if answer['partial'] else len(pages),
                more=None if answer['partial'] else page['next_cursor'],
            )])

        return _bounded_page({}, remaining, limit, dict,
                             lambda row: _page_token(fingerprint, group_kind, row['_ordinal'], row['id'],
                                                     row['_exact_name']), pack=pack)

    def _search_post_destinations(self, db, actor, args):
        if (args.get('post_destinations') is not True or set(args) - {'query', 'post_destinations', 'current_topic_id', 'limit'}):
            raise Refusal('INVALID_ARGUMENT', 'Choose words and optionally the current topic for a destination search')
        if self._outside_access is not None:
            raise Refusal('FORBIDDEN', 'Post destinations are available to instance members')
        limit = args.get('limit', 12)
        if type(limit) is not int or not 1 <= limit <= MAX_RESULTS:
            raise Refusal('INVALID_ARGUMENT', f'Search limit must be between 1 and {MAX_RESULTS}')
        topic_id = _identifier(args['current_topic_id'], 'current topic') if 'current_topic_id' in args else ''
        match_expression(args.get('query'))  # Keep the search view's query validation.
        needle = name_key(args['query'].strip())

        # SQLite evaluates a matching title for both the filter and the sort.
        @lru_cache(maxsize=1)
        def rank(title):
            text = name_key(title)
            at = text.find(needle)
            if at < 0:
                return 0
            while at > 0 and text[at - 1].isalnum():
                at = text.find(needle, at + 1)
                if at < 0:
                    return 1
            return 2

        db.create_function('destination_match', 1, rank, deterministic=True)
        params = {'current_topic_id': topic_id, 'actor': actor, 'limit': limit, 'unfollowed': _unfollowed(db, actor)}
        # A common short prefix often fills the page with active, non-Build
        # word starts. Only then is it impossible for an older title to win.
        # Otherwise rank the complete set, including sparse and mid-word hits.
        rows = db.execute(RECENT_DESTINATIONS, params).fetchall() if len(needle) <= 2 else []
        if len(rows) < limit or rows[-1]['is_done'] or rows[-1]['is_build'] or rows[-1]['title_rank'] != 2:
            rows = db.execute(POST_DESTINATIONS, params)
        return {'instance_id': self.instance_id, 'partial': False, 'destinations': [
            {'kind': row['kind'], 'topicId': row['topic_id'], 'workspaceId': row['workspace_id'],
             'outcome': _label(row['outcome']), 'topic': _label(row['topic'])}
            for row in rows
        ]}

    def _view_search(self, db, actor, args):
        include_unfollowed = args.get('include_unfollowed', False)
        if 'include_unfollowed' in args and (type(include_unfollowed) is not bool or args.get('everywhere') is not True):
            raise Refusal('INVALID_ARGUMENT', 'Include unfollowed outcomes only in an everywhere search')
        outcome_knowledge = args.get('outcome_knowledge', False)
        if 'outcome_knowledge' in args and (outcome_knowledge is not True or 'workspace_id' not in args
                                          or {'post_destinations', 'current_topic_id'} & args.keys()):
            raise Refusal('INVALID_ARGUMENT', 'Choose an outcome for Knowledge search')
        if 'post_destinations' in args or 'current_topic_id' in args:
            return self._search_post_destinations(db, actor, args)
        query = args.get('query')
        tag, words = tag_filter(query)
        if outcome_knowledge and tag is not None:
            raise Refusal('INVALID_ARGUMENT', 'Search Outcome Knowledge by words')
        bare_tag = query.strip().casefold() == 'tag:'
        place = None
        tag_key = None
        if tag is not None:
            self._tag_reader(db, actor)
            if not bare_tag:
                place = PLACE_NAMES.get(_normalize(tag).casefold())
                tag, tag_key = (place, place.casefold()) if place else _tag_name(tag)
        count_wikis = args.get('all_wikis') is True and query == ''
        expression = match_expression(words) if not count_wikis and (tag is None or words) else None
        scope = self._search_scope(db, actor, args)
        wiki = scope.get('wiki')
        all_wikis = scope.get('all_wikis', False)
        wiki_scope = wiki is not None or all_wikis
        include_set_aside = args.get('include_set_aside', False)
        if type(include_set_aside) is not bool or ('include_set_aside' in args and wiki is None):
            raise Refusal('INVALID_ARGUMENT', 'Include set-aside facts only in a Wiki search')
        if wiki_scope and tag is not None:
            raise Refusal('INVALID_ARGUMENT', 'Search a Wiki by words')
        wiki_kinds = (*WIKI_KINDS, 'knowledge_set_aside') if include_set_aside else WIKI_KINDS
        # Pages join a topic search only when asked for, so every other search keeps its groups.
        topic_kinds = ('knowledge_page', *KINDS) if 'topic' in scope else KINDS
        if outcome_knowledge:
            topic_kinds = ('knowledge_page', 'page', 'knowledge')
        supported = wiki_kinds if wiki_scope else topic_kinds if outcome_knowledge else (*topic_kinds, 'archived')
        requested = args.get('kinds', list(wiki_kinds if wiki_scope else topic_kinds if outcome_knowledge else DEFAULT_KINDS))
        limit = args.get('limit', 10)
        if type(limit) is not int or not 1 <= limit <= MAX_RESULTS:
            raise Refusal('INVALID_ARGUMENT', f'Search limit must be between 1 and {MAX_RESULTS}')
        if (not isinstance(requested, list) or not requested or len(requested) > len(KINDS) + 1
                or any(not isinstance(kind, str) or kind not in supported for kind in requested)):
            raise Refusal('INVALID_ARGUMENT', 'Choose one or more search kinds')
        if all_wikis:
            kinds = tuple(kind for kind in WIKI_KINDS if kind in requested)
            return self._search_all_wikis(db, actor, query, expression, scope, kinds, limit, args)
        if include_set_aside and 'knowledge_set_aside' not in requested:
            requested = [*requested, 'knowledge_set_aside']
        if bare_tag:
            if scope.get('everywhere') or 'more' in args:
                raise Refusal('INVALID_ARGUMENT', 'Choose an outcome to list its tags')
            workspace = scope.get('outcome') or db.execute(
                'SELECT workspace_id FROM topics WHERE id=?', (scope['topic'],)).fetchone()[0]
            return {'instance_id': self.instance_id, 'query': query, 'scope': scope,
                    'partial': False, 'groups': [], 'tag_suggestions': suggestions(db, actor, workspace, scope.get('topic'))}
        archived_only = place == 'Archived' or 'archived' in requested and 'dossier' not in requested
        kinds = tuple(kind for kind in (wiki_kinds if wiki else topic_kinds)
                      if kind in requested or kind == 'dossier' and archived_only)
        if place == 'Trash':
            kinds = ('trash',) if set(kinds) & {'dossier', 'trash'} else ()
        elif place is not None:
            kinds = ('dossier',) if 'dossier' in kinds else ()
        elif tag is not None:
            kinds = tuple(kind for kind in kinds if kind in ('dossier', *TAG_RESOURCE_KINDS))
        unfollowed = _unfollowed(db, actor) if scope.get('everywhere') and not include_unfollowed else None
        statement_key = [self.instance_id, actor, expression, scope, kinds, archived_only]
        if scope.get('everywhere'):
            statement_key.append([include_unfollowed, unfollowed])
        if outcome_knowledge:
            statement_key.append('outcome_knowledge')
        if 'knowledge_page' in kinds:
            page_name_key = _wiki_name_key(query)
            statement_key.append(page_name_key)
        if include_set_aside:
            statement_key.append(include_set_aside)
        if tag_key is not None:
            statement_key.append(tag_key)
        fingerprint = hashlib.sha256(_json(statement_key).encode()).hexdigest()
        cursor = _read_token(args['more'], fingerprint, kinds) if 'more' in args else None
        groups = {kind: {} for kind in ((cursor[0],) if cursor else kinds)}
        answer = {'instance_id': self.instance_id, 'query': query, 'scope': scope, 'partial': False, 'groups': []}
        if tag is not None:
            answer.update(tag=tag, tag_words=words)
            if place:
                answer['tag_place'] = place
        if not groups:
            return answer
        sources = set(groups)
        if 'trash' in sources:
            sources.update(('dossier', 'file', 'release'))
        opening = '‹' + secrets.token_hex(8) + '‹'
        closing = '›' + opening[1:-1] + '›'
        actor_kind = self._actor(db, actor)['kind']
        params = {'expression': expression, 'actor': actor, 'agent': actor_kind == 'agent', 'unfollowed': unfollowed,
                  'open': opening, 'close': closing, 'topic': scope.get('topic'), 'workspace': scope.get('outcome')}
        params['linked_home'] = None
        if wiki:
            params['wiki'] = wiki
        elif 'knowledge_page' in kinds and 'topic' in scope:
            # The topic's fact list also shows facts linked into its outcome.
            params['linked_home'] = self._wiki_topic(db, actor, scope['topic'])['workspace_id']
        if 'knowledge_page' in kinds:
            params.update(page_name_key=page_name_key, page_kind='knowledge_page')
        params['matches'] = MAX_MATCH_ROWS + 1
        indexed_kinds = sorted(sources - {*FACT_KINDS, 'knowledge_page'})
        for index, kind in enumerate(indexed_kinds):
            params[f'k{index}'] = kind
        placeholders = ','.join(f':k{index}' for index in range(len(indexed_kinds)))
        budget_finished = False
        too_many_tags = False
        capped_matches = set()
        deadline = time.monotonic() + BUDGET_SECONDS

        def expire():
            nonlocal budget_finished
            budget_finished |= time.monotonic() >= deadline
            return int(budget_finished)

        def bounded_matches(rows, kind=None):
            for ordinal, row in enumerate(rows):
                if ordinal == MAX_MATCH_ROWS:
                    capped_matches.add(kind)
                    break
                yield row

        if tag is None and cursor is None and actor_kind == 'human' and not (wiki or outcome_knowledge):
            suggestion_deadline = min(deadline, time.monotonic() + TAG_SUGGESTION_SECONDS)
            db.set_progress_handler(lambda: int(time.monotonic() >= suggestion_deadline), 250)
            try:
                suggestion = word_suggestion(db, actor, scope, query, unfollowed)
                if suggestion is not None:
                    answer['tag_suggestion'] = suggestion
            except sqlite3.OperationalError as error:
                if str(error) != 'interrupted':
                    raise
            finally:
                db.set_progress_handler(None, 0)

        projector = SearchResults(db, actor)
        notebook = NotebookMatches(expire)
        db.set_progress_handler(expire, 250)
        try:
            statements = []
            wiki_rows = ()
            tagged_files = []
            if tag is None or (place in ('Archived', 'Trash') and expression):
                if 'knowledge_page' in groups:
                    exact, match = (WIKI_PAGE_EXACT, WIKI_PAGE_MATCH) if wiki else (TOPIC_PAGE_EXACT, TOPIC_PAGE_MATCH)
                    if outcome_knowledge:
                        exact, match = OUTCOME_PAGE_EXACT, OUTCOME_PAGE_MATCH
                    wiki_rows = _wiki_matches(db, exact, match, params)
                if placeholders:
                    statements.append(MATCH + f' AND d.kind IN ({placeholders}) ORDER BY search_fts.rowid DESC')
            else:
                params['tag_key'] = tag_key
                if params['topic'] is not None:
                    params['workspace'] = db.execute('SELECT workspace_id FROM topics WHERE id=?',
                                                     (params['topic'],)).fetchone()[0]
                roots = []
                if place:
                    roots, too_many_tags = place_candidates(db, params, place, MAX_MATCH_ROWS, projector.roots)
                elif 'dossier' in groups:
                    roots, too_many_tags = tagged_candidates(db, params, MAX_MATCH_ROWS)
                if roots:
                    params['tagged'] = _json(roots)
                    statements.append(TAG_MATCH if expression else TAG_ONLY)
                resources = tuple(kind for kind in TAG_RESOURCE_KINDS if kind in groups)
                if resources:
                    targets, partial = tagged_resources(db, params, MAX_MATCH_ROWS - len(roots), resources)
                    too_many_tags |= partial
                    if targets:
                        tagged_files = [target for target in targets if target[3] == 'file']
                        indexed_targets = [target for target in targets if target[3] != 'file']
                        if indexed_targets:
                            params['tagged_resources'] = _json(indexed_targets)
                            statements.append(TAG_RESOURCE_MATCH if expression else TAG_RESOURCE_ONLY)
            # Several hits can belong to one dossier. Limit that raw scan
            # separately from the distinct resources already admitted above.
            rows = chain(bounded_matches(wiki_rows), chain.from_iterable(
                bounded_matches(db.execute(statement + ' LIMIT :matches', params)) for statement in statements))
            if tagged_files:
                params['tagged_files'] = _json(tagged_files)
                rows = chain(rows, _tagged_file_rows(db, params, expire))
            for row in rows:
                if expire():
                    break
                result = projector.read(row, tagged_file=tag is not None and place is None and row['kind'] == 'file')
                if result is None:
                    continue
                group, identity, title, author, updated, archived, match, location = result
                if group not in groups or group == 'dossier' and archived_only and not archived:
                    continue
                marked = row['marked']
                if marked is None and group == 'page':
                    body = db.execute('SELECT body FROM memory_revisions WHERE item_id=? AND revision=?',
                                      (identity, match['revision'])).fetchone()[0]
                    if expression is None:
                        projected = searchable_cards(body, expire)
                        if projected is None:
                            break
                        marked = (title + '\n' + projected[0])[:MAX_EXCERPT_CHARACTERS]
                    else:
                        marked, card = notebook.read(title, body, params)
                        if card:
                            match.update(field='card', card_id=card)
                            location = {'cards': identity, 'view': 'cards', 'card': card}
                excerpt = ({'text': marked, 'start': 0, 'end': 0} if expression is None else
                           _snippet(marked, opening, closing) if marked is not None else None)
                if excerpt is None:
                    continue
                old = groups[group].get(identity)
                if old and old['_ordinal'] > row['id']:
                    old['match']['count'] += 1
                    continue
                match.update(count=1 + (old['match']['count'] if old else 0),
                             start=excerpt['start'], end=excerpt['end'])
                words = excerpt['text']
                if row['source'] == 'message' and row['field'] == 'message':
                    words = mark(row['source_id'], row['revision'], words)
                groups[group][identity] = {
                    'id': identity, 'title': _label(title), '_ordinal': row['id'],
                    'path': [_label(row[key]) for key in ('workspace_title', 'topic_title') if row[key]],
                    'excerpt': words, 'match': match, 'archived': archived, 'updated_at': updated,
                    'author': author, 'url': '?' + urlencode(location) if location else None,
                }
                if group == 'knowledge_page':
                    groups[group][identity]['_exact_name'] = row['exact_name']
        except sqlite3.OperationalError as error:
            if not budget_finished or str(error) != 'interrupted':
                raise
        finally:
            db.set_progress_handler(None, 0)
            notebook.close()

        # A completed scan retains its totals and cursors when the other scan
        # hits its row cap or runs out of the shared time budget afterward.
        other_partial = budget_finished or too_many_tags or None in capped_matches
        for fact_kind in FACT_KINDS:
            if fact_kind not in groups or expire():
                continue
            db.set_progress_handler(expire, 250)
            try:
                count, first, last = db.execute(
                    "SELECT count(*),min(id),max(id) FROM (SELECT id FROM search_documents "
                    "INDEXED BY search_document_source WHERE source=? LIMIT ?)",
                    (fact_kind, MAX_MATCH_ROWS + 1),
                ).fetchone()
                if count:
                    # A short indexed probe supplies the FTS interval when it
                    # covers every fact. A full probe leaves the interval open.
                    params['fact_floor'], params['fact_ceiling'] = ((first, last) if count <= MAX_MATCH_ROWS
                                                                    else (1, 2**63 - 1))
                    params['fact_kind'] = fact_kind
                    params['fact_state'] = 'current' if fact_kind == 'knowledge' else 'set_aside'
                    keys = KNOWLEDGE_KEYS
                    if outcome_knowledge:
                        keys += f" AND f.workspace_id=:workspace AND EXISTS (SELECT 1 FROM topics t " \
                                f"WHERE t.id=f.topic_id AND t.workspace_id=f.workspace_id AND {READABLE})"
                    if wiki:
                        keys += WIKI_FACT_SCOPE if fact_kind == 'knowledge' else WIKI_SET_ASIDE_SCOPE
                    matches = db.execute(keys + KNOWLEDGE_ORDER + ' LIMIT :matches', params)
                    for row in bounded_matches(matches, fact_kind):
                        groups[fact_kind][row['source_id']] = {'id': row['source_id'], '_ordinal': row['id']}
            except sqlite3.OperationalError as error:
                if not budget_finished or str(error) != 'interrupted':
                    raise
            finally:
                db.set_progress_handler(None, 0)

        output = []
        any_partial = False
        group_budget = (LIMITS['summary_utf8_bytes'] - 2048) // len(groups)
        for kind, records in groups.items():
            rows = sorted(records.values(), key=_result_order)
            remaining = rows if not cursor else [row for row in rows if _result_order(row) > cursor[1]]
            candidates = remaining[:limit]
            tags = (shown_tags(db, actor, [row['id'] for row in candidates])
                    if kind == 'dossier' and actor_kind == 'human' and candidates else {})
            hits = {}
            if kind in FACT_KINDS and candidates and not expire():
                db.set_progress_handler(expire, 250)
                try:
                    fact_hits, topics, origins = {}, {}, {}
                    for fact in self._search_fact_page(db, [row['_ordinal'] for row in candidates], params):
                        hit = self._search_fact_hit(fact, params, kind)
                        if hit is not None:
                            origin = fact['workspace_id']
                            home = params['workspace'] or params['linked_home']
                            if home is not None and origin != home:
                                if origin not in origins:
                                    origins[origin] = self._knowledge_outcome(
                                        db, actor, {"id": origin, "title": fact['workspace_title']})
                                hit['linked_from'] = origins[origin]
                            hits[fact['document']] = hit
                            fact_hits[fact['id']] = hit
                            topics[fact['id']] = fact['topic_id']
                    if fact_hits:
                        self._search_fact_sources(db, actor, actor_kind, fact_hits, topics)
                except sqlite3.OperationalError as error:
                    if not budget_finished or str(error) != 'interrupted':
                        raise
                finally:
                    db.set_progress_handler(None, 0)
            from .outside_agents import records_for
            identities = [row.get("author") or row.get("match", {}).get("actor_id") for row in candidates]
            outside_actors = records_for(db, (identity for identity in identities if identity))
            page, page_bytes = [], 0
            for row, identity in zip(candidates, identities):
                outside = outside_actors.get(identity)
                if outside is not None:
                    row.update(outside=True, outside_owner=outside["owner_label"])
                if kind in FACT_KINDS:
                    hit = hits.get(row['_ordinal'])
                    if hit is None:
                        continue
                    row.update(hit)
                names = tags.get(row['id'])
                if names:
                    row.update(tags=[tag['name'] for tag in names[:2]], more_tags=max(0, len(names) - 2))
                item_bytes = len(_json(plain(row)).encode('utf-8')) + 1
                while item_bytes > group_budget and row.get('sources'):
                    row['sources'].pop()
                    item_bytes = len(_json(plain(row)).encode('utf-8')) + 1
                if page_bytes + item_bytes > group_budget:
                    break
                page.append(row)
                page_bytes += item_bytes
            partial = (budget_finished or kind in capped_matches) if kind in FACT_KINDS else other_partial
            any_partial |= partial
            more = None
            if not partial and page and len(remaining) > len(page):
                last = page[-1]
                more = _page_token(fingerprint, kind, last['_ordinal'], last['id'], last.get('_exact_name', 0))
            output.append({'kind': kind, 'total': None if partial else len(rows), 'more': more,
                           'results': [{key: value for key, value in row.items() if key not in ('_ordinal', '_exact_name')}
                                       for row in page]})
        if unfollowed and cursor is None and not any(group['results'] for group in output) and not expire():
            db.set_progress_handler(expire, 250)
            try:
                if _unfollowed_matches(db, params, projector, groups, placeholders, tag, place, archived_only, expire):
                    answer['unfollowed_matches'] = True
            except sqlite3.OperationalError as error:
                if not budget_finished or str(error) not in ('interrupted', 'user-defined function raised exception'):
                    raise
            finally:
                db.set_progress_handler(None, 0)
        answer.update(partial=any_partial, groups=output)
        return answer
