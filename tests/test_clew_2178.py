"""Two independently stamped pages, one authentication boundary per listener."""
from __future__ import annotations

import base64
import gzip
import hashlib
import json
from pathlib import Path
import re
import unittest
from unittest.mock import patch

from aim_next import web_build
from aim_next.passkey_sign_in import HOUR
import test_people_http_352 as people


WEB = Path(web_build.__file__).resolve().parents[1] / 'web'


class PageCase(unittest.TestCase):
    sql = people.PeopleHTTPCase.sql
    request = people.PeopleHTTPCase.request
    stop = people.PeopleHTTPCase.stop
    call = people.PeopleHTTPCase.call
    seed_session = people.PeopleHTTPCase.seed_session

    def local_page(self, path):
        return self.request(self.local, path, host=self.local.authority, token=False)

    def check_page(self, response, token):
        status, headers, body = response
        self.assertEqual(status, 200, body[:80])
        self.assertEqual(headers['Cache-Control'], 'no-store')
        self.assertEqual(headers['Referrer-Policy'], 'no-referrer')
        self.assertIn(b'name="aim-next-session" content="' + token + b'"', body)
        self.assertNotIn(b'__AIM_SESSION_TOKEN__', body)
        scripts = re.findall(rb'<script(?: type="importmap")?>(.*?)</script>', body, re.S)
        self.assertEqual(len(scripts), 2)
        expected = {'sha256-' + base64.b64encode(hashlib.sha256(script).digest()).decode() for script in scripts}
        policy = headers['Content-Security-Policy']
        self.assertEqual(set(re.findall(r"'(sha256-[^']+)'", policy)), expected)
        self.assertIn("frame-ancestors 'none'", policy)
        self.assertNotIn("'unsafe-inline'", policy.split('script-src ')[1].split(';')[0])
        return body


class ClewOff(PageCase):
    def test_no_companion_load_or_route_even_with_a_page_hint(self):
        stamp = web_build.load_clew(WEB).stamp
        with patch.object(web_build, 'load_clew', side_effect=AssertionError('unexpected Clew load')):
            people.PeopleHTTPCase.setUp(self, web_root=WEB)
            self.assertIsNone(self.local.clew_build)
            self.assertIsNone(self.people.clew_build)
            cookie = self.seed_session('alice', 10)
            token = people.bearer(self.people.people_bearer_key, cookie.split('.')[0])
            hint = [('X-AIM-Page', 'clew')]
            for path in ('/clew', '/%63lew/?topic=' + people.TOPIC, f'/b/{stamp}/app.mjs',
                         f'/b/{stamp}/sign-in.mjs', f'/b/{stamp}/clew.css'):
                with self.subTest(path=path):
                    self.assertEqual(self.local_page(path)[0], 404)
                    self.assertEqual(self.call(path, cookie=cookie, authorization=token, extra=hint)[0], 404)
                    self.assertEqual(self.call(path, extra=hint)[0], 401)
            for response in (self.request(self.local, '/api/bootstrap', self.local.authority, extra=hint),
                             self.call('/api/bootstrap', cookie=cookie, authorization=token, extra=hint)):
                self.assertEqual(response[0], 200)
                data = json.loads(response[2])
                self.assertEqual(data['build'], self.local.build.stamp)
                self.assertNotIn('clew_build', data)
            self.assertIsNotNone(self.local.build.index)
            self.assertNotIn(stamp.encode(), self.check_page(self.local_page('/'), b'fixture-session'))
            self.assertNotIn(stamp.encode(), self.check_page(self.call('/', cookie=cookie), token.encode()))
            self.assertIn(b'Sign in with a passkey', self.call('/')[2])


