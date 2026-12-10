from __future__ import annotations

"""Track slow write incidents from the completed holds sampled by Health."""

from datetime import datetime
import json

from .database_contention import (
    ALERT_HOLD_MS, NS_PER_MS, QUIET_MS, RECOVERY_GRACE_MS, RECOVERY_HOLD_MS, SLOW_HISTORY_MS, slow_writes,
)
from .query_links import query_link


KEY = "health.write_hold_incident"
LABELS = {"command": "Core command", "runner": "Runner state update", "read_exposure": "Read exposure"}
RECOVERED = "Database write holds have cleared. For ten minutes no write held the database over 500 ms."


def _state(db):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (KEY,)).fetchone()
    return json.loads(row[0]) if row else {"last_ms": -1, "incident": None}


def current(db):
    state = _state(db)
    incident = state["incident"]
    return None if incident is None else dict(incident, last_ms=state["last_ms"])


def _release_at(db, workspace_id, at_ms):
    from .release_cards import identity_key

    release = db.execute("SELECT number,commit_sha FROM releases WHERE deployed_ms<=? "
                         "ORDER BY deployed_ms DESC,number DESC LIMIT 1", (at_ms,)).fetchone()
    if release is None:
        return None, None
    number, commit = release
    row = db.execute("SELECT m.topic_id,m.id FROM metadata k JOIN messages m ON m.id=json_extract(k.value,'$') "
                     "JOIN topics t ON t.id=m.topic_id "
                     "WHERE k.key=? AND t.workspace_id=? AND m.private_to IS NULL AND NOT EXISTS "
                     "(SELECT 1 FROM message_removals removed WHERE removed.message_id=m.id)",
                     (identity_key(workspace_id, number), workspace_id)).fetchone()
    if row:
        return number, {"topic": row[0], "message": row[1]}
    topic = db.execute("SELECT topic_id FROM pipeline_pieces WHERE workspace_id=? AND kind='release' "
                       "AND commit_sha=? ORDER BY id LIMIT 1", (workspace_id, commit)).fetchone()
    return number, {"topic": topic[0]} if topic else None


def _opening(fact, now):
    number = fact["release"]
    release = f"Release {number}" if number is not None else None
    if fact["release_link"]:
        release = f"[{release}]({query_link(fact['release_link'])})"
    at = datetime.fromtimestamp(fact["at_ms"] / 1000)
    day = (datetime.fromtimestamp(now / 1000).date() - at.date()).days
    time_words = f"{(at.hour + 11) % 12 + 1}:{at:%M %p}"
    when = f"at {time_words}"
    if day == 1:
        when = f"yesterday {when}"
    elif day != 0:
        when += f" {at:%a %b} {at.day}"
    words = f"{LABELS[fact['category']]} held the database for {fact['hold_ms']:,} ms {when}."
    return words + (f" Live at the time was {release}." if release else " No Live release was recorded at the time.")


def settle(db, path, workspace_id, now, tell):
    """Advance the sample cursor and post transitions in the same transaction."""
    samples = slow_writes(path, now)
    if samples is None:
        return False
    previous = _state(db)
    last_ms, incident = previous["last_ms"], previous["incident"]
    cursor = previous.get("last_sample_ns")
    # After a long outage only the retained window proves a quiet gap.
    quiet_from = max(last_ms, now - SLOW_HISTORY_MS)
    posted = False
    ordered = sorted(samples.items())
    for index, (started_ns, (category, hold_ms, at_ms)) in enumerate(ordered):
        if cursor is None:
            if at_ms <= last_ms:
                continue
        elif started_ns <= cursor:
            continue
        if index + 1 < len(ordered):
            # A later SQLite grant proves this write released before then,
            # even if its caller was suspended before reading its clock.
            next_started_ns = ordered[index + 1][0]
            at_ms = min(at_ms, next_started_ns // NS_PER_MS)
            hold_ms = min(hold_ms, round((next_started_ns - started_ns) / NS_PER_MS))
        if hold_ms <= RECOVERY_HOLD_MS:
            continue
        if incident and started_ns // NS_PER_MS - quiet_from >= QUIET_MS:
            tell(RECOVERED)
            incident = None
            posted = True
        if not incident:
            if hold_ms <= ALERT_HOLD_MS:
                continue
            release, link = _release_at(db, workspace_id, at_ms)
            incident = {"category": category, "hold_ms": hold_ms, "at_ms": at_ms,
                        "release": release, "release_link": link}
            tell(_opening(incident, now))
            posted = True
        last_ms = at_ms
        cursor = started_ns
        quiet_from = at_ms
    # A writer publishes its sample after releasing SQLite's lock.
    if incident and now - quiet_from >= QUIET_MS + RECOVERY_GRACE_MS:
        tell(RECOVERED)
        incident = None
        posted = True
    state = {"last_ms": last_ms, "incident": incident}
    if cursor is not None:
        state["last_sample_ns"] = cursor
    if state != previous:
        db.execute("INSERT INTO metadata VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                   (KEY, json.dumps(state, separators=(",", ":"))))
    return posted
