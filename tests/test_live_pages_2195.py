"""Shared live connections and the Health reading outside the HTTP process."""
import json
from pathlib import Path
import subprocess
import sys
import threading
import unittest
from unittest.mock import patch

from aim_next import health
from aim_next.profile import write_profile
import test_http_live as wire
import test_people_live_354 as people


class LivePagesTests(unittest.TestCase):
    def setUp(self):
        self.case = people.PeopleLiveCase()
        self.addCleanup(self.case.doCleanups)
        self.case.setUp()
        self.feed = self.case.local.live_feed

    @staticmethod
    def close_all(connections):
        for connection in connections:
            connection.close()

    def counts(self):
        return self.case.store.view('owner', 'health', {})['live_pages']

    def test_both_listeners_share_forty_slots_and_keep_regular_reads_available(self):
        session = self.case.signed('alice', 10)
        for _ in range(39):
            status, client = self.case.open(session)
            self.assertEqual(status, 101)
            self.case.line(client)
        local = wire.LiveStreamTests()
        local.server, local.connections = self.case.local, []
        self.addCleanup(self.close_all, local.connections)
        operator = local.open(token='fixture-session')
        local.line(operator)
        slots = self.case.local.connection_slots
        self.assertIs(self.case.people.connection_slots, slots)
        for _ in range(24):
            self.assertTrue(slots.acquire(blocking=False))
        self.assertFalse(slots.acquire(blocking=False))
        for _ in range(24):
            slots.release()
        self.assertEqual(self.case.open(session)[0], 503)
        status, body = local.open(token='fixture-session')
        self.assertEqual((status, body['error']['code']), (503, 'SERVER_BUSY'))
        status, _, raw = self.case.call('/api/view', payload={'name': 'health', 'args': {}}, **session)
        self.assertEqual(status, 200, raw)
        self.assertEqual(json.loads(raw)['live_pages'], dict(active=40, peak_today=40, limit=40))
        released = threading.Event()
        unsubscribe = self.feed.unsubscribe
        with patch.object(self.feed, 'unsubscribe', lambda fd: (unsubscribe(fd), released.set())):
            operator.connection.close()
            self.assertTrue(released.wait(5))
        self.assertEqual(self.counts(), dict(active=39, peak_today=40, limit=40))
        status, client = self.case.open(session)
        self.assertEqual(status, 101)
        self.case.line(client)
        self.assertEqual(self.counts()['active'], 40)

    def test_another_process_reads_the_same_counts_and_cli_words(self):
        session = self.case.signed('alice', 10)
        self.case.line(self.case.open(session)[1])
        executable = Path(health.__file__).resolve().parents[1] / 'bin' / 'aim-next'
        profile = self.case.path.resolve().parent / 'fixture.json'
        write_profile(profile, self.case.path.resolve(), 'test-instance', 'agent-a', binding=self.case.binding)
        result = subprocess.run([sys.executable, '-IB', str(executable), '--profile', str(profile), 'health'],
                                capture_output=True, text=True, timeout=15, check=True)
        self.assertIn('Live pages: 1 of 40 active, peak today 1', result.stdout)

    def test_failed_subscriptions_do_not_count_and_midnight_keeps_open_pages(self):
        with patch('aim_next.live.os.pipe', side_effect=OSError):
            with self.assertRaises(OSError):
                self.feed.subscribe()
        self.assertEqual(self.counts(), dict(active=0, peak_today=0, limit=40))
        keys = [self.feed.subscribe() for _ in range(3)]
        self.addCleanup(self.feed.unsubscribe, keys[0])
        self.feed.unsubscribe(keys.pop())
        self.assertEqual(self.counts(), dict(active=2, peak_today=3, limit=40))
        with patch('aim_next.live_pages.today', return_value='2099-01-01'):
            self.assertEqual(self.counts(), dict(active=2, peak_today=2, limit=40))
            self.feed.unsubscribe(keys.pop())
            self.assertEqual(self.counts(), dict(active=1, peak_today=2, limit=40))
        self.assertNotIn('live_pages', self.case.store.view('owner', 'health_light', {}))

    def test_server_restart_preserves_only_the_same_days_peak(self):
        from aim_next import live_pages
        keys = [self.feed.subscribe() for _ in range(2)]
        for key in keys:
            self.feed.unsubscribe(key)
        self.feed.stop()
        live_pages.LivePages(self.case.path, 40)
        self.assertEqual(self.counts(), dict(active=0, peak_today=2, limit=40))
        with patch('aim_next.live_pages.today', return_value='2099-01-01'):
            live_pages.LivePages(self.case.path, 40)
            self.assertEqual(self.counts(), dict(active=0, peak_today=0, limit=40))

    def test_lost_server_cannot_leave_active_pages_and_bad_samples_are_unavailable(self):
        from aim_next import live_pages
        key = self.feed.subscribe()
        self.addCleanup(self.feed.unsubscribe, key)
        with patch('aim_next.live_pages.os.kill', side_effect=ProcessLookupError):
            self.assertEqual(live_pages.live_page_counts(self.case.path), dict(active=0, peak_today=1, limit=40))
        filename = Path(str(self.case.path) + '.live-pages')
        sample = json.loads(filename.read_text())
        for data in ('broken', '{}', json.dumps(dict(sample, active=True)),
                     json.dumps(dict(sample, active=2)), json.dumps(dict(sample, database=[0, 1]))):
            filename.write_text(data)
            self.assertIsNone(self.counts())

    def test_failed_diagnostic_does_not_block_a_page_or_lose_a_peak(self):
        with patch('aim_next.live_pages._replace_json', side_effect=OSError):
            key = self.feed.subscribe()
            self.assertIsNotNone(key)
            self.assertIsNone(self.counts())
        self.feed.unsubscribe(key)
        self.assertEqual(self.counts(), dict(active=0, peak_today=1, limit=40))

    def test_health_writes_never_hold_the_commit_lock_or_make_a_commit(self):
        initial = self.case.store.view('owner', 'health', {})['commit_seq']

        def write(*args):
            self.assertTrue(self.feed.lock.acquire(timeout=1))
            self.feed.lock.release()

        with patch('aim_next.live_pages._replace_json', side_effect=write) as recorder:
            key = self.feed.subscribe()
            self.feed.unsubscribe(key)
        self.assertEqual(recorder.call_count, 2)
        self.assertEqual(self.case.store.view('owner', 'health', {})['commit_seq'], initial)
