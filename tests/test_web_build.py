from __future__ import annotations

"""One build per document (item 523, docs/rails.md): the server serves the page's files as one build, read once,
named by a stamp; every module is served under that build, and an address under another build is refused."""

import base64
from concurrent.futures import ThreadPoolExecutor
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
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from aim_next import web_build  # noqa: E402
from served_modules import page_imports, served_path  # noqa: E402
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

    def test_content_names_follow_module_bytes_across_builds(self):
        directory = self.web / "nested"
        directory.mkdir()
        data = b"export const stable = 1;"
        (directory / "entry.min.js").write_bytes(data)
        path = "/c/nested/entry.min.%s.js" % hashlib.sha256(data).hexdigest()[:12]
        (self.web / "c").mkdir()
        (self.web / "c/app.mjs").write_text("export const decoy = true;")
        first = web_build.load(self.web)
        old = "/c/lines.%s.mjs" % hashlib.sha256(first.files["lines.mjs"]).hexdigest()[:12]
        (self.web / "lines.mjs").write_text("export const ready = false;")
        second = web_build.load(self.web)
        self.assertNotEqual(first.stamp, second.stamp)
        for build in (first, second):
            self.assertEqual(build.asset(path), data)
            self.assertIsNone(build.asset("/c/app.mjs"), "a plain file must not shadow the content namespace")
            imports = page_imports(build.index, build.stamp)
            self.assertEqual(imports["/nested/entry.min.js"], path)
            self.assertEqual(imports["/c/nested/entry.min.js"], path)
            self.assertEqual(imports["/c/app.mjs"], imports["/app.mjs"], "a decoy must not shadow relative imports")
            self.assertEqual(build.asset(imports["/app.mjs"]), build.files["app.mjs"])
            for name, body in build.files.items():
                stem, ext = name.rsplit(".", 1)
                url = f"/c/{stem}.{hashlib.sha256(body).hexdigest()[:12]}.{ext}"
                self.assertEqual(build.asset(url), body if ext in ("js", "mjs") else None, name)
        self.assertEqual(served_path(first, "app.mjs"), served_path(second, "app.mjs"))
        self.assertEqual(served_path(first, "lines.mjs"), old)
        self.assertNotEqual(served_path(second, "lines.mjs"), old)
        self.assertEqual(first.asset(old), first.files["lines.mjs"])
        self.assertIsNone(second.asset(old))
        self.assertIsNone(second.gzip_asset(old))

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
            served_path(build, file) for file in
            ("lines.mjs", "side.mjs", "lib/reexport.mjs", "cycle.mjs", "appearance.mjs")
        ])
        self.assertLess(index.index('type="importmap"'), index.index('rel="modulepreload"'))
        self.assertLess(index.index('rel="modulepreload"'), index.index('type="module"'))
        self.assertIn('src="%s"' % served_path(build, "look.mjs"), index)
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
        for name, data in bundled.startup_modules.items():
            url = "/c/%s.%s.mjs" % (name[:-4], hashlib.sha256(data).hexdigest()[:12])
            self.assertEqual(bundled.asset(url), data)
            self.assertIs(bundled.gzip_asset(url), bundled.gzip_asset(stamped + name))
        source_url = "/c/app.%s.mjs" % hashlib.sha256(raw.files["app.mjs"]).hexdigest()[:12]
        self.assertIsNone(bundled.asset(source_url))
        self.assertEqual(gzip.decompress(bundled.gzip_asset(stamped + "startup-app.mjs")), chunk.encode())
        self.assertIn(('rel="modulepreload" href="%s"' % served_path(bundled, "startup-app.mjs")).encode(), bundled.index)
        self.assertNotIn(('rel="modulepreload" href="%s"' % served_path(bundled, "lines.mjs")).encode(), bundled.index)

        (self.web / "lines.mjs").write_text("export const ready = false;\n")
        changed = web_build.load(self.web)
        self.assertFalse(changed.startup_modules)
        self.assertEqual(changed.asset(source_url), raw.files["app.mjs"])
        self.assertIsNone(changed.asset(stamped + "app.mjs"))
        self.assertEqual(changed.asset("/b/%s/app.mjs" % changed.stamp), raw.files["app.mjs"])

    def test_startup_limit_counts_expanded_bytes_and_preserves_source_fallback(self):
        raw = web_build.load(self.web)
        digest = hashlib.sha256()
        modules = {name: data for name, data in raw.files.items() if name.endswith(".mjs")}
        web_build._hash_files(digest, modules)
        files = {name: data.decode() for name, data in modules.items()}
        files["startup-app.mjs"] = "export const bundled = true;"
        packed = json.dumps({"version": 1, "source": digest.hexdigest(), "files": files}).encode()
        # Trailing JSON whitespace makes both payloads valid and highly compressible.
        limit = 16 * 1024 * 1024
        archive = self.web / web_build.STARTUP_ARCHIVE
        for size in (limit, limit + 1):
            with self.subTest(size=size):
                archive.write_bytes(gzip.compress(packed.ljust(size), compresslevel=1))
                build = web_build.load(self.web)
                path = "/b/%s/" % build.stamp
                if size == limit:
                    self.assertEqual(build.asset(path + "startup-app.mjs"), files["startup-app.mjs"].encode())
                else:
                    self.assertFalse(build.startup_modules)
                    self.assertEqual(build.stamp, raw.stamp)
                    self.assertEqual(build.asset(path + "app.mjs"), raw.files["app.mjs"])

    def test_startup_decompression_reads_at_most_one_byte_past_the_limit(self):
        (self.web / web_build.STARTUP_ARCHIVE).touch()
        with mock.patch.object(web_build.gzip, "open") as opened:
            stream = opened.return_value.__enter__.return_value
            stream.read.return_value = b"invalid"
            self.assertFalse(web_build.load(self.web).startup_modules)
            stream.read.assert_called_once_with(web_build.STARTUP_ARCHIVE_LIMIT + 1)

    def test_the_page_names_its_entry_under_its_build_after_its_boot_and_an_import_map_whose_hashes_the_policy_allows(self):
        build = web_build.load(self.web)
        index = build.index.decode()
        self.assertNotIn('src="/app.mjs"', index, "the entry is no longer outside a build")
        self.assertIn('<script type="module" src="%s"></script>' % served_path(build, "app.mjs"), index)
        found = re.search(r'<script type="importmap">(.*?)</script>', index)
        self.assertIsNotNone(found)
        self.assertLess(index.index("importmap"), index.index('type="module"'), "the import map comes before any module")
        imports = page_imports(build.index, build.stamp)
        for path, name in build.content_modules.items():
            self.assertEqual(imports["/" + name], path)
            self.assertEqual(imports["/c/" + name], path)
        self.assertEqual(imports["/"], "/b/%s/" % build.stamp)
        self.assertEqual(imports["/c/"], "/c/")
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
        self.assertIn(served_path(build, "app.mjs").encode(), build.index)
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
                      "The server rejected the repository bundle. Check the expanded size and source digest.")
        self.assertTrue(build.asset(served_path(build, "startup-app.mjs")))
        preloads = re.findall(rb'<link rel="modulepreload" href="([^"]+)">', build.index)
        self.assertIn(served_path(build, "startup-app.mjs").encode(), preloads)
        self.assertLess(len(preloads), 8)

    def test_lazy_index_and_gzip_skip_work_at_load_and_cache_each_result(self):
        (self.web / "large.mjs").write_text("export const text = '" + "Workshop " * 400 + "';\n")
        (self.web / "tiny.mjs").write_text("export {};\n")
        with mock.patch.object(web_build, "modulepreloads", wraps=web_build.modulepreloads) as preloads, \
                mock.patch.object(web_build.gzip, "compress", wraps=web_build.gzip.compress) as compress:
            build = web_build.load(self.web)
            self.assertEqual(preloads.call_count, 0)
            self.assertEqual(compress.call_count, 0)
            self.assertEqual(len(build.script_hashes), 2)
            first_index = build.index
            self.assertIsNotNone(first_index)
            self.assertEqual(build.index, first_index)
            self.assertEqual(preloads.call_count, 1)
            mine = "/b/%s/" % build.stamp
            packed = build.gzip_asset(mine + "large.mjs")
            self.assertIsNotNone(packed)
            self.assertEqual(gzip.decompress(packed), build.files["large.mjs"])
            self.assertEqual(build.gzip_asset(mine + "large.mjs"), packed)
            self.assertEqual(build.gzip_asset("/large.mjs"), packed)
            self.assertEqual(compress.call_count, 1)
            self.assertIsNone(build.gzip_asset(mine + "tiny.mjs"))
            self.assertIsNone(build.gzip_asset(mine + "tiny.mjs"))
            self.assertEqual(compress.call_count, 2, "incompressible assets cache None instead of recompressing")
            self.assertIsNone(build.gzip_asset("/"))
            self.assertIsNone(build.gzip_asset(mine + "missing.mjs"))
            self.assertEqual(compress.call_count, 2)

    def test_lazy_index_recovers_after_builder_exception(self):
        calls = {"n": 0}
        real_preloads = web_build.modulepreloads

        def flaky(*args, **kwargs):
            calls["n"] += 1
            if calls["n"] == 1:
                raise RuntimeError("transient")
            return real_preloads(*args, **kwargs)

        with mock.patch.object(web_build, "modulepreloads", side_effect=flaky):
            build = web_build.load(self.web)
            with self.assertRaisesRegex(RuntimeError, "transient"):
                _ = build.index
            rendered = build.index
            self.assertIsNotNone(rendered)
            self.assertEqual(build.index, rendered)
            self.assertEqual(calls["n"], 2)

    def test_disk_changes_after_load_do_not_affect_lazy_index_or_gzip(self):
        (self.web / "large.mjs").write_text("export const original = '" + "Immutable " * 400 + "';\n")
        build = web_build.load(self.web)
        original_lines = build.files["lines.mjs"]
        original_large = build.files["large.mjs"]
        # Overwrite on disk before lazy .index or .gzip_asset() is ever read.
        (self.web / "app.mjs").write_text("import './mutated.mjs';\n")
        (self.web / "mutated.mjs").write_text("export const bad = true;\n")
        (self.web / "boot.js").write_text("console.log('mutated');\n")
        (self.web / "large.mjs").write_text("export const mutated = '" + "Changed " * 400 + "';\n")
        (self.web / "index.html").write_text(INDEX.replace("aim.css", "mutated.css"))
        rendered = build.index.decode()
        self.assertIn("lines.mjs", rendered)
        self.assertNotIn("mutated.mjs", rendered)
        self.assertIn(BOOT, rendered)
        self.assertNotIn("mutated", rendered)
        self.assertEqual(build.asset("/b/%s/lines.mjs" % build.stamp), original_lines)
        packed = build.gzip_asset("/b/%s/large.mjs" % build.stamp)
        self.assertIsNotNone(packed)
        self.assertEqual(gzip.decompress(packed), original_large)

    def test_concurrent_lazy_index_and_gzip_reads_agree(self):
        (self.web / "large.mjs").write_text("export const shared = '" + "Concurrent " * 400 + "';\n")
        with mock.patch.object(web_build, "modulepreloads", wraps=web_build.modulepreloads) as preloads, \
                mock.patch.object(web_build.gzip, "compress", wraps=web_build.gzip.compress) as compress:
            build = web_build.load(self.web)
            mine = "/b/%s/large.mjs" % build.stamp
            workers = 8
            barrier = threading.Barrier(workers)
            results = []
            lock = threading.Lock()

            def read():
                barrier.wait()
                pair = (build.index, build.gzip_asset(mine))
                with lock:
                    results.append(pair)

            threads = [threading.Thread(target=read) for _ in range(workers)]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join()
            self.assertEqual(len(results), workers)
            self.assertIsNotNone(results[0][0])
            self.assertIsNotNone(results[0][1])
            self.assertEqual(len(set(results)), 1)
            self.assertEqual(preloads.call_count, 1)
            self.assertEqual(compress.call_count, 1)

    def test_real_repo_load_skips_modulepreloads_until_index_is_read(self):
        with mock.patch.object(web_build, "modulepreloads", wraps=web_build.modulepreloads) as preloads, \
                mock.patch.object(web_build.gzip, "compress", wraps=web_build.gzip.compress) as compress:
            build = web_build.load(REPO_WEB)
            self.assertEqual(preloads.call_count, 0)
            self.assertEqual(compress.call_count, 0)
            self.assertIn("startup-app.mjs", build.startup_modules)
            first = build.index
            self.assertIsNotNone(first)
            self.assertEqual(build.index, first)
            self.assertEqual(preloads.call_count, 1)
            self.assertIn(served_path(build, "startup-app.mjs").encode(), first)
            mine = "/b/%s/" % build.stamp
            startup_gz = build.gzip_asset(mine + "startup-app.mjs")
            self.assertIsNotNone(startup_gz)
            self.assertEqual(gzip.decompress(startup_gz), build.startup_modules["startup-app.mjs"])
            self.assertEqual(build.gzip_asset(mine + "startup-app.mjs"), startup_gz)
            self.assertEqual(compress.call_count, 1)
            raw_gz = build.gzip_asset("/app.mjs")
            self.assertIsNotNone(raw_gz)
            self.assertEqual(gzip.decompress(raw_gz), build.files["app.mjs"])
            self.assertEqual(build.gzip_asset("/app.mjs"), raw_gz)
            self.assertEqual(compress.call_count, 2)


