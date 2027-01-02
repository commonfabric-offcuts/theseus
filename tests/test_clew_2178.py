"""Two independently stamped pages, one authentication boundary per listener."""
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
from served_modules import page_imports
import test_people_http_352 as people


class ClewPages(unittest.TestCase):
    sql = people.PeopleHTTPCase.sql
    request = people.PeopleHTTPCase.request
    stop = people.PeopleHTTPCase.stop
    call = people.PeopleHTTPCase.call
    seed_session = people.PeopleHTTPCase.seed_session

    def setUp(self):
        people.PeopleHTTPCase.setUp(self, web_root=Path(web_build.__file__).resolve().parents[1] / 'web')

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
        entry = page_imports(old, today.stamp)['/app.mjs']
        status, _, stamped = self.local_page(f'/b/{today.stamp}/app.mjs')
        self.assertEqual(status, 200)
        self.assertEqual(entry, f'/c/app.{hashlib.sha256(stamped).hexdigest()[:12]}.mjs')
        status, _, content = self.local_page(entry)
        self.assertEqual(status, 200)
        self.assertEqual(content, stamped)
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

    def test_clew_shared_import_and_preload_use_the_same_immutable_bytes(self):
        clew = self.local.clew_build
        self.assertIsNotNone(clew.index)
        page = self.check_page(self.local_page('/clew/'), b'fixture-session')
        entry = re.search(rb'<script type="module" src="([^"]+)"', page)[1].decode()
        status, _, body = self.local_page(entry)
        self.assertEqual(status, 200, entry)
        prefix = f'/b/{clew.stamp}/'
        self.assertEqual(entry, prefix + 'app.mjs')
        self.assertEqual(body, clew.files['app.mjs'])
        text, = re.findall(rb'<script type="importmap">(.*?)</script>', page, re.S)
        shared = 'clew-shared.mjs'
        source = clew.files[shared]
        url = f'/c/clew-shared.{hashlib.sha256(source).hexdigest()[:12]}.mjs'
        self.assertEqual(clew.content_modules, {url: shared})
        self.assertIn('./' + shared, list(web_build.module_specifiers(body)))
        self.assertEqual(list(web_build.module_specifiers(source)), [])
        imports = json.loads(text)['imports']
        self.assertEqual(imports['/'], prefix)
        self.assertEqual(imports['/b/'], '/b/')
        self.assertEqual(imports[prefix + shared], url)
        hints = re.findall(rb'<link rel="modulepreload" href="([^"]+)"', page)
        self.assertEqual(hints, [url.encode()])
        for request in (self.local_page, self.call):
            status, headers, body = request(url)
            self.assertEqual(status, 200)
            self.assertIn('immutable', headers['Cache-Control'])
            self.assertEqual(body, source)
            self.assertEqual(request(prefix + shared)[2], source)
            self.assertEqual(request(url.replace('shared.', 'shared.bad'))[0], 404)
        self.assertEqual(self.local_page('/' + shared)[0], 404)
        self.assertNotIn(url, self.local.build.content_modules)
        # Knowledge and Search load stylesheets relative to their modules.
        lazy = ('knowledge.mjs', 'knowledge.css', 'search.mjs', 'search.css')
        for name in lazy:
            self.assertNotIn(prefix + name, imports)
            status, _, body = self.local_page(prefix + name)
            self.assertEqual(status, 200, name)
            self.assertEqual(body, clew.files[name], name)

    def test_clew_only_changes_reuse_the_shared_url_until_its_bytes_change(self):
        checkout = self.path.parent
        site = checkout / 'clew/public'
        site.mkdir(parents=True)
        for name in ('index.html', 'boot.js'):
            (site / name).write_bytes(self.local.clew_build.files[name])
        entry = site / 'app.mjs'
        shared = site / 'clew-shared.mjs'

        def snapshot():
            with patch.object(web_build, '__file__', str(checkout / 'aim_next/web_build.py')):
                return web_build.load_clew(checkout / 'web')

        entry.write_text('export {};')
        self.assertEqual(snapshot().content_modules, {})
        entry.write_text('import "./clew-shared.mjs";')
        with self.assertRaisesRegex(ValueError, 'missing clew-shared'):
            snapshot()
        shared.write_bytes(b'export const value = 1;')
        first = snapshot()
        url, = first.content_modules
        entry.write_text('import "./clew-shared.mjs"; console.log("new Clew");')
        second = snapshot()
        self.assertNotEqual(first.stamp, second.stamp)
        self.assertEqual(first.content_modules, second.content_modules)
        self.assertEqual(second.asset(url), shared.read_bytes())
        self.assertIsNone(second.asset(f'/b/{first.stamp}/app.mjs'))
        shared.write_bytes(b'export const value = 2;')
        third = snapshot()
        updated, = third.content_modules
        self.assertNotEqual(url, updated)
        self.assertIsNone(third.asset(url))
        self.assertEqual(third.asset(updated), shared.read_bytes())
        self.assertIn(updated.encode(), third.index)
        self.assertNotIn(url.encode(), third.index)

    def test_stamped_preloads_follow_static_imports(self):
        # Ordinary imports without a dedicated content URL retain the build stamp.
        site = self.path.parent / 'companion'
        site.mkdir()
        for name in ('index.html', 'boot.js'):
            (site / name).write_bytes(self.local.clew_build.files[name])
        (site / 'app.mjs').write_text('import "./one.mjs"')
        (site / 'one.mjs').write_text('import "/two.mjs"')
        (site / 'two.mjs').write_text('export {}')
        build = web_build.load(site, content_urls=False)
        hints = re.findall(rb'<link rel="modulepreload" href="([^"]+)"', build.index)
        self.assertEqual(hints, [f'/b/{build.stamp}/{name}.mjs'.encode() for name in ('one', 'two')])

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
