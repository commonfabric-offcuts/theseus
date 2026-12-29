from __future__ import annotations

"""Resume an interrupted hosted turn or give an idle builder its recorded work."""

import json

from . import checks_watch, delivery, queue_wake
from .agent_roles import role_holders
from .releases import release_workspace_id
from .contract import Refusal
from .piece_clock import PREFIX as CLOCK_PREFIX
from .piece_freeze import HANDOFF, HANDOFF_OFFER, RETURN_OFFER
from .route_pins import RoutePinError


QUIET_MS = 4 * 60 * 1000
RELEASE_RECORD_WAIT_MS = 30 * 1000
SHUTDOWN = "runner_shutdown"
TURN = "builder_wake_turn.v1:"
CLAIM = "builder_wake_claim.v1:"
DELIVERED = "builder_wake_delivered.v1:"
IDLE_HAND = "builder_wake_idle_hand.v1:"
SUPERSEDED = "builder_wake_superseded.v1:"
SHIP = "builder_wake_ship.v1:"
SHIP_HANDED = "builder_wake_ship_handed.v1:"
HANDOFF_HANDED = "builder_wake_handoff_handed.v1:"
RETURN_HANDED = "builder_wake_return_handed.v1:"
NEXT_HANDED = "builder_wake_next_handed.v1:"
LEGACY_OFFER = "builder_wake_legacy_offer.v1:"
NEXT_SOURCE = "next:"


def record_turn_end(db, rows, now, status, error_code, observed, runner_token):
    # A steer is part of the same turn. Its start attempt gives all rows one
    # identity even when the turn consumed several more deliveries.
    people = {row["recipient_id"] for row in rows}
    for actor in people:
        hands = [row for row in rows if row["recipient_id"] == actor]
        first = next((row for row in hands if row["mode"] == "start"), hands[0])
        runner = db.execute("SELECT runner_token FROM wake_attempts WHERE id=?", (first["attempt_id"],)).fetchone()[0]
        cutoff = status in ("lost", "interrupted") and (
            error_code == SHUTDOWN or runner != runner_token and not observed)
        kind = "restart" if cutoff else "idle" if status == "completed" else None
        stopped_runner = runner_token if error_code == SHUTDOWN else runner
        queue_wake._save(db, TURN + actor, {"source": first["attempt_id"], "thread": first["thread_id"],
                                          "at_ms": now, "kind": kind, "runner": stopped_runner})


def _before_upgrade(db, actor, thread):
    ended = queue_wake._record(db, queue_wake.TURN_ACTOR_PREFIX + actor)
    if ended is None:
        return None
    # Older runners kept the actor's end time. Confirm a completed turn
    # through its pinned thread's history before letting that record wake it.
    row = db.execute(
        "SELECT attempt_id,thread_id,finished_ms FROM hosted_turns INDEXED BY hosted_turns_turn "
        "WHERE thread_id=? AND recipient_id=? AND finished_ms=? AND final_status='completed' "
        "ORDER BY mode ASC,handed_ms,attempt_id LIMIT 1", (thread, actor, ended)).fetchone()
    return ({"source": row["attempt_id"], "thread": row["thread_id"], "at_ms": row["finished_ms"],
             "kind": "idle", "runner": None} if row else None)


