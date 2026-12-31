from __future__ import annotations

import json
import os
import re
import stat
from bisect import bisect_left, bisect_right
from datetime import date, datetime, time, timedelta, timezone
from itertools import islice
from math import floor
from pathlib import Path
from statistics import median
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from .cover_values import STANDS_CHARS
from .delivery import _now_ms
from .releases import rollback_words

VISIBLE_RELEASES = 40
DAY_RELEASES = 12
MEDIAN_WINDOW = 10
MAX_PROJECTED = 10
UP_NEXT_COUNT = 4
PACE_HOURS = 6
PROJECTED_CHARS = 6 * 1024
MIN_SIZE_SAMPLES = 5
SIZE_ORDER = {None: 0, 'small': 1, 'medium': 2, 'large': 3}
GAP_CAP_MINUTES = 60
LEAD_CAP_MINUTES = 120
MINUTE_MS = 60_000
PACE_WINDOW_MS = PACE_HOURS * 60 * MINUTE_MS
MAX_DATE_MS = 8_640_000_000_000_000
MAX_SAFE_ID = (1 << 53) - 1
MAX_DEPLOY_RECEIPT_BYTES = 1024 * 1024
SCHEMA_VERSION = re.compile(r'[0-9]+')
FENCE = re.compile(r'^ {0,3}(`{3,}|~{3,})(.*)$')
LANGUAGE = 'theseus-chart'
RELEASE_STATUS = 'Release status: '
ROLLBACK_PREFIX = '\n\n**Automatic rollback note** · '
ROLLBACK_NOTE = re.compile(
    re.escape(ROLLBACK_PREFIX) + r'Release [0-9]+ · Rollback of Release [0-9]+ to Release [0-9]+(?=\r?\n|$)')
HEALTH_WARNING = 'Health warning: '
PASSAGES = '\nRelease passages\n'
LEAD_PASSAGES = '\nLead time passages\n'
PROJECTED_PASSAGES = '\nProjected passages\n'
DAY_FORECAST_PASSAGES = '\nDay forecast passages\n'
WAIT_WORDS = {
    None: 'ready to land',
    'landing_path': 'landing path not checked yet, so estimated as judged',
    'build': 'still being built',
    'auditor': "waiting for the auditor's approval",
    'local_comparison': 'waiting for the Node comparison with live',
    'hosted_evidence': 'waiting for its judged evidence',
    'holding_ask': 'held by an Ask',
    'hands_on': 'hands-on work, so estimated without a landing',
    'landing_offer': 'waiting for its landing offer to go out',
    'landing_slot': 'waiting for the landing slot',
}


def _recent_releases(view, *, visible, since=None):
    remaining = visible + MEDIAN_WINDOW
    records, cursor = [], None
    while True:
        args = {'limit': remaining or VISIBLE_RELEASES, 'order': 'deployment'}
        if cursor is not None:
            args['cursor'] = cursor
        page = view('releases', args)
        records.extend(page['items'])
        remaining = max(0, remaining - len(page['items']))
        cursor = page.get('next_cursor')
        if cursor is None or (not remaining and (since is None or records[-1]['deployed_ms'] < since)):
            break
    return list(reversed(records))


def _range_releases(view, window, now):
    args = {'limit': VISIBLE_RELEASES, 'order': 'deployment',
            'before_deployed_ms': min(window['end_ms'], now + 1)}
    records, warmup = [], 0
    while True:
        page = view('releases', args)
        for row in page['items']:
            records.append(row)
            if row['deployed_ms'] < window['start_ms']:
                warmup += 1
                if warmup == MEDIAN_WINDOW:
                    return list(reversed(records))
        cursor = page.get('next_cursor')
        if cursor is None:
            return list(reversed(records))
        args['cursor'] = cursor


def _deploy_receipt(path):
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_DEPLOY_RECEIPT_BYTES:
            return {}
        raw = stream.read(MAX_DEPLOY_RECEIPT_BYTES + 1)
    value = json.loads(raw) if len(raw) <= MAX_DEPLOY_RECEIPT_BYTES else None
    return value if isinstance(value, dict) else {}


def _recorded_schema_step(receipt):
    if set(receipt) == {'skipped', 'schema', 'why'}:
        version = receipt['schema']
        if receipt['skipped'] is True and isinstance(version, str) and SCHEMA_VERSION.fullmatch(version):
            return False
        return None
    if set(receipt) != {'exit', 'stdout', 'stderr'} or type(receipt['exit']) is not int or receipt['exit'] != 0:
        return None
    if not isinstance(receipt['stdout'], str):
        return None
    result = json.loads(receipt['stdout'])
    if not isinstance(result, dict) or result.get('ok') is not True or 'error' in result:
        return None
    before, after = result.get('from_version'), result.get('schema_version')
    if not all(isinstance(version, str) and SCHEMA_VERSION.fullmatch(version) for version in (before, after)):
        return None
    if result.get('migrated') is False and before == after:
        return False
    if result.get('migrated') is True:
        before, after = before.lstrip('0'), after.lstrip('0')
        if (len(after), after) > (len(before), before):
            return True
    return None


def _schema_step(record):
    evidence = record.get('evidence')
    commit = record.get('commit')
    if not isinstance(evidence, str) or not isinstance(commit, str) or not Path(evidence).is_absolute():
        return None
    directory = Path(evidence)
    try:
        step = _recorded_schema_step(_deploy_receipt(directory / '06-migrate.json'))
        if step is None:
            return None
        # The writer replaces the plan before the migration receipt on any rerun.
        plan = _deploy_receipt(directory / '02-release.json').get('record')
        if (not isinstance(plan, dict) or type(plan.get('release')) is not int
                or plan['release'] != record['release'] or plan.get('commit') != commit):
            return None
    except (OSError, ValueError, RecursionError):
        return None
    return step


