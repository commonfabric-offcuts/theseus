from __future__ import annotations

from contextlib import redirect_stdout
import io
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools" / "landing"))
import turn_boundary


def opened(actor, turn, mode="start"):
    return {"event": "host_dispatch", "outcome": "handed", "mode": mode,
            "actor_id": actor, "thread": actor + "-thread", "turn": turn}


def ended(actor, turn):
    return {"event": "host_turn_end", "thread": actor + "-thread", "turn": turn}


class BoundaryCase(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.instance = Path(folder.name)
        self.log = self.instance / "run-runner-09" / "stdout.log"
        self.log.parent.mkdir()
        self.log.touch()
        self.elapsed = 0.0
        self.waits = []
        self.on_wait = lambda: None
        self.queue = SimpleNamespace(control=self.control, close=mock.Mock())
        self.caller = "landing"
        self.output = io.StringIO()

    def write(self, *events):
        with self.log.open("a") as log:
            for event in events:
                log.write(json.dumps(event) + "\n")

    def control(self, changes, size, timeout=None):
        if changes is not None:
            self.assertEqual(size, 0)
            return
        self.assertEqual(size, 1)
        self.waits.append(timeout)
        self.elapsed += timeout
        self.on_wait()

    def boundary(self):
        watcher = SimpleNamespace(kqueue=lambda: self.queue, kevent=mock.Mock(),
                                  KQ_FILTER_VNODE=1, KQ_EV_ADD=2, KQ_EV_CLEAR=4, KQ_NOTE_WRITE=8)
        with mock.patch.object(turn_boundary, "select", watcher), \
                mock.patch.object(turn_boundary.time, "monotonic", lambda: self.elapsed), redirect_stdout(self.output):
            turn_boundary.wait_boundary(self.instance, self.caller)
        self.queue.close.assert_called_once()
        return self.output.getvalue()

    def test_only_the_landing_seat_is_open(self):
        self.write(opened(self.caller, "caller-turn"))
        output = self.boundary()
        self.assertIn("BOUNDARY 0", output)
        self.assertEqual(self.waits, [])

    def test_other_seat_closes_during_the_wait(self):
        self.write(opened(self.caller, "caller-turn"), opened("other", "other-turn"),
                   opened("other", "other-turn", mode="steer"), ended("other", "earlier-turn"))
        self.on_wait = lambda: self.write(ended("other", "other-turn"))
        output = self.boundary()
        self.assertIn("BOUNDARY 1", output)
        self.assertIn("BOUNDARY 0", output)
        self.assertEqual(self.waits, [10])

    def test_other_seat_times_out_at_the_existing_cap(self):
        self.write(opened(self.caller, "caller-turn"), opened("other", "other-turn"))
        output = self.boundary()
        self.assertIn("NO BOUNDARY within 120.0 s: 1 turns open", output)
        self.assertEqual(self.waits, [10] * 12)
        self.assertEqual(self.elapsed, 120.0)

    def test_a_new_turn_supersedes_a_missing_end_on_its_thread(self):
        self.write(opened(self.caller, "caller-turn"), opened("other", "other-early"), opened("other", "other-later"))
        self.on_wait = lambda: self.write(ended("other", "other-later"))
        output = self.boundary()
        self.assertIn("BOUNDARY 1", output)
        self.assertIn("BOUNDARY 0", output)
        self.assertEqual(self.waits, [10])

    def test_old_dispatch_without_a_seat_is_still_counted(self):
        self.write({"event": "host_dispatch", "outcome": "handed", "mode": "start"})
        self.on_wait = lambda: self.write(ended("older", "older-turn"))
        output = self.boundary()
        self.assertIn("BOUNDARY 1", output)
        self.assertIn("BOUNDARY 0", output)
        self.assertEqual(self.waits, [10])
