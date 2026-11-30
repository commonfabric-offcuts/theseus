from __future__ import annotations

from contextlib import closing
from pathlib import Path
import sqlite3
import tempfile
import unittest

from fixtures.scale_1250 import copy_seed, digest
from fixtures.scale_history import History, Shape, verify_history
from tools.landing.rehearsal_checks import changed_tables, snapshot
from tools.landing.scale_rehearsal import step


ROOT = Path(__file__).resolve().parents[1]
SHAPE = Shape(messages=160, notebooks=40, topics=9, target_messages=70, random_seed=162)


class ProductionShape(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)

    def test_a_seed_rebuild_preserves_the_indexed_words_and_history_shape(self):
        seeds = [History(self.root / name, SHAPE) for name in ("first", "repeat")]
        proofs = [verify_history(seed.root) for seed in seeds]
        self.assertEqual(proofs[0], proofs[1])
        self.assertEqual(proofs[0]["search_by_source"]["page"], SHAPE.notebooks)
        self.assertEqual(proofs[0]["search_by_source"]["message"], SHAPE.messages)
        self.assertGreater(proofs[0]["cards"], SHAPE.notebooks)
        self.assertGreater(proofs[0]["reactions"], 0)
        indexed_words = []
        for seed in seeds:
            with closing(sqlite3.connect(seed.path)) as db:
                indexed_words.append(db.execute(
                    "SELECT source,source_id,field,words FROM search_documents ORDER BY source,source_id,field").fetchall())
        self.assertEqual(indexed_words[0], indexed_words[1])

    def test_search_migration_round_trip_uses_the_copy_and_restores_every_table(self):
        source = History(self.root / "source", SHAPE)
        verified_digest = digest(source.path)
        copy, ledger = copy_seed(source.root, self.root / "copy")
        self.assertNotEqual(ledger["binding"], source.binding)
        step(ROOT, copy, ledger, "73")
        before = snapshot(copy)
        upgrade = step(ROOT, copy, ledger, "74")
        after = snapshot(copy, before)
        self.assertTrue(upgrade["result"]["migrated"])
        self.assertGreater(after["tables"]["search_documents"]["count"], SHAPE.messages)
        self.assertEqual(changed_tables(before, after), [])
        rollback = step(ROOT, copy, ledger, "73")
        restored = snapshot(copy, before)
        self.assertTrue(rollback["result"]["migrated"])
        self.assertEqual(changed_tables(before, restored, restored=True), [])
        self.assertEqual(digest(source.path), verified_digest)
        self.assertTrue(verify_history(source.root)["verified"])

    def test_a_rewritten_row_fails_even_when_the_count_matches(self):
        path = self.root / "rewritten.sqlite3"
        with closing(sqlite3.connect(path)) as db, db:
            db.execute("CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)")
            db.execute("INSERT INTO notes VALUES (1, 'before')")
        before = snapshot(path)
        with closing(sqlite3.connect(path)) as db, db:
            db.execute("UPDATE notes SET body='after' WHERE id=1")
            self.assertEqual(db.execute("SELECT id,body FROM notes").fetchall(), [(1, "after")])
        after = snapshot(path, before)
        self.assertEqual(before["tables"]["notes"]["count"], after["tables"]["notes"]["count"])
        self.assertEqual(changed_tables(before, after), ["notes"])
        with closing(sqlite3.connect(path)) as db, db:
            db.execute("UPDATE notes SET body='before' WHERE id=1")
        self.assertEqual(changed_tables(before, snapshot(path, before), restored=True), [])

    def test_backfill_in_a_new_column_flags_an_existing_row(self):
        path = self.root / "backfilled.sqlite3"
        with closing(sqlite3.connect(path)) as db, db:
            db.execute("CREATE TABLE actors (id TEXT PRIMARY KEY)")
            db.execute("INSERT INTO actors VALUES ('reader')")
        before = snapshot(path)
        with closing(sqlite3.connect(path)) as db, db:
            db.execute("ALTER TABLE actors ADD COLUMN description TEXT")
        self.assertEqual(changed_tables(before, snapshot(path, before)), [])

        with closing(sqlite3.connect(path)) as db, db:
            db.execute("UPDATE actors SET description='rewritten' WHERE id='reader'")
        upgraded = snapshot(path, before)
        self.assertEqual(upgraded["tables"]["actors"]["added_non_null"], {"description": 1})
        self.assertEqual(changed_tables(before, upgraded), ["actors"])

        with closing(sqlite3.connect(path)) as db, db:
            db.execute("ALTER TABLE actors DROP COLUMN description")
        self.assertEqual(changed_tables(before, snapshot(path, before), restored=True), [])
