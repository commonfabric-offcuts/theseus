from __future__ import annotations

from datetime import datetime, time
import json
import re
from zoneinfo import ZoneInfo

from .contract import Refusal, _json
from .health import HEALTH_ACTOR
from .schedule_timing import _local_timing, plan_local_slot


SCHEDULED = ("daily", "nightly", "weekly")
NEXT = "wiki-keeper-next-due"
STATE = "wiki-keeper-schedule:"
QUEUE = "wiki-keeper-due:"
QUEUE_END = QUEUE[:-1] + ";"
SEED = "seed:"
BATCH = 20
PACIFIC = "America/Los_Angeles"
WALL_TIME = "03:00:00"
MINUTE_MS = 60_000
HOUR_MS = 60 * MINUTE_MS
# Drop only the old plan on reconfiguration. Completion history belongs
# to the Wiki, including while it is paused or running on request.
PLAN_FIELDS = {"cadence", "weekday", "schedule", "next_due_ms", "ready_by_ms", "last_target_ms",
               "paused_ms", "previous_cadence", "resume_from_ms"}


def effective_cadence(wiki):
    if wiki["cadence"] is None and wiki["mode"] == "keeps" and wiki["keeper_id"]:
        return "nightly"
    return wiki["cadence"]


def read_state(db, wiki_id):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (STATE + wiki_id,)).fetchone()
    return json.loads(row[0]) if row else {}


def resume_cadence(wiki, state):
    return state.get("previous_cadence", "nightly" if wiki["mode"] == "keeps" else "weekly")


def checked_schedule(args, cadence, now, prior=None):
    if "schedule" not in args:
        return None
    value = args["schedule"]
    required = {"at", "timezone", "aim"}
    if (cadence not in SCHEDULED or not isinstance(value, dict)
            or not required <= value.keys() <= required | {"days"}):
        raise Refusal("INVALID_ARGUMENT", "Give a scheduled Wiki a time, time zone, aim and optional days")
    if value["aim"] not in ("start", "ready"):
        raise Refusal("INVALID_ARGUMENT", "Choose start or ready for the Wiki schedule")
    at = value["at"]
    if not isinstance(at, str) or not re.fullmatch(r"[0-9]{2}:[0-9]{2}", at):
        raise Refusal("INVALID_ARGUMENT", "Use HH:MM for the Wiki schedule")
    zone, _, _ = _local_timing({"kind": "daily", "timezone": value["timezone"], "at": at + ":00"})
    if "days" in value:
        days = value["days"]
        if not isinstance(days, list) or not days or any(type(d) is not int or not 1 <= d <= 7 for d in days):
            raise Refusal("INVALID_ARGUMENT", "Choose days from 1 (Monday) through 7 (Sunday)")
        return dict(value, days=sorted(set(days)))
    if cadence == "weekly":
        old = prior or {}
        days = old.get("schedule", {}).get("days")
        weekday = old.get("weekday") or datetime.fromtimestamp(now / 1000, zone).isoweekday()
        return dict(value, days=days or [weekday])
    return value


def projection(wiki):
    state = json.loads(wiki["cadence_schedule"] or "{}")
    cadence = effective_cadence(wiki)
    if cadence == "paused":
        cadence = state.get("previous_cadence")
    schedule = state.get("schedule")
    if schedule is None and cadence in SCHEDULED:
        schedule = {"at": WALL_TIME[:5], "timezone": PACIFIC, "aim": "start"}
        if cadence == "weekly" and "weekday" in state:
            schedule["days"] = [state["weekday"]]
    return {"schedule": schedule, "schedule_explicit": "schedule" in state,
            "next_due_ms": state.get("next_due_ms"),
            "ready_by_ms": state.get("ready_by_ms"), "paused_ms": state.get("paused_ms")}


def _scheduled_cadence(wiki):
    if wiki["keeper_id"] or wiki["mode"] == "learns":
        cadence = effective_cadence(wiki)
        if cadence in SCHEDULED:
            return cadence
    return None


def _key(wiki_id, due):
    return f"{QUEUE}{due:020d}:{wiki_id}"


def _put(db, key, value):
    db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
               (key, value))


def _save(db, wiki_id, prior, state):
    old_due, new_due = prior.get("next_due_ms"), state.get("next_due_ms")
    if old_due != new_due:
        if old_due is not None:
            db.execute("DELETE FROM metadata WHERE key=?", (_key(wiki_id, old_due),))
        if new_due is not None:
            _put(db, _key(wiki_id, new_due), wiki_id)
    if state != prior:
        if state:
            _put(db, STATE + wiki_id, _json(state))
        else:
            db.execute("DELETE FROM metadata WHERE key=?", (STATE + wiki_id,))


