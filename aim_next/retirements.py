from __future__ import annotations

"""Durable retirement records and delivery attribution."""

RETIREMENT_UP = [
    "CREATE TABLE retirements ("
    "id TEXT PRIMARY KEY NOT NULL, "
    "actor_id TEXT NOT NULL REFERENCES actors(id), "
    "retired_ms INTEGER NOT NULL, "
    "retired_by TEXT NOT NULL REFERENCES actors(id), "
    "scope TEXT NOT NULL CHECK(scope='instance'), "
    "handoff_to TEXT REFERENCES actors(id) CHECK(handoff_to<>actor_id))",
    "CREATE INDEX retirements_actor_time ON retirements(actor_id,retired_ms)",
    "ALTER TABLE deliveries ADD COLUMN retirement_id TEXT REFERENCES retirements(id)",
]

RETIREMENT_DOWN = (
    "ALTER TABLE deliveries DROP COLUMN retirement_id",
    "DROP TABLE retirements",
)

RETIREMENT_OCCUPIED = (
    "SELECT EXISTS (SELECT 1 FROM retirements) "
    "OR EXISTS (SELECT 1 FROM deliveries WHERE retirement_id IS NOT NULL)"
)
