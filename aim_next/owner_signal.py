from __future__ import annotations

"""Committed notices for work that first waits on Tony."""

import json
import uuid
from urllib.parse import urlencode

from .contract import READABLE, _json
from .message_edit import words
from .owner_signal_transport import DEFAULT_RECIPIENT, sender_settings
from .whispers import VISIBLE


RECIPIENT = DEFAULT_RECIPIENT
BATCH_MS = 60_000
MAX_NOTICE_AGE_MS = 24 * 60 * 60 * 1000
SIGNAL_LIMIT = 650  # The board account's signal-fyi.sh limit.
NOTICE = "owner_signal.notice."
PENDING = "owner_signal.pending."
ACTIVE = "owner_signal.active."
SENT = "owner_signal.sent."
WAIT_SOURCE = "owner_signal.wait_source."


def _range(prefix):
    return prefix, prefix[:-1] + "/"


def _write(db, key, value):
    db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
               (key, _json(value)))


def _pending_key(notice):
    return f"{PENDING}{notice['queued_ms']:019d}.{notice['id']}"


def _record(db, notice_id, topic_id, message_id, author, now):
    value = dict(id=notice_id, topic_id=topic_id, message_id=message_id, author_id=author, queued_ms=now)
    if db.execute("INSERT OR IGNORE INTO metadata(key,value) VALUES (?,?)",
                  (NOTICE + notice_id, _json(value))).rowcount:
        db.execute("INSERT INTO metadata(key,value) VALUES (?,?)", (_pending_key(value), notice_id))


def active_sender(db_path, instance_id, *, recipient=RECIPIENT):
    try:
        return sender_settings(db_path, instance_id, recipient=recipient)
    except (OSError, ValueError):
        return None


def matching_sender(db_path, instance_id, revision, *, recipient=RECIPIENT):
    if revision is None:
        return None
    sender = (active_sender(db_path, instance_id) if recipient == RECIPIENT
              else active_sender(db_path, instance_id, recipient=recipient))
    return sender if sender and sender.revision == revision else None


def enabled_recipient(db, recipient=RECIPIENT):
    return db.execute("SELECT 1 FROM actors WHERE id=? AND kind='human' AND enabled=1", (recipient,)).fetchone() is not None


def record_ask(db, topic_id, message_id, author, recipients, now, *, db_path, instance_id):
    if (author != RECIPIENT and RECIPIENT in recipients and enabled_recipient(db)
            and active_sender(db_path, instance_id) is not None):
        _record(db, "ask:" + message_id, topic_id, message_id, author, now)


def wait_source(db, topic_id):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (WAIT_SOURCE + topic_id,)).fetchone()
    return json.loads(row[0]) if row else None


def bind_wait_source(db, topic_id, message_id, *, generated):
    _write(db, WAIT_SOURCE + topic_id, {"message_id": message_id, "generated": generated})


def clear_wait_source(db, topic_id):
    db.execute("DELETE FROM metadata WHERE key=?", (WAIT_SOURCE + topic_id,))


def clear_said_wait(db, topic_id, message_id):
    """Resolving or moving the bound question clears its explicit wait."""
    source = wait_source(db, topic_id)
    if source is None or source["message_id"] != message_id:
        return False
    clear_wait_source(db, topic_id)
    db.execute("UPDATE topic_waiting SET said=0,state_ms=(SELECT sent_ms FROM messages WHERE id=ask_message_id) "
               "WHERE topic_id=? AND actor_id=?", (topic_id, RECIPIENT))
    return True


def format_batch(notices, origin, *, ask_text=True):
    """Fit consecutive notices in one Signal, preserving every reply link."""
    entries, used = [], 0
    separator = " | "
    for notice in notices:
        first = next(
            (" ".join(line.split()) for line in (notice.get("body") or "").splitlines()
             if line.strip() and not line.lstrip().startswith(">")),
            "",
        ) if ask_text else ""
        author = " ".join((notice.get("author_name") or notice["author_id"]).split())[:80]
        prefix = f"{author} needs you: " if ask_text else f"{author} asks you "
        query = {"topic": notice["topic_id"], "message": notice["message_id"]}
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


def oldest_notice(db):
    row = db.execute(
        "SELECT key FROM metadata WHERE key>=? AND key<? ORDER BY key LIMIT 1", _range(PENDING),
    ).fetchone()
    return int(row[0][len(PENDING):].split(".", 1)[0]) if row else None


def _active(db):
    return [json.loads(row[0]) for row in db.execute(
        "SELECT value FROM metadata WHERE key>=? AND key<?", _range(ACTIVE))]


def next_due(db, now):
    first = oldest_notice(db)
    deadlines = [now if b["state"] == "sending" else b["due_ms"] for b in _active(db) if b["state"] != "unknown"]
    if first is not None:
        deadlines.append(first + BATCH_MS)
    return min(deadlines, default=None)


