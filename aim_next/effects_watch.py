from __future__ import annotations

from contextlib import contextmanager
import errno
import math
import os
from pathlib import Path
import select
import signal
import stat
import sys

from . import journal


# Darwin's SDK value; Python 3.9 does not export this open(2) flag.
O_EVTONLY = 0x00008000


def _stamp(info):
    # macOS can update provenance when another process opens the file.
    # That changes ctime, but not the data or Core's post-commit mtime hint.
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns


def _vnode(fd, *, data=False):
    notes = select.KQ_NOTE_WRITE | select.KQ_NOTE_DELETE | select.KQ_NOTE_RENAME | select.KQ_NOTE_REVOKE
    if data:
        notes |= select.KQ_NOTE_ATTRIB
    return select.kevent(fd, filter=select.KQ_FILTER_VNODE,
                         flags=select.KQ_EV_ADD | select.KQ_EV_ENABLE | select.KQ_EV_CLEAR, fflags=notes)


class WatchError(Exception):
    """A fixed refusal: never follow or silently reopen a watched database."""


class WatchStopped(Exception):
    """A stop signal that ended a stoppable section, such as a blocked write."""


class NativeWatch:
    """One database descriptor and one wait for vnode and stop signals.

    In WAL mode the parent directory reports journal creation. The WAL
    vnode is transient, unlike the database and the authority anchor.
    Companion files (such as the authority anchor) are watched too: any event
    on one is reported as dirty, so the caller reads and checks its binding,
    and a companion that is replaced or removed sets companion_moved.

    The caller must finish every SQLite connection's cleanup before close().
    Event/identity failure leaves the descriptor open for that ordering.
    """

    def __init__(self, path, companions=(), signals=True):
        self.path = Path(path)
        self.fd = None
        self.queue = None
        self.directory_fd = None
        self.wal_fd = None
        self.stopped = False
        # Stop signals seen; a hosting runner escalates its children's stop on the second and third.
        self.stop_count = 0
        self.readers = set()
        self.writers = set()
        self.processes = set()
        self.stoppable_depth = 0
        self.companion_moved = False
        self.companion_fds = []
        self.original_signals = {}
        try:
            if sys.platform != 'darwin' or not hasattr(select, 'kqueue') or not self.path.is_absolute():
                raise WatchError('watch_unavailable')
            # A watch off the main thread (the server's live feed) cannot take
            # signals; its owner stops it through a watched descriptor instead.
            for number in (signal.SIGINT, signal.SIGTERM) if signals else ():
                original = signal.getsignal(number)
                signal.signal(number, self._stop_signal)
                self.original_signals[number] = original
            self.fd = os.open(self.path, O_EVTONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
            os.set_inheritable(self.fd, False)
            info = os.fstat(self.fd)
            self.identity = (info.st_dev, info.st_ino)
            self._stamps = {self.fd: _stamp(info)}
            self.verify()
            for companion in companions:
                if not Path(companion).is_absolute():
                    raise WatchError('watch_unavailable')
                self.companion_fds.append(os.open(str(companion), O_EVTONLY | os.O_NOFOLLOW | os.O_CLOEXEC))
            if journal.preferred() == 'wal':
                self.directory_fd = os.open(self.path.parent, O_EVTONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
            self.queue = select.kqueue()
            self.queue.control([
                _vnode(self.fd, data=True),
                *[_vnode(fd) for fd in [self.directory_fd] + self.companion_fds if fd is not None],
                *[select.kevent(number, filter=select.KQ_FILTER_SIGNAL,
                    flags=select.KQ_EV_ADD | select.KQ_EV_ENABLE | select.KQ_EV_CLEAR)
                  for number in self.original_signals]], 0, 0)
            if self.directory_fd is not None:
                self._follow_wal()
        except (OSError, ValueError, AttributeError, WatchError) as error:
            self.close()
            raise WatchError('watch_unavailable') from error

    def _follow_wal(self):
        # The directory filter is already armed. Another create/delete while
        # attaching will wake the next wait. Never open the shared-memory
        # file, which carries SQLite's process-wide POSIX locks.
        name = self.path.name + '-wal'
        had_wal = self.wal_fd is not None
        if had_wal:
            previous = os.fstat(self.wal_fd)
            try:
                current = os.stat(name, dir_fd=self.directory_fd, follow_symlinks=False)
            except FileNotFoundError:
                current = None
            if current is not None and os.path.samestat(previous, current):
                return False
            old, self.wal_fd = self.wal_fd, None
            del self._stamps[old]
            os.close(old)
        try:
            self.wal_fd = os.open(name, O_EVTONLY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=self.directory_fd)
        except FileNotFoundError:
            return had_wal
        if not stat.S_ISREG(os.fstat(self.wal_fd).st_mode):
            raise WatchError('watch_unavailable')
        self.queue.control([_vnode(self.wal_fd, data=True)], 0, 0)
        # A read can itself create an empty WAL. A replacement still matters
        # even if only the directory event made it into this batch.
        info = os.fstat(self.wal_fd)
        self._stamps[self.wal_fd] = _stamp(info)
        return had_wal or info.st_size > 0

    def _data_changed(self, event):
        try:
            current = _stamp(os.fstat(event.ident))
        except OSError as error:
            raise WatchError('watch_wait_failed') from error
        previous = self._stamps[event.ident]
        self._stamps[event.ident] = current
        # Never suppress a write coalesced with an attribute notification,
        # even if the writer restored the previous timestamp and size.
        return event.fflags != select.KQ_NOTE_ATTRIB or current != previous

    def _stop_signal(self, number, frame):
        self.stopped = True
        if self.stoppable_depth:
            # A system call this interrupts (a write to a full pipe) ends
            # with this exception instead of being resumed.
            raise WatchStopped()

    @contextmanager
    def stoppable(self):
        """A section, such as output that may block, that a stop signal ends with WatchStopped."""
        self.stoppable_depth += 1
        try:
            # Marked first, then checked: a signal before the mark is seen here.
            if self.stopped:
                raise WatchStopped()
            yield
        finally:
            self.stoppable_depth -= 1

    def watch_reader(self, fd):
        """Report this descriptor (a child's stdout) in `readable` whenever it has data or reached EOF."""
        self.queue.control([select.kevent(fd, filter=select.KQ_FILTER_READ,
                                          flags=select.KQ_EV_ADD | select.KQ_EV_ENABLE)], 0, 0)
        self.readers.add(fd)

    def unwatch_reader(self, fd):
        """Stop reporting fd; call before closing it. Closing a descriptor also removes its filter."""
        if fd in self.readers:
            self.readers.discard(fd)
            self.queue.control([select.kevent(fd, filter=select.KQ_FILTER_READ, flags=select.KQ_EV_DELETE)], 0, 0)

    def watch_writer(self, fd):
        """Report this descriptor (a child's stdin) in `writable` while it has room for more input."""
        self.queue.control([select.kevent(fd, filter=select.KQ_FILTER_WRITE,
                                          flags=select.KQ_EV_ADD | select.KQ_EV_ENABLE)], 0, 0)
        self.writers.add(fd)

    def unwatch_writer(self, fd):
        """Stop reporting fd; call before closing it."""
        if fd in self.writers:
            self.writers.discard(fd)
            if self.queue is not None:
                self.queue.control([select.kevent(fd, filter=select.KQ_FILTER_WRITE, flags=select.KQ_EV_DELETE)], 0, 0)

    def watch_process(self, pid):
        """Report this un-reaped child in `exited` once it exits; False if it has already exited."""
        try:
            self.queue.control([select.kevent(pid, filter=select.KQ_FILTER_PROC,
                                              flags=select.KQ_EV_ADD | select.KQ_EV_ENABLE | select.KQ_EV_ONESHOT,
                                              fflags=select.KQ_NOTE_EXIT)], 0, 0)
        except OSError as error:
            # An exited child that is not yet reaped refuses registration.
            if error.errno == errno.ESRCH:
                return False
            raise WatchError('watch_unavailable') from error
        self.processes.add(pid)
        return True

    def verify(self):
        try:
            current = self.path.lstat()
            opened = os.fstat(self.fd)
            if (not stat.S_ISREG(current.st_mode) or not stat.S_ISREG(opened.st_mode)
                    or (current.st_dev, current.st_ino) != self.identity
                    or (opened.st_dev, opened.st_ino) != self.identity):
                raise WatchError('watch_identity_changed')
        except OSError as error:
            raise WatchError('watch_identity_changed') from error

    def wait(self, timeout):
        """Wait for a database write, a stop signal, child output or a child exit; None waits with no timer."""
        if timeout is not None and (not isinstance(timeout, (int, float)) or not math.isfinite(timeout) or not 0 <= timeout <= 60):
            raise WatchError('invalid_wait')
        self.verify()
        try:
            events = self.queue.control(None, 64, 0 if self.stopped and not (self.readers or self.processes) else timeout)
        except InterruptedError:
            events = []
        except OSError as error:
            raise WatchError('watch_wait_failed') from error
        dirty = refresh = False
        readable, writable, exited = [], [], []
        for event in events:
            if event.flags & select.KQ_EV_ERROR:
                raise WatchError('watch_wait_failed')
            if event.filter == select.KQ_FILTER_SIGNAL:
                self.stopped = True
                self.stop_count += max(1, event.data)
            elif event.filter == select.KQ_FILTER_READ:
                readable.append(event.ident)
            elif event.filter == select.KQ_FILTER_WRITE:
                writable.append(event.ident)
            elif event.filter == select.KQ_FILTER_PROC:
                if event.fflags & select.KQ_NOTE_EXIT:
                    self.processes.discard(event.ident)
                    exited.append(event.ident)
            if event.filter != select.KQ_FILTER_VNODE:
                continue
            moved = event.fflags & (select.KQ_NOTE_DELETE | select.KQ_NOTE_RENAME | select.KQ_NOTE_REVOKE)
            if event.ident == self.directory_fd:
                if moved:
                    raise WatchError('watch_identity_changed')
                refresh = True
            elif event.ident == self.wal_fd and moved:
                refresh = dirty = True
            elif event.ident in self.companion_fds:
                dirty = True
                if moved:
                    self.companion_moved = True
            else:
                if moved:
                    raise WatchError('watch_identity_changed')
                dirty = self._data_changed(event) or dirty
        self.verify()
        if refresh:
            try:
                dirty = self._follow_wal() or dirty
            except OSError as error:
                raise WatchError('watch_wait_failed') from error
        return dict(dirty=dirty, stop=self.stopped, readable=readable, writable=writable, exited=exited)

    def close(self):
        error = None
        if self.queue is not None:
            try:
                self.queue.close()
            except OSError as caught:
                error = caught
            self.queue = None
        for fd in [self.fd, self.directory_fd, self.wal_fd] + self.companion_fds:
            if fd is None:
                continue
            try:
                os.close(fd)
            except OSError as caught:
                error = error or caught
        self.fd = self.directory_fd = self.wal_fd = None
        self.companion_fds = []
        for number, original in self.original_signals.items():
            signal.signal(number, original)
        self.original_signals.clear()
        if error is not None:
            raise WatchError('watch_close_unconfirmed') from error

    def __enter__(self):
        return self

    def __exit__(self, *unused):
        self.close()