def _work(store, db, routed, release_workspace, fallback_builder):
    # The partial index keeps this on open stage entries. Prefer a current
    # clock binding to the Build entrant. Like take-next, choose the most
    # recent active Build entry. A clock edit does not reopen a Build entry.
    actors = set(routed)
    work = {}
    rows = db.execute(
        "SELECT p.id,p.workspace_id,p.topic_id,e.seq,e.stage_id,e.entered_by,e.entered_ms,t.state,t.state_by,"
        "t.state_ms,t.state_message_id,"
        "CASE WHEN json_valid(c.value) THEN json_extract(c.value,'$.lane') END AS lane,"
        "CASE WHEN json_valid(c.value) THEN json_extract(c.value,'$.lanes[#-1].recorded_ms') END AS bound_ms,"
        "(SELECT m.number FROM pipeline_piece_members m WHERE m.piece_id=p.id AND m.left_ms IS NULL ORDER BY m.rowid LIMIT 1) AS number "
        "FROM pipeline_stage_entries e INDEXED BY open_entries JOIN pipeline_pieces p ON p.id=e.piece_id "
        "JOIN pipelines pp ON pp.workspace_id=p.workspace_id AND pp.enabled=1 "
        "JOIN topics t ON t.id=p.topic_id LEFT JOIN metadata c ON c.key=?||p.id "
        "LEFT JOIN metadata h ON h.key=?||p.id "
        "WHERE e.left_ms IS NULL AND p.kind='piece' AND t.archived=0 AND t.state<>'done' "
        "AND (e.stage_id<>'build' OR json_extract(h.value,'$.reason') IS 'blocked' "
        "OR json_extract(h.value,'$.entry') IS NOT e.seq "
        "OR json_extract(h.value,'$.lane') IS NOT lane) "
        "ORDER BY (e.stage_id='build') DESC,CASE WHEN e.stage_id='build' THEN e.seq END DESC,"
        "coalesce(bound_ms,e.entered_ms) DESC,e.seq DESC",
        (CLOCK_PREFIX, HANDOFF))
    for row in rows:
        actor = row["lane"]
        if (actor is None and row["workspace_id"] == release_workspace
                and row["stage_id"] == "build" and row["entered_by"] == fallback_builder):
            actor = fallback_builder
        if actor in actors and row["number"] is not None:
            if row["stage_id"] == "build" and store._piece_is_blocked(db, row["workspace_id"], row["id"], actor):
                continue
            work.setdefault(actor, row)
    return work


def _held(store, db, actor, work):
    # A manual hold only expires for this reminder when it predates this Build.
    build_started = work["entered_ms"]
    state_ms = work["state_ms"]
    if (work["state"] == "waiting" and work["state_by"] == actor and
            work["state_message_id"] is None and
            (state_ms is None or state_ms >= build_started)):
        return True
    workspace = work["workspace_id"]
    reviewers = {person for role in ("audit", "preview") for person in role_holders(db, workspace, role)}
    if work["stage_id"] == "review":
        return True
    waits = db.execute(
        "SELECT t.id,t.kind,t.workspace_id,t.state_by,t.archived,q.actor_id,q.said,q.state_ms,q.ask_message_id "
        "FROM topic_waiting q INDEXED BY reader_waiting JOIN topics t ON t.id=q.topic_id "
        "WHERE q.actor_id IN (SELECT value FROM json_each(?)) AND q.archived=0 AND t.workspace_id=?",
        (json.dumps(sorted(reviewers)), workspace))
    for wait in waits:
        same_topic = wait["id"] == work["topic_id"]
        wait_ms = wait["state_ms"]
        stale = same_topic and wait_ms is not None and wait_ms < build_started
        if wait["said"] and not stale and (wait["state_by"] == actor or same_topic):
            return True
        if wait["ask_message_id"] and next(store._iter_waiting_asks(db, wait, wait["actor_id"], author=actor), None):
            return True
    return False


def _startup_release(db, state):
    routes = queue_wake._record(db, queue_wake.ROUTES_KEY)
    revision = routes.get("live_revision")
    if revision is None:
        row = db.execute("SELECT number FROM releases ORDER BY number DESC LIMIT 1").fetchone()
        return (row[0] if row else None), 0
    if revision:
        row = db.execute("SELECT number FROM releases WHERE commit_sha=?", (revision,)).fetchone()
        if row is not None:
            return row[0], 0
    # The existing deploy tool launches the runner before recording its verified
    # release. Give that write time to arrive. If verification never records it,
    # resume the work without announcing a release number for an older commit.
    return None, state["runner_started_ms"] + RELEASE_RECORD_WAIT_MS


