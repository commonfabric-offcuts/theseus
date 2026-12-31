from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import json
import io
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest.mock import Mock, patch

from aim_next import initialize
from aim_next.live import LiveFeed
from aim_next.profile import write_profile, ProfileError
from aim_next.serve import main, serve_pair, server_for_profile
from aim_next.server import create_server
from test_http_tailnet import free_port


class InstanceLauncherTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name).resolve()
        self.db = self.root / "records.sqlite3"
        self.profile_path = self.root / "profile.json"
        self.web = self.root / "web"
        self.web.mkdir()
        (self.web / "index.html").write_text('<meta name="aim-next-session" content="__AIM_SESSION_TOKEN__">')
        self.binding = initialize(self.db, "launcher-test", [{"id": "test-human", "kind": "human"}],
                                  authority_path=self.root / "authority.json")["binding"]
        write_profile(self.profile_path, self.db, "launcher-test", "test-human", binding=self.binding)

        # A refused route closes the server before the caller ever gets it.
        self.feeds = []
        capture = patch("aim_next.serve.create_server", self._remember_feed)
        capture.start()
        self.addCleanup(capture.stop)

    def _remember_feed(self, *args, **kwargs):
        server = create_server(*args, **kwargs)
        if server.live_feed is not None:
            self.feeds.append(server.live_feed)
        return server

    def tearDown(self):
        # stop() deliberately detaches an in-flight read. That read can still
        # create WAL sidecars, so join it before walking the temporary tree.
        for feed in self.feeds:
            self.assertTrue(feed.stopped)
            feed.thread.join(5)
            self.assertFalse(feed.thread.is_alive(), "live read outlived the launcher fixture")
        self.tmp.cleanup()

    def test_launch_binds_profile_and_backend_request_limit(self):
        server = server_for_profile(self.profile_path, 0, self.web)
        try:
            self.assertEqual(server.server_address[0], "127.0.0.1")
            self.assertEqual(server.actor, "test-human")
            self.assertEqual(server.instance_id, "launcher-test")
            capabilities = server.store_factory().view(server.actor, "capabilities", {})
            self.assertEqual(server.store_factory().binding, self.binding)
            self.assertEqual(server.max_json_bytes, capabilities["limits"]["http_envelope_bytes"])
        finally:
            server.server_close()

    def test_clew_is_an_explicit_startup_choice(self):
        originals = []
        for flags, enabled in (([], False), (['--enable-clew'], True), ([], False)):
            with self.subTest(flags=flags), patch('aim_next.server.AIMHTTPServer.serve_forever', autospec=True) as serve, \
                    patch('aim_next.serve.signal.signal'), patch('sys.stdout', io.StringIO()):
                self.assertEqual(main(['--profile', str(self.profile_path), '--port', '0', *flags]), 0)
                server = serve.call_args.args[0]
                self.assertEqual(server.clew_build is not None, enabled)
                self.assertIsNone(server.people_listener)
                self.assertIsNone(server.outside_listener)
                originals.append((server.build.stamp, server.build.index, server.csp))
        self.assertEqual(originals[0], originals[1])
        self.assertEqual(originals[0], originals[2])

    def test_explicit_clew_requires_the_checkout_page_before_binding(self):
        with patch('aim_next.server.AIMHTTPServer') as listen, self.assertRaisesRegex(ValueError, 'Clew'):
            server_for_profile(self.profile_path, 0, self.web, enable_clew=True)
        listen.assert_not_called()

    def test_wrong_instance_profile_refuses_before_bind(self):
        profile = json.loads(self.profile_path.read_text())
        profile["instance_id"] = "old-instance"
        self.profile_path.write_text(json.dumps(profile))
        with self.assertRaises(ProfileError):
            server_for_profile(self.profile_path, 0, self.web)

    def test_tailnet_origin_passes_through_launcher_without_widening_bind(self):
        origin = 'https://fixture.example.ts.net:5192'
        people_port = free_port()
        with patch('aim_next.serve.verify_tailnet_route') as verify:
            server = server_for_profile(self.profile_path, 0, self.web, tailnet_origin=origin, people_port=people_port)
        try:
            self.assertEqual(server.server_address[0], '127.0.0.1')
            self.assertEqual(server.origins_by_authority, {server.authority: server.origin})
            self.assertEqual(server.people_listener.origins_by_authority, {'fixture.example.ts.net:5192': origin})
            verify.assert_called_once_with(origin, server.server_port, people_port)
        finally:
            server.server_close()

    def test_unverified_tailnet_route_refuses_without_opening_people(self):
        entered, release, timed_out = threading.Event(), threading.Event(), threading.Event()
        original_read_seq = LiveFeed._read_seq

        def held_read(feed):
            if feed.db_path == self.db:
                entered.set()
                if not release.wait(10):
                    timed_out.set()
            return original_read_seq(feed)

        def refuse(*args):
            if self.feeds:  # The launcher also works without a native watch.
                self.assertTrue(entered.wait(5), "the feed never began its first read")
            raise ValueError("fixture route refused")

        try:
            with patch.object(LiveFeed, "_read_seq", held_read), \
                    patch("aim_next.serve.verify_tailnet_route", refuse), \
                    patch("aim_next.serve.create_people_listener") as open_people:
                with self.assertRaisesRegex(ValueError, "route refused"):
                    server_for_profile(self.profile_path, 0, self.web, people_port=free_port(),
                                       tailnet_origin="https://fixture.ts.net")
                open_people.assert_not_called()
                if sys.platform == "darwin":
                    self.assertEqual(len(self.feeds), 1, "the native launcher must exercise the feed")
                for feed in self.feeds:
                    self.assertTrue(feed.detached)
                    self.assertTrue(feed.thread.is_alive())
        finally:
            release.set()
        self.assertFalse(timed_out.is_set(), "route refusal waited for the live read")

    def test_tailnet_origin_without_people_port_is_refused_before_startup(self):
        origin = 'https://fixture.example.ts.net:5192'
        with patch('aim_next.serve.load_profile') as load:
            with self.assertRaisesRegex(ValueError, 'tailnet origin requires a separate people port'):
                server_for_profile(self.profile_path, 0, self.web, tailnet_origin=origin)
        load.assert_not_called()

    def test_standalone_cli_warms_the_index_after_ready(self):
        server = server_for_profile(self.profile_path, 0, self.web)
        output = io.StringIO()
        announcements = []

        def warm():
            announcements.append(json.loads(output.getvalue())["status"])

        with patch("aim_next.serve.server_for_profile", return_value=server), \
                patch("aim_next.serve.signal.signal"), patch("sys.stdout", output), \
                patch.object(server, "start_index_warmup", side_effect=warm), \
                patch("aim_next.server.ThreadingHTTPServer.serve_forever", side_effect=KeyboardInterrupt):
            self.assertEqual(main(["--profile", str(self.profile_path), "--port", "0"]), 0)
        self.assertEqual(announcements, ["ready"])

    def test_listener_checks_and_ready_announcement_precede_index_warmup(self):
        with patch('aim_next.serve.verify_tailnet_route'):
            server = server_for_profile(self.profile_path, 0, self.web, people_port=free_port(),
                                        tailnet_origin='https://fixture.ts.net')
        events = []
        ready = threading.Event()
        started = threading.Event()

        def announce():
            events.append('ready')
            ready.set()

        def warm(build):
            events.append(('warm', build))
            started.set()

        with server, patch('aim_next.server._warm_index', side_effect=warm), ThreadPoolExecutor(1) as pool:
            serving = pool.submit(serve_pair, server, announce)
            try:
                self.assertTrue(ready.wait(5))
                self.assertTrue(started.wait(5))
            finally:
                server.shutdown()
            with self.assertRaisesRegex(ValueError, 'A listener stopped serving'):
                serving.result(timeout=5)
        self.assertEqual(events, ['ready', ('warm', server.build)])

    def test_failed_live_fence_check_prevents_ready(self):
        with patch('aim_next.serve.verify_tailnet_route'):
            server = server_for_profile(self.profile_path, 0, self.web, people_port=free_port(),
                                        tailnet_origin='https://fixture.ts.net')
        try:
            announce = Mock(side_effect=ValueError('incorrect ready'))
            with patch('aim_next.serve.check_listener_fences', side_effect=ValueError('fixture fence refused')):
                with self.assertRaisesRegex(ValueError, 'fence refused'):
                    serve_pair(server, announce)
            announce.assert_not_called()
        finally:
            server.server_close()

    def test_cli_forwards_tailnet_origin_and_reports_both_addresses(self):
        origin = 'https://fixture.example.ts.net:5192'
        people = Mock(origin=origin, server_port=5193)
        outside = Mock(server_port=5295)
        server = Mock(origin='http://127.0.0.1:5192', people_listener=people, outside_listener=outside,
                      instance_id='launcher-test', actor='test-human')
        output = io.StringIO()

        def pair(_, announce):
            announce()
            raise KeyboardInterrupt

        with patch('aim_next.serve.server_for_profile', return_value=server) as launch, \
                patch('aim_next.serve.serve_pair', side_effect=pair), patch('aim_next.serve.signal.signal'), patch('sys.stdout', output):
            self.assertEqual(main(['--profile', str(self.profile_path), '--port', '5192',
                                   '--people-port', '5193', '--tailnet-origin', origin]), 0)
        launch.assert_called_once_with(str(self.profile_path), 5192, tailnet_origin=origin, people_port=5193,
                                       agents_port=5295, enable_clew=False)
        self.assertEqual(json.loads(output.getvalue()), {
            'status': 'ready', 'url': 'http://127.0.0.1:5192', 'tailnet_url': origin,
            'instance_id': 'launcher-test', 'actor': 'test-human', 'people_port': 5193, 'agents_port': 5295})
        server.server_close.assert_called_once()

    def test_stale_authority_profile_refuses_before_creating_a_listener(self):
        profile = json.loads(self.profile_path.read_text())
        profile["authority_epoch"] = "stale-epoch"
        self.profile_path.write_text(json.dumps(profile))
        with patch("aim_next.serve.create_server") as create:
            with self.assertRaises(ProfileError):
                server_for_profile(self.profile_path, 0, self.web)
            create.assert_not_called()

    def test_occupied_port_stays_owned_by_existing_listener(self):
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            listener.listen()
            port = listener.getsockname()[1]
            with self.assertRaises(OSError):
                server_for_profile(self.profile_path, port, self.web)
            with socket.create_connection(("127.0.0.1", port), timeout=1):
                accepted, _ = listener.accept()
                accepted.close()

    def test_missing_shell_and_invalid_port_do_not_launch(self):
        for port in (-1, 65536, True):
            with self.subTest(port=port), self.assertRaises(ValueError):
                server_for_profile(self.profile_path, port, self.web)
        with self.assertRaises(ValueError):
            server_for_profile(self.profile_path, 0, self.root / "missing-web")
        origin = 'https://fixture.ts.net'
        for options in ({'people_port': 5193},
                        {'people_port': 5192, 'tailnet_origin': origin}, {'people_port': 0, 'tailnet_origin': origin}):
            with self.subTest(options=options), self.assertRaises(ValueError):
                server_for_profile(self.profile_path, 5192, self.web, **options)

    def test_cli_requires_explicit_profile_and_port_and_rejects_actor_override(self):
        for args in ([], ["--profile", str(self.profile_path)],
                     ["--profile", str(self.profile_path), "--port", "0", "--as", "other-person"]):
            with self.subTest(args=args):
                result = subprocess.run(["/usr/bin/python3", "-m", "aim_next.serve"] + args,
                                        capture_output=True, text=True, timeout=3)
                self.assertEqual(result.returncode, 2)
                self.assertNotIn("ready", result.stdout)


if __name__ == "__main__":
    unittest.main()
