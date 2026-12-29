from __future__ import annotations

"""Shared labels on agent replies and the exchanges derived from a dossier."""

from bisect import bisect_left
from collections import OrderedDict
import json
from threading import Lock

from .blocking import WAITS_FROM_AN_ASK, first_line
from .contract import LIMITS, READABLE, Refusal, _identifier
from .health import LIGHT_KEY, committed_health_light
from .message_edit import current_words, reading, withheld
from .removal import value as removal_value
from .reply_passages import LEGACY_HEADING

EXCHANGE_UP = [
    "CREATE TABLE message_exchanges (id INTEGER PRIMARY KEY AUTOINCREMENT,"
    "message_id TEXT NOT NULL REFERENCES messages(id),"
    "actor_id TEXT NOT NULL REFERENCES actors(id),"
    "label TEXT NOT NULL,label_key TEXT NOT NULL,continues TEXT REFERENCES messages(id),"
    "revision INTEGER NOT NULL CHECK(revision>0),at_ms INTEGER NOT NULL,UNIQUE(message_id,revision))",
    "CREATE INDEX exchange_continues ON message_exchanges(continues) WHERE continues IS NOT NULL",
]
EXCHANGE_DOWN = ["DROP INDEX exchange_continues", "DROP TABLE message_exchanges"]
EXCHANGE_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM message_exchanges)"

# Fresh HTTP Stores can reuse a recent dossier walk from the same snapshot.
_snapshots = OrderedDict()
# Remember skipped feed roots without evicting full page projections.
_oversized_feeds = OrderedDict()
_snapshot_lock = Lock()
_SNAPSHOT_LIMIT = 16
_large_snapshot = None


def label(value):
    if not isinstance(value, str) or value.splitlines() != [value] or not 1 <= len(value.strip()) <= 40:
        raise Refusal("INVALID_ARGUMENT", "An exchange label is one line of 1 to 40 characters")
    return value.strip()


def write_value(store, db, actor, snapshot, args):
    if "continues" in args and "exchange" not in args:
        raise Refusal("INVALID_ARGUMENT", "A continuation needs an exchange label")
    if "exchange" not in args and "no_exchange" not in args:
        return None
    if store._actor_kind(db, actor) != "agent" or not snapshot.get("reply_to") or snapshot.get("whisper"):
        raise Refusal("INVALID_ARGUMENT", "Only an agent's public reply can label an exchange")
    if "no_exchange" in args:
        reason = args["no_exchange"]
        if "exchange" in args or not isinstance(reason, str) or not reason.strip():
            raise Refusal("INVALID_ARGUMENT", "Give either an exchange label or a nonblank reason for a one-off")
        return None
    value = {"label": label(args["exchange"])}
    if "continues" in args:
        value["continues"] = _identifier(args["continues"], "continues")
    return value


def require_label(db, parent):
    """Only an unlabelled public agent reply needs this dossier walk."""
    from .stacks import MEMBERS, StackRoots

    # The public stack follows current joins without counting either party's
    # whispers. Only people can hold an edit, and only agents can label.
    root = StackRoots(db, "").root(parent)
    rows = db.execute(MEMBERS + """
        SELECT m.id, e.label, e.label_key FROM members
        CROSS JOIN messages m ON m.id=members.id
        LEFT JOIN message_exchanges e ON e.id=(SELECT latest.id FROM message_exchanges latest
          WHERE latest.message_id=m.id ORDER BY latest.revision DESC LIMIT 1)
        WHERE m.id<>:root AND NOT EXISTS (SELECT 1 FROM message_removals r WHERE r.message_id=m.id)
        ORDER BY m.seq
    """, {"root": root, "actor": ""})
    labels = {}
    count = 0
    for row in rows:
        count += 1
        if row["label"]:
            labels.setdefault(row["label_key"], row["label"])
    if count >= 4:
        hint = "used here: " + ", ".join(labels.values()) if labels else "start one"
        raise Refusal("EXCHANGE_REQUIRED",
                      f'Label this reply so the dossier can fold settled exchanges: --exchange "<label>" ({hint})')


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


def label_key(exchange):
    return " ".join(exchange["label"].casefold().split()) if exchange else None


def write_label(db, message, actor, exchange):
    display = exchange["label"]
    db.execute(
        "INSERT INTO message_exchanges(message_id,actor_id,label,label_key,continues,revision,at_ms)"
        " SELECT id,?,?,?,?,1,sent_ms FROM messages WHERE id=?",
        (actor, display, label_key(exchange), exchange.get("continues"), message),
    )