def _unrouted_restarts(db, state, routes):
    # Each actor has just its latest turn marker. Include seats missing from
    # the new route map so their interruptions have an observable decision.
    rows = db.execute("SELECT substr(key,?),value FROM metadata WHERE key GLOB ?",
                      (len(TURN) + 1, TURN + "*"))
    for actor, value in rows:
        if actor in routes:
            continue
        ended = json.loads(value)
        if ended["kind"] == "restart" and ended["runner"] != state["runner_token"]:
            reason = "already_woken" if was_delivered(db, actor, ended["source"]) else "no_hosted_route"
            yield dict(lane=actor, source=ended["source"], reason=reason)


def record_ship(db, workspace, release, pieces):
    """Retain the ship and its explicitly bound lanes in the release write."""
    number = str(release["release"])
    lanes = set()
    for piece in pieces:
        clock = queue_wake._record(db, CLOCK_PREFIX + piece)
        if clock and clock["lane"] is not None:
            lanes.add(clock["lane"])
    for lane in sorted(lanes):
        pending = queue_wake._record(db, SHIP + lane) or {}
        ship = pending.setdefault(number, {"at_ms": release["recorded_ms"], "workspaces": []})
        if workspace not in ship["workspaces"]:
            ship["workspaces"].append(workspace)
        queue_wake._save(db, SHIP + lane, pending)


def lane_taken(db, workspace, lane):
    _clear_handoff_offer(db, lane, workspace)
    legacy = _legacy_offer(db, lane)
    if legacy and legacy["workspace"] == workspace:
        queue_wake._save(db, LEGACY_OFFER + lane, dict(legacy, open=False))
    handed = queue_wake._record(db, NEXT_HANDED + lane) or {}
    if handed.pop(workspace, None) is not None:
        queue_wake._save(db, NEXT_HANDED + lane, handed)
    pending = queue_wake._record(db, SHIP + lane)
    if not pending:
        return
    remaining = {number: dict(ship, workspaces=[scope for scope in ship["workspaces"] if scope != workspace])
                 for number, ship in pending.items()}
    queue_wake._save(db, SHIP + lane, {number: ship for number, ship in remaining.items() if ship["workspaces"]})


def _ship_source(number):
    return f"ship-{number}"


def _ship_number(source):
    if isinstance(source, str) and source.startswith("ship-") and source[5:].isascii() and source[5:].isdecimal():
        return int(source[5:])
    return None


def _clear_handoff_offer(db, actor, workspace):
    key = HANDOFF_OFFER + actor
    pending = queue_wake._record(db, key)
    if pending and pending.pop(workspace, None) is not None:
        queue_wake._save(db, key, pending)


def _next_identity(source):
    if isinstance(source, str) and source.startswith(NEXT_SOURCE):
        scope, _, number = source[len(NEXT_SOURCE):].rpartition(":")
        workspace, _, event = scope.rpartition(":")
        if workspace and event and number.isascii() and number.isdecimal():
            return workspace, event, int(number)
    return None


def _legacy_offer(db, actor):
    saved = queue_wake._record(db, LEGACY_OFFER + actor)
    if saved:
        return saved if saved["open"] else None
    claim = queue_wake._record(db, CLAIM + actor)
    if not claim or claim["notice"]["kind"] not in ("handoff", "ship"):
        return None
    source = claim["source"]
    if _next_identity(source) is not None or not was_delivered(db, actor, source):
        return None
    # Older runners removed the offer on delivery. The retained claim still
    # identifies the outcome and the verified event that made this lane free.
    return dict(workspace=claim["notice"]["workspace"], event=source,
                at_ms=claim["at_ms"], release=claim["notice"]["release"], open=True)


def _handoff_event(handoff):
    return handoff.get("event") or f"handoff-{handoff['entry']}"


