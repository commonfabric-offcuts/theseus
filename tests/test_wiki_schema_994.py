from __future__ import annotations

import sqlite3
from unittest.mock import patch

from aim_next import store
from aim_next.migrations import MigrationError, migrate
from reader_fixture import ReaderCase
from tests.migration_fixtures import everything, schema


WIKI_TABLES = ("knowledge_pages", "knowledge_wikis", "knowledge_wiki_pages", "knowledge_fields",
               "knowledge_reading_modes")
FACT_COLUMNS = ("about", "field", "section", "value", "date_ms", "done_by", "done_ms", "why", "aside_reason")
SOURCE_COLUMNS = ("revision", "line_start", "line_end")


class WikiSchemaCase(ReaderCase):
    def setUp(self):
        super().setUp()
        self.db = sqlite3.connect(str(self.path))
        self.db.execute("PRAGMA foreign_keys=ON")
        self.addCleanup(self.db.close)

    def migrate(self, version):
        return migrate(self.path, "test-instance", self.binding, version)

    def fact(self, identifier="f1", *, state="current", value=None):
        self.db.execute(
            """INSERT INTO knowledge_facts(id,workspace_id,topic_id,subject,words,author_id,created_ms,state,value)
               VALUES (?,'w1','t1','Weather','Cold morning','owner',1,?,?)""",
            (identifier, state, value),
        )

    def page(self, identifier="p1", *, state="current"):
        self.db.execute(
            """INSERT INTO knowledge_pages(id,workspace_id,topic_id,name,name_key,kind,state,created_ms)
               VALUES (?,'w1','t1','Glacier journal','glacier journal','track',?,1)""", (identifier, state),
        )

    def wiki(self, identifier="w-a"):
        self.db.execute(
            """INSERT INTO knowledge_wikis(id,workspace_id,topic_id,name,mode,keeper_id)
               VALUES (?,'w1','t1','Observations','keeps','agent-a')""", (identifier,),
        )

    def matches(self, term, connection=None):
        db = self.db if connection is None else connection
        return db.execute(
            """SELECT d.source,d.kind,d.source_id FROM search_fts JOIN search_documents d ON d.id=search_fts.rowid
               WHERE search_fts MATCH ? AND d.source LIKE 'knowledge%' ORDER BY d.source,d.source_id""", (term,),
        ).fetchall()

    def test_repeated_roundtrip_preserves_existing_fact_cards_and_search_rows(self):
        with self.db:
            self.fact()
            self.db.execute("INSERT INTO knowledge_sources(fact_id,kind,ref) VALUES ('f1','page','page-reference')")
        listing = self.store.view("owner", "knowledge", {"topic_id": "t1"})
        self.assertEqual(listing["current_count"], 1)
        card = self.store.view("owner", "knowledge_fact", {"fact_id": "f1"})["fact"]
        head_layout, head_rows = schema(self.path), everything(self.path)
        documents = self.sql("SELECT * FROM search_documents ORDER BY id")
        fresh_columns = self.sql("SELECT name FROM pragma_table_info('knowledge_facts')")
        source_columns = self.sql("SELECT name FROM pragma_table_info('knowledge_sources')")
        for _ in range(2):
            self.assertEqual(self.migrate("102")["schema_version"], "102")
            self.assertEqual(self.sql("SELECT name FROM sqlite_schema WHERE name IN (?,?,?,?,?)", WIKI_TABLES), [])
            self.assertEqual(self.sql("SELECT name FROM pragma_table_info('knowledge_facts')"),
                             [row for row in fresh_columns if row[0] not in FACT_COLUMNS])
            self.assertEqual(self.sql("SELECT name FROM pragma_table_info('knowledge_sources')"),
                             [row for row in source_columns if row[0] not in SOURCE_COLUMNS])
            self.assertEqual(self.sql("SELECT fact_id,kind,ref FROM knowledge_sources"),
                             [("f1", "page", "page-reference")])
            self.assertEqual(self.sql("SELECT * FROM search_documents ORDER BY id"), documents)
            self.assertEqual(self.migrate(store.SCHEMA_VERSION)["schema_version"], store.SCHEMA_VERSION)
            self.assertEqual(schema(self.path), head_layout)
            self.assertEqual(everything(self.path), head_rows)
            self.assertEqual(self.sql("SELECT * FROM search_documents ORDER BY id"), documents)
            self.assertEqual(self.sql("PRAGMA foreign_key_check"), [])
            self.assertEqual(self.store.view("owner", "knowledge_fact", {"fact_id": "f1"})["fact"], card)
            self.assertEqual(self.store.view("owner", "knowledge", {"topic_id": "t1"})["groups"], listing["groups"])

    def test_each_new_record_type_refuses_rollback_without_modifying_rows(self):
        with self.db:
            self.fact()
        for add, clean in (
            (self.page, "DELETE FROM knowledge_pages"),
            (self.wiki, "DELETE FROM knowledge_wikis"),
            (lambda: self.db.execute("INSERT INTO knowledge_fields(topic_id,name,name_key,cardinality) "
                                     "VALUES ('t1','Status','status','one')"), "DELETE FROM knowledge_fields"),
            (lambda: self.db.execute("UPDATE knowledge_facts SET done_ms=0 WHERE id='f1'"),
             "UPDATE knowledge_facts SET done_ms=NULL WHERE id='f1'"),
        ):
            with self.db:
                add()
            before = self.records()
            with self.assertRaises(MigrationError) as failed:
                self.migrate("102")
            self.assertEqual(failed.exception.code, "RECORDS_WOULD_BE_LOST")
            self.assertEqual(self.records(), before)
            with self.db:
                self.db.execute(clean)
        self.assertEqual(self.migrate("102")["schema_version"], "102")

    def test_each_wave_one_record_refuses_rollback_without_modifying_rows(self):
        with self.db:
            self.fact()
            self.db.execute("INSERT INTO knowledge_sources(fact_id,kind,ref) VALUES ('f1','page','page-reference')")
        for table, column, value in (
            ("knowledge_facts", "why", ""),
            ("knowledge_facts", "aside_reason", "Older quote"),
            ("knowledge_sources", "revision", 2),
            ("knowledge_sources", "line_start", 0),
            ("knowledge_sources", "line_end", 11),
            ("knowledge_pages", "done_ms", 0),
            ("knowledge_wikis", "last_run_ms", 0),
            ("knowledge_wikis", "state", "proposed"),
            ("knowledge_reading_modes", "mode", "live"),
        ):
            with self.subTest(table=table, column=column):
                with self.db:
                    if table == "knowledge_pages":
                        self.page()
                    elif table == "knowledge_wikis":
                        self.wiki()
                    elif table == "knowledge_reading_modes":
                        self.db.execute("INSERT INTO knowledge_reading_modes(topic_id,keeper_id,mode) "
                                        "VALUES ('t1','agent-a','off')")
                    self.db.execute(f"UPDATE {table} SET {column}=?", (value,))
                before = self.records()
                with self.assertRaises(MigrationError) as failed:
                    self.migrate("102")
                self.assertEqual(failed.exception.code, "RECORDS_WOULD_BE_LOST")
                self.assertEqual(self.records(), before)
                with self.db:
                    if table in WIKI_TABLES:
                        self.db.execute(f"DELETE FROM {table}")
                    else:
                        self.db.execute(f"UPDATE {table} SET {column}=NULL")
        self.assertEqual(self.migrate("102")["schema_version"], "102")

    def test_set_aside_fact_refuses_rollback_without_modifying_rows(self):
        with self.db:
            self.fact(state="set_aside")
        expected = [("knowledge_set_aside", "knowledge_set_aside", "f1")]
        self.assertEqual(self.matches("Cold"), expected)
        before = self.records()
        for _ in range(2):
            with self.assertRaises(MigrationError) as failed:
                self.migrate("102")
            self.assertEqual(failed.exception.code, "RECORDS_WOULD_BE_LOST")
            self.assertEqual(self.records(), before)
            self.assertEqual(self.matches("Cold"), expected)

    def test_search_projection_tracks_values_and_states_in_the_source_transaction(self):
        self.page("p1")
        self.page("retired", state="retired")
        self.fact(value="Moraine")
        self.fact("aside", state="set_aside", value="Moraine")
        for state in ("proposed", "superseded", "retired", "wrong"):
            self.fact(state, state=state, value="Moraine")
        expected = [("knowledge", "knowledge", "f1"), ("knowledge_set_aside", "knowledge_set_aside", "aside")]
        self.assertEqual(self.matches("Moraine"), expected)
        self.assertEqual(self.matches("Glacier"), [("knowledge_page", "knowledge_page", "p1")])
        with sqlite3.connect(str(self.path)) as observer:
            self.assertEqual(self.matches("Moraine", observer), [])
            self.assertEqual(self.matches("Glacier", observer), [])
            self.db.commit()
            self.assertEqual(self.matches("Moraine", observer), expected)
            self.db.execute("UPDATE knowledge_facts SET state='current' WHERE id='aside'")
            self.db.execute("UPDATE knowledge_facts SET value='Granite',state='set_aside' WHERE id='f1'")
            self.db.execute("UPDATE knowledge_pages SET name='Alpine journal' WHERE id='p1'")
            self.assertEqual(self.matches("Moraine"), [("knowledge", "knowledge", "aside")])
            self.assertEqual(self.matches("Granite"), [("knowledge_set_aside", "knowledge_set_aside", "f1")])
            self.assertEqual(self.matches("Alpine"), [("knowledge_page", "knowledge_page", "p1")])
            self.assertEqual(self.matches("Glacier"), [])
            self.db.rollback()
            self.assertEqual(self.matches("Moraine"), expected)
        with self.db:
            self.db.execute("UPDATE knowledge_pages SET state='retired' WHERE id='p1'")
            self.db.execute("DELETE FROM knowledge_facts WHERE id='aside'")
        self.assertEqual(self.matches("Glacier"), [])
        self.assertEqual(self.matches("Moraine"), expected[:1])

    def test_membership_and_duplicate_lookup_support_several_pages_and_wikis(self):
        with self.db:
            self.page()
            self.page("p2")
            self.wiki()
            self.wiki("w-b")
            self.db.executemany("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,?)",
                                [("w-a", "p1", 0), ("w-b", "p1", 2), ("w-b", "p2", 1)])
        self.assertEqual(self.sql("SELECT wiki_id,position FROM knowledge_wiki_pages WHERE page_id='p1' ORDER BY wiki_id"),
                         [("w-a", 0), ("w-b", 2)])
        self.assertEqual(self.sql("SELECT id FROM knowledge_pages WHERE workspace_id='w1' AND name_key=? ORDER BY id",
                                  ("Glacier journal".casefold(),)), [("p1",), ("p2",)])
        self.assertEqual(self.sql("PRAGMA foreign_key_check"), [])

    def test_search_refs_follow_membership_without_reindexing_task_metadata(self):
        with self.db:
            self.page()
            self.page("p2")
            self.wiki()
            self.db.execute("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES ('w-a','p1',0)")
            self.fact(value="Glacier")
        query = """SELECT d.source,d.source_id,d.ref FROM search_documents d
                   JOIN search_fts ON search_fts.rowid=d.id
                   WHERE search_fts MATCH 'Glacier' AND EXISTS (
                        SELECT 1 FROM knowledge_wiki_pages wp WHERE wp.wiki_id='w-a' AND wp.page_id=d.ref
                   ) ORDER BY d.source,d.source_id"""
        page = ("knowledge_page", "p1", "p1")
        fact = ("knowledge", "f1", "p1")
        self.assertEqual(self.sql(query), [page])
        with self.db:
            self.db.execute("UPDATE knowledge_facts SET about='p1' WHERE id='f1'")
        self.assertEqual(self.sql(query), [fact, page])

        lookup = "SELECT * FROM search_documents WHERE source_id='f1'"
        before = self.sql(lookup)
        with self.db:
            changes = self.db.total_changes
            self.db.execute("UPDATE knowledge_facts SET done_by='owner',done_ms=3,pinned=1,date_ms=5,"
                            "confirmed_by='owner',confirmed_ms=4,why='Context note',aside_reason='Private comment' "
                            "WHERE id='f1'")
            self.assertEqual(self.db.total_changes - changes, 1)
        self.assertEqual(self.sql(lookup), before)
        self.assertEqual(self.matches("Context OR comment"), [])
        with self.db:
            self.db.execute("UPDATE knowledge_facts SET about='p2' WHERE id='f1'")
        self.assertEqual(self.sql(query), [page])
        self.assertEqual(self.sql("SELECT ref FROM search_documents WHERE source_id='f1'"), [("p2",)])
        self.assertEqual(self.matches("Context OR comment"), [])

    def test_page_facts_timeline_sources_and_contents_use_their_indexes(self):
        for index, query, params in (
            ("knowledge_page_facts", "SELECT id FROM knowledge_facts WHERE about='p1' AND state='current' "
                                     "AND section='Weather' ORDER BY created_ms DESC,id LIMIT 20", ()),
            ("knowledge_topic_dates", "SELECT id FROM knowledge_facts WHERE topic_id='t1' AND date_ms>=0 "
                                      "ORDER BY date_ms LIMIT 20", ()),
            ("knowledge_source_ref", "SELECT fact_id FROM knowledge_sources WHERE kind='message' AND ref='m1' LIMIT 20", ()),
            ("knowledge_wiki_contents", "SELECT page_id FROM knowledge_wiki_pages WHERE wiki_id='w-a' "
                                        "ORDER BY position,page_id LIMIT 20", ()),
            ("knowledge_wiki_topic", "SELECT id FROM knowledge_wikis WHERE topic_id=? AND state='current' ORDER BY id",
                                     ("t1",)),
            ("knowledge_page_kinds", "SELECT DISTINCT kind FROM knowledge_pages WHERE workspace_id=? ORDER BY kind",
                                     ("w1",)),
            ("knowledge_page_name", "SELECT id FROM knowledge_pages WHERE workspace_id=? AND name_key=? ORDER BY id",
                                    ("w1", "glacier journal")),
            ("knowledge_topic_recent", "SELECT count(*) FROM knowledge_facts WHERE topic_id='t1' AND state='proposed'", ()),
        ):
            with self.subTest(index=index):
                plan = self.sql("EXPLAIN QUERY PLAN " + query, params)
                self.assertTrue(any(index in row[-1] for row in plan), plan)
                self.assertFalse(any("TEMP B-TREE" in row[-1] for row in plan), plan)

    def test_topic_open_has_no_standalone_knowledge_read(self):
        with self.db:
            self.page()
            self.fact()
        reads = []
        connect = store._connect

        def tracked(*args, **kwargs):
            db, settings = connect(*args, **kwargs)
            db.set_trace_callback(reads.append)
            return db, settings

        with patch.object(store, "_connect", side_effect=tracked):
            for _ in range(2):
                opening = self.store.view("agent-a", "topic_opening", {"topic_id": "t1"})
                self.assertEqual(opening["header"]["topic"]["id"], "t1")
                self.assertTrue(opening["feed"]["dossiers"])
        knowledge = [sql for sql in reads if any(name in sql for name in
                     ("knowledge_facts", "knowledge_wiki", "knowledge_pages", "page_links", "wiki_reads",
                      "message_data_subjects"))]
        # Each feed read can also probe for eligible delivery groups. The
        # probe is indexed and asks only about existence, never wiki contents.
        probe = ("SELECT EXISTS (SELECT 1 FROM delivery_groups INDEXED BY eligible_groups "
                 "WHERE recipient_id='agent-a' AND active=1 AND pending_count>0) AND "
                 "(EXISTS (SELECT 1 FROM knowledge_wikis INDEXED BY knowledge_wiki_topic "
                 "WHERE topic_id='t1' AND state='current') OR EXISTS (SELECT 1 FROM message_data_subjects s "
                 "INDEXED BY message_data_subject_ref WHERE s.workspace_id='w1' AND s.kind='file'))")
        feeds = [sql for sql in knowledge if " AS data_subjects" in sql]
        self.assertTrue(feeds)
        self.assertEqual([sql for sql in knowledge if sql not in feeds], [probe] * len(feeds))