class ClewPages(PageCase):
    def setUp(self):
        people.PeopleHTTPCase.setUp(self, web_root=WEB, enable_clew=True)

    def test_distinct_stamps_assets_and_inline_hashes(self):
        # The first preload graph can take longer than the raw socket fixture timeout.
        self.assertIsNotNone(self.local.build.index)
        self.local.csp += "; object-src 'none'"
        original = self.local_page('/')
        self.assertEqual(original[1]['Content-Security-Policy'], self.local.csp)
        old = self.check_page(original, b'fixture-session')
        new = self.check_page(self.local_page('/clew?topic=' + people.TOPIC), b'fixture-session')
        self.assertEqual(new, self.local_page('/clew/')[2])
        today, clew = self.local.build, self.local.clew_build
        self.assertNotEqual(today.stamp, clew.stamp)
        self.assertIn('startup-app.mjs', today.startup_modules)
        self.assertEqual(json.loads(self.local_page('/api/build')[2]), {'build': today.stamp})
        self.assertIn(f'/b/{today.stamp}/app.mjs'.encode(), old)
        self.assertNotIn(clew.stamp.encode(), old)
        self.assertNotIn(today.stamp.encode(), new)
        self.assertFalse(clew.startup_modules)
        prefix = f'/b/{clew.stamp}/'
        for name in ('app.mjs', 'clew.css'):
            self.assertIn((prefix + name).encode(), new)
            status, headers, body = self.call(prefix + name, extra=[('Accept-Encoding', 'gzip')])
            self.assertEqual(status, 200)
            self.assertIn('immutable', headers['Cache-Control'])
            if headers.get('Content-Encoding') == 'gzip':
                body = gzip.decompress(body)
            self.assertEqual(body, clew.files[name])
            # The timing recorder looks for this resource by name. The
            # independent entry test checks actual requests in both engines.
            self.assertNotRegex(body, rb'''(?:import|export|from)\s*\(?\s*['"][^'"]*startup-app\.mjs''')
            self.assertNotIn(b'fixture-session', body)
        for path in (prefix + 'index.html', prefix + 'startup-app.mjs', '/clew/index.html',
                     '/clew/src/app.mjs', '/clew.css', '/b/wrong/clew.css'):
            self.assertEqual(self.local_page(path)[0], 404, path)
        self.assertEqual(old, self.local_page('/')[2])

    def test_page_hint_is_bounded_and_cannot_bypass_either_listener(self):
        hint = ('X-AIM-Page', 'clew')
        for headers in ([], [hint], [hint, hint], [('X-AIM-Page', 'other')]):
            status, _, body = self.request(self.local, '/api/bootstrap',
                                           host=self.local.authority, extra=headers)
            self.assertEqual(status, 200)
            data = json.loads(body)
            self.assertEqual(data['build'], self.local.build.stamp)
            if headers == [hint]:
                self.assertEqual(data['clew_build'], self.local.clew_build.stamp)
            else:
                self.assertNotIn('clew_build', data)
        self.assertNotEqual(self.request(self.local, '/api/bootstrap', host=self.local.authority,
                                         token=False, extra=[hint])[0], 200)
        self.assertNotEqual(self.call('/api/bootstrap', authorization='fixture-session', extra=[hint])[0], 200)
        cookie = self.seed_session('alice', 33)
        bearer = people.bearer(self.people.people_bearer_key, cookie.split('.')[0])
        status, _, raw = self.call('/api/bootstrap', cookie=cookie, authorization=bearer, extra=[hint])
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(raw)['clew_build'], self.local.clew_build.stamp)

    def test_clew_uses_the_existing_listener_origins(self):
        self.assertIs(self.local.clew_build, self.people.clew_build)
        cookie = self.seed_session('alice', 10)
        extra = [('Cookie', people.COOKIE_NAME + '=' + cookie)]
        for path in ('/clew/', f'/b/{self.local.clew_build.stamp}/app.mjs'):
            for response in (self.request(self.local, path, host=people.HOST),
                             self.request(self.people, path, host=self.local.authority, extra=extra),
                             self.request(self.people, path, origin=self.local.origin, extra=extra),
                             self.call(path, cookie=cookie, extra=[('Tailscale-Funnel-Request', '1')])):
                self.assertEqual(response[0], 403)
                self.assertNotIn(b'aim-next-session', response[2])

    def test_phone_sign_in_before_page_or_session_probe(self):
        self.people.csp += "; object-src 'none'"
        for path in ('/', '/setup'):
            self.assertEqual(self.call(path)[1]['Content-Security-Policy'], self.people.csp)
        alice, bob = self.seed_session('alice', 10), self.seed_session('bob', 20)
        for path, cookie, extra in (('/clew', None, []), ('/%63lew/', 'bad', []),
                                    ('/clew/', alice, [('Cookie', people.COOKIE_NAME + '=' + bob)])):
            status, headers, raw = self.call(path + '?topic=' + people.TOPIC, cookie=cookie,
                                            authorization='fixture-session', extra=extra + [
                                                ('X-AIM-Session-Check', 'passive')])
            self.assertEqual(status, 200)
            self.assertEqual(headers['Cache-Control'], 'no-store')
            self.assertIn(b'Sign in with a passkey', raw)
            self.assertNotIn(b'aim-next-session', raw)
            self.assertNotIn(b'fixture-session', raw)
            self.assertNotIn(people.TOPIC.encode(), raw)
            script = re.search(rb'<script type="module" src="([^"]+)"', raw)[1].decode()
            self.assertEqual(script, f'/b/{self.local.clew_build.stamp}/sign-in.mjs')
            self.assertEqual(self.call(script)[0], 200)
        for cookie in (alice, bob, alice):
            token = people.bearer(self.people.people_bearer_key, cookie.split('.')[0]).encode()
            status, headers, raw = self.call('/clew/', cookie=cookie, extra=[('Accept-Encoding', 'gzip')])
            page = self.check_page((status, headers, gzip.decompress(raw)), token)
            self.assertNotIn(cookie.encode(), page)
            self.assertNotIn(b'fixture-session', page)
            for mode in ('active', 'passive'):
                status, headers, raw = self.call('/clew', cookie=cookie, extra=[('X-AIM-Session-Check', mode)])
                self.assertEqual(status, 200)
                self.assertEqual(headers['Cache-Control'], 'no-store')
                self.assertIn(token, raw)
                self.assertNotIn(b'<script', raw)
                self.assertNotIn(b'fixture-session', raw)
        self.assertEqual(self.call('/clew/')[2].count(b'aim-next-session'), 0)

    def test_passive_probe_does_not_renew_phone_session(self):
        cookie = self.seed_session('alice', 10)

        def last_used():
            return self.sql('SELECT last_used_ms FROM person_sessions')[0][0]

        before = last_used()
        self.sql('UPDATE person_sessions SET expires_ms=?', (before + 2 * HOUR,))
        with patch('aim_next.passkey_sign_in._now_ms', return_value=before + HOUR):
            for mode in ('passive', 'active'):
                status, _, raw = self.call('/clew/', cookie=cookie, extra=[('X-AIM-Session-Check', mode)])
                self.assertEqual(status, 200)
                self.assertIn(b'aim-next-session', raw)
                self.assertEqual(last_used(), before if mode == 'passive' else before + HOUR)

    def test_other_web_roots_cannot_opt_in_by_adding_a_sibling(self):
        site = self.path.parent / 'web'
        sibling = site.parent / 'clew' / 'public'
        site.mkdir()
        sibling.mkdir(parents=True)
        (sibling / 'index.html').write_text('unrelated')
        self.assertIsNone(web_build.load_clew(site))
