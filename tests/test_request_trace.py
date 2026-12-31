from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import http.client
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

from aim_next import journal, request_trace
from aim_next import Store, initialize, server


SETTING = 'AIM_DEV_SQLITE_TRACE'


class RequestTraceTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.db = self.root / 'records.sqlite3'
        self.binding = initialize(self.db, 'trace-test', [
            {'id': 'test-human', 'kind': 'human'},
        ], authority_path=self.root / 'authority.json')['binding']
        self.store = Store(self.db, 'trace-test', expected_binding=self.binding)
        self.start = int(time.time())
        self.trace = self.db.with_name(f'{self.db.name}.request-trace-{self.start}.jsonl')
        self.setting = f'{self.start}:{self.db}'

    def test_reader_label_stays_with_its_own_request_and_clears_afterward(self):
        with patch.dict(os.environ, {SETTING: self.setting}):
            with request_trace.read_cause(['topic'], clew=True):
                self.view()
                with request_trace.read_cause(['acts']):
                    self.view()
                self.view()
            self.view()
        rows = self.rows()
        self.assertEqual([row.get('page') for row in rows], ['clew', None, 'clew', None])
        self.assertNotIn('page', rows[-1])

    def view(self):
        return self.store.view('test-human', 'workspaces', {'limit': 3})

    def create(self):
        return self.store.command('test-human', {
            'v': 1, 'instance_id': 'trace-test', 'operation_id': 'sensitive-request',
            'kind': 'workspace.create', 'target': {},
            'expected': {'authority': {key: self.binding[key] for key in ('authority_id', 'authority_epoch')}},
            'args': {'id': 'private-board', 'title': 'Private words', 'team': []},
        })

    def rows(self):
        return list(map(json.loads, self.trace.read_text().splitlines()))

    def records(self):
        return {row['operation']: row for row in self.rows()}

    def test_interruption_starting_trace_closes_the_unreturned_handle(self):
        opened = []

        def interrupt(connection, *args):
            opened.append(connection)
            raise KeyboardInterrupt()

        with patch.dict(os.environ, {SETTING: self.setting}), patch.object(request_trace.Connection, 'start_trace', interrupt):
            with self.assertRaises(KeyboardInterrupt):
                self.view()
        self.assertEqual(len(opened), 1)
        with self.assertRaises(sqlite3.ProgrammingError):
            opened[0].execute("SELECT 1")
        self.assertFalse(self.trace.exists())

    def test_normal_store_entry_names_and_phases_without_sql_or_payload(self):
        with patch.dict(os.environ, {SETTING: self.setting}):
            self.assertEqual(self.create()['status'], 'committed')
            self.assertIn('private-board', [row['id'] for row in self.view()['items']])
        records = self.records()
        write, = records['command/workspace.create']['transactions']
        self.assertEqual(write['mode'], 'immediate')
        self.assertEqual(write['result'], 'committed')
        self.assertEqual(write['commit_result'], 'ok')
        self.assertGreater(write['before_commit_ns'], 0)
        self.assertGreater(write['commit_duration_ns'], 0)
        read, = records['view/workspaces']['transactions']
        self.assertEqual(read['mode'], 'deferred')
        self.assertEqual(read['first_statement']['result'], 'ok')
        self.assertLess(read['first_statement']['at_ns'], read['end_at_ns'])
        self.assertEqual(self.trace.stat().st_mode & 0o777, 0o600)
        raw = self.trace.read_text()
        for excluded in ('test-human', 'sensitive-request', 'Private words', 'private-board', 'SELECT'):
            self.assertNotIn(excluded, raw)

    def test_scoped_window_can_expire_and_bad_output_cannot_change_core(self):
        for setting in ('', f'{self.start}:{self.root / "other.sqlite3"}',
                        f'{self.start - 601}:{self.db}', f'{self.start + 15}:{self.db}'):
            with self.subTest(setting=setting), patch.dict(os.environ, {SETTING: setting}):
                self.assertNotIn('error', self.view())
        self.assertEqual(list(self.root.glob('*.jsonl')), [])
        sink = self.root / 'separate-artifact'
        sink.write_text('keep me')
        self.trace.symlink_to(sink)
        with patch.dict(os.environ, {SETTING: self.setting}):
            self.assertEqual(self.create()['status'], 'committed')
        self.assertEqual(sink.read_text(), 'keep me')

    def test_saturated_sidecar_does_not_grow(self):
        limit = 1024 * 1024
        self.trace.touch(mode=0o600)
        self.trace.write_bytes(b'\n' * limit)
        with patch.dict(os.environ, {SETTING: self.setting}):
            self.assertNotIn('error', self.view())
        self.assertEqual(self.trace.stat().st_size, limit)

    def test_commit_and_its_overlapping_reader_keep_their_original_results(self):
        checkout = Path(__file__).resolve().parent.parent
        reader = r"""
from pathlib import Path
import sys
sys.path.insert(0, sys.argv[1])
from aim_next import request_trace
from aim_next.store import _connect
db, _ = request_trace.connect(_connect, 'view/test_read_hold', Path(sys.argv[2]))
try:
    db.execute('BEGIN')
    assert db.execute('SELECT count(*) FROM metadata').fetchone()[0]
    print('held', flush=True)
    assert sys.stdin.readline() == 'release\n'
finally:
    db.close()
"""
        with patch.dict(os.environ, {SETTING: self.setting}):
            with subprocess.Popen([sys.executable, '-I', '-B', '-c', reader, str(checkout), str(self.db)],
                                  stdout=subprocess.PIPE, stdin=subprocess.PIPE, text=True) as child:
                self.assertEqual(child.stdout.readline(), 'held\n')
                try:
                    with patch('aim_next.store.WRITE_BUSY_MS', 30):
                        result = self.create()
                    if journal.preferred() == 'wal':
                        self.assertEqual(result['status'], 'committed')
                    else:
                        self.assertEqual(result['error']['code'], 'DATABASE_BUSY')
                        self.assertFalse(result['recorded'])
                finally:
                    child.stdin.write('release\n')
                    child.stdin.flush()
                    self.assertEqual(child.wait(timeout=5), 0)
            records = self.records()
            self.assertEqual(self.create()['status'], 'committed', 'retry the same operation')
        write, = records['command/workspace.create']['transactions']
        active, = records['view/test_read_hold']['transactions']
        if journal.preferred() == 'wal':
            self.assertEqual(write['commit_result'], 'ok')
            self.assertEqual(write['result'], 'committed')
        else:
            self.assertEqual(write['commit_result'], 'busy')
            self.assertEqual(write['result'], 'rolled_back')
            self.assertGreaterEqual(write['commit_duration_ns'], 20_000_000)
        self.assertLess(active['first_statement']['at_ns'], write['commit_at_ns'])
        self.assertGreaterEqual(active['end_at_ns'], write['end_at_ns'])
        self.assertNotEqual(records['command/workspace.create']['pid'], records['view/test_read_hold']['pid'])

    def test_a_deferred_read_blocked_before_its_first_statement_is_flagged(self):
        from aim_next import request_trace
        from aim_next.store import _connect

        writer = r"""
from pathlib import Path
import sqlite3
import sys
uri = Path(sys.argv[1]).as_uri() + '?mode=rw'
with sqlite3.connect(uri, uri=True, isolation_level=None) as db:
    db.execute('BEGIN EXCLUSIVE')
    print('held', flush=True)
    assert sys.stdin.readline() == 'release\n'
    db.rollback()
"""
        with patch.dict(os.environ, {SETTING: self.setting}):
            reader, _ = request_trace.connect(_connect, 'view/blocked_read_test', self.db, 30)
            try:
                with subprocess.Popen([sys.executable, '-I', '-B', '-c', writer, str(self.db)],
                                      stdout=subprocess.PIPE, stdin=subprocess.PIPE, text=True) as child:
                    self.assertEqual(child.stdout.readline(), 'held\n')
                    try:
                        reader.execute('BEGIN')
                        if journal.preferred() == 'wal':
                            self.assertGreater(reader.execute('SELECT count(*) FROM metadata').fetchone()[0], 0)
                        else:
                            with self.assertRaisesRegex(sqlite3.OperationalError, 'locked'):
                                reader.execute('SELECT count(*) FROM metadata').fetchone()
                        reader.rollback()
                    finally:
                        child.stdin.write('release\n')
                        child.stdin.flush()
                        self.assertEqual(child.wait(timeout=5), 0)
            finally:
                reader.close()
        blocked, = self.records()['view/blocked_read_test']['transactions']
        self.assertEqual(blocked['first_statement']['result'], 'ok' if journal.preferred() == 'wal' else 'busy')
        self.assertEqual(blocked['result'], 'rolled_back')

    def test_trace_file_append_runs_after_read_and_write_locks_are_released(self):
        from aim_next import request_trace

        grab_write_lock = r"""
from pathlib import Path
import sqlite3
import sys
uri = Path(sys.argv[1]).as_uri() + '?mode=rw'
with sqlite3.connect(uri, uri=True, timeout=0, isolation_level=None) as db:
    db.execute('BEGIN EXCLUSIVE')
    db.rollback()
"""
        append = request_trace._append
        released = []

        def append_after_lock_check(destination, row):
            subprocess.run([sys.executable, '-I', '-B', '-c', grab_write_lock, str(self.db)],
                           capture_output=True, check=True, timeout=5)
            self.assertTrue(all(span['end_at_ns'] <= row['closed_ns'] for span in row['transactions']))
            released.append(row['operation'])
            return append(destination, row)

        with patch.dict(os.environ, {SETTING: self.setting}):
            with patch.object(request_trace, '_append', side_effect=append_after_lock_check):
                self.assertEqual(self.create()['status'], 'committed')
                self.assertNotIn('error', self.view())
        self.assertEqual(released, ['command/workspace.create', 'view/workspaces'])
        self.assertEqual(set(self.records()), set(released))

    def serve_reads(self):
        httpd = server.create_server(lambda: self.store, 'trace-test', 'test-human', self.root, token='test')
        self.addCleanup(httpd.server_close)
        worker = threading.Thread(target=httpd.serve_forever, args=(0.02,), daemon=True)
        worker.start()
        self.addCleanup(worker.join, 2)
        self.addCleanup(httpd.shutdown)
        return httpd

    def read_http(self, httpd, *causes, bootstrap=False):
        client = http.client.HTTPConnection(*httpd.server_address, timeout=6)
        try:
            body = b'' if bootstrap else b'{"name":"workspaces","args":{"limit":3}}'
            client.putrequest('GET' if bootstrap else 'POST', '/api/bootstrap' if bootstrap else '/api/view')
            client.putheader('Authorization', 'Bearer test')
            client.putheader('Origin', httpd.origin)
            client.putheader('Content-Type', 'application/json')
            client.putheader('Content-Length', str(len(body)))
            for cause in causes:
                client.putheader('X-AIM-Read-Cause', cause)
            client.endheaders(body)
            response = client.getresponse()
            answer = json.load(response)
            self.assertEqual(response.status, 200, answer)
            self.assertNotIn('error', answer)
            return answer
        finally:
            client.close()

    def test_http_read_cause_is_bounded_and_absent_from_commands(self):
        httpd = self.serve_reads()
        with patch.dict(os.environ, {SETTING: self.setting}):
            for cause in ('changes_topic', 'changes_actor', 'sidebar_check', 'edit', 'reaction', 'wheelhouse', 'open_dossiers'):
                self.read_http(httpd, cause)
                self.assertEqual(self.records()['view/workspaces']['read_cause'], cause)
            for supplied in ((), ('edit:m-private',), ('a-private',), ('x' * 8000,), ('edit', 'reaction'),
                             ('edit', 'edit'), ('edit, reaction',), ('Edit',), ('',)):
                with self.subTest(supplied=supplied):
                    self.read_http(httpd, *supplied)
                    self.assertEqual(self.records()['view/workspaces']['read_cause'], 'other')
            self.read_http(httpd, 'actors', bootstrap=True)
            self.assertEqual(self.records()['view/capabilities']['read_cause'], 'actors')
            self.create()
            self.assertNotIn('read_cause', self.records()['command/workspace.create'])
        recorded = json.dumps(self.rows())
        self.assertNotIn('private', recorded)
        self.assertNotIn('x' * 100, recorded)

    def test_concurrent_http_reads_share_one_store_call_despite_different_causes(self):
        httpd = self.serve_reads()
        admission = httpd.read_admission
        queued, joined = threading.Event(), threading.Event()
        admission.observer = lambda event: queued.set() if event['event'] == 'queued' else None
        with patch.dict(os.environ, {SETTING: self.setting}), ThreadPoolExecutor(max_workers=2) as pool, \
                patch.object(self.store, 'view', wraps=self.store.view) as view:
            # Hold the single foreground slot so both HTTP requests reach the waiting
            # window. Joining after the first read starts is intentionally forbidden.
            ticket = admission.acquire('foreground', time.monotonic() + 5)
            try:
                first = pool.submit(self.read_http, httpd, 'edit')
                self.assertTrue(queued.wait(2))
                with httpd.shared_reads.lock:
                    shared, = httpd.shared_reads.waiting.values()
                join = shared.join

                def observe_join(*args):
                    join(*args)
                    joined.set()

                with patch.object(shared, 'join', side_effect=observe_join):
                    second = pool.submit(self.read_http, httpd, 'reaction')
                    self.assertTrue(joined.wait(2))
            finally:
                admission.release(ticket)
            self.assertEqual(first.result(), second.result())
            view.assert_called_once_with('test-human', 'workspaces', {'limit': 3})
        row, = self.rows()
        self.assertEqual((row['operation'], row['read_cause']), ('view/workspaces', 'edit'))
