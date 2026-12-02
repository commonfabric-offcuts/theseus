from __future__ import annotations

"""Read the reader's dossier order, counts and bounded list metadata."""

import json
import math

from .contract import Refusal, _identifier
from .marks import MARKED_BY_MESSAGE
from .message_edit import mark, revision, withheld, words
from .stacks import MEMBERS, StackRoots, _dossier_totals, current_acts, starred_in
from .topic_preview import opening
from .topic_reading import unread_groups
from .whispers import VISIBLE


PAGE_SIZE = 8
REPLIES = 2
OPEN_LIST_SIZE = 40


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


def open_row_order(row, place_revision):
    return {"root_id": row["id"], "order_key": row["rank"], "order_tie": row["tie"],
            "seq": row["seq"], "place_revision": place_revision}


def window_scope(value):
    if not isinstance(value, dict) or set(value) != {"root_ids", "through"}:
        raise Refusal("INVALID_ARGUMENT", "Name retained dossier roots and the window boundary")
    roots = value["root_ids"]
    if not isinstance(roots, list) or len(roots) > 300:
        raise Refusal("INVALID_ARGUMENT", "Name up to 300 retained dossier roots")
    return {_identifier(root, "root_id") for root in roots}, cursor_key(value["through"])


def _archived(db, actor, root, through):
    if through is None:
        return False
    _, newest_other, _ = _dossier_totals(db, actor, root)
    return newest_other is None or newest_other <= through


def _ordered_roots(db, actor, topic_id, candidates=None):
    params = {"actor": actor, "topic": topic_id}
    source = " FROM messages m INDEXED BY topic_messages"
    if candidates is not None:
        params["candidates"] = json.dumps(candidates)
        source = " FROM json_each(:candidates) candidates CROSS JOIN messages m ON m.id=candidates.value"
    # An effective parent can be a joined message or a reply target. A cross-topic,
    # invisible or unsent parent ends the walk, just as StackRoots.root does.
    parent_visible = VISIBLE.replace("m.", "parent.")
    return db.execute(
        "SELECT m.id,m.seq,m.sent_ms,coalesce(o.key,m.seq) AS rank,coalesce(o.tie,m.seq) AS tie,"
        " (SELECT json_extract(a.value,'$.through') FROM message_acts a"
        "  WHERE a.message_id=m.id AND a.kind='aside' AND a.owner=:actor ORDER BY a.revision DESC LIMIT 1) AS through"
        + source + " LEFT JOIN dossier_order o ON o.actor_id=:actor AND o.topic_id=:topic AND o.root_id=m.id"
        " WHERE m.topic_id=:topic AND " + VISIBLE +
        " AND NOT EXISTS (SELECT 1 FROM messages parent"
        "  WHERE parent.id=coalesce(nullif((SELECT json_extract(a.value,'$.into') FROM message_acts a"
        "   WHERE a.message_id=m.id AND a.kind='join' AND a.owner='' ORDER BY a.revision DESC LIMIT 1),''),m.reply_to)"
        "  AND parent.topic_id=:topic AND " + parent_visible + ")"
        " AND coalesce((SELECT json_extract(a.value,'$.trashed') FROM message_acts a"
        "  WHERE a.message_id=m.id AND a.kind='trash' AND a.owner=:actor ORDER BY a.revision DESC LIMIT 1),0)=0"
        + " ORDER BY rank DESC,tie DESC,m.seq DESC", params)


def _has_star(db, actor, root):
    return db.execute(MEMBERS + """
        SELECT 1 FROM members p CROSS JOIN message_acts s ON s.message_id=p.id
        WHERE s.kind='star' AND s.owner=:actor AND json_extract(s.value,'$.starred')=1
        AND s.revision=(SELECT max(b.revision) FROM message_acts b
                        WHERE b.message_id=p.id AND b.kind='star' AND b.owner=:actor)
        LIMIT 1""", {"root": root, "actor": actor}).fetchone() is not None


