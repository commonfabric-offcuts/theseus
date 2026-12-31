"""Deployment must preserve the reader's boundary even across a second WAL commit."""
from __future__ import annotations

from contextlib import closing
import fcntl
import json
import os
from pathlib import Path
import sys
import unittest
from unittest import mock

from aim_next import backup
from aim_next.sqlite_runtime import sqlite3
from aim_next.instance_copy import create_dev_copy
from test_backup_snapshot_1807 import boundary, commit, sentinels
import test_recovery_activation as recovery_tests
import test_tools_deploy as deploy_tests


@unittest.skipUnless(sys.platform == 'darwin', 'APFS and F_NOCACHE')
class ReleaseBackup(unittest.TestCase):
    def setUp(self):
        self.fx = recovery_tests.RecoveryActivationCase(methodName='runTest')
        self.addCleanup(self.fx.doCleanups)
        self.fx.setUp()
        self.blob = self.fx.ready_media()
        self.writer = sqlite3.connect(self.fx.path, isolation_level=None, timeout=.25)
        self.addCleanup(self.writer.close)
        self.writer.execute('PRAGMA journal_mode=WAL')
        self.writer.execute('PRAGMA wal_autocheckpoint=0')
        self.writer.execute('PRAGMA wal_checkpoint(TRUNCATE)')
        commit(self.writer, 'before')
        self.before = boundary(self.writer)
        self.target = self.fx.root / 'bundle' / 'data.sqlite3'

    def check_restore(self, receipt):
        self.assertEqual({k: receipt[k] for k in self.before}, self.before)
        self.assertEqual({f.name for f in self.target.parent.iterdir()}, {'manifest.json', 'media', 'data.sqlite3'})
        self.assertEqual(self.target.read_bytes()[18:20], b'\x01\x01')
        restored = self.fx.root / 'restored'
        create_dev_copy(receipt['bundle_path'], receipt['bundle_digest'], str(restored))
        with closing(sqlite3.connect(restored / 'data.sqlite3')) as db:
            self.assertEqual(db.execute('PRAGMA integrity_check').fetchall(), [('ok',)])
            self.assertEqual(boundary(db), self.before)
            self.assertEqual(sentinels(db), ['before', 'first'])
        self.assertEqual((restored / 'data.sqlite3.media' / self.blob.name).read_bytes(), self.blob.read_bytes())
        self.check_cleanup()

    def check_cleanup(self):
        self.assertEqual(list(self.fx.path.parent.glob('.backup-*')), [])
        self.assertEqual(self.writer.execute('PRAGMA wal_checkpoint(TRUNCATE)').fetchone(), (0, 0, 0))

    def test_writer_between_main_and_wal_clones_and_during_stream(self):
        from aim_next import backup_clone
        clone, write, control = backup_clone._clone, os.write, fcntl.fcntl
        seen = []

        def race(source, dest):
            if source == Path(str(self.fx.path) + '-wal'):
                commit(self.writer, 'between')
                later = self.blob.with_name('b-later')
                later.write_bytes(self.blob.read_bytes())
                later.chmod(0o600)
                self.writer.execute("INSERT INTO media_intents SELECT 'later',actor_id,revision,state,'new-op',"
                                    "authority_id,authority_epoch,name,content_type,size_bytes,sha256,?,inline "
                                    "FROM media_intents WHERE id='private'", (later.name,))
            return clone(source, dest)

        def observe(fd, cmd, *args):
            if cmd == fcntl.F_NOCACHE:
                seen.append((os.fstat(fd).st_ino, args))
            return control(fd, cmd, *args)

        def partial(fd, data):
            if 'stream' not in sentinels(self.writer):
                commit(self.writer, 'stream')
            return write(fd, data[:32768])

        with mock.patch.object(backup_clone, '_clone', race), mock.patch.object(fcntl, 'fcntl', observe), \
                mock.patch.object(os, 'write', partial), \
                mock.patch.object(backup._CopyProgress, 'copy', side_effect=AssertionError('online fallback')):
            receipt = self.fx.backup(release_copy=True, bounded_copy=True)
            with mock.patch.object(sqlite3, 'connect', side_effect=AssertionError('reopened SQLite')):
                backup.inspect_release(receipt['bundle_path'], expected_digest=receipt['bundle_digest'])
        self.assertEqual(sentinels(self.writer), ['before', 'between', 'first', 'stream'])
        self.assertEqual(len(backup.media_rows(self.writer)), 2)
        self.assertEqual([p.name for p in (self.target.parent / 'media').iterdir()], [self.blob.name])
        self.assertEqual(seen.count((self.target.stat().st_ino, (1,))), 2)
        self.assertTrue(any(inode != self.target.stat().st_ino and args == (1,) for inode, args in seen))
        self.check_restore(receipt)

    def test_changed_index_and_unavailable_clone_keep_original_pin(self):
        from aim_next import backup_clone
        clone = backup_clone._clone

        def race(source, dest):
            if dest.name == 'after':
                commit(self.writer, 'after-pin')
            return clone(source, dest)

        with mock.patch.object(backup_clone, '_clone', race):
            receipt = self.fx.backup(release_copy=True)
        self.assertNotIn('streamed', receipt)
        self.assertNotEqual(boundary(self.writer), self.before)
        self.check_restore(receipt)
        with mock.patch.object(backup_clone, '_clone', return_value=False):
            second = self.fx.backup(name='second', release_copy=True)
        self.assertNotIn('streamed', second)
        self.assertEqual(second['commit_id'], boundary(self.writer)['commit_id'])
        self.check_cleanup()

    def test_release_hash_rejects_corruption_sidecars_and_changed_media(self):
        receipt = self.fx.backup(release_copy=True)
        self.assertTrue(receipt['streamed'])

        def verify():
            return backup.inspect_release(receipt['bundle_path'], expected_digest=receipt['bundle_digest'])

        sidecar = self.target.with_name('data.sqlite3-wal')
        sidecar.touch()
        self.fx.refused(verify, 'BUNDLE_INVALID')
        sidecar.unlink()
        for path in (self.target, self.target.parent / 'media' / self.blob.name):
            with path.open('r+b') as file:
                original = file.read(1)
                file.seek(0)
                file.write(bytes([original[0] ^ 1]))
                file.flush()
                self.fx.refused(verify, 'BUNDLE_INVALID')
                file.seek(0)
                file.write(original)
        self.assertEqual(verify(), backup.inspect(receipt['bundle_path']))
        self.check_cleanup()

    def test_timeout_and_stream_failure_discard_private_and_bounded_output(self):
        from aim_next import backup_clone
        with mock.patch.object(backup, 'SQLITE_COPY_TIMEOUT_SECONDS', 0):
            error = self.fx.refused(lambda: self.fx.backup(release_copy=True, bounded_copy=True), 'DATABASE_BUSY')
        self.assertTrue(error.retryable)
        self.assertFalse(self.target.parent.exists())
        self.check_cleanup()
        with mock.patch.object(backup_clone, 'stream', side_effect=OSError('fault')):
            self.fx.refused(lambda: self.fx.backup(release_copy=True, bounded_copy=True), 'BACKUP_UNCONFIRMED')
        self.assertFalse(self.target.parent.exists())
        self.check_cleanup()

    def test_rollback_source_keeps_the_online_api(self):
        self.assertEqual(self.writer.execute('PRAGMA journal_mode=DELETE').fetchone(), ('delete',))
        with mock.patch.object(backup.backup_clone, '_clone', side_effect=AssertionError('unexpected clone')):
            receipt = self.fx.backup(release_copy=True)
        self.assertNotIn('streamed', receipt)
        self.assertEqual(backup.inspect(receipt['bundle_path'])['metadata']['commit_id'], self.before['commit_id'])

    def test_empty_wal_ignores_a_later_commit_even_without_an_identity_change(self):
        from aim_next import backup_clone
        clone = backup_clone._clone
        self.check_cleanup()

        def race(source, dest):
            if dest.name == 'snapshot-wal':
                self.writer.execute("DELETE FROM workspaces WHERE id='before'")
            return clone(source, dest)

        with mock.patch.object(backup_clone, '_clone', race):
            receipt = self.fx.backup(release_copy=True)
        self.assertTrue(receipt['streamed'])
        self.assertEqual(sentinels(self.writer), ['first'])
        self.check_restore(receipt)

    def test_stream_error_cannot_leave_a_private_copy_or_completion_marker(self):
        from aim_next import backup_clone
        for failure in (0, OSError('short device write'), KeyboardInterrupt()):
            with self.subTest(failure=failure), mock.patch.object(backup_clone.os, 'write', side_effect=[failure]):
                self.fx.refused(lambda: self.fx.backup(release_copy=True), 'BACKUP_UNCONFIRMED')
                self.assertFalse(self.target.parent.exists())
                self.check_cleanup()

    def test_low_space_and_torn_frame_fall_back_to_the_pinned_reader(self):
        from aim_next import backup_clone
        clone = backup_clone._clone

        def torn(source, dest):
            copied = clone(source, dest)
            if dest.name == 'snapshot-wal':
                commit(self.writer, 'late')
                with dest.open('r+b') as file:
                    file.truncate(32)
            return copied

        with mock.patch.object(backup_clone, '_clone', torn):
            receipt = self.fx.backup(release_copy=True)
        self.assertNotIn('streamed', receipt)
        self.check_restore(receipt)
        with mock.patch.object(backup_clone.shutil, 'disk_usage', return_value=mock.Mock(free=49_999_999_999)):
            second = self.fx.backup(name='small', release_copy=True)
        self.assertNotIn('streamed', second)
        self.check_cleanup()

    def test_short_read_and_mid_copy_deadline_discard_both_outputs(self):
        from aim_next import backup_clone
        scan = backup_clone.scan
        read = os.read

        def short(path, **options):
            def premature_eof(fd, size):
                if os.fstat(fd).st_ino == path.stat().st_ino:
                    return b''
                return read(fd, size)
            with mock.patch.object(os, 'read', premature_eof):
                return scan(path, **options)

        with mock.patch.object(backup_clone, 'scan', short):
            self.fx.refused(lambda: self.fx.backup(release_copy=True), 'BACKUP_UNCONFIRMED')
        self.assertFalse(self.target.parent.exists())
        self.check_cleanup()

        tick = backup._CopyProgress.tick
        observations = []

        def expire(progress):
            if self.target.exists():
                observations.append(self.target.stat().st_size)
                progress.started -= backup.SQLITE_COPY_TIMEOUT_SECONDS
            tick(progress)
        with mock.patch.object(backup._CopyProgress, 'tick', expire):
            error = self.fx.refused(lambda: self.fx.backup(release_copy=True, bounded_copy=True), 'DATABASE_BUSY')
        self.assertTrue(error.retryable)
        self.assertGreater(observations[0], 0)
        self.assertFalse(self.target.parent.exists())
        self.check_cleanup()

    def test_pin_time_precedes_capture_and_delayed_stream_writes(self):
        from aim_next import backup_clone
        metadata, capture, stream = backup.io.metadata, backup_clone.capture, backup_clone.stream
        elapsed = 0

        def delayed_metadata(*args):
            nonlocal elapsed
            result = metadata(*args)
            if not elapsed:
                elapsed += 3
            return result

        def delayed_capture(*args):
            nonlocal elapsed
            elapsed += 2
            return capture(*args)

        def delayed_stream(*args):
            nonlocal elapsed
            elapsed += 7
            commit(self.writer, 'after-pin')
            return stream(*args)

        with mock.patch.object(backup, 'time') as clock, \
                mock.patch.object(backup.io, 'metadata', delayed_metadata), \
                mock.patch.object(backup_clone, 'capture', delayed_capture), \
                mock.patch.object(backup_clone, 'stream', delayed_stream):
            clock.perf_counter.side_effect = lambda: float(elapsed)
            clock.time_ns.side_effect = lambda: (100 + elapsed) * 1_000_000_000
            receipt = self.fx.backup(release_copy=True, bounded_copy=True)
        self.assertEqual(receipt['pinned_at_ms'], 100_000)
        self.assertEqual(receipt['snapshot_at_ms'], 112_000)
        self.assertEqual((receipt['pin_seconds'], receipt['stream_seconds']), (5., 7.))
        self.assertNotEqual(boundary(self.writer), self.before)
        self.check_restore(receipt)

    def test_first_index_clone_counts_toward_the_online_deadline(self):
        from aim_next import backup_clone
        index = backup_clone._index
        elapsed = 0.

        def slow_first(path, dest):
            nonlocal elapsed
            result = index(path, dest)
            if dest.name == 'before':
                elapsed += backup.SQLITE_COPY_TIMEOUT_SECONDS + 1
            return result

        with mock.patch.object(backup.time, 'perf_counter', side_effect=lambda: elapsed), \
                mock.patch.object(backup_clone, '_index', slow_first), \
                mock.patch.object(backup_clone, 'capture', side_effect=AssertionError('already over budget')):
            error = self.fx.refused(lambda: self.fx.backup(release_copy=True, bounded_copy=True), 'DATABASE_BUSY')
        self.assertTrue(error.retryable)
        self.assertEqual(error.evidence['copy_seconds'], elapsed)
        self.assertFalse(self.target.parent.exists())
        self.check_cleanup()


