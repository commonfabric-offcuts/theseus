from __future__ import annotations

"""A dated, read-only projection of pipeline and clock records."""

from bisect import bisect_left, bisect_right
from collections import defaultdict
from datetime import datetime, time, timedelta
import json
from math import isclose, isfinite, sqrt
import re
from statistics import mean, median, variance

from .contract import LIMITS, Refusal, _json
from .piece_clock import PREFIX
from .team_calendar import HISTORY_ZONE, calendar_date, day_start_ms


WINDOW_CARD = "speed-window-card"
WINDOW_COMPANIONS = ("speed-cold-card", "speed-switch-card", "speed-cold-ready",
                     "speed-outcome-card", "speed-reader-body", "speed-topic-link")
WINDOW_RECENT = 4
WINDOW_BASELINE = 20
WINDOW_BASELINE_MIN = 8
WINDOW_WARNING_MS = 10

WINDOW_READINGS = """
WITH recent_releases AS (
    SELECT number,commit_sha,deployed_ms FROM releases WHERE deployed_ms<:end
    ORDER BY deployed_ms DESC,number DESC LIMIT :limit
)
SELECT r.number,k.check_id,k.value FROM recent_releases r
LEFT JOIN check_readings k ON k.run_id=(
    SELECT u.id FROM check_runs u
    WHERE u.workspace_id=:workspace AND u.commit_sha=r.commit_sha AND u.source='release-check'
      AND u.base_for_commit IS NULL AND u.trial_of IS NULL AND u.finished_ms<=r.deployed_ms
    ORDER BY u.started_ms DESC,u.id DESC LIMIT 1
) AND k.result='measured' AND k.check_id IN (SELECT value FROM json_each(:checks))
ORDER BY r.deployed_ms DESC,r.number DESC
"""


def speed_window_card_drift(db, scope):
    checks = (WINDOW_CARD, *WINDOW_COMPANIONS)
    releases = {}
    for row in db.execute(WINDOW_READINGS, {**scope, "limit": WINDOW_BASELINE + WINDOW_RECENT,
                                           "checks": _json(checks)}):
        values = releases.setdefault(row["number"], {})
        value = row["value"]
        if value is not None and value >= 0 and isfinite(value):
            values[row["check_id"]] = value
    landings = list(releases)
    recent = [number for number in landings[:WINDOW_RECENT] if len(releases[number]) == len(checks)]
    baseline = [number for number in landings[WINDOW_RECENT:] if len(releases[number]) == len(checks)]

    def cohort(numbers):
        return {"first_release": numbers[-1] if numbers else None,
                "last_release": numbers[0] if numbers else None,
                "count": len(numbers), "mean_residual_ms": None}

    report = {"status": "insufficient_data", "threshold_ms": WINDOW_WARNING_MS,
              "drift_ms": None, "standard_error_ms": None,
              "recent": cohort(recent), "baseline": cohort(baseline)}
    if len(recent) < WINDOW_RECENT or len(baseline) < WINDOW_BASELINE_MIN:
        return report

    reference = {check: median(releases[number][check] for number in baseline) for check in checks}
    if any(reference[check] == 0 for check in WINDOW_COMPANIONS):
        return report

    def residual(number):
        values = releases[number]
        load = mean(values[check] / reference[check] for check in WINDOW_COMPANIONS)
        return values[WINDOW_CARD] - reference[WINDOW_CARD] * load

    recent_residuals = [residual(number) for number in recent]
    baseline_residuals = [residual(number) for number in baseline]
    recent_mean, baseline_mean = mean(recent_residuals), mean(baseline_residuals)
    drift = recent_mean - baseline_mean
    standard_error = sqrt(variance(recent_residuals) / len(recent) + variance(baseline_residuals) / len(baseline))
    warning = drift >= WINDOW_WARNING_MS or isclose(drift, WINDOW_WARNING_MS, rel_tol=0, abs_tol=1e-9)
    report["recent"]["mean_residual_ms"] = recent_mean
    report["baseline"]["mean_residual_ms"] = baseline_mean
    report.update(status="warning" if warning else "ok", drift_ms=drift, standard_error_ms=standard_error)
    return report


