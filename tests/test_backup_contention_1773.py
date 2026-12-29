from __future__ import annotations

from contextlib import closing
import sqlite3
import time
import unittest
from unittest import mock

import test_recovery_activation as recovery_tests


class BackupContentionCase(unittest.TestCase):
    def setUp(self):
        self.fixture = recovery_tests.RecoveryActivationCase(methodName='runTest')
        self.addCleanup(self.fixture.doCleanups)
        self.fixture.setUp()
        self.bundle = self.fixture.root / 'bundle'

    def copy(self, observe, **options):
        # Interpose only on the live source. Exercise the real SQLite copy,
        # authority, publication, inspection and owned-directory cleanup.
        source = self.fixture.path.as_uri() + '?mode=ro'
        connect = sqlite3.connect
        clock = [0.]

        class ObservedCopy(sqlite3.Connection):
            def backup(self, target, *, pages, progress, sleep):
                def step(status, remaining, total):
                    observe(clock, progress, status, remaining, total)

                return super().backup(target, pages=pages, progress=step, sleep=sleep)

        def connection(path, *args, **kwargs):
            if path == source:
                kwargs['factory'] = ObservedCopy
            return connect(path, *args, **kwargs)

        with mock.patch.object(sqlite3, 'connect', connection), \
                mock.patch.object(time, 'perf_counter', side_effect=lambda: clock[0]):
            result = self.fixture.backup(**options)
        self.fixture.api().inspect(result['bundle_path'], expected_digest=result['bundle_digest'])
        return result

    def trace(self, steps, **options):
        # Replay deterministic (second, status, remaining) before SQLITE_DONE.
        def observe(clock, progress, status, remaining, total):
            if status == 101:
                for at, code, pages in steps:
                    clock[0] = at
                    progress(code, pages, 1024)
                progress(status, remaining, total)

        return self.copy(observe, **options)

    def assert_metrics(self, record, elapsed, busy, callbacks, stall, steps):
        self.assertEqual(record['copy_seconds'], elapsed)
        self.assertEqual(record['busy_seconds'], busy)
        self.assertEqual(record['busy_callbacks'], callbacks)
        self.assertEqual(record['stall_seconds'], stall)
        self.assertEqual(record['stalled_steps'], steps)

    def refused(self, call):
        error = self.fixture.refused(call, 'DATABASE_BUSY')
        self.assertTrue(error.retryable)
        self.assertFalse(self.bundle.exists())
        self.assertEqual(error.evidence['bundle_path'], str(self.bundle))
        self.assertIn('DATABASE_BUSY', str(error))
        self.assertNotIn(str(self.bundle), str(error))
        for key in ('copy_seconds', 'busy_seconds', 'busy_callbacks', 'stall_seconds', 'stalled_steps'):
            self.assertIn(f'{key}={error.evidence[key]}', str(error))
        return error.evidence

    def test_real_late_sqlite_busy_recovers_and_verifies(self):
        # A rollback journal forces the backup to wait for the writer.
        # BEGIN EXCLUSIVE in WAL mode leaves the previous snapshot readable.
        self.assertEqual(self.fixture.sql(self.fixture.path, 'PRAGMA journal_mode=DELETE'), [('delete',)])
        result = self.copy_during_exclusive_write()
        self.assert_metrics(result, 2.25, .25, 1, 0., 0)

    def test_wal_backup_can_progress_during_an_exclusive_write(self):
        self.assertEqual(self.fixture.sql(self.fixture.path, 'PRAGMA journal_mode=WAL'), [('wal',)])
        result = self.copy_during_exclusive_write()
        self.assert_metrics(result, 1., 0., 0, 0., 0)

    def copy_during_exclusive_write(self):
        self.fixture.sql(self.fixture.path, 'CREATE TABLE padding (content BLOB)')
        self.fixture.sql(self.fixture.path, 'INSERT INTO padding VALUES (zeroblob(1048576))')
        with closing(sqlite3.connect(str(self.fixture.path), isolation_level=None)) as writer:
            def observe(clock, progress, status, remaining, total):
                if status == 0 and clock[0] == 0.:
                    clock[0] = 1.
                    writer.execute('BEGIN EXCLUSIVE')
                elif status in (5, 6):
                    writer.execute('ROLLBACK')
                    clock[0] = 2.
                elif clock[0] == 2.:
                    clock[0] = 2.25
                progress(status, remaining, total)

            return self.copy(observe)

    def test_progress_resets_busy_streak_and_slow_copy_can_finish(self):
        result = self.trace([(1, 0, 300), (2, 5, 0), (6, 0, 200), (24, 6, 0), (28, 0, 100)])
        self.assert_metrics(result, 28, 8, 2, 0, 0)

    def test_brief_writer_restart_then_forward_steps_inside_online_deadline(self):
        result = self.trace([(1, 0, 195), (2, 0, 195), (3, 0, 259), (4, 0, 195),
                             (9, 0, 131), (12, 5, 0), (13, 0, 67)], bounded_copy=True)
        self.assert_metrics(result, 13, 1, 1, 7, 3)

    def test_restarts_with_forward_steps_spend_the_cumulative_budget(self):
        # The copy advances after each restart but never beats the first pass.
        steps = [(i, 0, (500, 436, 372)[i % 3]) for i in range(24)]
        self.assert_metrics(self.refused(lambda: self.trace(steps)), 23, 0, 0, 20, 21)

    def test_late_restart_can_take_six_seconds_to_beat_the_previous_best(self):
        result = self.trace([(0, 0, 960), (4, 0, 100), (4.25, 0, 960),
                             (4.5, 0, 896), (8, 0, 320), (10, 0, 100), (10.25, 0, 36)])
        self.assert_metrics(result, 10.25, 0, 0, 6, 4)

    def test_completion_ends_contention_but_retains_the_online_deadline(self):
        def finish(clock, progress, status, remaining, total):
            if status == 101:
                clock[0] = 15.
                progress(5, 0, 0)
                clock[0] = 20.
                progress(status, remaining, total)

        self.assert_metrics(self.copy(finish, name='stopped'), 20, 5, 1, 0, 0)
        self.assert_metrics(self.refused(lambda: self.copy(finish, bounded_copy=True)), 20, 5, 1, 0, 0)

    def test_continuous_busy_and_locked_share_one_streak(self):
        evidence = self.refused(lambda: self.trace([(0, 5, 0), (3, 6, 0), (5, 5, 0)]))
        self.assert_metrics(evidence, 5, 5, 3, 0, 0)

    def test_flat_counts_expire_without_busy(self):
        steps = [(i, 0, 195) for i in range(7)]
        self.assert_metrics(self.refused(lambda: self.trace(steps)), 6, 0, 0, 5, 6)

    def test_increasing_counts_expire_without_busy(self):
        steps = [(i, 0, 195 + 64*i) for i in range(7)]
        self.assert_metrics(self.refused(lambda: self.trace(steps)), 6, 0, 0, 5, 6)

    def test_initial_busy_can_recover_before_slow_progress(self):
        result = self.trace([(0, 5, 0), (4, 0, 500), (25, 0, 400)])
        self.assert_metrics(result, 25, 4, 1, 0, 0)

    def test_busy_cannot_reset_stall_or_supply_a_false_baseline(self):
        steps = [(0, 0, 195), (1, 0, 195), (3, 5, 900), (4, 0, 195), (6, 0, 131)]
        self.assert_metrics(self.refused(lambda: self.trace(steps)), 6, 1, 1, 4, 2)

    def test_cumulative_budget_combines_short_busy_and_flat_waits(self):
        steps = [(0, 0, 500)]
        for i in range(5):
            steps.extend([(1 + 6*i, 5, 0), (3 + 6*i, 0, 500 - i), (5 + 6*i, 0, 499 - i)])
        self.assert_metrics(self.refused(lambda: self.trace(steps)), 29, 10, 5, 10, 5)

    def test_online_deadline_counts_progress_even_without_waits(self):
        steps = [(1, 0, 500), (10, 0, 400), (20, 0, 300)]
        self.assert_metrics(self.refused(lambda: self.trace(steps, bounded_copy=True)), 20, 0, 0, 0, 0)

    def test_sqlite_error_before_any_callback_also_reports_copy_metrics(self):
        def fail(clock, progress, status, remaining, total):
            clock[0] = 1.
            raise sqlite3.OperationalError('database is locked')

        self.assert_metrics(self.refused(lambda: self.copy(fail)), 1, 0, 0, 0, 0)
