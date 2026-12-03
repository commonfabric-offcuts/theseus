from __future__ import annotations

import json
from subprocess import CompletedProcess, TimeoutExpired
import unittest
from unittest.mock import patch

from aim_next import tailnet_route


ORIGIN = 'https://fixture.ts.net'
HOST = 'fixture.ts.net:443'
LOCAL, PEOPLE = 5192, 5193


def routes():
    return {'TCP': {'443': {'HTTPS': True}},
            'Web': {HOST: {'Handlers': {'/': {'Proxy': 'http://127.0.0.1:5193'}}}}}


class TailnetRouteCase(unittest.TestCase):
    def test_exact_tls_route_allows_unrelated_serve_entries(self):
        value = routes()
        value['Web']['other.fixture.ts.net:444'] = {'Handlers': {'/': {'Proxy': 'http://127.0.0.1:5194'}}}
        value['AllowFunnel'] = {'other.fixture.ts.net:444': True}
        tailnet_route.check_serve_config(value, ORIGIN, LOCAL, PEOPLE)

    def test_plaintext_wrong_mount_and_wrong_backend_refuse(self):
        for field, value in (
                ('TCP', {'443': {'HTTP': True}}),
                ('Web', {HOST: {'Handlers': {'/setup': {'Proxy': 'http://127.0.0.1:5193'}}}}),
                ('Web', {HOST: {'Handlers': {'/': {'Proxy': 'http://127.0.0.1:5192'}}}}),
                ('Web', {})):
            with self.subTest(field=field, value=value), self.assertRaises(ValueError):
                tailnet_route.check_serve_config(dict(routes(), **{field: value}), ORIGIN, LOCAL, PEOPLE)

    def test_foreground_tcp_cannot_take_precedence_over_the_https_port(self):
        value = routes()
        unrelated = {'TCP': {'443': {'TCPForward': '127.0.0.1:5194'}}}
        value['Services'] = {'svc:fixture': unrelated}
        tailnet_route.check_serve_config(value, ORIGIN, LOCAL, PEOPLE)
        value['Foreground'] = {'fixture': unrelated}
        with self.assertRaisesRegex(ValueError, 'takes precedence'):
            tailnet_route.check_serve_config(value, ORIGIN, LOCAL, PEOPLE)

    def test_funnel_and_other_routes_to_either_listener_refuse(self):
        with self.assertRaisesRegex(ValueError, 'Funnel'):
            tailnet_route.check_serve_config(dict(routes(), AllowFunnel={HOST: True}), ORIGIN, LOCAL, PEOPLE)
        for port in (LOCAL, PEOPLE):
            value = routes()
            value['TCP']['444'] = {'TCPForward': '127.0.0.1:' + str(port)}
            with self.assertRaisesRegex(ValueError, 'raw'):
                tailnet_route.check_serve_config(value, ORIGIN, LOCAL, PEOPLE)
            value = routes()
            value['Foreground'] = {'fixture': {'Web': {'other.fixture.ts.net:444': {'Handlers': {'/': {'Proxy': 'http://localhost:' + str(port)}}}}}}
            with self.assertRaisesRegex(ValueError, 'second'):
                tailnet_route.check_serve_config(value, ORIGIN, LOCAL, PEOPLE)

    def test_old_numeric_targets_and_duplicate_origin_on_another_scope_refuse(self):
        for forward in ('5192', 'http://another-name:5192', 'http://[::ffff:127.0.0.1]:5193'):
            value = routes()
            value['Web']['other.fixture.ts.net:444'] = {'Handlers': {'/': {'Proxy': forward}}}
            with self.subTest(forward=forward), self.assertRaisesRegex(ValueError, 'second'):
                tailnet_route.check_serve_config(value, ORIGIN, LOCAL, PEOPLE)
        value = routes()
        value['Foreground'] = {'fixture': {'Web': {HOST: {'Handlers': {'/': {'Text': 'other'}}}}}}
        with self.assertRaisesRegex(ValueError, 'configured people origin'):
            tailnet_route.check_serve_config(value, ORIGIN, LOCAL, PEOPLE)

    def test_startup_queries_serve_status_and_refuses_a_timeout_or_unreadable_reply(self):
        with patch.object(tailnet_route.shutil, 'which', return_value='/bin/fixture-tailscale'), \
                patch.object(tailnet_route.subprocess, 'run') as process:
            process.return_value = CompletedProcess([], 0, stdout=json.dumps(routes()).encode())
            tailnet_route.verify_tailnet_route(ORIGIN, LOCAL, PEOPLE)
            process.assert_called_once_with(['/bin/fixture-tailscale', 'serve', 'status', '--json'],
                                            capture_output=True, timeout=4, check=True)
            process.return_value = CompletedProcess([], 0, stdout=b'no status')
            with self.assertRaisesRegex(ValueError, 'route could not be verified'):
                tailnet_route.verify_tailnet_route(ORIGIN, LOCAL, PEOPLE)
            process.side_effect = TimeoutExpired('fixture', 4)
            with self.assertRaisesRegex(ValueError, 'route could not be verified'):
                tailnet_route.verify_tailnet_route(ORIGIN, LOCAL, PEOPLE)
