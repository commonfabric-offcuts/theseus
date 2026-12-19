"""Topic and outcome Wheelhouse deadlines in the existing runner lease transaction."""

from __future__ import annotations

import json

from . import message_edit
from .contract import Refusal, _json, _revision, organises
from .health import HEALTH_ACTOR
from .removal import ACTIVE
from .schedule_timing import plan_local_slot


STATE = "pulse-cadence:"
QUEUE = "pulse-due:"
BATCH = 20
HOUR = 3_600_000
MORNING = {"kind": "daily", "timezone": "America/Los_Angeles", "at": "07:00:00"}


def scope_key(identity, outcome=False):
    # Custom topic IDs are allowed. Escape reserved prefixes while keeping
    # existing topic keys and the Conversation's own schedule independent.
    if outcome:
        return "outcome:" + identity
    return "topic:" + identity if identity.startswith(("outcome:", "topic:")) else identity


def _read(db, topic_id):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (STATE + topic_id,)).fetchone()
    return json.loads(row[0]) if row else {"cadence": "hand", "revision": 0}


def _key(topic_id, due):
    return f"{QUEUE}{due:020d}:{topic_id}"


def _save(db, topic_id, prior, state):
    before, due = prior.get("due"), state.get("due")
    if before != due:
        if before is not None:
            db.execute("DELETE FROM metadata WHERE key=?", (_key(topic_id, before),))
        if due is not None:
            db.execute("INSERT INTO metadata(key,value) VALUES (?,?)", (_key(topic_id, due), topic_id))
    db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
               (STATE + topic_id, _json(state)))


def _morning(now):
    return plan_local_slot(MORNING, now)["next_due_ms"]


def _earliest(current):
    return current["written_ms"] + HOUR if current else 0


def configure(db, identity, cadence, expected, current, now, *, outcome=False):
    key = scope_key(identity, outcome)
    prior = _read(db, key)
    _revision(expected, "cadence_revision", prior["revision"])
    changed = prior["cadence"] != cadence
    revision = prior["revision"] + int(changed)
    if changed:
        state = dict(prior, cadence=cadence, revision=revision)
        state.pop("due", None)
        if cadence == "morning":
            state["due"] = _morning(now)
        elif cadence == "after_activity":
            # Include messages already present when switching from manual.
            state["due"] = max(now, _earliest(current))
        _save(db, key, prior, state)
    return {"workspace_id" if outcome else "topic_id": identity, "cadence": cadence,
            "revision": revision, "changed": changed}


def written(db, identity, now, *, outcome=False):
    # Global sequence is a private watermark. Only later public messages in
    # the chosen scope can trigger an update, even within the same millisecond.
    key = scope_key(identity, outcome)
    row = db.execute("SELECT seq FROM messages ORDER BY seq DESC LIMIT 1").fetchone()
    prior = _read(db, key)
    state = dict(prior, through=row[0] if row else 0, after=now + HOUR)
    if prior["cadence"] == "after_activity":
        state.pop("due", None)
    _save(db, key, prior, state)


def published(db, topic_id, workspace_id, now):
    # Two indexed lookups on public posts. Quiet scopes have no hourly job.
    for key in (scope_key(topic_id), scope_key(workspace_id, True)):
        prior = _read(db, key)
        if prior["cadence"] == "after_activity" and "due" not in prior:
            _save(db, key, prior, dict(prior, due=max(now, prior.get("after", 0))))


def project(store, db, topic, actor, current, *, workspace=None):
    outcome = workspace is not None
    state = _read(db, scope_key(workspace["id"] if outcome else topic["id"], outcome))
    try:
        writer = store._pulse_recipient(db, topic, current, outcome=outcome) if topic else None
    except Refusal as error:
        if error.code != "PULSE_NO_RECIPIENT":
            raise
        writer = None
    if outcome:
        can_change = organises(workspace, actor) and not store._closed(db, workspace["id"])
    else:
        can_change = (organises(topic, actor) or topic["creator_id"] == actor) and not (
            topic["archived"] or topic["replaced_by"] is not None or store._closed(db, topic["workspace_id"]))
    due = (_earliest(current) or None) if state["cadence"] == "after_activity" else state.get("due")
    return {"cadence": state["cadence"], "revision": state["revision"], "next_due_ms": due,
            "writer_id": writer, "coordinator": bool(writer and writer == topic["coordinator_id"]),
            "can_change": bool(can_change)}


def _check(store, db, key, state, now):
    from .topic_pulse import _latest, _refresh
    outcome = key.startswith("outcome:")
    identity = key.partition(":")[2] if outcome or key.startswith("topic:") else key
    current = _latest(db, identity, outcome=outcome)
    if _refresh(db, key, current["revision"] if current else 0)["pending"]:
        return None
    if state["cadence"] == "after_activity" and _earliest(current) > now:
        return _earliest(current)
    if outcome:
        topics = (row[0] for row in db.execute(
            "SELECT id FROM topics INDEXED BY workspace_topics WHERE workspace_id=? "
            "AND archived=0 AND replaced_by IS NULL", (identity,)))
    else:
        topics = [identity]
    held = False
    for topic_id in topics:
        # Pre-heartbeat summaries have only a time boundary. Stop at the first
        # older row, without scanning the topic's history for a public message.
        for message in db.execute(
                "SELECT m.id,m.sent_ms FROM messages m INDEXED BY topic_messages WHERE m.topic_id=? AND m.seq>? "
                "AND m.private_to IS NULL AND " + ACTIVE + " ORDER BY m.seq DESC", (topic_id, state.get("through", 0))):
            if "through" not in state and current and (message["sent_ms"] or 0) <= current["written_ms"]:
                break
            if message_edit.is_held(db, message["id"], now):
                held = True
                continue
            topic = store._conversation_of(db, identity) if outcome else db.execute(
                "SELECT t.*,w.coordinator_id,w.owner_id FROM topics t JOIN workspaces w "
                "ON w.id=t.workspace_id WHERE t.id=?", (topic_id,)).fetchone()
            if topic and not topic["archived"] and not topic["replaced_by"] and not store._closed(db, topic["workspace_id"]):
                store._request_pulse_refresh(db, HEALTH_ACTOR, topic, outcome=outcome)
            return None
    return now + 60000 if held else None


def tick(store, db, now):
    # The primary-key range is empty when no topic is due. No seed scan.
    rows = db.execute("SELECT key,value AS topic_id FROM metadata WHERE key>=? AND key<? ORDER BY key LIMIT ?",
                      (QUEUE, f"{QUEUE}{now + 1:020d}:", BATCH)).fetchall()
    for key, topic_id in rows:
        prior = _read(db, topic_id)
        if "due" not in prior or key != _key(topic_id, prior["due"]):
            db.execute("DELETE FROM metadata WHERE key=?", (key,))
            continue
        state = dict(prior)
        state.pop("due")
        db.execute("SAVEPOINT heartbeat")
        try:
            retry = _check(store, db, topic_id, prior, now)
        except Refusal:
            # An unavailable recipient cannot block other topics or leave a
            # partially published notice in the runner's lease transaction.
            db.execute("ROLLBACK TO heartbeat")
            retry = now + HOUR
        finally:
            db.execute("RELEASE heartbeat")
        if prior["cadence"] == "morning":
            # Retry a delayed morning, but never skip the next local slot.
            morning = _morning(now)
            state["due"] = min(morning, retry) if retry is not None else morning
        elif retry is not None:
            state["due"] = retry
        _save(db, topic_id, prior, state)
