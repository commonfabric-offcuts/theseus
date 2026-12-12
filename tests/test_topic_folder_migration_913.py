from __future__ import annotations

import sqlite3

from aim_next.migrations import MigrationError, STEPS, migrate
from aim_next.topic_folders import FOLDER_SCHEMA
from migration_fixtures import schema
from reader_fixture import ReaderCase


class TopicFolderMigrationCase(ReaderCase):
    before, after = next(step[:2] for step in STEPS if step[2] is FOLDER_SCHEMA)

    def move_schema(self, version):
        return migrate(self.path, "test-instance", self.binding, version)

    def retained_rows(self):
        with sqlite3.connect(self.path) as db:
            names = db.execute("SELECT name FROM sqlite_schema WHERE type='table' "
                               "AND name NOT IN ('metadata','topic_folders','folder_entries')").fetchall()
            rows = {name: sorted(db.execute('SELECT * FROM "' + name + '"').fetchall(), key=repr) for name, in names}
            rows["metadata"] = db.execute("SELECT * FROM metadata "
                                          "WHERE key NOT IN ('schema_version','commit_seq','commit_id') ORDER BY key").fetchall()
            return rows

    def insert_folder(self, db, identity, workspace="w1", parent=None):
        db.execute("INSERT INTO topic_folders(id,workspace_id,parent_id,name,position,revision,created_by,created_ms)"
                   " VALUES (?,?,?,?,1,1,'owner',42)", (identity, workspace, parent, identity))

    def test_fresh_schema_and_explicit_upgrade_match_and_empty_rollback_preserves_rows(self):
        # The fixture starts at the current schema. Compare both paths at the Folders step.
        self.assertEqual(self.move_schema(self.after)["schema_version"], self.after)
        fresh = schema(self.path)
        tables = {"topic_folders", "folder_entries"}
        self.assertEqual({name for name, in self.sql("SELECT name FROM sqlite_schema WHERE type='table'")} & tables, tables)
        self.assertEqual(self.move_schema(self.before)["schema_version"], self.before)
        before = self.retained_rows()
        old_layout = schema(self.path)
        self.assertTrue(any(before["operations"]))
        self.assertEqual(self.sql("SELECT name FROM sqlite_schema WHERE tbl_name IN ('topic_folders','folder_entries')"), [])
        for _ in range(2):
            self.assertEqual(self.move_schema(self.after)["schema_version"], self.after)
            self.assertEqual(schema(self.path), fresh)
            self.assertEqual(self.sql("SELECT count(*) FROM topic_folders"), [(0,)])
            self.assertEqual(self.sql("SELECT count(*) FROM folder_entries"), [(0,)])
            self.assertEqual(self.retained_rows(), before)
            self.assertEqual(self.sql("PRAGMA foreign_key_check"), [])
            self.assertEqual(self.move_schema(self.before)["schema_version"], self.before)
            self.assertEqual(schema(self.path), old_layout)
            self.assertEqual(self.retained_rows(), before)

    def test_occupied_rollback_leaves_folders_and_placements_intact(self):
        with sqlite3.connect(self.path) as db:
            db.execute("PRAGMA foreign_keys=ON")
            self.insert_folder(db, "home")
        for occupied in ("folder", "entry"):
            with self.subTest(occupied=occupied):
                before = self.records()
                with self.assertRaises(MigrationError) as failed:
                    self.move_schema(self.before)
                self.assertEqual(failed.exception.code, "RECORDS_WOULD_BE_LOST")
                self.assertEqual(self.records(), before)
            if occupied == "folder":
                with sqlite3.connect(self.path) as db:
                    db.execute("PRAGMA foreign_keys=ON")
                    db.execute("INSERT INTO folder_entries VALUES ('home','t1',0)")
        self.assertEqual(self.sql("PRAGMA foreign_key_check"), [])

    def test_placements_allow_aliases_and_enforce_a_single_home(self):
        self.committed(self.command("workspace.create", {
            "id": "other", "title": "Another outcome", "purpose": "Isolated placement fixture",
        }))
        with sqlite3.connect(self.path) as db:
            db.execute("PRAGMA foreign_keys=ON")
            self.insert_folder(db, "home")
            self.insert_folder(db, "alias-one", parent="home")
            self.insert_folder(db, "alias-two")
            with self.assertRaises(sqlite3.IntegrityError):
                self.insert_folder(db, "wrong-parent", workspace="other", parent="home")
            for identity, alias in (("home", 0), ("alias-one", 1), ("alias-two", 1)):
                db.execute("INSERT INTO folder_entries VALUES (?,'t1',?)", (identity, alias))
            for sql in (
                "UPDATE folder_entries SET alias=0 WHERE folder_id='alias-one'",
                "INSERT INTO folder_entries VALUES ('home','t1',1)",
                "INSERT INTO folder_entries VALUES ('missing-folder','t1',1)",
                "INSERT INTO folder_entries VALUES ('home','missing-topic',0)",
                "UPDATE folder_entries SET alias=2 WHERE folder_id='alias-one'",
            ):
                with self.subTest(statement=sql), self.assertRaises(sqlite3.IntegrityError):
                    db.execute(sql)
            db.execute("DELETE FROM folder_entries WHERE folder_id='home'")
            db.execute("UPDATE folder_entries SET alias=0 WHERE folder_id='alias-one'")
        self.assertEqual(self.sql("SELECT folder_id FROM folder_entries WHERE topic_id='t1' AND alias=0"), [("alias-one",)])
        self.assertEqual(self.sql("PRAGMA foreign_key_check"), [])
