from __future__ import annotations

from contextlib import contextmanager
from datetime import datetime, timezone
import hashlib
import json
import re
import uuid

from . import message_edit, removal
from .authority import AuthorityError
from .contract import LIMITS, Refusal, StoreError, _identifier, _json, _revision
from .delivery import _now_ms
from .health import HEALTH_ACTOR
from .validation import _command_envelope


SCHEDULE_UP = [
    "CREATE TABLE schedule_definitions (id TEXT PRIMARY KEY NOT NULL, owner_id TEXT NOT NULL REFERENCES actors(id))",
    "CREATE TABLE schedule_revisions (schedule_id TEXT NOT NULL REFERENCES schedule_definitions(id), "
    "revision INTEGER NOT NULL CHECK(revision>0), registered_ms INTEGER NOT NULL, due_ms INTEGER NOT NULL, "
    "definition TEXT NOT NULL, PRIMARY KEY(schedule_id,revision))",
    "CREATE TABLE schedule_runs (id TEXT PRIMARY KEY NOT NULL, schedule_id TEXT NOT NULL, "
    "schedule_revision INTEGER NOT NULL, logical_slot TEXT NOT NULL, UNIQUE(schedule_id,logical_slot), "
    "FOREIGN KEY(schedule_id,schedule_revision) REFERENCES schedule_revisions(schedule_id,revision))",
    "CREATE TRIGGER keep_schedule_revision_update BEFORE UPDATE ON schedule_revisions "
    "BEGIN SELECT RAISE(ABORT,'immutable schedule revision'); END",
    "CREATE TRIGGER keep_schedule_revision_delete BEFORE DELETE ON schedule_revisions "
    "BEGIN SELECT RAISE(ABORT,'immutable schedule revision'); END",
]
SCHEDULE_DOWN = ["DROP TABLE schedule_runs", "DROP TABLE schedule_revisions", "DROP TABLE schedule_definitions"]
SCHEDULE_OCCUPIED = ("SELECT EXISTS (SELECT 1 FROM schedule_definitions) OR "
                     "EXISTS (SELECT 1 FROM schedule_revisions) OR EXISTS (SELECT 1 FROM schedule_runs)")

_FIELDS = {"active", "timing", "agent_id", "source_ref", "prompt_ref", "config_ref", "reply_target"}
_RUN_INPUTS = ("agent_id", "source_ref", "prompt_ref", "config_ref", "reply_target")
_ONCE_SLOT = "once"
_TIMESTAMP = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}"
                        r"(?:\.[0-9]{1,3})?(?:Z|[+-](?:[01][0-9]|2[0-3]):[0-5][0-9])")
_EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)


def _one_time_due(timing):
    if isinstance(timing, dict) and set(timing) == {"kind", "at"} and timing["kind"] == "once":
        timestamp = timing["at"]
        if isinstance(timestamp, str) and _TIMESTAMP.fullmatch(timestamp) and not timestamp.endswith("-00:00"):
            try:
                moment = datetime.fromisoformat(timestamp.replace("Z", "+00:00")).astimezone(timezone.utc)
                delta = moment - _EPOCH
                return (delta.days * 86400 + delta.seconds) * 1000 + delta.microseconds // 1000
            except (ValueError, OverflowError):
                pass
    raise Refusal("INVALID_ARGUMENT", "Use a one-time timestamp with seconds and a known UTC offset")


def _exact_revision(value):
    return type(value) is int and 1 <= value <= 9223372036854775807


@contextmanager
def _reading_pin(field):
    try:
        yield
    except Refusal as error:
        raise Refusal(error.code, error.message, error.current_versions, error.recorded,
                      details={**(error.details or {}), "pin": field}) from error


