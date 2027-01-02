from __future__ import annotations

import json
import os
import re
import sqlite3
import uuid

from . import action_schedules, codex_quota, day_cover_history, delivery, hosted_connector_health, machine_health, owner_signal, pulse_cadence, queue_wake, wiki_cadence
from .authority import RunnerGuard
from .contract import LIMITS, StoreError, Refusal
from . import journal, request_trace
from .database_contention import WriteHold, read_refusals
from . import work
from .wake_health import ANSWERING
from .health import DUE_KEY, REASON
from .hosted_notice import MAX_LISTED
from .hosted_recovery import IDLE_REFRESH, MCP_RETRYABLE_STATES
from . import builder_wake, checks_watch
from . import route_pins, runner_faults
from . import wake_diagnostics


RUNNER_SCHEMA = [
    "CREATE TABLE runner_state (id INTEGER PRIMARY KEY CHECK(id=1), state TEXT NOT NULL, version INTEGER NOT NULL, runner_token TEXT, runner_id TEXT, guard_generation TEXT, lease_until_ms INTEGER, reason_code TEXT, runner_pid INTEGER, runner_started_ms INTEGER, child_pid INTEGER, child_started_at TEXT, child_claim_token TEXT)",
    "INSERT INTO runner_state(id,state,version) VALUES (1,'idle',1)",
    "CREATE TABLE wake_attempts (id TEXT PRIMARY KEY, claim_token TEXT NOT NULL UNIQUE, runner_token TEXT NOT NULL, recipient_id TEXT NOT NULL REFERENCES actors(id), wake_generation INTEGER NOT NULL, captured_seq INTEGER NOT NULL, started_ms INTEGER NOT NULL, lease_until_ms INTEGER NOT NULL)",
    "CREATE INDEX runner_attempts ON wake_attempts(runner_token,started_ms)",
    "CREATE TABLE wake_results (attempt_id TEXT PRIMARY KEY REFERENCES wake_attempts(id), outcome TEXT NOT NULL, finished_ms INTEGER NOT NULL)",
    "CREATE INDEX active_claim_end ON recipient_schedule(claim_until_ms) WHERE claim_token IS NOT NULL",
    "CREATE TRIGGER immutable_wake_attempt_update BEFORE UPDATE ON wake_attempts BEGIN SELECT RAISE(ABORT,'immutable wake attempt'); END",
    "CREATE TRIGGER immutable_wake_attempt_delete BEFORE DELETE ON wake_attempts BEGIN SELECT RAISE(ABORT,'immutable wake attempt'); END",
    "CREATE TRIGGER immutable_wake_result_update BEFORE UPDATE ON wake_results BEGIN SELECT RAISE(ABORT,'immutable wake result'); END",
    "CREATE TRIGGER immutable_wake_result_delete BEFORE DELETE ON wake_results BEGIN SELECT RAISE(ABORT,'immutable wake result'); END",
]


# The foreground runner's temporary startup failure and idle lease-loss exit statuses.
STARTUP_DATABASE_BUSY_EXIT = 3
LEASE_LOST_EXIT = 75

# How a runner process that did not stop itself ended, from its exit status.
EXIT_REASONS = {LEASE_LOST_EXIT: "lease_lost", 0: "stopped_unrecorded"}


def _write_once(table, columns):
    """A column of this table moves only from NULL to a value, once; rows are never deleted."""
    changed = " OR ".join("(OLD.%s IS NOT NULL AND NEW.%s IS NOT OLD.%s)" % (column, column, column) for column in columns)
    return ["CREATE TRIGGER write_once_%s BEFORE UPDATE ON %s WHEN %s BEGIN SELECT RAISE(ABORT,'write-once %s'); END" % (table, table, changed, table),
            "CREATE TRIGGER immutable_%s_delete BEFORE DELETE ON %s BEGIN SELECT RAISE(ABORT,'immutable %s'); END" % (table, table, table)]


HOSTED_TURN_COLUMNS = ("attempt_id", "recipient_id", "thread_id", "turn_id", "mode", "client_id", "announced_seq", "handed_ms",
                       "seen_ms", "final_status", "error_code", "finished_ms", "input_tokens", "cached_input_tokens",
                       "output_tokens", "reasoning_output_tokens", "cli_calls")
HOSTED_CHILD_COLUMNS = ("id", "runner_token", "codex_home", "pid", "started_at", "user_agent", "spawned_ms",
                        "exited_ms", "exit_status", "cleanup")
# Schema 10: hosted Codex turns. Fresh instances and the 9 -> 10 upgrade run
# the same statements, so both reach the same stored layout.
HOSTED_SCHEMA = [
    "ALTER TABLE recipient_schedule ADD COLUMN handed_seq INTEGER",
    # The recipient's handed_seq when the attempt was claimed: its notice names
    # only what is newer, so Core can tell when that start went stale.
    "ALTER TABLE wake_attempts ADD COLUMN handed_seq INTEGER",
    "CREATE TABLE hosted_turns (attempt_id TEXT PRIMARY KEY REFERENCES wake_attempts(id), recipient_id TEXT NOT NULL REFERENCES actors(id), thread_id TEXT NOT NULL, turn_id TEXT NOT NULL, mode TEXT NOT NULL CHECK(mode IN ('start','steer')), client_id TEXT NOT NULL, announced_seq INTEGER NOT NULL, handed_ms INTEGER NOT NULL, seen_ms INTEGER, final_status TEXT CHECK(final_status IN ('completed','interrupted','failed','lost')), error_code TEXT, finished_ms INTEGER, input_tokens INTEGER, cached_input_tokens INTEGER, output_tokens INTEGER, reasoning_output_tokens INTEGER, cli_calls INTEGER)",
    "CREATE INDEX hosted_turns_open ON hosted_turns(thread_id,turn_id) WHERE final_status IS NULL",
    "CREATE INDEX hosted_turns_turn ON hosted_turns(thread_id,turn_id,final_status)",
    "CREATE TABLE hosted_children (id TEXT PRIMARY KEY, runner_token TEXT NOT NULL, codex_home TEXT NOT NULL, pid INTEGER NOT NULL, started_at TEXT NOT NULL, user_agent TEXT, spawned_ms INTEGER NOT NULL, exited_ms INTEGER, exit_status INTEGER, cleanup TEXT CHECK(cleanup IN ('confirmed','unconfirmed')))",
] + _write_once("hosted_turns", HOSTED_TURN_COLUMNS) + _write_once("hosted_children", HOSTED_CHILD_COLUMNS)
# Keep the schema-10 table and its trigger fixed for migration from old versions.
TOOL_USAGE_UP = [
    "ALTER TABLE hosted_turns ADD COLUMN tool_usage TEXT",
    "CREATE TRIGGER write_once_hosted_tool_usage BEFORE UPDATE OF tool_usage ON hosted_turns "
    "WHEN OLD.tool_usage IS NOT NULL AND NEW.tool_usage IS NOT OLD.tool_usage "
    "BEGIN SELECT RAISE(ABORT,'write-once hosted tool usage'); END",
]
TOOL_USAGE_DOWN = ("DROP TRIGGER write_once_hosted_tool_usage", "ALTER TABLE hosted_turns DROP COLUMN tool_usage")
TOOL_USAGE_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM hosted_turns WHERE tool_usage IS NOT NULL)"

# The step back, and the query that is true while it would drop hosted records
# or leave a hosted route pin that version 9 reads as malformed.
HOSTED_DOWN = ("DROP TABLE hosted_children", "DROP TABLE hosted_turns", "ALTER TABLE wake_attempts DROP COLUMN handed_seq",
               "ALTER TABLE recipient_schedule DROP COLUMN handed_seq")
HOSTED_OCCUPIED = ("SELECT EXISTS (SELECT 1 FROM hosted_turns) OR EXISTS (SELECT 1 FROM hosted_children) "
                   "OR EXISTS (SELECT 1 FROM recipient_schedule WHERE handed_seq IS NOT NULL) "
                   "OR EXISTS (SELECT 1 FROM wake_attempts WHERE handed_seq IS NOT NULL) "
                   "OR EXISTS (SELECT 1 FROM metadata WHERE key LIKE 'route_pin.v1:%' AND "
                   "CASE WHEN json_valid(value) THEN json_extract(value,'$.destination.kind') END='codex-hosted-stdio')")

# queued: the notice was already waiting unread in the agent's chat. It is
# scheduled like accepted, and is not a wake the agent left unanswered.
OUTCOMES = frozenset(("accepted", "queued", "handed", "busy", "unavailable", "error"))
TURN_FIELDS = frozenset(("thread_id", "turn_id", "mode", "client_id", "announced_seq"))
TURN_STATUSES = frozenset(("completed", "interrupted", "failed", "lost"))
USAGE_FIELDS = ("input_tokens", "cached_input_tokens", "output_tokens", "reasoning_output_tokens", "cli_calls")
CLIENT_PREFIX = "theseus:"
# Which handed rows must be seen as a userMessage item for a turn to count as
# clean. A start row's input opens the turn, so only a steer can be dropped.
# Conservative until probe P5 shows whether Codex echoes clientUserMessageId
# on steered input: an unseen steer re-arms, which costs at most one extra turn.
UNSEEN_REARM_MODES = frozenset(("steer",))
UNCOUNTED_START = "hosted_uncounted_start.v1:"
MAX_SEQ = 9223372036854775807


class RunnerError(StoreError):
    def __init__(self, code, message, retryable=False):
        self.code, self.retryable = code, retryable
        super().__init__(message)


