from __future__ import annotations

"""Storage, history and the transactional search projection for Knowledge."""

import json
import sqlite3
import time
import uuid

from .contract import LIMITS, READABLE, Refusal, _bounded_page, _identifier, _json, _page_size, _prefix, _revision
from .delivery import _now_ms
from .file_tags import FILE_AVAILABLE, visible_file_carrier
from .message_edit import withheld
from .search_index import INSERT as SEARCH_INSERT
from .search_query import MAX_QUERY_CHARACTERS, match_expression
from .stacks import StackRoots
from .whispers import VISIBLE
from .wiki_recording import require_page_recording
from .workspace_links import canonical_url, unsafe_text

RESEARCH_AGENT_KEY = "research_agent.v1:"
RESEARCH_UNAVAILABLE = "The research agent is unavailable in this outcome"

PROJECT_FACT = SEARCH_INSERT + """
    SELECT 'knowledge',NEW.id,'knowledge','topic',NEW.topic_id,'knowledge','',NEW.subject || char(10) || NEW.words
    WHERE NEW.state='current';
"""

KNOWLEDGE_SEARCH_UP = [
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

KNOWLEDGE_SEARCH_DOWN = [
    "DROP TRIGGER search_knowledge_delete",
    "DROP TRIGGER search_knowledge_edit",
    "DROP TRIGGER search_knowledge_add",
]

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
    *KNOWLEDGE_SEARCH_UP,
]

KNOWLEDGE_DOWN = [
    *KNOWLEDGE_SEARCH_DOWN,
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
                     "confirmed", "marked_wrong", "placed", "proposed", "suggested",
                     "recorded", "record_undone", "restored", "set_aside", "kept",
                     "task_checked", "task_unchecked")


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


FACT_KINDS = ("fact", "decision", "unknown", "artifact", "task")
FACT_FIELDS = {"subject", "words", "sources"}
FACT_OPTIONS = {"kind", "dossier_id", "unchecked"}
SOURCE_KINDS = ("message", "page", "file", "path", "url")
TEXT_LIMIT = 500
SOURCE_LIMIT = 32
SOURCE_REF_BYTES = 4096


KNOWLEDGE_CONTEXT_BYTES = 3 * 1024
_KNOWLEDGE_LIST_STATES = ("current", "wrong")
_FACT_READ_FIELDS = ("id", "workspace_id", "topic_id", "kind", "subject", "words", "state",
                     "superseded_by", "pinned", "author_id", "created_ms", "revision",
                     "unchecked", "confirmed_by", "confirmed_ms", "wrong_by", "wrong_ms")
_KNOWLEDGE_WORKSPACE_READABLE = ("(w.owner_id=? OR EXISTS (SELECT 1 FROM workspace_members member "
                                  "WHERE member.workspace_id=w.id AND member.actor_id=?))")

RECALL_LIMIT = 30
RECALL_SECONDS = .075
RECALL_INDEX_PROBE = 1536
RECALL_READABLE = _KNOWLEDGE_WORKSPACE_READABLE.replace("?", ":actor")

LINKED_FACTS = """
    FROM knowledge_links link INDEXED BY knowledge_link_target
    CROSS JOIN knowledge_facts f ON f.id=link.fact_id
    CROSS JOIN workspaces w ON w.id=f.workspace_id
    WHERE link.target_kind='workspace' AND link.target_id=:workspace AND link.rel='linked_into'
      AND f.state='current' AND f.workspace_id<>:workspace AND
""" + RECALL_READABLE

LINKED_CHANGE_READABLE = """
    CASE WHEN c.resource_kind='linked_knowledge' THEN (
        SELECT count(*) FROM json_each(c.resource_id) endpoint
        JOIN workspaces w ON w.id=endpoint.value WHERE
""" + RECALL_READABLE + ")=2 ELSE 1 END"

LINKED_CHANGES = """
    WITH destinations(id) AS (
        SELECT target_id FROM knowledge_links
        WHERE fact_id=:fact AND rel='linked_into' AND target_kind='workspace'
        UNION SELECT :unlinked WHERE :unlinked IS NOT NULL
    ),
    readers(id) AS (
        SELECT owner_id FROM workspaces WHERE id=:source
        UNION SELECT actor_id FROM workspace_members WHERE workspace_id=:source
    )
    INSERT INTO changes(scope_kind,scope_id,resource_kind,resource_id,version)
    SELECT 'actor',reader.id,'linked_knowledge',json_array(:source,w.id),1
    FROM destinations
    JOIN workspaces w ON w.id=destinations.id
    CROSS JOIN readers reader
    WHERE
""" + RECALL_READABLE.replace(":actor", "reader.id")
RECALL_MATCHES = """
    SELECT f.id,f.revision,f.topic_id FROM search_fts
    CROSS JOIN search_documents d ON d.id=search_fts.rowid
    CROSS JOIN knowledge_facts f ON f.id=d.source_id AND f.topic_id=d.scope_id
    CROSS JOIN workspaces w ON w.id=f.workspace_id
    WHERE search_fts MATCH :expression AND d.source='knowledge' AND d.kind='knowledge'
      AND f.state='current' AND (:workspace IS NULL OR f.workspace_id=:workspace)
      AND search_fts.rowid BETWEEN :first AND :last
      AND """ + RECALL_READABLE + " ORDER BY search_fts.rowid DESC LIMIT :limit"

RECALL_RESULTS = """
    SELECT f.id,f.revision,f.topic_id,f.workspace_id,f.kind,f.subject,f.words
    FROM json_each(:matches) match
    CROSS JOIN knowledge_facts f ON f.id=json_extract(match.value,'$[0]')
      AND f.revision=json_extract(match.value,'$[1]') AND f.state='current'
    CROSS JOIN workspaces w ON w.id=f.workspace_id
    WHERE """ + RECALL_READABLE + " ORDER BY match.key"


def _fact_read_columns(alias=None):
    return ",".join(f"{alias}.{key}" if alias else key for key in _FACT_READ_FIELDS)


def _knowledge_cursor(value):
    if value is None:
        return None
    if isinstance(value, str) and len(value) <= 230:
        state, sep, tail = value.partition(":")
        time, sep2, fact_id = tail.partition(":")
        if state in _KNOWLEDGE_LIST_STATES and sep and sep2 and time.isascii() and time.isdigit() and len(time) <= 19:
            timestamp = int(time)
            if timestamp < 2**63:
                return state, timestamp, _identifier(fact_id, "fact_id")
    raise Refusal("INVALID_ARGUMENT", "Invalid Knowledge cursor")


def _knowledge_page_roots(db, topic_id, after, limit):
    # Pinned and unpinned rows each have an indexed newest-first run. Merge
    # only their bounded prefixes so pinning does not move a row in the list.
    select = ("SELECT " + _fact_read_columns() +
              " FROM knowledge_facts WHERE topic_id=? AND state=? AND pinned=?")
    order = " ORDER BY created_ms DESC,id LIMIT ?"
    roots = []
    states = _KNOWLEDGE_LIST_STATES if after is None or after[0] == "current" else ("wrong",)
    for state in states:
        room = limit - len(roots)
        if not room:
            break
        candidates = []
        for pinned in (0, 1):
            params = (topic_id, state, pinned)
            if after is None or state != after[0]:
                candidates.extend(db.execute(select + order, (*params, room)))
                continue
            _, timestamp, fact_id = after
            same_time = db.execute(select + " AND created_ms=? AND id>?" + order,
                                   (*params, timestamp, fact_id, room)).fetchall()
            candidates.extend(same_time)
            if len(same_time) < room:
                candidates.extend(db.execute(select + " AND created_ms<?" + order,
                                             (*params, timestamp, room - len(same_time))))
        roots.extend(sorted(candidates, key=lambda row: (-row["created_ms"], row["id"]))[:room])
    return roots


def _linked_knowledge_page(db, scope, after, limit):
    if after is not None and after[0] != "current":
        return []
    tail, params = "", dict(scope, limit=limit)
    if after is not None:
        _, timestamp, fact_id = after
        tail = " AND (f.created_ms<:time OR (f.created_ms=:time AND f.id>:fact))"
        params.update(time=timestamp, fact=fact_id)
    return db.execute("SELECT " + _fact_read_columns("f") + LINKED_FACTS + tail
                      + " ORDER BY f.created_ms DESC,f.id LIMIT :limit", params).fetchall()


