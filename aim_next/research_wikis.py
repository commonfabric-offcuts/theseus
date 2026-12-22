from __future__ import annotations

import json
import uuid

from . import wiki_cadence
from .contract import LIMITS, READABLE, Refusal, _identifier, _json
from .data_subjects import discussion_counts, fact_thread_counts
from .delivery import _now_ms
from .file_tags import FILE_AVAILABLE, FILE_CARRIER_VISIBLE
from .invite import name_key
from .knowledge import RECALL_READABLE, RESEARCH_UNAVAILABLE, _knowledge_text
from .message_edit import reading
from .removal import ACTIVE, VISIBLE as MESSAGE_NOT_UNSENT
from .whispers import VISIBLE
from .wiki_recording import require_page_recording, require_wiki_recording


QUESTION_SECTION = "Open questions"
WEEK_MS = 7 * 24 * 60 * 60 * 1000
HOME_LIMIT = 100

HOME_MEMBERSHIP = """
    FROM knowledge_wiki_pages member INDEXED BY knowledge_wiki_contents
    CROSS JOIN knowledge_pages p ON p.id=member.page_id
    {picture_join}
    WHERE member.wiki_id={wiki} AND member.position=0 AND p.workspace_id={workspace}
      AND p.kind='home' AND p.state='current'
    ORDER BY member.page_id LIMIT 1
"""
HOME_PAGE = "SELECT p.id " + HOME_MEMBERSHIP.format(wiki="?", workspace="?", picture_join="")
HOME_PAGE_WITH_PICTURE = (
    "SELECT p.id,p.workspace_id,p.state,picture.config AS picture_config "
    + HOME_MEMBERSHIP.format(wiki="?", workspace="?", picture_join="""
        LEFT JOIN knowledge_page_views picture
          ON picture.page_id=p.id AND picture.section='' AND picture.kind='picture'
    """)
)

# Count before pagination. Multiple current answers still fill just one slot.
QUESTION_COUNTS = """
    SELECT count(*) FILTER (WHERE EXISTS (
        SELECT 1 FROM knowledge_links link INDEXED BY knowledge_link_target
        CROSS JOIN knowledge_facts answer ON answer.id=link.fact_id
        WHERE link.target_kind='fact' AND link.target_id=q.id AND link.rel='answers'
          AND answer.workspace_id=w.workspace_id AND answer.kind<>'question' AND answer.state='current'
    )), count(*)
    FROM knowledge_wikis w
    CROSS JOIN knowledge_facts q INDEXED BY knowledge_page_facts
    WHERE w.id=:wiki AND w.mode='learns' AND w.state='current'
      AND q.about=(SELECT p.id """ + HOME_MEMBERSHIP.format(wiki="w.id", workspace="w.workspace_id", picture_join="") + """)
      AND q.state='current' AND q.section=:section AND q.workspace_id=w.workspace_id AND q.kind='question'
"""


def wiki_question_counts(db, wiki_id):
    answered, total = db.execute(QUESTION_COUNTS, {"wiki": wiki_id, "section": QUESTION_SECTION}).fetchone()
    return {"answered": answered, "total": total}


QUESTION_WIKIS = """
    SELECT wiki.* FROM knowledge_pages p
    CROSS JOIN knowledge_wiki_pages member INDEXED BY knowledge_wiki_pages_page ON member.page_id=p.id
    CROSS JOIN knowledge_wikis wiki ON wiki.id=member.wiki_id
    WHERE p.id=? AND p.workspace_id=? AND p.kind='home' AND p.state='current'
      AND member.position=0 AND wiki.workspace_id=p.workspace_id AND wiki.topic_id=p.topic_id
      AND wiki.mode='learns' AND wiki.state='current'
    LIMIT 2
"""

MESSAGE_NOT_HELD = """(NOT :agent OR NOT EXISTS (
    SELECT 1 FROM message_edit_sessions h WHERE h.message_id=m.id
      AND h.state='open' AND h.released_ms IS NULL AND h.renewed_ms>:hold_since
))"""

