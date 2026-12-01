from __future__ import annotations

"""One build per document (item 523, docs/rails.md): the server serves the page's files as one build, read once,
named by a stamp; every module is served under that build, and an address under another build is refused."""

import base64
import hashlib
import gzip
import http.client
import json
from pathlib import Path
import re
import sys
import tempfile
import threading
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from aim_next import web_build  # noqa: E402
from aim_next.server import create_server  # noqa: E402

REPO_WEB = Path(__file__).resolve().parents[1] / "web"
INDEX = ('<meta name="aim-next-session" content="__AIM_SESSION_TOKEN__">\n'
         '<script src="/boot.js"></script>\n<link rel="stylesheet" href="/aim.css">\n'
         '<script type="module" src="/app.mjs"></script>\n')
BOOT = "addEventListener('error', () => {}, true);\n"
hash_of = lambda text: "sha256-" + base64.b64encode(hashlib.sha256(text.encode()).digest()).decode()


class WebBuildTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.web = Path(self.tmp.name) / "web"
        self.web.mkdir()
        (self.web / "index.html").write_text(INDEX)
        (self.web / "app.mjs").write_text("import { ready } from './lines.mjs';\n")
        (self.web / "lines.mjs").write_text("export const ready = true;\n")
        (self.web / "aim.css").write_text("body{}\n")
        (self.web / "boot.js").write_text(BOOT)
        (self.web / "notes.txt").write_text("not the page's\n")

    def test_the_stamp_names_exactly_the_bytes_served(self):
        first, again = web_build.load(self.web), web_build.load(self.web)
        self.assertEqual(first.stamp, again.stamp, "the same files are the same build")
        self.assertRegex(first.stamp, r"^[0-9a-f]{20}$")
        self.assertNotIn("notes.txt", first.files, "only the page's files are the build")
        (self.web / "lines.mjs").write_text("export const ready = false;\n")
        changed = web_build.load(self.web)
        self.assertNotEqual(changed.stamp, first.stamp, "one changed byte is another build")
        # What a server read as it started is what it serves until it stops: a file changed under it is not served.
        self.assertEqual(first.asset("/b/%s/lines.mjs" % first.stamp), b"export const ready = true;\n")
        (self.web / "extra.mjs").write_text("export {};\n")
        self.assertNotEqual(web_build.load(self.web).stamp, changed.stamp, "a file added is another build")
        self.assertIsNone(changed.asset("/b/%s/extra.mjs" % changed.stamp))

    def test_every_module_is_served_under_its_build_and_another_build_is_refused(self):
        build = web_build.load(self.web)
        mine = "/b/%s/" % build.stamp
        self.assertEqual(build.asset(mine + "app.mjs"), (self.web / "app.mjs").read_bytes())
        self.assertEqual(build.asset(mine + "app.mjs", "place=2"), (self.web / "app.mjs").read_bytes(), "a move in place's run, under its build")
        self.assertEqual(build.asset(mine + "aim.css"), b"body{}\n")
        for refused, query in (("/b/0123456789abcdef0123/app.mjs", ""), ("/b/0123456789abcdef0123/app.mjs", "place=2"),
                               (mine + "index.html", ""), (mine, ""), ("/b/", ""), (mine + "missing.mjs", ""),
                               (mine + "notes.txt", ""), ("/app.mjs", "place=2"), ("/lines.mjs", "v=1")):
            with self.subTest(path=refused, query=query):
                self.assertIsNone(build.asset(refused, query))
        # Outside a build: a file as it stands, for a document that is not a page (a check's own, a console).
        self.assertEqual(build.asset("/lines.mjs"), b"export const ready = true;\n")
        self.assertEqual(build.asset("/aim.css", "v=1"), b"body{}\n", "a query on what is not a module asks for no run")
        self.assertEqual(build.asset("/"), build.index)
        self.assertEqual(build.asset("/index.html"), build.index)

    def test_modulepreloads_cover_static_imports_and_reexports_once(self):
        (self.web / "app.mjs").write_text(
            "import { ready,\n marker as m } from './lines.mjs';\n"
            "import '/side.mjs';\n"
            "const example = `\nimport './lazy.mjs';\n`;\n"
            "void import('./lazy.mjs');\n"
        )
        (self.web / "lines.mjs").write_text(
            "export { marker } from './lib/reexport.mjs';\n"
            "export const ready = true;\n"
        )
        (self.web / "lib").mkdir()
        (self.web / "lib" / "reexport.mjs").write_text(
            "export * from '../cycle.mjs';\n"
        )
        (self.web / "cycle.mjs").write_text("import './lines.mjs'; export const marker = 1;\n")
        (self.web / "side.mjs").write_text("import './lines.mjs';\n")
        (self.web / "lazy.mjs").write_text("export {};\n")
        (self.web / "index.html").write_text(INDEX.replace('<script type="module" src="/app.mjs">',
            '<script type="module" src="/look.mjs"></script>\n<script type="module" src="/app.mjs">'))
        (self.web / "look.mjs").write_text("import './appearance.mjs';\n")
        (self.web / "appearance.mjs").write_text("export {};\n")
        build = web_build.load(self.web)
        index = build.index.decode()
        hints = re.findall(r'<link rel="modulepreload" href="([^"]+)">', index)
        self.assertCountEqual(hints, [
            "/b/%s/%s" % (build.stamp, file) for file in
            ("lines.mjs", "side.mjs", "lib/reexport.mjs", "cycle.mjs", "appearance.mjs")
        ])
        self.assertLess(index.index('type="importmap"'), index.index('rel="modulepreload"'))
        self.assertLess(index.index('rel="modulepreload"'), index.index('type="module"'))
        self.assertIn('src="/b/%s/look.mjs"' % build.stamp, index)
        self.assertNotIn('src="/look.mjs"', index)

    def test_stamped_startup_bundle_uses_the_same_graph_and_falls_back_after_source_changes(self):
        raw = web_build.load(self.web)
        app = "import { ready } from './startup-app.mjs';"
        chunk = "export const ready = true;\n" + "// bundled source\n" * 20
        source = hashlib.sha256()
        for name in ("app.mjs", "lines.mjs"):
            data = raw.files[name]
            source.update(name.encode() + b"\0" + str(len(data)).encode() + b"\0" + data)
        archive = self.web / web_build.STARTUP_ARCHIVE
        archive.write_bytes(gzip.compress(json.dumps({
            "version": 1, "source": source.hexdigest(),
            "files": {"app.mjs": app, "lines.mjs": "export { ready } from './startup-app.mjs';",
                      "startup-app.mjs": chunk},
        }).encode()))
        bundled = web_build.load(self.web)
        stamped = "/b/%s/" % bundled.stamp
        self.assertNotEqual(bundled.stamp, raw.stamp)
        self.assertEqual(bundled.asset(stamped + "app.mjs", "place=2"), app.encode())
        self.assertEqual(bundled.asset("/app.mjs"), raw.files["app.mjs"])
        self.assertIsNone(bundled.asset("/startup-app.mjs"))
        self.assertIsNone(bundled.asset("/" + web_build.STARTUP_ARCHIVE))
        self.assertEqual(gzip.decompress(bundled.gzip_asset(stamped + "startup-app.mjs")), chunk.encode())
        self.assertIn(('rel="modulepreload" href="%sstartup-app.mjs"' % stamped).encode(), bundled.index)
        self.assertNotIn(('rel="modulepreload" href="%slines.mjs"' % stamped).encode(), bundled.index)

        (self.web / "lines.mjs").write_text("export const ready = false;\n")
        changed = web_build.load(self.web)
        self.assertFalse(changed.startup_modules)
        self.assertIsNone(changed.asset(stamped + "app.mjs"))
        self.assertEqual(changed.asset("/b/%s/app.mjs" % changed.stamp), raw.files["app.mjs"])

    def test_the_page_names_its_entry_under_its_build_after_its_boot_and_an_import_map_whose_hashes_the_policy_allows(self):
        build = web_build.load(self.web)
        index = build.index.decode()
        self.assertNotIn('src="/app.mjs"', index, "the entry is no longer outside a build")
        self.assertIn('<script type="module" src="/b/%s/app.mjs"></script>' % build.stamp, index)
        found = re.search(r'<script type="importmap">(.*?)</script>', index)
        self.assertIsNotNone(found)
        self.assertLess(index.index("importmap"), index.index('type="module"'), "the import map comes before any module")
        self.assertEqual(json.loads(found.group(1)), {"imports": {"/": "/b/%s/" % build.stamp, "/b/": "/b/"}})
        # The boot is written inline, word for word, where index.html names it, before the stylesheets (an inline script
        # after one would hold the parsing until it came), the import map and the entry: it needs no request of its own.
        self.assertIn("<script>%s</script>\n<link" % BOOT, index)
        self.assertNotIn('src="/boot.js"', index)
        self.assertLess(index.index("<script>" + BOOT), index.index("importmap"))
        self.assertEqual(build.script_hashes, (hash_of(BOOT), hash_of(found.group(1))))
        # A page with no entry script (a fixture's) has no inline scripts and needs no hash.
        (self.web / "index.html").write_text('<meta content="__AIM_SESSION_TOKEN__">')
        bare = web_build.load(self.web)
        self.assertEqual((bare.index, bare.script_hashes), (b'<meta content="__AIM_SESSION_TOKEN__">', ()))
        (self.web / "index.html").write_text(INDEX + INDEX)
        with self.assertRaises(ValueError):
            web_build.load(self.web)

    def test_a_page_with_an_entry_needs_its_boot_written_whole(self):
        (self.web / "boot.js").unlink()
        with self.assertRaisesRegex(ValueError, "boot.js"):
            web_build.load(self.web)
        (self.web / "boot.js").write_text("\n")
        with self.assertRaisesRegex(ValueError, "boot.js"):
            web_build.load(self.web)
        (self.web / "boot.js").write_text("document.write('</SCRIPT>');\n")
        with self.assertRaisesRegex(ValueError, "</script"):
            web_build.load(self.web)
        (self.web / "boot.js").write_text(BOOT)
        # Named once, before any stylesheet and the entry, or the page is refused.
        for index in (INDEX.replace('<script src="/boot.js"></script>\n', ''),
                      INDEX.replace('<link rel="stylesheet" href="/aim.css">\n', '<link rel="stylesheet" href="/aim.css">\n<script src="/boot.js"></script>\n'),
                      INDEX.replace('<link rel="stylesheet" href="/aim.css">\n', '<script src="/boot.js"></script>\n'),
                      '<script type="module" src="/app.mjs"></script>\n<script src="/boot.js"></script>\n'):
            with self.subTest(index=index):
                (self.web / "index.html").write_text(index)
                with self.assertRaisesRegex(ValueError, "once, before any stylesheet"):
                    web_build.load(self.web)
        (self.web / "index.html").write_text('<script src="/boot.js"></script>\n<script type="module" src="/app.mjs"></script>\n')
        self.assertIn(b"<script>" + BOOT.encode() + b"</script>", web_build.load(self.web).index, "a page with no stylesheet")

    def test_the_real_page_is_served_under_its_build(self):
        # web/index.html names its entry exactly as the build rewrites it, once: were it written otherwise, its
        # modules would be served outside the build and a move in place refused on every page.
        self.assertEqual((REPO_WEB / "index.html").read_bytes().count(web_build.ENTRY), 1)
        try:
            build = web_build.load(REPO_WEB)
        except ValueError as refusal:
            self.fail("the real page is refused: %s" % refusal)
        self.assertIn(("/b/%s/app.mjs" % build.stamp).encode(), build.index)
        boot = b"<script>" + (REPO_WEB / "boot.js").read_bytes() + b"</script>"
        self.assertIn(boot, build.index, "the real boot, inline")
        self.assertLess(build.index.index(boot), build.index.index(b'<link rel="stylesheet"'), "before every stylesheet, so the page's parsing never waits on it")
        self.assertEqual(len(build.script_hashes), 2)
        # Every module's own imports are relative, so each resolves under the build its importer came from.
        for name, data in build.files.items():
            if name.endswith(".mjs"):
                with self.subTest(module=name):
                    specifiers = re.findall(rb"""(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)['"`]([^'"`\s]+\.m?js[^'"`\s]*)['"`]""", data, re.M)
                    self.assertTrue(all(s.startswith(b"./") for s in specifiers), specifiers)
                    if name == "app.mjs":
                        self.assertIn(b"./message-edit-writing.mjs", specifiers, "the scan reads the imports it checks")

    def test_repository_startup_bundle_matches_its_sources(self):
        build = web_build.load(REPO_WEB)
        self.assertIn("startup-app.mjs", build.startup_modules,
                      "Run npm ci and npm run build in tools/web-bundle after changing a module.")
        preloads = re.findall(rb'<link rel="modulepreload" href="([^"]+)">', build.index)
        self.assertIn(("/b/%s/startup-app.mjs" % build.stamp).encode(), preloads)
        self.assertLess(len(preloads), 8)


class ServedBuildTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.web = Path(self.tmp.name)
        (self.web / "index.html").write_text(INDEX)
        (self.web / "app.mjs").write_text("export const ready = true;\n")
        (self.web / "boot.js").write_text(BOOT)
        self.compressible = b"export const repetitions = '" + b"Workshop " * 80000 + b"';\n"
        (self.web / "large.mjs").write_bytes(self.compressible)
        self.server = create_server(lambda: None, "new-test", "test-owner", self.web, token="test-session")
        self.thread = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": .01}, daemon=True)
        self.thread.start()
        self.addCleanup(self.stop)

    def stop(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(2)

    def get(self, path, headers=None):
        connection = http.client.HTTPConnection(*self.server.server_address, timeout=3)
        try:
            connection.request("GET", path, headers=headers or {})
            response = connection.getresponse()
            return response.status, dict(response.getheaders()), response.read()
        finally:
            connection.close()

    def test_static_gzip_negotiates_without_changing_immutable_assets(self):
        path = "/b/%s/large.mjs" % self.server.build.stamp
        for accept in ("gzip", "br, GZip;q=0.5", "*;q=0.4"):
            with self.subTest(accept=accept):
                status, headers, raw = self.get(path, {"Accept-Encoding": accept})
                self.assertEqual(status, 200)
                self.assertEqual(headers["Content-Encoding"], "gzip")
                self.assertEqual(headers["Vary"], "Accept-Encoding")
                self.assertEqual(headers["Cache-Control"], "public, max-age=31536000, immutable")
                self.assertEqual(int(headers["Content-Length"]), len(raw))
                self.assertLess(len(raw), len(self.compressible))
                self.assertEqual(gzip.decompress(raw), self.compressible)
        for accept in ("", "br", "gzip;q=0, *;q=0.8", "gzip;q=0.1, identity;q=0.9"):
            with self.subTest(accept=accept):
                status, headers, raw = self.get(path, {"Accept-Encoding": accept})
                self.assertEqual((status, raw), (200, self.compressible))
                self.assertNotIn("Content-Encoding", headers)
                self.assertEqual(headers["Vary"], "Accept-Encoding")
        status, headers, raw = self.get("/", {"Accept-Encoding": "gzip"})
        self.assertEqual(status, 200)
        self.assertNotIn("Content-Encoding", headers)
        self.assertIn(b'content="test-session"', raw)

    def test_the_server_says_its_build_serves_under_it_and_refuses_another(self):
        stamp = self.server.build.stamp
        status, headers, raw = self.get("/api/build")
        self.assertEqual((status, json.loads(raw)), (200, {"build": stamp}), "read without a session: the files are public")
        self.assertEqual(headers["Cache-Control"], "no-store")
        status, headers, raw = self.get("/")
        self.assertEqual(status, 200)
        self.assertIn(('src="/b/%s/app.mjs"' % stamp).encode(), raw)
        self.assertIn(b'content="test-session"', raw)
        self.assertIn("script-src 'self' '%s' '%s';" % self.server.build.script_hashes, headers["Content-Security-Policy"])
        self.assertIn(("<script>%s</script>" % BOOT).encode(), raw, "the boot the policy allows is the page's")
        status, headers, raw = self.get("/b/%s/app.mjs?place=2" % stamp)
        self.assertEqual((status, raw), (200, b"export const ready = true;\n"))
        self.assertIn("javascript", headers["Content-Type"])
        for path in ("/b/0123456789abcdef0123/app.mjs", "/b/0123456789abcdef0123/app.mjs?place=2", "/app.mjs?place=2"):
            with self.subTest(path=path):
                status, _, raw = self.get(path)
                self.assertEqual(status, 404)
                self.assertNotIn(b"ready", raw)
        self.assertEqual(self.get("/app.mjs")[0], 200, "outside a build, a file as it stands")


if __name__ == "__main__":
    unittest.main()