def _lane_offer(db, actor, schedule, previous, workspace, item, event, at_ms, handed, release=None, *, reason=None):
    number = item["number"]
    if number == handed.get("number") and event in handed.get("events", ()):
        return None
    source = f"{NEXT_SOURCE}{workspace}:{event}:{number}"
    due = max(at_ms, schedule["claim_until_ms"] or 0)
    if previous and previous["source"] == source:
        finished = db.execute("SELECT finished_ms FROM wake_results WHERE attempt_id=?",
                              (previous["attempt"],)).fetchone()
        if finished is not None:
            due = max(due, finished["finished_ms"] + delivery.REWAKE_MS)
    notice = dict(kind="ship" if release is not None else "handoff", item=None, topic=None,
                  workspace=workspace, release=release, next_item={"number": number, "title": item["title"]},
                  with_deliveries=bool(schedule["pending_count"]))
    if release is None and reason == "blocked":
        notice["reason"] = "blocked"
    return dict(actor=actor, due=due, record_due=0, source=source, piece=None, notice=notice)


def _return_held(store, db, actor, work, unblocked_ms):
    # Do not let reviewer waits on other pieces (e.g. a second piece sent to Audit)
    # or a manual waiting state recorded before the blocker cleared hold the return.
    state_ms = work["state_ms"]
    if (work["state"] == "waiting" and work["state_by"] == actor
            and work["state_message_id"] is None
            and state_ms is not None and state_ms >= unblocked_ms):
        return True
    workspace = work["workspace_id"]
    reviewers = {person for role in ("audit", "preview") for person in role_holders(db, workspace, role)}
    if not reviewers:
        return False
    waits = db.execute(
        "SELECT t.id,t.kind,t.workspace_id,t.state_by,t.archived,q.actor_id,q.said,q.state_ms,q.ask_message_id "
        "FROM topic_waiting q INDEXED BY reader_waiting JOIN topics t ON t.id=q.topic_id "
        "WHERE q.actor_id IN (SELECT value FROM json_each(?)) AND q.archived=0 AND t.id=?",
        (json.dumps(sorted(reviewers)), work["topic_id"]))
    for wait in waits:
        wait_ms = wait["state_ms"]
        if wait["said"] and wait_ms is not None and wait_ms >= unblocked_ms:
            return True
        if wait["ask_message_id"] and next(store._iter_waiting_asks(db, wait, wait["actor_id"], author=actor), None):
            return True
    return False


def _return_offer(store, db, actor, work):
    if work is None or work["stage_id"] != "build":
        return None
    returns = queue_wake._record(db, RETURN_OFFER + actor) or {}
    ret = returns.get(work["id"])
    if not ret or ret.get("entry") != work["seq"]:
        return None
    source = f"return-{work['id']}-{work['seq']}-{ret['seq']}"
    if was_delivered(db, actor, source):
        return None
    try:
        thread = store._hosted_thread(db, actor)
    except RoutePinError:
        return None
    schedule, _ = queue_wake._availability(store, db, actor, allow_pending=True, thread=thread)
    if schedule is None:
        return None
    try:
        store._topic(db, actor, work["topic_id"])
    except Refusal:
        return None
    if store._closed(db, work["workspace_id"]) is not None or _return_held(store, db, actor, work, ret["at_ms"]):
        return None
    previous = queue_wake._record(db, CLAIM + actor)
    due = max(ret["at_ms"], schedule["claim_until_ms"] or 0)
    if previous and previous["source"] == source:
        finished = db.execute("SELECT finished_ms FROM wake_results WHERE attempt_id=?",
                              (previous["attempt"],)).fetchone()
        if finished is not None:
            due = max(due, finished["finished_ms"] + delivery.REWAKE_MS)
    return dict(actor=actor, due=due, record_due=0, source=source, piece=work["id"],
                notice=dict(kind="idle", reason="unblocked", item=work["number"], topic=work["topic_id"],
                            release=None, with_deliveries=bool(schedule["pending_count"])))


