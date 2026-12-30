from __future__ import annotations

import json
import sqlite3
import time

from . import knowledge_pages
from .contract import LIMITS, Refusal, _bounded_page, _identifier, _json, _page_size, _revision
from .delivery import _now_ms
from .dossier_attachment_titles import AttachmentTitles, wordless_sql
from .dossier_feed import dossier_title
from .invite import name_key
from .knowledge import RECALL_SECONDS, _knowledge_names, _knowledge_text
from .for_you_wiki_deadlines import COMMENT_FIELD, queue_deadline_notices
from .knowledge_pages import _label, wiki_record_sections, wiki_value_condition, wiki_value_slot
from .message_edit import current_words, is_held, reading, revision, withheld, words
from .withdrawal import OWN_WITHDRAWN_ASK
from .research_wikis import QUESTION_SECTION
from .search_query import match_expression
from .stacks import MEMBERS, StackRoots
from .wiki_fact_links import PAGE_HAS_FACT_LINK
from .wiki_notes import NOTE_PASSAGE_FIELDS, NOTE_SCOPE, NOTE_SOURCES, WikiNoteExcerpts


RECORD_LIMIT = 25
PROPOSAL_LINK = "link.target_kind='wiki' AND link.target_id=:wiki AND link.rel='proposed_for'"
PROPOSED_PAGE_JOIN = """
    LEFT JOIN knowledge_links spec ON spec.fact_id=f.id AND spec.rel='proposed_page'
        AND spec.target_kind='page_spec' AND f.about IS NULL
"""
PAGE_BY_NAME = """(SELECT p.id FROM knowledge_pages p INDEXED BY knowledge_page_name
    CROSS JOIN knowledge_wiki_pages membership ON membership.wiki_id=:wiki AND membership.page_id=p.id
    WHERE p.workspace_id={workspace} AND p.name_key={name}
    AND p.kind={kind} AND p.state='current'
    ORDER BY p.id LIMIT 1)"""
MATCHING_PAGE = PAGE_BY_NAME.format(workspace="f.workspace_id", name="json_extract(spec.target_id,'$.name_key')",
                                    kind="json_extract(spec.target_id,'$.kind')")
PROPOSAL_PAGE_ID = "coalesce(f.about,CASE WHEN spec.target_id IS NOT NULL THEN " + MATCHING_PAGE + " END)"
NO_NAMED_PAGES = " AND spec.target_id IS NULL"
PROPOSAL_COUNTS = ("SELECT count(*),count(DISTINCT CASE WHEN spec.target_id IS NOT NULL AND "
                   + MATCHING_PAGE + " IS NULL THEN json_array(json_extract(spec.target_id,'$.name_key'),"
                   "json_extract(spec.target_id,'$.kind')) END)")
PROPOSAL_PAGE_ACCESS = """
    AND (f.about IS NULL OR EXISTS (SELECT 1 FROM knowledge_pages p
        JOIN workspaces origin ON origin.id=p.workspace_id WHERE p.id=f.about
        AND (origin.owner_id=:actor OR EXISTS (
             SELECT 1 FROM workspace_members member WHERE member.workspace_id=origin.id AND member.actor_id=:actor))))
"""
PROPOSAL_JOINS = " CROSS JOIN knowledge_links link ON link.fact_id=f.id" + PROPOSED_PAGE_JOIN
PROPOSAL_FILTER = " AND f.state=:state AND " + PROPOSAL_LINK + PROPOSAL_PAGE_ACCESS
# Start at the requested state so recorded history cannot lengthen the open queue scan.
PROPOSAL_FROM = (" FROM knowledge_facts f INDEXED BY knowledge_workspace_recent"
                 + PROPOSAL_JOINS + " WHERE f.workspace_id=:workspace" + PROPOSAL_FILTER)
PLACED_PROPOSAL_FILTER = (
    PROPOSAL_JOINS
    + " WHERE f.about=:page AND f.workspace_id=:workspace"
    + " AND f.kind='fact' AND f.field IS NOT NULL AND f.section IS NOT NULL" + PROPOSAL_FILTER
)
PLACED_PROPOSALS = " FROM knowledge_facts f INDEXED BY knowledge_page_facts" + PLACED_PROPOSAL_FILTER
PAGE_REQUEST_PROPOSALS = """
    AND EXISTS (
        SELECT 1 FROM messages request
        JOIN message_data_subjects page ON page.message_id=request.id
            AND page.kind='page' AND page.ref=:request_page
        JOIN message_data_subjects wiki ON wiki.message_id=request.id
            AND wiki.kind='wiki' AND wiki.ref=:wiki
        WHERE request.id=f.dossier_id AND request.topic_id=:request_topic
          AND request.private_to IS NULL
          AND NOT EXISTS (SELECT 1 FROM message_removals removed WHERE removed.message_id=request.id)
          AND (:request_held_after IS NULL OR NOT EXISTS (
              SELECT 1 FROM message_edit_sessions h WHERE h.message_id=request.id
              AND h.state='open' AND h.released_ms IS NULL AND h.renewed_ms>:request_held_after))
    )
"""
NOTES_PROPOSAL_FROM = NOTE_SOURCES + PROPOSAL_JOINS + " WHERE " + NOTE_SCOPE + PROPOSAL_FILTER
NOTES_SET_ASIDE_SEARCH = """
    AND EXISTS (SELECT 1 FROM search_documents d INDEXED BY search_document_source
        CROSS JOIN search_fts
        WHERE d.source='knowledge_set_aside' AND d.source_id=f.id AND d.scope_id=f.topic_id
        AND search_fts.rowid=d.id AND search_fts MATCH :expression)
"""
PROPOSAL_ORDER = " ORDER BY f.created_ms DESC,f.id LIMIT :limit"
PROPOSAL_AFTER = " AND f.created_ms<=:created_ms AND (f.created_ms<:created_ms OR f.id>:fact_id)"
AGENT_SET_ASIDE = """EXISTS (SELECT 1 FROM knowledge_links marker
    WHERE marker.fact_id=f.id AND marker.rel='set_aside_by' AND marker.target_kind='actor'
    AND marker.target_id=f.author_id)"""
DOSSIER_PROPOSALS = " AND f.dossier_id IN (SELECT id FROM members)"
TABLE_PROPOSALS = """ AND EXISTS (SELECT 1 FROM knowledge_links offer
    WHERE offer.fact_id=f.id AND offer.rel='offered_for' AND offer.target_kind='page_view'
    AND offer.target_id=:table)"""
SET_ASIDE_FROM = """
    FROM search_fts CROSS JOIN search_documents d ON d.id=search_fts.rowid
    CROSS JOIN knowledge_facts f ON f.id=d.source_id AND f.topic_id=d.scope_id
    CROSS JOIN knowledge_links link ON link.fact_id=f.id
""" + PROPOSED_PAGE_JOIN + """
    WHERE search_fts MATCH :expression AND d.source='knowledge_set_aside'
      AND f.workspace_id=:workspace AND f.state=:state AND
""" + PROPOSAL_LINK + PROPOSAL_PAGE_ACCESS
BATCH_FACTS = """
    SELECT f.id,f.workspace_id,f.topic_id,f.revision,f.state,f.about,f.field,f.kind,f.section,f.subject,f.value,f.superseded_by,f.date_ms,
           answer.target_id AS answer_target,
           link.fact_id IS NOT NULL AS in_wiki, spec.target_id AS page_spec,
           CASE WHEN spec.target_id IS NOT NULL THEN
""" + MATCHING_PAGE + """ END AS named_page
    FROM knowledge_facts f
    LEFT JOIN knowledge_links link ON link.fact_id=f.id AND link.rel='proposed_for'
        AND link.target_kind='wiki' AND link.target_id=:wiki
    LEFT JOIN knowledge_links answer ON answer.fact_id=f.id AND answer.rel='proposed_answer' AND answer.target_kind='fact'
""" + PROPOSED_PAGE_JOIN + """
    WHERE f.id IN (SELECT value FROM json_each(:ids))
"""
PROPOSED_ANSWER = """(SELECT json_object('fact_id',q.id,'words',q.words)
    FROM knowledge_links answer CROSS JOIN knowledge_facts q ON q.id=answer.target_id
    WHERE answer.fact_id=f.id AND answer.rel='proposed_answer' AND answer.target_kind='fact'
    AND q.workspace_id=f.workspace_id AND q.kind='question' AND q.state='current')"""
