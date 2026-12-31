from __future__ import annotations

"""Bounded observations from the authenticated reader's browser."""

import json
import re
from contextlib import contextmanager
from contextvars import ContextVar
from statistics import median

from .contract import Refusal, _json
from .speed_checks import METRICS

PREFIX = "topic_open_timing:"
LIMIT = 20
READ_LIMIT = 96
REPORT_LIMIT = 48 * 1024
BUSY_CODES = ("SERVER_BUSY", "DATABASE_BUSY", "AUTHORITY_BUSY")
TRANSPORT_COUNTS = ("tries", "admission_samples", "store_samples", "busy_waits", "refused", "failed")
TRANSPORT_TIMES = ("aim_admission_ms", "aim_store_ms", "busy_wait_ms")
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


_cache_passes = ContextVar("opening_cache_passes", default=None)


@contextmanager
def observe_caches():
    """Only the HTTP owner records the feed walks, including an exposure reread."""
    passes = []
    token = _cache_passes.set(passes)
    try:
        yield passes
    finally:
        _cache_passes.reset(token)


class CachePass:
    front = exchange = "bypass"

    def lookup_exchange(self, result):
        self.exchange = result if self.exchange in ("bypass", result) else "mixed"


def begin_cache_pass():
    passes = _cache_passes.get()
    if passes is not None:
        current = CachePass()
        passes.append(current)
        return current


def validate_transport(transport, number, require, *, opening):
    fields = set(TRANSPORT_COUNTS) | set(TRANSPORT_TIMES) | {"busy"}
    require(type(transport) is dict and fields <= transport.keys() <= fields | {"display_retry_ms", "cache_passes"})
    require(all(type(transport[k]) is int and 0 <= transport[k] <= 10000000 for k in TRANSPORT_COUNTS))
    tries, busy = transport["tries"], transport["busy"]
    require(type(busy) is dict and busy.keys() <= set(BUSY_CODES) and
            all(type(count) is int and 0 < count <= tries for count in busy.values()))
    require(sum(busy.values()) + transport["refused"] + transport["failed"] <= tries)
    require(transport["busy_waits"] <= tries)
    require(number(transport["busy_wait_ms"]))
    require("display_retry_ms" not in transport or number(transport["display_retry_ms"]))
    for duration, samples in (("aim_admission_ms", "admission_samples"), ("aim_store_ms", "store_samples")):
        require(transport[samples] <= tries and number(transport[duration], optional=True) and
                (transport[duration] is None) == (transport[samples] == 0))
    if "cache_passes" in transport:
        passes = transport["cache_passes"]
        require(opening and tries == transport["store_samples"] == 1 and not busy
                and not transport["failed"] and not transport["refused"] and not transport["busy_waits"])
        require(type(passes) is list and 1 <= len(passes) <= 2)
        for entry in passes:
            require(type(entry) is dict and entry.keys() == {"front", "exchange"}
                    and entry["front"] in ("hit", "miss", "bypass")
                    and entry["exchange"] in ("hit", "miss", "mixed", "bypass"))


def validate_startup(startup, build, elapsed, number, require):
    require(type(startup) is dict and startup.keys() ==
            {"build", "prefetch", "app", "startup_app", "dependencies_end_ms"})
    require(startup["build"] == build and re.fullmatch("[0-9a-f]{20}", build) is not None)
    require(startup["prefetch"] in (None, "completed", "timed-out", "skipped", "failed", "pending"))
    finish = startup["dependencies_end_ms"]
    require(number(finish, elapsed, optional=True))
    for key in ("app", "startup_app"):
        part = startup[key]
        require(type(part) is dict and part.keys() == {"transfer_bytes", "encoded_bytes", "response_end_ms"})
        for field in ("transfer_bytes", "encoded_bytes"):
            size = part[field]
            require(size is None or type(size) is int and 0 <= size < 2 ** 53)
        end = part["response_end_ms"]
        require(number(end, elapsed, optional=True))
        require(finish is None or end is not None and end <= finish)


