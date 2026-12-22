"""Pass deploy intent to an already-running process without changing TERM.

Deploy and the runner are separate processes. A POSIX record lock belongs to
the deploy process and expires on close or process death. The empty sidecar is
never read as state. A different database or runner PID has a different lock.
"""

from contextlib import contextmanager
import errno
import fcntl
import os


def _path(database):
    return database.with_name("." + database.name + ".release-stop.lock")


@contextmanager
def planned(database, runner_pid):
    """Hold the byte for the captured runner from before TERM through exit."""
    fd = os.open(_path(database), os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    try:
        fcntl.lockf(fd, fcntl.LOCK_EX | fcntl.LOCK_NB, 1, runner_pid)
        yield
    finally:
        os.close(fd)


def reason(database):
    """Only a conflicting deploy lock can extend the ordinary stop grace."""
    try:
        fd = os.open(_path(database), os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except OSError:
        return None
    try:
        fcntl.lockf(fd, fcntl.LOCK_SH | fcntl.LOCK_NB, 1, os.getpid())
    except OSError as error:
        if error.errno in (errno.EACCES, errno.EAGAIN):
            return "release"
    finally:
        os.close(fd)
    return None
