from __future__ import annotations

import json
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import test_codex_host as native_fixture
import test_hosted_schedule as schedule_fixture
import test_queue_wake as queue_fixture
from test_wake_contract import own_cases

from aim_next import hosted_notice
from aim_next.codex_host import Dispatch, Host, HostedThread


def observed(turn=None, active=False, clients=(), settled=None):
    return {'turn_id': turn, 'active': active, 'clients': list(clients), 'settled_client': settled}


@own_cases
class PromptReservation(schedule_fixture.HostedCase):
    def setUp(self):
        super().setUp()
        self.store.register_actor('tony', 'human', 'Reserved owner')
        self.child = self.new_child(1001)

    def new_child(self, pid):
        answer = self.store.record_hosted_child(self.hosting, self.runner, str(self.home), pid, 'fixture-start')
        self.assertEqual(answer['status'], 'recorded', answer)
        return answer['child_id']

    def save(self, body, version):
        receipt = self.command('agent_prompt.save', {'body': body}, {'actor_id': 'agent-a'},
                               {'prompt_revision': version}, actor='tony')
        self.assertEqual(receipt['status'], 'committed', receipt)

    def plan(self, claim, history=None):
        answer = self.store.hosted_prompt_for_start(self.hosting, self.runner, 'agent-a', schedule_fixture.THREAD,
                                                    claim['claim_token'], self.child, history)
        self.assertEqual(answer.pop('instance_id'), self.store.instance_id)
        return answer

    def applied(self):
        return self.store.view('tony', 'agent_prompt', {'actor_id': 'agent-a'})['applied_version']

    def next_after_loss(self, claim):
        for delivery in self.pending()['items']:
            self.ack(delivery['id'])
        self.send_next('Later delivery also needs attention')
        outcome = self.store.finish_wake(self.hosting, self.runner, claim['claim_token'], 'unavailable', reason='child_exited')
        self.assertEqual(outcome['status'], 'settled', outcome)
        return self.claim_now()

    def test_acknowledgement_records_the_version_captured_before_a_later_edit(self):
        claim = self.claim_now()
        self.assertEqual(self.plan(claim), {'status': 'current'})
        self.save('First exact role', 0)
        self.assertEqual(self.plan(claim), {'status': 'inspect'})
        self.assertEqual(self.plan(claim, observed()), {'status': 'prepared', 'version': 1, 'body': 'First exact role'})
        self.assertIsNone(self.applied())
        self.save('New words during the native start', 1)
        self.hand(claim)
        self.assertEqual(self.applied(), 1)
        self.send_next('Notice delivered during the turn')
        self.hand(self.claim_now(), mode='steer')
        self.assertEqual(self.applied(), 1)

    def test_ambiguous_history_waits_for_exact_client_on_a_distinct_turn(self):
        self.save('First role', 0)
        first = self.claim_now()
        self.assertEqual(self.plan(first, observed('previous'))['status'], 'prepared')
        second = self.next_after_loss(first)
        self.save('Later role', 1)
        client = 'theseus:' + first['attempt_id']
        self.assertEqual(self.plan(second, observed('previous', clients=[client]))['status'], 'unconfirmed')
        self.assertEqual(self.plan(second, observed('unrelated'))['status'], 'unconfirmed')
        self.assertIsNone(self.applied())
        self.assertEqual(self.plan(second, observed('native-turn', True, [client])), {'status': 'active'})
        self.assertEqual(self.applied(), 1)
        self.assertEqual(self.plan(second, observed('native-turn')), {'status': 'prepared', 'version': 2, 'body': 'Later role'})

    def test_same_native_history_allows_retry_only_after_reply_or_child_cleanup(self):
        self.save('Exact role', 0)
        first = self.claim_now()
        before = observed('previous')
        self.assertEqual(self.plan(first, before)['status'], 'prepared')
        second = self.next_after_loss(first)
        self.assertEqual(self.plan(second, before)['status'], 'unconfirmed')
        old_child = self.child
        self.child = self.new_child(1002)
        first_client = 'theseus:' + first['attempt_id']
        self.assertEqual(self.plan(second)['pending_start'],
                         {'client_id': first_client, 'settled': False, 'prior_pid': 1001})
        self.assertEqual(self.plan(second, before)['status'], 'unconfirmed')
        self.store.end_hosted_child(self.hosting, self.runner, old_child, 0, 'confirmed')
        # Cleanup recorded after taking the history snapshot cannot justify a retry.
        self.assertEqual(self.plan(second, before)['status'], 'unconfirmed')
        self.assertEqual(self.plan(second)['pending_start'],
                         {'client_id': first_client, 'settled': True, 'prior_pid': None})
        self.assertEqual(self.plan(second, observed('previous', settled=first_client))['status'], 'prepared')
        self.assertIsNone(self.applied())
        third = self.next_after_loss(second)
        second_client = 'theseus:' + second['attempt_id']
        self.assertEqual(self.plan(third)['pending_start'],
                         {'client_id': second_client, 'settled': False, 'prior_pid': None})
        self.assertEqual(self.plan(third, before)['status'], 'unconfirmed')
        result = self.store.hosted_prompt_start_replied(self.hosting, self.runner, 'agent-a', schedule_fixture.THREAD,
                                                       second_client, self.child)
        self.assertEqual(result['status'], 'recorded')
        self.assertEqual(self.plan(third, before)['status'], 'unconfirmed')
        self.assertEqual(self.plan(third, observed('previous', settled=first_client))['status'], 'unconfirmed')
        self.assertEqual(self.plan(third)['pending_start'],
                         {'client_id': second_client, 'settled': True, 'prior_pid': None})
        self.assertEqual(self.plan(third, observed('previous', settled=second_client))['status'], 'prepared')

    def test_missing_orphan_process_can_release_an_unsent_reservation(self):
        self.save('Exact role', 0)
        first = self.claim_now()
        before = observed('previous')
        self.assertEqual(self.plan(first, before)['status'], 'prepared')
        second = self.next_after_loss(first)
        first_client = 'theseus:' + first['attempt_id']
        self.assertEqual(self.plan(second)['pending_start'],
                         {'client_id': first_client, 'settled': False, 'prior_pid': None})
        self.child = self.new_child(1002)
        self.assertEqual(self.plan(second)['pending_start'],
                         {'client_id': first_client, 'settled': False, 'prior_pid': 1001})
        self.assertEqual(self.plan(second, before)['status'], 'unconfirmed')
        self.assertEqual(self.plan(second, observed('previous', settled=first_client))['status'], 'prepared')
        self.assertIsNone(self.applied())


