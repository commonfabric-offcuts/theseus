from __future__ import annotations

from datetime import date, datetime, time, timedelta, timezone
import re
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from .contract import Refusal, _identifier


_EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)
_WALL_CLOCK = re.compile(r"[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,3})?")
_DAY_MS = 86400000


def _local_timing(timing):
    if not isinstance(timing, dict) or timing.get("kind") not in ("daily", "weekly"):
        raise Refusal("INVALID_ARGUMENT", "Choose daily or weekly local timing")
    fields = {"kind", "timezone", "at"}
    weekly = timing["kind"] == "weekly"
    if weekly:
        fields.add("weekday")
    if set(timing) != fields:
        raise Refusal("INVALID_ARGUMENT", "Local timing needs an IANA zone and wall time, with a weekday for weekly timing")
    weekday = timing.get("weekday")
    if weekly and (type(weekday) is not int or not 1 <= weekday <= 7):
        raise Refusal("INVALID_ARGUMENT", "Use an ISO weekday from 1 (Monday) through 7 (Sunday)")
    at = timing["at"]
    if not isinstance(at, str) or not _WALL_CLOCK.fullmatch(at):
        raise Refusal("INVALID_ARGUMENT", "Use a local wall time with seconds and up to three fractional digits")
    seconds, dot, fraction = at.partition(".")
    if dot:
        # Python 3.9's parser requires exactly three or six fractional digits.
        at = seconds + dot + fraction.ljust(3, "0")
    try:
        clock = time.fromisoformat(at)
    except ValueError as error:
        raise Refusal("INVALID_ARGUMENT", "Use a valid local wall time") from error
    name = _identifier(timing["timezone"], "IANA time zone")
    if name in ("localtime", "posixrules") or name.startswith(("right/", "posix/")):
        raise Refusal("INVALID_ARGUMENT", "Choose a named IANA time zone")
    try:
        zone = ZoneInfo(name)
    except (ValueError, ZoneInfoNotFoundError) as error:
        raise Refusal("INVALID_ARGUMENT", "Choose a named IANA time zone") from error
    return zone, clock, weekday


def _first_valid_utc(wall, zone):
    candidates = []
    for fold in (0, 1):
        try:
            utc = wall.replace(tzinfo=zone, fold=fold).astimezone(timezone.utc)
            # For a nonexistent time neither offset round-trips to this wall time.
            if utc.astimezone(zone).replace(tzinfo=None) == wall:
                candidates.append(utc)
        except OverflowError:
            # This occurrence would fall beyond the representable calendar.
            continue
    return min(candidates, default=None)


def _utc_ms(instant):
    delta = instant - _EPOCH
    return delta.days * _DAY_MS + delta.seconds * 1000 + delta.microseconds // 1000


def plan_local_slot(timing, after_ms):
    """Return the first daily or weekly local slot strictly after a UTC cutoff."""
    if type(after_ms) is not int:
        raise Refusal("INVALID_ARGUMENT", "Use an integer UTC millisecond cutoff")
    zone, clock, weekday = _local_timing(timing)
    try:
        cutoff = _EPOCH + timedelta(milliseconds=after_ms)
        day = cutoff.astimezone(zone).date()
        period = timedelta(days=1)
        if weekday is not None:
            day += timedelta(days=(weekday - day.isoweekday()) % 7)
            period = timedelta(days=7)
        while True:
            wall = datetime.combine(day, clock)
            due = _first_valid_utc(wall, zone)
            if due is not None and due > cutoff:
                return {
                    "next_due": due.isoformat(timespec="milliseconds").replace("+00:00", "Z"),
                    "next_due_ms": _utc_ms(due),
                    "local_time": due.astimezone(zone).isoformat(timespec="milliseconds"),
                    "logical_slot": wall.isoformat(timespec="milliseconds"),
                    "timezone": zone.key,
                    "policies": {"nonexistent": "skip", "ambiguous": "earlier"},
                }
            day += period
    except OverflowError as error:
        raise Refusal("SCHEDULE_RANGE", "No next local slot in the supported calendar") from error


