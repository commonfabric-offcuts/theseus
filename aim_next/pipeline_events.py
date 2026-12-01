from __future__ import annotations

"""A window and continuation over the pipeline's existing records."""

from heapq import merge
from itertools import islice, repeat
import json

from .contract import LIMITS, Refusal, _json, _page_size


MAX_MS = 2 ** 63 - 1
MAX_WINDOW = 48 * 60 * 60 * 1000

PLACEMENT_ROWS = """
    SELECT e.seq, e.seq AS position, 0 AS step, e.ms, e.by, e.number, e.kind, e.payload
    FROM pipeline_events e INDEXED BY pipeline_recent
    WHERE e.workspace_id=:workspace AND (
        e.kind='added' OR (e.kind='moved'
            AND json_extract(e.payload,'$.before.section')='later'
            AND json_extract(e.payload,'$.after.section')='next'))
"""

STAGES = """
    SELECT e.seq, {position} AS position, {step} AS step, {time} AS ms, {by} AS by, e.stage_id AS kind, e.round,
           e.left_outcome, e.workspace_id, e.piece_id, p.topic_id
    FROM pipeline_stage_entries e INDEXED BY {index}
    JOIN pipeline_pieces p ON p.id=e.piece_id AND p.kind='piece'
    {join}
    WHERE e.workspace_id=:workspace AND {stages}
"""
STAGE_ENTRIES = "e.stage_id IN ('build','wait')"
OPEN_STAGES = STAGES.format(position="e.seq", step=1, time="e.entered_ms", by="e.entered_by", index="open_entries", join="",
                            stages=STAGE_ENTRIES + " AND e.left_ms IS NULL")
CLOSED_STAGES = STAGES.format(position="e.seq", step=1, time="e.entered_ms", by="e.entered_by", index="stage_history", join="",
                              stages=STAGE_ENTRIES + " AND e.left_ms IS NOT NULL")
# Leaving Review writes the following entry in the same act. That entry's
# sequence makes the decision visible to a cursor past the older Review entry.
REVIEW_DECISIONS = STAGES.format(position="following.seq", step=0, time="e.left_ms", by="e.left_by", index="stage_history",
                                join="JOIN pipeline_stage_entries following ON following.seq="
                                     "(SELECT next.seq FROM pipeline_stage_entries next "
                                     "WHERE next.piece_id=e.piece_id AND next.seq>e.seq ORDER BY next.seq LIMIT 1) "
                                     "AND following.entered_ms=e.left_ms",
                                stages="e.stage_id='review' AND e.left_ms IS NOT NULL "
                                       "AND e.left_outcome IN ('approved','held','sent back')")

RELEASE_ROWS = """
    SELECT f.seq, f.seq AS position, 0 AS step, f.ms, r.number AS release, r.deployed_ms,
           (SELECT json_group_array(number) FROM (
                SELECT member.value AS number FROM json_each(r.items) member
                CROSS JOIN pipeline_items i
                WHERE i.workspace_id=f.workspace_id AND i.number=member.value
                ORDER BY member.key)) AS items
    FROM pipeline_facts f INDEXED BY pipeline_fact_order
    JOIN releases r ON r.number=json_extract(f.payload,'$.release')
    WHERE f.workspace_id=:workspace AND f.kind='record'
"""


def _integer(value, minimum=0, maximum=MAX_MS):
    return type(value) is int and minimum <= value <= maximum


def _window(window):
    if (not isinstance(window, dict) or set(window) != {"from_ms", "until_ms"}
            or not all(_integer(value) for value in window.values())
            or not 1 <= window["until_ms"] - window["from_ms"] <= MAX_WINDOW):
        raise Refusal("INVALID_ARGUMENT", "Pipeline events need a UTC millisecond window of at most 48 hours")
    return window


def _position(args, identity):
    if "cursor" not in args:
        return _window(args.get("window")), [(0, 0), (0, 0), (0, 0)]
    cursor = args["cursor"]
    if ("window" in args or not isinstance(cursor, dict)
            or set(cursor) != set(identity) | {"window", "after"}
            or type(cursor["v"]) is not int):
        raise Refusal("INVALID_ARGUMENT", "Use one pipeline event window or its cursor")
    if any(cursor[key] != value for key, value in identity.items()):
        raise Refusal("RESYNC_REQUIRED", "Pipeline event cursor belongs to another reader, outcome or authority")
    window = _window(cursor["window"])
    positions = cursor["after"]
    if (not isinstance(positions, list) or len(positions) != 3
            or any(not isinstance(key, list) or len(key) != 2 or not _integer(key[0])
                   or not _integer(key[1], 0, int(rank == 1)) for rank, key in enumerate(positions))):
        raise Refusal("INVALID_ARGUMENT", "Invalid pipeline event position")
    return window, positions[:]


def _source(db, select, after, params, extra=""):
    return db.execute(
        "SELECT * FROM (" + select + ") WHERE ms>=:from_ms AND ms<:until_ms "
        "AND position>=:seq AND (position,step)>(:seq,:step) " + extra +
        " ORDER BY position,step LIMIT :count", dict(params, seq=after[0], step=after[1]))


def _key(row):
    return row["position"], row["step"]


