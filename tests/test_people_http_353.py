from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
import hashlib
import http.client
import json
import socket
from threading import Event, Lock, current_thread
from time import monotonic, sleep
import unittest
from unittest.mock import patch
from urllib.parse import urlencode

from aim_next import Store, passkey_helper
from aim_next import store as store_module
from aim_next.contract import Refusal, StoreError
from aim_next.passkey_sign_in import HOUR
from aim_next.people_http import COOKIE_NAME, bearer
from aim_next.passkey_setup import encoded
import sqlite3  # Load the managed binding through aim_next first.
import test_people_http_352 as fixtures
import test_store as storage_fixtures


class PeopleIdentityCase(unittest.TestCase):
    setUp = fixtures.PeopleHTTPCase.setUp
    call = fixtures.PeopleHTTPCase.call
    request = fixtures.PeopleHTTPCase.request
    stop = fixtures.PeopleHTTPCase.stop
    sql = storage_fixtures.StoreCase.sql
    seed_session = fixtures.PeopleHTTPCase.seed_session
    command = storage_fixtures.StoreCase.command

    def signed(self, actor, seed):
        token = self.seed_session(actor, seed)
        return dict(cookie=token, authorization=bearer(self.people.people_bearer_key, token.partition('.')[0]))

    def view(self, name, args, **session):
        status, _, raw = self.call('/api/view', payload={'name': name, 'args': args}, **session)
        self.assertEqual(status, 200, raw)
        return json.loads(raw)

    def envelope(self, kind, operation, args, target=None, expected=None):
        return {'v': 1, 'instance_id': self.store.instance_id, 'kind': kind, 'operation_id': operation,
                'args': args, 'target': target or {}, 'expected': dict(expected or {}, authority=dict(self.pin))}

    def post(self, value, **session):
        status, _, raw = self.call('/api/command', payload=value, **session)
        self.assertEqual(status, 200, raw)
        return json.loads(raw)

    def raw_post(self, path, data, content_type, session, extras=None, *, form=False):
        headers = {'Host': fixtures.HOST, 'Origin': fixtures.ORIGIN, 'Content-Type': content_type,
                   'Cookie': f'{COOKIE_NAME}={session["cookie"]}', **(extras or {})}
        if not form:
            headers['Authorization'] = 'Bearer ' + session['authorization']
        conn = http.client.HTTPConnection(*self.people.server_address, timeout=3)
        try:
            conn.request('POST', path, data, headers)
            response = conn.getresponse()
            return response.status, response.read()
        finally:
            conn.close()

    def test_only_the_cookie_and_its_own_bearer_bind_a_person(self):
        alice, bob = self.signed('alice', 10), self.signed('bob', 20)
        for session in ({'cookie': alice['cookie']}, {'authorization': alice['authorization']},
                        dict(alice, authorization=bob['authorization']), dict(alice, authorization='fixture-session'),
                        dict(alice, extra=[('Authorization', 'Bearer ' + alice['authorization'])])):
            self.assertEqual(self.call('/api/bootstrap', **session)[0], 401)
            self.assertEqual(self.call('/api/view', payload={'name': 'capabilities', 'args': {}}, **session)[0], 401)
        for name, session in (('alice', alice), ('bob', bob)):
            status, _, raw = self.call('/api/bootstrap', **session)
            self.assertEqual(status, 200, raw)
            self.assertEqual(json.loads(raw)['actor'], name)
        self.store.sign_out_person(alice['cookie'])
        self.assertEqual(self.call('/api/bootstrap', **alice)[0], 401)
        self.assertEqual(self.call('/api/bootstrap', **bob)[0], 200)

    def test_core_session_refusal_uses_the_http_renewal_path(self):
        alice = self.signed('alice', 10)
        refused = {'recorded': False, 'error': {'code': 'PERSON_SESSION_REQUIRED'}}
        with patch.object(Store, 'view', return_value=refused):
            for path, body in (('/api/bootstrap', None), ('/api/view', {'name': 'capabilities', 'args': {}})):
                status, _, raw = self.call(path, payload=body, **alice)
                self.assertEqual((status, json.loads(raw)['error']['code']), (401, 'PERSON_SESSION_REQUIRED'))
        value = self.envelope('workspace.create', 'spent-session', {'id': 'never', 'title': 'Never'})
        with patch.object(Store, 'command', return_value=refused):
            self.assertEqual(self.call('/api/command', payload=value, **alice)[0], 401)

    def test_outline_session_distinguishes_two_logins_of_the_same_person(self):
        first = self.signed('alice', 10)
        second_id, secret = encoded(b'\x0b' * 18), b'\x0c' * 32
        self.sql('INSERT INTO person_sessions(id,secret_digest,person_id,credential_id,authority_id,authority_epoch,'
                 'created_ms,last_used_ms,expires_ms) SELECT ?,?,person_id,credential_id,authority_id,authority_epoch,'
                 'created_ms,last_used_ms,expires_ms FROM person_sessions WHERE id=?',
                 (second_id, hashlib.sha256(secret).digest(), first['cookie'].partition('.')[0]))
        second = {'cookie': second_id + '.' + encoded(secret),
                  'authorization': bearer(self.people.people_bearer_key, second_id)}

        def identity(session):
            status, _, raw = self.call('/api/bootstrap', **session)
            self.assertEqual(status, 200, raw)
            return json.loads(raw)['outline_session']

        self.assertEqual(identity(first), identity(first))
        self.assertNotEqual(identity(first), identity(second))

    def test_people_reads_use_separate_session_and_view_transactions_on_one_warm_handle(self):
        alice, bob = self.signed('alice', 10), self.signed('bob', 20)
        view = {'name': 'capabilities', 'args': {}}
        checkout = store_module._read_connect
        leases = []

        def observe(*args, **kwargs):
            db, runtime = checkout(*args, **kwargs)
            leases.append((db, db.in_transaction))
            return db, runtime

        with patch.object(store_module, '_read_connect', observe), \
                patch.object(sqlite3, 'connect', wraps=sqlite3.connect) as opens:
            for name, session in (('alice', alice), ('bob', bob)):
                for path, payload in (('/api/bootstrap', None), ('/api/view', view)):
                    with self.subTest(actor=name, path=path):
                        leases.clear()
                        status, _, raw = self.call(path, payload=payload, **session)
                        self.assertEqual(status, 200, raw)
                        if payload is None:
                            self.assertEqual(json.loads(raw)['actor'], name)
                        # Session validation must release its snapshot before the view.
                        self.assertEqual(len(leases), 2)
                        self.assertEqual(leases, [(leases[0][0], False)] * 2)
                        opens.assert_called_once()

        warm = leases[0][0]
        self.store.sign_out_person(alice['cookie'])  # a separate writer
        leases.clear()
        with patch.object(store_module, '_read_connect', observe):
            self.assertEqual(self.call('/api/bootstrap', **alice)[0], 401)
        self.assertEqual(leases, [(warm, False)])
        with self.assertRaises(sqlite3.ProgrammingError):
            warm.execute('SELECT 1')
        self.assertEqual(self.call('/api/bootstrap', **bob)[0], 200)

    def test_people_pool_retains_four_session_and_two_view_handles_but_no_extras(self):
        # Hold each lease until the whole wave has checked out. No timing
        # assumptions about which request reaches a sign-in or view slot first.
        self.assertIs(self.local.read_pool, self.people.read_pool)
        with self.people.read_pool.serving(), self.store._authority.shared() as fence, \
                patch.object(sqlite3, 'connect', wraps=sqlite3.connect) as opens:
            for width, total in ((7, 7), (6, 7), (7, 8)):
                with ExitStack() as leases:
                    for _ in range(width):
                        db, _ = store_module._read_connect(self.path, fence=fence)
                        leases.callback(store_module.read_connections.finish, db, True)
                self.assertEqual(opens.call_count, total)

    def test_passkey_read_releases_its_snapshot_and_discards_failed_reads(self):
        def inspect(db):
            self.assertTrue(db.in_transaction)
            cursor = db.execute('SELECT id FROM actors')
            self.assertIsNotNone(cursor.fetchone())
            return db, cursor

        def write(db):
            self.assertIs(db, warm)
            db.execute('UPDATE person_sessions SET ended_ms=NULL WHERE 0')

        with self.people.read_pool.serving():
            warm, cursor = self.store._passkey_read(inspect)
            self.assertFalse(warm.in_transaction)
            with self.assertRaises(sqlite3.ProgrammingError):
                cursor.fetchone()
            # The next view may need to promote its transaction to a writer.
            self.assertEqual(warm.execute('PRAGMA query_only').fetchone()[0], 0)
            with self.assertRaises(StoreError) as refused:
                self.store._passkey_read(write)
            self.assertIn('readonly', str(refused.exception.__cause__))
            with self.assertRaises(sqlite3.ProgrammingError):
                warm.execute('SELECT 1')

    def test_warm_session_touch_and_expiry_still_use_a_separate_writer(self):
        token = self.seed_session('alice', 10)
        issued = self.sql('SELECT created_ms FROM person_sessions')[0][0]
        self.sql('UPDATE person_sessions SET expires_ms=?', (issued + 2 * HOUR,))
        with self.people.read_pool.serving(), patch('aim_next.passkey_sign_in._now_ms') as now, \
                patch.object(self.store, '_operator_write', wraps=self.store._operator_write) as writes:
            now.return_value = issued + HOUR
            self.assertEqual(self.store.read_person_session(token, touch=False)['last_used_ms'], issued)
            writes.assert_not_called()
            for _ in range(2):
                self.assertEqual(self.store.read_person_session(token)['last_used_ms'], issued + HOUR)
            writes.assert_called_once()
            now.return_value = issued + 2 * HOUR
            with self.assertRaises(Refusal) as expired:
                self.store.read_person_session(token)
            self.assertEqual(expired.exception.code, 'PERSON_SESSION_REQUIRED')
            self.assertEqual(writes.call_count, 2)
        self.assertEqual(self.sql('SELECT last_used_ms,end_reason FROM person_sessions'), [(issued + HOUR, 'expired')])

    def test_people_read_refuses_a_session_ended_after_arrival_in_the_view_transaction(self):
        alice = self.signed('alice', 10)
        admission = self.people.read_admission
        acquire = admission.acquire

        def end_before_admission(*args, **kwargs):
            self.store.sign_out_person(alice['cookie'])
            return acquire(*args, **kwargs)

        with patch.object(admission, 'acquire', side_effect=end_before_admission), \
                patch.object(Store, 'view', autospec=True, side_effect=Store.view) as view:
            status, _, raw = self.call('/api/view', payload={'name': 'capabilities', 'args': {}}, **alice)

        view.assert_called_once()
        self.assertEqual(view.call_args.args[0].person_actor, 'alice')
        self.assertEqual((status, json.loads(raw)['error']['code']), (401, 'PERSON_SESSION_REQUIRED'))

    def test_authenticating_a_command_does_not_wait_on_the_view_lane(self):
        alice = self.signed('alice', 10)
        admission = self.people.read_admission
        ticket = admission.acquire('foreground', admission.clock() + 3, lambda: False)
        try:
            value = self.envelope('workspace.create', 'write-with-busy-read-lane', {'id': 'independent', 'title': 'Independent'})
            try:
                self.assertEqual(self.post(value, **alice)['status'], 'committed')
            except socket.timeout:
                self.fail('The command waited on the occupied view lane')
        finally:
            admission.release(ticket)

    def test_sixteen_people_reads_wait_for_the_four_sign_in_slots(self):
        alice = self.signed('alice', 10)
        slots = self.people.session_read_slots
        acquire = slots.acquire
        held = sum(acquire(blocking=False) for _ in range(16))
        self.assertEqual(held, 4)
        waiting = Event()
        lock = Lock()
        attempts = 0

        def observed_acquire(*args, **kwargs):
            nonlocal attempts
            with lock:
                attempts += 1
                if attempts == 16:
                    waiting.set()
            return acquire(*args, **kwargs)

        payload = {'name': 'capabilities', 'args': {}}
        with patch.object(slots, 'acquire', observed_acquire), ThreadPoolExecutor(max_workers=16) as pool:
            try:
                reads = [pool.submit(self.call, '/api/view', payload=payload, **alice) for _ in range(16)]
                self.assertTrue(waiting.wait(1.5), 'All sixteen requests reached the occupied sign-in lane.')
            finally:
                for _ in range(held):
                    slots.release()
            self.assertEqual([read.result()[0] for read in reads], [200] * 16)

    def test_people_sign_in_wait_stops_at_two_seconds_or_the_request_deadline(self):
        alice = self.signed('alice', 10)
        slots = self.people.session_read_slots
        for _ in range(4):
            slots.acquire()
        body = json.dumps({'name': 'capabilities', 'args': {}}).encode()
        try:
            for request_timeout, lower, upper in ((10.0, 1.8, 2.9), (.3, .2, 1.5)):
                with self.subTest(request_timeout=request_timeout):
                    self.people.request_timeout = request_timeout
                    start = monotonic()
                    status, raw = self.raw_post('/api/view', body, 'application/json', alice)
                    elapsed = monotonic() - start
                    self.assertEqual((status, json.loads(raw)['error']['code']), (503, 'SERVER_BUSY'))
                    self.assertGreaterEqual(elapsed, lower)
                    self.assertLess(elapsed, upper)
        finally:
            for _ in range(4):
                slots.release()
        self.view('capabilities', {}, **alice)

    def test_a_late_sign_in_slot_is_returned_before_reading_the_session(self):
        alice = self.signed('alice', 10)
        slots = self.people.session_read_slots
        acquire = slots.acquire
        body = json.dumps({'name': 'capabilities', 'args': {}}).encode()

        def late_grant(*, timeout):
            self.assertTrue(acquire(blocking=False))
            sleep(timeout + .02)
            return True

        for request_timeout in (10.0, .1):
            with self.subTest(request_timeout=request_timeout):
                self.people.request_timeout = request_timeout
                with patch.object(slots, 'acquire', late_grant), patch.object(Store, 'read_person_session') as read:
                    status, raw = self.raw_post('/api/view', body, 'application/json', alice)
                    self.assertEqual((status, json.loads(raw)['error']['code']), (503, 'SERVER_BUSY'))
                    read.assert_not_called()
                held = sum(acquire(blocking=False) for _ in range(4))
                try:
                    self.assertEqual(held, 4)
                finally:
                    for _ in range(held):
                        slots.release()

    def test_concurrent_views_do_not_share_another_persons_result(self):
        alice, bob = self.signed('alice', 10), self.signed('bob', 20)
        self.assertEqual(self.command('workspace.create', {'id': 'alice-room', 'title': 'Alice only'}, actor='alice')['status'], 'committed')
        admission = self.people.read_admission
        waiting = [Event(), Event()]
        queued = []
        core_view = Store.view

        def observe(event):
            if event['event'] == 'queued':
                waiting[len(queued)].set()
                queued.append(event['request_id'])

        def scoped_view(store, actor, name, args):
            if name == 'workspace':
                self.assertEqual(store.person_actor, actor)
            return core_view(store, actor, name, args)

        admission.observer = observe
        ticket = admission.acquire('foreground', admission.clock() + 3)
        with patch.object(Store, 'view', scoped_view), ThreadPoolExecutor(max_workers=2) as pool:
            try:
                request = {'workspace_id': 'alice-room'}
                first = pool.submit(self.view, 'workspace', request, **alice)
                self.assertTrue(waiting[0].wait(1))
                second = pool.submit(self.view, 'workspace', request, **bob)
                self.assertTrue(waiting[1].wait(1), 'The second person was joined to the first person’s queued read')
            finally:
                admission.release(ticket)
            self.assertEqual(first.result(timeout=3)['workspace']['title'], 'Alice only')
            self.assertEqual(second.result(timeout=3)['error']['code'], 'FORBIDDEN')

    def test_command_invitation_and_phone_check_keep_the_signed_in_actor(self):
        alice, bob = self.signed('alice', 10), self.signed('bob', 20)
        result = self.post(self.envelope('workspace.create', 'make-space', {'id': 'owned-by-alice', 'title': 'Alice'}), **alice)
        self.assertEqual(result['status'], 'committed', result)
        self.assertEqual(self.sql("SELECT owner_id FROM workspaces WHERE id='owned-by-alice'"), [('alice',)])
        forged = self.envelope('workspace.create', 'actor-override', {'id': 'override', 'title': 'No'})
        self.assertEqual(self.call('/api/command', payload={**forged, 'actor': 'owner'}, **alice)[0], 400)
        sign_ins = self.path.parent / 'test-sign-ins'
        sign_ins.mkdir(mode=0o700)
        self.people.sign_in_folder = sign_ins
        revision = self.view('workspace', {'workspace_id': 'owned-by-alice'}, **alice)['workspace']['version']
        args = {'name': 'Fixture Helper', 'harness': 'codex'}
        invite = self.envelope('workspace.agent_invite', 'invited-by-alice', args,
                               {'workspace_id': 'owned-by-alice'}, {'workspace_revision': revision})
        invited = self.post(invite, **alice)
        self.assertEqual(invited['status'], 'committed', invited)
        self.assertEqual(self.sql('SELECT inviter_id FROM agent_invitations'), [('alice',)])
        denied = self.post(invite, **bob)
        self.assertEqual(denied['error']['code'], 'FORBIDDEN')
        status, _, html = self.call('/?phone-check=' + fixtures.TOPIC, cookie=alice['cookie'])
        self.assertEqual(status, 200)
        self.assertIn(alice['authorization'].encode(), html)
        self.assertEqual(json.loads(self.call('/api/bootstrap', **alice)[2])['actor'], 'alice')

    def test_binary_upload_read_and_pdf_form_require_the_same_session(self):
        alice, bob = self.signed('alice', 10), self.signed('bob', 20)
        data = b'fixture data'
        digest = hashlib.sha256(data).hexdigest()
        target = {'media_id': 'personal-file'}
        opened = self.envelope('media.begin', 'begin-file', {'name': 'fixture.txt', 'content_type': 'text/plain',
                               'size_bytes': len(data), 'sha256': digest, 'publish_operation_id': 'file-publication'},
                               target, {'media_revision': 0})
        started = self.post(opened, **alice)
        self.assertEqual(started['status'], 'committed', started)
        publish = self.envelope('media.publish', 'file-publication', {}, target, {'media_revision': 1})
        header = {'X-AIM-Command': json.dumps(publish)}
        mismatch = dict(alice, authorization=bob['authorization'])
        status, _ = self.raw_post('/api/media/upload', data, 'application/octet-stream', mismatch, header)
        self.assertEqual(status, 401)
        status, receipt = self.raw_post('/api/media/upload', data, 'application/octet-stream', alice, header)
        self.assertEqual(status, 200, receipt)
        self.assertEqual(json.loads(receipt)['status'], 'committed', receipt)
        self.assertEqual(self.call('/api/media/read', payload=target, **alice)[2], data)
        self.assertEqual(self.call('/api/media/read', payload=target, **bob)[0], 403)
        form = {'instance_id': self.store.instance_id, 'media_id': 'personal-file', 'message_id': fixtures.MESSAGE,
                'sha256': digest, 'token': alice['authorization']}
        path, content = '/api/media/pdf-preview', 'application/x-www-form-urlencoded'
        self.assertEqual(self.raw_post(path, urlencode(form).encode(), content, bob, form=True)[0], 401)
        # A matching form reaches the person-scoped media read. This fixture has no attached PDF.
        self.assertEqual(self.raw_post(path, urlencode(form).encode(), content, alice, form=True)[0], 403)

    def test_instance_wide_phase_1a_views_are_named_exceptions(self):
        alice, bob = self.signed('alice', 10), self.signed('bob', 20)
        team = self.command('workspace.create', {'id': 'shared-room', 'title': 'Shared room', 'team': ['bob']}, actor='alice')
        self.assertEqual(team['status'], 'committed', team)
        for view, args in (('health', {}), ('releases', {}), ('tools', {'workspace_id': 'shared-room'})):
            for session in (alice, bob):
                answer = self.view(view, args, **session)
                self.assertNotIn('error', answer, (view, answer))