FRONTIER_QUESTION = """
    f.kind='question' AND f.section=:question_section AND EXISTS (
        SELECT 1 FROM knowledge_wiki_pages m
        JOIN knowledge_wikis w ON w.id=m.wiki_id
        JOIN knowledge_pages home ON home.id=m.page_id
        WHERE m.page_id=f.about AND m.position=0 AND home.kind='home' AND home.state='current'
        AND w.workspace_id=f.workspace_id AND w.mode='learns' AND w.state='current'
    )
"""
MOVE_SOURCES = """
    SELECT l.fact_id AS proposal_id,l.target_id AS original_id,f.id,f.topic_id,f.revision,
           f.state,f.kind,f.about,f.field,f.section,f.subject,f.value,p.name AS page_title,
           coalesce(k.name,f.field) AS field_title, (
""" + FRONTIER_QUESTION + """) AS frontier
    FROM knowledge_links l
    LEFT JOIN knowledge_facts f ON f.id=l.target_id AND f.workspace_id=:workspace
    LEFT JOIN knowledge_pages p ON p.id=f.about AND p.workspace_id=:workspace
    LEFT JOIN knowledge_fields k ON k.topic_id=p.topic_id AND k.name_key=f.field
    WHERE l.fact_id IN (SELECT value FROM json_each(:ids)) AND l.rel='moves' AND l.target_kind='fact'
"""
RETIRE_EMPTY_RECORDED_PAGES = """
    UPDATE knowledge_pages AS p SET state='retired'
    WHERE p.id IN (SELECT value FROM json_each(:ids)) AND p.workspace_id=:workspace
    AND p.state='current' AND p.notes_page_id IS NULL
    AND EXISTS (SELECT 1 FROM knowledge_wiki_pages WHERE page_id=p.id AND wiki_id=:wiki)
    AND NOT EXISTS (SELECT 1 FROM knowledge_wiki_pages WHERE page_id=p.id AND wiki_id!=:wiki)
    AND NOT EXISTS (SELECT 1 FROM knowledge_facts WHERE about=p.id)
    AND NOT EXISTS (""" + PAGE_HAS_FACT_LINK.format(page="p.id") + """)
    RETURNING id
"""


