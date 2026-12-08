from __future__ import annotations

"""Coordinate host disk readings and the temporary space used by test tools."""

from contextlib import contextmanager, suppress
import errno
import fcntl
import hashlib
import os
from pathlib import Path
import pwd
import shutil
import stat
import subprocess
import tempfile
import time


DEFAULT_LOCK_DIR = Path(pwd.getpwuid(os.getuid()).pw_dir) / ".local" / "share" / "theseus" / "locks"
# Wake replay starts an executable from this directory. The runner needs its
# parent chain to be trusted, so the shared, writable /tmp cannot be its root.
TEST_TEMP = Path(pwd.getpwuid(os.getuid()).pw_dir) / ".theseus-test-tmp"
TEMP_MAX_AGE = 24 * 60 * 60
OWNER_FILE = ".theseus-test-temp-v1"
ARCHIVE_HOLD = ".retiring"


def lock_dir():
    path = Path(os.environ.get("THESEUS_LOCK_DIR") or DEFAULT_LOCK_DIR)
    path.mkdir(parents=True, exist_ok=True)
    return path


@contextmanager
def lock(name, mode):
    descriptor = os.open(lock_dir() / name, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        fcntl.flock(descriptor, mode)
        yield descriptor
    finally:
        os.close(descriptor)


def comparison():
    return lock("comparison-running", fcntl.LOCK_SH)


def idle_disk():
    return lock("comparison-running", fcntl.LOCK_EX | fcntl.LOCK_NB)


def temp_scope(instance):
    if instance is None:
        return TEST_TEMP, "test-temp-use"
    key = hashlib.sha256(os.fsencode(os.path.realpath(instance))).hexdigest()[:12]
    return TEST_TEMP.with_name(f"{TEST_TEMP.name}-{key}"), f"test-temp-use-{key}"


def test_temp(create=True, *, instance=None):
    root, _ = temp_scope(instance)
    if create:
        with lock("test-temp-initializing", fcntl.LOCK_EX):
            try:
                root.mkdir(mode=0o700)
            except FileExistsError:
                pass
            else:
                (root / OWNER_FILE).touch(mode=0o600, exist_ok=False)
    info = root.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError("The test temp root must be a private directory owned by this user")
    owner = (root / OWNER_FILE).lstat()
    if not stat.S_ISREG(owner.st_mode) or owner.st_uid != os.getuid():
        raise ValueError("The test temp root does not have its ownership marker")
    return root


@contextmanager
def test_environment(*, instance=None):
    if instance is None:
        instance = os.environ.get("THESEUS_INSTANCE")
    _, lease = temp_scope(instance)
    with lock(lease, fcntl.LOCK_SH) as descriptor:
        root = test_temp(instance=instance)
        yield dict(os.environ, TMPDIR=str(root), TMP=str(root), TEMP=str(root)), (descriptor,)


def remove_owned_scratch(path):
    """Remove a private disposable tree, tolerating one Finder write per directory."""
    def retry_metadata(remove, directory, info):
        error = info[1]
        if remove is not os.rmdir or getattr(error, "errno", None) != errno.ENOTEMPTY:
            raise error
        descriptor = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            with os.scandir(descriptor) as scan:
                entries = list(scan)
            for entry in entries:
                finder = entry.name == ".DS_Store" or entry.name.startswith("._")
                if not finder or not entry.is_file(follow_symlinks=False):
                    raise error
            for entry in entries:
                with suppress(FileNotFoundError):
                    os.unlink(entry.name, dir_fd=descriptor)
        finally:
            os.close(descriptor)
        os.rmdir(directory)

    shutil.rmtree(path, onerror=retry_metadata)


@contextmanager
def owned_scratch_directory(*, prefix, dir=None):
    path = tempfile.mkdtemp(prefix=prefix, dir=dir)
    try:
        yield path
    finally:
        try:
            remove_owned_scratch(path)
        except FileNotFoundError as error:
            if error.filename != path:
                raise


def has_open_files(path):
    try:
        selection = ["+D", str(path)] if path.is_dir() else [str(path)]
        result = subprocess.run(["/usr/sbin/lsof", "-Fn", *selection],
                                capture_output=True, text=True, timeout=15)
    except (OSError, subprocess.SubprocessError):
        return True
    # lsof exits 1 with no matches. A nonempty diagnostic means it could not
    # establish that the directory is clear.
    return result.returncode != 1 or bool(result.stdout.strip() or result.stderr.strip())


def _raise(error):
    raise error


def old_tree(path, cutoff, device):
    if not shutil.rmtree.avoids_symlink_attacks:
        return False
    for folder, directories, files in os.walk(path, onerror=_raise, followlinks=False):
        for name in [Path(folder), *(Path(folder) / name for name in directories + files)]:
            info = name.lstat()
            if info.st_dev != device or info.st_mtime >= cutoff:
                return False
    return True


def sweep_test_temp(instance=None, *, stage_directory=None, keep_files=False):
    result = {"status": "swept", "removed": [], "retained": []}
    _, lease = temp_scope(instance)
    try:
        with lock(lease, fcntl.LOCK_EX | fcntl.LOCK_NB):
            root = test_temp(create=False, instance=instance)
            before = shutil.disk_usage(root).free
            cutoff = time.time() - TEMP_MAX_AGE
            for entry in sorted(root.iterdir()):
                if entry.name in (OWNER_FILE, ARCHIVE_HOLD):
                    continue
                try:
                    initial = entry.lstat()
                    directory = stat.S_ISDIR(initial.st_mode)
                    regular = stat.S_ISREG(initial.st_mode) and initial.st_nlink == 1
                    old = initial.st_mtime < cutoff and (
                        regular or (directory and old_tree(entry, cutoff, root.stat().st_dev)))
                    if not old or (keep_files and not directory) or has_open_files(entry):
                        result["retained"].append(str(entry))
                        continue
                    current = entry.lstat()
                    if (current.st_dev, current.st_ino, current.st_mtime_ns) != (
                            initial.st_dev, initial.st_ino, initial.st_mtime_ns):
                        result["retained"].append(str(entry))
                        continue
                    if directory and stage_directory is not None:
                        # Reserve the verified archive's source in the owned root.
                        # The caller transfers it after this lease is released.
                        if not stage_directory(entry):
                            result["retained"].append(str(entry))
                        continue
                    if directory:
                        shutil.rmtree(entry)
                    else:
                        entry.unlink()
                    result["removed"].append(str(entry))
                except OSError as error:
                    result["retained"].append({"path": str(entry), "reason": str(error)})
            after = shutil.disk_usage(root).free
            return dict(result, free_bytes_before=before, free_bytes_after=after,
                        freed_bytes=max(0, after - before))
    except BlockingIOError:
        return dict(result, status="in use")
    except FileNotFoundError:
        return dict(result, status="absent")
    except (OSError, ValueError) as error:
        return dict(result, status="unavailable", reason=str(error))