def add_labels(db, items):
    visible = {item["id"]: item for item in items if not item.get("withheld") and not item.get("removal")}
    if not visible:
        return
    for row in db.execute(
        "SELECT e.message_id,e.label FROM json_each(?) page"
        " CROSS JOIN message_exchanges e ON e.id=(SELECT latest.id FROM message_exchanges latest"
        " WHERE latest.message_id=page.value ORDER BY latest.revision DESC LIMIT 1)",
        (json.dumps(list(visible)),),
    ):
        visible[row["message_id"]]["exchange"] = row["label"]


def _membership(rows, root):
    assignments, groups, labels, assigned_by_reply = {}, {}, {}, {}
    for row in rows:
        if row["id"] == root or not row["label"]:
            continue
        key = row["label_key"]
        group = labels.setdefault(key, row["id"])
        assignments[row["id"]] = group
        assigned_by_reply.setdefault(row["reply_to"], group)
        groups.setdefault(group, {"label": row["label"], "newest": None, "asks": [], "count": 0})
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
        info = groups.setdefault(group, {"label": None, "newest": None, "asks": [], "count": 0})
        info.setdefault("first", row)
        info["newest"] = row
        info["count"] += 1
        if row["author_kind"] == "agent":
            info.setdefault("answers", []).append(row)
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
        "CROSS JOIN message_exchanges a INDEXED BY exchange_continues "
        "ON a.continues=old.value "
        "JOIN messages m ON m.id=a.message_id JOIN topics t ON t.id=m.topic_id "
        "JOIN workspaces w ON w.id=t.workspace_id "
        "LEFT JOIN message_removals removal ON removal.message_id=m.id "
        "WHERE m.private_to IS NULL AND removal.message_id IS NULL AND "
        "a.revision=(SELECT max(b.revision) FROM message_exchanges b WHERE b.message_id=a.message_id) "
        "AND " + READABLE + " ORDER BY m.seq DESC",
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


def _possible_waits(db, groups, topic):
    asks = [ask for group in groups.values() if group["newest"]["author_kind"] != "human" for ask in group["asks"]]
    if not asks:
        return set()
    # A topic wait can point at a different Ask to the same member. Narrow by
    # recipient and existence of a wait, then use the shared question rule for
    # the candidates rather than treating the pointer as an answer ledger.
    return {row["id"] for row in db.execute(
        "SELECT m.id FROM json_each(?) asked CROSS JOIN messages m ON m.id=asked.value "
        "WHERE EXISTS (SELECT 1 FROM json_each(m.addressees) member "
        "CROSS JOIN topic_waiting ON topic_waiting.topic_id=? AND topic_waiting.actor_id=member.value "
        "WHERE member.value<>m.author_id AND " + WAITS_FROM_AN_ASK + ") "
        "AND NOT EXISTS (SELECT 1 FROM question_closures c WHERE c.message_id=m.id) "
        "AND NOT EXISTS (SELECT 1 FROM message_withdrawals w WHERE w.message_id=m.id)",
        (json.dumps(asks), topic["id"]),
    )}