class PromptInspection(unittest.TestCase):
    def test_active_dispatch_inspects_a_saved_refresh_before_steering(self):
        host = SimpleNamespace(core=Mock(return_value={'controls': {}}), threads={}, apply_controls=Mock(),
                               _fresh_prompt=Mock(), _request=Mock())
        thread = SimpleNamespace(id='native-thread', actor='agent-a', config=SimpleNamespace(permission_mode='full'),
                                 applied_mode='full', status='active', active_turn='prior-turn',
                                 control_stopped=False, connectors_needing_sign_in=[])
        work = SimpleNamespace(thread=thread, claim={'recover_refresh_start': True},
                               notice={'input': [], 'additionalContext': None}, client_id='theseus:new', fallback=False)

        Host._send(host, work)
        host._fresh_prompt.assert_called_once_with(
            work, {'threadId': 'native-thread', 'input': [], 'clientUserMessageId': 'theseus:new'})
        host._request.assert_not_called()

        work.claim.clear()
        Host._send(host, work)
        self.assertEqual(host._request.call_args.args[1], 'turn/steer')
        self.assertEqual(host._request.call_args.args[2]['expectedTurnId'], 'prior-turn')

    def test_prior_process_check_precedes_the_history_snapshot(self):
        client = 'theseus:previous'
        core = Mock(side_effect=[
            {'status': 'inspect', 'pending_start': {'client_id': client, 'settled': False, 'prior_pid': 1001}},
            {'status': 'unconfirmed'},
        ])
        host = SimpleNamespace(core=core, children={'home': SimpleNamespace(child_id='current-child')},
                               _settle=Mock(), _last_turn=Mock(return_value=None))
        work = SimpleNamespace(thread=SimpleNamespace(home='home', actor='agent-a', id='native-thread'),
                               claim={'claim_token': 'claim'}, notice={}, refused_steer=None)

        with patch('aim_next.codex_host.os.kill') as process_check:
            def read_history(work, method, params, answer):
                self.assertEqual(method, 'thread/turns/list')
                self.assertEqual(params['itemsView'], 'summary')
                process_check.assert_called_once_with(1001, 0)
                process_check.side_effect = ProcessLookupError
                answer({'data': []}, None)

            host._request = read_history
            Host._fresh_prompt(host, work, {})

        self.assertIsNone(core.call_args.args[-1]['settled_client'])
        host._settle.assert_called_once_with(work, 'unavailable', None, 'prompt_start_unconfirmed')


