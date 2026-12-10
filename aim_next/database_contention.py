from __future__ import annotations

"""Bounded local aggregates for the Health page."""

from contextlib import contextmanager
import fcntl
import json
import math
import os
from pathlib import Path
import tempfile
import time


WINDOW_SECONDS = 60
NS_PER_MS = 1_000_000
WRITERS = ('command', 'read_exposure', 'runner')
MAX_BYTES = 8192
QUIET_MS = 10 * 60_000
RECOVERY_GRACE_MS = 250
SLOW_HISTORY_MS = QUIET_MS + 60_000
RECOVERY_HOLD_MS = 500
ALERT_HOLD_MS = 1000
# SQLite grants only one writer at a time. Keep at most two qualifying holds
# per second of retained history. Each JSON entry has a nanosecond key, a
# writer name, and two millisecond values.
MAX_SLOW_SAMPLES = SLOW_HISTORY_MS // RECOVERY_HOLD_MS
MAX_SLOW_BYTES = 128 * 1024


def _recent(buckets, now):
    return {second: value for second, value in buckets.items()
            if now - WINDOW_SECONDS < second <= now}


def refresh_after_ms(now, seconds):
    first = min(seconds, default=None)
    return None if first is None else max(1, math.ceil((first + WINDOW_SECONDS - now) * 1000))


class ReadWaits:
    """Use under the read admission lock."""

    def __init__(self):
        self.buckets = {}

    def record(self, now, arrived, refused):
        second = int(now)
        self.buckets = _recent(self.buckets, second)
        refusals, maximum = self.buckets.get(second, (0, 0))
        wait_ms = max(0, round((now - arrived) * 1000))
        self.buckets[second] = (refusals + int(refused), max(maximum, wait_ms))

    def snapshot(self, now):
        recent = _recent(self.buckets, int(now))
        max_wait, winning_second = max(((wait, second) for second, (_, wait) in recent.items() if wait),
                                       default=(None, None))
        expiring = [second for second, (count, _) in recent.items() if count]
        if winning_second is not None:
            expiring.append(winning_second)
        return {'lane_refusals': sum(count for count, _ in recent.values()),
                'longest_wait_ms': max_wait, 'refresh_in_ms': refresh_after_ms(now, expiring)}

    def refusals(self, now):
        return {second: count for second, (count, _) in _recent(self.buckets, int(now)).items() if count}


def _refusals_filename(path):
    return Path(str(path) + '.read-refusals')


def publish_read_refusals(path, buckets):
    """Publish the server's current minute outside its request handlers."""
    try:
        _replace_json(_refusals_filename(path), buckets)
    except OSError:
        return False
    return True


def read_refusals(path, clock=time.monotonic):
    try:
        value = _read_json(_refusals_filename(path))
        now = int(clock())
        buckets = {int(second): count for second, count in value.items()
                   if _second_key(second) and type(count) is int and count > 0}
        return sum(_recent(buckets, now).values())
    except (OSError, ValueError, RecursionError):
        return 0


def _filename(path):
    return Path(str(path) + '.write-holds')


def _read_json(filename, *, max_bytes=MAX_BYTES, max_items=WINDOW_SECONDS, strict=False):
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    with os.fdopen(os.open(filename, flags), 'rb') as stream:
        raw = stream.read(max_bytes + 1)
    if len(raw) <= max_bytes:
        value = json.loads(raw)
        if isinstance(value, dict) and len(value) <= max_items:
            return value
    if strict:
        raise ValueError("Invalid write-hold journal")
    return {}


def _second_key(second):
    return len(second) <= 16 and second.isascii() and second.isdecimal()


def _read_buckets(filename, now):
    try:
        value = _read_json(filename)
        return _recent({int(second): sample for second, sample in value.items()
                        if _second_key(second)
                        and isinstance(sample, list) and len(sample) == 2
                        and sample[0] in WRITERS and type(sample[1]) is int and sample[1] >= 0}, now)
    except (OSError, ValueError, RecursionError):
        return {}


def longest_write(path, clock=time.time):
    now = clock()
    samples = _read_buckets(_filename(path), int(now))
    if not samples:
        return None
    second, (category, hold_ms) = max(samples.items(), key=lambda item: (item[1][1], item[0]))
    return dict(category=category, hold_ms=hold_ms, refresh_in_ms=refresh_after_ms(now, (second,)))


def _replace_json(filename, value):
    with tempfile.NamedTemporaryFile(mode='w', prefix=filename.name + '.',
                                     dir=filename.parent, delete=False) as output:
        temporary = output.name
        try:
            json.dump(value, output, separators=(',', ':'))
            output.close()
            os.replace(temporary, filename)
        finally:
            try:
                os.unlink(temporary)
            except FileNotFoundError:
                pass


def _slow_filename(path):
    return Path(str(path) + '.slow-write-holds')


def _publication_gate(path, kind):
    try:
        opened = open(str(_slow_filename(path)) + '.pending', 'a+b',
                      opener=lambda name, flags: os.open(name, flags | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600))
    except OSError:
        return None
    try:
        fcntl.flock(opened, kind | fcntl.LOCK_NB)
    except BaseException as error:
        opened.close()
        if isinstance(error, OSError):
            return None
        raise
    return opened


@contextmanager
def write_settlement(path):
    """Called under SQLite's write lock, so a new publisher cannot start."""
    opened = _publication_gate(path, fcntl.LOCK_EX)
    try:
        yield opened is not None
    finally:
        if opened is not None:
            opened.close()