def _routed(recipients):
    """The route map's actor IDs as one bound JSON parameter, so any map size is one query."""
    if isinstance(recipients, (str, bytes)) or not isinstance(recipients, (list, tuple, set, frozenset)):
        raise RunnerError("INVALID_ARGUMENT", "Name the routed recipients as a collection of actor IDs")
    routed = list(recipients)
    if any(not isinstance(actor, str) or not actor or len(actor) > 200 or any(ord(c) < 32 for c in actor) for actor in routed):
        raise RunnerError("INVALID_ARGUMENT", "Each routed recipient is an actor ID")
    return json.dumps(sorted(set(routed)))


def _bounded(value, low, high, name):
    if type(value) is not int or not low <= value <= high:
        raise RunnerError("INVALID_ARGUMENT", "%s must be an integer from %s to %s" % (name, low, high))
    return value


def _backoff(retry_count):
    """The next retry count and its delay: 1 s, doubling, capped at 60 s."""
    retry = min(retry_count + 1, 7)
    return retry, min(2 ** (retry - 1), 60) * 1000


def _text(value, name, limit=200):
    if not isinstance(value, str) or not 0 < len(value) <= limit or any(ord(c) < 32 or c == "\x7f" for c in value):
        raise RunnerError("INVALID_ARGUMENT", "%s must be bounded text" % name)
    return value


def _thread(value):
    try:
        if isinstance(value, str) and str(uuid.UUID(value)) == value:
            return value
    except ValueError:
        pass
    raise RunnerError("INVALID_ARGUMENT", "thread_id must be a canonical lowercase UUID")


def _refresh_deliveries(value):
    if not isinstance(value, list) or len(value) > MAX_LISTED:
        raise RunnerError("INVALID_ARGUMENT", "Name the refresh deliveries on this notice")
    return list(dict.fromkeys(_text(item, "delivery_id") for item in value))


def _turn(value):
    """The handed turn, exactly as the host saw it; refused rather than trimmed."""
    if type(value) is not dict or not TURN_FIELDS <= set(value) <= TURN_FIELDS | {"refresh_deliveries"}:
        raise RunnerError("INVALID_ARGUMENT", "A handed wake names exactly its thread, turn, mode, client id and announced seq")
    if value["mode"] not in ("start", "steer"):
        raise RunnerError("INVALID_ARGUMENT", "A handed turn was started or steered")
    return dict(thread_id=_thread(value["thread_id"]), turn_id=_text(value["turn_id"], "turn_id"), mode=value["mode"],
                client_id=_text(value["client_id"], "client_id"),
                announced_seq=_bounded(value["announced_seq"], 0, MAX_SEQ, "announced_seq"),
                refresh_deliveries=_refresh_deliveries(value.get("refresh_deliveries", [])))


def _usage(value):
    if value is None:
        return {}
    if type(value) is not dict or not set(value) <= {*USAGE_FIELDS, "tool_usage"}:
        raise RunnerError("INVALID_ARGUMENT", "Usage names only token counts, CLI calls and tool tallies")
    counts = {key: _bounded(value[key], 0, MAX_SEQ, key) for key in USAGE_FIELDS if key in value}
    if "tool_usage" in value:
        from .hosted_tool_usage import TOOL_KINDS, cli_verbs
        tally = value["tool_usage"]
        if type(tally) is not dict or set(tally) != {"kinds", "theseus_verbs"}:
            raise RunnerError("INVALID_ARGUMENT", "A tool tally names kinds and Theseus verbs")
        for key, names in (("kinds", TOOL_KINDS), ("theseus_verbs", cli_verbs())):
            group = tally[key]
            if type(group) is not dict or not set(group) <= set(names):
                raise RunnerError("INVALID_ARGUMENT", "A tool tally names only supported kinds and Theseus verbs")
            for name, count in group.items():
                _bounded(count, 0, MAX_SEQ, name)
        counts["tool_usage"] = json.dumps(tally, sort_keys=True, separators=(",", ":"))
    return counts


# An idle renewal still commits the lease and moves the Health deadline.
_IDLE_RENEWAL = object()