WIKI_DIGEST = """
    SELECT m.id,m.topic_id FROM message_data_subjects subject INDEXED BY message_data_subject_ref
    CROSS JOIN messages m ON m.id=subject.message_id
    WHERE subject.workspace_id=:workspace AND subject.kind='wiki' AND subject.ref=:wiki
      AND m.topic_id=:topic AND m.author_id=:researcher AND m.intent='ask' AND m.private_to IS NULL
      AND """ + ACTIVE + " AND " + MESSAGE_NOT_HELD + """
    ORDER BY m.seq DESC LIMIT 1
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
        WHERE m.id=s.ref AND """ + VISIBLE + " AND " + SOURCE_MESSAGE_READABLE + " AND " + MESSAGE_NOT_HELD + """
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

QUESTION_ROWS = """
    SELECT q.id,q.revision,q.subject,q.words,q.created_ms,q.topic_id FROM knowledge_facts q INDEXED BY knowledge_page_facts
    WHERE q.about=:home AND q.state='current' AND q.section=:section
      AND q.workspace_id=:workspace AND q.kind='question'
"""
QUESTION_ORDER = " ORDER BY created_ms DESC,id LIMIT :limit"


def _questions_after(selection):
    # The timestamp descends while IDs ascend. Seek both parts of a tie
    # with an equality range, then take the strictly older range.
    same_time = selection + " AND q.created_ms=:after AND q.id>:after_id" + QUESTION_ORDER
    older = selection + " AND q.created_ms<:after" + QUESTION_ORDER
    return f"SELECT * FROM ({same_time}) UNION ALL SELECT * FROM ({older})" + QUESTION_ORDER


# The first question keeps its original position when someone rewords it.
OPENING_QUESTION_ID = """
    WITH RECURSIVE saved AS MATERIALIZED (
        SELECT id,state,superseded_by,created_ms,pinned,rowid AS saved_order
        FROM knowledge_facts INDEXED BY knowledge_page_facts
        WHERE about=:home AND state IN ('current','superseded') AND section=:section
          AND workspace_id=:workspace AND kind='question'
    ), slots(id,created_ms,saved_order) AS (
        SELECT id,created_ms,saved_order FROM saved
        WHERE id NOT IN (SELECT superseded_by FROM saved
                          WHERE state='superseded' AND superseded_by IS NOT NULL)
        UNION ALL
        SELECT replacement.id,slot.created_ms,slot.saved_order
        FROM slots slot JOIN saved earlier ON earlier.id=slot.id
        JOIN saved replacement ON replacement.id=earlier.superseded_by
        WHERE earlier.state='superseded'
    )
    SELECT slot.id FROM slots slot JOIN saved question ON question.id=slot.id
    WHERE question.state='current'
    ORDER BY question.pinned DESC,slot.created_ms,slot.saved_order LIMIT 1
"""

RESEARCH_ANSWER_ID = """
    SELECT answer.id FROM knowledge_links link INDEXED BY knowledge_link_target
    CROSS JOIN knowledge_facts answer ON answer.id=link.fact_id
    WHERE link.target_kind='fact' AND link.target_id=q.id AND link.rel='answers'
      AND answer.workspace_id=:workspace AND answer.kind<>'question' AND answer.state IN ('current','wrong')
    ORDER BY answer.created_ms DESC,answer.id LIMIT 1
