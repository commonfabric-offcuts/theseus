from __future__ import annotations

from contextlib import ExitStack, contextmanager
import fcntl
import os
from pathlib import Path
import re
import shutil
import sqlite3
import time

from . import backup_clone
from .authority import Authority
from .media_removal import blob_lock
from . import recovery_io as io
from .recovery_io import RecoveryError, require


MANIFEST_LIMIT = 16 * 1024 * 1024
SQLITE_COPY_TIMEOUT_SECONDS = 20.
SQLITE_BUSY_STREAK_SECONDS = 5.


class _CopyProgress:
    """Bound observed contention independently of the optional wall deadline."""

    def __init__(self, root, bounded):
        self.root = root
        self.bounded = bounded
        self.started = None
        self.remaining = self.min_remaining = None
        self.repeated = False
        self.stall_since = None
        self.busy = False
        self.copy_seconds = self.busy_seconds = self.stall_seconds = 0.
        self.busy_callbacks = self.stalled_steps = 0

    def tick(self):
        self._sample()
        if self.bounded and self.copy_seconds >= SQLITE_COPY_TIMEOUT_SECONDS:
            raise self.busy_error()

    def copy(self, source, snapshot):
        if self.started is None:
            self.started = time.perf_counter()
        try:
            source.backup(snapshot, pages=64, progress=self, sleep=.01)
            self.copy_seconds = time.perf_counter() - self.started
        except sqlite3.Error:
            self._sample()
            raise

    def _sample(self):
        # Charge the interval *after* a stalled callback, including the wait
        # until the next successful step. A late first BUSY starts at zero.
        elapsed = time.perf_counter() - self.started
        if self.busy:
            self.busy_seconds += elapsed - self.copy_seconds
        elif self.repeated:
            self.stall_seconds += elapsed - self.copy_seconds
        self.copy_seconds = elapsed

    def __call__(self, status, remaining, total):
        self._sample()
        # CPython 3.9 lacks SQLITE_BUSY/LOCKED constants. These steps can
        # report stale counts, so use only SQLITE_OK to track page progress.
        self.busy = status in (5, 6)
        self.repeated = status == 0 and self.min_remaining is not None and remaining >= self.min_remaining
        if self.busy:
            self.busy_callbacks += 1
        elif self.repeated:
            self.stalled_steps += 1

        # Deploy keeps its wall deadline on every callback. SQLITE_DONE needs
        # no more retries, even if the final step crossed a contention limit.
        if self.bounded and self.copy_seconds >= SQLITE_COPY_TIMEOUT_SECONDS:
            raise self.busy_error()
        if status == 101:
            return
        if (self.busy_seconds + self.stall_seconds >= SQLITE_COPY_TIMEOUT_SECONDS
                or (self.stall_since is not None
                    and self.copy_seconds - self.stall_since >= SQLITE_BUSY_STREAK_SECONDS)):
            raise self.busy_error()

        # A restarted pass can advance locally while re-copying old pages.
        # Only the cumulative budget charges that work until a new minimum.
        stalled = status == 0 and self.remaining is not None and remaining >= self.remaining
        if (self.busy or stalled) and self.stall_since is None:
            self.stall_since = self.copy_seconds
        if status == 0:
            previous = total if self.remaining is None else self.remaining
            if remaining < previous:
                self.stall_since = None
            self.remaining = remaining
            if not self.repeated:
                self.min_remaining = remaining

    def telemetry(self):
        return dict(copy_seconds=self.copy_seconds, busy_seconds=self.busy_seconds,
                    busy_callbacks=self.busy_callbacks, stall_seconds=self.stall_seconds,
                    stalled_steps=self.stalled_steps)

    def busy_error(self):
        # The installed pre-merge tool sees the exception text on failure.
        metrics = self.telemetry()
        detail = ', '.join(f'{key}={value}' for key, value in metrics.items())
        return RecoveryError('DATABASE_BUSY', f'DATABASE_BUSY during backup ({detail})',
                             retryable=True, evidence=dict(bundle_path=str(self.root), **metrics))


