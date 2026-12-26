"""Exercise the copy protocol using only tiny, generated files."""
from __future__ import annotations

from contextlib import ExitStack
import errno
from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

from tools import walkthrough as walk, walkthrough_fixture as fixture


class CopyTests(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.root = Path(stack.enter_context(tempfile.TemporaryDirectory())).resolve()
        self.source = self.root / "source"
        self.target = self.root / "copy"
        self.source.write_bytes(b"a" * (2 ** 20) + b"last partial block")
        stack.enter_context(patch.object(fixture, "sys", platform="darwin"))

    def test_same_device_never_falls_back_even_with_permission(self):
        with patch.object(fixture.ctypes, "CDLL") as library:
            clone = library.return_value.clonefile
            clone.return_value = -1
            with patch.object(fixture.ctypes, "get_errno", return_value=errno.ENOTSUP):
                with self.assertRaises(OSError) as failed:
                    fixture._copy(self.source, self.target, allow_byte_copy=True)
            self.assertEqual(failed.exception.errno, errno.ENOTSUP)
            library.assert_called_once_with(None, use_errno=True)
            clone.assert_called_once_with(os.fsencode(self.source), os.fsencode(self.target), 0)
            del library.return_value.clonefile
            with self.assertRaises(AttributeError):
                fixture._copy(self.source, self.target)
        self.assertFalse(self.target.exists())

    def test_fallback_requires_explicit_permission(self):
        fixture.sys.platform = "linux"
        with self.assertRaises(ValueError):
            fixture._copy(self.source, self.target)
        fixture._copy(self.source, self.target, allow_byte_copy=True)
        self.assertFalse(self.target.samefile(self.source))
        self.assertEqual(self.target.read_bytes(), self.source.read_bytes())

    def test_cross_device_copy_is_opt_in_and_never_attempts_clone(self):
        stat = Path.stat

        def devices(path, *args, **kwargs):
            info = stat(path, *args, **kwargs)
            if path == self.source:
                return os.stat_result((*info[:2], info.st_dev + 1, *info[3:]))
            return info

        with patch.object(Path, "stat", devices), patch.object(fixture.ctypes, "CDLL") as library:
            with self.assertRaises(ValueError):
                fixture._copy(self.source, self.target)
            fixture._copy(self.source, self.target, allow_byte_copy=True)
            library.assert_not_called()
        self.assertEqual(self.target.read_bytes(), self.source.read_bytes())

    def test_dangling_target_and_aliased_clone_are_rejected(self):
        self.target.symlink_to(self.root / "absent")
        with patch.object(fixture.ctypes, "CDLL") as library:
            with self.assertRaises(ValueError):
                fixture._copy(self.source, self.target)
            library.assert_not_called()
            self.target.unlink()
            library.return_value.clonefile.side_effect = lambda a, b, flags: os.link(a, b) or 0
            with self.assertRaises(ValueError):
                fixture._copy(self.source, self.target)

    def test_uncached_on_the_verification_descriptor_before_any_read(self):
        def check(fd, command, value):
            self.assertEqual((command, value), (control.F_NOCACHE, 1))
            self.assertTrue(os.path.samestat(os.fstat(fd), self.target.stat()))
            self.assertEqual(os.lseek(fd, 0, os.SEEK_CUR), 0)
            return 0

        shutil.copyfile(self.source, self.target)
        with patch.object(fixture, "fcntl") as control:
            control.fcntl.side_effect = check
            digest = fixture._digest(self.target)
            control.fcntl.assert_called_once()
            with self.assertRaises(OSError):
                os.fstat(control.fcntl.call_args.args[0])
        digest.update(b"plan")
        self.assertEqual(digest.digest(), sha256(self.source.read_bytes() + b"plan").digest())

    def test_refused_uncached_read_aborts_before_hashing(self):
        with patch.object(fixture, "fcntl", F_NOCACHE=48) as control, patch.object(fixture, "sha256") as sha:
            control.fcntl.return_value = 1
            with self.assertRaises(ValueError):
                fixture._digest(self.source)
            control.fcntl.side_effect = OSError(errno.EINVAL, "unsupported")
            with self.assertRaises(OSError):
                fixture._digest(self.source)
            del control.F_NOCACHE
            with self.assertRaises(AttributeError):
                fixture._digest(self.source)
            sha.return_value.update.assert_not_called()

    @unittest.skipUnless(sys.platform == "darwin", "requires macOS clonefile and F_NOCACHE")
    def test_native_directory_clone(self):
        self.source.unlink()
        self.source.mkdir()
        (self.source / "media").write_bytes(b"tiny")
        fixture._copy(self.source, self.target)
        copied = self.target / "media"
        self.assertFalse(copied.samefile(self.source / "media"))
        self.assertEqual(fixture._digest(copied).digest(), sha256(b"tiny").digest())
        copied.write_bytes(b"changed")
        self.assertEqual((self.source / "media").read_bytes(), b"tiny")


@unittest.skipUnless(sys.platform == "darwin", "native rehearsal uses macOS")
class TinyRehearsalTests(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        root = Path(stack.enter_context(tempfile.TemporaryDirectory())).resolve()
        if root.stat().st_dev == Path("/").stat().st_dev:
            self.skipTest("requires external scratch")
        self.scratch = root / "scratch"
        self.scratch.mkdir()
        self.seed = root / "seed" / "data.sqlite3"
        self.pin = fixture.initialize(self.seed, "tiny", [dict(id="reader", kind="human")],
                                      authority_path=root / "control" / "authority.json")
        (root / "seed.json").write_text(json.dumps(self.pin))
        self.media = self.seed.with_name("data.sqlite3.media")
        self.media.mkdir(exist_ok=True)
        (self.media / "sample").write_bytes(b"seed media")
        self.original = self.seed.read_bytes()
        stack.enter_context(patch.multiple(fixture, SEED=self.seed, SCRATCH=self.scratch))
        stack.enter_context(patch.object(walk, "SCRATCH", self.scratch))
        stack.enter_context(patch.object(fixture, "inside_admission", return_value=True))
        stack.enter_context(patch.object(fixture, "topic_plan", return_value=("reader", [])))

    def check_clean(self):
        self.assertEqual(list(self.scratch.iterdir()), [])
        self.assertEqual(self.seed.read_bytes(), self.original)
        self.assertEqual((self.media / "sample").read_bytes(), b"seed media")

    def test_twice_same_private_signature_and_separate_timings(self):
        def browser(path, plan):
            self.assertNotIn("fixture", plan)
            self.assertFalse(path.samefile(self.seed))
            media = path.with_name("data.sqlite3.media") / "sample"
            self.assertEqual(media.read_bytes(), b"seed media")
            media.write_bytes(b"changed")
            return {}

        signature = sha256(self.original + json.dumps(["reader", [], fixture.OPTIONS], sort_keys=True).encode())
        for delta in (1, 2):
            ticks = [n * 1_000_000 * delta for n in (0, 3, 10, 21, 30, 35)]
            with patch.object(fixture, "perf_counter_ns", side_effect=ticks), \
                    patch.object(walk, "run_browser", side_effect=browser), \
                    patch.object(walk, "combine", return_value={}):
                report = walk.run(real=True)
            self.assertEqual(report["fixture"], dict(clone_ms=3 * delta, uncached_hash_ms=11 * delta,
                                                     media_clone_ms=5 * delta))
            self.assertEqual((self.scratch.parent / "walkthrough.signature").read_bytes(), signature.digest())
            self.check_clean()

    def test_cleanup_after_partial_copy_and_refused_hash(self):
        def partial(src, dst, flags):
            Path(os.fsdecode(dst)).write_bytes(b"partial")
            return -1

        with patch.object(fixture.ctypes, "CDLL") as library:
            library.return_value.clonefile.side_effect = partial
            with self.assertRaises(OSError), fixture.fixture(real=True):
                self.fail("partial copy escaped")
        self.check_clean()
        with patch.object(fixture, "fcntl") as control:
            control.fcntl.return_value = 1
            with self.assertRaises(ValueError), fixture.fixture(real=True):
                self.fail("cached verification escaped")
            control.fcntl.assert_called_once()
        self.check_clean()

    def test_media_clone_failure_after_rebinding_removes_the_whole_copy(self):
        native = fixture.ctypes.CDLL(None, use_errno=True)
        with patch.object(fixture.ctypes, "CDLL", side_effect=[native, OSError("media unavailable")]) as lib:
            with self.assertRaisesRegex(OSError, "media unavailable"), fixture.fixture(real=True):
                self.fail("media failure escaped")
            self.assertEqual(lib.call_count, 2)
        self.check_clean()

    def test_reject_open_seed_or_linked_media(self):
        wal = self.seed.with_name("data.sqlite3-wal")
        wal.touch()
        with self.assertRaises(ValueError), fixture.fixture(real=True):
            self.fail("open seed escaped")
        wal.unlink()
        (self.media / "alias").symlink_to(self.seed)
        with self.assertRaises(ValueError), fixture.fixture(real=True):
            self.fail("linked media escaped")
        self.check_clean()

    def test_missing_admission_and_mutated_binding_stop_the_run(self):
        with patch.object(fixture, "inside_admission", return_value=False), \
                self.assertRaises(ValueError), fixture.fixture(real=True):
            self.fail("unadmitted copy escaped")
        self.pin["binding"]["authority_id"] = "other"
        (self.scratch.parent / "seed.json").write_text(json.dumps(self.pin))
        with self.assertRaises(ValueError), fixture.fixture(real=True):
            self.fail("wrong binding escaped")
        self.check_clean()
