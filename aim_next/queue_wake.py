"""The Dev build seat's wake when its existing pipeline has a next item."""

import json


ACTOR = "build-master"
WORKSPACE = "first-steps"
QUIET_MS = 5 * 60 * 1000
CLAIM_KEY = "build_queue_wake.v1"
PLACEMENT_PREFIX = "build_queue_wake_placement.v1:"
TURN_KEY = "build_queue_wake_last_turn.v1"


def _record(db, key):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (key,)).fetchone()
    return json.loads(row[0]) if row is not None else None


def _save(db, key, value):
    db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
               (key, json.dumps(value)))


def _shipped(store, db):
    # Release rows are immutable. Count also detects a backfill below max(number).
    count = db.execute("SELECT count(*) FROM releases").fetchone()[0]
    cached = getattr(store, "_queue_wake_shipped", None)
    if cached is None or cached[0] != count:
        cached = (count, store._shipped_numbers(db))
        store._queue_wake_shipped = cached
    return cached[1]


def _waiting_for_reply(db, owner):
    recipients = (owner, "auditor", "designer")
    if db.execute(
        "SELECT 1 FROM topic_waiting q INDEXED BY reader_waiting JOIN topics t ON t.id=q.topic_id "
        "LEFT JOIN messages m ON m.id=q.ask_message_id "
        "WHERE q.actor_id IN (?,?,?) AND q.archived=0 AND t.workspace_id=? "
        "AND (m.author_id=? OR (q.ask_message_id IS NULL AND t.creator_id=?)) LIMIT 1",
        (*recipients, WORKSPACE, ACTOR, ACTOR),
    ).fetchone():
        return True
    # The conversation's topic_waiting row shows only the oldest Ask for each recipient.
    return db.execute(
        "SELECT 1 FROM conversation_waits q JOIN messages m ON m.id=q.ask_id "
        "JOIN topics t ON t.id=m.topic_id "
        "WHERE q.actor_id IN (?,?,?) AND t.workspace_id=? AND t.archived=0 AND m.author_id=? LIMIT 1",
        (*recipients, WORKSPACE, ACTOR),
    ).fetchone() is not None


def _candidate(store, db):
    pipeline = db.execute(
        "SELECT p.*,w.owner_id FROM pipelines p JOIN workspaces w ON w.id=p.workspace_id "
        "WHERE p.workspace_id=? AND p.enabled=1 AND w.coordinator_id=?", (WORKSPACE, ACTOR),
    ).fetchone()
    if pipeline is None or store._closed(db, WORKSPACE) is not None or _waiting_for_reply(db, pipeline["owner_id"]):
        return None
    releases = _shipped(store, db) if pipeline["ships_in_releases"] else {}
    item = next(store._unshipped_section_items(db, pipeline, "next", releases), None)
    if item is None:
        return None
    placement = store._placement(db, WORKSPACE, item["number"])
    if placement is None:
        return None
    return item["number"], placement["seq"], placement["ms"]


def _available(store, db):
    schedule = db.execute(
        "SELECT s.claim_token,s.claim_until_ms FROM actors a LEFT JOIN recipient_schedule s ON s.recipient_id=a.id "
        "WHERE a.id=? AND a.kind='agent' AND a.enabled=1 AND coalesce(s.enabled,1)=1 AND coalesce(s.pending_count,0)=0",
        (ACTOR,),
    ).fetchone()
    control = store._hosted_control_read(db, ACTOR) or {"desired": "running"}
    if schedule is None or control["desired"] != "running" or control.get("ending"):
        return None
    thread = store._hosted_thread(db, ACTOR)
    if thread is None or db.execute(
        "SELECT 1 FROM hosted_turns INDEXED BY hosted_turns_open WHERE thread_id=? AND final_status IS NULL LIMIT 1",
        (thread,),
    ).fetchone():
        return None
    return schedule


def offer(store, db, started_ms):
    schedule = _available(store, db)
    if schedule is None:
        return None
    candidate = _candidate(store, db)
    if candidate is None:
        return None
    number, placement, placed_ms = candidate
    previous = _record(db, PLACEMENT_PREFIX + str(placement))
    last_attempt_ms = 0
    if previous is not None:
        turn = db.execute("SELECT final_status FROM hosted_turns WHERE attempt_id=?", (previous["attempt"],)).fetchone()
        if turn is not None and turn[0] in (None, "completed"):
            return None
        last_attempt_ms = previous["at_ms"]
    quiet_since = max(placed_ms, _record(db, TURN_KEY) or 0, started_ms or 0, last_attempt_ms)
    due = max(quiet_since + QUIET_MS, schedule["claim_until_ms"] or 0)
    return due, number, placement


def record_claim(db, number, placement, attempt, token, now):
    _save(db, CLAIM_KEY, dict(number=number, placement=placement, token=token))
    _save(db, PLACEMENT_PREFIX + str(placement), dict(attempt=attempt, at_ms=now))


def still_current(store, db, token):
    previous = _record(db, CLAIM_KEY)
    if previous is None or previous["token"] != token:
        return True
    schedule = _available(store, db)
    if schedule is None or schedule["claim_token"] != token:
        return False
    candidate = _candidate(store, db)
    return candidate is not None and candidate[:2] == (previous["number"], previous["placement"])


def record_turn_end(db, now):
    _save(db, TURN_KEY, now)