@own_cases
class QueuePromptRecovery(queue_fixture.QueueWakeCase):
    def test_idle_resume_allows_a_queue_start_with_the_saved_prompt(self):
        self.committed(self.command('agent_prompt.save', {'body': 'Saved queue instructions'},
                                    {'actor_id': self.builder}, {'prompt_revision': 0}, actor='tony'))
        for _ in range(14):
            self.assertEqual(self.claims(20000), [])
        claim, = self.claims(20000)
        child = SimpleNamespace(child_id=self.store.record_hosted_child(
            self.guard, self.token, self.destination['codex_home'], 1001, 'fixture-start')['child_id'])
        thread = HostedThread(self.builder, SimpleNamespace(destination=self.destination, permission_mode='full'))
        thread.status, thread.applied_mode = 'idle', 'full'
        stale_turn = {'id': 'stale-turn', 'status': 'inProgress',
                      'items': [{'type': 'userMessage', 'clientId': 'theseus:old-client'}]}
        history = {'data': [stale_turn]}

        host = Host.__new__(Host)
        host.children, host.threads = {thread.home: child}, {thread.id: thread}
        host.apply_controls, host.log = Mock(), Mock()
        host._settle, host._start = Mock(), Mock()
        host.core = Mock(side_effect=lambda method, *args: getattr(self.store, method)(self.guard, self.token, *args))

        def read_history(work, method, params, answer):
            self.assertEqual(method, 'thread/turns/list')
            self.assertEqual(params['itemsView'], 'summary')
            answer(history, None)

        host._request = read_history
        host._reconciled(child, thread, history, None)
        self.assertEqual((thread.status, thread.active_turn), ('idle', None))

        work = Dispatch(claim, thread, hosted_notice.queue_notice(claim['queue_item'], claim['captured_seq']), self.now)
        host._send(work)

        self.assertEqual(host.core.call_args.args[-1], observed('stale-turn', clients=['theseus:old-client']))
        host._settle.assert_not_called()
        host._start.assert_called_once()
        self.assertEqual((thread.status, thread.active_turn), ('idle', None))
        self.assertEqual(host._start.call_args.args[1]['additionalContext']['theseus.agent.prompt']['kind'], 'application')
        self.assertTrue(host._start.call_args.args[1]['additionalContext']['theseus.agent.prompt']['value']
                        .endswith('Saved queue instructions'))


@own_cases
class PromptOnWire(native_fixture.HostCase):
    turns = [{'hold': 'steer', 'reply': 'First done'}, {'reply': 'Second done'}]

    def save(self, body, version):
        receipt = self.store.command('tony', {'v': 1, 'instance_id': self.store.instance_id, 'operation_id': 'prompt-%s' % version,
                                             'kind': 'agent_prompt.save', 'target': {'actor_id': native_fixture.AGENT},
                                             'args': {'body': body}, 'expected': {'prompt_revision': version, 'authority': self.pin}})
        self.assertEqual(receipt['status'], 'committed', receipt)

    def applied(self):
        return self.store.view('tony', 'agent_prompt', {'actor_id': native_fixture.AGENT})['applied_version']

    def test_saved_version_rides_fresh_starts_and_never_a_steer(self):
        self.store.register_actor('tony', 'human', 'Reserved owner')
        original_config = self.config.read_bytes()
        self.save('First stored role', 0)
        self.open_topic('First request has an untrusted preview')
        runner = self.runner()
        runner.event('host_dispatch', outcome='handed', mode='start')
        self.assertEqual(self.applied(), 1)
        self.save('Second stored role', 1)
        self.post('One more piece of work during this turn')
        runner.event('host_dispatch', outcome='handed', mode='steer')
        self.assertEqual(self.applied(), 1)
        runner.event('host_turn_end', status='completed')
        self.post('This request needs its own turn')
        runner.until(lambda event: event.get('event') == 'host_dispatch' and event.get('mode') == 'start', 'fresh start with v2')
        self.assertEqual(self.applied(), 2)
        self.assertEqual(self.config.read_bytes(), original_config)
        requests = [entry['in'] for entry in self.wire()
                    if entry.get('in', {}).get('method') in ('turn/start', 'turn/steer')]
        self.assertEqual([request['method'] for request in requests], ['turn/start', 'turn/steer', 'turn/start'])
        contexts = [request['params']['additionalContext'] for request in requests]
        for index, words in ((0, 'First stored role'), (2, 'Second stored role')):
            role = contexts[index]['theseus.agent.prompt']
            self.assertEqual(role['kind'], 'application')
            self.assertTrue(role['value'].endswith(words))
        self.assertNotIn('theseus.agent.prompt', contexts[1])
        for context in contexts:
            previews = [entry for key, entry in context.items() if key.startswith('theseus.previews.')]
            self.assertTrue(previews)
            self.assertTrue(all(entry['kind'] == 'untrusted' for entry in previews))

    def test_steer_refusal_overrides_stale_active_history_for_the_fresh_prompt(self):
        self.store.register_actor('tony', 'human', 'Reserved owner')
        state = self.fake_state()
        state['threads'][self.thread]['turns'].append({'id': 'stale-turn', 'status': 'inProgress'})
        (self.home / 'fake-state.json').write_text(json.dumps(state))
        script = dict(self.script, resume_status={'type': 'active'}, turns=[{'reply': 'Fresh after stale history'}])
        (self.home / 'fake-script.json').write_text(json.dumps(script))
        self.save('Next version starts a new turn', 0)
        self.open_topic('Work for the next fresh turn')
        runner = self.runner()
        runner.event('host_steer_refused')
        runner.event('host_dispatch', outcome='handed', mode='start')
        self.assertEqual(self.applied(), 1)
        self.assertEqual([method for method, _ in self.turn_rpcs()], ['turn/steer', 'turn/start'])
