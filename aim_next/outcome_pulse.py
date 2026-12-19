from __future__ import annotations

"""Append-only storage for the outcome-wide Pulse."""


OUTCOME_PULSE_UP = [
    "CREATE TABLE outcome_pulses (workspace_id TEXT NOT NULL REFERENCES workspaces(id), "
    "revision INTEGER NOT NULL CHECK(revision>0), headline TEXT NOT NULL, moves TEXT NOT NULL, "
    "writer_id TEXT NOT NULL REFERENCES actors(id), written_ms INTEGER NOT NULL, operation_id TEXT NOT NULL, "
    "PRIMARY KEY(workspace_id,revision), UNIQUE(writer_id,operation_id)) WITHOUT ROWID",
    "CREATE TRIGGER immutable_outcome_pulse_update BEFORE UPDATE ON outcome_pulses "
    "BEGIN SELECT RAISE(ABORT,'immutable outcome pulse'); END",
    "CREATE TRIGGER immutable_outcome_pulse_delete BEFORE DELETE ON outcome_pulses "
    "BEGIN SELECT RAISE(ABORT,'immutable outcome pulse'); END",
    # Guard both unique keys because REPLACE can bypass the delete trigger.
    "CREATE TRIGGER immutable_outcome_pulse_replace BEFORE INSERT ON outcome_pulses "
    "WHEN EXISTS (SELECT 1 FROM outcome_pulses WHERE workspace_id=NEW.workspace_id AND revision=NEW.revision) "
    "OR EXISTS (SELECT 1 FROM outcome_pulses WHERE writer_id=NEW.writer_id AND operation_id=NEW.operation_id) "
    "BEGIN SELECT RAISE(ABORT,'immutable outcome pulse'); END",
]
OUTCOME_PULSE_DOWN = ["DROP TABLE outcome_pulses"]
OUTCOME_PULSE_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM outcome_pulses)"
