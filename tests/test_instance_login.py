from __future__ import annotations

import json
import os
from pathlib import Path
import plistlib
import pwd
import signal
import socket
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

from aim_next import sqlite_runtime
from aim_next.profile import write_profile
from aim_next.owner_signal_transport import sender_settings
from aim_next.store import initialize
from tools import deploy, setup_instance


def isolated_login_trial_enabled():
    env = os.environ
    # The hosted macOS 26 ARM64 image has a GUI launchd domain. The fixture
    # below uses private paths, fresh labels and a loopback listener there,
    # so the normal Python shard can keep an executed result.
    hosted = (env.get("GITHUB_ACTIONS"), env.get("ImageOS"), env.get("RUNNER_ARCH")) == ("true", "macos26", "ARM64")
    return sys.platform == "darwin" and (env.get("THESEUS_TEST_LAUNCHD") == "1" or hosted)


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

    def test_standalone_update_checks_the_commit_and_runner_before_bound_migration(self):
        source = {"root": str(self.instance / "runner-sources" / ("a" * 40))}
        revision = "b" * 40
        for policy in ({"kind": "keep", "source": source}, {"kind": "restart", "source": None}):
            steps = []
            def check(config, head, plan):
                self.assertEqual(config.live, Path(self.config["live"]))
                self.assertEqual(head, revision)
                self.assertEqual(plan.get("prepared_source") or plan["source"], source)
                steps.append("verified")

            def launch(python, argv):
                self.assertEqual(python, self.config["python"])
                self.assertEqual(argv, [python, "-IB", str(Path(self.config["live"]) / "bin/aim-next-admin"),
                                        "migrate", "--db", str(self.instance / "data.sqlite3"),
                                        "--instance", "login-fixture", "--binding", str(self.owner)])
                steps.append("migration")

            with mock.patch.object(sqlite_runtime, "BINARY", self.root / "binding"), \
                    mock.patch.object(setup_instance, "load_profile", side_effect=AssertionError("early open")), \
                    mock.patch.object(setup_instance.runner_runtime, "git", side_effect=[b"", revision.encode()]), \
                    mock.patch.object(setup_instance.runner_runtime, "policy", return_value=policy), \
                    mock.patch.object(setup_instance.runner_runtime, "prepare", return_value=source) as prepare, \
                    mock.patch.object(deploy, "check_sqlite_runtime", side_effect=check), \
                    mock.patch.object(os, "execv", side_effect=launch):
                setup_instance.main(["--config", str(self.deploy_config), "update"])
            self.assertEqual(steps, ["verified", "migration"])
            self.assertEqual(prepare.call_count, int(policy["source"] is None))

    def test_standalone_update_preserves_an_incompatible_runner(self):
        policy = {"kind": "restart", "source": {"root": "older-runner"}}
        with mock.patch.object(sqlite_runtime, "BINARY", self.root / "binding"), \
                mock.patch.object(setup_instance.runner_runtime, "git", side_effect=[b"", b"a" * 40]), \
                mock.patch.object(setup_instance.runner_runtime, "policy", return_value=policy), \
                mock.patch.object(setup_instance.runner_runtime, "prepare") as prepare, \
                mock.patch.object(os, "execv") as launch, self.assertRaisesRegex(deploy.Refused, "retained runner"):
            setup_instance.update(self.deploy_config)
        prepare.assert_not_called()
        launch.assert_not_called()

    def test_standalone_update_does_not_migrate_on_missing_or_mixed_runtime(self):
        with mock.patch.object(os, "execv") as launch:
            with mock.patch.object(sqlite_runtime, "BINARY", None), self.assertRaisesRegex(deploy.Refused, "managed SQLite"):
                setup_instance.update(self.deploy_config)
            with mock.patch.object(sqlite_runtime, "BINARY", self.root / "binding"), \
                    mock.patch.object(setup_instance.runner_runtime, "git", side_effect=[b"", b"a" * 40]), \
                    mock.patch.object(deploy, "check_sqlite_runtime", side_effect=deploy.Refused("mixed")), \
                    self.assertRaisesRegex(deploy.Refused, "mixed"):
                setup_instance.update(self.deploy_config)
            launch.assert_not_called()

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

    def test_stages_system_boot_jobs_with_the_instance_owner_and_bound_login_entry(self):
        output = self.root / "reviewed system jobs"
        with mock.patch.object(setup_instance.subprocess, "run", side_effect=AssertionError("stage only")):
            files = setup_instance.stage_boot(self.deploy_config, output)
            first = {path: Path(path).stat().st_ino for path in files}
            second = {path: Path(path).stat().st_ino
                      for path in setup_instance.stage_boot(self.deploy_config, output)}
        self.assertEqual(first, second)
        self.assertEqual(len(files), 2)
        self.assertFalse(self.agents.exists())
        self.assertFalse((self.instance / "owner-signal.json").exists())
        config = deploy.load_config(self.deploy_config)
        profiles = setup_instance._bound_profiles(config)
        login = {Path(path).name: plistlib.loads(data) for path, data, _ in
                 setup_instance._launch_files(config, self.deploy_config, self.agents, *profiles)}
        for path in map(Path, files):
            job = plistlib.loads(path.read_bytes())
            self.assertEqual(job.pop("UserName"), pwd.getpwuid(os.getuid()).pw_name)
            self.assertEqual(job, login[path.name])
            self.assertTrue(job["RunAtLoad"])
            self.assertFalse(job["KeepAlive"])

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

    def test_login_uses_the_current_port_only_after_the_recorded_listener_is_gone(self):
        old = deploy.load_config(self.deploy_config)._replace(port=8765)
        current = old._replace(port=8766)
        directory = self.instance / "run-server-01"
        directory.mkdir()
        self.private_json(directory / "launch.json", {"argv": deploy.server_argv(old)})
        dot_path = f"{old.server_profile.parent}/./{old.server_profile.name}"
        self.assertTrue(self.owner.samefile(dot_path))
        alias = self.instance / "manual owner.json"
        os.link(self.owner, alias)
        commands = [
            " ".join(deploy.server_argv(old)),
            f"/usr/bin/python3 bin/aim-next-server --profile {old.server_profile} --port {old.port}",
            f"bin/aim-next-server --port {old.port} --profile={old.server_profile}",
            f"bin/aim-next-server --profile={dot_path} --port {old.port}",
            f"bin/aim-next-server --port {old.port} --profile {alias}",
        ]
        for command in commands:
            with self.subTest(command=command), mock.patch.object(
                    setup_instance, "_server_processes", return_value=[(111, 1, command)]), mock.patch.object(
                    setup_instance, "_start") as start:
                with self.assertRaisesRegex(deploy.Refused, "different local listener"):
                    setup_instance._server(current, "revision", None)
                start.assert_not_called()
        unrelated = (111, 1, " ".join(deploy.server_argv(old._replace(server_profile=self.runner))))
        for rows in ([], [unrelated]):
            with self.subTest(rows=rows), mock.patch.object(
                    setup_instance, "_server_processes", return_value=rows), mock.patch.object(
                    setup_instance, "_start", return_value=222) as start:
                self.assertEqual(setup_instance._server(current, "revision", None), 222)
            self.assertEqual(start.call_args.args[:4], (current, "revision", "server", deploy.server_argv(current)))

    def test_server_processes_are_scoped_to_the_profile_owner(self):
        uid = os.getuid()
        listing = f"{uid + 1} 111 1 foreign server\n{uid} 222 1 own server\n"
        result = subprocess.CompletedProcess([], 0, stdout=listing)
        with mock.patch.object(deploy, "run", return_value=result) as ps:
            self.assertEqual(setup_instance._server_processes(), [(222, 1, "own server")])
        ps.assert_called_once_with(["/bin/ps", "-axo", "ruid=,pid=,ppid=,command="], timeout=5)

    @unittest.skipUnless(isolated_login_trial_enabled(),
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
        first_launch = self.instance / "run-server-01/launch.json"
        old_port = self.config["port"]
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
            if expected_runs == 1:
                first_record = first_launch.read_bytes()
                with socket.socket() as sock:
                    sock.bind(("127.0.0.1", 0))
                    self.config["port"] = sock.getsockname()[1]
                self.private_json(self.deploy_config, self.config)
                for kind in ("server", "runner"):
                    with self.subTest(kind=kind), self.assertRaisesRegex(deploy.Refused, "different local listener"):
                        setup_instance.boot(self.deploy_config, kind, binding)
                self.assertEqual(set(owned_pids()), initial)
                self.assertEqual(len(list(self.instance.glob("run-server-*"))), 1)
            else:
                launch = self.instance / "run-server-02/launch.json"
                self.assertEqual(json.loads(launch.read_text())["argv"], deploy.server_argv(
                    deploy.load_config(self.deploy_config)))
                self.assertEqual(first_launch.read_bytes(), first_record)
            stop_services()
            time.sleep(1)
            self.assertEqual(list(owned_pids()), [])
            self.assertEqual(len(list(self.instance.glob("run-server-*"))), expected_runs)
            self.assertEqual(len(list(self.instance.glob("run-runner-*"))), expected_runs)
            if expected_runs == 1:
                self.assert_manual_alias_blocks_login(old_port, binding)
            unload()
            health.unlink()
        self.assertFalse(self.signal_receipt.exists(), "startup did not send a notice")

    def assert_manual_alias_blocks_login(self, old_port, binding):
        checkout = Path(self.config["live"])
        relative = f"{os.path.relpath(self.owner.parent, checkout)}/./{self.owner.name}"
        self.assertTrue(self.owner.samefile(checkout / relative))
        log = self.root / "manual-server.log"
        with log.open("wb") as stdout:
            process = subprocess.Popen(
                [self.config["python"], "-I", "bin/aim-next-server", "--port", str(old_port),
                 f"--profile={relative}"],
                cwd=checkout, stdout=stdout, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL)
        try:
            self.wait_until(lambda: '"status": "ready"' in log.read_text() or process.poll() is not None,
                            "the manually started server became ready")
            self.assertIsNone(process.poll(), log.read_text())
            for kind in ("server", "runner"):
                with self.subTest(manual_kind=kind), self.assertRaisesRegex(deploy.Refused, "different local listener"):
                    setup_instance.boot(self.deploy_config, kind, binding)
            self.assertIsNone(process.poll())
            self.assertFalse((self.instance / "run-server-02").exists())
        finally:
            if process.poll() is None:
                process.terminate()
            process.wait(timeout=10)

    def wait_until(self, predicate, what):
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            if predicate():
                return
            time.sleep(0.1)
        logs = [(path.name, path.read_text()[-400:]) for path in (self.instance / "login").glob("*.log")]
        self.fail(f"{what}. Last login logs: {logs}")
