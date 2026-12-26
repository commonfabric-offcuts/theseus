from __future__ import annotations

from contextlib import ExitStack, contextmanager
import fcntl
import os
from pathlib import Path
import re
import shutil
import sqlite3
import time

from .authority import Authority
from .media_removal import blob_lock
from . import recovery_io as io
from .recovery_io import RecoveryError, require


MANIFEST_LIMIT = 16 * 1024 * 1024
SQLITE_COPY_TIMEOUT_SECONDS = 20.


def media_rows(db):
    rows = []
    for name, size, digest in db.execute(
        "SELECT m.blob_key,m.size_bytes,m.sha256 FROM media_intents m WHERE m.state='ready' "
        "AND NOT EXISTS (SELECT 1 FROM attachment_removals r WHERE r.media_id=m.id) ORDER BY m.blob_key"
    ):
        require(isinstance(name, str) and re.fullmatch(r'[a-zA-Z0-9_-]{1,200}', name) is not None
                and type(size) is int and 0 <= size <= 67108864
                and isinstance(digest, str) and re.fullmatch('[0-9a-f]{64}', digest) is not None,
                'BUNDLE_INVALID')
        rows.append(dict(name=name, size=size, sha256=digest))
    return rows


@contextmanager
def reading_bundle(bundle):
    """Keep a completed backup in place while an operation reads it."""
    with ExitStack() as stack:
        folder = io.canonical(str(bundle))
        try:
            fd = stack.enter_context(io.opened(folder, directory=True, code='BUNDLE_INVALID'))
        except OSError as error:
            raise RecoveryError('BUNDLE_INVALID') from error
        try:
            fcntl.flock(fd, fcntl.LOCK_SH | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise RecoveryError('BUNDLE_BUSY', retryable=True) from error
        yield


def discard(bundle, identity):
    """Discard an owned bundle while holding its directory lock."""
    folder = io.canonical(str(bundle))
    fd = os.open(folder, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        info = io.check_info(os.fstat(fd), directory=True, code='BUNDLE_INVALID')
        require(io.identity(info) == io.identity(folder.lstat()) == identity, 'BUNDLE_INVALID')
        shutil.rmtree(folder)
    finally:
        os.close(fd)


def read_manifest(bundle, *, require_writer_record=False):
    """Read a complete writer record, without hashing the database or media."""
    manifest, digest = io.read_record(Path(bundle)/'manifest.json', MANIFEST_LIMIT)
    require(set(manifest) == {'v', 'metadata', 'database', 'media'} and type(manifest['v']) is int
            and manifest['v'] == 1 and isinstance(manifest['metadata'], dict)
            and isinstance(manifest['database'], dict) and isinstance(manifest['media'], list)
            and (not require_writer_record or digest == io.digest_record(manifest)), 'BUNDLE_INVALID')
    return manifest, digest


def inspect(bundle_path, *, expected_digest=None):
    """Read/verify a completed bundle. Never opens a writable Store or changes it."""
    try:
        root = io.canonical(bundle_path)
        with reading_bundle(root):
            manifest, digest = read_manifest(root)
            require(expected_digest is None or digest == expected_digest, 'BUNDLE_INVALID')
            io.hash_file(root/'data.sqlite3', expected=manifest['database'], code='BUNDLE_INVALID')
            with io.connection(root/'data.sqlite3', code='BUNDLE_INVALID') as db:
                db.execute('BEGIN')
                require(io.metadata(db, 'BUNDLE_INVALID') == manifest['metadata'], 'BUNDLE_INVALID')
                require(media_rows(db) == manifest['media'], 'BUNDLE_INVALID')
            io.checked(root/'media', True, 'BUNDLE_INVALID')
            for row in manifest['media']:
                io.hash_file(root/'media'/row['name'], expected={k: row[k] for k in ('size', 'sha256')}, code='BUNDLE_INVALID')
            return manifest
    except RecoveryError as error:
        if error.code in ('INVALID_REQUEST', 'BUNDLE_BUSY'):
            raise
        raise RecoveryError('BUNDLE_INVALID') from error
    except (OSError, sqlite3.Error, ValueError, TypeError, KeyError, UnicodeError, RecursionError) as error:
        raise RecoveryError('BUNDLE_INVALID') from error


def backup(db_path, instance_id, *, expected_binding, bundle_path, bounded_copy=False):
    """Online SQLite snapshot plus all ready immutable media; complete marker last."""
    timings = io.Timings()
    with timings.scope():
        return _backup(db_path, instance_id, expected_binding, bundle_path, timings, bounded_copy)


def _backup(db_path, instance_id, expected_binding, bundle_path, timings, bounded_copy):
    root = io.canonical(bundle_path)
    path = io.canonical(str(db_path))
    authority = Authority(path, instance_id, expected_binding)
    require(not root.exists(), 'BUNDLE_OCCUPIED')
    io.checked(root.parent, True, 'INVALID_REQUEST')
    require(not authority.path.is_relative_to(root) and not path.is_relative_to(root), 'INVALID_REQUEST')
    bundle_identity = None
    complete = False
    discard_partial = bounded_copy
    try:
        root.mkdir(mode=0o700)
        bundle_identity = io.identity(io.checked(root, True, 'BUNDLE_INVALID'))
        (root/'media').mkdir(mode=0o700)
        target = root/'data.sqlite3'
        fd = os.open(str(target), os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        os.close(fd)
        with authority.shared() as fence, blob_lock(authority):
            with io.connection(path, code='ORIGINAL_UNAVAILABLE', require_delete=False, policy='live') as source:
                snapshot = sqlite3.connect(str(target), isolation_level=None)
                try:
                    started = time.perf_counter()
                    def progress(status, remaining, total):
                        # CPython 3.9 exposes callback result numbers, not the
                        # SQLITE_BUSY/LOCKED constants introduced later.
                        # A writer can restart the copy without a busy status.
                        elapsed = time.perf_counter() - started
                        if ((bounded_copy and elapsed >= SQLITE_COPY_TIMEOUT_SECONDS)
                                or (status in (5, 6) and elapsed >= .25)):
                            raise RecoveryError('DATABASE_BUSY', retryable=True)
                    with timings.phase('copy'):
                        # The target is private. Exclusive locking keeps SQLite
                        # from leaving shared-memory sidecars during conversion.
                        snapshot.execute('PRAGMA main.locking_mode=EXCLUSIVE')
                        source.backup(snapshot, pages=64, progress=progress, sleep=.01)
                        snapshot_at_ms = time.time_ns() // 1_000_000
                        if snapshot.execute('PRAGMA main.journal_mode=DELETE').fetchone() != ('delete',):
                            raise RecoveryError('BACKUP_UNCONFIRMED', 'The snapshot could not switch to DELETE journaling')
                finally:
                    snapshot.close()
                for suffix in ('-journal', '-wal', '-shm'):
                    if os.path.lexists(str(target) + suffix):
                        raise RecoveryError('BACKUP_UNCONFIRMED', 'The snapshot has a SQLite sidecar')
                fence.verify()
            with io.connection(target, code='BUNDLE_INVALID') as snapshot:
                snapshot.execute('BEGIN')
                metadata = io.metadata(snapshot, 'BUNDLE_INVALID')
                require(metadata['instance_id'] == instance_id and all(metadata[k] == v for k,v in expected_binding.items()),
                        'BUNDLE_INVALID')
                media = media_rows(snapshot)
            with timings.phase('copy'):
                if media:
                    media_root = Path(str(path)+'.media')
                    with io.opened(media_root, True, code='BUNDLE_INVALID'):
                        for row in media:
                            io.copy_file(media_root/row['name'], root/'media'/row['name'],
                                         {k: row[k] for k in ('size','sha256')}, clone=True, defer_full_flush=True)
            fence.verify()
        with timings.phase('verification'):
            manifest = dict(v=1, metadata=metadata, database=io.hash_file(target), media=media)
        with timings.phase('full_flush'):
            # The database and media share this destination volume. Every fallback
            # copy has already sent its data to the drive with fsync.
            io.flush_path(target)
            io.flush_path(root/'media', True)
            io.flush_path(root, True)
            io.flush_path(root.parent, True)
            # Make the completion marker visible only after its bytes are flushed.
            temporary = root/'.manifest.json.tmp'
            io.write_record(temporary, manifest, MANIFEST_LIMIT)
            os.replace(temporary, root/'manifest.json')
            io.flush_path(root, True)
        result = dict(bundle_path=str(root), bundle_digest=io.digest_record(manifest), bundle_identity=bundle_identity,
                      snapshot_at_ms=snapshot_at_ms, timings_seconds=timings.seconds)
        complete = True
        return result
    except RecoveryError as error:
        discard_partial = discard_partial or error.code == 'DATABASE_BUSY'
        raise
    except (OSError, sqlite3.Error, KeyboardInterrupt, ValueError, UnicodeError) as error:
        code = 'DATABASE_BUSY' if io.busy(error) else 'BACKUP_UNCONFIRMED'
        discard_partial = discard_partial or code == 'DATABASE_BUSY'
        raise RecoveryError(code, retryable=code == 'DATABASE_BUSY', evidence={'bundle_path': str(root)}) from error
    finally:
        if discard_partial and not complete and bundle_identity is not None:
            try:
                discard(root, bundle_identity)
            except (OSError, RecoveryError) as error:
                raise RecoveryError('BACKUP_UNCONFIRMED', 'Could not discard the partial backup',
                                    evidence={'bundle_path': str(root)}) from error
