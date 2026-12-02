from __future__ import annotations

import unittest
from unittest.mock import patch

from aim_next.migrations import MigrationError, migrate
import test_store as fixtures
from tests.historical_fixture import OPERATION_ACTOR_TIME_VERSIONS, untimed_operation_fixture
from tests.migration_fixtures import schema


INDEX = "operations_actor_recorded"
BEFORE, AFTER = OPERATION_ACTOR_TIME_VERSIONS
LATEST = ("SELECT recorded_ms FROM operations WHERE actor_id=? AND recorded_ms IS NOT NULL "
          "ORDER BY recorded_ms DESC LIMIT 1")


class OperationActorTimeCase(unittest.TestCase):
    setUp = fixtures.StoreCase.setUp
    command = fixtures.StoreCase.command
    sql = fixtures.StoreCase.sql

    def write(self, op, actor, ms, *, team=()):
        with patch("aim_next.delivery._now_ms", return_value=ms):
            return self.command("workspace.create", {"id": op, "title": op, "team": list(team)}, actor=actor, op=op)

    def move_to(self, version):
        return migrate(self.path, "test-instance", self.binding, version)

    def operation_rows(self):
        return self.sql("SELECT rowid,* FROM operations ORDER BY rowid")

    def test_fresh_schema_indexes_each_actor_and_includes_recorded_refusals(self):
        self.assertEqual([row[2] for row in self.sql("PRAGMA index_info(operations_actor_recorded)")],
                         ["actor_id", "recorded_ms"])
        self.assertEqual(self.write("older", "agent-b", 100)["status"], "committed")
        untimed_operation_fixture(self.path)
        self.assertEqual(self.write("owner-act", "owner", 200)["status"], "committed")
        refusal = self.write("owner-refusal", "owner", 250, team=("missing",))
        self.assertEqual((refusal["status"], refusal["recorded"]), ("rejected", True))
        self.assertEqual(self.write("other-actor", "agent-a", 300)["status"], "committed")

        self.assertEqual(self.sql(LATEST, ("owner",)), [(250,)])
        self.assertEqual(self.sql(LATEST, ("agent-a",)), [(300,)])
        self.assertEqual(self.sql(LATEST, ("agent-b",)), [])
        plan = [row[-1] for row in self.sql("EXPLAIN QUERY PLAN " + LATEST, ("owner",))]
        self.assertEqual(len(plan), 1)
        self.assertIn("SEARCH operations USING COVERING INDEX " + INDEX, plan[0])
        self.assertIn("actor_id=?", plan[0])

    def test_upgrade_adds_only_the_index_and_preserves_historic_times_and_receipts(self):
        self.assertEqual(self.write("untimed", "owner", 100)["status"], "committed")
        untimed_operation_fixture(self.path)
        self.assertEqual(self.write("timed", "agent-a", 200)["status"], "committed")
        (fresh_ddl,), = self.sql("SELECT sql FROM sqlite_schema WHERE name=?", (INDEX,))
        self.move_to(BEFORE)
        before_layout, before_rows = schema(self.path), self.operation_rows()
        self.assertNotIn(fresh_ddl, before_layout)
        self.assertEqual([row[-1] for row in before_rows], [None, 200])

        self.assertEqual(self.move_to(AFTER), {"instance_id": "test-instance", "from_version": BEFORE,
                                               "schema_version": AFTER, "migrated": True})
        self.assertEqual(schema(self.path), sorted(before_layout + [fresh_ddl]))
        self.assertEqual(self.operation_rows(), before_rows)
        self.assertEqual(self.sql("PRAGMA foreign_key_check"), [])

    def test_rollback_keeps_the_first_new_timed_act_and_older_refusal(self):
        self.move_to(BEFORE)
        migrate(self.path, "test-instance", self.binding)
        self.assertEqual(self.write("first-new-act", "agent-a", 700)["status"], "committed")
        self.move_to(AFTER)
        new_rows = self.operation_rows()
        self.assertEqual([(row[1], row[2], row[-1]) for row in new_rows],
                         [("agent-a", "first-new-act", 700)])
        with self.assertRaises(MigrationError) as refused:
            self.move_to("77")
        self.assertEqual(refused.exception.code, "RECORDS_WOULD_BE_LOST")
        self.assertEqual(self.sql("SELECT value FROM metadata WHERE key='schema_version'"), [(AFTER,)])
        self.assertEqual(self.sql("SELECT name FROM sqlite_schema WHERE name=?", (INDEX,)), [(INDEX,)])

        self.assertEqual(self.move_to(BEFORE)["from_version"], AFTER)
        self.assertEqual(self.operation_rows(), new_rows)
        self.assertEqual(self.sql("SELECT name FROM sqlite_schema WHERE name=?", (INDEX,)), [])
        self.assertEqual(self.sql("PRAGMA foreign_key_check"), [])
