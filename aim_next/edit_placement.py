from __future__ import annotations

"""The display positions of replies that moved after a substantive edit."""

from collections import defaultdict

from .stacks import MEMBERS


# Root messages have a fixed slot. The membership walk supplies only the
# messages this reader may see. An author's withdrawn Ask is absent from
# their feed, while a retracted card remains as a marker at its send position.
_TIMELINE = MEMBERS + """
    , replies AS (
      SELECT m.id,m.seq,m.sent_ms,m.author_id,m.operation_id
      FROM members member CROSS JOIN messages m ON m.id=member.id
      WHERE m.id<>:root AND NOT (m.author_id=:actor AND m.intent IS 'ask'
        AND EXISTS (SELECT 1 FROM message_withdrawals w WHERE w.message_id=m.id))
    )
    SELECT m.id,m.seq,coalesce(m.sent_ms,0) AS at_ms,1 AS revision,coalesce(o.rowid,0) AS operation_order,
           coalesce(m.sent_ms,0) AS event_ms
    FROM replies m LEFT JOIN operations o ON o.actor_id=m.author_id AND o.id=m.operation_id
    UNION ALL
    SELECT m.id,m.seq,r.edited_ms,r.revision,coalesce(o.rowid,0),max(coalesce(m.sent_ms,0),r.edited_ms)
    FROM replies m CROSS JOIN message_revisions r ON r.message_id=m.id AND r.edit_echo IS NOT NULL
    LEFT JOIN operations o ON o.actor_id=r.author_id AND o.id=r.operation_id
    WHERE NOT EXISTS (SELECT 1 FROM message_removals gone WHERE gone.message_id=m.id)
    ORDER BY event_ms,operation_order,seq,revision
"""


def _positions(db, actor, root):
    last, send, offset = None, 0, 0
    positions, moves = {}, {}
    for event in db.execute(_TIMELINE, {"root": root, "actor": actor}):
        message, seq, at = event["id"], event["seq"], event["at_ms"]
        if event["revision"] == 1:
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
        timelines[root] = _positions(db, actor, root)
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