def _next_offer(store, db, actor):
    pending = queue_wake._record(db, SHIP + actor) or {}
    handoffs = queue_wake._record(db, HANDOFF_OFFER + actor) or {}
    legacy = _legacy_offer(db, actor)
    if not pending and not handoffs and not legacy:
        return None
    try:
        thread = store._hosted_thread(db, actor)
    except RoutePinError:
        return None
    schedule, _ = queue_wake._availability(store, db, actor, allow_pending=True, thread=thread)
    if schedule is None:
        return None
    workspaces = {workspace for ship in pending.values() for workspace in ship["workspaces"]} | handoffs.keys()
    if legacy:
        workspaces.add(legacy["workspace"])
    ready = {}
    handed = queue_wake._record(db, NEXT_HANDED + actor) or {}
    for workspace in sorted(workspaces):
        try:
            scope = store._workspace(db, actor, workspace)
            stage = store._stage(db, workspace, "build")
        except Refusal:
            continue
        if stage["scope"] != "piece":
            continue
        if not (store._steers(scope, actor) or store._can_take_own_lane(db, actor, workspace)):
            continue
        pipeline = store._pipeline_row(db, workspace)
        if not pipeline or not pipeline["enabled"] or store._closed(db, workspace) is not None:
            continue
        if store._build_lane_piece(db, workspace, actor) is not None:
            continue
        recorded = queue_wake._shipped(store, db) if pipeline["ships_in_releases"] else {}
        releases = store._item_completions(db, pipeline, recorded)
        item, _, _ = store._next_startable(db, pipeline, releases)
        if item is not None:
            ready[workspace] = item
    previous = queue_wake._record(db, CLAIM + actor)
    for workspace in sorted(ready.keys() & handoffs.keys()):
        # The recorded handoff belongs to the lane. Its source piece can
        # finish while the lane stays free, so only taking work clears it.
        handoff = handoffs[workspace]
        event = _handoff_event(handoff)
        offer = _lane_offer(db, actor, schedule, previous, workspace, ready[workspace],
                            event, handoff["at_ms"], handed.get(workspace, {}),
                            reason=handoff.get("reason"))
        if offer is not None:
            return offer
    for number, ship in sorted(pending.items(), key=lambda entry: (entry[1]["at_ms"], int(entry[0]))):
        eligible = sorted(ready.keys() & set(ship["workspaces"]))
        for workspace in eligible:
            offer = _lane_offer(db, actor, schedule, previous, workspace, ready[workspace],
                                _ship_source(number), ship["at_ms"], handed.get(workspace, {}), int(number))
            if offer is not None:
                return offer
    if legacy and legacy["workspace"] in ready:
        workspace = legacy["workspace"]
        offer = _lane_offer(db, actor, schedule, previous, workspace, ready[workspace],
                            legacy["event"], legacy["at_ms"], handed.get(workspace, {}), legacy["release"])
        if offer is not None:
            offer["legacy_offer"] = legacy
            return offer
    return None


