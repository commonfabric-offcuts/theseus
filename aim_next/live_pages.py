"""Live page signals and the server's page totals for Health."""
from __future__ import annotations

from datetime import date
import json
import os
from pathlib import Path
import threading

from .database_contention import _read_json, _replace_json


LIVE_PAGE_LIMIT = 40


class PageSignal:
    """One authorized snapshot. Tabs can share bytes, but may need different frames."""

    def __init__(self, seq, light, outcomes, versions, attention, changed):
        self.message = {"seq": seq, "outcomes": outcomes}
        if attention is not None:
            self.message['attention'] = attention
        if light is not None:
            # Explicit null distinguishes no notice from an older feed.
            self.message['health'] = {"release": None, **light}
        if versions is not None:
            self.message['browser_versions'] = versions
        self.changed = changed
        self.encoded = {}

    def payload(self, sent):
        scoped = self.changed is not None and sent is not None and sent == self.changed['from']
        if scoped not in self.encoded:
            # Use a copy so a concurrent first frame cannot pick up changed.
            message = dict(self.message, changed=self.changed) if scoped else self.message
            self.encoded[scoped] = json.dumps(message, separators=(",", ":")).encode("ascii")
        return self.encoded[scoped]


def today():
    return date.today().isoformat()


def _filename(path):
    return Path(str(path) + '.live-pages')


def live_page_counts(path):
    try:
        sample = _read_json(_filename(path))
        active, peak, limit = sample['active'], sample['peak_today'], sample['limit']
        pid = sample['pid']
        if (not all(type(value) is int for value in (active, peak, limit, pid))
                or not 0 <= active <= limit or not active <= peak <= max(limit, LIVE_PAGE_LIMIT)
                or limit < 1 or pid <= 0 or not isinstance(sample['day'], str)
                or sample['database'] != _database(path)):
            return None
        if active:
            # Signal zero checks existence without delivering a signal.
            try:
                os.kill(pid, 0)
            except ProcessLookupError:
                active = 0
        if date.fromisoformat(sample['day']).isoformat() != today():
            peak = active
        return dict(active=active, peak_today=peak, limit=limit)
    except (KeyError, OSError, ValueError, OverflowError, RecursionError):
        return None


def _database(path):
    info = os.stat(path)
    return [info.st_dev, info.st_ino]


class LivePages:
    def __init__(self, path, limit):
        self.lock = threading.Lock()
        self.path = path
        self.limit = limit
        self.active = 0
        self.day = today()
        previous = live_page_counts(path)
        self.peak = previous['peak_today'] if previous else 0
        try:
            self.database = _database(path)
        except OSError:
            self.database = None
        self.publish(0)

    def rollover(self):
        """Persist pages spanning midnight even if the server later dies."""
        # Both listeners tick. Don't stall acceptance behind another writer.
        # A busy writer publishes the day itself or the next tick retries.
        if not self.lock.acquire(blocking=False):
            return
        try:
            if self.active and self.day != today():
                self.publish(self.active)
        finally:
            self.lock.release()

    def publish(self, active):
        day = today()
        if day != self.day:
            # The first change of the day may be a disconnect.
            self.day, self.peak = day, self.active
        self.active = active
        self.peak = max(self.peak, active)
        try:
            if self.database != _database(self.path):
                return
            filename = _filename(self.path)
            sample = dict(database=self.database, pid=os.getpid(), day=day, active=active,
                          peak_today=self.peak, limit=self.limit)
            try:
                _replace_json(filename, sample)
            except OSError:
                # Prefer an unavailable count to leaving an old one on display.
                filename.unlink(missing_ok=True)
        except OSError:
            # An unavailable diagnostic must never deny a page or strand its slot.
            pass
