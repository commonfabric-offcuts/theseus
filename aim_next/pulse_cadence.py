"""Topic and outcome Wheelhouse deadlines in the existing runner lease transaction."""

from __future__ import annotations

import json

from . import message_edit
from .contract import Refusal, _json, _revision, manages_topic, organises
from .health import HEALTH_ACTOR
from .removal import ACTIVE
from .schedule_timing import plan_local_slot


STATE = "pulse-cadence:"
QUEUE = "pulse-due:"
BATCH = 20
HOUR = 3_600_000
MORNING = {"kind": "daily", "timezone": "America/Los_Angeles", "at": "07:00:00"}


# Control characters cannot occur in a topic ID. Existing custom topic
# schedules (even a topic called "outcome:w1") must keep their original keys.
OUTCOME = "\x01"


def _scope(identity, outcome):
    return OUTCOME + identity if outcome else identity


def _read(db, scope):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (STATE + scope,)).fetchone()
    state = json.loads(row[0]) if row else {"cadence": "hand", "revision": 0}
    # written() also saved the old manual default, along with its watermark.
    if not scope.startswith(OUTCOME) and not state["revision"] and not state.get("piece_exempt"):
        state["cadence"] = "after_activity"
    return state


def _piece_default(db, scope, state):
    # No topic index on pipeline_pieces. Cache both answers on the first
    # due check. A projection may look ahead but never writes the cache.
    if scope.startswith(OUTCOME) or state["revision"]:
        return False
    if "piece_exempt" not in state:
        state["piece_exempt"] = db.execute(
            "SELECT 1 FROM pipeline_pieces WHERE topic_id=? LIMIT 1", (scope,)).fetchone() is not None
    if state["piece_exempt"]:
        state["cadence"] = "hand"
        state.pop("due", None)
    return state["piece_exempt"]


def piece_changed(db, topic_id):
    """Recheck a cached default when a piece starts or changes topics."""
    prior = _read(db, topic_id)
    if "piece_exempt" in prior:
        state = dict(prior, cadence="after_activity")
        del state["piece_exempt"]
        _save(db, topic_id, prior, state)


def _key(scope, due):
    return f"{QUEUE}{due:020d}:{scope}"


def _save(db, scope, prior, state):
    before, due = prior.get("due"), state.get("due")
    if before != due:
        if before is not None:
            db.execute("DELETE FROM metadata WHERE key=?", (_key(scope, before),))
        if due is not None:
            db.execute("INSERT INTO metadata(key,value) VALUES (?,?)", (_key(scope, due), scope))
    db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
               (STATE + scope, _json(state)))


def _morning(now):
    return plan_local_slot(MORNING, now)["next_due_ms"]


def _earliest(current):
    return current["written_ms"] + HOUR if current else 0


def configure(db, identity, cadence, expected, current, now, *, outcome=False):
    key = _scope(identity, outcome)
    prior = _read(db, key)
    _revision(expected, "cadence_revision", prior["revision"])
    # A first explicit topic choice pins even the projected default.
    changed = prior["cadence"] != cadence or (not outcome and prior["revision"] == 0)
    revision = prior["revision"] + int(changed)
    if changed:
        state = dict(prior, cadence=cadence, revision=revision)
        state.pop("piece_exempt", None)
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
    key = _scope(identity, outcome)
    row = db.execute("SELECT seq FROM messages ORDER BY seq DESC LIMIT 1").fetchone()
    prior = _read(db, key)
    state = dict(prior, through=row[0] if row else 0, after=now + HOUR)
    if prior["cadence"] == "after_activity":
        state.pop("due", None)
    _save(db, key, prior, state)


def published(db, topic_id, workspace_id, now):
    # Two indexed lookups on public posts. Quiet scopes have no hourly job.
    for key in (topic_id, _scope(workspace_id, True)):
        prior = _read(db, key)
        if prior["cadence"] == "after_activity" and "due" not in prior:
            _save(db, key, prior, dict(prior, due=max(now, prior.get("after", 0))))


def project(store, db, topic, actor, current, *, workspace=None):
    outcome = workspace is not None
    key = _scope(workspace["id"] if outcome else topic["id"], outcome)
    state = _read(db, key)
    _piece_default(db, key, state)
    try:
        writer = store._pulse_recipient(db, topic, current, outcome=outcome) if topic else None
    except Refusal as error:
        if error.code != "PULSE_NO_RECIPIENT":
            raise
        writer = None
    if outcome:
        can_change = organises(workspace, actor) and not store._closed(db, workspace["id"])
    else:
        can_change = manages_topic(db, topic, actor) and not (
            topic["archived"] or topic["replaced_by"] is not None or store._closed(db, topic["workspace_id"]))
    due = (_earliest(current) or None) if state["cadence"] == "after_activity" else state.get("due")
    return {"cadence": state["cadence"], "revision": state["revision"], "next_due_ms": due,
            "writer_id": writer, "coordinator": bool(writer and writer == topic["coordinator_id"]),
            "can_change": bool(can_change)}


def _check(store, db, key, state, now):
    from .topic_pulse import _latest, _refresh
    if _piece_default(db, key, state):
        return None
    outcome = key.startswith(OUTCOME)
    identity = key[len(OUTCOME):] if outcome else key
    current = _latest(db, identity, outcome=outcome)
    if _refresh(db, identity, current["revision"] if current else 0, outcome=outcome)["pending"]:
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
    # The primary-key range is empty when no schedule is due. No seed scan.
    rows = db.execute("SELECT key,value AS scope FROM metadata WHERE key>=? AND key<? ORDER BY key LIMIT ?",
                      (QUEUE, f"{QUEUE}{now + 1:020d}:", BATCH)).fetchall()
    for key, scope in rows:
        prior = _read(db, scope)
        if "due" not in prior or key != _key(scope, prior["due"]):
            db.execute("DELETE FROM metadata WHERE key=?", (key,))
            continue
        state = dict(prior)
        state.pop("due")
        db.execute("SAVEPOINT heartbeat")
        try:
            retry = _check(store, db, scope, state, now)
        except Refusal as error:
            # An unavailable recipient cannot block other topics or leave a
            # partially published notice in the runner's lease transaction.
            db.execute("ROLLBACK TO heartbeat")
            # A public post will re-arm an activity schedule with no writer.
            no_writer = error.code == "PULSE_NO_RECIPIENT" and state["cadence"] == "after_activity"
            retry = None if no_writer else now + HOUR
        finally:
            db.execute("RELEASE heartbeat")
        if prior["cadence"] == "morning":
            # Retry a delayed morning, but never skip the next local slot.
            morning = _morning(now)
            state["due"] = min(morning, retry) if retry is not None else morning
        elif retry is not None:
            state["due"] = retry
        _save(db, scope, prior, state)
