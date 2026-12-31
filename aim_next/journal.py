from __future__ import annotations

"""SQLite journal policy. Only a new file or a stopped operator may change modes."""

import os
import sqlite3

from . import sqlite_runtime
from .contract import StoreError


def preferred():
    # BINARY is set only for the pinned installation. Importing Core also
    # checks its ABI and source ID before this module can open a database.
    if sqlite_runtime.BINARY is None:
        return 'delete'
    # https://sqlite.org/wal.html#the_wal_reset_bug. A vendor may ship an
    # earlier version with an unpublished backport. Never assume that it did.
    version = sqlite3.sqlite_version_info
    fixed = version >= (3, 51, 3) or version in ((3, 50, 7), (3, 44, 6))
    return 'wal' if fixed else 'delete'


def select(db, mode):
    """Change an isolated, validated file outside a transaction and confirm the result."""
    if mode not in ('delete', 'wal') or (mode == 'wal' and preferred() != 'wal'):
        raise StoreError('SQLite does not support the selected journal safely')
    if db.execute('PRAGMA journal_mode=' + mode).fetchone()[0] != mode:
        raise StoreError('SQLite journal selection could not be confirmed')


def commit(db, path):
    """Give native observers a second hint after SQLite publishes its WAL index.

    A vnode write can precede commit visibility by the entire disk flush.
    Readers can still see the old snapshot then. Touch only the transient
    WAL and never open/close another handle on a SQLite lock file. A missed
    advisory hint cannot change a transaction's result.
    """
    try:
        db.commit()
    finally:
        if preferred() == 'wal':
            try:
                os.utime(str(path) + '-wal', follow_symlinks=False)
            except OSError:
                # The WAL may already have been checkpointed and removed.
                # Its deletion and main-file writes are also native hints.
                pass
