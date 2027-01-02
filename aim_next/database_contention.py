from __future__ import annotations

"""Bounded local aggregates for the Health page."""

import fcntl
import json
import math
import os
from pathlib import Path
import tempfile
import time


WINDOW_SECONDS = 60
WRITERS = ('command', 'read_exposure', 'runner')
MAX_BYTES = 8192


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

    def record(self, now, arrived, refusal=None):
        """A refusal is a (read class, bounded view name) pair. Grants only contribute a wait."""
        second = int(now)
        if second not in self.buckets:
            # Prune once per second, even when the queue is full.
            self.buckets = _recent(self.buckets, second)
            self.buckets[second] = ({}, 0)
        counts, maximum = self.buckets[second]
        if refusal is not None:
            counts[refusal] = counts.get(refusal, 0) + 1
        wait_ms = max(0, round((now - arrived) * 1000))
        if wait_ms > maximum:
            self.buckets[second] = (counts, wait_ms)

    def snapshot(self, now):
        recent = _recent(self.buckets, int(now))
        max_wait, winning_second = max(((wait, second) for second, (_, wait) in recent.items() if wait),
                                       default=(None, None))
        by_class = {}
        expiring = []
        for second, (counts, _) in recent.items():
            if counts:
                expiring.append(second)
            for (read_class, name), count in counts.items():
                lane = by_class.setdefault(read_class, {'total': 0, 'by_view': {}})
                lane['total'] += count
                views = lane['by_view']
                views[name] = views.get(name, 0) + count
        if winning_second is not None:
            expiring.append(winning_second)
        return {'lane_refusals': sum(lane['total'] for lane in by_class.values()),
                'refusals_by_class': by_class,
                'longest_wait_ms': max_wait, 'refresh_in_ms': refresh_after_ms(now, expiring)}

    def refusals(self, now):
        return {second: sum(counts.values())
                for second, (counts, _) in _recent(self.buckets, int(now)).items() if counts}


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


def _read_json(filename):
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    with os.fdopen(os.open(filename, flags), 'rb') as stream:
        raw = stream.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        return {}
    value = json.loads(raw)
    return value if isinstance(value, dict) and len(value) <= WINDOW_SECONDS else {}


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


def record_write(path, category, hold_ms, clock=time.time):
    """Merge one completed hold without waiting on another recorder."""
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

    def __init__(self):
        self.started_ns = None
        self.hold_ms = None

    def begin(self, db):
        db.execute("BEGIN IMMEDIATE")
        self.started_ns = time.monotonic_ns()

    def released(self):
        if self.started_ns is not None and self.hold_ms is None:
            self.hold_ms = round((time.monotonic_ns() - self.started_ns) / 1_000_000)

    def publish(self, path, category):
        if self.hold_ms is not None:
            record_write(path, category, self.hold_ms)