def offers(store, db, state, routed, now, *, restart_skips=None):
    published = queue_wake._active_hosted_routes(store, db, now)
    actors = set(routed) & published
    if not actors and not (published and restart_skips is not None):
        return []
    startup = None
    if restart_skips is not None:
        for skipped in _unrouted_restarts(db, state, actors):
            if startup is None:
                startup = _startup_release(db, state)
            restart_skips.append(dict(skipped, release=startup[0]))
    workspace = release_workspace_id(db)
    fallback_builder = queue_wake.build_target(store, db, now, workspace)[0] if workspace else None
    pieces = _work(store, db, actors, workspace, fallback_builder)
    result = []
    for actor in sorted(actors):
        work = pieces.get(actor)
        ended = queue_wake._record(db, TURN + actor)
        if not ended and work is None:
            continue
        try:
            thread = store._hosted_thread(db, actor)
        except RoutePinError:
            thread = None
        if ended is None and work is not None:
            ended = _before_upgrade(db, actor, thread)
        if not ended or not ended["kind"]:
            continue
        kind = ended["kind"]
        restart = kind == "restart"
        if restart and ended["runner"] == state["runner_token"]:
            continue
        previous = queue_wake._record(db, CLAIM + actor)
        if not restart:
            if work is None or work["stage_id"] != "build":
                continue
            # Confirmed native starts keep their own attempt, even if a
            # replacement claim reconciled the hand after its lease expired.
            # The latest claim also covers a direct hand from an older runner.
            if (queue_wake._record(db, IDLE_HAND + actor) == ended["source"]
                    or previous and previous["attempt"] == ended["source"] and previous["notice"]["kind"] == "idle"):
                continue
        if restart and startup is None:
            startup = _startup_release(db, state)
        release, record_due = startup if restart else (None, 0)

        if was_delivered(db, actor, ended["source"]):
            schedule, reason = None, "already_woken"
        elif thread is None:
            schedule, reason = None, "no_hosted_pin"
        elif thread != ended["thread"]:
            schedule, reason = None, "thread_changed"
        else:
            schedule, reason = queue_wake._availability(store, db, actor, allow_pending=True, thread=thread)
        if schedule is None:
            if restart and restart_skips is not None:
                restart_skips.append(dict(lane=actor, source=ended["source"], release=release, reason=reason))
            continue

        if work is not None:
            try:
                store._topic(db, actor, work["topic_id"])
            except Refusal:
                work = None
            if work is not None and store._closed(db, work["workspace_id"]) is not None:
                work = None
        # Piece workflow gates the idle reminder. It never gates recovering a
        # seated turn, even while a release is closing the bound piece.
        if not restart and (work is None or _held(store, db, actor, work)):
            continue
        due = ended["at_ms"]
        if restart:
            due = max(due, record_due)
        else:
            assignment_ms = work["bound_ms"] if work["bound_ms"] is not None else work["entered_ms"]
            due = max(due, assignment_ms) + QUIET_MS
        # A refused or expired dispatch did not necessarily start a turn.
        # Its exact native start is reconciled before another is sent.
        if previous and previous["source"] == ended["source"] and not previous.get("checks_superseded"):
            finished = db.execute("SELECT finished_ms FROM wake_results WHERE attempt_id=?",
                                  (previous["attempt"],)).fetchone()
            if finished is not None:
                due = max(due, finished["finished_ms"] + delivery.REWAKE_MS)
        due = max(due, schedule["claim_until_ms"] or 0)
        if restart and restart_skips is not None and record_due > now:
            restart_skips.append(dict(lane=actor, source=ended["source"], release=release, reason="awaiting_release"))
        result.append(dict(actor=actor, due=due, record_due=record_due,
                           source=ended["source"], piece=work["id"] if work else None,
                           notice=dict(kind=kind, item=work["number"] if work else None,
                                       topic=work["topic_id"] if work else None,
                                       release=release,
                                       with_deliveries=bool(schedule["pending_count"]))))
    selected = {offer["actor"]: offer for offer in result}
    for actor in sorted(actors):
        existing = selected.get(actor)
        if existing is not None and existing["notice"]["kind"] == "restart":
            continue
        returned = _return_offer(store, db, actor, pieces.get(actor))
        if returned is not None:
            selected[actor] = returned
            continue
        next_offer = _next_offer(store, db, actor)
        if next_offer is not None:
            selected[actor] = next_offer
    for check in checks_watch.ready(store, db, actors):
        actor = check["actor"]
        existing = selected.get(actor)
        batch = checks_watch.results(check["notice"])
        previous = queue_wake._record(db, CLAIM + actor)
        # Taking over an older watch can change the first result. A retry
        # must still wait for any failed result carried in this notice.
        if previous and not previous.get("checks_superseded") and checks_watch.overlaps(
                batch, checks_watch.results(previous["notice"]), previous["source"]):
            finished = db.execute("SELECT finished_ms FROM wake_results WHERE attempt_id=?",
                                  (previous["attempt"],)).fetchone()
            if finished:
                check["due"] = max(check["due"], finished["finished_ms"] + delivery.REWAKE_MS)
        if existing and existing["notice"]["kind"] == "restart":
            # Keep the interrupted turn's identity, release gate and retry delay.
            existing["notice"]["additional_checks"] = batch
            existing["due"] = max(existing["due"], check["due"])
        else:
            selected[actor] = check
    return sorted(selected.values(), key=lambda offer: (offer["due"], offer["actor"]))