def open_order_span(db, actor, topic_id, top, bottom, budget, *, include_kept=False):
    """The visible ranks between two observed rows, at most a small ranked span."""
    def too_many():
        return Refusal("ORDER_WINDOW_LIMIT", "Too many saved positions lie between these Open dossiers")

    # Budget saved positions before sorting or reading members. These positions
    # belong to this reader, including dormant roots previously visible to them.
    params = {"actor": actor, "topic": topic_id, "high": float(top[0]), "low": float(bottom[0]), "limit": budget + 1}
    ranked = db.execute("SELECT root_id FROM dossier_order INDEXED BY dossier_order_keys"
                        " WHERE actor_id=:actor AND topic_id=:topic AND key BETWEEN :low AND :high LIMIT :limit",
                        params).fetchall()
    if len(ranked) > budget:
        raise too_many()
    # Later-admitted readers may have sequence-only rows. Bound the numeric
    # interval itself, so invisible history does not consume the reader's limit.
    params.update(low=max(1, math.ceil(bottom[0])), high=min(2**63 - 1, math.floor(top[0])))
    if params["high"] - params["low"] >= 50_000:
        raise too_many()
    historic = []
    if params["low"] <= params["high"]:
        historic = db.execute(
            "SELECT m.id FROM messages m INDEXED BY topic_messages"
            " WHERE m.topic_id=:topic AND m.seq BETWEEN :low AND :high AND " + VISIBLE +
            " AND NOT EXISTS (SELECT 1 FROM dossier_order d"
            " WHERE d.actor_id=:actor AND d.topic_id=:topic AND d.root_id=m.id) LIMIT :limit", params).fetchall()
    if len(historic) > budget:
        raise too_many()
    candidates = set(row[0] for row in ranked + historic)
    if len(candidates) > budget:
        raise too_many()
    edges = {top[:2], bottom[:2]}
    visible = []
    for row in _ordered_roots(db, actor, topic_id, sorted(candidates)):
        position = key(row)
        within = bottom <= position <= top
        if not within and position[:2] not in edges:
            continue
        if _archived(db, actor, row["id"], row["through"]) and (
                not include_kept or not _has_star(db, actor, row["id"])):
            continue
        if not within:
            raise Refusal("REVISION_CONFLICT", "These dossiers share an order position. Read their place again.")
        visible.append(row)
    return visible


def page_roots(db, actor, topic, limit=0, before=None, through=None, window=None, *, include_kept=False):
    """Enumerate only this topic's visible roots, previewing at most one page."""
    rows = _ordered_roots(db, actor, topic["id"])
    selected, open_count, archived, kept = [], 0, 0, 0
    stars = None if topic["kind"] == "topic" else {}
    gaps, anchor, gap = [], None, None
    for row in rows:
        in_feed = not _archived(db, actor, row["id"], row["through"])
        if in_feed:
            open_count += 1
        else:
            if stars is None:
                stars = starred_in(db, actor, topic["id"], StackRoots(db, actor))
            if row["id"] not in stars:
                archived += 1
                continue
            kept += 1
            if not include_kept:
                continue
        position = key(row)
        if (limit and len(selected) <= limit and (before is None or position < before)
                and (through is None or position >= through)):
            selected.append(row)
        if window is not None and in_feed:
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
    counts = {"open": open_count, "archived": archived}
    if kept:
        counts["open_dossiers"] = open_count + kept
    return selected, counts, gaps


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
                # Seek each member before sorting. A message-first plan can
                # walk unrelated history backwards to satisfy ORDER BY.
                replies[root] = db.execute(
                    MEMBERS + " SELECT m.id,m.seq FROM members p CROSS JOIN messages m ON m.id=p.id"
                    " WHERE m.id<>:root ORDER BY m.seq DESC LIMIT :limit",
                    {"actor": actor, "root": root, "limit": REPLIES + 1}).fetchall()
    return replies