"""

QUESTION_DETAIL_COLUMNS = """
    SELECT q.*,a.id AS answer_id,a.revision AS answer_revision,a.subject AS answer_subject,
           a.words AS answer_words,a.state AS answer_state,
           (SELECT json_object('count',coalesce(max(readable_count),0),'preview',json_group_array(
                json_object('kind',kind,'ref',ref,'label',label,'revision',revision,
                            'line_start',line_start,'line_end',line_end,'carrier_id',carrier_id)))
            FROM (SELECT s.*,count(*) OVER () AS readable_count FROM (
                      SELECT s.*, """ + FILE_SOURCE_CARRIER + """ AS carrier_id
                      FROM knowledge_sources s WHERE s.fact_id=a.id
                  ) s WHERE """ + SOURCE_VISIBLE + """
                  ORDER BY s.kind,s.ref LIMIT 3)) AS sources,
           (SELECT json_object('id',m.id,'topic_id',m.topic_id) FROM knowledge_links link
            CROSS JOIN messages m ON m.id=link.target_id JOIN topics t ON t.id=m.topic_id
            JOIN workspaces w ON w.id=t.workspace_id
            WHERE link.fact_id=q.id AND link.rel='find_out' AND link.target_kind='dossier'
              AND m.private_to IS NULL AND """ + SOURCE_MESSAGE_READABLE + " AND " + MESSAGE_NOT_UNSENT + """
            ORDER BY m.seq DESC LIMIT 1) AS find_out
"""

QUESTION_DETAIL_ROWS = """
    FROM questions q
    LEFT JOIN knowledge_facts a ON a.id=(""" + RESEARCH_ANSWER_ID + """)
    ORDER BY q.created_ms DESC,q.id
"""

QUESTION_DETAILS = QUESTION_DETAIL_COLUMNS + QUESTION_DETAIL_ROWS
OPEN_QUESTIONS = "WITH questions AS MATERIALIZED (" + QUESTION_ROWS + QUESTION_ORDER + ")" + QUESTION_DETAILS
OPEN_QUESTIONS_AFTER = "WITH questions AS MATERIALIZED (" + _questions_after(QUESTION_ROWS) + ")" + QUESTION_DETAILS

# Follow only rewordings within this Home. A replacement occupies its original
# question's slot even when it is newer than the newest page of questions.
# Select the slot from metadata and then fetch only the winning question's prose.
OPENING_QUESTION = """
    WITH RECURSIVE saved_questions AS MATERIALIZED (
        SELECT fact.id,fact.state,fact.superseded_by,fact.created_ms,fact.pinned,fact.rowid AS saved_order
        FROM knowledge_facts fact INDEXED BY knowledge_page_facts
        WHERE fact.about=:home AND fact.state IN ('current','superseded') AND fact.section=:section
          AND fact.workspace_id=:workspace AND fact.kind='question'
    ), slots(id,created_ms,root_order) AS (
        SELECT id,created_ms,saved_order FROM saved_questions
        WHERE id NOT IN (SELECT superseded_by FROM saved_questions
                          WHERE state='superseded' AND superseded_by IS NOT NULL)
        UNION ALL
        SELECT replacement.id,slot.created_ms,slot.root_order
        FROM slots slot JOIN saved_questions earlier ON earlier.id=slot.id
        JOIN saved_questions replacement ON replacement.id=earlier.superseded_by
        WHERE earlier.state='superseded'
    ), opening_slot AS MATERIALIZED (
        SELECT slot.id,slot.root_order FROM slots slot
        JOIN saved_questions saved ON saved.id=slot.id AND saved.state='current'
        ORDER BY saved.pinned DESC,slot.created_ms,slot.root_order LIMIT 1
    ), questions AS MATERIALIZED (
        SELECT opening.id,opening.revision,opening.subject,opening.words,opening.created_ms,opening.topic_id,slot.root_order
        FROM opening_slot slot CROSS JOIN knowledge_facts opening ON opening.id=slot.id
    )
