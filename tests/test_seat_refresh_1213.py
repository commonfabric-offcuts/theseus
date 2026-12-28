from __future__ import annotations

import json
import signal
import sqlite3
import concurrent.futures
from pathlib import Path
import subprocess
from types import SimpleNamespace
import uuid
import unittest
from unittest import mock

from aim_next.codex_host import Dispatch, Host, HostedThread
from test_hosted_recovery_1104 import RecoveryCase, retain_case
from test_codex_host import HostCase, AGENT
import test_seat_host_1002 as managed_fixtures


class RefreshCore(unittest.TestCase):
    StoreCase = RecoveryCase.StoreCase
    for _name in ('command', 'create_topic', 'sql', 'prepare', 'workspace', 'save_draft',
                  'pending', 'send_next', 'ack', 'guard', 'token', 'everyone', 'claim',
                  'setUp', 'recovery', 'activity_turn', 'finish_activity_turn', 'turn'):
        locals()[_name] = getattr(RecoveryCase, _name)

    def snapshot(self, actors=None):
        return self.store.view('owner', 'hosted_seat_refresh',
                               {'workspace_id': 'w1', 'actor_ids': actors or ['agent-a']})

    def refresh(self, actors=None, actor='owner', op=None):
        snapshot = self.snapshot(actors)
        self.assertNotIn('error', snapshot, snapshot)
        seats = [{k: s[k] for k in ('actor_id', 'execution_revision', 'thread_id')}
                 for s in snapshot['seats']]
        return self.command('workspace.hosted_seat_refresh', {'seats': seats},
                            {'workspace_id': 'w1'},
                            {'workspace_revision': snapshot['workspace_revision']}, actor, op)

    def invite_operator(self, name='Operator'):
        result = self.command('workspace.agent_invite', {'name': name, 'harness': 'codex'},
                              {'workspace_id': 'w1'}, {'workspace_revision': self.snapshot()['workspace_revision']})
        self.assertEqual(result['status'], 'committed', result)
        return result['result']['agent']['id']

    def grant(self, agent, present=True, actor='owner', op=None):
        return self.command('workspace.hosted_seat_refresh_delegate_set',
                            {'actor_id': agent, 'present': present}, {'workspace_id': 'w1'}, actor=actor, op=op)

    def grant_operator(self):
        operator = self.invite_operator()
        result = self.grant(operator)
        self.assertEqual(result['status'], 'committed', result)
        return operator

    def clear_pending(self):
        for item in self.pending()['items']:
            self.assertTrue(self.ack(item['id'])['result']['acknowledged'])

    def test_delegate_is_individual_and_owner_can_replace_and_revoke(self):
        self.assertIsNone(self.snapshot()['delegate'])
        agent = self.grant_operator()
        other = self.invite_operator('Other operator')
        self.assertEqual(self.command('agent_roles.set', {'roles': ['operate']}, {'actor_id': other},
                                      {'role_revision': 0})['status'], 'committed')
        def status(actor):
            return self.store.view(actor, 'hosted_seat_refresh', {'workspace_id': 'w1', 'actor_ids': ['agent-a']})
        self.assertEqual(status(agent)['delegate'], agent)
        self.assertEqual(self.snapshot()['delegate'], agent)
        for actor in ('agent-a', other, 'agent-b'):
            self.assertEqual(status(actor)['error']['code'], 'FORBIDDEN')
            self.assertEqual(self.refresh(actor=actor)['error']['code'], 'FORBIDDEN')
        for actor in (agent, 'agent-a'):
            self.assertEqual(self.grant(other, actor=actor)['error']['code'], 'FORBIDDEN')
            self.assertEqual(self.grant(agent, False, actor)['error']['code'], 'FORBIDDEN')
        self.assertEqual(self.grant(agent, 1)['error']['code'], 'INVALID_ARGUMENT')
        self.assertEqual(self.grant('owner')['error']['code'], 'FORBIDDEN')
        self.assertEqual(self.grant(other)['status'], 'committed')
        self.assertEqual(status(agent)['error']['code'], 'FORBIDDEN')
        self.grant(agent, False)  # A late revoke for the prior agent cannot revoke its successor.
        self.assertEqual(status(other)['delegate'], other)
        self.assertEqual(self.grant(other, False)['status'], 'committed')
        self.assertIsNone(self.snapshot()['delegate'])
        self.assertEqual(status(other)['error']['code'], 'FORBIDDEN')
        self.assertEqual(self.refresh(actor=other)['error']['code'], 'FORBIDDEN')

    def test_delegate_requires_current_ownership_and_membership_and_cannot_manage_seats(self):
        agent = self.grant_operator()
        self.store.register_actor('someone', 'human', 'Other owner')
        for verb in ('retry', 'end'):
            result = self.command('workspace.hosted_seat_' + verb, {},
                                  {'workspace_id': 'w1', 'seat_request_id': 'seat-1'},
                                  {'seat_revision': 1}, agent)
            self.assertEqual(result['error']['code'], 'FORBIDDEN')
        result = self.command('workspace.hosted_seat_add', {'name': 'Extra', 'role': 'Read'},
                              {'workspace_id': 'w1'}, {'workspace_revision': self.snapshot()['workspace_revision']}, agent)
        self.assertEqual(result['error']['code'], 'FORBIDDEN')
        self.sql("UPDATE agent_invitations SET inviter_id='someone' WHERE agent_id=?", (agent,))
        self.assertEqual(self.grant(agent)['error']['code'], 'FORBIDDEN')
        self.assertEqual(self.refresh(actor=agent)['error']['code'], 'FORBIDDEN')
        self.sql("UPDATE agent_invitations SET inviter_id='owner' WHERE agent_id=?", (agent,))
        self.sql("DELETE FROM workspace_members WHERE workspace_id='w1' AND actor_id=?", (agent,))
        self.assertEqual(self.grant(agent)['error']['code'], 'FORBIDDEN')
        self.assertEqual(self.refresh(actor=agent)['error']['code'], 'FORBIDDEN')
        self.assertEqual(self.grant(agent, False)['status'], 'committed')
        self.assertIsNone(self.snapshot()['delegate'])

    def test_delegate_does_not_return_after_rejoining_the_team_or_an_owner_handoff(self):
        agent = self.grant_operator()
        def change(kind, args, actor='owner'):
            revision = self.sql("SELECT version FROM workspaces WHERE id='w1'")[0][0]
            result = self.command('workspace.' + kind, args, {'workspace_id': 'w1'},
                                  {'workspace_revision': revision}, actor)
            self.assertEqual(result['status'], 'committed', result)
        for present in (False, True):
            change('member_set', {'actor_id': agent, 'present': present})
        self.assertIsNone(self.snapshot()['delegate'])
        self.assertEqual(self.grant(agent)['status'], 'committed')
        self.store.register_actor('new-owner', 'human', 'New owner')
        change('member_set', {'actor_id': 'new-owner', 'present': True})
        change('owner_set', {'owner_id': 'new-owner'})
        change('owner_set', {'owner_id': 'owner'}, 'new-owner')
        self.assertIsNone(self.snapshot()['delegate'])

    def test_delegate_idle_batch_is_atomic_exactly_once_and_excludes_self(self):
        agent = self.grant_operator()
        self.provision_other()
        result = self.refresh(['agent-b', 'agent-a'], actor=agent)
        self.assertEqual(result['status'], 'rejected', result)
        self.assertEqual(result['error']['code'], 'HOSTED_SEAT_BUSY')
        self.assertEqual(result['error']['message'], 'This seat has a turn open or messages waiting; refresh it when idle')
        self.assertIsNone(self.snapshot(['agent-b'])['seats'][0]['intent'])
        self.clear_pending()
        self.store.provision_route_pin(self.g, agent, dict(self.dest, thread_id=str(uuid.uuid4())), owner_id='owner')
        self.assertEqual(self.refresh([agent], actor=agent)['error']['code'], 'FORBIDDEN')
        result = self.refresh(['agent-b', 'agent-a'], actor=agent, op='idle-refresh')
        self.assertEqual(result['status'], 'committed', result)
        self.assertEqual(self.refresh(['agent-b', 'agent-a'], actor=agent, op='idle-refresh'), result)
        self.assertNotIn('codex_home', json.dumps(result))
        self.assertEqual([i['trigger']['actor_id'] for i in result['result']['intents']], [agent, agent])
        self.assertEqual(self.sql("SELECT count(*) FROM metadata WHERE key LIKE 'hosted_recovery_intent.v1:%'"), [(2,)])
        self.assertEqual(self.store.runner_schedule(['agent-a'], queue_hint=True)['idle_refreshes'],
                         {'agent-a': result['result']['intents'][1]['id']})

    def test_delegate_open_turn_without_messages_refuses(self):
        agent = self.grant_operator()
        claim, turn = self.activity_turn('busy')
        self.store.finish_wake(self.g, self.t, claim['claim_token'], 'handed', turn)
        self.clear_pending()
        self.assertEqual(self.refresh(actor=agent)['error']['code'], 'HOSTED_SEAT_BUSY')
        self.assertIsNone(self.recovery()['intent'])

    def test_delegate_rechecked_at_activation_and_old_grant_never_revives(self):
        agent = self.grant_operator()
        self.clear_pending()
        for race in ('revoke', 'regrant', 'delivery', 'acknowledged', 'native', 'turn'):
            with self.subTest(race=race):
                self.assertEqual(self.grant(agent)['status'], 'committed')
                self.assertEqual(self.refresh(actor=agent)['status'], 'committed')
                intent = self.recovery()['intent']['id']
                self.assertTrue(self.recovery('creating', intent_id=intent)['create'])
                self.recovery('created', intent_id=intent, thread_id=str(uuid.uuid4()))
                self.assertEqual(self.recovery('persisted', intent_id=intent)['intent']['phase'], 'prepared')
                if race in ('revoke', 'regrant'):
                    self.assertEqual(self.grant(agent, False)['status'], 'committed')
                    if race == 'regrant':
                        self.assertEqual(self.grant(agent)['status'], 'committed')
                elif race == 'native':
                    self.assertEqual(self.recovery('refresh_busy', intent_id=intent)['intent']['phase'], 'cancelled')
                else:
                    self.send_next()
                    if race == 'acknowledged':
                        self.clear_pending()
                    if race == 'turn':
                        claim, turn = self.activity_turn('late')
                        self.store.finish_wake(self.g, self.t, claim['claim_token'], 'handed', turn)
                        self.clear_pending()
                self.assertEqual(self.recovery('activate', intent_id=intent)['intent']['phase'], 'cancelled')
                self.assertEqual(self.store.read_route_pin('agent-a', self.dest)['destination'], self.dest)
                self.assertFalse(self.store.runner_schedule(['agent-a'], queue_hint=True).get('idle_refreshes'))
                self.clear_pending()

    def test_delegate_foreign_host_control_denies_grant_and_access(self):
        agent = self.grant_operator()
        self.store.register_actor('someone', 'human', 'Other owner')
        self.store.provision_route_pin(self.g, agent, dict(self.dest, thread_id=str(uuid.uuid4())), owner_id='someone')
        self.assertEqual(self.grant(agent)['error']['code'], 'FORBIDDEN')
        self.assertEqual(self.refresh(actor=agent)['error']['code'], 'FORBIDDEN')
        self.assertIsNone(self.snapshot()['delegate'])

    def test_delegate_stop_before_dispatch_cancels_on_guarded_read(self):
        agent = self.grant_operator()
        self.clear_pending()
        self.assertEqual(self.refresh(actor=agent)['status'], 'committed')
        self.command('agent.execution', {'desired': 'stopped'}, {'actor_id': 'agent-a'}, {'execution_revision': 1})
        self.assertEqual(self.recovery()['intent']['phase'], 'cancelled')
        self.assertFalse(self.store.runner_schedule(['agent-a'], queue_hint=True).get('idle_refreshes'))

    def test_delegate_replaced_while_offline_keeps_old_journal_and_fences_late_start(self):
        agent = self.grant_operator()
        other = self.invite_operator('Successor')
        self.clear_pending()
        old = self.refresh(actor=agent)['result']['intents'][0]['id']
        self.assertEqual(self.grant(other)['status'], 'committed')
        replacement = self.refresh(actor=other)
        self.assertEqual(replacement['status'], 'committed', replacement)
        current = replacement['result']['intents'][0]['id']
        self.assertNotEqual(current, old)
        self.assertEqual(self.recovery('creating', intent_id=old)['status'], 'late')
        self.assertEqual(self.recovery()['intent']['id'], current)
        self.assertEqual(self.grant(other, False)['status'], 'committed')
        owner = self.refresh()
        self.assertEqual(owner['status'], 'committed', owner)
        self.assertFalse(self.store.runner_schedule(['agent-a'], queue_hint=True).get('idle_refreshes'))
        for intent in (old, current):
            [(raw,)] = self.sql("SELECT value FROM metadata WHERE key=?", ('hosted_recovery_intent.v1:' + intent,))
            self.assertEqual(json.loads(raw)['phase'], 'cancelled')
        self.assertEqual(self.recovery()['intent']['id'], owner['result']['intents'][0]['id'])

    def test_delegate_expired_batch_never_partly_supersedes_or_reuses_a_stale_generation(self):
        agent = self.grant_operator()
        self.provision_other()
        self.clear_pending()
        first = self.refresh(actor=agent)['result']['intents'][0]['id']
        self.send_next()
        self.clear_pending()
        self.assertEqual(self.refresh(['agent-b'])['status'], 'committed')
        result = self.refresh(['agent-a', 'agent-b'], actor=agent)
        self.assertEqual(result['error']['code'], 'HOSTED_RECOVERY_IN_PROGRESS')
        self.assertEqual(self.snapshot()['seats'][0]['intent']['phase'], 'ready')
        [(raw,)] = self.sql("SELECT value FROM metadata WHERE key=?", ('hosted_recovery_intent.v1:' + first,))
        self.assertEqual(json.loads(raw)['phase'], 'ready')
        second = self.refresh(actor=agent)['result']['intents'][0]['id']
        self.assertNotEqual(first, second)
        self.assertEqual(self.store.runner_schedule(['agent-a'], queue_hint=True)['idle_refreshes'],
                         {'agent-a': second})

    def test_manual_request_is_exactly_once_without_qualifying_turns(self):
        pin = self.store.read_route_pin('agent-a', self.dest)
        pending = self.pending()['items']
        first = self.refresh(op='manual-exact')
        self.assertEqual(first['status'], 'committed', first)
        self.assertEqual(self.refresh(op='manual-exact'), first)
        intent = self.recovery()['intent']
        self.assertEqual(intent['trigger']['kind'], 'seat_refresh')
        self.assertEqual(intent['trigger']['operation_id'], 'manual-exact')
        self.assertEqual(intent['turns'], [])
        self.assertEqual(self.refresh()['result']['intents'][0]['id'], intent['id'])
        self.assertEqual(self.pending()['items'], pending)
        self.assertEqual(self.store.read_route_pin('agent-a', self.dest), pin)
        self.assertEqual(self.sql('SELECT count(*) FROM hosted_turns'), [(0,)])

    def test_connector_budget_counts_distinct_settled_claims_and_survives_child_change(self):
        def ready_child(pid):
            child = self.store.record_hosted_child(self.g, self.t, self.dest['codex_home'], pid, 'fixture-child')
            child_id = child['child_id']
            self.store.hosted_child_ready(self.g, self.t, child_id, 'fixture')
            return child_id

        def refusal(child_id, *, qualifying=True, server='a'):
            self.sql("UPDATE recipient_schedule SET next_due_ms=? WHERE recipient_id='agent-a'", (self.now,))
            claim = self.claim(self.g, self.t)
            failure = dict(destination=self.dest, child_id=child_id, fingerprint='f' * 64, status='failed',
                           server_sha256=server * 64)
            reason = 'mcp_runtime_unavailable' if qualifying else 'mcp_status_invalid'
            details = {'connector_failure': failure} if qualifying else {}
            result = self.store.finish_wake(self.g, self.t, claim['claim_token'], 'unavailable', reason=reason, **details)
            self.assertEqual(result['status'], 'settled')
            duplicate = self.store.finish_wake(self.g, self.t, claim['claim_token'], 'unavailable', reason=reason, **details)
            self.assertEqual(duplicate['status'], 'stale')

        child = ready_child(12345)
        refusal(child)
        refusal(child)
        refusal(child, qualifying=False)
        refusal(child, server='b')
        refusal(child, server='b')
        refusal(child)
        refusal(child)
        self.assertIsNone(self.recovery()['intent'])
        refusal(child)
        intent = self.recovery()['intent']
        self.assertEqual(intent['trigger']['kind'], 'connector_refusal')
        self.assertTrue(self.recovery('creating', intent_id=intent['id'])['create'])
        replacement = str(uuid.uuid4())
        self.recovery('created', intent_id=intent['id'], thread_id=replacement)
        self.recovery('persisted', intent_id=intent['id'])
        self.assertEqual(self.recovery('connector_exhausted', intent_id=intent['id'])['intent']['phase'], 'cancelled')
        self.store.end_hosted_child(self.g, self.t, child, 0, 'confirmed')
        successor = ready_child(12346)
        for _ in range(3):
            refusal(successor)
        self.assertEqual(self.recovery()['intent']['id'], intent['id'])
        self.assertEqual(self.store.read_route_pin('agent-a', self.dest)['destination'], self.dest)

        self.sql("UPDATE recipient_schedule SET next_due_ms=? WHERE recipient_id='agent-a'", (self.now,))
        self.turn('verified-handoff', cli=True)
        refusal(successor)
        refusal(successor)
        self.assertIsNone(self.recovery()['intent'])
        refusal(successor)
        self.assertNotEqual(self.recovery()['intent']['id'], intent['id'])

    def test_stopped_and_coordinator_have_no_refresh_authority(self):
        self.sql("UPDATE workspaces SET coordinator_id='agent-a' WHERE id='w1'")
        self.assertEqual(self.refresh(actor='agent-a')['error']['code'], 'FORBIDDEN')
        self.command('agent.execution', {'desired': 'stopped'}, {'actor_id': 'agent-a'},
                     {'execution_revision': 1})
        revision = self.store.view('owner', 'workspace', {'workspace_id': 'w1'})['workspace']['version']
        result = self.store.command('owner', dict(v=1, instance_id='test-instance',
            operation_id='stopped-refresh', kind='workspace.hosted_seat_refresh',
            target={'workspace_id': 'w1'}, expected=dict(authority=self.pin, workspace_revision=revision),
            args={'seats': [{'actor_id': 'agent-a', 'thread_id': self.dest['thread_id'], 'execution_revision': 2}]}))
        self.assertEqual(result['error']['code'], 'HOSTED_SEAT_STOPPED')
        self.assertIsNone(self.recovery()['intent'])

    def test_batch_rejects_everything_when_one_pin_is_missing(self):
        self.assertEqual(self.refresh(op='one-good')['status'], 'committed')
        # Retain the preexisting intent to distinguish refusal from replacing it.
        before = self.sql("SELECT key,value FROM metadata WHERE key LIKE 'hosted_recovery%'")
        revision = self.store.view('owner', 'workspace', {'workspace_id': 'w1'})['workspace']['version']
        result = self.command('workspace.hosted_seat_refresh', {'seats': [
            {'actor_id': 'agent-a', 'thread_id': self.dest['thread_id'], 'execution_revision': 1},
            {'actor_id': 'agent-b', 'thread_id': str(uuid.uuid4()), 'execution_revision': 1}]},
            {'workspace_id': 'w1'}, {'workspace_revision': revision})
        self.assertEqual(result['status'], 'rejected', result)
        self.assertEqual(self.sql("SELECT key,value FROM metadata WHERE key LIKE 'hosted_recovery%'"), before)

    def test_open_turn_waits_then_activates_without_replacing_controls(self):
        claim, turn = self.activity_turn('open-before-refresh')
        self.store.finish_wake(self.g, self.t, claim['claim_token'], 'handed', turn)
        self.assertEqual(self.refresh()['status'], 'committed')
        first = self.recovery()['intent']
        self.assertEqual(first['phase'], 'ready')
        waiting = self.recovery('creating', intent_id=first['id'])
        self.assertFalse(waiting['create'])
        self.assertEqual(waiting['status'], 'waiting')
        self.assertEqual(waiting['intent']['phase'], 'ready')
        self.store.observe_cli('agent-a')
        self.store.end_hosted_turn(self.g, self.t, self.dest['thread_id'], turn['turn_id'], 'completed')
        control = self.sql("SELECT value FROM metadata WHERE key='hosted_control.v1:agent-a'")
        self.assertTrue(self.recovery('creating', intent_id=first['id'])['create'])
        new = str(uuid.uuid4())
        self.recovery('created', intent_id=first['id'], thread_id=new)
        self.recovery('persisted', intent_id=first['id'])
        self.assertEqual(self.recovery('activate', intent_id=first['id'])['intent']['phase'], 'committed')
        self.assertEqual(self.sql("SELECT value FROM metadata WHERE key='hosted_control.v1:agent-a'"), control)
        self.assertEqual(self.store.resolve_hosted_route('agent-a', self.dest)['destination']['thread_id'], new)
        self.assertEqual(self.sql('SELECT thread_id,turn_id FROM hosted_turns'), [(self.dest['thread_id'], turn['turn_id'])])

    def provision_other(self):
        other = dict(self.dest, thread_id=str(uuid.uuid4()))
        return self.store.provision_route_pin(self.g, 'agent-b', other, owner_id='owner')['pin']['destination']

    def test_batch_admits_both_once_and_duplicate_actor_refuses(self):
        self.provision_other()
        self.assertEqual(self.refresh(['agent-a', 'agent-b'])['status'], 'committed')
        before = self.sql("SELECT key,value FROM metadata WHERE key LIKE 'hosted_recovery%'")
        snapshot = self.snapshot()
        seat = {k: snapshot['seats'][0][k] for k in ('actor_id', 'execution_revision', 'thread_id')}
        result = self.command('workspace.hosted_seat_refresh', {'seats': [seat, seat]},
            {'workspace_id': 'w1'}, {'workspace_revision': snapshot['workspace_revision']})
        self.assertEqual(result['error']['code'], 'INVALID_ARGUMENT')
        self.assertEqual(self.sql("SELECT key,value FROM metadata WHERE key LIKE 'hosted_recovery%'"), before)

    def test_one_stopped_member_refuses_batch_before_other_intent(self):
        self.provision_other()
        snapshot = self.snapshot(['agent-a', 'agent-b'])
        self.command('agent.execution', {'desired': 'stopped'}, {'actor_id': 'agent-b'}, {'execution_revision': 1})
        seats = [{k: s[k] for k in ('actor_id', 'execution_revision', 'thread_id')} for s in snapshot['seats']]
        result = self.command('workspace.hosted_seat_refresh', {'seats': seats}, {'workspace_id': 'w1'},
                              {'workspace_revision': snapshot['workspace_revision']})
        self.assertEqual(result['error']['code'], 'HOSTED_SEAT_STOPPED')
        self.assertEqual(self.sql("SELECT count(*) FROM metadata WHERE key LIKE 'hosted_recovery_intent.v1:%'"), [(0,)])

    def test_stop_after_request_cancels_and_status_remains_readable(self):
        self.assertEqual(self.refresh()['status'], 'committed')
        intent = self.recovery()['intent']
        self.command('agent.execution', {'desired': 'stopped'}, {'actor_id': 'agent-a'}, {'execution_revision': 1})
        self.assertEqual(self.recovery()['intent']['phase'], 'cancelled')
        state = self.snapshot()['seats'][0]
        self.assertEqual(state['error']['code'], 'HOSTED_SEAT_STOPPED')
        self.assertEqual(state['intent']['id'], intent['id'])
        self.assertEqual(state['intent']['phase'], 'cancelled')

    def test_unknown_creation_retains_one_id_and_failed_activation_rolls_back(self):
        self.assertEqual(self.refresh()['status'], 'committed')
        intent = self.recovery()['intent']
        self.assertTrue(self.recovery('creating', intent_id=intent['id'])['create'])
        self.recovery('failed', intent_id=intent['id'])
        self.assertFalse(self.recovery('creating', intent_id=intent['id'])['create'])
        new = str(uuid.uuid4())
        self.recovery('created', intent_id=intent['id'], thread_id=new)
        self.recovery('persisted', intent_id=intent['id'])
        self.sql("CREATE TRIGGER manual_activation_fault BEFORE UPDATE ON metadata WHEN OLD.key LIKE 'route_pin.v1:%' BEGIN SELECT RAISE(ABORT,'applied manual activation fault'); END")
        with self.assertRaises(Exception):
            self.recovery('activate', intent_id=intent['id'])
        self.assertEqual(self.recovery()['intent']['phase'], 'prepared')
        self.sql('DROP TRIGGER manual_activation_fault')
        self.assertEqual(self.recovery('activate', intent_id=intent['id'])['intent']['phase'], 'committed')
        self.assertEqual(self.store.resolve_hosted_route('agent-a', self.dest)['destination']['thread_id'], new)
        self.assertEqual(self.sql("SELECT count(*) FROM metadata WHERE key LIKE 'hosted_recovery_receipt.v1:%'"), [(1,)])

    def test_overlapping_concurrent_batches_join_one_manual_intent(self):
        self.provision_other()
        self.sql("INSERT INTO actors VALUES ('agent-c','agent','Third fixture agent',1)")
        self.sql("INSERT INTO workspace_members VALUES ('w1','agent-c')")
        self.store.provision_route_pin(self.g, 'agent-c', dict(self.dest, thread_id=str(uuid.uuid4())), owner_id='owner')
        state = self.snapshot(['agent-a', 'agent-b', 'agent-c'])
        seats = {s['actor_id']: {k: s[k] for k in ('actor_id', 'execution_revision', 'thread_id')} for s in state['seats']}
        def submit(named):
            return self.store.command('owner', dict(v=1, instance_id='test-instance', operation_id='batch-'+'-'.join(named),
                kind='workspace.hosted_seat_refresh', target={'workspace_id': 'w1'},
                expected=dict(authority=self.pin, workspace_revision=state['workspace_revision']),
                args={'seats': [seats[n] for n in named]}))
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(submit, [('agent-a', 'agent-b'), ('agent-b', 'agent-c')]))
        self.assertEqual([r['status'] for r in results], ['committed', 'committed'], results)
        shared = [next(i['id'] for i in r['result']['intents'] if i['actor_id']=='agent-b') for r in results]
        self.assertEqual(shared[0], shared[1])
        self.assertEqual(self.sql("SELECT count(*) FROM metadata WHERE key LIKE 'hosted_recovery_intent.v1:%'"), [(3,)])

    def test_automatic_uncertain_creation_refuses_whole_manual_batch(self):
        self.provision_other()
        self.recovery()
        for n in range(3):
            self.turn('automatic-%s' % n)
        intent = self.recovery()['intent']
        self.recovery('creating', intent_id=intent['id'])
        self.recovery('failed', intent_id=intent['id'])
        before = self.sql("SELECT key,value FROM metadata WHERE key LIKE 'hosted_recovery%'")
        result = self.refresh(['agent-b', 'agent-a'])
        self.assertEqual(result['error']['code'], 'HOSTED_RECOVERY_IN_PROGRESS')
        self.assertEqual(self.sql("SELECT key,value FROM metadata WHERE key LIKE 'hosted_recovery%'"), before)

    def test_late_creation_after_stop_continue_only_updates_original_journal(self):
        self.refresh()
        first = self.recovery()['intent']
        self.recovery('creating', intent_id=first['id'])
        self.command('agent.execution', {'desired':'stopped'}, {'actor_id':'agent-a'}, {'execution_revision':1})
        self.assertEqual(self.recovery()['intent']['phase'], 'cancelled')
        self.command('agent.execution', {'desired':'running'}, {'actor_id':'agent-a'}, {'execution_revision':2})
        self.refresh()
        current = self.recovery()['intent']
        late = str(uuid.uuid4())
        self.recovery('created', intent_id=first['id'], thread_id=late)
        self.assertEqual(self.recovery()['intent']['id'], current['id'])
        journal = json.loads(self.sql('SELECT value FROM metadata WHERE key=?',
                            ('hosted_recovery_intent.v1:'+first['id'],))[0][0])
        self.assertEqual((journal['phase'], journal['new']['thread_id']), ('cancelled', late))
        for action in ('persisted', 'activate', 'failed', 'connector_exhausted'):
            result = self.recovery(action, intent_id=first['id'])
            self.assertEqual(result['status'], 'late')
            self.assertIsNone(result['intent'])
            self.assertEqual(self.recovery()['intent'], current)
        self.assertEqual(self.store.read_route_pin('agent-a', self.dest)['destination'], self.dest)
        # The next successful observation clears the current intent. Even
        # then, a delayed failure belongs only to the cancelled operation.
        self.assertTrue(self.recovery('creating', intent_id=current['id'])['create'])
        self.recovery('created', intent_id=current['id'], thread_id=str(uuid.uuid4()))
        self.recovery('persisted', intent_id=current['id'])
        new = self.recovery('activate', intent_id=current['id'])['intent']['new']
        claim = self.claim(self.g, self.t)
        observed = self.store.begin_hosted_observation(self.g, self.t, 'agent-a', new,
                                                       claim['claim_token'], True, 'f' * 64)
        self.assertEqual(observed['status'], 'observed')
        self.assertEqual(self.recovery('failed', intent_id=first['id'])['status'], 'late')
        self.assertEqual(self.store.read_route_pin('agent-a', new)['destination'], new)


