from __future__ import annotations

from contextlib import closing
from datetime import datetime, timedelta, timezone
import io
import json
from pathlib import Path
import sqlite3
import unittest

from aim_next import cli
from aim_next.profile import write_profile
from aim_next.release_chart import MINUTE_MS, snapshot, update_stands
from aim_next.releases import write_release
from reader_fixture import ReaderCase


class ReleaseChartTest(unittest.TestCase):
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
            if name == 'pipeline_item':
                self.assertEqual(args['workspace_id'], 'w1')
                item_reads.append(args['number'])
                return {'item': items[args['number']]}
            release_limit = args['limit']
            available = [row for row in reversed(records) if row['release'] < args.get('cursor', 57)]
            page = available[:min(12, release_limit)]
            return {'items': page, 'next_cursor': page[-1]['release'] if len(page) < len(available) else None}

        chart = snapshot(view, 'w1')
        self.assertEqual(chart['version'], 2)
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


class ReleaseChartCLITest(ReaderCase):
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
            page = self.store.view('owner', name, dict(args, limit=min(2, args['limit'])))
            self.assertNotIn('error', page, page)
            return page

        shown = snapshot(view, 'w1')['releases']
        self.assertEqual([row['release'] for row in shown], [*range(22, 61), 10])
        self.assertEqual((shown[0]['gap_minutes'], shown[0]['median_10_minutes']), (1, 1))
        self.assertEqual([row['gap_minutes'] for row in shown[-3:]], [2, 0, 5])

    def test_repeating_a_fenced_update_preserves_title_whitespace_and_writes_no_new_operation(self):
        root = self.opening['id']
        self.committed(self.command('stack.cover', {'stands': 'Original words.'}, target={'message_id': root},
                                    expected={'cover_revision': 0}))
        self.committed(self.command('pipeline.configure', {'enabled': True}, {'workspace_id': 'w1'},
                                    {'pipeline_revision': 0}))
        title = 'Restore  field notes'
        item = self.committed(self.command('pipeline.item_add', {'title': title, 'sources': [{'note': 'fixture'}]},
                                          {'workspace_id': 'w1'}))['number']
        with closing(sqlite3.connect(self.path)) as db, db:
            db.row_factory = sqlite3.Row
            write_release(db, {'release': 1, 'commit': 'a' * 40, 'previous': None,
                'deployed_at': '2026-11-06T05:28:35-08:00', 'items': [item], 'source': 'deploy',
                'evidence': 'synthetic release'}, 100)
        profile = Path(self.temp.name) / 'chart-profile.json'
        write_profile(profile, str(self.path.resolve()), 'test-instance', 'owner', binding=self.binding)

        def call(revision):
            out, err = io.StringIO(), io.StringIO()
            code = cli.main(['--profile', str(profile), 'cover', root, '--expected', str(revision),
                             '--release-chart', 'w1'], stdout=out, stderr=err)
            return code, out.getvalue() + err.getvalue()

        code, output = call(1)
        self.assertEqual(code, 0, output)
        found = self.store.view('owner', 'dossier_cover', {'message_id': root})
        self.assertEqual(found['cover_revision'], 2)
        stands = found['cover']['stands']
        self.assertTrue(stands.startswith('Original words.\n\n```theseus-chart\n'))
        stored_title = json.loads(stands.splitlines()[3])['releases'][0]['items'][0]['title']
        seq = self.sql("SELECT value FROM metadata WHERE key='commit_seq'")
        operations = self.sql('SELECT count(*) FROM operations')
        code, output = call(2)
        self.assertEqual(code, 0, output)
        self.assertIn('no change', output)
        with self.subTest('title round trip'):
            self.assertEqual(stored_title, title)
        with self.subTest('no new operation'):
            self.assertEqual(self.sql('SELECT count(*) FROM operations'), operations)
        self.assertEqual(self.sql("SELECT value FROM metadata WHERE key='commit_seq'"), seq)
        code, output = call(1)
        self.assertEqual(code, 2, output)
        self.assertIn('REVISION_CONFLICT', output)
        self.assertEqual(self.sql("SELECT value FROM metadata WHERE key='commit_seq'"), seq)