BUILD_STARTS = """
SELECT f.ms,f.by,f.payload FROM pipeline_facts f
WHERE f.workspace_id=:workspace AND f.kind='start' AND f.ms>=:start AND f.ms<:end
  AND (SELECT e.stage_id FROM pipeline_stage_entries e
       WHERE e.piece_id=json_extract(f.payload,'$.piece') ORDER BY e.seq LIMIT 1)='build'
ORDER BY f.ms,f.seq
"""

WAIT_ARRIVALS = """
SELECT e.piece_id,e.round,e.entered_ms,
       (SELECT json_group_array(number) FROM (
            SELECT m.number FROM pipeline_piece_members m
            WHERE m.piece_id=e.piece_id AND (m.left_ms IS NULL OR m.left_ms>=e.entered_ms)
            ORDER BY m.number
       )) AS numbers
FROM pipeline_stage_entries e
WHERE e.workspace_id=:workspace AND e.stage_id='wait' AND e.entered_ms>=:start AND e.entered_ms<:end
ORDER BY e.entered_ms,e.seq
"""

STAGE_DURATIONS = """
SELECT stage_id,entered_ms,left_ms FROM pipeline_stage_entries
WHERE workspace_id=:workspace AND left_ms>=:start AND left_ms<:end
"""

FIRST_WAITS = """
SELECT m.number,min(e.entered_ms) AS entered_ms
FROM json_each(:items) item
CROSS JOIN pipeline_piece_members m INDEXED BY item_pieces
  ON m.workspace_id=:workspace AND m.number=item.value
JOIN pipeline_stage_entries e INDEXED BY piece_entries ON e.piece_id=m.piece_id
WHERE e.stage_id='wait' AND (m.left_ms IS NULL OR m.left_ms>=e.entered_ms)
GROUP BY m.number
HAVING min(e.entered_ms)>=:start AND min(e.entered_ms)<:end
ORDER BY entered_ms,m.number
"""

CYCLE_STAGES = """
SELECT e.stage_id,e.entered_ms,
       min(coalesce(e.left_ms,:live),coalesce(m.left_ms,:live),:live) AS end_ms
FROM pipeline_piece_members m INDEXED BY item_pieces
JOIN pipeline_stage_entries e INDEXED BY piece_entries ON e.piece_id=m.piece_id
WHERE m.workspace_id=:workspace AND m.number=:number
  AND e.seq>=:build_seq AND e.entered_ms>=:build AND e.entered_ms<:live
"""

# The operation receipts retain explicit window transitions after the current
# window record changes. Legacy receipts belong to the pipeline that shipped
# in releases at the time of the transition. A close can identify an ambiguous
# older opening even after the report ends, so bound the opening time only.
AUDIT_TRANSITIONS = """
SELECT json_extract(outcome,'$.result') AS state
FROM operations
WHERE kind='pipeline.audit_window_set' AND json_extract(outcome,'$.status')='committed'
  AND json_extract(outcome,'$.result.opened_ms')<:end
ORDER BY rowid
"""

BUILD_NEEDS = """
SELECT CASE WHEN EXISTS (
    SELECT 1 FROM pipeline_events e
    WHERE e.workspace_id=i.workspace_id AND e.number=i.number AND e.kind='edited'
      AND e.ms=:started AND json_type(e.payload,'$.before.needs') IS NOT NULL
) THEN NULL ELSE coalesce((
    SELECT json_extract(e.payload,'$.before.needs') FROM pipeline_events e
    WHERE e.workspace_id=i.workspace_id AND e.number=i.number AND e.kind='edited'
      AND e.ms>:started AND json_type(e.payload,'$.before.needs') IS NOT NULL
    ORDER BY e.ms,e.seq LIMIT 1
), i.needs) END
FROM pipeline_items i WHERE i.workspace_id=:workspace AND i.number=:number
"""

PREREQUISITE_SHIPMENTS = """
SELECT item.value AS number,r.number AS release,r.deployed_ms
FROM releases r CROSS JOIN json_each(r.items) item
WHERE item.value IN (SELECT value FROM json_each(?))
"""