class CachedRefreshHost(unittest.TestCase):
    def setUp(self):
        self.host = Host.__new__(Host)
        self.thread = HostedThread('one', SimpleNamespace(
            destination={'thread_id': 'old', 'codex_home': 'fixture-home'},
            permission_mode='full', mcp_servers={'fixture': {}},
            cwd='fixture-cwd', writable_roots=(), model=None, reasoning_effort=None))
        self.thread.attached = True
        self.thread.status = 'idle'
        self.work = Dispatch({'attempt_id': 'refresh'}, self.thread, {}, 0)
        self.host.threads = {self.thread.id: self.thread}
        self.host.log = mock.Mock()
        self.host.core = mock.Mock()
        self.host._settle = mock.Mock()
        self.host.current = self.work
        self.intent = {'id': 'refresh', 'phase': 'prepared', 'new': {'thread_id': 'candidate'}}

    def test_cancelled_or_abandoned_persistence_never_probes_or_activates(self):
        for abandoned in (False, True):
            self.host.core.reset_mock()
            self.host._settle.reset_mock()
            intent = dict(self.intent, phase='created')
            self.host.core.return_value = {'intent': dict(intent, phase='cancelled')}
            def request(work, method, params, handler):
                if method == 'thread/resume':
                    return handler({'thread': {'id': 'candidate'}}, None)
                self.assertEqual(method, 'thread/inject_items')
                work.abandoned = abandoned
                handler({}, None)
            self.host._request = request
            self.host._verify_mcp = mock.Mock()
            with mock.patch('aim_next.codex_host.thread_settings', return_value={}), \
                 mock.patch('aim_next.codex_host.settings_applied', return_value=True), \
                 mock.patch('aim_next.codex_host.recovery_fingerprint', return_value='f' * 64):
                self.host._recover_thread(self.work, intent)
            self.host._verify_mcp.assert_not_called()
            self.assertEqual(self.host.core.call_count, 0 if abandoned else 1)
            self.host._settle.assert_called_once_with(self.work, 'unavailable', None,
                                                      'abandoned' if abandoned else 'recovery_cancelled')

    def test_cached_error_reconciles_once_before_refresh(self):
        self.host._read_recovery = mock.Mock(return_value=self.intent)
        self.host.ensure_thread = mock.Mock()
        self.host._recover_thread = mock.Mock()
        for state in ('notLoaded', 'systemError'):
            self.thread.status, self.thread.attached = state, True
            self.host._prepare(self.work)
            self.assertFalse(self.thread.attached)
            self.host.ensure_thread.assert_called_once()
            self.host.ensure_thread.reset_mock()
            self.host._recover_thread.assert_not_called()

    def test_active_resume_survives_connector_failure_and_conflicting_history(self):
        self.thread.attached, self.thread.attaching = False, True
        self.host.replacing = None
        self.host._read_recovery = mock.Mock(return_value=None)
        child = SimpleNamespace(request=mock.Mock(), home=self.thread.home)
        self.host._verify_mcp = lambda request, tid, servers, ready, failed, **kw: failed('mcp_status_invalid')
        with mock.patch('aim_next.codex_host.settings_applied', return_value=True):
            self.host._resumed(child, self.thread, {'thread': {'id': self.thread.id, 'status': {'type': 'active'}}},
                               None, (self.thread.config, None, None, False))
        self.assertEqual(self.thread.status, 'active')
        self.assertFalse(self.thread.attaching)
        self.host._reconciled(child, self.thread, {'data': []}, None, recovery_id='refresh')
        self.assertEqual(self.thread.status, 'active')
        self.assertFalse(self.thread.attached)
        self.host.core.assert_not_called()

    def test_new_turn_during_reconciliation_survives_stale_last_turn(self):
        self.thread.attached, self.thread.attaching = False, True
        self.host.replacing = None
        child = SimpleNamespace(home=self.thread.home)
        self.host._notification(child, 'turn/started', {'threadId': self.thread.id, 'turn': {'id': 'late'}})
        self.host._reconciled(child, self.thread, {'data': [{'id': 'prior', 'status': 'completed'}]},
                              None, recovery_id='refresh')
        self.assertEqual(self.thread.active_turn, 'late')
        self.assertFalse(self.thread.attached)
        self.host.core.assert_not_called()

    def test_idle_resume_cannot_orphan_a_turn_that_just_started(self):
        child = SimpleNamespace(home=self.thread.home)
        self.host._notification(child, 'turn/started', {'threadId': self.thread.id, 'turn': {'id': 'late'}})
        self.thread.status = 'idle'  # older resume response
        self.host.core.return_value = {'turns': [{'turn_id': 'late'}]}
        self.host._reconciled(child, self.thread, {'data': [{'id': 'late', 'status': 'inProgress'}]},
                              None, recovery_id='refresh')
        self.assertEqual((self.thread.status, self.thread.active_turn), ('active', 'late'))
        self.assertIsNone(self.thread.orphaned_history_turn)
        self.host.core.assert_called_once_with('open_hosted_turns', [self.thread.id])

    def test_lost_start_resolves_only_on_its_own_terminal_turn(self):
        child = SimpleNamespace(home=self.thread.home, request=mock.Mock())
        self.host.children = {child.home: child}
        self.host.core.return_value = {}
        self.host._request(self.work, 'turn/start', {}, mock.Mock())
        def notify(method, **params):
            self.host._notification(child, method, dict(params, threadId=self.thread.id))
        notify('item/completed', turnId='exact', item={'type': 'userMessage', 'clientId': self.work.client_id})
        notify('turn/completed', turn={'id': 'other', 'status': 'completed'})
        self.assertIn(self.work.client_id, self.thread.pending_starts)
        notify('turn/completed', turn={'id': 'exact', 'status': 'completed'})
        self.assertNotIn(self.work.client_id, self.thread.pending_starts)

    def test_lost_start_reconciles_exact_client_from_history(self):
        child = SimpleNamespace(home=self.thread.home, request=mock.Mock())
        self.host.children = {child.home: child}
        self.host._request(self.work, 'turn/start', {}, mock.Mock())
        for client in ('theseus:other', self.work.client_id):
            self.host._last_turn(self.thread, {'data': [{'id': 'native', 'status': 'completed',
                'items': [{'type': 'userMessage', 'clientId': client}]}]})
            self.assertEqual(bool(self.thread.pending_starts), client != self.work.client_id)

    def test_uncertain_cached_thread_must_reconcile_before_recovery(self):
        self.thread.uncertain = True
        self.host._read_recovery = mock.Mock(return_value=self.intent)
        self.host.ensure_thread = mock.Mock()
        self.host._recover_thread = mock.Mock()
        self.host._prepare(self.work)
        self.assertFalse(self.thread.attached)
        self.assertIs(self.host.ensure_thread.call_args.args[0], self.thread)
        self.host._recover_thread.assert_not_called()

    def test_unanswered_native_start_blocks_recovery_even_after_idle_read(self):
        self.thread.pending_starts['theseus:expired'] = None
        self.host._request = mock.Mock()
        self.host._recover_thread(self.work, self.intent)
        self.host._request.assert_not_called()
        self.host.core.assert_not_called()
        self.host._settle.assert_called_once_with(self.work, 'unavailable', None, 'refresh_turn_open')

    def test_delegate_stopped_control_never_acquires_the_dispatch_slot(self):
        self.host.protected_homes = (self.thread.home,)
        self.host.monotonic = lambda: 0
        self.host.current = None
        self.thread.control_stopped = True
        self.thread.config.profile = SimpleNamespace(actor_id='one')
        self.host.ensure_thread = mock.Mock()
        self.host._read_recovery = mock.Mock(return_value=dict(self.intent, trigger={'grant_id': 'grant'}))
        with mock.patch('aim_next.codex_host.replace', return_value=self.thread.config):
            self.host.refresh_idle(self.thread.config, 'refresh')
        self.host.ensure_thread.assert_not_called()
        self.assertIsNone(self.host.current)
        self.assertFalse(self.host._control_busy(self.thread))

    def delayed_refresh(self, *, attached=True):
        self.now = 0
        self.host.monotonic = lambda: self.now
        self.host.current = self.host.stop_started = self.host.replacing = None
        self.host.stopping = False
        self.host.protected_homes = (self.thread.home,)
        self.thread.config.profile = SimpleNamespace(actor_id='one')
        self.thread.attached = attached
        self.peer = HostedThread('two', SimpleNamespace(destination={
            'thread_id': 'peer', 'codex_home': self.thread.home}))
        self.peer.active_turn = 'peer-turn'
        self.host.threads[self.peer.id] = self.peer
        self.child = SimpleNamespace(state='ready', pid=22, signals=set(), kill_at=None,
                                     ready_waiters=[], quota_due=None, signal=mock.Mock(),
                                     request=mock.Mock(), close_input=mock.Mock(), outbox=[],
                                     waiting={}, quota_request=None, suspect=None)
        self.host.children = {self.thread.home: self.child}
        self.host._attach = mock.Mock()
        del self.host._settle
        self.host.settle = mock.Mock()
        self.host._read_recovery = mock.Mock(return_value={
            'id': 'refresh', 'phase': 'ready', 'trigger': {'grant_id': 'grant'}})
        self.host.core.return_value = {'create': True}
        with mock.patch('aim_next.codex_host.replace', return_value=self.thread.config), \
             mock.patch('aim_next.codex_host.thread_settings', return_value={'developerInstructions': ''}), \
             mock.patch('aim_next.codex_host.recovery_fingerprint', return_value='f' * 64):
            self.host.refresh_idle(self.thread.config, 'refresh')
        self.assertEqual(self.host.current.refresh_id, 'refresh')
        self.now = 1
        self.host.apply_controls({'one': {'desired': 'stopped'}})

    def test_delegate_stop_during_thread_start_spares_shared_child_and_peer_turn(self):
        self.delayed_refresh()
        self.assertEqual(self.child.request.call_args[0][0], 'thread/start')
        started = self.child.request.call_args[0][2]
        self.assertTrue(self.host._control_busy(self.thread))  # End must still drain.
        deadline = self.host.next_deadline()
        self.now = 6
        self.host.advance_deadlines()
        self.child.signal.assert_not_called()
        self.assertEqual(self.child.state, 'ready')
        self.assertEqual(self.peer.active_turn, 'peer-turn')
        self.assertEqual(deadline, 20)
        # The delayed native answer can update its cancelled journal only.
        self.host.core.return_value = {'intent': dict(self.intent, phase='cancelled')}
        with mock.patch('aim_next.route_pins._destination'), \
             mock.patch('aim_next.codex_host.recovery_fingerprint', return_value='f' * 64):
            started({'thread': {'id': 'candidate'}}, None)
        self.assertEqual(self.host.core.call_args[0][3], 'created')
        self.assertEqual(self.child.request.call_count, 1)
        self.assertIsNone(self.host.current)
        self.assertIsNone(self.host.next_deadline())
        self.assertIs(self.host.threads['old'], self.thread)
        self.host.settle.assert_not_called()

    def test_delegate_stop_during_attach_and_after_expiry_never_terminates_peer(self):
        self.delayed_refresh(attached=False)
        self.host._attach.assert_called_once_with(self.thread)
        self.child.outbox = [b'pending']
        self.now = 21
        self.host.advance_deadlines()
        self.assertIsNone(self.host.current)
        self.assertIsNone(self.host.next_deadline())
        self.assertTrue(self.host._control_busy(self.thread))
        self.host.advance_deadlines()
        self.child.signal.assert_not_called()
        self.assertEqual(self.peer.active_turn, 'peer-turn')
        self.host._attach_failed(self.thread, 'unavailable')
        self.assertFalse(self.host._control_busy(self.thread))
        self.child.request.assert_not_called()

    def test_delegate_stop_keeps_ordinary_waiters_and_delivery_deadlines(self):
        self.delayed_refresh(attached=False)
        self.assertEqual(self.host.next_deadline(), 20)
        self.host.ensure_thread(self.thread, mock.Mock(), mock.Mock())
        self.assertEqual(self.host.next_deadline(), 6)
        self.host._attach_failed(self.thread, 'unavailable')
        self.assertIsNone(self.host.next_deadline())
        self.host.current = self.work  # Real delivery awaiting its turn/start reply.
        self.assertEqual(self.host.next_deadline(), 6)

    def test_delegate_stop_still_interrupts_and_escalates_a_real_turn(self):
        self.delayed_refresh()
        self.thread.active_turn = 'real-turn'
        self.host.apply_controls({'one': {'desired': 'stopped'}})
        self.assertEqual(self.child.request.call_args[0][:2],
                         ('turn/interrupt', {'threadId': 'old', 'turnId': 'real-turn'}))
        self.assertEqual(self.host.next_deadline(), 6)
        self.now = 6
        self.host.advance_deadlines()
        self.child.signal.assert_called_once_with(signal.SIGTERM)

    def test_delegate_unloaded_reconcile_keeps_the_request_for_retry(self):
        self.intent['trigger'] = {'kind': 'seat_refresh', 'grant_id': 'grant'}
        self.work.refresh_id = self.work.reconciled_recovery = 'refresh'
        self.host._read_recovery = mock.Mock(return_value=self.intent)
        self.host._refresh_busy = mock.Mock()
        for status in ('notLoaded', 'systemError'):
            self.thread.status = status
            self.host._prepare(self.work)
            self.host._refresh_busy.assert_not_called()
            self.host._settle.assert_called_with(self.work, 'unavailable', None, 'refresh_turn_open')

    def test_delegate_native_activity_cancels_instead_of_waiting(self):
        self.thread.active_turn = 'racing'
        self.intent['trigger'] = {'kind': 'seat_refresh', 'grant_id': 'grant'}
        with mock.patch('aim_next.codex_host.recovery_fingerprint', return_value='f' * 64):
            self.host._recover_thread(self.work, self.intent)
        self.host.core.assert_called_once_with('hosted_recovery', 'one', self.thread.config.destination,
                                               'refresh_busy', {'intent_id': 'refresh'}, 'f' * 64)

    def test_delegate_stale_schedule_cannot_send_or_take_an_owner_request(self):
        self.work.refresh_id = 'refresh'
        self.host._send = mock.Mock()
        self.host._recover_thread = mock.Mock()
        for successor in (None, self.intent, dict(self.intent, id='different', trigger={'grant_id': 'new'})):
            self.host._read_recovery = mock.Mock(return_value=successor)
            self.host._prepare(self.work)
        self.host._recover_thread.assert_not_called()
        self.host._send.assert_not_called()

    def test_native_turn_start_during_candidate_check_blocks_pin_change(self):
        def request(work, method, params, handler):
            self.assertEqual((method, params['threadId']), ('thread/resume', 'candidate'))
            handler({'thread': {'id': 'candidate'}}, None)

        def verify(request, candidate, servers, ready, failed, **kwargs):
            self.assertEqual(candidate, 'candidate')
            self.host._notification(SimpleNamespace(home=self.thread.home), 'turn/started',
                                    {'threadId': self.thread.id, 'turn': {'id': 'late'}})
            ready(())

        self.host._request = request
        self.host._verify_mcp = verify
        with mock.patch('aim_next.codex_host.thread_settings', return_value={}), \
             mock.patch('aim_next.codex_host.settings_applied', return_value=True):
            self.host._recover_thread(self.work, self.intent)
        self.assertEqual(self.thread.active_turn, 'late')
        self.host.core.assert_not_called()
        self.host._settle.assert_called_once_with(self.work, 'unavailable', None, 'refresh_turn_open')


