from __future__ import annotations

"""Bounded observations from the authenticated reader's browser."""

import json

from .contract import Refusal, _json

PREFIX = "topic_open_timing:"
LIMIT = 20
READ_LIMIT = 96
MILESTONES = {"document_ms", "script_loaded_ms", "script_ran_ms", "first_card_ms", "burst_ms", "ready_ms"}
WAITS = {"journal_lock", "journal_database", "initial_editor", "recovery_discovery"}


def validate(row):
    from .action_performance import BUILD, identity, number, require
    from .validation import VIEWS

    fields = {"v", "kind", "opening", "id", "topic_id", "messages", "build", "browser", "device",
              "started_ms", "elapsed_ms", "reads", "dropped_reads", "tasks"} | MILESTONES
    require(type(row) is dict and fields <= row.keys() <= fields | {"waits_ms"})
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
    if "waits_ms" in row:
        waits = row["waits_ms"]
        require(type(waits) is dict and waits.keys() <= WAITS and all(number(value, elapsed) for value in waits.values()))
    require(all(row[k] is not None for k in ("script_ran_ms", "burst_ms", "ready_ms")))
    require(row["opening"] != "switch" or row["document_ms"] is None)
    reads = row["reads"]
    require(type(row["dropped_reads"]) is int and 0 <= row["dropped_reads"] <= 10000000)
    require(type(reads) is list and len(reads) <= READ_LIMIT)
    for read in reads:
        require(type(read) is dict and set(read) == {"view", "start_ms", "end_ms"})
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


def openings_for(store, db, actor, workspace_id):
    if workspace_id is None:
        return {"instance_id": store.instance_id, "limit": LIMIT, "items": saved(db, actor)}
    workspace = store._workspace(db, actor, workspace_id)
    owner = workspace["owner_id"]
    if owner != actor and db.execute(
            "SELECT 1 FROM delegation_grants g JOIN workspace_members m "
            "ON m.workspace_id=g.workspace_id AND m.actor_id=g.writer_id "
            "WHERE g.workspace_id=? AND g.principal_id=? AND g.writer_id=? AND g.revoked_ms IS NULL",
            (workspace_id, owner, actor)).fetchone() is None:
        raise Refusal("FORBIDDEN", "Opening timing belongs to its reader")
    items = []
    for entry in saved(db, owner):
        if entry["workspace_id"] != workspace_id:
            continue
        try:
            topic = store._topic(db, actor, entry["topic_id"])
        except Refusal:
            continue
        if topic["workspace_id"] == workspace_id:
            items.append(entry)
    return {"instance_id": store.instance_id, "limit": LIMIT, "items": items}
