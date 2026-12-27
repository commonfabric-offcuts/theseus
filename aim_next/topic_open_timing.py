from __future__ import annotations

"""Bounded observations from the authenticated reader's browser."""

import json
from statistics import median

from .contract import Refusal, _json
from .speed_checks import METRICS

PREFIX = "topic_open_timing:"
LIMIT = 20
READ_LIMIT = 96
READ_TRIGGERS = ("initial", "link_destination", "linked_reader", "commit", "reading", "visibility", "recorded")
MILESTONES = {"document_ms", "script_loaded_ms", "script_ran_ms", "first_card_ms", "burst_ms", "ready_ms"}
DOCUMENT_PHASES = {"document_dns_ms", "document_connect_ms", "document_tls_ms",
                   "document_request_start_ms", "document_response_start_ms", "document_response_end_ms"}
WAIT_LABELS = {
    "journal_lock": "journal lock",
    "journal_database": "journal database",
    "initial_editor": "initial editor",
    "recovery_discovery": "recovery discovery",
}
SPEED_TARGETS = {slug: target for slug, _, _, target in METRICS}


def validate(row):
    from .action_performance import BUILD, identity, number, require
    from .validation import VIEWS

    fields = {"v", "kind", "opening", "id", "topic_id", "messages", "build", "browser", "device",
              "started_ms", "elapsed_ms", "reads", "dropped_reads", "tasks"} | MILESTONES
    require(type(row) is dict and fields <= row.keys() <= fields | DOCUMENT_PHASES | {"waits_ms", "star_reads"})
    require(type(row["v"]) is int and row["v"] == 1 and row["kind"] == "topic_open")
    require(row["opening"] in ("cold", "switch") and identity(row["id"]))
    require(identity(row["topic_id"]))
    require(type(row["build"]) is str and BUILD.fullmatch(row["build"]) is not None)
    require(row["browser"] in ("chromium", "firefox", "webkit", "other") and
            row["device"] in ("desktop", "tablet", "phone"))
    require(type(row["messages"]) is int and 0 <= row["messages"] <= 10000000)
    require(type(row["started_ms"]) is int and 0 <= row["started_ms"] < 100000000000000)
    elapsed = row["elapsed_ms"]
    require(number(elapsed) and all(number(row[k], elapsed, optional=True) for k in MILESTONES))
    phases = DOCUMENT_PHASES.intersection(row)
    require(not phases or row["opening"] == "cold")
    require(all(number(row[k], elapsed, optional=True) for k in phases))
    if "waits_ms" in row:
        waits = row["waits_ms"]
        require(type(waits) is dict and waits.keys() <= WAIT_LABELS.keys() and
                all(number(value, elapsed) for value in waits.values()))
    require(all(row[k] is not None for k in ("script_ran_ms", "burst_ms", "ready_ms")))
    require(row["opening"] != "switch" or row["document_ms"] is None)
    reads = row["reads"]
    require(type(row["dropped_reads"]) is int and 0 <= row["dropped_reads"] <= 10000000)
    stars = row.get("star_reads")
    require(stars is None or type(stars) is int and 0 <= stars <= 10000000)
    require(type(reads) is list and len(reads) <= READ_LIMIT)
    for read in reads:
        fields = {"view", "start_ms", "end_ms"}
        require(type(read) is dict and fields <= read.keys() <= fields | {"trigger"})
        require("trigger" not in read or read["trigger"] in READ_TRIGGERS)
        require(type(read["view"]) is str and (read["view"] in ("bootstrap", "build") or read["view"] in VIEWS))
        require(number(read["start_ms"], elapsed) and number(read["end_ms"], optional=True))
        require(read["end_ms"] is None or read["end_ms"] >= read["start_ms"])
    task = row["tasks"]
    require(type(task) is dict and set(task) == {"source", "busy_ms", "script_ms", "layout_ms"})
    require(task["source"] in (None, "longtask", "long-animation-frame") and
            all(number(task[k], optional=True) for k in ("busy_ms", "script_ms", "layout_ms")))
    require(len(_json(row).encode("utf-8")) <= 16384)
    return row


def saved(db, actor):
    answer = db.execute("SELECT value FROM metadata WHERE key=?", (PREFIX + actor,)).fetchone()
    return json.loads(answer[0]) if answer else []


def retain(db, actor, entries):
    original = saved(db, actor)
    rows = {entry["id"]: entry for entry in original}
    old_ids = set(rows)
    for entry in entries:
        rows.setdefault(entry["id"], entry)
    newest = sorted(rows.values(), key=lambda row: (row["started_ms"], row["received_ms"], row["id"]),
                    reverse=True)[:LIMIT]
    if newest != original:
        db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                   (PREFIX + actor, _json(newest)))
    return sum(entry["id"] not in old_ids for entry in entries)


def delegated_workspaces(db, actor, reader):
    return {row[0] for row in db.execute(
            "SELECT g.workspace_id FROM delegation_grants g JOIN workspace_members m "
            "ON m.workspace_id=g.workspace_id AND m.actor_id=g.writer_id "
            "JOIN workspaces w ON w.id=g.workspace_id AND w.owner_id=g.principal_id "
            "WHERE g.principal_id=? AND g.writer_id=? AND g.revoked_ms IS NULL", (reader, actor))}


