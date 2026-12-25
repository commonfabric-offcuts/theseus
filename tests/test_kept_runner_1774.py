from __future__ import annotations

"""The read-only deploy probe uses the pinned runtime, even across a fast-forward."""

from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
from subprocess import CompletedProcess, TimeoutExpired
import tempfile
from types import SimpleNamespace
import unittest
from unittest import mock

from aim_next import Store, initialize
from aim_next.profile import write_profile
from tools import deploy


def failure(code='DATABASE_BUSY', exit_code=75, retryable=True):
    return CompletedProcess([], exit_code, json.dumps({'code': code, 'retryable': retryable}) + '\n', '')


def running(**changes):
    state = dict(state='running', version=3, lease_expired=False, holder=dict(runner_pid=41, runner_started_ms=7))
    state.update(changes)
    return CompletedProcess([], 0, json.dumps(state), '')


class ProbeCase(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name).resolve()
        self.profile = self.root / 'runner.json'
        self.config = SimpleNamespace(python='/usr/bin/python3', runner_profile=self.profile)
        self.policy = dict(source={'root': str(Path(deploy.__file__).resolve().parents[1])}, inputs={'map': 'original'})
        self.latest = self.patch(deploy.runner_runtime, 'latest', return_value=self.policy['source'])
        self.inputs = self.patch(deploy.runner_runtime, 'inputs', return_value=self.policy['inputs'])

    def patch(self, obj, name, **options):
        patch = mock.patch.object(obj, name, **options)
        self.addCleanup(patch.stop)
        return patch.start()


class RealProbe(ProbeCase):
    def setUp(self):
        super().setUp()
        self.db = self.root / 'data.sqlite3'
        binding = initialize(self.db, 'test-instance', [{'id': 'owner', 'kind': 'human'}],
                             authority_path=self.root / 'control' / 'authority.json')['binding']
        write_profile(self.profile, self.db, 'test-instance', 'owner', binding=binding)
        store = Store(self.db, 'test-instance', expected_binding=binding)
        guard = store.runner_guard('runner-test')
        guard.__enter__()
        self.addCleanup(guard.close)
        self.assertEqual(store.acquire_runner(guard)['status'], 'acquired')

    def test_real_busy_profile_then_identical_read_verifies_the_captured_owner(self):
        owner = deploy.kept_runner(self.config, self.policy, pids=[os.getpid()])
        calls = []
        run = deploy.run
        with closing(sqlite3.connect(self.db, isolation_level=None)) as writer:
            writer.execute('BEGIN EXCLUSIVE')

            def probe(argv, **kwargs):
                result = run(argv, **kwargs)
                if '-c' in argv:
                    calls.append((argv, result.returncode))
                    if len(calls) == 1:
                        writer.rollback()
                return result

            with mock.patch.object(deploy, 'run', probe):
                self.assertEqual(deploy.kept_runner(self.config, self.policy, owner, [os.getpid()]), owner)
        self.assertEqual(calls, [(calls[0][0], 75), (calls[0][0], 0)])
        self.assertEqual(self.latest.call_count, 3)
        self.assertEqual(self.inputs.call_count, 3)

    def test_probe_classifies_errors_at_status_read_without_repeating_the_message(self):
        # Faults here happen after load_profile and the second, bound store open.
        setup = """
import sys
sys.path.insert(0, sys.argv[1])
from aim_next import Store
def fault(self):
    raise %s
Store.runner_status = fault
"""
        for expression, code, busy in [
            ("sqlite3.OperationalError('database is locked')", 'DATABASE_BUSY', True),
            ("sqlite3.OperationalError('PRIVATE database is busy')", 'SQLITE_ERROR', False),
            ("ProfileError('PRIVATE', code='DATABASE_BUSY', retryable=False)", 'DATABASE_BUSY', False),
            ("Refusal('BINDING_MISMATCH', 'PRIVATE')", 'BINDING_MISMATCH', False),
            ("Refusal('INSTANCE_MISMATCH', 'PRIVATE')", 'INSTANCE_MISMATCH', False),
            ("Refusal('PRIVATE', 'PRIVATE')", 'STORE_ERROR', False),
            ("ValueError('PRIVATE')", 'PROBE_ERROR', False),
        ]:
            with self.subTest(expression=expression):
                probe = deploy.run([self.config.python, '-I', '-B', '-c', setup % expression + deploy._RUNNER_PROBE,
                                    self.policy['source']['root'], str(self.profile)])
                self.assertEqual(probe.returncode, 75 if busy else 1)
                self.assertEqual(json.loads(probe.stdout), dict(code=code, retryable=busy))
                self.assertEqual(probe.stderr, '')

    def test_real_invalid_profile_and_changed_binding_disclose_only_safe_diagnostics(self):
        profile = json.loads(self.profile.read_text())
        for content, code in [('private-profile-value', 'PROFILE_INVALID'),
                              (json.dumps(dict(profile, instance_id='private-profile-value')), 'AUTHORITY_CHANGED')]:
            with self.subTest(code=code), mock.patch.object(deploy, 'run', wraps=deploy.run) as probe:
                self.profile.write_text(content)
                with self.assertRaises(deploy.Refused) as error:
                    deploy.kept_runner(self.config, self.policy)
                self.assertIn(code, str(error.exception))
                self.assertIn('exit 1', str(error.exception))
                self.assertNotIn('private-profile-value', str(error.exception))
                self.assertNotIn(str(self.profile), str(error.exception))
                self.assertEqual(probe.call_count, 1)


