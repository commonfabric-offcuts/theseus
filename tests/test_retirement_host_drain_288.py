from __future__ import annotations

from dataclasses import dataclass
import json
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from aim_next.codex_host import Host, HostedThread
from aim_next.hosted_recovery import PREFIX as RECOVERY_PREFIX
from aim_next.profile import load_profile, write_profile
from aim_next.seat_host import SeatHost
import test_hosted_seat_1002 as base

NEW_THREAD = '12345678-1234-4234-8234-000000000099'


class RetirementDrain(unittest.TestCase):
    setUp_store = base.HostedSeatCore.setUp_store
    command = base.HostedSeatCore.command
    sql = base.HostedSeatCore.sql
    workspace = base.HostedSeatCore.workspace
    add = base.HostedSeatCore.add
    added = base.HostedSeatCore.added
    claim = base.HostedSeatCore.claim
    step = base.HostedSeatCore.step
    plan = base.HostedSeatCore.plan
    to_stage = base.HostedSeatCore.to_stage

    def setUp(self):
        self.setUp_store()
        self.workspace()
        self.now = 1_800_000_000_000
        for module in ('delivery', 'hosted_seats', 'retirements', 'retirement_undo'):
            mock = patch('aim_next.' + module + '._now_ms', side_effect=lambda: self.now)
            mock.start()
            self.addCleanup(mock.stop)

    def advance_minute(self, guard, token):
        for _ in range(3):
            self.now += 20_000
            self.assertEqual(self.store.renew_runner(guard, token)['status'], 'renewed')

    def retire(self, seat):
        answer = self.command('agent.retire', {}, {'actor_id': seat['agent_id']})
        self.assertEqual(answer['status'], 'committed', answer)
        return answer['result']

    def test_due_work_starts_end_atomically_and_waits_for_a_running_turn(self):
        self.added()
        with self.store.runner_guard('test-host') as guard:
            token = self.store.acquire_runner(guard)['runner_token']
            ready = self.to_stage(guard, token, 'ready')
            agent, thread = ready['agent_id'], ready['thread_id']
            claim = self.store.claim_wakes(guard, token, [agent])['claims'][0]
            handed = self.store.finish_wake(guard, token, claim['claim_token'], 'handed', turn={
                'thread_id': thread, 'turn_id': 'running', 'mode': 'start',
                'client_id': 'theseus:' + claim['attempt_id'], 'announced_seq': claim['captured_seq'],
            })
            self.assertEqual(handed['wake_status'], 'handed')
            binding = self.store._recovery_binding(agent)
            probe = dict(thread_id=thread, turn_id='running', capable=True, runner_token=token)
            self.sql('INSERT INTO metadata(key,value) VALUES (?,?)', (RECOVERY_PREFIX + agent, json.dumps(
                dict(v=1, binding=binding, probe=probe, streak=[], intent=None, receipt=None))))
            retirement = self.retire(ready)
            identity = retirement['retirement_id']
            self.assertEqual(self.store.runner_schedule([agent])['hosted_seats']['retirement_due_ms'],
                             retirement['undo_until_ms'])
            early = self.store.hosted_seat_endings(guard, token)
            self.assertEqual(early['seats'], [])
            self.assertEqual(self.sql('SELECT version,end_state FROM hosted_seats'), [(ready['version'], None)])
            stale_action = self.command('message.post', {'body': 'From the old actor'},
                                        {'topic_id': 'unused'}, actor=agent)
            self.assertEqual(stale_action['error']['code'], 'INVALID_ACTOR')
            self.advance_minute(guard, token)
            ending, = self.store.hosted_seat_endings(guard, token)['seats']
            self.assertEqual(self.store.view('owner', 'retirement', {'retirement_id': identity})['state'], 'finalized')
            empty = self.store.hosted_seat_retire(guard, token, ending['id'], ending['version'])
            self.assertEqual(empty['reason'], 'drain_required')
            blocked = self.store.hosted_seat_retire(guard, token, ending['id'], ending['version'], ending['drain'])
            self.assertEqual(blocked['reason'], 'turn_active')
            self.assertEqual(self.sql("SELECT count(*) FROM metadata WHERE key LIKE 'route_pin.v1:%'"), [(1,)])
            self.store.end_hosted_turn(guard, token, thread, 'running', 'completed')
            ended = self.store.hosted_seat_retire(guard, token, ending['id'], ending['version'], ending['drain'])
            self.assertTrue(ended['retired'], ended)
            self.assertIsNone(self.store.hosted_seat_endings(guard, token)['retirement_due_ms'])

    def test_core_refuses_stale_pin_and_version_then_accepts_a_new_observation(self):
        self.added()
        with self.store.runner_guard('test-host') as guard:
            token = self.store.acquire_runner(guard)['runner_token']
            ready = self.to_stage(guard, token, 'ready')
            self.retire(ready)
            self.advance_minute(guard, token)
            ending, = self.store.hosted_seat_endings(guard, token)['seats']
            key, raw = self.sql("SELECT key,value FROM metadata WHERE key LIKE 'route_pin.v1:%'")[0]
            old = json.loads(raw)
            new = dict(old, destination=dict(old['destination'], thread_id=NEW_THREAD))
            # Model the exact committed receipt of same-binding native recovery
            # and the corresponding authoritative pin changing during drain.
            recovery = dict(v=1, binding=old['binding'], receipt=dict(
                phase='committed', origin=old['destination'], new=new['destination']))
            self.sql('INSERT INTO metadata(key,value) VALUES (?,?)',
                     (RECOVERY_PREFIX + ready['agent_id'], json.dumps(recovery)))
            self.sql('UPDATE metadata SET value=? WHERE key=?', (json.dumps(new), key))
            stale = self.store.hosted_seat_retire(guard, token, ending['id'], ending['version'], ending['drain'])
            self.assertEqual(stale['reason'], 'pin_changed')
            self.assertEqual(self.sql('SELECT value FROM metadata WHERE key=?', (key,)), [(json.dumps(new),)])
            current, = self.store.hosted_seat_endings(guard, token)['seats']
            self.assertEqual(current['drain']['pin'], new)
            self.sql('UPDATE hosted_seats SET version=version+1 WHERE id=?', (current['id'],))
            stale = self.store.hosted_seat_retire(guard, token, current['id'], current['version'], current['drain'])
            self.assertEqual(stale['reason'], 'seat_changed')
            revised, = self.store.hosted_seat_endings(guard, token)['seats']
            self.assertTrue(self.store.hosted_seat_retire(guard, token, revised['id'], revised['version'],
                                                        revised['drain'])['retired'])
            self.assertEqual(self.sql('SELECT value FROM metadata WHERE key=?', (key,)), [])

    def test_pending_setup_is_suspended_without_native_changes_until_undo(self):
        seat = self.added()['seat']
        before = self.sql('SELECT * FROM hosted_seats')
        result = self.retire(seat)
        with self.store.runner_guard('test-host') as guard:
            token = self.store.acquire_runner(guard)['runner_token']
            self.assertIsNone(self.claim(guard, token))
            self.assertFalse(self.store.runner_schedule([])['hosted_seats']['pending'])
            direct = self.command('workspace.hosted_seat_end', {}, {'workspace_id': 'w1', 'seat_request_id': seat['id']},
                                  {'seat_revision': seat['version']})
            self.assertEqual(direct['error']['code'], 'RETIREMENT_HOLDING')
            self.assertEqual(self.sql('SELECT * FROM hosted_seats'), before)
            undo = self.command('agent.retire_undo', {}, {'retirement_id': result['retirement_id']})
            self.assertEqual(undo['status'], 'committed', undo)
            self.assertEqual(self.sql('SELECT * FROM hosted_seats'), before)
            admitted = self.claim(guard, token)
            denied = self.command('agent.retire', {}, {'actor_id': admitted['agent_id']})
            self.assertEqual(denied['error']['code'], 'AGENT_BUSY')
            self.assertFalse(denied['recorded'])

    def test_undo_reoffers_a_ready_seat_without_reusing_a_stale_route_refusal(self):
        self.added()
        with self.store.runner_guard('test-host') as guard:
            token = self.store.acquire_runner(guard)['runner_token']
            first = self.to_stage(guard, token, 'ready')
            offered = self.store.hosted_seat_route(guard, token, 0)
            self.assertEqual(offered['seat']['id'], first['id'])
            result = self.retire(first)
            refusal = self.store.hosted_seat_route_refuse(guard, token, first['id'], first['version'],
                                                       'route_conflict', offered['resume_generation'])
            self.assertEqual(refusal['seat'], first)
            self.added(name='Later ready')
            later = self.to_stage(guard, token, 'ready')
            self.assertEqual(self.store.hosted_seat_route(guard, token, 0)['seat']['id'], later['id'])
            undo = self.command('agent.retire_undo', {}, {'retirement_id': result['retirement_id']})
            self.assertEqual(undo['status'], 'committed', undo)
            stale = self.store.hosted_seat_route_refuse(guard, token, first['id'], first['version'],
                                                      'route_conflict', offered['resume_generation'])
            self.assertEqual(stale['seat'], first)
            schedule = self.store.runner_schedule([])['hosted_seats']
            loop = SimpleNamespace(watch=SimpleNamespace(stopped=False), routes={}, host=None,
                                   clock=SimpleNamespace(monotonic=lambda: 0.0), read_needed=False)
            loop._core = lambda method, *args: getattr(self.store, method)(guard, token, *args)
            provisioner = SeatHost(loop, directory=self.path.parent)
            provisioner.route_cursor = later['ready_seq']
            provisioner._adopt = Mock()
            provisioner.read(schedule)
            provisioner._adopt.assert_called_once_with(first)

    def test_worker_can_confirm_a_disabled_seat_using_its_actual_profile(self):
        self.added()
        folder = self.path.parent
        owner_file, seat_file = folder / 'owner.profile.json', folder / 'release-scribe.profile.json'
        write_profile(owner_file, self.path, 'test-instance', 'owner', binding=self.binding)
        write_profile(seat_file, self.path, 'test-instance', 'release-scribe', binding=self.binding)

        self.plan = lambda: dict(base.HostedSeatCore.plan(self), profile=str(seat_file), config=str(folder / 'route.json'),
                                 cli='/usr/bin/python3', codex_executable='/usr/bin/false', cwd=str(folder),
                                 model=None, permission_mode='full', reasoning_effort=None)
        with self.store.runner_guard('test-host') as guard:
            token = self.store.acquire_runner(guard)['runner_token']
            ready = self.to_stage(guard, token, 'ready')
            self.retire(ready)
            self.advance_minute(guard, token)
            host = SimpleNamespace(drain_seat=Mock(return_value=True), forget_seat=Mock())
            loop = SimpleNamespace(profile=load_profile(owner_file), host=host, _event=Mock(),
                                   clock=SimpleNamespace(monotonic=lambda: 1.0), routes={'release-scribe': 'route'},
                                   hosted={'release-scribe'}, routed=['release-scribe'])
            loop._core = lambda method, *args: getattr(self.store, method)(guard, token, *args)
            SeatHost(loop, directory=folder)._endings()
            host.drain_seat.assert_called_once()
            self.assertEqual(host.drain_seat.call_args.args[0].profile.actor_id, 'release-scribe')
            host.forget_seat.assert_called_once()
            self.assertEqual(self.sql('SELECT end_state FROM hosted_seats'), [('ended',)])


