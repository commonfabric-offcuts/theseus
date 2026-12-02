from __future__ import annotations

"""The command journal's optional Core timestamp."""

from .contract import _json

OPERATION_TIME_UP = [
    "ALTER TABLE operations ADD COLUMN recorded_ms INTEGER",
    "CREATE INDEX operations_recorded ON operations(recorded_ms) WHERE recorded_ms IS NOT NULL",
]
OPERATION_TIME_DOWN = ("DROP INDEX operations_recorded", "ALTER TABLE operations DROP COLUMN recorded_ms")
OPERATION_TIME_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM operations WHERE recorded_ms IS NOT NULL)"
OPERATION_ACTOR_TIME_UP = ["CREATE INDEX operations_actor_recorded ON operations(actor_id, recorded_ms)"]
OPERATION_ACTOR_TIME_DOWN = ("DROP INDEX operations_actor_recorded",)


def record_operation(db, actor, operation, fingerprint, kind, receipt, ms, *, writer=None):
    if writer is not None:
        db.execute("INSERT INTO operations(actor_id,id,fingerprint,kind,outcome,recorded_ms,writer_id) VALUES (?,?,?,?,?,?,?)",
                   (actor, operation, fingerprint, kind, _json(receipt), ms, writer))
        return
    db.execute("INSERT INTO operations(actor_id,id,fingerprint,kind,outcome,recorded_ms) VALUES (?,?,?,?,?,?)",
               (actor, operation, fingerprint, kind, _json(receipt), ms))
