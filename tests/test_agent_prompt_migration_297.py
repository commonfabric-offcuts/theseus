from __future__ import annotations

import sqlite3
import unittest
from unittest.mock import patch

from aim_next import migrations
from aim_next.store import SCHEMA_VERSION
import test_store as fixture


class PromptMigrationCase(unittest.TestCase):
    setUp_store = fixture.StoreCase.setUp
    workspace = fixture.StoreCase.workspace
    sql = fixture.StoreCase.sql
    command = fixture.StoreCase.command

    def setUp(self):
        self.setUp_store()
        self.workspace()

    def seat(self, name, role):
        version = self.store.view('owner', 'workspace', {'workspace_id': 'w1'})['workspace']['version']
        receipt = self.command('workspace.hosted_seat_add', {'name': name, 'role': role},
                               {'workspace_id': 'w1'}, {'workspace_revision': version})
        self.assertEqual(receipt['status'], 'committed', receipt)
        return receipt['result']['agent']['id']

    def migrate(self, target=None):
        return migrations.migrate(self.path, 'test-instance', self.binding, target)

    def versions(self):
        return self.sql('SELECT actor_id,version,body,editor_id,recorded_ms FROM agent_prompt_versions ORDER BY actor_id')

    def roles(self):
        return self.sql('SELECT agent_id,1,role,inviter_id,created_ms FROM hosted_seats ORDER BY agent_id')

    def test_fresh_store_seeds_new_seats_without_importing_local_files(self):
        self.assertEqual(self.sql("SELECT value FROM metadata WHERE key='schema_version'"), [(SCHEMA_VERSION,)])
        self.assertEqual(self.versions(), [])
        self.seat('New seat', 'Read the handoff.')
        self.assertEqual(self.versions(), self.roles())
        self.assertEqual(self.sql('PRAGMA foreign_key_check'), [])

    def test_upgrade_copies_original_roles_and_new_seats_get_the_same_baseline(self):
        first = self.seat('Before', 'Read first.\nKeep the exact words. ☑')
        original = self.roles()
        self.assertEqual(self.migrate('80')['from_version'], SCHEMA_VERSION)
        self.assertEqual(self.sql("SELECT name FROM sqlite_master WHERE name='agent_prompt_versions'"), [])
        with patch('pathlib.Path.read_text', side_effect=AssertionError('Migration must only read stored data')):
            self.assertEqual(self.migrate('81')['from_version'], '80')
        self.assertEqual(self.versions(), original)
        self.migrate()
        second = self.seat('After', 'Read the handoff.')
        expected = self.roles()
        copied = self.versions()
        self.assertEqual(copied, expected)
        self.assertEqual(set(row[0] for row in copied), {first, second})
        self.assertEqual(self.sql('PRAGMA foreign_key_check'), [])
        self.migrate('80')
        self.migrate()
        self.assertEqual(self.versions(), expected)

    def test_first_prompt_the_old_schema_cannot_rebuild_refuses_rollback(self):
        agent = self.seat('Scribe', 'Read the handoff.')
        self.sql("INSERT INTO agent_prompt_versions(actor_id,version,body,editor_id,recorded_ms,source_kind) "
                 "VALUES(?,2,'Read the handoff.','owner',50,'seat_file')", (agent,))
        before = self.path.read_bytes()
        with self.assertRaises(migrations.MigrationError) as failed:
            self.migrate('80')
        self.assertEqual(failed.exception.code, 'RECORDS_WOULD_BE_LOST')
        self.assertEqual(self.path.read_bytes(), before)
        with self.assertRaises(sqlite3.IntegrityError):
            self.sql("UPDATE agent_prompt_versions SET body='Changed' WHERE actor_id=?", (agent,))

    def test_replace_keeps_the_original_version_and_the_first_seat_import(self):
        insert = ('INSERT OR REPLACE INTO agent_prompt_versions(actor_id,version,body,editor_id,recorded_ms,source_kind) '
                  "VALUES('agent-a',?,?,'owner',50,?)")
        self.sql(insert, (1, 'First seat file', 'seat_file'))
        for attempt in ((1, 'Replacement edit', 'edit'), (2, 'Second file', 'seat_file')):
            with self.assertRaises(sqlite3.IntegrityError):
                self.sql(insert, attempt)
        self.assertEqual(self.sql('SELECT version,body,source_kind FROM agent_prompt_versions'),
                         [(1, 'First seat file', 'seat_file')])


if __name__ == '__main__':
    unittest.main()
