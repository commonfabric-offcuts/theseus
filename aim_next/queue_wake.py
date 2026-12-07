from __future__ import annotations

"""Wake the Build holder when the Dev pipeline has a next item."""

import json

from .agent_roles import resolve_role, role_holders
from .route_pins import RoutePinError


WORKSPACE = "first-steps"
LEGACY_BUILD_ACTOR = "build-master"
QUIET_MS = 5 * 60 * 1000
CLAIM_KEY = "build_queue_wake.v1"
ROUTES_KEY = "build_queue_hosted_routes.v1"
PLACEMENT_PREFIX = "build_queue_wake_placement.v1:"
TURN_KEY = "build_queue_wake_last_turn.v1"
TURN_ACTOR_PREFIX = "build_queue_wake_last_turn_actor.v1:"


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


def _has_hosted_route(store, db, actor):
    try:
        return store._hosted_thread(db, actor) is not None
    except RoutePinError:
        return False


def _active_hosted_routes(store, db, now):
    state = store._runner_state(db)
    if state["state"] != "running" or state["lease_until_ms"] <= now:
        return set()
    snapshot = _record(db, ROUTES_KEY)
    if snapshot is None or snapshot["runner_token"] != state["runner_token"]:
        return set()
    return set(snapshot["actors"])


def record_hosted_routes(db, runner_token, actors, live_revision=None):
    snapshot = dict(runner_token=runner_token, actors=actors)
    if live_revision is not None:
        snapshot["live_revision"] = live_revision
    if _record(db, ROUTES_KEY) == snapshot:
        return False
    _save(db, ROUTES_KEY, snapshot)
    return True


def build_target(store, db, now):
    """Choose a Build recipient and report when the legacy target is in use."""
    row = db.execute("SELECT coordinator_id FROM workspaces WHERE id=?", (WORKSPACE,)).fetchone()
    if row is None:
        return None, None
    coordinator = row["coordinator_id"]
    routes = _active_hosted_routes(store, db, now)

    def eligible(actor):
        return actor in routes and _has_hosted_route(store, db, actor)

    holders = [actor for actor in role_holders(db, WORKSPACE, 'build') if eligible(actor)]
    if coordinator in holders:
        return coordinator, None
    if len(holders) == 1:
        return holders[0], None
    warning = ("Queue wakes have several Build agents and no Build coordinator." if holders
               else "Queue wakes have no eligible Build agent.")
    # Keep the old target's authority check during fallback.
    if coordinator == LEGACY_BUILD_ACTOR and eligible(coordinator):
        return LEGACY_BUILD_ACTOR, warning + " The queue still uses build-master."
    return None, warning + " The previous target is unavailable."


def _waiting_for_reply(store, db, owner, actor, legacy):
    reviewers = {owner, *(resolve_role(db, WORKSPACE, role)['actor_id'] for role in ('audit', 'preview'))}
    if legacy:
        reviewers.update(('auditor', 'designer'))
    reviewers.discard(None)
    waits = db.execute(
        "SELECT t.id,t.workspace_id,t.kind,t.creator_id,q.actor_id,q.said,q.ask_message_id "
        "FROM topic_waiting q INDEXED BY reader_waiting JOIN topics t ON t.id=q.topic_id "
        "WHERE q.actor_id IN (SELECT actor_id FROM workspace_members WHERE workspace_id=? "
        "UNION SELECT value FROM json_each(?)) "
        "AND q.archived=0 AND t.workspace_id=?",
        (WORKSPACE, json.dumps(sorted(reviewers)), WORKSPACE),
    )
    for wait in waits:
        if wait['said'] and wait['creator_id'] == actor and wait['actor_id'] in reviewers:
            return True
        # The waiting row points at one Ask. Check other open Asks from the
        # current Build holder as well, including after reviewer reassignment.
        if wait['ask_message_id'] and next(store._iter_waiting_asks(db, wait, wait['actor_id'], author=actor), None):
            return True
    return False


