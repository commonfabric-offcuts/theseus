from __future__ import annotations

import importlib
import importlib.util
import fcntl
import json
import os
from pathlib import Path
import signal
import select
import sqlite3
import subprocess
import sys
import threading
import time
from types import SimpleNamespace
import unittest
from unittest import mock

from aim_next import Store
from aim_next import broker_routes, journal, wake_adapter
from aim_next.effects_watch import NativeWatch
from aim_next.profile import ProfileError, load_profile, write_profile
from aim_next.route_pins import RoutePinError
from aim_next.runner import RunnerError
import test_store as core_fixture
import test_delivery as delivery_fixture


class Clock:
    def __init__(self):
        self.wall = int(time.time()*1000)
        self.elapsed = 0.0
        self.events = []
        self.pending_dirty = False

    def wall_ms(self):
        return self.wall

    def monotonic(self):
        return self.elapsed

    def advance(self, seconds):
        assert seconds >= 0, 'the controlled clock never rewinds'
        self.elapsed += seconds
        self.wall += round(seconds*1000)

    def sleep(self, seconds):
        # time.sleep completes its whole delay while external actors (such as
        # the separate SQLite lock fixture) can act during that interval.
        target = self.elapsed + seconds
        while self.events and self.events[0][0] <= target:
            when, action = self.events.pop(0)
            self.advance(max(self.elapsed, when) - self.elapsed)
            self.pending_dirty = bool(action()) or self.pending_dirty
        self.advance(target - self.elapsed)


class Wait:
    """Explicit controlled clock, with deadlines independently observed by tests."""
    def __init__(self, clock, stop_at=2):
        self.clock, self.stop_at = clock, stop_at
        self.stopped = False
        self.waits = []
        self.events = []
        self.calls = 0

    @property
    def events(self):
        return self.clock.events

    @events.setter
    def events(self, value):
        self.clock.events = value

    def wait(self, timeout):
        self.calls += 1
        if self.calls > 2000:
            raise AssertionError('scheduler hot loop')
        self.waits.append((self.clock.elapsed, timeout))
        if self.clock.pending_dirty:
            self.clock.pending_dirty = False
            self.stopped = self.stopped or self.clock.elapsed >= self.stop_at
            return dict(dirty=True, stop=self.stopped)
        target = max(self.clock.elapsed, min(self.stop_at, self.clock.elapsed+timeout))
        dirty = False
        if self.events and self.events[0][0] <= target:
            when, action = self.events.pop(0)
            target = max(self.clock.elapsed, when)
            self.clock.advance(target-self.clock.elapsed)
            dirty = bool(action())
        else:
            self.clock.advance(target-self.clock.elapsed)
        self.stopped = self.stopped or self.clock.elapsed >= self.stop_at
        return dict(dirty=dirty, stop=self.stopped)


