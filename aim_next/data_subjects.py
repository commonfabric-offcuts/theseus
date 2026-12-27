from __future__ import annotations

import json

from . import message_edit, reply_passages, whispers
from .people import reader_title
from .contract import LIMITS, READABLE, Refusal, _bounded_page, _identifier, _page_size
from .file_tags import FILE_AVAILABLE, FILE_CARRIER_VISIBLE
from .removal import ACTIVE
from .outside_agents import records_for as outside_records
from .reply_intent import reply_intent
from .stacks import _LATEST_STACK_JOIN, dossier_members
from .topic_reading import ADDRESSED, LISTENING


DATA_KINDS = ("fact", "page", "file", "wiki")
DATA_DRAFT_KINDS = ("fact", "file")
UNREADABLE = "No readable data subject in this topic"

# The topic has already been admitted. Facts, Wiki pages and Wikis also
# require read access to the outcome where they live.
_WORKSPACE_ACCESS = """
    EXISTS (SELECT 1 FROM workspaces w WHERE w.id=s.workspace_id AND
        (w.owner_id=:actor OR EXISTS (
            SELECT 1 FROM workspace_members member
            WHERE member.workspace_id=w.id AND member.actor_id=:actor)))
"""

_FILE_LABEL = """
    SELECT i.name FROM media_intents i WHERE i.id=s.ref AND
""" + FILE_AVAILABLE + """ AND EXISTS (
        SELECT 1 FROM message_file_carriers carrier
        CROSS JOIN messages m ON m.id=carrier.message_id AND m.topic_id=carrier.topic_id
        WHERE carrier.media_id=i.id AND carrier.topic_id=s.topic_id
            AND (NOT s.public_file OR m.private_to IS NULL) AND
""" + FILE_CARRIER_VISIBLE + " AND " + ACTIVE + ")"

# Resolve labels and authorization from current data, including File carrier
# visibility. Both a one-subject lookup and the Feed use this projection.
_SUBJECT_ROWS = """
    SELECT s.kind,s.ref,
        CASE WHEN s.kind='file' THEN (""" + _FILE_LABEL + """)
             WHEN """ + _WORKSPACE_ACCESS + """ THEN
                CASE s.kind WHEN 'fact' THEN f.subject WHEN 'page' THEN p.name WHEN 'wiki' THEN k.name END
        END AS title,
        fact_page.name AS page,field_def.name AS field
    FROM {subjects} s
    LEFT JOIN knowledge_facts f ON s.kind='fact' AND f.id=s.ref AND f.topic_id=s.topic_id AND f.workspace_id=s.workspace_id
    LEFT JOIN knowledge_pages p ON s.kind='page' AND p.id=s.ref AND p.topic_id=s.topic_id AND p.workspace_id=s.workspace_id
    LEFT JOIN knowledge_wikis k ON s.kind='wiki' AND k.id=s.ref AND k.topic_id=s.topic_id
        AND k.workspace_id=s.workspace_id AND k.state='current'
    LEFT JOIN knowledge_pages fact_page ON fact_page.id=f.about AND fact_page.workspace_id=f.workspace_id
    LEFT JOIN knowledge_fields field_def ON field_def.topic_id=fact_page.topic_id AND field_def.name_key=f.field
"""

_ONE_SUBJECT = _SUBJECT_ROWS.format(
    subjects="(SELECT :topic AS topic_id,:workspace AS workspace_id,:kind AS kind,:ref AS ref,:public_file AS public_file)")

_READABLE_FILES = (
    "SELECT s.ref FROM (SELECT value AS ref,:topic AS topic_id,0 AS public_file"
    " FROM json_each(:refs)) s WHERE (" + _FILE_LABEL + ") IS NOT NULL"
)

# The scalar subqueries are keyed by the Feed's selected message. Keep the
# two tables separate so 16 subjects never multiply the Feed's page rows.
FEED_SUBJECTS = (
    "CASE WHEN " + ACTIVE + " THEN (SELECT json_group_array(json_object('kind',s.kind,'ref',"
    " CASE s.kind WHEN 'item' THEN CAST(s.ref AS INTEGER) ELSE s.ref END))"
    " FROM message_subjects s WHERE s.message_id=m.id AND " + _WORKSPACE_ACCESS + ") END AS pipeline_subjects,"
    "CASE WHEN " + ACTIVE + " THEN (SELECT json_group_array(json_object("
    " 'kind',kind,'ref',ref,'title',title,'page',page,'field',field)) FROM ("
    + _SUBJECT_ROWS.format(subjects="(SELECT data.*,m.topic_id,0 AS public_file "
                                    "FROM message_data_subjects data WHERE data.message_id=m.id)")
    + ") WHERE title IS NOT NULL) END AS data_subjects"
)


def check_subject(db, actor, topic, kind, ref, *, public_file=False):
    if kind not in DATA_KINDS:
        raise Refusal("INVALID_ARGUMENT", "A data subject names a fact, page, file or wiki")
    ref = _identifier(ref, "data subject")
    row = db.execute(_ONE_SUBJECT, dict(actor=actor, topic=topic["id"], workspace=topic["workspace_id"],
                                       kind=kind, ref=ref, public_file=public_file)).fetchone()
    if row["title"] is None:
        raise Refusal("FORBIDDEN", UNREADABLE)
    return ref


