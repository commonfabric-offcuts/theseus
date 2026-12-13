from __future__ import annotations

import json
import uuid

from .contract import LIMITS, READABLE, Refusal, _json
from .delivery import _now_ms
from .file_tags import FILE_AVAILABLE, FILE_CARRIER_VISIBLE
from .invite import name_key
from .knowledge import RECALL_READABLE, RESEARCH_AGENT_KEY, _knowledge_text
from .message_edit import reading
from .whispers import VISIBLE


QUESTION_SECTION = "Open questions"
WEEK_MS = 7 * 24 * 60 * 60 * 1000
HOME_LIMIT = 100

HOME_PAGE = """
    SELECT p.id FROM knowledge_wiki_pages member INDEXED BY knowledge_wiki_contents
    CROSS JOIN knowledge_pages p ON p.id=member.page_id
    WHERE member.wiki_id=? AND member.position=0 AND p.workspace_id=?
      AND p.kind='home' AND p.state='current'
    ORDER BY member.page_id LIMIT 1
"""

# The reader can see an addressed message even without access to all of
# its topic. Keep the same delivered-source exception as _message_access.
SOURCE_MESSAGE_READABLE = "(" + READABLE + """ OR EXISTS (
    SELECT 1 FROM deliveries d INDEXED BY ordinary_message_delivery
    CROSS JOIN delivery_reasons r ON r.delivery_id=d.id
    WHERE d.message_id=m.id AND d.recipient_id=:actor AND d.answer_id IS NULL AND r.reason='addressed'
))"""

# An empty carrier means the reader owns the file and can open it directly.
FILE_SOURCE_CARRIER = """
    CASE WHEN s.kind='file' THEN (
        SELECT CASE WHEN i.actor_id=:actor THEN '' ELSE (
            SELECT m.id FROM message_file_carriers carrier
            CROSS JOIN messages m ON m.id=carrier.message_id AND m.topic_id=carrier.topic_id
            JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id
            WHERE carrier.media_id=i.id AND """ + READABLE + " AND " + FILE_CARRIER_VISIBLE + """
            ORDER BY carrier.topic_id,carrier.message_id LIMIT 1
        ) END FROM media_intents i WHERE i.id=s.ref AND """ + FILE_AVAILABLE + """
    ) END
"""

SOURCE_VISIBLE = """
    CASE s.kind
    WHEN 'message' THEN EXISTS (
        SELECT 1 FROM messages m JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id
        WHERE m.id=s.ref AND """ + VISIBLE + " AND " + SOURCE_MESSAGE_READABLE + """
          AND (NOT :agent OR NOT EXISTS (
              SELECT 1 FROM message_edit_sessions h WHERE h.message_id=m.id
                AND h.state='open' AND h.released_ms IS NULL AND h.renewed_ms>:hold_since
          ))
    )
    WHEN 'page' THEN EXISTS (
        SELECT 1 FROM memory_items n
        LEFT JOIN topics t ON n.scope_kind='topic' AND t.id=n.scope_id
        JOIN workspaces w ON w.id=CASE n.scope_kind WHEN 'topic' THEN t.workspace_id ELSE n.scope_id END
        JOIN memory_revisions current ON current.item_id=n.id AND current.revision=n.current_revision
        JOIN memory_revisions saved ON saved.item_id=n.id AND saved.revision=coalesce(s.revision,n.current_revision)
        WHERE n.id=s.ref AND NOT current.deleted AND NOT saved.deleted
          AND (NOT :agent OR (NOT current.draft AND NOT saved.draft))
          AND (CASE WHEN n.scope_kind='topic' THEN """ + READABLE + " ELSE " + RECALL_READABLE + """ END)
    )
    WHEN 'file' THEN s.carrier_id IS NOT NULL
    ELSE s.kind IN ('path','url')
    END
"""