@contextmanager
def _pin_wal_snapshot(source):
    # A long read in rollback mode would block writers between backup steps.
    if source.execute('PRAGMA main.journal_mode').fetchone() != ('wal',):
        yield None, None
        return
    source.execute('BEGIN')
    try:
        # BEGIN is deferred. Read the boundary now to establish the snapshot
        # before the first step, and check it against the private copy later.
        # Sample immediately before the first SELECT. Waiting for metadata
        # after that read starts can already exclude newer commits.
        pinned_at_ms = time.time_ns() // 1_000_000
        yield io.metadata(source, 'BUNDLE_INVALID'), pinned_at_ms
    finally:
        source.rollback()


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
    return _inspect(bundle_path, expected_digest, streamed=False)


def inspect_release(bundle_path, *, expected_digest):
    """Verify a just-streamed release bundle against the writer's exact receipt."""
    require(expected_digest is not None, 'BUNDLE_INVALID')
    return _inspect(bundle_path, expected_digest, streamed=True)


def _inspect(bundle_path, expected_digest, *, streamed):
    try:
        root = io.canonical(bundle_path)
        with reading_bundle(root):
            manifest, digest = read_manifest(root)
            require(expected_digest is None or digest == expected_digest, 'BUNDLE_INVALID')
            target = root/'data.sqlite3'
            if streamed:
                require(backup_clone.scan(target) == manifest['database'], 'BUNDLE_INVALID')
                _single_file(target, 'BUNDLE_INVALID')
            else:
                io.hash_file(target, expected=manifest['database'], code='BUNDLE_INVALID')
                with io.connection(target, code='BUNDLE_INVALID') as db:
                    db.execute('BEGIN')
                    require(io.metadata(db, 'BUNDLE_INVALID') == manifest['metadata'], 'BUNDLE_INVALID')
                    require(media_rows(db) == manifest['media'], 'BUNDLE_INVALID')
            io.checked(root/'media', True, 'BUNDLE_INVALID')
            for row in manifest['media']:
                # Release verification has no SQLite query to cross-check filenames.
                require(re.fullmatch(r'[a-zA-Z0-9_-]{1,200}', row['name']), 'BUNDLE_INVALID')
                io.hash_file(root/'media'/row['name'], expected={k: row[k] for k in ('size', 'sha256')}, code='BUNDLE_INVALID')
            return manifest
    except RecoveryError as error:
        if error.code in ('INVALID_REQUEST', 'BUNDLE_BUSY'):
            raise
        raise RecoveryError('BUNDLE_INVALID') from error
    except (OSError, sqlite3.Error, ValueError, TypeError, KeyError, UnicodeError, RecursionError) as error:
        raise RecoveryError('BUNDLE_INVALID') from error


def _single_file(path, code):
    for suffix in ('-journal', '-wal', '-shm'):
        if os.path.lexists(str(path) + suffix):
            raise RecoveryError(code, 'The snapshot has a SQLite sidecar')


