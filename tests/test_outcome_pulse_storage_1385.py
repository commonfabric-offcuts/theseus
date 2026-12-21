from __future__ import annotations

import sqlite3

from aim_next.migrations import MigrationError, STEPS, migrate
from aim_next.outcome_pulse import OUTCOME_PULSE_UP
from fixtures.scale_1250 import digest as database_digest
from reader_fixture import ReaderCase
from tests.migration_fixtures import everything, fresh_schema, schema


BEFORE, AFTER = next(step[:2] for step in STEPS if step[2] is OUTCOME_PULSE_UP)
INSERT = ("INSERT INTO outcome_pulses(workspace_id,revision,headline,moves,writer_id,written_ms,operation_id) "
          "VALUES (?,?,?,'[]',?,1,?)")


class OutcomePulseStorage(ReaderCase):
    def migrate(self, version):
        return migrate(self.path, "test-instance", self.binding, version)

    def test_round_trip_matches_new_store_and_keeps_existing_topic_pulse(self):
        self.send("Keep this message and its associated records.")
        self.committed(self.command("topic.pulse", {"headline": "Keep this topic pulse."},
                                    {"topic_id": "t1"}, {"pulse_revision": 0}, "agent-a"))
        expected_schema = fresh_schema(self.temp.name, version=AFTER)
        self.migrate(BEFORE)
        before_schema, before_rows = schema(self.path), everything(self.path)
        self.assertTrue(before_rows["topic_pulses"])
        self.assertNotIn("outcome_pulses", before_rows)
        for _ in range(2):
            self.assertEqual(self.migrate(AFTER)["schema_version"], AFTER)
            self.assertEqual(schema(self.path), expected_schema)
            self.assertEqual(everything(self.path), dict(before_rows, outcome_pulses=[]))
            self.assertEqual(self.migrate(BEFORE)["schema_version"], BEFORE)
            self.assertEqual((schema(self.path), everything(self.path)), (before_schema, before_rows))

    def test_constraints_and_immutable_rows_on_upgrade(self):
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Another fixture outcome"}))
        self.migrate(BEFORE)
        self.migrate(AFTER)
        with sqlite3.connect(str(self.path)) as db:
            db.execute("PRAGMA foreign_keys=ON")
            for values in (("w1", 0, "Invalid revision", "agent-a", "negative"),
                           ("missing", 1, "Unknown outcome", "agent-a", "outcome"),
                           ("w1", 1, "Unknown writer", "missing", "writer")):
                with self.subTest(values=values), self.assertRaises(sqlite3.IntegrityError):
                    db.execute(INSERT, values)
            db.execute(INSERT, ("w1", 1, "First", "agent-a", "one"))
            db.execute(INSERT, ("w2", 1, "Same revision in another outcome", "agent-b", "one"))
            for statement, args in (
                ("UPDATE outcome_pulses SET headline='Changed'", ()),
                ("DELETE FROM outcome_pulses", ()),
                (INSERT.replace("INSERT", "INSERT OR REPLACE", 1), ("w1", 1, "Replace revision", "agent-b", "two")),
                (INSERT.replace("INSERT", "INSERT OR REPLACE", 1), ("w2", 2, "Replace operation", "agent-a", "one")),
            ):
                with self.subTest(statement=statement, args=args):
                    with self.assertRaisesRegex(sqlite3.IntegrityError, "immutable outcome pulse"):
                        db.execute(statement, args)
            db.execute(INSERT, ("w1", 2, "Second", "agent-a", "two"))
            self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])

        kept = database_digest(self.path)
        with self.assertRaises(MigrationError) as refusal:
            self.migrate(BEFORE)
        self.assertEqual(refusal.exception.code, "RECORDS_WOULD_BE_LOST")
        self.assertEqual(database_digest(self.path), kept)
        self.assertEqual(self.sql("SELECT headline FROM outcome_pulses ORDER BY workspace_id,revision"),
                         [("First",), ("Second",), ("Same revision in another outcome",)])