def _dossier(store, db, actor, topic, root, *, for_feed=False, cache_pass=None):
    from .stacks import MEMBERS

    global _large_snapshot
    # Use the content stamp from this SQLite snapshot. Exposure-only commits
    # keep it unless the transaction posts a notice. An unstamped commit may
    # have changed content, and held words can vary as an edit expires.
    edit = reading.get()
    held = frozenset(edit.held) if edit is not None and edit.agent else frozenset()
    metadata = dict(db.execute(
        "SELECT key,value FROM metadata WHERE key IN ('commit_seq','commit_id',?)", (LIGHT_KEY,),
    ))
    _, content = committed_health_light(metadata.get(LIGHT_KEY), int(metadata["commit_seq"]))
    version = content if content is not None else metadata["commit_id"]
    key = (tuple(sorted(store.binding.items())), actor, root, version, held)
    with _snapshot_lock:
        cached = _snapshots.get(key)
        if cached is not None:
            _snapshots.move_to_end(key)
            if cache_pass is not None:
                cache_pass.lookup_exchange("hit")
            return cached
        if _large_snapshot is not None and _large_snapshot[0] == key:
            if cache_pass is not None:
                cache_pass.lookup_exchange("hit")
            return _large_snapshot[1]
        if for_feed and key in _oversized_feeds:
            _oversized_feeds.move_to_end(key)
            if cache_pass is not None:
                cache_pass.lookup_exchange("hit")
            return None
    if cache_pass is not None:
        cache_pass.lookup_exchange("miss")
    if for_feed:
        # MEMBERS includes the root. Stop at the first size the feed cannot
        # group, before loading and sorting the full exchange projection.
        bound = LIMITS["page_max"] + 1
        count = db.execute(
            MEMBERS + " SELECT count(*) FROM (SELECT id FROM members LIMIT :bound)",
            {"root": root, "actor": actor, "bound": bound},
        ).fetchone()[0]
        if count == bound:
            with _snapshot_lock:
                _oversized_feeds[key] = None
                _oversized_feeds.move_to_end(key)
                if len(_oversized_feeds) > _SNAPSHOT_LIMIT:
                    _oversized_feeds.popitem(last=False)
            return None
    rows = db.execute(
        MEMBERS + " SELECT m.id,m.seq,m.sent_ms,m.author_id,m.reply_to,m.intent,m.private_to,author.kind AS author_kind,"
        "removal.kind AS removed,act.label,act.label_key "
        "FROM members CROSS JOIN messages m ON m.id=members.id JOIN actors author ON author.id=m.author_id "
        "LEFT JOIN message_removals removal ON removal.message_id=m.id "
        "LEFT JOIN message_exchanges act ON act.id=(SELECT a.id FROM message_exchanges a "
        "WHERE a.message_id=m.id ORDER BY a.revision DESC LIMIT 1) "
        "ORDER BY m.seq", {"root": root, "actor": actor},
    ).fetchall()
    members = [(row["seq"], row["id"]) for row in rows if row["id"] != root]
    assignments, groups = _membership(
        [row for row in rows if row["removed"] is None and row["id"] not in held], root)
    continuations = _continuations(db, actor, root, assignments, groups) if assignments else {}
    possible_waits = _possible_waits(db, groups, topic)
    summaries = {}
    for identity, group in groups.items():
        continuation = continuations.get(identity)
        if group["newest"]["author_kind"] == "human" or any(
            (store._question_value(db, actor, ask) or {}).get("waiting_on")
            for ask in group["asks"] if ask in possible_waits
        ):
            state = "open"
        else:
            state = "moved_on" if continuation else "settled"
        summary = {"id": identity, "label": group["label"], "state": state}
        if continuation is not None:
            summary["continues_in"] = continuation
        summaries[identity] = summary
    snapshot = members, assignments, summaries, groups
    if len(members) < LIMITS["page_max"]:
        with _snapshot_lock:
            _snapshots[key] = snapshot
            _snapshots.move_to_end(key)
            if len(_snapshots) > _SNAPSHOT_LIMIT:
                _snapshots.popitem(last=False)
    elif len(members) <= 10000:
        with _snapshot_lock:
            _large_snapshot = key, snapshot
    return snapshot


def page(store, db, actor, topic, root, before, limit, *, layout=False, bounds=None):
    members, *projection = _dossier(store, db, actor, topic, root)
    if layout and before is None and len(members) < LIMITS["page_max"] and _can_group(projection[1]):
        limit = len(members) + 2
    last = bisect_left(members, (before, "")) if before is not None else len(members)
    head = [root] if before is None else []
    take = limit - len(head)
    window = members[max(last - take, 0):last]
    if bounds is not None:
        bounds.update(total=len(members), end=last)
    return head + [identity for _, identity in reversed(window)], projection, limit - 1


def add_fields(db, items, projection):
    assignments, summaries, _ = projection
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


def _can_group(summaries):
    return sum(summary["label"] is not None for summary in summaries.values()) >= 2


def _has_labels(db):
    return db.execute("SELECT 1 FROM message_exchanges LIMIT 1").fetchone() is not None


def _eligible(db, actor, root):
    from .stacks import MEMBERS

    return db.execute(MEMBERS + """
        SELECT 1 FROM members
        CROSS JOIN messages m ON m.id=members.id
        CROSS JOIN message_exchanges e ON e.id=(SELECT latest.id FROM message_exchanges latest
          WHERE latest.message_id=m.id ORDER BY latest.revision DESC LIMIT 1)
        LEFT JOIN message_removals removal ON removal.message_id=m.id
        WHERE m.id<>:root AND m.private_to IS NULL AND removal.message_id IS NULL
        GROUP BY e.label_key LIMIT 1 OFFSET 1
        """, {"actor": actor, "root": root}).fetchone() is not None


