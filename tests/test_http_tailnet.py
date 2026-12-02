from __future__ import annotations

import http.client
import json
from pathlib import Path
import socket
import tempfile
from threading import Thread
import unittest
from unittest.mock import patch

from aim_next.serve import check_listener_fences
from aim_next.server import create_people_listener, create_server
from test_http import FakeStore


ORIGIN = 'https://fixture.example.ts.net:5192'
HOST = 'fixture.example.ts.net:5192'


def free_port():
    with socket.socket() as probe:
        probe.bind(('127.0.0.1', 0))
        return probe.getsockname()[1]


class TailnetHTTPTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.web = Path(directory.name)
        (self.web / 'index.html').write_text('<meta content="__AIM_SESSION_TOKEN__">')
        (self.web / 'app.mjs').write_text('export const fixture = true;')
        self.store = FakeStore()
        self.local = create_server(lambda: self.store, 'new-test', 'test-owner', self.web, token='fixture-session')
        self.addCleanup(self.local.server_close)

    def start(self, external=True):
        self.people = create_people_listener(self.local, free_port(), ORIGIN) if external else None
        for server in (self.local, self.people):
            if server is None:
                continue
            worker = Thread(target=server.serve_forever, kwargs={'poll_interval': .01}, daemon=True)
            worker.start()
            self.addCleanup(self.stop, server, worker)

    def stop(self, server, worker):
        server.shutdown()
        worker.join(2)
        self.assertFalse(worker.is_alive())

    def request(self, server, path='/', host=HOST, origin=None, payload=None, token=True, extra=()):
        headers = [('Host', host)]
        if token:
            headers.append(('Authorization', 'Bearer fixture-session'))
        if origin is not None:
            headers.append(('Origin', origin))
        body = b'' if payload is None else json.dumps(payload).encode()
        if payload is not None:
            headers += [('Content-Type', 'application/json'), ('Content-Length', str(len(body)))]
        headers += list(extra)
        raw = ('%s %s HTTP/1.0\r\n' % ('GET' if payload is None else 'POST', path) +
               ''.join('%s: %s\r\n' % pair for pair in headers) + '\r\n').encode() + body
        with socket.create_connection(server.server_address, timeout=2) as sock:
            sock.sendall(raw)
            response = http.client.HTTPResponse(sock)
            try:
                response.begin()
            except http.client.RemoteDisconnected:
                self.fail(f'{path} closed the connection without an HTTP response')
            return response.status, dict(response.getheaders()), response.read()

    def test_local_serves_only_local_host_and_preserves_copied_link_origin(self):
        self.start()
        for path in ('/', '/index.html', '/app.mjs', '/api/bootstrap'):
            self.assertEqual(self.request(self.local, path, host=self.local.authority)[0], 200)
            status, _, raw = self.request(self.local, path)
            self.assertEqual(status, 403)
            self.assertNotIn(b'fixture-session', raw)
        _, _, raw = self.request(self.local, '/api/bootstrap', host=self.local.authority)
        self.assertEqual(json.loads(raw)['actor'], 'test-owner')
        self.assertEqual(json.loads(raw)['links'], {'origin': ORIGIN})
        self.assertTrue(all(call[1] == 'test-owner' for call in self.store.calls))

    def test_people_door_refuses_local_bearer_and_keeps_public_responses_token_free(self):
        self.start()
        for path in ('/', '/index.html', '/app.mjs', '/api/bootstrap', '/api/live'):
            status, headers, raw = self.request(self.people, path, origin=ORIGIN, extra=[
                ('Cookie', 'session=fixture'), ('Sec-WebSocket-Protocol', 'theseus-live.v1, bearer.fixture-session'),
            ])
            if path.startswith('/api/'):
                self.assertEqual(status, 401, raw)
                self.assertEqual(json.loads(raw)['error']['code'], 'PERSON_SESSION_REQUIRED')
            else:
                self.assertEqual(status, 200, raw)
                self.assertNotIn(b'__AIM_SESSION_TOKEN__', raw)
            self.assertEqual(headers['Cache-Control'], 'no-store')
            self.assertEqual(headers['Referrer-Policy'], 'no-referrer')
            self.assertNotIn(b'fixture-session', raw)
        for path in ('/api/view', '/api/command', '/api/media'):
            self.assertEqual(self.request(self.people, path, origin=ORIGIN, payload={})[0], 401)
        self.assertEqual(self.store.calls, [])
        self.assertIsNone(self.people.actor)
        self.assertIsNone(self.people.session_token)

    def test_two_loopback_sockets_share_read_lanes_and_write_slots(self):
        self.start()
        self.assertNotEqual(self.local.server_port, self.people.server_port)
        self.assertEqual(self.local.server_address[0], '127.0.0.1')
        self.assertEqual(self.people.server_address[0], '127.0.0.1')
        for name in ('read_slots', 'read_admission', 'command_slots', 'read_through_slots', 'upload_slots'):
            self.assertIs(getattr(self.people, name), getattr(self.local, name))
        self.assertIsNot(self.local.shared_reads, self.people.shared_reads)
        check_listener_fences(self.local, self.people)

    def test_without_people_port_local_bootstrap_has_no_external_link_origin(self):
        self.start(external=False)
        self.assertEqual(self.request(self.local)[0], 403)
        status, _, raw = self.request(self.local, '/api/bootstrap', host=self.local.authority)
        self.assertEqual(status, 200)
        self.assertNotIn('links', json.loads(raw))

    def test_legacy_rehearsal_keeps_mac_and_phone_access_and_refuses_funnel(self):
        server = create_server(lambda: self.store, 'new-test', 'test-owner', self.web,
                               token='fixture-session', legacy_tailnet_origin=ORIGIN)
        self.addCleanup(server.server_close)
        worker = Thread(target=server.serve_forever, kwargs={'poll_interval': .01}, daemon=True)
        worker.start()
        self.addCleanup(self.stop, server, worker)
        proxy = [('X-Forwarded-Proto', 'https')]
        for path in ('/', '/index.html', '/app.mjs'):
            with self.subTest(path=path):
                local = self.request(server, path, host=server.authority, token=False)
                phone = self.request(server, path, token=False, extra=proxy)
                self.assertEqual((local[0], phone[0]), (200, 200))
                self.assertEqual(local[2], phone[2])
                self.assertEqual(local[1]['Content-Type'], phone[1]['Content-Type'])
                self.assertEqual(phone[1]['Cache-Control'], 'no-store')
        for host, origin, extra in ((server.authority, server.origin, ()), (HOST, ORIGIN, proxy)):
            with self.subTest(host=host):
                status, _, raw = self.request(server, '/api/bootstrap', host=host, extra=extra)
                self.assertEqual(status, 200, raw)
                self.assertEqual(json.loads(raw)['actor'], 'test-owner')
                self.assertEqual(json.loads(raw)['links'], {'origin': ORIGIN})
                self.assertEqual(self.request(server, '/api/view', host=host, origin=origin,
                                              payload={'name': 'topic', 'args': {}}, extra=extra)[0], 200)
                command = {'v': 1, 'instance_id': 'new-test', 'operation_id': 'tailnet-test',
                           'kind': 'message.send', 'target': {'topic_id': 'fixture-topic'},
                           'expected': {'authority': {key: self.store.authority[key]
                                                       for key in ('authority_id', 'authority_epoch')}},
                           'args': {'submission_id': 'fixture-submission'}}
                status, _, raw = self.request(server, '/api/command', host=host, origin=origin,
                                              payload=command, extra=extra)
                self.assertEqual(status, 200, raw)
                self.assertEqual(json.loads(raw)['status'], 'committed')
        self.assertTrue(all(call[1] == 'test-owner' for call in self.store.calls))
        status, _, raw = self.request(server, '/api/view', origin=ORIGIN, extra=proxy,
                                      payload={'name': 'health', 'args': {}})
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(raw)['server']['people_door'], 'not-configured')
        self.assertEqual(self.request(server, extra=[('Tailscale-Funnel-Request', 'true')])[0], 403)

    def test_duplicate_foreign_and_forwarded_hosts_get_no_access(self):
        self.start()
        for server in (self.local, self.people):
            good = self.local.authority if server is self.local else HOST
            for options in ({'host': 'elsewhere.fixture'}, {'host': good, 'extra': [('Host', good)]},
                            {'host': 'elsewhere.fixture', 'extra': [('X-Forwarded-Host', good), ('Forwarded', 'host=' + good)]}):
                status, _, raw = self.request(server, **options)
                self.assertEqual(status, 403, raw)
                self.assertEqual(json.loads(raw)['error']['code'], 'HOST_REFUSED')
        self.assertEqual(self.request(self.people, host=self.local.authority)[0], 403)
        status, _, raw = self.request(self.local, host=self.local.authority, extra=[('X-Forwarded-For', '100.64.0.1')])
        self.assertEqual(status, 403)
        self.assertNotIn(b'fixture-session', raw)
        status, _, raw = self.request(self.people, extra=[('Tailscale-Funnel-Request', 'true')])
        self.assertEqual(status, 403)
        self.assertEqual(json.loads(raw)['error']['code'], 'FUNNEL_REFUSED')
        self.assertEqual(self.store.calls, [])

    def test_origin_fence_refuses_cross_door_and_missing_or_duplicate_origin(self):
        self.start()
        for server, host, correct, wrong in ((self.local, self.local.authority, self.local.origin, ORIGIN),
                                              (self.people, HOST, ORIGIN, self.local.origin)):
            for origin, extra in ((wrong, []), (None, []), (correct, [('Origin', correct)])):
                status, _, raw = self.request(server, '/api/command', host=host, origin=origin, payload={}, extra=extra)
                self.assertEqual(status, 403)
                self.assertEqual(json.loads(raw)['error']['code'], 'ORIGIN_REFUSED')
            self.assertEqual(self.request(server, '/api/bootstrap', host=host, origin=wrong)[0], 403)
        self.assertEqual(self.store.calls, [])

    def test_malformed_tailnet_origin_cannot_create_people_socket(self):
        for value in ('', 'http://fixture.ts.net', 'https://fixture.example', 'https://fixture.ts.net/',
                      'https://fixture.ts.net?q=1', 'https://fixture.ts.net#x', 'https://user@fixture.ts.net',
                      'https://Fixture.ts.net', 'https://fixture.ts.net.', 'https://*.ts.net',
                      'https://fixture.ts.net:0', 'https://fixture.ts.net:65536', 'https://fixture.ts.net:443',
                      'https://fixture.ts.net:05192', 'https://fixture.ts.net\n', 'https://-bad.ts.net'):
            with self.subTest(value=value), patch('aim_next.server.AIMHTTPServer') as listener:
                with self.assertRaises(ValueError):
                    create_people_listener(self.local, 5193, value)
                listener.assert_not_called()
