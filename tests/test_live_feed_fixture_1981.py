from __future__ import annotations

from pathlib import Path
from shutil import rmtree
import sys
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from aim_next.live import LiveFeed
import live_feed_fixture as fixture
import test_http_live as wire
import test_people_http_352 as people


class LiveFeedCleanupTests(unittest.TestCase):
    def test_refused_people_listener_drains_the_detached_first_read_before_removal(self):
        case = people.PeopleHTTPCase()
        entered, release, returned = threading.Event(), threading.Event(), threading.Event()
        self.addCleanup(case.doCleanups)
        self.addCleanup(release.set)
        read = LiveFeed._read_seq

        def held(feed):
            if feed.db_path != getattr(case, "path", None):
                return read(feed)
            entered.set()
            if not release.wait(10):
                raise ValueError("fixture never released the first read")
            result = read(feed)
            returned.set()
            return result

        def refuse(local, *args):
            if local.live_feed is not None:
                self.assertTrue(entered.wait(5))
            raise ValueError("People listener refused")

        with patch.object(LiveFeed, "_read_seq", held), patch.object(people, "create_people_listener", refuse):
            with self.assertRaisesRegex(ValueError, "People listener refused"):
                case.setUp(with_live=True)
        feed = case.local.live_feed
        if feed is None:
            self.assertNotEqual(sys.platform, "darwin", "the native fixture must exercise a feed")
            self.assertTrue(case.doCleanups())
        else:
            join = feed.thread.join

            def release_at_join(timeout):
                self.assertTrue(feed.stopped and feed.detached and feed.thread.is_alive())
                self.assertEqual(case.local.socket.fileno(), -1)
                self.assertTrue(case.path.exists())
                self.assertTrue(0 < timeout <= 5)
                release.set()
                join(timeout)

            def remove(path):
                self.assertTrue(returned.is_set())
                self.assertFalse(feed.thread.is_alive())
                self.assertIsNone(feed.watch)
                rmtree(path)

            with patch.object(feed.thread, "join", side_effect=release_at_join) as wait, \
                    patch.object(fixture, "rmtree", side_effect=remove) as delete:
                self.assertTrue(case.doCleanups())
            wait.assert_called_once()
            delete.assert_called_once_with(case.temp.name)
        self.assertFalse(case.path.parent.exists())

    def test_http_restart_without_live_keeps_the_previous_worker_until_cleanup(self):
        case = wire.LiveStreamTests()
        self.addCleanup(case.doCleanups)
        case.setUp()
        try:
            feed = case.server.live_feed
            case.stop()
            case.start(live=False)
            self.assertIsNone(case.server.live_feed)
        finally:
            case.tearDown()
        if feed is None:
            self.assertNotEqual(sys.platform, "darwin")
            self.assertTrue(case.doCleanups())
        else:
            with patch.object(feed.thread, "join", wraps=feed.thread.join) as wait:
                self.assertTrue(case.doCleanups())
            wait.assert_called_once()
        self.assertFalse(case.root.exists())

    def test_http_loop_start_failure_closes_the_owner_before_cleanup(self):
        case = wire.LiveStreamTests()
        self.addCleanup(case.doCleanups)
        # Only the serving loop fails. LiveFeed uses the real threading module.
        with patch.object(wire, "threading") as serving:
            serving.Thread.return_value.start.side_effect = RuntimeError("loop refused")
            with self.assertRaisesRegex(RuntimeError, "loop refused"):
                case.setUp()
        self.assertEqual(case.server.socket.fileno(), -1)
        feed = case.server.live_feed
        if feed is not None:
            self.assertTrue(feed.stopped)
        self.assertTrue(case.doCleanups())
        if feed is not None:
            self.assertFalse(feed.thread.is_alive())
        self.assertFalse(case.root.exists())

    def test_timeout_retains_tree_and_checks_other_feeds_under_one_deadline(self):
        directory = fixture.LiveFeedDirectory()
        marker = Path(directory.name) / "records.sqlite3"
        marker.touch()
        first, second = (SimpleNamespace(stopped=True, thread=Mock()) for _ in range(2))
        first.thread.is_alive.return_value = True
        second.thread.is_alive.return_value = False
        for feed in (first, first, second, None):
            directory.remember(feed)
        try:
            with patch.object(fixture, "monotonic", side_effect=[10, 12, 16]), patch.object(fixture, "rmtree") as delete:
                with self.assertRaisesRegex(AssertionError, "feed 1 still running"):
                    directory.cleanup()
                delete.assert_not_called()
            first.thread.join.assert_called_once_with(3)
            second.thread.join.assert_called_once_with(0)
            self.assertTrue(marker.exists())
        finally:
            first.thread.is_alive.return_value = False
            directory.cleanup()
        self.assertFalse(marker.parent.exists())
        directory.cleanup()

    def test_no_deletion_by_worker_or_before_owner_stop(self):
        directory = fixture.LiveFeedDirectory()
        thread = Mock()
        thread.is_alive.return_value = False
        feed = SimpleNamespace(stopped=False, thread=thread)
        directory.remember(feed)
        try:
            with self.assertRaisesRegex(AssertionError, "not stopped"):
                directory.cleanup()
            thread.join.assert_not_called()
            feed.stopped = True
            feed.thread = threading.current_thread()
            with self.assertRaisesRegex(AssertionError, "worker cannot remove"):
                directory.cleanup()
            self.assertTrue(Path(directory.name).exists())
        finally:
            feed.stopped, feed.thread = True, thread
            directory.cleanup()
