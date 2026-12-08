from __future__ import annotations

import sqlite3
import unittest

from aim_next.agent_roles import AGENT_ROLES, OPERATE_UP
from aim_next.migrations import MigrationError, STEPS, migrate
from aim_next.store import SCHEMA_VERSION
import test_store as fixture
from tests.historical_fixture import ROLE_VERSIONS
from tests.migration_fixtures import everything, schema


BEFORE, AFTER = ROLE_VERSIONS
CATALOG_BEFORE, CATALOG_AFTER = next((before, after) for before, after, up, _down, _occupied in STEPS
                                     if up is OPERATE_UP)


class RoleMigrationCase(unittest.TestCase):
    setUp = fixture.StoreCase.setUp
    sql = fixture.StoreCase.sql

    def migrate(self, version):
        return migrate(self.path, 'test-instance', self.binding, version)

    def record(self, actor='agent-a', version=1, roles=1, editor='owner', time=42):
        self.sql('INSERT INTO agent_role_versions(actor_id,version,role_mask,editor_id,recorded_ms) VALUES(?,?,?,?,?)',
                 (actor, version, roles, editor, time))

    def test_fresh_schema_keeps_many_roles_and_an_attributed_clear(self):
        self.assertEqual(self.sql("SELECT value FROM metadata WHERE key='schema_version'"), [(SCHEMA_VERSION,)])
        self.assertEqual(AGENT_ROLES, ('intake', 'build', 'preview', 'audit', 'operate'))
        self.assertEqual(self.sql('SELECT * FROM agent_role_versions'), [])
        self.record(roles=127)
        self.record(version=2, roles=0, time=69)
        self.record(actor='agent-b', roles=4)
        self.assertEqual(self.sql('SELECT * FROM agent_role_versions ORDER BY actor_id,version'), [
            ('agent-a', 1, 127, 'owner', 42, 0), ('agent-a', 2, 0, 'owner', 69, 0),
            ('agent-b', 1, 4, 'owner', 42, 0),
        ])
        self.assertEqual(self.sql('PRAGMA foreign_key_check'), [])

    def test_role_history_is_immutable_and_accepts_only_valid_sets_for_agents(self):
        self.record(roles=3)
        for invalid in ({'actor': 'owner'}, {'actor': 'unknown'}, {'version': 0}, {'version': 1.5},
                        {'roles': -1}, {'roles': 128}, {'roles': 1.5}, {'time': -1}):
            with self.subTest(invalid=invalid), self.assertRaises(sqlite3.IntegrityError):
                self.record(**invalid)
        for statement in (
            "INSERT OR REPLACE INTO agent_role_versions(actor_id,version,role_mask,editor_id,recorded_ms) "
            "VALUES('agent-a',1,4,'owner',96)",
            'UPDATE agent_role_versions SET role_mask=4',
            'UPDATE agent_role_versions SET operate=1',
            'DELETE FROM agent_role_versions',
        ):
            with self.subTest(statement=statement), self.assertRaises(sqlite3.IntegrityError):
                self.sql(statement)
        self.assertEqual(self.sql('SELECT * FROM agent_role_versions'), [('agent-a', 1, 3, 'owner', 42, 0)])

    def test_historical_upgrade_and_empty_rollback_preserve_existing_records(self):
        self.migrate(AFTER)
        fresh_layout = schema(self.path)
        self.assertEqual(self.migrate(BEFORE)['from_version'], AFTER)
        self.sql("INSERT INTO retirements VALUES('record','agent-b',12,'owner','instance','agent-a')")
        old_layout, old_rows = schema(self.path), everything(self.path)
        self.assertNotIn('agent_role_versions', old_rows)

        self.assertEqual(self.migrate(AFTER)['from_version'], BEFORE)
        self.assertEqual(schema(self.path), fresh_layout)
        self.assertEqual(everything(self.path), dict(old_rows, agent_role_versions=[]))
        self.assertEqual(self.sql('PRAGMA foreign_key_check'), [])

        self.assertEqual(self.migrate(BEFORE)['from_version'], AFTER)
        self.assertEqual(schema(self.path), old_layout)
        self.assertEqual(everything(self.path), old_rows)
        self.assertEqual(self.sql('PRAGMA foreign_key_check'), [])

    def test_first_role_revision_holds_rollback_even_for_an_empty_set(self):
        self.record(roles=0)
        before = self.path.read_bytes()
        with self.assertRaises(MigrationError) as refused:
            self.migrate(BEFORE)
        self.assertEqual(refused.exception.code, 'RECORDS_WOULD_BE_LOST')
        self.assertEqual(self.path.read_bytes(), before)

    def test_catalog_upgrade_and_rollback_keep_every_older_role_revision(self):
        self.migrate(CATALOG_AFTER)
        fresh_layout = schema(self.path)
        self.migrate(CATALOG_BEFORE)
        self.record(roles=1)
        self.record(version=2, roles=2 | 16 | 64)
        self.record(actor='agent-b', roles=4 | 8 | 32)
        old_layout, old_rows = schema(self.path), everything(self.path)
        self.assertEqual(self.migrate(CATALOG_AFTER)['from_version'], CATALOG_BEFORE)
        self.assertEqual(schema(self.path), fresh_layout)
        widened = everything(self.path)
        self.assertEqual(widened.pop('agent_role_versions'), [
            (*row, 0) for row in old_rows['agent_role_versions']
        ])
        self.assertEqual(widened, {key: rows for key, rows in old_rows.items() if key != 'agent_role_versions'})
        self.assertEqual(self.sql('PRAGMA foreign_key_check'), [])
        self.assertEqual(self.migrate(CATALOG_BEFORE)['from_version'], CATALOG_AFTER)
        self.assertEqual(schema(self.path), old_layout)
        self.assertEqual(everything(self.path), old_rows)

    def test_operate_history_blocks_rollback_even_after_the_role_is_cleared(self):
        self.migrate(CATALOG_AFTER)
        with self.assertRaises(sqlite3.IntegrityError):
            self.sql("INSERT INTO agent_role_versions VALUES ('agent-a',1,0,'owner',42,2)")
        self.sql("INSERT INTO agent_role_versions VALUES ('agent-a',1,0,'owner',42,1)")
        self.record(version=2, roles=0)
        before = self.path.read_bytes()
        with self.assertRaises(MigrationError) as refused:
            self.migrate(CATALOG_BEFORE)
        self.assertEqual(refused.exception.code, 'RECORDS_WOULD_BE_LOST')
        self.assertEqual(self.path.read_bytes(), before)
