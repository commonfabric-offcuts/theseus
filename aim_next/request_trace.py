from __future__ import annotations

"""Bounded local timing of Core SQLite requests on one explicitly selected database."""

from contextlib import contextmanager
from contextvars import ContextVar
import fcntl
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import time

from .runner_faults import busy

SETTING = 'AIM_DEV_SQLITE_TRACE'
WINDOW_SECONDS = 600
MAX_BYTES = 1024 * 1024
MAX_TRANSACTIONS = 8
_OPERATION = re.compile(r'[A-Za-z0-9_./-]{1,96}')


configuration = ContextVar('sqlite_request_trace_configuration', default=None)
_clew = ContextVar('sqlite_read_clew', default=False)


# Only this fixed vocabulary may enter the trace, irrespective of the client.
_READ_CAUSES = frozenset({
    'changes_topic', 'changes_actor', 'changes_workspace', 'sidebar_check', 'rail_view',
    'topic', 'acts', 'actors', 'topic_workspace', 'workspace_members', 'availability', 'starred',
    'dossier_move', 'open_dossiers', 'dossier_view', 'dossier_draft', 'topic_links', 'reader_writing',
    'memory', 'notebook', 'knowledge', 'knowledge_card', 'wiki_discussions', 'wiki_documents', 'wiki_photos',
    'whisper', 'reaction', 'question', 'withdrawal', 'removal', 'design', 'edit', 'edit_placement',
    'answered_in', 'yours', 'edit_session', 'discussion', 'wheelhouse',
})
_read_cause = ContextVar('sqlite_read_cause', default='other')
_foreground_work = ContextVar('sqlite_foreground_work', default=None)


@contextmanager
def read_cause(values, *, clew=False):
    cause = values[0] if len(values) == 1 and values[0] in _READ_CAUSES else 'other'
    token = _read_cause.set(cause)
    page = _clew.set(clew)
    try:
        yield
    finally:
        _clew.reset(page)
        _read_cause.reset(token)


def connect(connector, operation, path, *args, **kwargs):
    setting = os.environ.get(SETTING)
    if not setting:
        return connector(path, *args, **kwargs)
    destination = output_path(Path(path).absolute(), operation, setting)
    if destination is None:
        return connector(path, *args, **kwargs)
    token = configuration.set((destination, operation))
    try:
        return connector(path, *args, **kwargs)
    finally:
        configuration.reset(token)


def output_path(path, operation, setting):
    start, _, selected = setting.partition(':')
    if selected != str(path) or not re.fullmatch(r'[0-9]{10}', start):
        return None
    if not _OPERATION.fullmatch(operation) or not _window_open(int(start)):
        return None
    return path.with_name(f'{path.name}.request-trace-{start}.jsonl'), int(start)


def foreground_destination(path):
    setting = os.environ.get(SETTING)
    if setting and path is not None:
        return output_path(Path(path).absolute(), 'foreground_admission', setting)
    return None


class ForegroundSlot:
    """A slot state that can change while another thread samples arrival.

    Only the current state is retained by admission. An in-flight sample
    follows any concurrent changes up to its original clock reading. Links
    point forward so finished samples and old holders can be reclaimed.
    """

    def __init__(self, work=None):
        self.work, self.change = work, None

    def replace(self, at, work):
        successor = ForegroundSlot(work)
        self.change = (at, successor)
        return successor

    def holder_at(self, arrived):
        slot = self
        while slot.change is not None and slot.change[0] <= arrived:
            slot = slot.change[1]
        return slot.work


class ForegroundWork:
    """A slot holder's kind and write acquisition interval, shared with waiters."""

    def __init__(self, kind, clock):
        self.kind, self.clock = kind, clock
        self.write_wait = None

    @contextmanager
    def waiting_for_write(self):
        started = self.clock()
        self.write_wait = (started, None)
        try:
            yield
        finally:
            self.write_wait = (started, self.clock())


class ForegroundRead:
    """One HTTP caller, including callers that only join a shared Store read."""

    def __init__(self, destination, work, slot, arrived, deadline):
        self.destination, self.work, self.slot = destination, work, slot
        self.holder = None
        self.arrived, self.deadline = arrived, deadline
        self.ended = self.withdrawn = None
        self.immediate = False

    def resolve_holder(self):
        if self.slot is not None:
            self.holder = self.slot.holder_at(self.arrived)
            self.slot = None

    @contextmanager
    def observe(self):
        token = _foreground_work.set(self.work)
        try:
            yield
        finally:
            _foreground_work.reset(token)
            self.publish()

    def observe_disconnect(self, disconnected):
        gone = disconnected()
        if gone and self.withdrawn is None:
            self.withdrawn = self.work.clock()
        return gone

    def publish(self):
        if self.ended is None:
            return
        end = min(self.ended, self.deadline)
        if self.withdrawn is not None:
            end = min(end, self.withdrawn)
        wait = self.holder.write_wait if self.holder is not None else None
        overlap = 0
        if wait is not None:
            start, stop = wait
            overlap = (end if stop is None else min(end, stop)) - max(self.arrived, start)
        own = self.work.write_wait
        _append(self.destination, {
            'operation': 'foreground_admission',
            'request_kind': self.work.kind,
            'holder_kind': self.holder.kind if self.holder is not None else None,
            'queue_wait_ms': 0 if self.immediate else _milliseconds(end - self.arrived),
            'holder_write_wait_overlap_ms': _milliseconds(overlap),
            'write_lock_wait_ms': _milliseconds(own[1] - own[0]) if own is not None else 0,
        })


