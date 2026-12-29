from __future__ import annotations

"""Durable release check watches. Only a confirmed hosted hand retires a wake."""

import re

from . import queue_wake
from .agent_roles import role_holders
from .contract import Refusal
from .route_pins import RoutePinError


ACTIVE = "release_checks_active.v1"
HANDED = "release_checks_handed.v1:"
SOURCE = "checks:"
CONCLUSIONS = ("success", "failure", "cancelled", "timed_out")
POLL_MS = 30_000
MAX_ACTIVE = 16
REPO = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9-]{0,38}/[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,99}")


def valid_identity(run_id, head):
    return (type(run_id) is int and 0 < run_id < 2**63
            and isinstance(head, str) and re.fullmatch("[0-9a-f]{40}", head) is not None)


def register(store, db, actor, target, args, now):
    run_attempt = args.get("run_attempt", 1)
    if (set(target) != {"workspace_id"} or set(args) - {"run_attempt"} != {"run_id", "head", "repo", "timeout", "kind"}
            or not valid_identity(args["run_id"], args["head"])
            or not isinstance(args["repo"], str) or not REPO.fullmatch(args["repo"])
            or type(args["timeout"]) is not int or not 1 <= args["timeout"] <= 86400
            or type(run_attempt) is not int or not 1 <= run_attempt < 2**31
            or args["kind"] not in ("workflow", "check") or (run_attempt != 1 and args["kind"] == "check")):
        raise Refusal("INVALID_ARGUMENT", "Give the repository, run ID, full head, check type and a 1–86400 second wait")
    workspace = store._steerer(db, actor, target["workspace_id"])
    name = workspace["id"]
    store._refuse_if_closed(db, actor, name)
    if (not store._pipeline_on(db, name)["ships_in_releases"] or workspace["coordinator_id"] != actor
            or actor not in role_holders(db, name, "build")):
        raise Refusal("FORBIDDEN", "Only the Build coordinator of the release pipeline can watch Checks")
    key = str(args["run_id"])
    active = queue_wake._record(db, ACTIVE) or {}
    saved = active.get(key) or queue_wake._record(db, HANDED + key)
    identity = dict(run_id=args["run_id"], head=args["head"], repo=args["repo"].lower(),
                    kind=args["kind"], workspace=name)
    if saved:
        if any(saved[field] != value for field, value in identity.items()):
            raise Refusal("INVALID_ARGUMENT", "That run is already bound to a different check")
        if run_attempt <= saved["run_attempt"]:
            if key in active and saved["actor"] != actor:
                # Only the successor's own matching registration can redirect
                # a pending wake. First reconcile any ambiguous native start.
                if "conclusion" in saved and _unsettled(store, db, saved, now):
                    raise Refusal("INVALID_ARGUMENT", "Settle the prior coordinator's pending start first")
                saved["actor"] = actor
                queue_wake._save(db, ACTIVE, active)
            return saved, []
        if key in active:
            raise Refusal("INVALID_ARGUMENT", "The previous attempt is still being watched or delivered")
    if len(active) >= MAX_ACTIVE:
        raise Refusal("INVALID_ARGUMENT", "The release pipeline already has 16 outstanding Checks watches")
    active[key] = dict(identity, actor=actor, run_attempt=run_attempt, due_ms=now, deadline_ms=now + args["timeout"] * 1000)
    queue_wake._save(db, ACTIVE, active)
    return active[key], []


def _unsettled(store, db, watch, now):
    from . import hosted_prompts
    actor = watch["actor"]
    if db.execute("SELECT 1 FROM recipient_schedule WHERE recipient_id=? AND claim_until_ms>?",
                  (actor, now)).fetchone():
        return True
    try:
        thread = store._hosted_thread(db, actor)
    except RoutePinError:
        return True
    if not thread:
        return False
    pending = hosted_prompts._state(db, actor, thread).get("pending")
    return bool(pending and (pending.get("wake_source") == source(watch)
                             or result(watch) in pending.get("wake_checks", ())))


def _authorized(store, db, watch):
    workspace, actor = watch["workspace"], watch["actor"]
    return (store._closed(db, workspace) is None
            and db.execute("SELECT 1 FROM workspaces w JOIN pipelines p ON p.workspace_id=w.id "
                           "WHERE w.id=? AND w.coordinator_id=? AND p.enabled AND p.ships_in_releases",
                           (workspace, actor)).fetchone() is not None
            and actor in role_holders(db, workspace, "build"))