def feed_fields(item):
    legacy = item.pop("pipeline_subjects")
    data = item.pop("data_subjects")
    if item["withheld"]:
        return
    subjects = []
    if legacy and legacy != "[]":
        subjects.extend(json.loads(legacy))
    if data and data != "[]":
        subjects.extend({key: value for key, value in row.items() if value is not None} for row in json.loads(data))
    if subjects:
        item["subjects"] = subjects


_MATCH_FROM = """
    FROM message_data_subjects s INDEXED BY message_data_subject_ref
    CROSS JOIN messages m ON m.id=s.message_id
"""
# A fact's tag stays in its original outcome. A move changes the message's
# topic, so check readability there before admitting a tagged message as a seed.
_FACT_TOPIC_READABLE = (
    "EXISTS (SELECT 1 FROM topics t CROSS JOIN workspaces w ON w.id=t.workspace_id"
    " WHERE t.id={message}.topic_id AND t.workspace_id={tag}.workspace_id AND " + READABLE + ")"
)
_FACT_TOPIC_ACCESS = " AND " + _FACT_TOPIC_READABLE.format(message="m", tag="s")
_SUBJECT_TOPIC = " AND m.topic_id=:topic"
_VISIBLE_MATCH = whispers.VISIBLE + " AND " + ACTIVE + """
      AND (:held_after IS NULL OR NOT EXISTS (
          SELECT 1 FROM message_edit_sessions h WHERE h.message_id=m.id
            AND h.state='open' AND h.released_ms IS NULL AND h.renewed_ms>:held_after))
"""
_MATCH_WHERE = " WHERE s.workspace_id=:workspace AND s.kind=:kind AND s.ref=:ref AND " + _VISIBLE_MATCH

_PARENT = (
    " LEFT JOIN messages p ON p.id=coalesce(nullif(" + _LATEST_STACK_JOIN + ",''),m.reply_to)"
    " AND p.topic_id=m.topic_id AND " + whispers.VISIBLE.replace("m.", "p.")
)

# UNION shares converging ancestors. The count uses the same parent as the
# Feed, following both natural replies and the current dossier joins.
_COUNT_THREADS = (
    "WITH RECURSIVE ancestors(id,parent) AS ("
    "SELECT m.id,p.id" + _MATCH_FROM + _PARENT + _MATCH_WHERE + "{scope}"
    + " UNION SELECT m.id,p.id FROM ancestors a CROSS JOIN messages m ON m.id=a.parent"
    + _PARENT + ") SELECT count(*) FROM ancestors WHERE parent IS NULL"
)

# A bounded set of verified subjects seeds indexed lookups. Carry the
# subject through recursion so roots shared by different subjects each count.
_BATCH_THREADS = (
    "WITH RECURSIVE subjects(ref) AS ({subjects}), ancestors(ref,id,parent) AS ("
    "SELECT hit.ref,m.id,p.id FROM subjects hit"
    " CROSS JOIN message_data_subjects s INDEXED BY message_data_subject_ref"
    " CROSS JOIN messages m ON m.id=s.message_id"
    + _PARENT
    + " WHERE s.workspace_id=:workspace AND s.kind=:kind AND s.ref=hit.ref AND " + _VISIBLE_MATCH + "{scope}"
    + " UNION SELECT a.ref,m.id,p.id FROM ancestors a CROSS JOIN messages m ON m.id=a.parent"
    + _PARENT + ") SELECT ref,count(*) FROM ancestors WHERE parent IS NULL GROUP BY ref"
)
_FILE_REFS = "SELECT value AS ref FROM json_each(:refs)"
_FACT_REFS = (
    "SELECT f.id AS ref FROM json_each(:refs) hit"
    " CROSS JOIN knowledge_facts f ON f.id=hit.value AND f.workspace_id=:workspace"
)
_FILE_THREAD_COUNTS = _BATCH_THREADS.format(subjects=_FILE_REFS, scope=_SUBJECT_TOPIC)
_FACT_THREAD_COUNTS = _BATCH_THREADS.format(subjects=_FACT_REFS, scope=_FACT_TOPIC_ACCESS)

_DISCUSSION_VISIBLE = _VISIBLE_MATCH + """
    AND NOT EXISTS (SELECT 1 FROM message_withdrawals w WHERE w.message_id=m.id)
"""
_SUBJECT_MEMBERS = dossier_members("SELECT m.id" + _MATCH_FROM + _MATCH_WHERE + "{scope}")
_BATCH_MESSAGE_COUNTS = dossier_members(
    "SELECT m.id,hit.ref FROM ({subjects}) hit"
    " CROSS JOIN message_data_subjects s INDEXED BY message_data_subject_ref"
    " CROSS JOIN messages m ON m.id=s.message_id"
    " WHERE s.workspace_id=:workspace AND s.kind=:kind AND s.ref=hit.ref AND " + _VISIBLE_MATCH + "{scope}",
    carried=("ref",),
) + (
    " SELECT member.ref,count(*) FROM members member CROSS JOIN messages m ON m.id=member.id"
    " WHERE " + _DISCUSSION_VISIBLE + " GROUP BY member.ref"
)

