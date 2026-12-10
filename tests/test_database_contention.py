from __future__ import annotations

import fcntl
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from aim_next.database_contention import (
    SLOW_HISTORY_MS, ReadWaits, longest_write, read_refusals, record_write, slow_writes, write_settlement,
)
from aim_next.server import AIMHTTPServer, BusyAnswers, ReadAdmission, RequestError


class DatabaseContentionCase(unittest.TestCase):
    def test_read_admission_observes_a_refusal_without_charging_the_disconnected_read(self):
        now = 5
        admission = ReadAdmission(clock=lambda: now)
        active = admission.acquire('foreground', 10)
        with self.assertRaises(RequestError) as refused:
            admission.acquire('foreground', 10, arrived=0)
        self.assertEqual(refused.exception.code, 'SERVER_BUSY')
        with self.assertRaises(ConnectionResetError):
            admission.acquire('foreground', 10, disconnected=lambda: True, arrived=-2)
        admission.release(active)
        self.assertEqual(admission.contention(), {'lane_refusals': 1, 'longest_wait_ms': 5000,
                                                  'refresh_in_ms': 60000})
        now = 65
        self.assertEqual(admission.contention(), {'lane_refusals': 0, 'longest_wait_ms': None,
                                                  'refresh_in_ms': None})

    def test_read_window_keeps_the_longest_granted_wait(self):
        waits = ReadWaits()
        waits.record(1, 0.5, False)
        waits.record(2, 1.75, False)
        self.assertEqual(waits.snapshot(60), {'lane_refusals': 0, 'longest_wait_ms': 500, 'refresh_in_ms': 1000})
        self.assertEqual(waits.snapshot(61), {'lane_refusals': 0, 'longest_wait_ms': 250, 'refresh_in_ms': 1000})

    def test_server_publishes_the_health_refusals_for_the_runner(self):
        now = 200
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / 'sample.sqlite3'
            admission = ReadAdmission(clock=lambda: now)
            server = object.__new__(AIMHTTPServer)
            server.read_admission = admission
            server.refusal_db_path = path
            active = admission.acquire('foreground', now + 10)
            with self.assertRaises(RequestError):
                admission.acquire('foreground', now + 10, arrived=190)
            admission.release(active)
            self.assertEqual(read_refusals(path, clock=lambda: now), 0)
            with patch("aim_next.server.time.monotonic", side_effect=lambda: now):
                server.service_actions()
                self.assertEqual(read_refusals(path, clock=lambda: now), admission.contention()["lane_refusals"])
                self.assertEqual(read_refusals(path, clock=lambda: now), 1)
                now += 60
                self.assertEqual(read_refusals(path, clock=lambda: now), 0)
                server.service_actions()
            self.assertFalse(path.exists(), "the sample does not open or write SQLite")

    def test_immediate_grant_does_not_keep_the_poll_alive(self):
        admission = ReadAdmission(clock=lambda: 10)
        ticket = admission.acquire('foreground', 13, arrived=9.99)
        admission.release(ticket)
        self.assertEqual(admission.contention(), {'lane_refusals': 0, 'longest_wait_ms': None,
                                                  'refresh_in_ms': None})

    def test_busy_replies_offer_their_next_window_change(self):
        now = 10.5
        answers = BusyAnswers(clock=lambda: now)
        answers.count(add=True)
        now = 12
        answers.count(add=True)
        now = 69.75
        self.assertEqual(answers.snapshot(), (2, 250))
        now = 70
        self.assertEqual(answers.snapshot(), (1, 2000))
        now = 72
        self.assertEqual(answers.snapshot(), (0, None))

    def test_writer_aggregate_keeps_only_each_seconds_maximum_and_expires(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / 'sample.sqlite3'
            record_write(path, 'command', 400, clock=lambda: 200)
            record_write(path, 'read_exposure', 90, clock=lambda: 200)
            record_write(path, 'runner', 500, clock=lambda: 201)
            other = path.with_name('other.sqlite3')
            self.assertIsNone(longest_write(other, clock=lambda: 201))
            self.assertEqual(longest_write(path, clock=lambda: 202),
                             {'category': 'runner', 'hold_ms': 500, 'refresh_in_ms': 59000})
            written = Path(str(path) + '.write-holds')
            self.assertEqual(json.loads(written.read_text()), {'200': ['command', 400], '201': ['runner', 500]})
            self.assertIsNone(longest_write(path, clock=lambda: 261))
            self.assertFalse(path.exists(), 'observations do not open a SQLite connection')

    def test_a_broken_measurement_does_not_break_the_recording_process(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / 'sample.sqlite3'
            filename = Path(str(path) + '.write-holds')
            filename.mkdir()
            record_write(path, 'command', 400, clock=lambda: 10)
            self.assertIsNone(longest_write(path, clock=lambda: 10))
            self.assertEqual(sorted(p.name for p in Path(temporary).iterdir()),
                             ['sample.sqlite3.write-holds', 'sample.sqlite3.write-holds.lock'])

    def test_a_contended_page_sample_does_not_drop_a_slow_hold(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / 'sample.sqlite3'
            with open(str(path) + '.write-holds.lock', 'wb') as lock:
                fcntl.flock(lock, fcntl.LOCK_EX)
                record_write(path, 'command', 1500, clock=lambda: 210, released_at=200)
            self.assertIsNone(longest_write(path, clock=lambda: 210))
            self.assertEqual(slow_writes(path, 210_000), {198_500_000_000: ['command', 1500, 200_000]})

    def test_an_invalid_slow_hold_journal_is_not_a_quiet_sample(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / 'sample.sqlite3'
            Path(str(path) + '.slow-write-holds').write_text('[]')
            self.assertIsNone(slow_writes(path, 210_000))

    def test_a_delayed_recorder_preserves_later_slow_samples(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / 'sample.sqlite3'
            record_write(path, 'runner', 1600, clock=lambda: 62)
            record_write(path, 'command', 600, clock=lambda: 60)
            self.assertEqual(slow_writes(path, 62_000), {
                59_400_000_000: ['command', 600, 60_000],
                60_400_000_000: ['runner', 1600, 62_000],
            })

    def test_a_legacy_slow_sample_survives_the_next_write(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / 'sample.sqlite3'
            Path(str(path) + '.slow-write-holds').write_text('{"60000":["command",600]}')
            record_write(path, 'runner', 1600, clock=lambda: 62)
            self.assertEqual(slow_writes(path, 62_000), {
                59_400_000_000: ['command', 600, 60_000],
                60_400_000_000: ['runner', 1600, 62_000],
            })

    def test_the_slow_journal_retains_a_full_window_of_holds(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / 'sample.sqlite3'
            now = 1_800_000_000_000
            duration = 501
            previous = range(now - duration, now - SLOW_HISTORY_MS, -duration)
            journal = Path(str(path) + '.slow-write-holds')
            journal.write_text(json.dumps({str(at): ['read_exposure', duration] for at in previous}))
            record_write(path, 'read_exposure', duration, clock=lambda: now / 1000)
            self.assertEqual(len(slow_writes(path, now)), len(previous) + 1)
            self.assertGreater(journal.stat().st_size, 64 * 1024)

    def test_a_backward_clock_step_does_not_invalidate_earlier_samples(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / 'sample.sqlite3'
            record_write(path, 'runner', 1600, clock=lambda: 60)
            record_write(path, 'command', 600, clock=lambda: 61, started_at_ns=62_000_000_000)
            self.assertEqual(slow_writes(path, 62_000), {58_400_000_000: ['runner', 1600, 60_000]})

    def test_interruption_after_lock_acquisition_does_not_leave_the_gate_held(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / 'sample.sqlite3'
            flock = fcntl.flock

            def interrupted(lock, mode):
                flock(lock, mode)
                raise KeyboardInterrupt

            with patch("aim_next.database_contention.fcntl.flock", side_effect=interrupted):
                with self.assertRaises(KeyboardInterrupt), write_settlement(path):
                    self.fail('the interrupted acquisition must propagate')
            with write_settlement(path) as ready:
                self.assertTrue(ready)
