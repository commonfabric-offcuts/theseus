from __future__ import annotations

import sqlite3
import unittest

from aim_next.migrations import MigrationError, migrate
import test_store as fixtures
from tests.historical_fixture import RETIREMENT_VERSIONS
from tests.migration_fixtures import everything, schema


BEFORE, AFTER = RETIREMENT_VERSIONS


class RetirementMigrationCase(unittest.TestCase):
    setUp = fixtures.StoreCase.setUp
    command = fixtures.StoreCase.command
    workspace = fixtures.StoreCase.workspace
    save_draft = fixtures.StoreCase.save_draft
    prepare = fixtures.StoreCase.prepare
    create_topic = fixtures.StoreCase.create_topic
    sql = fixtures.StoreCase.sql

    def migrate(self, version):
        return migrate(self.path, "test-instance", self.binding, version)

    def deliver(self):
        opening = self.create_topic()
        result = self.command("message.post", {"reply_to": opening["id"], "body": "Pending work",
                                               "intent": "tell", "addressees": ["agent-a"]},
                              target={"topic_id": "t1"})
        self.assertEqual(result["status"], "committed", result)
        deliveries = self.sql("SELECT id FROM deliveries WHERE message_id=?", (result["result"]["message_id"],))
        self.assertEqual(len(deliveries), 1)
        return deliveries[0][0]

    def record_retirement(self, handoff_to=None):
        self.sql("INSERT INTO retirements (id,actor_id,retired_ms,retired_by,scope,handoff_to) "
                 "VALUES ('retirement-a','agent-a',101,'owner','instance',?)", (handoff_to,))

    def test_fresh_deliveries_can_link_an_attributed_retirement(self):
        delivery = self.deliver()
        self.assertEqual(self.sql("SELECT retirement_id FROM deliveries WHERE id=?", (delivery,)), [(None,)])
        self.record_retirement("agent-b")
        with sqlite3.connect(self.path) as db:
            db.execute("PRAGMA foreign_keys=ON")
            with self.assertRaises(sqlite3.IntegrityError):
                db.execute("UPDATE deliveries SET retirement_id='unknown' WHERE id=?", (delivery,))
            db.execute("UPDATE deliveries SET retirement_id='retirement-a' WHERE id=?", (delivery,))
        self.assertEqual(self.sql("SELECT r.actor_id,r.retired_ms,r.retired_by,r.scope,r.handoff_to "
                                  "FROM deliveries d JOIN retirements r ON r.id=d.retirement_id WHERE d.id=?",
                                  (delivery,)), [("agent-a", 101, "owner", "instance", "agent-b")])
        self.assertEqual(self.sql("PRAGMA foreign_key_check"), [])

    def test_upgrade_and_empty_rollback_preserve_existing_records(self):
        delivery = self.deliver()
        self.migrate(AFTER)
        fresh_layout, fresh_rows = schema(self.path), everything(self.path)
        self.migrate(BEFORE)
        old_layout, old_rows = schema(self.path), everything(self.path)
        self.assertNotIn("retirements", old_rows)
        self.assertNotIn("retirement_id", [column[1] for column in self.sql("PRAGMA table_info(deliveries)")])

        self.assertEqual(self.migrate(AFTER)["from_version"], BEFORE)
        self.assertEqual(schema(self.path), fresh_layout)
        self.assertEqual(everything(self.path), fresh_rows)
        self.assertEqual(self.sql("SELECT retirement_id FROM deliveries WHERE id=?", (delivery,)), [(None,)])
        self.assertEqual(self.sql("PRAGMA foreign_key_check"), [])

        self.assertEqual(self.migrate(BEFORE)["from_version"], AFTER)
        self.assertEqual(schema(self.path), old_layout)
        self.assertEqual(everything(self.path), old_rows)
        self.assertEqual(self.sql("PRAGMA foreign_key_check"), [])

    def test_first_retirement_refuses_even_before_a_delivery_is_marked(self):
        self.record_retirement()
        before = self.path.read_bytes()
        with self.assertRaises(MigrationError) as refused:
            self.migrate(BEFORE)
        self.assertEqual(refused.exception.code, "RECORDS_WOULD_BE_LOST")
        self.assertEqual(self.path.read_bytes(), before)
