from __future__ import annotations

import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT), str(ROOT / 'tests')]

from aim_next.release_chart import _parts, _previous_chart, snapshot, update_stands
from fixtures.scale_1250 import Seed
from tools.scale_1250 import served


def calendar_day_snapshot():
    from datetime import datetime, timezone
    from unittest.mock import patch

    start = int(datetime(2026, 12, 5, 8, tzinfo=timezone.utc).timestamp() * 1000)
    end = start + 86_400_000
    minutes = (-90, -80, -70, -60, -50, -40, -30, -20, -10, -5, 0, 30, 75, 180, 540)
    stamps = [start + minute * 60_000 for minute in minutes]
    records = [{'release': number, 'deployed_ms': stamp, 'items': [number]}
               for number, stamp in enumerate(stamps + [end], 1)]

    def view(name, args):
        if name == 'releases':
            rows = [row for row in reversed(records) if row['deployed_ms'] < args['before_deployed_ms']]
            return {'items': rows, 'next_cursor': None}
        if name == 'pipeline_item':
            number = args['number']
            build = stamps[number - 1] - (number - 7) * 10 * 60_000
            return {'item': {'title': f"Verified change {number}", 'pieces': [
                {'kind': 'piece', 'started': {'ms': build}, 'stages_so_far': [
                    {'stage_id': 'build', 'entered_ms': build},
                    {'stage_id': 'review', 'round': 2 if number == 14 else 1},
                ]},
            ]}}
        assert name == 'pipeline'
        return {'items': [], 'next_cursor': None}

    with patch.dict('os.environ', {'TZ': 'America/Los_Angeles'}), patch('aim_next.release_chart._now_ms', return_value=end):
        return snapshot(view, 'w', version=6, release_day='2026-12-05')


