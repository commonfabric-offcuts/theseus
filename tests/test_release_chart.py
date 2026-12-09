from __future__ import annotations

from contextlib import closing
from datetime import datetime, timedelta, timezone
import os
import io
import json
from pathlib import Path
import sqlite3
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from aim_next import cli, release_chart
from aim_next.profile import write_profile
from aim_next.release_chart import MAX_PROJECTED, MINUTE_MS, PACE_WINDOW_MS, PROJECTED_CHARS, _projected_rows, snapshot, update_stands
from aim_next.releases import write_release
from reader_fixture import ReaderCase
from test_pipeline_steering import PipelineCase
from tools.landing.landing_path_reading import Recorder


class ReleaseChartTest(unittest.TestCase):
    def test_scoped_chart_retires_its_generated_forecast_at_midnight(self):
        start = int(datetime(2026, 12, 5, tzinfo=timezone.utc).timestamp() * 1000)
        end = start + 86_400_000
        window = {'date': '2026-12-05', 'time_zone': 'UTC', 'start_ms': start, 'end_ms': end}

        def chart(at):
            return {'version': 6, 'range': window, 'releases': [], 'day': {
                'at_ms': at, 'items_left': 0, 'shipped_items': 0, 'pace_per_hour': 0,
                'recent_releases': [], 'up_next': [],
            }}

        prose = 'Keep the day’s field notes.'
        active = update_stands(prose, chart(end - 1000))
        self.assertTrue(active.startswith('Next: '))
        archived = update_stands(active, chart(end), advance_anchor=False)
        self.assertTrue(archived.startswith(prose + '\n\n```theseus-chart\n'))
        projection = json.loads(archived.split('```theseus-chart\n', 1)[1].splitlines()[0])
        self.assertEqual(projection['day']['at_ms'], end)
        self.assertEqual(projection['range'], window)
        self.assertEqual(update_stands(archived, chart(end + 1000), advance_anchor=False), archived)
        manual = update_stands('Next: Call Kelly.', chart(end))
        self.assertTrue(manual.startswith('Next: Call Kelly.\n'))
        invalid = dict(window, end_ms=end + 86_400_000)
        with self.assertRaisesRegex(ValueError, 'saved chart day'):
            release_chart._calendar_range(None, {'version': 6, 'range': invalid})

    def test_day_cover_can_show_a_queue_before_its_first_release(self):
        def view(name, args):
            if name == 'releases':
                return {'items': [], 'next_cursor': None}
            return {'items': [{'number': 1, 'title': 'First item'}], 'next_cursor': None}

        words = update_stands('', snapshot(view, 'w1', version=6))
        self.assertEqual(words.splitlines()[0], 'Next: 1 item left · No finish estimate yet')
        self.assertNotIn('Release passages', words)
        stored = json.loads(words.splitlines()[3])
        self.assertIsNone(stored['day']['expected_ms'])
        self.assertIsNone(stored['day']['up_next'][0]['first_ms'])
        forecast = words.split(release_chart.DAY_FORECAST_PASSAGES, 1)[1].splitlines()
        self.assertRegex(forecast[0], r'^Next: 1 item left · No finish estimate yet \(forecast at .*\)$')
        self.assertRegex(forecast[1], r'^#1 · First item \(forecast at .*\)$')
        self.assertEqual(release_chart._previous_chart(release_chart._parts(words)[1]), stored)

    def test_day_snapshot_uses_the_full_six_hours_and_keeps_twelve_quotable_releases(self):
        now = 1_800_000_000_000
        start = now - PACE_WINDOW_MS
        recent = [{'release': n, 'deployed_ms': start + (n - 2) * 6 * MINUTE_MS, 'items': [n, 100 + n]}
                  for n in range(1, 60)]
        queue = [
            {'number': 202, 'title': 'Run a phone check', 'waiting_for': ['Tony'], 'hands_on': True},
            {'number': 201, 'title': 'Send a photograph', 'hands_on': True},
            {'number': 204, 'title': 'Confirm the pilot', 'forecast': {'waiting_on': 'hosted_evidence'}},
            {'number': 203, 'title': 'Show a finish', 'forecast': {'waiting_on': 'landing_path'},
             'chart_build_allowance_ms': 45 * MINUTE_MS},
            {'number': 205, 'title': 'Fifth in Next'},
        ]

        def view(name, args):
            if name == 'releases':
                offset = len(recent) - args.get('cursor', len(recent) + 1) + 1
                rows = list(reversed(recent))[offset:offset + args['limit']]
                return {'items': rows, 'next_cursor': rows[-1]['release'] if offset + len(rows) < len(recent) else None}
            if name == 'pipeline':
                self.assertEqual(args['section'], 'next')
                offset = args.get('cursor', 0)
                return {'items': queue[offset:offset + 2], 'next_cursor': offset + 2 if offset + 2 < len(queue) else None}
            self.assertEqual(name, 'pipeline_item')
            return {'item': {'title': f"Shipped item {args['number']}", 'pieces': []}}

        with patch('aim_next.release_chart._now_ms', return_value=now):
            words = update_stands('Next: an older hand-written estimate\n\nKeep these words.',
                                  snapshot(view, 'w1', version=6))
        stored = json.loads(words.split('```theseus-chart\n', 1)[1].splitlines()[0])
        day = stored['day']
        self.assertEqual([r['release'] for r in stored['releases']], list(range(48, 60)))
        self.assertTrue(all(r['median_10_minutes'] == 6 for r in stored['releases']))
        self.assertEqual([r[0] for r in day['recent_releases']], list(range(2, 60)))
        self.assertEqual((day['items_left'], day['shipped_items'], day['pace_per_hour']), (5, 116, 116 / 6))
        self.assertEqual(day['expected_ms'], now + 45 * MINUTE_MS + round(3 * PACE_WINDOW_MS / 116))
        self.assertIsNone(day['slow_ms'])
        self.assertEqual([r['number'] for r in day['up_next']], [202, 201, 204, 203])
        self.assertEqual([r['wait'] for r in day['up_next']], ['Tony', 'hands-on', 'waiting for its judged evidence', None])
        self.assertEqual([r['first_ms'] for r in day['up_next']], [None, None, None, now + 45 * MINUTE_MS + round(3 * PACE_WINDOW_MS / 116)])
        self.assertNotIn('projected', stored)
        self.assertNotIn('likely by', words.splitlines()[0])
        self.assertIn('Keep these words.', words)
        self.assertIn('Release 48 ·', words)

    def test_day_first_time_survives_a_hold_and_leaves_when_shipped(self):
        now = 1_800_000_000_000

        def day(now, queue, records, shipped_count):
            return {'version': 6, 'releases': records, 'day': {'at_ms': now, 'items_left': len(queue),
                    'shipped_items': shipped_count, 'pace_per_hour': shipped_count / 6,
                    'recent_releases': [], 'up_next': queue}}

        def history(number, item, at):
            return {'release': number, 'deployed_ms': at, 'median_10_minutes': 20,
                    'items': [{'number': item, 'title': f'Item {item}'}]}

        def refresh(words, stamp, queue, records, *, shipped_count=12, **options):
            result = update_stands(words, day(stamp, queue, records, shipped_count), **options)
            return result, json.loads(result.splitlines()[3])

        row = {'number': 2, 'title': 'Open sooner', 'wait': None, 'hold': None}
        records = [history(1, 1, now - MINUTE_MS)]
        inherited = [[now + 600 * MINUTE_MS, [2]]]
        legacy = release_chart._chart_fence({'version': 5, 'releases': records, 'projected': [],
                                            'first_predictions': inherited,
                                            'release_predictions': {}})
        first, data = refresh(legacy, now, [row], records)
        legacy_day = dict(data)
        legacy_day['first_predictions'] = inherited
        del legacy_day['day_predictions']
        legacy_day['day'] = dict(legacy_day['day'], up_next=[
            dict(legacy_day['day']['up_next'][0], first_ms=inherited[0][0])])
        _, refreshed_day = refresh(release_chart._chart_fence(legacy_day), now, [row], records)
        self.assertEqual(refreshed_day, data)
        self.assertIsNone(data['day']['slow_ms'])
        self.assertNotIn('likely by', first)
        self.assertEqual(data['day']['up_next'][0]['first_ms'], now + 30 * MINUTE_MS)
        self.assertEqual(data['day_predictions'], [[now + 30 * MINUTE_MS, [2]]])
        self.assertNotIn('first_predictions', data)
        new_row = dict(row, number=3, title='New follow-up')
        _, faster = refresh(first, now + MINUTE_MS, [row, new_row], records, shipped_count=120)
        self.assertEqual(faster['day']['up_next'][0]['first_ms'], now + 30 * MINUTE_MS)
        self.assertGreater(faster['day']['up_next'][0]['first_ms'], faster['day']['expected_ms'])
        self.assertEqual(faster['day']['up_next'][1]['first_ms'], faster['day']['expected_ms'])
        same, _ = refresh(first, now + 4 * MINUTE_MS, [row], records, advance_anchor=False)
        self.assertEqual(same, first)
        waiting = dict(row, hold='audit round 2')
        late, data = refresh(first, now + 72 * MINUTE_MS, [waiting], records)
        self.assertEqual(data['day']['up_next'][0], dict(waiting, first_ms=now + 30 * MINUTE_MS, late_minutes=42))
        later, data = refresh(late, now + 73 * MINUTE_MS, [waiting], records, advance_anchor=False)
        self.assertEqual(data['day']['up_next'][0]['first_ms'], now + 30 * MINUTE_MS)
        self.assertEqual(data['day']['up_next'][0]['late_minutes'], 43)
        _, data = refresh(later, now + 74 * MINUTE_MS, [], records + [history(2, 2, now + 74 * MINUTE_MS)])
        self.assertEqual(data['day_predictions'], [])

    def test_day_finish_and_slow_bound_use_the_saved_writer_zone(self):
        at = int(datetime(2026, 12, 6, 14, 18, tzinfo=timezone.utc).timestamp() * 1000)
        recorded = {'release': 1, 'deployed_ms': at - MINUTE_MS, 'median_10_minutes': 45, 'items': []}
        row = {'number': 2, 'title': 'Next change', 'wait': None, 'hold': None}
        chart = {'version': 6, 'releases': [recorded], 'day': {
            'at_ms': at, 'items_left': 2, 'shipped_items': 12, 'pace_per_hour': 2.0,
            'recent_releases': [], 'up_next': [row, dict(row, number=3)]}}
        with patch.dict(os.environ, {'TZ': 'America/Los_Angeles'}):
            words = update_stands('', chart)
            self.assertEqual(update_stands(words, chart, advance_anchor=False), words)
        data = json.loads(words.split('```theseus-chart\n', 1)[1].splitlines()[0])
        self.assertEqual(data['day']['time_zone'], 'America/Los_Angeles')
        self.assertEqual(words.splitlines()[0],
                         'Next: 2 items left, done about 7:18 AM Sunday at 2.0 items an hour, likely by 7:48 AM Sunday.')

    def test_chart_classifies_only_the_migration_receipt_for_each_release(self):
        with TemporaryDirectory() as output:
            path = Path(output).resolve()
            changed = {'exit': 0, 'stderr': '', 'stdout': json.dumps({
                'ok': True, 'migrated': True, 'from_version': '89', 'schema_version': '90',
            })}
            same = {'exit': 0, 'stderr': '', 'stdout': json.dumps({
                'ok': True, 'migrated': False, 'from_version': '90', 'schema_version': '90',
            })}
            skipped = {'skipped': True, 'schema': '90', 'why': 'compatible hosted source'}
            incomplete = dict(changed, stdout=json.dumps({'ok': True, 'migrated': True, 'from_version': '89'}))
            records = []
            for number, receipt in enumerate([changed, same, skipped, None, changed, incomplete, skipped], 1):
                evidence = path / str(number)
                evidence.mkdir()
                commit = f'{number:040x}'
                record = {'release': number, 'deployed_ms': number * MINUTE_MS,
                          'commit': commit, 'items': [], 'evidence': str(evidence)}
                records.append(record)
                planned = {'release': number, 'commit': 'a' * 40 if number == 5 else commit}
                (evidence / '02-release.json').write_text(json.dumps({'record': planned if number != 7 else None}))
                if receipt is not None:
                    (evidence / '06-migrate.json').write_text(json.dumps(receipt))

            reads = []

            def view(name, args):
                reads.append(name)
                if name == 'releases':
                    return {'items': list(reversed(records)), 'next_cursor': None}
                return {'pipeline': None, 'items': []}

            chart = snapshot(view, 'w1', version=5)
            self.assertEqual(reads, ['releases', 'pipeline'])
            self.assertEqual([row.get('schema_step') for row in chart['releases']],
                             [True, False, False, None, None, None, None])
            self.assertTrue(all('schema_step' not in row for row in chart['releases'][3:]))
            lines = update_stands('', chart).split('\nRelease passages\n')[1].splitlines()
            self.assertTrue(lines[0].endswith(' · Schema step'))
            self.assertTrue(lines[1].endswith(' · No schema step'))
            self.assertNotIn('schema step', lines[3].lower())

    def test_chart_ignores_a_receipt_replaced_by_a_restart_during_refresh(self):
        with TemporaryDirectory() as output:
            evidence = Path(output).resolve()
            record = {'release': 8, 'commit': 'a' * 40, 'evidence': str(evidence)}
            plan_path = evidence / '02-release.json'
            plan_path.write_text(json.dumps({'record': {'release': 8, 'commit': record['commit']}}))
            read = release_chart._deploy_receipt

            def read_during_restart(path):
                if path.name == '06-migrate.json':
                    plan_path.write_text(json.dumps({'record': None, 'restart_of': 8}))
                    path.write_text(json.dumps({'skipped': True, 'schema': '90', 'why': 'compatible hosted source'}))
                return read(path)

            with patch('aim_next.release_chart._deploy_receipt', side_effect=read_during_restart):
                self.assertIsNone(release_chart._schema_step(record))

    def test_hands_on_and_person_held_items_use_different_forecast_inputs(self):
        ordinary = {'number': 2, 'title': 'Build this change', 'size': 'small',
                    'forecast': {'path': 'ordinary', 'waiting_on': 'build'}}
        hands_on = {'number': 1, 'title': 'Check on a phone', 'size': 'small', 'hands_on': True}
        held = dict(hands_on, waiting_for=['Tony'])
        steps = {'ordinary': [(10 * MINUTE_MS, 30 * MINUTE_MS)],
                 'judged': [(12 * MINUTE_MS, 40 * MINUTE_MS)]}

        def forecast(*items):
            return _projected_rows([[item] for item in items], {'small': 12}, 30, steps, 5)

        self.assertEqual(forecast(hands_on)[0]['gap_minutes'], 12)
        held_row, buildable = forecast(held, ordinary)
        self.assertEqual(held_row['gap_minutes'], 0)
        self.assertEqual(held_row['waiting_for'], ['Tony'])
        self.assertEqual(buildable['gap_minutes'], forecast(ordinary)[0]['gap_minutes'])

    def test_builds_median_before_window_and_uses_first_build_of_the_last_piece(self):
        now, records, item_reads = 1_800_000_000_000, [], []
        for release in range(1, 57):
            now += release * MINUTE_MS
            records.append({'release': release, 'deployed_ms': now,
                            'items': [1, 2, 3] if release == 56 else []})
        latest = records[-1]['deployed_ms']

        def build(at, *entries, reviews=()):
            return {'kind': 'piece', 'started': {'ms': latest - at * MINUTE_MS},
                    'stages_so_far': [{'stage_id': 'build', 'entered_ms': latest - entered * MINUTE_MS}
                                      for entered in entries] +
                                     [{'stage_id': 'review', 'round': round_number} for round_number in reviews]}

        items = {
            1: {'title': 'First item', 'pieces': [build(200, 200, reviews=(1, 2)), build(35, 35, 8, reviews=(1,)),
                                                 {'kind': 'release', 'stages_so_far': [{'stage_id': 'review', 'round': 9}]}]},
            2: {'title': 'Slowest item', 'pieces': [build(120, 120, 20, reviews=(1, 2, 2))]},
            3: {'title': 'No Build', 'pieces': []},
        }

        def view(name, args):
            if name == 'pipeline':
                return {'pipeline': None, 'items': []}
            if name == 'pipeline_item':
                self.assertEqual(args['workspace_id'], 'w1')
                item_reads.append(args['number'])
                return {'item': items[args['number']]}
            release_limit = args['limit']
            available = [row for row in reversed(records) if row['release'] < args.get('cursor', 57)]
            page = available[:min(12, release_limit)]
            return {'items': page, 'next_cursor': page[-1]['release'] if len(page) < len(available) else None}

        chart = snapshot(view, 'w1')
        self.assertEqual(chart['version'], 4)
        self.assertEqual(chart['projected'], [])
        shown = chart['releases']
        self.assertEqual([row['release'] for row in shown], list(range(17, 57)))
        self.assertEqual((shown[0]['gap_minutes'], shown[0]['median_10_minutes']), (17, 12.5))
        self.assertEqual((shown[-2]['lead_minutes'], shown[-1]['lead_minutes']), (None, 120))
        self.assertEqual(shown[-1]['items'], [
            {'number': 1, 'title': 'First item', 'first_build_ms': latest - 35 * MINUTE_MS, 'review_rounds': 2},
            {'number': 2, 'title': 'Slowest item', 'first_build_ms': latest - 120 * MINUTE_MS, 'review_rounds': 2},
            {'number': 3, 'title': 'No Build', 'first_build_ms': None, 'review_rounds': None},
        ])
        self.assertEqual(item_reads, [1, 2, 3])

    def test_day_lead_split_sums_build_rounds_and_preserves_unknowns(self):
        live = 1_800_000_000_000

        def before(minutes):
            return live - minutes * MINUTE_MS

        def build(start, left, freeze=None):
            return {'stage_id': 'build', 'entered_ms': before(start), 'left_ms': before(left),
                    'build_freeze_ms': before(freeze) if freeze is not None else None}

        def item(title, stages, *, filed=None):
            return {'title': title, 'pieces': [{'kind': 'piece', 'started': {'ms': stages[0]['entered_ms']},
                                               'stages_so_far': stages}],
                    'events': [{'kind': 'added', 'ms': before(filed)}] if filed is not None else []}

        items = {
            1: item('Measured work', [build(279, 200, 245), build(115, 101)], filed=503),
            2: item('No freeze recorded', [build(230, 220)]),
            3: item('Build closes after Live is recorded', [build(90, -1, 89)], filed=90),
        }

        def view(name, args):
            if name == 'releases':
                return {'items': [{'release': 575, 'deployed_ms': live, 'items': [1, 2, 3]}]}
            if name == 'pipeline_item':
                return {'item': items[args['number']]}
            self.assertEqual(name, 'pipeline')
            return {'items': []}

        with patch('aim_next.release_chart._now_ms', return_value=live):
            chart = snapshot(view, 'w1', version=6)
        self.assertTrue(chart['lead_split'])
        row, = chart['releases']
        self.assertEqual(row['lead_minutes'], 279)
        self.assertEqual([(i['building_ms'], i['filed_to_build_ms']) for i in row['items']],
                         [(48 * MINUTE_MS, 224 * MINUTE_MS), (None, None), (MINUTE_MS, 0)])
        standings = update_stands('', chart)
        base_passages, lead_passages = standings.split(release_chart.LEAD_PASSAGES)
        self.assertNotIn('Building 48 min', base_passages)
        self.assertIn('Lead time 4 h 39 · #1 Measured work · Building 48 min · Waiting 3 h 51', lead_passages)
        self.assertIn('Filed 3 h 44 before Build · #2 No freeze recorded · Split unknown', lead_passages)
        self.assertIn('Building 1 min · Waiting 1 h 29 · Audit: history unavailable', lead_passages)
        self.assertNotIn('Filed 0 min before Build', lead_passages)

    def test_forecast_follows_pipeline_order_and_estimates_from_the_visible_history(self):
        records = []
        at = 1_800_000_000_000
        gaps_and_items = ([(9, [2])] * 10 + [(gap, [1]) for gap in (13, 15, 17, 19, 21)] +
                          [(gap, [1, 2]) for gap in (40, 50, 60, 70)] + [(50, [3])] * 21 + [(30, [3])] * 10)
        for number, (gap, items) in enumerate(gaps_and_items, 1):
            at += gap * MINUTE_MS
            records.append({'release': number, 'deployed_ms': at, 'items': items})

        def item(number, size):
            return {'number': number, 'title': f'Work {number}', 'size': size}

        now = [item(101, 'medium'), item(102, None), item(103, 'medium'), item(104, None),
               item(105, 'large'), item(106, 'small'), item(107, 'small')]
        upcoming = [item(number, 'small') for number in range(201, 211)]
        next_reads = []

        def view(name, args):
            if name == 'releases':
                return {'items': list(reversed(records))}
            if name == 'pipeline_item':
                number = args['number']
                return {'item': dict(item(number, {1: 'small', 2: 'medium', 3: 'large'}[number]), pieces=[])}
            cursor = args.get('cursor', 0)
            if args['section'] == 'now':
                return {'pipeline': {'enabled': True}, 'items': now[cursor:cursor + 3],
                        'next_cursor': cursor + 3 if cursor + 3 < len(now) else None,
                        'release_piece': {'items': [106, 103]}, 'pieces': [{'items': [107, 104]}, {'items': [105]}]}
            self.assertEqual(args['section'], 'next')
            next_reads.append((args['limit'], cursor))
            return {'items': upcoming[cursor:cursor + 2], 'next_cursor': cursor + 2}

        predicted_at = at + 45 * MINUTE_MS
        with patch('aim_next.release_chart._now_ms', return_value=predicted_at):
            chart = snapshot(view, 'w1')
        self.assertEqual(chart['projected_at_ms'], predicted_at)
        self.assertEqual([row['items'] for row in chart['projected']],
                         [[now[5], now[2]], [now[6], now[3]], [now[4]], [now[0]], [now[1]],
                          *[[entry] for entry in upcoming[:5]]])
        self.assertEqual([row['gap_minutes'] for row in chart['projected']], [30, 17, 30, 30, 30, 17, 17, 17, 17, 17])
        self.assertEqual(next_reads, [(5, 0), (5, 2), (5, 4)])

        records[19]['items'] = [1, 2]
        chart = snapshot(view, 'w1')
        self.assertEqual([row['gap_minutes'] for row in chart['projected'][:5]], [50, 17, 30, 50, 30])

    def test_version_five_uses_separate_stage_medians_and_queues_one_landing_at_a_time(self):
        def historical(number, entered, approved, judged):
            entry = {'stage_id': 'review', 'round': 1, 'entered_ms': entered * MINUTE_MS,
                     'left_ms': approved * MINUTE_MS, 'left_outcome': 'approved'}
            return {'title': f'Shipped {number}', 'size': 'small',
                    'pieces': [{'kind': 'piece', 'started': {'ms': (entered - 2) * MINUTE_MS},
                                'stages_so_far': [entry], 'approval': {'at_ms': entry['left_ms']},
                                'freeze': {'judged': judged}}]}

        def open_item(number, stage, path, wait):
            return {'number': number, 'title': f'Work {number}', 'size': 'small',
                    'stage': {'stage_id': stage} if stage else None,
                    'forecast': {'path': path, 'waiting_on': wait}}

        history = {1: historical(1, 20, 24, False), 2: historical(2, 32, 42, False),
                   3: historical(3, 40, 60, True)}
        records = [{'release': number, 'deployed_ms': deployed * MINUTE_MS, 'items': [number]}
                   for number, deployed in ((1, 30), (2, 50), (3, 100))]
        ready = open_item(6, 'wait', 'ordinary', 'landing_slot')
        comparing = open_item(4, 'wait', 'ordinary', 'local_comparison')
        review = open_item(5, 'review', 'judged', 'auditor')
        building = open_item(7, 'build', 'judged', 'landing_path')
        next_item = open_item(8, None, 'judged', 'landing_path')

        def view(name, args):
            if name == 'releases':
                return {'items': list(reversed(records))}
            if name == 'pipeline_item':
                return {'item': history[args['number']]}
            if args['section'] == 'now':
                return {'pipeline': {'enabled': True}, 'items': [ready, comparing, review, building],
                        'pieces': [{'items': [number]} for number in (4, 5, 6, 7)]}
            return {'items': [next_item]}

        with patch('aim_next.release_chart._now_ms', return_value=110 * MINUTE_MS):
            chart = snapshot(view, 'w1', version=5)
            older_chart = snapshot(view, 'w1')
        self.assertEqual(chart['version'], 5)
        self.assertEqual([row['items'][0]['number'] for row in chart['projected']], [4, 5, 6, 7, 8])
        self.assertEqual([row['gap_minutes'] for row in chart['projected']], [7, 53, 7, 40, 40])
        self.assertEqual([row['waiting_on'] for row in chart['projected']],
                         ['local_comparison', 'auditor', 'landing_slot', 'landing_path', 'landing_path'])
        first = update_stands('', chart)
        self.assertEqual(json.loads(first.splitlines()[1])['first_predictions'],
                         [[minute * MINUTE_MS, [number]]
                          for minute, number in ((117, 4), (170, 5), (177, 6), (217, 7), (257, 8))])
        refreshed = update_stands(first, dict(chart, projected_at_ms=120 * MINUTE_MS))
        data = json.loads(refreshed.splitlines()[1])
        self.assertEqual(data['projected_at_ms'], 120 * MINUTE_MS)
        self.assertEqual(data['projected_at_ms'] + data['projected'][0]['gap_minutes'] * MINUTE_MS, 127 * MINUTE_MS)
        self.assertEqual(data['first_predictions'], json.loads(first.splitlines()[1])['first_predictions'])
        self.assertEqual(update_stands(refreshed, dict(chart, projected_at_ms=120 * MINUTE_MS)), refreshed)
        self.assertEqual(update_stands(first, dict(chart, projected_at_ms=120 * MINUTE_MS), advance_anchor=False), first)
        changed_wait = [dict(chart['projected'][0], waiting_on='landing_offer'), *chart['projected'][1:]]
        changed = update_stands(first, dict(chart, projected_at_ms=120 * MINUTE_MS, projected=changed_wait),
                               advance_anchor=False)
        changed = json.loads(changed.splitlines()[1])
        self.assertEqual(changed['projected_at_ms'], 120 * MINUTE_MS)
        self.assertEqual(changed['projected'][0]['waiting_on'], 'landing_offer')
        self.assertEqual(changed['first_predictions'], data['first_predictions'])

        old = update_stands('', older_chart)
        upgraded = update_stands(old, chart)
        self.assertEqual(json.loads(upgraded.splitlines()[1])['first_predictions'],
                         json.loads(old.splitlines()[1])['first_predictions'])

    def test_long_projected_titles_fit_the_forecast_without_losing_rows_or_item_numbers(self):
        def view(name, args):
            if name == 'releases':
                return {'items': [{'release': 1, 'deployed_ms': 1, 'items': []}]}
            items = [] if args['section'] == 'now' else [
                {'number': number, 'title': '🌱' * 500, 'size': None} for number in range(1, 11)]
            return {'pipeline': {'enabled': True}, 'items': items}

        words = update_stands('', snapshot(view, 'w1'))
        raw = words.splitlines()[1]
        rows = json.loads(raw)['projected']
        _, length = json.JSONDecoder().raw_decode(raw.split('"projected":', 1)[1])
        self.assertLessEqual(length, PROJECTED_CHARS)
        self.assertEqual([row['items'][0]['number'] for row in rows], list(range(1, 11)))
        self.assertTrue(all(row['items'][0]['title'].endswith('…') for row in rows))

    def test_an_oversized_release_group_refreshes_as_one_forecast_row(self):
        numbers = [*range(1001, 1065), *range(2001, 2065), *range(1201, 1265)]
        items = [{'number': number, 'title': f'Write field note {number}', 'size': 'small'} for number in numbers]
        upcoming = {'number': 3001, 'title': 'File the summary', 'size': 'medium'}

        def view(name, args):
            if name == 'releases':
                return {'items': [{'release': 1, 'deployed_ms': 1, 'items': []}]}
            if args['section'] == 'now':
                offset = args.get('cursor', 0)
                return {'pipeline': {'enabled': True}, 'release_piece': {'items': numbers},
                        'items': items[offset:offset + 32], 'next_cursor': offset + 32 if offset + 32 < len(items) else None}
            return {'items': [upcoming]}

        before = 'Keep the cover prose.\n\n```theseus-chart\n{}\n```'
        after = update_stands(before, snapshot(view, 'w1'))
        self.assertTrue(after.startswith('Keep the cover prose.\n\n'))
        raw = after.splitlines()[3]
        forecast = json.loads(raw)['projected']
        self.assertEqual(len(forecast), 2)
        recovered = [number for span in forecast[0]['item_numbers'] for number in (
            range(span[0], span[1] + 1) if isinstance(span, list) else [span])]
        self.assertEqual(recovered, numbers)
        self.assertEqual(forecast[1]['items'], [upcoming])
        _, length = json.JSONDecoder().raw_decode(raw.split('"projected":', 1)[1])
        self.assertLessEqual(length, PROJECTED_CHARS)

    def test_replaces_only_the_chart_and_trims_whole_oldest_rows_to_fit(self):
        data = {'version': 1, 'kind': 'dev_releases', 'gap_cap_minutes': 60, 'lead_cap_minutes': 120,
                'releases': [{'release': i, 'deployed_ms': i, 'gap_minutes': None, 'lead_minutes': None,
                              'median_10_minutes': None, 'items': [{'number': i, 'title': '🌱' * 20,
                                                                      'first_build_ms': None}]}
                             for i in range(1, 4)]}
        before = 'Keep this prose.\n\n'
        after = '\n\nKeep this, too.\n````txt\n```theseus-chart\nexample\n```\n````'
        updated = update_stands(before + '~~~THESEUS-CHART\n{}\n~~~' + after, data)
        self.assertTrue(updated.startswith(before))
        self.assertTrue(updated.endswith(after))
        self.assertEqual(update_stands(updated, data), updated)
        newest = update_stands(before + '```theseus-chart\n{}\n```' + after,
                               dict(data, releases=data['releases'][-1:]))
        self.assertEqual(update_stands(updated, data, limit=len(newest)), newest)
        with self.assertRaisesRegex(ValueError, 'newest release alone'):
            update_stands(updated, data, limit=len(newest) - 1)
        with self.assertRaisesRegex(ValueError, 'Close the unfinished'):
            update_stands('Full prose\n```theseus-chart\n{}', data)
        with self.assertRaisesRegex(ValueError, 'Keep one'):
            update_stands(updated + '\n\n```theseus-chart\n{}\n```', data)

    def test_saved_release_passages_share_the_chart_snapshot_and_budget(self):
        releases = [{'release': i, 'deployed_ms': i * MINUTE_MS, 'gap_minutes': 1.5,
                     'median_10_minutes': 2, 'lead_minutes': 8, 'items': [
                         {'number': i, 'title': 'Read  “field” notes\nwith 🧭', 'review_rounds': 2,
                          'first_build_ms': 0}]} for i in range(1, 41)]
        chart = {'version': 4, 'kind': 'dev_releases', 'gap_cap_minutes': 60, 'lead_cap_minutes': 120,
                 'releases': releases, 'projected_at_ms': 41 * MINUTE_MS, 'projected': []}
        text = update_stands('Intro 🧭.', chart)
        data = json.loads(text.splitlines()[3])
        passages = text.split('\nRelease passages\n')[1].splitlines()[:-1]
        self.assertEqual(len(data['releases']), 40)
        self.assertEqual(len(passages), 40)
        self.assertTrue(passages[0].startswith('Release 1 · Since previous release '))
        self.assertNotIn('UTC', passages[0])
        self.assertIn('Since previous release 1.5 min · Lead time 8 min · Audit: 2 rounds', passages[0])
        self.assertIn('#1 Read “field” notes with 🧭', passages[0])
        self.assertEqual(update_stands(text, chart), text)
        newest = update_stands('Intro 🧭.', dict(chart, releases=releases[-1:]))
        self.assertEqual(update_stands(text, chart, limit=len(newest)), newest)

    def test_a_timestamp_only_refresh_preserves_a_trimmed_forecast_and_its_prose(self):
        releases = [{'release': number, 'title': 'From the field'} for number in range(1, 4)]
        chart = {'version': 3, 'releases': releases, 'projected_at_ms': 100,
                 'projected': [{'items': [{'number': 4, 'title': 'Next stop', 'size': None}], 'gap_minutes': 21}]}
        shorter = update_stands('Keep this.', dict(chart, releases=releases[-2:]))
        self.assertEqual(update_stands(shorter, dict(chart, projected_at_ms=200), limit=len(shorter)), shorter)
        self.assertNotEqual(update_stands(shorter, dict(chart, projected_at_ms=200)), shorter)
        self.assertEqual(json.loads(shorter.splitlines()[3])['projected'], chart['projected'])

    def test_sparse_forecast_keeps_every_first_prediction_within_the_cover_limit(self):
        deployed = 1_800_000_000_000
        numbers = list(range(10_000, 10_000 + (500 + 9 * 64) * 2, 2))
        groups = [numbers[:500], *(numbers[start:start + 64] for start in range(500, len(numbers), 64))]
        now = [{'number': number, 'title': f'Prepare field notes {number}', 'size': 'small'} for number in numbers]

        def view(name, args):
            if name == 'releases':
                return {'items': [{'release': 1, 'deployed_ms': deployed, 'items': []}]}
            self.assertEqual((name, args['section']), ('pipeline', 'now'))
            return {'pipeline': {'enabled': True}, 'items': now, 'release_piece': {'items': groups[0]},
                    'pieces': [{'items': group} for group in groups[1:]]}

        first = deployed + MINUTE_MS
        with patch('aim_next.release_chart._now_ms', return_value=first):
            forecast = snapshot(view, 'w1')
        words = update_stands('', forecast)
        self.assertLessEqual(len(words), 32000)
        stored = json.loads(words.splitlines()[1])
        self.assertEqual([row['item_numbers'] for row in stored['projected']], groups)
        self.assertEqual(stored['first_predictions'], [[first, numbers]])

        # Regroup the rows at a later time. Every sparse item keeps the time from the old fence.
        reordered = dict(forecast, projected_at_ms=first + MINUTE_MS,
                         projected=list(reversed(forecast['projected'])))
        refreshed = json.loads(update_stands(words, reordered).splitlines()[1])
        self.assertEqual(refreshed['first_predictions'], [[first, numbers]])
        self.assertEqual([row['item_numbers'] for row in refreshed['projected']], list(reversed(groups)))

    def test_first_predictions_survive_regrouping_partial_ship_and_trimmed_history(self):
        def release(number, minute, *items):
            return {'release': number, 'deployed_ms': minute * MINUTE_MS,
                    'items': [{'number': item} for item in items]}

        def chart(releases, minute, *rows):
            return {'version': 4, 'releases': releases, 'projected_at_ms': minute * MINUTE_MS,
                    'projected': [{'item_numbers': numbers, 'gap_minutes': gap} for numbers, gap in rows]}

        def update(previous, current, **options):
            words = update_stands(previous, current, **options)
            return words, json.loads(words.splitlines()[1])

        baseline = release(1, 10, 1)
        old, _ = update('', dict(chart([baseline], 22, ([[2, 4]], 5), ([7], 4)), version=3))
        first, data = update(old, chart([baseline], 23, ([[2, 4]], 5), ([7], 4)))
        self.assertEqual(data['first_predictions'], [[23 * MINUTE_MS, [[2, 4]]], [27 * MINUTE_MS, [7]]])
        self.assertEqual(data['release_predictions'], {})
        same, _ = update(first, chart([baseline], 24, ([[2, 4]], 5), ([7], 4)))
        self.assertEqual(same, first)
        second, data = update(first, chart([baseline], 25, ([3, 8], 1)))
        self.assertEqual(data['first_predictions'], [[23 * MINUTE_MS, [[2, 4]]], [25 * MINUTE_MS, [8]],
                                                    [27 * MINUTE_MS, [7]]])
        partial = release(2, 26, 3)
        third, data = update(second, chart([baseline, partial], 26, ([2, 4, 7, 8], 1)))
        self.assertEqual(data['first_predictions'], [[23 * MINUTE_MS, [2, 4]], [25 * MINUTE_MS, [8]],
                                                    [27 * MINUTE_MS, [7]]])
        self.assertEqual(data['release_predictions'], {'2': 23 * MINUTE_MS})
        grouped = release(3, 28, 2, 4, 7, 8, 99)
        final = chart([baseline, partial, grouped], 30)
        full, data = update(third, final)
        self.assertEqual(data['first_predictions'], [])
        self.assertEqual(data['release_predictions'], {'2': 23 * MINUTE_MS, '3': 27 * MINUTE_MS})
        clipped, data = update(full, final, limit=len(full) - 1)
        self.assertEqual([row['release'] for row in data['releases']], [2, 3])
        clipped, data = update(clipped, final, limit=len(clipped) - 1)
        self.assertEqual([row['release'] for row in data['releases']], [3])
        self.assertEqual(data['release_predictions'], {'2': 23 * MINUTE_MS, '3': 27 * MINUTE_MS})
        self.assertEqual(update(clipped, final)[0], full)


