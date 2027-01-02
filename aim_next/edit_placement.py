from __future__ import annotations

"""The display positions of replies that moved after a substantive edit."""

import json
from collections import defaultdict
from heapq import nlargest
from itertools import chain, groupby, islice
from operator import itemgetter

from .message_edit import reading
from .stacks import GROUPED_MEMBERS, MEMBERS
from .withdrawal import OWN_WITHDRAWN_ASK


# Root messages have a fixed slot. The membership walk supplies only the
# messages this reader may see. An author's withdrawn Ask is absent from
# their feed, while a retracted card remains as a marker at its send position.
_EVENTS = """
    SELECT m.root,m.id,m.seq,coalesce(m.sent_ms,0) AS at_ms,
           CASE WHEN m.withdrawn THEN 0 ELSE 1 END AS revision,coalesce(o.rowid,0) AS operation_order,
           coalesce(m.sent_ms,0) AS event_ms,NULL AS reply_total
    FROM replies m LEFT JOIN operations o ON o.actor_id=m.author_id AND o.id=m.operation_id
    UNION ALL
    SELECT m.root,m.id,m.seq,r.edited_ms,r.revision,coalesce(o.rowid,0),max(coalesce(m.sent_ms,0),r.edited_ms),NULL
    FROM replies m CROSS JOIN message_revisions r ON r.message_id=m.id AND r.edit_echo IS NOT NULL
    LEFT JOIN operations o ON o.actor_id=r.author_id AND o.id=r.operation_id
    WHERE NOT m.withdrawn AND NOT EXISTS (SELECT 1 FROM message_removals gone WHERE gone.message_id=m.id)
"""
_TIMELINE = MEMBERS + f"""
    , replies AS (
      SELECT :root AS root,m.id,m.seq,m.sent_ms,m.author_id,m.operation_id,{OWN_WITHDRAWN_ASK} AS withdrawn
      FROM members member CROSS JOIN messages m ON m.id=member.id WHERE m.id<>:root
    )
""" + _EVENTS + " ORDER BY event_ms,operation_order,seq,revision"


# The feed already needs the send and edit events of every nonempty preview.
# Share that walk with the grouped count and sent preview. A summary sorts
# first (NULL event time), even when every reply is a withdrawn Ask.
_PAGE_TIMELINES = GROUPED_MEMBERS + f"""
    , replies AS (
      SELECT p.root,m.id,m.seq,m.sent_ms,m.author_id,m.operation_id,{OWN_WITHDRAWN_ASK} AS withdrawn
      FROM members p CROSS JOIN messages m ON m.id=p.id WHERE m.id<>p.root
    ), summaries AS (
      SELECT m.root,count(*) AS reply_total,
             max(CASE WHEN m.author_id=:actor
                  AND NOT EXISTS (SELECT 1 FROM message_removals r WHERE r.message_id=m.id)
                  AND NOT EXISTS (SELECT 1 FROM message_withdrawals w WHERE w.message_id=m.id)
                  AND m.id NOT IN (SELECT value FROM json_each(:held)) THEN m.seq END) AS sent_seq
      FROM replies m GROUP BY m.root
    )
    SELECT s.root,m.id,m.seq,NULL AS at_ms,NULL AS revision,NULL AS operation_order,NULL AS event_ms,s.reply_total
    FROM summaries s LEFT JOIN messages m ON m.seq=s.sent_seq
    UNION ALL
""" + _EVENTS + " ORDER BY root,event_ms,operation_order,seq,revision"


_SAVED_REPLY_ROWS = 64


def reply_previews(db, actor, roots, context, limit, *, sends=None):
    """Share one visible reply walk across history paging, edit placement and hands."""
    tails = {root: [] for root in roots}
    if not roots:
        return tails, {}
    edit = reading.get()
    held = list(edit.held) if edit is not None and edit.agent else []
    # For a human, the reply events have the same lifetime as root placement.
    # A read-through can change attention and hands, which are rebuilt below.
    # Agents have time-dependent edit holds, so always read their events.
    saved = context.get("reply_page") if sends is not None and not (edit and edit.agent) else None
    rows = saved.get(roots) if saved else None
    if rows is None:
        rows = db.execute(_PAGE_TIMELINES, {"roots": json.dumps(roots), "actor": actor, "held": json.dumps(held)})
        if saved:
            # These immutable rows carry IDs, positions and counts only. Stream
            # long histories as usual without storing them in the front page.
            prefix = tuple(islice(rows, _SAVED_REPLY_ROWS + 1))
            if len(prefix) <= _SAVED_REPLY_ROWS:
                rows = prefix
                saved.keep(roots, rows)
            else:
                rows = chain(prefix, rows)
    summaries = {}
    timelines = context.setdefault("edit_placement", {})
    for root, events in groupby(rows, itemgetter("root")):
        summaries[root] = next(events)
        replies = []
        timelines[root] = _positions(root, events, replies)
        tails[root] = nlargest(limit, replies, key=itemgetter("seq"))
        if sends is not None:
            sends[root].extend(m["id"] for m in replies)
    return tails, summaries


def _positions(root, events, replies=None):
    last, send, offset = None, 0, 0
    positions, moves = {}, {}
    for event in events:
        message, seq, at = event["id"], event["seq"], event["at_ms"]
        if event["revision"] <= 1:
            if replies is not None:
                replies.append(event)
            # Withdrawals still occupy a history slot but cannot move edits.
            if event["revision"] == 0:
                continue
            if seq > send:
                send, offset = seq, 0
            positions[message] = ([seq, 0], at)
        elif message != last:
            offset += 1
            previous, previous_ms = positions[message]
            position = [send, offset]
            moves[message] = {"root_id": root, "position": position, "at_ms": at,
                              "previous": previous, "previous_ms": previous_ms}
            positions[message] = (position, at)
        last = message
    return moves, last


def _remembered_positions(db, actor, root, context):
    timelines = context.setdefault("edit_placement", {})
    if root not in timelines:
        timelines[root] = _positions(root, db.execute(_TIMELINE, {"root": root, "actor": actor}))
    return timelines[root]


def latest_moved_reply(db, actor, root, context):
    moves, latest = _remembered_positions(db, actor, root, context)
    return latest if latest in moves else None


def edit_placement_fields(db, actor, items, context):
    edited = defaultdict(dict)
    for item in items:
        root = item["stack_position"]["root_id"]
        if (root == item["id"] or item["revision"] < 2 or item["withheld"] or
                item["removal"] or item["withdrawal"]):
            continue
        if item.get("edit_echo") or db.execute(
                "SELECT 1 FROM message_revisions WHERE message_id=? AND edit_echo IS NOT NULL LIMIT 1",
                (item["id"],)).fetchone():
            edited[root][item["id"]] = item
    for root, targets in edited.items():
        moves, _ = _remembered_positions(db, actor, root, context)
        for message, item in targets.items():
            if message in moves:
                item["edit_placement"] = moves[message]
