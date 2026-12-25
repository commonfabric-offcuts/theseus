from __future__ import annotations

import json
import math
import re

from .contract import Refusal, _bounded_page, _identifier, _json, _page_size, _revision
from .delivery import _now_ms
from .invite import name_key
from .knowledge import RECALL_READABLE, TEXT_LIMIT, _knowledge_result, _knowledge_text, _validation_status
from .knowledge_pages import WIKI_ANSWER, _add_date_precision, _label, _wiki_date, wiki_record_key
from .wiki_recording import require_page_recording


DATE_ORDERS = ("date", "reverse_date")
DATE_FILTERS = {"field", "from_ms", "through_ms"}
VIEW_ORDERS = {"timeline": DATE_ORDERS, "table": ("position", "name"),
               "checklist": ("due", "recent"), "chart": DATE_ORDERS}
VIEW_FILTERS = {"timeline": DATE_FILTERS, "table": {"page_kind"},
                "checklist": {"owner_id", "done"}, "chart": DATE_FILTERS}
MAX_COLUMNS = 8
CELL_VALUES = 3
DISPUTED_VALUES = 2
UNDATED = 2**63 - 1
MAX_SAFE_JSON_INTEGER = 2**53 - 1
DAY_MS = 86_400_000
TIMELINE_QUESTION = (
    "(f.kind='question' AND f.state='current' "
    "AND (coalesce(f.field,'')<>'' OR NOT EXISTS (SELECT 1 FROM (SELECT 1) seed "
    + WIKI_ANSWER.format(question="f.id") + ")))"
)
RECORD_FACTS = """
    FROM knowledge_facts f INDEXED BY knowledge_page_facts
    WHERE f.about=:page AND f.state=:state AND f.section=:section AND f.workspace_id=:workspace
      AND f.field IS NOT NULL AND f.kind<>'question' AND wiki_record_key(f.subject)<>:page_name
"""
TASK_OWNER_FILTER = """
    EXISTS (SELECT 1 FROM knowledge_links l
            WHERE l.fact_id=f.id AND l.rel='task_owner' AND l.target_kind='actor' AND l.target_id=:owner_id)
"""
_CURRENCY = r"[$€£¥]"
_UNIT_SUFFIX = r"(?:%|°[CF]|[^\W\d_]+(?:[·/][^\W\d_]+)*)"
_CHART_UNIT = re.compile(rf"{_CURRENCY}|{_UNIT_SUFFIX}")
_AMOUNT = re.compile(
    rf"(?P<sign>[+-]?)(?:(?P<currency>{_CURRENCY})[ \t]*(?P<currency_sign>[+-]?))?"
    rf"(?P<amount>(?:(?:[0-9]{{1,3}}(?:,[0-9]{{3}})+|[0-9]+)(?:\.[0-9]+)?|\.[0-9]+))"
    rf"(?:[ \t]*(?P<unit>{_UNIT_SUFFIX}))?"
)
CHART_FACTS = """
    FROM knowledge_facts f INDEXED BY knowledge_page_facts
    WHERE f.about=:page AND f.state IN ('current','proposed')
      AND f.section=:section AND f.workspace_id=:workspace AND f.kind='fact'
      AND f.date_ms BETWEEN :from_ms AND :through_ms
      AND CASE WHEN f.state='proposed' AND f.field IS NOT NULL
               THEN actor_name_key(f.field) ELSE f.field END=:field
      AND (f.state='current' OR EXISTS (
          SELECT 1 FROM knowledge_links l
          WHERE l.fact_id=f.id AND l.rel='proposed_for' AND l.target_kind='wiki' AND l.target_id=:wiki
      ))
"""


def parse_chart_value(value):
    """Read a complete decimal value with its unit."""
    match = _AMOUNT.fullmatch(value.strip()) if isinstance(value, str) else None
    if (match is None or (match["currency"] and match["unit"])
            or (match["sign"] and match["currency_sign"])):
        return None
    sign = match["sign"] or match["currency_sign"] or ""
    amount = float(sign + match["amount"].replace(",", ""))
    if amount == 0:
        amount = 0.0
    if math.isfinite(amount):
        return amount, match["currency"] or match["unit"] or ""