class WikiProposals:
    def _proposal_wiki(self, db, actor, wiki_id, *, writer_kind=None):
        wiki = db.execute(
            "SELECT id,workspace_id,topic_id,last_run_ms,mode,keeper_id,approve_first,name "
            "FROM knowledge_wikis WHERE id=? AND state='current'",
            (_identifier(wiki_id, "wiki_id"),),
        ).fetchone()
        if wiki is None:
            raise Refusal("FORBIDDEN", "No permission for this wiki")
        self._workspace(db, actor, wiki["workspace_id"])
        if writer_kind is not None and self._actor(db, actor)["kind"] != writer_kind:
            raise Refusal("FORBIDDEN", "Agents propose Wiki facts and people decide what to record")
        return wiki

    def _proposal_page(self, db, actor, wiki, page_id):
        page = self._wiki_page(db, actor, page_id, checked_workspace=wiki["workspace_id"])
        if (page["workspace_id"] != wiki["workspace_id"] or page["state"] != "current"
                or not db.execute("SELECT 1 FROM knowledge_wiki_pages WHERE wiki_id=? AND page_id=?",
                                  (wiki["id"], page["id"])).fetchone()):
            raise Refusal("PAGE_STATE", "Choose a current page in this Wiki")
        return page

    def _proposal_source(self, db, actor, topic, source):
        if not isinstance(source, dict) or not {"kind", "ref"} <= source.keys():
            raise Refusal("INVALID_ARGUMENT", "Give a source message or an exact Notebook passage")
        kind = source["kind"]
        ref = _identifier(source["ref"], "source ref")
        if kind == "message" and set(source) == {"kind", "ref"}:
            message, _ = self._acted_message(db, actor, {"message_id": ref}, topic=topic)
            if message["private_to"] is not None:
                raise Refusal("FORBIDDEN", "A Wiki proposal needs a public source")
            dossier = StackRoots(db, actor).root(ref)
            return kind, ref, dossier, None
        if kind != "page" or set(source) != {"kind", "ref", "revision", "line_start", "line_end"}:
            raise Refusal("INVALID_ARGUMENT", "Give a source message or an exact Notebook passage")
        revision = source["revision"]
        start, end = source["line_start"], source["line_end"]
        if (type(revision) is not int or not 1 <= revision < 2**63 or type(start) is not int
                or type(end) is not int or not 1 <= start <= end):
            raise Refusal("INVALID_ARGUMENT", "Give a positive revision and an inclusive line range")
        saved = self._memory_source(db, actor, {"kind": "memory", "id": ref, "revision": revision}, published=True)
        scope = saved["owner_scope"]
        workspace = scope["id"] if scope["kind"] == "workspace" else self._topic(db, actor, scope["id"])["workspace_id"]
        if workspace != topic["workspace_id"] or saved["withheld"]:
            raise Refusal("FORBIDDEN", "Choose a saved Notebook passage in the Wiki outcome")
        if end > len(saved["body"].splitlines()):
            raise Refusal("INVALID_ARGUMENT", "The line range is outside the saved Notebook revision")
        return kind, ref, None, (revision, start, end)

    def _proposed_placement(self, db, actor, wiki, placement):
        if placement is None:
            return (None, None, None, None), None
        required = {"field", "section"}
        targets = {"page_id", "new_page"}
        if (not isinstance(placement, dict) or required - placement.keys()
                or len(targets & placement.keys()) != 1 or placement.keys() - required - targets - {"value"}):
            raise Refusal("INVALID_ARGUMENT", "A proposal placement names a page, field and section")
        page_id, spec = None, None
        if "page_id" in placement:
            page_id = self._proposal_page(db, actor, wiki, placement["page_id"])["id"]
        else:
            raw = placement["new_page"]
            if not isinstance(raw, dict) or set(raw) != {"name", "kind"}:
                raise Refusal("INVALID_ARGUMENT", "Give the new Wiki page's name and kind")
            name, kind = _label(raw["name"], "Name"), _label(raw["kind"], "Kind")
            spec = {"name": name, "name_key": name_key(name), "kind": kind}
        field = _label(placement["field"], "Field")
        section = _label(placement["section"], "Section")
        value = placement.get("value")
        return (page_id, field, section, _knowledge_text(value, "Field value") if value is not None else None), spec

    def _command_knowledge_propose(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        fact_kind = args.get("kind", "fact")
        required = {"why", "source"} | ({"move"} if fact_kind == "move" else {"subject", "words"})
        optional = {"placement", "date_ms", "task", "kind", "aside", "answers", "offered_for", "names", "new_wiki"}
        if set(target) != {"wiki_id", "topic_id"} or required - args.keys() or args.keys() - required - optional:
            raise Refusal("INVALID_ARGUMENT", "Give a Wiki, origin topic, fact words, why, and source")
        if "date_ms" in args and (fact_kind != "fact" or "task" in args):
            raise Refusal("INVALID_ARGUMENT", "Give date_ms for an ordinary fact or inside a task")
        date_ms = knowledge_pages._wiki_date(args.get("date_ms"))
        wiki = self._proposal_wiki(db, actor, target["wiki_id"], writer_kind="agent")
        topic = self._topic(db, actor, target["topic_id"])
        if topic["workspace_id"] != wiki["workspace_id"]:
            raise Refusal("INVALID_ARGUMENT", "Choose an origin topic in the Wiki outcome")
        if "new_wiki" in args and (
            fact_kind != "fact" or args.keys() & {"placement", "task", "aside", "answers", "offered_for"}
        ):
            raise Refusal("INVALID_ARGUMENT", "A new Wiki suggestion needs a plain fact without a placement,"
                         " task, set-aside reason, answer or Table offer")
        table_key = None
        if "offered_for" in args:
            page, section, _ = self._wiki_table_scope(db, actor, wiki, args["offered_for"])
            table_key = _json([page["id"], section])
        why = args["why"]
        if not isinstance(why, str) or not why.strip() or len(why) > 60:
            raise Refusal("INVALID_ARGUMENT", "Give a nonblank reason within 60 characters")
        original_id, original_kind = None, fact_kind
        if fact_kind == "move":
            move = args["move"]
            if not isinstance(move, dict) or set(move) != {"fact_id"}:
                raise Refusal("INVALID_ARGUMENT", "Name the current fact to move")
            original_id = _identifier(move["fact_id"], "fact_id")
            original = db.execute(
                "SELECT f.subject,f.words,f.state,f.kind,(" + FRONTIER_QUESTION + ") AS frontier "
                "FROM knowledge_facts f WHERE f.id=:fact AND f.workspace_id=:workspace",
                {"fact": original_id, "workspace": wiki["workspace_id"], "question_section": QUESTION_SECTION},
            ).fetchone()
            if original is None:
                raise Refusal("FORBIDDEN", "Choose a fact in this Wiki's outcome")
            if original["state"] != "current":
                raise Refusal("FACT_STATE", "Choose a current fact to move")
            if original["frontier"]:
                raise Refusal("FACT_STATE", "Keep Frontier questions on the research Wiki's Home page")
            subject, words = original["subject"], original["words"]
            original_kind = original["kind"]
        else:
            subject = _knowledge_text(args["subject"], "Subject", required=True)
            words = _knowledge_text(args["words"], "Fact words", required=True)
        answer_id = None
        if "answers" in args:
            answers = args["answers"]
            if original_kind == "question" or not isinstance(answers, dict) or set(answers) != {"fact_id"}:
                raise Refusal("INVALID_ARGUMENT", "Name an open question this fact answers")
            question = self._knowledge_fact(db, actor, answers["fact_id"])
            if question["workspace_id"] != wiki["workspace_id"]:
                raise Refusal("FORBIDDEN", "An answer and its question must be in the same outcome")
            if question["kind"] != "question" or question["state"] != "current":
                raise Refusal("FACT_STATE", "An answer needs a current question")
            answer_id = question["id"]
        aside_reason = _knowledge_text(args["aside"], "Set-aside reason", required=True) if "aside" in args else None
        names = _knowledge_names(args.get("names", []))
        state = "set_aside" if aside_reason is not None else "proposed"
        kind, ref, dossier, passage = self._proposal_source(db, actor, topic, args["source"])
        now = _now_ms()
        affected = []
        page_spec = suggestion = None
        if "new_wiki" in args:
            suggestion = self._wiki_suggestion_for_proposal(db, wiki, args["new_wiki"])
            state = "suggested"
            placement = (None, None, None, None)
        elif fact_kind == "question" and (wiki["mode"] == "learns" or "placement" not in args):
            if args.keys() & {"placement", "task", "offered_for"}:
                raise Refusal("INVALID_ARGUMENT", "A Frontier question belongs on the Wiki Home page")
            wiki = self._research_wiki(db, actor, wiki["id"])
            researcher = self._wiki_researcher(db, wiki)
            if researcher is None or researcher["id"] != actor:
                raise Refusal("FORBIDDEN", "Only this Wiki’s research agent can propose Frontier questions")
            home, affected = self._ensure_research_home(db, wiki, now)
            placement = (home, None, QUESTION_SECTION, None)
        elif fact_kind in ("question", "move"):
            placement, page_spec = self._keeps_offer_placement(db, actor, wiki, args)
        elif fact_kind == "fact":
            placement, page_spec = self._proposed_placement(db, actor, wiki, args.get("placement"))
        else:
            raise Refusal("INVALID_ARGUMENT", "Choose a fact, a question or a move")
        if "task" in args:
            task = args["task"]
            if placement[0] is None or not isinstance(task, dict) or task.keys() - {"date_ms", "owner_id"}:
                raise Refusal("INVALID_ARGUMENT", "A task proposal names a Wiki placement and optional date and owner")
            task_fields = self._wiki_task_fields(db, wiki["workspace_id"], task)
        else:
            task_fields = None
        # A direct recording is one addition, not two history entries for
        # the same operation and fact. Resolve its page before inserting it.
        if (state == "proposed" and fact_kind == "fact" and placement[1] is not None
                and not args.keys() & {"task", "answers", "offered_for"}
                and self._wiki_keeper_id(db, wiki) == actor
                and self._keeper_source_allows_recording(db, wiki, kind, ref, words, placement[3], date_ms, now)):
            direct = self._keeper_placement(db, actor, wiki, subject, placement, page_spec, now, affected)
            if direct is not None:
                placement, page_spec, state = direct, None, "current"
        fact_id, change = self._insert_knowledge_fact(
            db, actor, envelope["operation_id"], wiki["workspace_id"], topic["id"],
            (dossier, "task" if task_fields is not None else fact_kind, subject, words, ""), {(kind, ref): ""}, 0, now,
            placement=placement, state=state, why=why, aside_reason=aside_reason, names=names, date_ms=date_ms,
        )
        if task_fields is not None:
            self._set_wiki_task_fields(db, fact_id, *task_fields)
        if passage is not None:
            db.execute("UPDATE knowledge_sources SET revision=?,line_start=?,line_end=? WHERE fact_id=? AND kind=? AND ref=?",
                       (*passage, fact_id, kind, ref))
        if state == "current":
            if wiki["mode"] == "learns" and placement[1] == COMMENT_FIELD and date_ms is not None:
                queue_deadline_notices(db, fact_id, placement[0], date_ms, now)
        elif suggestion is None:
            db.execute("INSERT INTO knowledge_links(fact_id,rel,target_kind,target_id) VALUES (?,'proposed_for','wiki',?)",
                       (fact_id, wiki["id"]))
        else:
            self._link_wiki_suggestion(db, wiki, fact_id, suggestion)
        if aside_reason is not None:
            db.execute("INSERT INTO knowledge_links(fact_id,rel,target_kind,target_id) VALUES (?,'set_aside_by','actor',?)",
                       (fact_id, actor))
        if original_id is not None:
            db.execute("INSERT INTO knowledge_links(fact_id,rel,target_kind,target_id) VALUES (?,'moves','fact',?)",
                       (fact_id, original_id))
        if answer_id is not None:
            db.execute("INSERT INTO knowledge_links(fact_id,rel,target_kind,target_id) VALUES (?,'proposed_answer','fact',?)",
                       (fact_id, answer_id))
        if page_spec is not None:
            db.execute("INSERT INTO knowledge_links(fact_id,rel,target_kind,target_id) VALUES (?,'proposed_page','page_spec',?)",
                       (fact_id, _json(page_spec)))
        if table_key is not None:
            db.execute("INSERT INTO knowledge_links(fact_id,rel,target_kind,target_id) VALUES (?,'offered_for','page_view',?)",
                       (fact_id, table_key))
        self._signal_knowledge_topic(db, topic["id"])
        if wiki["topic_id"] != topic["id"]:
            self._signal_knowledge_topic(db, wiki["topic_id"])
        result = {"fact_id": fact_id, "fact_revision": 1, "state": state}
        if suggestion is not None:
            result["suggestion_id"] = suggestion[0]
        return result, affected + [change]

    @staticmethod
    def _keeper_source_allows_recording(db, wiki, kind, ref, text, value, date_ms, now):
        if kind == "message":
            if is_held(db, ref, now) or db.execute("SELECT 1 FROM message_removals WHERE message_id=?", (ref,)).fetchone():
                return False
        if wiki["approve_first"]:
            # Timeline dates are separate keeper input. Fields can replace
            # the statement with the display value, so it must match in full.
            if date_ms is not None or kind != "message" or not db.execute(
                "SELECT 1 FROM messages m JOIN workspaces w ON w.id=? AND w.owner_id=m.author_id "
                "WHERE m.id=? AND m.writer_id IS NULL AND m.private_to IS NULL", (wiki["workspace_id"], ref),
            ).fetchone():
                return False
            statement = current_words(db, ref, plain=True)[0].strip()
            if (text.strip() != statement or any(line.lstrip().startswith(">") for line in statement.splitlines())
                    or (value is not None and value.strip() != statement)):
                return False
        return True

    def _keeper_placement(self, db, actor, wiki, subject, placement, spec, now, affected):
        page_id, label, section, value = placement
        if spec is not None:
            page_id = db.execute(
                "SELECT " + PAGE_BY_NAME.format(workspace=":workspace", name=":name", kind=":kind"),
                dict(wiki=wiki["id"], workspace=wiki["workspace_id"], name=spec["name_key"], kind=spec["kind"]),
            ).fetchone()[0]
        if page_id is None:
            page_id = self._create_proposal_page(db, wiki, spec, self._next_proposal_position(db, wiki), now, affected)
            field, _ = self._wiki_field(db, wiki["topic_id"], label, None)
        else:
            # A same-name page may be shared. Never bypass a second Wiki's
            # review, or replace a one-value field without a person's choice.
            page = self._proposal_page(db, actor, wiki, page_id)
            if db.execute(
                "SELECT 1 FROM knowledge_wiki_pages m JOIN knowledge_wikis w ON w.id=m.wiki_id "
                "WHERE m.page_id=? AND w.id<>? AND w.state='current' AND w.approve_first=1 LIMIT 1",
                (page_id, wiki["id"]),
            ).fetchone():
                return None
            field, cardinality = self._wiki_field(db, page["topic_id"], label, None)
            if cardinality == "one":
                sections = wiki_record_sections(db, page_id)
                slot = wiki_value_slot(sections, page["name"], section, subject)
                if self._occupied_proposal_field(db, page, field, sections, slot):
                    return None
            self._signal_wiki_page(db, page_id, wiki["workspace_id"])
        return page_id, field, section, value

    def _keeps_offer_placement(self, db, actor, wiki, args):
        placement = args.get("placement")
        if (wiki["mode"] != "keeps" or not isinstance(placement, dict)
                or "value" in placement or "task" in args):
            raise Refusal("INVALID_ARGUMENT", "A Keeps offer needs a placement without a value or task")
        return self._proposed_placement(db, actor, wiki, placement)

    @staticmethod
    def _proposal_field_target(db, page_id, field):
        return db.execute(
            "SELECT p.id,p.workspace_id,p.name,p.state,k.cardinality FROM knowledge_pages p "
            "LEFT JOIN knowledge_fields k ON k.topic_id=p.topic_id AND k.name_key=? WHERE p.id=?",
            (field, page_id),
        ).fetchone()

    @staticmethod
    def _occupied_proposal_field(db, page, field, sections, slot, *, other_than=""):
        condition, params = wiki_value_condition(sections, page["name"], slot)
        return db.execute(
            "SELECT 1 FROM knowledge_facts f INDEXED BY knowledge_page_facts "
            "WHERE f.about=? AND f.state='current' AND f.workspace_id=? AND f.field=? AND f.id<>?"
            + condition + " LIMIT 1", (page["id"], page["workspace_id"], field, other_than, *params),
        ).fetchone() is not None

    @staticmethod
    def _proposal_move_sources(db, wiki, proposal_ids):
        if not proposal_ids:
            return {}
        return {row["proposal_id"]: row for row in db.execute(
            MOVE_SOURCES, {"workspace": wiki["workspace_id"], "ids": _json(proposal_ids),
                           "question_section": QUESTION_SECTION},
        )}

    @staticmethod
    def _move_available(source, page_id, field, section):
        return (source is not None and source["state"] == "current" and not source["frontier"]
                and (source["about"], source["field"], source["section"]) != (page_id, field, section))

    def _enrich_proposed_rows(self, db, wiki, rows, limit):
        sources = self._proposal_move_sources(db, wiki, [row["fact_id"] for row in rows[:limit] if row["kind"] == "move"])
        for index, row in enumerate(rows[:limit]):
            kind = row["kind"]
            if kind not in ("question", "move") or row["field"] is None:
                continue
            source = sources.get(row["fact_id"])
            item = rows[index] = dict(row)
            page_id, field = row["page_id"], name_key(row["field"])
            available = kind == "question" or self._move_available(source, page_id, field, row["section"])
            if available and page_id is not None:
                target = self._proposal_field_target(db, page_id, field)
                available = target is not None and target["state"] == "current"
                if available and target["cardinality"] == "one" and (kind == "question" or source["kind"] == "question"):
                    sections = wiki_record_sections(db, page_id)
                    slot = wiki_value_slot(sections, target["name"], row["section"], row["subject"])
                    available = not self._occupied_proposal_field(db, target, field, sections, slot,
                                                                  other_than=source["id"] if source else "")
            item["available"] = available
            if source is not None:
                item["move"] = {"fact_id": source["original_id"], "from": {
                    "page_id": source["about"], "page_title": source["page_title"],
                    "field": source["field_title"], "section": source["section"],
                }}
        return rows

    def _signal_proposal_wikis(self, db, fact):
        # The fact change already signals its origin topic.
        for (topic_id,) in db.execute(
            "SELECT DISTINCT w.topic_id FROM knowledge_links link CROSS JOIN knowledge_wikis w ON w.id=link.target_id "
            "WHERE link.fact_id=? AND link.rel='proposed_for' AND link.target_kind='wiki' "
            "AND w.workspace_id=? AND w.topic_id<>?",
            (fact["id"], fact["workspace_id"], fact["topic_id"]),
        ):
            self._signal_knowledge_topic(db, topic_id)

    def _proposal_fact(self, db, actor, wiki, fact_id):
        fact = self._knowledge_fact(db, actor, fact_id)
        if fact["workspace_id"] != wiki["workspace_id"] or not db.execute(
            "SELECT 1 FROM knowledge_links WHERE fact_id=? AND rel='proposed_for' AND target_kind='wiki' AND target_id=?",
            (fact["id"], wiki["id"]),
        ).fetchone():
            raise Refusal("FORBIDDEN", "No permission for this proposal")
        return fact

    @staticmethod
    def _proposal_batch_facts(db, wiki, targets):
        # Look up IDs together but validate each target in the caller's order.
        ids = [target["fact_id"] for target in targets
               if isinstance(target, dict) and isinstance(target.get("fact_id"), str)]
        return {row["id"]: row for row in db.execute(BATCH_FACTS, {"wiki": wiki["id"], "ids": _json(ids)})}

    def _checked_batch_fact(self, db, actor, wiki, facts, fact_id, *, proposed=True):
        fact = facts.get(_identifier(fact_id, "fact_id"))
        if fact is None:
            raise Refusal("FORBIDDEN", "No permission for this workspace")
        if fact["workspace_id"] != wiki["workspace_id"]:
            # Keep the membership refusal for a workspace the actor cannot read.
            self._workspace(db, actor, fact["workspace_id"])
            raise Refusal("FORBIDDEN", "No permission for this proposal")
        if proposed and not fact["in_wiki"]:
            raise Refusal("FORBIDDEN", "No permission for this proposal")
        return fact

    def _proposed_selection(self, db, actor, wiki, selection):
        if not isinstance(selection, list) or not 1 <= len(selection) <= RECORD_LIMIT:
            raise Refusal("INVALID_ARGUMENT", "Record between 1 and 25 proposals in one batch")
        facts = self._proposal_batch_facts(db, wiki, selection)
        pages, fields, record_sections = {}, {}, {}
        plans, new_pages, used, single_fields = [], {}, set(), set()
        for target in selection:
            if not isinstance(target, dict) or set(target) != {"fact_id", "fact_revision"}:
                raise Refusal("INVALID_ARGUMENT", "Give each proposal ID and revision")
            fact = self._checked_batch_fact(db, actor, wiki, facts, target["fact_id"])
            _revision(target, "fact_revision", fact["revision"])
            if fact["id"] in used or fact["state"] != "proposed":
                raise Refusal("FACT_STATE", "Select each current proposal once")
            used.add(fact["id"])
            field, single = fact["field"], False
            page_id = fact["about"] or fact["named_page"]
            page_key = page_id
            if page_id is not None:
                if page_id not in pages:
                    pages[page_id] = self._proposal_page(db, actor, wiki, page_id)
                page_topic = pages[page_id]["topic_id"]
            elif fact["page_spec"] is not None:
                spec = json.loads(fact["page_spec"])
                page_key = spec["name_key"], spec["kind"]
                new_pages.setdefault(page_key, spec)
                page_topic = wiki["topic_id"]
            if page_key is not None and field is not None:
                key = page_topic, name_key(field)
                if key not in fields:
                    fields[key] = self._wiki_field(db, page_topic, field, None)
                field, cardinality = fields[key]
                single = cardinality == "one"
                if single:
                    scope = ()
                    if page_id is not None:
                        if page_id not in record_sections:
                            record_sections[page_id] = wiki_record_sections(db, page_id)
                        scope = wiki_value_slot(record_sections[page_id], pages[page_id]["name"],
                                                fact["section"], fact["subject"])
                    slot = page_key, field, scope
                    if slot in single_fields:
                        raise Refusal("FIELD_OCCUPIED", "Choose only one proposal per one-value field")
                    single_fields.add(slot)
            plans.append((fact, page_key, field, single))
        return plans, new_pages, pages, record_sections

    def _record_move_sources(self, db, wiki, plans, pages, record_sections):
        ids = [fact["id"] for fact, _, _, _ in plans if fact["kind"] == "move"]
        if not ids:
            return {}
        moves = self._proposal_move_sources(db, wiki, ids)
        originals = set()
        old_slots = {}
        for fact, page, field, _ in plans:
            if fact["kind"] != "move":
                continue
            source = moves.get(fact["id"])
            if not self._move_available(source, page, field, fact["section"]):
                raise Refusal("FACT_STATE", "That move is no longer available")
            if source["id"] in originals:
                raise Refusal("FACT_STATE", "Choose one move for each current fact")
            originals.add(source["id"])
            if source["about"] is not None:
                old_slots.setdefault((source["about"], source["field"]), []).append(source)
        for fact, page, field, single in plans:
            if single and fact["kind"] == "move":
                source = moves[fact["id"]]
                occupants = old_slots.get((page, field), ())
                if not occupants:
                    continue
                sections = record_sections.get(page, ())
                name = pages[page]["name"]
                slot = wiki_value_slot(sections, name, fact["section"], source["subject"])
                if any(old["id"] != source["id"] and (source["kind"] == "question" or old["kind"] != "question")
                       and wiki_value_slot(sections, name, old["section"], old["subject"]) == slot
                       for old in occupants):
                    raise Refusal("FIELD_OCCUPIED", "Record a move separately from replacing the same fact")
        return moves

    def _apply_record_move(self, db, actor, operation, workspace, source, destination, now, *,
                           undo_of=None, answer_id=None, reopen=False):
        detail = {"before": knowledge_pages._placement(source), "after": {**destination, "value": source["value"]}}
        if undo_of is not None:
            detail["undo_of"] = undo_of
        if answer_id is not None or reopen:
            state = "current" if reopen else "superseded"
            detail["before"].update(state=source["state"], superseded_by=source["superseded_by"] if reopen else None)
            detail["after"].update(state=state, superseded_by=answer_id)
            db.execute("UPDATE knowledge_facts SET about=?,field=?,section=?,state=?,superseded_by=?,"
                       "revision=revision+1 WHERE id=?",
                       (destination["page_id"], destination["field"], destination["section"],
                        state, answer_id, source["id"]))
        else:
            db.execute("UPDATE knowledge_facts SET about=?,field=?,section=?,revision=revision+1 WHERE id=?",
                       (destination["page_id"], destination["field"], destination["section"], source["id"]))
        self._signal_linked_knowledge(db, source["id"], workspace)
        return self._record_fact_change(db, actor, operation, workspace, source["id"], source["revision"] + 1,
                                        "placed", now, detail)

    def _record_proposal_answers(self, db, wiki, plans, move_sources):
        offers = [(fact, fact["answer_target"]) for fact, _, _, _ in plans if fact["answer_target"] is not None]
        if not offers:
            return {}, {}, []
        questions = {row["id"]: row for row in db.execute(
            "SELECT q.id,q.workspace_id,q.topic_id,q.kind,q.state,q.revision,q.about,q.field,q.superseded_by "
            "FROM json_each(?) selected CROSS JOIN knowledge_facts q ON q.id=selected.value "
            "WHERE q.workspace_id=? AND q.kind='question' AND q.state='current'",
            (_json(sorted({question_id for _, question_id in offers})), wiki["workspace_id"]),
        )}
        moved_ids = {row["id"] for row in move_sources.values()}
        closers, added = {}, []
        for fact, question_id in offers:
            question = questions.get(question_id)
            if question is None:
                continue
            answer_id = move_sources[fact["id"]]["id"] if fact["kind"] == "move" else fact["id"]
            if self._insert_answer_link(db, answer_id, question_id):
                added.append({"fact_id": answer_id, "question_id": question_id})
            if question["field"] is not None or question_id in moved_ids:
                closers.setdefault(question_id, answer_id)
        return questions, closers, added

    def _command_knowledge_record_proposed(self, db, actor, envelope):
        if set(envelope["target"]) != {"wiki_id"} or set(envelope["args"]) != {"facts"}:
            raise Refusal("INVALID_ARGUMENT", "Name one Wiki and the proposals to record")
        wiki = self._proposal_wiki(db, actor, envelope["target"]["wiki_id"], writer_kind="human")
        return self._record_proposed(db, actor, envelope, wiki, envelope["args"]["facts"])

    @staticmethod
    def _record_option(option, wiki_name=None):
        label = option.strip().casefold()
        if label in ("record", "recorded"):
            return True
        prefixes = ("record in ", "recorded in ")
        if wiki_name is None:
            return label.startswith(prefixes)
        return any(label == prefix + wiki_name.casefold() for prefix in prefixes)

    def _bind_proposal_choices(self, db, actor, topic, ask_id, subjects):
        """Pin the server-checked proposal when posting, never from the click."""
        facts = {s["ref"] for s in subjects if s["kind"] == "fact"}
        wikis = {s["ref"] for s in subjects if s["kind"] == "wiki"}
        if not facts:
            return
        for link in db.execute("SELECT actor_id,value FROM ask_cover_links WHERE ask_id=?", (ask_id,)).fetchall():
            question = json.loads(link["value"])
            options = question["options"]
            positions = [i for i, option in enumerate(options) if self._record_option(option)]
            if not positions:
                continue
            if len(facts) != 1 or len(positions) != 1 or len(wikis) > 1:
                raise Refusal("INVALID_ARGUMENT", "Give one proposed fact and one Record option")
            fact_id, ordinal = next(iter(facts)), positions[0]
            # The fact's origin topic can differ from the Wiki's own topic.
            targets = db.execute("SELECT target_id FROM knowledge_links WHERE fact_id=? AND rel='proposed_for' "
                                 "AND target_kind='wiki' LIMIT 2", (fact_id,)).fetchall()
            if len(targets) != 1 or (wikis and targets[0][0] not in wikis):
                raise Refusal("FACT_STATE", "Choose a proposal for this Wiki")
            wiki = self._proposal_wiki(db, actor, targets[0][0])
            fact = self._proposal_fact(db, actor, wiki, fact_id)
            if (wiki["workspace_id"] != topic["workspace_id"] or fact["topic_id"] != topic["id"]
                    or fact["state"] != "proposed" or fact["kind"] != "fact" or fact["field"] is None):
                raise Refusal("FACT_STATE", "Choose a proposed fact with a destination in this Wiki")
            if not self._record_option(options[ordinal], wiki["name"]):
                raise Refusal("INVALID_ARGUMENT", "Use Record or name the proposal's Wiki")
            question["record_proposal"] = dict(ordinal=ordinal, wiki_id=wiki["id"], fact_id=fact_id,
                                                fact_revision=fact["revision"])
            db.execute("UPDATE ask_cover_links SET value=? WHERE ask_id=? AND actor_id=?",
                       (_json(question), ask_id, link["actor_id"]))

    def _record_choice(self, db, actor, envelope, topic, question, ordinal):
        action = question.get("record_proposal")
        if action is None:
            # An older tagged Ask has no revision fence. Never take today's
            # proposal as the one the person saw in that question.
            if db.execute("SELECT 1 FROM message_data_subjects WHERE message_id=? AND kind='fact'",
                          (question["ask_id"],)).fetchone():
                raise Refusal("FACT_STATE", "This Ask has no saved proposal revision. Review the fact in Proposed.")
            return None, []
        wiki = self._proposal_wiki(db, actor, action["wiki_id"], writer_kind="human")
        if (action["ordinal"] != ordinal or wiki["workspace_id"] != topic["workspace_id"]
                or not self._record_option(question["options"][ordinal], wiki["name"])):
            raise Refusal("FACT_STATE", "The Wiki proposal changed. Review it in Proposed.")
        selection = [{"fact_id": action["fact_id"], "fact_revision": action["fact_revision"]}]
        batch, changes = self._record_proposed(db, actor, envelope, wiki, selection)
        page = db.execute("SELECT p.name FROM knowledge_facts f JOIN knowledge_pages p ON p.id=f.about "
                          "WHERE f.id=? AND f.state='current'", (action["fact_id"],)).fetchone()
        if not page:
            raise Refusal("PAGE_STATE", "The proposed fact needs a page")
        return dict(batch, wiki_name=wiki["name"], page_name=page["name"]), changes

    @staticmethod
    def _next_proposal_position(db, wiki):
        start = db.execute("SELECT coalesce(max(position),-1)+1 FROM knowledge_wiki_pages WHERE wiki_id=?",
                           (wiki["id"],)).fetchone()[0]
        # Research owns position zero even before it creates Home.
        return max(start, 1) if wiki["mode"] == "learns" else start

    def _create_proposal_page(self, db, wiki, spec, position, now, affected):
        page_id = self._insert_wiki_page(db, wiki["workspace_id"], wiki["topic_id"], spec["name"], spec["kind"], now)
        db.execute("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,?)",
                   (wiki["id"], page_id, position))
        _, changes = self._wiki_page_change(db, wiki["workspace_id"], page_id)
        affected.extend(changes)
        return page_id

    def _record_proposed(self, db, actor, envelope, wiki, selection):
        plans, new_pages, pages, record_sections = self._proposed_selection(db, actor, wiki, selection)
        move_sources = self._record_move_sources(db, wiki, plans, pages, record_sections)
        answer_questions, closers, answer_links = self._record_proposal_answers(db, wiki, plans, move_sources)
        now = _now_ms()
        facts, displaced, affected, created = [], [], [], {}
        moved = []
        changed_pages = set()
        topics = {wiki["topic_id"], *(fact["topic_id"] for fact, _, _, _ in plans)}
        if new_pages:
            start = self._next_proposal_position(db, wiki)
            for position, (key, spec) in enumerate(new_pages.items(), start):
                page_id = self._create_proposal_page(db, wiki, spec, position, now, affected)
                created[key] = page_id
                pages[page_id] = {"id": page_id, "workspace_id": wiki["workspace_id"], "name": spec["name"]}
        for fact, page_key, field, single in plans:
            if fact["kind"] != "move":
                continue
            source = move_sources[fact["id"]]
            before = {"page_id": source["about"], "field": source["field"], "section": source["section"]}
            page_id = created.get(page_key, page_key)
            after = {"page_id": page_id, "field": field, "section": fact["section"]}
            if single:
                page = pages[page_id]
                sections = record_sections.get(page_id, ())
                slot = wiki_value_slot(sections, page["name"], fact["section"], source["subject"])
                if source["kind"] == "question":
                    if self._occupied_proposal_field(db, page, field, sections, slot, other_than=source["id"]):
                        raise Refusal("FIELD_OCCUPIED", "Choose a clear one-value field for this question")
                else:
                    changes = self._replace_wiki_value(db, actor, envelope, page, field, source["id"], now, sections, slot)
                    displaced.extend({"fact_id": row["id"], "fact_revision": row["version"], "replacement": source["id"]}
                                     for row in changes)
                    affected.extend(changes)
            answer_id = closers.get(source["id"])
            affected.append(self._apply_record_move(db, actor, envelope["operation_id"], wiki["workspace_id"],
                                                    source, after, now, answer_id=answer_id))
            db.execute("UPDATE knowledge_facts SET state='applied',revision=revision+1 WHERE id=?", (fact["id"],))
            affected.append(self._record_fact_change(
                db, actor, envelope["operation_id"], wiki["workspace_id"], fact["id"], fact["revision"] + 1,
                "recorded", now, {"before": {"state": "proposed"}, "after": {"state": "applied"}},
            ))
            moved.append({"proposal_id": fact["id"], "proposal_revision": fact["revision"] + 1,
                          "fact_id": source["id"], "fact_revision": source["revision"] + 1,
                          "before": before, "after": after})
            if answer_id is not None:
                moved[-1]["answered"] = True
            topics.add(source["topic_id"])
            if before["page_id"] is not None:
                changed_pages.add(before["page_id"])
            if page_key not in created:
                changed_pages.add(page_id)
        for fact, page_key, field, single in plans:
            if fact["kind"] == "move":
                continue
            page_id = created.get(page_key, page_key)
            if page_id is not None and page_key not in created:
                changed_pages.add(page_id)
            if single:
                page = pages[page_id]
                sections = record_sections.get(page_id, ())
                slot = wiki_value_slot(sections, page["name"], fact["section"], fact["subject"])
                if fact["kind"] == "question":
                    if self._occupied_proposal_field(db, page, field, sections, slot):
                        raise Refusal("FIELD_OCCUPIED", "Choose a clear one-value field for this question")
                else:
                    changes = self._replace_wiki_value(db, actor, envelope, page, field, fact["id"], now, sections, slot)
                    displaced.extend({"fact_id": row["id"], "fact_revision": row["version"], "replacement": fact["id"]}
                                     for row in changes)
                    affected.extend(changes)
            db.execute("UPDATE knowledge_facts SET state='current',about=?,field=?,revision=revision+1 WHERE id=?",
                       (page_id, field, fact["id"]))
            if (wiki["mode"] == "learns" and page_id is not None and field == COMMENT_FIELD
                    and fact["kind"] != "question" and fact["date_ms"] is not None):
                queue_deadline_notices(db, fact["id"], page_id, fact["date_ms"], now)
            revision = fact["revision"] + 1
            before = {"state": "proposed", "field": fact["field"]}
            after = {"state": "current", "field": field}
            recorded = {"fact_id": fact["id"], "fact_revision": revision, "field_before": fact["field"]}
            if page_id != fact["about"]:
                before["page_id"], after["page_id"] = fact["about"], page_id
                recorded["page_before"] = fact["about"]
            affected.append(self._record_fact_change(
                db, actor, envelope["operation_id"], wiki["workspace_id"], fact["id"], revision, "recorded", now,
                {"before": before, "after": after},
            ))
            facts.append(recorded)
        moved_answers = {row["fact_id"] for row in moved if row.get("answered")}
        for question_id, replacement in closers.items():
            question = answer_questions[question_id]
            if question_id not in moved_answers:
                affected.extend(self._set_question_answer(db, actor, envelope, question, replacement, now=now))
            displaced.append({"fact_id": question_id, "fact_revision": question["revision"] + 1,
                              "replacement": replacement})
        for link in answer_links:
            question_id = link["question_id"]
            question = answer_questions[question_id]
            link["question_revision"] = question["revision"] + (question_id in closers)
            if question_id not in closers:
                self._signal_question_answer(db, question)
        for topic in topics:
            self._signal_knowledge_topic(db, topic)
        for page_id in sorted(changed_pages):
            self._signal_wiki_page(db, page_id, wiki["workspace_id"])
        result = {"wiki_id": wiki["id"], "facts": facts, "displaced": displaced}
        if moved:
            result["moved"] = moved
        if answer_links:
            result["answer_links"] = answer_links
        if created:
            result["created_page_ids"] = list(created.values())
        return result, affected

    def _check_record_undo_slot(self, db, page, field, section, source, excluded):
        if field is None or source["kind"] == "question":
            return
        sections = wiki_record_sections(db, page["id"])
        slot = wiki_value_slot(sections, page["name"], section, source["subject"])
        condition, params = wiki_value_condition(sections, page["name"], slot)
        if db.execute(
            "SELECT 1 FROM knowledge_fields k JOIN knowledge_facts f INDEXED BY knowledge_page_facts"
            " ON f.field=k.name_key WHERE k.topic_id=? AND k.name_key=? AND k.cardinality='one' "
            "AND f.about=? AND f.state='current' AND f.workspace_id=? AND f.id<>? AND f.kind<>'question' "
            "AND f.id NOT IN (SELECT value FROM json_each(?))" + condition + " LIMIT 1",
            (page["topic_id"], field, page["id"], page["workspace_id"], source["id"], excluded, *params),
        ).fetchone() is not None:
            raise Refusal("FIELD_OCCUPIED", "The previous one-value field has been filled since Record")

    def _command_knowledge_record_undo(self, db, actor, envelope):
        target = envelope["target"]
        if set(target) != {"wiki_id", "operation_id"} or envelope["args"]:
            raise Refusal("INVALID_ARGUMENT", "Name a Wiki and the Record batch to undo")
        wiki = self._proposal_wiki(db, actor, target["wiki_id"], writer_kind="human")
        forward_id = _identifier(target["operation_id"], "operation_id")
        row = db.execute("SELECT kind,outcome FROM operations WHERE actor_id=? AND id=? "
                         "AND kind IN ('knowledge.record_proposed','message.choose')",
                         (actor, forward_id)).fetchone()
        receipt = json.loads(row["outcome"]) if row else {}
        forward = receipt.get("result") or {}
        choice = forward if row and row["kind"] == "message.choose" else None
        if choice:
            forward = forward.get("wiki_record") or {}
        if receipt.get("status") != "committed" or forward.get("wiki_id") != wiki["id"]:
            raise Refusal("FORBIDDEN", "No committed Record batch of yours in this Wiki")
        moved = forward.get("moved", [])
        answer_links = forward.get("answer_links", [])
        proposal_ids = [{"fact_id": row["proposal_id"]} for row in moved]
        question_ids = [{"fact_id": row["question_id"]} for row in answer_links]
        facts = self._proposal_batch_facts(
            db, wiki, forward["facts"] + forward["displaced"] + moved + proposal_ids + question_ids,
        )
        now = _now_ms()
        affected, topics, changed_pages = [], {wiki["topic_id"]}, set()
        undone_ids = _json([recorded["fact_id"] for recorded in forward["facts"]])
        closed = {row["fact_id"] for row in forward["displaced"]}
        for link in answer_links:
            question = self._checked_batch_fact(db, actor, wiki, facts, link["question_id"], proposed=False)
            _revision(link, "question_revision", question["revision"])
            db.execute("DELETE FROM knowledge_links WHERE fact_id=? AND rel='answers' AND target_kind='fact' AND target_id=?",
                       (link["fact_id"], question["id"]))
            if question["id"] not in closed:
                self._signal_question_answer(db, question)
        for move in moved:
            proposal = self._checked_batch_fact(db, actor, wiki, facts, move["proposal_id"])
            source = self._checked_batch_fact(db, actor, wiki, facts, move["fact_id"], proposed=False)
            _revision(move, "fact_revision", source["revision"])
            _revision(move, "proposal_revision", proposal["revision"])
            answered = move.get("answered", False)
            if source["state"] != ("superseded" if answered else "current") or proposal["state"] != "applied":
                raise Refusal("FACT_STATE", "That recorded move has changed")
            destination = move["before"]
            old_page, field = destination["page_id"], destination["field"]
            if old_page is not None:
                page = self._wiki_page(db, actor, old_page, checked_workspace=wiki["workspace_id"])
                if page["state"] != "current" or page["workspace_id"] != wiki["workspace_id"]:
                    raise Refusal("PAGE_STATE", "The previous page is no longer current in this outcome")
                self._check_record_undo_slot(db, page, field, destination["section"], source, undone_ids)
            affected.append(self._apply_record_move(db, actor, envelope["operation_id"], wiki["workspace_id"],
                                                    source, destination, now, undo_of=forward_id, reopen=answered))
            db.execute("UPDATE knowledge_facts SET state='proposed',revision=revision+1 WHERE id=?", (proposal["id"],))
            affected.append(self._record_fact_change(
                db, actor, envelope["operation_id"], wiki["workspace_id"], proposal["id"], proposal["revision"] + 1,
                "record_undone", now, {"undo_of": forward_id, "before": {"state": "applied"}, "after": {"state": "proposed"}},
            ))
            topics.update((source["topic_id"], proposal["topic_id"]))
            changed_pages.update(page for page in (old_page, source["about"]) if page is not None)
        for recorded in forward["facts"]:
            fact = self._checked_batch_fact(db, actor, wiki, facts, recorded["fact_id"])
            _revision(recorded, "fact_revision", fact["revision"])
            page_id = recorded.get("page_before", fact["about"])
            db.execute("UPDATE knowledge_facts SET state='proposed',about=?,field=?,revision=revision+1 WHERE id=?",
                       (page_id, recorded["field_before"], fact["id"]))
            before, after = {"state": "current"}, {"state": "proposed"}
            if page_id != fact["about"]:
                before["page_id"], after["page_id"] = fact["about"], page_id
            affected.append(self._record_fact_change(
                db, actor, envelope["operation_id"], wiki["workspace_id"], fact["id"], fact["revision"] + 1,
                "record_undone", now, {"undo_of": forward_id, "before": before, "after": after},
            ))
            topics.add(fact["topic_id"])
            if fact["about"] is not None:
                changed_pages.add(fact["about"])
        reopened_moves = {row["fact_id"] for row in moved if row.get("answered")}
        for displaced in forward["displaced"]:
            if displaced["fact_id"] in reopened_moves:
                continue
            fact = self._checked_batch_fact(db, actor, wiki, facts, displaced["fact_id"], proposed=False)
            _revision(displaced, "fact_revision", fact["revision"])
            if fact["about"] is not None and fact["field"] is not None and fact["kind"] != "question":
                page = self._wiki_page(db, actor, fact["about"], checked_workspace=wiki["workspace_id"])
                self._check_record_undo_slot(db, page, fact["field"], fact["section"], fact, "[]")
            db.execute("UPDATE knowledge_facts SET state='current',superseded_by=NULL,revision=revision+1 WHERE id=?",
                       (fact["id"],))
            _, changes = self._change_knowledge_fact(
                db, actor, envelope, fact, "restored",
                {"undo_of": forward_id, "before": {"state": "superseded", "superseded_by": displaced["replacement"]},
                 "after": {"state": "current", "superseded_by": None}},
                now=now,
            )
            affected.extend(changes)
        if forward.get("created_page_ids"):
            retired = db.execute(RETIRE_EMPTY_RECORDED_PAGES, {"ids": _json(forward["created_page_ids"]),
                                                             "wiki": wiki["id"], "workspace": wiki["workspace_id"]})
            for page in retired.fetchall():
                changed_pages.discard(page["id"])
                _, page_changes = self._wiki_page_change(db, wiki["workspace_id"], page["id"])
                affected.extend(page_changes)
        for topic in topics:
            self._signal_knowledge_topic(db, topic)
        for page_id in sorted(changed_pages):
            self._signal_wiki_page(db, page_id, wiki["workspace_id"])
        result = {"wiki_id": wiki["id"], "undo_of": forward_id}
        if choice:
            reopened, changes = self._undo_record_choice(db, actor, envelope, choice, forward["facts"][0])
            result["reopened"] = reopened
            affected.extend(changes)
        return result, affected

    def _command_knowledge_dismiss_proposed(self, db, actor, envelope):
        return self._decide_proposal(db, actor, envelope, dismiss=True)

    def _command_knowledge_keep_set_aside(self, db, actor, envelope):
        return self._decide_proposal(db, actor, envelope, dismiss=False)

    def _decide_proposal(self, db, actor, envelope, *, dismiss):
        target, args = envelope["target"], envelope["args"]
        if set(target) != {"wiki_id", "fact_id"} or set(args) != ({"reason"} if dismiss else set()):
            raise Refusal("INVALID_ARGUMENT", "Name a Wiki proposal and give a reason when dismissing")
        wiki = self._proposal_wiki(db, actor, target["wiki_id"], writer_kind="human")
        fact = self._proposal_fact(db, actor, wiki, target["fact_id"])
        _revision(envelope["expected"], "fact_revision", fact["revision"])
        before, after = ("proposed", "set_aside") if dismiss else ("set_aside", "proposed")
        if fact["state"] != before:
            raise Refusal("FACT_STATE", "That proposal moved. Read it again before deciding.")
        reason = _knowledge_text(args["reason"], "Set-aside reason", required=True) if dismiss else None
        db.execute("UPDATE knowledge_facts SET state=?,aside_reason=?,revision=revision+1 WHERE id=?",
                   (after, reason, fact["id"]))
        if not dismiss:
            self._unlink_wiki_suggestion(db, fact["id"])
            db.execute("DELETE FROM knowledge_links WHERE fact_id=? AND rel='set_aside_by' AND target_kind='actor'",
                       (fact["id"],))
        if wiki["topic_id"] != fact["topic_id"]:
            self._signal_knowledge_topic(db, wiki["topic_id"])
        return self._change_knowledge_fact(
            db, actor, envelope, fact, "set_aside" if dismiss else "kept",
            {"before": {"state": before}, "after": {"state": after, "aside_reason": reason}},
        )

    def _view_knowledge_proposed(self, db, actor, args):
        wiki = self._proposal_wiki(db, actor, args.get("wiki_id"))
        tonight, set_aside = args.get("tonight", False), args.get("set_aside", False)
        if type(tonight) is not bool or type(set_aside) is not bool or ("query" in args and not set_aside):
            raise Refusal("INVALID_ARGUMENT", "Choose a queue and search only with Set aside included")
        set_by = args.get("set_by")
        if "set_by" in args and (not set_aside or set_by not in ("agent", "person")):
            raise Refusal("INVALID_ARGUMENT", "Filter the set-aside queue by agent or person")
        include_labels = args.get("include_labels", False)
        if type(include_labels) is not bool:
            raise Refusal("INVALID_ARGUMENT", "Choose whether to include proposal labels")
        limit = _page_size({"limit": 25, **args})
        params = {"actor": actor, "wiki": wiki["id"], "workspace": wiki["workspace_id"], "limit": limit + 1,
                  "state": "set_aside" if set_aside else "proposed"}
        notes_scope, dossier_scope, table_scope = ("notes_page_id" in args, "dossier_id" in args, "table" in args)
        record_rows = False
        request_scope = "request_page_id" in args
        placement_scope = "placement" in args
        if sum((notes_scope, dossier_scope, table_scope, request_scope, placement_scope)) > 1:
            raise Refusal("INVALID_ARGUMENT", "Choose one proposal scope")
        if (placement_scope and set_aside) or ("fact_id" in args and not placement_scope):
            raise Refusal("INVALID_ARGUMENT", "Use an open placement to find a proposed fact")
        if "task" in args and (not notes_scope or type(args["task"]) is not bool):
            raise Refusal("INVALID_ARGUMENT", "Use a boolean task filter with a Notes proposal scope")
        source = NOTES_PROPOSAL_FROM if notes_scope else PROPOSAL_FROM
        if "query" in args:
            params["expression"] = match_expression(args["query"])
            source = source + NOTES_SET_ASIDE_SEARCH if notes_scope else SET_ASIDE_FROM
        if tonight and wiki["last_run_ms"] is not None:
            params["since"] = wiki["last_run_ms"]
            source += " AND f.created_ms>=:since"
        include_named = args.get("include_named_pages", True)
        if type(include_named) is not bool:
            raise Refusal("INVALID_ARGUMENT", "Choose whether to include named page proposals")
        page_id = PROPOSAL_PAGE_ID if include_named else "f.about"
        cte = ""
        fields = (f",(SELECT name FROM knowledge_pages WHERE id={page_id}) AS page_title"
                  if include_labels or dossier_scope else "")
        answer = {"instance_id": self.instance_id, "wiki_id": wiki["id"], "partial": False}
        if set_aside:
            answer["set_aside_counts"] = {"agent": 0, "person": 0}
        if dossier_scope:
            dossier, _ = self._public_wiki_dossier(db, actor, wiki, args["dossier_id"])
            answer["dossier_id"] = params["root"] = dossier["id"]
            cte = MEMBERS
            source += DOSSIER_PROPOSALS
        if table_scope:
            page, section, setting = self._wiki_table_scope(db, actor, wiki, args["table"])
            record_rows = setting.get("rows") == "records"
            answer["table"] = {"page_id": page["id"], "section": section}
            params["table"] = _json([page["id"], section])
            source += TABLE_PROPOSALS
        if request_scope:
            page = self._wiki_frame_page(db, actor, wiki["id"], args["request_page_id"])
            answer["request_page_id"] = params["request_page"] = page["id"]
            params["request_topic"] = wiki["topic_id"]
            view = reading.get()
            params["request_held_after"] = view.now - LIMITS["edit_hold_ms"] if view is not None and view.agent else None
            source += PAGE_REQUEST_PROPOSALS
        if placement_scope:
            placement = args["placement"]
            if not isinstance(placement, dict) or placement.keys() != {"page_id", "section"}:
                raise Refusal("INVALID_ARGUMENT", "Give an existing Wiki page and section")
            page = self._wiki_frame_page(db, actor, wiki["id"], placement["page_id"])
            section = _label(placement["section"], "Section")
            answer["placement"] = {"page_id": page["id"], "section": section}
            params.update(page=page["id"], section=section)
            if "fact_id" in args:
                params["focus"] = _identifier(args["fact_id"], "fact_id")
                source = " FROM knowledge_facts f" + PLACED_PROPOSAL_FILTER + " AND f.id=:focus"
            else:
                source = PLACED_PROPOSALS
            source += " AND f.section=:section"
        page_filter = "" if include_named else NO_NAMED_PAGES
        note = actor_kind = None
        if notes_scope:
            page = self._wiki_frame_page(db, actor, wiki["id"], args["notes_page_id"])
            answer["notes_page_id"] = page["id"]
            actor_kind = self._actor_kind(db, actor)
            note = self._readable_wiki_note(db, page, actor_kind)
            if note is None:
                if not include_named:
                    answer["has_named_pages"] = False
                return dict(answer, count=0, task_count=0, new_page_count=0, groups=[], next_cursor=None)
            params["note"] = note["id"]
            fields += "," + NOTE_PASSAGE_FIELDS + ",note.label AS note_label"
            if "task" in args:
                page_filter += " AND (f.kind='task')=:task"
                params["task"] = args["task"]
        if "cursor" in args:
            params["created_ms"], params["fact_id"] = args["cursor"]
            page_filter += PROPOSAL_AFTER
        timed = notes_scope or dossier_scope or table_scope or request_scope or placement_scope or "query" in args
        if timed:
            deadline = time.monotonic() + RECALL_SECONDS
            db.set_progress_handler(lambda: time.monotonic() >= deadline, 250)
        try:
            if set_aside:
                count_scope = source if include_named else source + NO_NAMED_PAGES
                agent_count, total_count = db.execute(
                    cte + f" SELECT count(CASE WHEN {AGENT_SET_ASIDE} THEN 1 END),count(*)" + count_scope, params,
                ).fetchone()
                answer["set_aside_counts"] = {"agent": agent_count, "person": total_count - agent_count}
                if set_by is not None:
                    source += f" AND {AGENT_SET_ASIDE}=:by_agent"
                    params["by_agent"] = set_by == "agent"
            counts = PROPOSAL_COUNTS if include_named else "SELECT count(*)-count(spec.target_id),0"
            if dossier_scope:
                counts += f",count(DISTINCT {page_id}),count(CASE WHEN f.about IS NULL AND spec.target_id IS NULL THEN 1 END)"
            if not include_named:
                counts += ",count(spec.target_id)>0"
            if notes_scope:
                counts += ",count(CASE WHEN f.kind='task' THEN 1 END)"
            totals = db.execute(cte + " " + counts + source, params).fetchone()
            if notes_scope:
                answer["task_count"], totals = totals[-1], totals[:-1]
            answer["count"], answer["new_page_count"] = totals[:2]
            if dossier_scope:
                answer["page_count"], answer["unplaced_count"] = totals[2:4]
            if not include_named:
                answer["has_named_pages"] = bool(totals[-1])
            rows = db.execute(cte +
                              " SELECT f.id AS fact_id,f.revision AS fact_revision,f.topic_id,f.dossier_id,f.subject,"
                              f"f.words,{page_id} AS page_id,f.section,f.field,f.value,f.why,f.aside_reason,f.created_ms,"
                              f"f.kind,f.date_ms,spec.target_id AS page_spec,{PROPOSED_ANSWER} AS proposal_answer" + fields +
                              source + page_filter + PROPOSAL_ORDER, params).fetchall()
            rows = self._enrich_proposed_rows(db, wiki, rows, limit)
        except sqlite3.OperationalError as error:
            if not timed or str(error) != "interrupted":
                raise
            if notes_scope:
                answer["task_count"] = None
            if set_aside:
                answer["set_aside_counts"] = {"agent": None, "person": None}
            return dict(answer, count=None, new_page_count=None, groups=[], next_cursor=None, partial=True)
        finally:
            if timed:
                db.set_progress_handler(None, 0)
        if actor_kind is None:
            actor_kind = self._actor(db, actor)["kind"]
        excerpts = WikiNoteExcerpts(db, note, rows[:limit]) if note is not None else None
        task_owners = self._visible_task_owners(db, wiki["workspace_id"],
                                               [row["fact_id"] for row in rows[:limit] if row["kind"] == "task"])
        labels = {} if include_labels else None
        notebook_titles = {} if include_labels else None

        def project(row):
            fact = self._proposal_item(
                db, actor, actor_kind, row, task_owners,
                excerpts=excerpts, labels=labels, notebook_titles=notebook_titles,
            )
            if record_rows:
                fact["subject_key"] = knowledge_pages.wiki_record_key(fact["subject"])
            return fact

        return _bounded_page(
            answer, rows, limit, project,
            lambda fact: [fact["created_ms"], fact["fact_id"]],
            pack=lambda page: self._group_proposals(page, labels),
        )

    @staticmethod
    def _group_proposals(page, labels=None):
        groups = {}
        for row in page.pop("items"):
            fact = dict(row)
            dossier = fact.pop("dossier_id")
            notebook = fact.pop("notebook", None)
            key = (notebook["ref"], notebook["revision"]) if notebook else dossier
            group = groups.setdefault(key, {"dossier_id": dossier, "facts": [], **((labels or {}).get(dossier) or {})})
            if notebook:
                group["notebook"] = notebook
            group["facts"].append(fact)
        page["groups"] = [
            {**group, "new_page_count": len({
                (fact["new_page"]["name_key"], fact["new_page"]["kind"])
                for fact in group["facts"] if fact["page_id"] is None and "new_page" in fact
            })}
            for group in groups.values()
        ]
        return page

    def _proposal_item(self, db, actor, actor_kind, row, task_owners, *, excerpts, labels, notebook_titles):
        item = dict(row)
        if excerpts is None:
            source = db.execute("SELECT kind,ref,label,revision,line_start,line_end FROM knowledge_sources "
                                "WHERE fact_id=? ORDER BY kind,ref LIMIT 1", (row["fact_id"],)).fetchone()
            item["source"] = self._knowledge_source(db, actor, actor_kind, source) if source else None
        else:
            excerpt, earlier, line = excerpts.read(row)
            revision = item.pop("note_revision")
            label = item.pop("note_label")
            start, end = item.pop("line_start"), item.pop("line_end")
            item.update(excerpt=excerpt or "", earlier=earlier, source=None)
            if excerpt is not None:
                item["source"] = dict(kind="page", ref=excerpts.note_id, label=label,
                                      revision=revision, line_start=start, line_end=end,
                                      now=dict(revision=excerpts.current['revision'], line_start=line) if line else None)
        visible = item["source"]
        kind, date = item.pop("kind"), item.pop("date_ms")
        page_spec = item.pop("page_spec")
        answer = item.pop("proposal_answer")
        if answer is not None:
            item["answers"] = json.loads(answer)
        if page_spec is not None:
            item["new_page"] = json.loads(page_spec)
        if kind == "task":
            item["task"] = {"date_ms": date, "owner_id": task_owners.get(row["fact_id"])}
        elif kind in ("question", "move"):
            item["kind"] = kind
        elif date is not None:
            item["date_ms"] = date
        dossier = item["dossier_id"]
        if notebook_titles is not None and dossier is None and visible and visible["kind"] == "page" and "revision" in visible:
            key = (visible["ref"], visible["revision"])
            if key not in notebook_titles:
                notebook_titles[key] = db.execute(
                    "SELECT title FROM memory_revisions WHERE item_id=? AND revision=?", key,
                ).fetchone()[0]
            item["notebook"] = {"ref": key[0], "revision": key[1], "title": notebook_titles[key]}
        if dossier is not None:
            if labels is None:
                try:
                    self._acted_message(db, actor, {"message_id": dossier})
                except Refusal:
                    item["dossier_id"] = None
            else:
                if dossier not in labels:
                    labels[dossier] = self._proposal_dossier_label(db, actor, dossier)
                if labels[dossier] is None:
                    item["dossier_id"] = None
        return item

    def _proposal_dossier_label(self, db, actor, dossier):
        try:
            message, _ = self._acted_message(db, actor, {"message_id": dossier})
        except Refusal:
            return None
        if message["private_to"] is not None or withheld(dossier):
            return None
        name = (self._act_value(db, dossier, "name", "") or {}).get("name")
        first = db.execute("SELECT " + revision() + " AS revision,CASE WHEN r.kind='retracted' THEN '' ELSE " +
                           words(chars=1024, plain=True) + " END AS body,r.kind AS removal,m.attachments,"
                           "m.author_id,m.sent_ms,t.workspace_id," + wordless_sql() + " AS wordless,"
                           + OWN_WITHDRAWN_ASK + " AS own_withdrawn"
                           " FROM messages m JOIN topics t ON t.id=m.topic_id"
                           " LEFT JOIN message_removals r ON r.message_id=m.id WHERE m.id=:root",
                           {"root": dossier, "actor": actor}).fetchone()
        attachments = (json.loads(first["attachments"]) if first["wordless"]
                       and not (name or first["removal"] or first["own_withdrawn"]) else [])
        fallback = AttachmentTitles(db, [attachments]).fields(
            first["workspace_id"], first["author_id"], first["sent_ms"], attachments)
        title = dossier_title(dossier, first["revision"], name, first["body"],
                              own_withdrawn=first["own_withdrawn"]) or fallback.pop("attachment_name", "")
        return {"topic_id": message["topic_id"], "dossier_title": title, **fallback}