class PipelineForecastCase(PipelineCase):
    def setUp(self):
        super().setUp()
        self.committed(self.on(ships_in_releases=True))
        self.store.record_release({'release': 1, 'commit': 'a' * 40, 'items': [], 'source': 'backfill',
                                   'deployed_at': '2026-11-06T05:28:35-08:00'})
        self.store.record_release({'release': 2, 'commit': 'b' * 40, 'items': [], 'source': 'backfill',
                                   'deployed_at': '2026-11-06T05:48:35-08:00'})

    def test_day_chart_links_the_counted_ask_only_for_its_readable_recipients(self):
        number = self.add('Check the phone', size='small')
        root = self.build_topic('day-chart')['id']
        self.participation('other-reader', True)
        version = self.store.view('owner', 'topic', {'topic_id': 'day-chart'})['topic']['version']
        self.committed(self.command('participation.set', {'actor_id': 'other-reader', 'present': True},
                                    {'topic_id': 'day-chart'}, {'topic_revision': version}))
        recipients = ['owner', 'other-reader']
        ask = self.post('Is the phone ready?', intent='ask', addressees=recipients,
                        subjects=[{'kind': 'item', 'ref': number}],
                        ask_wait={'root_id': None, 'cover_revision': 0, 'questions': [
                            {'actor_id': recipient, 'text': 'Is the phone ready?', 'options': ['Ready', 'Later'],
                             'default': 'Later', 'reason': None} for recipient in recipients]})
        expected = [{'number': number, 'topic_id': 't1', 'message_id': ask}]
        profile = Path(self.temp.name) / 'chart-ask.profile.json'
        write_profile(profile, str(self.path.resolve()), 'test-instance', 'agent-a', binding=self.binding)

        def refresh():
            out, err = io.StringIO(), io.StringIO()
            code = cli.main(['--profile', str(profile), 'cover', root, '--release-chart', 'w1',
                             '--release-chart-on-change'], stdout=out, stderr=err)
            self.assertEqual(code, 0, out.getvalue() + err.getvalue())

        def read_chart(actor):
            return self.store.view(actor, 'dossier_cover', {'message_id': root})

        refresh()
        cover = read_chart('owner')['cover']
        self.assertEqual(cover['chart_asks'], expected)
        self.assertEqual(read_chart('other-reader')['cover']['chart_asks'], expected)
        self.assertNotIn('chart_asks', read_chart('agent-b')['cover'])
        self.assertNotIn(ask, cover['stands'])
        unrelated = self.build_topic('unrelated-chart')['id']
        self.committed(self.command('stack.cover',
                                    {'stands': cover['stands'], 'nature': 'Tracking',
                                     'chart_asks': [{'number': number + 1, 'actor_id': 'owner', 'message_id': ask}]},
                                    {'message_id': unrelated}, {'cover_revision': 0}, actor='agent-a'))
        self.assertNotIn('chart_asks', self.store.view('owner', 'dossier_cover', {'message_id': unrelated})['cover'])
        payload = json.loads(next(line for line in cover['stands'].splitlines() if line.startswith('{')))
        self.assertCountEqual(payload['day']['up_next'][0]['waiting_for'], ['owner', 'Other fixture reader'])
        attention = self.store.view('owner', 'attention', {})
        self.assertEqual(attention['waiting_on_me'], 1)
        self.assertEqual(attention['latest_waiting'][0]['ask']['message_id'], ask)
        before = read_chart('owner')['cover_revision']
        refresh()
        self.assertEqual(read_chart('owner')['cover_revision'], before)

        self.participation('other-reader', False)
        self.assertNotIn('chart_asks', read_chart('other-reader')['cover'])
        self.assertEqual(read_chart('owner')['cover']['chart_asks'], expected)
        another = self.post('Is the manual ready?', intent='ask', addressees=['owner'],
                            ask_wait={'root_id': None, 'cover_revision': 0, 'questions': [
                                {'actor_id': 'owner', 'text': 'Is the manual ready?', 'options': ['Ready', 'Later'],
                                 'default': 'Later', 'reason': None}]})
        self.post('Ready', actor='owner', reply_to=ask, reply_without_quote='Direct answer')
        self.assertNotIn('chart_asks', read_chart('owner')['cover'])
        self.assertEqual(self.store.view('owner', 'attention', {})['waiting_on_me'], 1)
        self.post('Ready', actor='owner', reply_to=another, reply_without_quote='Direct answer')
        refresh()
        self.assertNotIn('chart_asks', read_chart('owner')['cover'])
        self.assertEqual(self.store.view('owner', 'attention', {})['waiting_on_me'], 0)

    def test_explicit_ask_holding_a_piece_stays_visible_above_the_next_estimate(self):
        self.stages({'stage_id': 'build', 'name': 'Build'})
        held = self.add('Ship the phone check', section='now', size='small')
        queued = self.add('Build the next change', size='small')
        self.build_topic('held-piece')
        started = 1_800_000_000_000
        deadline = started + 45 * MINUTE_MS
        with patch('aim_next.pipeline._now_ms', return_value=started):
            piece = self.committed(self.command('pipeline.piece_start',
                                   {'numbers': [held], 'topic_id': 'held-piece', 'stage_id': 'build'},
                                   {'workspace_id': 'w1'}))['piece_id']
        ask = self.post('Is the phone check done?', topic='held-piece', intent='ask', addressees=['owner'],
                        blocks={'kind': 'piece', 'ref': piece},
                        ask_wait={'root_id': None, 'cover_revision': 0, 'questions': [
                            {'actor_id': 'owner', 'text': 'Is the phone check done?', 'options': ['Yes', 'Later'],
                             'default': 'Later', 'reason': None}]})
        def view(name, args):
            return self.store.view('agent-a', name, args)

        for minutes, late in ((-1, None), (7, 7), (7, 7)):
            with patch('aim_next.release_chart._now_ms', return_value=deadline + minutes * MINUTE_MS):
                chart = snapshot(view, 'w1', version=6)
                saved = json.loads(update_stands('', chart).splitlines()[3])
            self.assertEqual(saved['day']['items_left'], 1)
            self.assertEqual([row['number'] for row in saved['day']['up_next']], [queued])
            waiting, = saved['day']['held_now']
            self.assertEqual((waiting['number'], waiting['first_ms'], waiting['late_minutes']), (held, deadline, late))
            self.assertEqual(chart['chart_asks'], [{'number': held, 'actor_id': 'owner', 'message_id': ask}])

    def test_saved_chart_keeps_the_open_ask_link_only_on_items_still_in_the_piece(self):
        self.stages({'stage_id': 'build', 'name': 'Build'})
        dropped = self.add('Check the phone', section='now', size='small')
        remaining = self.add('Check the tablet', section='now', size='small')
        self.build_topic('held-piece')
        piece = self.committed(self.command('pipeline.piece_start',
                               {'numbers': [dropped, remaining], 'topic_id': 'held-piece', 'stage_id': 'build'},
                               {'workspace_id': 'w1'}))['piece_id']
        ask = self.post('Are both screens ready?', intent='ask', addressees=['owner'],
                        blocks={'kind': 'piece', 'ref': piece},
                        ask_wait={'root_id': None, 'cover_revision': 0, 'questions': [
                            {'actor_id': 'owner', 'text': 'Are both screens ready?', 'options': ['Ready', 'Later'],
                             'default': 'Later', 'reason': None}]})
        root = self.build_topic('day-chart')['id']
        profile = Path(self.temp.name) / 'chart-ask.profile.json'
        write_profile(profile, str(self.path.resolve()), 'test-instance', 'agent-a', binding=self.binding)
        out, err = io.StringIO(), io.StringIO()
        code = cli.main(['--profile', str(profile), 'cover', root, '--release-chart', 'w1',
                         '--release-chart-on-change'], stdout=out, stderr=err)
        self.assertEqual(code, 0, out.getvalue() + err.getvalue())

        dropped_ref = {'number': dropped, 'topic_id': 't1', 'message_id': ask}
        remaining_ref = dict(dropped_ref, number=remaining)
        saved = self.store.view('owner', 'dossier_cover', {'message_id': root})
        self.assertCountEqual(saved['cover']['chart_asks'], [dropped_ref, remaining_ref])
        payload = json.loads(next(line for line in saved['cover']['stands'].splitlines() if line.startswith('{')))
        self.assertEqual({row['number']: row['waiting_for'] for row in payload['day']['held_now']},
                         {dropped: ['owner'], remaining: ['owner']})

        self.committed(self.move(dropped, section='dropped', underway_confirmed=True))
        self.assertEqual(self.item(remaining)['piece']['id'], piece)
        attention = self.store.view('owner', 'attention', {})
        self.assertEqual(attention['waiting_on_me'], 1)
        self.assertEqual(attention['latest_waiting'][0]['ask']['message_id'], ask)

        after = self.store.view('owner', 'dossier_cover', {'message_id': root})
        self.assertEqual(after['cover_revision'], saved['cover_revision'])
        self.assertEqual(after['cover']['stands'], saved['cover']['stands'])
        self.assertEqual(after['cover']['chart_asks'], [remaining_ref])

    def test_chart_takes_hands_on_and_person_holds_from_the_pipeline(self):
        hands_on = self.add('Check a phone', size='small', hands_on=True)
        build = self.add('Make a code change', size='small')

        def view(name, args):
            return self.store.view('agent-b', name, args)

        def chart():
            return snapshot(view, 'w1', version=5)

        projected = chart()['projected']
        self.assertEqual(projected[0]['waiting_on'], 'hands_on')
        self.assertEqual(projected[0]['gap_minutes'], 20)

        ask = self.post('Is the phone ready?', intent='ask', addressees=['owner'],
                        subjects=[{'kind': 'item', 'ref': hands_on}],
                        ask_wait={'root_id': None, 'cover_revision': 0, 'questions': [
                            {'actor_id': 'owner', 'text': 'Is the phone ready?', 'options': ['Ready', 'Later'],
                             'default': 'Later', 'reason': None}]})
        self.assertEqual(self.item(hands_on)['waiting_for'], ['owner'])
        held_chart = chart()
        held, next_item = held_chart['projected']
        self.assertEqual(held['waiting_for'], ['owner'])
        self.assertEqual(held['gap_minutes'], 0)
        self.assertEqual(next_item['items'][0]['number'], build)
        self.assertIn('Check a phone · waiting on owner', update_stands('', held_chart))

        self.committed(self.move(hands_on, section='later'))
        self.assertEqual(chart()['projected'], [next_item])
        self.committed(self.move(hands_on, section='next', above=build))
        self.post('The phone is ready', actor='owner', reply_to=ask, reply_without_quote='Direct answer')
        self.assertNotIn('waiting_for', self.item(hands_on))
        self.assertEqual(chart()['projected'], projected)
        version = self.item(hands_on)['version']
        self.committed(self.edit(hands_on, hands_on=False))
        self.assertEqual(self.item(hands_on)['version'], version + 1)
        self.assertNotIn('hands_on', self.item(hands_on))
        self.assertEqual(chart()['projected'][0]['waiting_on'], 'landing_path')


    def test_a_full_window_of_person_waits_leaves_room_for_the_first_buildable_estimate(self):
        held = [self.add(f'Wait {number}', size='small') for number in range(MAX_PROJECTED)]
        buildable = self.add('A buildable item', size='small')
        for number in held:
            topic = f'person-hold-{number}'
            self.build_topic(topic)
            self.post('Ready for this step?', topic=topic, intent='ask', addressees=['owner'],
                      subjects=[{'kind': 'item', 'ref': number}],
                      ask_wait={'root_id': None, 'cover_revision': 0, 'questions': [
                          {'actor_id': 'owner', 'text': 'Ready for this step?', 'options': ['Ready', 'Later'],
                           'default': 'Later', 'reason': None}]})

        def view(name, args):
            return self.store.view('agent-b', name, args)

        with patch('aim_next.release_chart._now_ms', return_value=1_800_000_000_000):
            with_holds = snapshot(view, 'w1', version=5)
            self.assertTrue(with_holds['more_waiting'])
            self.assertEqual([row['items'][0]['number'] for row in with_holds['projected']], [*held[:-1], buildable])
            self.assertTrue(all(row['gap_minutes'] == 0 for row in with_holds['projected'][:-1]))
            for number in held:
                self.committed(self.move(number, section='later'))
            without_holds = snapshot(view, 'w1', version=5)
        self.assertNotIn('more_waiting', without_holds)
        self.assertEqual(with_holds['projected'][-1], without_holds['projected'][0])
        self.assertEqual(sum(row['gap_minutes'] for row in with_holds['projected']),
                         without_holds['projected'][0]['gap_minutes'])


