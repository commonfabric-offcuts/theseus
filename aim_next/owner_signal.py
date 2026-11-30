from __future__ import annotations

"""Committed notices for work that first waits on Tony."""

import json
import uuid
from urllib.parse import urlencode

from .contract import READABLE, _json
from .whispers import VISIBLE


RECIPIENT = "tony"
BATCH_MS = 60_000
SIGNAL_LIMIT = 650  # The board account's signal-fyi.sh limit.
NOTICE = "owner_signal.notice."
PENDING = "owner_signal.pending."
ACTIVE = "owner_signal.active."
SENT = "owner_signal.sent."
ACCESSIBLE_PENDING = (
    " FROM metadata q JOIN metadata n ON n.key=:notice||q.value "
    "JOIN topics t ON t.id=json_extract(n.value,'$.topic_id') JOIN workspaces w ON w.id=t.workspace_id "
)


def _range(prefix):
    return prefix, prefix[:-1] + "/"


def _write(db, key, value):
    db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
               (key, _json(value)))


def _record(db, notice_id, topic_id, message_id, author, now, note=None):
    value = dict(id=notice_id, topic_id=topic_id, message_id=message_id, author_id=author, queued_ms=now, note=note)
    if db.execute("INSERT OR IGNORE INTO metadata(key,value) VALUES (?,?)",
                  (NOTICE + notice_id, _json(value))).rowcount:
        db.execute("INSERT INTO metadata(key,value) VALUES (?,?)", (f"{PENDING}{now:019d}.{notice_id}", notice_id))


def record_ask(db, topic_id, message_id, author, recipients, now):
    if author != RECIPIENT and RECIPIENT in recipients:
        _record(db, "ask:" + message_id, topic_id, message_id, author, now)


def record_wait(db, topic_id, author, note, now):
    if author is None or author == RECIPIENT:
        return
    # An explicit topic wait can be set without an Ask. Link its author's
    # latest public message when there is one to answer on the board.
    row = db.execute(
        "SELECT id FROM messages WHERE topic_id=? AND author_id=? AND private_to IS NULL ORDER BY seq DESC LIMIT 1",
        (topic_id, author),
    ).fetchone()
    _record(db, "wait:" + uuid.uuid4().hex, topic_id, row[0] if row else None, author, now, note)


def format_batch(notices, origin):
    """Fit consecutive notices in one Signal, preserving every reply link."""
    entries, used = [], 0
    separator = " | "
    for notice in notices:
        words = notice.get("note") if notice.get("note") is not None else notice.get("body")
        first = next(
            (" ".join(line.split()) for line in (words or "").splitlines()
             if line.strip() and not line.lstrip().startswith(">")),
            "",
        )
        author = " ".join((notice.get("author_name") or notice["author_id"]).split())[:80]
        prefix = f"{author} needs you: "
        query = {"topic": notice["topic_id"]}
        if notice["message_id"]:
            query["message"] = notice["message_id"]
        link = f"{origin.rstrip('/')}/?{urlencode(query)}"
        required = len(prefix) + len(link) + bool(first) + (len(separator) if entries else 0)
        if used + required > SIGNAL_LIMIT:
            break
        entries.append((notice["id"], prefix, first, link))
        used += required
    if not entries:
        raise ValueError("A Signal notice needs a reply link that fits")
    lines = []
    for index, (_, prefix, first, link) in enumerate(entries):
        allowance = (SIGNAL_LIMIT - used) // (len(entries) - index)
        if len(first) > allowance:
            first = first[:allowance - 1] + "…" if allowance else ""
        used += len(first)
        lines.append(prefix + (first + " " if first else "") + link)
    return [entry[0] for entry in entries], separator.join(lines)


def _query_window(cutoff=None):
    lower, upper = _range(PENDING)
    if cutoff is not None:
        upper = f"{PENDING}{cutoff:019d}."
    return {"actor": RECIPIENT, "notice": NOTICE, "lower": lower, "upper": upper}


def oldest_notice(db):
    row = db.execute(
        "SELECT json_extract(n.value,'$.queued_ms')" + ACCESSIBLE_PENDING
        + "WHERE q.key>=:lower AND q.key<:upper AND " + READABLE + " ORDER BY q.key LIMIT 1",
        _query_window(),
    ).fetchone()
    return row[0] if row else None