def _online(source, target, progress):
    fd = os.open(str(target), os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    os.close(fd)
    snapshot = sqlite3.connect(str(target), isolation_level=None)
    try:
        snapshot.execute('PRAGMA main.locking_mode=EXCLUSIVE')
        progress.copy(source, snapshot)
        snapshot_at_ms = time.time_ns() // 1_000_000
        if snapshot.execute('PRAGMA main.journal_mode=DELETE').fetchone() != ('delete',):
            raise RecoveryError('BACKUP_UNCONFIRMED', 'The snapshot could not switch to DELETE journaling')
        return snapshot_at_ms
    finally:
        snapshot.close()


def backup(db_path, instance_id, *, expected_binding, bundle_path, bounded_copy=False, release_copy=False):
    """Online SQLite snapshot plus all ready immutable media; complete marker last."""
    timings = io.Timings()
    with timings.scope():
        return _backup(db_path, instance_id, expected_binding, bundle_path, timings, bounded_copy, release_copy)


def _backup(db_path, instance_id, expected_binding, bundle_path, timings, bounded_copy, release_copy):
    root = io.canonical(bundle_path)
    path = io.canonical(str(db_path))
    authority = Authority(path, instance_id, expected_binding)
    require(not root.exists(), 'BUNDLE_OCCUPIED')
    io.checked(root.parent, True, 'INVALID_REQUEST')
    require(not authority.path.is_relative_to(root) and not path.is_relative_to(root), 'INVALID_REQUEST')
    bundle_identity = None
    complete = False
    discard_partial = bounded_copy or release_copy
    progress = _CopyProgress(root, bounded_copy)
    try:
        root.mkdir(mode=0o700)
        bundle_identity = io.identity(io.checked(root, True, 'BUNDLE_INVALID'))
        (root/'media').mkdir(mode=0o700)
        target = root/'data.sqlite3'
        database = None
        with authority.shared() as fence, blob_lock(authority):
            with io.connection(path, code='ORIGINAL_UNAVAILABLE', require_delete=False, policy='live') as source:
                eligible = release_copy and source.execute('PRAGMA main.journal_mode').fetchone() == ('wal',)
                if eligible:
                    progress.started = time.perf_counter()
                with timings.phase('copy'), backup_clone.staging(path, eligible) as stage:
                    if eligible:
                        progress.tick()
                    pin_start = time.perf_counter()
                    with _pin_wal_snapshot(source) as (pinned, pinned_at_ms):
                        private = None
                        if stage and pinned is not None:
                            private = backup_clone.capture(path, stage)
                            progress.tick()
                        if private is None:
                            snapshot_at_ms = _online(source, target, progress)
                            _single_file(target, 'BACKUP_UNCONFIRMED')
                    pin_seconds = time.perf_counter() - pin_start
                    fence.verify()
                    with io.connection(private or target, code='BUNDLE_INVALID') as snapshot:
                        snapshot.execute('BEGIN')
                        metadata = io.metadata(snapshot, 'BUNDLE_INVALID')
                        require(pinned is None or metadata == pinned, 'BACKUP_UNCONFIRMED')
                        require(metadata['instance_id'] == instance_id and all(metadata[k] == v for k,v in expected_binding.items()),
                                'BUNDLE_INVALID')
                        media = media_rows(snapshot)
                    if private is not None:
                        stream_start = time.perf_counter()
                        database = backup_clone.stream(private, target, progress.tick)
                        snapshot_at_ms = time.time_ns() // 1_000_000
                        stream_seconds = time.perf_counter() - stream_start
                        _single_file(target, 'BACKUP_UNCONFIRMED')
            with timings.phase('copy'):
                if media:
                    media_root = Path(str(path)+'.media')
                    with io.opened(media_root, True, code='BUNDLE_INVALID'):
                        for row in media:
                            io.copy_file(media_root/row['name'], root/'media'/row['name'],
                                         {k: row[k] for k in ('size','sha256')}, clone=True, defer_full_flush=True)
            fence.verify()
        with timings.phase('verification'):
            manifest = dict(v=1, metadata=metadata, database=database or io.hash_file(target), media=media)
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
                      commit_seq=metadata['commit_seq'], commit_id=metadata['commit_id'],
                      snapshot_at_ms=snapshot_at_ms, timings_seconds=timings.seconds, **progress.telemetry())
        if database is not None:
            result.update(streamed=True, pinned_at_ms=pinned_at_ms, pin_seconds=pin_seconds,
                          stream_seconds=stream_seconds)
        complete = True
        return result
    except RecoveryError as error:
        discard_partial = discard_partial or error.code == 'DATABASE_BUSY'
        raise
    except (OSError, sqlite3.Error, KeyboardInterrupt, ValueError, UnicodeError) as error:
        if io.busy(error):
            discard_partial = True
            raise progress.busy_error() from error
        raise RecoveryError('BACKUP_UNCONFIRMED', evidence={'bundle_path': str(root)}) from error
    finally:
        if discard_partial and not complete and bundle_identity is not None:
            try:
                discard(root, bundle_identity)
            except (OSError, RecoveryError) as error:
                raise RecoveryError('BACKUP_UNCONFIRMED', 'Could not discard the partial backup',
                                    evidence={'bundle_path': str(root)}) from error