class DeployGap(deploy_tests.Restarting):
    def probe(self, destination, **extra):
        dest = destination.stat()
        receipt = dict(bundle_path=str(destination), bundle_identity=[dest.st_dev, dest.st_ino],
                       bundle_digest='a' * 64, snapshot_at_ms=109_000, **extra)
        return mock.Mock(returncode=0, stdout=json.dumps(receipt), stderr='')

    def test_refuse_invalid_pin_before_stopping(self):
        from tools import deploy
        for fields in ({}, {'pinned_at_ms': None}, {'pinned_at_ms': True}, {'pinned_at_ms': 1.5},
                       {'pinned_at_ms': '100000'}, {'pinned_at_ms': -1}, {'pinned_at_ms': 109_001}):
            with self.assertRaises(deploy.Refused, msg=repr(fields)):
                deploy.online_backup_receipt(self.instance, self.probe(self.instance, streamed=True, **fields))
        for fields in ({'streamed': 1, 'pinned_at_ms': 109_000}, {'pinned_at_ms': 100_000}):
            with self.assertRaises(deploy.Refused, msg=repr(fields)):
                deploy.online_backup_receipt(self.instance, self.probe(self.instance, **fields))
        deploy.online_backup_receipt(self.instance, self.probe(self.instance, streamed=True, pinned_at_ms=109_000))

    def check_gap(self, expected, **fields):
        from tools import deploy

        def copy(config, destination, verify, **options):
            self.assertIsNotNone(options.get('candidate'))
            destination.mkdir(mode=0o700)
            return self.probe(destination, **fields)

        # FakeHost has no staged native runtime or Git checkout. Only the
        # receipt, server-stop timestamp and recorded gap are under test.
        with mock.patch.object(deploy, 'check_sqlite_runtime'), \
                mock.patch.object(deploy, 'take_backup', copy), \
                mock.patch.object(deploy.time, 'time_ns', return_value=112_000_000_000):
            self.completed(deploy_tests.FakeHost(self.config))
        record = json.loads((self.evidence / '04-backup.json').read_text())
        self.assertEqual(record['snapshot_to_stop_seconds'], expected)

    def test_streamed_gap_includes_private_transfer(self):
        self.check_gap(12., streamed=True, pinned_at_ms=100_000)

    def test_older_receipt_keeps_completion_gap(self):
        self.check_gap(3.)