_MESSAGE_PAGE = (
    _SUBJECT_MEMBERS
    + " SELECT m.id AS message_id,m.topic_id,m.seq,m.author_id,m.sent_ms," + message_edit.revision("m")
    + " AS revision," + message_edit.words("m", chars=240, plain=True) + " AS excerpt"
    + " FROM members member CROSS JOIN messages m ON m.id=member.id WHERE {visibility}"
)

# Start at the reader's pending deliveries, then walk up the same reply and
# join links that seed the discussion's downward walk. A tagged ancestor is
# enough to find an untagged reply. Participation follows the containing
# dossier, including a starter whose opening predates the subject tag.
_OWN_PARTICIPATION = (
    "EXISTS (" + dossier_members("SELECT root.seed_id")
    + " SELECT 1 FROM members member CROSS JOIN messages m ON m.id=member.id"
    + " WHERE m.author_id=:actor AND " + _DISCUSSION_VISIBLE + ")"
)
_UNREAD_TAGS = """
WITH RECURSIVE
    topic_scope(id) AS ({topics}),
    groups(topic_id,group_id) AS (
        SELECT scope.id,g.id FROM topic_scope scope
        CROSS JOIN delivery_groups g INDEXED BY sqlite_autoindex_delivery_groups_1
        WHERE g.topic_id=scope.id AND g.pending_count>0 AND """ + LISTENING.replace("?", ":actor") + """
        UNION ALL
        SELECT scope.id,g.id FROM delivery_groups g INDEXED BY sqlite_autoindex_delivery_groups_1
        CROSS JOIN topic_scope scope
        WHERE g.pending_count>0 AND """ + ADDRESSED.replace("?", ":actor") + """
    ),
    pending(id,addressed) AS (
        SELECT DISTINCT m.id,
            (m.private_to=:actor OR EXISTS (SELECT 1 FROM message_addressees a
                WHERE a.topic_id=m.topic_id AND a.actor_id=:actor AND a.seq=m.seq)
             OR EXISTS (SELECT 1 FROM messages reply_to WHERE reply_to.id=m.reply_to
                AND reply_to.author_id=:actor))
        FROM groups eligible
        CROSS JOIN deliveries d INDEXED BY pending_group_topic_deliveries
            ON d.group_id=eligible.group_id AND d.topic_id=eligible.topic_id AND d.state='pending'
        CROSS JOIN messages m ON m.id=d.message_id AND m.topic_id=eligible.topic_id
        WHERE d.recipient_id=:actor AND d.answer_id IS NULL AND d.request_id IS NULL AND d.retraction_id IS NULL
          AND m.author_id<>:actor AND """ + _DISCUSSION_VISIBLE + """ {arrival}
    ),
    ancestors(message_id,seed_id,parent_id,addressed) AS (
        SELECT m.id,m.id,p.id,arrival.addressed FROM pending arrival CROSS JOIN messages m ON m.id=arrival.id
        """ + _PARENT + """
        UNION
        SELECT a.message_id,m.id,p.id,a.addressed FROM ancestors a CROSS JOIN messages m ON m.id=a.parent_id
        """ + _PARENT + """
    ),
    candidates AS MATERIALIZED (
        SELECT a.message_id,tag.kind,tag.ref,tag.workspace_id,seed.topic_id,
               CASE WHEN a.addressed OR seed.author_id=:actor THEN 1 ELSE 0 END AS addressed
        FROM ancestors a
        CROSS JOIN message_data_subjects tag ON tag.message_id=a.seed_id
        CROSS JOIN messages seed ON seed.id=a.seed_id
        WHERE ({subjects}) AND """ + _VISIBLE_MATCH.replace("m.", "seed.") + """
          AND (tag.kind<>'fact' OR """ + _FACT_TOPIC_READABLE.format(message="seed", tag="tag") + """)
    ) {admission}
"""

_DISCUSSION_ADMISSION = """,
    roots AS MATERIALIZED (
        SELECT DISTINCT root.message_id,root.seed_id
        FROM ancestors root JOIN candidates c ON c.message_id=root.message_id
        WHERE root.parent_id IS NULL AND NOT c.addressed
    ),
    participating AS MATERIALIZED (
        SELECT root.seed_id FROM (SELECT DISTINCT seed_id FROM roots) root
        WHERE """ + _OWN_PARTICIPATION + """
    ),
    tags AS (
        SELECT c.message_id,c.kind,c.ref,c.workspace_id,c.topic_id FROM candidates c
        WHERE c.addressed OR c.message_id IN (
            SELECT root.message_id FROM roots root WHERE root.seed_id IN (SELECT seed_id FROM participating)
        )
    )
"""
def _unread_tags(*, topics, subjects, arrival="", admission=_DISCUSSION_ADMISSION):
    return _UNREAD_TAGS.format(topics=topics, subjects=subjects, arrival=arrival, admission=admission)