def _config(kind, args):
    if not isinstance(kind, str) or kind not in VIEW_ORDERS:
        raise Refusal("INVALID_ARGUMENT", "Choose a timeline, table, checklist or chart")
    order = args.get("order", VIEW_ORDERS[kind][0])
    if order not in VIEW_ORDERS[kind]:
        raise Refusal("INVALID_ARGUMENT", "Choose an order supported by this Wiki view")
    filters = args.get("filter", {})
    if not isinstance(filters, dict) or filters.keys() - VIEW_FILTERS[kind]:
        raise Refusal("INVALID_ARGUMENT", "Choose filters supported by this Wiki view")
    filters = dict(filters)
    for key, value in filters.items():
        if key in ("field", "page_kind"):
            filters[key] = _label(value, "Filter")
        elif key in ("from_ms", "through_ms"):
            if value is None:
                raise Refusal("INVALID_ARGUMENT", "Give a date for each date bound")
            filters[key] = _wiki_date(value)
        elif key == "done":
            if type(value) is not bool:
                raise Refusal("INVALID_ARGUMENT", "The done filter is true or false")
        else:
            filters[key] = _identifier(value, key)
    if filters.get("from_ms", 0) > filters.get("through_ms", UNDATED):
        raise Refusal("INVALID_ARGUMENT", "The last date must follow the first date")

    names = args.get("columns", [])
    if not isinstance(names, list) or len(names) > MAX_COLUMNS or (names and kind != "table"):
        raise Refusal("INVALID_ARGUMENT", "A Table can show up to eight field columns")
    columns = [_label(name, "Column") for name in names]
    if len({name_key(name) for name in columns}) != len(columns):
        raise Refusal("INVALID_ARGUMENT", "Choose distinct Table columns")
    settings = {"filter": filters, "order": order, "columns": columns}
    if "rows" in args:
        rows = args["rows"]
        if kind != "table" or rows not in ("pages", "records") or (rows == "records" and filters):
            raise Refusal("INVALID_ARGUMENT", "Choose pages or section records for this Table")
        if rows == "records":
            settings["rows"] = rows
    if kind == "chart":
        unit = args.get("expected_unit")
        if "field" not in filters or not isinstance(unit, str) or (
                unit and (len(unit) > 32 or not _CHART_UNIT.fullmatch(unit))):
            raise Refusal("INVALID_ARGUMENT", "Choose one Chart field and its expected unit")
        settings["expected_unit"] = unit
    elif "expected_unit" in args:
        raise Refusal("INVALID_ARGUMENT", "Only a Chart has an expected unit")
    if "layout" in args:
        if kind != "table" or args["layout"] not in ("table", "list"):
            raise Refusal("INVALID_ARGUMENT", "Choose a table or list layout for this Table")
        if args["layout"] == "list":
            settings["layout"] = "list"
    return settings


def wiki_view_cursor(name, cursor):
    if (name == "knowledge_page_view" and isinstance(cursor, list) and len(cursor) == 4
            and cursor[-1] == "records"):
        version, position, key, _ = cursor
        if (type(version) is int and version >= 0 and type(position) is int and 0 <= position < 2**63
                and isinstance(key, str) and 0 < len(key) <= TEXT_LIMIT * 4):
            return
        raise Refusal("INVALID_ARGUMENT", "Use the cursor from the preceding Wiki view response")
    lengths = (3,) if name == "knowledge_task_history" else (3, 4, 5)
    if (not isinstance(cursor, list) or len(cursor) not in lengths
            or type(cursor[0]) is not int or cursor[0] < 0
            or any(not (type(value) is int and -(2**63) <= value < 2**63
                        or type(value) is str and len(value) <= 4000) for value in cursor)):
        raise Refusal("INVALID_ARGUMENT", "Use the cursor from the preceding Wiki view response")
    _identifier(cursor[-1], "Wiki view cursor ID")


def _rows(db, query, params, order, cursor, types, limit, *, descending=False, preview=None):
    if preview is not None:
        # Count every matching row, not only the ones shown.
        preview["total"] = db.execute("SELECT count(*) FROM (" + query + ")", params).fetchone()[0]
        if limit == 0:
            return []
    operator, direction = ("<", " DESC") if descending else (">", " ASC")
    if cursor is not None:
        if not isinstance(cursor, list) or len(cursor) != len(types) or any(
                type(value) is not expected for value, expected in zip(cursor, types)):
            raise Refusal("INVALID_ARGUMENT", "Use the cursor from the preceding Wiki view response")
        names = [f"after_{i}" for i in range(len(cursor))]
        params.update(zip(names, cursor))
        query += " AND (" + ",".join(order) + f") {operator} (" + ",".join(":" + k for k in names) + ")"
    query += " ORDER BY " + ",".join(key + direction for key in order) + " LIMIT :limit"
    return db.execute(query, dict(params, limit=limit + 1)).fetchall()