def routes_ready_for_release(routed, offers, now):
    # Preserve the interrupted turn until its continuation can be handed.
    # Ordinary deliveries to other seats still enter through the same query.
    waiting = {offer["actor"] for offer in offers if offer["record_due"] > now}
    return json.dumps([actor for actor in json.loads(routed) if actor not in waiting]) if waiting else routed


def record_claim(db, offer, attempt, token, now):
    if "legacy_offer" in offer:
        queue_wake._save(db, LEGACY_OFFER + offer["actor"], offer["legacy_offer"])
    queue_wake._save(db, CLAIM + offer["actor"], dict(offer, attempt=attempt, token=token, at_ms=now))


def selected_claim(db, actor, token):
    claim = queue_wake._record(db, CLAIM + actor)
    return claim if claim and claim["token"] == token else None


def supersede_recovered_checks(db, claim, pending):
    """The replacement cannot send a batch containing an already recovered result."""
    batch = checks_watch.results(claim["notice"])
    if not batch:
        return False
    source = pending["wake_source"]
    prior = pending.get("wake_checks", ())
    if claim["source"] != source and not checks_watch.overlaps(batch, prior, source):
        return False
    # An unsent replacement imposes no retry delay, even if its lease
    # expires before the host settles it. Keep its source for validation.
    queue_wake._save(db, CLAIM + claim["actor"], dict(claim, checks_superseded=True))
    return True


def start_status(store, db, actor, token, now):
    claim = selected_claim(db, actor, token)
    if not claim:
        ended = queue_wake._record(db, TURN + actor)
        if not ended or ended["kind"] != "restart":
            return "current"
        # An inbox claim may have been taken before attachment reconciled
        # the old runner's open turn. Give that newly known continuation
        # the fresh start, with the original inbox work carried along.
        return "restart_pending" if offers(store, db, store._runner_state(db), (actor,), now) else "current"
    if claim.get("checks_superseded"):
        return "stale"
    state = store._runner_state(db)
    current = offers(store, db, state, (actor,), now)
    # A verified release can arrive while native start is being prepared.
    # Its number is notice copy, so it cannot invalidate this continuation.
    # New inbox traffic has its own due delivery. A free-lane offer stays
    # current only while it names the same eligible item in the same outcome.
    work_fields = (("kind", "workspace", "next_item", "reason") if claim["notice"]["kind"] in ("ship", "handoff")
                   else ("kind", "item", "topic", "with_deliveries", "reason"))
    # More results can arrive while preparing the turn. Never send a result
    # that has since settled or whose coordinator lost authority.
    captured = checks_watch.results(claim["notice"])
    matches = any(offer["source"] == claim["source"] and offer["piece"] == claim["piece"] and
                  checks_watch.still_ready(captured, offer["notice"]) and
                  all(offer["notice"].get(key) == claim["notice"].get(key) for key in work_fields) for offer in current)
    return "current" if matches else "stale"


def was_delivered(db, actor, source):
    if isinstance(source, str) and source.startswith(checks_watch.SOURCE):
        return checks_watch.delivered(db, actor, source)
    next_item = _next_identity(source)
    if next_item is not None:
        workspace, event, number = next_item
        handed = (queue_wake._record(db, NEXT_HANDED + actor) or {}).get(workspace, {})
        return handed.get("number") == number and event in handed.get("events", ())
    number = _ship_number(source)
    if number is not None:
        return queue_wake._record(db, SHIP_HANDED + actor) == number
    if isinstance(source, str) and source.startswith("handoff-"):
        return queue_wake._record(db, HANDOFF_HANDED + actor) == source
    if isinstance(source, str) and source.startswith("return-"):
        return queue_wake._record(db, RETURN_HANDED + actor) == source
    return queue_wake._record(db, DELIVERED + actor) == source


