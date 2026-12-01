"""The command journal's optional Core timestamp."""

from .contract import _json

OPERATION_TIME_UP = [
    "ALTER TABLE operations ADD COLUMN recorded_ms INTEGER",
    "CREATE INDEX operations_recorded ON operations(recorded_ms) WHERE recorded_ms IS NOT NULL",
]
OPERATION_TIME_DOWN = ("DROP INDEX operations_recorded", "ALTER TABLE operations DROP COLUMN recorded_ms")
OPERATION_TIME_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM operations WHERE recorded_ms IS NOT NULL)"


def record_operation(db, actor, operation, fingerprint, kind, receipt, ms):
    db.execute("INSERT INTO operations(actor_id,id,fingerprint,kind,outcome,recorded_ms) VALUES (?,?,?,?,?,?)",
               (actor, operation, fingerprint, kind, _json(receipt), ms))