def _next_due(db, *, initialized=False):
    # One saved deadline covers the entire queue. The prefix is an indexed
    # range, and a pending initialization cursor must survive Wiki edits.
    sql = ("SELECT substr(key,?,20) FROM metadata WHERE key>=? AND key<? ORDER BY key LIMIT 1")
    args = (len(QUEUE) + 1, QUEUE, QUEUE_END)
    if initialized:
        row = db.execute(sql, args).fetchone()
        _put(db, NEXT, row[0] if row else "")
    else:
        db.execute("UPDATE metadata SET value=coalesce((" + sql + "), '') WHERE key=? AND value NOT LIKE ?",
                   (*args, NEXT, SEED + "%"))


def _slot(now, cadence, weekday=None, anchor=None):
    timing = {"kind": "daily", "timezone": PACIFIC, "at": WALL_TIME}
    fields = {"cadence": cadence}
    if cadence == "weekly":
        if weekday is None:
            local = datetime.fromtimestamp((now if anchor is None else anchor) / 1000, ZoneInfo(PACIFIC))
            weekday = local.isoweekday()
            # The first weekly wake is a week after the anchor's local day,
            # even if the keeper was told before three that morning.
            wall = datetime.combine(local.date(), time(3), tzinfo=local.tzinfo)
            now = max(now, int(wall.timestamp() * 1000))
        timing.update(kind="weekly", weekday=weekday)
        fields["weekday"] = weekday
    return dict(fields, next_due_ms=plan_local_slot(timing, now)["next_due_ms"])


def _preserved_weekly_slot(store, db, wiki_id, now, prior):
    weekday = prior.get("weekday")
    if weekday is None:
        anchor = store._wiki_tell_record(db, wiki_id).get("told_ms")
        return _slot(now, "weekly", anchor=anchor)
    # A pause before the first weekly slot must not wake the keeper early.
    due = prior.get("next_due_ms", prior.get("resume_from_ms"))
    return _slot(now if due is None else max(now, due - 1), "weekly", weekday=weekday)


def _plan_schedule(state, now):
    schedule = state["schedule"]
    timing = {"kind": "daily", "timezone": schedule["timezone"], "at": schedule["at"] + ":00"}
    ready = schedule["aim"] == "ready"
    lead = 0
    if ready:
        samples = state.get("durations_ms")
        lead = min(max(samples) + 15 * MINUTE_MS, 12 * HOUR_MS) if samples else HOUR_MS
    # Plan in target time. A shorter estimate after an early finish must
    # never wake the same target again, even after pausing and resuming.
    cutoff = max(now + lead, state.get("last_target_ms", now))
    if "days" in schedule:
        target = min(plan_local_slot(dict(timing, kind="weekly", weekday=day), cutoff)["next_due_ms"]
                     for day in schedule["days"])
    else:
        target = plan_local_slot(timing, cutoff)["next_due_ms"]
    state["next_due_ms"] = target - lead
    if ready:
        state["ready_by_ms"] = target


def _reschedule(db, wiki_id, prior, state):
    _save(db, wiki_id, prior, state)
    if prior.get("next_due_ms") != state.get("next_due_ms"):
        _next_due(db)


def anchor_weekly(db, wiki, told):
    # Only legacy weekly schedules follow a manual Tell's weekday.
    prior = read_state(db, wiki["id"])
    if "schedule" not in prior:
        _reschedule(db, wiki["id"], prior, dict(prior, **_slot(told, "weekly")))


def saved_plan(wiki, state):
    # Recompute future deadlines at Undo. Keep a legacy weekly slot as an
    # earliest allowed wake, and never roll back completion history.
    plan = {key: state[key] for key in PLAN_FIELDS - {"next_due_ms", "ready_by_ms"} if key in state}
    if "weekday" in plan and "next_due_ms" in state:
        plan["resume_from_ms"] = state["next_due_ms"]
    return {"cadence": wiki["cadence"], "state": plan}


def configure(store, db, wiki, now, *, previous=None, resume=False, preserve_slot=False, schedule=None,
              restore_plan=None):
    wiki_id = wiki["id"]
    prior = read_state(db, wiki_id)
    cadence = effective_cadence(wiki)
    state = {key: value for key, value in prior.items() if key not in PLAN_FIELDS}
    plan = prior if restore_plan is None else restore_plan
    if cadence == "paused" and restore_plan is not None:
        state.update(plan)
    elif cadence == "paused":
        state = dict(prior)
        state.pop("next_due_ms", None)
        state.pop("ready_by_ms", None)
        if previous is not None and previous["cadence"] != "paused":
            previous_cadence = effective_cadence(previous)
            state.update(paused_ms=now, previous_cadence=previous_cadence)
            if previous_cadence == "weekly" and "schedule" not in prior:
                weekly = _preserved_weekly_slot(store, db, wiki_id, now, prior)
                state.update(weekday=weekly["weekday"], resume_from_ms=weekly["next_due_ms"])
        elif previous is None:
            state.update(paused_ms=now)
    elif cadence in SCHEDULED:
        if schedule is None and plan.get("cadence") == cadence:
            schedule = plan.get("schedule")
        if schedule is not None:
            state.update(cadence=cadence, schedule=schedule)
            if schedule == plan.get("schedule") and "last_target_ms" in plan:
                state["last_target_ms"] = plan["last_target_ms"]
            if _scheduled_cadence(wiki) and wiki["state"] == "current":
                _plan_schedule(state, now)
        elif _scheduled_cadence(wiki):
            if cadence == "weekly" and (resume or preserve_slot or restore_plan is not None):
                state.update(_preserved_weekly_slot(store, db, wiki_id, now, plan))
            else:
                state.update(_slot(now, cadence))
            if wiki["state"] != "current":
                due = state.pop("next_due_ms")
                if cadence == "weekly":
                    state["resume_from_ms"] = due
    _reschedule(db, wiki_id, prior, state)


