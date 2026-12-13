from __future__ import annotations

"""A dated, read-only projection of pipeline and clock records."""

from bisect import bisect_right
from collections import defaultdict
from datetime import timedelta
import json
from statistics import median

from .contract import LIMITS, Refusal, _json
from .piece_clock import PREFIX
from .team_calendar import HISTORY_ZONE, calendar_date, day_start_ms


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
SELECT stage_id,left_ms-entered_ms AS duration FROM pipeline_stage_entries
WHERE workspace_id=:workspace AND left_ms>=:start AND left_ms<:end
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
        start = day_start_ms(day, HISTORY_ZONE)
        end = day_start_ms(day + timedelta(days=1), HISTORY_ZONE)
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
        starts = build_starts(db, scope, shipping, pipeline["ships_in_releases"])
        durations = defaultdict(list)
        for row in db.execute(STAGE_DURATIONS, scope):
            durations[row["stage_id"]].append(row["duration"])
        stages = []
        for stage in self._stages(db, workspace, current=False):
            values = durations[stage["stage_id"]]
            if values or stage["position"] is not None:
                stages.append({"stage_id": stage["stage_id"], "name": stage["name"], "count": len(values),
                               "median_ms": median(values) if values else 0, "worst_ms": max(values, default=0)})
        forecasts = daily_forecasts(self, db, scope, shipped)
        report = {"instance_id": self.instance_id, "workspace_id": workspace, "day": day.isoformat(),
                  "time_zone": HISTORY_ZONE.key, "start_ms": start, "end_ms": end,
                  "shipments": shipping, "wait_arrivals": waits, "build_starts": starts,
                  "stages": stages, "forecasts": forecasts, "counts": {
                      "shipped_items": len(shipped), "wait_arrivals": len(waits), "build_starts": len(starts),
                      "forecasts_scored": len(forecasts),
                      "original_forecast_misses": sum(row["original_error_ms"] > 0 for row in forecasts),
                      "latest_forecast_misses": sum(row["latest_error_ms"] > 0 for row in forecasts)}}
        if len(_json(report).encode("utf-8")) > LIMITS["http_envelope_bytes"]:
            raise Refusal("VIEW_TOO_LARGE", "The day's report exceeds the transport limit")
        return report
