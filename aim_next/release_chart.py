from __future__ import annotations

import json
import re
from statistics import median

from .cover_values import STANDS_CHARS

VISIBLE_RELEASES = 40
MEDIAN_WINDOW = 10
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


def snapshot(view, workspace):
    records = _recent_releases(view)
    if not records:
        raise ValueError('No releases have been recorded to chart.')
    gaps = [None] + [(right['deployed_ms'] - left['deployed_ms']) / MINUTE_MS
                     for left, right in zip(records, records[1:])]
    items = {}
    releases = []
    for index in range(max(0, len(records) - VISIBLE_RELEASES), len(records)):
        record = records[index]
        deployed = record['deployed_ms']
        shipped = []
        for number in record['items']:
            if number not in items:
                item = view('pipeline_item', {'workspace_id': workspace, 'number': number})['item']
                items[number] = item['title'], _first_build(item), _review_rounds(item)
            title, build, rounds = items[number]
            shipped.append({'number': number, 'title': title,
                            'review_rounds': rounds,
                            'first_build_ms': build if build is not None and build <= deployed else None})
        known_leads = [(deployed - item['first_build_ms']) / MINUTE_MS for item in shipped
                       if item['first_build_ms'] is not None]
        recent_gaps = [gap for gap in gaps[max(0, index + 1 - MEDIAN_WINDOW):index + 1] if gap is not None]
        releases.append({'release': record['release'], 'deployed_ms': deployed, 'gap_minutes': gaps[index],
                         'median_10_minutes': median(recent_gaps) if recent_gaps else None,
                         'lead_minutes': max(known_leads, default=None), 'items': shipped})
    return {'version': 2, 'kind': 'dev_releases', 'gap_cap_minutes': GAP_CAP_MINUTES,
            'lead_cap_minutes': LEAD_CAP_MINUTES, 'releases': releases}


def _parts(stands):
    """Return the standing text either side of the chart, or append to the prose."""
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
        return stands[:found[0]], stands[found[1]:]
    return stands + ('\n\n' if stands else ''), ''


def update_stands(stands, chart, limit=STANDS_CHARS):
    before, after = _parts(stands)
    for drop in range(len(chart['releases'])):
        data = dict(chart, releases=chart['releases'][drop:])
        json_words = json.dumps(data, separators=(',', ':'), ensure_ascii=True, allow_nan=False)
        # In compact ASCII JSON, only strings can contain spaces. Keep runs through cover whitespace folding.
        json_words = json_words.replace('  ', r'\u0020\u0020')
        words = before + '```theseus-chart\n' + json_words + '\n```' + after
        if len(words) <= limit:
            return words
    raise ValueError('The newest release alone will not fit beside the cover prose.')
