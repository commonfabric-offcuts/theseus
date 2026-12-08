from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

import test_roster_bootstrap_590 as bootstrap_tests

from tools import install_release_guard as installer


ROOT = Path(__file__).resolve().parents[1]


class InstallReleaseGuard(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temporary = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temporary.cleanup)
        cls.repo = Path(temporary.name).resolve() / "release"
        for name in ("aim_next", "bin", "tools"):
            shutil.copytree(ROOT / name, cls.repo / name, ignore=shutil.ignore_patterns("__pycache__"))
        for name in installer.DEPLOY_TOOL:
            if name.startswith("tests/"):
                target = cls.repo / name
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(ROOT / name, target)
        cls.git("init", "-q")
        cls.git("add", ".")
        cls.git("commit", "-qm", "Reviewed checkout")
        cls.commit = cls.git("rev-parse", "HEAD")
        cls.tree = cls.git("rev-parse", "HEAD^{tree}")

    @classmethod
    def git(cls, *args):
        return subprocess.check_output(
            ["git", "-C", str(cls.repo), "-c", "user.name=Test", "-c", "user.email=test@example.com",
             "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", *args],
            text=True).strip()

    def setUp(self):
        self.fresh = bootstrap_tests.RosterBootstrap()
        self.fresh.setUp()
        self.addCleanup(self.fresh.doCleanups)
        status, output, error = self.fresh.bootstrap()
        self.assertEqual(status, 0, error)
        self.bootstrap = json.loads(output)
        self.instance = self.fresh.destination
        self.output = self.fresh.root / "release-tools"
        self.arguments = [
            "--commit", self.commit, "--live", str(self.repo), "--instance", str(self.instance),
            "--port", "8765", "--repository", "workshop/theseus", "--release-branch", "release/workshop",
            "--output", str(self.output),
        ]

    def run_install(self, *extra):
        return subprocess.run(
            [sys.executable, "-I", "-B", str(self.repo / "tools/install_release_guard.py"), *self.arguments, *extra],
            capture_output=True, text=True)

    def installed(self, *extra):
        result = self.run_install(*extra)
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)

    def test_bootstrap_install_is_readable_by_landing_and_repeatable(self):
        first = self.installed()
        guard = self.output / first["guard"]
        settings = Path(first["deploy_settings"])
        installed = json.loads(guard.read_text())
        raw = json.loads(settings.read_text())
        self.assertEqual((first["status"], installed["head"], installed["tree"]),
                         ("installed", self.commit, self.tree))
        self.assertEqual(raw["pipeline_profile"], self.bootstrap["owner_profile"])
        self.assertEqual(raw["pipeline_outcome"], self.bootstrap["pipeline"])
        self.assertEqual(raw["runner_id"], self.bootstrap["runner_id"])
        self.assertEqual(self.instance / raw["routes"], Path(self.bootstrap["routes"]))
        self.assertEqual(settings.stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.output.stat().st_mode & 0o777, 0o700)
        reader = self.repo / "tools/landing/admission_preflight.py"
        # Run the actual landing reader in a fresh process so module imports
        # come from the installed guard, as they do on a release.
        result = subprocess.run([sys.executable, "-I", "-B", "-c", """
import importlib.util, json, sys
from pathlib import Path
spec = importlib.util.spec_from_file_location("landing_preflight", sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
deployment = module.installed_deployment(Path(sys.argv[2]))
config = deployment.load_config(sys.argv[3])
print(json.dumps([deployment.__file__, str(config.instance), str(config.routes)]))
""", str(reader), str(guard), str(settings)], text=True, capture_output=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), [installed["tool"], str(self.instance), self.bootstrap["routes"]])
        for relative in ("tools/deploy.py", "tools/gauntlet_admission.py", "aim_next/judgment.py"):
            expected = subprocess.check_output(["git", "-C", str(self.repo), "show", self.commit + ":" + relative])
            self.assertEqual(installed["verified_file_sha256"][relative], hashlib.sha256(expected).hexdigest())

        checkout = Path(installed["checkout"])
        self.assertEqual(checkout.stat().st_mode & 0o777, 0o500)
        if os.geteuid() != 0:
            subprocess.run([sys.executable, "-I", "-c",
                            "import sys; sys.path.insert(0, sys.argv[1]); from tools import deploy",
                            str(checkout)], check=True)
            self.assertEqual(list(checkout.rglob("__pycache__")), [])
        before = {path: (path.read_bytes(), path.stat().st_ino, path.stat().st_mtime_ns) for path in (guard, settings)}
        self.assertEqual(self.installed()["status"], "verified")
        self.assertEqual(before, {path: (path.read_bytes(), path.stat().st_ino, path.stat().st_mtime_ns)
                                  for path in before})

    def test_modified_guard_and_manifest_are_refused(self):
        first = self.installed()
        guard = self.output / first["guard"]
        manifest = json.loads(guard.read_text())
        target = Path(manifest["checkout"]) / "tools/gauntlet_admission.py"
        target.chmod(0o600)
        target.write_bytes(target.read_bytes() + b"\n# Local edit\n")
        target.chmod(0o400)
        result = self.run_install()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("Installed guard bytes differ for tools/gauntlet_admission.py", result.stderr)
        manifest["verified_file_sha256"]["tools/gauntlet_admission.py"] = hashlib.sha256(target.read_bytes()).hexdigest()
        guard.write_text(json.dumps(manifest))
        result = self.run_install()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("Existing installation differs", result.stderr)
        self.assertTrue(target.read_bytes().endswith(b"# Local edit\n"))

    def test_repeat_checks_executable_dependencies_outside_the_landing_digest_list(self):
        first = self.installed()
        manifest = json.loads((self.output / first["guard"]).read_text())
        dependency = "aim_next/contract.py"
        self.assertNotIn(dependency, manifest["verified_file_sha256"])
        target = Path(manifest["checkout"]) / dependency
        target.chmod(0o600)
        target.write_bytes(target.read_bytes() + b"\n# Local edit\n")
        target.chmod(0o400)
        result = self.run_install()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("Installed guard bytes differ for " + dependency, result.stderr)

    def test_bootstrap_route_target_must_be_readable_before_installation(self):
        route_map = Path(self.bootstrap["routes"])
        route = self.instance / "seats/harbor-builder/missing.json"
        route_map.write_text(json.dumps({"v": 1, "routes": {"harbor-builder": str(route)}}))
        result = self.run_install()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("missing.json", result.stderr)
        self.assertFalse(self.output.exists())

    def test_live_must_contain_the_committed_theseus_entry_points(self):
        unrelated = self.fresh.root / "unrelated"
        unrelated.mkdir()
        subprocess.run(["git", "-C", str(unrelated), "init", "-q"], check=True)
        subprocess.run(["git", "-C", str(unrelated), "-c", "user.name=Test", "-c", "user.email=test@example.com",
                        "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "commit", "-qm",
                        "Different application", "--allow-empty"], check=True)
        result = self.run_install("--live", str(unrelated))
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("lacks the executable Theseus CLI, server or runner", result.stderr)
        self.assertFalse(self.output.exists())

    def test_conflicting_settings_preserve_the_installed_pair(self):
        first = self.installed()
        settings = Path(first["deploy_settings"])
        before = settings.read_bytes()
        result = self.run_install("--port", "8766")
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("Existing installation differs", result.stderr)
        self.assertEqual(settings.read_bytes(), before)

    def test_invalid_inputs_leave_no_installation(self):
        result = self.run_install("--port", "0")
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("port must be a TCP port", result.stderr)
        self.assertFalse(self.output.exists())
        result = self.run_install("--commit", "a" * 40)
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("full reviewed commit", result.stderr)
        result = self.run_install("--release-branch", "release/workshop.lock")
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("not a valid Git branch name", result.stderr)
        options = self.fresh.root / "options.json"
        options.write_text(json.dumps({"pipeline_profile": str(self.fresh.root / "other.profile.json")}))
        result = self.run_install("--settings", str(options))
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("inside the selected instance", result.stderr)
        self.assertFalse(self.output.exists())

    def test_same_instance_site_settings_can_choose_a_reporter(self):
        reporter = self.bootstrap["agents"]["harbor-builder"]["profile"]
        options = self.fresh.root / "options.json"
        options.write_text(json.dumps({
            "outcome": "delivery",
            "reporter_profile": str(Path(reporter).relative_to(self.instance)),
            "pipeline_profile": reporter,
        }))
        first = self.installed("--settings", str(options))
        settings = json.loads(Path(first["deploy_settings"]).read_text())
        self.assertEqual(settings["pipeline_profile"], reporter)
        self.assertEqual(self.instance / settings["reporter_profile"], Path(reporter))

    def test_parallel_identical_installers_share_one_complete_installation(self):
        with ThreadPoolExecutor(max_workers=2) as executor:
            results = [executor.submit(self.installed) for _ in range(2)]
        self.assertEqual(sorted(result.result()["status"] for result in results), ["installed", "verified"])
        self.assertEqual(len(list(self.output.glob("*-installed.json"))), 1)
        self.assertTrue((self.output / installer.SETTINGS).is_file())