def record_superseded(db, actor, token):
    key = SUPERSEDED + actor
    if queue_wake._record(db, key) == token:
        return False
    queue_wake._save(db, key, token)
    return True


def consume_superseded(db, actor, token):
    return bool(db.execute("DELETE FROM metadata WHERE key=? AND value=?",
                           (SUPERSEDED + actor, json.dumps(token))).rowcount)


def record_delivery(db, actor, source, attempt, kind=None, checks=()):
    if isinstance(source, str) and source.startswith(checks_watch.SOURCE):
        return checks_watch.record_delivery(db, actor, source, attempt, checks)
    if checks:
        checks_watch.record_delivery(db, actor, source, attempt, checks)
    next_item = _next_identity(source)
    if next_item is not None:
        workspace, event, number = next_item
        legacy = _legacy_offer(db, actor) or {}
        restored = (workspace, event) == (legacy.get("workspace"), legacy.get("event"))
        release = _ship_number(event)
        if release is None:
            handoff = (queue_wake._record(db, HANDOFF_OFFER + actor) or {}).get(workspace)
            if not restored and (not handoff or event != _handoff_event(handoff)):
                return
        else:
            ship = (queue_wake._record(db, SHIP + actor) or {}).get(str(release), {})
            if not restored and workspace not in ship.get("workspaces", ()):
                return
        key = NEXT_HANDED + actor
        handed = queue_wake._record(db, key) or {}
        prior = handed.get(workspace, {})
        events = sorted(set(prior.get("events", ())) | {event})
        current = db.execute("SELECT id FROM wake_attempts WHERE id IN (?,?) ORDER BY rowid DESC LIMIT 1",
                             (attempt, prior.get("attempt"))).fetchone()
        if current and current["id"] == prior.get("attempt") and prior["attempt"] != attempt:
            handed[workspace] = dict(prior, events=events)
        else:
            handed[workspace] = dict(number=number, attempt=attempt, events=events)
        queue_wake._save(db, key, handed)
        return
    if isinstance(source, str) and source.startswith("handoff-"):
        queue_wake._save(db, HANDOFF_HANDED + actor, source)
        return
    if isinstance(source, str) and source.startswith("return-"):
        queue_wake._save(db, RETURN_HANDED + actor, source)
        queue_wake._save(db, IDLE_HAND + actor, attempt)
        returns = queue_wake._record(db, RETURN_OFFER + actor) or {}
        changed = False
        for pid, ret in list(returns.items()):
            if f"return-{pid}-{ret.get('entry')}-{ret.get('seq')}" == source:
                returns.pop(pid, None)
                changed = True
        if changed:
            if returns:
                queue_wake._save(db, RETURN_OFFER + actor, returns)
            else:
                db.execute("DELETE FROM metadata WHERE key=?", (RETURN_OFFER + actor,))
        return
    number = _ship_number(source)
    if number is not None:
        # A native reservation from an older runner names only the release.
        # Keep its exact hand for reconciliation and leave the lane offer open.
        queue_wake._save(db, SHIP_HANDED + actor, number)
        return
    previous = queue_wake._record(db, CLAIM + actor)
    if previous and previous["source"] == source:
        queue_wake._save(db, DELIVERED + actor, source)
        if kind is None:
            kind = previous["notice"]["kind"]
    if kind is None:
        # A native reservation from an older runner only saved the source.
        ended = queue_wake._record(db, TURN + actor)
        if ended and ended["source"] == source:
            kind = ended["kind"]
    if kind == "idle":
        queue_wake._save(db, IDLE_HAND + actor, attempt)


def record_hand(db, actor, token):
    claim = selected_claim(db, actor, token)
    if claim:
        record_delivery(db, actor, claim["source"], claim["attempt"], claim["notice"]["kind"],
                        checks_watch.results(claim["notice"]))
