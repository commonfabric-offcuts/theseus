from __future__ import annotations

"""Read a page of personal archived dossiers without loading the feed."""

import json

from .contract import Refusal, _page_size
from .dossier_tags import TAGGED_ROOTS_SCOPE, TAGGED_ROOTS_SOURCE
from .marks import MARKED_BY_MESSAGE
from .withdrawal import dossier_excerpt_sql
from .stacks import ARCHIVED_ASIDE, MEMBERS, StackRoots, _dossier_totals, dossier_starred, human_reader, topic_stars
from .topic_reading import unread_delivery, unread_groups
from .whispers import VISIBLE


def _cursor(args):
    value = args.get("cursor")
    if value is None:
        return (2, 0, 0, 0)
    if (not isinstance(value, list) or len(value) != 4 or type(value[0]) is not int or value[0] not in (0, 1)
            or type(value[1]) not in (int, float) or not -1e300 < value[1] < 1e300
            or type(value[1]) is int and not -(2**63) <= value[1] < 2**63
            or any(type(part) is not int or not 0 <= part < 2**63 for part in value[2:])):
        raise Refusal("INVALID_ARGUMENT", "Invalid Archived cursor")
    return value


def _key(row):
    return [row["starred"], row["rank"], row["tie"], row["seq"]]


def _trash_known_empty(db, actor, topic):
    # Only prove emptiness. A remaining act or a partial sample leaves the
    # fold available without resolving ancestry or reading any message words.
    candidates = db.execute(
        "WITH recent AS (SELECT a.message_id,a.revision FROM message_acts a INDEXED BY reader_trash_recent"
        " WHERE a.owner=:actor AND a.topic_id=:topic AND a.kind='trash' AND json_extract(a.value,'$.trashed')=1"
        " ORDER BY a.id DESC LIMIT 9)"
        " SELECT revision=(SELECT max(b.revision) FROM message_acts b"
        " WHERE b.message_id=recent.message_id AND b.kind='trash' AND b.owner=:actor)"
        " AND NOT EXISTS (SELECT 1 FROM message_removals r WHERE r.message_id=recent.message_id AND r.kind='unsent')"
        " FROM recent", {"actor": actor, "topic": topic}).fetchall()
    return len(candidates) < 9 and not any(row[0] for row in candidates)


def dossier_unread(db, actor, root, groups):
    # The member's message id drives both indexed unread probes. Unrelated
    # pending deliveries and marks never become candidates for this count.
    return db.execute(MEMBERS +
        " SELECT count(*) FROM members p CROSS JOIN messages m ON m.id=p.id"
        " JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id"
        " WHERE m.author_id<>:actor AND ("
        " EXISTS(SELECT 1 FROM deliveries d INDEXED BY ordinary_message_delivery"
        " WHERE d.message_id=m.id AND d.recipient_id=:actor AND d.answer_id IS NULL"
        " AND d.state='pending' AND d.group_id IN (SELECT value FROM json_each(:groups))"
        + unread_delivery(":actor", root=":root", creator="t.creator_id") + ")"
        " OR EXISTS(SELECT 1 FROM message_marks k WHERE k.actor_id=:actor AND k.message_id=m.id AND " + MARKED_BY_MESSAGE + "))",
        {"actor": actor, "root": root, "groups": groups}).fetchone()[0]


