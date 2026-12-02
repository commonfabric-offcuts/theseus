from __future__ import annotations

import json
from unittest.mock import patch

from aim_next import delegation
from aim_next.piece_clock import PREFIX
import test_pipeline_events as fixture
from test_wake_contract import own_cases


@own_cases
class PieceLaneEvents(fixture.PipelineEventsCase):
    def start_bound(self, source, lane='agent-a'):
        number = self.add('Lane work', section='now', size='small')
        return self.committed(self.command('pipeline.piece_start', {
            'numbers': [number], 'topic_id': 'build-one', 'stage_id': 'build',
            'clock': {'lane': lane, 'work_class': 'core', 'source': source, 'forecasts': []},
        }, {'workspace_id': 'w1'}))['piece_id']

    def bind(self, piece, source, lane):
        current = self.store.view('owner', 'pipeline_clock', {'piece_id': piece})['record']
        return self.committed(self.command('pipeline.clock_record', {
            'kind': 'lane', 'lane': lane, 'work_class': 'core', 'source': source,
        }, {'piece_id': piece}, {'clock_revision': current['revision']}))

    def assignment(self):
        return {'kind': 'message', 'id': self.post('Hand this piece over', actor='owner'), 'revision': 1}

    @patch('aim_next.piece_clock._now_ms', return_value=150)
    @patch('aim_next.pipeline._now_ms', return_value=150)
    def test_initial_lane_and_equal_time_handoff_do_not_reassign_earlier_events(self, *_):
        source = self.assignment()
        piece = self.start_bound(source)
        initial = self.window(include_lanes=True)
        self.assertEqual(initial['open_lanes']['items'], [{'piece_id': piece, 'stage_id': 'build', 'actor_id': 'agent-a'}])
        self.assertEqual([e['lane_actor_id'] for e in initial['items'] if e['kind'] == 'build'], ['agent-a'])
        self.enter(piece, 'review', 'passed')
        self.bind(piece, source, 'agent-b')
        self.enter(piece, 'build', 'held')
        snapshot = self.window(include_lanes=True)
        seen = [(event['kind'], event['lane_actor_id']) for event in snapshot['items'] if event.get('piece_id') == piece]
        self.assertEqual(seen, [('build', 'agent-a'), ('review', 'agent-b'), ('build', 'agent-b')])
        self.assertEqual(snapshot['open_lanes']['items'], [{'piece_id': piece, 'stage_id': 'build', 'actor_id': 'agent-b'}])
        after = self.read(cursor=initial['cursor'], include_lanes=True)
        self.assertEqual([(event['kind'], event['lane_actor_id']) for event in after['items']],
                         [('review', 'agent-b'), ('build', 'agent-b')])
        self.committed(self.command('pipeline.piece_finish', {}, {'piece_id': piece}))
        closed = self.window(include_lanes=True)
        self.assertEqual(closed['open_lanes']['items'], [])
        self.assertEqual([e['lane_actor_id'] for e in closed['items'] if e['kind'] == 'build'], ['agent-a', 'agent-b'])

    @patch('aim_next.piece_clock._now_ms', return_value=150)
    @patch('aim_next.pipeline._now_ms', return_value=150)
    def test_handoff_in_the_same_open_build_changes_live_but_not_the_entry(self, *_):
        source = self.assignment()
        piece = self.start_bound(source)
        self.bind(piece, source, 'agent-b')
        page = self.window(include_lanes=True)
        self.assertEqual(page['open_lanes']['items'][0]['actor_id'], 'agent-b')
        [built] = [event for event in page['items'] if event['kind'] == 'build']
        self.assertEqual(built['lane_actor_id'], 'agent-a')

    @patch('aim_next.piece_clock._now_ms', return_value=150)
    @patch('aim_next.pipeline._now_ms', return_value=150)
    def test_legacy_start_receipt_identifies_lane_at_equal_time(self, *_):
        piece = self.start_bound(self.assignment())
        key = PREFIX + piece
        [row] = self.sql('SELECT value FROM metadata WHERE key=?', (key,))
        old = json.loads(row[0])
        del old['lanes'][0]['from_entry']
        self.sql('UPDATE metadata SET value=? WHERE key=?', (json.dumps(old), key))
        [record] = [event for event in self.window(include_lanes=True)['items'] if event['kind'] == 'build']
        self.assertEqual(record['lane_actor_id'], 'agent-a')

    @patch.object(delegation, 'ENABLED', True)
    @patch('aim_next.piece_clock._now_ms', return_value=150)
    @patch('aim_next.pipeline._now_ms', return_value=150)
    def test_legacy_delegated_start_reuses_the_stored_journal_key(self, *_):
        workspace = {'workspace_id': 'w1'}
        self.committed(self.command('workspace.delegation_set',
                                    {'writer_id': 'agent-a', 'present': True}, workspace))
        number = self.add('Delegated lane work', section='now', size='small')
        start = {
            'v': 1, 'instance_id': self.store.instance_id, 'operation_id': 'delegated-lane',
            'kind': 'pipeline.piece_start', 'for_actor': 'owner', 'for_workspace': 'w1',
            'target': workspace, 'expected': {'authority': self.pin},
            'args': {'numbers': [number], 'topic_id': 'build-one', 'stage_id': 'build',
                     'clock': {'lane': 'agent-b', 'work_class': 'core',
                               'source': self.assignment(), 'forecasts': []}},
        }
        result = self.committed(self.store.command('agent-a', start))
        key = PREFIX + result['piece_id']
        [row] = self.sql('SELECT value FROM metadata WHERE key=?', (key,))
        old = json.loads(row[0])
        lane = old['lanes'][0]
        self.assertEqual(lane['operation_id'], delegation.storage_id('agent-a', 'delegated-lane'))
        del lane['from_entry']
        self.sql('UPDATE metadata SET value=? WHERE key=?', (json.dumps(old), key))
        [record] = [event for event in self.window(include_lanes=True)['items'] if event['kind'] == 'build']
        self.assertEqual((record['writer_id'], record['lane_actor_id']), ('agent-a', 'agent-b'))

    @patch('aim_next.piece_clock._now_ms', return_value=150)
    @patch('aim_next.pipeline._now_ms', return_value=150)
    def test_old_handoff_is_ordered_by_its_receipt_instead_of_rewound_time(self, *_):
        self.stages({'stage_id': 'build', 'name': 'Build', 'rounds': 'together'},
                    {'stage_id': 'review', 'name': 'Review', 'rounds': 'together'},
                    {'stage_id': 'wait', 'name': 'Wait'},
                    {'stage_id': 'checks', 'name': 'Checks', 'scope': 'release'})
        source = self.assignment()
        piece = self.start_bound(source)
        self.enter(piece, 'review', 'passed')
        with patch('aim_next.piece_clock._now_ms', return_value=130):
            self.bind(piece, source, 'agent-b')
        self.enter(piece, 'build', 'held', round_number=2)
        key = PREFIX + piece
        [row] = self.sql('SELECT value FROM metadata WHERE key=?', (key,))
        old = json.loads(row[0])
        for lane in old['lanes']:
            del lane['from_entry']
        self.sql('UPDATE metadata SET value=? WHERE key=?', (json.dumps(old), key))
        history = self.window(include_lanes=True)['items']
        self.assertEqual([e['lane_actor_id'] for e in history if e['kind'] == 'build'], ['agent-a', 'agent-b'])

    def seed_open_pieces(self, count, lane=None):
        for i in range(count):
            pid = f'fixture-piece-{i:03}'
            self.sql("INSERT INTO pipeline_pieces VALUES (?,'w1','piece','build-one',NULL,NULL,1)", (pid,))
            self.sql("INSERT INTO pipeline_stage_entries(piece_id,workspace_id,stage_id,round,size,entered_ms,entered_by) "
                     "VALUES (?,'w1','build',1,'small',150,'owner')", (pid,))
            if lane:
                self.sql('INSERT INTO metadata(key,value) VALUES (?,?)', (PREFIX + pid, json.dumps({'lane': lane})))

    def test_lane_paging_is_independent_of_the_event_cursor(self):
        self.seed_open_pieces(102)
        first = self.window(include_lanes=True, limit=1)
        self.assertEqual(len(first['open_lanes']['items']), 100)
        second = self.read(cursor=first['cursor'], limit=1, include_lanes=True, lane_after=first['open_lanes']['after'])
        self.assertEqual([row['piece_id'] for row in second['open_lanes']['items']], ['fixture-piece-100', 'fixture-piece-101'])
        self.assertIsNone(second['open_lanes']['after'])
        self.assertEqual(first['open_lanes']['commit_seq'], second['open_lanes']['commit_seq'])

    def test_lanes_page_by_encoded_bytes_with_long_actor_ids(self):
        lane = '𐐀' * 200
        self.store.register_actor(lane, 'agent', 'A long multibyte identity')
        self.seed_open_pieces(50, lane)
        first = self.window(include_lanes=True, include_tool_usage=True, limit=1)
        first_page = first['open_lanes']
        self.assertTrue(first_page['after'])
        self.assertGreater(len(first_page['items']), 0)
        self.assertLess(len(json.dumps(first_page, ensure_ascii=False).encode()), 26 * 1024)
        after = self.read(cursor=first['cursor'], include_lanes=True, lane_after=first_page['after'], limit=1)
        self.assertEqual(len(first_page['items']) + len(after['open_lanes']['items']), 50)