def completed(db, wiki, receipt, last_run_ms):
    """Credit the current keeper's scheduled Tell once, even across retries."""
    if not receipt or not receipt.get("scheduled") or receipt["told_ms"] > last_run_ms:
        return False
    prior = read_state(db, wiki["id"])
    if prior.get("last_completed_tell_id") == receipt["message_id"]:
        return False
    samples = prior.get("durations_ms", [])[-2:] + [last_run_ms - receipt["told_ms"]]
    state = dict(prior, durations_ms=samples, last_completed_tell_id=receipt["message_id"])
    if "ready_by_ms" in state:
        _plan_schedule(state, last_run_ms)
    _reschedule(db, wiki["id"], prior, state)
    return True


def _seed(store, db, now, cursor):
    # The first runner check registers existing Wikis in bounded steps.
    # Compute strictly future dates, so an upgrade cannot fire old schedules.
    rows = db.execute(
        "SELECT w.*,s.value AS schedule FROM knowledge_wikis w "
        "LEFT JOIN metadata s ON s.key=? || w.id "
        "WHERE w.id>? ORDER BY w.id LIMIT ?", (STATE, cursor, BATCH + 1)).fetchall()
    for wiki in rows[:BATCH]:
        if wiki["schedule"] is not None or wiki["state"] != "current":
            continue
        cadence = _scheduled_cadence(wiki)
        if cadence is None:
            continue
        receipt = store._wiki_tell_record(db, wiki["id"]) if cadence == "weekly" else {}
        _save(db, wiki["id"], {}, _slot(now, cadence, anchor=receipt.get("told_ms")))
    if len(rows) > BATCH:
        _put(db, NEXT, SEED + rows[BATCH - 1]["id"])
    else:
        _next_due(db, initialized=True)


def _tell(store, db, wiki, due):
    if store._closed(db, wiki["workspace_id"]):
        return
    keeper = store._wiki_message_keeper(db, wiki)
    if keeper is None:
        return
    receipt = store._wiki_tell_record(db, wiki["id"])
    if receipt.get("waiting_for_questions"):
        return
    if receipt.get("keeper_id") == keeper["id"] and not db.execute(
        "SELECT 1 FROM message_exposures WHERE actor_id=? AND message_id=?",
        (keeper["id"], receipt["message_id"]),
    ).fetchone():
        return
    try:
        topic = store._wiki_topic(db, keeper["id"], wiki["topic_id"])
    except Refusal as error:
        if error.code != "FORBIDDEN":
            raise
        return
    if topic["archived"] or not store._health_author(db):
        return
    operation = f"wiki-cadence:{wiki['id']}:{due}"
    if db.execute("SELECT 1 FROM messages WHERE author_id=? AND operation_id=?",
                  (HEALTH_ACTOR, operation)).fetchone():
        return
    store._tell_wiki_keeper(db, HEALTH_ACTOR, operation, topic, wiki, keeper["id"], scheduled=True)


def tick(store, db, now):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (NEXT,)).fetchone()
    if row is None or row[0].startswith(SEED):
        _seed(store, db, now, "" if row is None else row[0][len(SEED):])
        return
    if not row[0] or int(row[0]) > now:
        return
    rows = db.execute("SELECT key,value FROM metadata WHERE key>=? AND key<? ORDER BY key LIMIT ?",
                      (QUEUE, f"{QUEUE}{now + 1:020d}:", BATCH)).fetchall()
    for key, wiki_id in rows:
        wiki = db.execute("SELECT * FROM knowledge_wikis WHERE id=?", (wiki_id,)).fetchone()
        prior = read_state(db, wiki_id)
        due = prior.get("next_due_ms")
        if due is None or key != _key(wiki_id, due):
            db.execute("DELETE FROM metadata WHERE key=?", (key,))
            continue
        cadence = _scheduled_cadence(wiki) if wiki and wiki["state"] == "current" else None
        state = dict(prior)
        if cadence is None:
            state.pop("next_due_ms", None)
            state.pop("ready_by_ms", None)
            _save(db, wiki_id, prior, state)
            continue
        if "schedule" in state:
            if "ready_by_ms" in prior:
                state["last_target_ms"] = prior["ready_by_ms"]
            _plan_schedule(state, now)
        else:
            state.update(_slot(now, cadence, weekday=prior.get("weekday")))
        _save(db, wiki_id, prior, state)
        _tell(store, db, wiki, due)
    _next_due(db, initialized=True)