def _active(db):
    return [json.loads(row[0]) for row in db.execute(
        "SELECT value FROM metadata WHERE key>=? AND key<?", _range(ACTIVE))]


def next_due(db, now):
    first = oldest_notice(db)
    deadlines = [now if b["state"] == "sending" else b["due_ms"] for b in _active(db) if b["state"] != "unknown"]
    if first is not None:
        deadlines.append(first + BATCH_MS)
    return min(deadlines, default=None)


def claim(db, now, origin):
    """Resume the captured attempt or transactionally bind a new batch."""
    active = _active(db)
    batch = next((b for b in active if b["state"] == "sending"), None)
    if batch:
        return batch, False
    batch = min((b for b in active if b["state"] == "retry" and b["due_ms"] <= now),
                key=lambda b: (b["due_ms"], b["id"]), default=None)
    if batch:
        batch.update(state="sending", attempt=batch["attempt"] + 1, due_ms=now)
        _write(db, ACTIVE + batch["id"], batch)
        return batch, True

    oldest = oldest_notice(db)
    if oldest is None or oldest + BATCH_MS > now:
        return None, False
    rows = db.execute(
        "SELECT q.key,n.value,a.name,CASE WHEN r.message_id IS NULL AND " + VISIBLE + " THEN "
        "coalesce((SELECT e.body FROM message_revisions e WHERE e.message_id=m.id ORDER BY revision DESC LIMIT 1),m.body) END"
        + ACCESSIBLE_PENDING
        + "JOIN actors a ON a.id=json_extract(n.value,'$.author_id') "
        "LEFT JOIN messages m ON m.id=json_extract(n.value,'$.message_id') "
        "LEFT JOIN message_removals r ON r.message_id=m.id "
        "WHERE q.key>=:lower AND q.key<:upper AND " + READABLE + " ORDER BY q.key LIMIT 32",
        _query_window(oldest + BATCH_MS),
    ).fetchall()
    notices = [dict(json.loads(value), queue_key=key, author_name=author, body=body)
               for key, value, author, body in rows]
    ids, body = format_batch(notices, origin)
    batch = dict(id=uuid.uuid4().hex, body=body, state="sending", attempt=1, due_ms=now, sent_ms=None, reason=None)
    _write(db, ACTIVE + batch["id"], batch)
    for notice in notices[:len(ids)]:
        queue_key = notice.pop("queue_key")
        notice.pop("author_name")
        notice.pop("body")
        _write(db, NOTICE + notice["id"], dict(notice, batch_id=batch["id"]))
        db.execute("DELETE FROM metadata WHERE key=?", (queue_key,))
    return batch, True


OUTCOMES = {"sent": None, "not_sent": "transport_refused", "unknown": "receipt_unconfirmed"}


def finish(db, now, batch_id, attempt, outcome):
    if outcome not in OUTCOMES:
        raise ValueError("Unknown Signal delivery outcome")
    key = ACTIVE + batch_id
    row = db.execute("SELECT value FROM metadata WHERE key=?", (key,)).fetchone()
    batch = json.loads(row[0]) if row else None
    if not batch or batch["attempt"] != attempt or batch["state"] != "sending":
        return False
    state = "retry" if outcome == "not_sent" else outcome
    due = now + min(3_600_000, BATCH_MS * 2 ** min(attempt - 1, 6)) if state == "retry" else now
    batch.update(state=state, due_ms=due, sent_ms=now if state == "sent" else None, reason=OUTCOMES[outcome])
    if state == "sent":
        db.execute("DELETE FROM metadata WHERE key=?", (key,))
        key = SENT + batch_id
        batch.pop("body")
    _write(db, key, batch)
    return True


def health(db):
    queued = db.execute("SELECT count(*) FROM metadata WHERE key>=? AND key<?", _range(PENDING)).fetchone()[0]
    outstanding = dict(db.execute(
        "SELECT json_extract(value,'$.state') AS state,count(*) FROM metadata WHERE key>=? AND key<? GROUP BY state",
        _range(ACTIVE),
    ))
    return {"queued": queued, "sending": outstanding.get("sending", 0),
            "retrying": outstanding.get("retry", 0), "unconfirmed": outstanding.get("unknown", 0)}


def has_failure(db):
    return bool(db.execute("SELECT 1 FROM metadata WHERE key>=? AND key<? "
                           "AND json_extract(value,'$.state') IN ('retry','unknown') LIMIT 1", _range(ACTIVE)).fetchone())