def _candidate(store, db, actor, legacy):
    pipeline = db.execute(
        "SELECT p.*,w.owner_id FROM pipelines p JOIN workspaces w ON w.id=p.workspace_id "
        "WHERE p.workspace_id=? AND p.enabled=1", (WORKSPACE,),
    ).fetchone()
    if pipeline is None or store._closed(db, WORKSPACE) is not None or _waiting_for_reply(store, db, pipeline["owner_id"], actor, legacy):
        return None
    releases = _shipped(store, db) if pipeline["ships_in_releases"] else {}
    item = next(store._unshipped_section_items(db, pipeline, "next", releases), None)
    if item is None:
        return None
    placement = store._placement(db, WORKSPACE, item["number"])
    if placement is None:
        return None
    return item["number"], placement["seq"], placement["ms"]


def _available(store, db, actor, *, allow_pending=False):
    thread = store._hosted_thread(db, actor)
    schedule, _ = _availability(store, db, actor, allow_pending=allow_pending, thread=thread)
    return schedule


def _availability(store, db, actor, *, allow_pending, thread):
    schedule = db.execute(
        "SELECT s.claim_token,s.claim_until_ms,coalesce(s.pending_count,0) AS pending_count, "
        "EXISTS (SELECT 1 FROM hosted_seats h WHERE h.agent_id=a.id AND h.end_state IS NOT NULL) AS ending "
        "FROM actors a LEFT JOIN recipient_schedule s ON s.recipient_id=a.id "
        "WHERE a.id=? AND a.kind='agent' AND a.enabled=1 AND coalesce(s.enabled,1)=1 "
        "AND (? OR coalesce(s.pending_count,0)=0)", (actor, allow_pending),
    ).fetchone()
    if schedule is None:
        return None, "schedule_unavailable"
    if schedule["ending"]:
        return None, "seat_ending"
    control = store._hosted_control_read(db, actor) or {"desired": "running"}
    if control.get("fault"):
        return None, control["fault"].lower()
    if control.get("ending"):
        return None, "seat_ending"
    if control["desired"] != "running":
        return None, "operator_stopped"
    if thread is None:
        return None, "no_hosted_pin"
    if db.execute(
        "SELECT 1 FROM hosted_turns INDEXED BY hosted_turns_open WHERE thread_id=? AND final_status IS NULL LIMIT 1",
        (thread,),
    ).fetchone():
        return None, "turn_active"
    return schedule, None


def offer(store, db, started_ms, routed, now):
    actor, warning = build_target(store, db, now)
    if actor is None or actor not in routed:
        return None
    schedule = _available(store, db, actor)
    if schedule is None:
        return None
    candidate = _candidate(store, db, actor, legacy=warning is not None)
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
    quiet_since = max(placed_ms, _record(db, TURN_ACTOR_PREFIX + actor) or 0, _record(db, TURN_KEY) or 0,
                      started_ms or 0, last_attempt_ms)
    due = max(quiet_since + QUIET_MS, schedule["claim_until_ms"] or 0)
    return due, number, placement, actor


def record_claim(db, actor, number, placement, attempt, token, now):
    _save(db, CLAIM_KEY, dict(actor_id=actor, number=number, placement=placement, token=token))
    _save(db, PLACEMENT_PREFIX + str(placement), dict(attempt=attempt, at_ms=now))


def still_current(store, db, actor, token, now):
    previous = _record(db, CLAIM_KEY)
    if previous is None or previous["token"] != token:
        return True
    selected, warning = build_target(store, db, now)
    if selected != actor or previous.get('actor_id', actor) != actor:
        return False
    schedule = _available(store, db, actor)
    if schedule is None or schedule["claim_token"] != token:
        return False
    candidate = _candidate(store, db, actor, legacy=warning is not None)
    return candidate is not None and candidate[:2] == (previous["number"], previous["placement"])


def record_turn_end(db, now, recipients):
    # A handoff or role change during the turn cannot erase the actor's quiet period.
    for actor in recipients:
        _save(db, TURN_ACTOR_PREFIX + actor, now)