OPEN_QUESTIONS = """
    WITH questions AS MATERIALIZED (
        SELECT q.id,q.revision,q.subject,q.words,q.created_ms FROM knowledge_facts q INDEXED BY knowledge_page_facts
        WHERE q.about=:home AND q.state='current' AND q.section=:section
          AND q.workspace_id=:workspace AND q.kind='question'
        ORDER BY q.created_ms DESC,q.id LIMIT :limit
    )
    SELECT q.*,a.id AS answer_id,a.revision AS answer_revision,a.subject AS answer_subject,
           a.words AS answer_words,a.state AS answer_state,
           (SELECT json_group_array(json_object('kind',kind,'ref',ref,'label',label,'revision',revision,
                                                'line_start',line_start,'line_end',line_end,'carrier_id',carrier_id))
            FROM (SELECT s.* FROM (
                      SELECT s.*, """ + FILE_SOURCE_CARRIER + """ AS carrier_id
                      FROM knowledge_sources s WHERE s.fact_id=a.id
                  ) s WHERE """ + SOURCE_VISIBLE + """
                  ORDER BY s.kind,s.ref LIMIT 3)) AS sources,
           (SELECT json_object('id',m.id,'topic_id',m.topic_id) FROM knowledge_links link
            CROSS JOIN messages m ON m.id=link.target_id JOIN topics t ON t.id=m.topic_id
            JOIN workspaces w ON w.id=t.workspace_id
            WHERE link.fact_id=q.id AND link.rel='find_out' AND link.target_kind='dossier'
              AND m.private_to IS NULL AND """ + SOURCE_MESSAGE_READABLE + """
              AND NOT EXISTS (SELECT 1 FROM message_removals removal WHERE removal.message_id=m.id AND removal.kind='unsent')
            ORDER BY m.seq DESC LIMIT 1) AS find_out
    FROM questions q
    LEFT JOIN knowledge_facts a ON a.id=(
        SELECT answer.id FROM knowledge_links link INDEXED BY knowledge_link_target
        CROSS JOIN knowledge_facts answer ON answer.id=link.fact_id
        WHERE link.target_kind='fact' AND link.target_id=q.id AND link.rel='answers'
          AND answer.workspace_id=:workspace AND answer.kind<>'question' AND answer.state IN ('current','wrong')
        ORDER BY answer.created_ms DESC,answer.id LIMIT 1)
    ORDER BY q.created_ms DESC,q.id
"""

FRONTIER = """
    SELECT q.id,q.revision,q.subject,q.words,q.why FROM knowledge_facts q INDEXED BY knowledge_page_facts
    WHERE q.about=:home AND q.state='proposed' AND q.section=:section
      AND q.workspace_id=:workspace AND q.kind='question'
      AND EXISTS (SELECT 1 FROM knowledge_links l WHERE l.fact_id=q.id AND l.rel='proposed_for'
                  AND l.target_kind='wiki' AND l.target_id=:wiki)
    ORDER BY q.created_ms DESC,q.id LIMIT :limit
"""

RESEARCH_PAGES = (
    " FROM knowledge_wiki_pages member INDEXED BY knowledge_wiki_contents "
    "CROSS JOIN knowledge_pages p ON p.id=member.page_id CROSS JOIN workspaces w ON w.id=p.workspace_id "
    "WHERE member.wiki_id=:wiki AND p.kind=:kind AND p.state='current' AND " + RECALL_READABLE +
    " ORDER BY member.position,member.page_id LIMIT :limit"
)

READING_FIELDS = """
    (SELECT coalesce(f.value,f.words) FROM knowledge_facts f INDEXED BY knowledge_page_facts
     WHERE f.about=p.id AND f.workspace_id=p.workspace_id AND f.state='current' AND f.field='year'
     ORDER BY f.section,f.created_ms DESC,f.id LIMIT 1) AS year,
    (SELECT coalesce(f.value,f.words) FROM knowledge_facts f INDEXED BY knowledge_page_facts
     WHERE f.about=p.id AND f.workspace_id=p.workspace_id AND f.state='current' AND f.field='summary'
     ORDER BY f.section,f.created_ms DESC,f.id LIMIT 1) AS summary
"""

RECORDED_BY_KEEPER = """
    SELECT count(DISTINCT f.id) FROM knowledge_history h INDEXED BY knowledge_history_actor
    CROSS JOIN knowledge_facts f ON f.id=h.target_id
    WHERE h.workspace_id=:workspace AND h.actor_id=:keeper AND h.at_ms>=:since
      AND h.target_kind='fact' AND h.act IN ('added','recorded')
      AND f.workspace_id=:workspace AND f.state='current' AND f.kind<>'question'
      AND EXISTS (SELECT 1 FROM knowledge_wiki_pages m WHERE m.wiki_id=:wiki AND m.page_id=f.about)
"""


def _question_view(row):
    item = {key: row[key] for key in ("id", "revision", "subject", "words")}
    answer = None
    if row["answer_id"] is not None:
        sources = []
        for number, source in enumerate(json.loads(row["sources"]), 1):
            carrier = source.pop("carrier_id")
            item_source = {key: value for key, value in source.items() if value is not None}
            if carrier:
                item_source["source_ref"] = {"kind": "message", "id": carrier}
            sources.append(dict(item_source, number=number))
        answer = {"id": row["answer_id"], "revision": row["answer_revision"], "subject": row["answer_subject"],
                  "words": row["answer_words"], "state": row["answer_state"], "sources": sources}
    dossier = json.loads(row["find_out"]) if row["find_out"] else None
    status = ("contested" if row["answer_state"] == "wrong" else "answered" if answer else
              "in_progress" if dossier else "open")
    return dict(item, answer=answer, find_out=dossier, status=status)


