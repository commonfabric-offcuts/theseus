from __future__ import annotations

import os
from pathlib import Path
from queue import Queue
import select
import subprocess
import tempfile
import unittest
from unittest import mock

from aim_next import cli, journal, live
from aim_next.effects_watch import NativeWatch, WatchError
from aim_next.sqlite_runtime import sqlite3
import test_agent_verbs


def change_attribute(path, value):
    # Simulate a provenance change on open without using a system attribute.
    subprocess.run(['/usr/bin/xattr', '-w', 'org.theseus.watch-test', value, path], check=True)


def hint(path):
    st = path.stat()
    os.utime(path, ns=(st.st_atime_ns, st.st_mtime_ns + 1_000_000_000))


@unittest.skipUnless(journal.preferred() == 'wal', 'needs SQLite with the WAL reset fix')
class WatchReaders(test_agent_verbs.AgentVerbCase):
    def setUp(self):
        super().setUp()
        # Keep a WAL under both observers. Closing the last reader would
        # otherwise checkpoint and remove it, generating unrelated events.
        pin = sqlite3.connect(self.path, isolation_level=None)
        self.addCleanup(pin.close)
        pin.execute('BEGIN')
        pin.execute('SELECT * FROM metadata').fetchall()
        self.wal = Path(str(self.path) + '-wal')

    def test_watch_once_skips_attribute_reads_but_sees_hint_and_delivery(self):
        wait = NativeWatch.wait
        steps = iter(['one', 'two', 'three', 'hint', 'commit'])

        def step(watch, timeout):
            action = next(steps)
            if action == 'commit':
                self.assertEqual(changes.call_count, 2)
                self.assertEqual(self.watch_post('new delivery')[0], 0)
            else:
                self.assertEqual(changes.call_count, 1)
                if action == 'hint':
                    hint(self.wal)
                else:
                    change_attribute(self.wal, action)
            return wait(watch, 1)

        with mock.patch.object(NativeWatch, 'wait', step), \
                mock.patch.object(cli.Agent, 'changes', autospec=True, side_effect=cli.Agent.changes) as changes:
            code, out, err = self.run_cli('watch', '--once', actor='agent-b')
        self.assertEqual(code, 0, err)
        self.assertIn('new delivery', out)

    def test_live_feed_skips_attribute_reads_but_sees_hint_and_commit(self):
        # Synchronize on each return to the kernel, without relying on sleeps
        # or assuming a quiescent feed from the absence of browser messages.
        waiting = Queue()

        class Watch(NativeWatch):
            def wait(self, timeout):
                waiting.put(read.call_count)
                return super().wait(timeout)

        with mock.patch.object(live, 'NativeWatch', Watch), \
                mock.patch.object(live.LiveFeed, '_read_seq', autospec=True, side_effect=live.LiveFeed._read_seq) as read:
            feed = live.LiveFeed(self.path)
            try:
                self.assertEqual(waiting.get(timeout=3), 1)
                seq = feed.seq
                for value in ['one', 'two', 'three']:
                    change_attribute(self.wal, value)
                    self.assertEqual(waiting.get(timeout=3), 1)
                hint(self.wal)
                self.assertEqual(waiting.get(timeout=3), 2)
                self.assertEqual(feed.seq, seq)
                stream = feed.subscribe()
                try:
                    self.assertEqual(self.watch_post('new commit')[0], 0)
                    self.assertEqual(select.select([stream], [], [], 3)[0], [stream])
                    self.assertGreater(feed.state()[0], seq)
                finally:
                    feed.unsubscribe(stream)
            finally:
                feed.stop()


