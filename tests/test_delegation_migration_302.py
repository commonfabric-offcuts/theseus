from __future__ import annotations

import sqlite3
import unittest

from aim_next.delegation import DELEGATION_OPERATOR_UP, WRITE_TABLES
from aim_next.migrations import MigrationError, STEPS, migrate
from aim_next.store import SCHEMA_VERSION
import test_store as fixture
from tests.migration_fixtures import everything, schema


BEFORE, AFTER = '83', '84'
OPERATOR_BEFORE, OPERATOR_AFTER = next(step[:2] for step in STEPS if step[2] is DELEGATION_OPERATOR_UP)


class DelegationMigrationCase(unittest.TestCase):
    setUp = fixture.StoreCase.setUp
    sql = fixture.StoreCase.sql
    command = fixture.StoreCase.command
    create_topic = fixture.StoreCase.create_topic
    workspace = fixture.StoreCase.workspace
    save_draft = fixture.StoreCase.save_draft
    prepare = fixture.StoreCase.prepare

    def migrate(self, version):
        return migrate(self.path, 'test-instance', self.binding, version)

    def pipeline(self):
        self.create_topic()
        configured = self.command('pipeline.configure', {'enabled': True}, {'workspace_id': 'w1'},
                                  {'pipeline_revision': 0})
        self.assertEqual(configured['status'], 'committed', configured)
        stages = self.command('pipeline.stages_set', {'stages': [{'stage_id': 'review', 'name': 'Review'}]},
                              {'workspace_id': 'w1'})
        self.assertEqual(stages['status'], 'committed', stages)
        self.sql("INSERT INTO pipeline_pieces(id,workspace_id,kind,topic_id,version) VALUES ('p1','w1','piece','t1',1)")
        stage = self.sql("SELECT stage_id FROM pipeline_stages WHERE workspace_id='w1' AND scope='piece' ORDER BY position")[0][0]
        return stage

    def grant(self, principal='owner', writer='agent-a', granted_ms=42):
        self.sql('INSERT INTO delegation_grants(workspace_id,principal_id,writer_id,granted_ms) VALUES(?,?,?,?)',
                 ('w1', principal, writer, granted_ms))

    def write_as_agent(self, table, stage, writer='agent-a'):
        if table == 'messages':
            self.sql("INSERT INTO messages(id,topic_id,author_id,body,attachments,quotes,addressees,operation_id,writer_id) "
                     "VALUES ('delegated-message','t1','owner','delegated post','[]','[]','[]','delegated-message-op',?)",
                     (writer,))
        elif table == 'operations':
            self.sql("INSERT INTO operations(actor_id,id,fingerprint,kind,outcome,recorded_ms,writer_id) "
                     "VALUES ('owner','delegated','exact-fingerprint','message.post','{}',42,?)", (writer,))
        elif table == 'pipeline_events':
            self.sql("INSERT INTO pipeline_events(workspace_id,kind,by,ms,payload,writer_id) "
                     "VALUES ('w1','configured','owner',42,'{}',?)", (writer,))
        else:
            self.sql("INSERT INTO pipeline_stage_entries(piece_id,workspace_id,stage_id,round,entered_ms,entered_by,writer_id) "
                     "VALUES ('p1','w1',?,1,42,'owner',?)", (stage, writer))

    def test_message_writer_is_nullable_for_direct_posts_and_immutable_for_delegated_posts(self):
        self.create_topic()
        self.assertEqual(self.sql("SELECT author_id,writer_id FROM messages WHERE topic_id='t1'"), [('owner', None)])
        with self.assertRaises(sqlite3.IntegrityError):
            self.write_as_agent('messages', None, writer='owner')
        self.write_as_agent('messages', None)
        self.assertEqual(self.sql("SELECT author_id,writer_id FROM messages WHERE id='delegated-message'"),
                         [('owner', 'agent-a')])
        with self.assertRaises(sqlite3.IntegrityError):
            self.sql("UPDATE messages SET writer_id=NULL WHERE id='delegated-message'")
        with self.assertRaises(sqlite3.IntegrityError):
            self.sql("INSERT OR REPLACE INTO messages(id,topic_id,author_id,body,attachments,quotes,addressees,operation_id) "
                     "VALUES ('new-id','t1','owner','replacement','[]','[]','[]','delegated-message-op')")
        before = self.path.read_bytes()
        with self.assertRaises(MigrationError) as refused:
            self.migrate(BEFORE)
        self.assertEqual(refused.exception.code, 'RECORDS_WOULD_BE_LOST')
        self.assertEqual(self.path.read_bytes(), before)

    def test_reusing_an_operation_rowid_cannot_erase_its_writer(self):
        self.write_as_agent('operations', None)
        recorded = self.sql("SELECT rowid,actor_id,id,fingerprint,kind,outcome,recorded_ms,writer_id "
                            "FROM operations WHERE id='delegated'")[0]
        with self.assertRaises(sqlite3.IntegrityError):
            self.sql("INSERT OR REPLACE INTO operations(rowid,actor_id,id,fingerprint,kind,outcome) "
                     "VALUES (?,'agent-b','other-operation','other-fingerprint','message.post','{}')",
                     (recorded[0],))
        self.assertEqual(self.sql("SELECT rowid,actor_id,id,fingerprint,kind,outcome,recorded_ms,writer_id "
                                  "FROM operations WHERE rowid=?", (recorded[0],)), [recorded])
        self.assertEqual(self.sql("SELECT * FROM delegation_grants"), [])
        before = self.path.read_bytes()
        with self.assertRaises(MigrationError) as refused:
            self.migrate(BEFORE)
        self.assertEqual(refused.exception.code, 'RECORDS_WOULD_BE_LOST')
        self.assertEqual(self.path.read_bytes(), before)

    def test_fresh_grant_fences_scope_types_and_keeps_revoked_history(self):
        stage = self.pipeline()
        self.assertEqual(self.sql("SELECT value FROM metadata WHERE key='schema_version'"), [(SCHEMA_VERSION,)])
        self.assertEqual(self.sql('SELECT * FROM delegation_grants'), [])
        for principal, writer in (('agent-b', 'agent-a'), ('owner', 'owner'), ('unknown', 'agent-a')):
            with self.subTest(principal=principal, writer=writer), self.assertRaises(sqlite3.IntegrityError):
                self.grant(principal, writer)
        self.grant()
        with self.assertRaises(sqlite3.IntegrityError):
            self.grant(granted_ms=43)
        with self.assertRaises(sqlite3.IntegrityError):
            self.sql("INSERT OR REPLACE INTO delegation_grants(workspace_id,principal_id,writer_id,granted_ms) "
                     "VALUES ('w1','owner','agent-a',43)")
        for table in WRITE_TABLES:
            with self.subTest(table=table), self.assertRaises(sqlite3.IntegrityError):
                self.write_as_agent(table, stage, writer='owner')
            self.write_as_agent(table, stage)
        self.sql('UPDATE delegation_grants SET revoked_ms=58 WHERE revoked_ms IS NULL')
        self.grant(granted_ms=60)
        self.assertEqual(self.sql('SELECT granted_ms,revoked_ms FROM delegation_grants ORDER BY seq'), [(42, 58), (60, None)])
        for statement in ('UPDATE delegation_grants SET revoked_ms=NULL WHERE revoked_ms IS NOT NULL',
                          'UPDATE delegation_grants SET writer_id=principal_id', 'DELETE FROM delegation_grants'):
            with self.subTest(statement=statement), self.assertRaises(sqlite3.IntegrityError):
                self.sql(statement)
        for table, actor_column in zip(WRITE_TABLES, ('actor_id', '"by"', 'entered_by', 'author_id')):
            self.assertEqual(self.sql(f'SELECT {actor_column},writer_id FROM {table} WHERE writer_id IS NOT NULL'), [('owner', 'agent-a')])
            with self.assertRaises(sqlite3.IntegrityError):
                self.sql(f'UPDATE {table} SET writer_id=NULL WHERE writer_id IS NOT NULL')
            with self.assertRaises(sqlite3.IntegrityError):
                self.sql(f'DELETE FROM {table} WHERE writer_id IS NOT NULL')
        for statement in (
            "INSERT OR REPLACE INTO operations(actor_id,id,fingerprint,kind,outcome) VALUES ('owner','delegated','other','message.post','{}')",
            "INSERT OR REPLACE INTO pipeline_events(seq,workspace_id,kind,by,ms,payload) "
            "SELECT seq,'w1','configured','owner',69,'{}' FROM pipeline_events WHERE writer_id IS NOT NULL",
            "INSERT OR REPLACE INTO pipeline_stage_entries(piece_id,workspace_id,stage_id,round,entered_ms,entered_by) "
            "SELECT piece_id,workspace_id,stage_id,round,69,'owner' FROM pipeline_stage_entries WHERE writer_id IS NOT NULL",
        ):
            with self.subTest(statement=statement), self.assertRaises(sqlite3.IntegrityError):
                self.sql(statement)
        self.assertEqual(self.sql('PRAGMA foreign_key_check'), [])

    def test_operator_writer_upgrade_and_rollback_preserve_existing_records(self):
        self.pipeline()
        self.grant()
        self.sql("INSERT INTO actors(id,kind,name) VALUES ('tony','human','Tony'),('another','human','Other person')")
        self.migrate(OPERATOR_BEFORE)
        with self.assertRaises(sqlite3.IntegrityError):
            self.grant(writer='tony')
        initial_schema, initial_rows = schema(self.path), everything(self.path)
        self.assertEqual(self.migrate(OPERATOR_AFTER)['from_version'], OPERATOR_BEFORE)
        self.assertEqual(self.sql('SELECT principal_id,writer_id FROM delegation_grants'), [('owner', 'agent-a')])
        self.migrate(OPERATOR_BEFORE)
        self.assertEqual(schema(self.path), initial_schema)
        self.assertEqual(everything(self.path), initial_rows)

        self.migrate(OPERATOR_AFTER)
        self.grant(writer='tony')
        with self.assertRaises(sqlite3.IntegrityError):
            self.grant(writer='another')
        self.assertEqual(self.sql('SELECT principal_id,writer_id FROM delegation_grants ORDER BY seq'),
                         [('owner', 'agent-a'), ('owner', 'tony')])
        with self.assertRaises(MigrationError) as refused:
            self.migrate(OPERATOR_BEFORE)
        self.assertEqual(refused.exception.code, 'RECORDS_WOULD_BE_LOST')
        self.assertEqual(self.sql('PRAGMA foreign_key_check'), [])

    def test_operator_can_be_attributed_in_each_receipt(self):
        stage = self.pipeline()
        self.sql("INSERT INTO actors(id,kind,name) VALUES ('tony','human','Tony'),('another','human','Other person')")
        for table in WRITE_TABLES:
            with self.subTest(table=table):
                with self.assertRaises(sqlite3.IntegrityError):
                    self.write_as_agent(table, stage, writer='another')
                self.write_as_agent(table, stage, writer='tony')
                self.assertIn(('tony',), self.sql(f'SELECT DISTINCT writer_id FROM {table}'))
                with self.assertRaises(sqlite3.IntegrityError):
                    self.sql(f'UPDATE {table} SET writer_id=NULL WHERE writer_id=?', ('tony',))
        with self.assertRaises(MigrationError) as refused:
            self.migrate(OPERATOR_BEFORE)
        self.assertEqual(refused.exception.code, 'RECORDS_WOULD_BE_LOST')

    def test_upgrade_and_empty_rollback_preserve_historical_actors_and_attribution(self):
        stage = self.pipeline()
        self.write_as_agent('pipeline_stage_entries', stage, writer=None)
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT INTO agent_role_versions(actor_id,version,role_mask,editor_id,recorded_ms) "
                       "VALUES ('agent-a',1,3,'owner',10)")
        self.migrate(AFTER)
        initial = schema(self.path)
        self.migrate(BEFORE)
        old_schema, old_rows = schema(self.path), everything(self.path)

        self.assertEqual(self.migrate(AFTER)['from_version'], BEFORE)
        self.assertEqual(schema(self.path), initial)
        new_rows = everything(self.path)
        self.assertEqual(new_rows.pop('delegation_grants'), [])
        for table in WRITE_TABLES:
            self.assertTrue(all(row[-1] is None for row in new_rows[table]))
            new_rows[table] = sorted((row[:-1] for row in new_rows[table]), key=repr)
        self.assertEqual(new_rows, old_rows)
        self.assertEqual(self.sql('PRAGMA foreign_key_check'), [])

        self.assertEqual(self.migrate(BEFORE)['from_version'], AFTER)
        self.assertEqual(schema(self.path), old_schema)
        self.assertEqual(everything(self.path), old_rows)

    def test_first_meaningful_fact_in_each_table_holds_rollback(self):
        for kind in ('grant',) + WRITE_TABLES:
            with self.subTest(kind=kind):
                self.setUp()
                stage = self.pipeline()
                if kind == 'grant':
                    self.grant()
                    self.sql('UPDATE delegation_grants SET revoked_ms=58')
                else:
                    self.write_as_agent(kind, stage)
                before = self.path.read_bytes()
                with self.assertRaises(MigrationError) as refused:
                    self.migrate(BEFORE)
                self.assertEqual(refused.exception.code, 'RECORDS_WOULD_BE_LOST')
                self.assertEqual(self.path.read_bytes(), before)


if __name__ == '__main__':
    unittest.main()
