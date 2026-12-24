from __future__ import annotations

"""Load the reviewed native binding before Core or a tool imports sqlite3.

A runtime belongs to a directory of source roots (including runner-sources).
Never search PATH, an environment variable or the Python module path for it.
"""

import hashlib
import importlib.util
import os
from pathlib import Path
import stat
import sys

DIRECTORY = ".theseus-sqlite"
FILENAME = "_sqlite3.cpython-39-darwin.so"
SHA256 = "3d5d295019f1c9286c07136fccf3115a655ca976a65aa255a897892230de14a2"
SOURCE_ID = "2026-07-24 19:02:57 bf7c7f30031888f4e796e429ab3978879485813aaca6f641c7b33e4e09459bcc"


def check_owned(path, kind):
    info = path.lstat()
    if not kind(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o022:
        raise RuntimeError(f"SQLite runtime requires an owned, protected path: {path}")


def check_binary(binary):
    check_owned(binary, stat.S_ISREG)
    if hashlib.sha256(binary.read_bytes()).hexdigest() != SHA256:
        raise RuntimeError("SQLite runtime does not match the reviewed build")


def installed(parent):
    directory = parent / DIRECTORY
    try:
        directory.lstat()
    except FileNotFoundError:
        return None  # Unmanaged source checkout.
    check_owned(parent, stat.S_ISDIR)
    check_owned(directory, stat.S_ISDIR)
    binary = directory / FILENAME
    check_binary(binary)
    return binary


def load(binary):
    if binary is not None:
        if sys.implementation.name != "cpython" or sys.version_info[:3] != (3, 9, 6) or sys.platform != "darwin":
            raise RuntimeError("The guarded SQLite binding requires macOS CPython 3.9.6")
        if "_sqlite3" in sys.modules or "sqlite3" in sys.modules:
            raise RuntimeError("SQLite was imported before the guarded runtime")
        spec = importlib.util.spec_from_file_location("_sqlite3", binary)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        sys.modules["_sqlite3"] = module
    import sqlite3
    if binary is not None:
        db = sqlite3.connect(":memory:")
        try:
            if db.execute("SELECT sqlite_source_id()").fetchone() != (SOURCE_ID,):
                raise RuntimeError("Unexpected SQLite source ID")
        finally:
            db.close()
    return sqlite3


BINARY = installed(Path(__file__).resolve().parents[2])
sqlite3 = load(BINARY)