class _ServedBuildCase(unittest.TestCase):
    def start(self, **serve_options):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.web = Path(self.tmp.name)
        (self.web / "index.html").write_text(INDEX)
        (self.web / "app.mjs").write_text("export const ready = true;\n")
        (self.web / "boot.js").write_text(BOOT)
        self.compressible = b"export const repetitions = '" + b"Workshop " * 80000 + b"';\n"
        (self.web / "large.mjs").write_bytes(self.compressible)
        self.server = create_server(lambda: None, "new-test", "test-owner", self.web, token="test-session")
        self.thread = threading.Thread(target=self.server.serve_forever,
                                       kwargs={"poll_interval": .01, **serve_options}, daemon=True)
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


class IndexWarmupTests(_ServedBuildCase):
    def test_default_server_leaves_the_index_cold_until_a_page_request(self):
        with mock.patch("aim_next.server.AIMHTTPServer.start_index_warmup") as warm:
            self.start()
            self.assertTrue(self.server.owns_index)
            # A successful API read proves the server passed its startup hook.
            self.assertEqual(self.get("/api/build")[0], 200)
            warm.assert_not_called()
            self.assertFalse(self.server.build._index_cache)
            self.assertIn(b"app.mjs", self.get("/")[2])
            self.assertTrue(self.server.build._index_cache)

    def test_server_without_an_index_skips_the_warmup_thread(self):
        with tempfile.TemporaryDirectory() as root:
            with create_server(lambda: None, "new-test", "test-owner", Path(root)) as server:
                with mock.patch("aim_next.server.ThreadingHTTPServer.serve_forever"), \
                        mock.patch("aim_next.server.threading.Thread") as thread:
                    server.serve_forever(warm_index=True)
                    thread.assert_not_called()

    def test_racing_request_shares_the_build_while_probes_remain_responsive(self):
        building, requested, release = threading.Event(), threading.Event(), threading.Event()
        preloads, asset = web_build.modulepreloads, web_build.Build.asset

        def hold(*args):
            building.set()
            if not release.wait(10):
                raise TimeoutError("test did not release the index build")
            return preloads(*args)

        def observe(build, path, query):
            requested.set()
            return asset(build, path, query)

        with mock.patch.object(web_build, "modulepreloads", side_effect=hold) as build, \
                mock.patch.object(web_build.Build, "asset", observe), ThreadPoolExecutor(1) as pool:
            self.start(warm_index=True)
            try:
                self.assertTrue(building.wait(3), "the server starts building before the first request")
                self.assertEqual(self.get("/api/build")[0], 200)
                status, _, probe = self.get("/", {"X-AIM-Session-Check": "passive"})
                self.assertEqual(status, 200)
                self.assertIn(b'content="test-session"', probe)
                self.assertFalse(requested.is_set())
                page = pool.submit(self.get, "/", {"Accept-Encoding": "gzip"})
                self.assertTrue(requested.wait(3), "the handler reached the shared index during warmup")
                self.assertFalse(page.done())
                self.assertFalse(self.server.build._index_cache)
            finally:
                release.set()
            status, headers, packed = page.result(timeout=3)
            self.assertEqual((status, headers["Content-Encoding"]), (200, "gzip"))
            self.assertIn(b"app.mjs", gzip.decompress(packed))
            self.assertEqual(self.get("/")[2], gzip.decompress(packed))
            self.assertTrue(self.server.build._index_cache)
            build.assert_called_once()

    def test_first_document_uses_the_finished_background_build(self):
        started = threading.Event()
        worker = []
        preloads = web_build.modulepreloads

        def observe(*args):
            worker.append(threading.current_thread())
            started.set()
            return preloads(*args)

        with mock.patch.object(web_build, "modulepreloads", side_effect=observe) as build:
            self.start(warm_index=True)
            self.assertTrue(started.wait(3))
            worker[0].join(3)
            self.assertFalse(worker[0].is_alive())
            self.assertTrue(self.server.build._index_cache)
            self.assertIn(b"app.mjs", self.get("/index.html")[2])
            build.assert_called_once()

    def test_failed_warmup_leaves_the_request_path_free_to_retry(self):
        failed = threading.Event()
        with mock.patch.object(web_build, "modulepreloads", side_effect=[ValueError("transient"), ""]) as build, \
                mock.patch("aim_next.server._stderr", side_effect=lambda event: failed.set()):
            self.start(warm_index=True)
            self.assertTrue(failed.wait(3))
            self.assertEqual(self.get("/api/build")[0], 200)
            self.assertIn(b"app.mjs", self.get("/")[2])
            self.assertEqual(build.call_count, 2)


