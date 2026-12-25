from __future__ import annotations

"""Command fingerprints, stored receipts and optional Core timestamps."""

import hashlib
import json

from .contract import _identifier, _json

OPERATION_TIME_UP = [
    "ALTER TABLE operations ADD COLUMN recorded_ms INTEGER",
    "CREATE INDEX operations_recorded ON operations(recorded_ms) WHERE recorded_ms IS NOT NULL",
]
OPERATION_TIME_DOWN = ("DROP INDEX operations_recorded", "ALTER TABLE operations DROP COLUMN recorded_ms")
OPERATION_TIME_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM operations WHERE recorded_ms IS NOT NULL)"
OPERATION_ACTOR_TIME_UP = ["CREATE INDEX operations_actor_recorded ON operations(actor_id, recorded_ms)"]
OPERATION_ACTOR_TIME_DOWN = ("DROP INDEX operations_actor_recorded",)


# Neither a Run nor a consent prompt is an authored answer. Check the
# operation by primary key, independent of the displayed words.
_ACTION_NOTICE = ("EXISTS (SELECT 1 FROM operations op WHERE op.actor_id={m}.author_id "
                  "AND op.id={m}.operation_id AND op.kind IN ('action.run','action.confirm'))")
NOT_RUN_NOTICE = "NOT " + _ACTION_NOTICE


def generated_action_notice(db, message_id):
    return db.execute("SELECT 1 FROM messages m WHERE m.id=? AND " + _ACTION_NOTICE.format(m="m"),
                      (message_id,)).fetchone() is not None


def run_notice(db, message_id):
    return db.execute("SELECT m.addressees,m.reply_to FROM messages m JOIN operations op ON op.actor_id=m.author_id "
                      "AND op.id=m.operation_id WHERE m.id=? AND op.kind='action.run'", (message_id,)).fetchone()


def confirmation_notice(db, ask_id):
    return db.execute("SELECT m.id,m.topic_id,m.seq,m.author_id,m.addressees,m.private_to "
                      "FROM messages m JOIN operations op ON op.actor_id=m.author_id AND op.id=m.operation_id "
                      "WHERE m.id=? AND op.kind='action.confirm' AND m.intent='ask' AND m.private_to IS NULL",
                      (ask_id,)).fetchone()


def spent_confirmation(db, ask_id):
    # Retracting an answer or reversing a thumb must not rearm an old slot.
    return db.execute("SELECT 1 FROM messages m JOIN operations op ON op.actor_id=m.author_id "
                      "AND op.id=m.operation_id WHERE m.id=? AND op.kind='action.confirm' "
                      "AND NOT EXISTS (SELECT 1 FROM metadata WHERE key='action-confirm:'||m.id)",
                      (ask_id,)).fetchone() is not None


def operation_fingerprint(envelope):
    return hashlib.sha256(_json(envelope).encode("utf-8")).hexdigest()


def record_operation(db, actor, operation, fingerprint, kind, receipt, ms, *, writer=None):
    if writer is not None:
        db.execute("INSERT INTO operations(actor_id,id,fingerprint,kind,outcome,recorded_ms,writer_id) VALUES (?,?,?,?,?,?,?)",
                   (actor, operation, fingerprint, kind, _json(receipt), ms, writer))
        return
    db.execute("INSERT INTO operations(actor_id,id,fingerprint,kind,outcome,recorded_ms) VALUES (?,?,?,?,?,?)",
               (actor, operation, fingerprint, kind, _json(receipt), ms))


def committed_result(db, actor, operation, kind):
    row = db.execute("SELECT outcome FROM operations WHERE actor_id=? AND id=? AND kind=?",
                     (actor, _identifier(operation, "operation_id"), kind)).fetchone()
    receipt = json.loads(row["outcome"]) if row else {}
    return (receipt.get("result") or {}) if receipt.get("status") == "committed" else {}