class ChartBoard(Seed):
    def day_promises(self):
        from datetime import datetime, timezone
        from unittest.mock import patch

        workspace = {'workspace_id': 'w'}
        self.command('pipeline.configure', {'enabled': True, 'ships_in_releases': True},
                     workspace, {'pipeline_revision': 0})
        self.command('pipeline.day_cover_set', {'message_id': self.first}, workspace, {'day_cover_revision': 0})
        now = int(datetime(2026, 12, 6, 17, tzinfo=timezone.utc).timestamp() * 1000)

        def add(title, section='next', needs=()):
            return self.command('pipeline.item_add', {
                'title': title, 'section': section, 'size': 'small',
                'needs': list(needs), 'sources': [{'note': 'Fixture forecast item'}],
            }, workspace)['number']

        def release(number, stamp, item):
            self.store.record_release({'release': number, 'commit': f'{number:040x}', 'items': [item],
                                       'source': 'deploy',
                                       'deployed_at': datetime.fromtimestamp(stamp / 1000, timezone.utc).isoformat()})

        prior = add('Land the daily chart', section='now')
        dependencies = [add('Fixture board', 'now'), add('Concurrent comparison', 'now')]
        for index in range(1, 7):
            add(f'Agent cards {index}: independently checked slice', needs=dependencies)
        shipped = add('Keep the note labels')
        for title in ('Show the next build', 'Tighten the Reader return', 'Recheck the release card'):
            add(title)
        release(1, now - 15 * 60_000, prior)
        with patch.dict('os.environ', {'TZ': 'UTC'}), patch('aim_next.release_chart._now_ms', return_value=now):
            first = update_stands('', snapshot(self.view, 'w', version=6))
        saved = _previous_chart(_parts(first)[1])
        due = saved['day']['up_next'][0]['first_ms']
        with patch('aim_next.prediction_miss._now_ms', return_value=now):
            self.command('stack.cover', {'nature': 'Tracking', 'stands': first}, {'message_id': self.first}, {'cover_revision': 0})
        deployed = due + 4 * 60_000
        release(2, deployed, shipped)
        with patch.dict('os.environ', {'TZ': 'UTC'}), patch('aim_next.release_chart._now_ms', return_value=deployed):
            data = snapshot(self.view, 'w', version=6, previous_stands=first)
            return {'stands': update_stands(first, data)}, data

    def day_waits(self):
        from datetime import datetime, timezone
        from unittest.mock import patch

        pipeline = self.command('pipeline.configure', {'enabled': True, 'ships_in_releases': True},
                                {'workspace_id': 'w'}, {'pipeline_revision': 0})
        self.command('pipeline.stages_set', {'stages': [{'stage_id': 'build', 'name': 'Build'}]},
                     {'workspace_id': 'w'}, {'pipeline_revision': pipeline['pipeline_revision']})
        now = int(datetime(2026, 12, 5, 9, tzinfo=timezone.utc).timestamp() * 1000)
        self.waiting_asks = []
        for index, (title, recipients) in enumerate((
                ('Check the phone', ['reader']), ('Confirm the draft', ['worker']),
                ('Choose the landing window', ['reader', 'worker'])), 1):
            topic = f'waiting-{index}'
            section = 'now' if index == 1 else 'next'
            self.topic(topic, actor='worker' if section == 'now' else 'owner')
            item = self.command('pipeline.item_add', {'title': title, 'section': section, 'size': 'small',
                                'sources': [{'note': 'Fixture waiting item'}]}, {'workspace_id': 'w'})
            question = f'Is it time to {title.lower()}?'
            args = {'body': question, 'intent': 'ask', 'addressees': recipients}
            if section == 'now':
                with patch('aim_next.pipeline._now_ms', return_value=now - 52 * 60_000):
                    piece = self.command('pipeline.piece_start', {'numbers': [item['number']], 'topic_id': topic,
                                         'stage_id': 'build'}, {'workspace_id': 'w'})
                args['blocks'] = {'kind': 'piece', 'ref': piece['piece_id']}
            else:
                args['subjects'] = [{'kind': 'item', 'ref': item['number']}]
            result = self.command('message.post', args, {'topic_id': topic})
            self.waiting_asks.append({'topic': topic, 'message': result['message_id'], 'question': question})
        for number in (1, 2):
            self.store.record_release({'release': number, 'commit': f'{number:040x}', 'items': [],
                                       'source': 'backfill', 'deployed_at': f'2026-12-05T08:{15 * number}:00+00:00'})
        with patch.dict('os.environ', {'TZ': 'UTC'}), patch('aim_next.release_chart._now_ms', return_value=now):
            data = snapshot(self.view, 'w', version=6, release_day='2026-12-05')
        return {'nature': 'Tracking', 'stands': update_stands('', data), 'chart_asks': data['chart_asks']}, data

    def populate(self):
        self.command('workspace.create', {'id': 'w', 'title': 'Release charts', 'team': ['reader', 'worker']})
        self.first = self.topic('target')
        intro = '' if DATA['version'] == 3 or mode == 'calendar-day' else 'Dev delivery across the last 40 releases.'
        if mode == 'day-promises':
            cover, data = self.day_promises()
        elif mode == 'day-waiting':
            cover, data = self.day_waits()
        else:
            cover, data = {'nature': 'Tracking', 'stands': update_stands(intro, DATA)}, DATA
        self.release_count = len(data['releases'])
        self.command('stack.cover', cover,
                     {'message_id': self.first}, {'cover_revision': int(mode == 'day-promises')})
        self.topic('surrounding')
        for index in range(self.dossiers):
            self.post('surrounding', f'Unrelated field dossier {index}')
            self.command('memory.create', {'title': f'Unrelated notebook {index}', 'body': '## Survey\n\nField notes.',
                                           'attachments': [], 'references': []},
                         {'item_id': f'unrelated-page-{index}', 'owner_scope': {'kind': 'topic', 'id': 'surrounding'}},
                         {'item_revision': 0})
        self.count = len(self.ledger)