_UNREAD_SUBJECTS = "tag.workspace_id=:workspace AND tag.kind=:kind AND tag.ref IN (SELECT value FROM json_each(:refs))"
# The subject index locates where each fact discussion lives now. Unread
# deliveries are keyed by the current topic, even after a move.
_FACT_DISCUSSION_TOPICS = (
    "SELECT DISTINCT m.topic_id FROM (" + _FACT_REFS + ") hit"
    " CROSS JOIN message_data_subjects s INDEXED BY message_data_subject_ref"
    " CROSS JOIN messages m ON m.id=s.message_id"
    " WHERE s.workspace_id=:workspace AND s.kind='fact' AND s.ref=hit.ref" + _FACT_TOPIC_ACCESS
)
_UNREAD_TOPICS = {"file": "SELECT :topic", "fact": _FACT_DISCUSSION_TOPICS}
_UNREAD_BY_REF = {
    kind: _unread_tags(topics=topics, subjects=_UNREAD_SUBJECTS)
    + " SELECT ref,count(DISTINCT message_id) FROM tags GROUP BY ref"
    for kind, topics in _UNREAD_TOPICS.items()
}
_UNREAD_MESSAGES = {
    kind: _unread_tags(
        topics=topics, subjects="tag.workspace_id=:workspace AND tag.kind=:kind AND tag.ref=:ref",
    ) + " SELECT DISTINCT message_id FROM tags"
    for kind, topics in _UNREAD_TOPICS.items()
}

_PAGE_ADMITTED = """
    p.state='current' AND EXISTS (
        SELECT 1 FROM workspaces w WHERE w.id=p.workspace_id AND
            (w.owner_id=:actor OR EXISTS (SELECT 1 FROM workspace_members member
             WHERE member.workspace_id=w.id AND member.actor_id=:actor)))
"""
_WIKI_ADMITTED = _WORKSPACE_ACCESS.replace("s.workspace_id", "k.workspace_id")
# A page can include facts from another topic, and a Wiki can include pages
# from another outcome. Check active pending groups in the page outcomes
# without enumerating their topics or scanning each page's fact history.
_PENDING_TOPICS = """
    WITH workspace_scope(id) AS MATERIALIZED ({workspaces})
    SELECT t.id FROM delivery_groups g INDEXED BY eligible_groups
    CROSS JOIN topics t ON t.id=g.topic_id
    WHERE EXISTS (SELECT 1 FROM workspace_scope)
      AND g.pending_count>0 AND """ + LISTENING.replace("?", ":actor") + """
      AND t.workspace_id IN (SELECT id FROM workspace_scope)
    UNION
    SELECT t.id FROM delivery_groups g INDEXED BY sqlite_autoindex_delivery_groups_1
    CROSS JOIN deliveries d INDEXED BY pending_group_deliveries ON d.group_id=g.id AND d.state='pending'
    CROSS JOIN topics t ON t.id=d.topic_id
    WHERE EXISTS (SELECT 1 FROM workspace_scope) AND g.pending_count>0 AND
""" + ADDRESSED.replace("?", ":actor") + """
      AND t.workspace_id IN (SELECT id FROM workspace_scope)
"""
_WIKI_WORKSPACES = """
    SELECT DISTINCT p.workspace_id FROM knowledge_wikis k INDEXED BY knowledge_wiki_topic
    CROSS JOIN knowledge_wiki_pages member ON member.wiki_id=k.id
    CROSS JOIN knowledge_pages p ON p.id=member.page_id
    WHERE k.topic_id=:topic AND k.state='current' AND
""" + _WIKI_ADMITTED + " AND " + _PAGE_ADMITTED
_WIKI_TOPICS = _PENDING_TOPICS.format(workspaces=_WIKI_WORKSPACES)
_FACT_TAGS = """
    FROM tags s CROSS JOIN knowledge_facts f ON f.id=s.ref
        AND f.workspace_id=s.workspace_id AND f.state='current'
    CROSS JOIN knowledge_pages p ON p.id=f.about AND p.workspace_id=f.workspace_id
"""
_WIKI_TAGS = (
    _FACT_TAGS + """
    CROSS JOIN knowledge_wiki_pages member INDEXED BY knowledge_wiki_pages_page ON member.page_id=p.id
    CROSS JOIN knowledge_wikis k ON k.id=member.wiki_id AND k.state='current'
    WHERE s.kind='fact' AND k.topic_id=:topic AND """ + _PAGE_ADMITTED + " AND " + _WIKI_ADMITTED
)
_MARK_REFS = " IN (SELECT value FROM json_each(:refs))"
_WIKI_UNREAD = _unread_tags(
    topics=_PENDING_TOPICS.format(workspaces=_WIKI_WORKSPACES + " AND k.id" + _MARK_REFS),
    subjects="tag.kind='fact'",
) + (
    " SELECT k.id,count(DISTINCT s.message_id)" + _WIKI_TAGS + " AND k.id" + _MARK_REFS + " GROUP BY k.id"
)
_CONTENTS_UNREAD = _unread_tags(
    topics=_PENDING_TOPICS.format(workspaces=(
        "SELECT p.workspace_id FROM knowledge_wiki_pages member"
        " CROSS JOIN knowledge_pages p ON p.id=member.page_id"
        " WHERE member.wiki_id=:wiki AND p.id" + _MARK_REFS + " AND " + _PAGE_ADMITTED
    )),
    subjects="tag.kind='fact'",
) + (
    " SELECT p.id,count(DISTINCT s.message_id)" + _FACT_TAGS
    + " CROSS JOIN knowledge_wiki_pages member ON member.wiki_id=:wiki AND member.page_id=p.id"
    + " WHERE p.id" + _MARK_REFS + " AND " + _PAGE_ADMITTED + " GROUP BY p.id"
)
_SECTIONS_UNREAD = _unread_tags(
    topics=_PENDING_TOPICS.format(workspaces="SELECT :workspace"), subjects="tag.kind='fact'",
) + (
    " SELECT coalesce(f.section,'About'),count(DISTINCT s.message_id)" + _FACT_TAGS
    + " WHERE p.id=:page AND coalesce(f.section,'About')" + _MARK_REFS + " GROUP BY coalesce(f.section,'About')"
)
_LINKED_WIKI_FILE = """
    EXISTS (SELECT 1 FROM knowledge_sources source INDEXED BY knowledge_source_ref
        CROSS JOIN knowledge_facts f ON f.id=source.fact_id AND f.state='current' AND f.topic_id=s.topic_id
        CROSS JOIN knowledge_pages p ON p.id=f.about AND p.workspace_id=f.workspace_id
        CROSS JOIN knowledge_wiki_pages member INDEXED BY knowledge_wiki_pages_page ON member.page_id=p.id
        CROSS JOIN knowledge_wikis k ON k.id=member.wiki_id AND k.state='current'
        WHERE source.kind='file' AND source.ref=s.ref AND k.topic_id=:topic
          AND """ + _PAGE_ADMITTED + " AND " + _WIKI_ADMITTED + ")"