def _elapsed_slot(anchor, interval, index):
    return {"due_ms": anchor + index * interval, "logical_slot": "elapsed:%d" % index}


def _coalesce_elapsed(timing, after_ms, through_ms):
    if set(timing) != {"kind", "anchor_ms", "interval_ms"}:
        raise Refusal("INVALID_ARGUMENT", "Elapsed timing needs an explicit UTC anchor and interval")
    anchor, interval = timing["anchor_ms"], timing["interval_ms"]
    if type(anchor) is not int or type(interval) is not int or interval <= 0:
        raise Refusal("INVALID_ARGUMENT", "Use an integer UTC anchor and positive millisecond interval")
    first = max(0, (after_ms - anchor) // interval + 1)
    last = (through_ms - anchor) // interval
    if first > last:
        return None, []
    latest = _elapsed_slot(anchor, interval, last)
    skipped = []
    if first < last:
        skipped.append({"first": _elapsed_slot(anchor, interval, first),
                        "last": _elapsed_slot(anchor, interval, last - 1),
                        "interval_ms": interval, "count": last - first})
    return latest, skipped


def _coalesce_local(timing, after_ms, through_ms):
    zone, clock, weekday = _local_timing(timing)
    try:
        after = _EPOCH + timedelta(milliseconds=after_ms)
        through = _EPOCH + timedelta(milliseconds=through_ms)
    except OverflowError as error:
        raise Refusal("SCHEDULE_RANGE", "The local planning window is outside the supported calendar") from error
    # A rollback near midnight can move the local date back after an eligible
    # slot. UTC dates with one extra day on each side include every offset.
    first = max(date.min.toordinal(), after.date().toordinal() - 1)
    last = min(date.max.toordinal(), through.date().toordinal() + 1)
    period = 1
    if weekday is not None:
        first += (weekday - date.fromordinal(first).isoweekday()) % 7
        period = 7
    interval = period * _DAY_MS
    latest = None
    skipped = []
    previous_skipped_day = None
    for ordinal in range(first, last + 1, period):
        wall = datetime.combine(date.fromordinal(ordinal), clock)
        due = _first_valid_utc(wall, zone)
        if due is None or not after < due <= through:
            continue
        slot = {"due_ms": _utc_ms(due), "logical_slot": wall.isoformat(timespec="milliseconds")}
        if latest is None:
            latest = (ordinal, slot)
            continue
        if slot["due_ms"] > latest[1]["due_ms"]:
            skipped_day, skipped_slot = latest
            latest = (ordinal, slot)
        else:
            skipped_day, skipped_slot = ordinal, slot
        if (skipped and skipped_day - previous_skipped_day == period
                and skipped_slot["due_ms"] - skipped[-1]["last"]["due_ms"] == interval):
            skipped[-1]["last"] = skipped_slot
            skipped[-1]["count"] += 1
        else:
            skipped.append({"first": skipped_slot, "last": skipped_slot, "interval_ms": interval, "count": 1})
        previous_skipped_day = skipped_day
    return latest[1] if latest is not None else None, skipped


def plan_recurrence(timing, after_ms, through_ms):
    """Coalesce eligible slots in an exclusive-start, inclusive-end window."""
    if type(after_ms) is not int or type(through_ms) is not int or after_ms > through_ms:
        raise Refusal("INVALID_ARGUMENT", "Use an ordered UTC millisecond planning window")
    if isinstance(timing, dict) and timing.get("kind") == "elapsed":
        latest, skipped = _coalesce_elapsed(timing, after_ms, through_ms)
    else:
        latest, skipped = _coalesce_local(timing, after_ms, through_ms)
    return {"timing": dict(timing), "after_ms": after_ms, "through_ms": through_ms,
            "latest": latest, "skipped": skipped, "skipped_count": sum(span["count"] for span in skipped)}