def slow_write_revision(path):
    """Cheap server wake hint. The samples themselves are read at settlement."""
    try:
        sample = _slow_filename(path).lstat()
    except OSError:
        return None
    return sample.st_ino, sample.st_mtime_ns


def _slow_samples(path):
    try:
        value = _read_json(_slow_filename(path), max_bytes=MAX_SLOW_BYTES, max_items=MAX_SLOW_SAMPLES, strict=True)
    except (OSError, ValueError, RecursionError):
        return None
    samples = {}
    for key, sample in value.items():
        if not (isinstance(sample, list) and len(sample) in (2, 3)
                and sample[0] in WRITERS and type(sample[1]) is int and sample[1] > RECOVERY_HOLD_MS):
            return None
        if (len(sample) == 3 and type(sample[2]) is int and key.startswith('s')
                and len(key) <= 21 and key[1:].isascii() and key[1:].isdecimal()):
            started_ns = int(key[1:])
            at_ms = sample[2]
        elif len(sample) == 2 and _second_key(key):
            # Older samples used the observed completion in milliseconds.
            at_ms = int(key)
            started_ns = (at_ms - sample[1]) * NS_PER_MS
        else:
            return None
        if started_ns < 0 or at_ms < started_ns // NS_PER_MS:
            return None
        samples[started_ns] = [sample[0], sample[1], at_ms]
    return samples


def slow_writes(path, now_ms):
    """Read the bounded history keyed by when SQLite granted each writer."""
    samples = _slow_samples(path)
    if samples is None:
        return None
    return {started: sample for started, sample in samples.items()
            if now_ms - SLOW_HISTORY_MS < sample[2] <= now_ms}


def _record_slow_write(path, category, hold_ms, started_ns, at_ms, now_ms):
    filename = _slow_filename(path)
    flags = os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK
    # Only slow writers use this lock, after SQLite has released its own.
    # Contention on the best-effort page metric must not drop an alert sample.
    try:
        with os.fdopen(os.open(str(filename) + '.lock', flags, 0o600), 'rb+') as stream:
            fcntl.flock(stream, fcntl.LOCK_EX)
            # Another writer may have published a later sample before this
            # writer got the lock. Reading at this writer's clock would drop it.
            recent = {start: sample for start, sample in (_slow_samples(path) or {}).items()
                      if now_ms - SLOW_HISTORY_MS < sample[2]}
            if (now_ms - SLOW_HISTORY_MS < at_ms
                    and (started_ns not in recent or recent[started_ns][1] < hold_ms)):
                recent[started_ns] = [category, hold_ms, at_ms]
                if len(recent) > MAX_SLOW_SAMPLES:
                    del recent[min(recent)]
                _replace_json(filename, {f's{start}': sample for start, sample in recent.items()})
    except OSError:
        pass


def record_write(path, category, hold_ms, clock=time.time, *,
                 released_at=None, started_at_ns=None, sample_slow=True):
    """Publish a completed hold after releasing the database lock."""
    if sample_slow and hold_ms > RECOVERY_HOLD_MS:
        now_ms = int(clock() * 1000)
        if started_at_ns is None:
            at_ms = now_ms if released_at is None else int(released_at * 1000)
            started_at_ns = (at_ms - hold_ms) * NS_PER_MS
        else:
            at_ms = min(now_ms, started_at_ns // NS_PER_MS + hold_ms)
        # A clock adjustment can make this observation inconsistent. Keep
        # earlier valid history rather than writing an unreadable sample.
        if 0 <= started_at_ns and started_at_ns // NS_PER_MS <= at_ms:
            _record_slow_write(path, category, hold_ms, started_at_ns,
                               at_ms, max(at_ms, now_ms))
    filename = _filename(path)
    lock = str(filename) + '.lock'
    try:
        flags = os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK
        with os.fdopen(os.open(lock, flags, 0o600), 'rb+') as stream:
            fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
            now = int(clock())
            buckets = _read_buckets(filename, now)
            if now in buckets and buckets[now][1] >= hold_ms:
                return
            buckets[now] = [category, hold_ms]
            _replace_json(filename, buckets)
    except OSError:
        pass


class WriteHold:
    """Time from SQLite granting BEGIN IMMEDIATE to a completed release."""

    def __init__(self, path):
        self.path = path
        self.started_ns = None
        self.started_at_ns = None
        self.hold_ms = None
        self._pending = None

    def begin(self, db):
        db.execute("BEGIN IMMEDIATE")
        self.started_ns = time.monotonic_ns()
        # SQLite still grants us the writer, so publication delays cannot
        # reorder this stamp relative to the next admitted write.
        self.started_at_ns = time.time_ns()

    def commit(self, db):
        self._release(db.commit)

    def rollback(self, db):
        self._release(db.rollback)

    def _release(self, finish):
        measured = self.started_ns is not None and self.hold_ms is None
        if measured and self._pending is None:
            # Register while SQLite's writer is held. Other writers may commit
            # while this one publishes, but settlement cannot pass this gate.
            self._pending = _publication_gate(self.path, fcntl.LOCK_SH)
        finish()
        if measured:
            self.hold_ms = round((time.monotonic_ns() - self.started_ns) / NS_PER_MS)
            if self.hold_ms <= RECOVERY_HOLD_MS:
                self._close_publication()

    def _close_publication(self):
        if self._pending is not None:
            self._pending.close()
            self._pending = None

    def publish(self, category):
        try:
            if self.hold_ms is not None:
                record_write(self.path, category, self.hold_ms, started_at_ns=self.started_at_ns,
                             sample_slow=self._pending is not None)
        finally:
            self._close_publication()
