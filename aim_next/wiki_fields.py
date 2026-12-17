from __future__ import annotations

from .contract import LIMITS, Refusal, _identifier
from .delivery import _now_ms
from .invite import name_key
from .knowledge import SOURCE_REF_BYTES, TEXT_LIMIT, _knowledge_text
from .message_edit import reading
from .research_wikis import FILE_SOURCE_CARRIER, SOURCE_VISIBLE


FIELD_NAME = "actor_name_key(coalesce(k.name,f.field,f.subject))"
FIELD_JOIN = "LEFT JOIN knowledge_fields k ON k.topic_id=:topic AND k.name_key=f.field"
UPDATED = """coalesce((SELECT h.at_ms FROM knowledge_history h INDEXED BY knowledge_history_target
    WHERE h.target_kind='fact' AND h.target_id=f.id AND h.workspace_id=:workspace
    ORDER BY h.at_ms DESC LIMIT 1),f.created_ms)"""
NOT_KNOWN = """(f.kind='unknown' OR (f.kind='question' AND (
    f.state<>'current' OR f.field IS NOT NULL OR NOT EXISTS (
        SELECT 1 FROM knowledge_links link INDEXED BY knowledge_link_target
        CROSS JOIN knowledge_facts answer ON answer.id=link.fact_id
        WHERE link.target_kind='fact' AND link.target_id=f.id AND link.rel='answers'
          AND answer.workspace_id=:workspace AND answer.kind<>'question' AND answer.state IN ('current','wrong')
    ))))"""
FIELD_VALUE = f"CASE WHEN {NOT_KNOWN} THEN 'not known yet' ELSE actor_name_key(coalesce(f.value,f.words)) END"
STATUS = f"""CASE WHEN f.state='wrong' OR f.wrong_by IS NOT NULL THEN 2
                 WHEN {NOT_KNOWN} THEN 3
                 WHEN f.confirmed_by IS NOT NULL THEN 1 ELSE 0 END"""
# Match the Wiki's String.trim() before choosing its source label or fallback.
SOURCE_WHITESPACE = "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"
SOURCE_LABEL = """coalesce(nullif(trim(s.label,:source_whitespace),''), CASE s.kind
    WHEN 'message' THEN 'Message' WHEN 'page' THEN 'Notebook page'
    WHEN 'file' THEN 'File' ELSE s.ref END)"""
SOURCE_NAMES = {"message": "Message", "page": "Notebook page", "file": "File"}
FACT_SOURCES = f"""(SELECT s.*, {FILE_SOURCE_CARRIER} AS carrier_id
                     FROM knowledge_sources s WHERE s.fact_id=f.id) s"""
SOURCE_ORDER = f"""coalesce((SELECT actor_name_key({SOURCE_LABEL}) FROM {FACT_SOURCES}
                      WHERE {SOURCE_VISIBLE} ORDER BY s.kind,s.ref LIMIT 1),'')"""
SOURCE_MATCH = f"""EXISTS (SELECT 1 FROM {FACT_SOURCES}
    WHERE (instr(actor_name_key({SOURCE_LABEL}),:query)>0 OR instr(actor_name_key(s.ref),:query)>0)
      AND {SOURCE_VISIBLE})"""
SORT_COLUMNS = {
    "field": ("field_name", "field_value", "id"),
    "source": ("source_order", "field_name", "field_value", "id"),
    "status": ("status_order", "field_name", "field_value", "id"),
    "updated": ("updated_ms", "field_name", "field_value", "id"),
}


def matching_citation(source, query):
    if source is None:
        return None
    label = source.get("label", "").strip(SOURCE_WHITESPACE) or SOURCE_NAMES.get(source["kind"], source["ref"])
    if query in name_key(label):
        return source
    if query in name_key(source["ref"]):
        return {**source, "label": source["ref"]}
    return None


def fields_options(value):
    if not isinstance(value, dict) or value.keys() - {"sort", "direction", "filter"}:
        raise Refusal("INVALID_ARGUMENT", "Give Fields sort, direction and filter options")
    sort, direction = value.get("sort", "field"), value.get("direction", "asc")
    if not isinstance(sort, str) or sort not in SORT_COLUMNS or direction not in ("asc", "desc"):
        raise Refusal("INVALID_ARGUMENT", "Choose a Wiki Fields column and sort direction")
    words = _knowledge_text(value.get("filter", ""), "Fields filter").strip()
    return {"sort": sort, "direction": direction, "filter": name_key(words)}