class ScheduleDefinitions:
    def _schedule_owner(self, db, actor, schedule_id, creating=False):
        row = db.execute("SELECT owner_id FROM schedule_definitions WHERE id=?", (schedule_id,)).fetchone()
        if (not row and not creating) or (row and row["owner_id"] != actor):
            raise Refusal("FORBIDDEN", "No readable schedule definition")
        return row

    def _schedule_row(self, db, schedule_id, revision):
        if revision is None:
            row = db.execute("SELECT * FROM schedule_revisions WHERE schedule_id=? ORDER BY revision DESC LIMIT 1",
                             (schedule_id,)).fetchone()
        else:
            row = db.execute("SELECT * FROM schedule_revisions WHERE schedule_id=? AND revision=?",
                             (schedule_id, revision)).fetchone()
        if row is None:
            raise Refusal("FORBIDDEN", "No readable schedule definition")
        return row

    def _schedule_source(self, db, readers, ref, now):
        if (not isinstance(ref, dict) or set(ref) != {"kind", "id", "revision"}
                or ref["kind"] not in ("message", "memory") or not _exact_revision(ref["revision"])):
            raise Refusal("INVALID_ARGUMENT", "Use an exact message or Notebook revision")
        if ref["kind"] == "memory":
            for reader in readers:
                item = self._memory_ref(db, reader, ref)
            if db.execute("SELECT draft FROM memory_revisions WHERE item_id=? AND revision=?",
                          (item["id"], item["current_revision"])).fetchone()[0]:
                raise Refusal("FORBIDDEN", "No readable Notebook revision")
            return None

        for reader in readers:
            message = self._message_access(db, reader, ref["id"])
        if removal.value(db, message["id"]):
            raise Refusal("FORBIDDEN", "No readable source")
        if message_edit.is_held(db, message["id"], now):
            raise message_edit.held_refusal(message["id"])
        if ref["revision"] != 1 and not db.execute(
                "SELECT 1 FROM message_revisions WHERE message_id=? AND revision=?",
                (message["id"], ref["revision"])).fetchone():
            raise Refusal("FORBIDDEN", "No readable message revision")
        return message

    def _schedule_reach(self, db, actor, definition, now):
        with _reading_pin("agent_id"):
            agent = self._actor(db, definition.get("agent_id"))
            if agent["kind"] != "agent":
                raise Refusal("INVALID_ARGUMENT", "Choose an enabled agent for this definition")
        readers = tuple(dict.fromkeys((actor, agent["id"])))
        for field in ("source_ref", "prompt_ref", "config_ref"):
            with _reading_pin(field):
                self._schedule_source(db, readers, definition.get(field), now)

        with _reading_pin("reply_target"):
            target = definition.get("reply_target")
            if not isinstance(target, dict) or set(target) != {"topic_id", "message_ref"}:
                raise Refusal("INVALID_ARGUMENT", "Name the reply topic and its exact message or null")
            for reader in readers:
                self._topic(db, reader, target["topic_id"])
            if target["message_ref"] is not None:
                parent = self._schedule_source(db, readers, target["message_ref"], now)
                if parent is None or parent["topic_id"] != target["topic_id"]:
                    raise Refusal("INVALID_REPLY", "The reply message must belong to the destination topic")

    def _pin_due_schedule(self, actor, schedule_id, schedule_revision):
        """Check and pin one slot in a single bound transaction."""
        _identifier(schedule_id, "schedule_id")
        if not _exact_revision(schedule_revision):
            raise Refusal("INVALID_ARGUMENT", "Choose an exact positive schedule revision")
        result = None

        def write(db):
            nonlocal result
            self._actor(db, actor)
            self._schedule_owner(db, actor, schedule_id)
            run = db.execute("SELECT id,schedule_revision FROM schedule_runs WHERE schedule_id=? AND logical_slot=?",
                             (schedule_id, _ONCE_SLOT)).fetchone()
            row = self._schedule_row(db, schedule_id, run["schedule_revision"] if run else None)
            if schedule_revision != row["revision"]:
                message = ("The one-time slot is already pinned to a different schedule revision" if run
                           else "The schedule revision changed before this slot was pinned")
                raise Refusal("REVISION_CONFLICT", message, {"schedule_revision": row["revision"]})
            now = _now_ms()
            if run is None and now < row["due_ms"]:
                return False

            definition = json.loads(row["definition"])
            self._schedule_reach(db, actor, definition, now)
            run_id = run["id"] if run else "run-" + uuid.uuid4().hex
            result = {field: definition[field] for field in _RUN_INPUTS}
            result.update(run_id=run_id, logical_slot=_ONCE_SLOT, schedule_id=schedule_id,
                          schedule_revision=row["revision"], due_ms=row["due_ms"])
            if run is not None:
                return False
            db.execute("INSERT INTO schedule_runs (id,schedule_id,schedule_revision,logical_slot) VALUES (?,?,?,?)",
                       (run_id, schedule_id, row["revision"], _ONCE_SLOT))
            return True

        self._operator_write(write, "pinned", "schedule run")
        return result

    def _deliver_schedule_run(self, actor, schedule_id, schedule_revision):
        """Commit or reconcile the scheduled notice for a private Core run."""
        _identifier(schedule_id, "schedule_id")
        if not _exact_revision(schedule_revision):
            raise Refusal("INVALID_ARGUMENT", "Choose an exact positive schedule revision")
        receipt = None

        def write(db):
            nonlocal receipt
            self._actor(db, actor)
            self._schedule_owner(db, actor, schedule_id)
            run = db.execute("SELECT id,schedule_revision FROM schedule_runs WHERE schedule_id=? AND logical_slot=?",
                             (schedule_id, _ONCE_SLOT)).fetchone()
            if run is None:
                raise Refusal("FORBIDDEN", "No readable scheduled run")
            if run["schedule_revision"] != schedule_revision:
                raise Refusal("REVISION_CONFLICT", "The one-time slot is pinned to a different schedule revision",
                              {"schedule_revision": run["schedule_revision"]})
            run_id = run["id"]
            operation = "schedule-send:" + run_id
            envelope = {"v": 1, "instance_id": self.instance_id, "kind": "schedule.deliver",
                        "operation_id": operation, "target": {"run_id": run_id}}
            fingerprint = hashlib.sha256(_json(envelope).encode("utf-8")).hexdigest()
            previous = db.execute("SELECT fingerprint,outcome FROM operations WHERE actor_id=? AND id=?",
                                  (HEALTH_ACTOR, operation)).fetchone()
            if previous is not None:
                if previous["fingerprint"] != fingerprint:
                    raise Refusal("OPERATION_PAYLOAD_MISMATCH", "The scheduled send already names a different operation")
                receipt = json.loads(previous["outcome"])
                return False

            row = self._schedule_row(db, schedule_id, run["schedule_revision"])
            definition = json.loads(row["definition"])
            self._schedule_reach(db, actor, definition, _now_ms())
            topic_id = definition["reply_target"]["topic_id"]
            topic = self._topic(db, actor, topic_id)
            self._refuse_if_closed(db, actor, topic["workspace_id"])
            if not self._health_author(db):
                raise Refusal("SYSTEM_AUTHOR_UNAVAILABLE", "The Theseus author is unavailable")

            agent = definition["agent_id"]
            snapshot = {"body": "Scheduled run `%s`." % run_id, "intent": "tell",
                        "attachments": [], "quotes": [], "addressees": [agent]}
            # The addressed delivery is work. Ordinary subscribers receive a settled notice.
            result, affected = self._publish(db, HEALTH_ACTOR, operation, topic_id, snapshot,
                                             topic=topic, record_only=True)
            message_id = result["message_id"]
            delivery = db.execute("SELECT id,state FROM deliveries WHERE message_id=? AND recipient_id=? AND revision=1",
                                  (message_id, agent)).fetchone()
            if delivery is None or delivery["state"] != "pending":
                raise StoreError("The scheduled notice did not queue its addressed delivery")
            receipt = self._receipt(envelope, "committed", True,
                                    {"run_id": run_id, "message_id": message_id, "delivery_id": delivery["id"]}, affected)
            db.execute("INSERT INTO operations (actor_id,id,fingerprint,kind,outcome) VALUES (?,?,?,?,?)",
                       (HEALTH_ACTOR, operation, fingerprint, envelope["kind"], _json(receipt)))
            return True

        self._operator_write(write, "delivered", "scheduled delivery")
        return receipt

    def _schedule_completion_evidence(self, db, readers, args, definition, now):
        disposition = args["disposition"]
        if disposition not in ("published", "partial", "failed"):
            raise Refusal("INVALID_ARGUMENT", "Choose published, partial or failed")
        coverage = args["source_coverage"]
        if (not isinstance(coverage, dict) or set(coverage) != {"source_ref", "status"}
                or _json(coverage["source_ref"]) != _json(definition["source_ref"])
                or coverage["status"] not in ("covered", "omitted")):
            raise Refusal("INVALID_ARGUMENT", "Record coverage of the exact pinned source")
        failure = args["failure"]
        if disposition == "published":
            if failure is not None or not args["outputs"] or coverage["status"] != "covered":
                raise Refusal("INVALID_ARGUMENT", "Published completion requires outputs and coverage of the pinned source")
            evidence = []
        else:
            if (not isinstance(failure, dict) or set(failure) != {"reason", "evidence"}
                    or not isinstance(failure["reason"], str) or not failure["reason"].strip()
                    or len(failure["reason"].encode("utf-8")) > LIMITS["summary_utf8_bytes"]):
                raise Refusal("INVALID_ARGUMENT", "Partial or failed completion requires a bounded failure reason and evidence list")
            evidence = failure["evidence"]
        for field, refs in (("outputs", args["outputs"]), ("failure.evidence", evidence)):
            with _reading_pin(field):
                if not isinstance(refs, list) or len(refs) > LIMITS["memory_references"]:
                    raise Refusal("INVALID_ARGUMENT", "Supply a bounded list of exact references")
                for ref in refs:
                    self._schedule_source(db, readers, ref, now)

    def _complete_schedule_run(self, actor, envelope):
        """Record terminal completion through the fixture-only Core entry point."""
        if not isinstance(envelope, dict) or envelope.get("instance_id") != self.instance_id:
            raise Refusal("INSTANCE_MISMATCH", "Completion belongs to another instance")
        envelope = _command_envelope(envelope)
        target, expected, args = envelope["target"], envelope["expected"], envelope["args"]
        if (envelope["kind"] != "schedule.complete" or set(target) != {"run_id"}
                or set(expected) != {"authority", "run_revision"}
                or set(args) != {"disposition", "outputs", "source_coverage", "failure"}):
            raise Refusal("INVALID_ARGUMENT", "Name one completed run, its expected revision and terminal evidence")
        run_id = _identifier(target["run_id"], "run_id")
        operation = "schedule-complete:" + run_id
        if envelope["operation_id"] != operation:
            raise Refusal("INVALID_ARGUMENT", "Use the fixed completion operation ID for this run")
        binding = self.binding
        if expected["authority"] != {key: binding[key] for key in ("authority_id", "authority_epoch")}:
            raise AuthorityError("AUTHORITY_CHANGED", "This completion belongs to another authority epoch")
        fingerprint = hashlib.sha256(_json(envelope).encode("utf-8")).hexdigest()
        receipt = None

        def write(db):
            nonlocal receipt
            agent = self._actor(db, actor)
            run = db.execute("SELECT r.schedule_id,r.schedule_revision,d.owner_id,s.definition "
                             "FROM schedule_runs r JOIN schedule_definitions d ON d.id=r.schedule_id "
                             "JOIN schedule_revisions s ON s.schedule_id=r.schedule_id AND s.revision=r.schedule_revision "
                             "WHERE r.id=?", (run_id,)).fetchone()
            definition = json.loads(run["definition"]) if run is not None else {}
            if agent["kind"] != "agent" or definition.get("agent_id") != actor:
                raise Refusal("FORBIDDEN", "No scheduled run you can complete")
            previous = db.execute("SELECT fingerprint,outcome FROM operations WHERE actor_id=? AND id=?",
                                  (HEALTH_ACTOR, operation)).fetchone()
            if previous is not None:
                if previous["fingerprint"] != fingerprint:
                    raise Refusal("OPERATION_PAYLOAD_MISMATCH", "The run already has a different terminal receipt",
                                  {"run_revision": 2})
                receipt = json.loads(previous["outcome"])
                return False

            _revision(expected, "run_revision", 1)
            sent = db.execute("SELECT 1 FROM operations WHERE actor_id=? AND id=? AND kind='schedule.deliver'",
                              (HEALTH_ACTOR, "schedule-send:" + run_id)).fetchone()
            if sent is None:
                raise Refusal("RUN_NOT_DELIVERED", "The scheduled run has no committed delivery")
            now = _now_ms()
            self._schedule_completion_evidence(db, (actor, run["owner_id"]), args, definition, now)
            result = dict(args, run_id=run_id, run_revision=2, schedule_id=run["schedule_id"],
                          schedule_revision=run["schedule_revision"], agent_id=actor, completed_ms=now)
            receipt = self._receipt(envelope, "committed", True, result)
            db.execute("INSERT INTO operations (actor_id,id,fingerprint,kind,outcome) VALUES (?,?,?,?,?)",
                       (HEALTH_ACTOR, operation, fingerprint, envelope["kind"], _json(receipt)))
            return True

        self._operator_write(write, "completed", "schedule completion")
        return receipt

    def _record_recurrence_plan(self, actor, envelope):
        """Record a recurrence audit through the fixture-only Core entry point."""
        from .schedule_timing import plan_recurrence

        if not isinstance(envelope, dict) or envelope.get("instance_id") != self.instance_id:
            raise Refusal("INSTANCE_MISMATCH", "The recurrence audit belongs to another instance")
        envelope = _command_envelope(envelope)
        target, expected, args = envelope["target"], envelope["expected"], envelope["args"]
        if (envelope["kind"] != "schedule.plan" or set(target) != {"recurrence_id"}
                or set(expected) != {"authority"} or set(args) != {"timing", "after_ms", "through_ms"}):
            raise Refusal("INVALID_ARGUMENT", "Name one recurrence and its exact timing and planning window")
        recurrence_id = _identifier(target["recurrence_id"], "recurrence_id")
        binding = self.binding
        if expected["authority"] != {key: binding[key] for key in ("authority_id", "authority_epoch")}:
            raise AuthorityError("AUTHORITY_CHANGED", "This recurrence audit belongs to another authority epoch")
        _identifier(actor, "actor")
        identity = _json([actor, envelope["operation_id"]]).encode("utf-8")
        journal_id = "schedule-plan:" + hashlib.sha256(identity).hexdigest()
        fingerprint = hashlib.sha256(_json(envelope).encode("utf-8")).hexdigest()
        plan = receipt = None

        def write(db):
            nonlocal receipt
            self._actor(db, actor)
            previous = db.execute("SELECT fingerprint,outcome FROM operations WHERE actor_id=? AND id=?",
                                  (HEALTH_ACTOR, journal_id)).fetchone()
            if previous is not None:
                if previous["fingerprint"] != fingerprint:
                    raise Refusal("OPERATION_PAYLOAD_MISMATCH", "This recurrence audit already names a different plan")
                receipt = json.loads(previous["outcome"])
                return False
            if plan is None:
                return False
            if not self._health_author(db):
                raise Refusal("SYSTEM_AUTHOR_UNAVAILABLE", "The Theseus author is unavailable")
            receipt = self._receipt(envelope, "committed", True, dict(plan, recurrence_id=recurrence_id, actor_id=actor))
            db.execute("INSERT INTO operations (actor_id,id,fingerprint,kind,outcome) VALUES (?,?,?,?,?)",
                       (HEALTH_ACTOR, journal_id, fingerprint, envelope["kind"], _json(receipt)))
            return True

        self._operator_write(write, "recorded", "recurrence audit")
        if receipt is None:
            # A long IANA calendar window never holds the SQLite write lock.
            plan = plan_recurrence(args["timing"], args["after_ms"], args["through_ms"])
            self._operator_write(write, "recorded", "recurrence audit")
        return receipt

    def _command_schedule_save(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        if set(target) != {"schedule_id"} or set(args) != _FIELDS or args["active"] is not False:
            raise Refusal("INVALID_ARGUMENT", "Name one schedule and supply its inactive definition")
        schedule_id = _identifier(target["schedule_id"], "schedule_id")
        existing = self._schedule_owner(db, actor, schedule_id, creating=True)
        current = db.execute("SELECT coalesce(max(revision),0) FROM schedule_revisions WHERE schedule_id=?",
                             (schedule_id,)).fetchone()[0]
        _revision(envelope["expected"], "schedule_revision", current)
        due = _one_time_due(args["timing"])
        now = _now_ms()
        self._schedule_reach(db, actor, args, now)
        if not existing:
            db.execute("INSERT INTO schedule_definitions (id,owner_id) VALUES (?,?)", (schedule_id, actor))
        revision = current + 1
        db.execute("INSERT INTO schedule_revisions (schedule_id,revision,registered_ms,due_ms,definition) VALUES (?,?,?,?,?)",
                   (schedule_id, revision, now, due, _json(args)))
        return {"schedule_id": schedule_id, "schedule_revision": revision, "due_ms": due}, [
            {"kind": "schedule", "id": schedule_id, "version": revision}]

    def _view_schedule_definition(self, db, actor, args):
        schedule_id = _identifier(args.get("schedule_id"), "schedule_id")
        self._schedule_owner(db, actor, schedule_id)
        revision = args.get("schedule_revision")
        if "schedule_revision" in args and not _exact_revision(revision):
            raise Refusal("INVALID_ARGUMENT", "Choose an exact positive schedule revision")
        row = self._schedule_row(db, schedule_id, revision)
        definition = json.loads(row["definition"])
        self._schedule_reach(db, actor, definition, _now_ms())
        return dict(definition, instance_id=self.instance_id, schedule_id=schedule_id,
                    schedule_revision=row["revision"], registered_ms=row["registered_ms"], due_ms=row["due_ms"])