FORECAST_PIECES = """
WITH shipped_pieces AS (
    SELECT DISTINCT m.piece_id FROM json_each(:shipped) item
    CROSS JOIN pipeline_piece_members m ON m.workspace_id=:workspace AND m.number=item.value
)
SELECT p.id,p.workspace_id,shipped.piece_id IS NOT NULL AS shipped_today
FROM pipeline_pieces p
JOIN metadata c ON c.key=:clock_prefix || p.id
LEFT JOIN shipped_pieces shipped ON shipped.piece_id=p.id
WHERE p.workspace_id=:workspace AND p.kind='piece'
  AND json_array_length(c.value,'$.forecasts')>0
  AND (shipped.piece_id IS NOT NULL OR (
       json_extract(c.value,'$.pushes[0].occurred_ms')>=:start
       AND json_extract(c.value,'$.pushes[0].occurred_ms')<:end
  ))
ORDER BY p.id
"""

WINDOW = re.compile(r"([0-9]{2}):([0-9]{2})-([0-9]{2}):([0-9]{2})")


def report_bounds(day, window):
    if window is None:
        return day_start_ms(day, HISTORY_ZONE), day_start_ms(day + timedelta(days=1), HISTORY_ZONE)
    match = WINDOW.fullmatch(window) if isinstance(window, str) else None
    if match is None:
        raise Refusal("INVALID_ARGUMENT", "Use a local time window HH:MM-HH:MM")
    sh, sm, eh, em = map(int, match.groups())
    if not (sh < 24 and sm < 60 and (eh < 24 and em < 60 or (eh, em) == (24, 0))
            and (sh, sm) < (eh, em)):
        raise Refusal("INVALID_ARGUMENT", "Use increasing times within the selected day")

    def timestamp(hour, minute):
        if hour == 24:
            return day_start_ms(day + timedelta(days=1), HISTORY_ZONE)
        wall = datetime.combine(day, time(hour, minute), HISTORY_ZONE)
        seconds = wall.timestamp()
        if datetime.fromtimestamp(seconds, HISTORY_ZONE) != wall:
            raise Refusal("INVALID_ARGUMENT", "A window bound falls in a local clock gap")
        return int(seconds * 1000)

    return timestamp(sh, sm), timestamp(eh, em)


def audit_intervals(db, scope):
    history = defaultdict(list)
    for row in db.execute("SELECT workspace_id,ms,json_extract(payload,'$.on') AS 'on' FROM pipeline_facts "
                          "WHERE kind='ships' ORDER BY ms,seq"):
        history[row["workspace_id"]].append((row["ms"], bool(row["on"])))
    shipping = []
    for row in db.execute("SELECT workspace_id,ships_in_releases FROM pipelines"):
        workspace = row["workspace_id"]
        transitions = history[workspace]
        times = [ms for ms, _ in transitions]
        initial = not transitions[0][1] if transitions else bool(row["ships_in_releases"])
        shipping.append((workspace, times, [initial] + [enabled for _, enabled in transitions]))

    def possible_owners(state):
        if state.get("workspace_id") is not None:
            return {state["workspace_id"]}
        when = state["at_ms"]
        # The legacy receipt has no outcome ID. A release-setting change
        # and a window transition can have the same wall-clock timestamp.
        return {workspace for workspace, times, states in shipping
                if any(states[bisect_left(times, when):bisect_right(times, when) + 1])}

    intervals = []
    opened = defaultdict(list)
    wanted = {scope["workspace"]}
    for row in db.execute(AUDIT_TRANSITIONS, scope):
        state = json.loads(row["state"])
        start = state["opened_ms"]
        if start is None:
            continue
        owners = possible_owners(state)
        revision = state["revision"]
        closed = state["closed_ms"]
        if closed is None:
            matches = opened[start, revision]
            if owners and owners not in matches:
                matches.append(owners)
        else:
            matches = opened.get((start, revision - 1), [])
            compatible = [prior for prior in matches if prior & owners]
            if len(compatible) == 1:
                prior = compatible[0]
                matches.remove(prior)
                if prior & owners == wanted and start < closed:
                    intervals.append((start, closed))
    for (start, _), matches in opened.items():
        if matches == [wanted]:
            intervals.append((start, scope["end"]))
    return intervals


