from __future__ import annotations

"""Capacity probes shared by explicit Health callers."""

import json

from . import covers, dossier_feed, hosted_recovery, outcome_asks, piece_clock, route_pins, runner_sources


# The default selection uses public topic summaries, not the message history.
DEFAULT_TOPIC_LIMIT = 1024


def default_topic(db, workspace_id):
    row = db.execute(
        "WITH candidates AS ("
        " SELECT id,replaced_by FROM topics INDEXED BY workspace_topic_order"
        " WHERE workspace_id=:workspace AND archived=0 AND (state='done')=0"
        " ORDER BY list_position DESC,id DESC LIMIT :probe_limit"
        ") SELECT c.id FROM candidates c CROSS JOIN topic_summaries s ON s.topic_id=c.id"
        " WHERE c.replaced_by IS NULL AND (SELECT count(*) FROM candidates)<=:limit"
        " ORDER BY s.message_count DESC,c.id LIMIT 1",
        {"workspace": workspace_id, "limit": DEFAULT_TOPIC_LIMIT, "probe_limit": DEFAULT_TOPIC_LIMIT + 1},
    ).fetchone()
    return row[0] if row else None


def _count(db, select, limit, **params):
    return db.execute(
        "SELECT count(*) FROM (" + select + " LIMIT :probe_limit)",
        dict(params, probe_limit=limit + 1),
    ).fetchone()[0]


def _reading(name, label, scope, count, limit, *, bounded=True):
    percent = None if count is None else count * 100 // limit
    status = ("unavailable" if count is None else
              "capacity" if count >= limit else
              "warning" if count * 5 >= limit * 4 else "ok")
    return dict(name=name, label=label, scope=scope, count=count, limit=limit, percent=percent,
                status=status, at_least=bounded and count == limit + 1)


def _forecast_count(db):
    row = db.execute("SELECT substr(CAST(value AS BLOB),1,?) FROM metadata WHERE key=?",
                     (piece_clock.STATE_BYTES + 1, piece_clock.DUE)).fetchone()
    if row is None:
        return 0
    if len(row[0]) > piece_clock.STATE_BYTES:
        return None
    try:
        queue = json.loads(row[0])
    except (ValueError, RecursionError):
        return None
    return len(queue) if isinstance(queue, list) else None


def _instance(db):
    scope = {"kind": "instance"}
    payload_limit = covers._GLOBAL_PAYLOAD_LIMIT
    payloads = _count(db, "SELECT 1 FROM message_acts a INDEXED BY cover_payloads WHERE "
                      + covers._INDEXED_PAYLOAD, payload_limit)
    yield _reading("_GLOBAL_PAYLOAD_LIMIT", "Indexed cover payload revisions", scope, payloads, payload_limit)
    rollout_limit = hosted_recovery.ROLLOUT_STATE_LIMIT
    for label, select in (
        ("Hosted seats", "SELECT 1 FROM hosted_seats"),
        ("Open hosted turns", "SELECT 1 FROM hosted_turns INDEXED BY hosted_turns_open WHERE final_status IS NULL"),
    ):
        yield _reading("ROLLOUT_STATE_LIMIT", label, scope, _count(db, select, rollout_limit), rollout_limit)
    for label, prefix in (
        ("Stored route pins", route_pins.KEY_PREFIX),
        ("Hosted recovery records", hosted_recovery.PREFIX),
    ):
        indexed = "SELECT 1 FROM metadata WHERE key>=:prefix AND key<:end"
        count = _count(db, indexed, rollout_limit, prefix=prefix, end=prefix[:-1] + ";")
        yield _reading("ROLLOUT_STATE_LIMIT", label, scope, count, rollout_limit)
    plan_limit = runner_sources.PLAN_LIMIT
    plans = _count(db, "SELECT 1 FROM hosted_seats INDEXED BY hosted_seats_active WHERE end_state IS NOT 'ended'",
                   plan_limit)
    yield _reading("PLAN_LIMIT", "Unretired hosted seats", scope, plans, plan_limit)
    yield _reading("QUEUE_LIMIT", "Pending piece forecasts", scope, _forecast_count(db), piece_clock.QUEUE_LIMIT,
                   bounded=False)


def _record_count(db, workspace_id, history, select, limit):
    # The Ask-only query can examine historical entries without an Ask.
    # Bound that input too so a sparse outcome cannot hold Health open.
    budget = 4 * limit
    if _count(db, history, budget, workspace=workspace_id) > budget:
        return None
    return _count(db, select, limit, workspace=workspace_id)


def measure(db, actor, workspace_id, topic):
    readings = list(_instance(db))
    if workspace_id is not None:
        scope = {"kind": "outcome", "id": workspace_id}
        for name, label, history, select, limit in (
            ("_RECORD_STAGE_LIMIT", "Stage entries with Asks", outcome_asks._stage_asks(),
             outcome_asks._RECORD_STAGE_ROWS, outcome_asks._RECORD_STAGE_LIMIT),
            ("_RECORD_TARGET_LIMIT", "Target revisions with Asks",
             "SELECT 1 FROM outcome_target_revisions WHERE workspace_id=:workspace",
             outcome_asks._RECORD_TARGET_ROWS, outcome_asks._RECORD_TARGET_LIMIT),
        ):
            count = _record_count(db, workspace_id, history, select, limit)
            readings.append(_reading(name, label, scope, count, limit))
    scope = {"kind": "topic"}
    count = None
    if topic is not None:
        scope["id"] = topic["id"]
        count = dossier_feed.front_page_root_count(db, actor, topic)
    readings.append(_reading("_FRONT_PAGE_ROOT_LIMIT", "Open dossier roots", scope, count,
                             dossier_feed._FRONT_PAGE_ROOT_LIMIT))
    return readings


def report_lines(readings):
    lines = ["Core capacity"]
    for reading in readings:
        scope = reading["scope"]
        where = scope["kind"] + (" " + scope["id"] if "id" in scope else "")
        count, limit = reading["count"], reading["limit"]
        if count is None:
            usage = f"unavailable (limit {limit:,})"
            if scope == {"kind": "topic"}:
                usage += " · choose a readable topic with --topic"
        else:
            prefix = "at least " if reading["at_least"] else ""
            usage = f"{prefix}{count:,}/{limit:,} ({prefix}{reading['percent']}%)"
            if reading["status"] == "capacity":
                usage += " · at capacity" if count == limit else " · crossed"
            elif reading["status"] == "warning":
                usage += " · warning"
        lines.append(f"  {reading['label']} ({reading['name']}, {where}) · {usage}")
    return lines
