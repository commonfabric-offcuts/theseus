from __future__ import annotations

import json
import os
from pathlib import Path
import plistlib
import signal
import socket
import stat
import subprocess
import sys
import tempfile
import time
import unittest

from aim_next.profile import write_profile
from aim_next.owner_signal_transport import sender_settings
from aim_next.store import initialize
from tools import deploy, setup_instance


class InstanceLoginCase(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="theseus login test ")
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.instance = self.root / "dev"
        self.instance.mkdir(mode=0o700)
        self.owner = self.instance / "owner.json"
        self.runner = self.instance / "runner.json"
        self.profile_pair(self.instance, "login-fixture")
        routes = self.instance / "routes.json"
        self.private_json(routes, {"v": 1, "routes": {}})
        self.deploy_config = self.instance / "deploy.json"
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        self.config = {
            "live": str(Path(__file__).resolve().parents[1]), "instance": str(self.instance),
            "python": str(Path(sys.executable).resolve()), "server_profile": self.owner.name,
            "runner_profile": self.runner.name, "runner_id": "login-fixture", "port": port, "routes": routes.name,
        }
        self.private_json(self.deploy_config, self.config)
        self.agents, self.wrappers = self.root / "LaunchAgents", self.root / "seat bin"
        self.signal_private = self.root / "private signal.json"
        self.signal_receipt = self.root / "fake-signal-receipt.json"
        self.signal_cli = self.root / "fake signal"
        self.signal_cli.write_text(
            "#!/usr/bin/python3\nimport json, sys\nfrom pathlib import Path\n"
            f"Path({str(self.signal_receipt)!r}).write_text(json.dumps([sys.argv[1:], sys.stdin.read()]))\n"
        )
        self.signal_cli.chmod(0o700)
        self.signal_values = {"signal_cli": str(self.signal_cli), "account": "+12025550101", "recipient": "+12025550102"}
        self.private_json(self.signal_private, self.signal_values)

    @staticmethod
    def private_json(path, value):
        path.write_text(json.dumps(value))
        path.chmod(0o600)

    def profile_pair(self, root, instance_id):
        db = root / "data.sqlite3"
        binding = initialize(db, instance_id, [{"id": "owner", "kind": "human"}, {"id": "coder", "kind": "agent"}],
                             authority_path=root / "authority.json")["binding"]
        write_profile(root / "owner.json", db, instance_id, "owner", binding=binding)
        write_profile(root / "runner.json", db, instance_id, "coder", binding=binding)

    def install(self, seats=()):
        return setup_instance.install(self.deploy_config, self.agents, self.signal_private,
                                      "https://board.example.ts.net", seats, self.wrappers)

    def test_installs_two_one_shot_jobs_and_the_selected_seat_wrapper_idempotently(self):
        files = self.install((self.runner,))
        receipts = {path: Path(path).stat().st_ino for path in files}
        self.assertEqual({path: Path(path).stat().st_ino for path in self.install((self.runner,))}, receipts)
        jobs = [plistlib.loads(path.read_bytes()) for path in self.agents.glob("*.plist")]
        self.assertEqual(len(jobs), 2)
        self.assertEqual({job["Label"].rsplit(".", 1)[-1] for job in jobs}, {"server", "runner"})
        self.assertTrue(all(job["RunAtLoad"] and not job["KeepAlive"] for job in jobs))
        self.assertTrue(all(str(self.deploy_config) in job["ProgramArguments"] for job in jobs))
        self.assertEqual(len({job["ProgramArguments"][-1] for job in jobs}), 1)
        wrapper = self.wrappers / "aim-next-coder"
        result = subprocess.run([str(wrapper), "binding"], capture_output=True, text=True, check=True)
        binding = json.loads(result.stdout)["binding"]
        self.assertEqual((binding["instance_id"], binding["actor_id"]), ("login-fixture", "coder"))
        overridden = subprocess.run([str(wrapper), "--profile", str(self.owner), "binding"], capture_output=True)
        self.assertEqual(overridden.returncode, 2)

    def test_installed_signal_sender_uses_private_settings_and_preserves_other_recipients(self):
        old = self.instance / "owner-signal.json"
        other = {"script": "/operator/custom-sender", "ask_text": False}
        self.private_json(old, {"instance_id": "login-fixture", "origin": "https://board.example.ts.net",
                                "script": "/operator/old-sender", "recipients": {"someone": other}})
        files = self.install()
        config = json.loads(old.read_text())
        self.assertEqual(config["recipients"], {"someone": other})
        self.assertFalse(self.wrappers.exists())
        copy = Path(config["script"]).with_name("signal-private.json")
        self.assertEqual(stat.S_IMODE(copy.stat().st_mode), 0o600)
        self.assertEqual(json.loads(copy.read_text()), self.signal_values)
        for path in map(Path, files):
            if path != copy:
                self.assertNotIn(self.signal_values["recipient"].encode(), path.read_bytes())
        result = subprocess.run([config["script"], "An isolated notice"], capture_output=True, text=True, check=True)
        self.assertIn("sent: owner notice applied", result.stdout)
        args, body = json.loads(self.signal_receipt.read_text())
        self.assertEqual(body, "An isolated notice")
        self.assertEqual(args, ["--scrub-log", "--account", self.signal_values["account"],
                                "send", "--message-from-stdin", self.signal_values["recipient"]])

    def test_refuses_cross_instance_seats_and_nonprivate_signal_without_installing(self):
        other = self.root / "other-instance"
        other.mkdir(mode=0o700)
        self.profile_pair(other, "other-login-fixture")
        with self.assertRaisesRegex(deploy.Refused, "seat profile binds another instance"):
            self.install((other / "runner.json",))
        self.assertFalse(self.agents.exists())
        self.signal_private.chmod(0o644)
        with self.assertRaisesRegex(ValueError, "private regular file"):
            self.install()
        self.assertFalse((self.instance / "owner-signal.json").exists())

    def test_signal_settings_change_rotates_the_sender_identity(self):
        self.install()
        db = self.instance / "data.sqlite3"
        before = sender_settings(db, "login-fixture")
        changed = dict(self.signal_values, recipient="+12025550103")
        self.private_json(self.signal_private, changed)
        self.install()
        after = sender_settings(db, "login-fixture")
        self.assertNotEqual(before.revision, after.revision)
        self.assertNotEqual(before.script, after.script)
        subprocess.run([str(before.script), "Old authorized notice"], capture_output=True, check=True)
        old_args, old_body = json.loads(self.signal_receipt.read_text())
        self.assertEqual((old_args[-1], old_body), (self.signal_values["recipient"], "Old authorized notice"))
        subprocess.run([str(after.script), "New notice"], capture_output=True, check=True)
        new_args, new_body = json.loads(self.signal_receipt.read_text())
        self.assertEqual((new_args[-1], new_body), (changed["recipient"], "New notice"))

    def test_another_instance_cannot_replace_an_existing_seat_wrapper(self):
        self.install((self.runner,))
        wrapper = self.wrappers / "aim-next-coder"
        original = wrapper.read_bytes()
        other = self.root / "other-instance"
        other.mkdir(mode=0o700)
        self.profile_pair(other, "other-login-fixture")
        config_path = other / "deploy.json"
        self.private_json(config_path, dict(self.config, instance=str(other)))
        with self.assertRaisesRegex(deploy.Refused, "seat wrapper belongs to another binding"):
            setup_instance.install(config_path, self.root / "OtherLaunchAgents", self.signal_private,
                                   "https://board.example.ts.net", (other / "runner.json",), self.wrappers)
        self.assertEqual(wrapper.read_bytes(), original)
        self.assertFalse((other / "owner-signal.json").exists())

    @unittest.skipUnless(sys.platform == "darwin" and os.environ.get("THESEUS_TEST_LAUNCHD") == "1",
                         "use the explicit isolated macOS launchd trial")
    def test_real_login_jobs_start_once_and_leave_a_deploy_stop_alone(self):
        self.install()
        domain = "gui/%d" % os.getuid()
        jobs = []
        for path in self.agents.glob("*.plist"):
            job = plistlib.loads(path.read_bytes())
            job["EnvironmentVariables"]["THESEUS_LOCK_DIR"] = str(self.root / "isolated lane locks")
            path.write_bytes(plistlib.dumps(job))
            jobs.append((path, job["Label"]))

        def launchctl(*args, check=True):
            return subprocess.run(["/bin/launchctl", *args], capture_output=True, check=check, timeout=10)

        def owned_pids():
            for kind in ("runner", "server"):
                for record in self.instance.glob(f"run-{kind}-*/pid.json"):
                    saved = json.loads(record.read_text())
                    if saved["identity"] and deploy.identity(saved["pid"]) == saved["identity"]:
                        yield saved["pid"]

        def stop_services():
            pids = list(owned_pids())
            for pid in pids:
                os.kill(pid, signal.SIGTERM)
            self.wait_until(lambda: all(deploy.identity(pid) is None for pid in pids), "owned services stopped")

        def unload():
            for _, label in jobs:
                launchctl("bootout", domain + "/" + label, check=False)

        self.addCleanup(stop_services)
        self.addCleanup(unload)
        health = self.instance / "login/health.json"
        for expected_runs in (1, 2):
            for path, _ in jobs:
                launchctl("bootstrap", domain, str(path))
            self.wait_until(health.is_file, "the bound Health read completed")
            self.assertEqual(json.loads(health.read_text())["instance_id"], "login-fixture")
            initial = set(owned_pids())
            self.assertEqual(len(initial), 2)
            binding = plistlib.loads(jobs[0][0].read_bytes())["ProgramArguments"][-1]
            observed = setup_instance.boot(self.deploy_config, "runner", binding)
            self.assertEqual({observed["server_pid"], observed["runner_pid"]}, initial)
            stop_services()
            time.sleep(1)
            self.assertEqual(list(owned_pids()), [])
            self.assertEqual(len(list(self.instance.glob("run-server-*"))), expected_runs)
            self.assertEqual(len(list(self.instance.glob("run-runner-*"))), expected_runs)
            unload()
            health.unlink()
        self.assertFalse(self.signal_receipt.exists(), "startup did not send a notice")

    def wait_until(self, predicate, what):
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            if predicate():
                return
            time.sleep(0.1)
        logs = [(path.name, path.read_text()[-400:]) for path in (self.instance / "login").glob("*.log")]
        self.fail(f"{what}. Last login logs: {logs}")
