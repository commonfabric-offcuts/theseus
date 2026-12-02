from __future__ import annotations

import unittest
from unittest.mock import patch

from aim_next import delegation
import test_store


class DelegatedPost(unittest.TestCase):
    setUp_store = test_store.StoreCase.setUp
    command = test_store.StoreCase.command
    workspace = test_store.StoreCase.workspace
    sql = test_store.StoreCase.sql

    def setUp(self):
        self.setUp_store()
        self.workspace()
        self.create_topic('w1', 't1')
        self.commit(self.command('workspace.create', {'id': 'w2', 'title': 'Other', 'team': ['agent-a', 'agent-b']}))
        self.create_topic('w2', 't2')

    def create_topic(self, workspace, topic):
        self.commit(self.command('opening.save', {'workspace_id': workspace, 'topic_id': topic, 'title': topic, 'body': 'Opening', 'attachments': [], 'participants': []},
                                 {'opening_id': 'opening-' + topic}, {'opening_revision': 0}))
        self.commit(self.command('opening.publish', {}, {'opening_id': 'opening-' + topic}, {'opening_revision': 1}))

    def commit(self, receipt):
        self.assertEqual(receipt['status'], 'committed', receipt)
        return receipt['result']

    def error(self, answer, code):
        self.assertEqual(answer.get('error', {}).get('code'), code, answer)

    def grant(self, present=True, actor='owner', writer='agent-a'):
        return self.command('workspace.delegation_set', {'writer_id': writer, 'present': present}, {'workspace_id': 'w1'}, actor=actor)

    def request(self, operation, kind='message.post', topic='t1', **args):
        return {'v': 1, 'instance_id': 'test-instance', 'operation_id': operation, 'kind': kind,
                'for_actor': 'owner', 'for_workspace': 'w2' if topic == 't2' else 'w1', 'target': {'topic_id': topic}, 'expected': {'authority': self.pin}, 'args': args}

    def test_switch_holds_the_write_until_the_activation_slice(self):
        self.commit(self.grant())
        with patch.object(delegation, 'ENABLED', False):
            self.error(self.store.command('agent-a', self.request('off', body='Kept unsent')), 'DELEGATION_DISABLED')
        self.assertEqual(self.sql("SELECT id FROM operations WHERE id='off'"), [])

    @patch.object(delegation, 'ENABLED', True)
    def test_persisted_author_and_writer_survive_revocation(self):
        self.error(self.grant(actor='agent-b'), 'FORBIDDEN')
        self.commit(self.grant())
        request = self.request('delegated', body='Public update')
        receipt = self.store.command('agent-a', request)
        identity = self.commit(receipt)['message_id']
        self.commit(self.grant(False))
        self.assertEqual(self.store.command('agent-a', request), receipt)
        self.error(self.store.command('agent-b', request), 'DELEGATION_REQUIRED')
        self.error(self.store.command('agent-a', self.request('after', body='No longer authorized')), 'DELEGATION_REQUIRED')
        self.assertEqual(self.sql('SELECT author_id FROM messages WHERE id=?', (identity,)), [('owner',)])
        source = self.store.view('agent-b', 'source', {'kind': 'message', 'id': identity})
        self.assertEqual((source['author'], source['writer_id']), ('owner', 'agent-a'))
        page = self.store.view('agent-b', 'topic_messages', {'topic_id': 't1', 'message_ids': [identity]})
        self.assertEqual(page['items'][0]['writer_id'], 'agent-a')

    @patch.object(delegation, 'ENABLED', True)
    def test_actual_outcome_and_public_audience_bound_every_act(self):
        self.commit(self.grant())
        self.error(self.store.command('agent-a', self.request('wrong-outcome', topic='t2', body='Wrong outcome')), 'DELEGATION_REQUIRED')
        seat = self.request('seat', 'workspace.hosted_seat_end')
        seat['expected']['seat_revision'] = 1
        self.error(self.store.command('agent-a', seat), 'DELEGATION_SCOPE')
        self.error(self.store.command('agent-a', self.request('whisper', body='Private', whisper=True, addressees=['agent-b'])),
                   'DELEGATION_SCOPE')
        private = self.commit(self.command('message.post', {'body': 'A private topic note', 'whisper': True,
                                                          'addressees': ['agent-a']}, {'topic_id': 't1'}))['message_id']
        self.error(self.store.command('agent-a', self.request('private-parent', body='Public reply', reply_to=private,
                                                             reply_without_quote='Following up')), 'FORBIDDEN')
        self.error(self.store.command('agent-a', self.request('private-quote', body='Public quote',
                                                             quotes=[{'source': {'kind': 'message', 'id': private},
                                                                      'excerpt': 'A private topic note'}])), 'FORBIDDEN')
        self.assertEqual(self.sql("SELECT count(*) FROM messages WHERE author_id='owner' AND body LIKE 'Public %'"), [(0,)])

    @patch.object(delegation, 'ENABLED', True)
    def test_a_delegated_public_ask_keeps_writer_provenance_and_buttons(self):
        self.store.register_actor('other', 'human', 'Other person')
        workspace = self.store.view('owner', 'workspace', {'workspace_id': 'w1'})['workspace']
        self.commit(self.command('workspace.member_set', {'actor_id': 'other', 'present': True}, {'workspace_id': 'w1'},
                                 {'workspace_revision': workspace['version']}))
        self.commit(self.grant())
        receipt = self.store.command('agent-a', self.request('ask', body='Record the result?', intent='ask', addressees=['other'],
            ask_wait={'root_id': None, 'cover_revision': 0,
                      'questions': [{'actor_id': 'other', 'text': 'Record the result?', 'options': ['Yes', 'Later'],
                                     'default': 'Yes', 'reason': None}]}))
        identity = self.commit(receipt)['message_id']
        source = self.store.view('other', 'source', {'kind': 'message', 'id': identity})
        self.assertEqual((source['author'], source['writer_id']), ('owner', 'agent-a'))
        self.assertEqual(source['question']['choice_rows'][0]['options'], ['Yes', 'Later'])

    def test_closed_outcome_can_revoke_but_cannot_create_a_grant(self):
        self.commit(self.grant())
        workspace = self.store.view('owner', 'workspace', {'workspace_id': 'w1'})['workspace']
        self.commit(self.command('outcome.end_set', {'state': 'archived'}, {'workspace_id': 'w1'},
                                 {'workspace_revision': workspace['version']}))
        self.commit(self.grant(False))
        self.error(self.grant(), 'OUTCOME_ARCHIVED')