def build_to_live(store, db, scope, shipping):
    cycles, totals = [], defaultdict(int)
    shipped = set()
    for release in shipping:
        live = release["deployed_ms"]
        for number in release["items"]:
            if number in shipped:
                continue
            shipped.add(number)
            first = store._item_first_build(db, scope["workspace"], number)
            if first is None or not scope["start"] <= first["entered_ms"] <= live:
                continue
            build = first["entered_ms"]
            cycles.append(live - build)
            parameters = {**scope, "number": number, "build_seq": first["seq"], "build": build, "live": live}
            for row in db.execute(CYCLE_STAGES, parameters):
                elapsed = row["end_ms"] - row["entered_ms"]
                if elapsed > 0:
                    totals[row["stage_id"]] += elapsed
    total = sum(cycles)
    shares = [{"stage_id": stage, "duration_ms": elapsed, "share": elapsed / total}
              for stage, elapsed in sorted(totals.items())]
    return {"count": len(cycles), "median_ms": median(cycles) if cycles else 0,
            "total_ms": total, "stages": shares, "unrecorded_ms": max(0, total - sum(totals.values()))}


def build_starts(db, scope, shipping, ships_in_releases):
    deployments = [release["deployed_ms"] for release in shipping]
    starts = []
    needed = set()
    for row in db.execute(BUILD_STARTS, scope):
        payload = json.loads(row["payload"])
        started = row["ms"]
        index = bisect_right(deployments, started) - 1
        items = []
        for number in sorted(payload["numbers"]):
            tracked = db.execute(BUILD_NEEDS, {**scope, "number": number, "started": started}).fetchone()
            prerequisites = json.loads(tracked[0]) if tracked[0] is not None else None
            if prerequisites:
                needed.update(prerequisites)
            items.append({"number": number, "requires": prerequisites, "start_minus_ready_ms": None})
        starts.append({"piece_id": payload["piece"], "started_ms": started, "by": row["by"],
                       "live_release": shipping[index]["release"] if index >= 0 else None, "items": items})
    previous_live = None
    shipment_by_item = {}
    if starts and ships_in_releases:
        previous = db.execute("SELECT number FROM releases WHERE deployed_ms<:start "
                              "ORDER BY deployed_ms DESC,number DESC LIMIT 1", scope).fetchone()
        previous_live = previous["number"] if previous is not None else None
        if needed:
            shipment_by_item = {row["number"]: dict(row) for row in
                                db.execute(PREREQUISITE_SHIPMENTS, (_json(sorted(needed)),))}
    for start in starts:
        if start["live_release"] is None:
            start["live_release"] = previous_live
        for item in start["items"]:
            if item["requires"] is None:
                continue
            required = []
            for need in item["requires"]:
                shipment = shipment_by_item.get(need, {})
                required.append({"number": need, "release": shipment.get("release"),
                                 "deployed_ms": shipment.get("deployed_ms")})
            available = [need["deployed_ms"] for need in required if need["deployed_ms"] is not None]
            if available and len(available) == len(required):
                item["start_minus_ready_ms"] = start["started_ms"] - max(available)
            item["requires"] = required
    return starts


def forecast_revisions_at(state, forecast, receipt):
    actual = receipt["occurred_ms"]
    earlier = set()
    # A clock push recorded at occurrence has an order shared with forecasts.
    # A Live receipt or a push recorded later has only the wall-clock time.
    if forecast["milestone"] == "push" and receipt["recorded_ms"] == actual:
        for event in state["events"]:
            if (event["kind"] == "push" and event["by"] == receipt["by"]
                    and event["operation_id"] == receipt["operation_id"]):
                break
            if event["kind"] in ("forecast", "revise") and event["id"] == forecast["id"]:
                earlier.add((event["by"], event["kind"], event["operation_id"]))
    return [revision for revision in forecast["revisions"]
            if revision["recorded_ms"] < actual or (
                revision["recorded_ms"] == actual
                and (revision["by"], revision["kind"], revision["operation_id"]) in earlier)]


