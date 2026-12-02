from __future__ import annotations

import unittest

import test_retire_agent_284 as base


class RetirementMessageCase(unittest.TestCase):
    setUp = base.RetireCase.setUp
    command = base.RetireCase.command
    create_topic = base.RetireCase.create_topic
    workspace = base.RetireCase.workspace
    save_draft = base.RetireCase.save_draft
    prepare = base.RetireCase.prepare
    sql = base.RetireCase.sql
    committed = base.RetireCase.committed
    refusal = base.RetireCase.refusal
    workspace_revision = base.RetireCase.workspace_revision
    invite = base.RetireCase.invite
    post = base.RetireCase.post

    def handoff(self, agent, successor='agent-b'):
        return self.command('agent.retire', {'handoff_to': successor}, {'actor_id': agent})

    def staged(self, retirement_id):
        return self.sql("SELECT id,message_id,recipient_id,revision FROM deliveries "
                        "WHERE retirement_id=? AND state='retirement_held' ORDER BY seq", (retirement_id,))

    def quiet_topic(self, topic, *, workspace='w1', owner='owner'):
        opening = 'opening-' + topic
        self.committed(self.command('opening.save', {
            'workspace_id': workspace, 'topic_id': topic, 'title': 'Destination ' + topic,
            'participants': [], 'body': '', 'attachments': [],
        }, {'opening_id': opening}, {'opening_revision': 0}, actor=owner))
        self.committed(self.command('opening.publish', target={'opening_id': opening},
                                    expected={'opening_revision': 1}, actor=owner))

    def test_readable_messages_stage_once_and_remain_invisible_during_edit_release(self):
        self.create_topic()
        agent = self.invite()
        direct = self.post('A handoff', intent='tell', addressees=[agent])
        duplicate = self.post('Already told both', intent='tell', addressees=[agent, 'agent-b'])
        waiting = self.post('Still in Edit', intent='tell', addressees=[agent])
        self.committed(self.command('message.edit_open', {'holder': 'writer'}, {'message_id': waiting}))
        before = self.sql("SELECT * FROM recipient_schedule WHERE recipient_id='agent-b'")
        inbox = self.store.view('agent-b', 'deliveries', {})['items']

        saved = self.committed(self.handoff(agent))
        identity = saved['retirement_id']
        self.assertEqual(saved['deliveries_staged'], 2)
        rows = self.staged(identity)
        self.assertEqual([row[1:] for row in rows], [(direct, 'agent-b', 1), (waiting, 'agent-b', 1)])
        self.assertEqual(self.sql('SELECT handoff_to FROM retirements WHERE id=?', (identity,)), [('agent-b',)])
        self.assertEqual(self.sql('SELECT count(*) FROM deliveries WHERE message_id=? AND recipient_id=?',
                                  (duplicate, 'agent-b')), [(1,)])
        self.assertEqual(self.sql("SELECT * FROM recipient_schedule WHERE recipient_id='agent-b'"), before)
        self.assertEqual(self.store.view('agent-b', 'deliveries', {})['items'], inbox)
        self.refusal(self.store.view('agent-b', 'delivery', {'delivery_id': rows[0][0]}), 'FORBIDDEN')
        no_ack = self.committed(self.command('delivery.ack', target={'delivery_id': rows[0][0]}, actor='agent-b'))
        self.assertFalse(no_ack['acknowledged'])
        self.committed(self.command('message.edit_close', {'holder': 'writer'}, {'message_id': waiting}))
        self.assertEqual(self.staged(identity), rows)

    def test_private_sources_bound_receipts_and_old_addressed_asks_close_locally(self):
        self.create_topic()
        agent = self.invite()
        secret = self.post('Between us', whisper=True, addressees=[agent])
        incoming = self.post('Can you review?', intent='ask', addressees=[agent])
        authored = self.post('An update to request', actor=agent)
        self.committed(self.command('message.refresh', target={'message_id': authored}, expected={'message_revision': 1}))
        asked = self.post('Ready for review?', actor=agent, intent='ask', addressees=['owner'], ask_wait={
            'root_id': None, 'cover_revision': 0,
            'questions': [{'actor_id': 'owner', 'text': 'Ready for review?', 'options': [], 'default': None,
                           'reason': 'This fixture needs a factual answer'}]})
        self.committed(self.command('message.thumb', {'thumbed': True}, {'message_id': asked}, {'thumb_revision': 0}))

        self.store.register_actor('outside-owner', 'human', 'Outside owner')
        self.committed(self.command('workspace.create', {'id': 'elsewhere', 'title': 'Private work'},
                                    actor='outside-owner'))
        self.quiet_topic('separate', workspace='elsewhere', owner='outside-owner')
        # The creator keeps topic access after leaving its outcome and
        # subscription. The successor has no existing delivery to dedupe.
        self.sql("UPDATE topics SET creator_id='agent-b' WHERE id='separate'")
        version = self.store.view('outside-owner', 'topic', {'topic_id': 'separate'})['topic']['version']
        self.committed(self.command('participation.set', {'actor_id': agent, 'present': True},
                                    {'topic_id': 'separate'}, {'topic_revision': version}, actor='outside-owner'))
        source = self.post('Topic access alone', actor='outside-owner', topic='separate', intent='tell', addressees=[agent])
        self.assertIn('topic', self.store.view('agent-b', 'topic', {'topic_id': 'separate'}))
        self.refusal(self.store.view('agent-b', 'workspace', {'workspace_id': 'elsewhere'}), 'FORBIDDEN')
        self.assertEqual(self.sql("SELECT id FROM deliveries WHERE message_id=? AND recipient_id='agent-b'", (source,)), [])

        retirement = self.committed(self.handoff(agent))['retirement_id']
        self.assertEqual(self.staged(retirement), [])
        closed = self.sql("SELECT message_id,request_id,answer_id FROM deliveries WHERE recipient_id=? AND retirement_id=?",
                          (agent, retirement))
        self.assertTrue(any(request_id is not None for _, request_id, _ in closed))
        self.assertTrue(any(answer_id is not None for _, _, answer_id in closed))
        self.assertTrue({secret, incoming, source} <= {message_id for message_id, _, _ in closed})

    def test_ineligible_successor_leaves_the_retirement_untouched(self):
        self.workspace()
        agent = self.invite()
        self.refusal(self.handoff(agent, successor='owner'), 'INVALID_RECIPIENT')
        self.refusal(self.handoff(agent, successor=agent), 'INVALID_RECIPIENT')
        self.assertEqual(self.sql('SELECT id FROM retirements'), [])
        self.assertEqual(self.sql('SELECT enabled FROM actors WHERE id=?', (agent,)), [(1,)])

    def test_dossier_moves_keep_staged_delivery_ids_out_of_recipient_changes(self):
        self.create_topic()
        self.quiet_topic('destination')
        agent = self.invite()
        revision = self.store.view('owner', 'topic', {'topic_id': 't1'})['topic']['version']
        self.committed(self.command('participation.set', {'actor_id': agent, 'present': True},
                                    {'topic_id': 't1'}, {'topic_revision': revision}))
        source = self.post('Work from the retired agent’s subscription')
        identity = self.committed(self.handoff(agent))['retirement_id']
        delivery = self.staged(identity)[0][0]
        cursor = self.sql('SELECT max(seq) FROM changes')[0][0]
        self.committed(self.command('stack.move', {'topic_id': 'destination'}, {'message_id': source},
                                    {'source_topic_id': 't1', 'move_revision': 0}))
        self.assertEqual(self.sql('SELECT topic_id,state FROM deliveries WHERE id=?', (delivery,)),
                         [('destination', 'retirement_held')])
        self.assertEqual(self.sql("SELECT 1 FROM changes WHERE seq>? AND scope_kind='actor' AND scope_id='agent-b' "
                                  "AND resource_kind='delivery' AND resource_id=?", (cursor, delivery)), [])
        self.refusal(self.store.view('agent-b', 'delivery', {'delivery_id': delivery}), 'FORBIDDEN')
