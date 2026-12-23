from __future__ import annotations

import json
import sqlite3
import time
import uuid
from itertools import groupby

from .changes import latest_workspace_resource_change
from .contract import LIMITS, Refusal, _bounded_page, _identifier, _json, _page_size, _revision
from .delivery import _now_ms
from .data_subjects import discussion_counts, fact_thread_counts
from .file_tags import FILE_AVAILABLE, visible_file_carrier
from .invite import name_key
from .for_you_wiki_deadlines import COMMENT_FIELD, DAY_MS, forget_deadline_notices, queue_deadline_notices
from .knowledge import (
    RECALL_SECONDS, SOURCE_KINDS, SOURCE_LIMIT, SOURCE_REF_BYTES, _knowledge_result, _knowledge_sources, _knowledge_text,
    _validation_status,
)
from .operation_records import committed_result
from .search_query import _words
from .wiki_fact_links import PAGE_HAS_FACT_LINK, WikiFactLinks, resolve_fact_names
from .wiki_fields import fields_cursor, fields_options, matching_citation, read_fields
from .wiki_notes import NOTES_PREFIX, WikiNotes
from .wiki_photos import NOTES_MEDIA, WikiPhotos
from .wiki_recording import require_page_recording, require_wiki_recording


PAGE_COLUMNS = "id,workspace_id,topic_id,name,kind,state,notes_page_id,photo_ref,done_ms,created_ms"
# Use the same page-level slot for the header and Wiki totals. A records
# table can have a Description for each subject in addition to the subtitle.
PAGE_DESCRIPTION = """
    f.kind='fact' AND f.section IS 'About' AND f.field IS 'description'
    AND EXISTS (SELECT 1 FROM knowledge_fields k WHERE k.topic_id=p.topic_id
                AND k.name_key=f.field AND k.cardinality='one')
    AND (NOT EXISTS (SELECT 1 FROM knowledge_page_views v WHERE v.page_id=p.id
                     AND v.section='About' AND json_extract(v.config,'$.record_section')=1)
         OR wiki_record_key(f.subject)=wiki_record_key(p.name))
"""
PAGE_VALUE_COLUMNS = """
           f.id AS fact_id,f.revision AS fact_revision,f.topic_id,f.state,f.subject,f.words,
           f.kind,f.pinned,f.created_ms,f.section,f.value,f.superseded_by,coalesce(k.name,f.field) AS field,
           f.date_ms,f.unchecked,f.confirmed_by,f.wrong_by,
           f.field AS field_key,k.cardinality AS field_cardinality,
           (SELECT target_id FROM knowledge_links WHERE fact_id=f.id AND rel='marked_names'
            AND target_kind='names' LIMIT 1) AS marked_names
"""
PAGE_VALUES = "SELECT " + PAGE_VALUE_COLUMNS + """
    FROM knowledge_facts f
    LEFT JOIN knowledge_fields k ON k.topic_id=:topic AND k.name_key=f.field
    WHERE f.about=:page
"""
# The page index lacks workspace_id. Check each matching key against the
# workspace index without fetching the fact body or scanning other pages.
PAGE_FACT_TOTAL = """
    SELECT count(*) FROM knowledge_facts f INDEXED BY knowledge_page_facts
    CROSS JOIN knowledge_facts w INDEXED BY knowledge_workspace_recent
    WHERE f.about=:page AND w.workspace_id=:workspace
      AND w.state=f.state AND w.created_ms=f.created_ms AND w.id=f.id
"""
AFTER_VALUE = """
      AND (f.state>:state OR (f.state=:state AND
           (f.section>:section OR (f.section IS NOT NULL AND :section IS NULL) OR
            (f.section IS :section AND (f.created_ms<:created OR (f.created_ms=:created AND f.id>:id))))))
"""
PAGE_SOURCES = """
    SELECT s.kind,s.ref,s.revision,coalesce(min(nullif(s.label,'')),'') AS label,count(*) AS uses
    FROM knowledge_facts f INDEXED BY knowledge_page_facts
    CROSS JOIN knowledge_sources s ON s.fact_id=f.id
    WHERE f.about=:page AND f.state='current' AND f.workspace_id=:workspace
      AND (s.kind,s.ref)>(:kind,:ref)
    GROUP BY s.kind,s.ref,s.revision
    ORDER BY s.kind,s.ref,s.revision DESC
"""
PAGE_SOURCE_FACTS = """
    SELECT f.id AS fact_id,f.revision AS fact_revision,f.topic_id,f.state,
           f.subject,f.words,f.section,f.created_ms,s.ref AS citation,s.revision AS source_revision
    FROM knowledge_facts f INDEXED BY knowledge_page_facts
    LEFT JOIN knowledge_sources s ON s.fact_id=f.id AND s.kind=:kind AND s.ref=:ref
    WHERE f.about=:page AND f.workspace_id=:workspace AND f.state='current'
"""
MESSAGE_SOURCE_FILES = """
    SELECT i.id AS media_id,i.name,i.content_type,i.size_bytes
    FROM messages m CROSS JOIN json_each(m.attachments) a
    CROSS JOIN media_intents i ON i.id=json_extract(a.value,'$.id')
    WHERE m.id=? AND """ + FILE_AVAILABLE + " ORDER BY a.key"
SOURCE_FACT_WINDOW_MIN = 64
DOCUMENT_NAME_LIMIT = LIMITS["media_name_utf8_bytes"]
DOCUMENT_KINDS = ("file", "message", "page")
DUPLICATE_FACTS = """
    SELECT f.id AS fact_id,f.revision AS fact_revision,f.topic_id,f.subject,f.words
    FROM search_fts
    CROSS JOIN search_documents d ON d.id=search_fts.rowid
    CROSS JOIN knowledge_facts f ON f.id=d.source_id AND f.topic_id=d.scope_id
    WHERE search_fts MATCH ? AND d.source='knowledge' AND f.workspace_id=? AND f.state='current'
    ORDER BY search_fts.rowid DESC LIMIT ?
"""
ANSWER_VALUES = """
    FROM knowledge_facts f INDEXED BY knowledge_page_facts
    WHERE f.about=? AND f.state='current' AND f.workspace_id=? AND f.kind<>'question'
"""
LINKED_ANSWERS = """
    knowledge_links link INDEXED BY knowledge_link_target
    CROSS JOIN knowledge_facts answer ON answer.id=link.fact_id
    WHERE link.target_kind='fact' AND link.target_id={question} AND link.rel='answers'
      AND answer.workspace_id=:workspace AND answer.kind<>'question' AND answer.state IN ('current','wrong')
"""
WIKI_ANSWER = " CROSS JOIN " + LINKED_ANSWERS
ANSWER_FIELDS = "answer.id AS fact_id,answer.revision AS fact_revision,answer.created_ms,answer.words,answer.value"
ANSWER_STATUS = "answer.state,answer.confirmed_by,answer.wrong_by"
ANSWER_ORDER = "answer.created_ms DESC,answer.id"
ANSWERED_QUESTIONS = f"""
    SELECT ranked.question_id,ranked.answer_count,{ANSWER_FIELDS},{ANSWER_STATUS}
    FROM (
        SELECT wanted.value AS question_id,answer.id AS fact_id,count(*) OVER full_answers AS answer_count,
               row_number() OVER newest_first AS position
        FROM json_each(:questions) wanted
        CROSS JOIN {LINKED_ANSWERS.format(question="wanted.value")}
        WINDOW newest_first AS (PARTITION BY wanted.value ORDER BY {ANSWER_ORDER}),
               full_answers AS (newest_first ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)
    ) ranked
    CROSS JOIN knowledge_facts answer ON answer.id=ranked.fact_id
    WHERE ranked.position=1
"""


