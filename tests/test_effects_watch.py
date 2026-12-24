from __future__ import annotations

from contextlib import closing
import importlib
import sqlite3
import importlib.util
import os
import json
import select
import threading
import time
from pathlib import Path
import signal
import tempfile
import unittest

from aim_next import initialize, journal, Store


class EffectsWatchCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='theseus-watch-')
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.path = self.root/'data.sqlite3'
        self.binding = initialize(self.path, 'watch-instance', [{'id':'agent-a','kind':'agent'}],
                                  authority_path=self.root/'authority.json')['binding']
        self.store = Store(self.path, 'watch-instance', expected_binding=self.binding)

    def api(self):
        self.assertIsNotNone(importlib.util.find_spec('aim_next.effects_watch'),
                             'native retained-descriptor watch must exist')
        return importlib.import_module('aim_next.effects_watch')

    def test_real_commit_sets_hint_on_retained_noninherited_descriptor(self):
        api = self.api()
        with api.NativeWatch(self.path) as watch:
            fd = watch.fd
            self.assertFalse(os.get_inheritable(fd))
            self.assertEqual((os.fstat(fd).st_dev, os.fstat(fd).st_ino),
                             (self.path.stat().st_dev, self.path.stat().st_ino))
            self.assertEqual(watch.wait(0), dict(dirty=False, stop=False, readable=[], writable=[], exited=[]))
            result = self.store.command('agent-a', dict(v=1, instance_id='watch-instance',
                operation_id='workspace-one', kind='workspace.create', target={},
                expected=dict(authority={key:self.binding[key] for key in ('authority_id','authority_epoch')}),
                args=dict(id='workspace', title='Native commit', team=[])))
            self.assertEqual(result['status'], 'committed')
            event = watch.wait(1)
            self.assertTrue(event['dirty'], 'native committed write must produce a vnode hint')
            self.assertFalse(event['stop'])
            self.assertEqual(watch.fd, fd, 'descriptor is retained rather than reopened')
        with self.assertRaises(OSError):
            os.fstat(fd)

    @unittest.skipUnless(journal.preferred() == 'wal', 'needs SQLite with the WAL reset fix')
    def test_wal_recreated_and_post_commit_hint_survives_earlier_event_drain(self):
        api = self.api()
        with api.NativeWatch(self.path, signals=False) as watch:
            class Drain(sqlite3.Connection):
                def commit(db):
                    super().commit()
                    # Consume every SQLite write hint. A watcher could have
                    # handled them before the final flush made work visible.
                    self.assertTrue(watch.wait(1)['dirty'])
                    self.assertFalse(watch.wait(0)['dirty'])

            for i in range(2):
                with closing(sqlite3.connect(self.path, isolation_level=None)) as pin:
                    pin.execute('BEGIN')
                    pin.execute('SELECT * FROM metadata').fetchall()
                    watch.wait(0)
                    with closing(sqlite3.connect(self.path, factory=Drain)) as db:
                        db.execute('INSERT INTO actors VALUES (?,?,?,1)', ('extra'+str(i), 'agent', 'Extra'))
                        journal.commit(db, self.path)
                        self.assertTrue(watch.wait(1)['dirty'])
                        self.assertFalse(watch.companion_moved)
                        previous = pin.execute("SELECT count(*) FROM actors WHERE id=?", ('extra'+str(i),)).fetchone()
                        self.assertEqual(previous, (0,))
                self.assertFalse(Path(str(self.path)+'-wal').exists())
                self.assertTrue(watch.wait(1)['dirty'])
                self.assertFalse(watch.companion_moved)
                watch.verify()

    def test_sigint_and_sigterm_use_the_same_wait_and_restore_handlers(self):
        api = self.api()
        for number in (signal.SIGINT, signal.SIGTERM):
            with self.subTest(number=number):
                original = signal.getsignal(number)
                with api.NativeWatch(self.path) as watch:
                    os.kill(os.getpid(), number)
                    self.assertTrue(watch.wait(1)['stop'], 'native stop signal wakes the event wait')
                self.assertIs(signal.getsignal(number), original)

    def test_renamed_replaced_database_refuses_without_closing_watch_early(self):
        api = self.api()
        with api.NativeWatch(self.path) as watch:
            fd = watch.fd
            moved = self.root/'original.sqlite3'
            self.path.rename(moved)
            self.path.write_bytes(moved.read_bytes())
            self.assertNotEqual(self.path.stat().st_ino, os.fstat(fd).st_ino)
            with self.assertRaises(api.WatchError):
                watch.wait(1)
            self.assertEqual(os.fstat(fd).st_ino, moved.stat().st_ino,
                             'failure flags identity loss; caller closes after storage cleanup')
        with self.assertRaises(OSError):
            os.fstat(fd)

    def test_symlink_and_missing_database_have_no_generic_open_fallback(self):
        api = self.api()
        alias = self.root/'alias.sqlite3'
        alias.symlink_to(self.path)
        for path in (alias, self.root/'missing.sqlite3'):
            with self.subTest(path=path):
                original = {n:signal.getsignal(n) for n in (signal.SIGINT,signal.SIGTERM)}
                with self.assertRaises(api.WatchError):
                    api.NativeWatch(path)
                self.assertEqual({n:signal.getsignal(n) for n in original}, original)

    def test_wait_does_not_close_or_reopen_database_descriptor(self):
        api = self.api()
        with api.NativeWatch(self.path) as watch:
            fd = watch.fd
            for _ in range(3):
                self.assertEqual(watch.wait(0), dict(dirty=False, stop=False, readable=[], writable=[], exited=[]))
                self.assertEqual(watch.fd, fd)
                self.assertEqual(os.fstat(fd).st_ino, self.path.stat().st_ino)


    def test_signal_arriving_after_wait_selection_interrupts_native_kevent(self):
        api=self.api()
        for number in (signal.SIGINT,signal.SIGTERM):
            with self.subTest(number=number):
                ready=threading.Event();observed=[];sent=[];markers=[]
                original=signal.getsignal(number)
                with api.NativeWatch(self.path) as watch:
                    queue=watch.queue
                    class Queue:
                        def control(inner,changes,count,timeout):
                            self.assertGreaterEqual(timeout,2,'signal must not precede stopped timeout selection')
                            markers.append(time.monotonic());ready.set()
                            events=queue.control(changes,count,timeout)
                            observed.extend(dict(filter=e.filter,ident=e.ident) for e in events)
                            return events
                        def close(inner):queue.close()
                    watch.queue=Queue()
                    def send():
                        if ready.wait(2):
                            # The marker proves timeout selection already happened;
                            # the extra gap normally lets the native call block.
                            time.sleep(0.05);sent.append(time.monotonic());os.kill(os.getpid(),number)
                    sender=threading.Thread(target=send);sender.start()
                    try:
                        event=watch.wait(2)
                        end=time.monotonic()
                    finally:sender.join(3)
                    self.assertFalse(sender.is_alive())
                    self.assertEqual(len(sent),1)
                    self.assertGreater(sent[0],markers[0])
                    delay=end-sent[0]
                    print(json.dumps(dict(native_blocked_signal=int(number),wait_start=markers[0],
                        sent=sent[0],wait_end=end,signal_to_return=delay,events=observed)))
                    self.assertLess(delay,0.75,'native signal filter must wake a blocked wait promptly')
                    self.assertIn(dict(filter=select.KQ_FILTER_SIGNAL,ident=number),observed,
                                  'the actual kevent, not only the Python flag, must be observed')
                    self.assertTrue(event['stop']);self.assertTrue(watch.stopped)
                self.assertIs(signal.getsignal(number),original)


