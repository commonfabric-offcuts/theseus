from __future__ import annotations

"""First published day-cover promises and their verified release grades."""

from bisect import bisect_right
import json

from .contract import Refusal, _json
from .delivery import _now_ms
from .release_chart import MINUTE_MS, _parts, _pending_predictions, _previous_chart, _timestamp


def _prefix(workspace, kind):
    return 'prediction-miss:' + kind + ':' + workspace.encode('utf-8').hex() + ':'


def _read(db, key):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (key,)).fetchone()
    return json.loads(row[0]) if row else None


def _forecast(stands):
    if not stands or '"day_promises":' not in stands:
        return {}
    try:
        return _previous_chart(_parts(stands)[1])
    except ValueError:
        return {}


def remember_cover(store, db, message_id, before, stands, revision):
    chart = _forecast(stands)
    workspace = chart.get('prediction_workspace')
    if chart.get('version') != 6 or not isinstance(workspace, str) or chart == _forecast(before):
        return
    binding = _read(db, 'release_day_cover.v1:' + workspace)
    if not binding or binding.get('message_id') != message_id:
        return
    pipeline = store._pipeline_row(db, workspace)
    version = db.execute("SELECT version FROM workspaces WHERE id=?", (workspace,)).fetchone()
    current = dict(store._pipeline_snapshot_versions(db, pipeline), workspace=version[0])
    if chart.get('prediction_versions') != current:
        raise Refusal("REVISION_CONFLICT", "The pipeline changed while preparing the day forecast. Refresh it from the current queue.")
    try:
        day = chart['day']
        at = day['at_ms']
        bounds = chart.get('range')
        if not _timestamp(at) or (bounds and not bounds['start_ms'] <= at < bounds['end_ms']):
            return
        spans = _pending_predictions(chart, 'day_promises')
    except (KeyError, TypeError, ValueError):
        return
    if not spans:
        return
    starts = [start for start, _, _ in spans]
    recorded = _now_ms()
    prefix = _prefix(workspace, 'promise')
    entries = []
    for number, in db.execute("SELECT number FROM pipeline_items WHERE workspace_id=? AND section='next'", (workspace,)):
        slot = bisect_right(starts, number) - 1
        if slot >= 0 and number <= spans[slot][1]:
            promise = {'promised_ms': spans[slot][2], 'recorded_ms': recorded,
                       'message_id': message_id, 'cover_revision': revision}
            entries.append((prefix + str(number), _json(promise)))
    db.executemany("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO NOTHING", entries)


def record_release(store, db, workspace, release):
    prefix = _prefix(workspace, 'promise')
    actual = release['deployed_ms']
    items = []
    for number in release['items']:
        published = _read(db, prefix + str(number))
        promised = (published['promised_ms'] if published and published['recorded_ms'] <= actual else
                    store._chart_first_live(db, workspace, number, at_ms=actual))
        if promised is not None:
            difference = actual - promised
            minutes = (abs(difference) + MINUTE_MS // 2) // MINUTE_MS
            items.append({'number': number, 'promised_ms': promised,
                          'miss_minutes': -minutes if difference < 0 else minutes})
    if items:
        receipt = dict(release=release['release'], deployed_ms=actual, items=items)
        key = _prefix(workspace, 'release') + f"{release['release']:010d}"
        db.execute("INSERT INTO metadata(key,value) VALUES (?,?)", (key, _json(receipt)))


def release_grades(db, workspace, release):
    receipt = _read(db, _prefix(workspace, 'release') + f'{release:010d}')
    return receipt['items'] if receipt else ()


def item_grade(db, workspace, release, number):
    return next((row for row in release_grades(db, workspace, release) if row['number'] == number), None)


def readings(db, workspace, before, limit):
    prefix = _prefix(workspace, 'release')
    upper = prefix + ('~' if before is None else f'{before:010d}')
    rows = [json.loads(value) for value, in db.execute(
        "SELECT value FROM metadata WHERE key>=? AND key<? ORDER BY key DESC LIMIT ?", (prefix, upper, limit + 1))]
    return {'readings': rows[:limit], 'next_cursor': rows[limit - 1]['release'] if len(rows) > limit else None}