def fields_cursor(options, cursor):
    if cursor is None:
        return
    error = Refusal("INVALID_ARGUMENT", "Use the cursor from the same Wiki Fields sort and filter")
    columns = SORT_COLUMNS[options["sort"]]
    if not isinstance(cursor, dict) or cursor.keys() != {"fields", "key"} or cursor["fields"] != options:
        raise error
    key = cursor["key"]
    if not isinstance(key, list) or len(key) != len(columns):
        raise error
    for column, part in zip(columns, key):
        if column == "id":
            _identifier(part, "fact cursor")
        elif column == "updated_ms":
            if type(part) is not int or not 0 <= part < 2**63:
                raise error
        elif column == "status_order":
            if type(part) is not int or part not in (0, 1, 2, 3):
                raise error
        elif not isinstance(part, str) or len(part) > 3 * max(TEXT_LIMIT, SOURCE_REF_BYTES):
            raise error


def read_fields(db, actor, options, cursor, params, scope, value_columns):
    sort, direction, query = (options[name] for name in ("sort", "direction", "filter"))
    current = reading.get()
    params.update(actor=actor, agent=current is not None and current.agent,
                  hold_since=(current.now if current else _now_ms()) - LIMITS["edit_hold_ms"],
                  source_whitespace=SOURCE_WHITESPACE)
    total = "totals.fact_count"
    if query:
        total = f"(SELECT count(*) FROM knowledge_facts f INDEXED BY knowledge_page_facts WHERE f.about=:page {scope})"
        params["query"] = query
        scope += (f" AND (instr({FIELD_NAME},:query)>0"
                  f" OR instr({FIELD_VALUE},:query)>0"
                  f" OR {SOURCE_MATCH})")
    columns = SORT_COLUMNS[sort]
    order = ",".join(f"{column} {direction}" for column in columns)
    picked_order = ",".join(f"picked.{column} {direction}" for column in columns)
    after = ""
    if cursor is not None:
        comparison = ">" if direction == "asc" else "<"
        bindings = [f"after_{column}" for column in columns]
        params.update(zip(bindings, cursor["key"]))
        after = f"WHERE ({','.join(columns)}){comparison}({','.join(':' + name for name in bindings)})"
    # Only the requested page's indexed range is sorted. Keep the materialized
    # rows narrow and project fact bodies and marked names after the limit.
    sort_column = {
        "field": "",
        "source": f", {SOURCE_ORDER} AS source_order",
        "status": f", {STATUS} AS status_order",
        "updated": f", {UPDATED} AS updated_ms",
    }[sort]
    updated = "picked.updated_ms" if sort == "updated" else UPDATED
    keys = ",".join("picked." + column for column in columns)
    rows = db.execute(f"""
        WITH matched AS MATERIALIZED (
            SELECT f.id,{FIELD_NAME} AS field_name,{FIELD_VALUE} AS field_value{sort_column}
            FROM knowledge_facts f INDEXED BY knowledge_page_facts {FIELD_JOIN}
            WHERE f.about=:page {scope}
        ), picked AS (
            SELECT * FROM matched {after}
            ORDER BY {order} LIMIT :limit
        )
        SELECT {value_columns},{updated} AS updated_ms,json_array({keys}) AS fields_key,{NOT_KNOWN} AS field_unknown,
               totals.fact_count,totals.field_count,{total} AS total_fact_count
        FROM (SELECT count(*) AS fact_count,count(DISTINCT field_name) AS field_count FROM matched) totals
        LEFT JOIN picked ON true
        LEFT JOIN knowledge_facts f ON f.id=picked.id
        {FIELD_JOIN}
        ORDER BY {picked_order}
    """, params).fetchall()
    counts = {name: rows[0][name] for name in ("fact_count", "field_count", "total_fact_count")}
    return (rows if rows[0]["fact_id"] is not None else []), counts
