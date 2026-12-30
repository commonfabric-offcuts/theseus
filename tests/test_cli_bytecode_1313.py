from __future__ import annotations

import os
from pathlib import Path
import shutil
import subprocess

from test_agent_cli import AgentCLIBase


ROOT = Path(__file__).resolve().parents[1]
PYTHON = "/usr/bin/python3"


class LauncherBytecode(AgentCLIBase):
    def setUp(self):
        super().setUp()
        self.home = Path(self.temp.name).resolve()
        self.live = self.home / "live"
        self.stage_cli_runtime(self.home)
        self.cache = self.home / "pycache"
        self.launcher = self.live / "bin" / "aim-next"
        self.launcher.parent.mkdir(parents=True)
        shutil.copy2(ROOT / "bin" / "aim-next", self.launcher)
        self.package = self.live / "aim_next"
        shutil.copytree(ROOT / "aim_next", self.package, ignore=shutil.ignore_patterns("__pycache__"))

    def warm(self):
        self.cache.mkdir(mode=0o700, exist_ok=True)
        subprocess.run([PYTHON, "-I", "-X", "pycache_prefix=" + str(self.cache),
                        "-m", "compileall", "-q", "--invalidation-mode", "checked-hash",
                        str(self.package)], check=True, timeout=30)

    def snapshot(self):
        return {path: path.stat().st_mtime_ns for root in (self.live, self.cache)
                for path in root.rglob("*") if path.is_file()}

    def read_inbox(self, expected="inbox empty", *, hit=None, options=()):
        before = self.snapshot()
        trace = ["-v"] if hit is not None else []
        result = subprocess.run([PYTHON, "-I", "-B", *trace, *options, str(self.launcher),
                                 "--profile", str(self.profiles["agent-b"]), "inbox"],
                                cwd=self.home, text=True, capture_output=True, timeout=15)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, expected + "\n")
        self.assertEqual(self.snapshot(), before)
        if hit is None:
            self.assertEqual(result.stderr, "")
        else:
            # A cache lookup is not a hit. Check where CPython read the code object.
            for name in ("__init__", "cli"):
                bytecode, = self.cache.rglob(f"aim_next/{name}.*.pyc")
                self.assertEqual(f"# code object from {str(bytecode)!r}" in result.stderr, hit, name)

    def test_deploy_same_second_change_and_rollback(self):
        # Mark each fixture build without changing the real Inbox command.
        source = self.package / "__init__.py"
        stamp = source.stat().st_mtime_ns
        source.rename(self.package / "_fixture_init.py")
        for revision in ("A", "B", "A"):
            source.write_text(f'from ._fixture_init import *\nprint("Build {revision}", flush=True)\n')
            os.utime(source, ns=(stamp, stamp))
            answer = f"Build {revision}\ninbox empty"
            # Before warming, the preceding version has the same size and mtime.
            self.read_inbox(answer)
            self.warm()
            self.read_inbox(answer, hit=True)

    def test_missing_empty_and_unreadable_cache(self):
        self.read_inbox()
        self.assertFalse(self.cache.exists())
        self.cache.mkdir(mode=0o700)
        self.read_inbox()
        self.warm()
        bytecode, = self.cache.rglob("aim_next/cli.*.pyc")
        bytecode.chmod(0)
        self.read_inbox()

    def test_shared_or_symlinked_cache_and_explicit_prefix(self):
        self.warm()
        self.read_inbox(hit=False, options=("-X", "pycache_prefix=" + str(self.home / "other")))
        self.cache.chmod(0o755)
        self.read_inbox(hit=False)
        self.cache.chmod(0o700)
        actual = self.cache.rename(self.home / "elsewhere")
        self.cache.symlink_to(actual, target_is_directory=True)
        self.read_inbox(hit=False)
