"""Coordinate rollback references with configured backup retirement."""
from __future__ import annotations

from contextlib import contextmanager
import fcntl
import json
import os
from pathlib import Path
import sys
from tempfile import mkdtemp
import time


@contextmanager
def lock(work, *, retiring=False):
    """Lock the landing work directory, independently of .released-work.lock.

    Publishers take a shared lock only while installing evidence, never
    through a backup, network call or nested cleanup. Cleanup takes the
    exclusive lock without waiting and retains the bundle on contention.
    """
    fd = os.open(work, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(fd, (fcntl.LOCK_EX | fcntl.LOCK_NB) if retiring else fcntl.LOCK_SH)
        if not os.path.samestat(os.fstat(fd), os.lstat(work)):
            raise ValueError('Landing work directory changed')
        yield
    finally:
        os.close(fd)


def write(folder, name, record):
    with lock(folder.parent):
        (folder / name).write_text(json.dumps(record, indent=2) + '\n')


def begin_publication(folder):
    # A new folder is itself a claim, even before it has any receipts.
    with lock(folder.parent):
        return mkdtemp(prefix=time.strftime('publish-%Y%m%d-%H%M%S-'), dir=folder)


if __name__ == '__main__':
    if len(sys.argv) != 3 or sys.argv[1] != '--begin-publication':
        sys.exit('usage: backup_claims.py --begin-publication LANDING_FOLDER')
    print(begin_publication(Path(sys.argv[2]).resolve(strict=True)))
