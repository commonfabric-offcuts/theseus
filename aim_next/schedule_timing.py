from __future__ import annotations

from datetime import datetime, time, timedelta, timezone
import re
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from .contract import Refusal, _identifier


_EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)
_WALL_CLOCK = re.compile(r"[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,3})?")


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
                delta = due - _EPOCH
                return {
                    "next_due": due.isoformat(timespec="milliseconds").replace("+00:00", "Z"),
                    "next_due_ms": (delta.days * 86400 + delta.seconds) * 1000 + delta.microseconds // 1000,
                    "local_time": due.astimezone(zone).isoformat(timespec="milliseconds"),
                    "logical_slot": wall.isoformat(timespec="milliseconds"),
                    "timezone": zone.key,
                    "policies": {"nonexistent": "skip", "ambiguous": "earlier"},
                }
            day += period
    except OverflowError as error:
        raise Refusal("SCHEDULE_RANGE", "No next local slot in the supported calendar") from error
