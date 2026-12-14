from __future__ import annotations

import sqlite3
import time
import uuid

from .contract import Refusal, _bounded_page, _identifier, _page_size
from .delivery import _now_ms
from .invite import name_key
from .knowledge import RECALL_SECONDS, _knowledge_result, _knowledge_text
from .search_query import _words
from .wiki_notes import WikiNotes


PAGE_COLUMNS = "id,workspace_id,topic_id,name,kind,state,notes_page_id,photo_ref,done_ms,created_ms"
PAGE_VALUES = """
    SELECT f.id AS fact_id,f.revision AS fact_revision,f.topic_id,f.state,f.subject,f.words,
           f.kind,f.pinned,f.created_ms,f.section,f.value,f.superseded_by,coalesce(k.name,f.field) AS field
    FROM knowledge_facts f
    LEFT JOIN knowledge_fields k ON k.topic_id=:topic AND k.name_key=f.field
    WHERE f.about=:page
"""
AFTER_VALUE = """
      AND (f.state>:state OR (f.state=:state AND
           (f.section>:section OR (f.section IS NOT NULL AND :section IS NULL) OR
            (f.section IS :section AND (f.created_ms<:created OR (f.created_ms=:created AND f.id>:id))))))
"""
DUPLICATE_FACTS = """
    SELECT f.id AS fact_id,f.revision AS fact_revision,f.topic_id,f.subject,f.words
    FROM search_fts
    CROSS JOIN search_documents d ON d.id=search_fts.rowid
    CROSS JOIN knowledge_facts f ON f.id=d.source_id AND f.topic_id=d.scope_id
    WHERE search_fts MATCH ? AND d.source='knowledge' AND f.workspace_id=? AND f.state='current'
    ORDER BY search_fts.rowid DESC LIMIT ?
"""


def _label(value, title):
    return " ".join(_knowledge_text(value, title, required=True).split())


def _wiki_date(value):
    if value is not None and (type(value) is not int or not 0 <= value < 2**63):
        raise Refusal("INVALID_ARGUMENT", "Use a nonnegative Wiki date in milliseconds or null")
    return value


def _placement(row):
    return {"page_id": row["about"], "field": row["field"], "section": row["section"], "value": row["value"]}


def page_cursor(view, cursor):
    if view == "knowledge_page_kinds":
        _knowledge_text(cursor, "Wiki kind cursor", required=True)
    elif (not isinstance(cursor, list) or len(cursor) != 4 or not isinstance(cursor[0], str)
          or (cursor[1] is not None and not isinstance(cursor[1], str))
          or type(cursor[2]) is not int or not 0 <= cursor[2] < 2**63):
        raise Refusal("INVALID_ARGUMENT", "Use the cursor from the preceding Wiki page response")
    else:
        _identifier(cursor[3], "fact_id")


