from __future__ import annotations

from contextlib import closing
import unittest
from unittest.mock import patch

from aim_next import live
from aim_next.live_attention import LiveAttention
from aim_next.live_changes import LiveChanges
from aim_next.people_http import PersonRequest
from aim_next.store import _connect
from tests.fixtures.people_passkeys_358 import open_passkey_topic
import test_people_live_354 as people


class LiveChangesCase(unittest.TestCase):
    def setUp(self):
        self.case = people.PeopleLiveCase()
        self.addCleanup(self.case.doCleanups)
        self.case.setUp()
        self.alice = self.case.signed('alice', 10)
        self.bob = self.case.signed('bob', 20)
        self.topic, self.message = open_passkey_topic(self.case.store, self.case.pin)
        self.target = {'topic_id': self.topic}

    def commit(self, *args, **kwargs):
        receipt = self.case.command(*args, **kwargs)
        self.assertEqual(receipt['status'], 'committed', receipt)
        return receipt['result']

    def connect(self, session):
        self.case.wait_for_setup()
        status, client = self.case.open(session)
        self.assertEqual(status, 101)
        frame = self.case.line(client)
        self.assertNotIn('changed', frame)
        return client, frame['seq']

    def change(self, client, previous, *topics, outcome=False, directory=False, reader=False):
        frame = self.case.line(client)
        self.assertEqual(frame['seq'], previous + 1)
        self.assertEqual(frame.get('changed'), {'from': previous, 'topic_ids': sorted(topics),
                                                'outcome': outcome, 'directory': directory, 'reader': reader}, frame)
        return frame['seq']

    def test_same_save_different_permissions_reconnect_edit_reaction_mark_and_pin(self):
        alice, start = self.connect(self.alice)
        bob, _ = self.connect(self.bob)
        post = self.commit('message.post', {'body': 'Private topic', 'addressees': ['alice'], 'intent': 'tell'},
                           self.target)
        seq = self.change(alice, start, self.topic)
        self.change(bob, start)
        again, opening = self.connect(self.alice)
        self.assertEqual(opening, seq)
        target = {'message_id': post['message_id']}
        self.commit('message.edit', {'body': 'Corrected'}, target, {'message_revision': 1})
        self.change(again, seq, self.topic)
        self.change(bob, seq)
        seq = self.change(alice, seq, self.topic)
        self.commit('message.react', {'emoji': '🚀', 'reacted': True}, target, {'emoji_revision': 0}, actor='alice')
        self.change(bob, seq)
        seq = self.change(alice, seq, self.topic)
        self.commit('message.mark', {'marked': True}, target, {'mark_revision': 0}, actor='alice')
        self.change(bob, seq)
        seq = self.change(alice, seq, self.topic)
        self.commit('topic_pin.set', {'pinned': True, 'kind': 'message'}, dict(target, **self.target), actor='alice')
        self.change(alice, seq, reader=True)
        self.change(bob, seq)

    def test_whisper_cannot_escape_via_the_topic_touch_or_its_workspace_mirror(self):
        self.commit('participation.set', {'actor_id': 'bob', 'present': True}, self.target)
        alice, seq = self.connect(self.alice)
        bob, _ = self.connect(self.bob)
        post = self.commit('message.post', {'body': 'For one reader', 'whisper': True,
                                            'addressees': ['alice']}, self.target)
        seq = self.change(alice, seq, self.topic)
        other = self.case.line(bob)
        self.assertEqual(other['seq'], seq)
        self.assertNotIn('changed', other)
        self.commit('message.react', {'emoji': '🚀', 'reacted': True},
                    {'message_id': post['message_id']}, {'emoji_revision': 0}, actor='alice')
        self.change(bob, seq)
        seq = self.change(alice, seq, self.topic)
        self.commit('message.retract', target={'message_id': post['message_id']})
        self.change(alice, seq, self.topic)
        self.assertNotIn('changed', self.case.line(bob))

    def test_lost_participant_gets_a_reader_refresh_without_the_id(self):
        bob, seq = self.connect(self.bob)
        self.commit('participation.set', {'actor_id': 'bob', 'present': True}, self.target)
        seq = self.change(bob, seq, self.topic)
        self.commit('participation.set', {'actor_id': 'bob', 'present': False}, self.target)
        seq = self.change(bob, seq, reader=True)
        self.commit('message.post', {'body': 'No longer visible'}, self.target)
        self.change(bob, seq)

    def test_move_names_both_topics_and_keeps_private_outcomes_out_of_the_marks(self):
        destination = 'other'
        self.commit('opening.save', dict(workspace_id='fixture', topic_id=destination, title='New home',
                                         participants=['alice'], body='Second topic', attachments=[]),
                    {'opening_id': 'second'}, {'opening_revision': 0})
        self.commit('opening.publish', {}, {'opening_id': 'second'}, {'opening_revision': 1})
        root = self.commit('message.post', {'body': 'Move me'}, self.target)['message_id']
        alice, seq = self.connect(self.alice)
        bob, _ = self.connect(self.bob)
        self.commit('stack.move', {'topic_id': destination}, {'message_id': root},
                    {'source_topic_id': self.topic, 'move_revision': 0})
        self.change(bob, seq)
        seq = self.change(alice, seq, self.topic, destination)
        result = self.commit('workspace.create', {'id': 'extra', 'title': 'Another room'}, actor='alice')
        self.change(alice, seq, result['conversation_id'], outcome=True)
        self.change(bob, seq)

    def test_topic_guest_sees_outcome_roles_but_not_workspace_folder_changes(self):
        self.case.store.register_actor('claire', 'human', 'Fixture Claire')
        claire = self.case.signed('claire', 30)
        self.commit('participation.set', {'actor_id': 'bob', 'present': True}, self.target)
        member, seq = self.connect(self.alice)
        guest, _ = self.connect(self.bob)
        outsider, _ = self.connect(claire)
        target = {'workspace_id': 'fixture'}
        self.commit('folder.create', {'name': 'Team only'}, target)
        self.change(guest, seq)
        self.change(outsider, seq)
        seq = self.change(member, seq, outcome=True)
        for verb, key in [('workspace.coordinator_set', 'actor_id'), ('workspace.owner_set', 'owner_id')]:
            version = self.case.sql("SELECT version FROM workspaces WHERE id='fixture'")[0][0]
            self.commit(verb, {key: 'alice'}, target, {'workspace_revision': version})
            with self.subTest(verb=verb):
                self.change(guest, seq, outcome=True)
            self.change(outsider, seq)
            self.assertTrue(self.case.line(member)['changed']['outcome'])
            seq += 1

    def test_runner_content_without_a_row_falls_back(self):
        alice, seq = self.connect(self.alice)
        with self.case.store.runner_guard('test-runner') as guard:
            self.assertEqual(self.case.store.acquire_runner(guard)['status'], 'acquired')
            frame = self.case.line(alice)
        self.assertEqual(frame['seq'], seq + 1)
        self.assertNotIn('changed', frame)

    def test_bounds_unknown_kinds_skipped_saves_and_one_scan_across_readers(self):
        with closing(_connect(self.case.path)[0]) as db:
            db.execute('BEGIN')
            after = db.execute('SELECT max(seq) FROM changes').fetchone()[0]
            self.assertIsNone(LiveChanges(db, after, 8, 9).for_reader(db, 'alice'))
            self.assertEqual(LiveChanges(db, after, 8, 9, content_unchanged=True).for_reader(db, 'alice')['topic_ids'], [])
            insert = 'INSERT INTO changes(scope_kind,scope_id,resource_kind,resource_id,version) VALUES (?,?,?,?,1)'
            db.execute(insert, ('directory', 'test-instance', 'actors', 'test-instance'))
            db.executemany(insert, [('topic', self.topic, 'topic', self.topic)] * 127)
            sql = []
            db.set_trace_callback(sql.append)
            window = LiveChanges(db, after, 8, 9)
            for actor, expected in [('alice', [self.topic]), ('bob', [])]:
                reader = LiveAttention(actor)
                reader.read(db, window)
                self.assertEqual(window.for_reader(db, actor), {'from': 8, 'topic_ids': expected, 'directory': True,
                                                              'reader': False, 'outcome': False})
            db.set_trace_callback(None)
            self.assertEqual(sum('FROM changes WHERE seq>' in query for query in sql), 1)
            self.assertIsNone(LiveChanges(db, after, 8, 10).for_reader(db, 'alice'))
            db.execute(insert, ('topic', self.topic, 'topic', self.topic))
            self.assertIsNone(LiveChanges(db, after, 8, 9).for_reader(db, 'alice'))
            db.execute(insert, ('actor', 'alice', 'unknown', self.topic))
            self.assertIsNone(LiveChanges(db, after + 128, 8, 9).for_reader(db, 'alice'))

    def test_alternating_tabs_reuse_counts_but_check_their_own_missed_rows(self):
        with closing(_connect(self.case.path)[0]) as db:
            db.execute('BEGIN')
            tabs = [LiveAttention('alice'), LiveAttention('alice')]
            original = [tab.read(db) for tab in tabs]
            after = tabs[0].through
            # Only the first tab to wake reads for this sign-in on each save.
            for turn, actor in enumerate(['bob', 'bob', 'bob', 'alice', 'bob']):
                db.execute("INSERT INTO changes(scope_kind,scope_id,resource_kind,resource_id,version) "
                           "VALUES ('actor',?,'topic_pins',?,1)", (actor, actor))
                window = LiveChanges(db, after, turn, turn + 1)
                after = window.through
                index = turn % 2
                value = tabs[index].read(db, window)
                if turn < 3:
                    self.assertIs(value, original[index])
                else:
                    # Both tabs must recount, including the one that missed Alice's save.
                    self.assertIsNot(value, original[index])

    def test_a_newer_authorized_snapshot_never_uses_an_older_window(self):
        session = self.alice['cookie']
        person = PersonRequest('alice', session.partition('.')[0], session, 0)
        seq = int(self.case.sql("SELECT value FROM metadata WHERE key='commit_seq'")[0][0])
        after = self.case.sql("SELECT max(seq) FROM changes")[0][0]
        self.commit('message.post', {'body': 'Older change'}, self.target)
        with closing(_connect(self.case.path)[0]) as db:
            db.execute('BEGIN')
            old = LiveChanges(db, after, seq, seq + 1)
            self.assertEqual(old.for_reader(db, 'alice')['topic_ids'], [self.topic])
        self.commit('message.post', {'body': 'Later change'}, self.target)
        with patch.object(old, 'for_reader', side_effect=AssertionError('used stale window')):
            current, signal, _ = live.person_snapshot(self.case.store, person, LiveAttention('alice'), old)
        self.assertEqual(current, seq + 2)
        self.assertIsNone(signal.changed)