def _build_entries(item):
    pieces = [piece for piece in item['pieces'] if piece['kind'] == 'piece' and piece['started']]
    if not pieces:
        return []
    last = max(pieces, key=lambda piece: piece['started']['ms'])
    return [entry for entry in last['stages_so_far'] if entry['stage_id'] == 'build']


def _building_ms(entries, deployed):
    total, froze = 0, False
    previous_end = 0
    for entry in entries:
        start, left = entry['entered_ms'], entry.get('left_ms')
        if not _timestamp(left) or not previous_end <= start <= left:
            return None
        freeze = entry.get('build_freeze_ms')
        if freeze is not None:
            if not _timestamp(freeze) or not start <= freeze <= left:
                return None
            froze = True
        end = left if freeze is None else freeze
        if end > deployed:
            return None
        total += end - start
        previous_end = left
    return total if froze else None


def _review_rounds(item):
    return max((entry['round'] for piece in item['pieces'] if piece['kind'] == 'piece'
                for entry in piece['stages_so_far'] if entry['stage_id'] == 'review'), default=None)


def _approved_review(history, deployed):
    pieces = [piece for piece in history if piece['kind'] == 'piece'
              and piece['started'] and piece['started']['ms'] <= deployed]
    if not pieces:
        return None
    piece = max(pieces, key=lambda candidate: candidate['started']['ms'])
    approval = (piece.get('approval') or {}).get('at_ms')
    visits = [entry for entry in piece['stages_so_far'] if entry['stage_id'] == 'review'
              and entry.get('left_outcome') == 'approved'
              and type(entry.get('left_ms')) is int and type(entry.get('entered_ms')) is int
              and entry['entered_ms'] <= entry['left_ms'] <= deployed
              and (approval is None or entry['left_ms'] == approval)]
    if not visits:
        return None
    visit = max(visits, key=lambda entry: entry['left_ms'])
    return visit['entered_ms'], visit['left_ms'], (piece.get('freeze') or {}).get('judged')


def _sample_steps(record, reviews, samples):
    if not reviews or any(review is None for review in reviews):
        return
    measurements = record.get('measurements') or {}
    train = measurements.get('train')
    train_kind = train.get('kind') if isinstance(train, dict) else None
    if train_kind == 'ordinary':
        path = 'ordinary'
    elif (train_kind == 'judged-first' or isinstance(measurements.get('judged_tree'), dict)
          or any(review[2] is True for review in reviews)):
        path = 'judged'
    elif all(review[2] is False for review in reviews):
        path = 'ordinary'
    else:
        return
    review_time = max(left - entered for entered, left, _ in reviews)
    landing_time = record['deployed_ms'] - max(left for _, left, _ in reviews)
    samples[path].append((review_time, landing_time))


def _largest_size(sizes):
    return max(sizes, key=SIZE_ORDER.__getitem__, default=None)


def _pipeline_items(view, args, page):
    while True:
        yield from page['items']
        cursor = page.get('next_cursor')
        if cursor is None:
            return
        page = view('pipeline', dict(args, cursor=cursor))


def _ordered_forecast_groups(view, workspace):
    args = {'workspace_id': workspace, 'section': 'now'}
    head = view('pipeline', args)
    if not (head.get('pipeline') or {}).get('enabled'):
        return
    now = {item['number']: item for item in _pipeline_items(view, args, head)}
    seen = set(now)
    release = head.get('release_piece')
    pieces = ([release] if release else []) + head.get('pieces', [])
    now_groups = 0
    for piece in pieces:
        members = [now.pop(number) for number in piece['items'] if number in now]
        if members:
            yield members
            now_groups += 1
    for item in now.values():
        yield [item]
        now_groups += 1
    remaining = MAX_PROJECTED - now_groups
    args = {'workspace_id': workspace, 'section': 'next', 'limit': remaining if remaining > 0 else MAX_PROJECTED}
    for item in _pipeline_items(view, args, view('pipeline', args)):
        if item['number'] not in seen:
            yield [item]
            seen.add(item['number'])


def _forecast_groups(view, workspace, *, person_waits):
    ordered = _ordered_forecast_groups(view, workspace)
    groups = list(islice(ordered, MAX_PROJECTED))
    if not person_waits or len(groups) < MAX_PROJECTED or any(
            not any(item.get('waiting_for') for item in group) for group in groups):
        return groups, False
    # All visible slots would be held. Look for the first buildable estimate
    # using the normal bounded pipeline pages, keeping only a full chart's rows.
    more_waiting = False
    for group in ordered:
        if not any(item.get('waiting_for') for item in group):
            return [*groups[:-1], group], True
        more_waiting = True
    return groups, more_waiting


def _chart_json(value):
    words = json.dumps(value, separators=(',', ':'), ensure_ascii=True, allow_nan=False)
    # In compact ASCII JSON, only strings can contain spaces. Keep runs through cover whitespace folding.
    return words.replace('  ', r'\u0020\u0020')


def _minutes(value):
    return 'unavailable' if value is None else f'{value:.2f}'.rstrip('0').rstrip('.') + ' min'


def _audit_words(items):
    rounds = [item.get('review_rounds') for item in items]
    if not rounds or None in rounds:
        return 'Audit: history unavailable'
    count = max(rounds)
    return 'Audit: passed first time' if count == 1 else f'Audit: {count} rounds'