class ServedBuildTests(_ServedBuildCase):
    setUp = _ServedBuildCase.start

    def test_open_page_renews_its_session_without_building_the_cold_html(self):
        with mock.patch.object(web_build.Build, "asset") as asset:
            for mode in ("active", "passive"):
                status, headers, body = self.get("/", {"X-AIM-Session-Check": mode, "Accept-Encoding": "gzip"})
                self.assertEqual(status, 200)
                self.assertEqual(headers["Cache-Control"], "no-store")
                self.assertNotIn("Content-Encoding", headers)
                self.assertIn(b'<meta name="aim-next-session" content="test-session">', body)
                self.assertNotIn(b"app.mjs", body)
            asset.assert_not_called()
        self.assertIn(b"app.mjs", self.get("/")[2])
        self.assertTrue(self.server.build._index_cache)

    def test_content_url_serves_the_same_plain_and_gzip_responses_as_the_stamped_module(self):
        digest = hashlib.sha256(self.compressible).hexdigest()[:12]
        url = f"/c/large.{digest}.mjs"
        stamped = "/b/%s/large.mjs" % self.server.build.stamp
        for accept in ("identity", "gzip", "gzip;q=0"):
            with self.subTest(accept=accept):
                headers = {"Accept-Encoding": accept}
                status, fields, body = self.get(url, headers)
                self.assertEqual(status, 200)
                self.assertEqual(fields["Cache-Control"], "public, max-age=31536000, immutable")
                self.assertEqual(fields["Vary"], "Accept-Encoding")
                self.assertIn("javascript", fields["Content-Type"])
                self.assertEqual(fields.get("Content-Encoding"), "gzip" if accept == "gzip" else None)
                self.assertEqual(gzip.decompress(body) if accept == "gzip" else body, self.compressible)
                self.assertEqual(body, self.get(stamped, headers)[2])
        for path in ("/c/large.mjs", "/c/large.000000000000.mjs", f"/c/app.{digest}.mjs", "/c/index.html"):
            with self.subTest(path=path):
                status, fields, _ = self.get(path, {"Accept-Encoding": "gzip"})
                self.assertEqual(status, 404)
                self.assertEqual(fields["Cache-Control"], "no-store")

    def test_static_gzip_negotiates_without_changing_immutable_assets(self):
        path = served_path(self.server.build, "large.mjs")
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

    def test_index_gzip_matches_the_rendered_document_and_its_script_policy(self):
        status, plain, html = self.get("/")
        self.assertEqual(status, 200)
        self.assertNotIn("Content-Encoding", plain)
        self.assertIn(b'content="test-session"', html)
        self.assertNotIn(b"__AIM_SESSION_TOKEN__", html)
        self.assertIn("script-src 'self' '%s' '%s';" % self.server.build.script_hashes, plain["Content-Security-Policy"])
        for path in ("/", "/index.html?topic=example"):
            for accept, encoded in (("gzip", True), ("br, GZip;q=0.5", True), ("identity", False),
                                    ("gzip;q=0, *;q=1", False), ("gzip;q=.1, identity;q=.9", False)):
                with self.subTest(path=path, accept=accept):
                    status, headers, raw = self.get(path, {"Accept-Encoding": accept})
                    self.assertEqual(status, 200)
                    self.assertEqual(headers.get("Content-Encoding"), "gzip" if encoded else None)
                    self.assertEqual(headers["Vary"], "Accept-Encoding")
                    self.assertEqual(headers["Cache-Control"], "no-store")
                    self.assertEqual(headers["Connection"], "close")
                    self.assertEqual(headers["Content-Security-Policy"], plain["Content-Security-Policy"])
                    self.assertEqual(int(headers["Content-Length"]), len(raw))
                    self.assertEqual(gzip.decompress(raw) if encoded else raw, html)

    def test_the_server_says_its_build_serves_under_it_and_refuses_another(self):
        stamp = self.server.build.stamp
        status, headers, raw = self.get("/api/build")
        self.assertEqual((status, json.loads(raw)), (200, {"build": stamp}), "read without a session: the files are public")
        self.assertEqual(headers["Cache-Control"], "no-store")
        status, headers, raw = self.get("/")
        self.assertEqual(status, 200)
        entry = page_imports(raw, stamp)["/app.mjs"]
        self.assertIn(('src="%s"' % entry).encode(), raw)
        self.assertIn(b'content="test-session"', raw)
        self.assertIn("script-src 'self' '%s' '%s';" % self.server.build.script_hashes, headers["Content-Security-Policy"])
        self.assertIn(("<script>%s</script>" % BOOT).encode(), raw, "the boot the policy allows is the page's")
        status, headers, raw = self.get(entry + "?place=2")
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
