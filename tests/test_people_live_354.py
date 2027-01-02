from __future__ import annotations

import json
import os
import select
import socket
from contextlib import closing, contextmanager
import sqlite3
from threading import Event
from time import monotonic
import unittest
from unittest.mock import patch

from aim_next import live, passkey_sign_in, server
from aim_next.passkey_setup import encoded
from aim_next.people_http import COOKIE_NAME
from aim_next.store import StoreOpenError
from tests.fixtures.people_passkeys_358 import open_passkey_topic
import test_http_live as wire
import test_people_http_352 as web
import test_people_http_353 as identity


class PeopleLiveCase(unittest.TestCase):
    seed_session = identity.PeopleIdentityCase.seed_session
    signed = identity.PeopleIdentityCase.signed
    stop = identity.PeopleIdentityCase.stop
    sql = identity.PeopleIdentityCase.sql
    call = identity.PeopleIdentityCase.call
    request = identity.PeopleIdentityCase.request
    command = identity.PeopleIdentityCase.command

    def setUp(self):
        web.PeopleHTTPCase.setUp(self, with_live=True)

    def open(self, session=None, *, origin=web.ORIGIN):
        session = session or {}
        offered = 'theseus-live.v1'
        if 'authorization' in session:
            offered += ', bearer.' + session['authorization']
        values = {'Host': web.HOST, 'Origin': origin, 'Upgrade': 'websocket', 'Connection': 'Upgrade',
                  'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
                  'Sec-WebSocket-Protocol': offered}
        if 'cookie' in session:
            values['Cookie'] = f'{COOKIE_NAME}={session["cookie"]}'
        connection = socket.create_connection(self.people.server_address, timeout=4)
        self.addCleanup(connection.close)
        connection.sendall(('GET /api/live HTTP/1.1\r\n' + ''.join(f'{k}: {v}\r\n' for k, v in values.items()) + '\r\n').encode())
        client = wire.LiveClient(connection)
        headers = client.until(b'\r\n\r\n')
        return int(headers.split(b' ')[1]), client

    def line(self, client):
        opcode, data = client.frame()
        self.assertEqual(opcode, 1, data)
        return json.loads(data)

    def wait_for_setup(self):
        """A signed socket can read ahead of the watcher. Start hint tests at a common commit."""
        seq = int(self.sql("SELECT value FROM metadata WHERE key='commit_seq'")[0][0])
        feed = self.local.live_feed
        watch = feed.subscribe(page=False)
        try:
            deadline = monotonic() + 4
            while feed.state()[0] != seq:
                self.assertTrue(select.select([watch], [], [], max(0, deadline - monotonic()))[0],
                                'Live did not reach the setup commit')
                os.read(watch, 4096)
        finally:
            feed.unsubscribe(watch)

    def assert_closed(self, client):
        try:
            with self.assertRaises((EOFError, ConnectionResetError)):
                client.frame()
        except socket.timeout:
            self.fail('The people stream stayed open after the session or feed ended')

    def test_handshake_checks_matching_cookie_bearer_and_people_origin(self):
        alice, bob = self.signed('alice', 10), self.signed('bob', 20)
        bootstrap = json.loads(self.call('/api/bootstrap', **alice)[2])
        self.assertIn('live', bootstrap.get('transport', {}))
        self.assertEqual(bootstrap['transport']['live']['path'], '/api/live')
        for session in ({}, {'authorization': alice['authorization']}, {'cookie': alice['cookie']},
                        dict(alice, authorization=bob['authorization']), dict(alice, authorization='fixture-session')):
            with self.subTest(session_has=tuple(session)):
                self.assertEqual(self.open(session)[0], 401)
        self.assertEqual(self.open(alice, origin=self.local.origin)[0], 403)
        status, client = self.open(alice)
        self.assertEqual(status, 101)
        self.assertIn('seq', self.line(client))

    def test_streams_read_their_own_outcome_stamp_from_the_same_commit(self):
        alice, bob = self.signed('alice', 10), self.signed('bob', 20)
        for person in ('owner', 'alice', 'bob'):
            outcome = self.command('workspace.create', {'id': f'room-{person}', 'title': f'Room {person}'}, actor=person)
            self.assertEqual(outcome['status'], 'committed', outcome)
        first, second = self.open(alice)[1], self.open(bob)[1]
        a, b = self.line(first), self.line(second)
        stamps = dict(self.sql("SELECT key,value FROM metadata WHERE key LIKE 'outcome_list:%'"))
        self.assertEqual((a['outcomes'], b['outcomes']), (stamps['outcome_list:alice'], stamps['outcome_list:bob']))
        self.assertNotIn(stamps['outcome_list:owner'], (a['outcomes'], b['outcomes']))
        self.assertEqual(a['seq'], b['seq'])
        self.assertEqual(a.get('health'), b.get('health'))

    def test_read_through_changes_only_that_readers_stamp(self):
        alice, bob = self.signed('alice', 10), self.signed('bob', 20)
        topic, _ = open_passkey_topic(self.store, self.pin)
        # This Tell changes the inbox but leaves the earlier For You version intact.
        for_you = int(self.sql("SELECT value FROM metadata WHERE key='commit_seq'")[0][0])
        posted = self.command('message.post', {'body': 'Only Alice', 'addressees': ['alice'], 'intent': 'tell'},
                              {'topic_id': topic})
        self.assertEqual(posted['status'], 'committed', posted)
        first, second = self.open(alice)[1], self.open(bob)[1]
        opening = self.line(first)
        second_opening = self.line(second)
        self.assertEqual(opening['browser_versions'], second_opening['browser_versions'])
        self.assertEqual(opening['browser_versions']['for_you'], for_you)
        self.assertGreater(opening['browser_versions']['content'], for_you)
        self.assertEqual(opening['attention']['addressed'], 1)
        self.assertGreater(opening['attention']['after'], 0)
        self.assertEqual(second_opening['attention']['after'], 0)
        self.assertEqual(second_opening['attention']['unread'], 0)
        receipt = self.command('topic.read_through', {'seq': 99}, {'topic_id': topic}, actor='alice')
        self.assertEqual(receipt['status'], 'committed')
        self.assertGreater(receipt['result']['acknowledged'], 0)
        read, other = self.line(first), self.line(second)
        self.assertEqual(read['seq'], other['seq'])
        self.assertEqual(read['attention']['unread'], 0)
        self.assertEqual(other['attention'], second_opening['attention'])
        content = opening['browser_versions']['content']
        self.assertEqual(read['browser_versions'], {'content': content, 'reading': read['seq'], 'for_you': for_you})
        self.assertEqual(other['browser_versions'], {'content': content, 'reading': 0, 'for_you': for_you})

    def test_sign_out_revocation_and_switch_off_close_only_the_affected_session(self):
        alice, bob = self.signed('alice', 10), self.signed('bob', 20)
        self.store.register_actor('claire', 'human', 'Fixture Claire')
        claire = self.signed('claire', 30)
        sessions = [self.open(person)[1] for person in (alice, bob, claire)]
        for client in sessions:
            self.line(client)
        self.store.sign_out_person(alice['cookie'])
        self.assert_closed(sessions[0])
        self.assertGreater(self.line(sessions[1])['seq'], 0)
        self.line(sessions[2])
        self.store.revoke_person_passkey(encoded(b'bob-key'), 'owner')
        self.assert_closed(sessions[1])
        self.line(sessions[2])
        self.store.disable_passkey_person('claire', 'owner')
        self.assert_closed(sessions[2])

    def test_idle_expiry_closes_a_quiet_stream_without_touching_it(self):
        alice = self.signed('alice', 10)
        session = self.store.read_person_session(alice['cookie'], touch=False)
        with patch.object(live, 'SESSION_MAX_IDLE', 1000), patch.object(passkey_sign_in, 'SESSION_MAX_IDLE', 1000), \
                patch.object(server, 'SESSION_MAX_IDLE', 1000):
            status, client = self.open(alice)
            self.assertEqual(status, 101)
            self.line(client)
            self.assert_closed(client)
        last_seen = self.store.read_person_session(alice['cookie'], touch=False)['last_used_ms']
        self.assertEqual(last_seen, session['last_used_ms'])

    def test_stopped_watch_cannot_send_the_local_cached_outcome_to_people(self):
        alice = self.signed('alice', 10)
        feed = self.local.live_feed
        status, client = self.open(alice)
        self.assertEqual(status, 101)
        self.line(client)
        with feed.lock:
            feed.seq = 10**6
            feed.signal.message['outcomes'] = 'private-local-stamp'
            feed.ended = 'stopped'
            feed._wake_all()
        self.assert_closed(client)

    @contextmanager
    def stream_with_exclusive_writer(self, session, *, first_snapshot=True):
        # Even idle WAL handles prevent exclusive locking mode. Close setup
        # reads until the writer has the lock, then test normal pooling.
        with closing(sqlite3.connect(self.path)) as writer:
            with patch.object(self.people.read_pool, 'idle_limit', 0):
                status, client = self.open(session)
                self.assertEqual(status, 101)
                if first_snapshot:
                    self.line(client)
                writer.execute('PRAGMA locking_mode=EXCLUSIVE')
                writer.execute('BEGIN EXCLUSIVE')
            yield client

    def test_busy_session_check_waits_without_dropping_a_healthy_stream(self):
        alice = self.signed('alice', 10)
        busy = Event()
        actual = server.person_snapshot

        def observed(*args):
            try:
                return actual(*args)
            except StoreOpenError as error:
                if error.code == 'DATABASE_BUSY':
                    busy.set()
                raise

        with patch.object(server, 'person_snapshot', side_effect=observed):
            with self.stream_with_exclusive_writer(alice) as client:
                client.send(9, b'after-writer')
                self.assertTrue(busy.wait(2), 'The stream did not observe the busy session check')
                self.assertEqual(select.select([client.connection], [], [], .05)[0], [], 'The busy stream sent a frame')
            try:
                self.assertEqual(client.frame(), (10, b'after-writer'))
            except EOFError:
                self.fail('The stream closed during a retryable session check')

    def test_a_client_can_close_while_its_session_check_is_busy(self):
        alice = self.signed('alice', 10)
        busy, released = Event(), Event()
        feed = self.people.live_feed
        check, unsubscribe = server.person_snapshot, feed.unsubscribe

        def observed(*args):
            try:
                return check(*args)
            except StoreOpenError as error:
                if error.code == 'DATABASE_BUSY':
                    busy.set()
                raise

        def finishing(stream):
            unsubscribe(stream)
            released.set()

        with patch.object(server, 'person_snapshot', side_effect=observed), patch.object(feed, 'unsubscribe', finishing):
            with self.stream_with_exclusive_writer(alice) as client:
                client.send(9, b'checks-session')
                self.assertTrue(busy.wait(2))
                client.send(8, b'\x03\xe8')
                self.assertTrue(released.wait(2), 'Client close did not release the stream while SQLite was busy')

    def test_upgrade_expiry_also_applies_before_the_first_snapshot(self):
        alice = self.signed('alice', 10)
        start, busy = Event(), Event()
        check = server.person_snapshot

        def initial(*args):
            if not start.wait(2):
                raise AssertionError('The fixture writer did not acquire its lock')
            try:
                return check(*args)
            except StoreOpenError as error:
                if error.code == 'DATABASE_BUSY':
                    busy.set()
                raise

        with patch.object(server, 'SESSION_MAX_IDLE', 1000), patch.object(server, 'person_snapshot', side_effect=initial):
            with self.stream_with_exclusive_writer(alice, first_snapshot=False) as client:
                start.set()
                self.assertTrue(busy.wait(2))
                self.assert_closed(client)

    def test_waking_reopens_session_facts_without_rebuilding_the_store(self):
        alice = self.signed('alice', 10)
        create = self.people.store_factory
        with patch.object(self.people, 'store_factory', wraps=create) as opened:
            status, client = self.open(alice)
            self.assertEqual(status, 101)
            self.line(client)
            for marker in (b'first', b'second'):
                client.send(9, marker)
                self.assertEqual(client.frame(), (10, marker))
            self.assertEqual(opened.call_count, 2, 'one Store authenticates, one Store serves the stream')