def daily_forecasts(store, db, scope, shipped):
    rows = []
    parameters = {**scope, "clock_prefix": PREFIX, "shipped": _json(shipped)}
    for piece in db.execute(FORECAST_PIECES, parameters):
        state = store._clock_state(db, piece["id"])
        live = store._clock_live(db, piece, store._clock_build(db, piece)) if piece["shipped_today"] else None
        moments = {"live": live, "push": state["pushes"][0] if state["pushes"] else None}
        for forecast in state["forecasts"]:
            receipt = moments[forecast["milestone"]]
            if receipt is None or not scope["start"] <= receipt["occurred_ms"] < scope["end"]:
                continue
            actual = receipt["occurred_ms"]
            revisions = forecast_revisions_at(state, forecast, receipt)
            if not revisions:
                continue
            original, latest = revisions[0]["deadline_ms"], revisions[-1]["deadline_ms"]
            rows.append({"piece_id": piece["id"], "id": forecast["id"], "milestone": forecast["milestone"],
                         "actual_ms": actual, "original_deadline_ms": original, "latest_deadline_ms": latest,
                         "original_error_ms": actual - original, "latest_error_ms": actual - latest})
    return sorted(rows, key=lambda row: (row["actual_ms"], row["piece_id"], row["id"]))


class PipelineReport:
    def _view_pipeline_report(self, db, actor, args):
        workspace = self._workspace(db, actor, args.get("workspace_id"))["id"]
        pipeline = self._pipeline_row(db, workspace)
        if pipeline is None:
            raise Refusal("PIPELINE_OFF", "This outcome has no pipeline")
        day = calendar_date(args.get("day"))
        window = args.get("window")
        start, end = report_bounds(day, window)
        scope = {"workspace": workspace, "start": start, "end": end}
        # Release records use the item numbers of the designated release pipeline.
        shipping = []
        if pipeline["ships_in_releases"]:
            shipping = [{"release": row["number"], "deployed_ms": row["deployed_ms"],
                         "items": json.loads(row["items"])} for row in db.execute(
                             "SELECT number,deployed_ms,items FROM releases WHERE deployed_ms>=:start "
                             "AND deployed_ms<:end ORDER BY deployed_ms,number", scope)]
        shipped = [item for release in shipping for item in release["items"]]
        waits = [{"piece_id": row["piece_id"], "round": row["round"], "entered_ms": row["entered_ms"],
                  "items": json.loads(row["numbers"])} for row in db.execute(WAIT_ARRIVALS, scope)]
        wait_items = _json(sorted({number for row in waits for number in row["items"]}))
        first_waits = [dict(row) for row in db.execute(FIRST_WAITS, {**scope, "items": wait_items})]
        starts = build_starts(db, scope, shipping, pipeline["ships_in_releases"])
        cycle = build_to_live(self, db, scope, shipping)
        audit = audit_intervals(db, scope)
        durations = defaultdict(list)
        inside = defaultdict(int)
        for row in db.execute(STAGE_DURATIONS, scope):
            stage = row["stage_id"]
            entered, left = row["entered_ms"], row["left_ms"]
            durations[stage].append(left - entered)
            inside[stage] += sum(max(0, min(left, closed) - max(entered, opened)) for opened, closed in audit)
        stages = []
        for stage in self._stages(db, workspace, current=False):
            values = durations[stage["stage_id"]]
            if values or stage["position"] is not None:
                stages.append({"stage_id": stage["stage_id"], "name": stage["name"], "count": len(values),
                               "median_ms": median(values) if values else 0, "worst_ms": max(values, default=0),
                               "inside_audit_ms": inside[stage["stage_id"]],
                               "outside_audit_ms": sum(values) - inside[stage["stage_id"]]})
        forecasts = daily_forecasts(self, db, scope, shipped)
        report = {"instance_id": self.instance_id, "workspace_id": workspace, "day": day.isoformat(),
                  "time_zone": HISTORY_ZONE.key, "window": window, "start_ms": start, "end_ms": end,
                  "shipments": shipping, "wait_arrivals": waits, "build_starts": starts,
                  "first_wait_arrivals": first_waits, "build_to_live": cycle,
                  "stages": stages, "forecasts": forecasts, "counts": {
                      "shipped_items": len(shipped), "wait_arrivals": len(waits), "build_starts": len(starts),
                      "forecasts_scored": len(forecasts),
                      "original_forecast_misses": sum(row["original_error_ms"] > 0 for row in forecasts),
                      "latest_forecast_misses": sum(row["latest_error_ms"] > 0 for row in forecasts)}}
        if pipeline["ships_in_releases"]:
            report["speed_window_card_drift"] = speed_window_card_drift(db, scope)
        if len(_json(report).encode("utf-8")) > LIMITS["http_envelope_bytes"]:
            raise Refusal("VIEW_TOO_LARGE", "The day's report exceeds the transport limit")
        return report
