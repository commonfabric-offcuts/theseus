from __future__ import annotations

import sqlite3
import unittest

from aim_next.knowledge_wiki_later import WIKI_LATER_UP
from aim_next.migrations import STEPS, MigrationError, migrate
from test_pipeline_steering import PipelineCase
from tests.migration_fixtures import everything, schema


BEFORE_WIKI_LATER, WIKI_LATER_VERSION = next(step[:2] for step in STEPS if step[2] is WIKI_LATER_UP)


class WikiLaterSchemaCase(PipelineCase):
    def setUp(self):
        super().setUp()
        self.committed(self.on())
        self.item_number = self.add("Keep the subject")
        self.message_id = self.post("About the item", subjects=[{"kind": "item", "ref": self.item_number}])
        self.db = sqlite3.connect(self.path)
        self.addCleanup(self.db.close)
        self.db.execute("PRAGMA foreign_keys=ON")
        with self.db:
            self.db.execute(
                "INSERT INTO message_subjects(rowid, message_id, workspace_id, kind, ref) "
                "VALUES (300, ?, 'w1', 'check', 'reply_speed')",
                (self.message_id,),
            )

    def migrate(self, target):
        return migrate(self.path, "test-instance", self.binding, target)

    def subjects(self):
        return self.db.execute(
            "SELECT rowid, message_id, workspace_id, kind, ref FROM message_subjects ORDER BY rowid"
        ).fetchall()

    def add_page_subject(self, message_id=None):
        with self.db:
            self.db.execute(
                "INSERT INTO message_data_subjects(message_id,workspace_id,kind,ref) VALUES (?, 'w1', 'wiki_page', 'page-1')",
                (message_id or self.message_id,),
            )

    def active_subjects(self, message_id):
        return self.db.execute(
            "SELECT kind,ref FROM active_message_subjects WHERE message_id=? ORDER BY kind,ref",
            (message_id,),
        ).fetchall()

    def legacy_subject_schema(self):
        return self.sql("SELECT name, rootpage, sql FROM sqlite_schema WHERE tbl_name='message_subjects' ORDER BY name")

    def assert_uses_index(self, query, index):
        plan = self.db.execute("EXPLAIN QUERY PLAN " + query).fetchall()
        self.assertTrue(any(index in row[3] for row in plan), plan)

    def assert_subject_index(self):
        self.assert_uses_index(
            "SELECT message_id FROM message_subjects WHERE workspace_id='w1' AND kind='item' AND ref='1'",
            "subject_ref",
        )

    def assert_subjects_stay(self):
        with self.assertRaisesRegex(sqlite3.IntegrityError, "a message keeps its subjects"):
            with self.db:
                self.db.execute("DELETE FROM message_subjects WHERE message_id=?", (self.message_id,))

    def test_upgrade_keeps_existing_rows_and_accepts_a_page_subject(self):
        self.assertEqual(self.migrate(BEFORE_WIKI_LATER)["schema_version"], BEFORE_WIKI_LATER)
        before = self.subjects()
        legacy_schema = self.legacy_subject_schema()
        self.assertEqual({row[3] for row in before}, {"item", "check"})
        self.assertEqual(self.migrate(WIKI_LATER_VERSION)["schema_version"], WIKI_LATER_VERSION)
        self.assertEqual(self.subjects(), before)
        self.assertEqual(self.legacy_subject_schema(), legacy_schema)
        self.assert_subject_index()
        self.add_page_subject()
        self.assertEqual(self.subjects(), before)
        self.assertEqual(self.active_subjects(self.message_id),
                         [("check", "reply_speed"), ("item", str(self.item_number)), ("wiki_page", "page-1")])
        self.assert_subjects_stay()
        with self.assertRaisesRegex(sqlite3.IntegrityError, "a message keeps its subjects"):
            with self.db:
                self.db.execute("DELETE FROM message_data_subjects WHERE message_id=?", (self.message_id,))
        self.assertEqual(self.db.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_downgrade_preserves_legacy_rows_schema_and_constraint(self):
        before = self.subjects()
        legacy_schema = self.legacy_subject_schema()
        self.assertEqual(self.migrate(BEFORE_WIKI_LATER)["schema_version"], BEFORE_WIKI_LATER)
        self.assertEqual(self.subjects(), before)
        self.assertEqual(self.legacy_subject_schema(), legacy_schema)
        self.assert_subject_index()
        self.assert_subjects_stay()
        with self.assertRaisesRegex(sqlite3.IntegrityError, "CHECK constraint failed"):
            with self.db:
                self.db.execute(
                    "INSERT INTO message_subjects VALUES (?, 'w1', 'wiki_page', 'page-1')", (self.message_id,),
                )

    def test_downgrade_refuses_an_occupied_data_subject_table(self):
        self.add_page_subject()
        self.assert_occupied()

    def test_active_subject_lookup_uses_both_indexes_and_keeps_kinds_disjoint(self):
        self.add_page_subject()
        query = ("SELECT message_id FROM active_message_subjects WHERE workspace_id='w1' "
                 "AND kind=? AND ref=? ORDER BY message_id")
        for kind, ref in (("item", str(self.item_number)), ("check", "reply_speed"), ("wiki_page", "page-1")):
            with self.subTest(kind=kind):
                self.assertEqual(self.sql(query, (kind, ref)), [(self.message_id,)])
        plan = self.sql("EXPLAIN QUERY PLAN " + query, ("wiki_page", "page-1"))
        for index in ("subject_ref (", "message_data_subject_ref ("):
            self.assertTrue(any("SEARCH" in row[3] and "USING COVERING INDEX " + index in row[3] for row in plan), plan)
        by_message = "SELECT kind,ref FROM active_message_subjects WHERE message_id='fixture-id'"
        self.assert_uses_index(by_message, "sqlite_autoindex_message_subjects_1")
        self.assert_uses_index(by_message, "sqlite_autoindex_message_data_subjects_1")
        with self.assertRaisesRegex(sqlite3.IntegrityError, "CHECK constraint failed"):
            with self.db:
                self.db.execute(
                    "INSERT INTO message_data_subjects VALUES (?, 'w1', 'item', ?)",
                    (self.message_id, str(self.item_number)),
                )

    def test_removing_a_message_cleans_up_both_active_subject_lookups(self):
        for action in ("message.unsend", "message.retract"):
            with self.subTest(action=action):
                message_id = self.post(
                    f"Remove through {action}", actor="owner", subjects=[{"kind": "item", "ref": self.item_number}],
                )
                self.add_page_subject(message_id)
                self.assertEqual(self.active_subjects(message_id),
                                 [("item", str(self.item_number)), ("wiki_page", "page-1")])
                self.committed(self.command(action, {}, {"message_id": message_id}, actor="owner"))
                self.assertEqual(self.active_subjects(message_id), [])
                self.assertNotIn((message_id,), self.sql(
                    "SELECT message_id FROM active_message_subjects WHERE workspace_id='w1' AND kind='wiki_page' AND ref='page-1'"
                ))
                for table in ("message_subjects", "message_data_subjects"):
                    self.assertEqual(self.sql(f"SELECT count(*) FROM {table} WHERE message_id=?", (message_id,)), [(1,)])

    def records(self):
        return (self.sql("SELECT key,value FROM metadata ORDER BY key"), schema(self.path),
                everything(self.path))

    def assert_occupied(self):
        before = self.records()
        with self.assertRaises(MigrationError) as refused:
            self.migrate(BEFORE_WIKI_LATER)
        self.assertEqual(refused.exception.code, "RECORDS_WOULD_BE_LOST")
        self.assertEqual(self.records(), before)

    def wiki_pages(self):
        self.committed(self.memory("study-notes"))
        self.committed(self.memory("study-notes", revision=1, body="Second revision"))
        with self.db:
            self.db.execute(
                "INSERT INTO knowledge_pages(id,workspace_id,topic_id,name,name_key,kind,created_ms) "
                "VALUES ('page-1','w1','t1','Weather','weather','subject',1)"
            )
            self.db.execute(
                "INSERT INTO knowledge_wikis(id,workspace_id,topic_id,name,mode) "
                "VALUES ('wiki-1','w1','t1','Weather','learns')"
            )

    def test_tables_round_trip_empty_without_changing_existing_records(self):
        self.wiki_pages()
        self.assertEqual(self.migrate(WIKI_LATER_VERSION)["schema_version"], WIKI_LATER_VERSION)
        full_layout = schema(self.path)
        full_rows = everything(self.path)
        for _ in range(2):
            self.assertEqual(self.migrate(BEFORE_WIKI_LATER)["schema_version"], BEFORE_WIKI_LATER)
            self.assertEqual(self.sql(
                "SELECT name FROM sqlite_schema WHERE name IN "
                "('wiki_reads','knowledge_page_views','page_links','message_data_subjects','active_message_subjects')"
            ), [])
            self.assertEqual(self.migrate(WIKI_LATER_VERSION)["schema_version"], WIKI_LATER_VERSION)
            self.assertEqual(schema(self.path), full_layout)
            self.assertEqual(everything(self.path), full_rows)

    def test_each_occupied_wiki_table_refuses_rollback_even_with_only_legacy_subjects(self):
        self.wiki_pages()
        for table, statement in (
            ("wiki_reads", "INSERT INTO wiki_reads VALUES ('owner','wiki-1',100)"),
            ("knowledge_page_views", "INSERT INTO knowledge_page_views VALUES ('page-1','weather','timeline','{}')"),
            ("page_links", "INSERT INTO page_links VALUES ('study-notes',2,'page-1')"),
        ):
            with self.subTest(table=table):
                with self.db:
                    self.db.execute(statement)
                self.assert_occupied()
                with self.db:
                    self.db.execute("DELETE FROM " + table)
        self.assertEqual(self.migrate("103")["schema_version"], "103")

    def test_reads_use_keys_and_notebook_links_keep_the_exact_revision(self):
        self.wiki_pages()
        with self.db:
            self.db.execute("INSERT INTO wiki_reads VALUES ('owner','wiki-1',100)")
            self.db.execute("INSERT INTO wiki_reads VALUES ('agent-a','wiki-1',150)")
            self.db.execute(
                "INSERT INTO knowledge_page_views(page_id,section,kind,config) VALUES ('page-1','weather','gallery',?)",
                ('{"columns":["Temperature"]}',),
            )
            self.db.executemany("INSERT INTO page_links VALUES ('study-notes',?,'page-1')", [(1,), (2,)])
        reads = "SELECT last_read_ms FROM wiki_reads WHERE actor_id='owner' AND wiki_id='wiki-1'"
        view = "SELECT kind,config FROM knowledge_page_views WHERE page_id='page-1' AND section='weather'"
        links = "SELECT item_id,revision FROM page_links WHERE page_id='page-1' ORDER BY item_id,revision"
        self.assertEqual(self.sql(reads), [(100,)])
        self.assertEqual(self.sql(view), [("gallery", '{"columns":["Temperature"]}')])
        self.assertEqual(self.sql(links), [("study-notes", 1), ("study-notes", 2)])
        self.assert_uses_index(reads, "sqlite_autoindex_wiki_reads")
        self.assert_uses_index(view, "sqlite_autoindex_knowledge_page_views")
        self.assert_uses_index(links, "page_links_page")
        with self.assertRaisesRegex(sqlite3.IntegrityError, "FOREIGN KEY constraint failed"):
            with self.db:
                self.db.execute("INSERT INTO page_links VALUES ('study-notes',3,'page-1')")
        with self.assertRaisesRegex(sqlite3.IntegrityError, "CHECK constraint failed"):
            with self.db:
                self.db.execute("UPDATE knowledge_page_views SET config='[]'")


if __name__ == "__main__":
    unittest.main()
