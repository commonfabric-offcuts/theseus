from __future__ import annotations

import sqlite3
from unittest.mock import patch

from aim_next.contract import LIMITS
from aim_next.store import _connect
from aim_next.wiki_frame import DISPUTED_SECTIONS, MEMBERSHIP, PROPOSED, SECTIONS
from reader_fixture import ReaderCase


class WikiPageFrameCase(ReaderCase):
    def make_page(self, topic, name):
        return self.committed(self.command('knowledge.page_create', {'name': name, 'kind': 'Place'},
                                           {'topic_id': topic}))['page_id']

    def make_wiki(self, name, topic='t1'):
        return self.committed(self.command('wiki.create', {'name': name, 'purpose': 'learns'},
                                           {'topic_id': topic}))['wiki_id']

    def put_pages(self, wiki, pages):
        with sqlite3.connect(self.path) as db:
            db.executemany('INSERT INTO knowledge_wiki_pages (wiki_id,page_id,position) VALUES (?,?,?)',
                           [(wiki, page, position) for position, page in enumerate(pages)])

    def add_fact(self, topic, page, section, created):
        fact = self.committed(self.command('knowledge.add', {'subject': section, 'words': section, 'sources': []},
                                           {'topic_id': topic}))
        self.place_fact(fact['fact_id'], fact['fact_revision'], page, section, created)
        return fact['fact_id']

    def place_fact(self, fact, revision, page, section, at):
        with patch('aim_next.knowledge_pages._now_ms', return_value=at):
            return self.committed(self.command('knowledge.place', {
                'page_id': page, 'field': section, 'section': section,
            }, {'fact_id': fact}, {'fact_revision': revision}))

    def test_first_project_sections_return_current_status_and_its_fact(self):
        wiki = self.make_wiki('Harbor Field Guide')
        project = self.committed(self.command('knowledge.page_create', {'name': 'Restore the pier', 'kind': 'Project'},
                                             {'topic_id': 't1'}))['page_id']
        place = self.make_page('t1', 'West Pier')
        self.put_pages(wiki, [project, place])

        def record_status(page, text, made_at):
            with patch('aim_next.knowledge._now_ms', return_value=made_at):
                fact = self.committed(self.command('knowledge.add', {'subject': 'Status', 'words': text, 'sources': []},
                                                   {'topic_id': 't1'}))
            self.committed(self.command('knowledge.place', {'page_id': page, 'field': 'Status', 'section': 'Milestones'},
                                        {'fact_id': fact['fact_id']}, {'fact_revision': fact['fact_revision']}))
            return fact['fact_id']

        self.add_fact('t1', project, 'About', 1)
        record_status(project, 'Planning', 100)
        current = record_status(project, 'In progress · about 60% done', 200)
        record_status(place, 'Open · 20% resurfaced', 300)
        read = self.store.view
        args = {'wiki_id': wiki, 'page_id': project, 'limit': 1}
        first = read('agent-a', 'knowledge_wiki_sections', args)
        self.assertEqual(first['project_status'], {'fact_id': current, 'words': 'In progress · about 60% done'})
        second = read('agent-a', 'knowledge_wiki_sections', dict(args, cursor=first['next_cursor']))
        self.assertNotIn('project_status', second)
        self.assertNotIn('project_status', read('agent-a', 'knowledge_wiki_sections', dict(args, page_id=place)))
        self.rejected(read('outsider', 'knowledge_wiki_sections', args), 'FORBIDDEN')

    def test_contents_checks_each_origin_and_keeps_counts_and_page_limits(self):
        wiki = self.make_wiki('Harbor Field Guide')
        second = self.make_wiki('Tide tables')
        self.committed(self.command('workspace.create', {'id': 'w2', 'title': 'Origin', 'team': ['agent-a']}))
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES ('t2','w2','River','owner',1)")
        first = self.make_page('t1', 'Harbor')
        shared = self.make_page('t2', 'River delta')
        retired = self.make_page('t1', 'Old dock')
        elsewhere = self.make_page('t1', 'West Pier')
        proposal = self.add_fact('t1', first, 'About', 2)
        unplaced = self.committed(self.command('knowledge.add', {'subject': 'Tide', 'words': 'Low tide', 'sources': []},
                                               {'topic_id': 't1'}))['fact_id']
        with sqlite3.connect(self.path) as db:
            db.executemany("UPDATE knowledge_facts SET state='proposed' WHERE id=?", [(proposal,), (unplaced,)])
            db.executemany("INSERT INTO knowledge_links VALUES (?,'proposed_for','wiki',?)",
                           [(proposal, wiki), (unplaced, wiki)])
            db.execute("UPDATE knowledge_pages SET state='retired' WHERE id=?", (retired,))
        self.put_pages(wiki, [first, shared, retired])
        self.put_pages(second, [first])
        view = self.store.view
        homes = view('agent-a', 'knowledge_wikis', {'topic_id': 't1', 'limit': 1})
        other = view('agent-a', 'knowledge_wikis', {'topic_id': 't1', 'cursor': homes['next_cursor']})
        self.assertEqual({row['id'] for row in homes['items'] + other['items']}, {wiki, second})
        self.assertEqual({row['purpose'] for row in homes['items'] + other['items']}, {'learns'})
        self.rejected(view('outsider', 'knowledge_wikis', {'topic_id': 't1'}), 'FORBIDDEN')
        self.rejected(view('outsider', 'knowledge_wiki_contents', {'wiki_id': wiki}), 'FORBIDDEN')

        reads = []
        def trace(*args, **kwargs):
            db, runtime = _connect(*args, **kwargs)
            db.set_trace_callback(reads.append)
            return db, runtime
        args = {'wiki_id': wiki, 'limit': 1}
        with patch('aim_next.store._connect', side_effect=trace):
            result = view('agent-a', 'knowledge_wiki_contents', args)
        self.assertEqual((result['page_count'], result['proposed_count']), (2, 2))
        self.assertEqual(view('agent-a', 'knowledge_wiki_contents', {'wiki_id': second})['proposed_count'], 0)
        self.assertEqual([item['id'] for item in result['items']], [first])
        next_page = view('agent-a', 'knowledge_wiki_contents', dict(args, cursor=result['next_cursor']))
        self.assertEqual([item['id'] for item in next_page['items']], [shared])
        self.assertIsNone(next_page['next_cursor'])
        self.assertEqual(sum('FROM knowledge_wiki_pages c' in sql for sql in reads), 2)
        self.assertFalse(any('FROM knowledge_pages WHERE id=' in sql for sql in reads))
        self.assertEqual(view('agent-a', 'knowledge_wiki_sections', dict(args, page_id=shared))['page']['topic_title'],
                         'River')
        self.rejected(view('agent-a', 'knowledge_page', {'wiki_id': wiki, 'page_id': elsewhere}), 'FORBIDDEN')

        with sqlite3.connect(self.path) as db:
            db.execute("DELETE FROM workspace_members WHERE workspace_id='w2' AND actor_id='agent-a'")
        revoked = view('agent-a', 'knowledge_wiki_contents', args)
        self.assertEqual((revoked['page_count'], revoked['proposed_count']), (1, 2))
        self.assertEqual([item['id'] for item in revoked['items']], [first])
        for name in ('knowledge_wiki_sections', 'knowledge_page'):
            self.rejected(view('agent-a', name, dict(args, page_id=shared)), 'FORBIDDEN')

    def test_name_destination_stays_in_the_readable_source_pages_outcome(self):
        wiki = self.make_wiki('Harbor records')
        self.committed(self.command('workspace.create', {'id': 'w2', 'title': 'River', 'team': ['agent-a']}))
        self.sql("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES ('t2','w2','River','owner',1)")
        river = self.make_wiki('River records', 't2')
        source = self.make_page('t2', 'River delta')
        link = self.make_page('t2', 'Poplar Bend')
        same_name = self.make_page('t1', 'Poplar Bend')
        self.put_pages(wiki, [source, same_name])
        self.put_pages(river, [source, link])

        args = {'wiki_id': wiki, 'from_page_id': source, 'page_id': link}
        view = self.store.view
        self.assertEqual(view('agent-a', 'knowledge_page_destination', args)['page'],
                         {'id': link, 'wiki_id': river, 'notes_page_id': None})
        self.rejected(view('agent-a', 'knowledge_page_destination', dict(args, page_id=same_name)), 'FORBIDDEN')
        self.put_pages(wiki, [link])
        self.assertEqual(view('agent-a', 'knowledge_page_destination', args)['page']['wiki_id'], wiki)
        self.sql("DELETE FROM workspace_members WHERE workspace_id='w2' AND actor_id='agent-a'")
        self.rejected(view('agent-a', 'knowledge_page_destination', args), 'FORBIDDEN')

    def test_wiki_page_and_pinned_reads_return_the_saved_unchecked_note(self):
        wiki = self.make_wiki('Harbor records')
        page = self.make_page('t1', 'Harbor')
        self.put_pages(wiki, [page])
        fact = self.committed(self.command('knowledge.add', {
            'subject': 'Service life', 'words': 'The deck will last about ten more years.',
            'unchecked': 'Estimate, not checked', 'sources': [],
        }, {'topic_id': 't1'}))
        placed = self.place_fact(fact['fact_id'], fact['fact_revision'], page, 'About', 10)
        view = self.store.view
        args = {'page_id': page, 'section': 'About'}
        self.assertNotIn('unchecked', view('agent-a', 'knowledge_page', args)['items'][0])
        self.assertEqual(view('agent-a', 'knowledge_page', dict(args, wiki_id=wiki))['items'][0]['unchecked'],
                         'Estimate, not checked')
        self.committed(self.command('knowledge.pin', {'pinned': True}, {'fact_id': fact['fact_id']},
                                    {'fact_revision': placed['fact_revision']}))
        self.assertEqual(view('agent-a', 'knowledge_page', dict(args, pinned=True))['items'][0]['unchecked'],
                         'Estimate, not checked')

    def test_batch_discussion_counts_match_visible_joined_threads_and_resolve_location(self):
        wiki = self.make_wiki('Harbor Field Guide')
        page = self.make_page('t1', 'Harbor')
        self.put_pages(wiki, [page])
        discussed = self.add_fact('t1', page, 'Health', 2)
        quiet = self.add_fact('t1', page, 'Health', 3)
        subject = {'kind': 'fact', 'ref': discussed}

        def post(body, **args):
            return self.committed(self.command('message.post', {
                'body': body, 'subjects': [subject], **args,
            }, {'topic_id': 't1'}))['message_id']

        root = post('Opening a discussion')
        post('A reply in the discussion', reply_to=root)
        joined = post('Another thread')
        post('Private discussion', addressees=['agent-b'], whisper=True)
        self.committed(self.command('stack.join', {'into': root}, {'message_id': joined}, {'join_revision': 0}))
        view = self.store.view
        args = {'wiki_id': wiki, 'page_id': page, 'section': 'Health', 'discussions': True}
        statements = []

        def trace(*connection_args, **kwargs):
            conn, runtime = _connect(*connection_args, **kwargs)
            conn.set_trace_callback(statements.append)
            return conn, runtime

        with patch('aim_next.store._connect', side_effect=trace):
            answer = view('agent-a', 'knowledge_page', args)
        self.assertNotIn('error', answer, answer)
        self.assertEqual({row['fact_id']: row['thread_count'] for row in answer['items']}, {discussed: 1, quiet: 0})
        for fact, count in ((discussed, 1), (quiet, 0)):
            thread = view('agent-a', 'knowledge_subject_messages', {'topic_id': 't1', 'kind': 'fact', 'ref': fact})
            self.assertEqual(thread['thread_count'], count)
        counted = [sql for sql in statements if 'ancestors(ref,id,parent) AS (' in sql]
        self.assertEqual(len(counted), 1)
        db, _ = _connect(self.path)
        try:
            plan = [row[3] for row in db.execute('EXPLAIN QUERY PLAN ' + counted[0])]
            self.assertTrue(any('SEARCH s USING COVERING INDEX message_data_subject_ref' in step for step in plan), plan)
        finally:
            db.close()
        direct = view('agent-a', 'knowledge_page', dict(args, fact_id=discussed))
        self.assertEqual([row['fact_id'] for row in direct['items']], [discussed])
        destination = view('agent-a', 'knowledge_subject_destination', {'topic_id': 't1', **subject})['destination']
        self.assertEqual((destination['wiki']['id'], destination['page_id'], destination['section']), (wiki, page, 'Health'))

    def test_page_discussion_counts_are_bounded_and_scoped_to_current_placements(self):
        wiki = self.make_wiki('Harbor Field Guide')
        page = self.make_page('t1', 'Harbor')
        another = self.make_page('t1', 'West Pier')
        self.put_pages(wiki, [page])
        discussed = self.add_fact('t1', page, 'Health', 2)
        quiet = self.add_fact('t1', page, 'About', 3)
        retired = self.add_fact('t1', page, 'About', 4)
        elsewhere = self.add_fact('t1', another, 'About', 5)
        self.committed(self.command('knowledge.retire', target={'fact_id': retired}, expected={'fact_revision': 2}))
        self.committed(self.command('message.post', {
            'body': 'Opening a discussion', 'subjects': [{'kind': 'fact', 'ref': discussed}],
        }, {'topic_id': 't1'}))
        refs = [quiet, discussed, retired, elsewhere, 'missing', discussed]
        args = {'wiki_id': wiki, 'page_id': page, 'refs': refs}
        view = self.store.view
        answer = view('agent-a', 'knowledge_page_discussion_counts', args)
        self.assertEqual(answer['page_id'], page)
        self.assertEqual(answer['counts'], {discussed: 1, quiet: 0})
        self.rejected(view('agent-a', 'knowledge_page_discussion_counts', dict(args, refs=refs * 10)),
                      'INVALID_ARGUMENT')
        self.rejected(view('agent-a', 'knowledge_page_discussion_counts', dict(args, page_id=another)),
                      'FORBIDDEN')

    def test_fact_discussion_follows_dossier_moves_with_paged_messages_and_counts(self):
        wiki = self.make_wiki('Harbor Field Guide')
        page = self.make_page('t1', 'Harbor')
        self.put_pages(wiki, [page])
        fact = self.add_fact('t1', page, 'About', 2)
        subject = {'topic_id': 't1', 'kind': 'fact', 'ref': fact}
        args = {'wiki_id': wiki, 'page_id': page}
        view = self.store.view
        root = self.committed(self.command('message.post', {
            'body': 'Opening a discussion', 'subjects': [{'kind': 'fact', 'ref': fact}],
        }, {'topic_id': 't1'}))['message_id']
        reply = self.committed(self.command('message.post', {
            'body': 'First reply', 'reply_to': root,
        }, {'topic_id': 't1'}))['message_id']
        self.committed(self.command('opening.save', {
            'workspace_id': 'w1', 'topic_id': 'elsewhere', 'title': 'New discussion topic',
            'body': '', 'participants': [], 'attachments': [],
        }, {'opening_id': 'elsewhere-opening'}, {'opening_revision': 0}))
        self.committed(self.command('opening.publish', {}, {'opening_id': 'elsewhere-opening'},
                                    {'opening_revision': 1}))

        def counts():
            return (
                view('agent-a', 'knowledge_subject_messages', subject)['thread_count'],
                view('agent-a', 'knowledge_page', dict(args, discussions=True))['items'][0]['thread_count'],
                view('agent-a', 'knowledge_page_discussion_counts', dict(args, refs=[fact]))['counts'][fact],
            )

        self.assertEqual(counts(), (1, 1, 1))
        self.committed(self.command('stack.move', {'topic_id': 'elsewhere'}, {'message_id': root},
                                    {'source_topic_id': 't1', 'move_revision': 0}))
        self.assertEqual(counts(), (1, 1, 1))
        later = self.committed(self.command('message.post', {
            'body': 'Reply after the move', 'reply_to': reply,
        }, {'topic_id': 'elsewhere'}))['message_id']
        first = view('agent-a', 'knowledge_subject_messages', dict(subject, limit=1))
        rest = view('agent-a', 'knowledge_subject_messages', dict(subject, cursor=first['next_cursor']))
        self.assertEqual([(item['message_id'], item['topic_id']) for item in first['items'] + rest['items']],
                         [(mid, 'elsewhere') for mid in (later, reply, root)])

        self.participation('other-reader', True)
        self.rejected(view('other-reader', 'topic_messages', {'topic_id': 'elsewhere', 'message_ids': [root]}),
                      'FORBIDDEN')
        self.rejected(view('other-reader', 'knowledge_subject_messages', subject), 'FORBIDDEN')
        self.rejected(view('other-reader', 'knowledge_page_discussion_counts', dict(args, refs=[fact])), 'FORBIDDEN')

        self.participation('other-reader', False)
        self.committed(self.command('stack.move', {'topic_id': 't1'}, {'message_id': root},
                                    {'source_topic_id': 'elsewhere', 'move_revision': 1}))
        self.assertEqual(counts(), (1, 1, 1))
        rows = view('agent-a', 'knowledge_subject_messages', subject)['items']
        self.assertEqual([(item['message_id'], item['topic_id']) for item in rows],
                         [(mid, 't1') for mid in (later, reply, root)])

    def test_disputed_fact_discussion_refresh_and_feed_destination(self):
        wiki = self.make_wiki('Harbor Field Guide')
        page = self.make_page('t1', 'Harbor')
        self.put_pages(wiki, [page])
        fact = self.add_fact('t1', page, 'About', 2)
        self.committed(self.command('knowledge.mark_wrong', target={'fact_id': fact}, expected={'fact_revision': 2}))
        view = self.store.view
        args = {'wiki_id': wiki, 'page_id': page}
        counts = dict(args, refs=[fact])
        self.assertEqual(view('agent-a', 'knowledge_page_discussion_counts', counts)['counts'], {})
        self.committed(self.command('message.post', {
            'body': 'Checking the disputed record', 'subjects': [{'kind': 'fact', 'ref': fact}],
        }, {'topic_id': 't1'}))
        page_read = view('agent-a', 'knowledge_page', dict(args, disputed=True, discussions=True))
        self.assertEqual({item['fact_id']: item['thread_count'] for item in page_read['items']}, {fact: 1})
        refresh = view('agent-a', 'knowledge_page_discussion_counts', dict(counts, disputed=True))
        self.assertEqual(refresh.get('counts'), {fact: 1}, refresh)
        destination = view('agent-a', 'knowledge_subject_destination', {
            'topic_id': 't1', 'kind': 'fact', 'ref': fact,
        })['destination']
        self.assertEqual((destination['page_id'], destination['fact_id']), (page, fact))

    def test_sections_page_in_first_use_order_and_filter_current_facts(self):
        wiki = self.make_wiki('Harbor Field Guide')
        page = self.make_page('t1', 'Harbor')
        self.put_pages(wiki, [page])
        health = self.add_fact('t1', page, 'Health', 2)
        about = self.add_fact('t1', page, 'About', 3)
        newer_health = self.add_fact('t1', page, 'Health', 4)
        notes = self.add_fact('t1', page, 'Notes', 1)
        with sqlite3.connect(self.path) as db:
            db.executemany('UPDATE knowledge_facts SET created_ms=? WHERE id=?',
                           [(10, newer_health), (11, notes), (12, about), (13, health)])
        view = self.store.view
        args = {'wiki_id': wiki, 'page_id': page}
        first = view('agent-a', 'knowledge_wiki_sections', dict(args, limit=2))
        self.assertEqual([section['name'] for section in first['items']], ['Notes', 'Health'])
        next_page = view('agent-a', 'knowledge_wiki_sections', dict(args, limit=2, cursor=first['next_cursor']))
        self.assertEqual([section['name'] for section in next_page['items']], ['About'])
        for section, ids in [('Health', [health, newer_health]), ('About', [about]), ('Notes', [notes]), ('Unknown', [])]:
            result = view('agent-a', 'knowledge_page', dict(args, section=section))
            self.assertEqual([fact['fact_id'] for fact in result['items']], ids)
        self.assertEqual(len(view('agent-a', 'knowledge_page', {'page_id': page})['items']), 4)
        self.committed(self.command('knowledge.retire', target={'fact_id': health}, expected={'fact_revision': 2}))
        after = view('agent-a', 'knowledge_wiki_sections', args)
        self.assertEqual([section['name'] for section in after['items']], ['Notes', 'Health', 'About'])
        self.assertEqual([fact['fact_id'] for fact in view('agent-a', 'knowledge_page', dict(args, section='Health'))['items']],
                         [newer_health])

        self.committed(self.command('knowledge.mark_wrong', target={'fact_id': about}, expected={'fact_revision': 2}))
        default = view('agent-a', 'knowledge_wiki_sections', args)
        self.assertEqual([section['name'] for section in default['items']], ['Notes', 'Health'])
        opted_in = view('agent-a', 'knowledge_wiki_sections', dict(args, disputed=True, limit=2))
        continuation = view('agent-a', 'knowledge_wiki_sections',
                            dict(args, disputed=True, cursor=opted_in['next_cursor']))
        self.assertEqual([section['name'] for section in opted_in['items'] + continuation['items']],
                         ['Notes', 'Health', 'About'])
        facts = view('agent-a', 'knowledge_page', dict(args, section='About', disputed=True))['items']
        self.assertEqual([(fact['fact_id'], fact['validation_status']) for fact in facts], [(about, 'disputed')])
        self.rejected(view('agent-a', 'knowledge_wiki_sections', dict(args, disputed=1)), 'INVALID_ARGUMENT')

    def test_research_overview_pages_sections_and_reports_notes_without_opening_them(self):
        wiki = self.make_wiki('Harbor research')
        wiki_args = {'wiki_id': wiki}
        view = self.store.view
        self.committed(self.command('knowledge.wiki_questions', {'questions': ['Is the inlet open?']}, wiki_args))
        home = view('owner', 'knowledge_research', wiki_args)['home_page_id']
        args = dict(wiki_args, page_id=home, overview=True)
        empty = view('owner', 'knowledge_wiki_sections', args)
        self.assertEqual((empty['items'], empty['total_sections'], empty['has_notes']), ([], 0, False))

        note = self.committed(self.command('knowledge.page_notes_open', target={'page_id': home}))['item_id']
        self.committed(self.memory(note, body='Recheck the tide markers.', revision=1, actor='owner', draft=True))
        self.assertTrue(view('owner', 'knowledge_wiki_sections', args)['has_notes'])
        self.assertFalse(view('agent-a', 'knowledge_wiki_sections', args)['has_notes'])

        ordered = ['Findings', 'Dates', 'Inventory', 'Tasks', 'Sources', 'Methods']
        for index, section in enumerate(ordered, 2):
            self.add_fact('t1', home, section, index)
        for kind, section in zip(('timeline', 'table', 'checklist'), ordered[1:]):
            self.committed(self.command('knowledge.page_view_set', {
                'section': section, 'kind': kind,
            }, {'page_id': home}, {'view_revision': 0}))
        self.add_fact('t1', home, 'Notes', 1)

        first = view('owner', 'knowledge_wiki_sections', dict(args, limit=4))
        self.assertEqual(first['total_sections'], 6)
        self.assertTrue(first['has_notes'])
        self.assertEqual([(s['name'], s['kind']) for s in first['items']],
                         list(zip(ordered, ('sentences', 'timeline', 'table', 'checklist'))))
        next_page = view('owner', 'knowledge_wiki_sections', dict(args, limit=4, cursor=first['next_cursor']))
        self.assertEqual([section['name'] for section in next_page['items']], ordered[4:])
        self.assertIsNone(next_page['next_cursor'])

        ordinary = view('owner', 'knowledge_wiki_sections', dict(wiki_args, page_id=home))
        self.assertNotIn('total_sections', ordinary)
        self.assertIn('Open questions', [section['name'] for section in ordinary['items']])
        self.assertIn('Notes', [section['name'] for section in ordinary['items']])
        self.rejected(view('outsider', 'knowledge_wiki_sections', args), 'FORBIDDEN')
        other = self.make_page('t1', 'River crossing')
        with sqlite3.connect(self.path) as db:
            db.execute('INSERT INTO knowledge_wiki_pages VALUES (?,?,?)', (wiki, other, 1))
        self.rejected(view('owner', 'knowledge_wiki_sections', dict(args, page_id=other)), 'INVALID_ARGUMENT')

    def test_a_founder_moving_sections_or_pages_keeps_the_first_use_of_visible_sections(self):
        wiki = self.make_wiki('Harbor Field Guide')
        page = self.make_page('t1', 'Harbor')
        other = self.make_page('t1', 'West Pier')
        self.put_pages(wiki, [page, other])
        founder = self.add_fact('t1', page, 'About', 1)
        self.add_fact('t1', page, 'Health', 2)
        remaining = self.add_fact('t1', page, 'About', 3)
        args = {'wiki_id': wiki, 'page_id': page}

        def sections(**pagination):
            answer = self.store.view('agent-a', 'knowledge_wiki_sections', {**args, **pagination})
            self.assertNotIn('error', answer)
            return answer

        def order(**pagination):
            return [(row['name'], row['first_ms']) for row in sections(**pagination)['items']]

        self.assertEqual(order(), [('About', 1), ('Health', 2)])
        self.place_fact(founder, 2, page, 'Health', 4)
        self.assertEqual(order(), [('About', 1), ('Health', 2)])
        self.place_fact(founder, 3, other, 'About', 5)
        self.assertEqual(order(), [('About', 1), ('Health', 2)])
        self.assertEqual(order(cursor=sections(limit=1)['next_cursor']), [('Health', 2)])
        self.place_fact(remaining, 2, other, 'About', 6)
        self.assertEqual(order(), [('Health', 2)])
        other_sections = self.store.view('agent-a', 'knowledge_wiki_sections', dict(args, page_id=other))
        self.assertEqual(other_sections['items'], [{'name': 'About', 'first_ms': 5, 'kind': 'sentences'}])

    def test_a_line_only_about_keeps_its_order_and_is_marked_on_every_page(self):
        wiki = self.make_wiki('Harbor Field Guide')
        page = self.make_page('t1', 'Harbor')
        self.put_pages(wiki, [page])
        target = {'wiki_id': wiki, 'page_id': page}
        self.add_fact('t1', page, 'Health', 10)
        with patch('aim_next.knowledge_pages._now_ms', return_value=20):
            line = self.committed(self.command('knowledge.page_description_set', {
                'fact_id': None, 'words': 'A sheltered harbor.',
            }, target, {'fact_revision': 0}))['description']
        self.add_fact('t1', page, 'Equipment', 30)

        def assert_sections(line_only):
            for disputed in (False, True):
                with self.subTest(disputed=disputed, line_only=line_only):
                    args = dict(target, limit=1, disputed=disputed, proposed=True)
                    answer = self.store.view('agent-a', 'knowledge_wiki_sections', args)
                    self.assertEqual(answer['page']['description'], line)
                    self.assertEqual(answer.get('about_line_only', False), line_only)
                    sections = list(answer['items'])
                    while answer['next_cursor'] is not None:
                        answer = self.store.view('agent-a', 'knowledge_wiki_sections',
                                                 dict(args, cursor=answer['next_cursor']))
                        sections.extend(answer['items'])
                    self.assertEqual([item['name'] for item in sections], ['Health', 'About', 'Equipment'])
                    self.assertEqual([item['name'] for item in sections if item.get('line_only')],
                                     ['About'] if line_only else [])

        assert_sections(True)
        about_fact = self.add_fact('t1', page, 'About', 40)
        assert_sections(False)
        self.committed(self.command('knowledge.retire', target={'fact_id': about_fact},
                                    expected={'fact_revision': 2}))
        assert_sections(True)

        topic = {'topic_id': 't1'}
        subject = {'kind': 'fact', 'ref': line['fact_id']}
        comment = self.committed(self.command('message.post', {
            'body': 'The line names the harbor.', 'subjects': [subject],
        }, topic))['message_id']
        self.committed(self.command('message.post', {
            'body': 'The harbor name is correct.', 'reply_to': comment,
            'reply_without_quote': 'Commenting on the linked line.',
        }, topic, actor='agent-a'))
        marked = self.store.view('owner', 'knowledge_wiki_sections', dict(target, limit=1, disputed=True))
        self.assertEqual([item['name'] for item in marked['items']], ['Health'])
        self.assertEqual(marked['unread_counts'], {'About': 1})

    def test_opening_sections_does_not_scan_another_pages_placements(self):
        wiki = self.make_wiki('Harbor Field Guide')
        page = self.make_page('t1', 'Harbor')
        unrelated = self.make_page('t1', 'West Pier')
        self.put_pages(wiki, [page, unrelated])
        self.add_fact('t1', page, 'About', 30)
        self.add_fact('t1', page, 'Health', 40)
        args = {'wiki_id': wiki, 'page_id': page}

        def measure():
            steps = 0

            def advance():
                nonlocal steps
                steps += 1
                return 0

            def trace(*args, **kwargs):
                db, runtime = _connect(*args, **kwargs)
                db.set_progress_handler(advance, 1)
                return db, runtime

            with patch('aim_next.store._connect', side_effect=trace):
                result = self.store.view('agent-a', 'knowledge_wiki_sections', args)
            self.assertNotIn('error', result)
            return result['items'], steps

        # Whether the other page's ID sorts after this one decides if the read meets one more index row.
        self.add_fact('t1', unrelated, 'About', 9)
        original, before = measure()
        for at in range(10, 20):
            self.add_fact('t1', unrelated, 'About', at)
        revised, after = measure()
        self.assertEqual(original, revised)
        self.assertEqual(before, after, f'Unrelated placement history raised the VM step count from {before} to {after}')

    def test_sparse_pins_continue_after_an_empty_index_window(self):
        wiki = self.make_wiki('Harbor Field Guide')
        page = self.make_page('t1', 'Harbor')
        self.put_pages(wiki, [page])
        pin = self.add_fact('t1', page, 'Health', 1)
        self.committed(self.command('knowledge.pin', {'pinned': True}, {'fact_id': pin}, {'fact_revision': 2}))
        with sqlite3.connect(self.path) as db:
            db.execute('UPDATE knowledge_facts SET created_ms=1 WHERE id=?', (pin,))
            db.executemany(
                "INSERT INTO knowledge_facts(id,workspace_id,topic_id,subject,words,author_id,created_ms,about,section) "
                "VALUES (?,'w1','t1','Observation','A recent unpinned observation.','owner',?,?,'Health')",
                [('wiki-unpinned-%d' % index, index + 2, page) for index in range(LIMITS['page_max'])],
            )
        args = {'wiki_id': wiki, 'page_id': page, 'section': 'Health', 'pinned': True}
        first = self.store.view('owner', 'knowledge_page', args)
        self.assertEqual(first['items'], [])
        self.assertIsNotNone(first['next_cursor'])
        later = self.store.view('owner', 'knowledge_page', dict(args, cursor=first['next_cursor']))
        self.assertEqual([item['fact_id'] for item in later['items']], [pin])
        self.assertIsNone(later['next_cursor'])

    def test_proposed_count_refreshes_the_wiki_when_the_fact_starts_in_another_topic(self):
        wiki = self.make_wiki('Harbor Field Guide')
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES ('t2','w1','River','owner',1)")
        note = self.committed(self.memory(body='The harbor marker is red.'))['item_id']
        scope = {'scope': {'kind': 'topic', 'id': 't1'}, 'topic_knowledge': True}

        def checkpoint():
            return self.store.view('agent-a', 'changes', scope)['checkpoint']

        def check_badge(cursor, expected, *, has_set_aside=False):
            result = self.store.view('agent-a', 'knowledge_wiki_contents', {'wiki_id': wiki})
            self.assertEqual(result['proposed_count'], expected)
            self.assertIs(result['has_set_aside'], has_set_aside)
            changes = self.store.view('agent-a', 'changes', dict(scope, cursor=cursor))
            self.assertEqual([(item['resource_kind'], item['resource_id']) for item in changes['items']
                              if item['resource_kind'] == 'topic_knowledge'], [('topic_knowledge', 't1')])

        cursor = checkpoint()
        fact = self.committed(self.command('knowledge.propose', {
            'subject': 'Marker', 'words': 'The marker is red.', 'why': 'Observed from the dock',
            'source': {'kind': 'page', 'ref': note, 'revision': 1, 'line_start': 1, 'line_end': 1},
        }, {'wiki_id': wiki, 'topic_id': 't2'}, actor='agent-a'))
        with self.subTest(action='propose'):
            check_badge(cursor, 1)
        target = {'wiki_id': wiki, 'fact_id': fact['fact_id']}
        cursor = checkpoint()
        self.committed(self.command('knowledge.dismiss_proposed', {'reason': 'Need a clearer photo.'}, target,
                                    {'fact_revision': 1}))
        with self.subTest(action='dismiss'):
            check_badge(cursor, 0, has_set_aside=True)
        cursor = checkpoint()
        self.committed(self.command('knowledge.keep_set_aside', {}, target, {'fact_revision': 2}))
        with self.subTest(action='keep'):
            check_badge(cursor, 1)

    def test_task_record_and_undo_refresh_a_wiki_sharing_the_page(self):
        self.committed(self.command('workspace.create', {'id': 'w2', 'title': 'Shared Wiki', 'team': ['agent-a']}))
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES ('t2','w2','River','owner',1)")
        origin = self.make_wiki('Harbor Field Guide')
        shared = self.make_wiki('Tide tables', 't2')
        page = self.make_page('t1', 'Harbor')
        for wiki in (origin, shared):
            self.put_pages(wiki, [page])
        scope = {'kind': 'actor', 'id': 'agent-a'}

        def checkpoint():
            return self.store.view('agent-a', 'changes', {'scope': scope})['checkpoint']

        def check_refresh(cursor):
            changes = self.store.view('agent-a', 'changes', {'scope': scope, 'cursor': cursor})
            destinations = [item['resource_id'] for item in changes['items']
                            if item['resource_kind'] == 'linked_knowledge']
            self.assertIn('w2', destinations)

        def check_sections(expected):
            result = self.store.view('agent-a', 'knowledge_wiki_sections', {'wiki_id': shared, 'page_id': page})
            self.assertEqual({item['name'] for item in result['items']}, expected)

        cursor = checkpoint()
        self.committed(self.command('knowledge.task_add', {
            'section': 'Tasks', 'subject': 'Repair the rescue buoy', 'words': 'Replace the chipped ring.', 'sources': [],
        }, {'page_id': page}))
        check_sections({'Tasks'})
        with self.subTest(action='task_add'):
            check_refresh(cursor)
        fact = self.committed(self.command('knowledge.propose', {
            'subject': 'Marker', 'words': 'The marker is red.', 'why': 'Observed from the dock',
            'source': {'kind': 'message', 'ref': self.opening['id']},
            'placement': {'page_id': page, 'field': 'Marker', 'section': 'Equipment'},
        }, {'wiki_id': origin, 'topic_id': 't1'}, actor='agent-a'))
        cursor = checkpoint()
        self.committed(self.command('knowledge.record_proposed', {
            'facts': [{'fact_id': fact['fact_id'], 'fact_revision': 1}],
        }, {'wiki_id': origin}, op='record-shared-marker'))
        check_sections({'Tasks', 'Equipment'})
        with self.subTest(action='record'):
            check_refresh(cursor)
        cursor = checkpoint()
        self.committed(self.command('knowledge.record_undo', {},
                                    {'wiki_id': origin, 'operation_id': 'record-shared-marker'}))
        check_sections({'Tasks'})
        with self.subTest(action='undo'):
            check_refresh(cursor)

    def test_frame_queries_use_the_contents_and_facts_indexes(self):
        params = {'wiki': 'wiki-fixture', 'actor': 'agent-a', 'page': 'page-fixture', 'workspace': 'w1',
                  'description_id': 'description-fixture'}
        with sqlite3.connect(self.path) as db:
            contents = db.execute('EXPLAIN QUERY PLAN SELECT p.id ' + MEMBERSHIP + ' ORDER BY c.position,c.page_id',
                                  params).fetchall()
            proposed = db.execute('EXPLAIN QUERY PLAN ' + PROPOSED, params).fetchall()
            section_plans = [db.execute('EXPLAIN QUERY PLAN ' + query, params).fetchall()
                             for query in (SECTIONS, DISPUTED_SECTIONS)]
        self.assertIn('knowledge_wiki_contents', str(contents))
        self.assertIn('workspace_members', str(contents))
        self.assertIn('knowledge_workspace_recent', proposed[0][3])
        for plan in section_plans:
            self.assertIn('knowledge_page_facts', str(plan))
            self.assertIn('knowledge_history_target', str(plan))
            seek = 'knowledge_history_placement_page (workspace_id=? AND <expr>=? AND at_ms<?)'
            self.assertTrue(any(seek in row[3] for row in plan), plan)