def _visible_notices(db, ids, is_actionable, cutoff, recipient=RECIPIENT):
    """Read the current, actionable sources in original batch order."""
    if not enabled_recipient(db, recipient):
        return []
    rows = db.execute(
        "SELECT m.id,m.topic_id,m.seq,m.intent,m.addressees,m.author_id,m.go_ahead,"
        "a.name AS author_name,t.kind AS topic_kind,t.workspace_id,n.value AS notice,"
        + words("m", chars=SIGNAL_LIMIT, plain=True) + " AS current_body "
        "FROM json_each(:ids) i JOIN metadata n ON n.key=:notice||i.value "
        "JOIN messages m ON m.id=json_extract(n.value,'$.message_id') JOIN actors a ON a.id=m.author_id "
        "JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id "
        "WHERE coalesce(json_extract(n.value,'$.recipient'), :legacy_recipient)=:actor "
        "AND m.private_to IS NULL AND t.archived=0 AND t.replaced_by IS NULL AND " + READABLE
        + " AND " + VISIBLE + " AND json_extract(n.value,'$.queued_ms')>=:cutoff ORDER BY i.key",
        {"ids": _json(ids), "notice": NOTICE, "actor": recipient, "legacy_recipient": RECIPIENT, "cutoff": cutoff},
    )
    return [
        dict(json.loads(row["notice"]), topic_id=row["topic_id"], author_id=row["author_id"],
             author_name=row["author_name"], body=row["current_body"])
        for row in rows if is_actionable(
            {"id": row["topic_id"], "kind": row["topic_kind"], "workspace_id": row["workspace_id"]}, row)
    ]


def _current_body(db, batch, sender, is_actionable, cutoff):
    notices = _visible_notices(db, batch["notice_ids"], is_actionable, cutoff, batch.get("recipient", RECIPIENT))
    if notices:
        ids, body = format_batch(notices, sender.origin, ask_text=sender.ask_text)
        if (ids, body) == (batch["notice_ids"], batch["body"]):
            return body
    return None


def startable_body(db, batch_id, attempt, sender, is_actionable, cutoff, *, recipient=RECIPIENT):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (ACTIVE + batch_id,)).fetchone()
    batch = json.loads(row[0]) if row else None
    if (batch and batch["state"] == "sending" and batch["attempt"] == attempt
            and batch.get("recipient", RECIPIENT) == recipient
            and batch.get("sender_revision") == sender.revision):
        return _current_body(db, batch, sender, is_actionable, cutoff)
    return None


def _retire(db, notice_id):
    # Keep the key as a deduplication receipt. It contains no captured words.
    _write(db, NOTICE + notice_id, {"id": notice_id, "retired": True})


def claim(db, now, sender, is_actionable, cutoff):
    """Resume the captured attempt or transactionally bind a new batch."""
    active = _active(db)
    batch = next((b for b in active if b["state"] == "sending"), None)
    if batch:
        # The old worker may already own this attempt. Preserve its immutable
        # payload for reconciliation. Launch only with the captured settings and words.
        if (batch.get("sender_revision") != sender.revision
                or batch.get("recipient", RECIPIENT) != RECIPIENT
                or _current_body(db, batch, sender, is_actionable, cutoff) is None):
            return dict(batch, allow_start=False), False
        return batch, False
    batch = min((b for b in active if b["state"] == "retry" and b["due_ms"] <= now),
                key=lambda b: (b["due_ms"], b["id"]), default=None)
    if batch:
        notice_ids = batch["notice_ids"]
    else:
        oldest = oldest_notice(db)
        if oldest is None or (oldest >= cutoff and oldest + BATCH_MS > now):
            return None, False
        lower = _range(PENDING)[0]
        # Drain expired entries in bounded batches so an old timestamp
        # cannot start the grouping window for fresh notices.
        end = cutoff if oldest < cutoff else oldest + BATCH_MS
        upper = f"{PENDING}{end:019d}."
        queued = db.execute("SELECT key,value FROM metadata WHERE key>=? AND key<? ORDER BY key LIMIT 32",
                            (lower, upper)).fetchall()
        notice_ids = [row[1] for row in queued]

    notices = _visible_notices(db, notice_ids, is_actionable, cutoff)
    retired = set(notice_ids) - {notice["id"] for notice in notices}
    for notice_id in retired:
        _retire(db, notice_id)
    if not notices:
        if batch:
            db.execute("DELETE FROM metadata WHERE key=?", (ACTIVE + batch["id"],))
        else:
            db.executemany("DELETE FROM metadata WHERE key=?", [(row[0],) for row in queued])
        return None, True

    ids, body = format_batch(notices, sender.origin, ask_text=sender.ask_text)
    if batch:
        # A moved message can have a longer URL. Preserve any excess sources in
        # the queue rather than dropping a link that no longer fits this batch.
        for notice in notices[len(ids):]:
            db.execute("INSERT INTO metadata(key,value) VALUES (?,?)", (_pending_key(notice), notice["id"]))
    else:
        batch = dict(id=uuid.uuid4().hex, attempt=0, sent_ms=None, reason=None)
        consumed = retired | set(ids)
        db.executemany("DELETE FROM metadata WHERE key=?", [(key,) for key, ref in queued if ref in consumed])
    batch.update(notice_ids=ids, body=body, sender_revision=sender.revision,
                 state="sending", attempt=batch["attempt"] + 1, due_ms=now)
    _write(db, ACTIVE + batch["id"], batch)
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
    batch.pop("body")
    if state == "sent":
        db.execute("DELETE FROM metadata WHERE key=?", (key,))
        key = SENT + batch_id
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


def has_retry(db):
    return bool(db.execute("SELECT 1 FROM metadata WHERE key>=? AND key<? "
                           "AND json_extract(value,'$.state')='retry' LIMIT 1", _range(ACTIVE)).fetchone())
