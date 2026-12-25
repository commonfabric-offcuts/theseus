from __future__ import annotations

import sqlite3

from aim_next.migrations import MigrationError, STEPS, migrate
from reader_fixture import ReaderCase
from tests.migration_fixtures import everything, schema


KNOWLEDGE_LAYOUT = "102"
TABLES = ("knowledge_facts", "knowledge_sources", "knowledge_links", "knowledge_uses", "knowledge_history")


class KnowledgeSchemaCase(ReaderCase):
    def setUp(self):
        super().setUp()
        self.migrate_to(KNOWLEDGE_LAYOUT)
        tables = self.sql("SELECT name FROM sqlite_schema WHERE type='table' AND name LIKE 'knowledge_%'")
        self.assertEqual({name for name, in tables}, set(TABLES))
        self.db = sqlite3.connect(str(self.path))
        self.addCleanup(self.db.close)
        self.db.execute("PRAGMA foreign_keys=ON")

    def previous_version(self):
        return next(before for before, _, up, _, _ in STEPS
                    if any(isinstance(statement, str) and "CREATE TABLE knowledge_facts (" in statement
                           for statement in up))

    def migrate_to(self, version):
        return migrate(self.path, "test-instance", self.binding, version)

    def add_fact(self, fact="k1", *, kind="fact", state="current", topic="t1", dossier=None):
        self.db.execute(
            """INSERT INTO knowledge_facts(id,workspace_id,topic_id,dossier_id,kind,subject,words,state,author_id,created_ms)
               VALUES (?,'w1',?,?,?,'Lanterngauge','Copper spindle',?,'owner',23)""",
            (fact, topic, dossier, kind, state),
        )

    def matches(self, token, db=None):
        return (self.db if db is None else db).execute(
            """SELECT d.source_id,d.kind,d.scope_kind,d.scope_id,d.field
               FROM search_fts JOIN search_documents d ON d.id=search_fts.rowid
               WHERE search_fts MATCH ? AND d.source='knowledge' ORDER BY d.source_id""",
            (token,),
        ).fetchall()

    def test_upgrade_matches_fresh_layout_and_repeated_empty_downgrade(self):
        head_layout = schema(self.path)
        head_rows = everything(self.path)
        for table in TABLES:
            self.assertEqual(head_rows.pop(table), [])
        docs = self.sql("SELECT * FROM search_documents ORDER BY id")
        previous = self.previous_version()
        downgraded_layout = None
        for _ in range(2):
            with self.subTest(downgrade=_ + 1):
                self.assertEqual(self.migrate_to(previous)["schema_version"], previous)
                if downgraded_layout is None:
                    downgraded_layout = schema(self.path)
                self.assertEqual(schema(self.path), downgraded_layout)
                self.assertEqual(self.sql("SELECT name FROM sqlite_schema WHERE tbl_name LIKE 'knowledge_%'"), [])
                self.assertEqual(everything(self.path), head_rows)

                self.assertEqual(self.migrate_to(KNOWLEDGE_LAYOUT)["schema_version"], KNOWLEDGE_LAYOUT)
                self.assertEqual(schema(self.path), head_layout)
                self.assertEqual(self.sql("SELECT * FROM search_documents ORDER BY id"), docs)
                self.assertEqual(self.sql("PRAGMA foreign_key_check"), [])

    def test_fact_and_search_projection_share_the_same_commit_and_rollback(self):
        expected = [("k1", "knowledge", "topic", "t1", "knowledge")]
        self.add_fact()
        self.assertEqual(self.matches("Lanterngauge"), expected)
        with sqlite3.connect(str(self.path)) as observer:
            self.assertEqual(self.matches("Copper", observer), [])
            self.db.commit()
            self.assertEqual(self.matches("Copper", observer), expected)

            self.db.execute("UPDATE knowledge_facts SET words='Silver rotor', revision=2 WHERE id='k1'")
            self.assertEqual(self.matches("Copper"), [])
            self.assertEqual(self.matches("Silver"), expected)
            self.assertEqual(self.matches("Copper", observer), expected)
            self.db.rollback()
            self.assertEqual(self.matches("Copper"), expected)
            self.assertEqual(self.matches("Silver"), [])

        with self.db:
            self.db.execute("UPDATE knowledge_facts SET subject='Pressure sensor',words='Silver rotor' WHERE id='k1'")
        self.assertEqual(self.matches("Lanterngauge"), [])
        self.assertEqual(self.matches("Pressure"), expected)
        self.assertEqual(self.matches("Silver"), expected)
        self.assertEqual(self.sql("SELECT count(*) FROM search_documents WHERE source='knowledge'"), [(1,)])

    def test_only_current_facts_are_indexed(self):
        with self.db:
            self.add_fact(dossier=self.opening["id"])
            for state in ("wrong", "retired", "superseded"):
                self.add_fact(state, state=state)
        self.assertEqual([row[0] for row in self.matches("Copper")], ["k1"])
        for state in ("wrong", "retired", "superseded"):
            with self.subTest(state=state):
                with self.db:
                    self.db.execute("UPDATE knowledge_facts SET state=? WHERE id='k1'", (state,))
                self.assertEqual(self.matches("Copper"), [])
                with self.db:
                    self.db.execute("UPDATE knowledge_facts SET state='current' WHERE id='k1'")
                self.assertEqual([row[0] for row in self.matches("Copper")], ["k1"])
        with self.db:
            self.db.execute("DELETE FROM knowledge_facts WHERE id='k1'")
        self.assertEqual(self.matches("Copper"), [])
        self.assertEqual(self.sql("SELECT count(*) FROM search_documents WHERE source='knowledge'"), [(0,)])

    def test_replacing_a_fact_clears_its_old_search_terms(self):
        with self.db:
            self.add_fact()
            self.db.execute(
                """INSERT OR REPLACE INTO knowledge_facts(id,workspace_id,topic_id,subject,words,author_id,created_ms)
                   VALUES ('k1','w1','t1','Revised gauge','Silver rotor','owner',25)"""
            )
        self.assertEqual(self.matches("Copper"), [])
        self.assertEqual([row[0] for row in self.matches("Silver")], ["k1"])
        self.assertEqual(self.sql("SELECT count(*) FROM search_documents WHERE source='knowledge'"), [(1,)])

        with self.db:
            self.db.execute(
                """INSERT OR REPLACE INTO knowledge_facts(id,workspace_id,topic_id,subject,words,state,author_id,created_ms)
                   VALUES ('k1','w1','t1','Revised gauge','Silver rotor','retired','owner',25)"""
            )
        self.assertEqual(self.matches("Silver"), [])
        self.assertEqual(self.sql("SELECT count(*) FROM search_documents WHERE source='knowledge'"), [(0,)])

    def test_occupied_downgrade_keeps_fact_sources_links_uses_and_index(self):
        root = self.opening["id"]
        with self.db:
            self.add_fact(kind="decision", dossier=root)
            self.db.execute("UPDATE knowledge_facts SET unchecked='Bearing untested',confirmed_by='w1',confirmed_ms=27 WHERE id='k1'")
            self.db.execute("INSERT INTO knowledge_sources(fact_id,kind,ref,label) VALUES ('k1','path','docs/a.md:7','Bearing specifications')")
            self.db.execute("INSERT INTO knowledge_links(fact_id,rel,target_kind,target_id) VALUES ('k1','linked_into','workspace','w1')")
            self.db.execute("INSERT INTO knowledge_uses(fact_id,user_id,message_id,dossier_id,at_ms) VALUES ('k1','agent-a',NULL,NULL,28)")
            self.db.execute("INSERT INTO knowledge_uses(fact_id,user_id,message_id,dossier_id,at_ms) VALUES ('k1','owner',?,?,29)", (root, root))
        before = self.records()
        with self.assertRaises(MigrationError) as caught:
            self.migrate_to(self.previous_version())
        self.assertEqual(caught.exception.code, "RECORDS_WOULD_BE_LOST")
        self.assertEqual(self.records(), before)
        self.assertEqual(self.sql("PRAGMA foreign_key_check"), [])

    def test_populated_facts_accept_additive_columns_and_new_vocabularies(self):
        with self.db:
            self.add_fact(dossier=self.opening["id"])
            self.db.execute("ALTER TABLE knowledge_facts ADD COLUMN about TEXT")
            self.db.execute("ALTER TABLE knowledge_facts ADD COLUMN field TEXT")
            self.add_fact("k2", kind="wiki_property")
            self.db.execute(
                "UPDATE knowledge_facts SET about='entity-2',field='status' WHERE id='k2'"
            )
            self.db.execute(
                "INSERT INTO knowledge_sources(fact_id,kind,ref,label) "
                "VALUES ('k2','entity','entity-2','Wiki entity')"
            )
            self.db.execute(
                "INSERT INTO knowledge_links(fact_id,rel,target_kind,target_id) "
                "VALUES ('k2','describes','entity','entity-2')"
            )
        self.assertEqual(self.sql("SELECT id,about,field FROM knowledge_facts ORDER BY id"),
                         [("k1", None, None), ("k2", "entity-2", "status")])
        self.assertEqual([row[0] for row in self.matches("Copper")], ["k1", "k2"])

        with self.db:
            self.db.execute("UPDATE knowledge_facts SET state='wiki_draft' WHERE id='k2'")
            self.db.execute("UPDATE knowledge_facts SET words='Silver spindle' WHERE id='k1'")
        self.assertEqual(self.matches("Copper"), [])
        self.assertEqual([row[0] for row in self.matches("Silver")], ["k1"])
        self.assertEqual(self.sql("PRAGMA foreign_key_check"), [])

    def test_dossier_and_topic_reads_have_specific_indexes(self):
        queries = (
            ("knowledge_topic_recent", """SELECT id FROM knowledge_facts WHERE topic_id='t1' AND state='current'
                                          ORDER BY pinned DESC,created_ms DESC,id LIMIT 20"""),
            ("knowledge_dossier_current", """SELECT id FROM knowledge_facts WHERE dossier_id=? AND kind='decision'
                                             AND state='current' ORDER BY created_ms DESC,id LIMIT 1"""),
            ("knowledge_use_dossiers", """SELECT DISTINCT dossier_id FROM knowledge_uses
                                          WHERE fact_id='k1' AND dossier_id IS NOT NULL"""),
        )
        for index, query in queries:
            with self.subTest(index=index):
                parameters = (self.opening["id"],) if "?" in query else ()
                plan = self.sql("EXPLAIN QUERY PLAN " + query, parameters)
                self.assertTrue(any(index in row[-1] for row in plan), plan)
                self.assertFalse(any("TEMP B-TREE" in row[-1] for row in plan), plan)
