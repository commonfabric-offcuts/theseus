from __future__ import annotations

"""Human-owned schedules keyed by dossier and action, separate from authored covers."""

from datetime import datetime
import json
import re
import uuid
from zoneinfo import ZoneInfo

from . import action_standing, delegation
from .cadence_plan import HOUR_MS, MINUTE_MS, lead_ms, plan_schedule
from .contract import Refusal, _json
from .health import HEALTH_ACTOR
from .operation_records import operation_fingerprint, record_operation
from .schedule_timing import _local_timing

STATE = "action-schedule:"
QUEUE = "action-schedule-due:"
NEXT = "action-schedule-next-due"
HISTORY = 10
BATCH = 20
CALENDAR = ("morning", "nightly", "weekdays", "weekly", "custom")
TIMING = {"kind", "time", "tz", "aim", "days", "every_hours", "min_gap_hours", "once_at"}
OPTIONS = {"paused", "skip_next_ms", "tell_when_done", "confirm_first"}


def _put(db, key, value):
    db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
               (key, value))


def read_state(db, root, action):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (STATE + root + ":" + action,)).fetchone()
    return json.loads(row[0]) if row else {}


def _queue_key(due, root, action):
    return f"{QUEUE}{due:019d}:{root}:{action}"


def _next_due(db):
    row = db.execute("SELECT substr(key,?,19) FROM metadata WHERE key>=? AND key<? ORDER BY key LIMIT 1",
                     (len(QUEUE) + 1, QUEUE, QUEUE[:-1] + ";")).fetchone()
    _put(db, NEXT, row[0] if row else "")


def _save(db, root, action, prior, state, *, ticking=False):
    old, due = prior.get("next_due_ms"), state.get("next_due_ms")
    if old != due:
        if old is not None:
            db.execute("DELETE FROM metadata WHERE key=?", (_queue_key(old, root, action),))
        if due is not None:
            _put(db, _queue_key(due, root, action), _json([root, action]))
        if not ticking:
            _next_due(db)
    # A schedule is independent of the cover revision. Preserve a new
    # approval revision across deletion, including late result cleanup.
    if "kind" not in state and "approval_revision" in prior:
        token = uuid.uuid4().hex if "kind" in prior else prior["approval_revision"]
        state = dict(state, approval_revision=token)
    key = STATE + root + ":" + action
    if not state:
        db.execute("DELETE FROM metadata WHERE key=?", (key,))
    elif prior != state:
        _put(db, key, _json(state))


def _check(ok, message):
    if not ok:
        raise Refusal("INVALID_ARGUMENT", message)


def _settings(value, prior, now):
    _check(isinstance(value, dict) and value and value.keys() <= TIMING | OPTIONS,
           "Give a schedule, change its options or use null to remove it")
    kind = value.get("kind", prior.get("kind"))
    _check(kind in CALENDAR + ("every_hours", "after_activity", "once"), "Choose a schedule kind")
    # A control such as Pause need only send the changed field.
    data = {k: prior[k] for k in TIMING | OPTIONS if k in prior and (k in OPTIONS or kind == prior.get("kind"))}
    data.update(value)
    for option in ("paused", "confirm_first", "tell_when_done"):
        _check(isinstance(data.setdefault(option, option == "tell_when_done"), bool), option + " must be boolean")
    skip = data.setdefault("skip_next_ms", None)
    _check(skip is None or type(skip) is int and skip > 0, "Skip a specific upcoming slot")
    _check(data.setdefault("aim", "starts") in ("starts", "ready"), "Choose starts or ready")
    at = data.get("time", "00:00" if kind not in CALENDAR else None)
    _check(isinstance(at, str) and re.fullmatch(r"[0-9]{2}:(00|15|30|45)", at),
           "Use HH:MM on a quarter hour")
    _local_timing({"kind": "daily", "at": at + ":00", "timezone": data.get("tz")})
    if kind in ("weekly", "custom"):
        days = data.get("days")
        _check(isinstance(days, list) and days and all(type(day) is int and 1 <= day <= 7 for day in days),
               "Choose days 1 (Monday) through 7 (Sunday)")
        data["days"] = sorted(set(days))
    elif kind == "weekdays":
        data["days"] = [1, 2, 3, 4, 5]
    else:
        data.pop("days", None)
    for key, required_kind in (("once_at", "once"), ("every_hours", "every_hours"), ("min_gap_hours", "after_activity")):
        if kind != required_kind:
            _check(key not in value, key + " does not apply to this schedule")
    if kind == "every_hours":
        n = data.get("every_hours")
        _check(type(n) is int and 1 <= n <= 24, "Choose a whole number of hours from 1 to 24")
    if kind == "after_activity":
        gap = data.get("min_gap_hours")
        _check(type(gap) is int and 0 < gap and now + gap * HOUR_MS < 253402214400000,
               "Choose a positive whole number of hours between runs")
    if kind == "once":
        once = data.get("once_at")
        _check(type(once) is int and 0 < once < 253402214400000 and
               (once > now or once == prior.get("once_at")), "Choose a future time for this run")
    return data