_KNOWLEDGE_UNREAD = _unread_tags(
    topics="SELECT :topic UNION SELECT id FROM (" + _WIKI_TOPICS + ")", subjects="tag.kind IN ('fact','file')",
) + (
    " SELECT count(*) FROM (SELECT s.message_id" + _WIKI_TAGS
    + " UNION SELECT s.message_id FROM (SELECT tags.*,0 AS public_file FROM tags) s"
    " WHERE s.kind='file' AND (s.topic_id=:topic OR " + _LINKED_WIKI_FILE + ")"
    " AND (" + _FILE_LABEL + ") IS NOT NULL)"
)


_WIKI_DESTINATION = """
SELECT f.id AS fact_id,p.id AS page_id,coalesce(f.section,'About') AS section,
       k.id AS wiki_id,k.topic_id,k.name,k.mode AS purpose
FROM {facts}
CROSS JOIN knowledge_pages p ON p.id=f.about AND p.state='current' AND p.workspace_id=f.workspace_id
CROSS JOIN knowledge_wiki_pages member INDEXED BY knowledge_wiki_pages_page ON member.page_id=p.id
CROSS JOIN knowledge_wikis k ON k.id=member.wiki_id AND k.state='current'
CROSS JOIN workspaces w ON w.id=k.workspace_id
WHERE {subject} AND f.workspace_id=:workspace AND f.topic_id=:topic AND f.state IN ('current',:placement_state)
  AND (w.owner_id=:actor OR EXISTS (SELECT 1 FROM workspace_members member
                                    WHERE member.workspace_id=w.id AND member.actor_id=:actor))
ORDER BY (k.topic_id=:topic) DESC,k.id,f.id LIMIT 1
"""


# Every candidate starts at the reader's pending group indexes. Only direct
# replies to the reader's questions can contribute to For you.
_ANSWER_WORKSPACE = (
    " AND (:workspaces IS NULL OR t.workspace_id IN (SELECT value FROM json_each(:workspaces)))"
    " AND (:excluded_workspace IS NULL OR t.workspace_id<>:excluded_workspace)"
)
_ANSWER_TOPICS = """
    SELECT t.id FROM delivery_groups g INDEXED BY eligible_groups
    CROSS JOIN topics t ON t.id=g.topic_id AND NOT t.archived
    WHERE """ + LISTENING.replace("?", ":actor") + " AND g.pending_count>0" + _ANSWER_WORKSPACE + """
    UNION
    SELECT t.id FROM delivery_groups g INDEXED BY sqlite_autoindex_delivery_groups_1
    CROSS JOIN deliveries d INDEXED BY pending_group_deliveries ON d.group_id=g.id AND d.state='pending'
    CROSS JOIN topics t ON t.id=d.topic_id AND NOT t.archived
    WHERE """ + ADDRESSED.replace("?", ":actor") + " AND g.pending_count>0" + _ANSWER_WORKSPACE
_ANSWER_QUESTION = (
    "q.author_id=:actor AND q.topic_id=m.topic_id AND " + _DISCUSSION_VISIBLE.replace("m.", "q.")
    + " AND (q.intent='ask' OR q.intent IS NULL)"
)
# The authorship check already establishes participation. Avoid walking down
# other messages in the stack to rediscover the reader's relationship to it.
def _answer_tags(topics):
    return _unread_tags(
        topics=topics, subjects="a.seed_id<>a.message_id AND tag.kind IN ('fact','file')",
        arrival="AND EXISTS (SELECT 1 FROM messages q WHERE q.id=m.reply_to AND " + _ANSWER_QUESTION + ")",
        admission=", tags AS (SELECT message_id,kind,ref,workspace_id,topic_id FROM candidates)",
    )