def _milliseconds(seconds):
    return round(max(0, seconds) * 1000, 3)


def _window_open(start):
    return start <= time.time() < start + WINDOW_SECONDS


def _append(destination, record):
    path, start = destination
    if not _window_open(start):
        return
    # One shared read can have several HTTP callers. Classify each trace
    # in the caller's context, without changing admission or the sharing key.
    if _clew.get():
        record = dict(record, page='clew')
    data = (json.dumps(record, separators=(',', ':')) + '\n').encode('ascii')
    flags = os.O_WRONLY | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK
    try:
        descriptor = os.open(path, flags, 0o600)
        try:
            metadata = os.fstat(descriptor)
            if (not stat.S_ISREG(metadata.st_mode) or metadata.st_nlink != 1
                    or metadata.st_uid != os.getuid() or metadata.st_mode & 0o077):
                return
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
            size = os.fstat(descriptor).st_size
            if size + len(data) <= MAX_BYTES and _window_open(start):
                if os.write(descriptor, data) != len(data):
                    os.ftruncate(descriptor, size)
        finally:
            os.close(descriptor)
    except OSError:
        # A full or unavailable trace can never reject a Core operation.
        pass


def _failure(error):
    return 'busy' if busy(error) else 'error'


class Connection(sqlite3.Connection):
    # An interruption during start_trace must still allow close().
    _trace = _span = None

    def start_trace(self, destination, operation, clock_ns):
        self._destination = destination
        self._trace = {'operation': operation, 'pid': os.getpid(),
                       'connect_at_ns': clock_ns, 'transactions': []}
        if operation.startswith('view/'):
            self._trace['read_cause'] = _read_cause.get()
        self._span = None

    def execute(self, sql, parameters=()):
        if sql in ('BEGIN', 'BEGIN IMMEDIATE'):
            return self._begin(sql, parameters)
        if (self._span is not None and self._span['mode'] == 'deferred'
                and 'first_statement' not in self._span):
            started = time.time_ns()
            clock = time.monotonic_ns()
            outcome = 'ok'
            try:
                return super().execute(sql, parameters)
            except sqlite3.Error as error:
                outcome = _failure(error)
                raise
            finally:
                self._span['first_statement'] = dict(at_ns=started, duration_ns=time.monotonic_ns() - clock,
                                                     result=outcome)
        return super().execute(sql, parameters)

    def _begin(self, sql, parameters):
        if len(self._trace['transactions']) >= MAX_TRANSACTIONS or self._span is not None:
            return super().execute(sql, parameters)
        mode = 'immediate' if sql == 'BEGIN IMMEDIATE' else 'deferred'
        span = {'mode': mode, 'begin_at_ns': time.time_ns()}
        clock = time.monotonic_ns()
        self._trace['transactions'].append(span)
        work = _foreground_work.get() if mode == 'immediate' and self._trace['operation'].startswith('view/') else None
        try:
            if work is None:
                result = super().execute(sql, parameters)
            else:
                with work.waiting_for_write():
                    result = super().execute(sql, parameters)
        except sqlite3.Error as error:
            span.update(result='begin_' + _failure(error), end_at_ns=time.time_ns())
            raise
        else:
            self._span = span
            return result
        finally:
            self._began = time.monotonic_ns()
            span['begin_wait_ns'] = self._began - clock

    def commit(self):
        if self._span is None:
            return super().commit()
        self._span['commit_at_ns'] = time.time_ns()
        clock = time.monotonic_ns()
        span = self._span
        span['before_commit_ns'] = clock - self._began
        try:
            result = super().commit()
        except sqlite3.Error as error:
            span['commit_result'] = _failure(error)
            raise
        else:
            span['commit_result'] = 'ok'
            self._end('committed')
            return result
        finally:
            span['commit_duration_ns'] = time.monotonic_ns() - clock

    def rollback(self):
        result = super().rollback()
        self._end('rolled_back')
        return result

    def _end(self, result):
        if self._span is not None:
            self._span.update(end_at_ns=time.time_ns(), duration_ns=time.monotonic_ns() - self._began,
                              result=result)
            self._span = None

    def close(self):
        # Flush only after SQLite has released the transaction, including read
        # transactions whose Core caller releases its snapshot by closing.
        result = super().close()
        if self._trace is not None:
            self._end('closed')
            self._trace['closed_ns'] = time.time_ns()
            _append(self._destination, self._trace)
            self._trace = None
        return result
