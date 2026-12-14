from __future__ import annotations

import json
import sqlite3
from unittest.mock import patch

from aim_next import store
from reader_fixture import ReaderCase


class WikiNotesSourcesCase(ReaderCase):
    def setUp(self):
        super().setUp()
        self.wiki = self.committed(self.command('wiki.create', {'name': 'Field Guide', 'purpose': 'keeps'},
                                                {'topic_id': 't1'}))['wiki_id']
        self.other_wiki = self.committed(self.command('wiki.create', {'name': 'Other Guide', 'purpose': 'keeps'},
                                                      {'topic_id': 't1'}))['wiki_id']
        self.page, self.note = self.make_note('Field log', 'Introduction.\nObserve the heron.')
        self.other_page, self.other_note = self.make_note('Bird index', 'A different notebook.')
        self.include(self.wiki, self.page, 0)
        self.include(self.wiki, self.other_page, 1)
        self.include(self.other_wiki, self.other_page, 0)

    def make_note(self, name, body):
        page = self.committed(self.command('knowledge.page_create', {'name': name, 'kind': 'Place'},
                                            {'topic_id': 't1'}))['page_id']
        note = self.committed(self.command('knowledge.page_notes_open', target={'page_id': page}))['item_id']
        self.committed(self.memory(note, body=body, revision=1, actor='owner'))
        return page, note

    def include(self, wiki, page, position):
        self.sql('INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,?)', (wiki, page, position))

    def propose(self, subject, *, note=None, revision=2, start=2, end=2, task=False, wiki=None):
        args = dict(subject=subject, words='Recorded observation', why='From the field notes',
                    source=dict(kind='page', ref=note or self.note, revision=revision, line_start=start, line_end=end),
                    placement=dict(page_id=self.other_page, field='Observation', section='About'))
        if task:
            args['task'] = {'owner_id': 'agent-a', 'date_ms': 1234}
        return self.command('knowledge.propose', args, {'wiki_id': wiki or self.wiki, 'topic_id': 't1'},
                            actor='agent-a')

    def offer(self, subject, **args):
        return self.committed(self.propose(subject, **args))['fact_id']

    def queue(self, actor='owner', wiki=None, **args):
        return self.store.view(actor, 'knowledge_proposed', {
            'wiki_id': wiki or self.wiki, 'notes_page_id': self.page, **args,
        })

    @staticmethod
    def rows(answer):
        return [row for group in answer['groups'] for row in group['facts']]

    def marks(self, actor='owner', **args):
        return self.store.view(actor, 'knowledge_page_note_facts', {'page_id': self.page, **args})

    def record(self, ids, op='record-notes'):
        return self.committed(self.command('knowledge.record_proposed', {
            'facts': [{'fact_id': fact_id, 'fact_revision': 1} for fact_id in ids],
        }, {'wiki_id': self.wiki}, op=op))

    def test_note_and_wiki_restrict_mixed_counts_before_filter_and_paging(self):
        fact = self.offer('A fact')
        task = self.offer('A task', task=True)
        self.offer('Another Notebook', note=self.other_note, start=1, end=1)
        self.offer('Another Wiki', wiki=self.other_wiki)
        for filter_args, expected in (({}, {fact, task}), ({'task': False}, {fact}), ({'task': True}, {task})):
            with self.subTest(filter=filter_args):
                first = self.queue(limit=1, **filter_args)
                self.assertEqual((first['count'], first['task_count']), (2, 1))
                self.assertEqual(first['notes_page_id'], self.page)
                rows = self.rows(first)
                if first['next_cursor'] is not None:
                    later = self.queue(limit=1, cursor=first['next_cursor'], **filter_args)
                    self.assertEqual((later['count'], later['task_count']), (2, 1))
                    self.assertIsNone(later['next_cursor'])
                    rows += self.rows(later)
                self.assertEqual({row['fact_id'] for row in rows}, expected)
                self.assertEqual(len(rows), len(expected))
                self.assertEqual({row['page_id'] for row in rows}, {self.other_page})
        only_task, = self.rows(self.queue(task=True))
        self.assertEqual(only_task['task'], {'owner_id': 'agent-a', 'date_ms': 1234})
        self.assertEqual(only_task['source']['ref'], self.note)
        self.assertEqual(self.marks()['items'], [])

        self.record([fact, task])
        first = self.marks(limit=1)
        second = self.marks(limit=1, cursor=first['next_cursor'])
        self.assertIsNone(second['next_cursor'])
        sourced = self.marks(include_source=True)['items']
        self.assertEqual({row['fact_id'] for row in sourced}, {fact, task})
        for row in sourced:
            self.assertEqual(row['source'], {
                'kind': 'page', 'ref': self.note, 'revision': 2, 'line_start': 2, 'line_end': 2,
                'now': {'revision': 2, 'line_start': 2},
            })
        self.assertEqual([row['fact_id'] for row in first['items'] + second['items']], sorted([fact, task]))
        self.assertEqual((self.queue()['count'], self.queue()['task_count']), (0, 0))
        self.committed(self.command('knowledge.record_undo', {},
                                    {'wiki_id': self.wiki, 'operation_id': 'record-notes'}))
        self.assertEqual(self.marks()['items'], [])
        self.assertEqual((self.queue()['count'], self.queue()['task_count']), (2, 1))

    def test_notes_scope_can_include_proposal_labels_without_widening_the_read(self):
        chosen = self.offer('Heron')
        self.offer('A task', task=True)
        self.offer('Another Notebook', note=self.other_note, start=1, end=1)
        self.committed(self.memory(self.note, body='Introduction.\nObserve the heron.',
                                   revision=2, actor='owner', title='Current field log'))

        unlabelled = self.queue(task=False)
        self.assertNotIn('notebook', unlabelled['groups'][0])
        self.assertNotIn('page_title', self.rows(unlabelled)[0])

        labelled = self.queue(task=False, include_labels=True)
        group, = labelled['groups']
        item, = group['facts']
        self.assertEqual((labelled['count'], labelled['task_count']), (2, 1))
        self.assertEqual(labelled['notes_page_id'], self.page)
        self.assertEqual(group['notebook'], {'ref': self.note, 'revision': 2, 'title': 'Notebook'})
        self.assertEqual((item['fact_id'], item['page_title'], item['excerpt']),
                         (chosen, 'Bird index', 'Observe the heron.'))
        self.assertEqual((item['source']['ref'], item['source']['revision']), (self.note, 2))

    def test_source_preview_tracks_exact_lines_and_full_passage_content(self):
        first = self.offer('Heron')
        long_passage = '🌿' * 1024 + ' other words.'
        self.committed(self.memory(self.note, body='Observe the heron.\r\n' + long_passage + '\r\nLast line.',
                                   revision=2, actor='owner'))
        second = self.offer('Long source', revision=3)
        third = self.offer('Multi-line source', revision=3, start=2, end=3)
        rows = {row['fact_id']: row for row in self.rows(self.queue())}
        self.assertEqual(rows[first]['excerpt'], 'Observe the heron.')
        self.assertEqual(rows[first]['source']['revision'], 2)
        self.assertFalse(rows[first]['earlier'])
        self.assertEqual(rows[second]['excerpt'], '🌿' * 1024)
        self.assertFalse(rows[second]['earlier'])
        self.assertFalse(rows[third]['earlier'])
        self.committed(self.memory(self.note, body='Observe the heron.\r\n' + '🌿' * 1024 + ' changed.',
                                   revision=3, actor='owner'))
        self.record([second, third])
        marks = {row['fact_id']: row for row in self.marks()['items']}
        self.assertEqual(marks[second], {'fact_id': second, 'subject': 'Long source', 'excerpt': '🌿' * 1024,
                                         'earlier': True})
        self.assertTrue(marks[third]['earlier'])
        self.committed(self.memory(self.note, body='The text was removed.', revision=4, actor='owner'))
        row, = self.rows(self.queue())
        self.assertEqual(row['excerpt'], 'Observe the heron.')
        self.assertTrue(row['earlier'])
        self.assertEqual(row['source']['revision'], 2)

    def test_source_follows_its_line_through_edits_but_never_guesses_between_copies(self):
        lamp = 'The lantern is amber.'
        saved = ['North pier', lamp, 'South pier', lamp, 'End.']
        self.committed(self.memory(self.note, body='\n'.join(saved), revision=2, actor='owner'))
        fact = self.offer('Lantern', revision=3, start=4, end=4)
        unique = self.offer('End', revision=3, start=5, end=5)
        green = 'The lantern is green.'
        for revision, (body, expected, end) in enumerate([
            (saved + ['More.'], 4, 5),
            (saved[:4] + ['Edited ending.'], 4, None),
            (['New first line.', ''] + saved, None, None),
            (['North pier', green] + saved[2:], None, None),
            (saved[:3] + [green, 'End.'], None, None),
            (['North pier', lamp, 'More.', 'End.', 'South pier'], None, None),
            (['Introduction.', lamp, 'South pier, moved', lamp, 'End.', 'More.'], None, None),
        ], 3):
            with self.subTest(body=body):
                self.committed(self.memory(self.note, body='\n'.join(body), revision=revision, actor='owner'))
                rows = {row['fact_id']: row['source'] for row in self.rows(self.queue())}
                self.assertEqual((rows[fact]['revision'], rows[fact]['line_start']), (3, 4))
                self.assertEqual(rows[fact]['now'],
                                 expected and {'revision': revision + 1, 'line_start': expected})
                self.assertEqual(rows[unique]['now'], end and {'revision': revision + 1, 'line_start': end})

    def test_deleting_an_adjacent_copy_leaves_both_source_lines_ambiguous(self):
        self.committed(self.memory(self.note, body='Start\nAmber\nAmber\nEnd', revision=2, actor='owner'))
        first = self.offer('First amber', revision=3, start=2, end=2)
        second = self.offer('Second amber', revision=3, start=3, end=3)
        self.committed(self.memory(self.note, body='Start\nAmber\nEnd', revision=3, actor='owner'))
        rows = {row['fact_id']: row['source'] for row in self.rows(self.queue())}
        self.assertIsNone(rows[first]['now'])
        self.assertIsNone(rows[second]['now'])

    def test_appending_a_copy_preserves_only_citations_in_the_unchanged_start(self):
        lamp, green = 'The lantern is amber.', 'The lantern is green.'
        cases = [
            (['North', lamp, 'South', lamp], ['North', lamp, 'South', lamp, 'West', lamp], 4, True),
            (['North', lamp, 'South', lamp], ['North', lamp], 4, False),
            (['South', lamp], ['South', green, 'North', lamp], 2, False),
            (['North', lamp, 'South', lamp], ['North', lamp, 'South', green, 'West', lamp], 4, False),
            (['South', 'Status', lamp], ['South', 'Status', green, '', 'North', 'Status', lamp], 3, False),
            (['South', 'Status', lamp, 'End'],
             ['South', 'Status', green, 'End', 'North', 'Status', lamp, 'End'], 3, False),
        ]
        for case, (saved, edited, line, kept) in enumerate(cases):
            with self.subTest(edited=edited):
                revision = 2 + case * 2
                self.committed(self.memory(self.note, body='\n'.join(saved), revision=revision, actor='owner'))
                offered = self.offer(f'Offer {case}', revision=revision + 1, start=line, end=line)
                recorded = self.offer(f'Record {case}', revision=revision + 1, start=line, end=line)
                self.record([recorded], op=f'record-copied-note-{case}')
                self.committed(self.memory(self.note, body='\n'.join(edited), revision=revision + 1, actor='owner'))
                queues = {row['fact_id']: row['source'] for row in self.rows(self.queue())}
                facts = {row['fact_id']: row['source'] for row in self.marks(include_source=True)['items']}
                for citation in (queues[offered], facts[recorded]):
                    self.assertEqual((citation['revision'], citation['line_start']), (revision + 1, line))
                    self.assertEqual(citation['now'], {'revision': revision + 2, 'line_start': line} if kept else None)

    def test_notes_inputs_and_access_fail_closed(self):
        self.participation('other-reader', True)
        for reader in ['outsider', 'other-reader']:
            self.rejected(self.queue(reader), 'FORBIDDEN')
            self.rejected(self.marks(reader), 'FORBIDDEN')
        self.rejected(self.queue(wiki=self.other_wiki), 'FORBIDDEN')
        self.rejected(self.queue(notes_page_id=self.note), 'FORBIDDEN')
        self.rejected(self.queue(dossier_id=self.opening['id']), 'INVALID_ARGUMENT')
        self.rejected(self.queue(table={'page_id': self.page}), 'INVALID_ARGUMENT')
        self.rejected(self.queue(task=1), 'INVALID_ARGUMENT')
        self.rejected(self.store.view('owner', 'knowledge_proposed', {'wiki_id': self.wiki, 'task': False}),
                      'INVALID_ARGUMENT')
        self.rejected(self.marks(cursor=['wrong shape']), 'INVALID_ARGUMENT')
        unopened = self.committed(self.command('knowledge.page_create', {'name': 'Empty', 'kind': 'Place'},
                                                {'topic_id': 't1'}))['page_id']
        self.include(self.wiki, unopened, 2)
        empty = self.queue(notes_page_id=unopened, include_named_pages=False)
        self.assertEqual((empty['count'], empty['task_count'], empty['groups'], empty['has_named_pages']),
                         (0, 0, [], False))
        self.assertEqual(self.marks(page_id=unopened)['items'], [])

    def test_current_draft_hides_rows_from_agents_and_never_projects_saved_draft_text(self):
        published = self.offer('Published passage')
        carried = self.offer('Recorded passage')
        self.record([carried])
        private = 'This is temporary draft text.'
        self.committed(self.memory(self.note, body=private, revision=2, actor='owner', draft=True))
        self.assertEqual((self.queue('agent-a')['count'], self.queue('agent-a')['groups']), (0, []))
        self.assertEqual(self.marks('agent-a')['items'], [])
        self.assertNotIn(private, json.dumps([self.queue(), self.marks()]))
        self.committed(self.memory(self.note, body='Public again.', revision=3, actor='owner', draft=False))
        self.rejected(self.propose('A prior draft', revision=3, start=1, end=1), 'FORBIDDEN')
        # A stored anchor pointing to an old private revision cannot surface its text.
        self.sql('UPDATE knowledge_sources SET revision=3,line_start=1,line_end=1 WHERE fact_id IN (?,?)',
                 (published, carried))
        row, = self.rows(self.queue('agent-a'))
        self.assertIsNone(row['source'])
        self.assertEqual(self.marks('agent-a')['items'][0]['excerpt'], '')
        self.assertNotIn(private, json.dumps([self.queue('agent-a'), self.marks('agent-a')]))

    def test_set_aside_search_keeps_note_scope(self):
        selected = self.offer('Heron in the reeds')
        excluded = self.offer('Heron on the hill', note=self.other_note, start=1, end=1)
        for fact_id in [selected, excluded]:
            self.committed(self.command('knowledge.dismiss_proposed', {'reason': 'Later'},
                                        {'wiki_id': self.wiki, 'fact_id': fact_id}, {'fact_revision': 1}))
        answer = self.queue(set_aside=True, query='heron')
        self.assertEqual((answer['count'], answer['task_count']), (1, 0))
        self.assertEqual([row['fact_id'] for row in self.rows(answer)], [selected])

    def test_reads_each_revision_once_and_start_from_the_notebook_index(self):
        propose_ids = [self.offer('Proposal %d' % number) for number in range(4)]
        recorded = [self.offer('Recorded %d' % number) for number in range(3)]
        self.record(recorded)
        self.committed(self.memory(self.note, body='Later.\nObserve the heron.', revision=2, actor='owner'))
        connect = store._connect
        statements = []

        def trace(*args, **kwargs):
            db, runtime = connect(*args, **kwargs)
            db.set_trace_callback(statements.append)
            return db, runtime

        for view, expected, queries in ((self.queue, propose_ids, 2), (self.marks, recorded, 1)):
            with self.subTest(view=view.__name__), patch.object(store, '_connect', side_effect=trace):
                statements.clear()
                answer = view()
                rows = answer['items'] if 'items' in answer else self.rows(answer)
                self.assertEqual({row['fact_id'] for row in rows}, set(expected))
                revision_reads = [s for s in statements if s.startswith('SELECT body FROM memory_revisions')]
                self.assertEqual(len(revision_reads), 1)
                seek_reads = [s for s in statements if 'INDEXED BY knowledge_source_ref' in s]
                self.assertEqual(len(seek_reads), queries)
                for sql in seek_reads:
                    plan = self.sql('EXPLAIN QUERY PLAN ' + sql)
                    self.assertRegex(str(plan), r'SEARCH note USING (?:COVERING )?INDEX knowledge_source_ref \(kind=\? AND ref=\?')