class DataEvents(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name).resolve() / 'data.sqlite3'
        self.wal = Path(str(self.path) + '-wal')
        # Disposable regular files for destructive vnode tests. No SQLite
        # connections, even on builds using the rollback journal.
        self.path.write_bytes(b'main')
        self.wal.write_bytes(b'wal!')
        with mock.patch.object(journal, 'preferred', return_value='wal'):
            self.watch = NativeWatch(self.path, signals=False)
        self.addCleanup(self.watch.close)

    def test_only_unchanged_attributes_are_quiet(self):
        for path in (self.path, self.wal):
            with self.subTest(path=path.name):
                for value in ['first', 'second']:
                    before = path.stat()
                    change_attribute(path, value)
                    after = path.stat()
                    self.assertNotEqual(before.st_ctime_ns, after.st_ctime_ns)
                    self.assertEqual((before.st_size, before.st_mtime_ns), (after.st_size, after.st_mtime_ns))
                    self.assertFalse(self.watch.wait(0)['dirty'])
                hint(path)
                self.assertTrue(self.watch.wait(1)['dirty'])
                st = path.stat()
                with path.open('r+b') as writable:
                    writable.write(b'X')
                # NOTE_WRITE coalesced with NOTE_ATTRIB still matters, even
                # when both size and timestamp equal the previous sample.
                os.utime(path, ns=(st.st_atime_ns, st.st_mtime_ns))
                self.assertTrue(self.watch.wait(1)['dirty'])
                os.truncate(path, 0)
                os.utime(path, ns=(st.st_atime_ns, st.st_mtime_ns))
                self.assertTrue(self.watch.wait(1)['dirty'])
                change_attribute(path, 'after-truncate')
                self.assertFalse(self.watch.wait(0)['dirty'])

    def test_wal_replacement_follows_new_descriptor_and_database_loss_refuses(self):
        st = self.wal.stat()
        replacement = self.wal.with_suffix('.new')
        replacement.write_bytes(b'new!')
        os.utime(replacement, ns=(st.st_atime_ns, st.st_mtime_ns))
        replacement.replace(self.wal)
        self.assertTrue(self.watch.wait(1)['dirty'])
        self.assertEqual(os.fstat(self.watch.wal_fd).st_ino, self.wal.stat().st_ino)
        change_attribute(self.wal, 'noise')
        self.assertFalse(self.watch.wait(0)['dirty'])
        hint(self.wal)
        self.assertTrue(self.watch.wait(1)['dirty'])
        self.wal.unlink()
        self.assertTrue(self.watch.wait(1)['dirty'])
        self.assertIsNone(self.watch.wal_fd)
        self.wal.touch()
        self.assertFalse(self.watch.wait(1)['dirty'])
        self.wal.write_bytes(b'new')
        self.assertTrue(self.watch.wait(1)['dirty'])
        self.path.unlink()
        with self.assertRaisesRegex(WatchError, 'watch_identity_changed'):
            self.watch.wait(0)

    def test_directory_event_alone_detects_replacement_with_empty_wal(self):
        # The directory event can arrive in an earlier batch than the old
        # WAL's deletion. Leave only the directory filter to report the swap.
        self.watch.queue.control([select.kevent(self.watch.wal_fd, filter=select.KQ_FILTER_VNODE,
                                                flags=select.KQ_EV_DELETE)], 0, 0)
        replacement = self.wal.with_suffix('.new')
        replacement.touch()
        replacement.replace(self.wal)
        self.assertTrue(self.watch.wait(1)['dirty'])
        self.assertEqual(os.fstat(self.watch.wal_fd).st_ino, self.wal.stat().st_ino)
        change_attribute(self.wal, 'quiet')
        self.assertFalse(self.watch.wait(0)['dirty'])
        hint(self.wal)
        self.assertTrue(self.watch.wait(1)['dirty'])

    def test_attribute_filter_preserves_other_events_and_refreshes_both_samples(self):
        read, write = os.pipe()
        self.addCleanup(os.close, read)
        self.addCleanup(os.close, write)
        self.watch.watch_reader(read)
        change_attribute(self.wal, 'noise')
        os.write(write, b'x')
        result = self.watch.wait(1)
        self.assertEqual(result['readable'], [read])
        self.assertFalse(result['dirty'])
        os.read(read, 1)

        hint(self.path)
        hint(self.wal)
        self.assertTrue(self.watch.wait(1)['dirty'])
        for path in (self.path, self.wal):
            change_attribute(path, 'more-noise')
            self.assertFalse(self.watch.wait(0)['dirty'])
