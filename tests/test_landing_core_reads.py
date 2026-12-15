from __future__ import annotations

import json
import subprocess
import unittest
from unittest.mock import Mock, call, patch

from tools.landing import core_reads


def response(code, error):
    return subprocess.CompletedProcess([], code, json.dumps({"error": error}), "")


BUSY = {"code": "DATABASE_BUSY", "retryable": True}


class LandingCoreReads(unittest.TestCase):
    @patch.object(core_reads.time, "sleep")
    def test_a_busy_read_discards_partial_output_and_retries_the_whole_read(self, sleep):
        busy = response(75, BUSY)
        busy.stdout = '{"topic": {}}\n' + busy.stdout + '\n'
        success = subprocess.CompletedProcess([], 0, '{"topic": {}}\n{"items": []}\n', "")
        read = Mock(side_effect=[busy, busy, success])
        self.assertIs(core_reads.retry_busy_read(read), success)
        self.assertEqual(read.call_count, 3)
        self.assertEqual(sleep.call_args_list, [call(3), call(4)])

    @patch.object(core_reads.time, "sleep")
    def test_exhaustion_returns_the_last_refusal(self, sleep):
        refusals = [response(75, dict(BUSY, message=str(attempt))) for attempt in range(4)]
        read = Mock(side_effect=refusals)
        self.assertIs(core_reads.retry_busy_read(read), refusals[-1])
        self.assertEqual(read.call_count, 4)
        self.assertEqual(sleep.call_args_list, [call(3), call(4), call(5)])

    @patch.object(core_reads.time, "sleep")
    def test_other_results_return_after_one_attempt(self, sleep):
        for result in (
            response(0, None),
            response(2, BUSY),
            response(75, dict(BUSY, retryable=False)),
            response(75, dict(BUSY, retryable=1)),
            response(75, {"code": "DATABASE_BUSY"}),
            response(75, dict(BUSY, code="BINDING_MISMATCH")),
            response(75, "DATABASE_BUSY"),
            subprocess.CompletedProcess([], 75, "", json.dumps(BUSY)),
            subprocess.CompletedProcess([], 75, '{"error":', ""),
        ):
            with self.subTest(result=result):
                read = Mock(return_value=result)
                self.assertIs(core_reads.retry_busy_read(read), result)
                read.assert_called_once_with()
        sleep.assert_not_called()