class EffectsRunnerCase(unittest.TestCase):
    command = core_fixture.StoreCase.command
    workspace = core_fixture.StoreCase.workspace
    save_draft = core_fixture.StoreCase.save_draft
    prepare = core_fixture.StoreCase.prepare
    create_topic = core_fixture.StoreCase.create_topic
    send_next = delivery_fixture.DeliveryCase.send_next

    def test_controlled_backoff_keeps_truthy_hints_pending_until_watch_wait(self):
        clock = Clock()
        wait = Wait(clock)
        seen = []
        def event(name, dirty):
            seen.append(name)
            return dirty
        wait.events = [(0.02, lambda: event('first hint', True)),
                       (0.04, lambda: event('lock released', False)),
                       (0.06, lambda: event('second hint', True))]
        clock.sleep(0.1)
        self.assertEqual(seen, ['first hint', 'lock released', 'second hint'])
        self.assertEqual(clock.elapsed, 0.1)
        self.assertEqual(wait.wait(1), {'dirty': True, 'stop': False})
        self.assertEqual(clock.elapsed, 0.1, 'a pending hint wakes without another timeout')
        self.assertEqual(wait.wait(0), {'dirty': False, 'stop': False},
                         'coalesced hints are cleared exactly once by the wait')

    def sql(self, statement, params=()):
        db = sqlite3.connect(str(self.path))
        try:
            return db.execute(statement, params).fetchall()
        finally:
            db.close()

    def setUp(self):
        core_fixture.StoreCase.setUp(self)
        self.root = self.path.parent.resolve()
        self.clock = Clock()
        power = mock.patch('aim_next.machine_health.mac_power', return_value=('ac', 100, False))
        power.start()
        self.addCleanup(power.stop)
        clock_patch = mock.patch('aim_next.delivery._now_ms',side_effect=self.clock.wall_ms)
        clock_patch.start(); self.addCleanup(clock_patch.stop)
        self.clock_patch = clock_patch
        self.wait = Wait(self.clock)
        self.trace = []
        self.profile_path = self.root/'runner.json'
        write_profile(self.profile_path,self.path,'test-instance','owner',binding=self.binding)
        self.profile = load_profile(self.profile_path)
        self.broker = self.root/'fixture-broker'
        # No descendants, network or real queue. Input and identity are saved
        # before exit, and the actual invocation adapter owns its whole lifetime.
        self.broker.write_text('#!/usr/bin/python3\nimport json,os,sys\nfrom pathlib import Path\n'
            'p=Path(sys.argv[2]); v=json.loads(p.read_text()); h=json.load(sys.stdin)\n'
            'out=p.with_suffix(".observation.json")\n'
            'out.write_text(json.dumps(dict(hint=h,pid=os.getpid(),pgid=os.getpgrp())))\n')
        self.broker.chmod(0o700)
        self.routes = {}
        for index, actor in enumerate(('agent-a','agent-b')):
            profile = self.root/(actor+'.profile')
            write_profile(profile,self.path,'test-instance',actor,binding=self.binding)
            home = self.root/(actor+'-home'); home.mkdir(mode=0o700)
            destination = dict(kind='codex-queue-stdio',protocol_version=1,
                codex_home=str(home),thread_id='12345678-1234-4234-8234-%012d' % index)
            with self.store.runner_guard('provision') as guard:
                self.store.provision_route_pin(guard,actor,destination)
            config = self.root/(actor+'.config')
            self.save(config,dict(v=1,profile=str(profile),codex_executable='/usr/bin/python3',
                                  destination=destination))
            route = self.root/(actor+'.route')
            self.save(route,dict(v=1,profile=str(profile),argv=[str(self.broker),'--config',str(config)]))
            self.routes[actor] = str(route)
        self.map_path = self.root/'routes.json'
        self.save(self.map_path,dict(v=1,routes=self.routes))

    def save(self, path, value):
        path.write_text(json.dumps(value));path.chmod(0o600)

    def api(self):
        self.assertIsNotNone(importlib.util.find_spec('aim_next.effects_runner'),
                             'foreground effects runner must exist')
        return importlib.import_module('aim_next.effects_runner')

    def loop(self, **kwargs):
        api = self.api()
        selected = broker_routes.load_route_map(self.map_path,self.profile,
                                               selected_executable=str(self.broker))
        with self.store.runner_guard('loop-fixture') as guard, \
                mock.patch('aim_next.delivery._now_ms',side_effect=self.clock.wall_ms):
            runner = api.EffectsLoop(self.profile,self.store,guard,self.wait,selected,
                selected_executable=str(self.broker),clock=self.clock,
                emit=self.trace.append,**kwargs)
            self.runner = runner
            return runner.run()

    def hosted_binding_loop(self, preflight_fault=None, live_revision=None):
        # Exercise claim order, the held guard, durable settlement and the
        # sibling's dispatch. Substitute only the native hosted child.
        self.create_topic()
        self.send_next(addressees=['agent-b'])
        profiles = {actor: load_profile(self.root / (actor + '.profile')) for actor in self.routes}
        checked = []
        def preflight(route, actor, runner_profile):
            if runner.token is not None:
                checked.append(actor)
                if preflight_fault is not None:
                    preflight_fault(actor, checked.count(actor))
            return SimpleNamespace(profile=profiles[actor], destination={'codex_home': str(self.root)})
        def dispatch(claim, config, notice):
            self.assertEqual(claim['recipient_id'], config.profile.actor_id)
            self.assertIsNotNone(notice)
            runner._hosted_settled('unavailable', None, 'fixture_agent_called')
        self.wait.stop_count = 1
        api = self.api()
        runner = SimpleNamespace(token=None)
        with self.store.runner_guard('hosted-fixture') as guard, \
                mock.patch.object(broker_routes, 'preflight_hosted', side_effect=preflight), \
                mock.patch.object(api.codex_host, 'Host') as make_host:
            host = make_host.return_value
            host.dispatch.side_effect = dispatch
            host.next_deadline.return_value = None
            runner = api.EffectsLoop(self.profile, self.store, guard, self.wait, self.routes,
                selected_executable=str(self.broker), clock=self.clock, emit=self.trace.append,
                hosted=frozenset(self.routes), profile_path=self.profile_path, live_revision=live_revision)
            result = runner.run()
        return result, checked, [call.args[0]['recipient_id'] for call in host.dispatch.call_args_list]

    def test_source_retention_cannot_stop_a_hosted_wake_when_a_worker_is_unavailable(self):
        sources = self.api().runner_sources
        module = self.root / 'runner-sources' / ('a' * 40) / 'aim_next' / 'runner_sources.py'
        with mock.patch.object(sources, '__file__', str(module)), mock.patch.object(sources, 'threading') as pool:
            pool.Thread.return_value.start.side_effect = RuntimeError('unavailable')
            result, _, dispatched = self.hosted_binding_loop(live_revision='b' * 40)
        pool.Thread.return_value.start.assert_called_once_with()
        self.assertEqual(result['status'], 'stopped')
        self.assertIn('agent-b', dispatched)

    def test_hosted_binding_fault_rechecks_once_without_logging_exception_text(self):
        def transient(actor, count):
            if actor == 'agent-a' and count == 1:
                raise RoutePinError('ROUTE_PIN_MISMATCH', 'PRIVATE path and TOKEN')
        result, checked, dispatched = self.hosted_binding_loop(transient)
        self.assertEqual(result['status'], 'stopped')
        self.assertEqual(checked, ['agent-a', 'agent-a', 'agent-b'])
        self.assertEqual(dispatched, ['agent-a', 'agent-b'])
        attempt = self.sql("SELECT id FROM wake_attempts WHERE recipient_id='agent-a'")[0][0]
        faults = [event for event in self.trace if event['event'] == 'route_binding_fault']
        self.assertEqual(faults, [dict(event='route_binding_fault', step='preflight_hosted',
                         code='ROUTE_PIN_MISMATCH', check=1, actor_id='agent-a', attempt_id=attempt)])
        self.assertNotIn('PRIVATE', json.dumps(self.trace))

    def test_hosted_persistent_broker_binding_fault_settles_only_one_recipient(self):
        def wrong_profile(actor, count):
            if actor == 'agent-a':
                raise broker_routes.BrokerBindingError()
        result, checked, dispatched = self.hosted_binding_loop(wrong_profile)
        self.assertEqual(result['status'], 'stopped')
        self.assertEqual(checked, ['agent-a', 'agent-a', 'agent-b'])
        self.assertEqual(dispatched, ['agent-b'])
        self.assertEqual(self.sql(
            'SELECT recipient_id,failed_reason FROM wake_facts ORDER BY recipient_id'),
            [('agent-a', 'binding_mismatch'), ('agent-b', 'fixture_agent_called')])
        self.assertEqual(self.sql("SELECT DISTINCT state FROM deliveries WHERE recipient_id='agent-a'"), [('pending',)])
        faults = [event for event in self.trace if event['event'] == 'route_binding_fault']
        self.assertEqual([(event['code'], event['check']) for event in faults],
                         [('BROKER_BINDING_MISMATCH', 1), ('BROKER_BINDING_MISMATCH', 2)])

    def test_hosted_pending_binding_refusal_is_recorded_after_safe_recheck(self):
        read = Store.view
        def refused(store, actor, name, args, **options):
            if actor == 'agent-a' and name == 'deliveries':
                return {'instance_id': self.store.instance_id,
                        'error': {'code': 'INVALID_BINDING', 'message': 'PRIVATE refusal'}}
            return read(store, actor, name, args, **options)
        with mock.patch.object(Store, 'view', refused):
            result, checked, dispatched = self.hosted_binding_loop()
        self.assertEqual(result['status'], 'stopped')
        self.assertEqual(checked, ['agent-a', 'agent-a', 'agent-b'])
        self.assertEqual(dispatched, ['agent-b'])
        health = self.store.view('owner', 'health', {})
        observation = next(row['wake_read'] for row in health['agents'] if row['actor_id'] == 'agent-a')
        self.assertEqual((observation['category'], observation['code'], observation['outcome']),
                         ('core_refusal', 'INVALID_BINDING', 'unavailable'))
        faults = [event for event in self.trace if event['event'] == 'route_binding_fault']
        self.assertEqual([(item['step'], item['code'], item['check']) for item in faults],
                         [('pending_read', 'INVALID_BINDING', 1), ('pending_read', 'INVALID_BINDING', 2)])
        self.assertNotIn('PRIVATE', json.dumps(self.trace))

    def test_hosted_seat_ended_in_work_context_preserves_sibling_wake(self):
        api = self.api()
        fetch = api.work_context.fetch
        def read(store, actor, args, truncated):
            if actor == 'agent-a':
                return {'availability': 'unavailable', 'code': 'SEAT_ENDED'}
            return fetch(store, actor, args, truncated)
        with mock.patch.object(api.work_context, 'fetch', side_effect=read):
            result, checked, dispatched = self.hosted_binding_loop()
        self.assertEqual(result['status'], 'stopped')
        self.assertEqual(checked, ['agent-a', 'agent-a', 'agent-b'])
        self.assertEqual(dispatched, ['agent-b'])
        self.assertEqual(self.sql("SELECT failed_reason FROM wake_facts WHERE recipient_id='agent-a'"),
                         [('seat_ending',)])
        faults = [event for event in self.trace if event['event'] == 'route_binding_fault']
        self.assertEqual([(item['step'], item['code'], item['check']) for item in faults],
                         [('work_context_fetch', 'SEAT_ENDED', 1), ('work_context_fetch', 'SEAT_ENDED', 2)])

    def test_hosted_recheck_cannot_dispatch_after_work_context_crosses_claim_expiry(self):
        api = self.api()
        fetch = api.work_context.fetch
        def transient(actor, count):
            if actor == 'agent-a' and count == 1:
                raise broker_routes.BrokerBindingError()
        def read(store, actor, args, truncated):
            result = fetch(store, actor, args, truncated)
            if actor == 'agent-a':
                self.clock.advance(21)
            return result
        with mock.patch.object(api.work_context, 'fetch', side_effect=read):
            result, checked, dispatched = self.hosted_binding_loop(transient)
        self.assertEqual(result['status'], 'stopped')
        self.assertEqual(checked, ['agent-a', 'agent-a'])
        self.assertEqual(dispatched, [])
        self.assertIn(dict(event='settled', outcome='unavailable', stale=True), self.trace)
        self.assertEqual(self.sql('SELECT count(*) FROM wake_results'), [(0,)])

    def test_hosted_fault_pauses_before_recheck_if_runner_profile_changed(self):
        profile = json.loads(self.profile_path.read_text())
        def lose_runner_profile(actor, count):
            self.assertEqual((actor, count), ('agent-a', 1))
            self.save(self.profile_path, dict(profile, actor_id='agent-b'))
            raise RoutePinError('ROUTE_PIN_INVALID', 'PRIVATE data')
        result, checked, dispatched = self.hosted_binding_loop(lose_runner_profile)
        self.assertEqual((result['status'], result['reason']), ('paused', 'route_binding_changed'))
        self.assertEqual(checked, ['agent-a'])
        self.assertEqual(dispatched, [])
        self.assert_pause('route_binding_changed')
        faults = [event for event in self.trace if event['event'] == 'route_binding_fault']
        self.assertEqual([(event['step'], event['code']) for event in faults],
                         [('preflight_hosted', 'ROUTE_PIN_INVALID'), ('runner_binding', 'RUNNER_PROFILE_CHANGED')])

    def test_hosted_fault_with_uncertain_cleanup_never_rechecks(self):
        def unconfirmed(actor, count):
            raise ProfileError('PRIVATE path', code='AUTHORITY_CHANGED') from OSError('PRIVATE close error')
        result, checked, dispatched = self.hosted_binding_loop(unconfirmed)
        self.assertEqual((result['status'], result['reason']), ('paused', 'route_binding_changed'))
        self.assertFalse(result['cleanup_confirmed'])
        self.assertEqual(checked, ['agent-a'])
        self.assertEqual(dispatched, [])
        self.assert_pause('route_binding_changed')
        self.assertNotIn('PRIVATE', json.dumps(self.trace))

    def assert_pause(self, reason, settled=0):
        self.assertEqual(self.sql('SELECT state,reason_code FROM runner_state'),[('paused',reason)])
        self.assertEqual(self.sql('SELECT count(*) FROM wake_results'),[(settled,)])

    def test_a_committed_signal_batch_waits_a_minute_and_settles_in_the_runner(self):
        self.create_topic()
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT INTO actors(id,kind,name) VALUES ('tony','human','Tony')")
            db.execute("INSERT INTO workspace_members VALUES ('w1','tony')")
        script = self.root / "signal-fixture.sh"
        script.write_text("#!/bin/sh\nexit 0\n")
        script.chmod(0o700)
        self.save(self.root / "owner-signal.json", {
            "instance_id": "test-instance", "origin": "https://example.ts.net", "script": str(script),
        })
        self.clock.wall = time.time_ns() // 1_000_000 + 1
        created_at = self.clock.wall_ms()
        topic = self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]
        with mock.patch("aim_next.topic_state._now_ms", return_value=created_at), \
                mock.patch("aim_next.conversation._now_ms", return_value=created_at):
            result = self.command("topic.update", {"state": "waiting", "note": "Please decide", "waiting_on": ["tony"]},
                                  target={"topic_id": "t1"}, expected={"topic_revision": topic["version"]})
        self.assertEqual(result["status"], "committed", result)
        self.wait.stop_at = 65
        settings = self.api().SignalTransport.configured(self.profile).settings
        sender = SimpleNamespace(revisions={"tony": settings.revision}, advance=mock.Mock(side_effect=[None, "sent"]))
        self.assertEqual(self.loop(owner_signal=sender)["status"], "stopped")
        self.assertEqual(sender.advance.call_count, 2)
        first = sender.advance.call_args_list[0].args
        self.assertGreaterEqual(first[1] - created_at, 60_000)
        self.assertIn("Please decide https://example.ts.net/?topic=t1&message=", first[0]["body"])
        self.assertEqual(self.sql("SELECT json_extract(value,'$.state'),json_extract(value,'$.attempt') "
                                  "FROM metadata WHERE key GLOB 'owner_signal.sent.*'"), [("sent", 1)])

    def assert_busy_attempts(self, times, initial):
        # The actual lock releases halfway through the third backoff. The
        # injected clock makes the four attempts and their times deterministic.
        expected, now = [], initial
        for delay in (0.0, .1, .2, .4):
            now += delay; expected.append(now)
        self.assertEqual(times, expected)

    def check_core_pause(self, result, call, code, reason):
        self.assertEqual((result['status'], result['reason']), ('paused', reason))
        self.assert_pause(reason)
        paused, = [row for row in self.trace if row['event'] == 'paused']
        for row in (paused, result):
            self.assertEqual((row['core_call'], row['core_code']), (call, code))
        self.assertNotIn('PRIVATE', json.dumps([result, self.trace, self.store.runner_status()]))

    def test_2185_refused_hosted_settlement_names_only_the_call_and_code(self):
        from aim_next.health import runner_why
        with mock.patch.object(self.store, 'finish_wake', side_effect=RunnerError('INVALID_ARGUMENT', 'PRIVATE turn')):
            result, _, _ = self.hosted_binding_loop()
        self.check_core_pause(result, 'finish_wake', 'INVALID_ARGUMENT', 'core_call_refused')
        self.assertFalse(any(row['event'] == 'route_binding_fault' for row in self.trace))
        self.assertEqual(runner_why(self.store.view('owner', 'health', {})['runner']), 'Core refused a runner call')

    def test_2185_hosted_call_keeps_a_real_route_refusal(self):
        with mock.patch.object(self.store, 'record_wake_read', side_effect=RunnerError('ROUTE_PIN_MISMATCH', 'PRIVATE pin')):
            result, _, _ = self.hosted_binding_loop()
        self.check_core_pause(result, 'record_wake_read', 'ROUTE_PIN_MISMATCH', 'route_binding_changed')

    def test_2185_schedule_failure_keeps_storage_reason(self):
        with mock.patch.object(self.store, 'runner_schedule', side_effect=RunnerError('RUNNER_STORAGE_ERROR', 'PRIVATE path')):
            result = self.loop()
        self.check_core_pause(result, 'runner_schedule', 'RUNNER_STORAGE_ERROR', 'storage_failure')

    def test_2185_refused_child_registration_is_reported_after_cleanup(self):
        self.create_topic()
        with mock.patch.object(self.store, 'record_runner_child', side_effect=RunnerError('INVALID_ARGUMENT', 'PRIVATE pid')):
            result = self.loop()
        self.check_core_pause(result, 'record_runner_child', 'INVALID_ARGUMENT', 'core_call_refused')
        self.assertTrue(result['cleanup_confirmed'])

    def test_2185_unknown_codes_and_methods_cannot_supply_log_text(self):
        with mock.patch.object(self.store, 'runner_schedule', side_effect=RunnerError('PRIVATE', 'PRIVATE')):
            result = self.loop()
        self.check_core_pause(result, 'runner_schedule', 'UNKNOWN', 'storage_failure')
        with mock.patch.object(self.store, 'PRIVATE', create=True, side_effect=RunnerError('INVALID_ARGUMENT', 'PRIVATE')):
            with self.assertRaises(self.api().LoopFault) as caught:
                self.runner._core('PRIVATE')
        self.assertEqual(caught.exception.core, {'core_call': 'unknown', 'core_code': 'INVALID_ARGUMENT'})

    def test_2185_unsaved_pause_keeps_the_original_call_and_code(self):
        self.create_topic()
        with mock.patch.object(self.store, 'finish_wake', side_effect=RunnerError('INVALID_ARGUMENT', 'PRIVATE turn')), \
                mock.patch.object(self.store, 'pause_runner', side_effect=RunnerError('RUNNER_STORAGE_ERROR', 'PRIVATE db')):
            result = self.loop()
        self.assertEqual(result['status'], 'fatal_unsaved')
        unsaved, = [row for row in self.trace if row['event'] == 'pause_unsaved']
        for row in (unsaved, result):
            self.assertEqual((row['core_call'], row['core_code']), ('finish_wake', 'INVALID_ARGUMENT'))
        self.assertNotIn('PRIVATE', json.dumps([result, self.trace]))

    def test_actual_broker_registers_settles_once_and_never_acknowledges(self):
        self.api(); self.create_topic()
        self.send_next(); self.send_next()
        before = self.sql('SELECT id,state FROM deliveries ORDER BY id')
        result = self.loop()
        self.assertEqual(result['status'],'stopped')
        self.assertEqual(self.sql('SELECT outcome FROM wake_results'),[('accepted',)])
        self.assertEqual(self.sql('SELECT id,state FROM deliveries ORDER BY id'),before)
        row = self.sql('SELECT id,recipient_id,wake_generation FROM wake_attempts')[0]
        observation=self.root/'agent-a.observation.json'
        self.assertTrue(observation.is_file(),'the claimed recipient must receive the broker invocation')
        observed = json.loads(observation.read_text())
        self.assertEqual(observed['hint']['attempt_id'],row[0])
        self.assertEqual(observed['hint']['binding']['actor_id'],row[1])
        self.assertEqual(observed['hint']['wake_generation'],row[2])
        self.assertEqual(observed['pid'],observed['pgid'])
        with self.assertRaises(ProcessLookupError): os.kill(observed['pid'],0)
        self.assertEqual(self.sql('SELECT child_pid FROM runner_state'),[(None,)])

    def test_people_and_unrouted_agents_are_never_woken_across_cycles(self):
        self.api(); self.create_topic()
        # Count only the deliveries under test. A public opening and a
        # later health notice in Conversation can each request a summary.
        conversation = self.store.view("owner", "conversation", {"workspace_id": "w1"})["conversation"]["topic_id"]
        for topic_id in ("t1", conversation):
            schedule = self.command("topic.pulse_cadence", {"cadence": "hand"}, {"topic_id": topic_id},
                                    {"cadence_revision": 0})
            self.assertEqual(schedule["status"], "committed", schedule)
        self.store.register_actor('agent-c','agent','Unrouted fixture agent')
        self.command('participation.set',{'actor_id':'agent-c','present':True},target={'topic_id':'t1'})
        posted=self.command('message.post',{'body':'For everyone else'},target={'topic_id':'t1'},actor='agent-a')
        self.assertEqual(posted['status'],'committed',posted)
        self.assertEqual(self.sql("SELECT recipient_id FROM deliveries WHERE state='pending' ORDER BY recipient_id"),
                         [('agent-a',),('agent-c',),('owner',)])
        # Four sixty-second cooldowns: agent-a is woken each cycle, nobody else ever.
        self.wait.stop_at=200
        self.assertEqual(self.loop()['status'],'stopped')
        attempts=self.sql('SELECT recipient_id FROM wake_attempts')
        self.assertGreaterEqual(len(attempts),3,attempts)
        self.assertEqual(set(attempts),{('agent-a',)})
        self.assertEqual(self.sql("SELECT recipient_id FROM deliveries WHERE state='pending' ORDER BY recipient_id"),
                         [('agent-a',),('agent-c',),('owner',)])
        # The same 200 s with only agent-a pending takes 86 waits (renewals,
        # reads and claims); a due person must not add a read every second.
        self.assertLessEqual(self.wait.calls,90,'a due person must not make the idle loop spin')

    def test_second_due_recipient_is_not_delayed_by_first_cooldown(self):
        self.api(); self.create_topic(); self.send_next(addressees=['agent-b'])
        self.loop()
        self.assertEqual(self.sql('SELECT recipient_id FROM wake_attempts ORDER BY recipient_id'),
                         [('agent-a',),('agent-b',)])
        self.assertEqual(self.sql('SELECT outcome FROM wake_results'),[('accepted',),('accepted',)])
        self.assertLess(self.clock.elapsed,3)

    def test_idle_has_only_acquire_and_nine_second_renewal_transactions(self):
        self.api(); self.wait.stop_at=28
        statements=[]
        from aim_next import store as storage
        original=storage._connect
        def connect(path, *args, **kwargs):
            db,facts=original(path, *args, **kwargs)
            db.set_trace_callback(lambda sql: statements.append((self.clock.elapsed,sql)))
            return db,facts
        with mock.patch.object(storage,'_connect',connect): self.loop()
        writers=[(t,s) for t,s in statements if s=='BEGIN IMMEDIATE']
        # Acquire, three renewals, and the stop that frees the lease when it ends.
        self.assertEqual([t for t,s in writers],[0,9,18,27,28])
        self.assertEqual(self.sql('SELECT count(*) FROM wake_attempts'),[(0,)])
        self.assertTrue(any('sqlite_autoindex_recipient_schedule_1' in s for _,s in statements))
        self.assertFalse(any('count(*)' in s.lower() for _,s in statements))

    def test_returned_acquire_busy_waits_lease_and_signal_can_stop_it(self):
        self.api()
        with mock.patch('aim_next.delivery._now_ms',side_effect=self.clock.wall_ms):
            with self.store.runner_guard('previous') as guard:
                self.store.acquire_runner(guard,lease_ms=30000)
        self.wait.stop_at=10
        calls=[];original=self.store.acquire_runner
        def acquire(*args,**kwargs):
            calls.append(self.clock.elapsed);return original(*args,**kwargs)
        self.wait.events=[(0.1,lambda: True),(0.2,lambda: True),(5,lambda: True)]
        with mock.patch.object(self.store,'acquire_runner',acquire): result=self.loop()
        self.assertEqual(calls,[0])
        self.assertEqual(result['status'],'stopped')
        self.assertEqual(self.sql('SELECT count(*) FROM wake_attempts'),[(0,)])

    def test_preclaim_busy_pacing_survives_hints_and_successful_reads(self):
        self.api(); self.create_topic(); self.wait.stop_at=16
        calls=[];reads=[];original=self.store.claim_wakes;schedule=self.store.runner_schedule
        def claim(*args,**kwargs):
            calls.append(self.clock.elapsed)
            #1038 first exhausts six clean per-call attempts. Keep exercising
            # the original1/2/4s outer gates after the2.5s inner backoffs.
            if len(calls)<19: raise RunnerError('DATABASE_BUSY','fixture',retryable=True)
            return original(*args,**kwargs)
        def read(*args,**kwargs):
            result=schedule(*args,**kwargs);reads.append(self.clock.elapsed);return result
        # Include a hint in each outer gate; its successful schedule read must
        # not shorten that gate or reset the claim's exponential backoff.
        self.wait.events=[(t,lambda: True) for t in (0.2,0.5,1.1,2,3.1,4,6,6.5,11)]
        with mock.patch.object(self.store,'claim_wakes',claim),mock.patch.object(self.store,'runner_schedule',read): self.loop()
        expected=[]
        for start in (0.0,3.5,8.0):
            now=start
            for delay in (0.0,.1,.2,.4,.8,1.0):
                now+=delay;expected.append(now)
        expected.append(14.5)
        self.assertEqual(calls,expected)
        for lower,upper in ((2.5,3.5),(6,8),(10.5,14.5)):
            self.assertTrue(any(lower<t<upper for t in reads),(lower,upper,reads))
        self.assertEqual(self.sql('SELECT outcome FROM wake_results'),[('accepted',)])
        self.assertEqual(self.sql('SELECT state FROM runner_state'),[('stopped',)])
        print(json.dumps({'1038_pacing_attempts':calls,'successful_schedule_reads':reads}))

    def test_parent_pin_busy_after_claim_pauses_without_settlement_or_spawn(self):
        api=self.api();self.create_topic()
        original=broker_routes.preflight_route
        def preflight(*args,**kwargs):
            if kwargs.get('claim') is not None:
                raise RoutePinError('DATABASE_BUSY','fixture',retryable=True)
            return original(*args,**kwargs)
        with mock.patch.object(broker_routes,'preflight_route',preflight): result=self.loop()
        self.assertEqual(result['status'],'paused')
        self.assert_pause('storage_failure')
        self.assertEqual(self.sql('SELECT count(*) FROM wake_attempts'),[(1,)])
        self.assertFalse((self.root/'agent-a.observation.json').exists())

    def test_parent_binding_fault_leaves_claim_unsettled(self):
        self.api();self.create_topic()
        original=self.store.claim_wakes
        def claim(*args,**kwargs):
            value=original(*args,**kwargs)
            config=self.root/'agent-a.config';body=json.loads(config.read_text())
            body['destination']['thread_id']='aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
            self.save(config,body)
            return value
        with mock.patch.object(self.store,'claim_wakes',claim): self.loop()
        self.assert_pause('route_binding_changed')
        self.assertFalse((self.root/'agent-a.observation.json').exists())

    def test_route_disappearance_is_unavailable_and_does_not_pause_others(self):
        self.api();self.create_topic();self.send_next(addressees=['agent-b'])
        original=self.store.claim_wakes
        def claim(*args,**kwargs):
            value=original(*args,**kwargs)
            Path(self.routes['agent-a']).unlink(missing_ok=True)
            return value
        with mock.patch.object(self.store,'claim_wakes',claim): self.loop()
        self.assertEqual(self.sql('SELECT outcome FROM wake_results ORDER BY outcome'),
                         [('accepted',),('unavailable',)])
        self.assertEqual(self.sql('SELECT state FROM runner_state'),[('stopped',)])

    def test_cleanup_uncertain_even_after_expiry_attempts_pause_not_settlement(self):
        api=self.api();self.create_topic()
        def invoke(*args,**kwargs):
            self.clock.advance(31)
            raise wake_adapter.AdapterFault('cleanup_unconfirmed')
        with mock.patch.object(wake_adapter,'run_route',invoke): result=self.loop()
        self.assertEqual(result['status'],'paused')
        self.assert_pause('cleanup_failed')

    def test_failed_pause_is_reported_once_as_unsaved(self):
        self.api();self.create_topic()
        with mock.patch.object(wake_adapter,'run_route',side_effect=wake_adapter.AdapterFault('cleanup_unconfirmed')), \
                mock.patch.object(self.store,'pause_runner',side_effect=RunnerError('RUNNER_STORAGE_ERROR','fixture')) as pause:
            result=self.loop()
        self.assertEqual(pause.call_count,1)
        self.assertEqual(result['status'],'fatal_unsaved')
        self.assertFalse(result['pause_saved'])
        self.assertEqual(self.sql('SELECT count(*) FROM wake_results'),[(0,)])

    def test_a_notice_already_waiting_is_settled_queued_and_the_loop_goes_on(self):
        self.api();self.create_topic()
        with mock.patch.object(wake_adapter,'run_route',return_value=
                wake_adapter.RouteResult('queued',10,'already_queued')):
            result=self.loop()
        self.assertEqual(result['status'],'stopped')
        self.assertEqual(self.sql('SELECT outcome FROM wake_results'),[('queued',)])
        self.assertEqual(self.sql('SELECT unanswered_wakes FROM recipient_schedule WHERE recipient_id=?',('agent-a',)),[(0,)])

    def test_stop_during_native_invocation_settles_after_cleanup_once(self):
        self.api(); self.create_topic();self.send_next(addressees=['agent-b'])
        original=wake_adapter.run_route
        def invoke(*args,**kwargs):
            self.wait.stopped=True
            return original(*args,**kwargs)
        with mock.patch.object(wake_adapter,'run_route',invoke): result=self.loop()
        self.assertEqual(result['status'],'stopped')
        self.assertEqual(self.sql('SELECT outcome FROM wake_results'),[('accepted',)])
        self.assertEqual(self.sql('SELECT count(*) FROM wake_attempts'),[(1,)])

    def test_callback_and_stale_settlement_faults_never_claim_again(self):
        self.api();self.create_topic();self.send_next(addressees=['agent-b'])
        with mock.patch.object(self.store,'record_runner_child',return_value={
                'instance_id':'wrong','status':'recorded'}): result=self.loop()
        self.assertEqual(result['status'],'paused')
        self.assert_pause('storage_failure')
        self.assertEqual(self.sql('SELECT count(*) FROM wake_attempts'),[(1,)])

    def test_paused_restart_never_implicitly_resumes(self):
        self.api()
        with self.store.runner_guard('previous') as guard:
            owned=self.store.acquire_runner(guard)
            self.store.pause_runner(guard,owned['runner_token'],'operator_pause')
        before=self.sql('SELECT state,version FROM runner_state')
        result=self.loop()
        self.assertEqual(result['status'],'paused')
        self.assertEqual(self.sql('SELECT state,version FROM runner_state'),before)
        version=before[0][1]
        result=self.loop(resume_version=version)
        self.assertEqual(result['status'],'stopped')
        self.assertEqual(self.sql('SELECT state FROM runner_state'),[('stopped',)])

    def test_missed_hint_reconciles_at_sixty_seconds_with_independent_renewal(self):
        self.api();self.wait.stop_at=61
        self.wait.events=[(0.5,lambda: (self.create_topic(),False)[1])]
        claims=[];original=self.store.claim_wakes
        def claim(*args,**kwargs):
            claims.append(self.clock.elapsed);return original(*args,**kwargs)
        # Controlled wall clock is advanced; avoid pretending the real adapter's
        # separate physical clock is the scheduler clock for this one long wait.
        with mock.patch.object(self.store,'claim_wakes',claim),mock.patch.object(wake_adapter,'run_route',
                return_value=wake_adapter.RouteResult('unavailable',None,'fixture')):
            self.loop()
        self.assertEqual(claims,[60])
        self.assertEqual(self.sql('SELECT outcome FROM wake_results'),[('unavailable',)])
        # Core keeps the route's own code for why, for the Health page.
        self.assertEqual(self.sql("SELECT failed_wakes,failed_reason FROM wake_facts WHERE recipient_id='agent-a'"),[(1,'fixture')])

    def test_repeated_short_lease_refusal_is_one_immediate_retry_then_paced(self):
        self.api();self.create_topic();self.wait.stop_at=3.5
        calls=[]
        def claim(*args,**kwargs):
            calls.append(self.clock.elapsed)
            raise RunnerError('LEASE_TOO_SHORT','fixture',retryable=True)
        with mock.patch.object(self.store,'claim_wakes',claim): self.loop()
        self.assertEqual(calls,[0,0,1,2,3])
        self.assertEqual(self.sql('SELECT count(*) FROM wake_attempts'),[(0,)])
        self.assertEqual(self.sql('SELECT state FROM runner_state'),[('stopped',)])

    def foreground(self, **kwargs):
        api=self.api()
        self.assertTrue(hasattr(api,'run_foreground'),'explicit foreground entry must exist')
        return api.run_foreground(self.profile_path,'entry-fixture',self.map_path,
            selected_executable=str(self.broker),emit=self.trace.append,**kwargs)

    def test_startup_invalid_map_refuses_before_watch_guard_or_claim(self):
        api=self.api();self.assertTrue(hasattr(api,'run_foreground'))
        self.save(self.map_path,dict(v=1,routes={'agent-a':str(self.root/'absent')}))
        with mock.patch.object(Store,'runner_guard',side_effect=AssertionError('early guard')), \
                mock.patch.object(api,'NativeWatch',side_effect=AssertionError('early watch')):
            result=self.foreground()
        self.assertEqual(result['status'],'startup_failed')
        self.assertEqual((result['code'],result['reason']),('STARTUP_REFUSED','invalid_broker_config'))
        self.assertFalse(result['pause_saved'])
        self.assertEqual(self.sql('SELECT state FROM runner_state'),[('idle',)])

    def test_startup_pin_busy_stays_distinct_and_does_not_claim_or_retry(self):
        self.api();self.assertTrue(hasattr(self.api(),'run_foreground'))
        with mock.patch.object(Store,'read_route_pin',side_effect=RoutePinError(
                'DATABASE_BUSY','fixture',retryable=True)) as read:
            result=self.foreground()
        self.assertEqual(result['status'],'startup_failed')
        self.assertEqual(result['code'],'DATABASE_BUSY')
        self.assertTrue(result['retryable'])
        self.assertEqual(read.call_count,1)
        self.assertEqual(self.sql('SELECT state FROM runner_state'),[('idle',)])

    def test_foreground_retains_watch_on_unknown_connection_cleanup(self):
        api=self.api();self.assertTrue(hasattr(api,'run_foreground'))
        watches=[]
        class Watch:
            stopped=False
            def __init__(inner,path): watches.append(inner);inner.closed=False
            def wait(inner,timeout): return dict(dirty=False,stop=False)
            def close(inner): inner.closed=True
        original=Store.runner_schedule
        def uncertain(store,routed): raise RunnerError('RUNNER_STORAGE_ERROR','unconfirmed close fixture')
        with mock.patch.object(api,'NativeWatch',Watch),mock.patch.object(Store,'runner_schedule',uncertain):
            result=self.foreground()
        self.assertEqual(result['status'],'paused')
        self.assertFalse(result['cleanup_confirmed'])
        self.assertFalse(watches[0].closed,'unknown cleanup cannot close the retained descriptor')
        self.assertIn(watches[0],api._UNCONFIRMED_WATCHES)
        # No real handle was leaked by this instrument fault. Clear exactly its
        # fixture object; production leaves such handles for process exit.
        api._UNCONFIRMED_WATCHES.remove(watches[0])

    def test_native_stop_closes_all_sqlite_handles_before_watch_once(self):
        api=self.api();self.assertTrue(hasattr(api,'run_foreground'))
        self.clock_patch.stop()
        active=set();events=[];original=sqlite3.connect
        class Connection(sqlite3.Connection):
            def __init__(db,*args,**kwargs):
                super().__init__(*args,**kwargs);active.add(id(db));events.append('sql-open')
            def close(db):
                super().close();active.remove(id(db));events.append('sql-close')
        def connect(*args,**kwargs): return original(*args,**dict(kwargs,factory=Connection))
        case=self
        class Watch(NativeWatch):
            def __init__(watch,path): super().__init__(path);events.append('watch-open')
            def close(watch):
                timer.cancel()
                if timer.ident is not None:timer.join()
                case.assertFalse(active,'watch must close after every actual SQLite handle')
                events.append('watch-close');super().close()
        with mock.patch.object(sqlite3,'connect',connect),mock.patch.object(api,'NativeWatch',Watch):
            timer=threading.Timer(0.2,lambda:os.kill(os.getpid(),signal.SIGTERM))
            # Start after successful watch construction, never before handlers.
            original_init=Watch.__init__
            def initialize(watch,path): original_init(watch,path);timer.start()
            with mock.patch.object(Watch,'__init__',initialize): result=self.foreground()
            timer.join()
        self.assertEqual(result['status'],'stopped')
        self.assertTrue(result['cleanup_confirmed'])
        self.assertEqual(events.count('watch-open'),1)
        self.assertEqual(events.count('watch-close'),1)
        self.assertEqual(events[-1],'watch-close')
        self.assertFalse(active)
        print(json.dumps(dict(native_close_order=events,active_connections_at_exit=len(active))))

    def test_malformed_claim_cannot_route_to_another_actor(self):
        self.api();self.create_topic()
        original=self.store.claim_wakes
        def claim(*args,**kwargs):
            result=original(*args,**kwargs)
            result['claims'][0]['route_binding']['authority_epoch']='wrong'
            return result
        with mock.patch.object(self.store,'claim_wakes',claim): result=self.loop()
        self.assertEqual(result['status'],'paused')
        self.assert_pause('route_binding_changed')
        self.assertFalse(list(self.root.glob('*.observation.json')))

    def test_wrong_instance_settlement_is_a_fault_after_exactly_one_child(self):
        self.api();self.create_topic();self.send_next(addressees=['agent-b'])
        original=self.store.finish_wake
        def finish(*args,**kwargs):
            result=original(*args,**kwargs);result['instance_id']='wrong';return result
        with mock.patch.object(self.store,'finish_wake',finish): result=self.loop()
        self.assertEqual(result['status'],'paused')
        self.assert_pause('storage_failure',settled=1)
        self.assertEqual(len(list(self.root.glob('*.observation.json'))),1)

    def test_expiry_during_dispatch_cannot_be_settled_or_start_next_child(self):
        self.api();self.create_topic();self.send_next(addressees=['agent-b'])
        original=wake_adapter.run_route
        def invoke(*args,**kwargs):
            result=original(*args,**kwargs);self.clock.advance(31);return result
        with mock.patch.object(wake_adapter,'run_route',invoke): result=self.loop()
        # Its cleanup was confirmed, so a late result is not a pause either.
        self.assertNotEqual(result['status'],'paused')
        self.assertEqual(self.sql('SELECT count(*) FROM wake_results'),[(0,)])
        self.assertIn({'event':'settled','outcome':'accepted','stale':True},self.trace)
        self.assertEqual(len(list(self.root.glob('*.observation.json'))),1)
        self.assertEqual(self.sql('SELECT count(*) FROM wake_attempts'),[(1,)])

    def test_a_result_confirmed_after_the_claim_lease_is_late_and_the_work_is_woken_again(self):
        # Cleanup may now take until the runner's lease ends; a result that
        # lands after the claim's own lease is late, never a pause. Core
        # records that attempt expired and the work is claimed again.
        self.api();self.create_topic();self.send_next(addressees=['agent-b'])
        self.wait.stop_at=22
        original=wake_adapter.run_route
        calls=[]
        def invoke(*args,**kwargs):
            result=original(*args,**kwargs);calls.append(result.outcome)
            if len(calls)==1: self.clock.advance(21)
            return result
        with mock.patch.object(wake_adapter,'run_route',invoke): result=self.loop()
        self.assertEqual(result['status'],'stopped')
        self.assertEqual(self.sql('SELECT state FROM runner_state'),[('stopped',)])
        first=self.sql('SELECT recipient_id FROM wake_attempts ORDER BY started_ms LIMIT 1')[0][0]
        self.assertEqual(self.sql('SELECT r.outcome FROM wake_attempts a JOIN wake_results r ON r.attempt_id=a.id '
                                  'WHERE a.recipient_id=? ORDER BY a.started_ms',(first,)),[('expired',),('accepted',)])
        settled=[e for e in self.trace if e['event'] in ('settled','paused')]
        self.assertEqual(settled[0],{'event':'settled','outcome':'accepted','stale':True})
        self.assertNotIn('paused',[e['event'] for e in settled])

    def test_a_cleanup_pause_names_its_child_and_the_step_that_did_not_confirm_it(self):
        self.api();self.create_topic()
        def invoke(*args,**kwargs):
            try:
                raise wake_adapter.AdapterFault('process_observation_failed')
            except wake_adapter.AdapterFault as cause:
                raise wake_adapter.AdapterFault('cleanup_unconfirmed',child=(4242,'2026-11-07T01:40:35+00:00')) from cause
        with mock.patch.object(wake_adapter,'run_route',invoke): result=self.loop()
        self.assertEqual(result['status'],'paused')
        self.assert_pause('cleanup_failed')
        self.assertEqual(self.sql('SELECT child_pid,child_started_at FROM runner_state'),[(4242,'2026-11-07T01:40:35+00:00')])
        self.assertIn({'event':'paused','reason':'cleanup_failed','detail':'process_observation_failed','child_pid':4242,
                       'fault':{'exception_class':'AdapterFault','message':'Exception text withheld.'}},self.trace)

    def test_persistent_renew_busy_exits_idle_and_fresh_guard_finds_pending_work(self):
        self.api();self.create_topic();self.wait.stop_at=130
        claim_times=[]
        def claim(*args,**kwargs):
            claim_times.append(self.clock.elapsed)
            raise RunnerError('DATABASE_BUSY','fixture',retryable=True)
        with mock.patch.object(self.store,'claim_wakes',claim),mock.patch.object(self.store,'renew_runner',
                side_effect=RunnerError('DATABASE_BUSY','fixture',retryable=True)):
            result=self.loop()
        old_token=self.runner.token
        self.assertEqual(result['status'],'idle_lease_lost')
        self.assertEqual(self.clock.elapsed,120)
        self.assertEqual(self.sql('SELECT count(*) FROM wake_attempts'),[(0,)])
        self.assertEqual(self.sql('SELECT state FROM runner_state'),[('running',)])
        self.wait=Wait(self.clock,stop_at=121)
        with mock.patch.object(wake_adapter,'run_route',return_value=
                wake_adapter.RouteResult('unavailable',None,'controlled-clock')):
            result=self.loop()
        self.assertNotEqual(old_token,self.runner.token)
        self.assertEqual(self.sql('SELECT outcome FROM wake_results'),[('unavailable',)])

    def test_during_claim_empty_due_is_read_again_only_after_one_second(self):
        self.api();self.create_topic();self.wait.stop_at=2.1
        calls=[]
        def claim(*args,**kwargs):
            calls.append(self.clock.elapsed)
            return dict(instance_id='test-instance',status='ok',claims=[],scanned=0,
                        next_due_ms=self.clock.wall_ms())
        with mock.patch.object(self.store,'claim_wakes',claim): self.loop()
        self.assertEqual(calls,[0,1,2])

    def test_stop_after_claim_before_preflight_keeps_attempt_unsettled(self):
        self.api();self.create_topic()
        original=self.store.claim_wakes
        def claim(*args,**kwargs):
            result=original(*args,**kwargs);self.wait.stopped=True;return result
        with mock.patch.object(self.store,'claim_wakes',claim): result=self.loop()
        self.assertEqual(result['status'],'stopped')
        self.assertEqual(self.sql('SELECT count(*) FROM wake_attempts'),[(1,)])
        self.assertEqual(self.sql('SELECT count(*) FROM wake_results'),[(0,)])
        self.assertFalse(list(self.root.glob('*.observation.json')))

    def test_a_graceful_stop_records_it_and_frees_the_lease(self):
        self.api(); self.wait.stop_at=28
        result=self.loop()
        self.assertEqual((result['status'],result.get('stop_recorded')),('stopped',True))
        stopped_at=self.clock.wall_ms()
        self.assertEqual(self.sql('SELECT state,reason_code,lease_until_ms,ended_ms FROM runner_state'),
                         [('stopped',None,stopped_at,stopped_at)])

    def test_a_stop_core_cannot_record_still_stops_and_says_so(self):
        self.api(); self.wait.stop_at=28
        with mock.patch.object(self.store,'stop_runner',side_effect=RunnerError('DATABASE_BUSY','fixture',retryable=True)):
            result=self.loop()
        self.assertEqual((result['status'],result.get('stop_recorded')),('stopped',False))
        self.assertEqual(self.sql('SELECT state,ended_ms FROM runner_state'),[('running',None)])

    def test_a_read_that_finds_another_runners_stop_recorded_is_not_a_fault(self):
        # This runner's lease ran out; a successor ran, and its stop or exit is what Core now records.
        self.api(); self.wait.stop_at=12
        def successor_ended():
            db=sqlite3.connect(str(self.path))
            try:
                with db: db.execute("UPDATE runner_state SET state='exited',reason_code='killed',runner_token='r-successor',version=version+1")
            finally:
                db.close()
            return True
        self.wait.events=[(0.5,successor_ended)]
        result=self.loop()
        self.assertNotEqual(result['status'],'fatal_unsaved',result)
        self.assertNotIn('storage_failure',json.dumps(self.trace))
        self.assertEqual(result['status'],'ownership_lost',result)

    def test_native_twenty_eight_second_idle_counts_actual_sql_writes(self):
        api=self.api();self.clock_patch.stop()
        started=time.monotonic();statements=[];watches=[]
        from aim_next import store as storage
        original=storage._connect
        def connect(path, *args, **kwargs):
            db,facts=original(path, *args, **kwargs)
            db.set_trace_callback(lambda sql:statements.append((time.monotonic()-started,sql)))
            return db,facts
        timer=threading.Timer(28.15,lambda:os.kill(os.getpid(),signal.SIGTERM))
        class Watch(NativeWatch):
            def __init__(watch,path):
                super().__init__(path);watches.append(watch);timer.start()
            def close(watch):
                timer.cancel()
                if timer.ident is not None:timer.join()
                super().close()
        try:
            with mock.patch.object(api,'NativeWatch',Watch),mock.patch.object(storage,'_connect',connect):
                result=self.foreground()
        finally:
            timer.cancel()
            if timer.ident is not None:timer.join()
        self.assertEqual(result['status'],'stopped')
        writes=[t for t,s in statements if s=='BEGIN IMMEDIATE']
        self.assertEqual(len(writes),6,'idle acquires, samples the host once, renews and records its stop')
        self.assertEqual(len([sql for _,sql in statements if sql.startswith("INSERT INTO metadata") and "'health.machine'" in sql]), 1)
        for actual,expected in zip(writes,(0,0,9,18,27,28.15)):
            self.assertLess(abs(actual-writes[0]-expected),0.75)
        due_reads=[t for t,s in statements if 'SELECT next_due_ms' in s]
        self.assertGreaterEqual(len(due_reads),1)
        self.assertLessEqual(len(due_reads),6,'native self-write hints must coalesce')
        self.assertFalse(any('count(*)' in s.lower() for _,s in statements))
        self.assertEqual(self.sql('SELECT count(*) FROM wake_attempts'),[(0,)])
        print(json.dumps(dict(native_idle_seconds=time.monotonic()-started,
            writer_transaction_times=writes,schedule_lookup_times=due_reads,
            total_statements=len(statements),watch_closed=watches[0].fd is None,
            actual_sql_statements=statements)))

    def test_native_commit_hint_drives_one_actual_claim_before_reconciliation(self):
        api=self.api();self.clock_patch.stop()
        if self.sql('PRAGMA journal_mode') == [('wal',)]:
            # Require a wake before a checkpoint can write the main file,
            # even if every other handle closes in the meantime.
            reader = sqlite3.connect(self.path, isolation_level=None)
            self.addCleanup(reader.close)
            reader.execute('BEGIN')
            reader.execute('SELECT * FROM metadata').fetchall()
        started=time.monotonic();failures=[];threads=[];watches=[]
        def write():
            try:self.create_topic()
            except BaseException as error:failures.append(repr(error))
        timer=threading.Timer(4,lambda:os.kill(os.getpid(),signal.SIGTERM))
        class Watch(NativeWatch):
            def __init__(watch,path):
                super().__init__(path);watches.append(watch);timer.start()
                thread=threading.Timer(0.2,write);threads.append(thread);thread.start()
            def close(watch):
                timer.cancel()
                if timer.ident is not None:timer.join()
                for thread in threads:thread.join()
                super().close()
        def emit(event):
            self.trace.append(event)
            if event['event']=='settled':os.kill(os.getpid(),signal.SIGTERM)
        try:
            with mock.patch.object(api,'NativeWatch',Watch):
                result=api.run_foreground(self.profile_path,'native-hint',self.map_path,
                    selected_executable=str(self.broker),emit=emit)
        finally:
            timer.cancel()
            if timer.ident is not None:timer.join()
            for thread in threads:thread.join()
        self.assertFalse(failures)
        self.assertEqual(result['status'],'stopped')
        self.assertEqual(self.sql('SELECT outcome FROM wake_results'),[('accepted',)])
        self.assertLess(time.monotonic()-started,3.5)
        self.assertIsNone(watches[0].fd)
        print(json.dumps(dict(native_commit_to_settlement_seconds=time.monotonic()-started,
                              events=self.trace)))

    def require_reader_blocked_commit(self):
        # A WAL reader cannot block COMMIT. Keep the rollback-journal
        # retry and cleanup scenarios real on both supported runtimes.
        if journal.preferred() == 'wal':
            from aim_next.migrations import migrate
            migrate(self.path, 'test-instance', self.binding, journal_mode='delete')
            rollback = mock.patch.object(journal, 'preferred', return_value='delete')
            rollback.start()
            self.addCleanup(rollback.stop)

    def blocker(self, mode='writer'):
        code='''import sqlite3,sys
db=sqlite3.connect(sys.argv[1],isolation_level=None,timeout=.25)
db.execute('BEGIN IMMEDIATE' if sys.argv[2]=='writer' else 'BEGIN')
db.execute('SELECT * FROM runner_state').fetchall()
print('held',flush=True)
sys.stdin.readline()
db.rollback();db.close()
'''
        child=subprocess.Popen([sys.executable,'-I','-B','-c',code,str(self.path),mode],
            stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
        def release():
            if child.returncode is None:
                out,err=child.communicate(b'close\n',timeout=5)
                self.assertEqual(child.returncode,0,err)
        self.addCleanup(release)
        self.assertTrue(select.select([child.stdout],[],[],3)[0],'lock fixture must announce its actual lock')
        self.assertEqual(child.stdout.readline(),b'held\n')
        return release

    def test_real_busy_acquire_recovers_after_release_without_pause(self):
        self.api();release=self.blocker()
        self.wait.events=[(0.5,lambda:(release(),False)[1])]
        calls=[];original=self.store.acquire_runner
        def acquire(*args,**kwargs):
            calls.append(self.clock.elapsed);return original(*args,**kwargs)
        with mock.patch.object(self.store,'acquire_runner',acquire):result=self.loop()
        self.assert_busy_attempts(calls,0)
        self.assertEqual(result['status'],'stopped')
        self.assertEqual(self.sql('SELECT state FROM runner_state'),[('stopped',)])

    def test_real_busy_claim_commit_rolls_back_before_retry(self):
        self.require_reader_blocked_commit()
        self.api();self.create_topic()
        calls=[];original=self.store.claim_wakes;releases=[]
        def claim(*args,**kwargs):
            calls.append(self.clock.elapsed)
            if len(calls)==1: releases.append(self.blocker('reader'))
            return original(*args,**kwargs)
        checked=[]
        def release():
            releases[0]()
            checked.append(self.sql('SELECT count(*) FROM wake_attempts'))
            return False
        self.wait.events=[(0.5,release)]
        # Core uses this fixture's wall clock. Keep the adapter on that same
        # clock while real SQLite waits; native monotonic child bounds stay real.
        adapter_clock=SimpleNamespace(time=lambda:self.clock.wall_ms()/1000,
            clock_gettime_ns=time.clock_gettime_ns,CLOCK_MONOTONIC_RAW=time.CLOCK_MONOTONIC_RAW)
        with mock.patch.object(wake_adapter, 'time', adapter_clock):
            with mock.patch.object(self.store,'claim_wakes',claim): result=self.loop()
        self.assertEqual(checked,[[(0,)]],'failed COMMIT must leave no durable attempt')
        self.assert_busy_attempts(calls,0)
        self.assertEqual(self.sql('SELECT outcome FROM wake_results'),[('accepted',)])
        self.assertEqual(result['status'],'stopped')

    def test_real_busy_renewal_keeps_same_token_and_recovers(self):
        self.api();self.wait.stop_at=11;releases=[]
        self.wait.events=[(8.5,lambda:(releases.append(self.blocker()),False)[1]),
                          (9.5,lambda:(releases[0](),False)[1])]
        calls=[];original=self.store.renew_runner
        def renew(guard,token,**kwargs):
            calls.append((self.clock.elapsed,token));return original(guard,token,**kwargs)
        with mock.patch.object(self.store,'renew_runner',renew):result=self.loop()
        self.assert_busy_attempts([t for t,_ in calls],9)
        self.assertEqual(len({token for _,token in calls}),1)
        self.assertEqual(result['status'],'stopped')
        self.assertEqual(self.sql('SELECT state FROM runner_state'),[('stopped',)])

    def test_hosted_write_retries_after_six_second_reader_lock_with_same_lease(self):
        self.require_reader_blocked_commit()
        api = self.api()
        original = api.EffectsLoop._read
        observations = []

        def read(runner, hint):
            if not observations:
                release = self.blocker('reader')
                timer = threading.Timer(6, release)
                old_clock, old_sleep = runner.storage_clock, runner.storage_sleep
                runner.storage_clock, runner.storage_sleep = time.monotonic, time.sleep
                token, lease = runner.token, runner.lease
                started = time.monotonic()
                timer.start()
                try:
                    result = runner._core('record_hosted_child', str(self.root), 4242, 'isolated-fixture')
                    observations.append((result['status'], time.monotonic() - started))
                finally:
                    timer.join()
                    runner.storage_clock, runner.storage_sleep = old_clock, old_sleep
                self.assertEqual(self.sql('SELECT state,runner_token,lease_until_ms FROM runner_state'),
                                 [('running', token, lease)])
            return original(runner, hint)

        with mock.patch.object(api.EffectsLoop, '_read', read):
            result = self.loop()
        self.assertEqual(result['status'], 'stopped', result)
        self.assertEqual(len(observations), 1)
        self.assertEqual(observations[0][0], 'recorded')
        self.assertGreaterEqual(observations[0][1], 5.9)
        self.assertEqual(self.sql('SELECT count(*) FROM hosted_children'), [(1,)])

    def test_persistent_hosted_write_contention_stops_at_lease_expiry_without_pause(self):
        api = self.api()
        self.wait.stop_at = 130
        calls = []

        def busy(*args):
            calls.append(self.clock.elapsed)
            raise RunnerError('DATABASE_BUSY', 'fixture', retryable=True)

        def read(runner, hint):
            runner._core('record_hosted_child', str(self.root), 4242, 'isolated-fixture')

        with mock.patch.object(api.EffectsLoop, '_read', read), \
                mock.patch.object(self.store, 'record_hosted_child', busy):
            result = self.loop()
        self.assertEqual(result['status'], 'idle_lease_lost', result)
        self.assertFalse(result['pause_saved'])
        self.assertEqual(self.clock.elapsed, 120)
        self.assertEqual(calls[:2], [0, 0.1])
        self.assertTrue(all(t < 120 for t in calls))
        self.assertIn({'event': 'idle_lease_lost'}, self.trace)
        self.assertEqual(self.sql('SELECT state,reason_code FROM runner_state'), [('running', None)])
        self.assertEqual(self.sql('SELECT count(*) FROM hosted_children'), [(0,)])

    def test_stop_during_hosted_write_contention_records_a_clean_stop(self):
        api = self.api()

        def busy(*args):
            self.wait.stopped = True
            raise RunnerError('DATABASE_BUSY', 'fixture', retryable=True)

        def read(runner, hint):
            runner._core('record_hosted_child', str(self.root), 4242, 'isolated-fixture')

        with mock.patch.object(api.EffectsLoop, '_read', read), \
                mock.patch.object(self.store, 'record_hosted_child', side_effect=busy) as write:
            result = self.loop()
        self.assertEqual(result['status'], 'stopped', result)
        self.assertTrue(result['stop_recorded'])
        self.assertEqual(write.call_count, 1)
        self.assertEqual(self.sql('SELECT count(*) FROM hosted_children'), [(0,)])

    def test_busy_child_exit_receipt_after_loop_exits_uses_bounded_retry(self):
        api = self.api()
        with self.store.runner_guard('cleanup-fixture') as guard:
            runner = api.EffectsLoop(self.profile, self.store, guard, self.wait, {},
                                     selected_executable=str(self.broker), clock=self.clock)
            record = self.store.acquire_runner(guard, lease_ms=120_000)
            runner.token = record['runner_token']
            runner.lease = record['lease_until_ms']
            busy = RunnerError('DATABASE_BUSY', 'fixture', retryable=True)
            with mock.patch.object(self.store, 'end_hosted_child', side_effect=busy) as receipt:
                with self.assertRaises(api.LoopFault) as error:
                    runner._core('end_hosted_child', 'child-fixture', 0, 'confirmed')
            self.assertEqual(error.exception.reason, 'storage_failure')
            self.assertEqual(receipt.call_count, 6)
            self.assertAlmostEqual(self.clock.elapsed, 2.5)

    def test_foreground_records_deferred_stop_after_host_closes_under_the_guard(self):
        self.require_reader_blocked_commit()
        api = self.api()
        observed = []

        def read(runner, hint):
            child_id = runner._core('record_hosted_child', str(self.root), 4242, 'first')['child_id']
            release = self.blocker('reader')

            def close_host():
                runner.guard.verify()
                release()
                state = self.sql('SELECT state FROM runner_state')
                receipt = runner._core('end_hosted_child', child_id, 0, 'confirmed')
                observed.append((state, receipt['status']))
                return receipt['status'] == 'recorded'

            runner.host = SimpleNamespace(close=close_host)
            record_child = runner.store.record_hosted_child

            def stop_after_rollback(*args):
                try:
                    return record_child(*args)
                except RunnerError as error:
                    self.assertEqual(error.code, 'DATABASE_BUSY')
                    runner.watch.stopped = True
                    raise

            with mock.patch.object(runner.store, 'record_hosted_child', side_effect=stop_after_rollback):
                runner._core('record_hosted_child', str(self.root), 4243, 'rolled-back')

        with mock.patch.object(api.EffectsLoop, '_read', read):
            result = self.foreground()
        self.assertEqual(observed, [([('running',)], 'recorded')])
        self.assertEqual(result['status'], 'stopped', result)
        self.assertTrue(result['stop_recorded'])
        self.assertTrue(result['cleanup_confirmed'])
        self.assertEqual(self.sql('SELECT state FROM runner_state'), [('stopped',)])
        self.assertEqual(self.sql('SELECT pid,cleanup FROM hosted_children'), [(4242, 'confirmed')])

    def test_native_lock_contender_refuses_held_lock_and_accepts_after_release(self):
        self.api()
        db=sqlite3.connect(str(self.path),isolation_level=None)
        self.addCleanup(db.close)
        code='''import sqlite3,sys
db=sqlite3.connect(sys.argv[1],isolation_level=None,timeout=.05)
try:
 db.execute('BEGIN IMMEDIATE'); print('acquired');db.rollback()
except sqlite3.OperationalError:
 print('busy')
finally:db.close()
'''
        def contender():
            result=subprocess.run([sys.executable,'-I','-B','-c',code,str(self.path)],
                capture_output=True,text=True,timeout=3)
            self.assertEqual(result.returncode,0,result.stderr)
            return result.stdout.strip()
        with NativeWatch(self.path) as watch:
            db.execute('BEGIN IMMEDIATE')
            held=contender();self.assertEqual(held,'busy')
            # Mechanism observation only. No assertion that O_EVTONLY close
            # necessarily drops this macOS build's SQLite POSIX locks.
            watch.close()
            closed=contender()
            db.rollback();db.close()
            released=contender();self.assertEqual(released,'acquired')
        print(json.dumps(dict(native_lock_held=held,after_event_descriptor_close=closed,
                              after_transaction_release=released)))

    def test_uncertain_sql_cleanup_retains_actual_watch_fd_and_reports_fatal_pause_interrupt(self):
        api=self.api();watches=[];originals={n:signal.getsignal(n) for n in (signal.SIGINT,signal.SIGTERM)}
        class Watch(NativeWatch):
            def __init__(watch,path):super().__init__(path);watches.append(watch)
        try:
            with mock.patch.object(api,'NativeWatch',Watch),mock.patch.object(Store,'runner_schedule',
                    side_effect=KeyboardInterrupt('first controlled cancellation')), \
                    mock.patch.object(Store,'pause_runner',side_effect=KeyboardInterrupt('second cancellation')) as pause:
                result=self.foreground()
            self.assertEqual(result['status'],'fatal_unsaved')
            self.assertFalse(result['cleanup_confirmed'])
            self.assertFalse(result['pause_saved'])
            self.assertEqual(pause.call_count,1)
            self.assertIsInstance(watches[0].fd,int,'uncertain storage must retain its real watch descriptor')
            self.assertGreaterEqual(fcntl.fcntl(watches[0].fd,fcntl.F_GETFD),0)
            self.assertEqual([v['event'] for v in self.trace],['acquired','pause_unsaved'])
        finally:
            # The controlled exception leaked no actual connection. Teardown
            # owns only this fixture watch; production never drains the holder.
            for watch in watches:
                if watch in api._UNCONFIRMED_WATCHES:api._UNCONFIRMED_WATCHES.remove(watch)
                watch.close()
        self.assertEqual({n:signal.getsignal(n) for n in originals},originals)

    def _native_spill(self, commit):
        # In WAL the runner must finish a hinted read of the old snapshot
        # before the writer may finish. A second hint must lead to a fresh
        # schedule read after commit or rollback. In DELETE the writer
        # starts after the runner's first read, holds its spilled transaction
        # until the runner's own read is refused by it, and the runner is
        # stopped once it has read the finished transaction and has nothing
        # left to do at once. A loaded machine changes how long each step
        # takes (SQLite's busy wait counts its sleeps, which stretch at low
        # QoS), never their order.
        #
        # When the behaviour under test does not happen, the runner is stopped
        # too, so the test ends with a failure instead of waiting forever:
        # - a read is refused before the writer has started. Nothing writes
        #   beside the runner then (its own writes end before its reads
        #   begin), so the refusal is itself the fault: a lock left held, or
        #   storage refused from its first call. The writer needs a successful
        #   first read. If storage also refuses renewals the loop could keep
        #   retrying without reaching a later stop;
        # - in WAL, the runner reaches renewal without going idle after the
        #   startup health write, so the writer never started;
        # - the first read begun after the writer is done is refused (a lock
        #   outlived its transaction);
        # - the runner begins two lease renewals with no read begun between
        #   them while the writer waits at COMMIT or is done. A read is owed
        #   then (a write hint, or a refused read whose backoff gate is far
        #   shorter than a renewal interval), and once a read is due the loop
        #   renews at most once before it reads. So a hint that never comes,
        #   or a backoff gate that never reopens, ends in this stop, measured
        #   by the runner's own lease cadence, not by a timer here.
        api=self.api();self.clock_patch.stop()
        self.workspace()
        source=dict(kind='new_topic',id='spill-opening',workspace_id='w1')
        self.assertEqual(self.save_draft('spill-draft',source,'spill-topic','x'*400000,
            opening=dict(workspace_id='w1',title='Spill',participants=['agent-a']))['status'],'committed')
        self.assertEqual(self.prepare('spill-draft','spill-topic',submission='spill',send_op='spill-send')['status'],'committed')
        writing=threading.Event();at_commit=threading.Event();done=threading.Event()
        release=threading.Event();final=threading.Event()
        hints=[];reads=[];asked=[];errors=[];receipts=[];threads=[];spill_settings=[];locked=[]
        wal = self.sql('PRAGMA journal_mode') == [('wal',)]
        wal_sizes = []
        stops=[];quiet=[0]
        started=time.monotonic();original_connect=sqlite3.connect
        original_read=Store.runner_schedule;original_loop_read=api.EffectsLoop._read
        original_wait = api.EffectsLoop._wait
        original_renew=Store.renew_runner
        def stop(reason):
            # Runs on the runner's own thread, so the stop is seen at its next step.
            stops.append(reason);os.kill(os.getpid(),signal.SIGTERM)
        def probe():
            # A reader that never waits: refused now only if the spill holds the lock.
            db=original_connect(str(self.path),isolation_level=None,timeout=0)
            try:
                if db.execute("SELECT name FROM sqlite_master WHERE name='fixture_spill_pages'").fetchone():
                    return 'uncommitted schema visible'
                return 'readable'
            except sqlite3.OperationalError as error:
                return str(error)
            finally:db.close()
        class Spill(sqlite3.Connection):
            def commit(db):
                # After Core releases its SAVEPOINT, force actual dirty-page
                # eviction in this same uncommitted transaction.
                # A large application value alone did not reliably spill.
                db.execute('PRAGMA cache_spill=ON')
                spill_settings.append({key:db.execute('PRAGMA '+key).fetchone()[0]
                    for key in ('journal_mode','cache_size','cache_spill')})
                if wal:wal_sizes.append(Path(str(self.path)+'-wal').stat().st_size)
                db.execute('CREATE TABLE fixture_spill_pages (value BLOB)')
                for _ in range(64):db.execute('INSERT INTO fixture_spill_pages VALUES (zeroblob(4096))')
                if wal:wal_sizes.append(Path(str(self.path)+'-wal').stat().st_size)
                locked.append(probe())
                at_commit.set()
                if wal:
                    if not release.wait(10):
                        raise AssertionError('no hinted runner read while the WAL spill was held')
                else:
                    # A missing DELETE spill fails the lock check below.
                    if locked[-1]=='readable':release.set()
                    release.wait()
                if commit:super().commit()
                else:
                    db.rollback();raise RuntimeError('controlled spill rollback')
        def connect(*args,**kwargs):
            is_writer=threading.current_thread().name=='theseus-spill-writer'
            db=original_connect(*args,**dict(kwargs,**({'factory':Spill} if is_writer else {})))
            if is_writer:db.execute('PRAGMA cache_size=1')
            return db
        def write():
            writing.set()
            try:receipts.append(self.command('topic.create_and_send',{'submission_id':'spill'},
                target={'topic_id':'spill-topic'},op='spill-send'))
            except BaseException as error:
                if commit or str(error)!='controlled spill rollback':errors.append(repr(error))
            finally:done.set()
        def start_writer():
            thread = threading.Thread(target=write, name='theseus-spill-writer')
            threads.append(thread)
            thread.start()
        def loop_wait(loop, timeout):
            # The first health sample writes immediately after the initial
            # schedule read. Holding the WAL writer then would block the loop
            # before it could service the hint that releases that writer.
            # Wait for the recorded sample and drain any startup hints first.
            if (wal and not threads and reads and timeout > 0
                    and loop.machine_due > 0 and loop.dirty_at is None):
                start_writer()
                if not at_commit.wait(10):
                    release.set()
                    stop('the WAL writer never reached the spill')
            return original_wait(loop, timeout)
        def loop_read(loop,hint):
            asked.append(hint);return original_loop_read(loop,hint)
        def renew(store,*args,**kwargs):
            if wal and not threads:
                stop('the runner never went idle after the startup health write')
            if at_commit.is_set():
                quiet[0]+=1
                if quiet[0]==2:stop('the runner renewed twice with no read while the writer was at COMMIT or done')
            return original_renew(store,*args,**kwargs)
        def wal_schedule(store, routed, row):
            # Observe the runner's own schedule transaction. A different
            # connection can see a different snapshot.
            next_due = store._next_due
            def observe(db, *args, **kwargs):
                due = next_due(db, *args, **kwargs)
                row['snapshot'] = tuple(db.execute(
                    "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name='fixture_spill_pages'),"
                    " (SELECT count(*) FROM deliveries)").fetchone())
                return due
            with mock.patch.object(store, '_next_due', observe):
                return original_read(store, routed)
        def read(store,routed):
            quiet[0]=0;after_done=done.is_set()
            row=dict(hint=asked[-1] if asked else None,after_done=after_done,hint_count=len(hints))
            try:
                value=wal_schedule(store, routed, row) if wal else original_read(store,routed)
            except RunnerError as error:
                reads.append(dict(row,at=time.monotonic()-started,status=error.code))
                if wal:
                    release.set()
                    stop('the WAL schedule read was refused')
                elif error.code=='DATABASE_BUSY':release.set()
                if not threads:stop('a read was refused before the writer started')
                if after_done:stop('a read begun after the writer was done was refused')
                raise
            # An ok read after a refused one read the ended transaction: the
            # lock that refused the earlier read is held until the end. So did
            # an ok read begun after the writer was done.
            if after_done or (not wal and any(r['status']=='DATABASE_BUSY' for r in reads)):final.set()
            reads.append(dict(row,at=time.monotonic()-started,status='ok',due=value['next_due_ms']))
            if not wal and not threads:
                start_writer()
            elif wal and row['hint'] and hints and not release.is_set():
                release.set()
                if not done.wait(10):
                    stop('the WAL writer did not finish after the runner read')
            return value
        class Watch(NativeWatch):
            def close(watch):
                release.set()
                for thread in threads:thread.join()
                super().close()
            def wait(watch,timeout):
                if final.is_set() and timeout!=0:
                    # The finished transaction is read and nothing is due at once.
                    os.kill(os.getpid(),signal.SIGTERM)
                value=super().wait(timeout)
                if value['dirty'] and writing.is_set():
                    hints.append(dict(at=time.monotonic()-started,at_commit=at_commit.is_set(),
                                      writer_done=done.is_set()))
                return value
        def emit(event):
            self.trace.append(event)
            if event['event']=='settled':os.kill(os.getpid(),signal.SIGTERM)
        try:
            with mock.patch.object(sqlite3,'connect',connect),mock.patch.object(Store,'runner_schedule',read), \
                    mock.patch.object(api.EffectsLoop,'_read',loop_read),mock.patch.object(Store,'renew_runner',renew), \
                    mock.patch.object(api.EffectsLoop, '_wait', loop_wait), \
                    mock.patch.object(api,'NativeWatch',Watch):
                result=api.run_foreground(self.profile_path,'spill-loop',self.map_path,
                    selected_executable=str(self.broker),emit=emit)
        finally:
            release.set()
            for thread in threads:thread.join()
        print(json.dumps(dict(native_spill_commit=commit,hints=hints,reads=reads,locked=locked,stops=stops,
            spill_settings=spill_settings,loop_result=result,writer_errors=errors)))
        self.assertFalse(errors)
        self.assertEqual(stops,[],'the runner was stopped because the behaviour under test did not happen')
        self.assertTrue(done.is_set());self.assertTrue(at_commit.is_set())
        if wal:
            self.assertGreater(wal_sizes[1],wal_sizes[0],'the uncommitted spill must reach the WAL')
            self.assertEqual(locked,['readable'],'a reader must see only the previous snapshot')
            hinted = [r for r in reads if r['hint'] and r['hint_count'] and r['status']=='ok']
            self.assertGreaterEqual(len(hinted), 2, 'need separate runner reads before and after release')
            held, finished = hinted[:2]
            self.assertFalse(held['after_done'])
            self.assertTrue(hints[held['hint_count']-1]['at_commit'])
            self.assertFalse(hints[held['hint_count']-1]['writer_done'])
            self.assertEqual(held['snapshot'], (0, 0))
            self.assertIsNone(held['due'])
            self.assertTrue(finished['after_done'])
            self.assertGreater(finished['hint_count'], held['hint_count'])
            self.assertTrue(hints[finished['hint_count']-1]['writer_done'])
            self.assertEqual(finished['snapshot'], (1, 1) if commit else (0, 0))
            self.assertEqual(finished['due'] is not None, commit)
        else:
            self.assertEqual(locked,['database is locked'],'the spill must hold the lock before COMMIT')
            self.assertTrue(any(not row['writer_done'] for row in hints),
                            'a genuine vnode write hint must precede transaction completion')
            self.assertTrue(any(row['status']=='DATABASE_BUSY' and row['hint'] for row in reads),
                            'real cache spill must block the read its write hint asked for')
        self.assertTrue(final.is_set(),'the runner must read the finished transaction')
        self.assertEqual(result['status'],'stopped')
        expected=[('accepted',)] if commit else []
        self.assertEqual(self.sql('SELECT outcome FROM wake_results'),expected)
        self.assertEqual(self.sql('SELECT count(*) FROM deliveries'),[(1 if commit else 0,)])
        self.assertEqual(self.sql('SELECT count(*) FROM wake_attempts'),[(1 if commit else 0,)])
        if commit:self.assertEqual(receipts[0]['status'],'committed')

    def test_native_precommit_spill_busy_then_commit_discovers_real_work(self):
        self._native_spill(True)

    def test_native_precommit_spill_rollback_invents_no_work(self):
        self._native_spill(False)

    def test_native_idle_loop_does_not_add_busy_failures_to_fixed_foreground_burst(self):
        api=self.api();self.clock_patch.stop()
        def burst(prefix):
            return [self.command('workspace.create',dict(id=prefix+str(i),title='Fixed burst',team=[]))
                    for i in range(20)]
        baseline=burst('baseline-');observed=[];errors=[];threads=[]
        timer=threading.Timer(3,lambda:os.kill(os.getpid(),signal.SIGTERM))
        def write():
            try:observed.extend(burst('runner-'))
            except BaseException as error:errors.append(repr(error))
            finally:os.kill(os.getpid(),signal.SIGTERM)
        class Watch(NativeWatch):
            def __init__(watch,path):
                super().__init__(path);timer.start()
                thread=threading.Timer(0.1,write);threads.append(thread);thread.start()
            def close(watch):
                timer.cancel()
                if timer.ident is not None:timer.join()
                for thread in threads:thread.join()
                super().close()
        try:
            with mock.patch.object(api,'NativeWatch',Watch):result=self.foreground()
        finally:
            timer.cancel()
            if timer.ident is not None:timer.join()
            for thread in threads:thread.join()
        self.assertFalse(errors)
        self.assertEqual(len(baseline),20);self.assertEqual(len(observed),20)
        busy=lambda rows:sum(v.get('error',{}).get('code')=='DATABASE_BUSY' for v in rows)
        self.assertLessEqual(busy(observed),busy(baseline))
        self.assertTrue(all(v['status']=='committed' for v in baseline+observed))
        self.assertEqual(result['status'],'stopped')
        self.assertEqual(self.sql('SELECT count(*) FROM wake_attempts'),[(0,)])
        print(json.dumps(dict(baseline_outcomes=[v['status'] for v in baseline],
            with_idle_loop_outcomes=[v['status'] for v in observed])))

    def test_hint_flood_coalesces_reads_without_postponing_due_claim(self):
        self.api();self.wait.stop_at=1.5
        self.wait.events=[(i/100,lambda:True) for i in range(1,100)]
        self.wait.events.insert(19,(0.195,lambda:(self.create_topic(),True)[1]))
        reads=[];claims=[];original_read=self.store.runner_schedule;original_claim=self.store.claim_wakes
        def read(routed):reads.append(self.clock.elapsed);return original_read(routed)
        def claim(*args,**kwargs):claims.append(self.clock.elapsed);return original_claim(*args,**kwargs)
        with mock.patch.object(self.store,'runner_schedule',read),mock.patch.object(self.store,'claim_wakes',claim):
            result=self.loop()
        self.assertEqual(result['status'],'stopped')
        self.assertEqual(len(claims),1)
        self.assertLess(claims[0],0.4,'later hints must not postpone the first dirty deadline')
        self.assertLessEqual(len(reads),13,'startup and post-settlement reads plus bounded hint reads')
        self.assertEqual(self.sql('SELECT outcome FROM wake_results'),[('accepted',)])

    def test_backward_wall_step_does_not_postpone_monotonic_renewal(self):
        self.api();self.wait.stop_at=10
        self.wait.events=[(1,lambda:(setattr(self.clock,'wall',self.clock.wall-3600000),False)[1])]
        calls=[];original=self.store.renew_runner
        def renew(*args,**kwargs):calls.append(self.clock.elapsed);return original(*args,**kwargs)
        with mock.patch.object(self.store,'renew_runner',renew):result=self.loop()
        self.assertEqual(result['status'],'stopped')
        self.assertEqual(calls,[9])

    def test_real_short_lease_between_check_and_claim_renews_once_and_retries(self):
        self.api();self.create_topic()
        calls=[];renewals=[];original=self.store.claim_wakes;renew=self.store.renew_runner
        def claim(*args,**kwargs):
            calls.append(self.clock.elapsed)
            if len(calls) == 1:
                # Leave less than the claim's 20 seconds on the current lease.
                self.clock.wall = self.runner.lease - 19_000
            return original(*args,**kwargs)
        def record(*args,**kwargs):renewals.append(self.clock.elapsed);return renew(*args,**kwargs)
        with mock.patch.object(self.store,'claim_wakes',claim),mock.patch.object(self.store,'renew_runner',record), \
                mock.patch.object(wake_adapter,'run_route',return_value=wake_adapter.RouteResult('unavailable',None,'clock-fixture')):
            result=self.loop()
        self.assertEqual(calls,[0,0]);self.assertEqual(renewals,[0])
        self.assertEqual(result['status'],'stopped')
        self.assertEqual(self.sql('SELECT outcome FROM wake_results'),[('unavailable',)])

    def test_unacknowledged_arrival_during_invocation_keeps_accepted_cooldown(self):
        self.api();self.create_topic();original=wake_adapter.run_route
        def invoke(*args,**kwargs):
            result=original(*args,**kwargs);self.send_next('Arrived during invocation');return result
        with mock.patch.object(wake_adapter,'run_route',invoke):self.loop()
        self.assertEqual(self.sql('SELECT count(*) FROM wake_attempts'),[(1,)])
        self.assertEqual(self.sql('SELECT state FROM deliveries'),[('pending',),('pending',)])

    def test_explicit_recipient_ack_then_later_arrival_is_discovered_after_settlement(self):
        self.api();self.create_topic();original=wake_adapter.run_route;calls=[]
        def invoke(*args,**kwargs):
            result=original(*args,**kwargs);calls.append(args[1]['attempt_id'])
            if len(calls)==1:
                incoming=self.sql('SELECT id FROM deliveries')[0][0]
                ack=self.command('delivery.ack',target={'delivery_id':incoming},actor='agent-a')
                self.assertEqual(ack['status'],'committed')
                self.send_next('After recipient acknowledged')
            return result
        with mock.patch.object(wake_adapter,'run_route',invoke):self.loop()
        self.assertEqual(len(calls),2);self.assertNotEqual(calls[0],calls[1])
        self.assertEqual(self.sql('SELECT outcome FROM wake_results'),[('accepted',),('accepted',)])
        self.assertEqual(self.sql('SELECT state FROM deliveries ORDER BY seq'),[('acknowledged',),('pending',)])

    def test_removal_while_broker_runs_changes_eligibility_without_recalling_hint(self):
        self.api();self.create_topic();original=wake_adapter.run_route
        def invoke(*args,**kwargs):
            result=original(*args,**kwargs)
            removed=self.command('participation.set',{'actor_id':'agent-a','present':False},target={'topic_id':'t1'})
            self.assertEqual(removed['status'],'committed');return result
        with mock.patch.object(wake_adapter,'run_route',invoke):self.loop()
        self.assertEqual(self.sql('SELECT outcome FROM wake_results'),[('accepted',)])
        self.assertEqual(self.sql('SELECT pending_count,next_due_ms FROM recipient_schedule WHERE recipient_id=?',
                                 ('agent-a',)),[(0,None)])
        self.assertEqual(self.sql('SELECT state FROM deliveries'),[('pending',)])

    def test_native_signals_during_child_registration_settle_only_after_owned_exit(self):
        self.api();self.create_topic();self.send_next(addressees=['agent-b'])
        original=self.store.record_runner_child;order=[]
        def register(*args,**kwargs):
            result=original(*args,**kwargs);order.append(('registered',args[3]))
            os.kill(os.getpid(),signal.SIGINT);os.kill(os.getpid(),signal.SIGTERM)
            return result
        finish=self.store.finish_wake
        def settle(*args,**kwargs):
            self.assertTrue(order,'settlement must follow actual child registration and cleanup')
            with self.assertRaises(ProcessLookupError):os.kill(order[0][1],0)
            order.append(('settle',None));return finish(*args,**kwargs)
        with NativeWatch(self.path) as watch:
            self.wait=watch
            with mock.patch.object(self.store,'record_runner_child',register),mock.patch.object(self.store,'finish_wake',settle):
                result=self.loop()
        self.assertEqual(result['status'],'stopped')
        self.assertEqual([v[0] for v in order],['registered','settle'])
        self.assertEqual(self.sql('SELECT outcome FROM wake_results'),[('accepted',)])
        self.assertEqual(self.sql('SELECT count(*) FROM wake_attempts'),[(1,)])

    def test_real_writer_busy_claim_begin_retries_only_after_clean_rollback(self):
        self.api();self.create_topic();calls=[];releases=[];checks=[]
        original=self.store.claim_wakes
        def claim(*args,**kwargs):
            calls.append(self.clock.elapsed)
            if len(calls)==1:releases.append(self.blocker())
            return original(*args,**kwargs)
        def release():
            releases[0]();checks.append(self.sql('SELECT count(*) FROM wake_attempts'));return False
        self.wait.events=[(0.5,release)]
        adapter_clock=SimpleNamespace(time=lambda:self.clock.wall_ms()/1000,
            clock_gettime_ns=time.clock_gettime_ns,CLOCK_MONOTONIC_RAW=time.CLOCK_MONOTONIC_RAW)
        with mock.patch.object(wake_adapter, 'time', adapter_clock):
            with mock.patch.object(self.store,'claim_wakes',claim):result=self.loop()
        self.assertEqual(result['status'],'stopped');self.assert_busy_attempts(calls,0)
        self.assertEqual(checks,[[(0,)]]);self.assertEqual(self.sql('SELECT outcome FROM wake_results'),[('accepted',)])

    def test_lost_acceptance_result_can_retry_same_work_without_ack(self):
        self.api();self.create_topic();self.wait.stop_at=1.5
        self.broker.write_text(self.broker.read_text()+'\nsys.exit(1)\n')
        hints=[];original=wake_adapter.run_route
        def invoke(*args,**kwargs):
            result=original(*args,**kwargs)
            hints.append(json.loads((self.root/'agent-a.observation.json').read_text())['hint'])
            return result
        with mock.patch.object(wake_adapter,'run_route',invoke):self.loop()
        self.assertEqual(len(hints),2)
        self.assertEqual(hints[0]['binding'],hints[1]['binding'])
        self.assertEqual(hints[0]['wake_generation'],hints[1]['wake_generation'])
        self.assertNotEqual(hints[0]['attempt_id'],hints[1]['attempt_id'])
        self.assertEqual(self.sql('SELECT outcome FROM wake_results'),[('error',),('error',)])
        self.assertEqual(self.sql('SELECT state FROM deliveries'),[('pending',)])

    def test_watch_close_order_is_checked_inside_real_claim_transaction(self):
        api=self.api();self.create_topic();self.clock_patch.stop()
        active=set();watches=[];close_counts=[];effects=[];original_connect=sqlite3.connect
        force_early_close = False  # Applied instrument control changes this exact line.
        class Connection(sqlite3.Connection):
            def __init__(db,*args,**kwargs):super().__init__(*args,**kwargs);active.add(id(db))
            def close(db):super().close();active.discard(id(db))
        def connect(*args,**kwargs):return original_connect(*args,**dict(kwargs,factory=Connection))
        class Watch(NativeWatch):
            def __init__(watch,path):super().__init__(path);watches.append(watch)
            def close(watch):close_counts.append(len(active));super().close()
        original_effect=Store._effect
        def effect(store,guard,action,**kwargs):
            def observed(db,now):
                value,changed=action(db,now)
                if value.get('claims'):
                    effects.append(dict(transaction_open=db.in_transaction,active_handles=len(active)))
                    if force_early_close:watches[0].close()
                return value,changed
            return original_effect(store,guard,observed,**kwargs)
        def emit(event):
            self.trace.append(event)
            if event['event']=='settled':watches[0].stopped=True
        with mock.patch.object(sqlite3,'connect',connect),mock.patch.object(api,'NativeWatch',Watch), \
                mock.patch.object(Store,'_effect',effect):
            result=api.run_foreground(self.profile_path,'close-order',self.map_path,
                selected_executable=str(self.broker),emit=emit)
        print(json.dumps(dict(held_claim_transactions=effects,watch_close_active_handles=close_counts,result=result)))
        self.assertTrue(effects and effects[0]['transaction_open'])
        self.assertGreaterEqual(effects[0]['active_handles'],1)
        self.assertTrue(close_counts and all(n==0 for n in close_counts),
                        'a non-SQLite descriptor was closed during a real claim transaction')
        self.assertEqual(result['status'],'stopped')
        self.assertEqual(close_counts,[0]);self.assertFalse(active)


    def _postclaim_read_fault(self, stage, mode):
        """Exercise real profile wrapping/adapter preparation around one injected SQL fault."""
        import aim_next.store as storage
        from aim_next.contract import StoreError
        api=self.api();self.create_topic();self.send_next(addressees=['agent-b'])
        before=self.sql('SELECT id,state FROM deliveries ORDER BY id')
        phase=[None];injected=[];handles=[];watches=[];observed=[]
        original_connect=storage._connect
        original_preflight=broker_routes.preflight_route
        original_profile=wake_adapter.load_profile
        original_view=Store.view
        clock_start=time.monotonic()
        class Watch(NativeWatch):
            def __init__(watch,path):super().__init__(path);watches.append(watch)
            def wait(watch,timeout):
                if time.monotonic()-clock_start>0.4:watch.stopped=True
                return super().wait(min(timeout,0.02))
        class Connection:
            def __init__(inner,db):inner.db=db
            def __getattr__(inner,name):return getattr(inner.db,name)
            def close(inner):
                if mode=='close':
                    # Retain the actual handle, but release the fixture's read
                    # transaction so the independent pause can be persisted.
                    inner.db.rollback()
                    raise sqlite3.OperationalError('fixture unconfirmed close')
                return inner.db.close()
            def rollback(inner):
                inner.db.rollback()
                if mode=='view-rollback':
                    raise sqlite3.OperationalError('database is locked')
                if mode=='view-os':
                    raise OSError('fixture rollback cleanup failure')
        def connect(path, *args, **kwargs):
            if phase[0]==stage and not injected:
                injected.append(dict(stage=stage,mode=mode))
                if mode=='busy':raise sqlite3.OperationalError('database is locked')
                if mode=='view-chained-busy':
                    real_connect=sqlite3.connect
                    class SetupConnection:
                        def __init__(inner,db):object.__setattr__(inner,'db',db)
                        def __getattr__(inner,name):return getattr(inner.db,name)
                        def __setattr__(inner,name,value):setattr(inner.db,name,value)
                        def execute(inner,*args):raise ValueError('fixture setup failure')
                        def close(inner):raise sqlite3.OperationalError('database busy during failed close')
                    def setup_connect(*args,**kwargs):
                        db=real_connect(*args,**kwargs);handles.append(db);return SetupConnection(db)
                    with mock.patch.object(sqlite3,'connect',setup_connect):return original_connect(path, *args, **kwargs)
                db,settings=original_connect(path, *args, **kwargs);handles.append(db)
                return Connection(db),settings
            return original_connect(path, *args, **kwargs)
        def preflight(*args,**kwargs):
            previous=phase[0];phase[0]='preflight' if kwargs.get('claim') else None
            try:return original_preflight(*args,**kwargs)
            finally:phase[0]=previous
        def profile(*args,**kwargs):
            previous=phase[0];phase[0]='adapter'
            try:return original_profile(*args,**kwargs)
            except BaseException as error:
                observed.append(dict(type=type(error).__name__,code=getattr(error,'code',None),
                    cause=type(error.__cause__).__name__ if error.__cause__ else None))
                raise
            finally:phase[0]=previous
        def view(store,*args,**kwargs):
            previous=phase[0]
            if previous=='adapter':phase[0]='adapter-view'
            try:return original_view(store,*args,**kwargs)
            finally:phase[0]=previous
        try:
            with mock.patch.object(api,'NativeWatch',Watch),mock.patch.object(storage,'_connect',connect), \
                    mock.patch.object(broker_routes,'preflight_route',preflight), \
                    mock.patch.object(wake_adapter,'load_profile',profile), \
                    mock.patch.object(Store,'view',view),mock.patch.object(wake_adapter.subprocess,'Popen',side_effect=OSError('fixture refuses spawn')) as spawn:
                result=self.foreground()
            print(json.dumps(dict(postclaim_fault=injected,profile_errors=observed,result=result,
                                   actual_retained_handles=len(handles),spawn_count=spawn.call_count)))
            self.assertEqual(len(injected),1,'fault reached the selected real profile read')
            self.assert_pause('storage_failure')
            self.assertEqual(self.sql('SELECT count(*) FROM wake_attempts'),[(1,)],'no second claim')
            # The pause is told to the team (docs/health.md); the work's own deliveries are untouched.
            self.assertEqual(self.sql("SELECT d.id,d.state FROM deliveries d JOIN messages m ON m.id=d.message_id "
                                      "WHERE m.author_id<>'theseus' ORDER BY d.id"),before)
            self.assertEqual(self.sql("SELECT count(*) FROM messages WHERE author_id='theseus'"),[(1,)])
            self.assertEqual(spawn.call_count,0,'post-claim storage failure must never spawn')
            self.assertEqual(result['status'],'paused')
            if mode=='busy':
                self.assertEqual(observed,[dict(type='ProfileError',code='DATABASE_BUSY',cause='StoreOpenError')])
                self.assertTrue(result['cleanup_confirmed'])
                self.assertIsNone(watches[0].fd)
                self.assertEqual(handles, [])
                return
            if mode=='view-chained-busy':
                self.assertEqual(observed,[dict(type='ProfileError',code='STORE_OPEN_UNCONFIRMED',cause='StoreOpenError')],
                                 'Core retains the failed cleanup and the runner stays conservative')
            if mode=='view-os':
                self.assertEqual(observed,[dict(type='ProfileError',code='STORE_OPEN_UNCONFIRMED',cause='OSError')])
            self.assertFalse(result['cleanup_confirmed'],'uncertain SQL cleanup cannot be reported clean')
            self.assertIsInstance(watches[0].fd,int,'uncertain SQL cleanup must retain actual watch fd')
            self.assertGreaterEqual(fcntl.fcntl(watches[0].fd,fcntl.F_GETFD),0)
            self.assertIn(watches[0],api._UNCONFIRMED_WATCHES)
            self.assertEqual(len(handles), 1)
            if mode in ('view-rollback', 'view-os'):
                with self.assertRaises(sqlite3.ProgrammingError):
                    handles[0].execute('SELECT 1')
            else:
                self.assertEqual(handles[0].execute('SELECT 1').fetchone()[0], 1,
                                 'the controlled fault retained an actual SQLite connection')
        finally:
            # Only this fixture knows these handles and can finish their cleanup.
            # Product retains its watch for process exit, never discovers handles.
            for db in handles:db.close()
            for watch in watches:
                if watch in api._UNCONFIRMED_WATCHES:api._UNCONFIRMED_WATCHES.remove(watch)
                watch.close()

    def test_preflight_store_open_unconfirmed_retains_watch_and_leaves_claim(self):
        self._postclaim_read_fault('preflight','close')

    def test_adapter_second_profile_busy_pauses_without_settlement(self):
        self._postclaim_read_fault('adapter','busy')

    def test_adapter_second_profile_open_unconfirmed_retains_watch(self):
        self._postclaim_read_fault('adapter','close')

    def test_adapter_view_raw_rollback_error_retains_watch(self):
        self._postclaim_read_fault('adapter-view','view-rollback')

    def test_unknown_exception_with_busy_code_is_not_a_clean_retry(self):
        api=self.api()
        class UnknownFailure(Exception):
            code='DATABASE_BUSY';retryable=True
        with mock.patch.object(self.store,'runner_schedule',side_effect=UnknownFailure()) as calls:
            result=self.loop()
        self.assertFalse(result['cleanup_confirmed'],'an unrecognized class is not a clean Core busy')
        self.assertEqual(result['status'],'paused')
        self.assertEqual(calls.call_count,1,'uncertain storage may not be retried')
        self.assert_pause('storage_failure')

    def test_raw_outer_loop_exception_marks_cleanup_uncertain(self):
        api=self.api()
        with mock.patch.object(api.EffectsLoop,'_read',side_effect=sqlite3.Error('fixture unexpected storage path')):
            result=self.loop()
        self.assertFalse(result['cleanup_confirmed'],'uncaught raw exceptions cannot assert cleanup')
        self.assert_pause('storage_failure')

    def test_known_pin_storage_error_is_not_clean(self):
        self.api();self.create_topic()
        original=broker_routes.preflight_route
        def preflight(*args,**kwargs):
            if kwargs.get('claim'):raise RoutePinError('ROUTE_PIN_STORAGE_ERROR','fixture')
            return original(*args,**kwargs)
        with mock.patch.object(broker_routes,'preflight_route',preflight):result=self.loop()
        self.assertFalse(result['cleanup_confirmed'])
        self.assert_pause('storage_failure')

    def test_stop_after_successful_preflight_never_invokes(self):
        self.api();self.create_topic()
        original=broker_routes.preflight_route
        def preflight(*args,**kwargs):
            result=original(*args,**kwargs)
            if kwargs.get('claim'):self.wait.stopped=True
            return result
        with mock.patch.object(broker_routes,'preflight_route',preflight), \
                mock.patch.object(wake_adapter,'run_route') as invoke:
            result=self.loop()
        self.assertEqual(result['status'],'stopped')
        self.assertEqual(invoke.call_count,0)
        self.assertEqual(self.sql('SELECT count(*) FROM wake_attempts'),[(1,)])
        self.assertEqual(self.sql('SELECT count(*) FROM wake_results'),[(0,)])

    def test_ordinary_uncoded_profile_refusal_still_settles_unavailable_cleanly(self):
        self.api();self.create_topic()
        original=self.store.claim_wakes
        def claim(*args,**kwargs):
            result=original(*args,**kwargs)
            (self.root/'agent-a.profile').chmod(0o644)
            return result
        with mock.patch.object(self.store,'claim_wakes',claim):result=self.loop()
        self.assertEqual(result['status'],'stopped')
        self.assertTrue(result['cleanup_confirmed'],'ordinary pre-SQL profile refusal is clean')
        self.assertEqual(self.sql('SELECT outcome FROM wake_results'),[('unavailable',)])


    def _postclaim_authority_fault(self, verify_at):
        from aim_next.authority import AuthorityError
        self.api();self.create_topic();self.send_next(addressees=['agent-b'])
        original=wake_adapter.run_route;hits=[]
        def invoke(route,claim,guard,**kwargs):
            real_verify=guard.verify;count=[0]
            def verify():
                count[0]+=1
                if count[0]==verify_at:
                    hits.append(verify_at)
                    raise AuthorityError('AUTHORITY_CHANGED','fixture changed at pre-spawn verification')
                return real_verify()
            with mock.patch.object(guard,'verify',verify):return original(route,claim,guard,**kwargs)
        with mock.patch.object(wake_adapter,'run_route',invoke), \
                mock.patch.object(wake_adapter.subprocess,'Popen',side_effect=OSError('fixture refuses spawn')) as spawn:
            result=self.loop()
        self.assertEqual(result['status'],'paused')
        self.assert_pause('route_binding_changed')
        self.assertEqual(hits,[verify_at],'fault reached the exact selected adapter verification')
        self.assertEqual(spawn.call_count,0)
        self.assertEqual(self.sql('SELECT count(*) FROM wake_attempts'),[(1,)])

    def test_prepare_route_authority_fault_cannot_settle_unavailable(self):
        self._postclaim_authority_fault(1)

    def test_final_pre_spawn_authority_fault_cannot_settle_unavailable(self):
        self._postclaim_authority_fault(3)


    def test_adapter_view_os_cleanup_failure_keeps_storage_typing(self):
        self._postclaim_read_fault('adapter-view','view-os')

    def test_adapter_view_chained_busy_close_never_proves_cleanup(self):
        self._postclaim_read_fault('adapter-view','view-chained-busy')

    def test_ordinary_missing_profile_after_startup_remains_unavailable(self):
        self.api();self.create_topic()
        original=self.store.claim_wakes
        def claim(*args,**kwargs):
            result=original(*args,**kwargs)
            (self.root/'agent-a.profile').unlink(missing_ok=True)
            return result
        with mock.patch.object(self.store,'claim_wakes',claim):result=self.loop()
        self.assertEqual(result['status'],'stopped')
        self.assertTrue(result['cleanup_confirmed'],'ordinary file absence before SQL is clean')
        self.assertEqual(self.sql('SELECT outcome FROM wake_results'),[('unavailable',)])


    def test_valid_profile_swap_after_preflight_pauses_without_settlement(self):
        self.api();self.create_topic()
        original=broker_routes.preflight_route
        def preflight(*args,**kwargs):
            result=original(*args,**kwargs)
            if kwargs.get('claim'):
                (self.root/'agent-a.profile').write_bytes((self.root/'agent-b.profile').read_bytes())
            return result
        with mock.patch.object(broker_routes,'preflight_route',preflight), \
                mock.patch.object(wake_adapter.subprocess,'Popen',side_effect=OSError('fixture refuses spawn')) as spawn:
            result=self.loop()
        self.assertEqual(result['status'],'paused')
        self.assert_pause('route_binding_changed')
        self.assertEqual(spawn.call_count,0)
        self.assertEqual(self.sql('SELECT count(*) FROM wake_attempts'),[(1,)])

    def test_storage_profile_failure_at_startup_still_refuses_before_watch(self):
        api=self.api()
        with mock.patch.object(Store,'view',side_effect=OSError('fixture storage-stage failure')), \
                mock.patch.object(api,'NativeWatch') as watch:
            result=self.foreground()
        self.assertEqual(result['status'],'startup_failed')
        self.assertEqual(result['code'],'STARTUP_REFUSED')
        # The reason is the wrapper's fixed code; the exception text never reaches the output.
        self.assertEqual(result['reason'],'STORE_OPEN_UNCONFIRMED')
        self.assertNotIn('fixture storage-stage failure',str(result))
        self.assertEqual(watch.call_count,0)
        self.assertEqual(self.sql('SELECT count(*) FROM wake_attempts'),[(0,)])

    def test_storage_profile_failure_in_broker_child_exits_nonzero_without_rpc(self):
        import sys
        root=str(Path(__file__).resolve().parents[1])
        report=self.root/'child-profile-failure.json'
        rpc=self.root/'unexpected-rpc'
        source="""
import json,sys
from pathlib import Path
from unittest import mock
sys.path.insert(0,sys.argv[1])
from aim_next import Store,broker_routes,codex_broker
original=broker_routes.load_profile
def observe(*args,**kwargs):
    try:return original(*args,**kwargs)
    except BaseException as error:
        Path(sys.argv[3]).write_text(json.dumps(dict(type=type(error).__name__,code=getattr(error,'code',None))))
        raise
def unexpected(*args,**kwargs):
    Path(sys.argv[4]).write_text('RPC process unexpectedly attempted')
    raise AssertionError('unexpected RPC')
with mock.patch.object(Store,'view',side_effect=OSError('fixture storage-stage failure')), \
        mock.patch.object(broker_routes,'load_profile',observe), \
        mock.patch.object(codex_broker,'_stdin',return_value={'binding':json.loads(sys.argv[5])}), \
        mock.patch.object(codex_broker.subprocess,'Popen',unexpected):
    result=codex_broker.main(['--config',sys.argv[2]])
sys.exit(result)
"""
        expected=dict(broker_routes.profile_binding(self.profile),actor_id='agent-a')
        completed=subprocess.run([sys.executable,'-I','-X','pycache_prefix='+sys.pycache_prefix+'/broker-child',
            '-c',source,root,str(self.root/'agent-a.config'),str(report),str(rpc),json.dumps(expected)],
            stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=5)
        self.assertEqual(completed.returncode,1,completed.stderr.decode())
        self.assertFalse(rpc.exists(),'failed profile must emit no RPC')
        self.assertEqual(json.loads(report.read_text()),dict(type='ProfileError',code='STORE_OPEN_UNCONFIRMED'))


    def test_unknown_exception_with_short_lease_code_is_not_a_clean_retry(self):
        self.api();self.create_topic()
        class UnknownFailure(Exception):
            code='LEASE_TOO_SHORT';retryable=True
        with mock.patch.object(self.store,'claim_wakes',side_effect=UnknownFailure()) as calls:
            result=self.loop()
        self.assertFalse(result['cleanup_confirmed'])
        self.assertEqual(result['status'],'paused','unknown cleanup cannot enter short-lease retry')
        self.assertEqual(calls.call_count,1)
        self.assert_pause('storage_failure')

    def test_a_hosted_answer_that_did_not_get_through_is_settled_with_its_reason(self):
        api=self.api();self.create_topic()
        with self.store.runner_guard('loop-fixture') as guard:
            loop=api.EffectsLoop(self.profile,self.store,guard,self.wait,{},selected_executable=str(self.broker),
                                 clock=self.clock,emit=self.trace.append)
            loop.token=self.store.acquire_runner(guard)['runner_token']
            loop.outstanding=self.store.claim_wakes(guard,loop.token,['agent-a'])['claims'][0]
            # The host's settle callback, with the fixed code for how the turn went.
            loop._hosted_settled('error',None,'child_exited')
        self.assertEqual(self.sql('SELECT outcome FROM wake_results'),[('error',)])
        self.assertEqual(self.sql("SELECT failed_wakes,failed_reason FROM wake_facts WHERE recipient_id='agent-a'"),[(1,'child_exited')])

    def test_a_hosted_answer_read_after_the_claim_lease_is_late_not_a_fault(self):
        # A busy, error or unavailable answer can be read after Core's claim lease
        # ended, before the loop's own abandon check: it is late, like an abandoned one.
        api=self.api();self.create_topic()
        with self.store.runner_guard('loop-fixture') as guard:
            loop=api.EffectsLoop(self.profile,self.store,guard,self.wait,{},selected_executable=str(self.broker),
                                 clock=self.clock,emit=self.trace.append)
            loop.token=self.store.acquire_runner(guard)['runner_token']
            for outcome in ('busy','error','unavailable'):
                with self.subTest(outcome=outcome):
                    self.assertEqual(self.store.renew_runner(guard,loop.token)['status'],'renewed')
                    claim=self.store.claim_wakes(guard,loop.token,['agent-a'])['claims'][0]
                    loop.outstanding=claim
                    self.clock.advance(21)
                    # The host's settle callback, as Host calls it with the answer it just read.
                    loop._hosted_settled(outcome,None,'late')
                    self.assertIsNone(loop.outstanding)
                    self.assertEqual(self.trace[-1],dict(event='settled',outcome=outcome,stale=True))
        self.assertEqual(self.sql('SELECT state FROM runner_state'),[('running',)])
        # Nothing was settled by a late answer; each earlier claim is recorded expired by the next.
        self.assertEqual(self.sql('SELECT outcome FROM wake_results'),[('expired',),('expired',)])