_ANSWER_ROWS = """,
    subjects AS MATERIALIZED (
        SELECT DISTINCT tags.*,0 AS public_file FROM tags
    ),
    answer_places AS MATERIALIZED (
        SELECT s.message_id,s.kind,s.ref,s.topic_id,p.name AS label
    """ + _FACT_TAGS.replace("FROM tags s", "FROM subjects s") + """
        WHERE s.kind='fact' AND """ + _PAGE_ADMITTED + """
          AND EXISTS (
              SELECT 1 FROM knowledge_wiki_pages member INDEXED BY knowledge_wiki_pages_page
              CROSS JOIN knowledge_wikis k ON k.id=member.wiki_id AND k.state='current'
              WHERE member.page_id=p.id AND """ + _WIKI_ADMITTED + """
                AND (:topic IS NULL OR k.topic_id=:topic))
        UNION ALL
        SELECT s.message_id,s.kind,s.ref,s.topic_id,(""" + _FILE_LABEL + """)
        FROM subjects s WHERE s.kind='file' AND (:topic IS NULL OR s.topic_id=:topic OR """ + _LINKED_WIKI_FILE + """)
    ),
    ranked_answers AS (
        SELECT place.*,t.workspace_id,t.title AS topic_title,m.seq,m.author_id,m.reply_to AS question_id,
            row_number() OVER (
                PARTITION BY m.reply_to ORDER BY m.seq DESC,place.kind DESC,place.ref
            ) AS position
        FROM answer_places place
        CROSS JOIN messages m ON m.id=place.message_id
        CROSS JOIN messages q ON q.id=m.reply_to
        CROSS JOIN topics t ON t.id=place.topic_id AND NOT t.archived
        CROSS JOIN workspaces w ON w.id=t.workspace_id
        WHERE place.label IS NOT NULL
          AND t.workspace_id NOT IN (SELECT value FROM json_each(:quiet))
          AND (q.intent='ask' OR discussion_question(""" + message_edit.words("q", plain=True) + """))
          AND (w.owner_id=:actor OR t.creator_id=:actor OR EXISTS (
                    SELECT 1 FROM workspace_members member WHERE member.workspace_id=w.id AND member.actor_id=:actor)
               OR EXISTS (SELECT 1 FROM topic_participants member
                          WHERE member.topic_id=t.id AND member.actor_id=:actor AND member.active=1))
    ),
    answers AS (
        SELECT ranked.*, """ + message_edit.revision("m") + """ AS revision
        FROM ranked_answers ranked CROSS JOIN messages m ON m.id=ranked.message_id
        WHERE ranked.position=1 AND NOT EXISTS (
            SELECT 1 FROM json_each(:dismissed) dismissed
            WHERE dismissed.key=ranked.message_id AND dismissed.value=""" + message_edit.revision("m") + """)
    )
"""
_ANSWER_COUNT = " SELECT count(*) FROM answers"
_ANSWER_PAGE = (
    ", selected AS MATERIALIZED (SELECT * FROM answers WHERE (:before IS NULL OR seq<:before)"
    " ORDER BY seq DESC LIMIT :limit), page AS (SELECT a.*, "
    + message_edit.words("q", chars=320, plain=True) + " AS question,"
    " discussion_answer_words(" + message_edit.words("m", plain=True)
    + ",o.outcome,m.id,m.attachments<>'[]') AS excerpt"
    " FROM selected a CROSS JOIN messages q ON q.id=a.question_id CROSS JOIN messages m ON m.id=a.message_id"
    " LEFT JOIN operations o ON o.actor_id=m.author_id AND o.id=m.operation_id)"
    " SELECT total.answer_count,page.* FROM (SELECT count(*) AS answer_count FROM answers) total"
    " LEFT JOIN page ON 1 ORDER BY page.seq DESC"
)
# An explicit topic scopes answers to its own discussions and linked Wiki sources,
# even when those discussions live outside the selected outcomes.
_SCOPED_ANSWER_TOPICS = "SELECT :topic UNION SELECT id FROM (" + _WIKI_TOPICS + ")"
_ANSWER_QUERIES = {scoped: _answer_tags(topics) + _ANSWER_ROWS
                   for scoped, topics in ((False, _ANSWER_TOPICS), (True, _SCOPED_ANSWER_TOPICS))}

def _answer_words(body, receipt, message_id, has_attachments):
    basis = reply_passages.receipt_basis(receipt, message_id)
    if basis is not None:
        body = body.removeprefix(reply_passages.prefix(basis))
    return body.strip()[:480] or ("Attachment" if has_attachments else "")


def register_answer_words(db):
    db.create_function("discussion_question", 1, lambda body: reply_intent(body) == "ask", deterministic=True)
    db.create_function("discussion_answer_words", 4, _answer_words, deterministic=True)


def answer_dismissals(args):
    dismissed = args.get("dismissed_answers", {})
    if not isinstance(dismissed, dict) or any(type(rev) is not int or rev < 1 for rev in dismissed.values()):
        raise Refusal("INVALID_ARGUMENT", "Dismissed answers need their message revisions")
    for message in dismissed:
        _identifier(message, "dismissed answer")
    return dismissed


