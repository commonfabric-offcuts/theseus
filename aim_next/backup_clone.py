"""Short-lived, same-volume WAL snapshot for the two release writers."""
from __future__ import annotations

from contextlib import closing, contextmanager
import ctypes
import fcntl
import hashlib
import os
from pathlib import Path
import shutil
import sqlite3
import struct
import sys
import tempfile

from . import recovery_io as io
from .recovery_io import require


def _clone(source, dest):
    # Do not open and close another descriptor on the live DB or shared
    # memory. On POSIX that would release SQLite's process-wide locks.
    before = io.checked(source, code='ORIGINAL_UNAVAILABLE')
    try:
        clonefile = ctypes.CDLL(None, use_errno=True).clonefile
    except AttributeError:
        return False
    clonefile.argtypes = (ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint32)
    clonefile.restype = ctypes.c_int
    # CLONE_NOFOLLOW | CLONE_NOOWNERCOPY. No byte-copy fallback on this volume.
    if clonefile(os.fsencode(source), os.fsencode(dest), 1 | 2):
        return False
    copied = io.checked(dest, code='BACKUP_UNCONFIRMED')
    require(io.identity(before) == io.identity(io.checked(source, code='ORIGINAL_UNAVAILABLE'))
            and before.st_dev == copied.st_dev and before.st_ino != copied.st_ino, 'BACKUP_UNCONFIRMED')
    return True


def _index(path, dest):
    # https://sqlite.org/walformat.html#the_wal_index_header
    # A commit frame can reach disk before the commit is visible to readers.
    # Use the two published index headers, never WAL file length or mtime.
    if not _clone(Path(str(path) + '-shm'), dest):
        return None
    with io.opened(dest) as fd:
        raw = os.read(fd, 96)
    if (len(raw) != 96 or raw[:48] != raw[48:] or raw[12] != 1
            or struct.unpack_from('=I', raw)[0] != 3007000):
        return None
    return raw[:48]


@contextmanager
def staging(path, enabled):
    if not enabled or sys.platform != 'darwin' or not hasattr(fcntl, 'F_NOCACHE'):
        yield None
        return
    # An unavailable optimization leaves the regular SQLite path intact.
    try:
        folder = Path(tempfile.mkdtemp(prefix='.backup-', dir=path.parent))
    except OSError:
        yield None
        return
    try:
        io.checked(folder, True, 'BACKUP_UNCONFIRMED')
        before = _index(path, folder / 'before')
        yield (folder, before) if before else None
    finally:
        shutil.rmtree(folder)


def capture(path, stage):
    """Bracket the read pin and replay only the committed prefix it saw."""
    folder, before = stage
    if _index(path, folder / 'after') != before:
        return None
    page, frames, pages, check1, check2 = struct.unpack_from('=HIIII', before, 14)
    page = 65536 if page == 1 else page
    if frames and (page < 512 or page > 65536 or page & (page - 1)):
        return None
    length = 32 + frames * (page + 24)
    if shutil.disk_usage(folder).free < 50_000_000_000 + length:
        return None
    private = folder / 'snapshot'
    wal = folder / 'snapshot-wal'
    if not _clone(path, private) or not _clone(Path(str(path) + '-wal'), wal):
        return None
    with io.opened(wal, write=True) as fd:
        if frames:
            # A fully checkpointed WAL can be reused. Check generation,
            # final frame and commit size before cutting off any later writes.
            tail = os.pread(fd, 24, length - page - 24)
            if (os.pread(fd, 8, 16) != before[32:40] or not pages or
                    tail[4:] != struct.pack('>I', pages) + before[32:40] + struct.pack('>II', check1, check2)):
                return None
        os.ftruncate(fd, length if frames else 0)
    # SQLite reconstructs its own index and checks every WAL frame. A torn
    # tail or an earlier invalid frame must never silently select an older pin.
    with closing(sqlite3.connect(str(private), isolation_level=None)) as db:
        db.execute('PRAGMA main.locking_mode=EXCLUSIVE')
        db.execute('PRAGMA main.schema_version').fetchone()
        if db.execute('PRAGMA main.wal_checkpoint(PASSIVE)').fetchone() != (0, frames, frames):
            return None
        require(db.execute('PRAGMA main.journal_mode=DELETE').fetchone() == ('delete',), 'BACKUP_UNCONFIRMED')
    return private


def scan(path, *, writer=None, tick=None):
    """Hash in order with at most one 1 MiB read ahead and one write in flight."""
    from concurrent.futures import ThreadPoolExecutor

    code = 'BUNDLE_INVALID' if writer is None else 'BACKUP_UNCONFIRMED'
    with io.opened(path, code=code) as reader:
        require(fcntl.fcntl(reader, fcntl.F_NOCACHE, 1) == 0, code)
        before = io.facts(os.fstat(reader))
        digest = hashlib.sha256()
        size = 0
        # Join workers before closing either descriptor, even on timeout.
        with ThreadPoolExecutor(max_workers=1 if writer is None else 2) as pool:
            pending = pool.submit(os.read, reader, 1024 * 1024)
            while chunk := pending.result():
                size += len(chunk)
                require(size <= before['size'], code)
                pending = pool.submit(os.read, reader, 1024 * 1024)
                if writer is None:
                    digest.update(chunk)
                    continue
                hashed = pool.submit(digest.update, chunk)
                remaining = memoryview(chunk)
                while remaining:
                    count = os.write(writer, remaining)
                    require(count > 0, code)
                    remaining = remaining[count:]
                    tick()
                hashed.result()
        require(io.facts(os.fstat(reader)) == before and size == before['size'], code)
    return {'size': size, 'sha256': digest.hexdigest()}


def stream(private, target, tick):
    """Write and hash once. Keep both sides out of the normal file cache."""
    writer = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        info = io.check_info(os.fstat(writer), code='BACKUP_UNCONFIRMED')
        require(fcntl.fcntl(writer, fcntl.F_NOCACHE, 1) == 0, 'BACKUP_UNCONFIRMED')
        result = scan(private, writer=writer, tick=tick)
        os.fsync(writer)
        tick()
        require(result['size'] == os.fstat(writer).st_size
                and io.identity(info) == io.identity(io.checked(target)), 'BACKUP_UNCONFIRMED')
        return result
    finally:
        os.close(writer)
