from __future__ import annotations

import io
import json
from pathlib import Path
import unittest
from unittest.mock import patch

from aim_next import cli, delegation
from aim_next.profile import write_profile
import test_store


class DelegatedPost(unittest.TestCase):
    setUp_store = test_store.StoreCase.setUp
    command = test_store.StoreCase.command
    workspace = test_store.StoreCase.workspace
    sql = test_store.StoreCase.sql
    save_draft = test_store.StoreCase.save_draft
    prepare = test_store.StoreCase.prepare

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

    def grant(self, present=True, actor='owner', writer='agent-a', operation=None):
        return self.command('workspace.delegation_set', {'writer_id': writer, 'present': present},
                            {'workspace_id': 'w1'}, actor=actor, op=operation)

    def request(self, operation, kind='message.post', topic='t1', **args):
        return {'v': 1, 'instance_id': 'test-instance', 'operation_id': operation, 'kind': kind,
                'for_actor': 'owner', 'for_workspace': 'w2' if topic == 't2' else 'w1',
                'target': {'topic_id': topic}, 'expected': {'authority': self.pin}, 'args': args}

    def test_switch_holds_the_write_until_the_activation_slice(self):
        grant = self.grant(operation='grant-off')
        self.error(grant, 'DELEGATION_DISABLED')
        self.assertFalse(grant['recorded'])
        post = self.store.command('agent-a', self.request('off', body='Kept unsent'))
        self.error(post, 'DELEGATION_DISABLED')
        self.assertFalse(post['recorded'])
        self.assertEqual(self.sql('SELECT * FROM delegation_grants'), [])
        self.assertEqual(self.sql("SELECT id FROM operations WHERE id IN ('off', 'grant-off')"), [])

    def test_revocation_remains_available_with_delegation_disabled(self):
        with patch.object(delegation, 'ENABLED', True):
            self.commit(self.grant())
        self.commit(self.grant(False))
        self.assertEqual(self.sql('SELECT revoked_ms IS NOT NULL FROM delegation_grants'), [(1,)])

    @patch.object(delegation, 'ENABLED', False)
    def test_operator_posts_for_the_outcome_owner_until_the_owner_ends_it(self):
        for person in ('tony', 'another'):
            self.store.register_actor(person, 'human', person.title())
            for workspace in ('w1', 'w2'):
                revision = self.store.view('owner', 'workspace', {'workspace_id': workspace})['workspace']['version']
                self.commit(self.command('workspace.member_set', {'actor_id': person, 'present': True},
                                         {'workspace_id': workspace}, {'workspace_revision': revision}))
        scope = {'workspace_id': 'w1'}
        create = {'writer_id': 'tony', 'principal_id': 'owner', 'present': True}
        self.error(self.command('workspace.delegation_set', create, scope, actor='another'), 'FORBIDDEN')
        self.error(self.command('workspace.delegation_set', dict(create, principal_id='another'), scope, actor='tony'), 'FORBIDDEN')
        self.error(self.store.command('tony', self.request('before-grant', body='No grant')), 'DELEGATION_REQUIRED')
        self.commit(self.command('workspace.delegation_set', create, scope, actor='tony'))
        self.assertEqual(self.store.view('another', 'my_operator_grants', {})['items'], [])
        grant, = self.store.view('owner', 'my_operator_grants', {})['items']
        self.assertEqual((grant['workspace_id'], grant['writer_id']), ('w1', 'tony'))
        self.error(self.store.command('tony', self.request('wrong-topic', topic='t2', body='Wrong outcome')), 'DELEGATION_REQUIRED')
        prepare = self.request('prepare', 'submission.prepare', draft_id='draft', submission_id='prepared',
                               send_operation_id='prepared-send')
        prepare['expected']['draft_revision'] = 1
        self.error(self.store.command('tony', prepare), 'DELEGATION_SCOPE')

        request = self.request('operator-post', body='Public update from the operator')
        posted = self.store.command('tony', request)
        identity = self.commit(posted)['message_id']
        message = self.store.view('owner', 'source', {'kind': 'message', 'id': identity})
        self.assertEqual((message['writer_id'], message['author']), ('tony', 'owner'))
        self.assertEqual(self.sql('SELECT actor_id,writer_id FROM operations WHERE id=?',
                                  (delegation.storage_id('tony', 'operator-post'),)), [('owner', 'tony')])
        end = {'writer_id': 'tony', 'present': False, 'grant_seq': grant['seq']}
        self.commit(self.command('workspace.delegation_set', end, scope))
        self.assertEqual(self.store.view('owner', 'my_operator_grants', {})['items'], [])
        self.assertEqual(self.store.command('tony', request), posted)
        self.error(self.store.command('tony', self.request('after-end', body='Grant ended')), 'DELEGATION_REQUIRED')
        self.commit(self.command('workspace.delegation_set', create, scope, actor='tony'))
        self.error(self.command('workspace.delegation_set', end, scope), 'REVISION_CONFLICT')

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
        self.assertEqual(self.sql('SELECT author_id,writer_id FROM messages WHERE id=?', (identity,)),
                         [('owner', 'agent-a')])
        self.assertEqual(self.sql('SELECT actor_id,writer_id FROM operations WHERE id=?', (delegation.storage_id('agent-a', 'delegated'),)),
                         [('owner', 'agent-a')])
        self.assertEqual(self.sql("SELECT key FROM metadata WHERE key LIKE 'delegated-message-writer:%'"), [])
        source = self.store.view('agent-b', 'source', {'kind': 'message', 'id': identity})
        self.assertEqual((source['author'], source['writer_id']), ('owner', 'agent-a'))
        page = self.store.view('agent-b', 'topic_messages', {'topic_id': 't1', 'message_ids': [identity]})
        self.assertEqual(page['items'][0]['writer_id'], 'agent-a')

    @patch.object(delegation, 'ENABLED', True)
    def test_internal_link_checks_use_the_delegated_writer_kind(self):
        self.commit(self.grant())
        self.commit(self.command('workspace.create', {
            'id': 'w-restricted', 'title': 'Restricted links', 'team': ['agent-a'],
        }))
        self.create_topic('w-restricted', 't-restricted')
        words = '[Plan](?topic=t-restricted)'
        envelope = self.request('delegated-link', body=words, intent='tell', addressees=['agent-b'])
        result = self.store.command('agent-a', envelope)
        self.error(result, 'LINK_UNOPENABLE')
        self.assertIn('Recipient agent-b cannot open the destination', result['error']['message'])
        self.commit(self.command('message.post', {
            'body': words, 'intent': 'tell', 'addressees': ['agent-b'],
        }, {'topic_id': 't1'}))

    def test_direct_posts_keep_their_existing_attribution(self):
        identity = self.commit(self.command('message.post', {'body': 'Direct post'}, {'topic_id': 't1'}))['message_id']
        self.assertEqual(self.sql('SELECT author_id,writer_id FROM messages WHERE id=?', (identity,)), [('owner', None)])
        source = self.store.view('agent-b', 'source', {'kind': 'message', 'id': identity})
        page = self.store.view('agent-b', 'topic_messages', {'topic_id': 't1', 'message_ids': [identity]})
        self.assertNotIn('writer_id', source)
        self.assertNotIn('writer_id', page['items'][0])

    @patch.object(delegation, 'ENABLED', True)
    def test_cli_post_and_read_keep_the_bound_writer_and_person(self):
        self.commit(self.grant())
        root = Path(self.temp.name).resolve()
        profile = root / 'agent-a.json'
        write_profile(profile, str(self.path), 'test-instance', 'agent-a', binding=self.binding)
        outbox = root / 'outbox'
        common = ['--profile', str(profile), '--outbox', str(outbox)]
        output, errors = io.StringIO(), io.StringIO()
        code = cli.main(common + ['--for', 'owner', 'post', 't1', '--operation', 'delegated-cli', 'Public from CLI'],
                        stdin=io.BytesIO(), stdout=output, stderr=errors)
        self.assertEqual((code, errors.getvalue()), (0, ''))
        request = json.loads((outbox / 'delegated-cli.request.json').read_text())
        self.assertEqual((request['binding']['actor_id'], request['command']['for_actor']), ('agent-a', 'owner'))
        self.assertEqual(self.sql('SELECT author_id,writer_id FROM messages WHERE body=?', ('Public from CLI',)),
                         [('owner', 'agent-a')])
        output, errors = io.StringIO(), io.StringIO()
        code = cli.main(common + ['read', 't1'], stdin=io.BytesIO(), stdout=output, stderr=errors)
        self.assertEqual((code, errors.getvalue()), (0, ''))
        self.assertIn('agent-a for owner', output.getvalue())

    @patch.object(delegation, 'ENABLED', True)
    def test_prepared_send_remains_bound_to_its_original_actor_and_operation(self):
        self.commit(self.grant())
        self.commit(self.save_draft('draft', {'kind': 'topic', 'id': 't1'}, 't1', 'Saved by its author'))
        self.commit(self.prepare('draft', 't1', submission='prepared', send_op='reserved-send'))
        self.error(self.store.command('agent-a', self.request('reserved-send', 'message.send', submission_id='prepared')),
                   'FORBIDDEN')
        # The writer's delegated operation and the person's direct prepared send have distinct namespaces.
        self.commit(self.store.command('agent-a', self.request('reserved-send', body='A separate public post')))
        direct = self.command('message.send', {'submission_id': 'prepared'}, {'topic_id': 't1'}, op='reserved-send')
        identity = self.commit(direct)['message_id']
        self.assertEqual(self.sql('SELECT body,writer_id FROM messages WHERE id=?', (identity,)),
                         [('Saved by its author', None)])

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

    @patch.object(delegation, 'ENABLED', True)
    def test_closed_outcome_can_revoke_but_cannot_create_a_grant(self):
        self.commit(self.grant())
        workspace = self.store.view('owner', 'workspace', {'workspace_id': 'w1'})['workspace']
        self.commit(self.command('outcome.end_set', {'state': 'archived'}, {'workspace_id': 'w1'},
                                 {'workspace_revision': workspace['version']}))
        self.commit(self.grant(False))
        self.error(self.grant(), 'OUTCOME_ARCHIVED')
