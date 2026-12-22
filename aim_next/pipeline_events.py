from __future__ import annotations

"""A window and continuation over the pipeline's existing records."""

from heapq import merge
from itertools import islice, repeat
import json

from .contract import LIMITS, Refusal, _identifier, _json, _page_size
from .delegation import DELEGATED_OPERATION
from .piece_clock import PREFIX as CLOCK_PREFIX
from .stacks import MEMBERS, StackRoots
from .validation import COMMANDS
from .whispers import VISIBLE


MAX_MS = 2 ** 63 - 1
MAX_WINDOW = 48 * 60 * 60 * 1000
WRITING_VERSIONS = (2, 4)
COMMAND_VERSIONS = (3, 4)
OTHER_COMMAND_KINDS = frozenset(("media.remove", "schedule.deliver", "schedule.complete", "schedule.plan"))
STEPS_BY_VERSION = {
    1: (0, 1, 0),
    2: (0, 1, 0, 1, 0),
    3: (0, 1, 0, 0, 0, 0),
    4: (0, 1, 0, 1, 0, 0),
}

PLACEMENT_ROWS = """
    SELECT e.seq, e.seq AS position, 0 AS step, e.ms, e.by, e.writer_id, e.number, e.kind, e.payload
    FROM pipeline_events e INDEXED BY pipeline_recent
    WHERE e.workspace_id=:workspace AND (
        e.kind='added' OR (e.kind='moved' AND (
            (json_extract(e.payload,'$.before.section')='later'
             AND json_extract(e.payload,'$.after.section')='next')
            OR (:approvals AND json_extract(e.payload,'$.because_grant_seq') IS NOT NULL))))
"""

STAGES = """
    SELECT e.seq, {position} AS position, {step} AS step, {time} AS ms, {by} AS by, {writer} AS writer_id, e.stage_id AS kind, e.round,
           e.left_outcome, e.workspace_id, e.piece_id, p.topic_id
    FROM pipeline_stage_entries e INDEXED BY {index}
    JOIN pipeline_pieces p ON p.id=e.piece_id AND p.kind='piece'
    {join}
    WHERE e.workspace_id=:workspace AND {stages}
"""
STAGE_ENTRIES = "e.stage_id IN ('build','wait')"
OPEN_STAGES = STAGES.format(position="e.seq", step=1, time="e.entered_ms", by="e.entered_by", writer="e.writer_id", index="open_entries", join="",
                            stages=STAGE_ENTRIES + " AND e.left_ms IS NULL")
CLOSED_STAGES = STAGES.format(position="e.seq", step=1, time="e.entered_ms", by="e.entered_by", writer="e.writer_id", index="stage_history", join="",
                              stages=STAGE_ENTRIES + " AND e.left_ms IS NOT NULL")