def _knowledge_position(item):
    return f"{item['state']}:{item['created_ms']}:{item['fact_id']}"


OUTCOME_FACTS = f"""
FROM knowledge_facts f INDEXED BY knowledge_workspace_recent
CROSS JOIN topics t ON t.id=f.topic_id AND t.workspace_id=f.workspace_id
CROSS JOIN workspaces w ON w.id=t.workspace_id
WHERE f.workspace_id=:workspace AND f.state=:state AND {READABLE}
"""
IN_READABLE_WIKI = f"""
SELECT 1 FROM knowledge_wiki_pages member INDEXED BY knowledge_wiki_pages_page
CROSS JOIN knowledge_pages page ON page.id=member.page_id AND page.state='current'
CROSS JOIN knowledge_wikis wiki ON wiki.id=member.wiki_id AND wiki.state='current'
CROSS JOIN workspaces w ON w.id=wiki.workspace_id
WHERE member.page_id=f.about AND {RECALL_READABLE}
"""


def _outcome_fact_page(db, scope, after, limit):
    select = "SELECT " + _fact_read_columns("f") + OUTCOME_FACTS
    order = " ORDER BY f.created_ms DESC,f.id LIMIT :limit"
    candidates = []
    for state in _KNOWLEDGE_LIST_STATES:
        params = dict(scope, state=state, limit=limit)
        if after is None:
            candidates.extend(db.execute(select + order, params))
            continue
        _, timestamp, fact_id = after
        params.update(time=timestamp, fact=fact_id)
        ties = db.execute(select + " AND f.created_ms=:time AND f.id>:fact" + order, params).fetchall()
        candidates.extend(ties)
        if len(ties) < limit:
            candidates.extend(db.execute(select + " AND f.created_ms<:time" + order,
                                         dict(params, limit=limit - len(ties))))
    return sorted(candidates, key=lambda row: (-row["created_ms"], row["id"]))[:limit]


def _knowledge_groups(answer, rows, counts, limit, project):
    groups, cursor = {}, None
    size = len(_json(dict(answer, groups=[], next_cursor=None)).encode("utf-8"))
    for index, row in enumerate(rows[:limit]):
        item = project(row)
        subject = item["subject"]
        group = groups.get(subject)
        added = len(_json(item).encode("utf-8"))
        if group is None:
            group = {"subject": subject, "current_count": counts.get(subject, 0), "facts": []}
            added += len(_json(group).encode("utf-8")) + bool(groups)
        else:
            added += bool(group["facts"])
        next_cursor = _knowledge_position(item) if index + 1 < len(rows) else None
        cursor_bytes = len(_json(next_cursor).encode("utf-8")) - len("null")
        if size + added + cursor_bytes > LIMITS["summary_utf8_bytes"]:
            if not groups:
                raise Refusal("VIEW_TOO_LARGE", "A Knowledge preview cannot fit in the bounded response")
            break
        groups[subject] = group
        group["facts"].append(item)
        size += added
        cursor = next_cursor
    return dict(answer, groups=list(groups.values()), next_cursor=cursor)


def _knowledge_preview_items(rows, budget):
    items, size = [], 0
    for row in rows:
        added = len(_json(row).encode("utf-8")) + bool(items)
        if size + added > budget:
            break
        items.append(row)
        size += added
    return items, size


def _knowledge_link_preview(fact):
    return {"fact_id": fact["id"], "fact_revision": fact["revision"], "workspace_id": fact["workspace_id"],
            "topic_id": fact["topic_id"], "subject": fact["subject"], "words": fact["words"], "state": fact["state"]}


def _use_message_access(column):
    return (f"({column} IS NULL OR EXISTS (SELECT 1 FROM messages m JOIN topics t ON t.id=m.topic_id "
            "JOIN workspaces w ON w.id=t.workspace_id "
            f"WHERE m.id={column} AND " + READABLE + " AND " + VISIBLE + "))")


KNOWLEDGE_USES = (
    "SELECT u.user_id,u.message_id,u.dossier_id,u.at_ms FROM ("
    "SELECT user_id,message_id,dossier_id,at_ms,rowid FROM knowledge_uses "
    "WHERE fact_id=:fact ORDER BY at_ms DESC,rowid LIMIT :limit) u WHERE "
    + _use_message_access("u.message_id") + " AND " + _use_message_access("u.dossier_id")
    + " ORDER BY u.at_ms DESC,u.rowid"
)


def _knowledge_text(value, field, *, required=False):
    if not isinstance(value, str) or len(value) > TEXT_LIMIT or (required and not value.strip()):
        raise Refusal("INVALID_ARGUMENT", f"{field} must be text within {TEXT_LIMIT} characters"
                      + (" and cannot be blank" if required else ""))
    return value


def _knowledge_names(value):
    if not isinstance(value, list) or len(value) > 8:
        raise Refusal("INVALID_ARGUMENT", "Give a list of up to eight names")
    return list(dict.fromkeys(_knowledge_text(name, "Marked name", required=True) for name in value))


def _knowledge_sources(value):
    if not isinstance(value, list) or len(value) > SOURCE_LIMIT:
        raise Refusal("INVALID_ARGUMENT", f"Give a list of up to {SOURCE_LIMIT} Knowledge sources")
    sources = {}
    for source in value:
        if (not isinstance(source, dict) or not {"kind", "ref"} <= set(source)
                or set(source) - {"kind", "ref", "label"} or source["kind"] not in SOURCE_KINDS):
            raise Refusal("INVALID_ARGUMENT", "Each Knowledge source needs a known kind and a reference")
        kind, ref = source["kind"], source["ref"]
        if kind == "url":
            ref = canonical_url(ref)
        elif kind == "path":
            if not isinstance(ref, str) or len(ref.encode("utf-8")) > SOURCE_REF_BYTES or unsafe_text(ref):
                raise Refusal("INVALID_ARGUMENT", "Give a bounded source path with a line number")
            path, _, line = ref.rpartition(":")
            if not path.strip() or not line.isascii() or not line.isdigit() or not line.lstrip("0"):
                raise Refusal("INVALID_ARGUMENT", "A path source has a positive line number")
        else:
            _identifier(ref, "source reference")
        if (kind, ref) in sources:
            raise Refusal("INVALID_ARGUMENT", "A Knowledge source is given once")
        sources[kind, ref] = _knowledge_text(source.get("label", ""), "Source label")
    return sources


def _knowledge_result(fact_id, revision, changed=True):
    return {"fact_id": fact_id, "fact_revision": revision, "changed": changed}


def _validation_status(fact):
    if fact["state"] == "wrong" or fact["wrong_by"] is not None:
        return "disputed"
    if fact["confirmed_by"] is not None:
        return "validated"
    return "unchecked"


def _validation(fact):
    return dict(validation_status=_validation_status(fact), confirmed_by=fact["confirmed_by"],
                confirmed_ms=fact["confirmed_ms"],
                wrong_by=fact["wrong_by"], wrong_ms=fact["wrong_ms"])


DISPUTED_DOSSIERS = ("""
    WITH citations AS (
        SELECT DISTINCT dossier_id FROM knowledge_uses
        WHERE fact_id=:fact AND dossier_id IS NOT NULL
    ),
    readers AS (
        SELECT owner_id AS actor_id FROM workspaces WHERE id=:workspace
        UNION
        SELECT actor_id FROM workspace_members WHERE workspace_id=:workspace
    )
    INSERT INTO changes(scope_kind,scope_id,resource_kind,resource_id,version)
    SELECT 'actor',reader.actor_id,'knowledge_dispute',json_array(:fact,m.id),:version
    FROM citations JOIN messages m ON m.id=citations.dossier_id
    JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id
    CROSS JOIN readers reader
    WHERE """ + READABLE.replace(":actor", "reader.actor_id") + " AND "
              + VISIBLE.replace(":actor", "reader.actor_id"))