class RetryBudget(ProbeCase):
    def setUp(self):
        super().setUp()
        self.profile.write_text('fixture')
        self.now = 20.
        self.clock = self.patch(deploy, 'time')
        self.clock.monotonic.side_effect = lambda: self.now
        self.clock.sleep.side_effect = self.elapse
        self.identify = self.patch(deploy, 'identity', side_effect=lambda pid: 'owner-%d' % pid)
        self.probe = self.patch(deploy, 'run', return_value=running())
        self.owner = self.read()
        self.probe.reset_mock()

    def elapse(self, seconds):
        self.now += seconds

    def read(self, **kw):
        return deploy.kept_runner(self.config, self.policy, pids=[41, 42], **kw)

    def test_busy_both_sides_of_fast_forward_share_one_deadline(self):
        deadline = self.now + .25
        self.probe.side_effect = [failure(), running(), failure(), failure()]
        self.assertEqual(self.read(captured=self.owner, deadline=deadline), self.owner)
        self.elapse(.12)  # The fast-forward also consumes elapsed time.
        with self.assertRaisesRegex(deploy.Refused, 'DATABASE_BUSY.*exit 75'):
            self.read(captured=self.owner, deadline=deadline)
        self.assertEqual(self.now, deadline)
        self.assertEqual(self.probe.call_count, 3)

    def test_expired_deadline_still_requires_the_second_owner_check(self):
        self.probe.return_value = running(version=4)
        with self.assertRaisesRegex(deploy.Refused, 'owner changed'):
            self.read(captured=self.owner, deadline=self.now - 1)
        self.probe.assert_called_once()
        self.clock.sleep.assert_not_called()

    def test_sustained_busy_exhausts_preflight_without_an_extra_attempt(self):
        self.probe.return_value = failure()
        start = self.now
        with self.assertRaisesRegex(deploy.Refused, 'DATABASE_BUSY.*exit 75'):
            self.read()
        self.assertAlmostEqual(self.now - start, deploy.RUNNER_PROBE_SECONDS)
        self.assertGreater(self.probe.call_count, 1)
        self.assertTrue(all(call.kwargs['timeout'] > 0 for call in self.probe.call_args_list[1:]))

    def test_time_spent_verifying_source_counts_and_slow_retries_are_bounded(self):
        self.probe.return_value = failure()
        self.latest.side_effect = lambda config: self.elapse(.2) or self.policy['source']
        with self.assertRaisesRegex(deploy.Refused, 'DATABASE_BUSY.*exit 75'):
            self.read(deadline=self.now + .45)
        self.probe.assert_called_once()
        self.latest.side_effect = None
        self.probe.side_effect = [failure(), TimeoutExpired('private', 1)]
        with self.assertRaisesRegex(deploy.Refused, 'DATABASE_BUSY.*exit 75') as error:
            self.read(deadline=self.now + .5)
        self.assertNotIn('private', str(error.exception))
        self.assertAlmostEqual(self.probe.call_args.kwargs['timeout'], .4)

    def test_nonbusy_untrusted_or_ambiguous_failures_never_retry_or_disclose_text(self):
        for result, code in [
            (failure('BINDING_MISMATCH', 2), 'BINDING_MISMATCH'),
            (failure('AUTHORITY_BUSY', 75), 'AUTHORITY_BUSY'),
            (failure('SQLITE_ERROR', 1), 'SQLITE_ERROR'),
            (failure(exit_code=9), 'DATABASE_BUSY'),
            (failure(retryable=False), 'DATABASE_BUSY'),
            (failure(retryable=1), 'DATABASE_BUSY'),
            (failure('PRIVATE_PROFILE_VALUE', 75), 'PROBE_ERROR'),
            (CompletedProcess([], 75, '', 'DATABASE_BUSY PRIVATE_PROFILE_VALUE'), 'PROBE_ERROR'),
            (CompletedProcess([], 75, failure().stdout, 'PRIVATE_PROFILE_VALUE'), 'DATABASE_BUSY'),
            (CompletedProcess([], 75, '{"code":"OTHER","code":"DATABASE_BUSY","retryable":true}', ''), None),
            (CompletedProcess([], -9, 'PRIVATE_PROFILE_VALUE', ''), 'PROBE_ERROR'),
        ]:
            with self.subTest(result=result):
                self.probe.reset_mock()
                self.probe.return_value = result
                with self.assertRaises(deploy.Refused) as error:
                    self.read()
                if code:
                    self.assertIn(code, str(error.exception))
                self.assertIn('exit %s' % result.returncode, str(error.exception))
                self.assertNotIn('PRIVATE_PROFILE_VALUE', str(error.exception))
                self.probe.assert_called_once()
                self.clock.sleep.assert_not_called()

    def test_malformed_success_and_launch_error_are_safe_and_never_retry(self):
        for failure, reason in [(CompletedProcess([], 0, 'private', ''), 'PROBE_ERROR.*exit 0'),
                                (OSError('private'), 'PROBE_ERROR.*launch failed')]:
            with self.subTest(failure=failure):
                self.probe.reset_mock()
                self.probe.side_effect = [failure]
                with self.assertRaisesRegex(deploy.Refused, reason) as error:
                    self.read()
                self.assertNotIn('private', str(error.exception))
                self.probe.assert_called_once()
                self.clock.sleep.assert_not_called()

    def test_busy_cannot_hide_lost_lease_dead_process_or_changed_owner(self):
        for result, dead, reason in [(running(lease_expired=True), None, 'lease or process'),
                                     (running(state='paused'), None, 'lease or process'),
                                     (running(), 41, 'lease or process'), (running(), 42, 'lease or process'),
                                     (running(holder=dict(runner_pid=43, runner_started_ms=7)), None, 'lease or process'),
                                     (running(version=4), None, 'owner changed')]:
            with self.subTest(dead=dead, result=result):
                self.probe.reset_mock()
                self.probe.side_effect = [failure(), result]
                self.identify.side_effect = lambda pid: None if pid == dead else 'owner-%d' % pid
                with self.assertRaisesRegex(deploy.Refused, reason):
                    self.read(captured=self.owner)
                self.assertEqual(self.probe.call_count, 2)

    def test_changed_inputs_or_source_stop_before_a_second_probe(self):
        for check, original in [(self.latest, 'source'), (self.inputs, 'inputs')]:
            with self.subTest(check=original):
                self.probe.reset_mock()
                self.probe.return_value = failure()
                check.side_effect = [self.policy[original], {}]
                with self.assertRaisesRegex(deploy.Refused, original):
                    self.read()
                self.probe.assert_called_once()
                check.side_effect = None

    def test_replacing_the_profile_during_backoff_refuses_before_the_retry(self):
        self.probe.side_effect = [failure(), running()]
        self.clock.sleep.side_effect = lambda delay: self.profile.write_text('replacement')
        with self.assertRaisesRegex(deploy.Refused, 'runner profile changed'):
            self.read()
        self.probe.assert_called_once()
