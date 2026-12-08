from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from aim_next.judgment import guarded


ROOT = Path(__file__).resolve().parents[1]
SHIP = ROOT / "tools" / "ship" / "ship.py"


class ShipTool(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.instance = self.root / "instance"
        self.trace = self.root / "flight.log"
        self.env = {
            key: value for key, value in os.environ.items()
            if not key.startswith("THESEUS_")
        }
        self.env["THESEUS_INSTANCE"] = str(self.instance)

    def install_flight_fixture(self):
        legacy = self.root / "legacy tools"
        legacy.mkdir()
        flight = legacy / "flight.py"
        flight.write_text(r"""import json, os, sys
from pathlib import Path

os.fstat(int(os.environ["THESEUS_LANDING_FD"]))
with Path(os.environ["FLIGHT_TRACE"]).open("a") as trace:
    trace.write(json.dumps(sys.argv[1:]) + "\n")
if sys.argv[1] == "check":
    sys.exit(int(os.environ.get("FLIGHT_CHECK_EXIT", "0")))
""")
        (legacy / "train_coordination.py").write_text("""import os, sys
from pathlib import Path

TRAIN = Path(__file__).with_name("train.lock")
LANDING_ENV = "THESEUS_LANDING_FD"

def lock(suffix):
    return os.open(str(TRAIN) + suffix, os.O_RDWR | os.O_CREAT, 0o600)

def python_command():
    return [sys.executable, "-I", "-B"]
""")
        (legacy / "sibling_guard.py").write_text("""class Refused(ValueError):
    pass

def command_context(command):
    raise Refused("fixture sibling refusal")
""")
        self.env["THESEUS_FLIGHT"] = str(flight)
        self.env["FLIGHT_TRACE"] = str(self.trace)
        return legacy

    def ship(self, *args):
        return subprocess.run(
            [sys.executable, "-I", "-B", str(SHIP), "fixture", "--", *args],
            cwd=self.root, env=self.env, capture_output=True, text=True, timeout=8,
        )

    def flight_actions(self):
        return [json.loads(line)[:3] for line in self.trace.read_text().splitlines()]

    def test_hosted_turn_reader_imports_without_flight(self):
        latest = self.instance / "run-runner-10"
        latest.mkdir(parents=True)
        (self.instance / "run-runner-9").mkdir()
        (latest / "stdout.log").write_text(
            '{"event":"host_dispatch","mode":"start","outcome":"handed","thread":"first"}\n'
            '{"event":"host_turn_end","thread":"first"}\n'
            '{"event":"host_dispatch","mode":"start","outcome":"handed","thread":"current"}\n'
        )
        call = """import importlib.util, sys
spec = importlib.util.spec_from_file_location("ship_warp", sys.argv[1])
ship = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ship)
print(ship.open_turns())
print(len(ship.STOPS))
"""
        result = subprocess.run(
            [sys.executable, "-I", "-B", "-c", call, str(SHIP)],
            cwd=self.root, env=self.env, capture_output=True, text=True, timeout=8,
        )
        self.assertEqual((result.returncode, result.stdout), (0, "(1, 'current')\n3\n"), result.stderr)

    def test_missing_flight_refuses_before_command(self):
        result = self.ship("/bin/echo", "fixture ran")
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertIn("Set THESEUS_FLIGHT", result.stderr)
        self.assertEqual(result.stdout, "")

    def test_a_companion_loaded_from_another_install_refuses(self):
        self.install_flight_fixture()
        other = self.root / "other"
        other.mkdir()
        (other / "train_coordination.py").touch()
        call = '''import runpy, sys
sys.path.insert(0, sys.argv[2])
import train_coordination
sys.argv = [sys.argv[1], "fixture", "--", "/bin/echo", "fixture ran"]
runpy.run_path(sys.argv[0], run_name="__main__")
'''
        result = subprocess.run(
            [sys.executable, "-I", "-B", "-c", call, str(SHIP), str(other)],
            cwd=self.root, env=self.env, capture_output=True, text=True, timeout=8,
        )
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertIn("needs train_coordination.py beside it", result.stderr)
        self.assertEqual(result.stdout, "")
        self.assertFalse(self.trace.exists())

    def test_standalone_preserves_attempts_and_train_end(self):
        legacy = self.install_flight_fixture()
        dry = self.ship("/bin/echo", "dry output", "--dry-run")
        real = self.ship("/bin/echo", "real output")
        self.assertEqual((dry.returncode, real.returncode), (0, 0), dry.stderr + real.stderr)
        self.assertEqual(real.stdout, "real output\n")
        self.assertEqual(self.flight_actions(), [
            ["check", "--for", "train:fixture"],
            ["mark", "train:fixture", "deploy-start"],
            ["mark", "train:fixture", "deploy-end"],
            ["check", "--for", "train:fixture"],
            ["deploy-check", "fixture"],
            ["mark", "train:fixture", "deploy-start"],
            ["mark", "train:fixture", "deploy-end"],
            ["train-end", "fixture"],
        ])
        attempts = legacy / "deploys" / "attempts"
        self.assertEqual([p.read_text() for p in attempts.glob("*-dry.log")], ["dry output --dry-run\n"])
        self.assertEqual([p.read_text() for p in attempts.glob("*-real.log")], ["real output\n"])

    def test_train_read_failure_and_sibling_refusal_stop_before_command(self):
        legacy = self.install_flight_fixture()
        self.env["FLIGHT_CHECK_EXIT"] = "2"
        unreadable = self.ship("/bin/echo", "fixture ran")
        self.assertEqual(unreadable.returncode, 2, unreadable.stderr)
        self.assertIn("could not read Theseus", unreadable.stderr)
        del self.env["FLIGHT_CHECK_EXIT"]
        (legacy / "train.lock.sibling-fixture").touch()
        sibling = self.ship("/bin/echo", "fixture ran")
        self.assertEqual(sibling.returncode, 1, sibling.stderr)
        self.assertIn("fixture sibling refusal", sibling.stderr)
        self.assertEqual(unreadable.stdout + sibling.stdout, "")
        self.assertEqual(self.flight_actions(), [["check", "--for", "train:fixture"]] * 2)
        self.assertFalse((legacy / "deploys").exists())

    def test_release_tool_and_landing_selection_are_guarded(self):
        paths = ["tools/ship/ship.py", "tools/landing/config.py",
                 "tools/landing/shipping_instance.py", "tools/landing/check_inputs.py"]
        self.assertEqual(guarded(paths), paths)
