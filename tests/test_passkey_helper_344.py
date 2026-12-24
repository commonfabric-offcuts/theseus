from __future__ import annotations

import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import test_store as fixtures

from aim_next import passkey_helper as helper
from tools import deploy


class PasskeyHelperCase(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix="passkey-helper-fixture-")
        self.addCleanup(directory.cleanup)
        self.directory = Path(directory.name).resolve()
        self.script = self.directory / "helper.py"
        self.python = Path(sys.executable).absolute()
        self.lock = (helper.ROOT / helper.LOCK_RELATIVE).read_text(encoding="utf-8")
        self.version = helper.pinned_version(self.lock)

    def fixture(self, *, version=None, source=None):
        if source is None:
            answer = {"ok": True, "version": version or self.version, "python": [3, 13]}
            source = ("import json,sys\nassert sys.flags.isolated and sys.dont_write_bytecode\n"
                      "assert json.load(sys.stdin) == {'operation':'check'}\nprint(%r)\n" % json.dumps(answer))
        self.script.write_text(source)

    def status(self):
        return helper.probe(self.python, self.script, self.lock)["status"]

    def test_lock_and_version_are_checked_before_use(self):
        self.fixture()
        self.assertEqual(self.status(), "ready")
        self.fixture(version="0.0.1")
        self.assertEqual(self.status(), "wrong-version")
        for bad_lock in ("", "webauthn==3.0.1", self.lock + self.lock):
            self.assertEqual(helper.probe(self.python, self.script, bad_lock)["status"], "invalid-pin")

    def test_missing_failed_and_malformed_verifiers_are_unavailable(self):
        self.assertEqual(self.status(), "missing")
        self.fixture(source="from sys import exit\nexit(2)\n")
        self.assertEqual(self.status(), "unavailable")
        for response in ("not JSON", "[]", '{"ok":true,"python":[3,9]}'):
            self.fixture(source="print(%r)\n" % response)
            self.assertEqual(self.status(), "invalid-reply")

    def test_hanging_verifier_is_stopped_on_the_call_deadline(self):
        self.fixture(source="from time import sleep\nsleep(5)\n")
        with self.assertRaises(helper.PasskeyHelperError) as refusal:
            helper.call(self.python, self.script, self.version, {"operation": "check"}, timeout=0.1)
        self.assertEqual(refusal.exception.status, "timeout")

    def test_request_and_response_bounds_and_isolation(self):
        self.fixture()
        with patch.object(helper, "_exchange") as process:
            with self.assertRaises(helper.PasskeyHelperError):
                helper.call(self.python, self.script, self.version, {"words": "x" * helper.MAX_BYTES})
            process.assert_not_called()
        self.assertEqual(self.status(), "ready")
        self.fixture(source="import sys,time\nsys.stdout.write(' ' * 65537)\nsys.stdout.flush()\ntime.sleep(5)\n")
        self.assertEqual(self.status(), "unavailable")

    def test_deploy_checks_the_candidate_before_admitting_it(self):
        config = SimpleNamespace(live=self.directory, server_profile=self.directory / "server.json")
        paths = [str(helper.HELPER_RELATIVE), str(helper.LOCK_RELATIVE)]
        tree = "".join(f"100644 blob fixture\t{path}\n" for path in paths)
        replies = [SimpleNamespace(returncode=1),
                   SimpleNamespace(returncode=0, stdout=tree), SimpleNamespace(returncode=0, stdout=self.lock)]
        with patch.object(deploy, "run", side_effect=replies) as git, \
                patch.object(deploy, "read_binding", return_value=SimpleNamespace(db_path=self.directory / "db")), \
                patch.object(helper, "helper_python", return_value=self.python), \
                patch.object(helper, "probe_environment", return_value={"status": "wrong-version"}) as probe, \
                patch.object(deploy, "record") as evidence:
            with self.assertRaisesRegex(deploy.Refused, "wrong-version"):
                deploy.check_passkey_helper(config, "fixture-candidate", self.directory)
        self.assertEqual(git.call_args_list[0].args[0][-5:], ["HEAD", "fixture-candidate", "--", *paths])
        self.assertEqual(git.call_args_list[1].args[0][-5:], ["ls-tree", "fixture-candidate", "--", *paths])
        self.assertEqual(git.call_args_list[2].args[0][-2:], ["show", "fixture-candidate:" + paths[1]])
        probe.assert_called_once_with(self.python, self.lock)
        self.assertEqual(evidence.call_args.args[2], {"status": "wrong-version"})

    def test_deploy_refuses_a_symlink_in_place_of_the_candidate_helper(self):
        config = SimpleNamespace(live=self.directory)
        tree = f"120000 blob fixture\t{helper.HELPER_RELATIVE}\n100644 blob fixture\t{helper.LOCK_RELATIVE}\n"
        replies = [SimpleNamespace(returncode=1),
                   SimpleNamespace(returncode=0, stdout=tree)]
        with patch.object(deploy, "run", side_effect=replies) as git:
            with self.assertRaisesRegex(deploy.Refused, "helper or pin is missing"):
                deploy.check_passkey_helper(config, "fixture-candidate", self.directory)
        self.assertEqual(git.call_count, 2)

    def test_deploy_requires_regular_files_when_reserved_path_is_a_directory(self):
        config = SimpleNamespace(live=self.directory)
        tree = f"040000 tree fixture\t{helper.HELPER_RELATIVE}\n"
        replies = [SimpleNamespace(returncode=1), SimpleNamespace(returncode=0, stdout=tree)]
        with patch.object(deploy, "run", side_effect=replies) as git:
            with self.assertRaisesRegex(deploy.Refused, "helper or pin is missing"):
                deploy.check_passkey_helper(config, "fixture-candidate", self.directory)
        self.assertIn("--quiet", git.call_args_list[0].args[0])
        self.assertEqual(git.call_count, 2)

    def test_deploy_skips_passkey_probe_for_historical_candidate_without_helper(self):
        config = SimpleNamespace(live=self.directory)
        with patch.object(deploy, "run", return_value=SimpleNamespace(returncode=0, stdout="")) as git, \
                patch.object(helper, "probe_environment") as probe:
            deploy.check_passkey_helper(config, "fixture-candidate", self.directory)
        probe.assert_not_called()
        git.assert_called_once()

    def test_health_releases_its_database_snapshot_before_probing(self):
        path = self.directory / "health.sqlite3"
        binding = fixtures.initialize(path, "fixture", [{"id": "owner"}], authority_path=self.directory / "binding.json")["binding"]
        store = fixtures.Store(path, "fixture", expected_binding=binding)

        def probe(db_path):
            with sqlite3.connect(db_path, timeout=0) as writer:
                writer.execute("PRAGMA locking_mode=EXCLUSIVE")
                writer.execute("BEGIN EXCLUSIVE")
            return {"status": "missing"}

        with patch.object(helper, "health", side_effect=probe) as host:
            self.assertEqual(store.view("owner", "health", {})["passkey_helper"], {"status": "missing"})
        host.assert_called_once_with(path)

    @unittest.skipUnless(os.environ.get("AIM_TEST_PASSKEY_PYTHON"), "requires the installed Mac verifier environment")
    def test_probe_uses_the_actual_hashed_environment(self):
        python = Path(os.environ["AIM_TEST_PASSKEY_PYTHON"])
        self.assertEqual(helper.probe(python, helper.ROOT / helper.HELPER_RELATIVE, self.lock),
                         {"status": "ready", "version": self.version})
        self.assertEqual(helper.probe_environment(python, self.lock), {"status": "ready", "version": self.version})
