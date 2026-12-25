from __future__ import annotations

from contextlib import closing
import hashlib
from pathlib import Path
import sqlite3
import unittest

from aim_next.instance_copy import create_dev_copy
import test_recovery_activation as recovery_tests


class WalBackupCase(unittest.TestCase):
    def setUp(self):
        self.fixture = recovery_tests.RecoveryActivationCase(methodName='runTest')
        self.addCleanup(self.fixture.doCleanups)
        self.fixture.setUp()

    def test_online_and_stopped_backups_restore_a_standalone_snapshot(self):
        path = self.fixture.path
        wal = path.with_name(path.name + '-wal')
        with closing(sqlite3.connect(path, isolation_level=None)) as writer:
            self.assertEqual(writer.execute('PRAGMA journal_mode=WAL').fetchone(), ('wal',))
            writer.execute('PRAGMA wal_autocheckpoint=0')
            main_before = path.read_bytes()
            writer.execute("UPDATE workspaces SET title='Exact WAL sentinel' WHERE id='first'")
            writer.execute("INSERT INTO operations(actor_id,id,fingerprint,kind,outcome,recorded_ms,writer_id) "
                           "SELECT actor_id,'wal-op',fingerprint,kind,json_set(outcome,'$.operation_id','wal-op'),"
                           "recorded_ms,writer_id FROM operations WHERE id='first'")
            media = self.fixture.ready_media()
            media_hash = hashlib.sha256(media.read_bytes()).hexdigest()
            self.assertEqual(path.read_bytes(), main_before, 'the sentinel must still reside in WAL')
            wal_before = wal.read_bytes()
            online = self.fixture.backup(name='online', bounded_copy=True)
            self.assertEqual(path.read_bytes(), main_before)
            self.assertEqual(wal.read_bytes(), wal_before)
            self.assertEqual(writer.execute('PRAGMA journal_mode').fetchone(), ('wal',))
        self.assertEqual(path.read_bytes()[18:20], b'\x02\x02', 'stopping leaves the source in WAL mode')
        stopped_before = path.read_bytes()
        stopped_wal = wal.read_bytes() if wal.exists() else b''
        stopped = self.fixture.backup(name='stopped')
        self.assertEqual(path.read_bytes(), stopped_before)
        self.assertEqual(wal.read_bytes() if wal.exists() else b'', stopped_wal)
        for receipt in (online, stopped):
            with self.subTest(bundle=receipt['bundle_path']):
                bundle = Path(receipt['bundle_path'])
                snapshot = bundle / 'data.sqlite3'
                self.assertEqual({p.name for p in bundle.iterdir()}, {'data.sqlite3', 'manifest.json', 'media'})
                snapshot.chmod(0o400)
                bundle.chmod(0o500)
                try:
                    with closing(sqlite3.connect(snapshot.as_uri() + '?mode=ro', uri=True)) as db:
                        self.assertEqual(db.execute('PRAGMA journal_mode').fetchone(), ('delete',))
                        self.check_snapshot_rows(db)
                finally:
                    bundle.chmod(0o700)
                    snapshot.chmod(0o600)
                self.assertEqual({p.name for p in bundle.iterdir()}, {'data.sqlite3', 'manifest.json', 'media'})
                manifest = self.fixture.api().inspect(str(bundle), expected_digest=receipt['bundle_digest'])
                self.assertEqual(manifest['media'], [
                    {'name': media.name, 'size': media.stat().st_size, 'sha256': media_hash},
                ])
                destination = self.fixture.root / (bundle.name + '-restore')
                create_dev_copy(str(bundle), receipt['bundle_digest'], str(destination))
                with closing(sqlite3.connect(destination / 'data.sqlite3')) as restored:
                    self.check_snapshot_rows(restored)
                restored_media = destination / 'data.sqlite3.media' / media.name
                self.assertEqual(hashlib.sha256(restored_media.read_bytes()).hexdigest(), media_hash)

    def check_snapshot_rows(self, db):
        self.assertEqual(db.execute('PRAGMA integrity_check').fetchall(), [('ok',)])
        self.assertEqual(db.execute('SELECT id,title FROM workspaces').fetchall(),
                         [('first', 'Exact WAL sentinel')])
        self.assertEqual(db.execute("SELECT id,kind,json_extract(outcome,'$.operation_id') "
                                    "FROM operations ORDER BY id").fetchall(),
                         [('first', 'workspace.create', 'first'), ('wal-op', 'workspace.create', 'wal-op')])