""" + QUESTION_DETAIL_COLUMNS + """,
    coalesce((SELECT h.at_ms FROM knowledge_history h INDEXED BY knowledge_history_target
              WHERE h.target_kind='fact' AND h.target_id=a.id AND h.workspace_id=:workspace
                AND (h.act IN ('added','recorded') OR (
                    h.act='linked' AND json_extract(h.detail,'$.rel')='answers'
                    AND json_extract(h.detail,'$.target_kind')='fact'
                    AND json_extract(h.detail,'$.target_id') IN (SELECT id FROM slots WHERE root_order=q.root_order)
                ))
              ORDER BY h.at_ms DESC LIMIT 1), a.created_ms) AS answer_recorded_ms
""" + QUESTION_DETAIL_ROWS

FRONTIER_ROWS = """
    SELECT q.id,q.revision,q.subject,q.words,q.why,q.created_ms FROM knowledge_facts q INDEXED BY knowledge_page_facts
    WHERE q.about=:home AND q.state='proposed' AND q.section=:section
      AND q.workspace_id=:workspace AND q.kind='question'
      AND EXISTS (SELECT 1 FROM knowledge_links l WHERE l.fact_id=q.id AND l.rel='proposed_for'
                  AND l.target_kind='wiki' AND l.target_id=:wiki)
