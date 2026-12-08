from __future__ import annotations

"""Shared labels on agent replies and the exchanges derived from a dossier."""

from bisect import bisect_left
import json

from .blocking import first_line
from .contract import READABLE, Refusal, _identifier
from .message_edit import current_words, reading, withheld
from .removal import value as removal_value


def label(value):
    if not isinstance(value, str) or value.splitlines() != [value] or not 1 <= len(value.strip()) <= 40:
        raise Refusal("INVALID_ARGUMENT", "An exchange label is one line of 1 to 40 characters")
    return value.strip()


def write_value(store, db, actor, snapshot, args):
    if "exchange" not in args:
        if "continues" in args:
            raise Refusal("INVALID_ARGUMENT", "A continuation needs an exchange label")
        return None
    if store._actor_kind(db, actor) != "agent" or not snapshot.get("reply_to") or snapshot.get("whisper"):
        raise Refusal("INVALID_ARGUMENT", "Only an agent's public reply can label an exchange")
    value = {"label": label(args["exchange"])}
    if "continues" in args:
        value["continues"] = _identifier(args["continues"], "continues")
    return value


def check_continuation(store, db, actor, message, previous):
    from .stacks import StackRoots

    problem = "Name a readable exchange member in another dossier"
    try:
        source = store._message_access(db, actor, previous)
        store._topic(db, actor, source["topic_id"])
    except Refusal as error:
        if error.code != "FORBIDDEN":
            raise
        raise Refusal("INVALID_CONTINUATION", problem) from None
    roots = StackRoots(db, actor)
    old_root = roots.root(previous)
    if (source["private_to"] or removal_value(db, previous)
            or old_root == previous or old_root == roots.root(message)):
        raise Refusal("INVALID_CONTINUATION", problem)


def _membership(rows, root):
    assignments, groups, labels, assigned_by_reply = {}, {}, {}, {}
    for row in rows:
        if row["id"] == root or not row["label"]:
            continue
        key = " ".join(row["label"].casefold().split())
        group = labels.setdefault(key, row["id"])
        assignments[row["id"]] = group
        assigned_by_reply.setdefault(row["reply_to"], group)
        groups.setdefault(group, {"label": row["label"], "newest": None, "asks": []})
    for row in rows:
        identity = row["id"]
        if identity == root:
            continue
        group = assignments.get(identity)
        if group is None and row["author_kind"] == "human":
            group = assigned_by_reply.get(identity)
        if group is None:
            group = assignments.get(row["reply_to"], identity)
        assignments[identity] = group
        info = groups.setdefault(group, {"label": None, "newest": None, "asks": []})
        info["newest"] = row
        if row["intent"] == "ask" and not row["private_to"]:
            info["asks"].append(identity)
    return assignments, groups


def _continuations(db, actor, root, assignments, groups):
    from .stacks import StackRoots

    # Seek only links that name members of this dossier. Filter by topic reach
    # before order, so a continuation a reader cannot open does not change the
    # last one that reader can see.
    rows = db.execute(
        "SELECT old.value AS previous,m.id,m.seq FROM json_each(:members) old "
        "CROSS JOIN message_acts a INDEXED BY exchange_continues "
        "ON json_extract(a.value,'$.continues')=+old.value AND a.kind='exchange' "
        "JOIN messages m ON m.id=a.message_id JOIN topics t ON t.id=m.topic_id "
        "JOIN workspaces w ON w.id=t.workspace_id "
        "LEFT JOIN message_removals removal ON removal.message_id=m.id "
        "WHERE a.owner='' AND m.private_to IS NULL AND removal.message_id IS NULL AND "
        "a.revision=(SELECT max(b.revision) FROM message_acts b WHERE b.message_id=a.message_id "
        "AND b.kind='exchange' AND b.owner='') AND " + READABLE + " ORDER BY m.seq DESC",
        {"members": json.dumps(list(assignments)), "actor": actor},
    ).fetchall()
    roots = StackRoots(db, actor)
    roots.prefetch([row["id"] for row in rows])
    result = {}
    for row in rows:
        group = assignments[row["previous"]]
        if group in result or row["seq"] <= groups[group]["newest"]["seq"] or withheld(row["id"]):
            continue
        destination = roots.root(row["id"])
        if destination != root and destination != row["id"]:
            result[group] = destination
    return result


def _dossier(store, db, actor, root):
    from .stacks import MEMBERS

    # Cache one structural snapshot. The transaction's commit sequence covers
    # writes in either dossier, waits and access changes. Held words also vary
    # as an edit expires. Cache neither message bodies nor live read markers.
    edit = reading.get()
    held = frozenset(edit.held) if edit is not None and edit.agent else frozenset()
    version = db.execute("SELECT value FROM metadata WHERE key='commit_seq'").fetchone()[0]
    key = (actor, root, version, held)
    cached = getattr(store, "_dossier_exchange_snapshot", None)
    if cached is not None and key == cached[0]:
        return cached[1]
    rows = db.execute(
        MEMBERS + " SELECT m.id,m.seq,m.reply_to,m.intent,m.private_to,author.kind AS author_kind,"
        "removal.kind AS removed,json_extract(act.value,'$.label') AS label "
        "FROM members JOIN messages m ON m.id=members.id JOIN actors author ON author.id=m.author_id "
        "LEFT JOIN message_removals removal ON removal.message_id=m.id "
        "LEFT JOIN message_acts act ON act.id=(SELECT a.id FROM message_acts a "
        "WHERE a.message_id=m.id AND a.kind='exchange' AND a.owner='' ORDER BY a.revision DESC LIMIT 1) "
        "ORDER BY m.seq", {"root": root, "actor": actor},
    ).fetchall()
    members = [(row["seq"], row["id"]) for row in rows if row["id"] != root]
    assignments, groups = _membership(
        [row for row in rows if row["removed"] is None and row["id"] not in held], root)
    continuations = _continuations(db, actor, root, assignments, groups) if assignments else {}
    summaries = {}
    for identity, group in groups.items():
        continuation = continuations.get(identity)
        if group["newest"]["author_kind"] == "human" or any(
            (store._question_value(db, actor, ask) or {}).get("waiting_on") for ask in group["asks"]
        ):
            state = "open"
        else:
            state = "moved_on" if continuation else "settled"
        summary = {"id": identity, "label": group["label"], "state": state}
        if continuation is not None:
            summary["continues_in"] = continuation
        summaries[identity] = summary
    snapshot = members, assignments, summaries
    if len(members) <= 10000:
        store._dossier_exchange_snapshot = key, snapshot
    return snapshot


def page(store, db, actor, root, before, limit):
    members, assignments, summaries = _dossier(store, db, actor, root)
    last = bisect_left(members, (before, "")) if before is not None else len(members)
    head = [root] if before is None else []
    take = limit - len(head)
    window = members[max(last - take, 0):last]
    return head + [identity for _, identity in reversed(window)], (assignments, summaries)


def add_fields(db, items, projection):
    assignments, summaries = projection
    titles = {}
    for item in items:
        exchange = assignments.get(item["id"])
        if exchange is None:
            continue
        summary = summaries[exchange]
        if summary["label"] is None:
            if exchange not in titles:
                # Use the usual exposure rules even when the message that
                # names this exchange fell outside the returned page.
                title, _, _ = current_words(db, exchange, shape=first_line)
                titles[exchange] = title or "Exchange"
            summary = dict(summary, label=titles[exchange])
        item["dossier_exchange"] = summary