def validate(row):
    from .action_performance import BUILD, identity, number, require
    from .validation import VIEWS

    fields = {"v", "kind", "opening", "id", "topic_id", "messages", "build", "browser", "device",
              "started_ms", "elapsed_ms", "reads", "dropped_reads", "tasks"} | MILESTONES
    optional = {"waits_ms", "star_reads", "busy_fallbacks", "outcome", "startup",
                "visible_at_start", "hidden_ms", "cards_shown_ms", "page"}
    require(type(row) is dict and fields <= row.keys() <= fields | DOCUMENT_PHASES | optional)
    require(type(row["v"]) is int and row["v"] == 1 and row["kind"] == "topic_open")
    require("page" not in row or row["page"] == "clew")
    require(row["opening"] in ("cold", "switch") and identity(row["id"]))
    terminal = "outcome" in row
    if terminal:
        require(row["outcome"] in ("refused", "failed") and row["topic_id"] is None and row["messages"] == 0)
    else:
        require(identity(row["topic_id"]))
    require(type(row["build"]) is str and BUILD.fullmatch(row["build"]) is not None)
    require(row["browser"] in ("chromium", "firefox", "webkit", "other") and
            row["device"] in ("desktop", "tablet", "phone"))
    require(type(row["messages"]) is int and 0 <= row["messages"] <= 10000000)
    require(type(row["started_ms"]) is int and 0 <= row["started_ms"] < 100000000000000)
    elapsed = row["elapsed_ms"]
    require(number(elapsed) and all(number(row[k], elapsed, optional=True) for k in MILESTONES))
    require(row.get("visible_at_start") is None or type(row["visible_at_start"]) is bool)
    for key in ("hidden_ms", "cards_shown_ms"):
        if row.get(key) is not None:
            require(row["first_card_ms"] is not None and number(row[key], row["first_card_ms"]))
    if "startup" in row:
        require(row["opening"] == "cold")
        validate_startup(row["startup"], row["build"], elapsed, number, require)
    phases = DOCUMENT_PHASES.intersection(row)
    require(not phases or row["opening"] == "cold")
    require(all(number(row[k], elapsed, optional=True) for k in phases))
    if "waits_ms" in row:
        waits = row["waits_ms"]
        require(type(waits) is dict and waits.keys() <= WAIT_LABELS.keys() and
                all(number(value, elapsed) for value in waits.values()))
    if terminal:
        require(all(row[k] is None for k in ("first_card_ms", "burst_ms", "ready_ms")))
    else:
        require(all(row[k] is not None for k in ("script_ran_ms", "burst_ms", "ready_ms")))
    require(row["opening"] != "switch" or row["document_ms"] is None)
    reads = row["reads"]
    require(type(row["dropped_reads"]) is int and 0 <= row["dropped_reads"] <= 10000000)
    stars = row.get("star_reads")
    require(stars is None or type(stars) is int and 0 <= stars <= 10000000)
    require(type(reads) is list and len(reads) <= READ_LIMIT)
    if "busy_fallbacks" in row:
        count = row["busy_fallbacks"]
        require(type(count) is int and 0 <= count <= 10000000)
    for read in reads:
        fields = {"view", "start_ms", "end_ms"}
        require(type(read) is dict and fields <= read.keys() <= fields | {"trigger", "transport"})
        require("trigger" not in read or read["trigger"] in READ_TRIGGERS)
        require(type(read["view"]) is str and (read["view"] in ("bootstrap", "build") or read["view"] in VIEWS))
        require(number(read["start_ms"], elapsed) and number(read["end_ms"], optional=True))
        require(read["end_ms"] is None or read["end_ms"] >= read["start_ms"])
        if "transport" in read:
            validate_transport(read["transport"], number, require,
                               opening=not terminal and read["view"] == "topic_opening" and read["end_ms"] is not None)
    if terminal:
        require(any(read.get("transport", {}).get("tries", 0) for read in reads))
    task = row["tasks"]
    require(type(task) is dict and set(task) == {"source", "busy_ms", "script_ms", "layout_ms"})
    require(task["source"] in (None, "longtask", "long-animation-frame") and
            all(number(task[k], optional=True) for k in ("busy_ms", "script_ms", "layout_ms")))
    require(len(_json(row).encode("utf-8")) <= REPORT_LIMIT)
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
    ordered = sorted(rows.values(), key=lambda row: (row["started_ms"], row["received_ms"], row["id"]), reverse=True)
    newest = []
    remaining = {False: LIMIT, True: LIMIT}
    for entry in ordered:
        terminal = "outcome" in entry
        if remaining[terminal]:
            newest.append(entry)
            remaining[terminal] -= 1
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
        rows = saved(db, actor)
        attempts = [entry for entry in rows if "outcome" in entry]
        return {"instance_id": store.instance_id, "limit": LIMIT, "items": [entry for entry in rows if "outcome" not in entry],
                **({"attempts": attempts} if attempts else {})}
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


def transport_summary(entry):
    reads = [read["transport"] for read in entry["reads"] if "transport" in read]
    if not reads and "busy_fallbacks" not in entry:
        return {}
    retry_waits = [read["display_retry_ms"] for read in reads if "display_retry_ms" in read]
    result = {"measured_reads": len(reads), "busy_fallbacks": entry.get("busy_fallbacks"),
              "display_retries": len(retry_waits), "display_retry_ms": round(sum(retry_waits), 3)}
    for key in TRANSPORT_COUNTS:
        result[key] = sum(read[key] for read in reads) if reads else None
    for key in TRANSPORT_TIMES:
        durations = [read[key] for read in reads if read[key] is not None]
        result[key] = round(sum(durations), 3) if durations else None
    result["busy"] = {key: sum(read["busy"].get(key, 0) for read in reads) for key in BUSY_CODES} if reads else None
    return {"transport": result}


def visibility_summary(entry):
    visible, hidden = entry.get("visible_at_start"), entry.get("hidden_ms")
    if visible is False or (hidden is not None and hidden > 0):
        group = "interrupted"
    elif visible is True and hidden == 0:
        group = "visible"
    else:
        group = "unknown"
    return {**({"page": "clew"} if entry.get("page") == "clew" else {}),
            "visibility": group, "visible_at_start": visible, "hidden_ms": hidden,
            "cards_shown_ms": entry.get("cards_shown_ms")}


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
            **visibility_summary(entry),
            **transport_summary(entry),
        })
    envelope = {key: answer[key] for key in ("instance_id", "limit") if key in answer}
    attempts = [{"started_ms": entry["started_ms"], "opening": entry["opening"], "browser": entry["browser"],
                 "outcome": entry["outcome"], "elapsed_ms": entry["elapsed_ms"],
                 **visibility_summary(entry),
                 **transport_summary(entry)} for entry in answer.get("attempts", [])]
    return {**envelope, "items": items, **({"attempts": attempts} if attempts else {})}


def _median(values):
    available = [value for value in values if value is not None]
    return median(available) if available else None


def _measured(value, target):
    measured = f"{value:,.2f}".rstrip("0").rstrip(".")
    if measured == f"{target:,}" and value > target:
        measured = "just over " + measured
    return measured


def speed(db, actor):
    entries = [entry for entry in saved(db, actor) if "outcome" not in entry]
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