"""
FRONTIER = FRONTIER_ROWS + QUESTION_ORDER
FRONTIER_AFTER = _questions_after(FRONTIER_ROWS)

PAGE_ROWS = (
    " FROM knowledge_wiki_pages member INDEXED BY knowledge_wiki_contents "
    "CROSS JOIN knowledge_pages p ON p.id=member.page_id CROSS JOIN workspaces w ON w.id=p.workspace_id "
    "WHERE member.wiki_id=:wiki AND p.kind=:kind AND p.state='current' AND " + RECALL_READABLE
)
PAGE_ORDER = " ORDER BY member.position,member.page_id LIMIT :limit"
RESEARCH_PAGES = PAGE_ROWS + PAGE_ORDER
RESEARCH_PAGES_AFTER = PAGE_ROWS + " AND (member.position,member.page_id) > (:after,:after_id)" + PAGE_ORDER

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
    item = {key: row[key] for key in ("id", "revision", "subject", "words", "topic_id")}
    answer = None
    if row["answer_id"] is not None:
        sources = []
        readable = json.loads(row["sources"])
        for number, source in enumerate(readable["preview"], 1):
            carrier = source.pop("carrier_id")
            item_source = {key: value for key, value in source.items() if value is not None}
            if carrier:
                item_source["source_ref"] = {"kind": "message", "id": carrier}
            sources.append(dict(item_source, number=number))
        answer = {"id": row["answer_id"], "revision": row["answer_revision"], "subject": row["answer_subject"],
                  "words": row["answer_words"], "state": row["answer_state"],
                  "source_count": readable["count"], "sources": sources}
    dossier = json.loads(row["find_out"]) if row["find_out"] else None
    status = ("contested" if row["answer_state"] == "wrong" else "answered" if answer else
              "in_progress" if dossier else "open")
    return dict(item, answer=answer, find_out=dossier, status=status)


CONCEPT_COLUMNS = "SELECT p.id,p.name,p.topic_id,member.position"
SOURCE_COLUMNS = CONCEPT_COLUMNS + "," + READING_FIELDS
RESEARCH_SECTIONS = {
    "open_questions": (OPEN_QUESTIONS, OPEN_QUESTIONS_AFTER, "created_ms", None),
    "frontier": (FRONTIER, FRONTIER_AFTER, "created_ms", None),
    "concepts": (CONCEPT_COLUMNS + RESEARCH_PAGES, CONCEPT_COLUMNS + RESEARCH_PAGES_AFTER, "position", "concept"),
    "reading_list": (SOURCE_COLUMNS + RESEARCH_PAGES, SOURCE_COLUMNS + RESEARCH_PAGES_AFTER, "position", "source"),
}


def _research_after(wiki_id, section, cursor):
    if section is not None and (not isinstance(section, str) or section not in RESEARCH_SECTIONS):
        raise Refusal("INVALID_ARGUMENT", "Choose a Research Home section")
    if cursor is None:
        return None, None
    if (not isinstance(cursor, list) or len(cursor) != 4 or section is None
            or cursor[:2] != [wiki_id, section]):
        raise Refusal("INVALID_ARGUMENT", "Use a cursor from this Wiki and section")
    order, item_id = cursor[2:]
    if order is None and item_id is None:
        # A first row too large for the shared Home budget starts a full section page.
        return None, None
    if type(order) is not int or not -(2**63) <= order < 2**63:
        raise Refusal("INVALID_ARGUMENT", "Use a cursor from this Wiki and section")
    return order, _identifier(item_id, "cursor item")


class ResearchWikis:
    def _research_wiki(self, db, actor, wiki_id, *, include_schedule=False):
        wiki = self._wiki(db, actor, wiki_id, include_schedule=include_schedule)
        if wiki["mode"] != "learns":
            raise Refusal("WIKI_MODE", "Choose a Wiki that learns")
        return wiki

    @staticmethod
    def _research_home(db, wiki):
        row = db.execute(HOME_PAGE, (wiki["id"], wiki["workspace_id"])).fetchone()
        return row["id"] if row else None

    def _ensure_research_home(self, db, wiki, now, *, question_author=None):
        home = self._research_home(db, wiki)
        if home is not None:
            if question_author is not None:
                require_page_recording(db, question_author, home)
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
        topic = self._wiki_topic(db, actor, wiki["topic_id"])
        now = _now_ms()
        require_wiki_recording(db, actor, wiki)
        home, affected = self._ensure_research_home(db, wiki, now, question_author=actor)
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
        receipt, changes = self._tell_keeper_when_questions_are_saved(
            db, actor, envelope["operation_id"], topic, wiki,
        )
        result = {"wiki_id": wiki["id"], "home_page_id": home, "facts": facts}
        if receipt is not None:
            result["keeper_tell"] = receipt
        return result, affected + changes

    def _research_question(self, db, actor, workspace, envelope):
        question = self._knowledge_fact(db, actor, envelope["args"]["question_id"])
        invalid = Refusal("INVALID_ARGUMENT", "Choose a recorded Research Home question in this outcome")
        if (question["workspace_id"] != workspace or question["state"] != "current"
                or question["kind"] != "question" or question["section"] != QUESTION_SECTION):
            raise invalid
        wikis = db.execute(QUESTION_WIKIS, (question["about"], workspace)).fetchall()
        if len(wikis) != 1 or self._research_home(db, wikis[0]) != question["about"]:
            raise invalid
        wiki = wikis[0]

        # Establish whether a link exists before checking the keeper’s availability.
        # An unsent opening no longer represents a readable Find out dossier.
        # A live link still prevents duplicates when the requester cannot read it.
        existing = db.execute(
            "SELECT m.id,m.topic_id FROM knowledge_links link "
            "CROSS JOIN messages m ON m.id=link.target_id "
            "WHERE link.fact_id=? AND link.rel='find_out' AND link.target_kind='dossier' "
            "AND m.private_to IS NULL AND " + MESSAGE_NOT_UNSENT + " ORDER BY m.seq DESC LIMIT 1",
            (question["id"],),
        ).fetchone()
        if existing is not None:
            self._message_access(db, actor, existing["id"])
            return {"message_id": existing["id"], "topic": {"id": existing["topic_id"]}}, []

        researcher = self._wiki_researcher(db, wiki)
        if researcher is None or researcher["id"] == actor:
            raise Refusal("FORBIDDEN", RESEARCH_UNAVAILABLE)
        words = db.execute("SELECT words FROM knowledge_facts WHERE id=?", (question["id"],)).fetchone()[0]
        if wiki["approve_first"]:
            record = (f"Offer the answer with `know propose {wiki['id']} TOPIC --answers {question['id']} …`. "
                      "Use this Find out topic and cite your findings reply. The person can record the offer.")
        else:
            record = f"Link the current answer with `know link ANSWER --answers {question['id']}`."
        instructions = (
            f"Research this recorded question for Wiki {wiki['id']}. Reply here with sourced findings. "
            f"{record} After you record changes to Wiki pages, start your update with the "
            "number of updated pages and link each one using "
            f"`[Page name](?topic={wiki['topic_id']}&wiki={wiki['id']}&page=PAGE_ID)`."
        )
        result, affected = self._open_research_dossier(
            db, actor, envelope["operation_id"], workspace, researcher["id"], words, instructions,
            "The Wiki question has a sourced answer or a record of what is still open.",
        )
        dossier = result["message_id"]
        _, linked = self._command_knowledge_link(db, actor, {
            **envelope,
            "target": {"fact_id": question["id"]},
            "expected": {"fact_revision": question["revision"]},
            "args": {"rel": "find_out", "target_kind": "dossier", "target_id": dossier},
        })
        return {"message_id": dossier, "topic": {"id": result["topic"]["id"]}}, affected + linked

    def _research_header(self, db, wiki, params):
        researcher = self._wiki_researcher(db, wiki)
        researcher_id = researcher["id"] if researcher is not None else None
        keeper_id = wiki["keeper_id"]
        recorded_by = keeper_id if keeper_id is not None else researcher_id
        recorded = db.execute(RECORDED_BY_KEEPER, dict(params, keeper=recorded_by)).fetchone()[0]
        digest = None
        if researcher_id is not None:
            row = db.execute(WIKI_DIGEST, dict(params, researcher=researcher_id, topic=wiki["topic_id"])).fetchone()
            if row is not None:
                digest = dict(row)
        schedule = json.loads(wiki["cadence_schedule"] or "{}")
        return {"keeper_id": keeper_id, "cadence": wiki_cadence.effective_cadence(wiki),
                "approve_first": bool(wiki["approve_first"]), "last_run_ms": wiki["last_run_ms"],
                "next_due_ms": schedule.get("next_due_ms"), "paused_ms": schedule.get("paused_ms"),
                "question_counts": wiki_question_counts(db, wiki["id"]),
                "recorded_last_week": recorded, "research_agent_id": researcher_id,
                "research_agent_name": researcher["name"] if researcher else None, "digest": digest,
                "keeper_tell": self._wiki_keeper_tell_projection(db, wiki)}

    def _view_knowledge_wiki_check(self, db, actor, args):
        wiki = self._wiki(db, actor, args.get("wiki_id"))
        result = {"instance_id": self.instance_id, "wiki_id": wiki["id"], "purpose": wiki["mode"],
                  "opening_answer": None}
        if wiki["mode"] != "learns":
            return result
        home = self._research_home(db, wiki)
        if home is None:
            return result
        row = db.execute(
            "WITH opening AS (" + OPENING_QUESTION_ID + ") "
            "SELECT q.id AS question_id,a.id AS answer_id,a.words FROM opening q "
            "LEFT JOIN knowledge_facts a ON a.id=(" + RESEARCH_ANSWER_ID + ")",
            {"home": home, "section": QUESTION_SECTION, "workspace": wiki["workspace_id"]},
        ).fetchone()
        if row is not None:
            limit = 160
            words = row["words"]
            length = len(words.replace("\r", "\n").partition("\n")[0]) if words is not None else None
            result["opening_answer"] = {"question_id": row["question_id"], "fact_id": row["answer_id"],
                                        "first_line_characters": length, "limit": limit,
                                        "fits": length is not None and 0 < length <= limit}
        return result

    def _view_knowledge_research(self, db, actor, args):
        section = args.get("section")
        wiki = self._research_wiki(db, actor, args.get("wiki_id"), include_schedule=section is None)
        after, after_id = _research_after(wiki["id"], section, args.get("cursor"))
        sections = RESEARCH_SECTIONS if section is None else {section: RESEARCH_SECTIONS[section]}
        answer = {"instance_id": self.instance_id, "wiki_id": wiki["id"], "partial": {}, "next_cursor": {}}
        params = {"wiki": wiki["id"], "workspace": wiki["workspace_id"], "actor": actor, "section": QUESTION_SECTION,
                  "limit": HOME_LIMIT + 1, "after": after, "after_id": after_id}
        if section is None:
            home = db.execute(HOME_PAGE_WITH_PICTURE, (wiki["id"], wiki["workspace_id"])).fetchone()
            params["home"] = answer["home_page_id"] = home["id"] if home else None
        elif section in ("open_questions", "frontier"):
            params["home"] = answer["home_page_id"] = self._research_home(db, wiki)
        if section is None or section == "open_questions":
            current = reading.get()
            now = current.now if current else _now_ms()
            params["hold_since"] = now - LIMITS["edit_hold_ms"]
            params["agent"] = self._actor(db, actor)["kind"] == "agent"
        opening = None
        if section is None:
            answer["header"] = self._research_header(
                db, wiki, dict(params, since=_now_ms() - WEEK_MS))
            if home is not None and home["picture_config"] is not None:
                answer.update(self._page_picture(db, actor, home, wiki["id"], config=home["picture_config"]))
            if params["home"] is not None:
                row = db.execute(OPENING_QUESTION, params).fetchone()
                if row is not None:
                    opening = _question_view(row)
                    if opening["answer"] is not None:
                        opening["answer"]["recorded_ms"] = row["answer_recorded_ms"]
            answer["opening_question"] = opening
        question_rows, counts, messages, unread = [], {}, {}, {}
        if "open_questions" in sections:
            sql = OPEN_QUESTIONS_AFTER if after_id is not None else OPEN_QUESTIONS
            question_rows = db.execute(sql, params).fetchall()
            refs = [row["id"] for row in question_rows[:HOME_LIMIT]]
            if opening is not None and opening["id"] not in refs:
                refs.append(opening["id"])
            counts = fact_thread_counts(db, actor, wiki["workspace_id"], refs)
            messages, unread = discussion_counts(db, actor, wiki["topic_id"], wiki["workspace_id"], "fact", refs)
            if opening is not None:
                opening.update(thread_count=counts.get(opening["id"], 0),
                               message_count=messages.get(opening["id"], 0), unread_count=unread.get(opening["id"], 0))
        # Count the real envelope before dividing space among its sections,
        # then account for each section's actual continuation as it grows.
        for key in sections:
            answer[key] = []
            answer["partial"][key] = False
            answer["next_cursor"][key] = None
        envelope_bytes = len(_json(answer).encode("utf-8"))
        section_bytes = (LIMITS["summary_utf8_bytes"] - envelope_bytes) // len(sections)
        for key, (first_sql, after_sql, order_key, kind) in sections.items():
            sql = after_sql if after_id is not None else first_sql
            rows = question_rows if key == "open_questions" else db.execute(sql, dict(params, kind=kind)).fetchall()
            items, remaining = answer[key], section_bytes
            position = [wiki["id"], key, after, after_id]
            for row in rows[:HOME_LIMIT]:
                if key == "open_questions":
                    item = _question_view(row)
                    item.update(thread_count=counts.get(row["id"], 0),
                                message_count=messages.get(row["id"], 0), unread_count=unread.get(row["id"], 0))
                else:
                    item = {name: value for name, value in dict(row).items() if name != order_key}
                size = len(_json(item).encode("utf-8")) + bool(items)
                candidate_cursor = [wiki["id"], key, row[order_key], row["id"]]
                cursor_bytes = len(_json(candidate_cursor).encode("utf-8")) - len("null")
                if size + cursor_bytes > remaining:
                    break
                remaining -= size
                items.append(item)
                position = candidate_cursor
            if len(items) < len(rows):
                answer["partial"][key] = True
                answer["next_cursor"][key] = position
        return answer
