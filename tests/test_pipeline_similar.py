"""Scored, outcome-local item matches and the advisory preflight on add."""

from datetime import datetime, timezone
import json
import sqlite3
from unittest import mock

from aim_next import Store, search_index, store as core
from aim_next.contract import StoreError
from test_agent_verbs import AgentVerbCase
from test_pipeline_steering import PipelineCase


class SimilarCase(PipelineCase):
    def setUp(self):
        super().setUp()
        self.committed(self.on(ships_in_releases=True))

    def similar(self, text, **kwargs):
        answer = self.store.view('agent-b', 'pipeline_similar', dict(workspace_id='w1', text=text, **kwargs))
        self.assertNotIn('error', answer)
        self.assertEqual(answer['workspace_id'], 'w1')
        return answer['items']

    def test_rank_partial_overlap_description_and_exact_title_before_the_limit(self):
        for i in range(8):
            self.add(f'Harbor ferry schedule update {i}')
        self.add('Train schedule update')
        exact = self.add('Harbor ferry schedule', description='Extra background. ' * 120)
        hits = self.similar('Harbor ferry schedule')
        self.assertEqual(len(hits), 5)
        self.assertEqual(hits[0], dict(number=exact, title='Harbor ferry schedule', section='next', score=100))
        self.assertGreater(hits[0]['score'], hits[1]['score'])
        self.assertEqual(self.similar('The HARBOR, ferry & schedule!')[0]['number'], exact)
        self.assertEqual(self.similar('Harbor ferry schedule winter')[0]['number'], exact)
        self.assertEqual(self.similar('Extra background')[0]['number'], exact)
        self.assertEqual(self.similar('coconut harvest'), [])
        self.assertEqual(self.similar('the and " OR :* ()'), [])

    def test_longer_query_containing_a_shorter_title(self):
        title = 'Web: Keep topic header visible in rail'
        target = self.add(title)
        self.add('Web: Different topic')
        hits = self.similar(title + ' when switching between unread outcomes and opening a dossier on Safari')
        self.assertTrue(hits)
        self.assertEqual(hits[0]['number'], target)
        self.assertLess(hits[0]['score'], 100)

    def test_rare_words_break_a_tie_between_partial_matches(self):
        rare = self.add('Rail topic sunset menu')
        common = self.add('Rail topic header menu')
        for i in range(6):
            self.add('Topic header %d' % i)
        hits = self.similar('Rail topic sunset header')
        self.assertEqual([hit['number'] for hit in hits[:2]], [rare, common])
        self.assertGreater(hits[0]['score'], hits[1]['score'])

    def test_other_documents_do_not_increase_search_work_or_change_scores(self):
        query = 'Rail topic header'
        self.add('Rail topic header')
        self.add('Topic header')
        original = core._connect

        def measure():
            ticks = []

            def connect(*args, **kwargs):
                db, runtime = original(*args, **kwargs)
                db.set_progress_handler(lambda: ticks.append(1) or 0, 100)
                return db, runtime

            with mock.patch.object(core, '_connect', connect):
                return self.similar(query), len(ticks)

        hits, before = measure()
        with sqlite3.connect(str(self.path)) as db:
            db.executemany(search_index.INSERT +
                "VALUES ('message',?,'dossier','topic','other','body','',?)",
                ((str(i), query) for i in range(4000)))
            db.executemany(search_index.INSERT +
                "VALUES ('item',?,'item','workspace','other','item','',?)",
                ((str(i), query) for i in range(4000)))
        after_hits, after = measure()
        self.assertEqual(after_hits, hits)
        self.assertLessEqual(after, before + 10)

    def test_shared_pronouns_do_not_trigger_a_duplicate_warning(self):
        self.add('Build me')
        self.assertEqual(self.similar('And me'), [])
        self.assertEqual(self.similar('Build me')[0]['score'], 100)

    def test_item_edits_and_drops_are_immediate_and_the_query_is_literal(self):
        n = self.add('Déplacer le café')
        self.assertEqual(self.similar('"café" OR (déplacer)*')[0]['number'], n)
        self.committed(self.edit(n, title='Repaint ferry terminal'))
        self.assertEqual(self.similar('Déplacer le café'), [])
        self.assertEqual(self.similar('ferry terminal')[0]['number'], n)
        self.committed(self.move(n, section='dropped'))
        self.assertEqual(self.similar('Repaint ferry terminal'), [])

    def test_only_item_words_from_the_readable_outcome(self):
        message = self.post('Hidden source proposal', actor='owner')
        self.add('Lake survey', sources=[{'note': 'Cloud atlas'}, {'message_id': message}])
        self.assertEqual(self.similar('Hidden source proposal'), [])
        self.assertEqual(self.similar('Lake survey')[0]['title'], 'Lake survey')
        self.assertEqual(self.sql('SELECT * FROM message_first_exposures WHERE message_id=?', (message,)), [])
        self.committed(self.command('workspace.create', {'id': 'private', 'title': 'Private', 'team': []}))
        self.committed(self.command('pipeline.configure', {'enabled': True}, {'workspace_id': 'private'},
                                    {'pipeline_revision': 0}))
        self.committed(self.command('pipeline.item_add', {'title': 'Cloud atlas', 'sources': [{'note': 'sample'}]},
                                    {'workspace_id': 'private'}))
        self.assertEqual(self.similar('Cloud atlas'), [])
        self.assertEqual(self.store.view('owner', 'pipeline_similar',
                                         {'workspace_id': 'private', 'text': 'Lake survey'})['items'], [])
        denied = self.store.view('agent-b', 'pipeline_similar', {'workspace_id': 'private', 'text': 'Cloud atlas'})
        self.assertEqual(denied['error']['code'], 'FORBIDDEN')
        self.assertNotIn('Cloud atlas', str(denied))

    def test_recent_shipments_then_older_than_thirty_days_and_still_open(self):
        n = self.add('South pier inspection')
        self.store.record_release({'release': 1, 'commit': 'a' * 40, 'items': [n], 'source': 'backfill',
                                   'deployed_at': '2026-11-06T12:00:00+00:00'})
        other = self.add('South pier inspection details')
        cutoff = int(datetime(2026, 12, 6, 12, tzinfo=timezone.utc).timestamp()) * 1000
        with mock.patch('aim_next.pipeline._now_ms', return_value=cutoff):
            self.assertEqual(self.similar('South pier inspection')[0]['section'], 'shipped')
        with mock.patch('aim_next.pipeline._now_ms', return_value=cutoff + 1):
            self.assertEqual([hit['number'] for hit in self.similar('South pier inspection')], [other])

    def test_recent_piece_finished_without_a_release(self):
        self.stages({'stage_id': 'build', 'name': 'Build'})
        n = self.add('Archive harbor records', section='now', size='small')
        self.build_topic('harbor-build')
        piece = self.committed(self.command('pipeline.piece_start',
            {'numbers': [n], 'stage_id': 'build', 'topic_id': 'harbor-build'}, {'workspace_id': 'w1'}))
        self.committed(self.command('pipeline.piece_finish', {'note': 'Finished'}, {'piece_id': piece['piece_id']}))
        self.assertEqual(self.similar('Archive harbor records')[0]['section'], 'shipped')

    def test_tracking_item_ages_from_the_release_that_settled_its_children(self):
        tracker = self.add('Pier restoration project', section='later')
        first = self.add('Dredging', section='later')
        last = self.add('Timberwork', section='later')
        self.committed(self.edit(tracker, slices={'mode': 'tracking', 'children': [first, last]}))
        self.store.record_release({'release': 1, 'commit': 'a' * 40, 'items': [first], 'source': 'backfill',
                                   'deployed_at': '2026-01-01T12:00:00+00:00'})
        self.assertEqual(self.similar('Pier restoration project')[0]['section'], 'later')
        self.store.record_release({'release': 2, 'commit': 'b' * 40, 'items': [last], 'source': 'backfill',
                                   'deployed_at': '2026-11-06T12:00:00+00:00'})
        cutoff = int(datetime(2026, 12, 6, 12, tzinfo=timezone.utc).timestamp()) * 1000
        with mock.patch('aim_next.pipeline._now_ms', return_value=cutoff):
            self.assertEqual(self.similar('Pier restoration project')[0]['section'], 'shipped')
        with mock.patch('aim_next.pipeline._now_ms', return_value=cutoff + 1):
            self.assertEqual(self.similar('Pier restoration project'), [])

    def test_old_exact_matches_do_not_hide_a_recent_partial_match(self):
        for _ in range(6):
            self.add('Harbor ferry schedule')
        self.store.record_release({'release': 1, 'commit': 'f' * 40, 'items': list(range(1, 7)),
                                   'source': 'backfill', 'deployed_at': '2026-01-01T00:00:00+00:00'})
        current = self.add('Harbor ferry schedule for winter')
        with mock.patch('aim_next.pipeline._now_ms', return_value=1_800_000_000_000):
            self.assertEqual([hit['number'] for hit in self.similar('Harbor ferry schedule')], [current])

    def test_reject_empty_oversize_and_actor_override(self):
        for args in ({'text': ''}, {'text': '   '}, {'text': 1}, {'text': 'å' * 8193},
                     {'text': 'ok', 'actor': 'owner'}):
            with self.subTest(args=list(args)):
                result = self.store.view('agent-b', 'pipeline_similar', dict(workspace_id='w1', **args))
                self.assertEqual(result['error']['code'], 'INVALID_ARGUMENT')