def _release_passage(row, predicted):
    fields = [f"Release {row['release']}"]
    if 'rollback' in row:
        fields.append(row['rollback'])
    if predicted is not None:
        difference = (row['deployed_ms'] - predicted) / MINUTE_MS
        result = 'on time' if difference == 0 else f'{_minutes(abs(difference))} {"late" if difference > 0 else "early"}'
        fields.append(f'Prediction: {result}')
    for item in row['items']:
        if 'prediction_miss' in item:
            minutes = item['prediction_miss']['miss_minutes']
            grade = f"{abs(minutes)} min {'late' if minutes > 0 else 'early'}" if minutes else 'on time'
            fields.append(f"#{item['number']} promise: {grade}")
    fields.extend((f"Since previous release {_minutes(row.get('gap_minutes'))}",
                   f"Lead time {_minutes(row.get('lead_minutes'))}"))
    fields.append(_audit_words(row['items']))
    items = ' · '.join(f"#{item['number']} {item.get('title', '')}".strip() for item in row['items'])
    items = ' '.join(items.split())
    fields.append((items[:149].rstrip() + '…' if len(items) > 150 else items) or 'No pipeline items')
    if 'schema_step' in row:
        fields.append('Schema step' if row['schema_step'] else 'No schema step')
    words = ' · '.join(fields)
    return words if len(words) <= 400 else words[:399].rstrip() + '…'


