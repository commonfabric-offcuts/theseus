from __future__ import annotations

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

from aim_next import initialize, journal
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

    def test_parallel_reads_are_opt_in_and_share_the_verified_partition(self):
        with server_for_profile(self.profile_path, 0, self.web) as default:
            self.assertEqual(default.read_admission.capability()["foreground"]["slots"], 1)
        if journal.preferred() == "delete":
            with self.assertRaisesRegex(ValueError, "WAL"):
                server_for_profile(self.profile_path, 0, self.web, parallel_reads=True)
            return
        with patch("aim_next.serve.verify_tailnet_route"), server_for_profile(
                self.profile_path, 0, self.web, parallel_reads=True, people_port=free_port(),
                tailnet_origin="https://fixture.example.ts.net:5192") as local:
            self.assertIs(local.read_admission, local.people_listener.read_admission)
            self.assertIsNot(local.shared_reads, local.people_listener.shared_reads)
            self.assertEqual(local.read_admission.capability(), {
                "header": "X-AIM-Read-Class", "version": 2,
                "foreground": {"slots": 2, "max_waiters": 8, "queue_timeout_ms": 5000},
                "background": {"slots": 1, "max_waiters": 2, "queue_timeout_ms": 500}})

    def test_parallel_reads_need_observed_wal_before_bind(self):
        from aim_next.profile import load_profile
        # Even on a capable runtime, the flag alone must never authorize DELETE.
        profile = load_profile(self.profile_path)
        for preferred, runtime in (("wal", {}), ("wal", None), ("wal", {"journal_mode": "delete"}),
                                   ("delete", {"journal_mode": "wal"})):
            with self.subTest(preferred=preferred, runtime=runtime), patch("aim_next.serve.load_profile") as load, \
                    patch("aim_next.serve.journal.preferred", return_value=preferred), \
                    patch("aim_next.serve.create_server") as create:
                load.return_value.instance_id = profile.instance_id
                load.return_value.store.return_value.view.return_value = {
                    "instance_id": profile.instance_id, "runtime": runtime}
                with self.assertRaisesRegex(ValueError, "WAL"):
                    server_for_profile(self.profile_path, 0, self.web, parallel_reads=True)
                create.assert_not_called()

    def test_parallel_reads_explicit_flag_only(self):
        for value in (1, "false", None):
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, "boolean"):
                server_for_profile(self.profile_path, 0, self.web, parallel_reads=value)
        with patch("aim_next.serve.server_for_profile", side_effect=ValueError("WAL required")) as launch, \
                patch("sys.stderr", io.StringIO()) as error:
            self.assertEqual(main(["--profile", str(self.profile_path), "--port", "0", "--parallel-reads"]), 2)
            self.assertIn("WAL required", error.getvalue())
        launch.assert_called_once_with(str(self.profile_path), 0, tailnet_origin=None, people_port=None,
                                       agents_port=None, parallel_reads=True)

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
        self._assert_route_refusal(parallel_reads=False)

    @unittest.skipUnless(journal.preferred() == "wal", "needs SQLite with the WAL reset fix")
    def test_unverified_tailnet_route_refuses_with_parallel_reads(self):
        self._assert_route_refusal(parallel_reads=True)

    def _assert_route_refusal(self, *, parallel_reads):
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
                                       tailnet_origin="https://fixture.ts.net", parallel_reads=parallel_reads)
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
        launch.assert_called_once_with(str(self.profile_path), 5192, tailnet_origin=origin, people_port=5193, agents_port=5295,
                                       parallel_reads=False)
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