class SimilarCLICase(AgentVerbCase):
    def setUp(self):
        super().setUp()
        self.assertEqual(self.run_cli('pipeline-on', 'w1')[0], 0)
        self.title = 'Resolve overdue delivery warnings'
        self.add = ('add', 'w1', '--title', self.title, '--note', 'a report', '-')

    def test_warning_lists_existing_item_before_filing_and_preserves_receipt(self):
        self.assertEqual(self.run_cli(*self.add, stdin=b'First report'), (0, 'added 1 to w1\n', ''))
        code, out, err = self.run_cli('similar', 'w1', self.title)
        self.assertEqual((code, err), (0, ''))
        self.assertIn(self.title, out)
        self.assertIn('100', out)
        code, raw, err = self.run_cli('--json', 'similar', 'w1', self.title)
        self.assertEqual((code, err), (0, ''))
        self.assertEqual(json.loads(raw)['items'][0]['number'], 1)
        code, raw, err = self.run_cli('--json', *self.add, stdin=b'Second report')
        self.assertEqual(code, 0)
        self.assertIn(out.strip(), err)
        self.assertIn('Possible duplicate', err)
        self.assertEqual(json.loads(raw)['result']['number'], 2)
        self.assertEqual(self.sql("SELECT number,description FROM pipeline_items ORDER BY number"),
                         [(1, 'First report'), (2, 'Second report')])
        self.assertEqual(self.run_cli('similar', 'w1', 'Coconut harvest'), (0, 'No close matches.\n', ''))
        code, out, err = self.run_cli('retry', json.loads(raw)['operation_id'])
        self.assertEqual((code, err), (0, ''))
        self.assertEqual(self.sql('SELECT count(*) FROM pipeline_items'), [(2,)])

    def test_forbidden_read_does_not_disclose_an_item_or_authorize_filing(self):
        self.assertEqual(self.run_cli(*self.add)[0], 0)
        for args in (('similar', 'w1', 'overdue delivery'), self.add):
            code, out, err = self.run_cli(*args, actor='outsider')
            self.assertEqual((code, out), (2, ''))
            self.assertIn('FORBIDDEN', err)
            self.assertNotIn(self.title, err)
        self.assertEqual(self.sql('SELECT count(*) FROM pipeline_items'), [(1,)])

    def test_unavailable_advice_never_blocks_or_retries_a_write(self):
        original = Store.view
        lookups = []
        for failure in (StoreError('unavailable'), {'error': {'code': 'DATABASE_BUSY', 'retryable': True}}):
            def read(store, actor, name, args, **kwargs):
                if name == 'pipeline_similar':
                    lookups.append(args)
                    if isinstance(failure, Exception):
                        raise failure
                    return failure
                return original(store, actor, name, args, **kwargs)
            with mock.patch.object(Store, 'view', read):
                code, raw, err = self.run_cli('--json', *self.add)
                self.assertEqual((code, err), (0, ''))
                self.assertEqual(json.loads(raw)['result']['number'], len(lookups))
        self.assertEqual(lookups, [dict(workspace_id='w1', text=self.title)] * 2)
        self.assertEqual(self.sql('SELECT count(*) FROM pipeline_items'), [(2,)])