# Leaving Review writes the following entry in the same act. That entry's
# sequence makes the decision visible to a cursor past the older Review entry.
REVIEW_DECISIONS = STAGES.format(position="following.seq", step=0, time="e.left_ms", by="e.left_by", writer="following.writer_id", index="stage_history",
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


MESSAGE_ROWS = """
    SELECT m.seq, m.seq AS position, m.sent_ms AS ms, m.id, m.topic_id,
           m.author_id AS by, m.writer_id, m.addressees, m.reply_to, m.private_to
    FROM topics t INDEXED BY workspace_topics
    CROSS JOIN messages m INDEXED BY topic_messages ON m.topic_id=t.id
    WHERE t.workspace_id=:workspace AND m.seq>=:seq AND (m.seq>:seq OR :step=0)
      AND m.sent_ms>=:from_ms AND m.sent_ms<:until_ms AND """ + VISIBLE + """
    ORDER BY m.seq LIMIT :count
"""

PAGE_ROWS = """
    SELECT i.seq, i.seq AS position, 0 AS step, NULL AS ms, i.id, i.scope_kind, i.scope_id, i.creator_id
    FROM memory_items i INDEXED BY scoped_memory_items
    JOIN memory_revisions r ON r.item_id=i.id AND r.revision=i.current_revision
    WHERE i.scope_kind='workspace' AND i.scope_id=:workspace AND i.seq>:seq AND r.deleted=0
    UNION ALL
    SELECT i.seq, i.seq AS position, 0 AS step, NULL AS ms, i.id, i.scope_kind, i.scope_id, i.creator_id
    FROM topics t INDEXED BY workspace_topics
    CROSS JOIN memory_items i INDEXED BY scoped_memory_items ON i.scope_kind='topic' AND i.scope_id=t.id
    JOIN memory_revisions r ON r.item_id=i.id AND r.revision=i.current_revision
    WHERE t.workspace_id=:workspace AND i.seq>:seq AND r.deleted=0
    ORDER BY position LIMIT :count
"""


# The time index finds the first possible row on a fresh window. From then
# on, seek through the journal by insertion order even if wall time goes back.
COMMAND_ROWS = """
    SELECT o.rowid AS seq, o.rowid AS position, 0 AS step,
           o.recorded_ms AS ms, o.actor_id AS by, o.writer_id, o.kind AS command_kind
    FROM operations o NOT INDEXED
    LEFT JOIN metadata grant_scope ON o.writer_id IS NOT NULL AND grant_scope.key=
        '""" + DELEGATED_OPERATION + """'||json_array(o.writer_id,json_extract(o.outcome,'$.operation_id'))
    WHERE o.rowid > CASE WHEN :seq = 0 THEN (
          SELECT min(first.rowid) - 1 FROM operations first INDEXED BY operations_recorded
          WHERE first.recorded_ms >= :from_ms AND first.recorded_ms < :until_ms
        ) ELSE :seq END
      AND o.recorded_ms >= :from_ms AND o.recorded_ms < :until_ms
      AND ((o.writer_id IS NULL AND (o.actor_id = (SELECT owner_id FROM workspaces WHERE id=:workspace)
           OR EXISTS (SELECT 1 FROM workspace_members
                      WHERE workspace_id=:workspace AND actor_id=o.actor_id)))
           OR (o.writer_id IS NOT NULL AND json_extract(grant_scope.value,'$[1]')=:workspace))
    ORDER BY o.rowid LIMIT :count
"""


# Hosted starts are recorded in seat order. The finish clock is display data.
TOOL_TURN_CANDIDATES = """
    WITH seats(actor_id) AS (
        SELECT owner_id FROM workspaces WHERE id=:workspace
        UNION SELECT actor_id FROM workspace_members WHERE workspace_id=:workspace
    )
    SELECT h.recipient_id, h.rowid, h.finished_ms
    FROM hosted_turns h
    JOIN seats s ON s.actor_id=h.recipient_id
    WHERE h.mode='start' AND h.finished_ms IS NOT NULL AND h.tool_usage IS NOT NULL
      AND EXISTS (
          SELECT 1 FROM hosted_turn_topics origin
          JOIN topics t ON t.id=origin.topic_id
          WHERE origin.attempt_id=h.attempt_id AND t.workspace_id=:workspace
      )
    ORDER BY h.recipient_id, h.rowid DESC
"""


# A tally includes all hands of a turn. Topic provenance omits private and
# non-message deliveries. Check the enclosing recorded delivery range too:
# Core keeps the bounds, but cannot recover exactly which rows were pending
# at notice time. Uncertain scope withholds the aggregate.
TOOL_TURN_TALLY = """
    SELECT json_extract(h.tool_usage, '$.kinds') AS kinds
    FROM hosted_turns h
    WHERE h.rowid=:rowid AND NOT EXISTS (
        SELECT 1 FROM hosted_turns hand INDEXED BY hosted_turns_turn
        LEFT JOIN wake_attempts claim ON claim.id=hand.attempt_id
        WHERE hand.thread_id=h.thread_id AND hand.turn_id=h.turn_id
          AND (hand.recipient_id IS NOT h.recipient_id OR claim.id IS NULL
            OR NOT EXISTS (
                SELECT 1 FROM hosted_turn_topics origin WHERE origin.attempt_id=hand.attempt_id
            )
            OR EXISTS (
                SELECT 1 FROM hosted_turn_topics origin
                LEFT JOIN topics t ON t.id=origin.topic_id
                WHERE origin.attempt_id=hand.attempt_id AND t.workspace_id IS NOT :workspace
            )
            OR EXISTS (
                SELECT 1 FROM deliveries d INDEXED BY recipient_deliveries
                LEFT JOIN messages m ON m.id=d.message_id
                LEFT JOIN topics t ON t.id=m.topic_id
                WHERE d.recipient_id=hand.recipient_id
                  AND d.state IN ('pending','acknowledged','held','cancelled')
                  AND d.seq>coalesce(claim.handed_seq,0)
                  AND d.seq<=max(claim.captured_seq,hand.announced_seq)
                  AND (t.workspace_id IS NOT :workspace OR d.answer_id IS NOT NULL OR NOT (""" + VISIBLE + """))
            )
          )
    )
"""


def _tool_turn_snapshot(db, workspace, actor):
    scope = dict(workspace=workspace, actor=actor)
    latest = {}
    # Choose in reader scope. A later unreadable candidate cannot displace
    # the tally the reader already sees.
    for row in db.execute(TOOL_TURN_CANDIDATES, scope):
        seat = row["recipient_id"]
        if seat in latest:
            continue
        tally = db.execute(TOOL_TURN_TALLY, dict(scope, rowid=row["rowid"])).fetchone()
        if tally is not None:
            latest[seat] = dict(id="turn:%d" % row["rowid"], by=seat, ms=row["finished_ms"],
                                kinds=json.loads(tally["kinds"]))
    return list(latest.values())


def _integer(value, minimum=0, maximum=MAX_MS):
    return type(value) is int and minimum <= value <= maximum


def _window(window):
    if (not isinstance(window, dict) or set(window) != {"from_ms", "until_ms"}
            or not all(_integer(value) for value in window.values())
            or not 1 <= window["until_ms"] - window["from_ms"] <= MAX_WINDOW):
        raise Refusal("INVALID_ARGUMENT", "Pipeline events need a UTC millisecond window of at most 48 hours")
    return window


def _position(args, identity):
    options = (("include_writing", WRITING_VERSIONS), ("include_commands", COMMAND_VERSIONS))
    for option, _ in options:
        if option in args and type(args[option]) is not bool:
            raise Refusal("INVALID_ARGUMENT", option + " must be true or false")
    if "cursor" not in args:
        version = 1 + int(args.get("include_writing", False)) + 2 * int(args.get("include_commands", False))
        return _window(args.get("window")), [(0, 0)] * len(STEPS_BY_VERSION[version]), version
    cursor = args["cursor"]
    if ("window" in args or not isinstance(cursor, dict)
            or set(cursor) != set(identity) | {"window", "after"}
            or type(cursor["v"]) is not int):
        raise Refusal("INVALID_ARGUMENT", "Use one pipeline event window or its cursor")
    version = cursor["v"]
    if version not in STEPS_BY_VERSION or any(cursor[key] != value for key, value in identity.items() if key != "v"):
        raise Refusal("RESYNC_REQUIRED", "Pipeline event cursor belongs to another reader, outcome or authority")
    for option, versions in options:
        if option in args and args[option] != (version in versions):
            raise Refusal("INVALID_ARGUMENT", "The pipeline event cursor keeps its " + option + " choice")
    window = _window(cursor["window"])
    positions = cursor["after"]
    steps = STEPS_BY_VERSION[version]
    if (not isinstance(positions, list) or len(positions) != len(steps)
            or any(not isinstance(key, list) or len(key) != 2 or not _integer(key[0])
                   or not _integer(key[1], 0, maximum) for maximum, key in zip(steps, positions))):
        raise Refusal("INVALID_ARGUMENT", "Invalid pipeline event position")
    return window, positions[:], version


def _source(db, select, after, params, extra=""):
    return db.execute(
        "SELECT * FROM (" + select + ") WHERE ms>=:from_ms AND ms<:until_ms "
        "AND position>=:seq AND (position,step)>(:seq,:step) " + extra +
        " ORDER BY position,step LIMIT :count", dict(params, seq=after[0], step=after[1]))


def _key(row):
    return row["position"], row["step"]


def _first_reply_root(db, roots, first_by_root, row):
    if row["reply_to"] is None or row["private_to"] is not None:
        return None
    try:
        root = roots.root(row["id"])
    except Refusal as error:
        if error.code != "STACK_CHANGED":
            raise
        return None
    if root == row["id"]:
        return None
    if root not in first_by_root:
        # The canonical dossier can contain joined roots. A root that joined
        # is a member but does not count as a reply just for having joined.
        first_by_root[root] = db.execute(
            MEMBERS + " SELECT min(m.seq) FROM members p CROSS JOIN messages m ON m.id=p.id"
            " WHERE m.id<>:root AND m.reply_to IS NOT NULL",
            {"actor": "", "root": root}).fetchone()[0]
    return root if row["seq"] == first_by_root[root] else None


def _writing_rows(db, after, params):
    roots = StackRoots(db, "")
    first_by_root = {}
    last, step = after
    # The last message may still owe a dossier event. Rereading it must
    # leave room for the usual lookahead over the following messages.
    count = params["count"] + int(last > 0 and step == 0)
    for row in db.execute(MESSAGE_ROWS, dict(params, seq=last, step=step, count=count)):
        if row["seq"] > last:
            yield dict(row, step=0)
        root = _first_reply_root(db, roots, first_by_root, row)
        if root is not None:
            yield dict(row, step=1, root_id=root)


def _subjects(db, message, workspace):
    return [row[0] for row in db.execute(
        "SELECT CAST(ref AS INTEGER) FROM message_subjects WHERE message_id=? AND workspace_id=? AND kind='item' "
        "ORDER BY CAST(ref AS INTEGER)", (message, workspace))]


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


def _open_lanes(db, workspace, after, remaining):
    if after is not None:
        _identifier(after, 'lane_after')
    cap = LIMITS['page_max']
    rows = db.execute(
        "SELECT p.id AS piece_id,e.stage_id,json_extract(c.value,'$.lane') AS actor_id "
        "FROM pipeline_stage_entries e INDEXED BY open_entries "
        "JOIN pipeline_pieces p ON p.id=e.piece_id AND p.kind='piece' "
        "LEFT JOIN metadata c ON c.key=?||p.id "
        "WHERE e.workspace_id=? AND e.left_ms IS NULL AND e.piece_id>? "
        "ORDER BY e.piece_id LIMIT ?", (CLOCK_PREFIX, workspace, after or '', cap + 1)).fetchall()
    version = int(db.execute("SELECT value FROM metadata WHERE key='commit_seq'").fetchone()[0])
    # Actor IDs are bounded in code points. Leave room for event records
    # even if the same answer includes the latest tool tallies.
    budget = min(24 * 1024, remaining)
    items, size = [], 64
    for row in rows[:cap]:
        item = dict(row)
        size += len(_json(item).encode('utf-8')) + 1
        if size > budget:
            if not items:
                raise Refusal('VIEW_TOO_LARGE', 'Read the open lanes without tool tallies')
            break
        items.append(item)
    return {'items': items, 'commit_seq': version,
            'after': items[-1]['piece_id'] if len(rows) > len(items) else None}


def _piece_lanes(db, piece_id):
    row = db.execute("SELECT json_extract(value,'$.lanes') FROM metadata WHERE key=?",
                     (CLOCK_PREFIX + piece_id,)).fetchone()
    if row is None or row[0] is None:
        return None, []
    lanes = json.loads(row[0])
    first = None
    if any('from_entry' not in lane for lane in lanes):
        first = db.execute("SELECT seq,entered_by FROM pipeline_stage_entries "
                           "WHERE piece_id=? ORDER BY seq LIMIT 1", (piece_id,)).fetchone()
        for lane in lanes:
            if 'from_entry' in lane:
                continue
            operation = lane['operation_id']
            receipt = db.execute("SELECT rowid FROM operations WHERE actor_id=? AND id=? "
                                 "AND kind='pipeline.clock_record' AND json_extract(outcome,'$.result.piece_id')=?",
                                 (lane['by'], operation, piece_id)).fetchone()
            if receipt:
                lane['ordinal'] = receipt[0]
                continue
            if first is None or first['entered_by'] != lane['by']:
                continue
            # An old start receipt proves its lane was set with the first
            # entry, regardless of how the wall clock moved.
            receipt = db.execute("SELECT 1 FROM operations WHERE actor_id=? AND id=? "
                                 "AND kind='pipeline.piece_start' AND json_extract(outcome,'$.result.piece_id')=?",
                                 (lane['by'], operation, piece_id)).fetchone()
            if receipt:
                lane['from_entry'] = first['seq']
    return first['seq'] if first is not None else None, lanes


def _legacy_entry_order(db, seq, near):
    entry = db.execute("SELECT piece_id,stage_id,round,entered_by FROM pipeline_stage_entries WHERE seq=?",
                       (seq,)).fetchone()
    # A legacy entry had no journal key. Only a unique stage/round and a
    # nearby matching receipt prove its order. Bound the search by rowid
    # so unrelated actor history cannot dominate opening the work run.
    same = db.execute("SELECT seq FROM pipeline_stage_entries WHERE piece_id=? AND stage_id=? AND round=? LIMIT 2",
                      (entry['piece_id'], entry['stage_id'], entry['round'])).fetchall()
    if len(same) != 1:
        return None
    rows = db.execute(
        "SELECT rowid FROM operations NOT INDEXED WHERE rowid BETWEEN ? AND ? AND actor_id=? AND kind='pipeline.stage_enter' "
        "AND json_extract(outcome,'$.result.piece_id')=? AND json_extract(outcome,'$.result.stage_id')=? "
        "AND json_extract(outcome,'$.result.round')=? LIMIT 2",
        (max(1, near - 256), min(MAX_MS, near + 256), entry['entered_by'],
         entry['piece_id'], entry['stage_id'], entry['round'])).fetchall()
    return rows[0][0] if len(rows) == 1 else None


def _event_lane(db, row, histories):
    piece_id = row['piece_id']
    if piece_id not in histories:
        histories[piece_id] = _piece_lanes(db, piece_id)
    first, lanes = histories[piece_id]
    if first == row['position']:
        return next((lane['lane'] for lane in lanes if lane.get('from_entry') == first), None)
    ordinal = None
    checked = False
    for lane in reversed(lanes):
        start = lane.get('from_entry')
        if start is not None and row['position'] >= start:
            return lane['lane']
        if start is None:
            if 'ordinal' not in lane:
                return None
            if not checked:
                ordinal = _legacy_entry_order(db, row['position'], lane['ordinal'])
                checked = True
            if ordinal is None:
                return None
            if lane['ordinal'] < ordinal:
                return lane['lane']
    return None


def _event(db, row, rank, workspace):
    event = {"id": "%d:%d" % (rank, row["seq"]), "ms": row["ms"]}
    if rank in (0, 1, 3, 5) and row["writer_id"] is not None:
        event["writer_id"] = row["writer_id"]
    if rank == 3:
        event.update(by=row["by"], topic_id=row["topic_id"], message_id=row["id"])
        if row["step"] == 1:
            root = row["root_id"]
            return dict(event, id="dossier:" + root, kind="dossier", root_id=root,
                        items=_subjects(db, root, workspace))
        return dict(event, kind="message", addressees=json.loads(row["addressees"]),
                    items=_subjects(db, row["id"], workspace))
    if rank == 4:
        return dict(event, kind="page", item_id=row["id"], by=row["creator_id"], items=[],
                    owner_scope={"kind": row["scope_kind"], "id": row["scope_id"]})
    if rank == 5:
        kind = row["command_kind"]
        # An unsupported command can have a recorded refusal. Its caller
        # supplied the kind, so only recognized names are public event data.
        known = kind in COMMANDS or kind in OTHER_COMMAND_KINDS
        return dict(event, kind="command", by=row["by"], command_kind=kind if known else "unknown", items=[])
    if rank == 0:
        payload = json.loads(row["payload"])
        section = payload.get("section") if row["kind"] == "added" else payload["after"]["section"]
        if "because_grant_seq" in payload:
            event.update(because_grant_seq=payload["because_grant_seq"], because_author_id=payload["because_author_id"],
                         move_event=row["seq"])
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
    cursor = args.get("cursor")
    approvals = args.get("include_move_approvals", cursor.get("include_move_approvals", False) if isinstance(cursor, dict) else False)
    if type(approvals) is not bool:
        raise Refusal("INVALID_ARGUMENT", "include_move_approvals must be true or false")
    if approvals:
        identity = dict(identity, include_move_approvals=True)
    window, after, version = _position(args, identity)
    workspace = identity["workspace_id"]
    params = dict(window, workspace=workspace, actor=identity["actor_id"], count=limit + 1, approvals=approvals)
    base = dict(instance_id=identity["instance_id"], workspace_id=identity["workspace_id"], relevant_versions=versions)
    include_lanes = args.get("include_lanes", False)
    if type(include_lanes) is not bool or ('lane_after' in args and not include_lanes):
        raise Refusal('INVALID_ARGUMENT', 'include_lanes must be true to continue an open lane page')
    histories = {}
    include_tool_usage = args.get("include_tool_usage", False)
    if type(include_tool_usage) is not bool:
        raise Refusal("INVALID_ARGUMENT", "include_tool_usage must be true or false")
    if include_tool_usage:
        base["tool_turns"] = _tool_turn_snapshot(db, workspace, identity["actor_id"])
    if include_lanes:
        remaining = LIMITS['summary_utf8_bytes'] - len(_json(base).encode('utf-8')) - 8192
        base['open_lanes'] = _open_lanes(db, workspace, args.get('lane_after'), remaining)
    cursor = dict(identity, window=window, v=version)
    placements = _source(db, PLACEMENT_ROWS, after[0], params)
    stages = merge(*(_source(db, select, after[1], params)
                     for select in (OPEN_STAGES, CLOSED_STAGES, REVIEW_DECISIONS)), key=_key)
    releases = _source(db, RELEASE_ROWS, after[2], params, "AND items<>'[]'") if ships else ()
    # Use each source's next record, advancing that source only when its
    # event is returned. A concurrent commit in another source can share a
    # timestamp with the last event without disappearing behind the cursor.
    sources = [placements, stages, releases]
    if version in WRITING_VERSIONS:
        sources.extend((_writing_rows(db, after[3], params),
                        db.execute(PAGE_ROWS, dict(params, seq=after[4][0]))))
    elif version in COMMAND_VERSIONS:
        sources.extend(((), ()))
    if version in COMMAND_VERSIONS:
        sources.append(db.execute(COMMAND_ROWS, dict(params, seq=after[5][0])))
    streams = [zip(repeat(rank), rows) for rank, rows in enumerate(sources)]
    ordered = merge(*streams, key=lambda item: (item[1]["ms"] is None, item[1]["ms"], item[0], _key(item[1])))
    rows = list(islice(ordered, limit + 1))
    items = []
    size = len(_json(dict(base, items=[], has_more=False,
                         cursor=dict(cursor, after=[[MAX_MS, step] for step in STEPS_BY_VERSION[version]]))).encode("utf-8"))
    for rank, row in rows[:limit]:
        item = _event(db, row, rank, workspace)
        if include_lanes and rank == 1:
            lane = _event_lane(db, row, histories)
            if lane is not None:
                item['lane_actor_id'] = lane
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