class WikiViews:
    def _current_view_page(self, db, actor, page_id):
        page = self._wiki_page(db, actor, page_id)
        if page["state"] != "current":
            raise Refusal("PAGE_STATE", "This action needs a current Wiki page")
        return page

    def _page_view_setting(self, db, page_id, section):
        row = db.execute("SELECT kind,config FROM knowledge_page_views WHERE page_id=? AND section=?",
                         (page_id, section)).fetchone()
        if row is None:
            return None
        data = json.loads(row["config"])
        setting = {"kind": row["kind"], **_config(row["kind"], data),
                   "set_by": data.get("set_by"), "view_revision": data.get("view_revision", 1)}
        if data.get("record_section"):
            setting["record_section"] = True
        return setting

    @staticmethod
    def _require_table_membership(db, wiki_id, page_id):
        if not db.execute("SELECT 1 FROM knowledge_wiki_pages WHERE wiki_id=? AND page_id=?",
                          (wiki_id, page_id)).fetchone():
            raise Refusal("PAGE_STATE", "Choose a current page in this Wiki")

    def _wiki_table_scope(self, db, actor, wiki, table):
        if not isinstance(table, dict) or table.keys() != {"page_id", "section"}:
            raise Refusal("INVALID_ARGUMENT", "Give the Table's page and section")
        page = self._wiki_page(db, actor, table["page_id"], checked_workspace=wiki["workspace_id"])
        if page["state"] != "current":
            raise Refusal("PAGE_STATE", "Choose a current page in this Wiki")
        self._require_table_membership(db, wiki["id"], page["id"])
        section = _label(table["section"], "Section")
        setting = self._page_view_setting(db, page["id"], section)
        if setting is None or setting["kind"] != "table":
            raise Refusal("INVALID_ARGUMENT", "Choose a section with a Table view")
        return page, section, setting

    def _table_research_agent(self, db, actor, wiki, page):
        workspace = wiki["workspace_id"]
        if page["workspace_id"] != workspace:
            return None
        researcher = (self._wiki_researcher(db, wiki) if wiki["mode"] == "learns"
                      else self._eligible_research_agent(db, workspace))
        if researcher is None or researcher["id"] == actor or self._closed(db, workspace) is not None:
            return None
        return dict(researcher)

    def _command_knowledge_page_view_set(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        required = {"section", "kind"}
        if (set(target) != {"page_id"} or required - args.keys()
                or args.keys() - required - {"filter", "order", "columns", "rows", "layout", "expected_unit"}):
            raise Refusal("INVALID_ARGUMENT", "Give a Wiki page section, view type and options")
        page = self._current_view_page(db, actor, target["page_id"])
        section, kind = _label(args["section"], "Section"), args["kind"]
        settings = _config(kind, args)
        previous = self._page_view_setting(db, page["id"], section)
        if kind == "table" and "layout" not in args and previous and previous.get("layout") == "list":
            settings["layout"] = "list"
        revision = previous["view_revision"] if previous else 0
        _revision(envelope["expected"], "view_revision", revision)
        result = {"page_id": page["id"], "section": section}
        if previous and previous["kind"] == kind and _config(kind, previous) == settings:
            return dict(result, view=previous, changed=False), []
        # The view can change without merging the field slots of existing record rows.
        if settings.get("rows") == "records" or (previous and previous.get("record_section")):
            settings["record_section"] = True
        settings.update(set_by=actor, view_revision=revision + 1)
        db.execute(
            "INSERT INTO knowledge_page_views(page_id,section,kind,config) VALUES (?,?,?,?) "
            "ON CONFLICT(page_id,section) DO UPDATE SET kind=excluded.kind,config=excluded.config",
            (page["id"], section, kind, _json(settings)),
        )
        _, affected = self._wiki_page_change(db, page["workspace_id"], page["id"])
        self._signal_knowledge_topic(db, page["topic_id"])
        return dict(result, view=dict(settings, kind=kind), changed=True), affected

    def _command_knowledge_task_add(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        required = {"section", "subject", "words", "sources"}
        if set(target) != {"page_id"} or required - args.keys() or args.keys() - required - {"date_ms", "owner_id", "dossier_id", "from_name"}:
            raise Refusal("INVALID_ARGUMENT", "Give a Wiki page section and the task's words and sources")
        page = self._current_view_page(db, actor, target["page_id"])
        self._topic(db, actor, page["topic_id"])
        section = _label(args["section"], "Section")
        date, owner = self._wiki_task_fields(db, page["workspace_id"], args)
        require_page_recording(db, actor, page["id"])
        from_name = _label(args["from_name"], "From") if "from_name" in args else None
        fields, sources = self._knowledge_fields(db, actor, page["topic_id"], {
            key: args[key] for key in ("subject", "words", "sources", "dossier_id") if key in args
        }, default_kind="task")
        fact_id, change = self._insert_knowledge_fact(
            db, actor, envelope["operation_id"], page["workspace_id"], page["topic_id"], fields, sources,
            0, _now_ms(), placement=(page["id"], None, section, None),
        )
        self._set_wiki_task_fields(db, fact_id, date, owner)
        result = dict(_knowledge_result(fact_id, 1), date_ms=date, owner_id=owner)
        if from_name is not None:
            db.execute("INSERT INTO knowledge_links(fact_id,rel,target_kind,target_id) VALUES (?,'task_from','name',?)",
                       (fact_id, from_name))
            result["from_name"] = from_name
        self._signal_knowledge_topic(db, page["topic_id"])
        self._signal_wiki_page(db, page["id"], page["workspace_id"])
        return result, [change]

    def _command_knowledge_field_add(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        if set(target) != {"page_id"} or set(args) != {"field", "section", "subject", "words", "sources"}:
            raise Refusal("INVALID_ARGUMENT", "Give a Wiki page, field, section and the fact's words and sources")
        page = self._current_view_page(db, actor, target["page_id"])
        self._topic(db, actor, page["topic_id"])
        section, label = _label(args["section"], "Section"), _label(args["field"], "Field")
        require_page_recording(db, actor, page["id"])
        fields, sources = self._knowledge_fields(db, actor, page["topic_id"], {
            key: args[key] for key in ("subject", "words", "sources")
        })
        field, _ = self._wiki_field(db, page["topic_id"], label, None)
        fact_id, change = self._insert_knowledge_fact(
            db, actor, envelope["operation_id"], page["workspace_id"], page["topic_id"], fields, sources,
            0, _now_ms(), placement=(page["id"], field, section, None),
        )
        # Adding never replaces a value. A filled one-value field refuses with FIELD_OCCUPIED.
        self._check_wiki_correction(
            db, {"id": fact_id, "about": page["id"], "field": field, "section": section}, fields[2],
            point_to_existing=True,
        )
        self._signal_knowledge_topic(db, page["topic_id"])
        self._signal_wiki_page(db, page["id"], page["workspace_id"])
        return _knowledge_result(fact_id, 1), [change]

    def _wiki_task_fields(self, db, workspace, args):
        date = _wiki_date(args.get("date_ms"))
        owner = args.get("owner_id")
        if owner is not None:
            owner = _identifier(owner, "owner_id")
            self._workspace(db, owner, workspace)
        return date, owner

    def _set_wiki_task_fields(self, db, fact_id, date, owner):
        if date is not None:
            db.execute("UPDATE knowledge_facts SET date_ms=? WHERE id=?", (date, fact_id))
        if owner is not None:
            db.execute("INSERT INTO knowledge_links(fact_id,rel,target_kind,target_id) VALUES (?,'task_owner','actor',?)",
                       (fact_id, owner))

    def _visible_task_owners(self, db, workspace, fact_ids):
        if not fact_ids:
            return {}
        return dict(db.execute(
            "SELECT l.fact_id,l.target_id FROM json_each(:facts) ids "
            "CROSS JOIN knowledge_links l ON l.fact_id=ids.value "
            "JOIN workspaces w ON w.id=:workspace "
            "WHERE l.rel='task_owner' AND l.target_kind='actor' AND "
            "(l.target_id=w.owner_id OR EXISTS (SELECT 1 FROM workspace_members m "
            "WHERE m.workspace_id=w.id AND m.actor_id=l.target_id))",
            {"facts": _json(fact_ids), "workspace": workspace},
        ))

    def _command_knowledge_task_done_set(self, db, actor, envelope):
        args = envelope["args"]
        if set(args) != {"done"} or type(args["done"]) is not bool:
            raise Refusal("INVALID_ARGUMENT", "Done must be true or false")
        fact = self._knowledge_write_target(db, actor, envelope, ("current",))
        if fact["kind"] != "task":
            raise Refusal("FACT_STATE", "Only a current task can be checked")
        prior = db.execute("SELECT done_ms,done_by FROM knowledge_facts WHERE id=?", (fact["id"],)).fetchone()
        done = args["done"]
        if done == (prior["done_ms"] is not None):
            return dict(_knowledge_result(fact["id"], fact["revision"], False), **dict(prior)), []
        now = _now_ms()
        after = {"done_ms": now if done else None, "done_by": actor if done else None}
        db.execute("UPDATE knowledge_facts SET done_ms=?,done_by=?,revision=revision+1 WHERE id=?",
                   (after["done_ms"], after["done_by"], fact["id"]))
        result, affected = self._change_knowledge_fact(
            db, actor, envelope, fact, "task_checked" if done else "task_unchecked",
            {"before": dict(prior), "after": after}, now=now,
        )
        return dict(result, **after), affected

    def _view_knowledge_task_history(self, db, actor, args):
        fact = self._knowledge_fact(db, actor, args.get("fact_id"))
        if fact["kind"] != "task":
            raise Refusal("FACT_STATE", "This history is for a task")
        limit = _page_size(args)
        rows = _rows(db, "SELECT h.id,h.target_revision,h.act,h.at_ms,h.actor_id,a.name,h.detail "
                     "FROM knowledge_history h JOIN actors a ON a.id=h.actor_id "
                     "WHERE h.target_kind='fact' AND h.target_id=:fact AND h.act IN ('task_checked','task_unchecked')",
                     {"fact": fact["id"]}, ("h.at_ms", "h.target_revision", "h.id"), args.get("cursor"),
                     (int, int, str), limit, descending=True)
        created = db.execute("SELECT created_ms FROM knowledge_facts WHERE id=?", (fact["id"],)).fetchone()[0]
        predecessor = self._knowledge_predecessor(db, dict(fact, created_ms=created))
        previous_task = predecessor is not None and predecessor["kind"] == "task"
        answer = {"instance_id": self.instance_id, "fact_id": fact["id"],
                  "supersedes_fact_id": predecessor["id"] if previous_task else None}
        return _bounded_page(answer, rows, limit,
                             lambda row: dict(row, detail=json.loads(row["detail"])),
                             lambda item: [item["at_ms"], item["target_revision"], item["id"]])

    def _view_knowledge_page_view(self, db, actor, args):
        page = self._current_view_page(db, actor, args.get("page_id"))
        section = _label(args.get("section"), "Section")
        limit = _page_size({"limit": 20, **args})
        setting = self._page_view_setting(db, page["id"], section)
        prefer_list = args.get("prefer_list", False)
        if type(prefer_list) is not bool:
            raise Refusal("INVALID_ARGUMENT", "The list preference is true or false")
        if prefer_list and setting and setting["kind"] == "table" and any(
            name_key(name) == "status" for name in setting["columns"]
        ):
            # Research Home prefers a status list without changing the page's view.
            setting = dict(setting, layout="list")
        answer = {"instance_id": self.instance_id, "page_id": page["id"], "section": section, "view": setting}
        settings_only = args.get("settings_only", False)
        if type(settings_only) is not bool:
            raise Refusal("INVALID_ARGUMENT", "Settings only must be true or false")
        cursor = args.get("cursor")
        if type(args.get("preview", False)) is not bool or (args.get("preview") and (cursor is not None or settings_only)):
            raise Refusal("INVALID_ARGUMENT", "A preview is one read, without a cursor")
        preview = {} if args.get("preview") else None
        if settings_only and cursor is not None:
            raise Refusal("INVALID_ARGUMENT", "A settings read has no rows to page")
        if setting is None or settings_only:
            return dict(answer, items=[], next_cursor=None)
        if cursor is not None and cursor[0] != setting["view_revision"]:
            raise Refusal("REVISION_CONFLICT", "The Wiki view settings changed. Read its first page again.")
        after = cursor[1:] if cursor is not None else None
        prefix = [setting["view_revision"]]
        timeline_day = None
        if setting["kind"] == "timeline" and "timeline_day_ms" in args:
            timeline_day = _wiki_date(args["timeline_day_ms"])
            if timeline_day is None or timeline_day % DAY_MS:
                raise Refusal("INVALID_ARGUMENT", "Give the reader's calendar day as UTC midnight")
            wiki = self._wiki(db, actor, args.get("wiki_id"))
            self._require_table_membership(db, wiki["id"], page["id"])
            if cursor is not None and (len(cursor) != 5 or after[0] != timeline_day):
                raise Refusal("REVISION_CONFLICT", "The Timeline day changed. Read its first page again.")
            after = after[1:] if after is not None else None
            prefix.append(timeline_day)
        if setting["kind"] == "table":
            wiki = self._wiki(db, actor, args.get("wiki_id"))
            self._require_table_membership(db, wiki["id"], page["id"])
            answer["research_agent"] = self._table_research_agent(db, actor, wiki, page)
            if setting.get("rows") == "records":
                rows, project, key = self._read_record_table(db, actor, page, wiki["id"], setting, section, after, limit, preview)
            else:
                rows, project, key = self._read_page_table(db, actor, setting, wiki["id"], after, limit, preview)
        elif setting["kind"] == "chart":
            wiki = self._wiki(db, actor, args.get("wiki_id"))
            self._require_table_membership(db, wiki["id"], page["id"])
            rows, project, key = self._read_page_chart(db, actor, page, setting, section, wiki["id"], after, limit, preview)
        else:
            rows, project, key = self._read_page_fact_view(
                db, actor, page, setting, section, after, limit, timeline_day=timeline_day, preview=preview,
            )
        page = _bounded_page(answer, rows, limit, project, lambda item: [*prefix, *key(item)])
        # A preview reads a Timeline from its latest date, so its place can't continue the saved order.
        return page if preview is None else dict(page, **preview, next_cursor=None)

    def _preview_counts(self, db, actor, page, wiki_id, section):
        """The totals a preview would return, from the same queries, without reading its rows."""
        setting = self._page_view_setting(db, page["id"], section)
        counts = {}
        if setting["kind"] == "table":
            if setting.get("rows") == "records":
                self._read_record_table(db, actor, page, wiki_id, setting, section, None, 0, counts)
            else:
                self._read_page_table(db, actor, setting, wiki_id, None, 0, counts)
        elif setting["kind"] in ("timeline", "checklist"):
            # The day only orders a Timeline's questions, so any day gives the same counts.
            self._read_page_fact_view(db, actor, page, setting, section, None, 0, preview=counts,
                                      timeline_day=0 if setting["kind"] == "timeline" else None)
        return {("row_count" if key == "total" else key): count for key, count in counts.items()}

    def _read_page_chart(self, db, actor, page, setting, section, wiki_id, cursor, limit, preview=None):
        filters = setting["filter"]
        params = {"page": page["id"], "section": section, "workspace": page["workspace_id"], "wiki": wiki_id,
                  "field": name_key(filters["field"]), "from_ms": filters.get("from_ms", 0),
                  "through_ms": filters.get("through_ms", UNDATED)}
        expected = setting["expected_unit"]
        # Reject a mixed series before returning any page of points.
        for row in db.execute("SELECT f.id,f.subject,f.value " + CHART_FACTS, params):
            parsed = parse_chart_value(row["value"])
            if parsed is None or parsed[1] != expected:
                label = repr(row["subject"][:120])
                unit = repr(expected) if expected else "no unit"
                raise Refusal("CHART_VALUE_INVALID",
                              f"Fact {row['id']} ({label}) must have a decimal value with {unit}.")

        rows = _rows(db, "SELECT f.id AS fact_id,f.revision AS fact_revision,f.subject,f.words,f.value,"
                     "f.date_ms,(f.state='proposed') AS proposed " + CHART_FACTS,
                     params, ("f.date_ms", "f.id"), cursor, (int, str), limit,
                     descending=setting["order"] == "reverse_date", preview=preview)
        actor_kind = self._actor_kind(db, actor)

        def project(row):
            amount, unit = parse_chart_value(row["value"])
            item = dict(row, amount=amount, unit=unit, proposed=bool(row["proposed"]),
                        sources=self._knowledge_read_sources(db, actor, actor_kind, row["fact_id"], 1))
            _add_date_precision(item)
            return item

        return rows, project, lambda item: [item["date_ms"], item["fact_id"]]

    def _read_page_fact_view(self, db, actor, page, setting, section, cursor, limit, *, timeline_day=None, preview=None):
        timeline = setting["kind"] == "timeline"
        due = setting["kind"] == "checklist" and setting["order"] == "due"
        params = {"page": page["id"], "section": section, "workspace": page["workspace_id"]}
        filters = setting["filter"]
        state_filter = "f.state='current'" if timeline_day is None else "f.state IN ('current','wrong')"
        base = (" FROM knowledge_facts f INDEXED BY knowledge_page_facts "
                f"WHERE f.about=:page AND {state_filter} AND f.section=:section AND f.workspace_id=:workspace")
        if timeline:
            sort = "f.date_ms"
            dates = "f.date_ms IS NOT NULL"
            for key, operator in (("from_ms", ">="), ("through_ms", "<=")):
                if key in filters:
                    dates += f" AND f.date_ms{operator}:{key}"
                    params[key] = filters[key]
            if "field" in filters:
                base += " AND f.field=:field"
                params["field"] = name_key(filters["field"])
            order, types = (sort, "f.id"), (int, str)
            if timeline_day is None:
                base += " AND " + dates
            else:
                sort = "(CASE WHEN f.kind='question' THEN :day ELSE f.date_ms END)"
                rank = "(f.kind<>'question')"
                params["day"] = timeline_day
                base += " AND ((f.kind<>'question' AND " + dates + ") OR " + TIMELINE_QUESTION + ")"
                order, types = (sort, rank, "f.id"), (int, int, str)
        else:
            sort = f"coalesce(f.date_ms,{UNDATED})" if due else "-f.created_ms"
            if due and cursor and len(cursor) == 3:
                done, date_key, fact_id = cursor
                if isinstance(date_key, str) and re.fullmatch(r"[1-9][0-9]{0,18}", date_key):
                    date_key = int(date_key)
                    if MAX_SAFE_JSON_INTEGER < date_key <= UNDATED:
                        cursor = [done, date_key, fact_id]
            base += " AND f.kind='task'"
            if "done" in filters:
                base += " AND (f.done_ms IS NOT NULL)=:done"
                params["done"] = filters["done"]
            if "owner_id" in filters:
                params["owner_id"] = filters["owner_id"]
                base += (" AND " + TASK_OWNER_FILTER +
                         " AND EXISTS (SELECT 1 FROM workspaces w WHERE w.id=:workspace AND "
                         "(w.owner_id=:owner_id OR EXISTS (SELECT 1 FROM workspace_members m "
                         "WHERE m.workspace_id=w.id AND m.actor_id=:owner_id)))")
            order, types = ("(f.done_ms IS NOT NULL)", sort, "f.id"), (int, int, str)
        select = ("SELECT f.id,f.revision AS fact_revision,f.kind,f.subject,f.words,f.field,f.value,"
                  "f.date_ms,f.done_ms,f.done_by,CASE WHEN f.kind='task' THEN ("
                  "SELECT l.target_id FROM knowledge_links l WHERE l.fact_id=f.id AND l.rel='task_from' "
                  "AND l.target_kind='name' LIMIT 1) END AS from_name," + sort + " AS sort_key")
        if timeline:
            select += ",f.state,f.confirmed_by,f.wrong_by"
        if timeline_day is not None:
            select += (",f.id AS fact_id,f.topic_id,f.section,f.field AS field_key,"
                       "(SELECT k.cardinality FROM knowledge_fields k WHERE k.topic_id=:topic AND k.name_key=f.field) "
                       "AS field_cardinality")
            params["topic"] = page["topic_id"]
        if timeline and preview is not None:
            # The tab places questions at today, where a few of them would push out every date.
            preview["questions"] = db.execute("SELECT count(*)" + base + " AND f.kind='question'", params).fetchone()[0]
            base += " AND f.kind<>'question'"
        rows = _rows(db, select + base, params, order, cursor, types, limit, preview=preview,
                     descending=setting["order"] == "reverse_date" or (timeline and preview is not None))
        questions = [row for row in rows[:limit] if row["kind"] == "question"] if timeline_day is not None else []
        existing_answers = self._questions_with_existing_answers(db, page, questions) if questions else set()
        actor_kind = self._actor(db, actor)["kind"]
        owners = self._visible_task_owners(db, page["workspace_id"],
                                          [row["id"] for row in rows[:limit] if row["kind"] == "task"])

        def project(row):
            item = dict(row, owner_id=owners.get(row["id"]),
                        sources=self._knowledge_read_sources(db, actor, actor_kind, row["id"], 1))
            item["fact_id"] = item.pop("id")
            _add_date_precision(item)
            if item["from_name"] is None:
                del item["from_name"]
            if timeline:
                item["validation_status"] = _validation_status(row)
                del item["state"], item["confirmed_by"], item["wrong_by"]
            if timeline_day is not None:
                del item["field_key"]
                cardinality = item.pop("field_cardinality")
                if item["kind"] == "question":
                    existing = item["fact_id"] in existing_answers
                    item["answer_options"] = {"inline": cardinality != "one" or not existing, "existing": existing}
            return item

        def key(item):
            if timeline_day is not None:
                return [item["sort_key"], int(item["kind"] != "question"), item["fact_id"]]
            tie = [] if timeline else [int(item["done_ms"] is not None)]
            sort_key = item["sort_key"]
            # Keep large due-date keys exact across JSON.parse, including the undated sentinel.
            if due and sort_key > MAX_SAFE_JSON_INTEGER:
                sort_key = str(sort_key)
            return [*tie, sort_key, item["fact_id"]]

        return rows, project, key

    def _read_page_table(self, db, actor, setting, wiki_id, cursor, limit, preview=None):
        by_name = setting["order"] == "name"
        sort = "p.name_key" if by_name else "m.position"
        query = (f"SELECT p.id,p.name,p.kind,p.topic_id,p.workspace_id,{sort} AS sort_key "
                 "FROM knowledge_wiki_pages m INDEXED BY knowledge_wiki_contents "
                 "CROSS JOIN knowledge_pages p ON p.id=m.page_id "
                 "CROSS JOIN workspaces w ON w.id=p.workspace_id "
                 "WHERE m.wiki_id=:wiki AND p.state='current' AND " + RECALL_READABLE)
        params = {"wiki": wiki_id, "actor": actor}
        if "page_kind" in setting["filter"]:
            params["page_kind"] = name_key(setting["filter"]["page_kind"])
            query += " AND actor_name_key(p.kind)=:page_kind"
        rows = _rows(db, query, params, (sort, "m.page_id"), cursor, (str if by_name else int, str), limit, preview=preview)

        listed = setting.get("layout") == "list"

        def project(row):
            cells = []
            for column in setting["columns"]:
                values = db.execute(
                    "SELECT f.id AS fact_id,coalesce(f.value,f.words) AS value FROM knowledge_facts f "
                    "INDEXED BY knowledge_page_facts WHERE f.about=? AND f.state='current' AND f.workspace_id=? AND f.field=? "
                    "AND f.kind<>'question' AND (NOT EXISTS (SELECT 1 FROM knowledge_page_views setting "
                    "WHERE setting.page_id=f.about AND setting.section=f.section "
                    "AND json_extract(setting.config,'$.record_section')=1) OR wiki_record_key(f.subject)=?) "
                    "ORDER BY f.section,f.created_ms DESC,f.id LIMIT ?",
                    (row["id"], row["workspace_id"], name_key(column), wiki_record_key(row["name"]), CELL_VALUES + 1),
                ).fetchall()
                cells.append({"column": column, "values": [dict(value) for value in values[:CELL_VALUES]],
                              "more": len(values) > CELL_VALUES})
            item = {"page_id": row["id"], "name": row["name"], "kind": row["kind"],
                    "topic_id": row["topic_id"], "sort_key": row["sort_key"], "cells": cells}
            if listed:
                item["disputed"] = [dict(value) for value in db.execute(
                    "SELECT f.id AS fact_id,f.field,f.value,f.words FROM knowledge_facts f "
                    "INDEXED BY knowledge_page_facts WHERE f.about=? AND f.state='wrong' AND f.workspace_id=? AND f.field IS NOT NULL "
                    "AND f.kind<>'question' AND wiki_record_key(f.subject)=? ORDER BY f.created_ms DESC,f.id LIMIT ?",
                    (row["id"], row["workspace_id"], wiki_record_key(row["name"]), DISPUTED_VALUES))]
            return item

        return rows, project, lambda item: [item["sort_key"], item["page_id"]]

    def _read_record_table(self, db, actor, page, wiki_id, setting, section, cursor, limit, preview=None):
        if cursor is not None:
            if len(cursor) != 3 or cursor[-1] != "records":
                raise Refusal("INVALID_ARGUMENT", "Use the cursor from the preceding Wiki view response")
            cursor = cursor[:-1]
        params = {"page": page["id"], "section": section, "workspace": page["workspace_id"], "state": "current",
                  "page_name": wiki_record_key(page["name"])}
        position = "0" if setting["order"] == "name" else "min(f.created_ms)"
        query = (
            "WITH records AS (SELECT wiki_record_key(f.subject) AS subject_key,min(f.subject) AS name,"
            "min(f.id) AS fact_id,"
            + position + " AS position" + RECORD_FACTS + " GROUP BY subject_key)"
            " SELECT * FROM records WHERE 1=1"
        )
        rows = _rows(db, query, params, ("position", "subject_key"), cursor, (int, str), limit, preview=preview)
        columns = {name_key(column): column for column in setting["columns"]}
        cells = {}
        if rows and columns:
            values = db.execute(
                "WITH ranked AS (SELECT wiki_record_key(f.subject) AS subject_key,f.field,f.id AS fact_id,"
                "coalesce(f.value,f.words) AS value,row_number() OVER (PARTITION BY wiki_record_key(f.subject),f.field"
                " ORDER BY f.created_ms DESC,f.id) AS rank" + RECORD_FACTS +
                " AND wiki_record_key(f.subject) IN (SELECT value FROM json_each(:subjects))"
                " AND f.field IN (SELECT value FROM json_each(:fields)))"
                " SELECT subject_key,field,fact_id,value FROM ranked WHERE rank<=:values ORDER BY rank",
                dict(params, subjects=_json([row["subject_key"] for row in rows[:limit]]),
                     fields=_json(list(columns)), values=CELL_VALUES + 1),
            )
            for value in values:
                cells.setdefault((value["subject_key"], value["field"]), []).append(
                    {"fact_id": value["fact_id"], "value": value["value"]})

        disputed, pages = {}, {}
        if rows and setting.get("layout") == "list":
            subjects = _json([row["subject_key"] for row in rows[:limit]])
            for value in db.execute(
                "WITH ranked AS (SELECT wiki_record_key(f.subject) AS subject_key,f.field,f.id AS fact_id,"
                "f.value,f.words,row_number() OVER (PARTITION BY wiki_record_key(f.subject)"
                " ORDER BY f.created_ms DESC,f.id) AS rank" + RECORD_FACTS +
                " AND wiki_record_key(f.subject) IN (SELECT value FROM json_each(:subjects)))"
                " SELECT * FROM ranked WHERE rank<=:values ORDER BY rank",
                dict(params, state="wrong", subjects=subjects, values=DISPUTED_VALUES),
            ):
                disputed.setdefault(value["subject_key"], []).append(
                    {"fact_id": value["fact_id"], "field": value["field"], "value": value["value"],
                     "words": value["words"]})
            # Follow the page when the subject names one readable member of this Wiki.
            pages = {row["name_key"]: row["id"] for row in db.execute(
                "SELECT min(p.id) AS id,p.name_key FROM knowledge_wiki_pages m INDEXED BY knowledge_wiki_contents "
                "CROSS JOIN knowledge_pages p ON p.id=m.page_id CROSS JOIN workspaces w ON w.id=p.workspace_id "
                "WHERE m.wiki_id=:wiki AND p.state='current' AND p.name_key IN (SELECT value FROM json_each(:subjects)) "
                "AND " + RECALL_READABLE + " GROUP BY p.name_key HAVING count(*)=1",
                {"subjects": subjects, "wiki": wiki_id, "actor": actor})}

        def project(row):
            record_cells = []
            for field, column in columns.items():
                values = cells.get((row["subject_key"], field), [])
                record_cells.append({"column": column, "values": values[:CELL_VALUES], "more": len(values) > CELL_VALUES})
            item = {"name": " ".join(row["name"].split()), "subject_key": row["subject_key"],
                    "fact_id": row["fact_id"], "sort_key": row["position"], "cells": record_cells}
            if setting.get("layout") == "list":
                item.update(disputed=disputed.get(row["subject_key"], []), page_id=pages.get(row["subject_key"]))
            return item

        return rows, project, lambda item: [item["sort_key"], item["subject_key"], "records"]
