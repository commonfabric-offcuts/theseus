from __future__ import annotations

from http.cookies import SimpleCookie
import json
from pathlib import Path
import unittest
from unittest.mock import patch

from aim_next import passkey_setup
from aim_next.people_http import COOKIE_NAME
import test_people_http_352 as web
import test_people_http_353 as identity


class PeoplePagesCase(unittest.TestCase):
    call = web.PeopleHTTPCase.call
    request = web.PeopleHTTPCase.request
    stop = web.PeopleHTTPCase.stop
    sql = web.PeopleHTTPCase.sql
    seed_session = web.PeopleHTTPCase.seed_session
    signed = identity.PeopleIdentityCase.signed

    def setUp(self):
        web.PeopleHTTPCase.setUp(self, web_root=Path(__file__).resolve().parents[1] / 'web')

    def test_signed_out_pages_use_this_build_without_token_or_destination_text(self):
        for path, words in ((f'/?topic={web.TOPIC}&message={web.MESSAGE}', b'Sign in with a passkey'),
                            ('/setup', b'Before you start')):
            status, headers, raw = self.call(path)
            self.assertEqual(status, 200)
            self.assertIn(words, raw)
            self.assertIn('Fixture’s Mac'.encode(), raw)
            self.assertIn(f'/b/{self.people.build.stamp}/passkey-pages.mjs'.encode(), raw)
            for private in ('fixture-session', '__AIM_SESSION_TOKEN__', 'aim-next-session', web.TOPIC, web.MESSAGE):
                self.assertNotIn(private.encode(), raw)
            self.assertEqual(headers['Cache-Control'], 'no-store')
            self.assertEqual(headers['Referrer-Policy'], 'no-referrer')

    def test_setup_options_offer_the_verified_name_and_actual_link_expiry(self):
        receipt = self.store.make_passkey_setup_link('alice', 'owner', web.ORIGIN)
        with patch.object(passkey_setup, 'verify_ceremony', return_value={'options': {}}):
            status, _, raw = self.call('/api/auth/setup/options', payload={'setup_token': receipt['setup_url'].split('#')[1]})
        self.assertEqual(status, 200, raw)
        offer = json.loads(raw)
        self.assertEqual((offer['person_name'], offer['expires_ms']), ('Fixture Alice', receipt['expires_ms']))

    def test_menu_bootstrap_and_sign_out_only_the_matched_session(self):
        alice, bob = self.signed('alice', 10), self.signed('bob', 20)
        self.assertEqual(json.loads(self.call('/api/bootstrap', **alice)[2])['person'], {'name': 'Fixture Alice'})
        local = self.request(self.local, '/api/bootstrap', host=self.local.authority)
        self.assertNotIn('person', json.loads(local[2]))
        path = '/api/auth/sign-out'
        self.assertEqual(self.call(path, payload={}, **dict(alice, authorization=bob['authorization']))[0], 401)
        status, headers, raw = self.call(path, payload={}, **alice)
        self.assertEqual(status, 200, raw)
        self.assertEqual(json.loads(raw), {'signed_out': True})
        cookie = SimpleCookie(headers['Set-Cookie'])[COOKIE_NAME]
        self.assertEqual((cookie.value, cookie['max-age'], cookie['path']), ('', '0', '/'))
        self.assertIn(b'Sign in with a passkey', self.call(cookie=alice['cookie'])[2])
        self.assertEqual(self.call('/api/bootstrap', **bob)[0], 200)