class RefreshHost(HostCase):
    turns = [{'reply': 'Fresh-seat effect', 'reply_to_delivery': True}]

    def provision(self, *args, **kwargs):
        # The refresh checks below expect the role in the configured CLI
        # repository. The synthetic launcher has no seat files by default.
        role = self.root / 'docs' / 'seats' / (AGENT + '.md')
        role.parent.mkdir(parents=True, exist_ok=True)
        role.write_text('Synthetic seat for hosted refresh checks.')
        return super().provision(*args, **kwargs)

    def setUp(self):
        super().setUp()
        retain_case(self, self.root)

    def request_refresh(self):
        snapshot = self.store.view('lead', 'hosted_seat_refresh', {'workspace_id': 'w1', 'actor_ids': [AGENT]})
        self.assertNotIn('error', snapshot, snapshot)
        seats = [{k: s[k] for k in ('actor_id', 'execution_revision', 'thread_id')} for s in snapshot['seats']]
        return self.act('workspace.hosted_seat_refresh', {'seats': seats}, {'workspace_id': 'w1'},
                        {'workspace_revision': snapshot['workspace_revision']})

    def test_real_host_refreshes_once_and_ordinary_restart_resumes_new_pin(self):
        self.open_topic('Pending for the fresh agent')
        config, profile = self.config.read_bytes(), self.agent_profile.read_bytes()
        request = self.request_refresh()
        runner = self.runner()
        replaced = runner.event('host_thread_replaced')
        self.assertEqual(replaced['old_thread'], self.thread)
        self.assertEqual(replaced['intent'], request['intents'][0]['id'])
        runner.event('host_turn_end', status='completed', thread=replaced['new_thread'])
        self.assertFalse(self.pending())
        self.assertEqual(self.config.read_bytes(), config)
        self.assertEqual(self.agent_profile.read_bytes(), profile)
        self.stopped_cleanly(runner)
        restarted = self.runner()
        restarted.event('host_resume', thread=replaced['new_thread'])
        self.stopped_cleanly(restarted)
        starts = [r['in']['params'] for r in self.wire() if r.get('in', {}).get('method') == 'thread/start']
        self.assertEqual(len(starts), 2)
        self.assertEqual(len(self.fake_state()['threads']), 2)
        for settings in starts:
            self.assertIn(str(self.root / 'docs' / 'seats' / (AGENT + '.md')), settings['developerInstructions'])
            self.assertIn('current work from the board', settings['developerInstructions'])
        for key in ('cwd', 'approvalPolicy', 'approvalsReviewer', 'sandbox', 'model'):
            self.assertEqual(starts[0].get(key), starts[1].get(key))

    def test_provisioning_bootstrap_is_in_actual_start_input(self):
        starts = [r['in']['params'] for r in self.wire() if r.get('in', {}).get('method') == 'thread/start']
        self.assertEqual(len(starts), 1)
        self.assertIn(str(self.root / 'docs' / 'seats' / (AGENT + '.md')), starts[0]['developerInstructions'])

    def test_three_refused_claims_recover_once_across_runner_restarts(self):
        servers = {'fixture': {'url': 'https://mcp.example.org/fixture'}}
        route = json.loads(self.config.read_text())
        route.update(v=2, permission_mode='workspace', reasoning_effort=None, instructions='', mcp_servers=servers)
        self.config.write_text(json.dumps(route))
        script_file = self.home / 'fake-script.json'
        script = json.loads(script_file.read_text())
        unavailable = {'data': [{'name': 'fixture', 'httpOrigin': 'https://mcp.example.org',
                                 'runtimeStatus': 'failed'}]}
        script['mcp_status_by_thread'] = {self.thread: {'fixture': unavailable}}
        script_file.write_text(json.dumps(script))
        self.open_topic('Keep the initial delivery through connector recovery.')
        for attempt in range(3):
            runner = self.runner()
            runner.event('host_dispatch', outcome='unavailable', reason='mcp_runtime_unavailable')
            self.stopped_cleanly(runner)
            self.assertEqual(len(self.pending()), 1)
            self.assertEqual(set(self.fake_state()['threads']), {self.thread})
            with sqlite3.connect(str(self.db)) as db:
                db.execute("UPDATE recipient_schedule SET next_due_ms=0 WHERE recipient_id=?", (AGENT,))
        runner = self.runner()
        replacement = runner.event('host_thread_replaced')['new_thread']
        runner.event('host_turn_end', status='completed', thread=replacement)
        self.assertFalse(self.pending())
        self.stopped_cleanly(runner)
        self.assertEqual(set(self.fake_state()['threads']), {self.thread, replacement})
        requests = [row['in'] for row in self.wire() if 'in' in row]
        self.assertEqual([r['params']['threadId'] for r in requests if r.get('method') == 'turn/start'], [replacement])
        self.assertEqual(sum(r.get('method') == 'thread/start' for r in requests), 2)  # provision + recovery

    def test_manual_refresh_reconciles_old_thread_with_a_failed_connector(self):
        servers = {'fixture': {'url': 'https://mcp.example.org/fixture'}}
        route = json.loads(self.config.read_text())
        route.update(v=2, permission_mode='workspace', reasoning_effort=None, instructions='', mcp_servers=servers)
        self.config.write_text(json.dumps(route))
        script_file = self.home / 'fake-script.json'
        script = json.loads(script_file.read_text())
        unavailable = {'data': [{'name': 'fixture', 'httpOrigin': 'https://mcp.example.org',
                                 'runtimeStatus': 'failed'}]}
        script['mcp_status_by_thread'] = {self.thread: {'fixture': unavailable}}
        script_file.write_text(json.dumps(script))
        self.open_topic('Work retained across the failed connector.')
        self.request_refresh()

        runner = self.runner()
        replacement = runner.event('host_thread_replaced')['new_thread']
        runner.event('host_turn_end', status='completed', thread=replacement)
        self.assertFalse(self.pending())
        requests = [(request.get('method'), request.get('params', {}))
                    for row in self.wire() if (request := row.get('in'))]
        self.assertIn(replacement, [params['threadId'] for method, params in requests if method == 'mcpServerStatus/list'])
        self.assertIn(self.thread, [params['threadId'] for method, params in requests if method == 'thread/turns/list'])
        self.assertEqual([params['threadId'] for method, params in requests if method == 'turn/start'], [replacement])
        self.stopped_cleanly(runner)

    def test_recovery_activates_and_delivers_with_a_matching_connector_needing_sign_in(self):
        route = json.loads(self.config.read_text())
        names = ('drive', 'calendar', 'mail')
        route.update(v=2, permission_mode='workspace', reasoning_effort=None, instructions='',
                     mcp_servers={name: {'url': 'https://mcp.example.org/' + name} for name in names})
        self.config.write_text(json.dumps(route))
        script_file = self.home / 'fake-script.json'
        script = json.loads(script_file.read_text())
        replies = {name: {'data': [{'name': name, 'httpOrigin': 'https://mcp.example.org',
                                   'runtimeStatus': 'authenticationRequired', 'tools': {}}]} for name in names}
        script_file.write_text(json.dumps(dict(script, mcp_status_replies=replies)))
        self.open_topic('The replacement still receives this delivery.')
        self.request_refresh()
        runner = self.runner()
        replacement = runner.event('host_thread_replaced')['new_thread']
        runner.event('host_turn_end', status='completed', thread=replacement)
        self.assertFalse(self.pending())
        notices = self.sql("SELECT value FROM metadata WHERE key LIKE 'owner_signal.notice.connector:%'")
        self.assertCountEqual(
            [json.loads(row[0])['connector_alert'] for row in notices],
            [f"{AGENT} can't use {name} until you sign in again." for name in names],
        )
        self.assertEqual(self.store.view("lead", "health", {})["connector_sign_in"], [
            f"{AGENT} can't use calendar, drive or mail until you sign in again. "
            "Ask tony-hands for the sign-in links. They work after the next restart.",
        ])
        starts = [row['in']['params'] for row in self.wire() if row.get('in', {}).get('method') == 'turn/start']
        self.assertEqual(starts[0]['threadId'], replacement)
        self.assertIn('unavailable until signed in: drive, calendar, mail.', starts[0]['input'][-1]['text'])
        self.stopped_cleanly(runner)

    def test_connector_refusal_keeps_the_prepared_replacement_for_retry(self):
        servers = {'fixture': {'command': '/usr/bin/python3', 'args': ['fixture.py']}}
        route = json.loads(self.config.read_text())
        route.update(v=2, permission_mode='workspace', reasoning_effort=None, instructions='', mcp_servers=servers)
        self.config.write_text(json.dumps(route))
        script_file = self.home / 'fake-script.json'
        script = json.loads(script_file.read_text())
        script_file.write_text(json.dumps(dict(script, missing_replacement_mcp_status=True)))
        self.open_topic('Wait for the replacement connector.')
        self.request_refresh()
        first = self.runner()
        first.event('host_recovery_waits', reason='mcp_status_invalid')
        destination = {'kind': route['kind'], 'protocol_version': 1,
                       'codex_home': route['codex_home'], 'thread_id': self.thread}
        pin = self.store.resolve_hosted_route(AGENT, destination)
        self.assertEqual(pin['destination']['thread_id'], self.thread)
        threads = self.fake_state()['threads']
        new_thread, = set(threads) - {self.thread}
        self.assertTrue(threads[new_thread]['persisted'])
        self.stopped_cleanly(first)
        # Retry the original delivery without manufacturing another wake.
        self.assertEqual(len(self.pending()), 1)
        with sqlite3.connect(str(self.db)) as db:
            db.execute("UPDATE recipient_schedule SET next_due_ms=0 WHERE recipient_id=?", (AGENT,))
        script_file.write_text(json.dumps(dict(script, turns=self.turns * 2)))
        second = self.runner()
        second.event('host_thread_replaced', new_thread=new_thread)
        second.event('host_turn_end', status='completed', thread=new_thread)
        self.assertFalse(self.pending())
        self.post('Work after repairing the replacement connector.')
        second.event('host_turn_end', status='completed', thread=new_thread)
        self.assertFalse(self.pending())
        self.stopped_cleanly(second)
        starts = [row['in']['params'] for row in self.wire() if row.get('in', {}).get('method') == 'thread/start']
        self.assertEqual(len(starts), 2)
        self.assertEqual(starts[-1]['config']['mcp_servers'], servers)

    def test_delegate_cli_idle_switch_starts_no_turn_then_handles_next_real_delivery(self):
        from aim_next.profile import write_profile
        self.act('workspace.create', {'id': 'w1', 'title': 'Idle refresh', 'team': [AGENT]}, {})
        state = self.store.view('lead', 'workspace', {'workspace_id': 'w1'})['workspace']
        operator = self.act('workspace.agent_invite', {'name': 'Operator', 'harness': 'codex'},
                            {'workspace_id': 'w1'}, {'workspace_revision': state['version']})['agent']['id']
        profile = self.lead_profile.parent / 'operator.json'
        write_profile(profile, self.db, self.store.instance_id, operator, binding=self.binding)

        def cli(who, *args):
            answer = subprocess.run([str(self.cli), '--profile', str(who), *args],
                                    capture_output=True, text=True, timeout=10)
            self.assertEqual(answer.returncode, 0, answer.stdout + answer.stderr)
            return answer.stdout

        grant = ('seat-refresh-delegate', 'w1', operator)
        request = ('seat-refresh', 'w1', AGENT)
        runner = self.runner()
        runner.event('host_resume', thread=self.thread)
        self.assertIn('Granted seat refresh for %s in w1' % operator, cli(self.lead_profile, *grant))
        self.assertIn(operator, cli(profile, *request, '--status'))
        first = cli(profile, *request, '--operation', 'idle-switch')
        replaced = runner.event('host_thread_replaced')
        self.assertEqual(replaced['requested_by'], operator)
        self.assertEqual(replaced['old_thread'], self.thread)
        self.assertIn(replaced['intent'], first)
        self.assertEqual(cli(profile, *request, '--operation', 'idle-switch'), first)
        self.assertEqual(self.sql('SELECT count(*) FROM wake_attempts'), [(0,)])
        self.assertEqual(self.fake_state()['threads'][replaced['new_thread']]['turns'], [])
        self.assertIn('Revoked seat refresh for %s in w1' % operator, cli(self.lead_profile, *grant, '--off'))
        self.open_topic('First real notice after idle switch')
        runner.event('host_turn_end', status='completed', thread=replaced['new_thread'])
        self.assertEqual(self.fake_state()['threads'][self.thread]['turns'], [])
        self.assertFalse(self.pending())
        self.stopped_cleanly(runner)

    def test_zero_pending_intent_waits_for_real_delivery_then_intercepts_it(self):
        self.act('workspace.create', {'id': 'w1', 'title': 'Idle refresh', 'team': [AGENT]}, {})
        self.request_refresh()
        runner = self.runner()
        runner.event('host_resume', thread=self.thread)
        self.assertEqual(len(self.fake_state()['threads']), 1)
        self.assertFalse(self.pending())
        self.open_topic('First real delivery after idle refresh')
        replaced = runner.event('host_thread_replaced')
        runner.event('host_turn_end', status='completed', thread=replaced['new_thread'])
        self.assertFalse(self.pending())
        self.assertEqual(len(self.fake_state()['threads']), 2)
        old = self.fake_state()['threads'][self.thread]
        self.assertEqual(old['turns'], [])
        self.stopped_cleanly(runner)

    def test_real_cli_saved_refresh_replays_after_activation_and_status_is_a_read(self):
        self.open_topic('A real CLI request')
        args = [str(self.cli), '--profile', str(self.lead_profile), 'seat-refresh', 'w1', AGENT,
                '--operation', 'owner-refresh-saved']
        first = subprocess.run(args, capture_output=True, text=True, timeout=10)
        self.assertEqual(first.returncode, 0, first.stdout+first.stderr)
        saved = self.lead_profile.parent/'lead.outbox'/'owner-refresh-saved.request.json'
        exact = saved.read_bytes()
        runner = self.runner()
        replaced = runner.event('host_thread_replaced')
        runner.event('host_turn_end', status='completed', thread=replaced['new_thread'])
        # Treat the first response as lost: retry the saved operation after its
        # actual pin changed, rather than recapturing a second refresh.
        again = subprocess.run(args, capture_output=True, text=True, timeout=10)
        self.assertEqual(again.returncode, 0, again.stdout+again.stderr)
        self.assertEqual(saved.read_bytes(), exact)
        state = subprocess.run([str(self.cli), '--profile', str(self.lead_profile), 'seat-refresh', 'w1', AGENT, '--status'],
                               capture_output=True, text=True, timeout=10)
        self.assertEqual(state.returncode, 0, state.stdout+state.stderr)
        self.assertIn(replaced['new_thread'], state.stdout)
        self.assertEqual(len(self.fake_state()['threads']), 2)
        self.stopped_cleanly(runner)


