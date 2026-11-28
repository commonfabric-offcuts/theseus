from __future__ import annotations

import json
from pathlib import Path
import tempfile
import unittest

from aim_next.database_contention import ReadWaits, longest_write, record_write
from aim_next.server import BusyAnswers, ReadAdmission, RequestError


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