def _plan(state, now):
    kind = state["kind"]
    state.pop("ready_by_ms", None)
    if kind == "after_activity":
        state["next_due_ms"] = max(now + MINUTE_MS, state.get("gap_until_ms", 0))
        # Skip the next trigger even if an empty poll or manual run moved it.
        if state["skip_next_ms"]:
            state["skip_next_ms"] = state["next_due_ms"]
        return
    if kind in CALENDAR:
        timing = dict(at=state["time"], timezone=state["tz"], aim=state["aim"])
        if "days" in state:
            timing["days"] = state["days"]
        state["slot_ms"] = plan_schedule(state, now, timing)
        return
    ready = state["aim"] == "ready"
    lead = lead_ms(state) if ready else 0
    if kind == "once":
        slot = state["once_at"]
    elif kind == "every_hours":
        interval = state["every_hours"] * HOUR_MS
        anchor = state.setdefault("anchor_ms", now)
        slot = anchor + ((max(now + lead, state.get("last_target_ms", 0)) - anchor) // interval + 1) * interval
    state.update(slot_ms=slot, next_due_ms=max(now, slot - lead))
    if ready:
        state["ready_by_ms"] = slot


def _through(db, topic):
    # Internal high water mark only. Never search backwards through a long
    # run of whispers to find the last public message.
    return db.execute("SELECT coalesce(max(seq),0) FROM messages WHERE topic_id=?", (topic,)).fetchone()[0]


def _definition_fingerprint(action):
    # The metadata key already scopes this choice to the dossier and action ID.
    return operation_fingerprint({key: action.get(key) for key in ("text", "risky", "owner")})


def reset_confirmation(state, now):
    grant = state.pop("standing", None)
    if grant:
        state.pop("sender_version", None)
        state["approval_revision"] = "cleared-" + grant["id"]
        _remember(state, dict(outcome="approval_cleared", at_ms=now))
    if "kind" in state and not state["confirm_first"]:
        state.pop("auto_run_fingerprint", None)
        state.update(confirm_first=True, confirmation_reset=True)


def _recheck(db, root, state, action, now):
    if "standing" in state and not action_standing.valid(db, root, action, state):
        reset_confirmation(state, now)
    # Older, unwarned schedules had no fingerprint. A warning always needs
    # a matching choice, including on a plan written before this change.
    if "kind" not in state or state["confirm_first"]:
        return
    saved = state.get("auto_run_fingerprint")
    if (saved is not None or action.get("risky")) and saved != _definition_fingerprint(action):
        reset_confirmation(state, now)


def configure(store, db, actor, root, action, value, now):
    prior = read_state(db, root["id"], action["id"])
    if ("kind" in prior and prior["set_by"] != actor
            and (action.get("risky") or "approval_revision" in prior or isinstance(value, dict) and "scope" in value)):
        raise Refusal("FORBIDDEN", "Only the person who set this schedule can change it")
    if value is None:
        state = {}
    else:
        current = dict(prior)
        _recheck(db, root["id"], current, action, now)
        current.setdefault("confirm_first", bool(action.get("risky")))
        _check(isinstance(value, dict), "Give a schedule or null to remove it")
        data = _settings({k: v for k, v in value.items() if k not in ("scope", "approval_revision")}, current, now)
        changed = any(prior.get(k) != data.get(k) for k in TIMING)
        if changed:
            state = dict(data, durations_ms=prior.get("durations_ms", []), history=current.get("history", []),
                         activity_seq=_through(db, root["topic_id"]))
            _plan(state, now)
            if "skip_next_ms" not in value:
                state["skip_next_ms"] = None
        else:
            state = dict(current, **data)
        state["set_by"] = actor
        # Only the direct human schedule command reaches configure, with
        # the current cover revision checked before accepting a new choice.
        if state["confirm_first"]:
            state.pop("auto_run_fingerprint", None)
        else:
            state["auto_run_fingerprint"] = _definition_fingerprint(action)
        if current.get("confirmation_reset") and "confirm_first" not in value:
            state["confirmation_reset"] = True
        else:
            state.pop("confirmation_reset", None)
        action_standing.configure(db, root["id"], action, current, state, value, now)
        if "skip_next_ms" in value and value["skip_next_ms"] is not None:
            _check(value["skip_next_ms"] in (state.get("slot_ms"), state["next_due_ms"]),
                   "The next run has changed. Read the schedule again")
    if "confirmation" in prior and (value is None or changed or actor != prior.get("set_by")
                                    or state["paused"] or not state["confirm_first"]):
        from .action_confirmations import discard
        state["confirmation"] = prior["confirmation"]
        discard(store, db, state, now)
        if value is None:
            state = {}
    # Editing a schedule does not revise its cover. A pause and resume or
    # delete and recreate must also invalidate a pending reminder proposal.
    if state.get("kind") == "once" and state != prior:
        state.update(configured_ms=now, configuration_id=uuid.uuid4().hex)
    _save(db, root["id"], action["id"], prior, state)
    return schedule_view(state, now, actor)


def schedule_view(state, now, actor=None):
    if "kind" not in state:
        return None
    fields = TIMING | OPTIONS | {"set_by", "slot_ms", "next_due_ms", "ready_by_ms", "confirmation_reset"}
    result = {k: state[k] for k in fields if k in state}
    if "standing" in state:
        result["standing"] = {key: state["standing"][key] for key in ("by", "at_ms")}
        if actor == state["set_by"]:
            result["standing"]["scope"] = state["standing"]["scope"]
    if "approval_revision" in state:
        result["owner_only"] = True
    if actor == state["set_by"] and "approval_revision" in state:
        result["approval_revision"] = state["approval_revision"]
    due = state["next_due_ms"]
    if state["paused"]:
        return dict(result, next_ms=None, next_label="Paused")
    if state["kind"] == "after_activity":
        return dict(result, next_ms=None, next_label="After new activity")
    zone = ZoneInfo(state["tz"])
    local = datetime.fromtimestamp(state["slot_ms"] / 1000, zone)
    day = "" if local.date() == datetime.fromtimestamp(now / 1000, zone).date() else local.strftime("%a ")
    label = day + local.strftime("%I:%M %p").lstrip("0")
    return dict(result, next_ms=due, next_label=label)


def stale_run(active):
    return dict(outcome="no_result", run_message_id=active["run_message_id"], started_ms=active["at_ms"],
                credit=active.get("credit", {"by": active["by"]}), at_ms=active["at_ms"] + HOUR_MS)


def project(db, actor, root, actions, now):
    prefix = STATE + root + ":"
    states = {key[len(prefix):]: json.loads(value) for key, value in db.execute(
        "SELECT key,value FROM metadata WHERE key>=? AND key<?", (prefix, prefix[:-1] + ";"))}
    for action in actions:
        state = states.get(action["id"], {})
        direct = delegation.writer_for(actor) is None
        if "kind" in state:
            _recheck(db, root, state, action, now)
            action["schedule"] = schedule_view(state, now, actor if direct else None)
        if direct and action.get("risky") and state.get("set_by", actor) == actor:
            source = action_standing.catalog(db, action["owner"], actor)
            if source is not None and db.execute(
                    "SELECT 1 FROM actors WHERE id=? AND kind='human'", (actor,)).fetchone():
                action["send_destinations"] = source["routes"]
                if "kind" not in state and "approval_revision" in state:
                    action["approval_revision"] = state["approval_revision"]
                used = state.get("last_send", {}).get("destinations", [])
                if used:
                    action["last_destinations"] = used
        if "confirmation" in state:
            from .action_confirmations import project_wait
            action.update(project_wait(db, actor, state, now))
        runs = list(reversed(action["runs"])) + state.get("history", [])
        if action["open"] and now - action["open"]["at_ms"] >= HOUR_MS:
            runs.insert(0, stale_run(action["open"]))
            action["open"] = None
        action["runs"] = sorted(runs, key=lambda entry: entry.get("at_ms", 0), reverse=True)[:HISTORY]
    return actions


def notify(store, db, root):
    from .source_item_covers import notify_topic

    # A metadata edit invalidates the projection, without authoring a cover revision.
    version = db.execute("SELECT id FROM message_acts WHERE message_id=? AND kind='cover' AND owner='' "
                         "ORDER BY revision DESC LIMIT 1", (root["id"],)).fetchone()[0]
    for reader in store._message_readers(db, root, root["author_id"]):
        # Cross-topic windows use the act ID to locate this dossier. The
        # projection clock also forces a fresh read for same-revision edits.
        store._change(db, "actor", reader, "acts", root["topic_id"], version)
        notify_topic(store, db, reader, root["topic_id"])
    return [{"kind": "acts", "id": root["topic_id"], "version": version}]


def _remember(state, entry):
    # A retry can discover a timeout older than already recorded skips.
    history = [entry, *state.get("history", [])]
    state["history"] = sorted(history, key=lambda row: row["at_ms"], reverse=True)[:HISTORY]


def started(db, root, action, previous, now, schedule):
    # The runner saves its own in-flight plan along with the new deadline.
    prior = read_state(db, root["id"], action) if schedule is None else schedule
    state = dict(prior) if schedule is None else schedule
    if previous:
        # A once schedule may already have cleared by the time of a retry.
        _remember(state, stale_run(previous))
    if state.get("kind") == "after_activity":
        state.update(activity_seq=_through(db, root["topic_id"]), gap_until_ms=now + state["min_gap_hours"] * HOUR_MS)
        _plan(state, now)
    if schedule is None and state != prior:
        _save(db, root["id"], action, prior, state)


def completed(db, root, action, result):
    prior = read_state(db, root, action)
    if not prior:
        return
    state = dict(prior)
    # A late owner response replaces the timeout, even after a subsequent run.
    state["history"] = [h for h in state["history"] if h.get("run_message_id") != result["run_message_id"]]
    if state.get("kind"):
        elapsed = max(0, result["at_ms"] - result["started_ms"])
        state["durations_ms"] = [*state["durations_ms"][-2:], elapsed]
        if state.get("ready_by_ms") and state["next_due_ms"] > result["at_ms"]:
            skip = state.get("skip_next_ms")
            _plan(state, result["at_ms"])
            if skip and prior["slot_ms"] == state["slot_ms"]:
                state["skip_next_ms"] = state["next_due_ms"]
    elif not state["history"] and "confirmation" not in state:
        state = {}
    _save(db, root, action, prior, state)


def _activity(db, state, root, action):
    from .stacks import StackRoots

    # Advance a bounded topic cursor even across unrelated messages. Neither a
    # generated Run nor an invisible whisper can cause another automatic run.
    rows = db.execute(
        "SELECT m.seq,CASE WHEN m.private_to IS NULL THEN m.id END AS id,m.author_id,"
        "r.kind AS removal,op.kind AS operation,parent_op.kind AS parent_operation "
        "FROM messages m LEFT JOIN message_removals r ON r.message_id=m.id "
        "LEFT JOIN operations op ON op.actor_id=m.author_id AND op.id=m.operation_id "
        "LEFT JOIN messages parent ON parent.id=m.reply_to AND op.kind IN ('message.choose','message.close_stale') "
        "LEFT JOIN operations parent_op ON parent_op.actor_id=parent.author_id AND parent_op.id=parent.operation_id "
        "WHERE m.topic_id=? AND m.seq>? ORDER BY m.seq LIMIT 64",
        (root["topic_id"], state["activity_seq"])).fetchall()
    if not rows:
        return False
    state["activity_seq"] = rows[-1]["seq"]
    candidates = [r["id"] for r in rows if r["id"] and r["author_id"] not in (action["owner"], HEALTH_ACTOR)
                  and not r["removal"] and r["operation"] not in ("action.run", "action.confirm")
                  and r["parent_operation"] != "action.confirm"]
    roots = StackRoots(db, state["set_by"])
    roots.prefetch(candidates)
    return any(roots.root(mid) == root["id"] for mid in candidates)


def _launch(store, db, context, state, now, *, confirmed=None):
    root, _, revision, _, action, _ = context
    if not store._health_author(db):
        raise Refusal("INVALID_ACTOR", "The internal notice author is unavailable")
    operation = ("action-confirmed:" + confirmed if confirmed else
                 f'action-schedule:{root["id"]}:{action["id"]}:{state["next_due_ms"]}')
    envelope = dict(kind="action.run", operation_id=operation, target={"message_id": root["id"]},
                    args={"action_id": action["id"]}, expected={"cover_revision": revision})
    result, affected = store._start_action_run(db, HEALTH_ACTOR, operation, context,
                                               credit={"confirmed_by": state["set_by"]} if confirmed else action_standing.credit(state),
                                               now=now, schedule=state)
    # Owner replies, withdrawal protection and the Conversation all recognize
    # generated notices by their durable operation, never by matching the body.
    receipt = store._receipt(envelope, "committed", True, result, affected)
    record_operation(db, HEALTH_ACTOR, operation, operation_fingerprint(envelope), "action.run", receipt, now)
    return affected


def _advance(state, now):
    if state["kind"] == "once":
        if "confirmation" in state:
            return {"history": state["history"], "confirmation": state["confirmation"]}
        return {"history": state["history"]} if state["history"] else {}
    state["skip_next_ms"] = None
    if "slot_ms" in state:
        state["last_target_ms"] = state["slot_ms"]
    _plan(state, now)
    return state


def _fire(store, db, root_id, action_id, state, now):
    def unavailable():
        # Never publish an Ask into an inaccessible or private dossier.
        # Keep a cleared grant for the next eligible slot if access returns.
        if "standing" in state:
            reset_confirmation(state, now)
            return _advance(state, now)
        return {}

    setter = state["set_by"]
    envelope = dict(target={"message_id": root_id}, args={"action_id": action_id}, expected={})
    try:
        if store._actor(db, setter)["kind"] != "human":
            return unavailable()
        context = store._action_context(db, setter, envelope)
    except Refusal as error:
        # A vanished action, moved root or lost access cannot authorize a run.
        if error.code in ("INVALID_ARGUMENT", "STACK_CHANGED", "FORBIDDEN", "INVALID_ACTOR", "OUTCOME_ENDED"):
            return unavailable()
        raise
    root, topic, _, _, action, _ = context
    if root["private_to"] or not store._may_say(db, topic, setter):
        return unavailable()
    _recheck(db, root_id, state, action, now)
    if state["kind"] == "after_activity" and not _activity(db, state, root, action):
        _plan(state, now)
        return state
    if "confirmation" in state:
        from .action_confirmations import discard
        discard(store, db, state, now)
        context = store._action_context(db, setter, envelope)
    reason = None
    if state["paused"] or topic["archived"]:
        reason = "paused"
    elif state["skip_next_ms"] and state["skip_next_ms"] in (state["next_due_ms"], state.get("slot_ms")):
        reason = "skip next"
    elif action.get("open") and now - action["open"]["at_ms"] < HOUR_MS:
        reason = "running"
    elif state["confirm_first"]:
        from .action_confirmations import post
        # The previous slot is spent, even if the next publication fails.
        # Keep its withdrawal outside the new Ask's rollback boundary.
        db.execute("SAVEPOINT action_question")
        try:
            post(store, db, context, state, now)
        except Refusal:
            db.execute("ROLLBACK TO action_question")
            reason = "unavailable"
        finally:
            db.execute("RELEASE action_question")
        if not reason:
            return _advance(state, now)
    if reason:
        _remember(state, dict(outcome="skipped", reason=reason, at_ms=now, credit="scheduled"))
        notify(store, db, root)
    else:
        # Keep the consumed activity cursor separate from changes made
        # by a notice that might still be rolled back.
        launched = dict(state)
        _launch(store, db, context, launched, now)
        state = launched
    return _advance(state, now)


def tick(store, db, now):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (NEXT,)).fetchone()
    if not row or not row[0] or int(row[0]) > now:
        return
    rows = db.execute("SELECT key,value FROM metadata WHERE key>=? AND key<? ORDER BY key LIMIT ?",
                      (QUEUE, f"{QUEUE}{now + 1:019d}:", BATCH)).fetchall()
    for key, value in rows:
        root, action = json.loads(value)
        prior = read_state(db, root, action)
        due = prior.get("next_due_ms")
        if due is None or key != _queue_key(due, root, action):
            db.execute("DELETE FROM metadata WHERE key=?", (key,))
            continue
        # A revoked recipient or closed outcome must not stall runner renewal,
        # publish half a notice, or starve other actions in the same batch.
        db.execute("SAVEPOINT scheduled_action")
        state = dict(prior)
        try:
            advanced = _fire(store, db, root, action, state, now)
            if not advanced and "confirmation" in prior:
                from .action_confirmations import discard
                discard(store, db, dict(prior), now)
            state = advanced
        except Refusal:
            db.execute("ROLLBACK TO scheduled_action")
            # SQL rollback cannot undo in-memory mutations. Retain only
            # the bounded activity cursor, never a half-published receipt.
            state = dict(prior, activity_seq=state["activity_seq"])
            # Consume a failed trigger once. A closed outcome can refuse
            # before the poll, in which case there was no observed trigger.
            activity = state["kind"] == "after_activity"
            if activity:
                state["gap_until_ms"] = now + state["min_gap_hours"] * HOUR_MS
            if not activity or state["activity_seq"] != prior["activity_seq"]:
                _remember(state, dict(outcome="skipped", reason="unavailable", at_ms=now, credit="scheduled"))
                try:
                    message, _ = store._acted_message(db, state["set_by"], {"message_id": root})
                except Refusal:
                    pass  # The setter no longer has a projection to refresh.
                else:
                    notify(store, db, message)
            state = _advance(state, now)
        db.execute("RELEASE scheduled_action")
        _save(db, root, action, prior, state, ticking=True)
    _next_due(db)