# Actor change keys are consumed later. Keep both ends internally and return
# only the dossier ID after checking current permissions and message visibility.
DISPUTE_KEY = ("CASE WHEN c.resource_kind='knowledge_dispute' "
               "THEN json_extract(c.resource_id,'$[1]') ELSE c.resource_id END")
DISPUTE_KEY_ACCESS = ("""
    CASE WHEN c.resource_kind='knowledge_dispute' THEN
        CASE WHEN json_valid(c.resource_id) THEN EXISTS (
            SELECT 1 FROM knowledge_facts fact
            JOIN workspaces source ON source.id=fact.workspace_id
            JOIN messages m ON m.id=json_extract(c.resource_id,'$[1]')
            JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id
            WHERE fact.id=json_extract(c.resource_id,'$[0]')
                AND (source.owner_id=:actor OR EXISTS (
                    SELECT 1 FROM workspace_members member
                    WHERE member.workspace_id=source.id AND member.actor_id=:actor
                ))
                AND EXISTS (SELECT 1 FROM knowledge_uses use WHERE use.fact_id=fact.id AND use.dossier_id=m.id)
                AND """ + READABLE + " AND " + VISIBLE + """
        ) ELSE 0 END
    ELSE 1 END
""")


class Knowledge:
    def _research_agent(self, db, workspace_id):
        row = db.execute("SELECT value FROM metadata WHERE key=?",
                         (RESEARCH_AGENT_KEY + workspace_id,)).fetchone()
        return row["value"] if row is not None else None

    def _eligible_research_agent(self, db, workspace_id):
        return db.execute(
            "SELECT a.id,substr(a.name,1,128) AS name FROM metadata setting CROSS JOIN actors a ON a.id=setting.value "
            "CROSS JOIN workspaces w ON w.id=:workspace LEFT JOIN hosted_seats seat ON seat.agent_id=a.id "
            "WHERE setting.key=:key AND a.enabled=1 AND a.kind='agent' "
            "AND (seat.id IS NULL OR (seat.state='ready' AND seat.end_state IS NULL)) "
            "AND (w.owner_id=a.id OR EXISTS (SELECT 1 FROM workspace_members m "
            "WHERE m.workspace_id=w.id AND m.actor_id=a.id))",
            {"workspace": workspace_id, "key": RESEARCH_AGENT_KEY + workspace_id},
        ).fetchone()

    def _command_knowledge_research_agent(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        if set(target) != {"workspace_id"} or set(args) != {"agent_id"}:
            raise Refusal("INVALID_ARGUMENT", "Give the outcome and a research agent or null")
        workspace = target["workspace_id"]
        self._workspace(db, actor, workspace, organise=True)
        self._refuse_if_closed(db, actor, workspace)
        agent = args["agent_id"]
        if agent is not None:
            _identifier(agent, "agent_id")
            self._workspace(db, agent, workspace)
            if db.execute("SELECT 1 FROM actors WHERE id=? AND kind='agent' AND enabled=1",
                          (agent,)).fetchone() is None:
                raise Refusal("FORBIDDEN", RESEARCH_UNAVAILABLE)

        previous = self._research_agent(db, workspace)
        key = RESEARCH_AGENT_KEY + workspace
        if agent is None:
            db.execute("DELETE FROM metadata WHERE key=?", (key,))
        else:
            db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                       (key, agent))
        return {"workspace_id": workspace, "previous_agent_id": previous, "agent_id": agent}, []

    def _command_knowledge_research(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        by_question = args.keys() == {"question_id"}
        if set(target) != {"workspace_id"} or not (
                by_question or "query" in args and args.keys() <= {"query", "table"}):
            raise Refusal("INVALID_ARGUMENT", "Give the Research query or question and its outcome")
        query = args.get("query")
        if not by_question and (not isinstance(query, str) or not query.strip()
                                or len(query) > MAX_QUERY_CHARACTERS or "\x00" in query):
            raise Refusal("INVALID_ARGUMENT", f"Use a Research query of up to {MAX_QUERY_CHARACTERS} characters")
        workspace = target["workspace_id"]
        self._workspace(db, actor, workspace)
        self._refuse_if_closed(db, actor, workspace)
        if by_question:
            return self._research_question(db, actor, workspace, envelope)

        wiki = None
        instructions = ("Record sourced facts in this dossier and a findings page in this outcome's Notebook. "
                        "Reply here with the page and any open questions.")
        done_when = "The outcome has sourced facts and a Notebook page with the findings."
        if "table" in args:
            table = args["table"]
            if not isinstance(table, dict) or table.keys() != {"wiki_id", "page_id", "section"}:
                raise Refusal("INVALID_ARGUMENT", "Give the Table's Wiki, page and section")
            wiki = self._wiki(db, actor, table["wiki_id"])
            if wiki["workspace_id"] != workspace:
                raise Refusal("INVALID_ARGUMENT", "Choose a Table in the Research outcome")
            page, section, setting = self._wiki_table_scope(
                db, actor, wiki, {"page_id": table["page_id"], "section": table["section"]},
            )
            if page["workspace_id"] != workspace:
                # The Find out dossier is readable by the whole Wiki outcome.
                raise Refusal("FORBIDDEN", "Table Research needs a page in the Wiki's outcome")
            origin = {"page_id": page["id"], "section": section}
            context = {"wiki_id": wiki["id"], **origin, "columns": setting["columns"],
                       "page_kind": setting["filter"].get("page_kind")}
            placement = ("Use placement={new_page: {name, kind}, section, field, value} for each field of a new option. "
                         "Use a page_id instead when updating an existing option. ")
            if setting.get("rows") == "records":
                context["rows"] = "records"
                placement = ("Use the option's name as args.subject for every field of that option. "
                             "For each value use placement={page_id, section, field, value} with the Table's "
                             "page_id and section from the JSON above. ")
            instructions = (
                "Research options for this Table:\n\n```json\n" + _json(context) + "\n```\n\n"
                "Reply in this dossier with your sourced findings. Use the raw knowledge.propose command "
                "with target.wiki_id from the Table and target.topic_id from this Find out topic. "
                "Give args.subject, words, why, and source={kind: message, ref: your findings message ID}. "
                + placement + "For every proposal set "
                "args.offered_for to " + _json(origin) + ". Reply with the options and any open questions."
            )
            done_when = "The Table has sourced options to review."

        if wiki is not None and wiki["mode"] == "learns":
            researcher = self._wiki_researcher(db, wiki)
            if researcher is None or researcher["id"] == actor:
                raise Refusal("FORBIDDEN", RESEARCH_UNAVAILABLE)
            recipient = researcher["id"]
        else:
            recipient = self._default_research_recipient(db, actor, workspace)
        return self._open_research_dossier(db, actor, envelope["operation_id"], workspace, recipient,
                                           query, instructions, done_when)

    def _default_research_recipient(self, db, actor, workspace):
        researcher = self._research_agent(db, workspace)
        if researcher is None or actor == researcher:
            raise Refusal("FORBIDDEN", RESEARCH_UNAVAILABLE)
        # Topic participation cannot grant the access needed for Knowledge writes.
        self._workspace(db, researcher, workspace)
        available = db.execute(
            "SELECT 1 FROM actors a LEFT JOIN hosted_seats s ON s.agent_id=a.id "
            "WHERE a.id=? AND a.enabled=1 AND a.kind='agent' "
            "AND (s.id IS NULL OR (s.state='ready' AND s.end_state IS NULL))",
            (researcher,)).fetchone()
        if available is None:
            raise Refusal("FORBIDDEN", RESEARCH_UNAVAILABLE)
        return researcher

    def _open_research_dossier(self, db, actor, operation, workspace, researcher, query, instructions, done_when):
        topic_id = "t-" + uuid.uuid4().hex
        question = " ".join(query.split())
        title = "Find out: " + question
        # The first paragraph supplies the dossier preview. Keep a pasted
        # quote or fence marker from turning the query into a Markdown block.
        heading = f"“{question}”" if question.startswith((">", "```", "~~~")) else question
        self._open_topic(db, actor, topic_id, workspace, title, [researcher],
                         Refusal("INVALID_ARGUMENT", "Give the Research query a title"))
        result, affected = self._publish(db, actor, operation, topic_id, {
            "body": heading + "\n\n" + instructions,
            "intent": "ask", "addressees": [researcher], "quotes": [], "attachments": [],
        })
        message = db.execute("SELECT id,topic_id,seq,author_id,private_to FROM messages WHERE id=?",
                             (result["message_id"],)).fetchone()
        cover = self._record_cover(db, actor, message, {}, {
            "stands": "The researcher has the question.",
            "waiting": [], "payload": None,
            "birth": {"nature": "Question", "done_when": done_when},
        }, 1, tell=False)
        return result, affected + [{"kind": "acts", "id": topic_id, "version": cover}]

    def _knowledge_fact(self, db, actor, fact_id):
        row = db.execute(
            "SELECT id,workspace_id,topic_id,kind,state,pinned,revision,confirmed_by,confirmed_ms,wrong_by,wrong_ms,"
            "about,field,section,subject,value,date_ms,superseded_by,author_id "
            "FROM knowledge_facts WHERE id=?",
            (_identifier(fact_id, "fact_id"),)).fetchone()
        if row is None:
            # Match the membership refusal, including its words, for an unknown ID.
            raise Refusal("FORBIDDEN", "No permission for this workspace")
        self._workspace(db, actor, row["workspace_id"])
        return row

    def _knowledge_write_target(self, db, actor, envelope, states):
        target = envelope["target"]
        if set(target) != {"fact_id"}:
            raise Refusal("INVALID_ARGUMENT", "Name one Knowledge fact")
        fact = self._knowledge_fact(db, actor, target["fact_id"])
        _revision(envelope["expected"], "fact_revision", fact["revision"])
        if fact["state"] not in states:
            raise Refusal("FACT_STATE", "This Knowledge action is unavailable in the fact's current state")
        return fact

    def _knowledge_fields(self, db, actor, topic_id, args, *, default_kind="fact"):
        if FACT_FIELDS - set(args) or set(args) - FACT_FIELDS - FACT_OPTIONS:
            raise Refusal("INVALID_ARGUMENT", "Give the fact's subject, words and sources")
        kind = args.get("kind", default_kind)
        if kind not in FACT_KINDS and (kind, default_kind) != ("question", "question"):
            raise Refusal("INVALID_ARGUMENT", "Choose a known Knowledge fact kind")
        subject = _knowledge_text(args["subject"], "Subject", required=True)
        words = _knowledge_text(args["words"], "Fact words", required=True)
        unchecked = _knowledge_text(args.get("unchecked", ""), "Unchecked note")
        sources = _knowledge_sources(args["sources"])
        dossier_id = args.get("dossier_id")
        if dossier_id is not None:
            message, _ = self._acted_message(db, actor, {"message_id": dossier_id}, topic={"id": topic_id})
            if message["private_to"] is not None or StackRoots(db, actor).root(dossier_id) != dossier_id:
                raise Refusal("INVALID_ARGUMENT", "Choose a public dossier root in the fact's topic")
        return (dossier_id, kind, subject, words, unchecked), sources

    def _signal_knowledge_topic(self, db, topic_id, *, recall=False):
        # The topic change page authorizes this range against outcome membership.
        # Its sequence orders changes independently of the individual fact revisions.
        kind = "topic_knowledge_uses" if recall else "topic_knowledge"
        self._change(db, "topic_knowledge", topic_id, kind, topic_id, 1)

    def _record_fact_change(self, db, actor, operation, workspace, fact_id, revision, act, now, detail):
        record_knowledge_change(db, workspace_id=workspace, target_kind="fact", target_id=fact_id,
                                actor_id=actor, operation_id=operation, act=act, target_revision=revision,
                                at_ms=now, detail=detail)
        self._change(db, "workspace", workspace, "knowledge", fact_id, revision)
        return {"kind": "knowledge", "id": fact_id, "version": revision}

    def _insert_knowledge_fact(self, db, actor, operation, workspace, topic_id, fields, sources, pinned, now,
                               *, placement=(None, None, None, None), state="current", why=None,
                               aside_reason=None, names=(), date_ms=None):
        fact_id = "k-" + uuid.uuid4().hex
        db.execute("INSERT INTO knowledge_facts(id,workspace_id,topic_id,dossier_id,kind,subject,words,unchecked,"
                   "pinned,author_id,created_ms,about,field,section,value,state,why,aside_reason,date_ms) "
                   "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                   (fact_id, workspace, topic_id, *fields, pinned, actor, now, *placement, state, why, aside_reason, date_ms))
        db.executemany("INSERT INTO knowledge_sources(fact_id,kind,ref,label) VALUES (?,?,?,?)",
                       [(fact_id, kind, ref, label) for (kind, ref), label in sources.items()])
        if names:
            db.execute("INSERT INTO knowledge_links(fact_id,rel,target_kind,target_id) VALUES (?,'marked_names','names',?)",
                       (fact_id, _json(names)))
        detail = {"sources": [{"kind": kind, "ref": ref, "label": label}
                              for (kind, ref), label in sources.items()]}
        act = state if state in ("proposed", "suggested", "set_aside") else "added"
        if aside_reason is not None:
            detail["after"] = {"state": state, "aside_reason": aside_reason}
        change = self._record_fact_change(db, actor, operation, workspace, fact_id, 1, act, now, detail)
        return fact_id, change

    def _command_knowledge_add(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        if set(target) != {"topic_id"}:
            raise Refusal("INVALID_ARGUMENT", "Name the new fact's topic")
        topic = self._topic(db, actor, target["topic_id"])
        workspace = self._workspace(db, actor, topic["workspace_id"])["id"]
        names = _knowledge_names(args.get("names", []))
        fields, sources = self._knowledge_fields(db, actor, topic["id"], {
            key: value for key, value in args.items() if key not in ("names", "answers")
        }, default_kind="question" if args.get("kind") == "question" else "fact")
        fact_id, change = self._insert_knowledge_fact(db, actor, envelope["operation_id"], workspace,
                                                      topic["id"], fields, sources, 0, _now_ms(), names=names)
        if "answers" in args:
            result, linked = self._link_direct_answer(db, actor, fact_id, 1, args["answers"])
            return result, [change] + linked
        self._signal_knowledge_topic(db, topic["id"])
        return _knowledge_result(fact_id, 1), [change]

    def _link_direct_answer(self, db, actor, fact_id, revision, question_id):
        # History allows one act per target and operation. The link gets its own
        # history ID inside the caller's savepoint, just like a Wiki placement.
        return self._command_knowledge_link(db, actor, {
            "operation_id": "answer-link-" + uuid.uuid4().hex,
            "target": {"fact_id": fact_id}, "expected": {"fact_revision": revision},
            "args": {"rel": "answers", "target_kind": "fact", "target_id": question_id},
        })

    def _command_knowledge_supersede(self, db, actor, envelope):
        fact = self._knowledge_write_target(db, actor, envelope, ("current", "wrong"))
        workspace, topic_id = fact["workspace_id"], fact["topic_id"]
        args = envelope["args"]
        fields, sources = self._knowledge_fields(db, actor, topic_id, {
            key: value for key, value in args.items() if key != "date_ms"
        }, default_kind=fact["kind"])
        date = fact["date_ms"]
        if "date_ms" in args:
            if fact["kind"] != "question" or fields[1] != "fact" or fact["about"] is None:
                raise Refusal("INVALID_ARGUMENT", "Give a date when answering a Wiki question")
            from .knowledge_pages import _wiki_date
            date = _wiki_date(args["date_ms"])
        require_page_recording(db, actor, fact["about"], fact_ids=(fact["id"],))
        checks_value_slot = fields[1] != "question" and (fact["state"] == "wrong" or fact["kind"] == "question")
        renamed_value = fields[1] != "question" and fields[2] != fact["subject"]
        if fact["about"] is not None and (checks_value_slot or renamed_value):
            self._check_wiki_correction(db, fact, fields[2], renamed=not checks_value_slot)
        now, operation = _now_ms(), envelope["operation_id"]
        new_id, added = self._insert_knowledge_fact(db, actor, operation, workspace, topic_id,
                                                    fields, sources, fact["pinned"], now,
                                                    placement=(fact["about"], fact["field"], fact["section"], None))
        if date is not None:
            db.execute("UPDATE knowledge_facts SET date_ms=? WHERE id=?", (date, new_id))
        if fact["kind"] == fields[1] == "task":
            db.execute("UPDATE knowledge_facts SET (done_ms,done_by)=(SELECT done_ms,done_by FROM knowledge_facts "
                       "WHERE id=?) WHERE id=?", (fact["id"], new_id))
            db.execute("INSERT INTO knowledge_links(fact_id,rel,target_kind,target_id) "
                       "SELECT ?,rel,target_kind,target_id FROM knowledge_links WHERE fact_id=? "
                       "AND ((rel='task_owner' AND target_kind='actor') OR "
                       "(rel='task_from' AND target_kind='name'))", (new_id, fact["id"]))
        linked_answers = False
        if fact["kind"] == fields[1] == "question":
            db.execute("INSERT INTO knowledge_links(fact_id,rel,target_kind,target_id) "
                       "SELECT ?,rel,target_kind,target_id FROM knowledge_links WHERE fact_id=? "
                       "AND rel='find_out' AND target_kind='dossier'", (new_id, fact["id"]))
            db.execute("INSERT INTO knowledge_links(fact_id,rel,target_kind,target_id) "
                       "SELECT fact_id,rel,target_kind,? FROM knowledge_links WHERE target_kind='fact' "
                       "AND target_id=? AND rel='answers'", (new_id, fact["id"]))
        elif fact["kind"] == "question" and fields[1] == "fact":
            self._insert_answer_link(db, new_id, fact["id"])
        elif fact["kind"] != "question" and fields[1] != "question":
            linked_answers = db.execute(
                "INSERT INTO knowledge_links(fact_id,rel,target_kind,target_id) "
                "SELECT ?,rel,target_kind,target_id FROM knowledge_links WHERE fact_id=? "
                "AND rel='answers' AND target_kind='fact'", (new_id, fact["id"])).rowcount > 0
        revision = fact["revision"] + 1
        db.execute("UPDATE knowledge_facts SET state='superseded',superseded_by=?,revision=? WHERE id=?",
                   (new_id, revision, fact["id"]))
        before = {"state": fact["state"], "superseded_by": None}
        after = {"state": "superseded", "superseded_by": new_id}
        replaced = self._record_fact_change(db, actor, operation, workspace, fact["id"], revision,
                                            "superseded", now, {"before": before, "after": after})
        self._signal_knowledge_topic(db, topic_id)
        self._signal_linked_knowledge(db, fact["id"], workspace)
        if fact["about"] is not None:
            self._signal_wiki_page(db, fact["about"], workspace)
        if linked_answers:
            self._signal_linked_question_pages(db, fact)
        return dict(_knowledge_result(new_id, 1), superseded_fact_id=fact["id"],
                    superseded_fact_revision=revision), [replaced, added]

    def _signal_linked_knowledge(self, db, fact_id, workspace, *, unlinked=None):
        db.execute(LINKED_CHANGES, {"fact": fact_id, "source": workspace, "unlinked": unlinked})

    def _change_knowledge_fact(self, db, actor, envelope, fact, act, detail, *, now=None, unlinked=None):
        revision = fact["revision"] + 1
        change = self._record_fact_change(db, actor, envelope["operation_id"], fact["workspace_id"],
                                          fact["id"], revision, act, _now_ms() if now is None else now, detail)
        self._signal_knowledge_topic(db, fact["topic_id"])
        self._signal_linked_knowledge(db, fact["id"], fact["workspace_id"], unlinked=unlinked)
        if fact["about"] is not None:
            self._signal_wiki_page(db, fact["about"], fact["workspace_id"])
        return _knowledge_result(fact["id"], revision), [change]

    def _command_knowledge_retire(self, db, actor, envelope):
        if envelope["args"]:
            raise Refusal("INVALID_ARGUMENT", "Retiring a fact takes no arguments")
        fact = self._knowledge_write_target(db, actor, envelope, ("current", "wrong", "retired", "proposed"))
        if fact["state"] == "retired":
            return _knowledge_result(fact["id"], fact["revision"], False), []
        withdrawing = fact["state"] == "proposed"
        if withdrawing:
            if fact["author_id"] != actor:
                raise Refusal("FORBIDDEN", "Only the author can withdraw a pending Wiki offer")
        else:
            require_page_recording(db, actor, fact["about"], fact_ids=(fact["id"],), removing=True)
        db.execute("UPDATE knowledge_facts SET state='retired',revision=revision+1 WHERE id=?", (fact["id"],))
        result, changes = self._change_knowledge_fact(
            db, actor, envelope, fact, "retired",
            {"before": {"state": fact["state"]}, "after": {"state": "retired"}},
        )
        if withdrawing:
            self._signal_proposal_wikis(db, fact)
            return result, changes
        questions = db.execute(
            "SELECT q.id,q.kind,q.state,q.revision,q.superseded_by,q.workspace_id,q.topic_id,q.about,q.field "
            "FROM knowledge_links link CROSS JOIN knowledge_facts q ON q.id=link.target_id "
            "WHERE link.fact_id=? AND link.rel='answers' AND link.target_kind='fact' AND q.workspace_id=?",
            (fact["id"], fact["workspace_id"]),
        ).fetchall()
        for question in questions:
            changes.extend(self._answer_removed(db, actor, envelope, question,
                                                self._question_closed_by_answer(db, question)))
        return result, changes

    @staticmethod
    def _insert_answer_link(db, answer_id, question_id):
        return db.execute(
            "INSERT INTO knowledge_links(fact_id,rel,target_kind,target_id) VALUES (?,'answers','fact',?) "
            "ON CONFLICT(fact_id,rel,target_kind,target_id) DO NOTHING", (answer_id, question_id),
        ).rowcount

    @staticmethod
    def _question_closed_by_answer(db, question):
        if question["kind"] != "question" or question["state"] != "superseded":
            return False
        return db.execute(
            "SELECT 1 FROM knowledge_links WHERE fact_id=? AND rel='answers' AND target_kind='fact' AND target_id=?",
            (question["superseded_by"], question["id"]),
        ).fetchone() is not None

    def _answer_removed(self, db, actor, envelope, question, was_closed):
        if was_closed:
            other = db.execute(
                "SELECT f.id FROM knowledge_links link INDEXED BY knowledge_link_target "
                "CROSS JOIN knowledge_facts f ON f.id=link.fact_id "
                "WHERE link.target_kind='fact' AND link.target_id=? AND link.rel='answers' "
                "AND f.workspace_id=? AND f.state IN ('current','wrong') ORDER BY f.state,f.id LIMIT 1",
                (question["id"], question["workspace_id"]),
            ).fetchone()
            if other is None or question["superseded_by"] != other["id"]:
                return self._set_question_answer(db, actor, envelope, question, other["id"] if other else None)
        self._signal_question_answer(db, question)
        return []

    def _signal_question_answer(self, db, question):
        self._signal_knowledge_topic(db, question["topic_id"])
        if question["about"] is not None:
            self._signal_wiki_page(db, question["about"], question["workspace_id"])

    def _signal_linked_question_pages(self, db, answer, *, also_signaled_page=None):
        # The answering fact can be in a different topic or page. Notify the
        # current questions that display its summary using the existing keys.
        workspace = answer["workspace_id"]
        scopes = db.execute(
            "SELECT DISTINCT question.topic_id,question.about FROM knowledge_links link "
            "CROSS JOIN knowledge_facts question ON question.id=link.target_id "
            "WHERE link.fact_id=? AND link.rel='answers' AND link.target_kind='fact' "
            "AND question.workspace_id=? AND question.kind='question' AND question.state='current' "
            "AND question.field IS NULL AND question.about IS NOT NULL",
            (answer["id"], workspace),
        ).fetchall()
        for topic in sorted({row["topic_id"] for row in scopes} - {answer["topic_id"]}):
            self._signal_knowledge_topic(db, topic)
        for page in sorted({row["about"] for row in scopes} - {answer["about"], also_signaled_page}):
            self._signal_wiki_page(db, page, workspace)

    def _set_question_answer(self, db, actor, envelope, question, answer_id, *, now=None):
        state = "superseded" if answer_id is not None else "current"
        db.execute("UPDATE knowledge_facts SET state=?,superseded_by=?,revision=revision+1 WHERE id=?",
                   (state, answer_id, question["id"]))
        _, changes = self._change_knowledge_fact(
            db, actor, envelope, question, "superseded" if answer_id is not None else "restored",
            {"before": {"state": question["state"], "superseded_by": question["superseded_by"]},
             "after": {"state": state, "superseded_by": answer_id}}, now=now,
        )
        return changes

    def _command_knowledge_recall(self, db, actor, envelope):
        args = envelope["args"]
        if envelope["target"] or set(args) - {"query", "workspace_id", "everywhere", "limit"}:
            raise Refusal("INVALID_ARGUMENT", "Recall names search words, a scope and an optional limit")
        expression = match_expression(args.get("query"))
        scope = self._search_scope(db, actor, args, default_hint="Choose --outcome or --all when there is no single outcome")
        limit = args.get("limit", 10)
        if type(limit) is not int or not 1 <= limit <= RECALL_LIMIT:
            raise Refusal("INVALID_ARGUMENT", f"Recall limit must be between 1 and {RECALL_LIMIT}")
        matches, timed_out = [], False
        deadline = time.monotonic() + RECALL_SECONDS
        params = {"actor": actor, "workspace": scope.get("outcome"), "expression": expression, "limit": limit + 1}

        def expire():
            nonlocal timed_out
            timed_out = time.monotonic() >= deadline
            return timed_out

        db.set_progress_handler(expire, 250)
        try:
            count, first, last = db.execute(
                "SELECT count(*),min(id),max(id) FROM (SELECT id FROM search_documents "
                "INDEXED BY search_document_source WHERE source='knowledge' LIMIT ?)",
                (RECALL_INDEX_PROBE + 1,),
            ).fetchone()
            if count:
                # A complete probe lets FTS skip matching non-fact rows
                # outside the indexed facts' interval.
                if count > RECALL_INDEX_PROBE:
                    first, last = 0, 2**63 - 1
                params.update(first=first, last=last)
                for row in db.execute(RECALL_MATCHES, params):
                    matches.append(row)
        except sqlite3.OperationalError:
            if not timed_out:
                raise
        finally:
            db.set_progress_handler(None, 0)
        partial = timed_out or len(matches) > limit
        matches = matches[:limit]
        now = _now_ms()
        db.executemany("INSERT INTO knowledge_uses(fact_id,user_id,at_ms) VALUES (?,?,?)",
                       ((row["id"], actor, now) for row in matches))
        for topic_id in sorted({row["topic_id"] for row in matches}):
            self._signal_knowledge_topic(db, topic_id, recall=True)
        return {"scope": scope, "matches": [[row["id"], row["revision"]] for row in matches], "partial": partial}, []

    def _view_knowledge_recall(self, db, actor, args):
        operation = _identifier(args.get("operation_id"), "operation_id")
        row = db.execute("SELECT outcome FROM operations WHERE actor_id=? AND id=? AND kind='knowledge.recall'",
                         (actor, operation)).fetchone()
        receipt = json.loads(row["outcome"]) if row else {}
        if receipt.get("status") != "committed":
            raise Refusal("NOT_FOUND", "No recorded Knowledge recall for this operation")
        result = receipt["result"]
        items = [dict(row) for row in db.execute(RECALL_RESULTS, {"actor": actor, "matches": _json(result["matches"])})]
        return {"instance_id": self.instance_id, "scope": result["scope"], "items": items,
                "partial": result["partial"] or len(items) < len(result["matches"])}

    def _command_knowledge_pin(self, db, actor, envelope):
        args = envelope["args"]
        if set(args) != {"pinned"} or type(args["pinned"]) is not bool:
            raise Refusal("INVALID_ARGUMENT", "Pinned is true or false")
        fact = self._knowledge_write_target(db, actor, envelope, ("current",))
        before, after = bool(fact["pinned"]), args["pinned"]
        if before == after:
            return _knowledge_result(fact["id"], fact["revision"], False), []
        db.execute("UPDATE knowledge_facts SET pinned=?,revision=revision+1 WHERE id=?", (after, fact["id"]))
        return self._change_knowledge_fact(db, actor, envelope, fact, "pinned" if after else "unpinned",
                                           {"before": {"pinned": before}, "after": {"pinned": after}})

    def _command_knowledge_link(self, db, actor, envelope):
        args = envelope["args"]
        required = {"rel", "target_kind", "target_id"}
        if required - set(args) or set(args) - required - {"linked"} or type(args.get("linked", True)) is not bool:
            raise Refusal("INVALID_ARGUMENT", "Give a Knowledge link and whether it should exist")
        rel, target_kind = args["rel"], args["target_kind"]
        target_id = _identifier(args["target_id"], "target_id")
        linked = args.get("linked", True)
        answers = (rel, target_kind) == ("answers", "fact")
        states = ("current", "wrong", "superseded") if answers and not linked else ("current",)
        fact = self._knowledge_write_target(db, actor, envelope, states)
        if (rel, target_kind) == ("related", "fact") and target_id != fact["id"]:
            target = self._knowledge_fact(db, actor, target_id)
            if linked and target["state"] != "current":
                raise Refusal("FACT_STATE", "Only current facts can be related")
        elif answers:
            target = self._knowledge_fact(db, actor, target_id)
            if target["workspace_id"] != fact["workspace_id"]:
                raise Refusal("FORBIDDEN", "An answer and its question must be in the same outcome")
            if fact["kind"] == "question" or target["kind"] != "question":
                raise Refusal("INVALID_ARGUMENT", "Link an answer to a question")
            require_page_recording(db, actor, target["about"], removing=not linked)
            was_closed = self._question_closed_by_answer(db, target)
            if linked and target["state"] != "current" and not was_closed:
                raise Refusal("FACT_STATE", "An answer needs a current question")
        elif (rel, target_kind) == ("find_out", "dossier"):
            if fact["kind"] != "question":
                raise Refusal("INVALID_ARGUMENT", "Link a Find out dossier from a question")
            target = self._message_access(db, actor, target_id)
            if target["private_to"] is not None or (linked and StackRoots(db, actor).root(target_id) != target_id):
                raise Refusal("INVALID_ARGUMENT", "Choose a public dossier root")
        elif (rel, target_kind) == ("linked_into", "workspace") and target_id != fact["workspace_id"]:
            self._workspace(db, actor, target_id)
            if linked:
                self._refuse_if_closed(db, actor, target_id)
        else:
            raise Refusal("INVALID_ARGUMENT", "Choose a different fact or an outcome to link into")
        params = (fact["id"], rel, target_kind, target_id)
        if linked:
            cursor = db.execute("INSERT INTO knowledge_links(fact_id,rel,target_kind,target_id) VALUES (?,?,?,?) "
                                "ON CONFLICT(fact_id,rel,target_kind,target_id) DO NOTHING", params)
        else:
            cursor = db.execute("DELETE FROM knowledge_links WHERE fact_id=? AND rel=? AND target_kind=? AND target_id=?",
                                params)
        closes_question = answers and linked and not was_closed and target["field"] is not None
        if not cursor.rowcount:
            changes = self._set_question_answer(db, actor, envelope, target, fact["id"]) if closes_question else []
            return _knowledge_result(fact["id"], fact["revision"], bool(changes)), changes
        db.execute("UPDATE knowledge_facts SET revision=revision+1 WHERE id=?", (fact["id"],))
        detail = {"rel": rel, "target_kind": target_kind, "target_id": target_id}
        result, changes = self._change_knowledge_fact(
            db, actor, envelope, fact, "linked" if linked else "unlinked", detail,
            unlinked=target_id if not linked and rel == "linked_into" else None)
        if answers:
            if not linked:
                changes.extend(self._answer_removed(db, actor, envelope, target, was_closed))
            elif closes_question:
                changes.extend(self._set_question_answer(db, actor, envelope, target, fact["id"]))
            elif was_closed:
                # Mark the new relationship so an earlier Record cannot undo it.
                db.execute("UPDATE knowledge_facts SET revision=revision+1 WHERE id=?", (target_id,))
                _, question_changes = self._change_knowledge_fact(
                    db, actor, envelope, target, "linked",
                    {"rel": "answers", "target_kind": "fact", "target_id": fact["id"]},
                )
                changes.extend(question_changes)
            else:
                self._signal_question_answer(db, target)
        return result, changes

    def _command_knowledge_confirm(self, db, actor, envelope):
        if envelope["args"]:
            raise Refusal("INVALID_ARGUMENT", "Confirming a fact takes no arguments")
        fact = self._knowledge_write_target(db, actor, envelope, ("current",))
        already_confirmed = fact["confirmed_by"] == actor or db.execute(
            "SELECT 1 FROM knowledge_history WHERE target_kind='fact' AND target_id=? "
            "AND actor_id=? AND act='confirmed' LIMIT 1", (fact["id"], actor)).fetchone()
        if already_confirmed:
            return dict(_knowledge_result(fact["id"], fact["revision"], False), **_validation(fact)), []
        now = _now_ms()
        before = {"confirmed_by": fact["confirmed_by"], "confirmed_ms": fact["confirmed_ms"]}
        after = {"confirmed_by": actor, "confirmed_ms": now}
        db.execute("UPDATE knowledge_facts SET confirmed_by=?,confirmed_ms=?,revision=revision+1 WHERE id=?",
                   (actor, now, fact["id"]))
        result, changes = self._change_knowledge_fact(db, actor, envelope, fact, "confirmed",
                                                     {"before": before, "after": after}, now=now)
        return dict(result, **_validation(dict(fact, **after))), changes

    def _command_knowledge_mark_wrong(self, db, actor, envelope):
        if envelope["args"]:
            raise Refusal("INVALID_ARGUMENT", "Marking a fact wrong takes no arguments")
        fact = self._knowledge_write_target(db, actor, envelope, ("current", "wrong"))
        if fact["state"] == "wrong":
            return dict(_knowledge_result(fact["id"], fact["revision"], False), **_validation(fact)), []
        now = _now_ms()
        before = {"state": fact["state"], "wrong_by": fact["wrong_by"], "wrong_ms": fact["wrong_ms"]}
        after = {"state": "wrong", "wrong_by": actor, "wrong_ms": now}
        db.execute("UPDATE knowledge_facts SET state='wrong',wrong_by=?,wrong_ms=?,revision=revision+1 WHERE id=?",
                   (actor, now, fact["id"]))
        result, changes = self._change_knowledge_fact(db, actor, envelope, fact, "marked_wrong",
                                                     {"before": before, "after": after}, now=now)
        if fact["kind"] != "question":
            self._signal_linked_question_pages(db, fact)
        # Only the reader's own scope receives citation keys. The members of
        # either outcome alone must not learn about the other end of a use.
        db.execute(DISPUTED_DOSSIERS, {"fact": fact["id"], "workspace": fact["workspace_id"],
                                       "version": self._commit_seq(db) + 1})
        return dict(result, **_validation(dict(fact, **after))), changes

    def _view_knowledge_citation(self, db, actor, args):
        if set(args) != {"fact_id", "dossier_id"}:
            raise Refusal("INVALID_ARGUMENT", "Name one fact and one citing dossier")
        fact = self._knowledge_fact(db, actor, args["fact_id"])
        message, _ = self._acted_message(db, actor, {"message_id": args["dossier_id"]})
        if not db.execute("SELECT 1 FROM knowledge_uses WHERE fact_id=? AND dossier_id=? LIMIT 1",
                          (fact["id"], message["id"])).fetchone():
            raise Refusal("KNOWLEDGE_USE_NOT_FOUND", "This dossier has no recorded use of the fact")
        return dict(instance_id=self.instance_id, fact_id=fact["id"], fact_revision=fact["revision"],
                    dossier_id=message["id"], state=fact["state"], **_validation(fact))

    def _knowledge_context(self, db, topic_id):
        """The bounded list shared by the Knowledge indicators and work context."""
        rows = db.execute(
            "SELECT id,subject,words FROM knowledge_facts WHERE topic_id=? AND state='current' "
            "ORDER BY pinned DESC,created_ms DESC,id LIMIT ?", (topic_id, LIMITS["page_max"]))
        facts, size = [], 2
        for row in rows:
            fact = dict(row)
            added = len(_json(fact).encode("utf-8")) + bool(facts)
            if size + added <= KNOWLEDGE_CONTEXT_BYTES:
                facts.append(fact)
                size += added
        return facts

    def _knowledge_outcome(self, db, actor, workspace):
        title, truncated = _prefix(workspace["title"].encode("utf-8"), 1024)
        return {"id": workspace["id"], "title": title, "title_truncated": truncated,
                **self._outcome_color(db, actor, workspace["id"])}

    def _knowledge_read_sources(self, db, actor, actor_kind, fact_id, limit):
        visible = []
        for source in db.execute(
            "SELECT kind,ref,label,revision,line_start,line_end FROM knowledge_sources WHERE fact_id=? ORDER BY kind,ref LIMIT ?",
            (fact_id, SOURCE_LIMIT),
        ):
            projection = self._knowledge_source(db, actor, actor_kind, source)
            if projection is not None:
                visible.append(projection)
                if len(visible) == limit:
                    break
        return visible

    def _knowledge_source(self, db, actor, actor_kind, source):
        kind, ref = source["kind"], source["ref"]
        visible = {key: source[key] for key in source.keys() if source[key] is not None}
        try:
            if kind == "message":
                if withheld(ref):
                    return None
                self._message_access(db, actor, ref)
            elif kind == "page":
                page = self._memory_identity(db, actor, ref)
                revision = db.execute("SELECT deleted,draft FROM memory_revisions WHERE item_id=? AND revision=?",
                                      (ref, page["current_revision"])).fetchone()
                if revision is None or revision["deleted"] or (actor_kind == "agent" and revision["draft"]):
                    return None
                if "revision" in visible:
                    anchor = db.execute("SELECT deleted,draft FROM memory_revisions WHERE item_id=? AND revision=?",
                                        (ref, visible["revision"])).fetchone()
                    if anchor is None or anchor["deleted"] or (actor_kind == "agent" and anchor["draft"]):
                        return None
            elif kind == "file":
                # Name the message that carries the file for its uploader too. A preview needs it.
                carrier = visible_file_carrier(db, actor, None, ref)
                if carrier is not None:
                    return dict(visible, source_ref={"kind": "message", "id": carrier["id"]})
                owned = db.execute("SELECT 1 FROM media_intents i WHERE i.id=? AND i.actor_id=? AND "
                                   + FILE_AVAILABLE, (ref, actor)).fetchone()
                if not owned:
                    return None
        except Refusal:
            return None
        return visible if kind in SOURCE_KINDS else None

    def _knowledge_predecessor(self, db, fact):
        # Supersede writes the replacement's added event and the original's
        # superseded event in the same operation. Seek the two history indexes
        # instead of looking at every superseded fact in the topic.
        return db.execute(
            "SELECT " + _fact_read_columns("old") + " FROM knowledge_history added "
            "JOIN knowledge_history change ON change.actor_id=added.actor_id AND change.operation_id=added.operation_id "
            "AND change.target_kind='fact' AND change.act='superseded' "
            "JOIN knowledge_facts old ON old.id=change.target_id AND old.superseded_by=added.target_id "
            "WHERE added.target_kind='fact' AND added.target_id=? AND added.at_ms=? AND added.act='added' "
            "AND old.workspace_id=? AND old.topic_id=? AND old.state='superseded' LIMIT 1",
            (fact["id"], fact["created_ms"], fact["workspace_id"], fact["topic_id"])).fetchone()

    def _knowledge_summary(self, fact, context):
        return {"fact_id": fact["id"], "fact_revision": fact["revision"],
                "topic_id": fact["topic_id"], "workspace_id": fact["workspace_id"], "kind": fact["kind"],
                "subject": fact["subject"], "words": fact["words"], "state": fact["state"],
                "author_id": fact["author_id"], "created_ms": fact["created_ms"],
                "pinned": bool(fact["pinned"]), "in_context": fact["id"] in context,
                **_validation(fact)}

    def _knowledge_list_fact(self, db, actor, actor_kind, fact, context, source_limit=2, *, with_history=True):
        item = self._knowledge_summary(fact, context)
        item["sources"] = self._knowledge_read_sources(db, actor, actor_kind, fact["id"], source_limit)
        previous = self._knowledge_predecessor(db, fact) if with_history else None
        item["supersedes"] = self._knowledge_summary(previous, ()) if previous else None
        return item

    def _view_knowledge(self, db, actor, args):
        topic = self._topic(db, actor, args.get("topic_id"))
        topic_id = topic["id"]
        workspace = self._workspace(db, actor, topic["workspace_id"])
        limit = _page_size({"limit": 20, **args})
        after = _knowledge_cursor(args.get("cursor"))
        actor_kind = self._actor(db, actor)["kind"]
        context = {fact["id"] for fact in self._knowledge_context(db, topic_id)}
        scope = {"actor": actor, "workspace": workspace["id"]}
        home = _knowledge_page_roots(db, topic_id, after, limit + 1)
        linked = _linked_knowledge_page(db, scope, after, limit + 1)
        rows = sorted(home + linked,
                      key=lambda row: (row["state"] != "current", -row["created_ms"], row["id"]))[:limit + 1]
        subjects = sorted({row["subject"] for row in rows})
        count_rows = db.execute(
            "WITH visible(subject,about) AS ("
            "SELECT subject,about FROM knowledge_facts WHERE topic_id=:topic AND state='current' "
            "UNION ALL SELECT f.subject,f.about " + LINKED_FACTS + ") "
            "SELECT CASE WHEN subject IN (SELECT value FROM json_each(:subjects)) THEN subject END AS shown_subject,"
            "count(*),sum(CASE WHEN :first_page AND NOT EXISTS ("
            + IN_READABLE_WIKI + ") THEN 1 ELSE 0 END) "
            "FROM visible f GROUP BY shown_subject",
            dict(scope, topic=topic_id, subjects=_json(subjects), first_page=after is None),
        ).fetchall()
        counts = {subject: amount for subject, amount, _ in count_rows}
        answer = {"instance_id": self.instance_id, "topic_id": topic_id, "outcome": self._knowledge_outcome(db, actor, workspace),
                  "current_count": sum(counts.values()), "in_context_count": len(context)}
        if after is None:
            answer["unplaced_count"] = sum(unplaced for _, _, unplaced in count_rows)

        outcomes = {}

        def project(row):
            origin = row["workspace_id"]
            is_link = origin != workspace["id"]
            result = self._knowledge_list_fact(db, actor, actor_kind, row, context, with_history=not is_link)
            if is_link:
                if origin not in outcomes:
                    source = db.execute("SELECT id,title FROM workspaces WHERE id=?", (origin,)).fetchone()
                    outcomes[origin] = self._knowledge_outcome(db, actor, source)
                result["linked_from"] = outcomes[origin]
            return result

        return _knowledge_groups(answer, rows, counts, limit, project)

    def _view_outcome_knowledge_facts(self, db, actor, args):
        workspace = self._workspace(db, actor, args.get("workspace_id"))
        actor_kind = self._actor(db, actor)["kind"]
        scope = {"workspace": workspace["id"], "actor": actor}
        after = _knowledge_cursor(args.get("cursor"))
        limit = _page_size({"limit": 20, **args})
        rows = _outcome_fact_page(db, scope, after, limit + 1)
        answer = {"instance_id": self.instance_id, "outcome": self._knowledge_outcome(db, actor, workspace)}
        if after is None:
            counts = db.execute(f"SELECT count(*),count(*) FILTER (WHERE NOT EXISTS ({IN_READABLE_WIKI}))"
                                + OUTCOME_FACTS, dict(scope, state="current")).fetchone()
            answer.update(current_count=counts[0], unplaced_count=counts[1])
        return _bounded_page(
            answer, rows, limit, lambda fact: self._knowledge_list_fact(db, actor, actor_kind, fact, ()),
            _knowledge_position,
        )

    def _knowledge_actor_display(self, db, actor):
        if actor is None:
            return None
        row = db.execute("SELECT kind,substr(CAST(name AS BLOB),1,513) FROM actors WHERE id=?", (actor,)).fetchone()
        if row is None:
            return {"id": actor}
        name, truncated = _prefix(row[1], 512)
        return {"id": actor, "name": name, "name_truncated": truncated, "kind": row["kind"]}

    def _knowledge_visible_uses(self, db, actor, fact_id):
        rows = db.execute(KNOWLEDGE_USES, {"fact": fact_id, "actor": actor, "limit": LIMITS["page_default"]})
        people = {}
        for row in rows:
            if row["user_id"] in people or any(withheld(row[key]) for key in ("dossier_id", "message_id") if row[key]):
                continue
            people[row["user_id"]] = dict(row, actor=self._knowledge_actor_display(db, row["user_id"]))
        return list(people.values())

    def _knowledge_related(self, db, actor, fact_id):
        rows = db.execute(
            "SELECT " + _fact_read_columns("f") + " FROM (SELECT target_id FROM knowledge_links "
            "WHERE fact_id=? AND rel='related' AND target_kind='fact' ORDER BY target_id LIMIT ?) edge "
            "JOIN knowledge_facts f ON f.id=edge.target_id "
            "JOIN workspaces w ON w.id=f.workspace_id WHERE " + _KNOWLEDGE_WORKSPACE_READABLE + " ORDER BY f.id",
            (fact_id, LIMITS["page_default"], actor, actor))
        return [_knowledge_link_preview(row) for row in rows]

    def _view_knowledge_fact(self, db, actor, args):
        fact_id = _identifier(args.get("fact_id"), "fact_id")
        source_offset = args.get("source_offset", 0)
        if type(source_offset) is not int or not 0 <= source_offset < SOURCE_LIMIT:
            raise Refusal("INVALID_ARGUMENT", "Invalid Knowledge source offset")
        row = db.execute("SELECT " + _fact_read_columns() + " FROM knowledge_facts WHERE id=?", (fact_id,)).fetchone()
        if row is None:
            raise Refusal("FORBIDDEN", "No permission for this workspace")
        workspace = self._workspace(db, actor, row["workspace_id"])
        actor_kind = self._actor(db, actor)["kind"]
        context = {fact["id"] for fact in self._knowledge_context(db, row["topic_id"])} if row["state"] == "current" else ()
        fact = self._knowledge_list_fact(db, actor, actor_kind, row, context, SOURCE_LIMIT)
        sources = fact.pop("sources")[source_offset:]
        replacement = None
        if row["superseded_by"] is not None:
            replacement = db.execute(
                "SELECT " + _fact_read_columns() + " FROM knowledge_facts WHERE id=? AND workspace_id=?",
                (row["superseded_by"], row["workspace_id"])).fetchone()
        outcome = self._knowledge_outcome(db, actor, workspace)
        card = dict(
            fact, outcome=outcome, who_reads=f"Everyone on {outcome['title']}, including its agents",
            added_by=self._knowledge_actor_display(db, row["author_id"]),
            confirmed_actor=self._knowledge_actor_display(db, row["confirmed_by"]),
            wrong_actor=self._knowledge_actor_display(db, row["wrong_by"]),
            unchecked=row["unchecked"], used_by=[], related=[], sources=[], next_source_offset=None,
            replaced_by=_knowledge_link_preview(replacement) if replacement else None,
        )
        answer = {"instance_id": self.instance_id, "fact": card}
        budget = LIMITS["summary_utf8_bytes"] - len(_json(answer).encode("utf-8"))
        # Keep room for both detail previews, then give their unused space to full source refs.
        preview_budget = budget // 4
        card["used_by"], uses_bytes = _knowledge_preview_items(self._knowledge_visible_uses(db, actor, fact_id),
                                                              preview_budget)
        card["related"], related_bytes = _knowledge_preview_items(self._knowledge_related(db, actor, fact_id),
                                                                 preview_budget)
        card["sources"], _ = _knowledge_preview_items(sources, budget - uses_bytes - related_bytes)
        if len(card["sources"]) < len(sources):
            card["next_source_offset"] = source_offset + len(card["sources"])
        return answer