def discussion_answers(db, actor, *, workspaces_json=None, excluded_workspace=None, topic=None,
                       dismissed=None, before=None, window=False, quiet=()):
    params = dict(actor=actor, quiet=json.dumps(sorted(quiet)), held_after=_held_after(),
                  workspaces=workspaces_json, excluded_workspace=excluded_workspace,
                  topic=topic, dismissed=json.dumps(dismissed or {}), before=before, limit=21)
    # No delivery can lead to a discussion answer without a tagged source.
    if not db.execute("SELECT 1 FROM delivery_groups INDEXED BY eligible_groups"
                      " WHERE recipient_id=? AND active=1 AND pending_count>0"
                      " AND EXISTS (SELECT 1 FROM message_data_subjects) LIMIT 1", (actor,)).fetchone():
        return {"answer_count": 0, "answers": [], "next_answer_cursor": None} if window else {"answer_count": 0}
    query = _ANSWER_QUERIES[topic is not None]
    if not window:
        return {"answer_count": db.execute(query + _ANSWER_COUNT, params).fetchone()[0]}
    rows = db.execute(query + _ANSWER_PAGE, params).fetchall()
    rows_with_answers = rows if rows[0]["message_id"] is not None else []
    outside_authors = outside_records(db, (row["author_id"] for row in rows_with_answers))

    def shape(row):
        item = {key: row[key] for key in ("message_id", "revision", "seq", "author_id", "topic_id",
                                          "workspace_id", "question_id", "kind", "ref", "label", "topic_title")}
        item["topic_title"] = reader_title(db, actor, row["workspace_id"], row["topic_id"], row["topic_title"])
        item["question"] = row["question"]
        item["excerpt"] = message_edit.mark(row["message_id"], row["revision"], row["excerpt"])
        outside = outside_authors.get(row["author_id"])
        if outside is not None:
            item.update(outside=True, outside_owner=outside["owner_label"])
        return item
    page = _bounded_page({}, rows_with_answers, params["limit"] - 1, shape, "seq",
                         byte_limit=LIMITS["summary_utf8_bytes"] // 3)
    result = {"answer_count": rows[0]["answer_count"], "answers": page["items"], "next_answer_cursor": page["next_cursor"]}
    return result


def _held_after():
    reading = message_edit.reading.get()
    return reading.now - LIMITS["edit_hold_ms"] if reading is not None and reading.agent else None


def fact_thread_counts(db, actor, workspace, facts):
    """Count discussions for the already readable facts on one returned page."""
    if not facts:
        return {}
    return dict(db.execute(_FACT_THREAD_COUNTS, dict(actor=actor, workspace=workspace, kind="fact",
                                                     refs=json.dumps(facts), held_after=_held_after())))


def discussion_counts(db, actor, topic, workspace, kind, refs):
    """Message and unread totals for subjects already admitted by the caller."""
    if not refs:
        return {}, {}
    params = dict(actor=actor, topic=topic, workspace=workspace, kind=kind,
                  refs=json.dumps(refs), held_after=_held_after())
    subjects = _FACT_REFS if kind == "fact" else _FILE_REFS
    scope = _FACT_TOPIC_ACCESS if kind == "fact" else _SUBJECT_TOPIC
    messages = dict(db.execute(_BATCH_MESSAGE_COUNTS.format(subjects=subjects, scope=scope), params))
    unread = dict(db.execute(_UNREAD_BY_REF[kind], params)) if messages else {}
    return messages, unread


def knowledge_unread(db, actor, topic):
    params = dict(actor=actor, topic=topic["id"], workspace=topic["workspace_id"], held_after=_held_after())
    # Avoid preparing the recursive count on topic open unless an eligible
    # group and somewhere to display a discussion both exist.
    possible = db.execute(
        "SELECT EXISTS (SELECT 1 FROM delivery_groups INDEXED BY eligible_groups"
        " WHERE recipient_id=:actor AND active=1 AND pending_count>0)"
        " AND (EXISTS (SELECT 1 FROM knowledge_wikis INDEXED BY knowledge_wiki_topic"
        " WHERE topic_id=:topic AND state='current') OR EXISTS (SELECT 1 FROM message_data_subjects s"
        " INDEXED BY message_data_subject_ref WHERE s.workspace_id=:workspace AND s.kind='file'))", params,
    ).fetchone()[0]
    return db.execute(_KNOWLEDGE_UNREAD, params).fetchone()[0] if possible else 0


def wiki_unread(db, actor, topic, refs):
    if not refs:
        return {}
    return dict(db.execute(_WIKI_UNREAD, dict(actor=actor, topic=topic, refs=json.dumps(refs), held_after=_held_after())))


def contents_unread(db, actor, wiki, refs):
    if not refs:
        return {}
    return dict(db.execute(_CONTENTS_UNREAD, dict(actor=actor, wiki=wiki, refs=json.dumps(refs), held_after=_held_after())))


def sections_unread(db, actor, page, refs):
    if not refs:
        return {}
    return dict(db.execute(_SECTIONS_UNREAD, dict(actor=actor, workspace=page["workspace_id"], page=page["id"],
                                                refs=json.dumps(refs), held_after=_held_after())))


class DataSubjectMessages:
    def _view_knowledge_subject_counts(self, db, actor, args):
        topic = self._topic(db, actor, args.get("topic_id"))
        if args.get("kind") != "file":
            raise Refusal("INVALID_ARGUMENT", "Batch counts are for file subjects")
        refs = args.get("refs")
        limit = LIMITS["knowledge_subject_refs"]
        if not isinstance(refs, list) or len(refs) > limit:
            raise Refusal("INVALID_ARGUMENT", f"File counts take an array of up to {limit} refs")
        refs = list(dict.fromkeys(_identifier(ref, "file ref") for ref in refs))
        params = dict(actor=actor, topic=topic["id"], workspace=topic["workspace_id"], kind="file",
                      refs=json.dumps(refs), held_after=_held_after())
        readable = [row[0] for row in db.execute(_READABLE_FILES, params)] if refs else []
        counts = dict.fromkeys(readable, 0)
        if readable:
            params["refs"] = json.dumps(readable)
            counts.update(db.execute(_FILE_THREAD_COUNTS, params))
        messages, unread = discussion_counts(db, actor, topic["id"], topic["workspace_id"], "file", readable)
        return {"instance_id": self.instance_id, "topic_id": topic["id"], "kind": "file", "counts": counts,
                "message_counts": {ref: messages.get(ref, 0) for ref in readable}, "unread_counts": unread}

    def _view_knowledge_subject_destination(self, db, actor, args):
        topic = self._topic(db, actor, args.get("topic_id"))
        kind = args.get("kind")
        if kind not in DATA_DRAFT_KINDS:
            raise Refusal("INVALID_ARGUMENT", "A Wiki discussion names a fact or file")
        ref = check_subject(db, actor, topic, kind, args.get("ref"))
        if kind == "fact":
            query = _WIKI_DESTINATION.format(facts="knowledge_facts f", subject="f.id=:ref")
        else:
            query = _WIKI_DESTINATION.format(
                facts="knowledge_sources src INDEXED BY knowledge_source_ref"
                      " CROSS JOIN knowledge_facts f ON f.id=src.fact_id",
                subject="src.kind='file' AND src.ref=:ref")
        params = dict(actor=actor, ref=ref, topic=topic["id"], workspace=topic["workspace_id"],
                      placement_state="wrong" if kind == "fact" else "current")
        row = db.execute(query, params).fetchone()
        destination = None
        if row is not None:
            destination = {key: row[key] for key in ("topic_id", "page_id", "section", "fact_id")}
            destination["wiki"] = {"id": row["wiki_id"], "name": row["name"], "purpose": row["purpose"]}
        subject = db.execute(_ONE_SUBJECT, dict(actor=actor, topic=topic["id"], workspace=topic["workspace_id"],
                                               kind=kind, ref=ref, public_file=False)).fetchone()
        return {"instance_id": self.instance_id, "destination": destination, "label": subject["title"]}

    def _view_knowledge_subject_messages(self, db, actor, args):
        topic = self._topic(db, actor, args.get("topic_id"))
        kind = args.get("kind")
        ref = check_subject(db, actor, topic, kind, args.get("ref"))
        limit = _page_size(args)
        before = args.get("cursor")
        params = dict(actor=actor, topic=topic["id"], workspace=topic["workspace_id"], kind=kind, ref=ref,
                      held_after=_held_after(), limit=limit + 1)
        answer = {"instance_id": self.instance_id, "topic_id": topic["id"], "kind": kind, "ref": ref}
        scope = _FACT_TOPIC_ACCESS if kind == "fact" else _SUBJECT_TOPIC
        discussion = kind in DATA_DRAFT_KINDS
        params["refs"] = json.dumps([ref])
        unread = {row[0] for row in db.execute(_UNREAD_MESSAGES[kind], params)} if discussion else set()
        if before is None:
            answer["thread_count"] = db.execute(_COUNT_THREADS.format(scope=scope), params).fetchone()[0]
            if discussion:
                answer["message_count"] = db.execute(
                    _SUBJECT_MEMBERS.format(scope=scope) + " SELECT count(*) FROM members member"
                    " CROSS JOIN messages m ON m.id=member.id WHERE " + _DISCUSSION_VISIBLE, params).fetchone()[0]
                answer["unread_count"] = len(unread)
        if isinstance(before, str):
            # A previously opened page can still finish its ID-ordered walk.
            params["before_id"] = before
            order = " AND m.id<:before_id ORDER BY m.id DESC"
            cursor_key = "message_id"
        else:
            order = " ORDER BY m.seq DESC,m.id DESC"
            cursor_key = lambda item: [item["seq"], item["message_id"]]
            if before is not None:
                params["before_seq"], params["before_id"] = before
                order = " AND (m.seq,m.id)<(:before_seq,:before_id)" + order
        visibility = _DISCUSSION_VISIBLE if discussion else _VISIBLE_MATCH
        rows = db.execute(_MESSAGE_PAGE.format(scope=scope, visibility=visibility) + order + " LIMIT :limit",
                          params).fetchall()

        def project(row):
            item = dict(row)
            item["excerpt"] = message_edit.mark(row["message_id"], row["revision"], row["excerpt"])
            if discussion:
                item["unread"] = row["message_id"] in unread
            return item

        return _bounded_page(answer, rows, limit, project, cursor_key)
