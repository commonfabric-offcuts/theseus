from __future__ import annotations

"""Committed notices for work that first waits on Tony."""

import uuid
from urllib.parse import urlencode


RECIPIENT = "tony"
BATCH_MS = 60_000
SIGNAL_LIMIT = 650  # The board account's signal-fyi.sh limit.
SIGNAL_SCHEMA = (
    "CREATE TABLE owner_signal_notices ("
    "id TEXT PRIMARY KEY, topic_id TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE, "
    "message_id TEXT REFERENCES messages(id) ON DELETE SET NULL, author_id TEXT NOT NULL REFERENCES actors(id) ON DELETE CASCADE, "
    "note TEXT, queued_ms INTEGER NOT NULL, sent_ms INTEGER, attempts INTEGER NOT NULL DEFAULT 0, "
    "retry_ms INTEGER, last_error TEXT)",
    "CREATE INDEX owner_signal_pending ON owner_signal_notices(queued_ms,id) WHERE sent_ms IS NULL",
)
SIGNAL_DOWN = ("DROP TABLE owner_signal_notices",)
SIGNAL_OCCUPIED = "SELECT EXISTS(SELECT 1 FROM owner_signal_notices)"


def record_ask(db, topic_id, message_id, author, recipients, now):
    if author != RECIPIENT and RECIPIENT in recipients:
        db.execute(
            "INSERT INTO owner_signal_notices(id,topic_id,message_id,author_id,queued_ms) VALUES (?,?,?,?,?)",
            ("ask:" + message_id, topic_id, message_id, author, now),
        )


def record_wait(db, topic_id, author, note, now):
    if author is None or author == RECIPIENT:
        return
    # An explicit topic wait can be set without an Ask. Link its author's
    # latest public message when there is one to answer on the board.
    row = db.execute(
        "SELECT id FROM messages WHERE topic_id=? AND author_id=? AND private_to IS NULL ORDER BY seq DESC LIMIT 1",
        (topic_id, author),
    ).fetchone()
    db.execute(
        "INSERT INTO owner_signal_notices(id,topic_id,message_id,author_id,note,queued_ms) VALUES (?,?,?,?,?,?)",
        ("wait:" + uuid.uuid4().hex, topic_id, row[0] if row else None, author, note, now),
    )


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
        author = " ".join((notice.get("author_name") or notice["author_id"]).split())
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
