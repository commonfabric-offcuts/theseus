"""A warm HTTP server can keep SQLite handles, never a request's snapshot."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import json
import os
from pathlib import Path
import shutil
import threading
import time
import unittest
from unittest.mock import patch

from aim_next import Store, journal, read_connections, request_trace, store
from aim_next.contract import StoreError
import sqlite3  # Load the managed binding through aim_next first.
import reader_fixture
import test_http_store
import test_recovery_activation


class HttpReadConnections(unittest.TestCase):
    def test_two_independent_http_threads_reuse_one_handle_until_stop(self):
        case = test_http_store.SharedStoreHTTPTests()
        case.setUp()
        opened = []
        connect = sqlite3.connect

        def count(*args, **kwargs):
            db = connect(*args, **kwargs)
            opened.append(db)
            return db

        try:
            with patch.object(sqlite3, 'connect', count):
                for _ in range(2):
                    self.assertEqual(case.request('/api/bootstrap')['instance_id'], 'isolated-test')
            self.assertEqual(len(opened), 1)
            self.assertFalse(opened[0].in_transaction)
            if journal.preferred() == 'wal':
                self.assertTrue(case.db.with_name(case.db.name + '-shm').exists())
            case.server.shutdown()
            case.server.server_close()
            with self.assertRaises(sqlite3.ProgrammingError):
                opened[0].execute('SELECT 1')
            for suffix in ('-wal', '-shm'):
                self.assertFalse(case.db.with_name(case.db.name + suffix).exists())
        finally:
            case.tearDown()


class ReadLeases(reader_fixture.ReaderCase):
    def setUp(self):
        super().setUp()
        self.pool = read_connections.Pool()
        self.addCleanup(self.pool.close)
        serving = self.pool.serving()
        serving.__enter__()
        self.addCleanup(serving.__exit__, None, None, None)

    def read(self, action=lambda db: None, *, placement=False):
        seen = []

        def handler(db, actor, args, **kwargs):
            seen.append(db)
            action(db)
            return {}

        with patch.object(self.store, '_view_actors', handler):
            answer = self.store._view('owner', 'actors', {}, sent_placement=placement)
        self.assertNotIn('error', answer)
        self.assertEqual(len(seen), 1)
        return seen[0]

    def closed(self, db):
        with self.assertRaises(sqlite3.ProgrammingError):
            db.execute('SELECT 1')

    def test_unfinished_statements_cannot_pin_a_snapshot_or_a_checkpoint(self):
        cursors, names = [], []

        def leave_open(db):
            for execute in (db.execute, db.cursor().execute):
                cur = execute('SELECT * FROM actors')
                self.assertIsNotNone(cur.fetchone())
                cursors.append(cur)

        original = self.read(leave_open)
        self.assertFalse(original.in_transaction)
        for cursor in cursors:
            with self.assertRaises(sqlite3.ProgrammingError):
                cursor.fetchone()
        with closing(sqlite3.connect(self.path, isolation_level=None, timeout=0)) as writer:
            writer.execute("UPDATE actors SET name='New name' WHERE id='owner'")
            if journal.preferred() == 'wal':
                wal = Path(str(self.path) + '-wal')
                self.assertGreater(wal.stat().st_size, 0)
                self.assertEqual(writer.execute('PRAGMA wal_checkpoint(TRUNCATE)').fetchone(), (0, 0, 0))
                self.assertEqual(wal.stat().st_size, 0)
        self.assertIs(self.read(lambda db: names.append(
            db.execute("SELECT name FROM actors WHERE id='owner'").fetchone()[0])), original)
        self.assertEqual(names, ['New name'])

    def test_dossier_author_is_fresh_after_an_external_join_at_the_same_commit(self):
        def broadcast(body):
            fields = {'body': body, 'divergence_reason': 'A separate fixture broadcast.'}
            return self.committed(self.command('message.post', fields, target={'topic_id': 't1'},
                                               actor='agent-a'))['message_id']

        def unread():
            return self.store.view('owner', 'topic_unread', {'topic_id': 't1'})

        self.sql("UPDATE topics SET creator_id='agent-a' WHERE id='t1'")
        other = broadcast('Another dossier')
        pending = broadcast('A pending broadcast')
        self.committed(self.command('stack.join', {'into': self.opening['id']},
                                    target={'message_id': pending}, expected={'join_revision': 0}))
        with patch.object(self.store, '_view_topic_unread', wraps=self.store._view_topic_unread) as reads:
            before = unread()
            self.assertEqual(before['oldest_unread']['id'], pending)
            # A separate writer changes the edge without changing Core's
            # commit counter or the reader connection's total_changes.
            self.sql("INSERT INTO message_acts(message_id,topic_id,seq,kind,owner,actor_id,revision,value,at_ms) "
                     "SELECT message_id,topic_id,seq,kind,owner,actor_id,revision+1,?,at_ms+1 "
                     "FROM message_acts WHERE kind='join' AND message_id=?",
                     (json.dumps({'into': other}), pending))
            after = unread()
            self.assertEqual(reads.call_count, 2)
            self.assertIs(reads.call_args_list[0].args[0], reads.call_args_list[1].args[0])
        with closing(read_connections.Pool()) as fresh, fresh.serving():
            reference = unread()
        self.assertEqual(reference['commit_seq'], before['commit_seq'])
        self.assertIsNone(reference['oldest_unread'])
        self.assertEqual(after, reference)

    def test_epoch_then_inode_change_at_the_same_path(self):
        first = self.read()
        anchor = Path(self.binding['authority_path'])
        record = json.loads(anchor.read_text())
        record['epoch'] = 'e-' + '1' * 32
        with closing(sqlite3.connect(self.path, isolation_level=None)) as writer:
            writer.execute("UPDATE metadata SET value=? WHERE key='authority_epoch'", (record['epoch'],))
        anchor.write_text(json.dumps(record))
        self.assertEqual(self.store.view('owner', 'actors', {})['error']['code'], 'AUTHORITY_CHANGED')
        self.binding['authority_epoch'] = record['epoch']
        self.store = Store(self.path, 'test-instance', expected_binding=self.binding)
        self.closed(first)
        second = self.read()
        replacement = self.path.with_suffix('.replacement')
        with closing(sqlite3.connect(self.path, isolation_level=None)) as source:
            self.assertEqual(source.execute('PRAGMA wal_checkpoint(TRUNCATE)').fetchone()[0], 0)
        # copyfile would otherwise create a group-readable database under umask 022.
        replacement.touch(mode=0o600, exist_ok=False)
        shutil.copyfile(self.path, replacement)
        replacement.replace(self.path)
        self.assertNotEqual(record['db_inode'], self.path.stat().st_ino)
        self.assertEqual(self.store.view('owner', 'actors', {})['error']['code'], 'AUTHORITY_CHANGED')
        record['db_inode'] = self.path.stat().st_ino
        anchor.write_text(json.dumps(record))
        third = self.read()
        self.closed(second)
        self.assertIsNot(second, third)

    def test_exposure_promotes_on_one_lease_and_resets_each_busy_wait(self):
        mid = self.send('Expose this', ['agent-a'])['id']
        first = self.read()
        seen = []

        def checked(db):
            seen.append((db, db.execute('PRAGMA busy_timeout').fetchone()[0]))

        check = self.store._check_instance
        with patch.object(self.store, '_check_instance', lambda db: (check(db), checked(db))):
            answer = self.store._view('agent-a', 'topic_messages', {'topic_id': 't1'},
                                      between=lambda: self.assertFalse(first.in_transaction))
        self.assertNotIn('error', answer)
        self.assertEqual(seen, [(first, 250), (first, 5000)])
        self.assertFalse(first.in_transaction)
        self.assertEqual(self.sql("SELECT revision FROM message_exposures WHERE actor_id='agent-a' AND message_id=?",
                                  (mid,)), [(1,)])
        with closing(sqlite3.connect(self.path, isolation_level=None)) as writer:
            writer.execute("UPDATE actors SET name='After promotion' WHERE id='owner'")
        for placement, wait in ((False, 250), (True, 0), (False, 250)):
            self.assertIs(self.read(checked, placement=placement), first)
            self.assertEqual(seen[-1], (first, wait))
            self.assertFalse(first.in_transaction)
        self.assertEqual(first.execute("SELECT name FROM actors WHERE id='owner'").fetchone()[0], 'After promotion')

    def test_failed_promotion_closes_even_when_busy_becomes_a_normal_answer(self):
        mid = self.send('Interrupted exposure', ['agent-a'])['id']
        first = self.read()
        with patch.object(journal, 'commit', side_effect=sqlite3.OperationalError('database is locked')) as commit:
            answer = self.store.view('agent-a', 'topic_messages', {'topic_id': 't1'})
        self.assertEqual(answer['error']['code'], 'DATABASE_BUSY')
        commit.assert_called_once_with(first, self.store.path)
        self.closed(first)
        self.assertEqual(self.sql('SELECT revision FROM message_exposures WHERE message_id=?', (mid,)), [])
        self.assertIsNot(self.read(), first)

    def test_search_function_never_survives_even_when_interrupted(self):
        for interrupted in (False, True):
            first = self.read()
            original = read_connections.Connection.execute
            registered = []

            def execute(db, sql, *args):
                if 'destination_match(' in sql:
                    registered.append(db)
                    if interrupted:
                        raise sqlite3.OperationalError('interrupted')
                return original(db, sql, *args)

            with patch.object(read_connections.Connection, 'execute', execute):
                args = {'post_destinations': True, 'query': 'garden'}
                if interrupted:
                    with self.assertRaises(StoreError):
                        self.store.view('owner', 'search', args)
                else:
                    self.assertIn('destinations', self.store.view('owner', 'search', args))
            self.assertIn(first, registered)
            self.closed(first)
            fresh = self.read()
            with self.assertRaisesRegex(sqlite3.OperationalError, 'no such function'):
                fresh.execute("SELECT destination_match('title')")

    def test_traced_read_uses_only_a_private_connection(self):
        first = self.read()
        with patch.dict(os.environ, {request_trace.SETTING: f'{int(time.time())}:{self.store.path}'}):
            traced = self.read()
        self.assertIsInstance(traced, request_trace.Connection)
        self.closed(traced)
        self.assertIs(self.read(), first)

    def test_concurrent_readers_have_exclusive_handles_and_bounded_idle(self):
        barrier = threading.Barrier(6, timeout=15)

        def run(_):
            with self.pool.serving():
                with self.store._authority.shared() as fence:
                    db, _ = store._read_connect(self.store.path, fence=fence)
                    try:
                        db.execute('BEGIN')
                        fence.verify()
                        self.store._check_instance(db)
                        barrier.wait()
                        return db
                    finally:
                        read_connections.finish(db, True)

        with ThreadPoolExecutor(max_workers=6) as workers:
            dbs = list(workers.map(run, range(6)))
        self.assertEqual(len(set(dbs)), 6)
        still_open = []
        for db in dbs:
            try:
                still_open.append(db.in_transaction)
            except sqlite3.ProgrammingError:
                pass
        self.assertEqual(still_open, [False] * 4)

    @unittest.skipUnless(hasattr(os, 'register_at_fork'), 'fork is unavailable')
    def test_fork_drains_in_parent_and_child_cannot_reactivate_inherited_pool(self):
        first = self.read()
        pid = os.fork()
        if not pid:
            # No SQLite operations on inherited handles in the child.
            with self.pool.serving():
                ok = not self.pool._idle and read_connections.current.get() is None
            os._exit(0 if ok else 1)
        self.assertEqual(os.waitpid(pid, 0)[1], 0)
        self.closed(first)
        self.assertIsNot(self.read(), first)

    def test_online_backup_verifies_and_activates_while_warm(self):
        case = test_recovery_activation.RecoveryActivationCase()
        self.addCleanup(case.doCleanups)
        case.setUp()
        self.assertIn('limits', case.store.view('fixture-owner', 'capabilities', {}))
        receipt = case.backup(bounded_copy=True)
        case.api().inspect(receipt['bundle_path'], expected_digest=receipt['bundle_digest'])
        request = case.request(receipt)
        restored = case.opened(case.api().activate(request))
        self.assertNotEqual(restored.binding['authority_epoch'], case.store.binding['authority_epoch'])
        self.assertEqual(case.store.view('fixture-owner', 'actors', {})['error']['code'], 'AUTHORITY_CHANGED')
        self.assertIn('limits', restored.view('fixture-owner', 'capabilities', {}))
        self.assertEqual(case.records(request['candidate_path']), case.records(case.path))

    def test_failed_reset_is_never_pooled(self):
        first = self.read()
        with patch.object(read_connections.Connection, 'rollback', side_effect=sqlite3.OperationalError('reset')):
            with self.assertRaises(store.StoreOpenError):
                self.read()
        self.closed(first)
        self.assertIsNot(self.read(), first)

    def test_progress_callback_is_cleared_and_runtime_is_not_shared(self):
        calls = []
        first = self.read(lambda db: db.set_progress_handler(lambda: calls.append(True) or 0, 1))
        before = len(calls)
        runtime = self.store.view('owner', 'capabilities', {})['runtime']
        runtime['busy_timeout'] = -1
        runtime['foreign_keys'] = 0
        fresh = self.store.view('owner', 'capabilities', {})['runtime']
        self.assertEqual(fresh['foreign_keys'], 1)
        self.assertEqual(fresh['busy_timeout'], 250)
        self.assertIs(first, self.read())
        self.assertEqual(len(calls), before)

    @unittest.skipUnless(journal.preferred() == 'wal', 'requires the fixed WAL binding')
    def test_direct_writers_and_promoted_reads_limit_retained_wal_space(self):
        with closing(store._connect(self.path, write=True)[0]) as writer:
            self.assertEqual(writer.execute('PRAGMA journal_size_limit').fetchone()[0], 4 * 1024 * 1024)
        self.send('Write an exposure', ['agent-a'])
        first = self.read()
        self.assertNotIn('error', self.store.view('agent-a', 'topic_messages', {'topic_id': 't1'}))
        self.assertIs(first, self.read())
        self.assertEqual(first.execute('PRAGMA journal_size_limit').fetchone()[0], 4 * 1024 * 1024)