class HostedWatchCase(EffectsWatchCase):
    """Child output and child exits join the same wait as database hints and stop signals."""

    # Bounds only a failure: a missed exit event would otherwise spin or block forever.
    HANG_GUARD_SECONDS = 30

    def guarded(self):
        deadline = time.monotonic() + self.HANG_GUARD_SECONDS
        return lambda: self.assertLess(time.monotonic(), deadline, 'hang guard: the child exit was never reported')

    def child(self):
        import subprocess
        child = subprocess.Popen(['/usr/bin/python3', '-I', '-c', 'import sys; sys.stdout.write(sys.stdin.read())'],
                                 stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        self.addCleanup(lambda: (child.poll() is None and child.kill(), child.wait(), child.stdout.close()))
        return child

    def test_a_watched_writer_is_reported_only_while_it_has_room(self):
        api = self.api()
        read, write = os.pipe()
        self.addCleanup(os.close, read)
        self.addCleanup(os.close, write)
        os.set_blocking(write, False)
        with api.NativeWatch(self.path) as watch:
            watch.watch_writer(write)
            self.assertEqual(watch.wait(0)['writable'], [write])
            # A full pipe has no room: the writer is not reported until a read drains it.
            while True:
                try:
                    os.write(write, b'x' * 4096)
                except BlockingIOError:
                    break
            self.assertEqual(watch.wait(0)['writable'], [])
            os.read(read, 65536)
            self.assertEqual(watch.wait(0)['writable'], [write])
            watch.unwatch_writer(write)
            self.assertEqual(watch.wait(0)['writable'], [])

    def test_child_output_eof_and_exit_are_reported_without_a_timer(self):
        api = self.api()
        child = self.child()
        with api.NativeWatch(self.path) as watch:
            out = child.stdout.fileno()
            watch.watch_reader(out)
            self.assertTrue(watch.watch_process(child.pid))
            self.assertEqual(watch.wait(0), dict(dirty=False, stop=False, readable=[], writable=[], exited=[]))
            child.stdin.write(b'line\n'); child.stdin.close()
            seen, exited, data = set(), [], b''
            alive = self.guarded()
            while not exited:
                alive()
                event = watch.wait(self.HANG_GUARD_SECONDS)
                seen.update(event['readable'])
                exited.extend(event['exited'])
                if out in event['readable']:
                    data += os.read(out, 1024)
            self.assertEqual(seen, {out})
            self.assertEqual(exited, [child.pid])
            self.assertEqual(child.wait(), 0)
            while True:
                block = os.read(out, 1024)
                if not block:
                    break
                data += block
            self.assertEqual(data, b'line\n')
            # End of stream stays readable until it is unwatched.
            self.assertEqual(watch.wait(0)['readable'], [out])
            watch.unwatch_reader(out)
            self.assertEqual(watch.wait(0), dict(dirty=False, stop=False, readable=[], writable=[], exited=[]))
            self.assertEqual(watch.processes, set())

    def test_an_exited_unreaped_child_is_refused_at_registration(self):
        api = self.api()
        child = self.child()
        with api.NativeWatch(self.path) as watch:
            self.assertTrue(watch.watch_process(child.pid))
            child.stdin.close()
            exited, alive = [], self.guarded()
            while not exited:
                alive()
                exited = watch.wait(self.HANG_GUARD_SECONDS)['exited']
            self.assertEqual(exited, [child.pid])
            # Exited but not yet reaped: its PID is still ours, and a new registration says it is gone.
            self.assertFalse(watch.watch_process(child.pid))
            self.assertEqual(watch.processes, set())
            self.assertEqual(child.wait(), 0)

    def test_each_stop_signal_is_counted(self):
        api = self.api()
        with api.NativeWatch(self.path) as watch:
            os.kill(os.getpid(), signal.SIGTERM)
            watch.wait(None)
            self.assertEqual((watch.stopped, watch.stop_count), (True, 1))
            os.kill(os.getpid(), signal.SIGINT)
            watch.wait(None)
            self.assertEqual(watch.stop_count, 2)


for _name in [name for name in EffectsWatchCase.__dict__ if name.startswith('test_')]:
    setattr(HostedWatchCase, _name, None)