class WikiPages(WikiNotes):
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

    def _wiki_edit_page(self, db, actor, envelope, arguments, *, allow_retired=False):
        if set(envelope["target"]) != {"page_id"} or set(envelope["args"]) != arguments:
            raise Refusal("INVALID_ARGUMENT", "Give one Wiki page and the arguments for the action")
        page = self._wiki_page(db, actor, envelope["target"]["page_id"])
        if page["state"] != "current" and not (allow_retired and page["state"] == "retired"):
            raise Refusal("PAGE_STATE", "This action needs a current Wiki page")
        return page

    def _command_knowledge_page_rename(self, db, actor, envelope):
        page = self._wiki_edit_page(db, actor, envelope, {"name"})
        name = _label(envelope["args"]["name"], "Name")
        if page["name"] == name:
            return {"page_id": page["id"], "changed": False}, []
        db.execute("UPDATE knowledge_pages SET name=?,name_key=? WHERE id=?", (name, name_key(name), page["id"]))
        return self._wiki_page_change(db, page["workspace_id"], page["id"])

    def _command_knowledge_page_retire(self, db, actor, envelope):
        page = self._wiki_edit_page(db, actor, envelope, set(), allow_retired=True)
        if page["state"] == "retired":
            return {"page_id": page["id"], "changed": False}, []
        db.execute("UPDATE knowledge_pages SET state='retired' WHERE id=?", (page["id"],))
        return self._wiki_page_change(db, page["workspace_id"], page["id"])

    def _command_knowledge_page_done(self, db, actor, envelope):
        page = self._wiki_edit_page(db, actor, envelope, {"done"})
        done = envelope["args"]["done"]
        if type(done) is not bool:
            raise Refusal("INVALID_ARGUMENT", "Done must be true or false")
        if done == (page["done_ms"] is not None):
            return {"page_id": page["id"], "changed": False}, []
        db.execute("UPDATE knowledge_pages SET done_ms=? WHERE id=?", (_now_ms() if done else None, page["id"]))
        return self._wiki_page_change(db, page["workspace_id"], page["id"])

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
        if required - args.keys() or args.keys() - required - {"cardinality", "value", "date_ms"}:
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
        replaced = []
        if cardinality == "one" and fact["kind"] != "question":
            replaced = self._replace_wiki_value(db, actor, envelope, page, field, fact["id"], now)
        db.execute("UPDATE knowledge_facts SET about=?,field=?,section=?,value=?,date_ms=?,revision=revision+1 WHERE id=?",
                   (page["id"], field, section, value, date, fact["id"]))
        result, affected = self._change_knowledge_fact(db, actor, envelope, fact, "placed",
                                                       {"before": before, "after": after}, now=now)
        if page["id"] != fact["about"]:
            self._signal_wiki_page(db, page["id"], page["workspace_id"])
        return result, replaced + affected

    def _check_wiki_correction(self, db, fact):
        # A disputed value can already have been followed by a newer current value.
        if db.execute(
            "SELECT 1 FROM knowledge_pages p "
            "JOIN knowledge_fields k ON k.topic_id=p.topic_id AND k.name_key=? AND k.cardinality='one' "
            "WHERE p.id=? AND EXISTS (SELECT 1 FROM knowledge_facts f "
            "WHERE f.about=p.id AND f.state='current' AND f.field=k.name_key AND f.kind<>'question')",
            (fact["field"], fact["about"]),
        ).fetchone():
            raise Refusal("FIELD_OCCUPIED", "This one-value field already has a current fact. Correct that fact instead")

    def _replace_wiki_value(self, db, actor, envelope, page, field, fact_id, now):
        # Questions can stay open beside a value until someone answers them.
        rows = db.execute("SELECT id,workspace_id,topic_id,revision,about FROM knowledge_facts "
                          "WHERE about=? AND state='current' AND field=? AND id<>? AND kind<>'question' LIMIT 2",
                          (page["id"], field, fact_id)).fetchall()
        if not rows:
            return []
        if len(rows) != 1:
            raise Refusal("FIELD_CARDINALITY", "Resolve the extra values in this one-value field first")
        old = rows[0]
        db.execute("UPDATE knowledge_facts SET state='superseded',superseded_by=?,revision=revision+1 WHERE id=?",
                   (fact_id, old["id"]))
        detail = {"before": {"state": "current", "superseded_by": None},
                  "after": {"state": "superseded", "superseded_by": fact_id}}
        _, affected = self._change_knowledge_fact(db, actor, envelope, old, "superseded", detail, now=now)
        return affected

    def _view_knowledge_page(self, db, actor, args):
        if "wiki_id" in args:
            page = self._wiki_frame_page(db, actor, args["wiki_id"], args.get("page_id"))
        else:
            page = self._wiki_page(db, actor, args.get("page_id"))
        history = args.get("history", False)
        if type(history) is not bool:
            raise Refusal("INVALID_ARGUMENT", "History must be true or false")
        limit = _page_size({"limit": 20, **args})
        params = {"page": page["id"], "topic": page["topic_id"],
                  "workspace": page["workspace_id"], "limit": limit + 1}
        state_filter = " AND f.state IN ('current','superseded','retired','wrong','set_aside')" if history else " AND f.state='current'"
        query = PAGE_VALUES + state_filter
        if "wiki_id" in args:
            query += " AND f.workspace_id=:workspace"
        if "section" in args:
            section = _knowledge_text(args["section"], "Wiki section", required=True)
            params["section_name"] = section
            query += (" AND (f.section=:section_name OR f.section IS NULL)" if section == "About"
                      else " AND f.section=:section_name")
        cursor = args.get("cursor")
        if cursor is not None:
            params.update(state=cursor[0], section=cursor[1], created=cursor[2], id=cursor[3])
            query += AFTER_VALUE
        rows = db.execute(query + " ORDER BY f.state,f.section,f.created_ms DESC,f.id LIMIT :limit", params).fetchall()
        return _bounded_page({"instance_id": self.instance_id, "page": dict(page)}, rows, limit, dict,
                             lambda row: [row["state"], row["section"], row["created_ms"], row["fact_id"]])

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
        return {"instance_id": self.instance_id, "pages": [dict(page) for page in pages[:limit]],
                "facts": facts[:limit], "partial": timed_out or len(pages) > limit or len(facts) > limit}
