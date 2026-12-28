"""Exclusive SQLite checkouts for HTTP reads. Neither a Store nor an answer is cached."""
from __future__ import annotations

from contextlib import contextmanager
from contextvars import ContextVar
import os
import sqlite3
import threading
import weakref

from .contract import StoreError


current = ContextVar('http_read_connections', default=None)
_lock = threading.Lock()
_pools = weakref.WeakSet()


class Connection(sqlite3.Connection):
    """Only the pool makes cross-thread connections, and hands them out singly."""

    owner = None

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._cursors = weakref.WeakSet()
        self._request_function = False

    def cursor(self, *args, **kwargs):
        cursor = super().cursor(*args, **kwargs)
        self._cursors.add(cursor)
        return cursor

    # sqlite3's shortcuts bypass a Python override of cursor().
    def execute(self, *args):
        return self.cursor().execute(*args)

    def executemany(self, *args):
        return self.cursor().executemany(*args)

    def executescript(self, *args):
        return self.cursor().executescript(*args)

    def create_function(self, *args, **kwargs):
        # The permanent functions are installed before checkout. A search
        # may capture a query in a closure, even on an interrupted statement.
        if self.owner is not None:
            self._request_function = True
        return super().create_function(*args, **kwargs)

    def reset(self):
        self.set_progress_handler(None, 0)
        # ROLLBACK alone leaves a partially stepped SELECT on its old snapshot.
        for cursor in list(self._cursors):
            cursor.close()
        self._cursors.clear()
        # Another connection can change ancestry without advancing either
        # commit_seq or this handle's total_changes. No maps cross requests.
        self.clear_dossier_author()
        if self.in_transaction:
            self.rollback()
        return not self.in_transaction and self.isolation_level is None and not self._request_function


class Pool:
    """One bounded idle list for a server and its companion listeners."""

    def __init__(self):
        self._pid = os.getpid()
        self._idle = []
        self.idle_limit = 4
        self._key = None
        self._closed = False
        with _lock:
            _pools.add(self)

    @contextmanager
    def serving(self):
        token = current.set(self if self._pid == os.getpid() else None)
        try:
            yield
        finally:
            current.reset(token)

    def _drain(self):
        while self._idle:
            self._idle.pop().close()

    def close(self):
        with _lock:
            self._closed = True
            self._drain()

    def checkout(self, opener, path, fence, busy_ms, mode):
        # Called only inside a newly acquired shared authority fence.
        record = fence.record
        key = path, record['authority_id'], record['epoch'], record['db_device'], record['db_inode'], mode
        with _lock:
            if self._closed or self._pid != os.getpid():
                raise StoreError('The HTTP read pool is no longer active')
            if key != self._key:
                self._drain()
                self._key = key
            db = self._idle.pop() if self._idle else None
        if db is None:
            db, runtime = opener(path, busy_ms=busy_ms, fence=fence, pooled=True)
            db.runtime = runtime
            db.key = key
        else:
            try:
                fence.verify_database(path)
                if db.in_transaction or db.isolation_level is not None:
                    raise StoreError('A read connection still has a transaction')
                db.execute('PRAGMA busy_timeout=%d' % busy_ms)
                if db.execute('PRAGMA busy_timeout').fetchone()[0] != busy_ms:
                    raise StoreError('The selected read lock wait is not active')
            except BaseException:
                db.close()
                raise
        db.owner = self
        return db, dict(db.runtime, busy_timeout=busy_ms)

    def release(self, db, clean):
        returned = False
        try:
            if clean and db.reset():
                with _lock:
                    if not self._closed and db.key == self._key and len(self._idle) < self.idle_limit:
                        db.owner = None
                        self._idle.append(db)
                        returned = True
        finally:
            if not returned:
                db.owner = None
                db.close()


def finish(db, clean, *, opening=False):
    if isinstance(db, Connection):
        db.owner.release(db, clean)
    else:
        # Direct, traced and CLI connections retain their original lifetime.
        try:
            if not opening and db.in_transaction:
                db.rollback()
        finally:
            db.close()


def _before_fork():
    # Close idle handles in the parent. Never call SQLite on them in a child.
    _lock.acquire()
    for pool in list(_pools):
        pool._drain()


def _after_fork():
    current.set(None)
    _pools.clear()
    _lock.release()


if hasattr(os, 'register_at_fork'):
    os.register_at_fork(before=_before_fork, after_in_parent=_lock.release, after_in_child=_after_fork)