def _entry_revision(db, entry):
    # These commands each enter one stage for this piece. Pair the actor's
    # entries and committed receipts in reverse order, including the start.
    receipt = db.execute(
        "SELECT json_extract(o.outcome,'$.result.pipeline_revision') AS revision "
        "FROM pipeline_stage_entries e CROSS JOIN operations o "
        "WHERE e.seq=? AND o.actor_id=e.entered_by "
        "AND o.kind IN ('pipeline.piece_start','pipeline.stage_enter') "
        "AND json_extract(o.outcome,'$.result.piece_id')=e.piece_id "
        "ORDER BY revision DESC LIMIT 1 OFFSET ("
        "SELECT count(*) FROM pipeline_stage_entries later "
        "JOIN pipeline_stage_entries here ON here.seq=? AND later.piece_id=here.piece_id "
        "WHERE later.seq>here.seq AND later.entered_by=here.entered_by)", (entry, entry)).fetchone()
    return receipt[0] if receipt else None


def _same_ms_drops(db, row, numbers):
    # A move receipt names its placement event. Compare the revisions in
    # the same outcome, and fence out any drop from an earlier piece.
    start = db.execute("SELECT min(seq) FROM pipeline_stage_entries WHERE piece_id=?", (row["piece_id"],)).fetchone()[0]
    started = _entry_revision(db, start)
    entered = _entry_revision(db, row["position"])
    if started is None or entered is None or started == entered:
        return set()
    return {r[0] for r in db.execute(
        "SELECT DISTINCT e.number FROM json_each(?) member "
        "CROSS JOIN pipeline_events e ON e.workspace_id=? AND e.number=member.value "
        "WHERE e.ms=? AND e.kind='moved' "
        "AND json_extract(e.payload,'$.after.section')='dropped' "
        "AND json_extract(e.payload,'$.before.section') IS NOT 'dropped' "
        "AND EXISTS (SELECT 1 FROM operations o "
        "WHERE o.actor_id=e.by AND o.kind='pipeline.item_move' "
        "AND json_extract(o.outcome,'$.result.event')=e.seq "
        "AND json_extract(o.outcome,'$.result.pipeline_revision')>? "
        "AND json_extract(o.outcome,'$.result.pipeline_revision')<?)",
        (_json(numbers), row["workspace_id"], row["ms"], started, entered))}


def _members_at(db, row):
    members = db.execute(
        "SELECT number,left_ms,left_reason FROM pipeline_piece_members "
        "WHERE piece_id=? AND (left_ms IS NULL OR left_ms>=?) ORDER BY rowid",
        (row["piece_id"], row["ms"])).fetchall()
    tied = [member["number"] for member in members
            if member["left_ms"] == row["ms"] and member["left_reason"] == "dropped"]
    dropped = _same_ms_drops(db, row, tied) if tied else ()
    return [member["number"] for member in members if member["number"] not in dropped]


def _event(db, row, rank):
    event = {"id": "%d:%d" % (rank, row["seq"]), "ms": row["ms"]}
    if rank == 0:
        payload = json.loads(row["payload"])
        section = payload.get("section") if row["kind"] == "added" else "next"
        return dict(event, kind="filed" if row["kind"] == "added" else "moved",
                    by=row["by"], section=section, items=[row["number"]])
    if rank == 2:
        return dict(event, kind="release", release=row["release"], deployed_ms=row["deployed_ms"],
                    items=json.loads(row["items"]))
    event.update(kind=row["kind"], by=row["by"], piece_id=row["piece_id"], topic_id=row["topic_id"],
                 round=row["round"], items=_members_at(db, row))
    if row["kind"] == "review":
        event["outcome"] = "approved" if row["left_outcome"] == "approved" else "held"
    return event


def read_pipeline_events(db, args, identity, ships, versions):
    limit = _page_size(args)
    window, after = _position(args, identity)
    params = dict(window, workspace=identity["workspace_id"], count=limit + 1)
    base = dict(instance_id=identity["instance_id"], workspace_id=identity["workspace_id"], relevant_versions=versions)
    cursor = dict(identity, window=window)
    placements = _source(db, PLACEMENT_ROWS, after[0], params)
    stages = merge(*(_source(db, select, after[1], params)
                     for select in (OPEN_STAGES, CLOSED_STAGES, REVIEW_DECISIONS)), key=_key)
    releases = _source(db, RELEASE_ROWS, after[2], params, "AND items<>'[]'") if ships else ()
    # Use each source's next record, advancing that source only when its
    # event is returned. A concurrent commit in another source can share a
    # timestamp with the last event without disappearing behind the cursor.
    streams = [zip(repeat(rank), rows) for rank, rows in enumerate((placements, stages, releases))]
    ordered = merge(*streams, key=lambda item: (item[1]["ms"], item[0], _key(item[1])))
    rows = list(islice(ordered, limit + 1))
    items = []
    size = len(_json(dict(base, items=[], has_more=False,
                         cursor=dict(cursor, after=[[MAX_MS, 1]] * 3))).encode("utf-8"))
    for rank, row in rows[:limit]:
        item = _event(db, row, rank)
        item_size = len(_json(item).encode("utf-8")) + 1
        if size + item_size > LIMITS["summary_utf8_bytes"]:
            if not items:
                raise Refusal("VIEW_TOO_LARGE", "A pipeline event cannot fit in one page")
            break
        items.append(item)
        size += item_size
        after[rank] = _key(row)
    more = len(rows) > len(items)
    return dict(base, items=items, has_more=more, cursor=dict(cursor, after=[list(key) for key in after]))