def _linked_answer(row):
    summary = {key: row[key] for key in ("fact_id", "fact_revision", "created_ms", "words", "value")}
    return dict(summary, validation_status=_validation_status(row))


def _label(value, title):
    return " ".join(_knowledge_text(value, title, required=True).split())


def wiki_record_key(subject):
    return name_key(" ".join(subject.split()))


def wiki_record_sections(db, page_id):
    return tuple(row[0] for row in db.execute(
        "SELECT section FROM knowledge_page_views WHERE page_id=? "
        "AND json_extract(config,'$.record_section')=1", (page_id,),
    ))


def wiki_value_slot(sections, name, section, subject):
    if section in sections:
        key = wiki_record_key(subject)
        if key != wiki_record_key(name):
            return section, key
    return ()


def wiki_value_condition(sections, name, slot):
    if slot:
        return " AND f.section=? AND wiki_record_key(f.subject)=?", slot
    if sections:
        return (
            " AND (f.section IS NULL OR f.section NOT IN (SELECT value FROM json_each(?))"
            " OR wiki_record_key(f.subject)=?)", (_json(sections), wiki_record_key(name)),
        )
    return "", ()


def _wiki_date(value):
    if value is not None and (type(value) is not int or not 0 <= value < 2**63):
        raise Refusal("INVALID_ARGUMENT", "Use a nonnegative Wiki date in milliseconds or null")
    return value


def _add_date_precision(item):
    if item["date_ms"] is not None and item["date_ms"] % DAY_MS:
        item["date_precision"] = "minute"


def _placement(row):
    return {"page_id": row["about"], "field": row["field"], "section": row["section"], "value": row["value"]}


def _document_cursor(row):
    return [-row["count"], row["document_name"], row["kind"], row["ref"]]


def _document_order(cursor):
    count, name, kind, ref = cursor
    return count != 0, count, name.casefold(), kind, ref


def page_cursor(view, cursor, *, documents=False):
    if view == "knowledge_page_source_facts" and cursor is None:
        return
    if view == "knowledge_page_sources":
        if documents:
            if (not isinstance(cursor, list) or len(cursor) != 4
                    or type(cursor[0]) is not int or not -(2**63) < cursor[0] <= 0
                    or (cursor[0] == 0 and cursor[2] != "file")
                    or not isinstance(cursor[1], str) or not 0 < len(cursor[1]) <= DOCUMENT_NAME_LIMIT
                    or cursor[2] not in DOCUMENT_KINDS):
                raise Refusal("INVALID_ARGUMENT", "Use the cursor from the preceding Wiki documents response")
            _identifier(cursor[3], "document source")
            return
        if (not isinstance(cursor, list) or len(cursor) != 2 or cursor[0] not in SOURCE_KINDS
                or not isinstance(cursor[1], str) or not cursor[1]
                or len(cursor[1].encode("utf-8")) > SOURCE_REF_BYTES):
            raise Refusal("INVALID_ARGUMENT", "Use the cursor from the preceding Wiki sources response")
    elif view == "knowledge_page_kinds":
        _knowledge_text(cursor, "Wiki kind cursor", required=True)
    elif (not isinstance(cursor, list) or len(cursor) != 4 or not isinstance(cursor[0], str)
          or (cursor[1] is not None and not isinstance(cursor[1], str))
          or type(cursor[2]) is not int or not 0 <= cursor[2] < 2**63):
        raise Refusal("INVALID_ARGUMENT", "Use the cursor from the preceding Wiki page response")
    else:
        _identifier(cursor[3], "fact_id")


