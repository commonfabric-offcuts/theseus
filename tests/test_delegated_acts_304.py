from __future__ import annotations

import hashlib
import io
import json
import time
from types import SimpleNamespace
import uuid
from unittest.mock import patch

from aim_next import cli, delegation
from aim_next.hosted_cli import HostedCLI
from aim_next.profile import load_profile, write_profile
from aim_next.route_pins import HOSTED_KIND
from aim_next.contract import _json
from aim_next.validation import _command_envelope
import test_delegated_post_303 as posting
from test_wake_contract import own_cases


@own_cases
class DelegatedAct(posting.DelegatedPost):
    def allow(self, human='owner', writer='agent-a'):
        self.commit(self.grant(actor=human, writer=writer))

    def add_person(self):
        self.store.register_actor('other', 'human', 'Other person')
        revision = self.store.view('owner', 'workspace', {'workspace_id': 'w1'})['workspace']['version']
        self.commit(self.command('workspace.member_set', {'actor_id': 'other', 'present': True},
                                 {'workspace_id': 'w1'}, {'workspace_revision': revision}))

    def draft(self, person, key, topic='t1', **writing):
        self.commit(self.command('draft.save', {'source_ref': {'kind': 'topic', 'id': topic},
                                               'topic_id': topic, 'generation': 'g-' + key,
                                               'body': 'Frozen public words', 'divergence_reason': 'A separate fixture subject', **writing},
                                 {'draft_id': key}, {'draft_revision': 0}, actor=person))

    def pair(self, name='paired', draft='writer-draft'):
        prepare = self.request('prepare-' + name, 'submission.prepare', draft_id=draft,
                               submission_id=name, send_operation_id='send-' + name)
        prepare['expected']['draft_revision'] = 1
        return prepare, self.request('send-' + name, 'message.send', submission_id=name)

    @patch.object(delegation, 'ENABLED', True)
    def test_writers_cannot_probe_or_collide_with_the_persons_unrelated_operation_ids(self):
        self.allow()
        native = self.command('message.post', {'body': 'Direct act in another outcome'}, {'topic_id': 't2'},
                              op='shared-identity')
        self.commit(native)
        first = self.store.command('agent-a', self.request('shared-identity', body='Delegated act in the granted outcome'))
        self.commit(first)
        self.assertEqual(self.store.view('owner', 'operation', {'operation_id': 'shared-identity'}), native)
        self.assertEqual(self.store.command('agent-a', self.request('shared-identity', body='Delegated act in the granted outcome')), first)
        self.assertEqual(self.sql("SELECT count(*) FROM operations WHERE actor_id='owner' AND kind='message.post'"), [(2,)])

    @patch.object(delegation, 'ENABLED', True)
    def test_one_writer_operation_has_one_person_and_outcome_and_recovers_after_revocation(self):
        self.add_person()
        self.allow()
        self.allow('other')
        request = self.request('same-writer-operation', body='The original act')
        receipt = self.store.command('agent-a', request)
        self.commit(receipt)
        self.error(self.store.command('agent-a', dict(request, for_actor='other')), 'OPERATION_PAYLOAD_MISMATCH')
        self.error(self.store.command('agent-a', dict(request, for_workspace='w2')), 'OPERATION_PAYLOAD_MISMATCH')
        direct = {key: value for key, value in request.items() if key not in ('for_actor', 'for_workspace')}
        self.error(self.store.command('agent-a', direct), 'OPERATION_PAYLOAD_MISMATCH')
        self.commit(self.grant(False))
        lookup = {'operation_id': request['operation_id'], 'for_actor': 'owner', 'for_workspace': 'w1',
                  'expected_fingerprint': hashlib.sha256(_json(_command_envelope(request)).encode()).hexdigest()}
        self.assertEqual(self.store.view('agent-a', 'operation', lookup), receipt)
        self.assertEqual(self.store.view('agent-b', 'operation', lookup)['status'], 'unknown')
        self.assertEqual(self.store.view('agent-a', 'operation', dict(lookup, for_actor='other'))['status'], 'unknown')
        self.error(self.store.view('agent-a', 'operation', dict(lookup, expected_fingerprint='0' * 64)),
                   'OPERATION_PAYLOAD_MISMATCH')
        self.assertEqual(self.store.command('agent-a', request), receipt)

    @patch.object(delegation, 'ENABLED', True)
    def test_preparation_uses_writers_draft_and_send_binds_the_whole_pair(self):
        self.add_person()
        self.allow()
        self.allow('other')
        self.allow(writer='agent-b')
        self.draft('owner', 'owner-draft')
        invalid_prepare, _ = self.pair('owner-copy', 'owner-draft')
        self.error(self.store.command('agent-a', invalid_prepare), 'FORBIDDEN')
        self.store.register_actor('outside', 'human', 'Outside reader')
        self.draft('agent-a', 'writer-draft', body='Frozen public words @outside')
        prepare, send = self.pair()
        prepared = self.store.command('agent-a', prepare)
        self.commit(prepared)
        self.assertEqual(self.store.command('agent-a', prepare), prepared)
        self.assertEqual(self.sql("SELECT actor_id,revision FROM drafts ORDER BY actor_id"), [('agent-a', 2), ('owner', 1)])
        self.error(self.store.view('owner', 'submission', {'submission_id': 'paired'}), 'FORBIDDEN')
        frozen = self.store.view('agent-a', 'submission', {'submission_id': 'paired'})
        self.assertEqual((frozen['body'], frozen['send_receipt']), ('Frozen public words @outside', None))
        for actor, request, code in (
                ('owner', {k: v for k, v in send.items() if k not in ('for_actor', 'for_workspace')}, 'FORBIDDEN'),
                ('agent-b', send, 'FORBIDDEN'),
                ('agent-a', dict(send, for_actor='other'), 'OPERATION_PAYLOAD_MISMATCH'),
                ('agent-a', dict(send, operation_id='another-send'), 'FORBIDDEN'),
                ('agent-a', dict(send, target={'topic_id': 't2'}, for_workspace='w2'), 'OPERATION_PAYLOAD_MISMATCH'),
                ('agent-a', dict(send, args={'submission_id': 'uncaptured'}), 'OPERATION_PAYLOAD_MISMATCH')):
            with self.subTest(actor=actor, request=request):
                self.error(self.store.command(actor, request), code)
        receipt = self.store.command('agent-a', send)
        self.commit(receipt)
        self.assertEqual(self.store.command('agent-a', send), receipt)
        self.assertEqual(self.store.view('agent-a', 'submission', {'submission_id': 'paired'})['send_receipt'], receipt)
        self.assertEqual(self.store.view('agent-a', 'submissions', {'unsent': True})['items'], [])
        advisory = self.store.view('agent-a', 'submission_mention_reach', {'submission_id': 'paired'})
        self.assertEqual([entry['actor_id'] for entry in advisory['items']], ['outside'])
        self.assertEqual(self.sql("SELECT author_id,body FROM messages WHERE body='Frozen public words @outside'"),
                         [('owner', 'Frozen public words @outside')])

    @patch.object(delegation, 'ENABLED', True)
    def test_revoking_and_reissuing_a_grant_does_not_unseal_a_prepared_send(self):
        self.allow()
        self.draft('agent-a', 'writer-draft')
        prepare, send = self.pair()
        self.commit(self.store.command('agent-a', prepare))
        self.commit(self.grant(False))
        self.error(self.store.command('agent-a', send), 'DELEGATION_REQUIRED')
        self.allow()
        self.error(self.store.command('agent-a', send), 'DELEGATION_SCOPE')
        frozen = self.store.view('agent-a', 'submission', {'submission_id': 'paired'})
        self.assertEqual(frozen['body'], 'Frozen public words')
        self.assertEqual(self.sql("SELECT id FROM messages WHERE body='Frozen public words'"), [])

    def native_prepare(self, send, draft='native-draft', topic='t2'):
        return self.command('submission.prepare', {'draft_id': draft, 'submission_id': 'native',
                                                   'send_operation_id': send},
                            {'topic_id': topic}, {'draft_revision': 1}, actor='agent-a')

    def media_begin(self, publish):
        return self.command('media.begin', {'name': 'scratch.txt', 'size_bytes': 0, 'content_type': 'text/plain',
                                           'sha256': hashlib.sha256(b'').hexdigest(), 'publish_operation_id': publish},
                            {'media_id': 'scratch'}, {'media_revision': 0}, actor='agent-a')

    @patch.object(delegation, 'ENABLED', True)
    def test_native_prepare_and_media_keep_their_future_operations(self):
        self.allow()
        self.draft('agent-a', 'native-draft', topic='t2')
        self.draft('agent-a', 'writer-draft')
        self.commit(self.native_prepare('native-send'))
        self.commit(self.media_begin('publish-scratch'))
        for operation in ('native-send', 'publish-scratch'):
            prepare, _ = self.pair()
            prepare['args']['send_operation_id'] = operation
            self.error(self.store.command('agent-a', prepare), 'SEND_ID_UNAVAILABLE')
            self.error(self.store.command('agent-a', self.request(operation, body='Colliding delegated post')),
                       'OPERATION_PAYLOAD_MISMATCH')
        self.commit(self.command('message.send', {'submission_id': 'native'}, {'topic_id': 't2'},
                                 actor='agent-a', op='native-send'))

    @patch.object(delegation, 'ENABLED', True)
    def test_delegated_prepare_owns_future_operation_for_its_writer(self):
        self.allow()
        self.draft('agent-a', 'native-draft', topic='t2')
        self.draft('agent-a', 'writer-draft')
        prepare, send = self.pair()
        self.commit(self.store.command('agent-a', prepare))
        self.error(self.native_prepare(send['operation_id']), 'SEND_ID_UNAVAILABLE')
        self.error(self.media_begin(send['operation_id']), 'OPERATION_PAYLOAD_MISMATCH')
        self.commit(self.store.command('agent-a', send))

    @patch.object(delegation, 'ENABLED', True)
    def test_pipeline_actor_credit_writer_and_actual_piece_outcome(self):
        self.allow()
        self.commit(self.command('pipeline.configure', {'enabled': True}, {'workspace_id': 'w1'}))
        stages = [{'stage_id': 'build', 'name': 'Build'}, {'stage_id': 'review', 'name': 'Review'}]
        self.commit(self.command('pipeline.stages_set', {'stages': stages}, {'workspace_id': 'w1'},
                                 {'pipeline_revision': 1}))
        from test_build_topics import BuildTopicsCase
        self.committed = self.commit
        BuildTopicsCase.topic(self, 'work', 'A piece topic')
        item = self.request('file', 'pipeline.item_add', title='Fix role controls', section='now', size='medium',
                            sources=[{'note': 'Public fixture request'}])
        item['target'] = {'workspace_id': 'w1'}
        result = self.commit(self.store.command('agent-a', item))
        start = self.request('piece', 'pipeline.piece_start', numbers=[result['number']], stage_id='build', topic_id='work')
        start['target'] = {'workspace_id': 'w1'}
        piece = self.commit(self.store.command('agent-a', start))['piece_id']
        stage = self.request('cross-stage', 'pipeline.stage_enter', stage_id='review', left_outcome='passed')
        stage.update(target={'piece_id': piece}, for_workspace='w2')
        self.error(self.store.command('agent-a', stage), 'DELEGATION_SCOPE')
        stage.update(for_workspace='w1', operation_id='next-stage')
        self.commit(self.store.command('agent-a', stage))
        self.commit(self.grant(False))
        self.assertEqual(self.sql("SELECT by,writer_id FROM pipeline_events WHERE kind='added'"), [('owner', 'agent-a')])
        self.assertEqual(self.sql('SELECT entered_by,writer_id FROM pipeline_stage_entries ORDER BY seq'),
                         [('owner', 'agent-a'), ('owner', 'agent-a')])
        view = self.store.view('agent-b', 'pipeline', {'workspace_id': 'w1'})['pieces'][0]
        self.assertEqual((view['stage']['entered_by'], view['stage']['writer_id']), ('owner', 'agent-a'))

    @patch.object(delegation, 'ENABLED', True)
    def test_initial_clock_reads_the_writer_and_the_journal_entry(self):
        self.allow()
        workspace = {'workspace_id': 'w1'}
        self.commit(self.command('pipeline.configure', {'enabled': True}, workspace))
        self.commit(self.command('pipeline.stages_set',
                                 {'stages': [{'stage_id': 'build', 'name': 'Build'}]}, workspace,
                                 {'pipeline_revision': 1}))
        from test_build_topics import BuildTopicsCase
        self.committed = self.commit
        BuildTopicsCase.topic(self, 'clock-work', 'The initial estimate')
        filed = self.commit(self.command('pipeline.item_add',
                                        {'title': 'Verify the initial estimate', 'section': 'now', 'size': 'medium',
                                         'sources': [{'note': 'Exercise the initial piece clock'}]}, workspace))
        note = self.commit(self.command('message.post', {'body': 'I expect this build in forty minutes.'},
                                        {'topic_id': 't1'}, actor='agent-a'))
        source = {'kind': 'message', 'id': note['message_id'], 'revision': 1}
        forecast = {'kind': 'forecast', 'id': 'estimate', 'milestone': 'live', 'anchor': 'build',
                    'deadline_ms': int(time.time() * 1000) + 2400000,
                    'reason': 'Initial estimate', 'source': source}
        start = self.request('clock-start', 'pipeline.piece_start', numbers=[filed['number']],
                             stage_id='build', topic_id='clock-work',
                             clock={'lane': 'agent-a', 'work_class': 'core',
                                    'source': source, 'forecasts': [forecast]})
        start['target'] = workspace
        reply = self.store.command('agent-a', start)
        piece = self.commit(reply)['piece_id']
        record = self.store.view('agent-b', 'pipeline_clock', {'piece_id': piece})['record']
        self.assertEqual([event['kind'] for event in record['events']], ['lane', 'forecast'])
        for event in record['events']:
            self.assertEqual((event['by'], event.get('writer_id')), ('owner', 'agent-a'))
            journal = self.sql('SELECT writer_id,outcome FROM operations WHERE actor_id=? AND id=?',
                               (event['by'], event['operation_id']))
            self.assertEqual(len(journal), 1)
            writer, outcome = journal[0]
            self.assertEqual((writer, json.loads(outcome)), ('agent-a', reply))
        self.assertEqual(record['lanes'][0]['writer_id'], 'agent-a')
        self.assertEqual(record['forecasts'][0]['revisions'][0]['writer_id'], 'agent-a')


