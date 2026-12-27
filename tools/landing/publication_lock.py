from __future__ import annotations

"""Serialize publication retries and retain cleanup's lock through the read."""

from contextlib import contextmanager
import fcntl
import os
from pathlib import Path
import sys


@contextmanager
def publication_lock(folder):
    fd = os.open(folder / '.publication.lock', os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield fd
    finally:
        os.close(fd)


def inherited_fd(name, path):
    fd = int(os.environ[name])
    if fd < 3 or not os.path.samestat(os.fstat(fd), path.lstat()):
        raise ValueError('wrong lock for ' + path.name)
    return fd


def open_work_lock(work):
    return os.open(work / '.released-work.lock', os.O_CREAT | os.O_WRONLY | os.O_NOFOLLOW, 0o600)


def work_lock_fd(work):
    """The caller always flocks and closes its own descriptor."""
    if 'THESEUS_CLEANUP_FD' in os.environ:
        return os.dup(inherited_fd('THESEUS_CLEANUP_FD', work / '.released-work.lock'))
    return open_work_lock(work)


def main(folder, args):
    if args:
        # Open the work lock now, but acquire it only in cleanup. The shell's
        # reference keeps the same flock alive after the cleanup child exits.
        with publication_lock(folder) as fd, os.fdopen(open_work_lock(folder.parent), 'wb') as work:
            os.set_inheritable(fd, True)
            os.environ['THESEUS_PUBLICATION_FD'] = str(fd)
            os.set_inheritable(work.fileno(), True)
            os.environ['THESEUS_CLEANUP_FD'] = str(work.fileno())
            os.execv('/bin/bash', ['/bin/bash', str(Path(__file__).with_name('publish.sh')), *args])
    inherited_fd('THESEUS_CLEANUP_FD', folder.parent / '.released-work.lock')
    fd = inherited_fd('THESEUS_PUBLICATION_FD', folder / '.publication.lock')
    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)


if __name__ == '__main__':
    try:
        main(Path(sys.argv[1]), sys.argv[2:])
    except BlockingIOError:
        sys.exit('STOP: another publication is in progress for this landing')
    except (OSError, ValueError, KeyError) as error:
        sys.exit('STOP: cannot hold the publication lock: %s' % error)