class WikiPages(WikiNotes, WikiFactLinks, WikiPhotos):
    def _wiki_page(self, db, actor, page_id, *, checked_workspace=None):
        page = db.execute("SELECT " + PAGE_COLUMNS + " FROM knowledge_pages WHERE id=?",
                          (_identifier(page_id, "page_id"),)).fetchone()
        if page is None:
            raise Refusal("FORBIDDEN", "No permission for this workspace")
        if page["workspace_id"] != checked_workspace:
            self._workspace(db, actor, page["workspace_id"])
        return page

    def _wiki_page_change(self, db, workspace_id, page_id):
        self._change(db, "workspace", workspace_id, "knowledge_page", page_id, 1)
        self._signal_wiki_page(db, page_id, workspace_id)
        return {"page_id": page_id, "changed": True}, [{"kind": "knowledge_page", "id": page_id, "version": 1}]

    @staticmethod
    def _insert_wiki_page(db, workspace_id, topic_id, name, kind, now):
        page_id = "kp-" + uuid.uuid4().hex
        db.execute("INSERT INTO knowledge_pages(id,workspace_id,topic_id,name,name_key,kind,created_ms) "
                   "VALUES (?,?,?,?,?,?,?)", (page_id, workspace_id, topic_id, name, name_key(name), kind, now))
        return page_id

    def _command_knowledge_page_create(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        if set(target) != {"topic_id"} or set(args) != {"name", "kind"}:
            raise Refusal("INVALID_ARGUMENT", "Give the Wiki page's topic, name and kind")
        topic = self._topic(db, actor, target["topic_id"])
        workspace_id = self._workspace(db, actor, topic["workspace_id"])["id"]
        name, kind = _label(args["name"], "Name"), _label(args["kind"], "Kind")
        page_id = self._insert_wiki_page(db, workspace_id, topic["id"], name, kind, _now_ms())
        return self._wiki_page_change(db, workspace_id, page_id)

    @staticmethod
    def _current_page_name_matches(db, workspace, name, limit):
        key = name_key(name)
        # Canonical names separate words with a space. This range includes
        # the exact name and longer names that begin with those whole words.
        return db.execute(
            "SELECT " + PAGE_COLUMNS + " FROM knowledge_pages "
            "WHERE workspace_id=? AND name_key>=? AND name_key<? AND state='current' "
            "ORDER BY name_key,id LIMIT ?", (workspace, key, key + "!", limit)).fetchall()

    def _command_knowledge_wiki_page_create(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        if (set(target) != {"wiki_id"} or
                set(args) != {"name", "kind", "allow_duplicate", "instructions", "attachments", "photo_ref"} or
                type(args["allow_duplicate"]) is not bool):
            raise Refusal("INVALID_ARGUMENT", "Give the Wiki, page name, kind and Notes")
        wiki = self._wiki(db, actor, target["wiki_id"])
        topic = self._wiki_topic(db, actor, wiki["topic_id"])
        workspace = wiki["workspace_id"]
        self._refuse_if_closed(db, actor, workspace)
        require_wiki_recording(db, actor, wiki)
        name, kind = _label(args["name"], "Name"), _label(args["kind"], "Kind")
        if not args["allow_duplicate"] and self._current_page_name_matches(db, workspace, name, 1):
            raise Refusal("DUPLICATE_PAGE", "A matching page already exists. Choose Make another anyway to keep this name.")
        photo = args["photo_ref"]
        if photo is not None:
            _identifier(photo, "photo_ref")
            if not isinstance(args["attachments"], list) or not any(
                    isinstance(image, dict) and image.get("id") == photo for image in args["attachments"]):
                raise Refusal("INVALID_ARGUMENT", "The photo must be attached to the new page")
            media = db.execute("SELECT content_type FROM media_intents WHERE id=? AND actor_id=?", (photo, actor)).fetchone()
            if not media or media["content_type"] not in ("image/png", "image/jpeg", "image/gif", "image/webp"):
                raise Refusal("INVALID_ARGUMENT", "Use one of your images as the page photo")
        page_id = self._insert_wiki_page(db, workspace, topic["id"], name, kind, _now_ms())
        notes_id = NOTES_PREFIX + page_id
        notes, changed = self._write_memory(db, actor, {
            "target": {"item_id": notes_id, "owner_scope": {"kind": "workspace", "id": workspace}},
            "args": {"title": name, "body": args["instructions"], "attachments": args["attachments"], "references": []},
            "expected": {"item_revision": 0},
            "operation_id": envelope["operation_id"],
        }, creating=True)
        db.execute("UPDATE knowledge_pages SET notes_page_id=?,photo_ref=? WHERE id=?", (notes_id, photo, page_id))
        # In a Learns Wiki, leave position zero for Home even before it exists.
        db.execute("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) "
                   "SELECT ?,?,max(?,coalesce((SELECT position FROM knowledge_wiki_pages WHERE wiki_id=? "
                   "ORDER BY position DESC LIMIT 1),-1)+1)",
                   (wiki["id"], page_id, int(wiki["mode"] == "learns"), wiki["id"]))
        page, affected = self._wiki_page_change(db, workspace, page_id)
        description_requested = False
        if args["instructions"].strip() or any(image["id"] != photo for image in args["attachments"]):
            told, notices = self._tell_keeper_of_description(db, actor, wiki, topic, page_id, notes_id, notes["revision"])
            description_requested = bool(told)
            affected.extend(notices)
        return dict(page, wiki_id=wiki["id"], name=name, kind=kind, notes_page_id=notes_id,
                    notes_revision=notes["revision"], photo_ref=photo,
                    description_requested=description_requested), changed + affected

    def _command_knowledge_wiki_page_create_undo(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        if set(target) != {"wiki_id", "operation_id"} or args:
            raise Refusal("INVALID_ARGUMENT", "Name the Wiki and creation to undo")
        wiki = self._wiki(db, actor, target["wiki_id"])
        previous = _identifier(target["operation_id"], "operation_id")
        row = db.execute("SELECT outcome FROM operations WHERE actor_id=? AND id=? AND kind='knowledge.wiki_page_create'",
                         (actor, previous)).fetchone()
        receipt = json.loads(row["outcome"]) if row else {}
        created = receipt.get("result") or {}
        if receipt.get("status") != "committed" or created.get("wiki_id") != wiki["id"]:
            raise Refusal("FORBIDDEN", "No committed creation of yours in this Wiki")
        page = self._wiki_frame_page(db, actor, wiki["id"], created["page_id"])
        require_page_recording(db, actor, page["id"], removing=True)
        notes = self._memory_identity(db, actor, created["notes_page_id"], write=True)
        if (any(page[key] != created[key] for key in ("name", "kind", "notes_page_id", "photo_ref")) or
                page["done_ms"] is not None or notes["current_revision"] != created["notes_revision"] or
                db.execute("SELECT 1 FROM knowledge_facts WHERE about=? LIMIT 1", (page["id"],)).fetchone() or
                db.execute(PAGE_HAS_FACT_LINK.format(page="?") + " LIMIT 1", (page["id"],)).fetchone() or
                db.execute("SELECT 1 FROM knowledge_sources INDEXED BY knowledge_source_ref "
                           "WHERE kind='page' AND ref=? LIMIT 1", (created["notes_page_id"],)).fetchone() or
                db.execute("SELECT 1 FROM knowledge_page_views WHERE page_id=? LIMIT 1", (page["id"],)).fetchone() or
                db.execute("SELECT 1 FROM knowledge_wiki_pages WHERE page_id=? AND wiki_id<>? LIMIT 1",
                           (page["id"], wiki["id"])).fetchone() or
                db.execute("SELECT 1 FROM page_links l INDEXED BY page_links_page "
                           "CROSS JOIN memory_items i ON i.id=l.item_id AND i.current_revision=l.revision "
                           "CROSS JOIN memory_revisions r ON r.item_id=i.id AND r.revision=i.current_revision "
                           "WHERE l.page_id=? AND r.deleted=0 LIMIT 1", (page["id"],)).fetchone()):
            raise Refusal("REVISION_CONFLICT", "The new page or its Notes changed. The page was kept.")
        self._refuse_if_closed(db, actor, wiki["workspace_id"])
        _, changed = self._write_memory_delete(db, actor, envelope["operation_id"], notes, True)
        db.execute("UPDATE knowledge_pages SET state='retired' WHERE id=?", (page["id"],))
        result, affected = self._wiki_page_change(db, wiki["workspace_id"], page["id"])
        return result, changed + affected

    def _wiki_edit_page(self, db, actor, envelope, arguments, *, allow_retired=False):
        if set(envelope["target"]) != {"page_id"} or set(envelope["args"]) != arguments:
            raise Refusal("INVALID_ARGUMENT", "Give one Wiki page and the arguments for the action")
        page = self._wiki_page(db, actor, envelope["target"]["page_id"])
        if "page_revision" in envelope["expected"]:
            _revision(envelope["expected"], "page_revision", self._wiki_page_revision(db, page))
        if page["state"] != "current" and not (allow_retired and page["state"] == "retired"):
            raise Refusal("PAGE_STATE", "This action needs a current Wiki page")
        return page

    def _command_knowledge_page_rename(self, db, actor, envelope):
        page = self._wiki_edit_page(db, actor, envelope, {"name"})
        name = _label(envelope["args"]["name"], "Name")
        if page["name"] == name:
            return self._page_edit_receipt(db, page, envelope, ({"page_id": page["id"], "changed": False}, []))
        require_page_recording(db, actor, page["id"], removing=True)
        if wiki_record_key(page["name"]) != wiki_record_key(name):
            sections = wiki_record_sections(db, page["id"])
            if sections:
                condition, params = wiki_value_condition(sections, name, ())
                if db.execute(
                    "SELECT 1 FROM knowledge_facts f INDEXED BY knowledge_page_facts "
                    "CROSS JOIN knowledge_fields k ON k.topic_id=? AND k.name_key=f.field AND k.cardinality='one' "
                    "WHERE f.about=? AND f.state='current' AND f.workspace_id=? AND f.kind<>'question'"
                    + condition + " GROUP BY f.field HAVING count(*)>1 "
                    "AND max(f.section IN (SELECT value FROM json_each(?)) AND wiki_record_key(f.subject)=?) LIMIT 1",
                    (page["topic_id"], page["id"], page["workspace_id"], *params, _json(sections), wiki_record_key(name)),
                ).fetchone():
                    raise Refusal("FIELD_OCCUPIED", "This name would merge separate one-value fields. Choose another page name")
        db.execute("UPDATE knowledge_pages SET name=?,name_key=? WHERE id=?", (name, name_key(name), page["id"]))
        return self._page_edit_receipt(db, page, envelope, self._wiki_page_change(db, page["workspace_id"], page["id"]))

    @staticmethod
    def _wiki_page_revision(db, page):
        # The existing page change is the revision. Its sequence distinguishes
        # successive retirements without changing the page or membership schema.
        row = latest_workspace_resource_change(db, page["workspace_id"], "knowledge_page", page["id"])
        return row["seq"] if row else 0

    def _page_edit_receipt(self, db, page, envelope, change):
        result, affected = change
        if "page_revision" in envelope["expected"]:
            result["page_revision"] = self._wiki_page_revision(db, page)
        return result, affected

    def _command_knowledge_page_retire(self, db, actor, envelope):
        page = self._wiki_edit_page(db, actor, envelope, set(), allow_retired=True)
        if page["state"] == "retired":
            return self._page_edit_receipt(db, page, envelope, ({"page_id": page["id"], "changed": False}, []))
        require_page_recording(db, actor, page["id"], removing=True)
        db.execute("UPDATE knowledge_pages SET state='retired' WHERE id=?", (page["id"],))
        result, affected = self._wiki_page_change(db, page["workspace_id"], page["id"])
        return dict(result, page_revision=self._wiki_page_revision(db, page)), affected

    def _command_knowledge_page_restore(self, db, actor, envelope):
        target = envelope["target"]
        if set(target) != {"page_id", "operation_id"} or envelope["args"]:
            raise Refusal("INVALID_ARGUMENT", "Name the Wiki page and Delete operation to undo")
        page = self._wiki_page(db, actor, target["page_id"])
        deleted = committed_result(db, actor, target["operation_id"], "knowledge.page_retire")
        if deleted.get("page_id") != page["id"] or "page_revision" not in deleted:
            raise Refusal("FORBIDDEN", "No committed Delete of yours to undo for this Wiki page")
        revision = self._wiki_page_revision(db, page)
        _revision(envelope["expected"], "page_revision", revision)
        if page["state"] != "retired" or deleted["page_revision"] != revision:
            raise Refusal("REVISION_CONFLICT", "The page changed after this Delete")
        require_page_recording(db, actor, page["id"], removing=True)
        if page["kind"] == "home" and db.execute(
            "SELECT 1 FROM knowledge_wiki_pages home INDEXED BY knowledge_wiki_pages_page "
            "CROSS JOIN knowledge_wikis wiki ON wiki.id=home.wiki_id "
            "CROSS JOIN knowledge_wiki_pages other INDEXED BY knowledge_wiki_contents "
            "ON other.wiki_id=home.wiki_id AND other.position=0 "
            "CROSS JOIN knowledge_pages p ON p.id=other.page_id "
            "WHERE home.page_id=? AND home.position=0 AND wiki.mode='learns' "
            "AND wiki.state IN ('current','archived') "
            "AND p.workspace_id=wiki.workspace_id AND p.kind='home' AND p.state='current' LIMIT 1",
            (page["id"],),
        ).fetchone():
            raise Refusal("REVISION_CONFLICT", "This Wiki already has a replacement Home")
        db.execute("UPDATE knowledge_pages SET state='current' WHERE id=?", (page["id"],))
        result, affected = self._wiki_page_change(db, page["workspace_id"], page["id"])
        return dict(result, page_revision=self._wiki_page_revision(db, page)), affected

    def _command_knowledge_page_done(self, db, actor, envelope):
        page = self._wiki_edit_page(db, actor, envelope, {"done"})
        done = envelope["args"]["done"]
        if type(done) is not bool:
            raise Refusal("INVALID_ARGUMENT", "Done must be true or false")
        if done == (page["done_ms"] is not None):
            return self._page_edit_receipt(db, page, envelope, ({"page_id": page["id"], "changed": False}, []))
        db.execute("UPDATE knowledge_pages SET done_ms=? WHERE id=?", (_now_ms() if done else None, page["id"]))
        return self._page_edit_receipt(db, page, envelope, self._wiki_page_change(db, page["workspace_id"], page["id"]))

    @staticmethod
    def _page_description(db, page):
        row = db.execute(
            "SELECT f.id AS fact_id,f.revision AS fact_revision,coalesce(f.value,f.words) AS words "
            "FROM knowledge_facts f INDEXED BY knowledge_page_facts "
            "JOIN knowledge_pages p ON p.id=f.about "
            "WHERE f.about=? AND f.workspace_id=? AND f.state='current' AND " + PAGE_DESCRIPTION +
            " ORDER BY f.created_ms DESC,f.id LIMIT 1",
            (page["id"], page["workspace_id"]),
        ).fetchone()
        return dict(row) if row else None

    def _command_knowledge_page_description_set(self, db, actor, envelope, *, sources=None):
        target, args = envelope["target"], envelope["args"]
        if set(target) != {"wiki_id", "page_id"} or set(args) != {"fact_id", "words"}:
            raise Refusal("INVALID_ARGUMENT", "Name a Wiki page and the line to save")
        page = self._wiki_frame_page(db, actor, target["wiki_id"], target["page_id"])
        self._refuse_if_closed(db, actor, page["workspace_id"])
        current = self._page_description(db, page)
        fact_id = args["fact_id"]
        if fact_id is not None:
            _identifier(fact_id, "fact_id")
        if fact_id != (current["fact_id"] if current else None):
            raise Refusal("REVISION_CONFLICT", "The line changed. Read the current line before saving")
        _revision(envelope["expected"], "fact_revision", current["fact_revision"] if current else 0)
        words = _knowledge_text(args["words"], "Description").strip()
        result = {"page_id": page["id"], "description": current, "changed": False}
        if words == (current["words"] if current else ""):
            return result, []
        if not words:
            _, affected = self._command_knowledge_retire(db, actor, dict(
                envelope, target={"fact_id": fact_id}, args={},
            ))
            return dict(result, description=None, changed=True), affected
        fact_args = {"kind": "fact", "subject": page["name"], "words": words, "sources": sources or []}
        if current:
            saved, affected = self._command_knowledge_supersede(db, actor, dict(
                envelope, target={"fact_id": fact_id}, args=fact_args,
            ))
        else:
            require_page_recording(db, actor, page["id"])
            sections = wiki_record_sections(db, page["id"])
            condition, params = wiki_value_condition(sections, page["name"], ())
            if db.execute(
                "SELECT 1 FROM knowledge_facts f INDEXED BY knowledge_page_facts "
                "WHERE f.about=? AND f.workspace_id=? AND f.state='current' AND f.field='description' "
                "AND f.kind<>'question'" + condition + " LIMIT 1",
                (page["id"], page["workspace_id"], *params),
            ).fetchone():
                raise Refusal("FIELD_OCCUPIED", "This page already uses Description in another field placement")
            self._topic(db, actor, page["topic_id"])
            field, _ = self._wiki_field(db, page["topic_id"], "Description", "one")
            fields, sources = self._knowledge_fields(db, actor, page["topic_id"], fact_args)
            fact_id, change = self._insert_knowledge_fact(
                db, actor, envelope["operation_id"], page["workspace_id"], page["topic_id"], fields, sources,
                0, _now_ms(), placement=(page["id"], field, "About", None),
            )
            self._signal_knowledge_topic(db, page["topic_id"])
            self._signal_wiki_page(db, page["id"], page["workspace_id"])
            saved, affected = _knowledge_result(fact_id, 1), [change]
        description = {key: saved[key] for key in ("fact_id", "fact_revision")}
        return dict(result, description=dict(description, words=words), changed=True), affected

    def _wiki_field(self, db, topic_id, label, cardinality):
        key = name_key(label)
        row = db.execute("SELECT cardinality FROM knowledge_fields WHERE topic_id=? AND name_key=?",
                         (topic_id, key)).fetchone()
        if row is None:
            cardinality = cardinality or "many"
            db.execute("INSERT INTO knowledge_fields(topic_id,name,name_key,cardinality) VALUES (?,?,?,?)",
                       (topic_id, label, key, cardinality))
        else:
            if cardinality is not None and cardinality != row["cardinality"]:
                raise Refusal("FIELD_CARDINALITY", "Use the Wiki field's recorded cardinality")
            cardinality = row["cardinality"]
        return key, cardinality

    def _command_knowledge_place(self, db, actor, envelope):
        fact = self._knowledge_write_target(db, actor, envelope, ("current",))
        args = envelope["args"]
        required = {"page_id", "field", "section"}
        if required - args.keys() or args.keys() - required - {"cardinality", "value", "date_ms", "replace"}:
            raise Refusal("INVALID_ARGUMENT", "Give the page, field and section for this fact")
        page = self._wiki_page(db, actor, args["page_id"])
        if page["workspace_id"] != fact["workspace_id"]:
            raise Refusal("INVALID_ARGUMENT", "Choose a page in the fact's outcome")
        if page["state"] != "current":
            raise Refusal("PAGE_STATE", "Choose a current Wiki page")
        label = _label(args["field"], "Field")
        section = _label(args["section"], "Section")
        cardinality = args.get("cardinality")
        if "cardinality" in args and cardinality not in ("one", "many"):
            raise Refusal("INVALID_ARGUMENT", "Wiki field cardinality must be one or many")
        replace = args.get("replace", False)
        if type(replace) is not bool:
            raise Refusal("INVALID_ARGUMENT", "Wiki field replace must be a boolean")
        before = _placement(fact)
        date = _wiki_date(args.get("date_ms", fact["date_ms"]))
        value = args.get("value", before["value"])
        if value is not None:
            value = _knowledge_text(value, "Field value")
        field, cardinality = self._wiki_field(db, page["topic_id"], label, cardinality)
        after = {"page_id": page["id"], "field": field, "section": section, "value": value}
        if date != fact["date_ms"]:
            before["date_ms"], after["date_ms"] = fact["date_ms"], date
        if before == after:
            return _knowledge_result(fact["id"], fact["revision"], False), []
        now = _now_ms()
        pages = (fact["about"], page["id"])
        replaced = []
        old = None
        if cardinality == "one" and fact["kind"] != "question":
            sections = wiki_record_sections(db, page["id"])
            slot = wiki_value_slot(sections, page["name"], section, fact["subject"])
            old = self._wiki_value_to_replace(db, actor, page, field, fact["id"], sections, slot, direct_placement=pages)
            if old is not None:
                if not replace and wiki_record_key(old["subject"]) != wiki_record_key(fact["subject"]):
                    raise Refusal("FIELD_OCCUPIED", f"{label} already holds {old['subject']}'s value on this page. "
                                  f"Make {section} a records table first, or place with replace.")
                replaced = self._supersede_wiki_value(db, actor, envelope, old, fact["id"], now)
                self._signal_linked_question_pages(db, old)
        else:
            require_page_recording(db, actor, *pages, fact_ids=(fact["id"],))
        db.execute("UPDATE knowledge_facts SET about=?,field=?,section=?,value=?,date_ms=?,revision=revision+1 WHERE id=?",
                   (page["id"], field, section, value, date, fact["id"]))
        if fact["kind"] != "question":
            had_deadline = fact["field"] == COMMENT_FIELD and fact["date_ms"] is not None
            if had_deadline and (field != COMMENT_FIELD or date != fact["date_ms"]):
                forget_deadline_notices(db, fact["id"])
            elif not had_deadline and field == COMMENT_FIELD and date is not None:
                queue_deadline_notices(db, fact["id"], page["id"], date, now)
        result, affected = self._change_knowledge_fact(db, actor, envelope, fact, "placed",
                                                       {"before": before, "after": after}, now=now)
        if page["id"] != fact["about"]:
            self._signal_wiki_page(db, page["id"], page["workspace_id"])
        if fact["kind"] != "question" and value != before["value"]:
            self._signal_linked_question_pages(db, fact, also_signaled_page=page["id"])
        if old is not None:
            result["displaced"] = [{"fact_id": old["id"], "subject": old["subject"], "words": old["words"]}]
        return result, replaced + affected

    def _check_wiki_correction(self, db, fact, subject, *, renamed=False, point_to_existing=False):
        # A disputed value can already have been followed by a newer current value.
        page = db.execute(
            "SELECT p.id,p.workspace_id,p.name FROM knowledge_pages p "
            "JOIN knowledge_fields k ON k.topic_id=p.topic_id AND k.name_key=? AND k.cardinality='one' "
            "WHERE p.id=?",
            (fact["field"], fact["about"]),
        ).fetchone()
        if page is None:
            return
        sections = wiki_record_sections(db, page["id"])
        if renamed and fact["section"] not in sections:
            return
        slot = wiki_value_slot(sections, page["name"], fact["section"], subject)
        condition, params = wiki_value_condition(sections, page["name"], slot)
        existing = db.execute(
            "SELECT f.id FROM knowledge_facts f INDEXED BY knowledge_page_facts "
            "WHERE f.about=? AND f.state='current' AND f.workspace_id=? AND f.field=? "
            "AND f.id<>? AND f.kind<>'question'" + condition + " LIMIT 1",
            (page["id"], page["workspace_id"], fact["field"], fact["id"], *params),
        ).fetchone()
        if existing:
            raise Refusal("FIELD_OCCUPIED", "This one-value field already has a current fact. Correct that fact instead",
                          details={"fact_id": existing["id"]} if point_to_existing else None)

    def _wiki_value_to_replace(self, db, actor, page, field, fact_id, sections, slot, *, direct_placement=None):
        # Questions can stay open beside a value until someone answers them.
        condition, params = wiki_value_condition(sections, page["name"], slot)
        rows = db.execute(
            "SELECT f.id,f.workspace_id,f.topic_id,f.revision,f.about,f.subject,f.words "
            "FROM knowledge_facts f INDEXED BY knowledge_page_facts WHERE f.about=? AND f.state='current' "
            "AND f.workspace_id=? AND f.field=? AND f.id<>? AND f.kind<>'question'" + condition + " LIMIT 2",
            (page["id"], page["workspace_id"], field, fact_id, *params),
        ).fetchall()
        if direct_placement is not None:
            affected_facts = (fact_id, rows[0]["id"]) if rows else (fact_id,)
            require_page_recording(db, actor, *direct_placement, fact_ids=affected_facts)
        if len(rows) > 1:
            raise Refusal("FIELD_CARDINALITY", "Resolve the extra values in this one-value field first")
        return rows[0] if rows else None

    def _replace_wiki_value(self, db, actor, envelope, page, field, fact_id, now, sections, slot):
        # Recording a proposal already explicitly accepts the replacement.
        old = self._wiki_value_to_replace(db, actor, page, field, fact_id, sections, slot)
        if old is None:
            return []
        return self._supersede_wiki_value(db, actor, envelope, old, fact_id, now)

    def _supersede_wiki_value(self, db, actor, envelope, old, fact_id, now):
        db.execute("UPDATE knowledge_facts SET state='superseded',superseded_by=?,revision=revision+1 WHERE id=?",
                   (fact_id, old["id"]))
        detail = {"before": {"state": "current", "superseded_by": None},
                  "after": {"state": "superseded", "superseded_by": fact_id}}
        _, affected = self._change_knowledge_fact(db, actor, envelope, old, "superseded", detail, now=now)
        return affected

    def _questions_with_existing_answers(self, db, page, questions):
        fields = {row["field_key"] for row in questions if row["field_key"]}
        if not fields:
            return set()
        sections = wiki_record_sections(db, page["id"])
        scope = (page["id"], page["workspace_id"])
        if not sections:
            occupied = {row[0] for row in db.execute(
                "SELECT DISTINCT f.field " + ANSWER_VALUES + " AND f.field IN (SELECT value FROM json_each(?))",
                (*scope, json.dumps(sorted(fields))),
            )}
            return {row["fact_id"] for row in questions if row["field_key"] in occupied}

        # Use the same slots as value writes. The visible fact page bounds the
        # number of distinct probes, which share one SQLite statement.
        question_slots = {
            row["fact_id"]: (row["field_key"], wiki_value_slot(sections, page["name"], row["section"], row["subject"]))
            for row in questions if row["field_key"]
        }
        slots = {slot: number for number, slot in enumerate(dict.fromkeys(question_slots.values()))}
        probes, params = [], []
        for (field, slot), number in slots.items():
            condition, bindings = wiki_value_condition(sections, page["name"], slot)
            probes.append("SELECT ? WHERE EXISTS (SELECT 1 " + ANSWER_VALUES + " AND f.field=?" + condition + ")")
            params.extend((number, *scope, field, *bindings))
        occupied = {row[0] for row in db.execute(" UNION ALL ".join(probes), params)}
        return {fact_id for fact_id, slot in question_slots.items() if slots[slot] in occupied}

    def _view_knowledge_page(self, db, actor, args):
        if "wiki_id" in args:
            page = self._wiki_frame_page(db, actor, args["wiki_id"], args.get("page_id"))
        else:
            page = self._wiki_page(db, actor, args.get("page_id"))
        history = args.get("history", False)
        if type(history) is not bool:
            raise Refusal("INVALID_ARGUMENT", "History must be true or false")
        disputed = args.get("disputed", False)
        if type(disputed) is not bool:
            raise Refusal("INVALID_ARGUMENT", "Disputed must be true or false")
        sources = args.get("sources", False)
        if type(sources) is not bool:
            raise Refusal("INVALID_ARGUMENT", "Sources must be true or false")
        pinned = args.get("pinned")
        if "pinned" in args and type(pinned) is not bool:
            raise Refusal("INVALID_ARGUMENT", "Pinned must be true or false")
        limit = _page_size({"limit": 20, **args})
        fields = fields_options(args["fields"]) if "fields" in args else None
        window = LIMITS["page_max"] if pinned is not None and fields is None else limit
        params = {"page": page["id"], "topic": page["topic_id"],
                  "workspace": page["workspace_id"], "limit": window + 1}
        cursor = args.get("cursor")
        if fields:
            fields_cursor(fields, cursor)
        if history:
            state_filter = "f.state IN ('current','superseded','retired','wrong','set_aside')"
        elif disputed:
            state_filter = "f.state IN ('current','wrong')"
        else:
            state_filter = "f.state='current'"
        scope = ""
        page_subject = args.get("page_subject", False)
        if type(page_subject) is not bool:
            raise Refusal("INVALID_ARGUMENT", "Page subject must be true or false")
        if page_subject:
            params["page_subject"] = wiki_record_key(page["name"])
            scope += " AND wiki_record_key(f.subject)=:page_subject"
        if "fact_id" in args:
            params["fact"] = _identifier(args["fact_id"], "fact_id")
            scope += " AND f.id=:fact"
        if "section" in args:
            section = _knowledge_text(args["section"], "Wiki section", required=True)
            params["section_name"] = section
            scope += (" AND (f.section=:section_name OR f.section IS NULL)" if section == "About"
                      else " AND f.section=:section_name")
        total_scope = f" AND {state_filter}" + scope
        if (history or disputed) and fields is None and cursor is not None and cursor[0] == "wrong":
            # Skip earlier states for the rows, but keep them in the history total.
            state_filter = "f.state='wrong'"
        scope = f" AND {state_filter} AND f.workspace_id=:workspace" + scope
        counts_for_fields, field_keys = {}, {}
        if fields:
            if pinned is not None:
                params["pinned"] = pinned
                scope += " AND f.pinned=:pinned"
            rows, counts_for_fields = read_fields(db, actor, fields, cursor, params, scope, PAGE_VALUE_COLUMNS)
            field_keys = {row["fact_id"]: json.loads(row["fields_key"]) for row in rows[:limit]}
        else:
            if cursor is not None:
                params.update(state=cursor[0], section=cursor[1], created=cursor[2], id=cursor[3])
                scope += AFTER_VALUE
            scanned = db.execute(PAGE_VALUES + scope + " ORDER BY f.state,f.section,f.created_ms DESC,f.id LIMIT :limit",
                                 params).fetchall()
            rows = scanned if pinned is None else [row for row in scanned[:window] if bool(row["pinned"]) == pinned]
        discussions = args.get("discussions", False)
        if type(discussions) is not bool:
            raise Refusal("INVALID_ARGUMENT", "Wiki discussions is true or false")
        if discussions:
            refs = [row["fact_id"] for row in rows[:limit]]
            counts = fact_thread_counts(db, actor, page["workspace_id"], refs)
            messages, unread = discussion_counts(db, actor, page["topic_id"], page["workspace_id"], "fact", refs)

        names = resolve_fact_names(db, page["workspace_id"], rows[:limit])
        wiki_page = "wiki_id" in args
        questions = [row for row in rows[:limit] if row["kind"] == "question" and row["state"] == "current"] if wiki_page else []
        fieldless = [row["fact_id"] for row in questions if not row["field_key"]]
        answered = {}
        if fieldless:
            for row in db.execute(ANSWERED_QUESTIONS, dict(params, questions=json.dumps(fieldless))):
                answered[row["question_id"]] = dict(_linked_answer(row), count=row["answer_count"])
        with_existing_answers = self._questions_with_existing_answers(db, page, questions)
        actor_kind = self._actor_kind(db, actor) if sources else None
        def project(row):
            item = dict(row, names=names.get(row["fact_id"], []), validation_status=_validation_status(row))
            _add_date_precision(item)
            del item["marked_names"], item["confirmed_by"], item["wrong_by"], item["field_key"]
            if fields:
                del item["fields_key"], item["fact_count"], item["field_count"], item["total_fact_count"]
            if not item["unchecked"] or (not wiki_page and pinned is not True):
                del item["unchecked"]
            cardinality = item.pop("field_cardinality")
            if fields:
                item["field_many"] = cardinality == "many"
                item["field_group"] = name_key(item["field"] or item["subject"])
                item["field_unknown"] = bool(item["field_unknown"])
            if wiki_page and item["kind"] == "question" and item["state"] == "current":
                if item["fact_id"] in answered:
                    item["answer"] = answered[item["fact_id"]]
                else:
                    existing = item["fact_id"] in with_existing_answers
                    item["answer_options"] = {"inline": cardinality != "one" or not existing, "existing": existing}
            if sources:
                readable = self._knowledge_read_sources(db, actor, actor_kind, item["fact_id"], 1)
                item["source"] = readable[0] if readable else None
            if fields and fields["filter"]:
                query = fields["filter"]
                value = "Not known yet" if item["field_unknown"] else item["value"] if item["value"] is not None else item["words"]
                item["field_match"] = {"label": query in item["field_group"], "value": query in name_key(value)}
                if sources:
                    primary = item["source"]
                    match = matching_citation(primary, query)
                    if match is None and not any(item["field_match"].values()):
                        for citation in self._knowledge_read_sources(db, actor, actor_kind, item["fact_id"], SOURCE_LIMIT):
                            match = matching_citation(citation, query)
                            if match is not None:
                                break
                    if match is not None:
                        item["field_match"]["source"] = True
                        if match != primary:
                            item["matching_source"] = match
            if discussions:
                item["thread_count"] = counts.get(row["fact_id"], 0)
                item["message_count"] = messages.get(row["fact_id"], 0)
                item["unread_count"] = unread.get(row["fact_id"], 0)
            return item

        def key(row):
            if fields:
                return {"fields": fields, "key": field_keys[row["fact_id"]]}
            return [row["state"], row["section"], row["created_ms"], row["fact_id"]]

        answer = {"instance_id": self.instance_id, "page": dict(page), **counts_for_fields}
        # Only plain page listings need totals. Keep the Wiki's bounded
        # section, pin and disputed reads independent of earlier ranges.
        if not wiki_page and not disputed and not page_subject and pinned is None and fields is None:
            answer["total_count"] = (len(rows) if cursor is None and len(rows) <= limit else
                                     db.execute(PAGE_FACT_TOTAL + total_scope, params).fetchone()[0])
        if wiki_page:
            answer["page"].update(self._wiki_page_star(db, actor, args["wiki_id"], page["id"]))
        if cursor is None and not ({"section", "pinned", "fact_id"} & args.keys()):
            answer.update(self._page_picture(db, actor, page, args.get("wiki_id")))
        result = _bounded_page(answer, rows, limit, project, key)
        if fields is None and pinned is not None and result["next_cursor"] is None and len(scanned) > window:
            result["next_cursor"] = key(scanned[window - 1])
        return result

    def _view_knowledge_page_sources(self, db, actor, args):
        page = self._wiki_page(db, actor, args.get("page_id"))
        actor_kind = self._actor_kind(db, actor)
        limit = _page_size(args)
        documents, cursor = args.get("documents", False), args.get("cursor")
        if type(documents) is not bool:
            raise Refusal("INVALID_ARGUMENT", "Documents must be true or false")
        kind, ref = ("", "") if documents or cursor is None else cursor
        rows = db.execute(PAGE_SOURCES, dict(page=page["id"], workspace=page["workspace_id"], kind=kind, ref=ref))
        sources = []
        # Count each cited revision only after checking its own access.
        for (source_kind, _), revisions in groupby(rows, lambda row: (row["kind"], row["ref"])):
            if documents and source_kind not in DOCUMENT_KINDS:
                continue
            source, count = None, 0
            for row in revisions:
                uses = row["uses"]
                fields = {key: row[key] for key in ("kind", "ref", "label", "revision")}
                readable = self._knowledge_source(db, actor, actor_kind, fields)
                if readable is not None:
                    count += uses
                    if source is None:
                        source = readable
                    elif not source["label"] and readable["label"]:
                        source["label"] = readable["label"]
            if source is not None:
                source = dict(source, count=count)
                if documents:
                    document = self._wiki_document(db, actor, source)
                    if document is not None:
                        sources.append(document)
                else:
                    sources.append(source)
                if not documents and len(sources) > limit:
                    break
        answer = {"instance_id": self.instance_id, "page_id": page["id"]}
        if documents:
            if page["notes_page_id"]:
                cited = {doc["ref"] for doc in sources if doc["kind"] == "file"}
                params = self._wiki_media_params(page, actor, actor_kind == "agent")
                for row in db.execute(NOTES_MEDIA, params):
                    if row["id"] not in cited:
                        sources.append(dict(kind="file", ref=row["id"], name=row["name"], label=row["name"],
                                            document_name=row["name"], count=0, content_type=row["content_type"],
                                            size_bytes=row["size_bytes"], source_ref={
                                                "kind": "memory", "id": row["item_id"], "revision": row["revision"],
                                            }))
            answer["document_count"] = len(sources)
            sources.sort(key=lambda source: _document_order(_document_cursor(source)))
            if cursor is not None:
                after = _document_order(cursor)
                sources = [source for source in sources if _document_order(_document_cursor(source)) > after]
            return _bounded_page(answer, sources, limit, dict, _document_cursor)
        return _bounded_page(answer, sources, limit,
                             lambda source: self._wiki_source_metadata(db, source),
                             lambda row: [row["kind"], row["ref"]])

    def _wiki_document(self, db, actor, source):
        document = self._wiki_source_metadata(db, source)
        kind, ref = source["kind"], source["ref"]
        if kind == "message":
            if not document["attachments"]:
                return None
            name = document["attachments"][0]["name"]
            message_id = ref
        elif kind == "file":
            name = document["name"]
            carrier = source.get("source_ref") or visible_file_carrier(db, actor, None, ref)
            message_id = carrier["id"] if carrier is not None else None
        else:
            message_id = None
            name = db.execute(
                "SELECT substr(r.title,1,?) FROM memory_items i CROSS JOIN memory_revisions r ON r.item_id=i.id "
                "AND r.revision=coalesce(?,i.current_revision) WHERE i.id=?",
                (DOCUMENT_NAME_LIMIT, source.get("revision"), ref),
            ).fetchone()[0]
        if message_id is not None:
            document["source_ref"] = {"kind": "message", "id": message_id}
            document["topic_id"] = db.execute("SELECT topic_id FROM messages WHERE id=?", (message_id,)).fetchone()[0]
        return dict(document, document_name=source["label"].strip() or name.strip() or ref)

    @staticmethod
    def _wiki_source_metadata(db, source):
        # The source is already authorized in this read's snapshot. A file
        # attached to that message can still be pending or removed.
        if source["kind"] == "file":
            metadata = db.execute("SELECT name,content_type,size_bytes FROM media_intents WHERE id=?",
                                  (source["ref"],)).fetchone()
            return dict(source, **metadata)
        if source["kind"] == "message":
            files = [dict(row) for row in db.execute(MESSAGE_SOURCE_FILES, (source["ref"],))]
            return dict(source, attachments=files, attachment_count=len(files))
        return source

    def _view_knowledge_page_source_facts(self, db, actor, args):
        page = self._wiki_page(db, actor, args.get("page_id"))
        (kind, ref), = _knowledge_sources([{"kind": args.get("kind"), "ref": args.get("ref")}])
        actor_kind = self._actor_kind(db, actor)
        source = dict(kind=kind, ref=ref)
        limit = _page_size(args)
        answer = dict(instance_id=self.instance_id, page_id=page["id"])
        if self._knowledge_source(db, actor, actor_kind, source) is None:
            return dict(answer, items=[], next_cursor=None)
        window = max(SOURCE_FACT_WINDOW_MIN, limit)
        params = dict(page=page["id"], workspace=page["workspace_id"], kind=kind, ref=ref, limit=window + 1)
        query = PAGE_SOURCE_FACTS
        after = args.get("cursor")
        if after is not None:
            state, section, created, fact_id = after
            params.update(state=state, section=section, created=created, id=fact_id)
            query += AFTER_VALUE
        rows = db.execute(query + " ORDER BY f.section,f.created_ms DESC,f.id LIMIT :limit", params).fetchall()

        def cites_readable_source(row):
            if row["citation"] is None:
                return False
            if kind == "page" and row["source_revision"] is not None:
                return self._knowledge_source(db, actor, actor_kind,
                                              dict(source, revision=row["source_revision"])) is not None
            return True

        def cursor(row):
            return [row["state"], row["section"], row["created_ms"], row["fact_id"]]

        def project(row):
            item = dict(row)
            del item["citation"], item["source_revision"]
            return item

        scanned = rows[:window]
        visible = [row for row in scanned if cites_readable_source(row)]
        result = _bounded_page(answer, visible, limit, project, cursor)
        if result["next_cursor"] is None and len(rows) > window:
            result["next_cursor"] = cursor(scanned[-1])
        return result

    def _view_knowledge_page_discussion_counts(self, db, actor, args):
        page = self._wiki_frame_page(db, actor, args.get("wiki_id"), args.get("page_id"))
        disputed = args.get("disputed", False)
        if type(disputed) is not bool:
            raise Refusal("INVALID_ARGUMENT", "Disputed must be true or false")
        refs = args.get("refs")
        limit = LIMITS["knowledge_subject_refs"]
        if not isinstance(refs, list) or len(refs) > limit:
            raise Refusal("INVALID_ARGUMENT", f"Discussion counts take up to {limit} fact refs")
        refs = list(dict.fromkeys(_identifier(ref, "fact ref") for ref in refs))
        readable = [row[0] for row in db.execute(
            "SELECT f.id FROM json_each(?) requested CROSS JOIN knowledge_facts f ON f.id=requested.value "
            "WHERE f.about=? AND f.workspace_id=? AND f.state IN ('current',?)",
            (json.dumps(refs), page["id"], page["workspace_id"], "wrong" if disputed else "current"),
        )] if refs else []
        threads = fact_thread_counts(db, actor, page["workspace_id"], readable)
        messages, unread = discussion_counts(db, actor, page["topic_id"], page["workspace_id"], "fact", readable)
        return {"instance_id": self.instance_id, "page_id": page["id"],
                "counts": {ref: threads.get(ref, 0) for ref in readable},
                "message_counts": {ref: messages.get(ref, 0) for ref in readable}, "unread_counts": unread}

    def _view_knowledge_question_answers(self, db, actor, args):
        page = self._wiki_frame_page(db, actor, args.get("wiki_id"), args.get("page_id"))
        question = self._knowledge_fact(db, actor, args.get("fact_id"))
        if question["about"] != page["id"] or question["workspace_id"] != page["workspace_id"]:
            raise Refusal("FORBIDDEN", "No access to this question on the Wiki page")
        if question["kind"] != "question" or question["state"] != "current":
            raise Refusal("FACT_STATE", "Choose an open Wiki question")
        limit = _page_size({"limit": 20, **args})
        if question["field"] is None:
            query = f"SELECT {ANSWER_FIELDS},{ANSWER_STATUS} FROM " + LINKED_ANSWERS.format(question=":question")
            params = {"question": question["id"], "workspace": page["workspace_id"], "limit": limit + 1}
            cursor = args.get("cursor")
            if cursor is not None:
                query += " AND (answer.created_ms<:after OR (answer.created_ms=:after AND answer.id>:after_id))"
                params.update(after=cursor[0], after_id=cursor[1])
            rows = db.execute(query + f" ORDER BY {ANSWER_ORDER} LIMIT :limit", params).fetchall()
            return _bounded_page({"instance_id": self.instance_id, "fact_id": question["id"]}, rows, limit,
                                 _linked_answer, lambda row: [row["created_ms"], row["fact_id"]])
        sections = wiki_record_sections(db, page["id"])
        slot = wiki_value_slot(sections, page["name"], question["section"], question["subject"])
        condition, bindings = wiki_value_condition(sections, page["name"], slot)
        params = (page["id"], page["workspace_id"], question["field"], *bindings)
        query = ("SELECT f.id AS fact_id,f.revision AS fact_revision,f.created_ms,f.words,f.value "
                 + ANSWER_VALUES + " AND f.field=?" + condition)
        cursor = args.get("cursor")
        if cursor is not None:
            query += " AND (f.created_ms<? OR (f.created_ms=? AND f.id>?))"
            params += (cursor[0], cursor[0], cursor[1])
        rows = db.execute(query + " ORDER BY f.created_ms DESC,f.id LIMIT ?", (*params, limit + 1)).fetchall()
        return _bounded_page({"instance_id": self.instance_id, "fact_id": question["id"]}, rows, limit, dict,
                             lambda row: [row["created_ms"], row["fact_id"]])

    def _view_knowledge_page_kinds(self, db, actor, args):
        workspace = self._workspace(db, actor, args.get("workspace_id"))
        limit = _page_size(args)
        cursor = args.get("cursor")
        sql = "SELECT DISTINCT kind FROM knowledge_pages WHERE workspace_id=?"
        params = [workspace["id"]]
        if cursor is not None:
            sql += " AND kind>?"
            params.append(cursor)
        rows = db.execute(sql + " ORDER BY kind LIMIT ?", (*params, limit + 1)).fetchall()
        return _bounded_page({"instance_id": self.instance_id}, rows, limit, lambda row: row[0], lambda kind: kind)

    def _view_knowledge_page_duplicates(self, db, actor, args):
        workspace = self._workspace(db, actor, args.get("workspace_id"))
        name = _label(args.get("name"), "Name")
        limit = args.get("limit", 10)
        if type(limit) is not int or not 1 <= limit <= 10:
            raise Refusal("INVALID_ARGUMENT", "Use a duplicate lookup limit from 1 to 10")
        prefix = args.get("prefix", False)
        if type(prefix) is not bool:
            raise Refusal("INVALID_ARGUMENT", "Prefix must be true or false")
        if prefix:
            pages = self._current_page_name_matches(db, workspace["id"], name, limit + 1)
        else:
            pages = db.execute("SELECT " + PAGE_COLUMNS + " FROM knowledge_pages "
                               "WHERE workspace_id=? AND name_key=? ORDER BY id LIMIT ?",
                               (workspace["id"], name_key(name), limit + 1)).fetchall()
        words = " ".join(_words(name))
        facts, timed_out = [], False
        if words:
            deadline = time.monotonic() + RECALL_SECONDS

            def expire():
                nonlocal timed_out
                timed_out = time.monotonic() >= deadline
                return timed_out

            db.set_progress_handler(expire, 250)
            try:
                for fact in db.execute(DUPLICATE_FACTS, ('"' + words + '"', workspace["id"], limit + 1)):
                    facts.append(dict(fact))
            except sqlite3.OperationalError:
                if not timed_out:
                    raise
            finally:
                db.set_progress_handler(None, 0)
        result_pages = [dict(page) for page in pages[:limit]]
        if "wiki_id" in args:
            wiki = self._wiki(db, actor, args["wiki_id"])
            if wiki["workspace_id"] != workspace["id"]:
                raise Refusal("INVALID_ARGUMENT", "Choose a Wiki in this outcome")
            memberships = db.execute(
                "SELECT m.page_id, coalesce(max(CASE WHEN m.wiki_id=:wiki THEN m.wiki_id END), min(m.wiki_id)) AS wiki_id "
                "FROM json_each(:pages) wanted CROSS JOIN knowledge_wiki_pages m ON m.page_id=wanted.value "
                "JOIN knowledge_wikis w ON w.id=m.wiki_id WHERE w.workspace_id=:workspace AND w.state='current' "
                "GROUP BY m.page_id", {"pages": _json([page["id"] for page in result_pages]),
                                      "wiki": wiki["id"], "workspace": workspace["id"]}).fetchall()
            by_page = {row["page_id"]: row["wiki_id"] for row in memberships}
            for page in result_pages:
                page["wiki_id"] = by_page.get(page["id"])
        return {"instance_id": self.instance_id, "pages": result_pages,
                "facts": facts[:limit], "partial": timed_out or len(pages) > limit or len(facts) > limit}
