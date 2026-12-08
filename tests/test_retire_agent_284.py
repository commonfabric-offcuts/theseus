from __future__ import annotations

import json
import unittest

from aim_next import owner_signal
import test_store as fixture


class RetireCase(unittest.TestCase):
    setUp = fixture.StoreCase.setUp
    command = fixture.StoreCase.command
    create_topic = fixture.StoreCase.create_topic
    workspace = fixture.StoreCase.workspace
    save_draft = fixture.StoreCase.save_draft
    prepare = fixture.StoreCase.prepare
    sql = fixture.StoreCase.sql

    def committed(self, receipt):
        self.assertEqual(receipt.get('status'), 'committed', receipt)
        return receipt['result']

    def refusal(self, result, code):
        self.assertEqual((result.get('error') or {}).get('code'), code, result)

    def workspace_revision(self, actor='owner', workspace='w1'):
        return self.store.view(actor, 'workspace', {'workspace_id': workspace})['workspace']['version']

    def invite(self, actor='owner', workspace='w1', name='Retiring agent'):
        return self.committed(self.command('workspace.agent_invite', {'name': name, 'harness': 'codex'},
                              {'workspace_id': workspace}, {'workspace_revision': self.workspace_revision(actor, workspace)},
                              actor=actor))['agent']['id']

    def retire(self, agent, actor='owner', op=None):
        return self.command('agent.retire', target={'actor_id': agent}, actor=actor, op=op)

    def post(self, body, *, actor='owner', topic='t1', **args):
        return self.committed(self.command('message.post', dict(args, body=body),
                              {'topic_id': topic}, actor=actor))['message_id']

    def test_retirement_has_one_receipt_and_settles_pending_held_and_creator_waits(self):
        self.create_topic()
        agent = self.invite()
        self.committed(self.command('workspace.coordinator_set', {'actor_id': agent},
                                    {'workspace_id': 'w1'}, {'workspace_revision': self.workspace_revision()}))
        topic = self.store.view('owner', 'topic', {'topic_id': 't1'})['topic']
        self.committed(self.command('participation.set', {'actor_id': agent, 'present': True},
                                    {'topic_id': 't1'}, {'topic_revision': topic['version']}))
        # Exercise READABLE's permanent creator grant independently of live membership.
        self.sql("UPDATE topics SET creator_id=? WHERE id='t1'", (agent,))
        waiting = self.post('Check the next build', intent='ask', addressees=[agent, 'agent-b'])
        held = self.post('Keep the other copy on hold', intent='tell', addressees=[agent])
        self.committed(self.command('message.edit_open', {'holder': 'test-device'}, {'message_id': held}))
        authored = self.post('A public source for an explicit owner wait', actor=agent)
        self.store.register_actor('tony', 'human', 'Reserved human')
        self.sql('INSERT INTO metadata(key,value) VALUES (?,?)',
                 (owner_signal.WAIT_SOURCE + 't1', json.dumps({'message_id': authored, 'generated': False})))
        self.sql("INSERT INTO topic_waiting(topic_id,actor_id,state_ms,archived,said) VALUES ('t1','tony',1,0,1)")
        self.assertEqual(self.sql("SELECT state FROM deliveries WHERE message_id=? AND recipient_id=?", (held, agent)), [('held',)])
        self.assertTrue(self.sql("SELECT 1 FROM topic_waiting WHERE topic_id='t1' AND actor_id=?", (agent,)))

        answer = self.retire(agent, op='retire-once')
        saved = self.committed(answer)
        identity = saved['retirement_id']
        self.assertEqual(self.retire(agent, op='retire-once'), answer)
        self.assertEqual(self.sql('SELECT id,actor_id,retired_by,scope FROM retirements'),
                         [(identity, agent, 'owner', 'instance')])
        self.assertEqual(self.sql('SELECT enabled FROM actors WHERE id=?', (agent,)), [(0,)])
        self.refusal(self.store.view(agent, 'deliveries', {}), 'INVALID_ACTOR')
        self.refusal(self.command('message.post', {'body': 'No longer authorised'}, {'topic_id': 't1'}, actor=agent), 'INVALID_ACTOR')
        self.assertEqual(self.sql("SELECT coordinator_id FROM workspaces WHERE id='w1'"), [(None,)])
        self.assertEqual(self.sql('SELECT workspace_id FROM workspace_members WHERE actor_id=?', (agent,)), [])
        self.assertEqual(self.sql("SELECT active,epoch FROM topic_participants WHERE topic_id='t1' AND actor_id=?", (agent,)), [(0, 2)])
        self.assertEqual(self.sql("SELECT actor_id,said FROM topic_waiting WHERE topic_id='t1' ORDER BY actor_id"),
                         [('agent-b', 0)])
        self.assertEqual(self.sql('SELECT value FROM metadata WHERE key=?', (owner_signal.WAIT_SOURCE + 't1',)), [])
        revision = self.store.view('owner', 'topic', {'topic_id': 't1'})['topic']['version']
        self.refusal(self.command('topic.update', {'state': 'waiting', 'waiting_on': [agent]},
                                  {'topic_id': 't1'}, {'topic_revision': revision}), 'INVALID_RECIPIENT')
        self.assertEqual(self.sql('SELECT state,retirement_id FROM deliveries WHERE message_id=? AND recipient_id=?',
                                  (waiting, agent)), [('retired_pending', identity)])
        self.assertEqual(self.sql('SELECT state,retirement_id FROM deliveries WHERE message_id=? AND recipient_id=?',
                                  (held, agent)), [('retired_held', identity)])
        self.assertEqual(self.sql('SELECT enabled,pending_count,next_due_ms,retry_count FROM recipient_schedule WHERE recipient_id=?',
                                  (agent,)), [(0, 0, None, 0)])
        self.assertEqual(self.sql('SELECT sum(pending_count),count(first_pending_seq) FROM delivery_groups WHERE recipient_id=?',
                                  (agent,)), [(0, 0)])
        self.assertEqual(self.sql("SELECT state,retirement_id FROM deliveries WHERE message_id=? AND recipient_id='agent-b'",
                                  (waiting,)), [('pending', None)])
        self.committed(self.command('message.edit_close', {'holder': 'test-device'}, {'message_id': held}))
        self.assertEqual(self.sql('SELECT state FROM deliveries WHERE message_id=? AND recipient_id=?',
                                  (held, agent)), [('retired_held',)])

    def test_recorded_owner_retires_agent_across_other_owners_teams(self):
        self.workspace()
        agent = self.invite()
        self.store.register_actor('outside-owner', 'human', 'Outside owner')
        self.committed(self.command('workspace.create', {'id': 'other', 'title': 'Other work', 'team': [agent]},
                                    actor='outside-owner'))
        self.refusal(self.retire(agent, 'outside-owner'), 'FORBIDDEN')
        self.assertEqual(self.sql('SELECT enabled FROM actors WHERE id=?', (agent,)), [(1,)])
        self.assertEqual(self.sql('SELECT id FROM retirements'), [])
        self.assertEqual(self.sql('SELECT workspace_id FROM workspace_members WHERE actor_id=? ORDER BY workspace_id',
                                  (agent,)), [('other',), ('w1',)])

        self.committed(self.retire(agent))
        self.assertEqual(self.sql('SELECT enabled FROM actors WHERE id=?', (agent,)), [(0,)])
        self.assertEqual(self.sql('SELECT workspace_id FROM workspace_members WHERE actor_id=?', (agent,)), [])

    def test_an_agent_inviter_has_no_retirement_authority_and_fixed_routes_are_protected(self):
        self.store.register_actor('tony', 'human', 'Reserved owner')
        self.store.register_actor('build-master', 'agent', 'Agent without a release role')
        self.store.register_actor('release-reader', 'agent', 'Recorded release reviewer')
        self.committed(self.command('workspace.create', {'id': 'fallback', 'title': 'Fallback ownership',
                                    'team': ['agent-a', 'release-reader', 'build-master'],
                                    'coordinator': 'agent-a'}, actor='tony'))
        self.committed(self.command('pipeline.configure', {'enabled': True, 'ships_in_releases': True},
                                    {'workspace_id': 'fallback'}, {'pipeline_revision': 0}, actor='tony'))
        target = {'actor_id': 'release-reader'}
        self.committed(self.command('agent_roles.set', {'roles': ['audit']}, target,
                                    {'role_revision': 0}, actor='tony'))
        guest = self.invite('agent-a', 'fallback', 'Guest')
        self.refusal(self.retire(guest, 'agent-a'), 'FORBIDDEN')
        self.committed(self.retire(guest, 'tony'))
        self.committed(self.retire('build-master', 'tony'))
        self.refusal(self.retire('release-reader', 'tony'), 'AGENT_HAS_FIXED_ROUTE')
        self.committed(self.command('agent_roles.set', {'roles': []}, target,
                                    {'role_revision': 1}, actor='tony'))
        self.committed(self.retire('release-reader', 'tony'))

    def test_conversation_keeps_other_ask_and_original_message(self):
        self.workspace()
        agent = self.invite()
        conversation = self.store.view('owner', 'conversation', {'workspace_id': 'w1'})['conversation']['topic_id']
        requested = self.post('Can you check this?', topic=conversation, intent='ask', addressees=[agent, 'agent-b'])
        self.assertEqual(self.sql('SELECT actor_id FROM conversation_waits WHERE ask_id=? ORDER BY actor_id',
                                  (requested,)), sorted([('agent-b',), (agent,)]))
        self.committed(self.retire(agent))
        self.assertEqual(self.sql('SELECT actor_id FROM conversation_waits WHERE ask_id=?', (requested,)), [('agent-b',)])
        self.assertEqual(self.sql('SELECT actor_id FROM topic_waiting WHERE topic_id=?', (conversation,)), [('agent-b',)])
        self.assertEqual(self.sql('SELECT body FROM messages WHERE id=?', (requested,)), [('Can you check this?',)])

    def test_hosted_owner_retires_on_its_archived_team(self):
        self.workspace()
        agent = self.committed(self.command('workspace.hosted_seat_add',
                               {'name': 'Hosted agent', 'role': 'Build only'}, {'workspace_id': 'w1'},
                               {'workspace_revision': self.workspace_revision()}))['agent']['id']
        self.store.register_actor('tony', 'human', 'Reserved human')
        self.refusal(self.retire(agent, 'tony'), 'FORBIDDEN')
        self.committed(self.command('outcome.end_set', {'state': 'archived'}, {'workspace_id': 'w1'},
                                    {'workspace_revision': self.workspace_revision()}))
        self.committed(self.retire(agent))
        self.assertEqual(self.sql('SELECT enabled FROM actors WHERE id=?', (agent,)), [(0,)])
        self.assertEqual(self.sql("SELECT state,end_state FROM hosted_seats WHERE agent_id=?", (agent,)), [('pending', None)])

    def test_cancelled_subscription_delivery_is_outside_retirement(self):
        self.create_topic()
        agent = self.invite()
        for present in (True, False):
            revision = self.store.view('owner', 'topic', {'topic_id': 't1'})['topic']['version']
            self.committed(self.command('participation.set', {'actor_id': agent, 'present': present},
                                        {'topic_id': 't1'}, {'topic_revision': revision}))
            if present:
                former = self.post('A message in the former subscription')
        direct = self.post('Work still waiting', intent='tell', addressees=[agent])
        identity = self.committed(self.retire(agent))['retirement_id']
        self.assertEqual(self.sql('SELECT d.state,d.retirement_id,g.active FROM deliveries d '
                                  'JOIN delivery_groups g ON g.id=d.group_id WHERE d.message_id=? AND d.recipient_id=?',
                                  (former, agent)), [('pending', None, 0)])
        self.assertEqual(self.sql('SELECT state,retirement_id FROM deliveries WHERE message_id=? AND recipient_id=?',
                                  (direct, agent)), [('retired_pending', identity)])

    def test_owner_signal_moves_to_the_next_unrelated_ask(self):
        self.create_topic()
        agent = self.invite()
        self.store.register_actor('tony', 'human', 'Reserved human')
        self.committed(self.command('workspace.member_set', {'actor_id': 'tony', 'present': True}, {'workspace_id': 'w1'},
                                    {'workspace_revision': self.workspace_revision()}))
        first = self.post('Retiree question', actor=agent, intent='ask', addressees=['tony'], ask_wait={
            'root_id': None, 'cover_revision': 0,
            'questions': [{'actor_id': 'tony', 'text': 'Retiree question', 'options': [], 'default': None,
                           'reason': 'This fixture needs an answer in words'}]})
        second = self.post('Unrelated question', intent='ask', addressees=['tony'])
        self.sql('INSERT INTO metadata(key,value) VALUES (?,?)',
                  (owner_signal.WAIT_SOURCE + 't1', json.dumps({'message_id': first, 'generated': False})))
        self.sql("UPDATE topic_waiting SET said=1 WHERE topic_id='t1' AND actor_id='tony'")
        self.committed(self.retire(agent))
        self.assertEqual(self.sql("SELECT ask_message_id,said FROM topic_waiting WHERE topic_id='t1' AND actor_id='tony'"),
                         [(second, 0)])
        status = self.store.view('tony', 'topic', {'topic_id': 't1'})['topic']
        self.assertEqual([ask['message_id'] for ask in status['asks']], [second])
        self.assertEqual(self.sql("SELECT active FROM ask_cover_links WHERE ask_id=? AND actor_id='tony'", (first,)),
                         [(0,)])

    def test_live_dispatch_refuses_without_revoking_the_runner_claim(self):
        self.create_topic()
        agent = self.invite()
        self.post('Pending work', intent='tell', addressees=[agent])
        self.sql("UPDATE recipient_schedule SET claim_token='known-claim',claim_until_ms=9223372036854775807 "
                 "WHERE recipient_id=?", (agent,))
        result = self.retire(agent, op='retire-after-claim')
        self.refusal(result, 'AGENT_BUSY')
        self.assertFalse(result['recorded'])
        self.assertEqual(self.sql('SELECT claim_token,pending_count FROM recipient_schedule WHERE recipient_id=?',
                                  (agent,)), [('known-claim', 1)])
        self.assertEqual(self.sql('SELECT id FROM retirements'), [])
        self.sql("UPDATE recipient_schedule SET claim_token=NULL,claim_until_ms=NULL WHERE recipient_id=?", (agent,))
        self.committed(self.retire(agent, op='retire-after-claim'))

    def test_retirement_cover_updates_do_not_tell_the_owner_about_a_private_topic(self):
        self.workspace()
        agent = self.invite()
        self.store.register_actor('outside-owner', 'human', 'Outside owner')
        self.store.register_actor('tony', 'human', 'Reserved human')
        self.committed(self.command('workspace.create', {'id': 'private', 'title': 'Private work', 'team': ['tony']},
                                    actor='outside-owner'))
        self.sql("INSERT INTO topics(id,workspace_id,title,creator_id,version) "
                 "VALUES ('private-topic','private','A separate topic','outside-owner',1)")
        self.committed(self.command('participation.set', {'actor_id': agent, 'present': True},
                                    {'topic_id': 'private-topic'}, {'topic_revision': 1}, actor='outside-owner'))
        self.refusal(self.store.view('owner', 'topic', {'topic_id': 'private-topic'}), 'FORBIDDEN')
        source = self.post('Private ask', actor=agent, topic='private-topic', intent='ask', addressees=['tony'], ask_wait={
            'root_id': None, 'cover_revision': 0,
            'questions': [{'actor_id': 'tony', 'text': 'Private ask', 'options': [], 'default': None,
                           'reason': 'Await a factual answer from the participant'}]})
        self.sql('INSERT INTO metadata(key,value) VALUES (?,?)',
                 (owner_signal.WAIT_SOURCE + 'private-topic', json.dumps({'message_id': source, 'generated': False})))
        cursor = self.sql('SELECT max(seq) FROM changes')[0][0]
        self.committed(self.retire(agent))
        self.assertEqual(self.sql('SELECT active FROM ask_cover_links WHERE ask_id=?', (source,)), [(0,)])
        self.assertEqual(self.sql("SELECT 1 FROM changes WHERE seq>? AND scope_kind='actor' AND scope_id='owner' "
                                  "AND resource_id='private-topic'", (cursor,)), [])
        self.assertTrue(self.sql("SELECT 1 FROM changes WHERE seq>? AND scope_kind='actor' AND scope_id='tony' "
                                 "AND resource_id='private-topic' AND resource_kind='acts'", (cursor,)))

    def test_late_answer_keeps_its_receipt_without_reopening_the_retired_inbox(self):
        self.create_topic()
        agent = self.invite()
        self.post('Work for this agent', intent='tell', addressees=[agent])
        asked = self.post('Can I use the review copy?', actor=agent, intent='ask', addressees=['owner'], ask_wait={
            'root_id': None, 'cover_revision': 0,
            'questions': [{'actor_id': 'owner', 'text': 'Can I use the review copy?', 'options': [], 'default': None,
                           'reason': 'The fixture can be answered with a thumbs-up'}]})
        self.committed(self.retire(agent))
        self.committed(self.command('message.thumb', {'thumbed': True}, {'message_id': asked}, {'thumb_revision': 0}))
        self.assertEqual(self.sql("SELECT value FROM answer_receipts WHERE message_id=?", (asked,)), [('yes',)])
        self.assertEqual(self.sql("SELECT id FROM deliveries WHERE recipient_id=? AND state='pending'", (agent,)), [])
        self.assertEqual(self.sql("SELECT pending_count,next_due_ms FROM recipient_schedule WHERE recipient_id=?",
                                  (agent,)), [(0, None)])
