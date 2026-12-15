from __future__ import annotations

import json
from pathlib import Path
import unittest
import uuid

from aim_next.hosted_seats import ACTIVE_LIMIT
from aim_next.route_pins import RoutePinError
import test_hosted_seat_1002 as base


class SeatEnd(base.HostedSeatCore):
    # Reuse only setup helpers; predecessor behavior remains in its own suite.
    def end(self, seat, actor='owner', op=None, revision=None):
        return self.command('workspace.hosted_seat_end', {},
            {'workspace_id': 'w1', 'seat_request_id': seat['id']},
            {'seat_revision': seat['version'] if revision is None else revision}, actor, op)

    def ended_intent(self, seat):
        answer = self.end(seat)
        self.assertEqual(answer.get('status'), 'committed', answer)
        self.assertEqual(answer['result']['seat']['state'], 'ending')
        return answer['result']['seat']

    def end_pin(self, guard, token, seat):
        return next(row['end_pin'] for row in self.store.hosted_seat_endings(guard, token)['seats']
                    if row['id'] == seat['id'])

    def retire(self, guard, token, seat):
        return self.store.hosted_seat_retire(guard, token, seat['id'], seat['version'], self.end_pin(guard, token, seat))

    def test_end_owner_revision_and_duplicate_exact_receipt(self):
        seat = self.added()['seat']
        self.assertEqual(self.end(seat, actor='agent-a')['error']['code'], 'FORBIDDEN')
        self.assertEqual(self.end(seat, revision=0)['error']['code'], 'REVISION_CONFLICT')
        first = self.end(seat, op='end-exact')
        self.assertEqual(first.get('status'), 'committed', first)
        self.assertEqual(self.end(seat, op='end-exact'), first)
        self.assertEqual(self.store.view('owner', 'operation', {'operation_id': 'end-exact'}), first)
        duplicate = self.end(seat)
        self.assertEqual(duplicate['result']['seat']['version'], first['result']['seat']['version'])
        self.assertEqual(self.sql("SELECT count(*) FROM hosted_seat_events WHERE state='ending'"), [(1,)])

    def test_end_fences_setup_and_preserves_identity_events_and_late_thread(self):
        self.added()
        with self.store.runner_guard('host') as guard:
            token = self.store.acquire_runner(guard)['runner_token']
            sent = self.to_stage(guard, token, 'starting')
            ending = self.ended_intent(sent)
            stopped = self.store.hosted_seat_step(guard, token, sent['id'], sent['version'], 'persist',
                {'thread_id': '12345678-1234-4234-8234-000000000001'})['seat']
            self.assertEqual(stopped['state'], 'ending')
            self.assertEqual(stopped['thread_id'], '12345678-1234-4234-8234-000000000001')
            self.assertIsNone(self.store.hosted_seat_claim(guard, token)['seat'])
            final = self.retire(guard, token, stopped)
            self.assertEqual(final['seat']['state'], 'ended')
        self.assertEqual(self.sql('SELECT inviter_id,owner_id,role FROM hosted_seats'), [('owner', 'owner', sent['role'])])
        self.assertEqual(self.sql('SELECT count(*) FROM messages'), [(0,)])
        self.assertEqual(self.store.view('owner', 'hosted_seat', {'workspace_id':'w1', 'seat_request_id':sent['id']})['seat']['state'], 'ended')
        self.assertFalse(ending['retryable'])

    def test_ready_end_fences_operator_claims_retires_pin_and_never_readds(self):
        self.added()
        with self.store.runner_guard('host') as guard:
            token = self.store.acquire_runner(guard)['runner_token']
            ready = self.to_stage(guard, token, 'ready')
            pin = json.loads(self.sql("SELECT value FROM metadata WHERE key LIKE 'route_pin.v1:%'")[0][0])
            ending = self.ended_intent(ready)
            self.assertIsNone(self.store.hosted_seat_route(guard, token, 0)['seat'])
            self.assertEqual(self.store.runner_schedule([])['hosted_seats']['ready_seq'], 0)
            claim = self.store.claim_wakes(guard, token, ['release-scribe'])
            self.assertFalse(claim.get('claims'), claim)
            retired = self.retire(guard, token, ending)
            self.assertEqual(retired['seat']['state'], 'ended', retired)
            self.assertEqual(self.sql("SELECT count(*) FROM metadata WHERE key LIKE 'route_pin.v1:%' OR key LIKE 'hosted_control.v1:%'"), [(0,)])
            with self.assertRaises(RoutePinError):
                self.store.provision_route_pin(guard, 'release-scribe', pin['destination'], owner_id='owner')
        collision = self.add()['error']
        self.assertEqual(collision['code'], 'SEAT_NAME_RESERVED')
        self.assertIn('Choose a different name.', collision['message'])
        workspace = {'workspace_id': 'w1'}
        version = self.sql("SELECT version FROM workspaces WHERE id='w1'")[0][0]
        card_collision = self.command('workspace.hosted_seat_add',
            {'name': 'release SCRIBE', 'role': 'Check', 'create_only': True}, workspace, {'workspace_revision': version})
        self.assertEqual(card_collision['error']['code'], 'SEAT_NAME_RESERVED')
        # A pre-existing formatted name still holds its original canonical ID.
        self.sql("UPDATE actors SET name=? WHERE id='release-scribe'", ('`Release scribe`',))
        created = self.command('workspace.create', {'id': 'w2', 'title': 'Another outcome'})
        self.assertEqual(created['status'], 'committed', created)
        other_collision = self.command('workspace.hosted_seat_add', {'name': 'Release-scribe', 'role': 'Check'},
            {'workspace_id': 'w2'}, {'workspace_revision': 1})
        self.assertEqual(other_collision['error']['code'], 'SEAT_NAME_RESERVED')
        self.assertEqual(self.sql('SELECT count(*) FROM hosted_seats'), [(1,)])
        retry = self.command('workspace.hosted_seat_retry', {}, {'workspace_id':'w1', 'seat_request_id':ready['id']}, {'seat_revision':retired['seat']['version']})
        self.assertEqual(retry['error']['code'], 'SEAT_ENDED')
        self.assertEqual(self.sql('SELECT count(*) FROM messages'), [(1,)])
        self.assertEqual(self.sql("SELECT count(*) FROM deliveries WHERE recipient_id='release-scribe' AND state='pending'"), [(1,)])

    def test_end_disabled_departed_route_keeps_exact_history_and_cap_reuse(self):
        seats = [self.added(name='Seat %s' % n)['seat'] for n in range(ACTIVE_LIMIT)]
        self.assertEqual(self.add(name='No slot')['error']['code'], 'SEAT_LIMIT')
        self.sql("UPDATE actors SET enabled=0 WHERE id=?", (seats[0]['agent_id'],))
        self.sql("DELETE FROM workspace_members WHERE actor_id=?", (seats[0]['agent_id'],))
        ending = self.ended_intent(seats[0])
        self.assertEqual(self.add(name='Still occupied')['error']['code'], 'SEAT_LIMIT')
        with self.store.runner_guard('host') as guard:
            token = self.store.acquire_runner(guard)['runner_token']
            batch = self.store.hosted_seat_endings(guard, token)['seats']
            self.assertEqual([s['id'] for s in batch], [ending['id']])
            self.retire(guard, token, ending)
        self.assertEqual(self.add(name='New slot')['status'], 'committed')
        self.assertEqual(self.sql('SELECT count(*) FROM hosted_seats'), [(ACTIVE_LIMIT + 1,)])

    def test_end_waits_for_an_admitted_claim_and_stale_route_refusal_is_harmless(self):
        self.added()
        with self.store.runner_guard('host') as guard:
            token = self.store.acquire_runner(guard)['runner_token']
            ready = self.to_stage(guard, token, 'ready')
            claims = self.store.claim_wakes(guard, token, ['release-scribe'])
            self.assertTrue(claims['claims'], claims)
            ending = self.ended_intent(ready)
            refusal = self.store.hosted_seat_route_refuse(guard, token, ready['id'], ready['version'])
            self.assertEqual(refusal['seat']['state'], 'ending')
            retired = self.retire(guard, token, ending)
            self.assertFalse(retired['retired']); self.assertEqual(retired['reason'], 'turn_active')
            controls = self.store.hosted_controls(guard, token, ['release-scribe'])
            self.assertTrue(controls['controls']['release-scribe']['ending'])
            self.assertEqual(controls['controls']['release-scribe']['desired'], 'running')

    def test_late_creation_after_retirement_keeps_audit_without_reopening(self):
        self.added()
        with self.store.runner_guard('host') as guard:
            token = self.store.acquire_runner(guard)['runner_token']
            sent = self.to_stage(guard, token, 'starting')
            ending = self.ended_intent(sent)
            self.retire(guard, token, ending)
            late = self.store.hosted_seat_late_thread(guard, token, sent['id'], sent['version'], '12345678-1234-4234-8234-000000000005')['seat']
            self.assertEqual((late['state'], late['thread_id']), ('ended', '12345678-1234-4234-8234-000000000005'))
            self.assertIsNone(self.store.hosted_seat_route(guard, token, 0)['seat'])
            self.assertEqual(self.sql('SELECT count(*) FROM messages'), [(0,)])

    def test_retirement_refuses_a_changed_pin_without_deleting_it(self):
        self.added()
        with self.store.runner_guard('host') as guard:
            token = self.store.acquire_runner(guard)['runner_token']
            ready = self.to_stage(guard, token, 'ready')
            ending = self.ended_intent(ready)
            key, raw = self.sql("SELECT key,value FROM metadata WHERE key LIKE 'route_pin.v1:%'")[0]
            altered = json.loads(raw); altered['destination']['thread_id'] = '12345678-1234-4234-8234-000000000099'
            changed = json.dumps(altered)
            self.sql('UPDATE metadata SET value=? WHERE key=?', (changed, key))
            refused = self.store.hosted_seat_retire(guard, token, ending['id'], ending['version'], json.loads(raw))
            self.assertEqual(refused.get('retired'), False, refused)
            self.assertEqual(refused['reason'], 'pin_conflict')
            self.assertEqual(self.store.hosted_seat_endings(guard, token)['seats'][0]['end_pin_error'], 'pin_conflict')
            self.assertEqual(self.sql('SELECT value FROM metadata WHERE key=?', (key,)), [(changed,)])
            self.sql('UPDATE metadata SET value=? WHERE key=?', (raw, key))
            final = self.retire(guard, token, ending)
            self.assertTrue(final['retired'], final)

    def refresh_thread(self, guard, token, actor, previous_pin):
        snapshot = self.store.view('owner', 'hosted_seat_refresh', {'workspace_id': 'w1', 'actor_ids': [actor]})
        selected = {key: snapshot['seats'][0][key] for key in ('actor_id', 'execution_revision', 'thread_id')}
        requested = self.command('workspace.hosted_seat_refresh', {'seats': [selected]}, {'workspace_id': 'w1'},
                                 {'workspace_revision': snapshot['workspace_revision']})
        self.assertEqual(requested['status'], 'committed', requested)
        identity = requested['result']['intents'][0]['id']
        original = previous_pin['destination']
        current = dict(original, thread_id=str(uuid.uuid4()))
        for phase, args in [('creating', {}), ('created', {'thread_id': current['thread_id']}),
                            ('persisted', {}), ('activate', {})]:
            result = self.store.hosted_recovery(guard, token, actor, original, phase, dict(args, intent_id=identity), 'f' * 64)
        self.assertEqual(result['intent']['phase'], 'committed')
        return self.store.read_route_pin(actor, current)

    def test_refreshed_end_fences_the_pin_and_waits_on_the_current_threads_turn(self):
        self.added()
        Path(self.plan()['codex_home']).mkdir()
        with self.store.runner_guard('host') as guard:
            token = self.store.acquire_runner(guard)['runner_token']
            ready = self.to_stage(guard, token, 'ready')
            actor = ready['agent_id']
            original = json.loads(self.sql("SELECT value FROM metadata WHERE key LIKE 'route_pin.v1:%'")[0][0])
            older = self.refresh_thread(guard, token, actor, original)
            current = self.refresh_thread(guard, token, actor, older)
            thread = current['destination']['thread_id']
            claim = self.store.claim_wakes(guard, token, [actor])['claims'][0]
            handed = self.store.finish_wake(guard, token, claim['claim_token'], 'handed', dict(
                thread_id=thread, turn_id='active-refresh', mode='start',
                client_id='theseus:' + claim['attempt_id'], announced_seq=claim['captured_seq']))
            self.assertEqual(handed['status'], 'settled', handed)
            ending = self.ended_intent(ready)
            self.assertEqual(self.end_pin(guard, token, ending), current)
            self.assertEqual(ending['thread_id'], original['destination']['thread_id'])

            def retire(version, pin):
                return self.store.hosted_seat_retire(guard, token, ending['id'], version, pin)

            before = self.sql("SELECT key,value FROM metadata WHERE key LIKE 'route_pin.v1:%' OR key LIKE 'hosted_control.v1:%' ORDER BY key")
            self.assertEqual(retire(ending['version'] - 1, current)['reason'], 'seat_changed')
            self.assertEqual(retire(ending['version'], older)['reason'], 'pin_changed')
            self.assertEqual(retire(ending['version'], None)['reason'], 'pin_changed')
            self.assertEqual(retire(ending['version'], dict(current, v=True))['reason'], 'pin_changed')
            self.assertEqual(retire(ending['version'], current)['reason'], 'turn_active')
            self.assertEqual(self.sql("SELECT key,value FROM metadata WHERE key LIKE 'route_pin.v1:%' OR key LIKE 'hosted_control.v1:%' ORDER BY key"), before)
            self.assertEqual(self.sql("SELECT count(*) FROM hosted_seat_events WHERE state='ended'"), [(0,)])

            self.store.end_hosted_turn(guard, token, thread, 'active-refresh', 'completed')
            key, raw = next((key, raw) for key, raw in before if key.startswith('route_pin.v1:'))
            # Change the live pin after the drain snapshot without changing the
            # seat version. Exercise the transaction's independent pin fence.
            self.sql('UPDATE metadata SET value=? WHERE key=?', (json.dumps(original), key))
            self.assertEqual(self.end_pin(guard, token, ending), original)
            self.assertEqual(retire(ending['version'], current)['reason'], 'pin_changed')
            self.assertEqual(json.loads(self.sql('SELECT value FROM metadata WHERE key=?', (key,))[0][0]), original)
            self.sql('UPDATE metadata SET value=? WHERE key=?', (raw, key))
            self.assertTrue(retire(ending['version'], current)['retired'])
            self.assertTrue(retire(ending['version'], current)['retired'])
            self.assertEqual(self.sql("SELECT count(*) FROM hosted_seat_events WHERE state='ended'"), [(1,)])
            self.assertEqual(self.sql("SELECT count(*) FROM metadata WHERE key LIKE 'hosted_recovery_receipt.v1:%'"), [(2,)])


# Do not inherit/re-run the predecessor's tests in this suite.
for _name in list(base.HostedSeatCore.__dict__):
    if _name.startswith('test_'):
        setattr(SeatEnd, _name, None)

if __name__ == '__main__':
    unittest.main()
