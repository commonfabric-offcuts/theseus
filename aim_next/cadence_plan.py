from __future__ import annotations

"""Local calendar slots shared by Wiki keepers and scheduled cover actions."""

from .schedule_timing import plan_local_slot

MINUTE_MS = 60_000
HOUR_MS = 60 * MINUTE_MS


def lead_ms(state):
    samples = state.get("durations_ms", [])[-3:]
    return min(max(samples) + 15 * MINUTE_MS, 12 * HOUR_MS) if samples else HOUR_MS


def plan_schedule(state, now, schedule=None):
    if schedule is None:
        schedule = state["schedule"]
    timing = {"kind": "daily", "timezone": schedule["timezone"], "at": schedule["at"] + ":00"}
    ready = schedule["aim"] == "ready"
    lead = lead_ms(state) if ready else 0
    # Plan in target time. A shorter estimate after an early finish must
    # never wake the same target again, even after pausing and resuming.
    cutoff = max(now + lead, state.get("last_target_ms", now))
    if "days" in schedule:
        target = min(plan_local_slot(dict(timing, kind="weekly", weekday=day), cutoff)["next_due_ms"]
                     for day in schedule["days"])
    else:
        target = plan_local_slot(timing, cutoff)["next_due_ms"]
    state["next_due_ms"] = target - lead
    if ready:
        state["ready_by_ms"] = target
    return target
