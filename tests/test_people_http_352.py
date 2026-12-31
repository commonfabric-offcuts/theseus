from __future__ import annotations

import gzip
import hashlib
from http.client import HTTPResponse
from http.cookies import SimpleCookie
import json
import socket
from threading import BoundedSemaphore, Thread
import time
import unittest
from unittest.mock import patch

from aim_next import passkey_setup, passkey_sign_in
from aim_next.people_http import COOKIE_NAME, CeremonyLimits, bearer
from aim_next.server import create_people_listener, create_server
from test_http_tailnet import free_port, TailnetHTTPTests
from test_store import StoreCase


ORIGIN = 'https://people.fixture.ts.net'
HOST = 'people.fixture.ts.net'
TOPIC = 't-' + '1' * 32
MESSAGE = 'm-' + '2' * 32


class PeopleHTTPCase(unittest.TestCase):
    sql = StoreCase.sql
    request = TailnetHTTPTests.request
    stop = TailnetHTTPTests.stop

    def setUp(self, *, with_live=False, web_root=None, enable_clew=False):
        StoreCase.setUp(self)
        web = web_root or self.path.parent / 'people-web'
        if web_root is None:
            web.mkdir()
            (web / 'index.html').write_text('<meta name="aim-next-session" content="__AIM_SESSION_TOKEN__">')
            (web / 'app.mjs').write_text('export const fixture = true;')
        live_config = (self.path, (self.binding['authority_path'],)) if with_live else None
        self.local = create_server(lambda: self.store, self.store.instance_id, 'owner', web,
                                   token='fixture-session', live=live_config, operator_name='Fixture Owner',
                                   enable_clew=enable_clew)
        self.addCleanup(self.local.server_close)
        self.people = create_people_listener(self.local, free_port(), ORIGIN)
        for server in (self.local, self.people):
            worker = Thread(target=server.serve_forever, kwargs={'poll_interval': .01}, daemon=True)
            worker.start()
            self.addCleanup(self.stop, server, worker)
        self.store.register_actor('alice', 'human', 'Fixture Alice')
        self.store.register_actor('bob', 'human', 'Fixture Bob')

    def call(self, path='/', *, payload=None, cookie=None, authorization=None, extra=()):
        headers = list(extra)
        if cookie is not None:
            headers += [('Cookie', COOKIE_NAME + '=' + cookie)]
        if authorization is not None:
            headers += [('Authorization', 'Bearer ' + authorization)]
        return self.request(self.people, path, host=HOST, origin=ORIGIN, payload=payload, token=False, extra=headers)

    def seed_session(self, actor, seed):
        ident = passkey_setup.encoded(bytes([seed]) * 18)
        secret = bytes([seed + 1]) * 32
        key = f'{actor}-key'.encode()
        now = int(time.time() * 1000)
        self.sql('INSERT INTO person_passkeys(credential_id,person_id,user_handle,public_key,sign_count,'
                 'seen_nonzero,rp_id,added_ms) VALUES (?,?,?,?,0,0,?,?)', (key, actor, b'handle', b'key', HOST, now))
        self.sql('INSERT INTO person_sessions(id,secret_digest,person_id,credential_id,authority_id,authority_epoch,'
                 'created_ms,last_used_ms,expires_ms) VALUES (?,?,?,?,?,?,?,?,?)',
                 (ident, hashlib.sha256(secret).digest(), actor, key, self.binding['authority_id'],
                  self.binding['authority_epoch'], now, now, now + 800_000))
        return ident + '.' + passkey_setup.encoded(secret)

    def test_people_and_local_listeners_share_the_timing_upload_lane(self):
        self.assertIs(self.people.timing_upload_slots, self.local.timing_upload_slots)
        self.assertIsNot(self.people.timing_upload_slots, self.local.command_slots)
        self.assertIsNot(self.people.timing_upload_slots, self.local.read_through_slots)

    def test_root_never_interpolates_a_bearer_without_a_live_unique_cookie(self):
        alice = self.seed_session('alice', 10)
        bob = self.seed_session('bob', 20)
        target = f'/?topic={TOPIC}&message={MESSAGE}'
        bad = alice.split('.')[0] + '.' + bob.split('.')[1]
        for path, cookie, extra in ((target, None, []), (target, bad, []),
                                    ('/index.html', alice, [('Cookie', f'{COOKIE_NAME}={bob}')]),
                                    ('/%69ndex.html', None, [])):
            status, headers, raw = self.call(path, cookie=cookie, authorization='fixture-session', extra=extra)
            self.assertEqual(status, 200, raw)
            self.assertEqual(headers['Cache-Control'], 'no-store')
            self.assertEqual(headers['Referrer-Policy'], 'no-referrer')
            self.assertIn(b'Sign in with a passkey', raw)
            for private in ('fixture-session', '__AIM_SESSION_TOKEN__', TOPIC, MESSAGE):
                self.assertNotIn(private.encode(), raw)
        first, second = (self.call(target, cookie=token)[2] for token in (alice, bob))
        for token, raw in ((alice, first), (bob, second)):
            page = bearer(self.people.people_bearer_key, token.split('.')[0]).encode()
            self.assertIn(page, raw)
            self.assertNotIn(token.encode(), raw)
        self.assertNotEqual(first, second)
        for token, expected in ((alice, first), (bob, second), (alice, first)):
            status, headers, packed = self.call(target, cookie=token, extra=[('Accept-Encoding', 'gzip')])
            self.assertEqual(status, 200)
            self.assertEqual(headers.get('Content-Encoding'), 'gzip')
            self.assertEqual(headers['Cache-Control'], 'no-store')
            self.assertEqual(headers['Vary'], 'Accept-Encoding')
            self.assertEqual(gzip.decompress(packed), expected)
        self.assertEqual(self.call('/app.mjs')[0], 200)
        self.assertEqual(self.call('/setup')[0], 200)

    def test_session_check_uses_only_a_live_people_cookie(self):
        cookie = self.seed_session('alice', 10)
        expected = bearer(self.people.people_bearer_key, cookie.split('.')[0]).encode()
        for mode in ('active', 'passive'):
            headers = [('X-AIM-Session-Check', mode)]
            status, response, body = self.call(cookie=cookie, extra=headers)
            self.assertEqual(status, 200)
            self.assertEqual(response['Cache-Control'], 'no-store')
            self.assertIn(expected, body)
            self.assertNotIn(cookie.encode(), body)
            status, _, body = self.call(authorization='fixture-session', extra=headers)
            self.assertEqual(status, 200)
            self.assertIn(b'Sign in with a passkey', body)
            self.assertNotIn(expected, body)
            self.assertNotIn(b'fixture-session', body)

    def test_all_four_endpoints_require_exact_origin_and_have_independent_limits(self):
        self.people.ceremony_limits = CeremonyLimits(count=1)
        paths = ('/api/auth/setup/options', '/api/auth/setup/verify',
                 '/api/auth/sign-in/options', '/api/auth/sign-in/verify')
        for path in paths:
            for origin in (None, 'https://wrong.fixture.ts.net'):
                status, _, _ = self.request(self.people, path, host=HOST, origin=origin, payload={})
                self.assertEqual(status, 403)
            duplicate = [('Origin', ORIGIN)]
            self.assertEqual(self.call(path, payload={}, extra=duplicate)[0], 403)
        with patch.object(passkey_sign_in.PasskeySignIn, 'begin', return_value={'options': {}}) as begin:
            self.assertEqual(self.call(paths[2], payload={})[0], 200)
            self.assertEqual(self.call(paths[2], payload={})[0], 429)
            self.assertEqual(self.call(paths[0], payload={})[0], 400)
            begin.assert_called_once()

    def test_refused_public_request_cannot_hold_a_connection_slot(self):
        slots = BoundedSemaphore(1)
        self.people.connection_slots = slots
        with socket.create_connection(self.people.server_address, timeout=2) as client:
            client.sendall((f'POST /api/auth/sign-in/options HTTP/1.1\r\nHost: {HOST}\r\nOrigin: {ORIGIN}\r\n'
                            'Content-Type: application/json\r\nContent-Length: 68000\r\n\r\n').encode())
            response = HTTPResponse(client)
            response.begin()
            self.assertEqual(response.status, 413)
            response.read()
            self.assertTrue(slots.acquire(timeout=1), 'refused body still keeps an occupied connection slot')
            slots.release()

    def test_simultaneous_ceremonies_leave_room_for_mac_commands(self):
        self.assertTrue(self.people.ceremony_slot.acquire(blocking=False))
        try:
            status, _, raw = self.call('/api/auth/sign-in/options', payload={})
            self.assertEqual((status, json.loads(raw)['error']['code']), (503, 'SERVER_BUSY'))
            self.assertTrue(self.local.command_slots.acquire(blocking=False))
            self.local.command_slots.release()
        finally:
            self.people.ceremony_slot.release()

    def test_verify_writes_only_a_host_cookie_and_safe_location(self):
        token = self.seed_session('alice', 10)
        path = '/api/auth/sign-in/verify'
        with patch.object(passkey_sign_in.PasskeySignIn, 'finish', return_value={'session_token': token}) as finish:
            for requested, expected in ((f'/?message={MESSAGE}&topic={TOPIC}', f'/?topic={TOPIC}&message={MESSAGE}'),
                                        ('https://wrong.fixture.ts.net/?topic=' + TOPIC, '/'),
                                        ('//wrong.fixture.ts.net/?topic=' + TOPIC, '/'),
                                        ('/?topic=' + TOPIC + '&topic=' + TOPIC, '/'),
                                        ('/?topic=' + TOPIC + '&redirect=evil', '/'),
                                        ('/?topic=' + TOPIC + '#unexpected', '/')):
                status, headers, raw = self.call(path, payload={'challenge_ticket': 'fixture', 'credential': {}, 'return': requested})
                self.assertEqual(status, 200, raw)
                self.assertEqual(json.loads(raw), {'location': expected})
                self.assertNotIn(token.encode(), raw)
                cookie = SimpleCookie(headers['Set-Cookie'])[COOKIE_NAME]
                self.assertEqual(cookie.value, token)
                self.assertEqual(cookie['domain'], '')
                self.assertEqual(cookie['path'], '/')
                self.assertEqual(cookie['samesite'], 'Lax')
                self.assertTrue(cookie['secure'] and cookie['httponly'])
                self.assertEqual(headers['Cache-Control'], 'no-store')
            self.assertEqual(finish.call_count, 6)

    def test_setup_fragment_is_passed_through_only_in_the_post_body(self):
        options = '/api/auth/setup/options'
        verify = '/api/auth/setup/verify'
        token = self.store.make_passkey_setup_link('alice', 'owner', ORIGIN)['setup_url'].split('#')[1]
        status, headers, raw = self.call('/setup#' + token)
        self.assertEqual(status, 200)
        self.assertNotIn(token.encode(), raw)
        self.assertNotIn('Set-Cookie', headers)

        def helper(store, operation, origin, rp, challenge, **data):
            self.assertEqual((origin, rp, len(challenge)), (ORIGIN, HOST, 32))
            if operation == 'registration_options':
                return {'options': {'user': {'displayName': data['user_display_name']}}}
            return {'credential_id': passkey_setup.encoded(b'new-key'),
                    'public_key': passkey_setup.encoded(b'public-key'), 'sign_count': 0}

        with patch.object(passkey_setup, 'verify_ceremony', side_effect=helper):
            status, _, raw = self.call(options, payload={'setup_token': token})
            self.assertEqual(status, 200, raw)
            data = json.loads(raw)
            self.assertEqual(data['options']['user']['displayName'], 'Fixture Alice')
            status, headers, raw = self.call(verify, payload={'setup_token': token, 'challenge_id': data['challenge_id'], 'credential': {}})
            self.assertEqual(status, 200, raw)
            self.assertNotIn('Set-Cookie', headers)
            status, _, raw = self.call(options, payload={'setup_token': token})
            self.assertEqual((status, json.loads(raw)['error']['code']), (409, 'SETUP_LINK_USED'))
