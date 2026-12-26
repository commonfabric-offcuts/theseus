from __future__ import annotations

from contextlib import closing
from pathlib import Path
import unittest
from unittest.mock import patch

from aim_next.retirement_undo import DUE_PREFIX, UNDO_MS
from aim_next.store import Store, _connect
from test_hosted_schedule import THREAD
import test_retirement_message_handoff_285 as base


class RetirementUndoCase(unittest.TestCase):
    setUp_store = base.RetirementMessageCase.setUp
    command = base.RetirementMessageCase.command
    create_topic = base.RetirementMessageCase.create_topic
    workspace = base.RetirementMessageCase.workspace
    save_draft = base.RetirementMessageCase.save_draft
    prepare = base.RetirementMessageCase.prepare
    sql = base.RetirementMessageCase.sql
    committed = base.RetirementMessageCase.committed
    refusal = base.RetirementMessageCase.refusal
    workspace_revision = base.RetirementMessageCase.workspace_revision
    invite = base.RetirementMessageCase.invite
    post = base.RetirementMessageCase.post
    handoff = base.RetirementMessageCase.handoff
    quiet_topic = base.RetirementMessageCase.quiet_topic

    def setUp(self):
        self.setUp_store()
        self.now = 1_800_000_000_000
        for path in ('aim_next.retirements._now_ms', 'aim_next.retirement_undo._now_ms'):
            clock = patch(path, side_effect=lambda: self.now)
            clock.start()
            self.addCleanup(clock.stop)

    def undo(self, identity, *, owner='owner', op=None):
        return self.command('agent.retire_undo', target={'retirement_id': identity}, actor=owner, op=op)

    def finalize(self, identity):
        with closing(_connect(self.path, write=True)[0]) as db, db:
            db.execute('BEGIN IMMEDIATE')
            item = db.execute('SELECT * FROM retirements WHERE id=?', (identity,)).fetchone()
            return self.store._finalize_retirement(db, item, self.now)

    def check_inherited_tell(self, later):
        self.create_topic()
        agent = self.invite()
        inherited = self.post('For my successor', intent='tell', addressees=[agent])
        question = 'Should I proceed?'
        wait = dict(root_id=None, cover_revision=0, questions=[
            dict(actor_id='owner', text=question, options=['Proceed', 'Wait'], default='Wait', reason=None)])
        ask = self.post(question, actor='agent-b', intent='ask', addressees=['owner', 'agent-b'], ask_wait=wait)
        for revision, thumbed in enumerate((True, False, True)):
            self.committed(self.command('message.thumb', {'thumbed': thumbed}, {'message_id': ask},
                                        {'thumb_revision': revision}))
            if thumbed:
                (answer,), = self.sql("SELECT id FROM deliveries WHERE message_id=? AND answer_id IS NOT NULL "
                                      "AND state='pending'", (ask,))
                self.committed(self.command('delivery.ack', target={'delivery_id': answer}, actor='agent-b'))
        receipt = self.committed(self.handoff(agent))
        self.now = receipt['undo_until_ms']
        self.assertEqual(self.finalize(receipt['retirement_id'])['deliveries'], 1)
        outside = [self.post('Later', intent='tell', addressees=['agent-b']) for _ in range(later)]
        low, high = [self.sql('SELECT seq FROM messages WHERE id=?', (m,))[0][0] for m in (inherited, ask)]
        self.assertEqual(self.sql("SELECT seq FROM message_addressees WHERE actor_id='agent-b' AND topic_id='t1' "
                                  "AND seq BETWEEN ? AND ?", (low, high)), [(high,)])
        self.assertEqual(self.sql("SELECT count(*) FROM deliveries WHERE message_id=? AND recipient_id='agent-b' "
                                  "AND answer_id IS NOT NULL AND state='acknowledged'", (ask,)), [(2,)])
        pending = "SELECT message_id FROM deliveries WHERE recipient_id='agent-b' AND state='pending' ORDER BY seq"
        self.assertEqual(self.sql(pending), [(inherited,)] + [(m,) for m in outside])
        for count in (1, 0):
            read = self.command('topic.read_through', {'from_seq': low, 'seq': high}, {'topic_id': 't1'}, actor='agent-b')
            self.assertEqual(self.committed(read)['acknowledged'], count)
            self.assertEqual(self.sql(pending), [(m,) for m in outside])
            self.assertEqual(self.sql("SELECT pending_count FROM recipient_schedule WHERE recipient_id='agent-b'"), [(later,)])

    def test_inherited_tell_with_fewer_pending_rows_than_messages(self):
        self.check_inherited_tell(0)

    def test_inherited_tell_with_two_pending_rows_and_two_thumb_receipts(self):
        self.check_inherited_tell(1)

    def test_inherited_tell_with_more_pending_rows_than_messages(self):
        self.check_inherited_tell(2)

    def test_inherited_correction_requires_explicit_ack(self):
        self.create_topic()
        agent = self.invite()
        # One already settled address lets the old pending walk win a tie.
        self.post('Earlier', intent='tell', addressees=['agent-b'])
        self.committed(self.command('topic.read_through', {'seq': 10 ** 9}, {'topic_id': 't1'}, actor='agent-b'))
        message = self.post('Original words', intent='tell', addressees=[agent])
        self.assertNotIn('error', self.store.view(agent, 'source', {'source_ref': {'kind': 'message', 'id': message}}))
        (original,), = self.sql('SELECT id FROM deliveries WHERE message_id=? AND recipient_id=?', (message, agent))
        self.committed(self.command('delivery.ack', target={'delivery_id': original}, actor=agent))
        self.committed(self.command('message.edit', {'body': 'Corrected words'}, {'message_id': message},
                                    {'message_revision': 1}))
        receipt = self.committed(self.handoff(agent))
        self.now = receipt['undo_until_ms']
        self.assertEqual(self.finalize(receipt['retirement_id'])['deliveries'], 1)
        (seq,), = self.sql('SELECT seq FROM messages WHERE id=?', (message,))
        (correction,), = self.sql("SELECT id FROM deliveries WHERE message_id=? AND recipient_id='agent-b' AND revision=2",
                                  (message,))
        for args in ({'seq': seq}, {'from_seq': seq, 'seq': seq, 'seen_revisions': {message: 2}}):
            result = self.committed(self.command('topic.read_through', args, {'topic_id': 't1'}, actor='agent-b'))
            self.assertEqual(result['acknowledged'], 0)
            self.assertEqual(self.sql('SELECT state FROM deliveries WHERE id=?', (correction,)), [('pending',)])
            self.post('Later', intent='tell', addressees=['agent-b'])
        self.committed(self.command('delivery.ack', target={'delivery_id': correction}, actor='agent-b'))
        self.assertEqual(self.sql('SELECT state FROM deliveries WHERE id=?', (correction,)), [('acknowledged',)])

    def test_finalization_rearms_an_older_delivery_during_the_successor_turn(self):
        self.create_topic()
        agent = self.invite()
        older = self.post('Work saved for the handoff', intent='tell', addressees=[agent])
        receipt = self.committed(self.handoff(agent))
        newer = self.post('New work for the successor', intent='tell', addressees=['agent-b'])
        staged_seq, = self.sql("SELECT seq FROM deliveries WHERE message_id=? AND recipient_id='agent-b'", (older,))[0]
        handed_seq, = self.sql("SELECT seq FROM deliveries WHERE message_id=? AND recipient_id='agent-b'", (newer,))[0]
        self.assertLess(staged_seq, handed_seq)
        # A running turn has been told of the newer pending delivery.
        self.sql("UPDATE recipient_schedule SET handed_seq=?,named_seq=?,next_due_ms=NULL "
                 "WHERE recipient_id='agent-b'", (handed_seq, handed_seq))

        self.now = receipt['undo_until_ms']
        self.assertEqual(self.finalize(receipt['retirement_id'])['deliveries'], 1)
        self.assertEqual(self.sql("SELECT pending_count,handed_seq,named_seq,last_seq,next_due_ms "
                                  "FROM recipient_schedule WHERE recipient_id='agent-b'"),
                         [(2, None, None, handed_seq, self.now)])
        self.assertEqual(self.sql("SELECT state FROM deliveries WHERE message_id=? AND recipient_id='agent-b'", (older,)),
                         [('pending',)])

    def test_finalization_rearms_work_outside_an_in_flight_first_claim(self):
        self.create_topic()
        agent = self.invite()
        older = self.post('Staged work', intent='tell', addressees=[agent])
        receipt = self.committed(self.handoff(agent))
        newer = self.post('Work already in the first claim', intent='tell', addressees=['agent-b'])
        captured, = self.sql("SELECT seq FROM deliveries WHERE message_id=? AND recipient_id='agent-b'", (newer,))[0]
        self.now = receipt['undo_until_ms']
        home = Path(self.temp.name).resolve() / 'handoff-codex-home'
        home.mkdir()
        with patch('aim_next.delivery._now_ms', side_effect=lambda: self.now), self.store.runner_guard('handoff') as guard:
            token = self.store.acquire_runner(guard)['runner_token']
            pin = self.store.provision_route_pin(guard, 'agent-b', {
                'kind': 'codex-hosted-stdio', 'protocol_version': 1,
                'codex_home': str(home), 'thread_id': THREAD,
            })
            self.assertEqual(pin['status'], 'provisioned')
            claim, = self.store.claim_wakes(guard, token, ['agent-b'])['claims']
            self.assertEqual(claim['captured_seq'], captured)
            self.assertIsNone(claim['handed_seq'])

            self.assertEqual(self.finalize(receipt['retirement_id'])['deliveries'], 1)
            deadline = claim['lease_until_ms']
            self.assertEqual(self.sql("SELECT captured_seq,claim_token,claim_until_ms,last_seq,next_due_ms "
                                      "FROM recipient_schedule WHERE recipient_id='agent-b'"),
                             [(None, claim['claim_token'], deadline, captured, deadline)])
            settled = self.store.finish_wake(guard, token, claim['claim_token'], 'handed', turn={
                'thread_id': THREAD, 'turn_id': 'turn-handoff', 'mode': 'start',
                'client_id': 'theseus:' + claim['attempt_id'], 'announced_seq': captured,
            })
            self.assertEqual((settled['status'], settled['handed_seq'], settled['next_due_ms']),
                             ('settled', None, self.now))
            next_claim, = self.store.claim_wakes(guard, token, ['agent-b'])['claims']
            self.assertIsNone(next_claim['handed_seq'])
        self.assertEqual(self.sql("SELECT state FROM deliveries WHERE message_id=? AND recipient_id='agent-b'", (older,)),
                         [('pending',)])

    def test_undo_survives_a_restart_and_preserves_native_seat_and_later_writing(self):
        self.create_topic()
        agent = self.committed(self.command('workspace.hosted_seat_add',
                               {'name': 'Reserved for now', 'role': 'Help with work'},
                               {'workspace_id': 'w1'}, {'workspace_revision': self.workspace_revision()}))['agent']['id']
        self.committed(self.command('workspace.coordinator_set', {'actor_id': agent},
                                    {'workspace_id': 'w1'}, {'workspace_revision': self.workspace_revision()}))
        topic_rev = self.store.view('owner', 'topic', {'topic_id': 't1'})['topic']['version']
        self.committed(self.command('participation.set', {'actor_id': agent, 'present': True},
                                    {'topic_id': 't1'}, {'topic_revision': topic_rev}))
        incoming = self.post('Waiting for this seat', intent='ask', addressees=[agent])
        held = self.post('Original held work', intent='tell', addressees=[agent])
        self.committed(self.command('message.edit_open', {'holder': 'writer'}, {'message_id': held}))
        seat_before = self.sql('SELECT * FROM hosted_seats WHERE agent_id=?', (agent,))
        handoff = self.committed(self.handoff(agent))
        identity, deadline = handoff['retirement_id'], handoff['undo_until_ms']
        self.assertEqual(deadline, self.now + UNDO_MS)
        self.assertEqual(self.sql('SELECT value FROM metadata WHERE key LIKE ?', (DUE_PREFIX + '%',)), [(identity,)])
        self.assertEqual(self.sql('SELECT * FROM hosted_seats WHERE agent_id=?', (agent,)), seat_before)
        self.assertIsNone(self.finalize(identity))
        self.refusal(self.undo(identity, owner='agent-b'), 'FORBIDDEN')
        self.refusal(self.store.view('agent-b', 'retirement', {'retirement_id': identity}), 'FORBIDDEN')

        self.store = Store(self.path, 'test-instance', expected_binding=self.binding)
        self.assertEqual(self.store.view('owner', 'retirement', {'retirement_id': identity})['undo_until_ms'], deadline)
        written = self.post('Another reader’s later contribution', actor='agent-b')
        self.now = deadline - 1
        undone = self.undo(identity, op='undo-one')
        self.committed(undone)
        self.assertEqual(self.undo(identity, op='undo-one'), undone)
        self.assertEqual(self.sql('SELECT enabled FROM actors WHERE id=?', (agent,)), [(1,)])
        self.assertEqual(self.sql("SELECT coordinator_id FROM workspaces WHERE id='w1'"), [(agent,)])
        self.assertEqual(self.sql("SELECT active,epoch FROM topic_participants WHERE topic_id='t1' AND actor_id=?", (agent,)), [(1, 1)])
        self.assertEqual(self.sql('SELECT state,retirement_id FROM deliveries WHERE recipient_id=? AND message_id=?',
                                  (agent, incoming)), [('pending', None)])
        self.assertEqual(self.sql('SELECT state FROM deliveries WHERE recipient_id=? AND message_id=?',
                                  (agent, held)), [('held',)])
        self.assertEqual(self.sql("SELECT ask_message_id FROM topic_waiting WHERE topic_id='t1' AND actor_id=?",
                                  (agent,)), [(incoming,)])
        self.assertEqual(self.sql('SELECT body FROM messages WHERE id=?', (written,)), [('Another reader’s later contribution',)])
        self.assertEqual(self.sql("SELECT id FROM deliveries WHERE retirement_id=? AND state='retirement_held'", (identity,)), [])
        self.assertEqual(self.sql('SELECT * FROM hosted_seats WHERE agent_id=?', (agent,)), seat_before)
        self.assertEqual(self.store.view('owner', 'retirement', {'retirement_id': identity})['state'], 'undone')
        self.now = deadline
        self.assertIsNone(self.finalize(identity))

    def test_at_the_deadline_only_finalization_can_win_and_edit_still_holds_its_words(self):
        self.create_topic()
        agent = self.invite()
        plain = self.post('Public work', intent='tell', addressees=[agent])
        held = self.post('Wait for my Edit', intent='tell', addressees=[agent])
        self.committed(self.command('message.edit_open', {'holder': 'writer'}, {'message_id': held}))
        original_ask = self.post('Can you check this?', intent='ask', addressees=[agent])
        result = self.committed(self.handoff(agent))
        identity, deadline = result['retirement_id'], result['undo_until_ms']
        self.now = deadline
        self.refusal(self.undo(identity), 'RETIREMENT_UNDO_CLOSED')
        self.assertEqual(self.finalize(identity), {'asks': 1, 'lanes': 0, 'deliveries': 2})
        self.assertIsNone(self.finalize(identity))
        self.assertEqual(self.sql("SELECT message_id,state FROM deliveries WHERE recipient_id='agent-b' AND retirement_id=? ORDER BY seq",
                                  (identity,)), [(plain, 'pending'), (held, 'held')])
        self.assertEqual(self.sql('SELECT count(*) FROM messages WHERE intent=? AND id<>?', ('ask', original_ask)), [(1,)])
        self.assertEqual(self.store.view('owner', 'retirement', {'retirement_id': identity})['state'], 'finalized')
        self.committed(self.command('message.edit_close', {'holder': 'writer'}, {'message_id': held}))
        self.assertEqual(self.sql("SELECT state FROM deliveries WHERE recipient_id='agent-b' AND message_id=?", (held,)), [('pending',)])
        self.refusal(self.undo(identity, op='after-finalization'), 'RETIREMENT_UNDO_CLOSED')

    def test_an_agent_must_hand_on_its_owned_outcome(self):
        self.workspace()
        agent = self.invite()
        self.committed(self.command('workspace.create', {'id': 'agent-owned', 'title': 'A separate outcome'}, actor=agent))
        self.refusal(self.handoff(agent), 'AGENT_OWNS_OUTCOME')
        self.assertEqual(self.sql('SELECT id FROM retirements WHERE actor_id=?', (agent,)), [])
        self.assertEqual(self.sql('SELECT enabled FROM actors WHERE id=?', (agent,)), [(1,)])

    def test_undo_keeps_a_withdrawal_made_during_the_hold(self):
        self.create_topic()
        agent = self.invite()
        ask = self.post('Please check before we publish', intent='ask', addressees=[agent])
        identity = self.committed(self.handoff(agent))['retirement_id']
        self.committed(self.command('message.withdraw', target={'message_id': ask}))
        self.committed(self.undo(identity))
        self.assertEqual(self.sql('SELECT ask_message_id FROM topic_waiting WHERE actor_id=?', (agent,)), [])
        self.assertEqual(self.sql('SELECT message_id FROM message_withdrawals'), [(ask,)])

    def test_finalized_copies_stop_on_loss_of_outcome_access(self):
        self.create_topic()
        agent = self.invite()
        plain = self.post('Pending copy', intent='tell', addressees=[agent])
        held = self.post('Held copy', intent='tell', addressees=[agent])
        self.committed(self.command('message.edit_open', {'holder': 'writer'}, {'message_id': held}))
        result = self.committed(self.handoff(agent))
        identity = result['retirement_id']
        self.now = result['undo_until_ms']
        self.assertEqual(self.finalize(identity)['deliveries'], 2)
        self.sql("UPDATE topics SET creator_id='agent-b' WHERE id='t1'")
        self.committed(self.command('workspace.member_set', {'actor_id': 'agent-b', 'present': False},
                                    {'workspace_id': 'w1'}, {'workspace_revision': self.workspace_revision()}))
        self.committed(self.command('message.edit_close', {'holder': 'writer'}, {'message_id': held}))
        ids = self.sql('SELECT id,message_id,state FROM deliveries WHERE retirement_id=? AND recipient_id=? ORDER BY seq',
                       (identity, 'agent-b'))
        self.assertEqual([row[1:] for row in ids], [(plain, 'cancelled'), (held, 'cancelled')])
        for delivery_id, _, _ in ids:
            self.refusal(self.store.view('agent-b', 'delivery', {'delivery_id': delivery_id}), 'FORBIDDEN')
        self.assertFalse(self.store.view('agent-b', 'deliveries', {})['items'])

    def test_undo_does_not_reinstate_access_explicitly_removed_during_hold(self):
        self.workspace()
        agent = self.invite()
        self.store.register_actor('other-owner', 'human', 'Other owner')
        self.committed(self.command('workspace.create', {'id': 'elsewhere', 'title': 'Private work'}, actor='other-owner'))
        self.quiet_topic('private-work', workspace='elsewhere', owner='other-owner')
        self.participation(agent, True, topic='private-work', owner='other-owner')
        self.post('Waiting privately', actor='other-owner', topic='private-work', intent='ask', addressees=[agent])
        identity = self.committed(self.handoff(agent))['retirement_id']
        self.participation(agent, False, topic='private-work', owner='other-owner')
        self.committed(self.command('workspace.member_set', {'actor_id': agent, 'present': False},
                                    {'workspace_id': 'w1'}, {'workspace_revision': self.workspace_revision()}))
        self.committed(self.undo(identity))
        self.refusal(self.store.view(agent, 'topic', {'topic_id': 'private-work'}), 'FORBIDDEN')
        self.refusal(self.store.view(agent, 'workspace', {'workspace_id': 'w1'}), 'FORBIDDEN')
        self.assertEqual(self.sql('SELECT topic_id FROM topic_waiting WHERE actor_id=?', (agent,)), [])

    def participation(self, agent, present, *, topic='t1', owner='owner'):
        revision = self.store.view(owner, 'topic', {'topic_id': topic})['topic']['version']
        return self.command('participation.set', {'actor_id': agent, 'present': present},
                            {'topic_id': topic}, {'topic_revision': revision}, actor=owner)

    def test_undo_preserves_the_reserved_place_and_a_later_coordinator_choice(self):
        self.create_topic()
        agent = self.invite()
        self.committed(self.participation(agent, True))
        self.committed(self.command('workspace.coordinator_set', {'actor_id': agent},
                                    {'workspace_id': 'w1'}, {'workspace_revision': self.workspace_revision()}))
        count = self.sql("SELECT count(*) FROM topic_participants WHERE topic_id='t1' AND active=1")[0][0]
        identity = self.committed(self.handoff(agent))['retirement_id']
        with patch.dict('aim_next.retirement_undo.LIMITS', {'topic_participants': count}):
            self.store.register_actor('replacement', 'agent', 'Replacement')
            self.refusal(self.participation('replacement', True), 'TOO_MANY_PARTICIPANTS')
            self.committed(self.command('workspace.coordinator_set', {'actor_id': None},
                                        {'workspace_id': 'w1'}, {'workspace_revision': self.workspace_revision()}))
            self.committed(self.undo(identity))
        self.assertEqual(self.sql("SELECT active FROM topic_participants WHERE topic_id='t1' AND actor_id=?", (agent,)), [(1,)])
        self.assertEqual(self.sql("SELECT coordinator_id FROM workspaces WHERE id='w1'"), [(None,)])

    def test_undo_does_not_restore_a_coordinator_superseded_by_an_add_then_removal(self):
        self.create_topic()
        agent = self.invite()
        target = {'workspace_id': 'w1'}
        self.committed(self.command('workspace.coordinator_set', {'actor_id': agent},
                                    target, {'workspace_revision': self.workspace_revision()}))
        identity = self.committed(self.handoff(agent))['retirement_id']
        self.store.register_actor('replacement', 'agent', 'Replacement')
        for present in (True, False):
            self.committed(self.command('workspace.member_set', {'actor_id': 'replacement', 'present': present},
                                        target, {'workspace_revision': self.workspace_revision()}))
            self.assertEqual(self.sql("SELECT coordinator_id FROM workspaces WHERE id='w1'"),
                             [('replacement' if present else None,)])
        self.committed(self.undo(identity))
        self.assertIsNone(self.store.view('owner', 'conversation', target)['conversation']['coordinator'])

    def test_undo_restores_a_manual_wait_across_an_independent_rename(self):
        self.create_topic()
        agent = self.invite()
        for args in ({'state': 'waiting', 'waiting_on': [agent], 'note': 'Awaiting review'}, {'title': 'Updated title'}):
            revision = self.store.view('owner', 'topic', {'topic_id': 't1'})['topic']['version']
            self.committed(self.command('topic.update', args, {'topic_id': 't1'}, {'topic_revision': revision}))
            if 'state' in args:
                identity = self.committed(self.handoff(agent))['retirement_id']
        self.committed(self.undo(identity))
        topic = self.store.view('owner', 'topic', {'topic_id': 't1'})['topic']
        self.assertEqual((topic['title'], topic['state'], topic['state_note'], topic['waiting_on']),
                         ('Updated title', 'waiting', 'Awaiting review', [agent]))

    def test_undo_restores_a_coordinator_to_a_large_conversation(self):
        self.workspace()
        agent = self.invite()
        self.committed(self.command('workspace.coordinator_set', {'actor_id': agent},
                                    {'workspace_id': 'w1'}, {'workspace_revision': self.workspace_revision()}))
        # Conversations have the team limit. Lower the ordinary topic limit
        # for this test so the difference is visible with one extra teammate.
        self.store.register_actor('team-reader', 'human', 'Team reader')
        self.committed(self.command('workspace.member_set', {'actor_id': 'team-reader', 'present': True},
                                    {'workspace_id': 'w1'}, {'workspace_revision': self.workspace_revision()}))
        conversation = self.store.view('owner', 'conversation', {'workspace_id': 'w1'})['conversation']['topic_id']
        identity = self.committed(self.handoff(agent))['retirement_id']
        with patch.dict('aim_next.retirement_undo.LIMITS', {'topic_participants': 1}):
            self.committed(self.undo(identity))
        self.assertEqual(self.sql('SELECT active FROM topic_participants WHERE topic_id=? AND actor_id=?',
                                  (conversation, agent)), [(1,)])

    def test_one_retirement_undo_cannot_erase_another_retirements_handoff(self):
        self.create_topic()
        first = self.invite(name='First reviewer')
        later = self.invite(name='Second reviewer')
        # Give the undoable retirement the later deadline, so the other one
        # can be finalized while its copy is still staged.
        original = self.post('Shared review', intent='tell', addressees=[first, later])
        self.now += 1
        one = self.committed(self.handoff(first))
        self.now -= 1
        two = self.committed(self.handoff(later))
        self.assertEqual((one['deliveries_staged'], two['deliveries_staged']), (1, 0))
        self.now = two['undo_until_ms']
        self.assertEqual(self.finalize(two['retirement_id'])['deliveries'], 1)
        self.committed(self.undo(one['retirement_id']))
        self.assertEqual(self.sql("SELECT state,retirement_id FROM deliveries WHERE recipient_id='agent-b' AND message_id=?",
                                  (original,)), [('pending', two['retirement_id'])])

    def test_undo_restores_one_manual_wait_when_a_second_retirement_cleared_the_topic(self):
        self.create_topic()
        first = self.invite(name='First reviewer')
        later = self.invite(name='Second reviewer')
        revision = self.store.view('owner', 'topic', {'topic_id': 't1'})['topic']['version']
        self.committed(self.command('topic.update', {'state': 'waiting', 'waiting_on': [first, later], 'note': 'Review'},
                                    {'topic_id': 't1'}, {'topic_revision': revision}))
        one = self.committed(self.handoff(first))
        two = self.committed(self.handoff(later))
        self.committed(self.undo(one['retirement_id']))
        self.now = two['undo_until_ms']
        self.finalize(two['retirement_id'])
        topic = self.store.view('owner', 'topic', {'topic_id': 't1'})['topic']
        self.assertEqual((topic['state'], topic['state_note'], topic['waiting_on']), ('waiting', 'Review', [first]))

    def test_finalizing_recreates_a_copy_released_by_an_earlier_undo(self):
        self.create_topic()
        first = self.invite(name='First recipient')
        later = self.invite(name='Second recipient')
        original = self.post('Shared obligation', intent='tell', addressees=[first, later])
        one = self.committed(self.handoff(first))
        two = self.committed(self.handoff(later))
        self.committed(self.undo(one['retirement_id']))
        self.now = two['undo_until_ms']
        self.assertEqual(self.finalize(two['retirement_id'])['deliveries'], 1)
        self.assertEqual(self.sql("SELECT state FROM deliveries WHERE recipient_id='agent-b' AND message_id=?", (original,)), [('pending',)])