class ReleaseChartCLITest(ReaderCase):
    def test_one_day_uses_local_midnights_and_keeps_ten_older_releases_for_the_median(self):
        root = self.opening['id']
        self.committed(self.command('pipeline.configure', {'enabled': True},
                                    {'workspace_id': 'w1'}, {'pipeline_revision': 0}))
        # Los Angeles moves back an hour on November 1.
        start = datetime(2026, 11, 1, 7, tzinfo=timezone.utc)
        end = datetime(2026, 11, 2, 8, tzinfo=timezone.utc)
        times = [start - timedelta(minutes=9 * n) for n in range(10, 0, -1)]
        times += [start + timedelta(minutes=15 * n) for n in range(45)]
        times += [end - timedelta(milliseconds=1), end, end + timedelta(hours=2)]
        with closing(sqlite3.connect(self.path)) as db, db:
            db.row_factory = sqlite3.Row
            for number, deployed in enumerate(times, 1):
                items = [777] if number == 11 else []
                write_release(db, {'release': number, 'commit': f'{number:040x}', 'items': items, 'source': 'backfill',
                                   'deployed_at': deployed.isoformat()}, 1)
        profile = Path(self.temp.name) / 'chart-profile.json'
        write_profile(profile, str(self.path.resolve()), 'test-instance', 'owner', binding=self.binding)

        def refresh(zone, *options, now=None):
            out, err = io.StringIO(), io.StringIO()
            with patch.dict(os.environ, {'TZ': zone}), patch('aim_next.release_chart._now_ms',
                                                             return_value=now or int(end.timestamp() * 1000) + 100):
                code = cli.main(['--profile', str(profile), 'cover', root, '--release-chart', 'w1', *options],
                                stdout=out, stderr=err)
            self.assertEqual(code, 0, out.getvalue() + err.getvalue())
            stands = self.store.view('owner', 'dossier_cover', {'message_id': root})['cover']['stands']
            return json.loads(stands.split('```theseus-chart\n', 1)[1].splitlines()[0])

        ordinary = refresh('America/Los_Angeles')
        self.assertEqual(len(ordinary['releases']), 12)
        self.assertNotIn('range', ordinary)
        scoped = refresh('America/Los_Angeles', '--release-chart-since', '2026-11-01')
        self.assertEqual(scoped['range'], {'date': '2026-11-01', 'time_zone': 'America/Los_Angeles',
                                           'start_ms': int(start.timestamp() * 1000), 'end_ms': int(end.timestamp() * 1000)})
        self.assertEqual([row['release'] for row in scoped['releases']], list(range(11, 57)))
        self.assertEqual(scoped['releases'][0]['median_10_minutes'], 9)
        self.assertEqual(scoped['releases'][0]['items'], [
            {'number': 777, 'title': 'Title unavailable', 'first_build_ms': None, 'review_rounds': None,
             'building_ms': None, 'filed_to_build_ms': None},
        ])
        self.assertTrue(all(scoped['range']['start_ms'] <= row[1] < scoped['range']['end_ms']
                            for row in scoped['day']['recent_releases']))
        refreshed = refresh('UTC')
        self.assertEqual(refreshed['range'], scoped['range'])
        self.assertEqual(refreshed['releases'], scoped['releases'])
        trimmed = update_stands('Keep this prose.', scoped, limit=2600)
        saved = json.loads(trimmed.split('```theseus-chart\n', 1)[1].splitlines()[0])
        self.assertLessEqual(len(trimmed), 2600)
        self.assertEqual(saved['range'], scoped['range'])
        self.assertLess(len(saved['releases']), len(scoped['releases']))
        gap, lead = trimmed.split(release_chart.PASSAGES, 1)[1].split(release_chart.LEAD_PASSAGES)
        releases = [row['release'] for row in saved['releases']]
        self.assertEqual([int(line.split()[1]) for line in gap.splitlines()], releases)
        self.assertEqual([int(line.split()[1]) for line in lead.splitlines()[:-1]], releases)
        active = refresh('UTC', now=int(start.timestamp() * 1000) + 30 * MINUTE_MS)
        self.assertEqual([row['release'] for row in active['releases']], [11, 12, 13])
        self.assertEqual(active['day']['pace_per_hour'], 2)
        empty = refresh('America/Los_Angeles', '--release-chart-since', '2026-10-29')
        self.assertEqual(empty['releases'], [])

    def test_refresh_clears_a_saved_time_after_the_shipment_leaves_both_windows(self):
        root = self.opening['id']
        self.committed(self.command('pipeline.configure', {'enabled': True, 'ships_in_releases': True},
                                    {'workspace_id': 'w1'}, {'pipeline_revision': 0}))
        numbers = []
        for title in ('Past work', 'Ships during the gap', 'Still in Next'):
            receipt = self.command('pipeline.item_add', {'title': title, 'section': 'next',
                                   'sources': [{'note': 'fixture'}]}, {'workspace_id': 'w1'})
            numbers.append(self.committed(receipt)['number'])
        past, ships, stays = numbers
        start = datetime(2026, 12, 5, 16, tzinfo=timezone.utc)

        def releases(first, last):
            with closing(sqlite3.connect(self.path)) as db, db:
                db.row_factory = sqlite3.Row
                for n in range(first, last + 1):
                    items = [past] if n == 1 else [ships] if n == 2 else []
                    write_release(db, {'release': n, 'commit': f'{n:040x}', 'items': items, 'source': 'backfill',
                                       'deployed_at': (start + timedelta(minutes=30 * (n - 1))).isoformat()}, 100)

        profile = Path(self.temp.name) / 'chart-profile.json'
        write_profile(profile, str(self.path.resolve()), 'test-instance', 'owner', binding=self.binding)

        def refresh(minutes):
            out, err = io.StringIO(), io.StringIO()
            stamp = int((start + timedelta(minutes=minutes)).timestamp() * 1000)
            with patch('aim_next.release_chart._now_ms', return_value=stamp):
                code = cli.main(['--profile', str(profile), 'cover', root, '--release-chart', 'w1'],
                                stdout=out, stderr=err)
            self.assertEqual(code, 0, out.getvalue() + err.getvalue())
            cover = self.store.view('owner', 'dossier_cover', {'message_id': root})['cover']
            return json.loads(cover['stands'].split('```theseus-chart\n', 1)[1].splitlines()[0])

        releases(1, 1)
        first = refresh(1)
        self.assertEqual([group[1] for group in first['day_predictions']], [[ships], [stays]])
        releases(2, 25)
        latest = refresh(721)
        self.assertEqual([row['release'] for row in latest['releases']], list(range(14, 26)))
        self.assertNotIn(2, [row[0] for row in latest['day']['recent_releases']])
        self.assertEqual(latest['day_predictions'], [first['day_predictions'][1]])
        self.assertEqual(latest['day']['up_next'][0]['number'], stays)

    def test_landing_recorder_refreshes_a_real_cover_once_per_trigger(self):
        root = self.opening['id']
        folder = Path(self.temp.name).resolve()
        self.committed(self.command('pipeline.configure', {'enabled': True}, {'workspace_id': 'w1'},
                                    {'pipeline_revision': 0}))
        self.store.record_release({'release': 1, 'commit': 'a' * 40, 'items': [], 'source': 'backfill',
                                   'deployed_at': '2026-11-06T05:28:35-08:00'})
        profile = folder / 'chart-profile.json'
        write_profile(profile, str(self.path.resolve()), 'test-instance', 'owner', binding=self.binding)
        recorder = object.__new__(Recorder)
        executable = Path(__file__).resolve().parents[1] / 'bin' / 'aim-next'
        recorder.cli = ['/usr/bin/python3', '-I', str(executable), '--profile', str(profile)]
        recorder.binding = json.loads(subprocess.check_output([*recorder.cli, 'binding'], text=True))['binding']
        recorder.work = folder / 'chart-work'
        recorder.settings = {'workspace': 'w1', 'release_chart_cover': root}

        def settle(number):
            piece = folder / f'reading-{number}'
            piece.mkdir(exist_ok=True)
            pending = piece / 'pending.json'
            pending.touch()
            recorder._settle(pending, f'reading-{number}', {'status': 'committed', 'result': {'changed': True}})

        def cover():
            result = self.store.view('owner', 'dossier_cover', {'message_id': root})
            stands = result['cover']['stands']
            self.assertTrue(stands.startswith('Next: 2 items left · No finish estimate yet\n'))
            return result['cover_revision'], json.loads(stands.splitlines()[3])

        for number in (1, 2):
            self.committed(self.command('pipeline.item_add', {'title': f'Item {number}', 'section': 'next',
                                        'sources': [{'note': 'fixture'}]}, {'workspace_id': 'w1'}))
            settle(number)
            self.assertTrue(recorder.refresh_chart())
        revision, projection = cover()
        self.assertEqual(projection['version'], 6)
        self.assertEqual([row['number'] for row in projection['day']['up_next']], [1, 2])
        self.assertIsNone(projection['day']['expected_ms'])
        self.assertEqual(projection['day_predictions'], [])
        settle(1)
        settle(2)
        self.assertTrue(recorder.refresh_chart())
        self.assertEqual(cover(), (revision, projection))
        # A fresh reading with a new identity can still leave all forecast data unchanged.
        settle(3)
        self.assertTrue(recorder.refresh_chart())
        self.assertEqual(cover(), (revision, projection))
        self.assertTrue(recorder.refresh_chart(release=True))
        refreshed = cover()
        self.assertTrue(recorder.refresh_chart(release=True))
        self.assertEqual(cover(), refreshed)

    def test_selects_deployments_before_trimming_the_window(self):
        start = datetime(2026, 11, 6, tzinfo=timezone.utc)
        with closing(sqlite3.connect(self.path)) as db, db:
            db.row_factory = sqlite3.Row
            for release in range(1, 61):
                minutes = {10: 65, 59: 60}.get(release, release)
                write_release(db, {'release': release, 'commit': f'{release:040x}', 'items': [],
                                   'deployed_at': (start + timedelta(minutes=minutes)).isoformat(),
                                   'source': 'backfill' if release == 10 else 'deploy'}, 100)

        def view(name, args):
            if name == 'releases':
                args = dict(args, limit=min(2, args['limit']))
            page = self.store.view('owner', name, args)
            self.assertNotIn('error', page, page)
            return page

        shown = snapshot(view, 'w1')['releases']
        self.assertEqual([row['release'] for row in shown], [*range(22, 61), 10])
        self.assertEqual((shown[0]['gap_minutes'], shown[0]['median_10_minutes']), (1, 1))
        self.assertEqual([row['gap_minutes'] for row in shown[-3:]], [2, 0, 5])

    def test_repeating_a_fenced_update_preserves_title_whitespace_and_writes_no_new_operation(self):
        root = self.opening['id']
        self.committed(self.command('stack.cover', {'nature': 'Tracking', 'stands': 'Original words.'}, target={'message_id': root},
                                    expected={'cover_revision': 0}))
        self.committed(self.command('pipeline.configure', {'enabled': True}, {'workspace_id': 'w1'},
                                    {'pipeline_revision': 0}))
        title = 'Restore  field notes'
        item = self.committed(self.command('pipeline.item_add', {'title': title, 'sources': [{'note': 'fixture'}]},
                                          {'workspace_id': 'w1'}))['number']
        later = self.committed(self.command('pipeline.item_add', {'title': 'File the photos', 'section': 'later',
                                                                 'sources': [{'note': 'fixture'}]}, {'workspace_id': 'w1'}))['number']
        upcoming = self.committed(self.command('pipeline.item_add', {'title': 'Write  the follow-up', 'section': 'next',
                                                                    'sources': [{'note': 'fixture'}]}, {'workspace_id': 'w1'}))['number']
        with closing(sqlite3.connect(self.path)) as db, db:
            db.row_factory = sqlite3.Row
            write_release(db, {'release': 1, 'commit': 'a' * 40, 'previous': None,
                'deployed_at': '2026-11-06T05:28:35-08:00', 'items': [item], 'source': 'deploy',
                'evidence': 'synthetic release'}, 100)
        profile = Path(self.temp.name) / 'chart-profile.json'
        write_profile(profile, str(self.path.resolve()), 'test-instance', 'owner', binding=self.binding)

        def call(revision, now, message=root, *options):
            out, err = io.StringIO(), io.StringIO()
            with patch('aim_next.release_chart._now_ms', return_value=now):
                code = cli.main(['--profile', str(profile), 'cover', message, '--expected', str(revision),
                                 '--release-chart', 'w1', *options], stdout=out, stderr=err)
            return code, out.getvalue() + err.getvalue()

        deployed = datetime.fromisoformat('2026-11-06T05:28:35-08:00')
        first_snapshot = int(deployed.timestamp() * 1000) + MINUTE_MS
        next_snapshot = first_snapshot + MINUTE_MS
        code, output = call(1, first_snapshot)
        self.assertEqual(code, 0, output)
        found = self.store.view('owner', 'dossier_cover', {'message_id': root})
        self.assertEqual(found['cover_revision'], 2)
        stands = found['cover']['stands']
        self.assertTrue(stands.startswith('Next: 1 item left, done about '))
        self.assertIn('\n\nOriginal words.\n\n```theseus-chart\n', stands)
        stored = json.loads(stands.splitlines()[5])
        self.assertEqual(stored['version'], 6)
        self.assertEqual(stored['day']['at_ms'], first_snapshot)
        self.assertEqual(stored['day']['expected_ms'], first_snapshot + PACE_WINDOW_MS)
        self.assertEqual(stored['day_predictions'], [[first_snapshot + 45 * MINUTE_MS, [upcoming]]])
        self.assertEqual(stored['day']['up_next'], [
            {'number': upcoming, 'title': 'Write  the follow-up', 'wait': None, 'hold': None,
             'first_ms': first_snapshot + 45 * MINUTE_MS, 'late_minutes': None}])
        self.assertNotIn('Projected passages', stands)
        stored_title = stored['releases'][0]['items'][0]['title']
        seq = self.sql("SELECT value FROM metadata WHERE key='commit_seq'")
        operations = self.sql('SELECT count(*) FROM operations')
        code, output = call(2, first_snapshot)
        self.assertEqual(code, 0, output)
        self.assertIn('no change', output)
        with self.subTest('title round trip'):
            self.assertEqual(stored_title, title)
        with self.subTest('no new operation'):
            self.assertEqual(self.sql('SELECT count(*) FROM operations'), operations)
        self.assertEqual(self.sql("SELECT value FROM metadata WHERE key='commit_seq'"), seq)
        code, output = call(1, next_snapshot)
        self.assertEqual(code, 2, output)
        self.assertIn('REVISION_CONFLICT', output)
        self.assertEqual(self.sql("SELECT value FROM metadata WHERE key='commit_seq'"), seq)
        self.committed(self.command('pipeline.item_move', {'section': 'next'}, {'workspace_id': 'w1', 'number': later}))
        code, output = call(2, next_snapshot)
        self.assertEqual(code, 0, output)
        refreshed = self.store.view('owner', 'dossier_cover', {'message_id': root})['cover']
        stored = json.loads(refreshed['stands'].splitlines()[5])
        self.assertEqual(stored['day']['at_ms'], next_snapshot)
        self.assertEqual([row['number'] for row in stored['day']['up_next']], [upcoming, later])
        self.assertEqual(stored['day_predictions'],
                         [[first_snapshot + 45 * MINUTE_MS, [upcoming]], [next_snapshot + PACE_WINDOW_MS + 45 * MINUTE_MS, [later]]])

        for options in ((), ('--nature', 'Tracking')):
            day = self.committed(self.command('message.post', {'body': 'New daily release chart'},
                                             target={'topic_id': 't1'}))['message_id']
            code, output = call(0, next_snapshot, day, *options)
            self.assertEqual(code, 0, output)
            page = self.store.view('owner', 'dossier_cover', {'message_id': day})
            self.assertEqual(page['cover_revision'], 1)
            self.assertEqual(page['cover']['birth'], {'nature': 'Tracking'})
            self.assertIn('theseus-chart', page['cover']['stands'])
            code, output = call(1, next_snapshot, day, '--nature', 'Decision')
            self.assertEqual(code, 0, output)
            code, output = call(2, next_snapshot + MINUTE_MS, day)
            self.assertEqual(code, 0, output)
            updated = self.store.view('owner', 'dossier_cover', {'message_id': day})
            self.assertEqual(updated['cover_revision'], 3)
            self.assertEqual(updated['cover']['birth'], {'nature': 'Decision'})
