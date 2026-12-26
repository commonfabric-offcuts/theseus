from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import hashlib
import http.client
import json
import socket
from threading import Barrier, Event, Lock, current_thread
from time import monotonic, sleep
import unittest
from unittest.mock import patch
from urllib.parse import urlencode

from aim_next import Store, passkey_helper
from aim_next import store as store_module
from aim_next.people_http import COOKIE_NAME, bearer
from aim_next.passkey_setup import encoded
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

    def test_people_read_uses_one_session_connection_and_one_view_connection(self):
        alice = self.signed('alice', 10)
        view = {'name': 'capabilities', 'args': {}}
        for path, payload in (('/api/bootstrap', None), ('/api/view', view)):
            with self.subTest(path=path), patch.object(store_module, '_connect', wraps=store_module._connect) as connections:
                status, _, raw = self.call(path, payload=payload, **alice)
                self.assertEqual(status, 200, raw)
                self.assertEqual(connections.call_count, 2)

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
        self.check_scoped_reads(1)

    def test_parallel_views_remain_scoped_through_queue_and_simultaneous_callbacks(self):
        from aim_next import journal
        from aim_next.server import ReadAdmission
        if journal.preferred() != 'wal':
            self.skipTest('Two real Store reads require WAL')
        self.assertEqual(self.sql('PRAGMA journal_mode'), [('wal',)])
        self.local.read_admission = self.people.read_admission = ReadAdmission(foreground_slots=2)
        self.check_scoped_reads(2)

    def check_scoped_reads(self, slots):
        alice, bob = self.signed('alice', 10), self.signed('bob', 20)
        self.assertEqual(self.command('workspace.create', {'id': 'alice-room', 'title': 'Alice only'}, actor='alice')['status'], 'committed')
        admission = self.people.read_admission
        waiting = [Event(), Event()]
        queued = []
        core_view = Store.view
        concurrent = Barrier(slots, timeout=2)

        def observe(event):
            if event['event'] == 'queued':
                waiting[len(queued)].set()
                queued.append(event['request_id'])

        def scoped_view(store, actor, name, args):
            if name == 'workspace':
                self.assertEqual(store.person_actor, actor)
                concurrent.wait()
            return core_view(store, actor, name, args)

        admission.observer = observe
        tickets = [admission.acquire('foreground', admission.clock() + 3) for _ in range(slots)]
        with patch.object(Store, 'view', scoped_view), ThreadPoolExecutor(max_workers=2) as pool:
            try:
                request = {'workspace_id': 'alice-room'}
                first = pool.submit(self.view, 'workspace', request, **alice)
                self.assertTrue(waiting[0].wait(1))
                second = pool.submit(self.view, 'workspace', request, **bob)
                self.assertTrue(waiting[1].wait(1), 'The second person was joined to the first person’s queued read')
            finally:
                for ticket in tickets:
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