class PeoplePasskeyHealthCase(unittest.TestCase):
    call = fixtures.PeopleHTTPCase.call
    request = fixtures.PeopleHTTPCase.request
    stop = fixtures.PeopleHTTPCase.stop
    sql = storage_fixtures.StoreCase.sql
    seed_session = fixtures.PeopleHTTPCase.seed_session
    signed = PeopleIdentityCase.signed
    view = PeopleIdentityCase.view

    def test_both_listeners_read_the_last_passkey_sample_while_probe_is_busy(self):
        starting = Event()
        refreshing = Event()
        release_first = Event()
        release_second = Event()

        def host_probe(path):
            self.assertEqual(current_thread().name, 'passkey-health')
            self.assertEqual(path, self.path)
            if not starting.is_set():
                starting.set()
                self.assertTrue(release_first.wait(2))
                return {'status': 'ready', 'version': 'fixture'}
            refreshing.set()
            self.assertTrue(release_second.wait(2))
            return {'status': 'missing'}

        with (patch.object(passkey_helper, 'health', side_effect=host_probe),
              patch.object(passkey_helper.HealthProbe, 'interval', .02)):
            fixtures.PeopleHTTPCase.setUp(self, with_live=True)
            try:
                self.assertTrue(starting.wait(1))
                alice = self.signed('alice', 10)
                self.assertNotIn('passkey_helper', self.view('health', {}, **alice))
                release_first.set()
                self.assertTrue(refreshing.wait(1))

                first = self.view('health', {}, **alice)['passkey_helper']
                self.assertEqual((first['status'], first['version']), ('ready', 'fixture'))
                self.assertIsInstance(first['checked_ms'], int)
                status, _, raw = self.request(self.local, '/api/view', host=self.local.authority,
                                              origin=self.local.origin, payload={'name': 'health', 'args': {}})
                self.assertEqual(status, 200)
                self.assertEqual(json.loads(raw)['passkey_helper'], first)
                release_second.set()

                deadline = monotonic() + 1
                latest = first
                while latest['status'] == 'ready' and monotonic() < deadline:
                    sleep(.01)
                    latest = self.view('health', {}, **alice)['passkey_helper']
                self.assertEqual(latest['status'], 'missing')
                self.assertGreaterEqual(latest['checked_ms'], first['checked_ms'])
            finally:
                release_first.set()
                release_second.set()
                self.local.passkey_health.stop()
