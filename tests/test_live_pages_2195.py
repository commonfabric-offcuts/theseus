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
        watch = self.feed.subscribe(page=False)
        self.assertIsNotNone(watch)
        self.feed.unsubscribe(watch)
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

    def test_midnight_tick_keeps_open_pages_as_peak_through_crash_and_restart(self):
        from aim_next import live_pages
        # Drive both listeners' service ticks explicitly, with no intervening
        # connect, disconnect or orderly stop to publish the new day's peak.
        self.case.people.shutdown()
        self.case.local.shutdown()
        for _ in range(2):
            self.addCleanup(self.feed.unsubscribe, self.feed.subscribe())
        self.feed.unsubscribe(self.feed.subscribe())
        self.assertEqual(self.counts(), dict(active=2, peak_today=3, limit=40))
        with patch('aim_next.live_pages.today', return_value='2099-01-01'):
            self.case.local.service_actions()
            self.assertEqual(self.counts(), dict(active=2, peak_today=2, limit=40))
            with patch.object(live_pages, '_replace_json') as write:
                self.case.people.service_actions()
                self.case.local.service_actions()
                write.assert_not_called()
            with patch('aim_next.live_pages.os.kill', side_effect=ProcessLookupError):
                self.assertEqual(self.counts(), dict(active=0, peak_today=2, limit=40))
                live_pages.LivePages(self.case.path, 40)
            self.assertEqual(self.counts(), dict(active=0, peak_today=2, limit=40))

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

    def test_one_check_per_session_per_commit_even_for_the_same_person(self):
        from aim_next import server
        from aim_next.people_http import bearer
        from aim_next.passkey_setup import encoded

        first = self.case.signed('alice', 10)
        # A second disposable session for Alice on the same fixture passkey.
        other_id = encoded(b'x' * 18)
        self.case.sql('INSERT INTO person_sessions(id,secret_digest,person_id,credential_id,authority_id,'
                      'authority_epoch,created_ms,last_used_ms,expires_ms) SELECT ?,secret_digest,person_id,'
                      'credential_id,authority_id,authority_epoch,created_ms,last_used_ms,expires_ms '
                      'FROM person_sessions WHERE person_id=?', (other_id, 'alice'))
        other = dict(cookie=other_id + '.' + first['cookie'].partition('.')[2],
                     authorization=bearer(self.case.people.people_bearer_key, other_id))
        bob = self.case.signed('bob', 20)
        self.case.wait_for_setup()
        sessions = [first, first, first, other, other, bob, bob]
        ids = [session['cookie'].partition('.')[0] for session in sessions]
        with patch.object(server, 'person_snapshot', wraps=server.person_snapshot) as reads:
            clients = []
            for session in sessions:
                status, client = self.case.open(session)
                self.assertEqual(status, 101)
                seq = self.case.line(client)['seq']
                clients.append(client)
            self.assertEqual(reads.call_count, len(clients))
            for i in range(2):
                if i:
                    released = threading.Event()
                    unsubscribe = self.feed.unsubscribe
                    with patch.object(self.feed, 'unsubscribe', lambda fd: (unsubscribe(fd), released.set())):
                        clients.pop(0).connection.close()
                        self.assertTrue(released.wait(5))
                reads.reset_mock()
                self.assertEqual(self.case.command('workspace.create', dict(id=f'room-{i}', title='New room'),
                                                   actor='alice')['status'], 'committed')
                frames = [self.case.line(client) for client in clients]
                seq += 1
                self.assertEqual([frame['seq'] for frame in frames], [seq] * len(clients))
                self.assertEqual(frames[:-2], [frames[0]] * (len(clients) - 2))
                self.assertNotEqual(frames[0]['outcomes'], frames[-1]['outcomes'])
                self.assertCountEqual([call.args[1].session_id for call in reads.call_args_list], set(ids))
            reads.reset_mock()
            for client in clients:
                client.send(9, b'check')
                self.assertEqual(client.frame(), (10, b'check'))
            self.assertEqual(reads.call_count, len(clients))
            self.case.store.sign_out_person(first['cookie'])
            for client in clients[:2]:
                self.case.assert_closed(client)
            for client in clients[2:]:
                self.assertEqual(self.case.line(client)['seq'], seq + 1)

    def test_same_session_shares_one_read_but_only_the_current_tab_gets_the_hint(self):
        from aim_next import server

        session = self.case.signed('alice', 10)
        self.case.wait_for_setup()
        current, behind = [self.case.open(session)[1] for _ in range(2)]
        seq = self.case.line(current)['seq']
        self.assertEqual(self.case.line(behind)['seq'], seq)

        def commit(room):
            result = self.case.command('workspace.create', dict(id=room, title=room), actor='alice')
            self.assertEqual(result['status'], 'committed', result)
            return result['result']['conversation_id']

        # Withhold one notification. Both tabs still share the following wake.
        with self.feed.lock:
            fd = list(self.feed.wakers)[-1]
            held = self.feed.wakers.pop(fd)
        try:
            commit('first')
            self.assertEqual(self.case.line(current)['changed']['from'], seq)
        finally:
            with self.feed.lock:
                self.feed.wakers[fd] = held
        with patch.object(server, 'person_snapshot', wraps=server.person_snapshot) as reads:
            topic = commit('second')
            fresh, late = self.case.line(current), self.case.line(behind)
            self.assertEqual(reads.call_count, 1)
            self.assertEqual(fresh['seq'], seq + 2)
            self.assertEqual(fresh.pop('changed'), {'from': seq + 1, 'topic_ids': [topic],
                                                    'outcome': True, 'directory': False, 'reader': False})
            self.assertEqual(late, fresh)

    def test_busy_commit_reads_still_check_each_session_and_release_after_failure(self):
        from aim_next import live
        from aim_next.people_http import PersonRequest
        from unittest.mock import Mock

        self.case.wait_for_setup()
        seq, _ = self.feed.state()
        reader = live.LiveAttention('alice')
        gate = Mock()
        gate.acquire.side_effect = [True, False]
        read = Mock(side_effect=[OSError(), (seq, None, 100)])
        with patch.object(self.feed, 'commit_reads', gate, create=True):
            with self.assertRaises(OSError):
                self.feed.session_snapshot(seq, PersonRequest('alice', 'first', 'a', 100), reader, read)
            gate.release.assert_called_once_with()
            second = self.feed.session_snapshot(seq, PersonRequest('alice', 'second', 'b', 100), reader, read)
            self.assertEqual(second, (seq, None, 100))
            gate.acquire.assert_called_with(timeout=.1)
            self.assertEqual(read.call_count, 2)
            gate.release.assert_called_once_with()

    def test_failed_superseded_or_expired_reads_cannot_authorize_a_follower(self):
        from aim_next import live
        from aim_next.people_http import PersonRequest
        from unittest.mock import Mock

        # Establish a real feed announcement before controlling the read results.
        session = self.case.signed('alice', 10)
        self.case.line(self.case.open(session)[1])
        seq, ended = self.feed.state()
        self.assertIsNone(ended)
        self.assertIsNotNone(seq)
        reader = live.LiveAttention('alice')
        snapshot = (seq, None, 100)
        updated = (seq + 1, None, 200)
        for ident, initial, snooze in [('busy', OSError(), None), ('ahead', updated, None),
                                       ('expired', snapshot, None), ('snoozed', snapshot, 50)]:
            with self.subTest(ident=ident):
                person = PersonRequest('alice', ident, 'fixture', 100)
                read = Mock(side_effect=[initial, updated])
                reader.expires = snooze
                with patch.object(live.delivery, '_now_ms', return_value=snooze or 100):
                    if isinstance(initial, OSError):
                        with self.assertRaises(OSError):
                            self.feed.session_snapshot(seq, person, reader, read)
                    else:
                        self.assertEqual(self.feed.session_snapshot(seq, person, reader, read), initial)
                    self.assertEqual(self.feed.session_snapshot(seq, person, reader, read), updated)
                    self.assertEqual(read.call_count, 2)

    def test_a_late_disconnect_cannot_overwrite_the_restarted_servers_count(self):
        from aim_next import live_pages
        old = self.feed.subscribe()
        try:
            self.feed.stop()
            self.assertEqual(self.counts(), dict(active=0, peak_today=1, limit=40))
            restarted = live_pages.LivePages(self.case.path, 40)
            restarted.publish(2)
            with patch('aim_next.live_pages.today', return_value='2099-01-01'):
                self.case.local.service_actions()
                self.case.people.service_actions()
        finally:
            self.feed.unsubscribe(old)
        self.assertEqual(self.counts(), dict(active=2, peak_today=2, limit=40))
