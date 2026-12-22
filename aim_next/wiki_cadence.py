from __future__ import annotations

from datetime import datetime, time
import json
from zoneinfo import ZoneInfo

from .contract import Refusal, _json
from .health import HEALTH_ACTOR
from .schedule_timing import plan_local_slot


SCHEDULED = ("nightly", "weekly")
NEXT = "wiki-keeper-next-due"
STATE = "wiki-keeper-schedule:"
QUEUE = "wiki-keeper-due:"
QUEUE_END = QUEUE[:-1] + ";"
SEED = "seed:"
BATCH = 20
PACIFIC = "America/Los_Angeles"
WALL_TIME = "03:00:00"


def effective_cadence(wiki):
    if wiki["cadence"] is None and wiki["mode"] == "keeps" and wiki["keeper_id"]:
        return "nightly"
    return wiki["cadence"]


def read_state(db, wiki_id):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (STATE + wiki_id,)).fetchone()
    return json.loads(row[0]) if row else {}


def resume_cadence(wiki, state):
    return state.get("previous_cadence", "nightly" if wiki["mode"] == "keeps" else "weekly")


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
    # Replanning a slot must not forget an open Ask or credit the same Tell twice.
    for key in ("completion_ask_id", "last_completed_tell_id"):
        if key in prior:
            state.setdefault(key, prior[key])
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


def configure(store, db, wiki, now, *, previous=None, resume=False, preserve_slot=False):
    wiki_id = wiki["id"]
    prior = read_state(db, wiki_id)
    cadence = effective_cadence(wiki)
    if cadence == "paused":
        state = dict(prior)
        state.pop("next_due_ms", None)
        if previous is not None and previous["cadence"] != "paused":
            previous_cadence = effective_cadence(previous)
            state.update(paused_ms=now, previous_cadence=previous_cadence)
            if previous_cadence == "weekly":
                weekly = _preserved_weekly_slot(store, db, wiki_id, now, prior)
                state.update(weekday=weekly["weekday"], resume_from_ms=weekly["next_due_ms"])
        elif previous is None:
            state.update(paused_ms=now)
    elif _scheduled_cadence(wiki):
        if cadence == "weekly" and (resume or preserve_slot):
            state = _preserved_weekly_slot(store, db, wiki_id, now, prior)
        else:
            state = _slot(now, cadence)
        if wiki["state"] != "current":
            due = state.pop("next_due_ms")
            if cadence == "weekly":
                state["resume_from_ms"] = due
    else:
        state = {}
    _save(db, wiki_id, prior, state)
    if prior.get("next_due_ms") != state.get("next_due_ms"):
        _next_due(db)


def completed(db, wiki, receipt, last_run_ms):
    """Credit the current keeper's scheduled Tell once, even across retries."""
    if not receipt or not receipt.get("scheduled") or receipt["told_ms"] > last_run_ms:
        return False
    prior = read_state(db, wiki["id"])
    if prior.get("last_completed_tell_id") == receipt["message_id"]:
        return False
    _save(db, wiki["id"], prior, dict(prior, last_completed_tell_id=receipt["message_id"]))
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
        if cadence is None:
            _save(db, wiki_id, prior, {name: value for name, value in prior.items() if name != "next_due_ms"})
            continue
        state = _slot(now, cadence, weekday=prior.get("weekday"))
        _save(db, wiki_id, prior, state)
        _tell(store, db, wiki, due)
    _next_due(db, initialized=True)