def openings_for(store, db, actor, workspace_id, reader=None):
    if workspace_id is None and reader in (None, actor):
        return {"instance_id": store.instance_id, "limit": LIMIT, "items": saved(db, actor)}
    if workspace_id is None:
        allowed = delegated_workspaces(db, actor, reader)
        if not allowed:
            raise Refusal("FORBIDDEN", "Opening timing belongs to its reader")
    else:
        workspace = store._workspace(db, actor, workspace_id)
        reader = workspace["owner_id"]
        allowed = {workspace_id}
        if reader != actor and workspace_id not in delegated_workspaces(db, actor, reader):
            raise Refusal("FORBIDDEN", "Opening timing belongs to its reader")
    items = []
    for entry in saved(db, reader):
        if entry["workspace_id"] not in allowed:
            continue
        try:
            topic = store._topic(db, actor, entry["topic_id"])
        except Refusal:
            continue
        if topic["workspace_id"] == entry["workspace_id"]:
            items.append(entry)
    return {"instance_id": store.instance_id, "limit": LIMIT, "items": items}


def opening_times(entry):
    first_card = entry["first_card_ms"]
    if first_card is None:
        return None, None
    return max(0, first_card - entry["burst_ms"]), max(0, entry["ready_ms"] - first_card)


def display_rows(answer):
    items = []
    for entry in answer["items"]:
        card, ready = opening_times(entry)
        # Reads can overlap and finish after the first card or even after ready.
        # Dropped reads have no interval and are counted separately.
        reads = entry["reads"]
        ends = [read["end_ms"] for read in reads if read["end_ms"] is not None]
        items.append({
            "started_ms": entry["started_ms"], "browser": entry["browser"], "opening": entry["opening"],
            "messages": entry["messages"], "card_after_reads_ms": card, "ready_after_card_ms": ready,
            "waits_ms": {key: entry.get("waits_ms", {}).get(key) for key in WAIT_LABELS},
            "reads": len(reads), "dropped_reads": entry["dropped_reads"],
            "burst_ms": entry["burst_ms"], "first_card_ms": entry["first_card_ms"], "ready_ms": entry["ready_ms"],
            "last_read_end_ms": max(ends, default=None), "missing_read_ends": len(reads) - len(ends),
        })
    envelope = {key: answer[key] for key in ("instance_id", "limit") if key in answer}
    return {**envelope, "items": items}


def _median(values):
    available = [value for value in values if value is not None]
    return median(available) if available else None


def _measured(value, target):
    measured = f"{value:,.2f}".rstrip("0").rstrip(".")
    if measured == f"{target:,}" and value > target:
        measured = "just over " + measured
    return measured


def speed(db, actor):
    entries = saved(db, actor)
    if not entries:
        return {"text": "No openings recorded yet", "alert": False, "measures": []}
    times = [opening_times(entry) for entry in entries]
    waits = {}
    for wait, label in WAIT_LABELS.items():
        value = _median(entry.get("waits_ms", {}).get(wait) for entry in entries)
        if value is not None:
            waits[label] = value
    slowest = max(waits, key=waits.get) if waits else None
    wait_words = f"Slowest wait ({slowest})" if slowest else "Slowest wait"
    metrics = (
        ("First card after reads", _median(card for card, _ in times), SPEED_TARGETS["cold-card"], "ms"),
        ("Ready after first card", _median(ready for _, ready in times), SPEED_TARGETS["cold-ready"], "ms"),
        ("Star reads", _median(entry.get("star_reads") for entry in entries), SPEED_TARGETS["cold-stars"], "reads"),
        (wait_words, waits.get(slowest), SPEED_TARGETS["cold-ready"], "ms"),
    )
    measures = []
    missed = []
    for label, value, target, unit in metrics:
        measured = f"{_measured(value, target)} {unit}" if value is not None else "unavailable"
        alert = value is not None and value > target
        measures.append({"text": f"{label} · {measured} · target {target:,} {unit}", "alert": alert})
        if alert:
            missed.append((label, value, target, unit))
    count = len(entries)
    window = "in your last open" if count == 1 else "across your last 2 opens" if count == 2 else f"(median of your last {count} opens)"
    if missed:
        label, value, target, unit = max(missed, key=lambda entry: entry[1] / entry[2])
        measured = _measured(value, target)
        worst = (f"{label} reached {measured} (target {target:,})" if unit == "reads"
                 else f"{label} took {measured} ms (target {target:,} ms)")
        more = f" · +{len(missed) - 1} more" if len(missed) > 1 else ""
        text = f"Over target {window}. {worst}{more}."
    elif any(value is not None for _, value, _, _ in metrics):
        text = f"Recorded timings within target {window}"
    else:
        text = f"No timings available {window}"
    return {"text": text, "alert": bool(missed), "measures": measures}