DATA = {'version': 1, 'kind': 'dev_releases', 'gap_cap_minutes': 60, 'lead_cap_minutes': 120, 'releases': []}
live = 1_800_000_000_000
for release in range(116, 156):
    gap = 88 if release == 116 else 4 + release % 20
    live += gap * 60_000
    stage_title = 'Stage the field notes'
    archive_title = 'Read the archive'
    if release == 155:
        stage_title += ' with the field coordinator and review the missing survey dates before the team publishes its findings'
        archive_title += ' and check the transcript against the handwritten record before sharing the corrected copy with the volunteers'
    DATA['releases'].append({'release': release, 'deployed_ms': live, 'gap_minutes': gap,
                             'median_10_minutes': 8 + release % 10,
                             'lead_minutes': 144 if release == 116 else None if release == 117 else gap * 4,
                             'items': [{'number': release + 300, 'title': stage_title,
                                        'first_build_ms': live - 144 * 60_000 if release != 117 else None},
                                       {'number': release + 400, 'title': archive_title, 'first_build_ms': None}]})

output, scale, *chart_modes = sys.argv[1:]
mode = chart_modes[0] if chart_modes else 'legacy'
forecast = mode.startswith('forecast')
if mode == 'schema':
    DATA.update(version=5, projected_at_ms=live, projected=[])
    for row in DATA['releases']:
        if row['release'] != 155:
            row['schema_step'] = row['release'] % 4 == 1
        for item in row['items']:
            item['review_rounds'] = 3 if row['release'] == 153 else None
if mode in ('audit', 'audit-partial') or forecast:
    DATA['version'] = 2
    first_pass = set(range(116, 124)) | {146, 148, 150, 151, 153, 155}
    for row in DATA['releases']:
        release = row['release']
        row['items'][0]['review_rounds'] = 1
        row['items'][1]['review_rounds'] = 1 if release in first_pass else 2 + release % 3
        if mode == 'audit-partial':
            row['items'][1]['review_rounds'] = {152: 4, 155: 1}.get(release)
if forecast:
    forecast_count = 1 if mode.endswith('-short') else 10
    DATA.update(version=3, projected_at_ms=live + 35 * 60_000,
                projected=[{'gap_minutes': 12 + index, 'items': [
                    {'number': 192 + index, 'title': 'Review the field notes', 'size': 'medium'}]}
                    for index in range(forecast_count)])
    DATA['projected'][0]['items'].append({'number': 203, 'title': 'File the summary', 'size': None})
if mode in ('forecast-waits', 'forecast-person'):
    DATA.update(version=5)
    waits = ('auditor', 'landing_path', 'local_comparison', 'hosted_evidence', 'landing_slot',
             'build', 'holding_ask', 'landing_offer', None, 'auditor')
    for row, waiting_on in zip(DATA['projected'], waits):
        row['waiting_on'] = waiting_on
if mode == 'forecast-terminal':
    next_day = (live // 86_400_000 + 1) * 86_400_000
    DATA.update(version=5, projected_at_ms=next_day + 11 * 3_600_000)
    for row in DATA['projected']:
        row['waiting_on'] = None
    DATA['projected'][1]['gap_minutes'] = 12
if mode == 'forecast-person':
    DATA['projected'][1].update(gap_minutes=0, waiting_on='holding_ask', waiting_for=['Tony'])
    DATA['projected'][1]['items'][0]['title'] = 'Check on the phone'
    DATA['projected'][2]['waiting_on'] = 'hands_on'
if mode == 'forecast-person-overflow':
    DATA.update(version=5, more_waiting=True)
    for row in DATA['projected'][:-1]:
        row.update(gap_minutes=0, waiting_on='holding_ask', waiting_for=['Tony'])
    DATA['projected'][-1].update(gap_minutes=20, waiting_on='build',
                                 items=[{'number': 211, 'title': 'Build the next change', 'size': 'small'}])
if mode in ('forecast-sparse', 'forecast-sparse-short'):
    DATA['releases'] = DATA['releases'][-1:]
if mode == 'calendar-day':
    DATA = calendar_day_snapshot()
count = 3000 if scale == 'large' else 2
fixture = ChartBoard(output, dossiers=count)
with served(fixture.root) as facts:
    print(json.dumps({'origin': facts['origin'], 'root': fixture.first,
                      'unrelated_dossiers': count, 'unrelated_pages': count,
                      'release_count': fixture.release_count, 'waiting_asks': getattr(fixture, 'waiting_asks', None)}), flush=True)
    sys.stdin.read()
