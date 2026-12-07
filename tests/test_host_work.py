from __future__ import annotations

import os
from pathlib import Path
import sqlite3
import tempfile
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
