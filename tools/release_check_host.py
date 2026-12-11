from __future__ import annotations

"""Host leases and owned test space for the Checks producer."""

from contextlib import contextmanager
import fcntl
import hashlib
import os
from pathlib import Path
import pwd
import stat


# The running instance and the producer coordinate through the same leases.
# The producer's implementation lives under tools/ so it can run without
# importing the candidate package. The release-check tests compare the two.
DEFAULT_LOCK_DIR = Path(pwd.getpwuid(os.getuid()).pw_dir) / ".local" / "share" / "theseus" / "locks"
TEST_TEMP = Path(pwd.getpwuid(os.getuid()).pw_dir) / ".theseus-test-tmp"
OWNER_FILE = ".theseus-test-temp-v1"


@contextmanager
def lock(name, mode):
    path = Path(os.environ.get("THESEUS_LOCK_DIR") or DEFAULT_LOCK_DIR)
    path.mkdir(parents=True, exist_ok=True)
    descriptor = os.open(path / name, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        fcntl.flock(descriptor, mode)
        yield descriptor
    finally:
        os.close(descriptor)


def comparison():
    return lock("comparison-running", fcntl.LOCK_SH)


def temp_scope(instance):
    if instance is None:
        return TEST_TEMP, "test-temp-use"
    key = hashlib.sha256(os.fsencode(os.path.realpath(instance))).hexdigest()[:12]
    return TEST_TEMP.with_name(f"{TEST_TEMP.name}-{key}"), f"test-temp-use-{key}"


def prepare_temp(root):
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


@contextmanager
def test_environment():
    root, lease = temp_scope(os.environ.get("THESEUS_INSTANCE"))
    with lock(lease, fcntl.LOCK_SH) as descriptor:
        prepare_temp(root)
        yield dict(os.environ, TMPDIR=str(root), TMP=str(root), TEMP=str(root)), (descriptor,)