def archive_page(db, actor, topic, instance, args, *, keep_starred, tag=None):
    limit = min(_page_size(args), 40)
    tier, rank, tie, seq = _cursor(args)
    roots = StackRoots(db, actor)
    budget = limit * 4
    params = {"actor": actor, "topic": topic, "keep_starred": keep_starred,
              "tier": tier, "rank": rank, "tie": tie, "seq": seq, "budget": budget + 1}
    source = "message_acts a INDEXED BY reader_stars JOIN messages m ON m.id=a.message_id"
    narrowed = ""
    if tag is None:
        params["stars"] = json.dumps(list(topic_stars(db, actor, topic, {"roots": roots})))
        starred = "(a.message_id IN (SELECT value FROM json_each(:stars)))"
    else:
        source = TAGGED_ROOTS_SOURCE + " CROSS JOIN message_acts a ON a.message_id=m.id"
        narrowed = TAGGED_ROOTS_SCOPE
        params["workspace"], params["tag"] = tag
        # Only those tagged archives participate in the order. A visible
        # starred reply still stars its root, just as on the ordinary shelf.
        starred = dossier_starred("SELECT a.message_id")
    # Keep the other fold out of the candidate budget, cursor and lookahead.
    fold_filter = ""
    if "fold" in args:
        fold_filter = " AND aside_done IS NOT NULL" if args["fold"] == "done" else " AND aside_done IS NULL"
    # Only this reader's Archive acts and their order keys participate in the
    # sort. Take a small look ahead for an exact remaining count when the
    # candidate page ends. Beyond it the shelf shows neither an estimate nor
    # the size of the loaded page as a total.
    candidates = db.execute(
        "WITH ranked AS ("
        " SELECT a.message_id, a.revision, json_extract(a.value,'$.through') AS through,"
        # Match stacks._shown. A saved Undo request belongs to the previous archive.
        " CASE WHEN json_type(a.value,'$.done_undo_request') IS NULL"
        " THEN json_extract(a.value,'$.request.agent_id') END AS archived_by,"
        " json_extract(a.value,'$.done') AS aside_done,"
        " m.seq, m.author_id, author.kind AS author_kind,"
        " coalesce(o.key,m.seq) AS rank, coalesce(o.tie,m.seq) AS tie, coalesce(o.entry_key,m.seq) AS entry_key,"
        " " + starred + " AS starred"
        " FROM " + source +
        " JOIN actors author ON author.id=m.author_id"
        " LEFT JOIN dossier_order o ON o.actor_id=:actor AND o.topic_id=:topic AND o.root_id=a.message_id"
        " WHERE a.owner=:actor AND a.kind='aside' AND a.topic_id=:topic AND m.topic_id=:topic"
        f" AND {ARCHIVED_ASIDE}"
        " AND " + VISIBLE + narrowed +
        " AND a.revision=(SELECT max(b.revision) FROM message_acts b"
        " WHERE b.message_id=a.message_id AND b.kind='aside' AND b.owner=:actor)"
        " AND coalesce((SELECT json_extract(b.value,'$.trashed') FROM message_acts b"
        " WHERE b.message_id=a.message_id AND b.kind='trash' AND b.owner=:actor ORDER BY b.revision DESC LIMIT 1),0)=0"
        ") SELECT * FROM ranked WHERE (NOT :keep_starred OR NOT starred OR json_extract(aside_done,'$.ask_id') IS NOT NULL)"
        + fold_filter +
        " AND (starred,rank,tie,seq)<(:tier,:rank,:tie,:seq)"
        " ORDER BY starred DESC,rank DESC,tie DESC,seq DESC LIMIT :budget", params).fetchall()
    items, at, following, last = [], 0, 0, None
    groups = json.dumps(unread_groups(db, actor, topic))
    human = human_reader(db, actor, {})
    for row in candidates[:budget]:
        at += 1
        root = row["message_id"]
        if roots.root(root) != root:
            continue
        latest, other, count = _dossier_totals(db, actor, root, return_after=row["through"] if human else None)
        if other is not None and other > row["through"]:
            continue
        if len(items) == limit:
            following += 1
            if following > 8:
                break
            continue
        detail = db.execute(
            "SELECT " + dossier_excerpt_sql() + " AS excerpt,"
            " (SELECT json_extract(n.value,'$.name') FROM message_acts n"
            " WHERE n.message_id=m.id AND n.kind='name' AND n.owner='' ORDER BY n.revision DESC LIMIT 1) AS name"
            " FROM messages m WHERE m.id=:root", {"actor": actor, "root": root}).fetchone()
        items.append({
            "message_id": root, "seq": row["seq"], "author_id": row["author_id"], "author_kind": row["author_kind"],
            "excerpt": detail["excerpt"], "name": detail["name"] or "", "count": count,
            "starred": bool(row["starred"]), "through": row["through"], "aside_revision": row["revision"],
            "order_key": row["rank"], "order_tie": row["tie"], "order_entry_key": row["entry_key"], "latest": latest,
            "unread": dossier_unread(db, actor, root, groups),
            **({"archived_by": row["archived_by"]} if row["archived_by"] else {}),
            **({"aside_done": json.loads(row["aside_done"])} if row["aside_done"] else {}),
        })
        last = row
    remaining = following if at == len(candidates) and following <= 8 else None
    if remaining == 0:
        cursor = None
    elif following:
        cursor = _key(last)
    else:
        # All inspected candidates were consumed or ineligible. Move past
        # them even if this page exposed zero roots.
        cursor = _key(candidates[at - 1])
    page = {"instance_id": instance, "topic_id": topic, "items": items,
            "next_cursor": cursor, "remaining": remaining}
    if tag is None and not items and cursor is None and args.get("cursor") is None and _trash_known_empty(db, actor, topic):
        page["trash_empty"] = True
    return page