def _whole_time(elapsed_ms):
    minutes = (elapsed_ms + MINUTE_MS // 2) // MINUTE_MS
    hours, minutes = divmod(minutes, 60)
    return f'{hours} h {minutes:02d}' if hours else f'{minutes} min'


def _lead_passage(row):
    fields = [f"Release {row['release']}"]
    if 'rollback' in row:
        fields.append(row['rollback'])
    if row['lead_minutes'] is not None:
        fields.append(f"Lead time {_whole_time(round(row['lead_minutes'] * MINUTE_MS))}")
    for item in row['items']:
        building = item['building_ms']
        start = item['first_build_ms']
        split = 'Split unknown' if building is None else (
            f'Building {_whole_time(building)} · Waiting {_whole_time(row["deployed_ms"] - start - building)}')
        filed = item['filed_to_build_ms']
        detail = f"#{item['number']} {item['title']} · {split}"
        if filed:
            detail += f' · Filed {_whole_time(filed)} before Build'
        fields.append(detail)
    if not row['items']:
        fields.append('No pipeline items')
    fields.append(_audit_words(row['items']))
    words = ' · '.join(' '.join(field.split()) for field in fields)
    return words if len(words) <= 400 else words[:399].rstrip() + '…'


def _projected_passage(row):
    if 'item_numbers' in row:
        items = ', '.join(f'#{number[0]}–#{number[1]}' if isinstance(number, list) else f'#{number}'
                          for number in row['item_numbers'])
    else:
        items = ' · '.join(f"#{item['number']} {item['title']}".strip() for item in row['items'])
    items = ' '.join(items.split())
    if len(items) > 150:
        items = items[:149].rstrip() + '…'
    if row.get('waiting_for'):
        words = ' · '.join(('Projected', items, 'waiting on ' + ', '.join(row['waiting_for'])))
        return words if len(words) <= 400 else words[:399].rstrip() + '…'
    return ' · '.join(('Projected', items, WAIT_WORDS[row['waiting_on']],
                       f"projected gap {_minutes(row['gap_minutes'])}"))


def _chart_fence(data):
    # Rollback words use the existing saved passages. Readers that predate
    # this marker can still parse its chart and display the literal labels.
    rows = [{key: value for key, value in row.items() if key != 'rollback'} for row in data['releases']]
    words = _chart_json(dict(data, releases=rows))
    day = data.get('day') if data['version'] == 6 else None
    window = data.get('range')
    day_visible = day and day.get('time_zone') and (
        not window or window['start_ms'] <= day['at_ms'] < window['end_ms'])
    if data['version'] in (4, 5, 6) and data['releases']:
        predictions = data.get('release_predictions', {})
        words += PASSAGES + '\n'.join(_release_passage(row, predictions.get(str(row['release']))) for row in data['releases'])
        if data.get('lead_split') is True:
            words += LEAD_PASSAGES + '\n'.join(map(_lead_passage, data['releases']))
    if day_visible:
        words += DAY_FORECAST_PASSAGES + '\n'.join(_day_forecast_passages(day))
    if data['version'] == 5 and data['projected']:
        words += PROJECTED_PASSAGES + '\n'.join(map(_projected_passage, data['projected']))
    return '```theseus-chart\n' + words + '\n```'


def _compact_item_numbers(items):
    numbers = []
    for item in items:
        number = item['number']
        if numbers:
            previous = numbers[-1]
            first, last = previous if isinstance(previous, list) else (previous, previous)
            if number == last + 1:
                numbers[-1] = [first, number]
                continue
        numbers.append(number)
    return numbers


def _fit_projected_titles(rows):
    if len(_chart_json(rows)) <= PROJECTED_CHARS:
        return
    titles = {item['number']: item['title'] for row in rows for item in row['items']}

    def shorten(length):
        for row in rows:
            for item in row.get('items', ()):
                title = titles[item['number']]
                item['title'] = title if len(title) <= length else title[:length].rstrip() + '…'

    low, high = 0, max(map(len, titles.values()))
    shorten(low)
    if len(_chart_json(rows)) > PROJECTED_CHARS:
        for row in sorted(rows, key=lambda row: len(row['items']), reverse=True):
            row['item_numbers'] = _compact_item_numbers(row.pop('items'))
            if len(_chart_json(rows)) <= PROJECTED_CHARS:
                break
        else:
            # If the numbers alone exceed the forecast target, the cover's size limit still applies.
            return
        shorten(high)
        if len(_chart_json(rows)) <= PROJECTED_CHARS:
            return
    while high - low > 1:
        length = (low + high) // 2
        shorten(length)
        if len(_chart_json(rows)) <= PROJECTED_CHARS:
            low = length
        else:
            high = length
    shorten(low)


def _projected_rows(groups, build_estimates, fallback, samples, version):
    steps = {path: tuple(median(step) / MINUTE_MS for step in zip(*pairs[-MEDIAN_WINDOW:]))
             for path, pairs in samples.items() if pairs}
    projected = []
    previous_live = 0
    for group in groups:
        size = _largest_size(item['size'] for item in group)
        size_estimate = build_estimates.get(size, fallback)
        row = {'items': [{field: item[field] for field in ('number', 'title', 'size')} for item in group],
               'gap_minutes': size_estimate}
        if version == 5:
            waiting = list(dict.fromkeys(name for item in group for name in item.get('waiting_for', ())))
            if waiting:
                projected.append(dict(row, gap_minutes=0, waiting_on='holding_ask', waiting_for=waiting))
                continue
            if all(item.get('hands_on') for item in group):
                projected.append(dict(row, waiting_on='hands_on'))
                previous_live += size_estimate
                continue
            # Items in a projected group share the release or build piece.
            facts = group[0].get('forecast') or {'path': 'judged', 'waiting_on': 'landing_path'}
            stage = (group[0].get('stage') or {}).get('stage_id')
            review, landing = steps.get(facts['path'], (0, fallback))
            time_to_review = size_estimate if stage in (None, 'build') else 0
            needs_review = stage in (None, 'build', 'review') or facts['waiting_on'] == 'auditor'
            ready = time_to_review + (review if needs_review else 0)
            # Landings use one slot in order. Review can finish while a previous item lands.
            gap = max(0, ready - previous_live) + landing
            previous_live += gap
            row.update(gap_minutes=gap, waiting_on=facts['waiting_on'])
        projected.append(row)
    _fit_projected_titles(projected)
    return projected


def snapshot(view, workspace, *, version=4, previous_stands='', release_day=None, historical_item=None,
             schema_step=_schema_step):
    projected_at = _now_ms()
    visible = DAY_RELEASES if version == 6 else VISIBLE_RELEASES
    since = projected_at - PACE_WINDOW_MS if version == 6 else None
    previous = _previous_chart(_parts(previous_stands)[1]) if version == 6 else {}
    window = _calendar_range(release_day, previous) if version == 6 else None
    if window is not None:
        records = _range_releases(view, window, projected_at)
        since = max(since, window['start_ms'])
    else:
        records = _recent_releases(view, visible=visible, since=since)
    if not records and version != 6:
        raise ValueError('No releases have been recorded to chart.')
    recent = [[row['release'], row['deployed_ms'], row['items']] for row in records
              if since is not None and since <= row['deployed_ms'] <= projected_at]
    pending, recorded_shipments = (), set()
    if version == 6:
        if previous.get('build_allowance') is True:
            pending = _pending_predictions(previous, 'day_predictions')
        recorded_shipments.update(number for row in records for number in row['items'])
    if window is None:
        records = records[-(visible + MEDIAN_WINDOW):]
        first = max(0, len(records) - visible)
    else:
        first = bisect_left([row['deployed_ms'] for row in records], window['start_ms'])
    gaps = [None] + [(right['deployed_ms'] - left['deployed_ms']) / MINUTE_MS
                     for left, right in zip(records, records[1:])]
    items = {}
    releases = []
    by_size = {'small': [], 'medium': []}
    samples = {'ordinary': [], 'judged': []}
    for index in range(first, len(records)):
        record = records[index]
        deployed = record['deployed_ms']
        shipped = []
        sizes = []
        reviews = []
        for number in record['items']:
            if number not in items:
                item_args = {'workspace_id': workspace, 'number': number}
                result = historical_item(item_args) if historical_item else view('pipeline_item', item_args)
                if (window is not None or historical_item) and (result.get('error') or {}).get('code') == 'NOT_FOUND':
                    items[number] = ('Title unavailable', [], None, None, (), None, None)
                else:
                    item = result['item']
                    filed = min((event['ms'] for event in item.get('events', ()) if event['kind'] == 'added'),
                                default=None)
                    items[number] = (item['title'], _build_entries(item), _review_rounds(item), item.get('size'),
                                     item['pieces'] if version == 5 else (), item.get('prediction_miss'), filed)
            title, builds, rounds, size, history, grade, filed = items[number]
            build = min((entry['entered_ms'] for entry in builds), default=None)
            if build is not None and build > deployed:
                build = None
            sizes.append(size)
            if version == 5:
                reviews.append(_approved_review(history, deployed))
            shipped_item = {'number': number, 'title': title, 'review_rounds': rounds, 'first_build_ms': build}
            if version == 6:
                shipped_item['building_ms'] = _building_ms(builds, deployed)
                shipped_item['filed_to_build_ms'] = build - filed if build is not None and filed is not None and filed <= build else None
                if grade is not None:
                    shipped_item['prediction_miss'] = grade
            shipped.append(shipped_item)
        known_leads = [(deployed - item['first_build_ms']) / MINUTE_MS for item in shipped
                       if item['first_build_ms'] is not None]
        recent_gaps = [gap for gap in gaps[max(0, index + 1 - MEDIAN_WINDOW):index + 1] if gap is not None]
        releases.append({'release': record['release'], 'deployed_ms': deployed, 'gap_minutes': gaps[index],
                         'median_10_minutes': median(recent_gaps) if recent_gaps else None,
                         'lead_minutes': max(known_leads, default=None), 'items': shipped})
        rollback = rollback_words(record)
        if rollback:
            releases[-1]['rollback'] = rollback
        step = schema_step(record)
        if step is not None:
            releases[-1]['schema_step'] = step
        size = _largest_size(sizes) if version < 6 else None
        if size in by_size and gaps[index] is not None:
            by_size[size].append(gaps[index])
        if version == 5:
            _sample_steps(record, reviews, samples)
    if version == 6:
        chart = _day_snapshot(view, workspace, projected_at, releases, recent, pending, recorded_shipments, window)
        if window is not None:
            chart['range'] = window
        return chart
    estimates = {size: median(values) for size, values in by_size.items() if len(values) >= MIN_SIZE_SAMPLES}
    fallback = releases[-1]['median_10_minutes'] or 0
    groups, more_waiting = _forecast_groups(view, workspace, person_waits=version == 5)
    projected = _projected_rows(groups, estimates, fallback, samples, version)
    chart = {'version': version, 'kind': 'dev_releases', 'gap_cap_minutes': GAP_CAP_MINUTES,
             'lead_cap_minutes': LEAD_CAP_MINUTES, 'releases': releases,
             'projected_at_ms': projected_at, 'projected': projected}
    if more_waiting:
        chart['more_waiting'] = True
    return chart


def _pace_window(at, window):
    return min(PACE_WINDOW_MS, max(0, at - window['start_ms'])) if window else PACE_WINDOW_MS


def _blocked_next(groups):
    rows = []
    for needs, items in groups.items():
        title = items[0]['title'].split()
        for item in items[1:]:
            shared = 0
            for left, right in zip(title, item['title'].split()):
                if left != right:
                    break
                shared += 1
            title = title[:shared]
        rows.append({'numbers': _compact_item_numbers(items), 'needs': list(needs),
                     'title': ' '.join(title)[:150]})
    return rows


def _day_snapshot(view, workspace, now, releases, recent, pending, shipped, window):
    args = {'workspace_id': workspace, 'section': 'next', 'chart_forecast_at_ms': now}
    # Resolve any saved numbers the releases already in hand could not settle.
    missing = [[start, end] for start, end, _ in _without_shipped(pending, sorted(shipped))]
    first = dict(args, waiting_now_limit=UP_NEXT_COUNT)
    if missing:
        first['shipment_ranges'] = missing
    page = view('pipeline', first)
    if missing:
        if 'matched_shipments' not in page:
            raise ValueError('The pipeline did not return the recorded shipments for the saved times.')
        shipped.update(page['matched_shipments'])
    upcoming, held, asks = [], [], []
    for item in page.get('waiting_now', ()):
        names = item['waiting_for']
        wait = ', '.join(names)
        first = item.get('chart_first_live_ms')
        if not _timestamp(first):
            first = None
        held.append({'number': item['number'], 'title': item['title'], 'waiting_for': names,
                     'wait': wait, 'hold': wait, 'first_ms': first, 'late_minutes': _past_due_minutes(first, now)})
        asks.extend(dict(ask, number=item['number']) for ask in item.get('waiting_asks', ()))
    queue, blocked = [], {}
    for item in _pipeline_items(view, args, page):
        needs = tuple(sorted({need['number'] for need in item.get('needs', ()) if not need['shipped']}))
        if needs:
            blocked.setdefault(needs, []).append(item)
            continue
        queue.append(item['number'])
        if len(upcoming) == UP_NEXT_COUNT:
            continue
        people = item.get('waiting_for')
        checked_wait = (item.get('forecast') or {}).get('waiting_on')
        wait = None
        if people:
            wait = ', '.join(people)
        elif item.get('hands_on'):
            wait = 'hands-on'
        elif checked_wait == 'hosted_evidence':
            wait = WAIT_WORDS[checked_wait]
        stage = item.get('stage') or {}
        hold = wait
        if hold is None:
            if stage.get('stage_id') == 'review' and stage.get('round'):
                hold = f"audit round {stage['round']}"
            elif checked_wait in ('auditor', 'holding_ask'):
                hold = WAIT_WORDS[checked_wait]
        row = {'number': item['number'], 'title': item['title'], 'wait': wait, 'hold': hold,
               'build_allowance_ms': item.get('chart_build_allowance_ms'),
               'build_entry_ms': item.get('chart_first_live_ms')}
        if people:
            row['waiting_for'] = people
            asks.extend(dict(ask, number=item['number']) for ask in item.get('waiting_asks', ()))
        upcoming.append(row)
    shipped_count = len({number for _, _, numbers in recent for number in numbers})
    sample = _pace_window(now, window)
    return {'version': 6, 'kind': 'dev_releases', 'gap_cap_minutes': GAP_CAP_MINUTES,
            'lead_cap_minutes': LEAD_CAP_MINUTES, 'releases': releases, 'build_allowance': True, 'lead_split': True,
            **({'chart_asks': asks} if asks else {}),
            'recorded_shipments': sorted(shipped),
            'prediction_workspace': workspace, 'prediction_versions': page.get('relevant_versions'),
            'day': {'at_ms': now, 'items_left': len(queue), 'queue': queue, 'shipped_items': shipped_count,
                    'pace_per_hour': shipped_count * (60 * MINUTE_MS) / sample if sample else 0, 'recent_releases': recent,
                    **({'held_now': held} if held else {}),
                    **({'blocked_next': _blocked_next(blocked)} if blocked else {}),
                    'up_next': upcoming}}


def _parts(stands):
    """Return the standing text, the chart fence, and the text after it."""
    offset, opening, marker, chart, found = 0, 0, None, False, None
    for line in stands.splitlines(keepends=True):
        match = FENCE.fullmatch(line.rstrip('\r\n'))
        if match:
            run, info = match[1], match[2].strip()
            if marker:
                if run[0] == marker[0] and len(run) >= len(marker) and not info:
                    if chart:
                        if found:
                            raise ValueError('Keep one theseus-chart fence in the cover before updating it.')
                        found = opening, offset + len(line.rstrip('\r\n'))
                    marker = None
            elif run[0] not in info:
                marker, opening, chart = run, offset, info.lower() == LANGUAGE
        offset += len(line)
    if marker and (chart or not found):
        raise ValueError('Close the unfinished code fence in the cover before updating the chart.')
    if found:
        return stands[:found[0]], stands[found[0]:found[1]], stands[found[1]:]
    return stands + ('\n\n' if stands else ''), '', ''


def _previous_chart(fence):
    try:
        payload = '\n'.join(fence.splitlines()[1:-1])
        chart = json.loads(payload.partition(PASSAGES)[0].partition(DAY_FORECAST_PASSAGES)[0])
    except (ValueError, RecursionError):
        return {}
    return chart if isinstance(chart, dict) and chart.get('version') in (3, 4, 5, 6) else {}


def _timestamp(value):
    return type(value) is int and 0 <= value <= MAX_DATE_MS


def _past_due_minutes(first, now):
    return (now - first) // MINUTE_MS if first is not None and now > first else None


def _item_number(value):
    return type(value) is int and 1 <= value <= MAX_SAFE_ID


def _pending_predictions(previous, field='first_predictions'):
    groups = previous.get(field, [])
    if not isinstance(groups, list):
        raise ValueError('The previous chart has invalid first predictions.')
    spans, last_time = [], -1
    for group in groups:
        if (not isinstance(group, list) or len(group) != 2 or not _timestamp(group[0])
                or group[0] <= last_time or not isinstance(group[1], list) or not group[1]):
            raise ValueError('The previous chart has invalid first predictions.')
        stamp, numbers = group
        last_time = stamp
        for number in numbers:
            if _item_number(number):
                spans.append((number, number, stamp))
            elif (isinstance(number, list) and len(number) == 2
                  and all(map(_item_number, number)) and number[0] < number[1]):
                spans.append((number[0], number[1], stamp))
            else:
                raise ValueError('The previous chart has invalid first predictions.')
    spans.sort()
    last = 0
    for start, end, _ in spans:
        if start <= last:
            raise ValueError('The previous chart has invalid first predictions.')
        last = end
    return spans


def _without_shipped(spans, shipped):
    for start, end, stamp in spans:
        for index in range(bisect_left(shipped, start), bisect_right(shipped, end)):
            number = shipped[index]
            if start < number:
                yield start, number - 1, stamp
            start = number + 1
        if start <= end:
            yield start, end, stamp


def _prediction_groups(spans):
    merged = []
    for start, end, stamp in sorted(spans):
        if merged and merged[-1][1] + 1 == start and merged[-1][2] == stamp:
            merged[-1][1] = end
        else:
            merged.append([start, end, stamp])
    by_time = {}
    for start, end, stamp in merged:
        by_time.setdefault(stamp, []).append(start if start == end else [start, end])
    return sorted(by_time.items())


def _forecast_anchor(chart):
    deployed = chart['releases'][-1]['deployed_ms']
    return max(deployed, chart['projected_at_ms']) if chart['version'] == 5 else deployed


def _keep_predictions(chart, previous):
    old = _pending_predictions(previous)
    starts = [span[0] for span in old]

    def first_time(number):
        index = bisect_right(starts, number) - 1
        if index >= 0 and number <= old[index][1]:
            return old[index][2]
        return None

    kept = previous.get('release_predictions', {})
    if not isinstance(kept, dict) or not all(_timestamp(stamp) for stamp in kept.values()):
        raise ValueError('The previous chart has invalid release predictions.')
    shipped, released = set(), {}
    for row in chart['releases']:
        key = str(row['release'])
        numbers = [item['number'] for item in row['items']]
        shipped.update(numbers)
        stamp = kept.get(key)
        if stamp is None:
            stamp = max((first for first in map(first_time, numbers) if first is not None), default=None)
        if stamp is not None:
            released[key] = stamp

    pending = list(_without_shipped(old, sorted(shipped)))
    covered = set(shipped)
    stamp = _forecast_anchor(chart)
    for index, row in enumerate(chart['projected']):
        # Match the displayed forecast, including the first row's floor and rounded gaps.
        stamp += floor(row['gap_minutes'] * MINUTE_MS + 0.5)
        if index == 0:
            stamp = max(stamp, chart['projected_at_ms'])
        if not _timestamp(stamp):
            raise ValueError('The projected live time is out of range.')
        if row.get('waiting_for'):
            continue
        numbers = row.get('item_numbers')
        if numbers is None:
            numbers = [item['number'] for item in row['items']]
        for span in numbers:
            start, end = span if isinstance(span, list) else (span, span)
            for number in range(start, end + 1):
                if number not in covered and first_time(number) is None:
                    pending.append((number, number, stamp))
                    covered.add(number)

    return dict(chart, first_predictions=_prediction_groups(pending), release_predictions=released)


def _day_at(chart, previous, at, zone):
    day = chart['day']
    count, shipped_count = day['items_left'], day['shipped_items']
    sample = _pace_window(day['at_ms'], chart.get('range'))
    expected = at + round(count * sample / shipped_count) if count and shipped_count and sample else None
    gap = chart['releases'][-1]['median_10_minutes'] if chart['releases'] else None
    slow = at + round(count * gap * MINUTE_MS) if expected is not None and gap is not None else None
    if slow is not None and slow <= expected:
        slow = None

    shipped = chart.get('recorded_shipments')
    if shipped is None:
        shipped = {item['number'] for row in chart['releases'] for item in row['items']}
        shipped.update(number for _, _, numbers in day['recent_releases'] for number in numbers)
    uses_allowance = chart.get('build_allowance') is True
    previous_times = ()
    if uses_allowance == (previous.get('build_allowance') is True):
        previous_times = _pending_predictions(previous, 'day_predictions')
    started = {item['number'] for item in day['up_next'] if item.get('build_entry_ms') is not None}
    pending = list(_without_shipped(previous_times, sorted(set(shipped) | started)))
    starts = [span[0] for span in pending]
    added, rows = [], []
    for position, snapshot_item in enumerate(day['up_next'], 1):
        item = dict(snapshot_item)
        number = item['number']
        allowance = item.pop('build_allowance_ms', None)
        entry_time = item.pop('build_entry_ms', None)
        index = bisect_right(starts, number) - 1
        if index >= 0 and number <= pending[index][1]:
            first = pending[index][2]
        else:
            first = entry_time
            if first is None and not item['wait']:
                if uses_allowance and allowance is not None and shipped_count and sample:
                    queue_wait = round((position - 1) * sample / shipped_count)
                    first = at + queue_wait + allowance
                elif not uses_allowance and shipped_count and sample:
                    first = at + round(position * sample / shipped_count)
            if _timestamp(first):
                added.append((number, number, first))
            else:
                first = None
        rows.append(dict(item, first_ms=first, late_minutes=_past_due_minutes(first, day['at_ms'])))
    published = dict(day, at_ms=at, expected_ms=expected, slow_ms=slow, up_next=rows,
                     time_zone=getattr(zone, 'key', 'UTC'))
    queue = published.pop('queue', None)
    data = dict(chart, day_predictions=_prediction_groups(pending + added), day=published)
    if queue is not None:
        data['day_promises'] = []
        if expected is not None:
            named = {row['number']: row['first_ms'] for row in rows if row['first_ms'] is not None}
            promises = [(number, number, named.get(number, at + round(position * sample / shipped_count)))
                        for position, number in enumerate(queue, 1)]
            data['day_promises'] = _prediction_groups(promises)
            # The finish promise covers the latest of the item times shown on this cover.
            finish = max(expected, max(stamp for _, _, stamp in promises))
            published.update(expected_ms=finish, slow_ms=slow if slow is not None and slow > finish else None)
    if data.get('prediction_versions') is None:
        data.pop('prediction_versions', None)
    data.pop('recorded_shipments', None)
    return data


def _day_zone():
    # Use the writer's named time zone on both the cover and the timeline.
    selected = os.environ.get('TZ', '').lstrip(':')
    if not selected:
        selected = str(Path('/etc/localtime').resolve())
    if selected.startswith('/'):
        selected = selected.partition('/zoneinfo/')[2]
    if selected:
        try:
            return ZoneInfo(selected)
        except (ValueError, ZoneInfoNotFoundError):
            pass
    # A copied zone file or a POSIX rule has no IANA name that the browser can use.
    return timezone.utc


def _calendar_range(release_day, previous):
    saved = previous.get('range') if previous.get('version') == 6 else None
    if release_day is None and saved is None:
        return None
    try:
        day_text = release_day if release_day is not None else saved['date']
        day = date.fromisoformat(day_text)
        if day.isoformat() != day_text:
            raise ValueError()
        zone = _day_zone() if release_day is not None else ZoneInfo(saved['time_zone'])
        start = int(datetime.combine(day, time.min, zone).timestamp() * 1000)
        end = int(datetime.combine(day + timedelta(days=1), time.min, zone).timestamp() * 1000)
        if not _timestamp(start) or not _timestamp(end) or start >= end:
            raise ValueError()
        window = {'date': day_text, 'time_zone': getattr(zone, 'key', 'UTC'), 'start_ms': start, 'end_ms': end}
        if release_day is None and saved != window:
            raise ValueError()
    except (KeyError, TypeError, ValueError, OverflowError, OSError):
        if release_day is None:
            raise ValueError('The saved chart day is invalid. Supply a local date with --release-chart-since.') from None
        raise ValueError('The release chart date must be a local calendar day in YYYY-MM-DD form.') from None
    return window


def _finish_time(stamp, zone):
    local = datetime.fromtimestamp(stamp / 1000, zone)
    return f"{local.hour % 12 or 12}:{local:%M %p %A}"


def _day_summary(day, zone):
    count = day['items_left']
    blocked = day.get('blocked_next', ())
    line = f"Next: {count} {'item' if count == 1 else 'items'} {'can start' if blocked else 'left'}"
    expected, slow = day['expected_ms'], day['slow_ms']
    if expected is None:
        line += ' · No finish estimate yet'
    else:
        line += f", done about {_finish_time(expected, zone)}"
        pace = day['pace_per_hour']
        if pace and expected - day['at_ms'] <= round(count * 60 * MINUTE_MS / pace) + 1:
            line += f" at {pace:.1f} items an hour"
        if slow is not None:
            line += f", likely by {_finish_time(slow, zone)}"
    if blocked:
        waiting = sum(value[1] - value[0] + 1 if isinstance(value, list) else 1
                      for row in blocked for value in row['numbers'])
        dependencies = sorted({need for row in blocked for need in row['needs']})
        labels = [str(need) for need in dependencies]
        names = ' and '.join(labels) if len(labels) <= 2 else ', '.join(labels[:-1]) + ' and ' + labels[-1]
        line += f" · {waiting} {'waits' if waiting == 1 else 'wait'} on {names}"
    return line + ('.' if expected is not None else '')


def _day_forecast_passages(day):
    zone = ZoneInfo(day['time_zone'])
    stamped = datetime.fromtimestamp(day['at_ms'] / 1000, zone)

    def clock(stamp, *, day_name=False):
        local = datetime.fromtimestamp(stamp / 1000, zone)
        words = f"{local.hour % 12 or 12}:{local:%M %p}"
        return f"{words} {local:%a}" if day_name or local.date() != stamped.date() else words

    context = f" (forecast at {clock(day['at_ms'], day_name=True)})"
    yield _day_summary(day, zone).rstrip('.') + context
    for item in day['up_next']:
        title = ' '.join(item['title'].split())
        if len(title) > 150:
            title = title[:149].rstrip() + '…'
        words = f"#{item['number']} · {title}"
        first = item['first_ms']
        if item['late_minutes'] is not None and first is not None:
            words += f" · {item['late_minutes']} min past its {clock(first)} time"
            if item['hold']:
                words += f" · held: {item['hold']}"
        elif item['wait']:
            words += f" · waits: {item['wait']}"
        elif first is not None:
            words += f" · ~{clock(first)}"
        yield words + context


def _day_stands(before, day, zone, *, keep_note=False):
    line = _day_summary(day, zone)
    if before.startswith('Next: '):
        first, newline, rest = before.partition('\n')
        if keep_note and first != line:
            managed = []
            for prefix in (RELEASE_STATUS, HEALTH_WARNING):
                current, separator, following = rest.lstrip('\n').partition('\n')
                if current.startswith(prefix):
                    managed.append(current)
                    newline, rest = separator, following
            if managed:
                return '\n'.join((line, *managed)) + '\n\n' + first + newline + rest
            return line + '\n\n' + before
        return line + newline + rest
    return line + '\n\n' + before


def _without_day_summary(before, previous_day):
    first, _, rest = before.partition('\n')
    if not first.startswith('Next: ') or not isinstance(previous_day, dict):
        return before
    try:
        zone = ZoneInfo(previous_day.get('time_zone', 'UTC'))
        if first == _day_summary(previous_day, zone):
            return rest[1:] if rest.startswith('\n') else rest
    except (KeyError, TypeError, ValueError, OverflowError, OSError):
        pass
    return before


def update_stands(stands, chart, limit=STANDS_CHARS, *, advance_anchor=True, preserve_authored_next=False,
                  rollback_note=False):
    chart = {key: value for key, value in chart.items() if key != 'chart_asks'}
    before, fence, after = _parts(stands)
    # Only the marked line immediately following the chart belongs to us.
    # The same release wording can occur in authored prose or code samples.
    saved_note = ROLLBACK_NOTE.match(after)
    if saved_note:
        after = after[saved_note.end():]
    latest_rollback = next((row for row in reversed(chart['releases']) if row.get('rollback')), None) if rollback_note else None
    if latest_rollback:
        # Older checkout code leaves this adjacent cover text in place when
        # it rebuilds the chart without the newer release passages.
        note = f"Release {latest_rollback['release']} · {latest_rollback['rollback']}"
        after = ROLLBACK_PREFIX + note + after
    elif saved_note and ROLLBACK_NOTE.match(after):
        # Clearing the generated line must not promote a copy into its slot.
        after = '\n' + after
    previous = _previous_chart(fence) if chart['version'] >= 3 and fence else {}
    previous_time = previous.get('projected_at_ms')
    if chart['version'] in (4, 5):
        chart = _keep_predictions(chart, previous if previous.get('version') in (4, 5) else {})
    old_day = None
    show_next = True
    if chart['version'] == 6:
        window = chart.get('range')
        zone = ZoneInfo(window['time_zone']) if window else _day_zone()
        previous_day = previous.get('day')
        previous_at = previous_day.get('at_ms') if isinstance(previous_day, dict) else None
        now = chart['day']['at_ms']
        show_next = not window or window['start_ms'] <= now < window['end_ms']
        if not advance_anchor and _timestamp(previous_at):
            old_show_next = not window or window['start_ms'] <= previous_at < window['end_ms']
            if show_next == old_show_next:
                old_day = _day_at(chart, previous, previous_at, zone)
                if 'prediction_versions' in previous:
                    # A newer pipeline revision alone does not change the forecast.
                    old_day['prediction_versions'] = previous['prediction_versions']
        chart = _day_at(chart, previous, now, zone)
        if show_next:
            keep_note = preserve_authored_next and _without_day_summary(before, previous_day) == before
            before = _day_stands(before, chart['day'], zone, keep_note=keep_note)
        else:
            before = _without_day_summary(before, previous_day)
    for drop in range(max(1, len(chart['releases']))):
        data = dict(chart, releases=chart['releases'][drop:])
        words = before + _chart_fence(data) + after
        if len(words) <= limit:
            if old_day and len(stands) <= limit:
                old_before = _day_stands(before, old_day['day'], zone) if show_next else before
                old_words = (old_before
                             + _chart_fence(dict(old_day, releases=data['releases'])) + after)
                if old_words == stands:
                    return stands
            if _timestamp(previous_time) and len(stands) <= limit:
                earlier = dict(data, projected_at_ms=previous_time)
                anchor_moved = (advance_anchor and data['version'] == 5 and data['projected']
                                and _forecast_anchor(earlier) != _forecast_anchor(data))
                if not anchor_moved and before + _chart_fence(earlier) + after == stands:
                    return stands
            return words
    raise ValueError('The newest release alone will not fit beside the cover prose.')
