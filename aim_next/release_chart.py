from __future__ import annotations

import json
import re
from itertools import islice
from statistics import median

from .cover_values import STANDS_CHARS
from .delivery import _now_ms

VISIBLE_RELEASES = 40
MEDIAN_WINDOW = 10
MAX_PROJECTED = 10
PROJECTED_CHARS = 6 * 1024
MIN_SIZE_SAMPLES = 5
SIZE_ORDER = {None: 0, 'small': 1, 'medium': 2, 'large': 3}
GAP_CAP_MINUTES = 60
LEAD_CAP_MINUTES = 120
MINUTE_MS = 60_000
FENCE = re.compile(r'^ {0,3}(`{3,}|~{3,})(.*)$')
LANGUAGE = 'theseus-chart'


def _recent_releases(view):
    remaining = VISIBLE_RELEASES + MEDIAN_WINDOW
    records, cursor = [], None
    while remaining:
        args = {'limit': remaining, 'order': 'deployment'}
        if cursor is not None:
            args['cursor'] = cursor
        page = view('releases', args)
        records.extend(page['items'])
        remaining -= len(page['items'])
        cursor = page.get('next_cursor')
        if cursor is None:
            break
    return list(reversed(records))


def _first_build(item):
    pieces = [piece for piece in item['pieces'] if piece['kind'] == 'piece']
    if not pieces:
        return None
    last = max(pieces, key=lambda piece: piece['started']['ms'])
    builds = [entry['entered_ms'] for entry in last['stages_so_far'] if entry['stage_id'] == 'build']
    return min(builds, default=None)


def _review_rounds(item):
    return max((entry['round'] for piece in item['pieces'] if piece['kind'] == 'piece'
                for entry in piece['stages_so_far'] if entry['stage_id'] == 'review'), default=None)


def _largest_size(sizes):
    return max(sizes, key=SIZE_ORDER.__getitem__, default=None)


def _pipeline_items(view, args, page):
    while True:
        yield from page['items']
        cursor = page.get('next_cursor')
        if cursor is None:
            return
        page = view('pipeline', dict(args, cursor=cursor))


def _forecast_groups(view, workspace):
    args = {'workspace_id': workspace, 'section': 'now'}
    head = view('pipeline', args)
    if not (head.get('pipeline') or {}).get('enabled'):
        return []
    now = {item['number']: item for item in _pipeline_items(view, args, head)}
    seen = set(now)
    release = head.get('release_piece')
    pieces = ([release] if release else []) + head.get('pieces', [])
    groups = []
    for piece in pieces:
        members = [now.pop(number) for number in piece['items'] if number in now]
        if members:
            groups.append(members)
            if len(groups) == MAX_PROJECTED:
                return groups
    groups.extend([item] for item in islice(now.values(), MAX_PROJECTED - len(groups)))
    remaining = MAX_PROJECTED - len(groups)
    if remaining:
        args = {'workspace_id': workspace, 'section': 'next', 'limit': remaining}
        for item in _pipeline_items(view, args, view('pipeline', args)):
            if item['number'] not in seen:
                groups.append([item])
                seen.add(item['number'])
                if len(groups) == MAX_PROJECTED:
                    break
    return groups


def _chart_json(value):
    words = json.dumps(value, separators=(',', ':'), ensure_ascii=True, allow_nan=False)
    # In compact ASCII JSON, only strings can contain spaces. Keep runs through cover whitespace folding.
    return words.replace('  ', r'\u0020\u0020')


def _chart_fence(data):
    return '```theseus-chart\n' + _chart_json(data) + '\n```'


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


def snapshot(view, workspace):
    projected_at = _now_ms()
    records = _recent_releases(view)
    if not records:
        raise ValueError('No releases have been recorded to chart.')
    gaps = [None] + [(right['deployed_ms'] - left['deployed_ms']) / MINUTE_MS
                     for left, right in zip(records, records[1:])]
    items = {}
    releases = []
    by_size = {'small': [], 'medium': []}
    for index in range(max(0, len(records) - VISIBLE_RELEASES), len(records)):
        record = records[index]
        deployed = record['deployed_ms']
        shipped = []
        sizes = []
        for number in record['items']:
            if number not in items:
                item = view('pipeline_item', {'workspace_id': workspace, 'number': number})['item']
                items[number] = item['title'], _first_build(item), _review_rounds(item), item.get('size')
            title, build, rounds, size = items[number]
            sizes.append(size)
            shipped.append({'number': number, 'title': title,
                            'review_rounds': rounds,
                            'first_build_ms': build if build is not None and build <= deployed else None})
        known_leads = [(deployed - item['first_build_ms']) / MINUTE_MS for item in shipped
                       if item['first_build_ms'] is not None]
        recent_gaps = [gap for gap in gaps[max(0, index + 1 - MEDIAN_WINDOW):index + 1] if gap is not None]
        releases.append({'release': record['release'], 'deployed_ms': deployed, 'gap_minutes': gaps[index],
                         'median_10_minutes': median(recent_gaps) if recent_gaps else None,
                         'lead_minutes': max(known_leads, default=None), 'items': shipped})
        size = _largest_size(sizes)
        if size in by_size and gaps[index] is not None:
            by_size[size].append(gaps[index])
    estimates = {size: median(values) for size, values in by_size.items() if len(values) >= MIN_SIZE_SAMPLES}
    fallback = releases[-1]['median_10_minutes'] or 0
    projected = []
    for group in _forecast_groups(view, workspace):
        size = _largest_size(item['size'] for item in group)
        projected.append({'items': [{field: item[field] for field in ('number', 'title', 'size')} for item in group],
                          'gap_minutes': estimates.get(size, fallback)})
    _fit_projected_titles(projected)
    return {'version': 3, 'kind': 'dev_releases', 'gap_cap_minutes': GAP_CAP_MINUTES,
            'lead_cap_minutes': LEAD_CAP_MINUTES, 'releases': releases,
            'projected_at_ms': projected_at, 'projected': projected}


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


def _previous_snapshot_time(fence):
    try:
        chart = json.loads('\n'.join(fence.splitlines()[1:-1]))
    except (ValueError, RecursionError):
        return None
    if isinstance(chart, dict) and chart.get('version') == 3:
        stamp = chart.get('projected_at_ms')
        if type(stamp) is int and 0 <= stamp <= 8_640_000_000_000_000:
            return stamp
    return None


def update_stands(stands, chart, limit=STANDS_CHARS):
    before, fence, after = _parts(stands)
    previous_time = _previous_snapshot_time(fence) if chart['version'] == 3 and fence else None
    for drop in range(len(chart['releases'])):
        data = dict(chart, releases=chart['releases'][drop:])
        words = before + _chart_fence(data) + after
        if len(words) <= limit:
            if (previous_time is not None and len(stands) <= limit and
                    _chart_fence(dict(data, projected_at_ms=previous_time)) == fence):
                return stands
            return words
    raise ValueError('The newest release alone will not fit beside the cover prose.')