class ManagedRefreshHost(managed_fixtures.RunningSeatHost):
    def setUp(self):
        super().setUp()
        retain_case(self, self.root)

    def refresh_actor(self, named):
        state = self.store.view('lead', 'hosted_seat_refresh', {'workspace_id':'w1', 'actor_ids':[named]})
        self.assertNotIn('error', state, state)
        seats = [{k:s[k] for k in ('actor_id','execution_revision','thread_id')} for s in state['seats']]
        return self.act('workspace.hosted_seat_refresh', {'seats':seats}, {'workspace_id':'w1'},
                        {'workspace_revision':state['workspace_revision']})

    def test_managed_seat_replaces_and_receives_real_next_delivery(self):
        (self.home/'fake-script.json').write_text(json.dumps({'turns':[
            {'reply':'Managed initial reply', 'reply_to_delivery':True},
            {'reply':'Managed fresh reply', 'reply_to_delivery':True}]}))
        runner = self.runner('--seat-template', AGENT)
        identity = self.add_seat()['seat_request_id']
        runner.event('seat_step', seat_id=identity, state='ready')
        seat = self.seat(identity)
        runner.event('host_turn_end', thread=seat['thread_id'], status='completed')
        self.refresh_actor(seat['agent_id'])
        conversation = self.store.view('lead','conversation',{'workspace_id':'w1'})['conversation']['topic_id']
        self.act('message.post', {'body':'Managed refresh delivery','addressees':[seat['agent_id']],'intent':'tell'},
                 {'topic_id':conversation})
        changed = runner.event('host_thread_replaced', actor=seat['agent_id'])
        self.assertNotEqual(changed['new_thread'], seat['thread_id'])
        runner.event('host_turn_end', thread=changed['new_thread'], status='completed')
        self.assertEqual(self.seat(identity)['thread_id'], seat['thread_id'], 'original managed identity stays immutable')
        self.assertEqual(self.sql('SELECT count(*) FROM messages WHERE author_id=?',(seat['agent_id'],)), [(2,)])
        self.stop_clean(runner)

    def test_actual_open_turn_waits_without_interrupt_until_peer_drives_completion(self):
        (self.home/'fake-script.json').write_text(json.dumps({'turns':[
            {'no_cli':True, 'hold':'release'},
            {'reply':'Peer work', 'reply_to_delivery':True},
            {'reply':'Fresh pending work', 'reply_to_delivery':True}]}))
        runner = self.runner('--seat-template', AGENT)
        self.open_topic('An open operator turn')
        runner.event('settled', outcome='handed')
        self.refresh_actor(AGENT)
        self.post('Further work while the old turn is open')
        runner.event('host_recovery_waits', actor=AGENT, reason='refresh_turn_open')
        self.assertEqual(len(self.fake_state()['threads']), 1)
        self.assertFalse([r for r in self.wire() if r.get('in',{}).get('method')=='turn/interrupt'])
        (self.home/('release-'+self.thread)).write_text('complete the captured synthetic turn')
        identity = self.add_seat()['seat_request_id']
        runner.event('host_turn_end', thread=self.thread, status='completed')
        changed = runner.event('host_thread_replaced', actor=AGENT)
        runner.event('host_turn_end', thread=changed['new_thread'], status='completed')
        peer = self.seat(identity)
        if peer['state'] != 'ready':
            runner.event('seat_step', seat_id=identity, state='ready')
            peer = self.seat(identity)
        if not any(e.get('event')=='host_turn_end' and e.get('thread')==peer['thread_id']
                   and e.get('status')=='completed' for e in runner.events):
            runner.event('host_turn_end', thread=peer['thread_id'], status='completed')
        self.assertFalse([r for r in self.wire() if r.get('in',{}).get('method')=='turn/interrupt'])
        self.stop_clean(runner)


for _base in (managed_fixtures.RunningSeatHost, HostCase):
    for _name in _base.__dict__:
        if _name.startswith('test_'):
            setattr(ManagedRefreshHost, _name, None)


for _name in HostCase.__dict__:
    if _name.startswith('test_'):
        setattr(RefreshHost, _name, None)

del RecoveryCase, HostCase


if __name__ == '__main__':
    unittest.main()
