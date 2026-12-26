from __future__ import annotations

"""Small, whole-message time grammar. A parsed instant is only a suggestion."""

from datetime import date, datetime, timedelta
import re
from zoneinfo import ZoneInfo

from .cadence_plan import HOUR_MS, MINUTE_MS


def suggested_time(text, sent_ms, tz):
    words = text.strip().lower()
    if words == "in an hour":
        return sent_ms + HOUR_MS
    relative = re.fullmatch(r"in ([1-9][0-9]{0,2}) (minutes?|hours?)", words)
    if relative:
        unit = HOUR_MS if relative[2].startswith("hour") else MINUTE_MS
        return sent_ms + int(relative[1]) * unit
    match = re.fullmatch(r"(today|tomorrow|[0-9]{4}-[0-9]{2}-[0-9]{2}) (?:at )?"
                         r"([0-9]{1,2})(?::([0-5][0-9]))? ?(am|pm)?", words)
    if not match:
        return None
    day, hour, minute, am_pm = match.groups()
    h = int(hour)
    if am_pm:
        if not 1 <= h <= 12:
            return None
        h = h % 12 + (12 if am_pm == "pm" else 0)
    elif minute is None or len(hour) != 2 or h > 23:
        return None
    zone = ZoneInfo(tz)
    try:
        local = datetime.fromtimestamp(sent_ms / 1000, zone).date()
        if day == "tomorrow":
            local += timedelta(days=1)
        elif day != "today":
            local = date.fromisoformat(day)
        wall = datetime(local.year, local.month, local.day, h, int(minute or 0), tzinfo=zone)
        # In a gap or overlap the two folds disagree. Never choose one.
        if wall.utcoffset() != wall.replace(fold=1).utcoffset():
            return None
        return int(wall.timestamp()) * 1000
    except (OverflowError, ValueError, OSError):
        return None


def display_time(ms, tz):
    local = datetime.fromtimestamp(ms / 1000, ZoneInfo(tz))
    precision = "milliseconds" if ms % 1000 else "seconds" if ms % MINUTE_MS else "minutes"
    return local.isoformat(" ", timespec=precision) + " " + tz
