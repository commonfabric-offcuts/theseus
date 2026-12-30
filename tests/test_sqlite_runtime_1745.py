from __future__ import annotations

import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import call, patch

from aim_next import sqlite_runtime as runtime
from tools import deploy, release_speed, sqlite_build

ROOT = Path(__file__).resolve().parents[1]


class GuardedSQLite(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.parent = Path(scratch.name).resolve()
        self.root = self.parent / "source"
        self.directory = self.parent / runtime.DIRECTORY
        self.binary = self.directory / runtime.FILENAME
        self.directory.mkdir(mode=0o700)

    def test_the_installer_and_loaded_binding_are_guarded(self):
        from aim_next.judgment import guarded
        paths = ["aim_next/__init__.py", "aim_next/sqlite_runtime.py", "tools/sqlite_build.py"]
        self.assertEqual(sorted(guarded(paths)), paths)

    def test_only_absent_installation_is_unmanaged(self):
        with self.assertRaises(FileNotFoundError):
            runtime.installed(self.parent)
        self.directory.rmdir()
        self.assertIsNone(runtime.installed(self.parent))
        self.directory.symlink_to(self.parent / "missing")
        with self.assertRaisesRegex(RuntimeError, "protected path"):
            runtime.installed(self.parent)

    def test_only_checked_owned_native_bytes_may_load(self):
        data = b"isolated test artifact"
        other = self.parent / "other"
        other.write_bytes(data)
        with patch.object(runtime, "SHA256", hashlib.sha256(data).hexdigest()):
            self.binary.symlink_to(other)
            with self.assertRaisesRegex(RuntimeError, "protected path"):
                runtime.installed(self.parent)
            self.binary.unlink()
            self.binary.write_bytes(data)
            self.binary.chmod(0o666)
            with self.assertRaisesRegex(RuntimeError, "protected path"):
                runtime.installed(self.parent)
            self.binary.chmod(0o500)
            self.assertEqual(runtime.installed(self.parent), self.binary)
            self.binary.chmod(0o600)
            self.binary.write_bytes(data[::-1])
            with self.assertRaisesRegex(RuntimeError, "reviewed build"):
                runtime.installed(self.parent)

    def test_install_never_replaces_or_publishes_an_unverified_build(self):
        parent = self.parent / "destination"
        parent.mkdir(mode=0o700)
        self.binary.write_bytes(b"unreviewed")
        with self.assertRaisesRegex(RuntimeError, "reviewed build"):
            sqlite_build.publish(parent, runtime.DIRECTORY, output=self.directory)
        self.assertEqual(list(parent.iterdir()), [])
        with patch.object(runtime, "SHA256", hashlib.sha256(b"unreviewed").hexdigest()):
            sqlite_build.publish(parent, runtime.DIRECTORY, output=self.directory)
            with self.assertRaisesRegex(ValueError, "replace"):
                sqlite_build.publish(parent, runtime.DIRECTORY, output=self.directory)
            self.assertEqual(runtime.installed(parent).read_bytes(), b"unreviewed")

    def test_wrong_archives_stop_before_compilation(self):
        for name in sqlite_build.ARCHIVES:
            (self.parent / name).write_bytes(b"other")
            with self.assertRaisesRegex(ValueError, "archive"):
                sqlite_build.archive(self.parent, name)

    def test_deploy_refuses_a_missing_runner_install_or_changed_candidate(self):
        live = self.parent / "live"
        runners = self.parent / "runner-sources"
        alias = self.parent / "other-directory" / "alias"
        alias.parent.mkdir()
        alias.symlink_to(live, target_is_directory=True)
        config = SimpleNamespace(live=alias, python="/configured/python")
        policy = {"prepared_source": {"root": str(runners / "revision")}}
        self.binary.write_bytes(b"binding")
        with patch.object(runtime, "BINARY", self.binary), \
                patch.object(runtime, "SHA256", hashlib.sha256(b"binding").hexdigest()), \
                patch.object(runtime, "__file__", str(live / "aim_next" / "sqlite_runtime.py")), \
                patch.object(deploy.runner_runtime, "git", return_value=b"candidate"):
            with self.assertRaisesRegex(deploy.Refused, "same SQLite"):
                deploy.check_sqlite_runtime(config, "candidate", policy)
            runners.mkdir()
            sqlite_build.publish(runners, runtime.DIRECTORY, output=self.directory)
            loader = Path(runtime.__file__)
            loader.parent.mkdir(parents=True)
            loader.write_bytes(b"other")
            with self.assertRaisesRegex(deploy.Refused, "candidate SQLite guard"):
                deploy.check_sqlite_runtime(config, "candidate", policy)
            loader.write_bytes(b"candidate")
            init = loader.with_name("__init__.py")
            init.write_bytes(b"missing bootstrap")
            with self.assertRaisesRegex(deploy.Refused, "candidate SQLite guard"):
                deploy.check_sqlite_runtime(config, "candidate", policy)
            init.write_bytes(b"candidate")
            with patch.object(sqlite_build, "verify") as probe:
                deploy.check_sqlite_runtime(config, "candidate", policy)
                self.assertEqual(probe.call_args_list, [call(alias, "/usr/bin/python3"), call(alias, config.python),
                                                         call(runners / "revision", config.python)])
                probe.side_effect = [None, subprocess.CalledProcessError(1, "other-python")]
                with self.assertRaisesRegex(deploy.Refused, "could not be verified"):
                    deploy.check_sqlite_runtime(config, "candidate", policy)

    def test_only_prepared_runner_snapshots_skip_the_web_server_import(self):
        sources = self.parent / "runner-sources"
        root = sources / "revision"
        root.mkdir(parents=True)
        binary = sources / runtime.DIRECTORY / runtime.FILENAME
        response = json.dumps(dict(binary=str(binary), source_id=runtime.SOURCE_ID))
        with patch.object(runtime, "installed", return_value=binary), \
                patch.object(subprocess, "check_output", return_value=response) as probe:
            sqlite_build.verify(root)
            self.assertEqual(probe.call_args.args[0][-1], "checkout")
            (root / "source.json").write_text("{}")
            sqlite_build.verify(root)
            self.assertEqual(probe.call_args.args[0][-1], "runner")
            self.root.mkdir()
            (self.root / "source.json").write_text("{}")
            sqlite_build.verify(self.root)
            self.assertEqual(probe.call_args.args[0][-1], "checkout")

    def test_compilation_rejects_a_different_python_before_reading_sources(self):
        with patch.object(sys, "version_info", (3, 9, 8)):
            with self.assertRaisesRegex(RuntimeError, "CPython 3.9.6"):
                sqlite_build.compile_binding(self.parent, self.parent)
        self.assertEqual(list(self.parent.iterdir()), [self.directory])

    def test_paired_speed_archives_get_the_same_install_and_a_distinct_seed_key(self):
        scratch = self.parent / "scratch"
        scratch.mkdir()
        self.binary.write_bytes(b"test binding")
        live, candidate = scratch / "live", scratch / "candidate"
        with patch.object(runtime, "BINARY", None):
            system_key = release_speed.seed_recipe()
            release_speed.stage_sqlite(scratch, live, candidate)
            self.assertIsNone(runtime.installed(scratch))
        with patch.object(runtime, "BINARY", self.binary), \
                patch.object(runtime, "SHA256", hashlib.sha256(self.binary.read_bytes()).hexdigest()), \
                patch.object(sqlite_build, "verify") as verify:
            managed = release_speed.seed_recipe()
            self.assertNotEqual(managed, system_key)
            release_speed.stage_sqlite(scratch, live, candidate)
            self.assertEqual(runtime.installed(scratch).read_bytes(), self.binary.read_bytes())
            self.assertEqual(verify.call_args_list, [call(live, "/usr/bin/python3"), call(candidate, "/usr/bin/python3")])
            with patch.object(runtime, "SHA256", "another pin"):
                self.assertNotEqual(managed, release_speed.seed_recipe())

    def run_python(self, prefix=""):
        code = """import sys, json
sys.path.insert(0, sys.argv[1])
""" + prefix + """
from aim_next import store, recovery, runner, backup
import _sqlite3
assert store.sqlite3 is recovery.sqlite3 is runner.sqlite3 is backup.sqlite3
print(json.dumps([_sqlite3.__file__, store.sqlite3.connect(':memory:').execute('select sqlite_source_id()').fetchone()[0]]))
"""
        return subprocess.run([sys.executable, "-IB", "-c", code, str(self.root)], capture_output=True, text=True)

    def test_bootstrap_does_not_fall_back_or_execute_files_from_install_directory(self):
        shutil.copytree(ROOT / "aim_next", self.root / "aim_next", ignore=shutil.ignore_patterns("__pycache__"))
        self.binary.write_bytes(b"changed")
        (self.directory / "sqlite3.py").write_text("raise SystemExit('unexpected code')")
        result = self.run_python()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("does not match the reviewed build", result.stderr)
        self.directory.rename(self.parent / "parked")
        result = self.run_python()
        self.assertEqual(result.returncode, 0, result.stderr)

    @unittest.skipUnless(sys.platform == "darwin" and sys.version_info[:3] == (3, 9, 6), "Mac serving ABI")
    def test_native_binding_load_order_and_source_id_in_a_fresh_process(self):
        # No compiler or downloads on CI. Pin the interpreter's own fixture
        # extension in this disposable source tree only.
        import _sqlite3
        shutil.copytree(ROOT / "aim_next", self.root / "aim_next", ignore=shutil.ignore_patterns("__pycache__"))
        self.binary.write_bytes(Path(_sqlite3.__file__).read_bytes())
        self.binary.chmod(0o500)
        db = runtime.sqlite3.connect(":memory:")
        source_id, = db.execute("SELECT sqlite_source_id()").fetchone()
        db.close()
        loader = self.root / "aim_next" / "sqlite_runtime.py"
        source = loader.read_text().replace(runtime.SHA256, hashlib.sha256(self.binary.read_bytes()).hexdigest())
        loader.write_text(source.replace(runtime.SOURCE_ID, source_id))
        result = self.run_python()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), [str(self.binary), source_id])
        result = self.run_python("import sqlite3")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("imported before", result.stderr)

        # The detached worker starts as a script, before the package initializes.
        # A refused binding must reach the worker and leave a receipt without sending.
        job = self.parent / "batch-1"
        job.mkdir()
        worker = self.root / "aim_next" / "owner_signal_transport.py"
        result = subprocess.run([sys.executable, "-I", "-B", str(worker), str(job),
                                 str(self.parent / "unused-sender"), "https://example.ts.net", "revision",
                                 str(self.parent / "missing.db"), "test-instance", "{}", "tony"],
                                capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((job / "receipt").read_text(), "not_sent\n")

        loader.write_text(source.replace(runtime.SOURCE_ID, "unverified"))
        result = self.run_python()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Unexpected SQLite source ID", result.stderr)
