from __future__ import annotations

import json
from contextlib import closing

from aim_next.migrations import STEPS, MigrationError, migrate
from aim_next.store import _connect
from reader_fixture import ReaderCase
from tests.migration_fixtures import everything, schema


class WikiPageStarCase(ReaderCase):
    def setUp(self):
        super().setUp()
        self.wiki = self.committed(self.command('wiki.create', {'name': 'Field records', 'purpose': 'keeps'},
                                               {'topic_id': 't1'}))['wiki_id']
        self.page = self.make_page('North pier')

    def make_page(self, name):
        return self.committed(self.command('knowledge.wiki_page_create', {
            'name': name, 'kind': 'Place', 'allow_duplicate': False, 'instructions': '',
            'attachments': [], 'photo_ref': None,
        }, {'wiki_id': self.wiki}))['page_id']

    def star(self, starred=True, revision=0, *, page=None, wiki=None, actor='owner', op=None):
        return self.command('knowledge.page_star', {'starred': starred}, {
            'wiki_id': wiki or self.wiki, 'page_id': page or self.page,
        }, {'star_revision': revision}, actor=actor, op=op)

    def stars(self, actor='owner', **args):
        return self.store.view(actor, 'wiki_page_stars', dict(topic_id='t1', **args))

    def header(self, actor, view='knowledge_wiki_sections'):
        return self.store.view(actor, view, {'wiki_id': self.wiki, 'page_id': self.page})

    def test_private_revision_replay_and_change_stream(self):
        scope = {'kind': 'actor', 'id': 'owner'}
        baseline = self.store.view('owner', 'changes', {'scope': scope})['checkpoint']
        self.assertFalse(self.header('owner')['page']['starred'])
        self.assertEqual(self.header('owner', 'knowledge_page')['page']['star_revision'], 0)
        first = self.committed(self.star(op='star-once'))
        replay = self.committed(self.star(op='star-once'))
        self.assertEqual(first, replay)
        revision = first['star_revision']
        self.assertGreater(revision, 0)
        self.assertEqual(self.sql('SELECT count(*) FROM wiki_page_star_acts'), [(1,)])
        self.rejected(self.star(False), 'REVISION_CONFLICT')
        self.rejected(self.star(1, revision), 'INVALID_ARGUMENT')
        self.rejected(self.star(actor='outsider'), 'FORBIDDEN')
        changed = self.store.view('owner', 'changes', {'scope': scope, 'cursor': baseline})['items']
        keys = [row for row in changed if row['resource_kind'] == 'wiki_page_star']
        self.assertEqual([(json.loads(row['resource_id']), row['version']) for row in keys],
                         [([self.wiki, self.page], revision)])
        self.assertEqual(self.store.view('agent-b', 'changes', {'scope': scope})['error']['code'], 'FORBIDDEN')
        self.assertTrue(self.header('owner')['page']['starred'])
        self.assertEqual(self.header('owner', 'knowledge_page')['page']['star_revision'], revision)
        self.assertFalse(self.header('agent-b')['page']['starred'])
        self.assertEqual(self.stars('agent-b')['items'], [])
        self.assertEqual(self.stars('outsider')['error']['code'], 'FORBIDDEN')
        second = self.committed(self.star(False, revision))
        self.assertGreater(second['star_revision'], revision)
        self.assertEqual(self.stars()['items'], [])
        self.assertFalse(self.header('owner')['page']['starred'])

    def test_outline_paging_membership_and_undo_keep_original_star(self):
        old = self.committed(self.star())['star_revision']
        more = [self.make_page(f'Pier entry {i}') for i in range(6)]
        for page in more:
            self.committed(self.star(page=page))
        other = self.committed(self.command('wiki.create', {'name': 'Other records', 'purpose': 'keeps'},
                                            {'topic_id': 't1'}))['wiki_id']
        self.rejected(self.star(wiki=other), 'FORBIDDEN')
        result = self.store.view('owner', 'outline_star_pages', {'topic_ids': ['unknown', 't1']})
        missing, topic = result['items']
        self.assertEqual(set(missing), {'topic_id', 'error'})
        self.assertEqual(topic['wiki_page_stars'], self.stars(limit=5))
        self.assertIn('memory_stars', topic)
        self.assertIn('stars', topic)
        first = topic['wiki_page_stars']
        self.assertEqual([row['page_id'] for row in first['items']], list(reversed(more[1:])))
        remaining = self.stars(cursor=first['next_cursor'])['items']
        self.assertEqual([row['page_id'] for row in remaining], [more[0], self.page])
        self.assertEqual(remaining[1], dict(star=old, wiki_id=self.wiki, wiki_name='Field records',
                                           page_id=self.page, page_name='North pier', topic_id='t1'))

        erased = self.committed(self.command('knowledge.page_retire', target={'page_id': self.page}, op='delete-pier'))
        self.assertNotIn(self.page, [row['page_id'] for row in self.stars()['items']])
        self.rejected(self.star(False, old), 'FORBIDDEN')
        self.committed(self.command('knowledge.page_restore', target={'page_id': self.page, 'operation_id': 'delete-pier'},
                                    expected={'page_revision': erased['page_revision']}))
        self.assertEqual(self.stars()['items'][-1], remaining[1])
        version = self.store.view('owner', 'topic', {'topic_id': 't1'})['topic']['version']
        archived = self.committed(self.command('wiki.archive', target={'wiki_id': self.wiki},
                                               expected={'topic_revision': version}, op='archive-pier-wiki'))
        self.assertEqual(self.stars()['items'], [])
        self.committed(self.command('wiki.restore', target={'wiki_id': self.wiki, 'operation_id': 'archive-pier-wiki'},
                                    expected={'topic_revision': archived['topic_revision']}))
        self.assertEqual(self.stars()['items'][-1], remaining[1])

    def test_lost_membership_hides_previously_starred_page_and_change(self):
        scope = {'kind': 'actor', 'id': 'agent-b'}
        before = self.store.view('agent-b', 'changes', {'scope': scope})['checkpoint']
        self.committed(self.star(actor='agent-b'))
        self.participation('agent-b', True)
        workspace = {'workspace_id': 'w1'}
        version = self.store.view('owner', 'workspace', workspace)['workspace']['version']
        self.committed(self.command('workspace.member_set', {'actor_id': 'agent-b', 'present': False},
                                    target=workspace, expected={'workspace_revision': version}))
        self.assertEqual(self.stars('agent-b')['error']['code'], 'FORBIDDEN')
        row = self.store.view('agent-b', 'outline_star_pages', {'topic_ids': ['t1']})['items'][0]
        self.assertEqual(row['wiki_page_stars']['items'], [])
        self.assertIn('memory_stars', row)
        changes = self.store.view('agent-b', 'changes', {'scope': scope, 'cursor': before})['items']
        self.assertFalse(any(row['resource_kind'] == 'wiki_page_star' for row in changes), changes)

    def test_linked_page_loses_only_the_source_outcome(self):
        self.committed(self.command('workspace.create', {'id': 'w2', 'title': 'Origin', 'team': ['agent-b']}))
        self.sql("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES ('t2','w2','Origin','owner',1)")
        source = self.committed(self.command('knowledge.page_create', {'name': 'Linked shore', 'kind': 'Place'},
                                             {'topic_id': 't2'}))['page_id']
        self.sql('INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,2)', (self.wiki, source))
        scope = {'kind': 'actor', 'id': 'agent-b'}
        before = self.store.view('agent-b', 'changes', {'scope': scope})['checkpoint']
        star = self.committed(self.star(page=source, actor='agent-b'))
        window = {'scope': scope, 'cursor': before}
        visible = self.store.view('agent-b', 'changes', window)
        self.assertEqual([json.loads(row['resource_id']) for row in visible['items']
                          if row['resource_kind'] == 'wiki_page_star'], [[self.wiki, source]])
        self.assertEqual(self.stars('agent-b')['items'][0]['topic_id'], 't1')
        self.assertEqual(self.stars('agent-b')['items'][0]['page_id'], source)
        other = self.store.view('agent-b', 'wiki_page_stars', {'topic_id': 't2'})
        self.assertEqual(other['items'], [])
        workspace = {'workspace_id': 'w2'}
        version = self.store.view('owner', 'workspace', workspace)['workspace']['version']
        self.committed(self.command('workspace.member_set', {'actor_id': 'agent-b', 'present': False},
                                    target=workspace, expected={'workspace_revision': version}))
        self.assertEqual(self.stars('agent-b')['items'], [])
        self.rejected(self.star(False, star['star_revision'], page=source, actor='agent-b'), 'FORBIDDEN')
        hidden = self.store.view('agent-b', 'changes', window)
        self.assertFalse(any(row['resource_kind'] == 'wiki_page_star' for row in hidden['items']))
        self.assertGreaterEqual(hidden['checkpoint']['after_seq'], visible['checkpoint']['after_seq'])

    def test_schema_round_trip_and_refusal_after_an_act(self):
        from aim_next.wiki_page_stars import WIKI_PAGE_STAR_UP

        previous, current = next(step[:2] for step in STEPS if step[2] is WIKI_PAGE_STAR_UP)
        self.assertEqual(migrate(self.path, 'test-instance', self.binding, previous)['schema_version'], previous)
        self.assertEqual(self.sql("SELECT name FROM sqlite_master WHERE name LIKE 'wiki_page_star%'"), [])
        original_schema, original_rows = schema(self.path), everything(self.path)
        self.assertEqual(migrate(self.path, 'test-instance', self.binding, current)['schema_version'], current)
        self.assertEqual(self.sql('SELECT count(*) FROM wiki_page_star_acts'), [(0,)])
        migrate(self.path, 'test-instance', self.binding, previous)
        self.assertEqual(schema(self.path), original_schema)
        self.assertEqual(everything(self.path), original_rows)
        migrate(self.path, 'test-instance', self.binding)
        self.assertFalse(self.header('owner')['page']['starred'])
        revision = self.committed(self.star())['star_revision']
        self.committed(self.star(False, revision))
        with self.assertRaises(MigrationError) as guard:
            migrate(self.path, 'test-instance', self.binding, previous)
        self.assertEqual(guard.exception.code, 'RECORDS_WOULD_BE_LOST')
        self.assertEqual(self.sql('SELECT count(*) FROM wiki_page_star_acts'), [(2,)])
        self.assertEqual(self.sql('PRAGMA foreign_key_check'), [])

    def test_indexed_page_and_outline_work_is_fixed_at_100x_other_readers_stars(self):
        self.committed(self.star())
        requests = [(self.store._view_knowledge_page, {'wiki_id': self.wiki, 'page_id': self.page}),
                    (self.store._view_outline_star_pages, {'topic_ids': ['t1']})]

        def trace(db, view, arguments):
            sql, steps = [], []
            db.set_trace_callback(sql.append)
            db.set_progress_handler(lambda: steps.append(1) or 0, 1)
            try:
                answer = view(db, 'owner', arguments)
            finally:
                db.set_trace_callback(None)
                db.set_progress_handler(None, 0)
            # All executed statements are part of these reads, including access checks.
            plan = [plan_row[3] for statement in sql
                    for plan_row in db.execute('EXPLAIN QUERY PLAN ' + statement)]
            return answer, len(steps), plan

        with closing(_connect(self.path, write=True)[0]) as db:
            for view, args in requests:
                view(db, 'owner', args)
            before = [trace(db, view, args) for view, args in requests]
            db.execute('BEGIN')
            db.executemany('INSERT INTO wiki_page_star_acts(actor_id,topic_id,wiki_id,page_id,starred) '
                           "VALUES ('agent-b','t1',?,?,1)", [(self.wiki, self.page)] * 99)
            after = [trace(db, view, args) for view, args in requests]
        for baseline, grown in zip(before, after):
            self.assertEqual(baseline, grown)
            self.assertFalse(any(line.startswith('SCAN ') for line in grown[2]), grown[2])
        self.assertTrue(any('wiki_page_star_latest' in line for line in after[0][2]))
        self.assertTrue(any('wiki_page_star_topic' in line for line in after[1][2]))