def schedule(store, db, routed):
    active = queue_wake._record(db, ACTIVE) or {}
    pending = [watch for watch in active.values() if watch["actor"] in routed
               and "conclusion" not in watch and _authorized(store, db, watch)]
    if not pending:
        return {}
    return {"checks_watch": min(pending, key=lambda w: (w["due_ms"], w["deadline_ms"])),
            "checks_deadline": min(pending, key=lambda w: w["deadline_ms"])}


def observed(store, db, watch, conclusion, now):
    active = queue_wake._record(db, ACTIVE) or {}
    key = str(watch["run_id"])
    # A delayed read must never overwrite a terminal result or extend the budget.
    if (active.get(key) != watch or "conclusion" in watch or now < watch["due_ms"]
            or not _authorized(store, db, watch)):
        return False
    if now >= watch["deadline_ms"]:
        conclusion = "timed_out"
    if conclusion in CONCLUSIONS:
        active[key].update(conclusion=conclusion, due_ms=now)
        # GitHub reruns keep their run ID. A repeated outcome is already
        # covered by the earlier hand, even when another result intervened.
        prior = queue_wake._record(db, HANDED + key)
        if prior and conclusion in prior["delivered"]:
            queue_wake._save(db, HANDED + key, dict(active.pop(key), delivered=prior["delivered"]))
    else:
        active[key]["due_ms"] = min(now + POLL_MS, watch["deadline_ms"])
    queue_wake._save(db, ACTIVE, active)
    return True


def source(watch):
    return f"{SOURCE}{watch['run_id']}:{watch['conclusion']}"


def delivered(db, actor, identity):
    saved = queue_wake._record(db, HANDED + identity.split(":")[1])
    return bool(saved and saved["actor"] == actor and identity.split(":")[2] in saved["delivered"])


RESULT_FIELDS = ("run_id", "run_attempt", "head", "conclusion")


def result(watch):
    return {key: watch[key] for key in RESULT_FIELDS}


def results(notice):
    """The exact results announced by a claim, independent of subsequent polls."""
    first = [result(notice)] if notice["kind"] == "checks" and "run_attempt" in notice else []
    return first + notice.get("additional_checks", [])


def overlaps(previous, batch):
    prior = results(previous["notice"])
    if prior:
        return any(check in prior for check in batch)
    # Older single-result claims only identify the run and conclusion.
    return any(source(check) == previous["source"] for check in batch)


def still_ready(captured, notice):
    available = results(notice)
    return all(check in available for check in captured)


def record_delivery(db, actor, identity, attempt, checks=()):
    active = queue_wake._record(db, ACTIVE) or {}
    if not checks and identity.startswith(SOURCE):
        # A reservation made before batching only named one run and conclusion.
        watch = active.get(identity.split(":")[1])
        if watch and "conclusion" in watch and source(watch) == identity:
            checks = [result(watch)]
    before = len(active)
    for check in checks:
        key = str(check["run_id"])
        watch = active.get(key)
        if not watch or watch["actor"] != actor or "conclusion" not in watch or result(watch) != check:
            continue
        hands = (queue_wake._record(db, HANDED + key) or {}).get("delivered", {})
        hands[watch["conclusion"]] = attempt
        queue_wake._save(db, HANDED + key, dict(active.pop(key), delivered=hands))
    if len(active) != before:
        queue_wake._save(db, ACTIVE, active)


def ready(store, db, actors):
    active = queue_wake._record(db, ACTIVE) or {}
    groups, authorized = {}, {}
    for watch in active.values():
        actor = watch["actor"]
        if "conclusion" not in watch or actor not in actors:
            continue
        owner = actor, watch["workspace"]
        if owner not in authorized:
            authorized[owner] = _authorized(store, db, watch)
        if authorized[owner]:
            groups.setdefault(actor, []).append(watch)
    for actor, watches in groups.items():
        try:
            thread = store._hosted_thread(db, actor)
        except RoutePinError:
            continue
        schedule, _ = queue_wake._availability(store, db, actor, allow_pending=True, thread=thread)
        if schedule is None:
            continue
        first, *rest = sorted(watches, key=lambda watch: watch["due_ms"])
        notice = dict(kind="checks", item=None, topic=None, release=None,
                      with_deliveries=bool(schedule["pending_count"]), **result(first))
        if rest:
            notice["additional_checks"] = [result(watch) for watch in rest]
        yield dict(actor=actor, due=max(first["due_ms"], schedule["claim_until_ms"] or 0),
                   record_due=0, source=source(first), piece=None, notice=notice)
