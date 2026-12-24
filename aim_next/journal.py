from __future__ import annotations

"""SQLite journal policy. Only a new file or a stopped operator may change modes."""

import sqlite3

from .contract import StoreError


def preferred():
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
