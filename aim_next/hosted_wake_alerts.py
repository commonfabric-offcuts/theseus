from __future__ import annotations

"""One private operator notice and owner Signal intent per hosted wake outage."""

import json
import uuid

from . import owner_signal
from .contract import ACTOR_SEAT_ENDED, Refusal, _json
from .route_pins import RoutePinError

PREFIX = "hosted_wake_alert.v1:"
OPEN = PREFIX + "open:"
RECOVERED = PREFIX + "closed:"
OPERATOR = "tony-hands"
AFTER_MS = 15 * 60_000
RETRY_MS = 60_000


def _hosted(store, db, actor):
    try:
        return store._hosted_thread(db, actor) is not None
    except RoutePinError:
        return False


def refused(store, db, actor, why, now):
    """Only a fenced failed claim with work, after excluding traffic to a running turn."""
    key = OPEN + actor
    row = db.execute("SELECT value FROM metadata WHERE key=?", (key,)).fetchone()
    if row is None:
        if not _hosted(store, db, actor):
            return
        incident = dict(agent=actor, id=uuid.uuid4().hex, due=now + AFTER_MS,
                        failures=0, operator=False, owner=None)
    else:
        incident = json.loads(row[0])
        if incident["due"] is None:
            return  # Both notices are already committed.
    incident["failures"] += 1
    incident["why"] = why or "the runner could not deliver the wake"
    db.execute("INSERT INTO metadata VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
               (key, _json(incident)))


def reached(db, actor, now):
    """A reached attempt closes the outage. A failed operator post can retry independently."""
    key = OPEN + actor
    row = db.execute("SELECT value FROM metadata WHERE key=?", (key,)).fetchone()
    if row is None:
        return
    incident = json.loads(row[0])
    db.execute("DELETE FROM metadata WHERE key=?", (key,))
    if incident["operator"] or incident["owner"]:
        prior = incident["notice"]
        incident.update(reached=now, due=now, prior=prior, notice=prior + ":recovered")
        owner_signal.advance_wake(db, actor, incident["notice"])
        db.execute("INSERT INTO metadata VALUES (?,?)", (RECOVERED + incident["id"], _json(incident)))


def _tell(store, db, workspace, words):
    """Use a readable, open Conversation. Never fall back to public subscribers."""
    from .health import HEALTH_ACTOR

    if not db.execute("SELECT 1 FROM actors a WHERE a.id=? AND a.kind='agent' AND a.enabled=1 AND NOT "
                      + ACTOR_SEAT_ENDED, (OPERATOR,)).fetchone():
        return False
    for (outcome,) in db.execute(
            "SELECT workspace_id FROM workspace_members WHERE actor_id=? "
            "ORDER BY workspace_id IS ? DESC,workspace_id", (OPERATOR, workspace)).fetchall():
        topic = store._conversation_of(db, outcome)
        if topic is None or topic["archived"] or topic["replaced_by"] or store._closed(db, outcome):
            continue
        if not store._health_author(db):
            return False
        db.execute("SAVEPOINT wake_notice")
        try:
            store._publish(db, HEALTH_ACTOR, "wake-notice-" + uuid.uuid4().hex, topic["id"],
                           dict(body=words, attachments=[], quotes=[], addressees=[OPERATOR], whisper=True),
                           topic=topic, record_only=True, private_agent_notice=True)
            return True
        except Refusal:
            db.execute("ROLLBACK TO wake_notice")
        finally:
            db.execute("RELEASE wake_notice")
    return False


def _words(incident, visible):
    agent = incident["agent"]
    if "reached" in incident:
        return f"{agent} received a wake again."
    count = incident["failures"]
    failed = "1 failed wake" if count == 1 else f"{count} failed wakes"
    waiting = "1 on-record delivery waiting" if visible == 1 else f"{visible} on-record deliveries waiting"
    why = incident["why"]
    return f"{agent} could not be woken for at least 15 minutes. {failed}, {waiting}. {why[0].upper() + why[1:]}."


def _notify(store, db, workspace, incident, control, now):
    actor = incident["agent"]
    recovered = "reached" in incident
    visible = None if recovered else store._on_record_waiting(db, actor)[0]
    words = _words(incident, visible)
    # A seat with no execution controls uses the instance owner. A different
    # named owner never falls back to the instance owner's channel.
    owner = control.get("owner_id", owner_signal.RECIPIENT)
    needs_signal = incident["owner"] == owner if recovered else not incident["owner"]
    if needs_signal:
        if owner_signal.record_wake_alert(db, incident["notice"], words, actor, owner, now,
                                          db_path=store.path, instance_id=store.instance_id,
                                          prior=incident.get("prior")):
            incident["owner"] = None if recovered else owner
    if incident["operator"] == recovered and _tell(store, db, workspace, words):
        incident["operator"] = not recovered
    if recovered:
        return incident["operator"] or incident["owner"] == owner
    return not (incident["owner"] and incident["operator"])


def settle(store, db, now, workspace):
    """Use the Health clock, even when the runner is quiet. Read only open incidents."""
    rows = db.execute(
        "SELECT m.key,m.value,a.enabled,s.pending_count FROM metadata m "
        "CROSS JOIN actors a ON a.id=json_extract(m.value,'$.agent') "
        "LEFT JOIN recipient_schedule s ON s.recipient_id=a.id WHERE m.key>=? AND m.key<? ORDER BY m.key",
        (PREFIX, PREFIX[:-1] + ";")).fetchall()
    if not rows:
        return False, None
    from .imessage_intake import BINDING

    intake = db.execute("SELECT json_extract(value,'$.assistant') FROM metadata WHERE key=? AND json_valid(value)",
                        (BINDING,)).fetchone()
    assistant = intake[0] if intake else None
    changed, deadlines = False, []
    alerts = [(key, json.loads(raw), enabled, waiting) for key, raw, enabled, waiting in rows]
    # A new page supersedes a blocked recovery for this seat on both channels.
    # Consider new pages first even when the recovery retry is due on this tick.
    for key, incident, enabled, waiting in sorted(alerts, key=lambda row: (
            row[1]["agent"] != assistant, "reached" in row[1])):
        agent = incident["agent"]
        recovered = "reached" in incident
        paged = incident["owner"] or incident["operator"]
        control = store._hosted_control_read(db, agent) or {}
        paused = control.get("desired") == "stopped"
        expired = recovered and (now - incident["reached"] >= owner_signal.MAX_NOTICE_AGE_MS
                                 or not owner_signal.current_wake(db, agent, incident["notice"]))
        if expired or not enabled or control.get("ending") or (not paged and (not waiting or paused)):
            db.execute("DELETE FROM metadata WHERE key=?", (key,))
            changed = True
            continue
        due = incident["due"]
        if due is None or (not recovered and (not waiting or paused)):
            continue
        if due > now:
            deadlines.append(due)
            continue
        if control.get("fault") or not _hosted(store, db, agent):
            continue
        if not recovered and "notice" not in incident:
            incident["notice"] = f"hosted-wake:{int(agent != assistant)}:{incident['id']}"
            owner_signal.advance_wake(db, agent, incident["notice"])
        again = _notify(store, db, workspace, incident, control, now)
        if again:
            incident["due"] = now + RETRY_MS
            deadlines.append(incident["due"])
        elif recovered:
            db.execute("DELETE FROM metadata WHERE key=?", (key,))
            changed = True
            continue
        else:
            incident["due"] = None
        db.execute("UPDATE metadata SET value=? WHERE key=?", (_json(incident), key))
        changed = True
    return changed, min(deadlines, default=None)
