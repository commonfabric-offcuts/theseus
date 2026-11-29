from __future__ import annotations

"""Read the reader's dossier order and counts, without reading message bodies."""

from .contract import Refusal, _identifier
from .stacks import MEMBERS, StackRoots, _dossier_totals
from .whispers import VISIBLE


PAGE_SIZE = 8
REPLIES = 2


def cursor_key(value):
    if value is None:
        return None
    if (not isinstance(value, list) or len(value) != 3
            or type(value[0]) not in (int, float) or not -1e300 < value[0] < 1e300
            or any(type(part) is not int or not 0 <= part < 2**63 for part in value[1:])):
        raise Refusal("INVALID_ARGUMENT", "Invalid dossier cursor")
    return tuple(value)


def key(row):
    return (row["rank"], row["tie"], row["seq"])


def window_scope(value):
    if not isinstance(value, dict) or set(value) != {"root_ids", "through"}:
        raise Refusal("INVALID_ARGUMENT", "Name retained dossier roots and the window boundary")
    roots = value["root_ids"]
    if not isinstance(roots, list) or len(roots) > 300:
        raise Refusal("INVALID_ARGUMENT", "Name up to 300 retained dossier roots")
    return {_identifier(root, "root_id") for root in roots}, cursor_key(value["through"])


def page_roots(db, actor, topic_id, limit=0, before=None, through=None, window=None):
    """Enumerate only this topic's visible roots, previewing at most one page."""
    # An effective parent can be a joined message or a reply target. A cross-topic,
    # invisible or unsent parent ends the walk, just as StackRoots.root does.
    parent_visible = VISIBLE.replace("m.", "parent.")
    rows = db.execute(
        "SELECT m.id,m.seq,m.sent_ms,coalesce(o.key,m.seq) AS rank,coalesce(o.tie,m.seq) AS tie,"
        " (SELECT json_extract(a.value,'$.through') FROM message_acts a"
        "  WHERE a.message_id=m.id AND a.kind='aside' AND a.owner=:actor ORDER BY a.revision DESC LIMIT 1) AS through"
        " FROM messages m INDEXED BY topic_messages"
        " LEFT JOIN dossier_order o ON o.actor_id=:actor AND o.topic_id=:topic AND o.root_id=m.id"
        " WHERE m.topic_id=:topic AND " + VISIBLE +
        " AND NOT EXISTS (SELECT 1 FROM messages parent"
        "  WHERE parent.id=coalesce(nullif((SELECT json_extract(a.value,'$.into') FROM message_acts a"
        "   WHERE a.message_id=m.id AND a.kind='join' AND a.owner='' ORDER BY a.revision DESC LIMIT 1),''),m.reply_to)"
        "  AND parent.topic_id=:topic AND " + parent_visible + ")"
        " AND coalesce((SELECT json_extract(a.value,'$.trashed') FROM message_acts a"
        "  WHERE a.message_id=m.id AND a.kind='trash' AND a.owner=:actor ORDER BY a.revision DESC LIMIT 1),0)=0"
        " ORDER BY rank DESC,tie DESC,m.seq DESC",
        {"actor": actor, "topic": topic_id})
    selected, open_count, archived = [], 0, 0
    gaps, anchor, gap = [], None, None
    for row in rows:
        archived_through = row["through"]
        if archived_through is not None:
            _, other, _ = _dossier_totals(db, actor, row["id"])
            if other is None or other <= archived_through:
                archived += 1
                continue
        open_count += 1
        position = key(row)
        if (limit and len(selected) <= limit and (before is None or position < before)
                and (through is None or position >= through)):
            selected.append(row)
        if window is not None:
            retained, boundary = window
            if boundary is not None and position < boundary:
                continue
            if row["id"] in retained:
                anchor, gap = row, None
                continue
            if gap is None:
                gap = {"after": anchor["id"] if anchor else None,
                       "cursor": list(key(anchor)) if anchor else None,
                       "through": None, "count": 0, "first_ms": None, "last_ms": None}
                gaps.append(gap)
            gap["through"] = list(position)
            gap["count"] += 1
            stamp = row["sent_ms"]
            if stamp is not None:
                gap["first_ms"] = min(gap["first_ms"], stamp) if gap["first_ms"] is not None else stamp
                gap["last_ms"] = max(gap["last_ms"], stamp) if gap["last_ms"] is not None else stamp
    return selected, {"open": open_count, "archived": archived}, gaps


def recent_members(db, actor, topic_id, roots):
    """Read the newest replies, looking beyond the topic tip only where needed."""
    replies = {root["id"]: [] for root in roots}
    if not replies:
        return replies
    probe = 64
    recent = db.execute(
        "SELECT m.id,m.seq FROM messages m INDEXED BY topic_messages WHERE m.topic_id=:topic AND " + VISIBLE +
        " ORDER BY m.seq DESC LIMIT :probe", {"topic": topic_id, "actor": actor, "probe": probe}).fetchall()
    ancestry = StackRoots(db, actor)
    complete = len(recent) < probe
    try:
        for row in recent:
            root = ancestry.root(row["id"])
            found = replies.get(root)
            if found is not None and row["id"] != root and len(found) <= REPLIES:
                found.append(row)
    except Refusal as error:
        if error.code != "STACK_CHANGED":
            raise
        # Unrelated ancestry must not stop a page of intact dossiers.
        complete = False
    if not complete:
        for root, found in replies.items():
            if len(found) <= REPLIES:
                replies[root] = db.execute(
                    MEMBERS + " SELECT m.id,m.seq FROM members p JOIN messages m ON m.id=p.id"
                    " WHERE m.id<>:root ORDER BY m.seq DESC LIMIT :limit",
                    {"actor": actor, "root": root, "limit": REPLIES + 1}).fetchall()
    return replies