def _row_members(db, actor, topic, root, groups):
    # The recursive arms seek the dossier's visible replies and joins. Each
    # fact then probes that member's own delivery, mark, star or addressee key.
    return db.execute(MEMBERS + """
        SELECT m.id,m.seq,m.topic_id,m.author_id,m.sent_ms,m.intent,m.addressees,m.private_to,m.go_ahead,
          CASE WHEN m.author_id<>:actor THEN (
            SELECT count(*) FROM deliveries d INDEXED BY ordinary_message_delivery
            WHERE d.message_id=m.id AND d.recipient_id=:actor AND d.answer_id IS NULL
              AND d.topic_id=:topic AND d.state='pending' AND d.group_id IN (SELECT value FROM json_each(:groups))
          ) ELSE 0 END AS pending,
          EXISTS (
            SELECT 1 FROM message_marks k INDEXED BY sqlite_autoindex_message_marks_1
            CROSS JOIN topics t ON t.id=k.topic_id
            JOIN workspaces w ON w.id=t.workspace_id
            WHERE k.actor_id=:actor AND k.message_id=m.id AND k.topic_id=:topic AND """ + MARKED_BY_MESSAGE + """
          ) AS marked,
          coalesce((
            SELECT json_extract(s.value,'$.starred') FROM message_acts s
            WHERE s.message_id=m.id AND s.kind='star' AND s.owner=:actor AND s.topic_id=:topic
            ORDER BY s.revision DESC LIMIT 1
          ),0) AS starred,
          m.intent='ask' AND EXISTS (
            SELECT 1 FROM message_addressees a WHERE a.topic_id=:topic AND a.actor_id=:actor AND a.seq=m.seq
          ) AS asked
        FROM members p CROSS JOIN messages m ON m.id=p.id
        WHERE m.topic_id=:topic AND """ + VISIBLE,
        {"root": root, "actor": actor, "topic": topic["id"], "groups": groups})


def open_list_items(db, actor, topic, rows, ask_waits, *, include_archive_state=False, include_order=False):
    ids = [row["id"] for row in rows]
    if not ids:
        return []
    groups = json.dumps(unread_groups(db, actor, topic["id"]))
    acts = current_acts(db, actor, ids, source_items=False)
    first = {row["id"]: row for row in db.execute(
        "SELECT m.id," + revision("m") + " AS revision,"
        " CASE WHEN r.kind='retracted' THEN '' ELSE " + words("m", chars=1024, plain=True) + " END AS first_line"
        " FROM messages m LEFT JOIN message_removals r ON r.message_id=m.id"
        " WHERE m.id IN (SELECT value FROM json_each(:ids)) AND " + VISIBLE,
        {"ids": json.dumps(ids), "actor": actor})}
    items = []
    for row in rows:
        root = row["id"]
        current = acts.get(root, {})
        source = first[root]
        cover = current.get("cover")
        hidden = withheld(root)
        title = (current.get("name") or {}).get("text") if not hidden else None
        if not title and not hidden:
            line = next((text for part in source["first_line"].splitlines() if (text := opening(part)[0])), "")
            title = mark(root, source["revision"], line)
        unread = newest_other = 0
        waits = starred = False
        for member in _row_members(db, actor, topic, root, groups):
            unread += member["pending"] + member["marked"]
            starred = starred or bool(member["starred"])
            if not waits and member["asked"] and not withheld(member["id"]):
                waits = ask_waits(db, topic, member, actor)
            if member["author_id"] != actor:
                newest_other = max(newest_other, member["seq"])
        kind = stage = None
        if cover and not hidden:
            waiting = cover.get("waiting", [])
            on_you = any((wait.get("actor_id") or cover.get("owner")) == actor for wait in waiting)
            waits = waits or on_you
            kind = (cover.get("birth") or {}).get("nature", "").strip()[:180] or "Other"
            if kind.lower() in ("question", "decision", "research", "feature", "tracking", "other"):
                kind = kind.capitalize()
            payload = cover.get("payload")
            if waits:
                stage = "Waiting on you"
            elif waiting:
                stage = "Waiting"
            elif payload:
                stage = "Accepted" if payload.get("done") else "Delivered"
            else:
                stage = "Working" if cover.get("sections") else "Open"
        item = {"root_id": root, "title": title or "Untitled dossier", "unread": unread,
                "waits": waits, "starred": starred, "kind": kind, "stage": stage}
        if include_order:
            item.update(open_row_order(row, current.get("place_revision", 0)))
        through = current.get("aside")
        aside = through is not None and newest_other <= through
        kept = aside and starred and topic["kind"] == "topic"
        if kept:
            item["kept"] = True
        if include_archive_state:
            item["archived"] = aside and not kept
            if item["archived"]:
                item["stage"] = "Archived"
        items.append(item)
    return items
