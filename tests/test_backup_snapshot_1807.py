from __future__ import annotations

from contextlib import closing
from pathlib import Path
import sqlite3
import time
import unittest
from unittest import mock

from aim_next import Store, backup
from aim_next.instance_copy import create_dev_copy
import test_recovery_activation as recovery_tests


def boundary(db):
    return dict(db.execute("SELECT key,value FROM metadata WHERE key IN ('commit_seq','commit_id')"))


def sentinels(db):
    return [row[0] for row in db.execute('SELECT id FROM workspaces ORDER BY id')]


def commit(writer, key):
    # Exercise WAL before Store itself switches journal mode. Each sentinel
    # and its durable commit identity change in the same real transaction.
    with writer:
        writer.execute('BEGIN IMMEDIATE')
        writer.execute("INSERT INTO workspaces SELECT ?,owner_id,?,purpose,coordinator_id,1 "
                       "FROM workspaces WHERE id='first'", (key, key))
        Store._advance_commit_seq(writer)


class BackupSnapshotCase(unittest.TestCase):
    def setUp(self):
        self.fx = recovery_tests.RecoveryActivationCase(methodName='runTest')
        self.addCleanup(self.fx.doCleanups)
        self.fx.setUp()
        self.writer = sqlite3.connect(self.fx.path, isolation_level=None, timeout=.25)
        self.addCleanup(self.writer.close)
        # Guarantee six non-final 64-page steps regardless of schema size.
        page_size = self.writer.execute('PRAGMA page_size').fetchone()[0]
        self.writer.execute('CREATE TABLE padding (data BLOB)')
        self.writer.execute('INSERT INTO padding VALUES (zeroblob(?))', (384 * page_size,))

    def test_online_snapshot(self):
        self.check_wal(True)

    def test_stopped_snapshot(self):
        self.check_wal(False)

    def check_wal(self, bounded):
        media = self.fx.ready_media()
        digest = recovery_tests.digest(media)
        writer = self.writer
        self.assertEqual(writer.execute('PRAGMA journal_mode=WAL').fetchone(), ('wal',))
        writer.execute('PRAGMA wal_autocheckpoint=0')
        self.assertEqual(writer.execute('PRAGMA wal_checkpoint(TRUNCATE)').fetchone(), (0, 0, 0))
        main = recovery_tests.digest(self.fx.path)
        commit(writer, 'before')
        before = boundary(writer)
        self.assertEqual(recovery_tests.digest(self.fx.path), main)
        later = []
        steps = []
        notify = backup._CopyProgress.__call__

        def step(progress, status, left, total):
            notify(progress, status, left, total)
            steps.append((status, left, time.time_ns() // 1_000_000))
            if status == 0 and len(later) < 6:
                key = 'during-%d' % len(later)
                commit(writer, key)
                later.append(key)

        with mock.patch.object(backup._CopyProgress, '__call__', step):
            receipt = self.fx.backup(bounded_copy=bounded)
        self.assertEqual(len(later), 6)
        self.assertEqual(writer.execute('PRAGMA journal_mode').fetchone(), ('wal',))
        self.assertEqual(writer.execute('PRAGMA wal_checkpoint(TRUNCATE)').fetchone(), (0, 0, 0))
        self.assertEqual(sentinels(writer), ['before', *later, 'first'])
        after = boundary(writer)
        self.assertEqual(int(after['commit_seq']), int(before['commit_seq']) + 6)
        self.assertNotEqual(after['commit_id'], before['commit_id'])
        self.assertEqual(receipt['stalled_steps'], 0)
        self.assertEqual(receipt['busy_callbacks'], 0)
        self.assertTrue(all(b[1] < a[1] for a, b in zip(steps, steps[1:])), steps)
        self.assertEqual(steps[-1][:2], (101, 0))
        self.assertGreaterEqual(receipt['snapshot_at_ms'], steps[-1][2])
        self.assertEqual({k: receipt[k] for k in before}, before)

        bundle = Path(receipt['bundle_path'])
        snapshot = bundle / 'data.sqlite3'
        snapshot.chmod(0o400)
        bundle.chmod(0o500)
        try:
            with closing(sqlite3.connect(snapshot.as_uri() + '?mode=ro', uri=True)) as db:
                self.assertEqual(db.execute('PRAGMA journal_mode').fetchone(), ('delete',))
                self.check_contents(db, before)
        finally:
            bundle.chmod(0o700)
            snapshot.chmod(0o600)
        self.assertEqual({p.name for p in bundle.iterdir()}, {'data.sqlite3', 'manifest.json', 'media'})
        manifest = self.fx.api().inspect(str(bundle), expected_digest=receipt['bundle_digest'])
        self.assertEqual({k: manifest['metadata'][k] for k in before}, before)
        self.assertEqual(manifest['media'], [{'name': media.name, 'size': media.stat().st_size, 'sha256': digest}])
        restored = self.fx.root / 'restored'
        create_dev_copy(str(bundle), receipt['bundle_digest'], str(restored))
        with closing(sqlite3.connect(restored / 'data.sqlite3')) as db:
            self.check_contents(db, before)
        self.assertEqual(recovery_tests.digest(restored / 'data.sqlite3.media' / media.name), digest)

    def check_contents(self, db, expected):
        self.assertEqual(db.execute('PRAGMA integrity_check').fetchall(), [('ok',)])
        self.assertEqual(boundary(db), expected)
        self.assertEqual(sentinels(db), ['before', 'first'])

    def test_delete_allows_writer_between_steps_and_reports_final_copy(self):
        self.assertEqual(self.writer.execute('PRAGMA journal_mode=DELETE').fetchone(), ('delete',))

        def write_once():
            if 'during' not in sentinels(self.writer):
                commit(self.writer, 'during')

        receipt = self.fx.backup_steps(write_once, bounded_copy=True)
        expected = boundary(self.writer)
        self.assertEqual({k: receipt[k] for k in expected}, expected)
        with closing(sqlite3.connect(Path(receipt['bundle_path']) / 'data.sqlite3')) as db:
            self.assertEqual(sentinels(db), ['during', 'first'])
            self.assertEqual(boundary(db), expected)

    def test_lost_pin_cannot_publish_a_different_commit(self):
        self.assertEqual(self.writer.execute('PRAGMA journal_mode=WAL').fetchone(), ('wal',))
        commit(self.writer, 'before')
        before = boundary(self.writer)
        copy = backup._CopyProgress.copy
        metadata = backup.io.metadata
        inspected = []

        def lose_pin(progress, source, snapshot):
            self.assertTrue(source.in_transaction)
            source.rollback()
            commit(self.writer, 'later')
            copy(progress, source, snapshot)

        def observe(db, code):
            result = metadata(db, code)
            inspected.append({k: result[k] for k in before})
            return result

        with mock.patch.object(backup._CopyProgress, 'copy', lose_pin), \
                mock.patch.object(backup.io, 'metadata', observe):
            self.fx.refused(lambda: self.fx.backup(bounded_copy=True), 'BACKUP_UNCONFIRMED')
        after = boundary(self.writer)
        self.assertNotEqual(before['commit_id'], after['commit_id'])
        self.assertEqual(inspected, [before, after])
        self.assertFalse((self.fx.root / 'bundle').exists())

    def test_wal_deadline_releases_reader_and_discards_bundle(self):
        self.assertEqual(self.writer.execute('PRAGMA journal_mode=WAL').fetchone(), ('wal',))
        with mock.patch.object(backup, 'SQLITE_COPY_TIMEOUT_SECONDS', 0):
            error = self.fx.refused(lambda: self.fx.backup_steps(
                lambda: commit(self.writer, 'during'), bounded_copy=True), 'DATABASE_BUSY')
        self.assertTrue(error.retryable)
        self.assertFalse((self.fx.root / 'bundle').exists())
        self.assertEqual(self.writer.execute('PRAGMA wal_checkpoint(TRUNCATE)').fetchone(), (0, 0, 0))
        self.assertEqual(sentinels(self.writer), ['during', 'first'])
