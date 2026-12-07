from __future__ import annotations

import errno
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
from textwrap import dedent
import time
import unittest
from unittest.mock import patch

from aim_next import host_work, machine_health


class HostWorkTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.addCleanup(patch.stopall)
        patch.dict(os.environ, {"THESEUS_LOCK_DIR": str(self.root / "locks")}).start()
        os.environ.pop("THESEUS_INSTANCE", None)
        patch.object(host_work, "TEST_TEMP", self.root / "owned").start()

    @staticmethod
    def finder_writes(entries, rmdir=os.rmdir):

        def write_then_remove(path, *, dir_fd=None):
            pending = entries.get(Path(path).name)
            if pending:
                descriptor = os.open(path, os.O_RDONLY | os.O_DIRECTORY, dir_fd=dir_fd)
                try:
                    for name in pending.pop(0):
                        with os.fdopen(os.open(name, os.O_CREAT | os.O_WRONLY, 0o600, dir_fd=descriptor), "wb") as out:
                            out.write(b"arrived during removal")
                finally:
                    os.close(descriptor)
            return rmdir(path, dir_fd=dir_fd)

        return write_then_remove

    def test_cleanup_removes_finder_metadata_at_final_rmdir_of_root_and_nested_directories(self):
        entries = {}
        with patch("os.rmdir", side_effect=self.finder_writes(entries)):
            with host_work.owned_scratch_directory(prefix="fixture-", dir=self.root) as directory:
                scratch = Path(directory)
                (scratch / "tmp-inner" / "tmp-nested").mkdir(parents=True)
                entries.update({
                    scratch.name: [[".DS_Store"]],
                    "tmp-inner": [[".DS_Store", "._inner"]],
                    "tmp-nested": [[".DS_Store", "._nested"]],
                })
        self.assertTrue(all(not pending for pending in entries.values()))
        self.assertFalse(scratch.exists())

    def test_notebook_fixture_recovers_when_finder_writes_during_teardown(self):
        program = dedent("""
            import os
            from pathlib import Path
            from unittest.mock import patch

            from fixtures import ui_http
            from test_host_work import HostWorkTests

            added = set()
            original = os.rmdir

            def inject(path, *, dir_fd=None):
                name = Path(path).name
                if (name.startswith("aim-ux-http-") or name == "control") and name not in added:
                    added.add(name)
                    finder = HostWorkTests.finder_writes({name: [[".DS_Store", "._fixture"]]}, rmdir=original)
                    return finder(path, dir_fd=dir_fd)
                return original(path, dir_fd=dir_fd)

            with patch("os.rmdir", side_effect=inject):
                ui_http.main()
            assert "control" in added and any(name.startswith("aim-ux-http-") for name in added), added
        """)
        checkout = Path(__file__).resolve().parents[1]
        result = subprocess.run(
            [sys.executable, "-B", "-c", program], cwd=checkout,
            env=dict(os.environ, TMPDIR=str(self.root), PYTHONPATH=str(checkout / "tests")),
            input='{"id":1,"method":"ready"}\n', capture_output=True, text=True, timeout=15,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["answer"]["actor"], "fixture-person")
        self.assertEqual(list(self.root.glob("aim-ux-http-*")), [])

    def test_owned_scratch_context_accepts_a_root_already_removed(self):
        with host_work.owned_scratch_directory(prefix="fixture-", dir=self.root) as directory:
            Path(directory).rmdir()
        self.assertFalse(Path(directory).exists())

    def test_cleanup_preserves_other_residual_entries(self):
        scratch = self.root / "scratch"
        scratch.mkdir()
        entries = {scratch.name: [[".DS_Store", "unrelated.txt"]]}
        with patch("os.rmdir", side_effect=self.finder_writes(entries)), self.assertRaises(OSError) as raised:
            host_work.remove_owned_scratch(scratch)
        self.assertEqual(raised.exception.errno, errno.ENOTEMPTY)
        self.assertEqual({item.name for item in scratch.iterdir()}, {".DS_Store", "unrelated.txt"})

    def test_cleanup_retries_each_directory_once(self):
        scratch = self.root / "scratch"
        scratch.mkdir()
        entries = {scratch.name: [[".DS_Store"], [".DS_Store"], [".DS_Store"]]}
        with patch("os.rmdir", side_effect=self.finder_writes(entries)), self.assertRaises(OSError) as raised:
            host_work.remove_owned_scratch(scratch)
        self.assertEqual(raised.exception.errno, errno.ENOTEMPTY)
        self.assertEqual(entries[scratch.name], [[".DS_Store"]])
        self.assertEqual({item.name for item in scratch.iterdir()}, {".DS_Store"})

    def test_sweep_stays_inside_the_owned_root_and_keeps_recent_and_busy_paths(self):
        managed = host_work.test_temp()
        outside = self.root / "com.google.Chrome.profile"
        outside.mkdir()
        foreign = self.root / "tmp.unrelated"
        foreign.mkdir()
        stale = managed / "aim-reader-persistence-expired"
        recent = managed / "aim-ux-http-recent"
        busy = managed / "tmp.busy"
        changed = managed / "tmp.recent-child"
        for folder in (stale, recent, busy, changed):
            folder.mkdir()
        (changed / "new").touch()
        old = time.time() - 2 * host_work.TEMP_MAX_AGE
        for folder in (outside, foreign, stale, busy, changed):
            os.utime(folder, (old, old))
        with patch.object(host_work, "has_open_files", side_effect=lambda path: path == busy):
            removed = host_work.sweep_test_temp()
        self.assertEqual(removed["removed"], [str(stale)])
        self.assertFalse(stale.exists())
        self.assertTrue(all(path.exists() for path in (outside, foreign, recent, busy, changed)))

    @unittest.skipUnless(Path("/usr/sbin/lsof").is_file(), "needs the host open-file tool")
    def test_a_real_open_handle_keeps_the_managed_directory(self):
        managed = host_work.test_temp()
        profile = managed / "aim-reader-persistence-open"
        profile.mkdir()
        sample = profile / "profile-data"
        sample.write_text("fixture")
        old = time.time() - 2 * host_work.TEMP_MAX_AGE
        os.utime(sample, (old, old))
        os.utime(profile, (old, old))
        with sample.open():
            self.assertEqual(host_work.sweep_test_temp()["removed"], [])
            self.assertTrue(sample.exists())
        self.assertEqual(host_work.sweep_test_temp()["removed"], [str(profile)])

    def test_sweep_waits_for_tools_to_release_the_temp_root(self):
        with host_work.test_environment() as (env, fds):
            self.assertEqual(env["TMPDIR"], str(host_work.TEST_TEMP))
            self.assertEqual(len(fds), 1)
            self.assertEqual(host_work.sweep_test_temp()["status"], "in use")

    def test_cleanup_uses_the_selected_instance_directory(self):
        first = self.root / "first-instance"
        second = self.root / "second-instance"
        owned = host_work.test_temp(instance=first)
        leftover = owned / "tmp.old"
        leftover.mkdir()
        old = time.time() - 2 * host_work.TEMP_MAX_AGE
        os.utime(leftover, (old, old))
        self.assertEqual(host_work.sweep_test_temp(second)["status"], "absent")
        self.assertTrue(leftover.exists())

    def test_disk_dip_during_comparison_leaves_the_idle_reading_and_signal(self):
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.execute("CREATE TABLE metadata(key TEXT PRIMARY KEY, value TEXT)")
        with patch.object(machine_health, "mac_power", return_value=("ac", 100, False)):
            with patch.object(machine_health.os, "statvfs") as disk:
                disk.return_value.f_frsize = 1
                disk.return_value.f_bavail = 52 * machine_health.GB
                first = machine_health.sample(self.root)
                self.assertFalse(machine_health.record(db, 1000, first)[1])
                with host_work.comparison():
                    disk.return_value.f_bavail = 48 * machine_health.GB
                    during = machine_health.sample(self.root)
                    self.assertTrue(during["disk_deferred"])
                    self.assertFalse(machine_health.record(db, 61000, during)[1])
                    self.assertEqual(machine_health.view(db, 61000)["disk_free_bytes"], 52 * machine_health.GB)
                after = machine_health.sample(self.root)
                self.assertIn("disk", machine_health.record(db, 121000, after)[1])
