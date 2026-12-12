from __future__ import annotations

import json
import sqlite3

from aim_next import knowledge
from aim_next.contract import Refusal
from aim_next.migrations import MigrationError, migrate
from aim_next.store import SCHEMA_VERSION
from reader_fixture import ReaderCase
from tests.migration_fixtures import everything, schema


class KnowledgeHistoryCase(ReaderCase):
    def setUp(self):
        super().setUp()
        self.db = sqlite3.connect(str(self.path), isolation_level=None)
        self.addCleanup(self.db.close)
        self.db.execute("PRAGMA foreign_keys=ON")

    def migrate(self, to):
        return migrate(self.path, "test-instance", self.binding, to)

    def fact(self, identifier):
        self.db.execute(
            "INSERT INTO knowledge_facts(id,workspace_id,topic_id,subject,words,author_id,created_ms) "
            "VALUES (?,'w1','t1','Lanterngauge','Copper spindle','owner',1)", (identifier,))

    def record(self, **changes):
        fields = {"workspace_id": "w1", "target_kind": "fact", "target_id": "k1", "actor_id": "owner",
                  "operation_id": "add-batch", "act": "added", "target_revision": 1, "at_ms": 22}
        return knowledge.record_knowledge_change(self.db, **dict(fields, **changes))

    def test_fresh_and_upgraded_history_layouts_match(self):
        self.assertEqual(self.sql("SELECT name FROM sqlite_schema WHERE type='table' AND name='knowledge_history'"),
                         [("knowledge_history",)])
        fresh = schema(self.path)
        for _ in range(2):
            self.assertEqual(self.migrate("101")["schema_version"], "101")
            self.assertEqual(self.sql("SELECT name FROM sqlite_schema WHERE tbl_name='knowledge_history'"), [])
            self.assertEqual(self.migrate(SCHEMA_VERSION)["schema_version"], SCHEMA_VERSION)
            self.assertEqual(schema(self.path), fresh)
            self.assertEqual(self.sql("PRAGMA foreign_key_check"), [])

    def test_populated_knowledge_roundtrip_keeps_rows_columns_and_search(self):
        self.migrate("101")
        self.fact("k1")
        self.db.execute("ALTER TABLE knowledge_facts ADD COLUMN about TEXT")
        self.db.execute("ALTER TABLE knowledge_facts ADD COLUMN field TEXT")
        self.db.execute("UPDATE knowledge_facts SET about='entity-2',field='status' WHERE id='k1'")
        self.db.execute("INSERT INTO knowledge_sources(fact_id,kind,ref) VALUES ('k1','url','https://example.test/fact')")
        self.db.execute("INSERT INTO knowledge_links(fact_id,rel,target_kind,target_id) VALUES ('k1','describes','entity','entity-2')")
        self.db.execute("INSERT INTO knowledge_uses(fact_id,user_id,at_ms) VALUES ('k1','agent-a',5)")
        stored = everything(self.path)
        prior_schema = schema(self.path)
        query = ("SELECT d.source_id,d.words FROM search_fts JOIN search_documents d ON d.id=search_fts.rowid "
                 "WHERE search_fts MATCH 'Copper' AND d.source='knowledge'")
        search = self.sql(query)
        self.assertEqual(len(search), 1)
        self.migrate("102")
        upgraded = everything(self.path)
        self.assertEqual(upgraded.pop("knowledge_history"), [])
        self.assertEqual(upgraded, stored)
        self.assertEqual(self.sql(query), search)
        self.migrate("101")
        self.assertEqual(everything(self.path), stored)
        self.assertEqual(schema(self.path), prior_schema)
        self.assertEqual(self.sql(query), search)
        self.assertEqual(self.sql("PRAGMA foreign_key_check"), [])

    def test_history_inherits_the_callers_transaction(self):
        self.fact("k1")
        self.db.execute("BEGIN")
        self.db.execute("UPDATE knowledge_facts SET words='Silver spindle',revision=2 WHERE id='k1'")
        detail = {"before": {"words": "Copper spindle"}, "after": {"words": "Silver spindle"}}
        row = self.record(actor_id="agent-a", act="superseded", target_revision=2, detail=detail)
        recorded = self.db.execute(
            "SELECT workspace_id,target_kind,target_id,actor_id,operation_id,act,target_revision,at_ms,detail "
            "FROM knowledge_history WHERE id=?", (row,)).fetchone()
        self.assertEqual(recorded[:-1], ("w1", "fact", "k1", "agent-a", "add-batch", "superseded", 2, 22))
        self.assertEqual(json.loads(recorded[-1]), detail)
        self.assertEqual(self.sql("SELECT count(*) FROM knowledge_history"), [(0,)])
        self.db.rollback()
        self.assertEqual(self.sql("SELECT words,revision FROM knowledge_facts WHERE id='k1'"), [("Copper spindle", 1)])
        self.assertEqual(self.sql("SELECT count(*) FROM knowledge_history"), [(0,)])

    def test_history_rejects_update_delete_and_replacement(self):
        self.fact("k1")
        self.fact("k2")
        self.db.execute("BEGIN")
        first = self.record()
        self.record(target_id="k2", actor_id="owner")
        self.record(actor_id="agent-a")
        self.db.commit()
        self.assertEqual(self.sql("SELECT count(*) FROM knowledge_history"), [(3,)])
        before = self.records()
        # Test replacement with the default connection setting as well as
        # explicit UPDATE and DELETE. REPLACE can bypass delete triggers.
        self.db.execute("PRAGMA recursive_triggers=OFF")
        replace = ("INSERT OR REPLACE INTO knowledge_history("
                   "id,workspace_id,target_kind,target_id,actor_id,operation_id,act,target_revision,at_ms) "
                   "VALUES (?,'w1','fact',?,'owner',?,'retired',2,25)")
        for statement, values in (
            ("UPDATE knowledge_history SET detail='{}' WHERE id=?", (first,)),
            ("DELETE FROM knowledge_history WHERE id=?", (first,)),
            (replace, (first, "k2", "retire")),
            (replace, ("different-id", "k1", "add-batch")),
        ):
            with self.subTest(statement=statement), self.assertRaisesRegex(sqlite3.IntegrityError, "immutable Knowledge history"):
                self.db.execute(statement, values)
        with self.assertRaisesRegex(sqlite3.OperationalError, "rowid"):
            self.db.execute(
                "INSERT OR REPLACE INTO knowledge_history("
                "rowid,id,workspace_id,target_kind,target_id,actor_id,operation_id,act,target_revision,at_ms) "
                "VALUES (1,'other-id','w1','fact','k3','owner','other-op','added',1,25)"
            )
        self.assertEqual(self.records(), before)

    def test_one_history_row_alone_refuses_downgrade(self):
        self.fact("k1")
        self.db.execute("BEGIN")
        self.record()
        self.db.commit()
        before = self.records()
        with self.assertRaises(MigrationError) as refused:
            self.migrate("101")
        self.assertEqual(refused.exception.code, "RECORDS_WOULD_BE_LOST")
        self.assertEqual(self.records(), before)
        self.assertEqual(self.sql("PRAGMA foreign_key_check"), [])

    def test_recent_history_uses_the_outcome_index_and_limit(self):
        self.fact("k1")
        self.db.execute("BEGIN")
        for stamp in range(25):
            self.record(actor_id="agent-a" if stamp % 2 else "owner", operation_id=f"op-{stamp}", at_ms=stamp)
        self.db.commit()
        query = "SELECT at_ms FROM knowledge_history WHERE workspace_id=? ORDER BY at_ms DESC LIMIT 20"
        plan = self.sql("EXPLAIN QUERY PLAN " + query, ("w1",))
        self.assertTrue(any("knowledge_history_recent" in row[-1] for row in plan), plan)
        self.assertFalse(any("TEMP B-TREE" in row[-1] for row in plan), plan)
        self.assertEqual(self.sql(query, ("w1",)), [(stamp,) for stamp in range(24, 4, -1)])

    def test_writer_validates_its_contract_before_inserting(self):
        with self.assertRaises(Refusal):
            self.record()
        self.fact("k1")
        self.db.execute("BEGIN")
        for args in ({"target_kind": "entity"}, {"act": "made_up"}, {"detail": []}, {"target_revision": 0}):
            with self.subTest(args=args), self.assertRaises(Refusal) as refused:
                self.record(**args)
            self.assertEqual(refused.exception.code, "INVALID_ARGUMENT")
        self.assertEqual(self.db.execute("SELECT count(*) FROM knowledge_history").fetchone(), (0,))
        self.db.rollback()