def feed_layouts(store, db, actor, topic, roots, preview_ids, attention_ids, row_limit, *, cache_pass=None, include=None):
    """Use spare rows in this feed page for complete, eligible dossiers."""
    if not roots or not _has_labels(db):
        return {}
    remaining = row_limit - len(preview_ids) - len(attention_ids)
    known = set(preview_ids)
    layouts = {}
    for root in roots:
        if remaining <= 0:
            break
        if not _eligible(db, actor, root) or (include is not None and not include(root)):
            continue
        snapshot = _dossier(store, db, actor, topic, root, for_feed=True, cache_pass=cache_pass)
        if snapshot is None or len(snapshot[0]) >= LIMITS["page_max"]:
            continue
        members, *projection = snapshot
        if not _can_group(projection[1]):
            continue
        extras = [identity for _, identity in reversed(members) if identity not in known]
        new_rows = sum(mid not in attention_ids for mid in extras)
        if new_rows <= remaining:
            remaining -= new_rows
            layouts[root] = (extras, projection)
    return layouts


def add_feed_fields(store, db, actor, topic, items, layouts=None):
    by_root = {}
    for item in items:
        position = item.get("stack_position")
        if position and item["id"] != position["root_id"] and not (item.get("removal") or item.get("withheld")):
            by_root.setdefault(position["root_id"], []).append(item)
    if layouts is None and (not by_root or not _has_labels(db)):
        return
    for root, page in by_root.items():
        if layouts is not None:
            if root not in layouts:
                continue
            _, projection = layouts[root]
        elif _eligible(db, actor, root):
            _, *projection = _dossier(store, db, actor, topic, root)
        else:
            continue
        add_layout_fields(db, page, projection)


def add_layout_fields(db, items, projection):
    assignments, summaries, groups = projection
    labelled = {key for key, summary in summaries.items() if summary["label"] is not None}
    if len(labelled) < 2:
        return
    details = {}
    for item in items:
        key = assignments.get(item["id"])
        if key not in labelled:
            continue
        if key not in details:
            group = groups[key]
            first, last = group["first"], group["newest"]
            summary = dict(summaries[key], labelled=True, count=group["count"],
                           first_seq=first["seq"], last_seq=last["seq"],
                           first_ms=first["sent_ms"], last_ms=last["sent_ms"])
            if group.get("answers"):
                summary["answer"] = _latest_answer(db, group)
            if summary.get("continues_in"):
                destination = summary["continues_in"]
                continued = db.execute(
                    "SELECT m.topic_id, removal.kind AS removed FROM messages m"
                    " LEFT JOIN message_removals removal ON removal.message_id=m.id WHERE m.id=?",
                    (destination,),
                ).fetchone()
                title = ""
                if continued["removed"] is None:
                    title, _, _ = current_words(db, destination, shape=first_line)
                summary.update(continues_topic=continued["topic_id"], continues_title=title)
            details[key] = summary
        item["dossier_exchange"] = details[key]


def _latest_answer(db, group):
    answers = group["answers"]
    candidates = reversed(answers)
    # The dossier snapshot is scoped to this reader, content stamp and held
    # set. Remember the selection across pages, then read and mark its words
    # in each view. No answer text or exposure marker stays in the snapshot.
    if "preview_answer" in group:
        selected = group["preview_answer"]
        candidates = () if selected is None else (selected,)
    for answer in candidates:
        body, _, _ = current_words(db, answer["id"], shape=_answer_line)
        if body:
            group["preview_answer"] = answer
            return {"author_id": answer["author_id"], "body": body}
    # An explicit empty line keeps the browser from showing a quote instead.
    group["preview_answer"] = None
    return {"author_id": answers[-1]["author_id"], "body": ""}


def _answer_line(body):
    if not body:
        return ""
    if body.startswith(LEGACY_HEADING) and body.startswith("> ", len(LEGACY_HEADING)):
        body = body[len(LEGACY_HEADING):]
    # The stored basis quotes LF-delimited lines. Other separators can be
    # part of a quoted line and must not escape it.
    for line in body.split("\n"):
        line = line.strip()
        if line and not line.startswith(">"):
            return first_line(line)
    return ""