class ResearchWikis:
    def _research_wiki(self, db, actor, wiki_id):
        wiki = self._wiki(db, actor, wiki_id)
        if wiki["mode"] != "learns":
            raise Refusal("WIKI_MODE", "Choose a Wiki that learns")
        return wiki

    @staticmethod
    def _research_home(db, wiki):
        row = db.execute(HOME_PAGE, (wiki["id"], wiki["workspace_id"])).fetchone()
        return row["id"] if row else None

    def _ensure_research_home(self, db, wiki, now):
        home = self._research_home(db, wiki)
        if home is not None:
            return home, []
        home = "kp-" + uuid.uuid4().hex
        db.execute("INSERT INTO knowledge_pages(id,workspace_id,topic_id,name,name_key,kind,created_ms) "
                   "VALUES (?,?,?,?,?,'home',?)",
                   (home, wiki["workspace_id"], wiki["topic_id"], "Home", name_key("Home"), now))
        db.execute("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,0)", (wiki["id"], home))
        _, affected = self._wiki_page_change(db, wiki["workspace_id"], home)
        return home, affected

    def _command_knowledge_wiki_questions(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        if set(target) != {"wiki_id"} or set(args) != {"questions"}:
            raise Refusal("INVALID_ARGUMENT", "Give a learns Wiki and its starting questions")
        questions = args["questions"]
        if not isinstance(questions, list) or not 1 <= len(questions) <= HOME_LIMIT:
            raise Refusal("INVALID_ARGUMENT", "Give between one and 100 questions")
        questions = [_knowledge_text(question, "Question", required=True).strip() for question in questions]
        wiki = self._research_wiki(db, actor, target["wiki_id"])
        self._wiki_topic(db, actor, wiki["topic_id"])
        now = _now_ms()
        home, affected = self._ensure_research_home(db, wiki, now)
        facts = []
        for question in questions:
            fact, change = self._insert_knowledge_fact(
                db, actor, envelope["operation_id"], wiki["workspace_id"], wiki["topic_id"],
                (None, "question", question, question, ""), {}, 0, now,
                placement=(home, None, QUESTION_SECTION, None),
            )
            facts.append({"fact_id": fact, "fact_revision": 1})
            affected.append(change)
        self._signal_knowledge_topic(db, wiki["topic_id"])
        return {"wiki_id": wiki["id"], "home_page_id": home, "facts": facts}, affected

    def _view_knowledge_research(self, db, actor, args):
        wiki = self._research_wiki(db, actor, args.get("wiki_id"))
        home = self._research_home(db, wiki)
        current = reading.get()
        now = _now_ms()
        params = {"wiki": wiki["id"], "workspace": wiki["workspace_id"], "home": home, "actor": actor,
                  "hold_since": (current.now if current else now) - LIMITS["edit_hold_ms"],
                  "agent": self._actor(db, actor)["kind"] == "agent", "section": QUESTION_SECTION,
                  "limit": HOME_LIMIT + 1, "keeper": wiki["keeper_id"], "since": now - WEEK_MS}
        recorded = db.execute(RECORDED_BY_KEEPER, params).fetchone()[0]
        researcher = db.execute(
            "SELECT a.id,substr(a.name,1,128) AS name FROM metadata setting CROSS JOIN actors a ON a.id=setting.value "
            "CROSS JOIN workspaces w ON w.id=:workspace LEFT JOIN hosted_seats seat ON seat.agent_id=a.id "
            "WHERE setting.key=:key AND a.enabled=1 AND a.kind='agent' "
            "AND (seat.id IS NULL OR (seat.state='ready' AND seat.end_state IS NULL)) "
            "AND (w.owner_id=a.id OR EXISTS (SELECT 1 FROM workspace_members m "
            "WHERE m.workspace_id=w.id AND m.actor_id=a.id))",
            {"workspace": wiki["workspace_id"], "key": RESEARCH_AGENT_KEY + wiki["workspace_id"]},
        ).fetchone()
        answer = {"instance_id": self.instance_id, "wiki_id": wiki["id"], "home_page_id": home,
                  "header": {"keeper_id": wiki["keeper_id"], "cadence": wiki["cadence"],
                             "approve_first": bool(wiki["approve_first"]), "last_run_ms": wiki["last_run_ms"], "recorded_last_week": recorded,
                             "research_agent_id": researcher["id"] if researcher else None,
                             "research_agent_name": researcher["name"] if researcher else None},
                  "partial": {}}
        sections = (
            ("open_questions", OPEN_QUESTIONS, params, _question_view),
            ("frontier", FRONTIER, params, dict),
            ("concepts", "SELECT p.id,p.name,p.topic_id" + RESEARCH_PAGES, dict(params, kind="concept"), dict),
            ("reading_list", "SELECT p.id,p.name,p.topic_id," + READING_FIELDS + RESEARCH_PAGES,
             dict(params, kind="source"), dict),
        )
        # Give each section room even when the preceding section has long source refs.
        section_bytes = (LIMITS["summary_utf8_bytes"] - 2048) // len(sections)
        for key, sql, bindings, project in sections:
            rows = db.execute(sql, bindings).fetchall()
            items, remaining = [], section_bytes
            for row in rows[:HOME_LIMIT]:
                item = project(row)
                remaining -= len(_json(item).encode("utf-8")) + 1
                if remaining <= 0:
                    break
                items.append(item)
            answer[key] = items
            answer["partial"][key] = len(items) < len(rows)
        return answer
