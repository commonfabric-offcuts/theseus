from __future__ import annotations

"""Resume an interrupted hosted turn or give an idle builder its recorded work."""

import json

from . import delivery, queue_wake
from .agent_roles import role_holders
from .contract import Refusal
from .piece_clock import PREFIX as CLOCK_PREFIX


QUIET_MS = 4 * 60 * 1000
SHUTDOWN = "runner_shutdown"
TURN = "builder_wake_turn.v1:"
CLAIM = "builder_wake_claim.v1:"
DELIVERED = "builder_wake_delivered.v1:"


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


def _work(db, routed, fallback_builder):
    # The partial index keeps this on open stage entries. Prefer a current
    # clock binding to the Build entrant, and the latest assignment if a
    # builder has more than one unfinished piece.
    actors = set(routed)
    work = {}
    rows = db.execute(
        "SELECT p.id,p.workspace_id,p.topic_id,e.stage_id,e.entered_by,e.entered_ms,t.state,t.state_by,"
        "t.state_message_id,"
        "CASE WHEN json_valid(c.value) THEN json_extract(c.value,'$.lane') END AS lane,"
        "CASE WHEN json_valid(c.value) THEN json_extract(c.value,'$.lanes[#-1].recorded_ms') END AS bound_ms,"
        "(SELECT m.number FROM pipeline_piece_members m WHERE m.piece_id=p.id AND m.left_ms IS NULL ORDER BY m.rowid LIMIT 1) AS number "
        "FROM pipeline_stage_entries e INDEXED BY open_entries JOIN pipeline_pieces p ON p.id=e.piece_id "
        "JOIN pipelines pp ON pp.workspace_id=p.workspace_id AND pp.enabled=1 "
        "JOIN topics t ON t.id=p.topic_id LEFT JOIN metadata c ON c.key=?||p.id "
        "WHERE e.left_ms IS NULL AND p.kind='piece' AND t.archived=0 AND t.state<>'done' "
        "ORDER BY coalesce(bound_ms,e.entered_ms) DESC,e.seq DESC", (CLOCK_PREFIX,))
    for row in rows:
        actor = row["lane"]
        if (actor is None and row["workspace_id"] == queue_wake.WORKSPACE
                and row["stage_id"] == "build" and row["entered_by"] == fallback_builder):
            actor = fallback_builder
        if actor in actors and row["number"] is not None:
            work.setdefault(actor, row)
    return work


def _held(store, db, actor, work):
    if (work["state"] == "waiting" and work["state_by"] == actor and
            work["state_message_id"] is None):
        return True
    workspace = work["workspace_id"]
    reviewers = {person for role in ("audit", "preview") for person in role_holders(db, workspace, role)}
    if workspace == queue_wake.WORKSPACE:
        reviewers.update(("auditor", "designer"))
    if work["stage_id"] == "review":
        return True
    waits = db.execute(
        "SELECT t.id,t.kind,t.workspace_id,t.state_by,t.archived,q.actor_id,q.said,q.ask_message_id "
        "FROM topic_waiting q INDEXED BY reader_waiting JOIN topics t ON t.id=q.topic_id "
        "WHERE q.actor_id IN (SELECT value FROM json_each(?)) AND q.archived=0 AND t.workspace_id=?",
        (json.dumps(sorted(reviewers)), workspace))
    for wait in waits:
        if wait["said"] and (wait["state_by"] == actor or wait["id"] == work["topic_id"]):
            return True
        if wait["ask_message_id"] and next(store._iter_waiting_asks(db, wait, wait["actor_id"], author=actor), None):
            return True
    return False


def offers(store, db, state, routed, now):
    actors = sorted(set(routed) & queue_wake._active_hosted_routes(store, db, now))
    if not actors:
        return []
    fallback_builder, _ = queue_wake.build_target(store, db, now)
    pieces = _work(db, actors, fallback_builder)
    release = None
    result = []
    for actor in actors:
        work = pieces.get(actor)
        ended = queue_wake._record(db, TURN + actor)
        if (not ended and work is None) or not queue_wake._has_hosted_route(store, db, actor):
            continue
        schedule = queue_wake._available(store, db, actor, allow_pending=True)
        if schedule is None:
            continue
        thread = store._hosted_thread(db, actor)
        if ended is None and work is not None:
            ended = _before_upgrade(db, actor, thread)
        if not ended or ended["thread"] != thread or not ended["kind"]:
            continue
        kind = ended["kind"]
        if (kind == "idle" and work is None or
                kind == "restart" and ended["runner"] == state["runner_token"]):
            continue
        if was_delivered(db, actor, ended["source"]):
            continue
        if work is not None:
            try:
                store._topic(db, actor, work["topic_id"])
            except Refusal:
                continue
            if store._closed(db, work["workspace_id"]) is not None or _held(store, db, actor, work):
                continue
        if kind == "restart" and release is None:
            row = db.execute("SELECT number FROM releases ORDER BY number DESC LIMIT 1").fetchone()
            release = row[0] if row else 0
        due = ended["at_ms"]
        if kind == "idle":
            assignment_ms = work["bound_ms"] if work["bound_ms"] is not None else work["entered_ms"]
            due = max(due, assignment_ms) + QUIET_MS
        # A refused or expired dispatch did not necessarily start a turn.
        # Its exact native start is reconciled before another is sent.
        previous = queue_wake._record(db, CLAIM + actor)
        if previous and previous["source"] == ended["source"]:
            finished = db.execute("SELECT finished_ms FROM wake_results WHERE attempt_id=?",
                                  (previous["attempt"],)).fetchone()
            if finished is not None:
                due = max(due, finished["finished_ms"] + delivery.REWAKE_MS)
        due = max(due, schedule["claim_until_ms"] or 0)
        result.append(dict(actor=actor, due=due, source=ended["source"], piece=work["id"] if work else None,
                           notice=dict(kind=kind, item=work["number"] if work else None,
                                       topic=work["topic_id"] if work else None,
                                       release=(release or None) if kind == "restart" else None,
                                       with_deliveries=bool(schedule["pending_count"]))))
    return sorted(result, key=lambda offer: (offer["due"], offer["actor"]))


def record_claim(db, offer, attempt, token, now):
    queue_wake._save(db, CLAIM + offer["actor"], dict(offer, attempt=attempt, token=token, at_ms=now))


def selected_claim(db, actor, token):
    claim = queue_wake._record(db, CLAIM + actor)
    return claim if claim and claim["token"] == token else None


def still_current(store, db, actor, token, now):
    claim = selected_claim(db, actor, token)
    if not claim:
        return True
    state = store._runner_state(db)
    current = offers(store, db, state, (actor,), now)
    return any(offer["source"] == claim["source"] and offer["piece"] == claim["piece"] and
               offer["notice"] == claim["notice"] for offer in current)


def was_delivered(db, actor, source):
    return queue_wake._record(db, DELIVERED + actor) == source


def record_delivery(db, actor, source):
    previous = queue_wake._record(db, CLAIM + actor)
    if previous and previous["source"] == source:
        queue_wake._save(db, DELIVERED + actor, source)


def record_hand(db, actor, token):
    claim = selected_claim(db, actor, token)
    if claim:
        record_delivery(db, actor, claim["source"])