@dataclass
class Config:
    destination: dict


@dataclass
class NativeConfig:
    destination: dict
    profile: object
    codex_executable: str = '/usr/bin/false'
    permission_mode: str = 'full'
    protected_homes: tuple = ()


class DrainHost(unittest.TestCase):
    def test_host_reobserves_the_new_destination_before_forgetting(self):
        first = dict(pin={'identity': 'old'}, destination={'thread_id': 'old'}, seat_version=2)
        second = dict(pin={'identity': 'new'}, destination={'thread_id': 'new'}, seat_version=3)
        seat = {'id': 'seat', 'agent_id': 'agent', 'first_message_id': 'ready'}
        events = [
            {'status': 'ok', 'seats': [dict(seat, version=2, drain=first)]},
            {'status': 'ok', 'retired': False, 'reason': 'pin_changed'},
            {'status': 'ok', 'seats': [dict(seat, version=3, drain=second)]},
            {'status': 'ok', 'retired': True},
        ]
        host = SimpleNamespace(drain_seat=Mock(return_value=True), forget_seat=Mock())
        loop = SimpleNamespace(host=host, _core=Mock(side_effect=events), _event=Mock(),
                               clock=SimpleNamespace(monotonic=lambda: 1.0),
                               routes={'agent': 'path'}, hosted={'agent'}, routed=['agent'])
        provisioner = SeatHost(loop, directory='/scratch/retirement-drain-test')
        provisioner._config = Mock(return_value=Config({'thread_id': 'initial'}))
        provisioner._endings()
        host.forget_seat.assert_not_called()
        self.assertIn('agent', loop.routes)
        provisioner._endings()
        self.assertEqual([call.args[0].destination for call in host.drain_seat.call_args_list],
                         [first['destination'], second['destination']])
        self.assertEqual(loop._core.call_args_list[-1].args, ('hosted_seat_retire', 'seat', 3, second))
        host.forget_seat.assert_called_once_with(Config(second['destination']))
        self.assertEqual(loop.routes, {})

    def test_native_retry_keeps_prior_context_until_the_current_pin_agrees(self):
        profile = SimpleNamespace(actor_id='agent')
        original = NativeConfig({'thread_id': 'old', 'codex_home': '/native'}, profile)
        current = NativeConfig({'thread_id': 'new', 'codex_home': '/native'}, profile)
        old = HostedThread('agent', original)
        old.attached, old.active_turn, old.status = True, 'running', 'active'
        old.bridge = SimpleNamespace(close=Mock())
        host = Host.__new__(Host)
        host.threads = {'old': old}
        host.current, host.stopping = None, False
        host.protected_homes = ()
        host.executables = {'/native': current.codex_executable}
        host.ensure_thread, host.log = Mock(), SimpleNamespace(write=Mock())
        self.assertFalse(host.drain_seat(current))
        self.assertEqual(set(host.threads), {'old', 'new'})
        self.assertIs(host.threads['old'], old)
        old.bridge.close.assert_not_called()
        observed = host.threads['new']
        observed.attached, observed.status = True, 'idle'
        self.assertFalse(host.drain_seat(current))
        old.active_turn, old.status = None, 'idle'
        self.assertTrue(host.drain_seat(current))
        host.forget_seat(current)
        old.bridge.close.assert_called_once()
        self.assertEqual(host.threads, {})


if __name__ == '__main__':
    unittest.main()