class Runner:
    def _effect(self, guard, action, *, content_unchanged=False, prepare=None):
        from .store import _connect
        if (not isinstance(guard, RunnerGuard) or guard.binding != dict(self.binding, instance_id=self.instance_id, db_path=str(self.path))):
            raise RunnerError("INVALID_GUARD", "Use the actual held guard for this authority")
        guard.verify()
        db = None
        commit_started = False
        hold = WriteHold()
        try:
            prepared = prepare() if prepare is not None else None
            try:
                operation = 'runner/' + action.__qualname__.partition('.<locals>.')[0]
                db, _ = request_trace.connect(_connect, operation, self.path, write=True, fence=guard)
            except (OSError, KeyboardInterrupt) as error:
                # _connect explicitly chains a failed setup close. It still
                # owns that unreturned handle; an ordinary interruption keeps
                # its identity when setup cleanup succeeded.
                if error.__cause__ is not None:
                    raise RunnerError("RUNNER_STORAGE_ERROR", "Runner state could not be confirmed") from error
                raise
            hold.begin(db)
            guard.verify()
            self._check_instance(db)
            now = delivery._now_ms()
            result, changed = action(db, now, prepared) if prepare is not None else action(db, now)
            if changed:
                # What is red may have changed with this act (health.py).
                self._health_commit(db, now, content_unchanged=content_unchanged or changed is _IDLE_RENEWAL)
                guard.verify()
                commit_started = True
                journal.commit(db, self.path)
                hold.released()
            return dict(result, instance_id=self.instance_id)
        except sqlite3.Error as error:
            # A COMMIT which took effect before an error is not a rolled-back
            # busy refusal. Never authorize a caller to replay that mutation.
            if commit_started and db is not None and not db.in_transaction:
                raise RunnerError("RUNNER_STORAGE_ERROR", "Runner state could not be confirmed") from error
            if runner_faults.busy(error):
                raise RunnerError("DATABASE_BUSY", "Runner state is busy; no change was confirmed", retryable=True) from error
            raise RunnerError("RUNNER_STORAGE_ERROR", "Runner state could not be confirmed") from error
        finally:
            if db is not None:
                try:
                    try:
                        if db.in_transaction:
                            db.rollback()
                            hold.released()
                    finally:
                        db.close()
                except (sqlite3.Error, OSError, KeyboardInterrupt) as error:
                    # A failed rollback must not skip close. A failed close
                    # after COMMIT cannot establish that the act was undone.
                    raise RunnerError("RUNNER_STORAGE_ERROR", "Runner state could not be confirmed") from error
                hold.publish(self.path, 'runner')

    def _runner_state(self, db):
        return db.execute("SELECT * FROM runner_state WHERE id=1").fetchone()

    def _runner_facts(self, db):
        state = self._runner_state(db)
        result = {"state": state["state"], "version": state["version"]}
        if state["reason_code"] is not None:
            result["reason_code"] = state["reason_code"]
        fault = runner_faults.read(db, state['guard_generation'])
        if fault is not None:
            result['fault'] = fault
        if state["lease_until_ms"] is not None:
            result["lease_until_ms"] = state["lease_until_ms"]
            result["lease_expired"] = state["lease_until_ms"] <= delivery._now_ms()
        if state["runner_pid"] is not None:
            registered = {"runner_pid": state["runner_pid"], "runner_started_ms": state["runner_started_ms"]}
            if state["child_pid"] is not None:
                registered.update(child_pid=state["child_pid"], child_started_at=state["child_started_at"])
            if result.get("lease_expired"):
                result.update(holder=None, last_registered=registered)
            else:
                result["holder"] = registered
        return result

    def _ownership(self, state, guard, token, now, allow_expired=False):
        # A token belongs to the actual acquisition that created it. Check
        # identity before paused shortcuts, which must not adopt an old token.
        if (not isinstance(token, str) or token != state["runner_token"]
                or state["guard_generation"] != guard.generation):
            return "lost"
        if state["state"] == "paused":
            return "paused"
        if state["state"] != "running" or (not allow_expired and state["lease_until_ms"] <= now):
            return "lost"
        return "running"

    def _acquire(self, db, guard, now, lease_ms, reason=None, seat_templates=None):
        token = "r-" + uuid.uuid4().hex
        until = now + lease_ms
        # How the run this one replaces ended, for the Health page (health.py).
        self._runner_took_role(db, now, guard.generation)
        runner_faults.write(db, None)
        db.execute("UPDATE runner_state SET state='running',version=version+1,runner_token=?,runner_id=?,guard_generation=?,lease_until_ms=?,reason_code=?,runner_pid=?,runner_started_ms=?,child_pid=NULL,child_started_at=NULL,child_claim_token=NULL,ended_ms=NULL WHERE id=1",
                   (token, guard.runner_id, guard.generation, until, reason, os.getpid(), now))
        if seat_templates is not None:
            self._seat_publish_templates(db, token, seat_templates)
        return {"status": "acquired", "runner_token": token, "lease_until_ms": until}, True

    def acquire_runner(self, guard, lease_ms=30000, *, seat_templates=None):
        _bounded(lease_ms, 1000, 120000, "lease_ms")
        def action(db, now):
            state = self._runner_state(db)
            if state["state"] == "paused":
                return {"status": "paused", "version": state["version"], "reason_code": state["reason_code"]}, False
            if state["lease_until_ms"] is not None and state["lease_until_ms"] > now:
                return {"status": "busy", "lease_until_ms": state["lease_until_ms"]}, False
            return self._acquire(db, guard, now, lease_ms, seat_templates=seat_templates)
        return self._effect(guard, action)

    def renew_runner(self, guard, runner_token, lease_ms=30000):
        _bounded(lease_ms, 1000, 120000, "lease_ms")
        refused = read_refusals(self.path)
        def action(db, now, prune_plan=None):
            state = self._runner_state(db)
            ownership = self._ownership(state, guard, runner_token, now)
            if ownership != "running":
                return {"status": ownership}, False
            until = now + lease_ms
            claim = db.execute("SELECT claim_until_ms FROM recipient_schedule INDEXED BY active_claim_end WHERE claim_token IS NOT NULL ORDER BY claim_until_ms DESC LIMIT 1").fetchone()
            if claim and claim[0] > until:
                raise RunnerError("LEASE_TOO_SHORT", "The singleton must outlast every outstanding claim", retryable=True)
            before = db.total_changes
            day_cover_history.prune(self, db, prune_plan)
            lease = db.execute("UPDATE runner_state SET lease_until_ms=? WHERE id=1", (until,))
            self._tick_audit_handoffs(db, now)
            wiki_cadence.tick(self, db, now)
            action_schedules.tick(self, db, now)
            pulse_cadence.tick(self, db, now)
            self._tick_day_cover(db, now, refused, runner=state)
            # Count pruning and every tick. A due Health deadline can also
            # change the open Health page without posting a notice.
            idle = (lease.rowcount == 1 and db.total_changes == before + 1 and
                    db.execute("SELECT 1 FROM metadata WHERE key=? AND CAST(value AS INTEGER)>?",
                               (DUE_KEY, now)).fetchone() is not None)
            return {"status": "renewed", "lease_until_ms": until}, _IDLE_RENEWAL if idle else True
        if getattr(self, "_day_cover_pruning", False):
            return self._effect(guard, action, prepare=lambda: day_cover_history.prepare(self, guard, runner_token))
        return self._effect(guard, action)

    def publish_queue_hosted_routes(self, guard, runner_token, recipients, live_revision=None):
        """Record the host's installed routes for this acquisition only."""
        if live_revision not in (None, "") and (
                not isinstance(live_revision, str) or not re.fullmatch("[0-9a-f]{40}", live_revision)):
            raise RunnerError("INVALID_ARGUMENT", "Use a full Live checkout revision")
        actors = json.loads(_routed(recipients))
        def action(db, now):
            ownership = self._ownership(self._runner_state(db), guard, runner_token, now)
            if ownership != "running":
                return {"status": ownership}, False
            return {"status": "ok"}, queue_wake.record_hosted_routes(db, runner_token, actors, live_revision)
        return self._effect(guard, action)

    def _execution_allowed(self, db):
        # Use the same bound parser as dispatch, including malformed JSON. A
        # single invalid record cannot fault the scheduler for other routes.
        db.create_function("hosted_execution_allowed", 2, self._hosted_execution_allowed)
        return "NOT EXISTS (SELECT 1 FROM hosted_seats WHERE agent_id=recipient_schedule.recipient_id AND end_state IS NOT NULL) AND NOT EXISTS (SELECT 1 FROM metadata WHERE key='hosted_control.v1:'||recipient_schedule.recipient_id AND NOT hosted_execution_allowed(value,recipient_schedule.recipient_id))"

    def _next_due(self, db, now, routed=None, *, queue_started_ms=None, restart_skips=None):
        builds = []
        if queue_started_ms is not None:
            builds = builder_wake.offers(self, db, self._runner_state(db), json.loads(routed), now,
                                         restart_skips=restart_skips)
            routed = builder_wake.routes_ready_for_release(routed, builds, now)
        if routed is None:
            row = db.execute("SELECT next_due_ms FROM recipient_schedule INDEXED BY due_recipients WHERE enabled=1 AND pending_count>0 AND next_due_ms IS NOT NULL AND " + ANSWERING + " AND " + self._execution_allowed(db) + " ORDER BY next_due_ms,recipient_id LIMIT 1").fetchone()
        else:
            row = db.execute("SELECT next_due_ms FROM recipient_schedule INDEXED BY sqlite_autoindex_recipient_schedule_1 WHERE recipient_id IN (SELECT value FROM json_each(?)) AND enabled=1 AND pending_count>0 AND next_due_ms IS NOT NULL AND " + ANSWERING + " AND " + self._execution_allowed(db) + " ORDER BY next_due_ms,recipient_id LIMIT 1", (routed,)).fetchone()
        # The earliest end of a hold on work for a recipient this query serves (docs/message-edit.md): the runner
        # sleeps until it, and its claim_wakes releases the lapse. Pending counts and due times play no part.
        end = db.execute("SELECT min(s.renewed_ms) FROM message_edit_sessions s INDEXED BY held_sessions WHERE s.state='open' AND s.released_ms IS NULL "
                         "AND EXISTS (SELECT 1 FROM deliveries d CROSS JOIN recipient_schedule ON recipient_schedule.recipient_id=d.recipient_id "
                         "WHERE d.message_id=s.message_id AND d.state='held' AND recipient_schedule.enabled=1 AND " + ANSWERING + " AND "
                         + self._execution_allowed(db) + ("" if routed is None else " AND d.recipient_id IN (SELECT value FROM json_each(:routed))") + ")",
                         {} if routed is None else {"routed": routed}).fetchone()[0]
        due = row[0] if row else None
        if end is not None:
            end += LIMITS["edit_hold_ms"]
            due = end if due is None else min(due, end)
        if queue_started_ms is not None:
            actors = json.loads(routed or '[]')
            ready = next(iter(builds), None)
            if ready is not None:
                due = ready["due"] if due is None else min(due, ready["due"])
            offer = queue_wake.offer(self, db, queue_started_ms, actors, now)
            if offer is not None:
                due = offer[0] if due is None else min(due, offer[0])
        return due

    def claim_wakes(self, guard, runner_token, recipients, limit=1, lease_ms=20000, *, queue_hint=False):
        """Claim due wakes for the routed recipients only; nobody else is claimed or attempted."""
        routed = _routed(recipients)
        _bounded(limit, 1, 32, "limit")
        _bounded(lease_ms, 1000, 30000, "lease_ms")
        def action(db, now):
            state = self._runner_state(db)
            ownership = self._ownership(state, guard, runner_token, now)
            if ownership != "running":
                return {"status": ownership, "claims": [], "scanned": 0, "next_due_ms": None}, False
            until = now + lease_ms
            if state["lease_until_ms"] < until:
                raise RunnerError("LEASE_TOO_SHORT", "Renew the singleton before claiming this full lease", retryable=True)
            # A hold that has lapsed is released before anything is chosen (docs/message-edit.md): its work is pending
            # again and due now, so this same claim can hand it.
            released = self._release_lapsed(db, now) > 0
            queue_started = state["runner_started_ms"] if queue_hint else None
            queue_item = None
            builds = (builder_wake.offers(self, db, state, json.loads(routed), now)
                      if queue_started is not None else [])
            ready_routes = builder_wake.routes_ready_for_release(routed, builds, now)
            ready_builds = {offer["actor"]: offer for offer in builds if offer["due"] <= now}
            restart = next((offer for offer in ready_builds.values() if offer["notice"]["kind"] == "restart"), None)
            ship = next((offer for offer in ready_builds.values() if offer["notice"]["kind"] == "ship"), None)
            check = next((offer for offer in ready_builds.values() if offer["notice"]["kind"] == "checks"), None)
            wake_first = restart or check or ship
            # Each routed recipient is one primary-key probe; people and agents
            # without a route are never read, claimed or attempted here. A
            # sustained inbox at another seat must not starve a restart or ship.
            rows = []
            if wake_first is None:
                rows = db.execute("SELECT * FROM recipient_schedule INDEXED BY sqlite_autoindex_recipient_schedule_1 WHERE recipient_id IN (SELECT value FROM json_each(?)) AND enabled=1 AND pending_count>0 AND next_due_ms<=? AND " + ANSWERING + " AND " + self._execution_allowed(db) + " ORDER BY next_due_ms,recipient_id LIMIT ?", (ready_routes, now, limit)).fetchall()
            if not rows and queue_started is not None:
                ready = wake_first or next(iter(ready_builds.values()), None)
                if ready is not None:
                    actor = ready["actor"]
                else:
                    offer = queue_wake.offer(self, db, queue_started, json.loads(ready_routes), now)
                    actor = None
                    if offer is not None and offer[0] <= now:
                        _, queue_item, placement, actor, queue_workspace = offer
                if actor is not None:
                    self._ensure_recipient_schedule(db, actor)
                    rows = db.execute("SELECT * FROM recipient_schedule WHERE recipient_id=?", (actor,)).fetchall()
            claims, settled = [], False
            for row in rows:
                # A correction whose message its agent can no longer read is settled here, before any work is
                # handed, whichever write took the message away (docs/message-edit.md); with nothing else
                # pending, nothing is claimed.
                if self._settle_unreadable_corrections(db, row["recipient_id"]):
                    settled = True
                    row = db.execute("SELECT * FROM recipient_schedule WHERE recipient_id=?", (row["recipient_id"],)).fetchone()
                    if row["pending_count"] == 0:
                        continue
                if row["claim_token"] is not None and row["claim_until_ms"] > now:
                    # This is an invariant failure, not a reason to run a second
                    # child or scan indefinitely for another due recipient.
                    raise RunnerError("RUNNER_STATE_INVALID", "A live claim appeared in the due index")
                if row["claim_token"] is not None:
                    expired = db.execute("SELECT id FROM wake_attempts WHERE claim_token=?", (row["claim_token"],)).fetchone()[0]
                    db.execute("INSERT INTO wake_results VALUES (?,'expired',?)", (expired, now))
                    self._claim_settled(db, expired, "expired", now, "expired")
                    self._clear_connector_recovery(db, row["recipient_id"])
                attempt, claim = "a-" + uuid.uuid4().hex, "c-" + uuid.uuid4().hex
                db.execute("INSERT INTO wake_attempts(id,claim_token,runner_token,recipient_id,wake_generation,captured_seq,started_ms,lease_until_ms,handed_seq) "
                           "VALUES (?,?,?,?,?,?,?,?,?)", (attempt, claim, runner_token, row["recipient_id"], row["wake_generation"], row["last_seq"], now, until, row["handed_seq"]))
                db.execute("UPDATE recipient_schedule SET claim_token=?,claim_until_ms=?,captured_generation=wake_generation,captured_seq=last_seq,next_due_ms=? WHERE recipient_id=?", (claim, until, until, row["recipient_id"]))
                claims.append({"attempt_id": attempt, "claim_token": claim, "recipient_id": row["recipient_id"],
                               "wake_generation": row["wake_generation"], "captured_seq": row["last_seq"], "lease_until_ms": until,
                               # A hosted notice names only what is newer than the work a turn already holds.
                               "handed_seq": row["handed_seq"],
                               "route_binding": {"instance_id": self.instance_id, "actor_id": row["recipient_id"], "db_path": str(self.path),
                                                 "authority_id": self.binding["authority_id"], "authority_epoch": self.binding["authority_epoch"]}})
                if self._has_pending_refresh_handoff(db, row["recipient_id"]):
                    claims[-1]["recover_refresh_start"] = True
                if queue_item is not None:
                    queue_wake.record_claim(db, row["recipient_id"], queue_workspace, queue_item, placement, attempt, claim, now)
                    claims[-1]["queue_item"] = queue_item
                elif row["recipient_id"] in ready_builds:
                    build = ready_builds[row["recipient_id"]]
                    builder_wake.record_claim(db, build, attempt, claim, now)
                    notice = build["notice"]
                    if notice["kind"] == "restart":
                        notice = dict(notice, source=build["source"])
                    claims[-1]["builder_wake"] = notice
            due = self._next_due(db, now, routed, queue_started_ms=queue_started)
            return {"status": "ok", "claims": claims, "scanned": len(rows), "next_due_ms": due}, bool(claims) or settled or released
        return self._effect(guard, action)

    def record_wake_read(self, guard, runner_token, claim_token, observation):
        """Observe a claimed inbox read without accepting, handing or settling its wake."""
        try:
            observation = wake_diagnostics.validate(observation)
        except (ValueError, TypeError, Refusal) as error:
            raise RunnerError('INVALID_ARGUMENT', 'Use a bounded wake read observation') from error
        def action(db, now):
            attempt = db.execute('SELECT * FROM wake_attempts WHERE claim_token=?', (claim_token,)).fetchone()
            if (self._ownership(self._runner_state(db), guard, runner_token, now) != 'running'
                    or attempt is None or attempt['runner_token'] != runner_token or attempt['lease_until_ms'] <= now):
                return {'status': 'stale'}, False
            row = db.execute('SELECT claim_token FROM recipient_schedule WHERE recipient_id=?', (attempt['recipient_id'],)).fetchone()
            if row is None or row[0] != claim_token:
                return {'status': 'stale'}, False
            recorded = wake_diagnostics.put(db, attempt['recipient_id'], attempt['id'], now, observation)
            return {'status': 'observed', 'observation': recorded}, True
        return self._effect(guard, action)

    def finish_wake(self, guard, runner_token, claim_token, outcome, turn=None, reason=None, from_turn=None,
                    *, connector_failure=None):
        """Settle a claimed wake. reason is the runner's fixed code for how it went
        ("broker_exit", "deadline", ...), never local text; Core keeps it for a
        wake that did not get through, so the Health page can say why. A hosted
        wake that was not handed may name the running turn it came from
        (from_turn: its thread_id and turn_id), as the Codex host knows it, so
        Health counts it with that turn (health.py)."""
        if not isinstance(outcome, str) or outcome not in OUTCOMES:
            raise RunnerError("INVALID_ARGUMENT", "Unsupported wake outcome")
        if reason is not None and (not isinstance(reason, str) or not REASON.fullmatch(reason)):
            raise RunnerError("INVALID_ARGUMENT", "A wake's reason is a short fixed code")
        if not isinstance(claim_token, str):
            raise RunnerError("INVALID_ARGUMENT", "Use a claim token")
        if (outcome == "handed") != (turn is not None):
            raise RunnerError("INVALID_ARGUMENT", "A handed wake names its turn, and no other outcome does")
        turn = _turn(turn) if turn is not None else None
        if from_turn is not None and (outcome not in ("busy", "error", "unavailable") or type(from_turn) is not dict
                                      or set(from_turn) != {"thread_id", "turn_id"}):
            raise RunnerError("INVALID_ARGUMENT", "Only a wake that failed names the running turn it came from, by its thread and turn")
        from_turn = dict(thread_id=_thread(from_turn["thread_id"]), turn_id=_text(from_turn["turn_id"], "turn_id")) if from_turn else None
        if connector_failure is not None:
            if (outcome != 'unavailable' or reason != 'mcp_runtime_unavailable' or from_turn is not None
                    or type(connector_failure) is not dict
                    or set(connector_failure) != {'destination', 'child_id', 'fingerprint', 'status', 'server_sha256'}
                    or type(connector_failure['status']) is not str or connector_failure['status'] not in MCP_RETRYABLE_STATES
                    or any(type(connector_failure[k]) is not str or re.fullmatch(r'[0-9a-f]{64}', connector_failure[k]) is None
                           for k in ('fingerprint', 'server_sha256'))):
                raise RunnerError('INVALID_ARGUMENT', 'Use a confirmed hosted connector refusal')
            _text(connector_failure['child_id'], 'child_id')
            try:
                destination = route_pins._destination(connector_failure['destination'], resolve_root=False)
                if destination['kind'] != route_pins.HOSTED_KIND:
                    raise ValueError('expected a hosted pin')
            except (ValueError, TypeError, AttributeError) as error:
                raise RunnerError('INVALID_ARGUMENT', 'Use the pinned hosted destination') from error
            connector_failure = dict(connector_failure, destination=destination)
        def action(db, now):
            state = self._runner_state(db)
            attempt = db.execute("SELECT * FROM wake_attempts WHERE claim_token=?", (claim_token,)).fetchone()
            if (self._ownership(state, guard, runner_token, now) != "running" or not attempt or attempt["runner_token"] != runner_token
                    or attempt["lease_until_ms"] <= now):
                return {"status": "stale"}, False
            row = db.execute("SELECT * FROM recipient_schedule WHERE recipient_id=?", (attempt["recipient_id"],)).fetchone()
            if row["claim_token"] != claim_token:
                return {"status": "stale"}, False
            if outcome == "handed":
                return self._hand(db, now, attempt, row, turn), True
            reconciled = outcome == "queued" and reason == "builder_wake_delivered"
            if reconciled:
                selected = builder_wake.selected_claim(db, attempt["recipient_id"], claim_token)
                if selected is None or not builder_wake.was_delivered(db, attempt["recipient_id"], selected["source"]):
                    raise RunnerError("INVALID_ARGUMENT", "Reconciliation needs the exact confirmed builder wake")
            superseded = outcome == "unavailable" and reason == "builder_restart_pending"
            if superseded and not builder_wake.consume_superseded(db, attempt["recipient_id"], claim_token):
                raise RunnerError("INVALID_ARGUMENT", "A pending restart must have superseded this claim at native start")
            retry, delay = _backoff(row["retry_count"]) if outcome in {"busy", "error"} else (0, delivery.REWAKE_MS)
            head = self._pending_head(db, row["recipient_id"])
            if row["pending_count"] == 0:
                due, retry = None, 0
            elif head is not None and head > attempt["captured_seq"]:
                due, retry = now, 0
            else:
                due = now + delay
            db.execute("INSERT INTO wake_results VALUES (?,?,?)", (attempt["id"], outcome, now))
            # One attempt to reach the agent (health.py): an accepted notice with work waiting stays unanswered until it acts.
            if not (reconciled or superseded):
                self._claim_settled(db, attempt["id"], outcome, now, reason, work=row["pending_count"], from_turn=from_turn)
            if connector_failure is not None:
                self._record_connector_refusal(db, attempt, connector_failure, now)
            else:
                self._clear_connector_recovery(db, attempt['recipient_id'])
            db.execute("UPDATE recipient_schedule SET claim_token=NULL,claim_until_ms=NULL,next_due_ms=?,retry_count=? WHERE recipient_id=?", (due, retry, row["recipient_id"]))
            if outcome == "accepted" and row["pending_count"]:
                # The notice reached the agent's chat; it stays unanswered until the agent acts.
                self._wake_unanswered(db, row["recipient_id"], now, attempt["captured_seq"])
            elif outcome == "queued" and row["pending_count"] and not reconciled:
                # The notice already waiting unread leads the agent to this work too.
                self._wake_named(db, row["recipient_id"], attempt["captured_seq"])
            db.execute("UPDATE runner_state SET child_pid=NULL,child_started_at=NULL,child_claim_token=NULL WHERE id=1 AND child_claim_token=?", (claim_token,))
            return {"status": "settled", "wake_status": outcome, "next_due_ms": due, "pending_count": row["pending_count"]}, True
        return self._effect(guard, action)

    def _hand(self, db, now, attempt, row, turn):
        """Settle a claim whose work a running Codex turn now holds; handed work does not re-wake by itself.

        Two cases leave the aggregate cursor unhanded: a turn
        that had already ended when its input was answered (a late steer), and
        a notice whose starting point Core handed back after the claim (a turn
        that failed under the live claim). A live turn can still hold the exact
        refresh deliveries named in its accepted input.
        """
        if turn["client_id"] != CLIENT_PREFIX + attempt["id"]:
            raise RunnerError("INVALID_ARGUMENT", "A handed turn carries this attempt's client id")
        if turn["announced_seq"] > row["last_seq"]:
            raise RunnerError("INVALID_ARGUMENT", "A notice cannot announce a delivery that does not exist")
        if self._hosted_thread(db, attempt["recipient_id"]) != turn["thread_id"]:
            raise RunnerError("ROUTE_PIN_MISMATCH", "The handed thread is not this recipient's pinned hosted thread")
        # Codex runs one turn on a thread at a time, and Codex just took this hand's input into this
        # turn, so every other turn Core still lists running on the thread had ended by now, as far as
        # anyone knows: the host stopped running it without seeing it end (it started another after a
        # refused steer, or a history read named another). It ends lost now, the way a turn's end is
        # recorded, before this hand reads the schedule that end re-arms and before this turn is
        # recorded, so no claim joins it after this.
        others = db.execute("SELECT DISTINCT turn_id FROM hosted_turns INDEXED BY hosted_turns_open "
                            "WHERE thread_id=? AND final_status IS NULL AND turn_id<>? ORDER BY turn_id",
                            (turn["thread_id"], turn["turn_id"])).fetchall()
        for (other,) in others:
            self._turn_ended(db, now, turn["thread_id"], other, "lost")
        if others:
            row = db.execute("SELECT * FROM recipient_schedule WHERE recipient_id=?", (attempt["recipient_id"],)).fetchone()
        pending = row["pending_count"]
        ended = db.execute("SELECT final_status,error_code FROM hosted_turns INDEXED BY hosted_turns_turn "
                           "WHERE thread_id=? AND turn_id=? AND final_status IS NOT NULL LIMIT 1",
                           (turn["thread_id"], turn["turn_id"])).fetchone()
        # Input answered after its turn ended re-arms by the turn-end rule: an
        # unseen steer (probe P5) or a turn that did not complete.
        late = ended is not None and (ended["final_status"] != "completed" or turn["mode"] in UNSEEN_REARM_MODES)
        # The notice named only deliveries above the claim's handed_seq. If that
        # work was handed back since the claim, this turn was never told of it.
        stale_start = row["captured_seq"] is None or (
            attempt["handed_seq"] is not None and row["handed_seq"] is None)
        # Work released from a hold since the claim was never named by its notice, though the claim captured past it
        # (the claim read last_seq while it was held): it is handled as a stale start. Wake attempts never change, so
        # only the release time can say so (docs/message-edit.md).
        stale_start = stale_start or (pending and db.execute(
            "SELECT 1 FROM message_edit_sessions s INDEXED BY released_sessions CROSS JOIN deliveries d ON d.message_id=s.message_id "
            "AND d.recipient_id=? AND d.state='pending' AND d.seq<=? WHERE s.released_ms>=? LIMIT 1",
            (attempt["recipient_id"], attempt["captured_seq"], attempt["started_ms"])).fetchone() is not None)
        retry, handed, due = row["retry_count"], None, None
        if pending and (late or stale_start):
            if late:
                retry, delay = _backoff(row["retry_count"])
                due = now + delay
            else:
                # The re-arm already counted its retry and waited for this claim to end.
                due = now
        elif pending:
            handed = attempt["captured_seq"]
            # The turn now holds what its notice named: it is in each of those topics.
            work.turn_handed(db, attempt["id"], attempt["recipient_id"], attempt["handed_seq"],
                             turn["announced_seq"], now)
        if not ended:
            self._refreshes_handed(db, attempt["id"], attempt["recipient_id"], turn["refresh_deliveries"],
                                   turn["announced_seq"], now)
        # Only a delivery that arrived after the claim, and is still pending,
        # makes the recipient due again: one the turn already handled is not.
        if pending and row["last_seq"] > attempt["captured_seq"] and self._pending_above(db, attempt["recipient_id"], attempt["captured_seq"]):
            due = now
        db.execute("INSERT INTO wake_results VALUES (?,?,?)", (attempt["id"], "handed", now))
        self._insert_hosted_hand(db, now, attempt, turn, ended)
        builder_wake.record_hand(db, attempt["recipient_id"], attempt["claim_token"])
        self._recovery_handed(db, attempt, turn)
        self._clear_connector_recovery(db, attempt['recipient_id'], handed=not ended and not stale_start)
        self._record_hosted_prompt_hand(db, attempt['recipient_id'], turn)
        if not ended:
            # The turn and every hand it takes are one attempt to reach the agent, settled when it ends
            # (health.py); a hand to a turn that had already ended joins an attempt already settled.
            self._turn_handed(db, attempt, turn, now, handed is not None)
        # retry_count is otherwise kept: a turn that fails again backs off further, and only a clean turn end resets it.
        db.execute("UPDATE recipient_schedule SET claim_token=NULL,claim_until_ms=NULL,next_due_ms=?,handed_seq=?,retry_count=? WHERE recipient_id=?",
                   (due, handed, retry, attempt["recipient_id"]))
        if turn["mode"] == "start":
            if handed is not None:
                self._wake_unanswered(db, attempt["recipient_id"], now, handed)
            elif not ended:
                self._record_uncounted_start(db, attempt["id"])
        elif handed is not None:
            self._wake_named(db, attempt["recipient_id"], handed)
        db.execute("UPDATE runner_state SET child_pid=NULL,child_started_at=NULL,child_claim_token=NULL WHERE id=1 AND child_claim_token=?", (attempt["claim_token"],))
        return {"status": "settled", "wake_status": "handed", "next_due_ms": due, "pending_count": pending, "handed_seq": handed}

    def _record_uncounted_start(self, db, attempt_id):
        # A synthetic or otherwise empty start cannot withdraw a wake counted
        # for another attempt if this turn later fails or is reconciled.
        db.execute("INSERT INTO metadata VALUES (?,'1')", (UNCOUNTED_START + attempt_id,))

    def _insert_hosted_hand(self, db, now, attempt, turn, ended=None):
        db.execute("INSERT INTO hosted_turns(attempt_id,recipient_id,thread_id,turn_id,mode,client_id,announced_seq,handed_ms,final_status,error_code,finished_ms) "
                   "VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                   (attempt["id"], attempt["recipient_id"], turn["thread_id"], turn["turn_id"], turn["mode"], turn["client_id"],
                    turn["announced_seq"], now, ended["final_status"] if ended else None, ended["error_code"] if ended else None,
                    now if ended else None))

    def _recover_start_hand(self, db, now, actor, thread, pending, observation):
        """Adopt an exact native start without settling any newer delivery claim."""
        client = pending["client_id"]
        attempt = db.execute("SELECT * FROM wake_attempts WHERE id=? AND recipient_id=?",
                             (client[len(CLIENT_PREFIX):], actor)).fetchone()
        if attempt is None:
            raise RunnerError("INVALID_ARGUMENT", "The reserved start has no matching claim")
        turn = dict(thread_id=thread, turn_id=observation["turn_id"], client_id=client, mode="start",
                    announced_seq=pending["announced_seq"])
        known = db.execute("SELECT thread_id,turn_id,final_status FROM hosted_turns WHERE attempt_id=?",
                           (attempt["id"],)).fetchone()
        if known and (known["thread_id"], known["turn_id"]) != (thread, turn["turn_id"]):
            raise RunnerError("INVALID_ARGUMENT", "The reserved start names a different turn")
        if "wake_source" in pending:
            builder_wake.record_delivery(db, actor, pending["wake_source"], attempt["id"], pending.get("wake_kind"),
                                         pending.get("wake_checks", ()))
        ended = db.execute("SELECT final_status,error_code FROM hosted_turns INDEXED BY hosted_turns_turn "
                           "WHERE thread_id=? AND turn_id=? AND final_status IS NOT NULL LIMIT 1",
                           (thread, turn["turn_id"])).fetchone()
        if known is None:
            self._insert_hosted_hand(db, now, attempt, turn, ended)
            if ended is None:
                self._refreshes_handed(db, attempt["id"], actor, pending.get("refresh_deliveries", []),
                                       turn["announced_seq"], now)
                self._record_uncounted_start(db, attempt["id"])
                self._turn_handed(db, attempt, turn, now, False)
        if ended is not None or observation["active"] or observation.get("replay_end"):
            return
        status = observation["turn_status"]
        self._turn_ended(db, now, thread, turn["turn_id"], "lost" if status == "inProgress" else status,
                         observed=False)

    def hosted_turn_seen(self, guard, runner_token, client_id):
        """Record when a handed input appeared in its thread as a userMessage item."""
        _text(client_id, "client_id")
        def action(db, now):
            ownership = self._ownership(self._runner_state(db), guard, runner_token, now)
            if ownership != "running":
                return {"status": ownership}, False
            row = None
            if client_id.startswith(CLIENT_PREFIX):
                row = db.execute("SELECT client_id,seen_ms FROM hosted_turns WHERE attempt_id=?", (client_id[len(CLIENT_PREFIX):],)).fetchone()
            if row is None or row["client_id"] != client_id:
                return {"status": "unknown"}, False
            if row["seen_ms"] is not None:
                return {"status": "already", "seen_ms": row["seen_ms"]}, False
            db.execute("UPDATE hosted_turns SET seen_ms=? WHERE attempt_id=?", (now, client_id[len(CLIENT_PREFIX):]))
            return {"status": "recorded", "seen_ms": now}, True
        return self._effect(guard, action)

    def end_hosted_turn(self, guard, runner_token, thread_id, turn_id, status, error_code=None, usage=None, observed=True):
        """Finish every open row of one turn; a turn that failed or dropped a steer hands its work back."""
        _thread(thread_id)
        _text(turn_id, "turn_id")
        if not isinstance(status, str) or status not in TURN_STATUSES:
            raise RunnerError("INVALID_ARGUMENT", "A turn ends completed, interrupted, failed or lost")
        if error_code is not None and (status == "completed" or not isinstance(error_code, str)
                                       or not 0 < len(error_code) <= 64 or not error_code.isascii()
                                       or not error_code.replace("_", "").isalnum()):
            raise RunnerError("INVALID_ARGUMENT", "An error code is a bounded codexErrorInfo key on a turn that did not complete")
        counts = _usage(usage)
        def action(db, now):
            ownership = self._ownership(self._runner_state(db), guard, runner_token, now)
            if ownership != "running":
                return {"status": ownership}, False
            ended = self._turn_ended(db, now, thread_id, turn_id, status, error_code, counts, observed)
            return ({"status": "unknown"}, False) if ended is None else (ended, True)
        return self._effect(guard, action)

    def _turn_ended(self, db, now, thread_id, turn_id, status, error_code=None, counts=None, observed=True):
        """Finish every open row of one turn, at now; None when Core lists none."""
        rows = db.execute("SELECT * FROM hosted_turns INDEXED BY hosted_turns_open WHERE thread_id=? AND turn_id=? AND final_status IS NULL "
                          "ORDER BY handed_ms,attempt_id", (thread_id, turn_id)).fetchall()
        if not rows:
            return None
        unseen = any(row["mode"] in UNSEEN_REARM_MODES and row["seen_ms"] is None for row in rows)
        db.execute("UPDATE hosted_turns SET final_status=?,error_code=?,finished_ms=? WHERE thread_id=? AND turn_id=? AND final_status IS NULL",
                   (status, error_code, now, thread_id, turn_id))
        queue_wake.record_turn_end(db, now, {row["recipient_id"] for row in rows})
        builder_wake.record_turn_end(db, rows, now, status, error_code, observed,
                                     self._runner_state(db)["runner_token"])
        if counts:
            # Usage is the turn's, so it lands once: on the first handed row.
            db.execute("UPDATE hosted_turns SET " + ",".join(key + "=?" for key in sorted(counts)) + " WHERE attempt_id=?",
                       [counts[key] for key in sorted(counts)] + [rows[0]["attempt_id"]])
        for row in rows:
            self._refreshes_turn_ended(db, row["attempt_id"], row["recipient_id"], now)
            if row["mode"] == "start":
                uncounted = db.execute("DELETE FROM metadata WHERE key=?",
                                       (UNCOUNTED_START + row["attempt_id"],)).rowcount
                if status != "completed" and not uncounted:
                    self._wake_withdrawn(db, row["recipient_id"])
            if status == "completed":
                work.turn_completed(db, row["attempt_id"], row["recipient_id"], now)
        # The turn, with every hand it took, was one attempt to reach the agent: it settles once (health.py).
        self._turn_settled(db, thread_id, turn_id, status, error_code, now)
        rearmed = False
        for recipient in sorted({row["recipient_id"] for row in rows}):
            self._record_hosted_completion(db, recipient, thread_id, status, now)
            self._recovery_completed(db, recipient, thread_id, turn_id, status if observed else 'lost', unseen, now)
            schedule = db.execute("SELECT * FROM recipient_schedule WHERE recipient_id=?", (recipient,)).fetchone()
            clean = status == "completed" and not unseen
            if clean:
                db.execute("UPDATE recipient_schedule SET retry_count=0 WHERE recipient_id=?", (recipient,))
            head = self._pending_head(db, recipient)
            if schedule["handed_seq"] is None or head is None or head > schedule["handed_seq"]:
                continue
            live = schedule["claim_token"] is not None and schedule["claim_until_ms"] > now
            if clean:
                # The turn ended with work it was handed still pending (it
                # read one page, or left one unanswered): it is named again
                # after the same minute an accepted wake waits, unless newer
                # work already made it due.
                retry = 0
                due = schedule["next_due_ms"] if self._pending_above(db, recipient, schedule["handed_seq"]) else now + delivery.REWAKE_MS
            else:
                retry, delay = _backoff(schedule["retry_count"])
                due = now + delay
            # Work handed back was never read: what named it goes again, parked or not.
            db.execute("UPDATE recipient_schedule SET handed_seq=NULL,retry_count=?,next_due_ms=?,named_seq=CASE WHEN ? THEN named_seq END WHERE recipient_id=?",
                       (retry, schedule["claim_until_ms"] if live else due, clean, recipient))
            rearmed = True
        return {"status": "ended", "final_status": status, "rows": len(rows), "unseen": unseen, "rearmed": rearmed}

    def open_hosted_turns(self, guard, runner_token, thread_ids):
        """The turns of these threads with a handed row not yet finished, from any run; nothing changes."""
        if not isinstance(thread_ids, (list, tuple)) or len(thread_ids) > 1000:
            raise RunnerError("INVALID_ARGUMENT", "Name the hosted threads as a list")
        threads = json.dumps(sorted({_thread(thread) for thread in thread_ids}))
        def action(db, now):
            ownership = self._ownership(self._runner_state(db), guard, runner_token, now)
            if ownership != "running":
                return {"status": ownership}, False
            rows = db.execute("SELECT DISTINCT thread_id,turn_id FROM hosted_turns INDEXED BY hosted_turns_open WHERE thread_id IN (SELECT value FROM json_each(?)) "
                              "AND final_status IS NULL ORDER BY thread_id,turn_id", (threads,)).fetchall()
            return {"status": "ok", "turns": [dict(row) for row in rows]}, False
        return self._effect(guard, action)

    def record_hosted_child(self, guard, runner_token, codex_home, pid, started_at):
        """Record one long-lived app-server child at spawn, before any request is sent to it."""
        _text(codex_home, "codex_home", 4096)
        _bounded(pid, 1, 2147483647, "pid")
        _text(started_at, "started_at", 128)
        def action(db, now):
            ownership = self._ownership(self._runner_state(db), guard, runner_token, now)
            if ownership != "running":
                return {"status": ownership}, False
            child = "hc-" + uuid.uuid4().hex
            db.execute("INSERT INTO hosted_children(id,runner_token,codex_home,pid,started_at,spawned_ms) VALUES (?,?,?,?,?,?)",
                       (child, runner_token, codex_home, pid, started_at, now))
            return {"status": "recorded", "child_id": child}, True
        return self._effect(guard, action)

    def _own_child(self, db, guard, runner_token, now, child_id):
        # A paused runner still records what happened to the children it owns.
        ownership = self._ownership(self._runner_state(db), guard, runner_token, now, allow_expired=True)
        row = db.execute("SELECT * FROM hosted_children WHERE id=?", (child_id,)).fetchone()
        if ownership not in ("running", "paused") or row is None or row["runner_token"] != runner_token:
            return None
        return row

    def hosted_child_ready(self, guard, runner_token, child_id, user_agent):
        """Record the user agent a child reported once its handshake passed."""
        _text(child_id, "child_id")
        _text(user_agent, "user_agent", 1024)
        def action(db, now):
            row = self._own_child(db, guard, runner_token, now, child_id)
            if row is None:
                return {"status": "stale"}, False
            if row["user_agent"] is not None:
                return {"status": "already"}, False
            db.execute("UPDATE hosted_children SET user_agent=? WHERE id=?", (user_agent, child_id))
            return {"status": "recorded"}, True
        return self._effect(guard, action)

    def record_hosted_connector_health(self, guard, runner_token, child_id, actor, destination, missing):
        """Accept the complete connector check from the current, pinned host."""
        from . import route_pins

        _text(child_id, "child_id")
        key, expected, _ = route_pins._request(self, actor, destination)
        try:
            names = hosted_connector_health.validated_names(missing)
        except ValueError as error:
            raise RunnerError("INVALID_ARGUMENT", str(error)) from error

        def action(db, now):
            if self._ownership(self._runner_state(db), guard, runner_token, now) != "running":
                return {"status": "stale"}, False
            child = self._own_child(db, guard, runner_token, now, child_id)
            if (child is None or child["user_agent"] is None or child["exited_ms"] is not None
                    or child["codex_home"] != expected["destination"]["codex_home"]
                    or expected["destination"]["kind"] != route_pins.HOSTED_KIND
                    or route_pins._stored(db, key) != expected):
                return {"status": "stale"}, False
            control = self._hosted_control_read(db, actor) or {}
            if control.get("fault") or control.get("ending"):
                return {"status": "stale"}, False
            changed = hosted_connector_health.record(db, actor, control.get("owner_id"), names, now)
            return {"status": "recorded" if changed else "unchanged"}, changed

        return self._effect(guard, action)

    def record_hosted_quota(self, guard, runner_token, child_id, account, payload=None, partial=False, preserve=()):
        """Accept the default Codex quota from a child this runner still owns."""
        _text(child_id, "child_id")
        if account is not None and (not isinstance(account, str) or re.fullmatch("[0-9a-f]{64}", account) is None):
            raise RunnerError("INVALID_ARGUMENT", "Use the signed-in account fingerprint")
        if type(partial) is not bool or not isinstance(preserve, (list, tuple)) or any(name not in codex_quota.WINDOWS for name in preserve):
            raise RunnerError("INVALID_ARGUMENT", "Name the quota windows to preserve")
        windows = codex_quota.snapshot(payload)
        snapshot_id = None if partial else codex_quota.snapshot_account(payload)

        def action(db, now):
            if self._ownership(self._runner_state(db), guard, runner_token, now) != "running":
                return {"status": "stale"}, False
            row = self._own_child(db, guard, runner_token, now, child_id)
            if row is None or row["user_agent"] is None or row["exited_ms"] is not None:
                return {"status": "stale"}, False
            changed, accepted, invalidated = codex_quota.record(
                db, row["codex_home"], account, windows, now, partial=partial, preserve=preserve, snapshot_id=snapshot_id)
            return {"status": "recorded" if changed else "unchanged", "windows": accepted,
                    "invalidated": invalidated}, changed

        return self._effect(guard, action, content_unchanged=True)

    def end_hosted_child(self, guard, runner_token, child_id, exit_status, cleanup):
        """Record a reaped child's exit once; 'confirmed' means its pipes are closed and it was reaped."""
        _text(child_id, "child_id")
        if type(exit_status) is not int or not -255 <= exit_status <= 255:
            raise RunnerError("INVALID_ARGUMENT", "exit_status is the reaped child's return code")
        if cleanup not in ("confirmed", "unconfirmed"):
            raise RunnerError("INVALID_ARGUMENT", "cleanup is confirmed or unconfirmed")
        def action(db, now):
            row = self._own_child(db, guard, runner_token, now, child_id)
            if row is None:
                return {"status": "stale"}, False
            if row["exited_ms"] is not None:
                return {"status": "already"}, False
            db.execute("UPDATE hosted_children SET exited_ms=?,exit_status=?,cleanup=? WHERE id=?", (now, exit_status, cleanup, child_id))
            return {"status": "recorded"}, True
        return self._effect(guard, action)

    def stop_runner(self, guard, runner_token):
        """A graceful stop says so, and frees the lease at once for the next runner.

        Its end is when wakes last went out: now, or, for a runner whose lease
        had already run out unrenewed, that lease's end, so a hung runner that
        is then stopped has been absent since it stopped answering (health.py)."""
        def action(db, now):
            state = self._runner_state(db)
            ownership = self._ownership(state, guard, runner_token, now, allow_expired=True)
            if ownership != "running":
                return {"status": ownership}, False
            ended = min(now, state["lease_until_ms"]) if state["lease_until_ms"] is not None else now
            db.execute("UPDATE runner_state SET state='stopped',version=version+1,reason_code=NULL,lease_until_ms=?,ended_ms=? WHERE id=1", (now, ended))
            return {"status": "stopped", "ended_ms": ended}, True
        return self._effect(guard, action)

    def record_runner_exit(self, pid, exit_status):
        """What a supervisor saw: the runner process pid exited with exit_status (negative: the signal that ended it).

        Written only while that process is the one Core records as running,
        so a later runner's record is never touched. It needs no guard: the
        process is gone, and a child it left may still hold the guard. Its
        lease ends now, so a restarted runner does not wait one out.

        exit_status None is the server's account: it saw the process end but
        cannot know how (reason "ended"). The supervisor's account of that same
        process may still follow; it names how, keeps when, and is recorded."""
        _bounded(pid, 1, 2147483647, "pid")
        if exit_status is not None and (type(exit_status) is not int or not -255 <= exit_status <= 255):
            raise RunnerError("INVALID_ARGUMENT", "exit_status is the reaped process's return code")
        reason = "ended" if exit_status is None else EXIT_REASONS.get(exit_status, "killed" if exit_status < 0 else "failed")
        from .store import _connect
        try:
            with self._authority.shared() as fence:
                db, _ = request_trace.connect(_connect, 'runner/record_exit', self.path, write=True, fence=fence)
                try:
                    db.execute("BEGIN IMMEDIATE")
                    fence.verify()
                    self._check_instance(db)
                    state, now = self._runner_state(db), delivery._now_ms()
                    seen = state["state"] == "exited" and state["reason_code"] == "ended" and exit_status is not None
                    if (state["state"] != "running" and not seen) or state["runner_pid"] != pid:
                        return {"status": "not_holder", "instance_id": self.instance_id}
                    db.execute("UPDATE runner_state SET state='exited',version=version+1,reason_code=?,lease_until_ms=MIN(lease_until_ms,?),ended_ms=COALESCE(ended_ms,?) WHERE id=1",
                               (reason, now, now))
                    self._health_commit(db, now)
                    try:
                        journal.commit(db, self.path)
                    except sqlite3.Error as error:
                        if not db.in_transaction:
                            raise RunnerError("RUNNER_STORAGE_ERROR", "The runner's exit commit could not be confirmed") from error
                        raise
                    return {"status": "recorded", "reason": reason, "ended_ms": now, "instance_id": self.instance_id}
                finally:
                    try:
                        try:
                            if db.in_transaction:
                                db.rollback()
                        finally:
                            db.close()
                    except (sqlite3.Error, OSError, KeyboardInterrupt) as error:
                        raise RunnerError("RUNNER_STORAGE_ERROR", "The runner's exit cleanup could not be confirmed") from error
        except (sqlite3.Error, OSError) as error:
            if runner_faults.busy(error):
                raise RunnerError("DATABASE_BUSY", "Runner state is busy; the exit was not recorded", retryable=True) from error
            raise RunnerError("RUNNER_STORAGE_ERROR", "The runner's exit could not be confirmed") from error

    def settle_health_due(self, due_ms, *, wiki_offer=None):
        """What the server saw: due_ms, the moment Core kept for what is red to change with no act
        at all (metadata health_due, health.py), has come, and no act came first.

        A hung runner's process lives, so no exit is recorded and it makes no
        more commits; its lease running out is the only sign. A stop that no
        runner follows makes no more commits either. This settles what is red
        then, so the team is told and every open page reads it on this commit.
        It needs no guard and records nothing of the runner's: a runner that
        comes back finds its role lost, as before. Status "settled" when it
        wrote, "unchanged" when nothing was due to change, "early" while
        due_ms has not yet come by Core's clock."""
        _bounded(due_ms, 0, 9223372036854775807, "due_ms")
        from .store import _connect
        from . import owner_wait_notices
        hold = WriteHold()
        try:
            with self._authority.shared() as fence:
                db, _ = request_trace.connect(_connect, 'runner/settle_health_due', self.path, write=True, fence=fence)
                try:
                    now = delivery._now_ms()
                    notice = self._read_owner_wait_notices(db, fence, now) if wiki_offer is None and due_ms <= now else None
                    hold.begin(db)
                    fence.verify()
                    self._check_instance(db)
                    now = delivery._now_ms()
                    advanced_notice = posted_notice = False
                    if notice is not None and due_ms <= now:
                        snapshot, owner_due, drafts = notice
                        if owner_due <= now and owner_wait_notices.deadline(db) == owner_due:
                            # A change to a wait or its audience invalidates the whole draft.
                            # Retry through the same Health clock without projecting under this lock.
                            if self._commit_seq(db) == snapshot:
                                posted_notice = self._publish_owner_wait_notices(db, drafts)
                                owner_wait_notices.schedule(db, now + owner_wait_notices.DAY_MS)
                            else:
                                owner_wait_notices.schedule(db, now + 1000)
                            advanced_notice = True
                    if wiki_offer is None and due_ms > now:
                        status = "early"
                    else:
                        consumed, wiki_posted = self._settle_wiki_done_notice(db, now, wiki_offer)
                        if ((wiki_offer is None or consumed)
                                and self._health_commit(db, now, always=advanced_notice or consumed,
                                                        content_unchanged=consumed and not wiki_posted,
                                                        notice_posted=posted_notice or wiki_posted)):
                            journal.commit(db, self.path)
                            hold.released()
                            status = "settled"
                        else:
                            status = "unchanged"
                    return {"status": status, "instance_id": self.instance_id}
                finally:
                    try:
                        if db.in_transaction:
                            db.rollback()
                            hold.released()
                    finally:
                        try:
                            db.close()
                        finally:
                            hold.publish(self.path, "runner")
        except (sqlite3.Error, OSError) as error:
            if runner_faults.busy(error):
                raise RunnerError("DATABASE_BUSY", "Runner state is busy; what is red was not settled", retryable=True) from error
            raise RunnerError("RUNNER_STORAGE_ERROR", "What is red could not be settled") from error

    def pause_runner(self, guard, runner_token, reason_code, child=None, fault=None):
        """child, for cleanup_failed only: (pid, started_at) of the broker whose
        group cleanup was not confirmed, recorded with the pause itself."""
        if reason_code not in ("cleanup_failed", "route_binding_changed", "storage_failure", "operator_pause"):
            raise RunnerError("INVALID_ARGUMENT", "Use a bounded runner pause reason")
        if fault is not None:
            try:
                fault = runner_faults.validate(fault)
            except ValueError as error:
                raise RunnerError('INVALID_ARGUMENT', 'Use a safe runner diagnostic') from error
        if child is not None:
            if reason_code != "cleanup_failed" or not isinstance(child, tuple) or len(child) != 2:
                raise RunnerError("INVALID_ARGUMENT", "Only a cleanup pause names its child, as (pid, started_at)")
            _bounded(child[0], 1, 2147483647, "pid")
            _text(child[1], "started_at", 128)
        def action(db, now):
            state = self._runner_state(db)
            ownership = self._ownership(state, guard, runner_token, now, allow_expired=True)
            if ownership == "paused":
                return {"status": "paused", "version": state["version"]}, False
            if ownership != "running":
                return {"status": "lost"}, False
            # ended_ms says since when wakes have been paused; the next acquisition clears it.
            db.execute("UPDATE runner_state SET state='paused',version=version+1,reason_code=?,ended_ms=? WHERE id=1", (reason_code, now))
            runner_faults.write(db, fault, state['guard_generation'])
            if child is not None:
                db.execute("UPDATE runner_state SET child_pid=?,child_started_at=? WHERE id=1", child)
            return {"status": "paused", "version": state["version"] + 1}, True
        return self._effect(guard, action)

    def resume_runner(self, guard, expected_pause_version, lease_ms=30000, reason=None, *, seat_templates=None):
        """reason "cleanup_confirmed": the supervisor resumed a cleanup pause once
        it saw the named child's group gone; kept on the running row until the
        next acquisition or pause, so status shows why it is running."""
        _bounded(lease_ms, 1000, 120000, "lease_ms")
        _bounded(expected_pause_version, 1, 9223372036854775807, "expected_pause_version")
        if reason not in (None, "cleanup_confirmed"):
            raise RunnerError("INVALID_ARGUMENT", "Use a bounded resume reason")
        def action(db, now):
            state = self._runner_state(db)
            if state["state"] != "paused" or state["version"] != expected_pause_version:
                raise RunnerError("REVISION_CONFLICT", "The runner pause changed; inspect it before resuming")
            if state["guard_generation"] == guard.generation:
                raise RunnerError("GUARD_NOT_DRAINED", "Close the old guard and acquire a new one after owned cleanup")
            if reason is not None and state["reason_code"] != "cleanup_failed":
                raise RunnerError("REVISION_CONFLICT", "Only a cleanup pause is resumed for its child's group being gone")
            return self._acquire(db, guard, now, lease_ms, reason, seat_templates=seat_templates)
        return self._effect(guard, action)

    def record_runner_child(self, guard, runner_token, claim_token, pid, started_at):
        _bounded(pid, 1, 2147483647, "pid")
        if not isinstance(started_at, str) or not started_at or len(started_at) > 128 or any(ord(c) < 32 for c in started_at):
            raise RunnerError("INVALID_ARGUMENT", "Use a bounded child start identity")
        if not isinstance(claim_token, str):
            raise RunnerError("INVALID_ARGUMENT", "Use a claim token")
        def action(db, now):
            state = self._runner_state(db)
            row = db.execute("SELECT a.runner_token,s.claim_token FROM wake_attempts a JOIN recipient_schedule s ON s.recipient_id=a.recipient_id WHERE a.claim_token=?", (claim_token,)).fetchone()
            if self._ownership(state, guard, runner_token, now, allow_expired=True) != "running" or not row or row["runner_token"] != runner_token or row["claim_token"] != claim_token:
                return {"status": "stale"}, False
            db.execute("UPDATE runner_state SET child_pid=?,child_started_at=?,child_claim_token=? WHERE id=1", (pid, started_at, claim_token))
            return {"status": "recorded"}, True
        return self._effect(guard, action)

    def runner_schedule(self, recipients, *, signal_sender_revision=None, signal_sender_revisions=None,
                        queue_hint=False, source_directory=None):
        """Bounded scheduling facts for the routed recipients, not evidence of runner ownership."""
        from .store import _connect
        routed = _routed(recipients)
        try:
            with self._authority.shared() as fence:
                db, _ = request_trace.connect(_connect, 'runner/schedule', self.path, fence=fence)
                try:
                    db.execute("BEGIN")
                    fence.verify()
                    self._check_instance(db)
                    state = self._runner_state(db)
                    queue_started = state["runner_started_ms"] if queue_hint else None
                    now = delivery._now_ms()
                    restart_skips = [] if queue_hint else None
                    result = {"instance_id": self.instance_id, "state": state["state"],
                              "version": state["version"], "lease_until_ms": state["lease_until_ms"],
                              "next_due_ms": self._next_due(db, now, routed, queue_started_ms=queue_started,
                                                           restart_skips=restart_skips),
                              "hosted_seats": self._seat_schedule(db),
                              "hosted_controls": {agent: self._hosted_control_read(db, agent) for agent in json.loads(routed)}}
                    if source_directory is not None:
                        from .runner_sources import seat_pins
                        result["source_pins"] = seat_pins(db, source_directory)
                    if state["reason_code"] is not None:
                        result["reason_code"] = state["reason_code"]
                    if queue_hint:
                        result.update(checks_watch.schedule(self, db, json.loads(routed)))
                        result['idle_refreshes'] = dict(db.execute(
                            'SELECT r.value,m.value FROM json_each(?) r CROSS JOIN metadata m ON m.key=?||r.value',
                            (routed, IDLE_REFRESH)))
                    if restart_skips:
                        result["restart_skips"] = restart_skips
                    revisions = (signal_sender_revisions if signal_sender_revisions is not None
                                 else {owner_signal.RECIPIENT: signal_sender_revision})
                    senders = owner_signal.matching_senders(self.path, self.instance_id, revisions)
                    if senders:
                        due = owner_signal.next_due(db, now, senders)
                        if due is not None:
                            result["owner_signal_due_ms"] = due
                    return result
                finally:
                    try:
                        db.close()
                    except (sqlite3.Error, OSError) as error:
                        raise RunnerError("RUNNER_STORAGE_ERROR", "Scheduling connection cleanup could not be confirmed") from error
        except (sqlite3.Error, OSError) as error:
            # _connect chains a failed close from the setup error. Such a
            # failure is uncertain even if the close itself says 'busy'.
            if runner_faults.busy(error):
                raise RunnerError("DATABASE_BUSY", "Runner schedule is busy; retry the read", retryable=True) from error
            raise RunnerError("RUNNER_STORAGE_ERROR", "Runner schedule could not be confirmed") from error

    def _owner_signal_actionable(self, db, topic, message, recipient=owner_signal.RECIPIENT):
        if self._closed(db, topic["workspace_id"]) is not None:
            return False
        # A read deliverable can still need acceptance. Only a timer wake
        # follows that wait. Ordinary mentions still require pending delivery.
        if message["snooze_wake"]:
            # The owner may have unfollowed since the timer fired. A preview
            # linked to somebody else's question cannot use its exception.
            if topic["unfollowed"]:
                return self._ask_waits(db, topic, message, recipient)
            return self._snooze_waits(db, topic, message, recipient)
        if message["intent"] == "ask":
            return self._ask_waits(db, topic, message, recipient)
        return db.execute(
            "SELECT 1 FROM deliveries d INDEXED BY ordinary_message_delivery "
            "CROSS JOIN delivery_groups g ON g.id=d.group_id "
            "WHERE d.message_id=? AND d.recipient_id=? AND d.revision=1 AND d.answer_id IS NULL "
            "AND d.state='pending' AND g.active=1",
            (message["id"], recipient),
        ).fetchone() is not None

    def record_checks_poll(self, guard, runner_token, watch, conclusion):
        def action(db, now):
            ownership = self._ownership(self._runner_state(db), guard, runner_token, now)
            if ownership != "running":
                return {"status": ownership}, False
            changed = checks_watch.observed(self, db, watch, conclusion, now)
            return {"status": "recorded" if changed else "stale"}, changed
        return self._effect(guard, action, content_unchanged=True)

    def record_machine_health(self, guard, runner_token, sample, sender_revision=None):
        def action(db, now):
            ownership = self._ownership(self._runner_state(db), guard, runner_token, now)
            if ownership != "running":
                return {"status": ownership}, False
            changed, alerts = machine_health.record(db, now, sample)
            owner_signal.record_machine_alerts(db, alerts, now, db_path=self.path,
                                               instance_id=self.instance_id, sender_revision=sender_revision)
            return {"status": "recorded", "alert": bool(alerts)}, changed
        return self._effect(guard, action, content_unchanged=True)

    def claim_owner_signal(self, guard, runner_token, sender_revision):
        revisions = (sender_revision if isinstance(sender_revision, dict)
                     else {owner_signal.RECIPIENT: sender_revision})

        def action(db, now):
            ownership = self._ownership(self._runner_state(db), guard, runner_token, now)
            if ownership != "running":
                return {"status": ownership}, False
            senders = owner_signal.matching_senders(self.path, self.instance_id, revisions)
            if not senders:
                return {"status": "idle", "batch": None}, False

            def actionable(topic, message, recipient):
                return self._owner_signal_actionable(db, topic, message, recipient)
            batch, changed = owner_signal.claim(db, now, senders, actionable)
            return {"status": "claimed" if batch else "idle", "batch": batch}, changed
        return self._effect(guard, action)

    def authorize_owner_signal_start(self, batch_id, attempt, origin, script, sender_revision, take_fence,
                                     *, recipient=owner_signal.RECIPIENT):
        """Authorize and fence a local detached attempt in one database snapshot."""
        from .store import _connect
        with self._authority.shared() as authority:
            db, _ = request_trace.connect(_connect, 'runner/authorize_owner_signal_start', self.path, write=True, fence=authority)
            try:
                # Reserve the writer slot through the filesystem fence. No
                # revoke, edit or answer can commit between the check and start.
                db.execute("BEGIN IMMEDIATE")
                authority.verify()
                self._check_instance(db)

                sender = owner_signal.matching_sender(self.path, self.instance_id, sender_revision, recipient=recipient)
                if sender is None or (sender.origin, sender.script) != (origin, script):
                    return take_fence(), None

                def actionable(topic, message):
                    return self._owner_signal_actionable(db, topic, message, recipient)

                cutoff = owner_signal.notice_cutoff(sender, delivery._now_ms())
                body = owner_signal.startable_body(db, batch_id, attempt, sender, actionable, cutoff,
                                                   recipient=recipient)
                return take_fence(), body
            finally:
                db.close()

    def finish_owner_signal(self, guard, runner_token, batch_id, attempt, outcome):
        def action(db, now):
            ownership = self._ownership(self._runner_state(db), guard, runner_token, now)
            if ownership != "running":
                return {"status": ownership}, False
            changed = owner_signal.finish(db, now, batch_id, attempt, outcome)
            return {"status": "recorded" if changed else "stale"}, changed
        return self._effect(guard, action)

    def runner_status(self):
        from .store import _connect
        with self._authority.shared() as fence:
            db, _ = request_trace.connect(_connect, 'runner/status', self.path, fence=fence)
            try:
                db.execute("BEGIN")
                fence.verify()
                self._check_instance(db)
                result = self._runner_facts(db)
                now = delivery._now_ms()
                result.update(instance_id=self.instance_id, next_due_ms=self._next_due(db, now))
                result["due_count"] = db.execute("SELECT count(*) FROM recipient_schedule WHERE enabled=1 AND pending_count>0 AND next_due_ms<=? AND " + ANSWERING, (delivery._now_ms(),)).fetchone()[0]
                row = db.execute("SELECT a.id AS attempt_id,a.recipient_id,a.lease_until_ms FROM recipient_schedule s INDEXED BY active_claim_end JOIN wake_attempts a ON a.claim_token=s.claim_token WHERE s.claim_token IS NOT NULL AND s.claim_until_ms>? ORDER BY s.claim_until_ms LIMIT 1", (delivery._now_ms(),)).fetchone()
                result["claim"] = dict(row) if row else None
                return result
            finally:
                db.close()