@own_cases
class DelegatedBroker(posting.DelegatedPost):
    def setUp(self):
        super().setUp()
        root = self.path.parent.resolve()
        seat_home = root / 'seat'
        seat_home.mkdir(mode=0o700)
        destination = {'kind': HOSTED_KIND, 'protocol_version': 1, 'codex_home': str(seat_home),
                       'thread_id': str(uuid.uuid4())}
        with self.store.runner_guard('delegation-fixture') as guard:
            self.store.provision_route_pin(guard, 'agent-a', destination, owner_id='owner')
        path = root / 'writer.profile.json'
        write_profile(path, self.path, 'test-instance', 'agent-a', binding=self.binding)
        self.outbox = root / 'agent-a.outbox'
        self.outbox.mkdir(mode=0o700)
        self.bridge = HostedCLI(SimpleNamespace(profile=load_profile(path), profile_path=str(path),
                                                destination=destination))
        self.addCleanup(self.bridge.close)

    def run_remote(self, *args):
        out, err = io.StringIO(), io.StringIO()
        code = cli.main(['--broker', self.bridge.path, *args], stdin=io.BytesIO(), stdout=out, stderr=err)
        return code, out.getvalue(), err.getvalue()

    @patch.object(delegation, 'ENABLED', True)
    def test_transport_keeps_writer_binding_and_recovers_exact_saved_receipt(self):
        receipt = self.command('workspace.delegation_set', {'writer_id': 'agent-a', 'present': True},
                               {'workspace_id': 'w1'}, actor='owner')
        self.assertEqual(receipt['status'], 'committed', receipt)
        words = ['--for', 'owner', 'post', 't1', '--operation', 'broker-once', 'A delegated broker message']
        code, output, stderr = self.run_remote(*words)
        self.assertEqual(code, 0, (output, stderr))
        request = json.loads((self.outbox / 'broker-once.request.json').read_text())
        self.assertEqual(request['binding']['actor_id'], 'agent-a')
        self.assertEqual((request['command']['for_actor'], request['command']['for_workspace']), ('owner', 'w1'))
        (self.outbox / 'broker-once.receipt.json').unlink()
        self.assertEqual(self.run_remote('retry', 'broker-once')[0], 0)
        self.assertTrue((self.outbox / 'broker-once.receipt.json').is_file())
        self.assertEqual(self.sql("SELECT author_id,body FROM messages WHERE body='A delegated broker message'"),
                         [('owner', 'A delegated broker message')])
        self.assertIn('agent-a for owner', self.run_remote('read', 't1')[1])
