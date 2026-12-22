from __future__ import annotations

import json
import sqlite3
from unittest.mock import patch

from aim_next import store
from aim_next.search import MAX_MATCH_ROWS
from reader_fixture import ReaderCase
import test_pipeline_steering
import test_search
import test_tag_search_resources_262


class SearchUnfollowedCase(ReaderCase):
    post = test_search.SearchCase.post
    tag = test_search.SearchCase.tag
    add_fact = test_search.SearchCase.add_fact
    ready = test_tag_search_resources_262.TaggedResourceSearchCase.ready
    link = test_tag_search_resources_262.TaggedResourceSearchCase.link
    another_topic = test_tag_search_resources_262.TaggedResourceSearchCase.another_topic

    def follow(self, unfollowed=True, revision=0, actor='owner'):
        self.committed(self.command('outcome.unfollow_set', {'unfollowed': unfollowed},
                                    {'workspace_id': 'w1'}, {'unfollow_revision': revision}, actor=actor))

    def second(self):
        self.committed(self.command('workspace.create', {'id': 'w2', 'title': 'Second', 'team': ['agent-a']}))
        self.another_topic('w2')

    def search(self, query, *kinds, actor='owner', **args):
        if not {'workspace_id', 'topic_id', 'wiki_id', 'all_wikis'} & args.keys():
            args['everywhere'] = True
        if kinds:
            args['kinds'] = list(kinds)
        answer = self.store.view(actor, 'search', dict(args, query=query))
        self.assertNotIn('error', answer, answer)
        self.assertFalse(answer['partial'], answer)
        return answer

    def hidden(self, query, *kinds):
        answer = self.search(query, *kinds)
        self.assertFalse(any(g['results'] for g in answer['groups']), answer)
        self.assertTrue(answer.get('unfollowed_matches'), answer)
        included = self.search(query, *kinds, include_unfollowed=True)
        self.assertFalse(included.get('unfollowed_matches'), included)
        self.assertTrue(any(g['results'] for g in included['groups']), included)

    def absent(self, query, *kinds, **args):
        answer = self.search(query, *kinds, **args)
        self.assertFalse(any(g['results'] for g in answer['groups']), answer)
        self.assertFalse(answer.get('unfollowed_matches'), answer)

    def test_all_outcome_sources_and_instance_people(self):
        self.post('Honeysuckle')
        self.add_fact('Petals', 'Foxglove')
        self.committed(self.memory('book', title='Sunflower'))
        self.ready('flower', 'Dandelion.png')
        self.post('Photo', attachments=[{'id': 'flower'}])
        self.link('https://example.test/pond', 'Waterlily')
        self.store.record_release({'release': 9, 'commit': 'a' * 40, 'items': [125],
                                   'deployed_at': '2026-11-29T07:54:00-08:00', 'source': 'deploy'})
        self.post('Release 9 Hyacinth', operation='owner-dossier-9-125')
        self.committed(test_pipeline_steering.PipelineCase.on(self))
        test_pipeline_steering.PipelineCase.add(self, 'Snapdragon')
        self.follow()
        for kind, word in [('dossier', 'Honeysuckle'), ('knowledge', 'Foxglove'), ('page', 'Sunflower'),
                           ('file', 'Dandelion'), ('link', 'Waterlily'), ('topic', 'Topic'),
                           ('outcome', 'Isolated'), ('release', 'Hyacinth'), ('item', 'Snapdragon')]:
            with self.subTest(kind=kind):
                self.hidden(word, kind)
        people = self.search('fixture', 'person')['groups'][0]['results']
        self.assertIn('other-reader', [r['id'] for r in people])
        self.assertEqual(self.search('Honeysuckle', 'dossier', actor='agent-a')['groups'][0]['total'], 1)

    def test_explicit_scopes_and_strict_opt_in(self):
        self.post('Nectar')
        self.add_fact('Hives', 'Nectar')
        self.follow()
        for scope in ({'topic_id': 't1'}, {'workspace_id': 'w1'}):
            groups = self.search('Nectar', 'knowledge', 'dossier', **scope)['groups']
            self.assertEqual([g['total'] for g in groups], [1, 1])
        self.assertEqual(self.search('Nectar', 'knowledge', workspace_id='w1',
                                     outcome_knowledge=True)['groups'][0]['total'], 1)
        self.assertTrue(self.search('Nectar', include_unfollowed=False)['unfollowed_matches'])
        for args in ({'topic_id': 't1'}, {'workspace_id': 'w1'}, {'post_destinations': True},
                     {'all_wikis': True}, {}):
            for value in (True, False):
                self.rejected(self.store.view('owner', 'search', dict(args, query='bee',
                                                                       include_unfollowed=value)), 'INVALID_ARGUMENT')
        for value in (None, 0, 1, 'true', [], {}):
            self.rejected(self.store.view('owner', 'search', {'query': 'bee', 'everywhere': True,
                                                               'include_unfollowed': value}), 'INVALID_ARGUMENT')

    def test_zero_or_one_probe_across_groups(self):
        self.second()
        self.add_fact('Honey', 'Pollen')
        self.post('Tulip')
        self.follow()
        reads = []
        connect = store._connect

        def trace(*args, **kwargs):
            db, runtime = connect(*args, **kwargs)
            db.set_trace_callback(reads.append)
            return db, runtime

        for query, probes, hidden in [('Pollen', 1, True), ('Tulip', 1, True), ('Marigold', 1, False),
                                      ('Notebook', 0, False), ('fixture', 0, False)]:
            with self.subTest(query=query), patch.object(store, '_connect', side_effect=trace):
                reads.clear()
                answer = self.search(query)
                self.assertEqual(bool(answer.get('unfollowed_matches')), hidden)
                found = [sql for sql in reads if '/* unfollowed_matches */' in sql]
                self.assertEqual(len(found), probes)
                for sql in found:
                    self.assertTrue(sql.rstrip().endswith('LIMIT 1'))
        self.absent('Pollen', 'dossier')
        self.absent('Tulip', 'knowledge')

    def test_tagged_resources_and_dossiers_match_only_their_own_words(self):
        self.ready('trail', 'Daybreak.png')
        root = self.post('Sundial', attachments=[{'id': 'trail'}])
        self.post('Moonrise', reply_to=root)
        self.committed(self.memory('book', title='Starlight'))
        link = self.link('https://example.test/night', 'Fireflies')
        for target in ({'message_id': root}, {'page_id': 'book', 'topic_id': 't1'},
                       {'media_id': 'trail', 'topic_id': 't1'}, {'workspace_id': 'w1', 'link_seq': link}):
            test_tag_search_resources_262.TaggedResourceSearchCase.tag(self, target)
        self.post('Midnight')
        self.follow()
        for kind, term in [('dossier', 'Moonrise'), ('page', 'Starlight'), ('file', 'Daybreak'), ('link', 'Fireflies')]:
            with self.subTest(kind=kind):
                self.hidden('tag:"Field kit"', kind)
                self.hidden('tag:"Field kit" ' + term, kind)
                self.absent('tag:"Field kit" Midnight', kind)
        self.hidden('tag:"Field kit" Fireflies')
        self.absent('tag:"Field kit" Sundial', 'file')
        self.absent('tag:Different Moonrise')
        self.assertNotIn('tag_suggestion', self.search('field'))
        for args in ({'workspace_id': 'w1'}, {'topic_id': 't1'}, {'include_unfollowed': True}):
            self.assertEqual(self.search('field', **args)['tag_suggestion']['count'], 4)
            self.assertEqual(self.search('tag:"Field kit"', 'page', **args)['groups'][0]['total'], 1)

    def test_places_and_public_words_do_not_disclose_private_or_wrong_group_hits(self):
        self.post('Privettree', whisper=True, addressees=['agent-a'])
        self.follow(actor='agent-b')
        self.absent('Privettree', actor='agent-b')
        self.post('Regularwords')
        archived = self.post('Goldenrod')
        trash = self.post('Buttercup')
        star = self.post('Bluebell')
        reply = self.post('Larkspur', reply_to=star)
        through = self.sql('SELECT seq FROM messages WHERE id=?', (archived,))[0][0]
        self.committed(self.command('stack.aside', {'through': through}, {'message_id': archived}, {'aside_revision': 0}))
        self.committed(self.command('stack.trash', {'trashed': True}, {'message_id': trash}, {'trash_revision': 0}))
        self.committed(self.command('message.star', {'starred': True}, {'message_id': reply}, {'star_revision': 0}))
        self.follow()
        self.hidden('Buttercup', 'trash')
        self.absent('Buttercup', 'dossier')
        self.absent('Regularwords', 'trash')
        self.absent('Regularwords', 'archived')
        for place, word in [('Starred', 'Bluebell'), ('Archived', 'Goldenrod'), ('Trash', 'Buttercup')]:
            with self.subTest(place=place):
                self.hidden('tag:' + place)
                self.hidden('tag:' + place + ' ' + word)
                self.absent('tag:' + place + ' Regularwords')

    def test_hidden_probe_respects_holds_and_searchable_card_text(self):
        body = '## Flower\n\nSnowdrop\n\n<!-- theseus-card: ' + json.dumps({
            'id': 'c-' + 'e' * 32, 'aliases': [], 'color': None,
        }) + ' -->'
        self.committed(self.memory('cards', actor='owner', title='Plants', body=body))
        self.committed(self.command('stack.tag', {'name': 'Winter', 'applied': True},
                                    {'topic_id': 't1', 'page_id': 'cards'}, {'tag_revision': 0}))
        held = self.post('Edelweiss')
        self.committed(self.command('message.edit_open', {'holder': 'fixture'}, {'message_id': held}))
        self.follow(actor='agent-a')
        self.absent('Edelweiss', actor='agent-a')
        self.follow()
        self.hidden('Edelweiss', 'dossier')
        for prefix in ('', 'tag:Winter '):
            self.absent(prefix + 'theseus-card', 'page')
            self.hidden(prefix + 'Snowdrop', 'page')

    def test_retracted_carrier_and_archived_topic(self):
        self.ready('chart', 'Low tide.png')
        carrier = self.post('Oceanfront', attachments=[{'id': 'chart'}])
        self.committed(self.command('stack.tag', {'name': 'Trip', 'applied': True},
                                    {'topic_id': 't1', 'media_id': 'chart'}, {'tag_revision': 0}))
        self.committed(self.command('message.retract', target={'message_id': carrier}))
        self.follow()
        self.hidden('tag:Trip "Low tide"', 'file')
        self.absent('tag:Trip Oceanfront', 'file')
        self.sql("UPDATE topics SET archived=1 WHERE id='t1'")
        self.hidden('tag:Archived')
        self.hidden('tag:Archived Opening')

    def test_unfiltered_search_skips_the_probe(self):
        self.add_fact('Notebooks', 'Chrysanthemum')
        self.post('Chrysanthemum')
        with patch('aim_next.search._unfollowed_matches', create=True, side_effect=AssertionError('unexpected probe')):
            self.absent('Marigold')
            self.follow()
            self.absent('Marigold', include_unfollowed=True)
            self.absent('Marigold', workspace_id='w1')
            self.absent('Marigold', topic_id='t1')
            self.search('Chrysanthemum', include_unfollowed=True)

    def test_cursors_are_bound_to_the_effective_filter(self):
        self.second()
        for topic in ('t1', 't2', 't2'):
            self.committed(self.command('message.post', {'body': 'Cyclamen'}, {'topic_id': topic}))
        args = {'query': 'Cyclamen', 'kinds': ['dossier'], 'everywhere': True, 'limit': 1}
        before = self.store.view('owner', 'search', args)['groups'][0]['more']
        self.follow()
        self.rejected(self.store.view('owner', 'search', dict(args, more=before)), 'INVALID_ARGUMENT')
        after = self.store.view('owner', 'search', args)['groups'][0]['more']
        self.assertIsNotNone(after)
        self.assertEqual(self.store.view('owner', 'search', dict(args, more=after))['groups'][0]['total'], 2)
        self.rejected(self.store.view('owner', 'search', dict(args, more=after, include_unfollowed=True)),
                      'INVALID_ARGUMENT')
        self.follow(False, 1)
        self.rejected(self.store.view('owner', 'search', dict(args, more=after)), 'INVALID_ARGUMENT')

    def test_empty_continuation_after_retraction_skips_the_probe(self):
        self.second()
        self.post('Cyclamen')
        self.follow()
        target = {'topic_id': 't2'}
        older, newer = [self.committed(self.command('message.post', {'body': 'Cyclamen'}, target))['message_id']
                        for _ in range(2)]
        first = self.search('Cyclamen', 'dossier', limit=1)['groups'][0]
        self.assertEqual(first['results'][0]['id'], newer)
        self.assertIsNotNone(first['more'])
        self.committed(self.command('message.retract', target={'message_id': older}))
        reads = []
        connect = store._connect

        def trace(*args, **kwargs):
            db, runtime = connect(*args, **kwargs)
            db.set_trace_callback(reads.append)
            return db, runtime

        with patch.object(store, '_connect', side_effect=trace):
            more = self.search('Cyclamen', 'dossier', limit=1, more=first['more'])
        self.assertEqual(more['groups'][0]['results'], [])
        self.assertFalse(more.get('unfollowed_matches'), more)
        self.assertFalse(any('/* unfollowed_matches */' in sql for sql in reads))

    def test_hidden_rows_do_not_use_the_match_allowance(self):
        self.second()
        visible = self.committed(self.command('message.post', {'body': 'Dogwood'}, {'topic_id': 't2'}))['message_id']
        self.tag(visible, 'Forest')
        self.tag(self.post('Dogwood'), 'Forest')
        with sqlite3.connect(self.path) as db:
            db.executemany("INSERT INTO messages(id,topic_id,author_id,body,attachments,quotes,addressees,operation_id)"
                           " VALUES (?,'t1','owner','Dogwood','[]','[]','[]',?)",
                           ((f'hidden-{i}', f'hidden-op-{i}') for i in range(MAX_MATCH_ROWS * 2)))
        self.follow()
        for _ in range(2):
            result = self.search('Dogwood', 'dossier')['groups'][0]
            self.assertEqual((result['total'], result['results'][0]['id']), (1, visible))
            self.assertEqual(self.search('Forest')['tag_suggestion']['count'], 1)
            with patch('aim_next.search.MAX_MATCH_ROWS', 1):
                self.assertEqual(self.search('tag:Forest', 'dossier')['groups'][0]['results'][0]['id'], visible)

    def test_facts_and_places_filter_before_their_independent_caps(self):
        self.second()
        kept = self.add_fact('Lily', 'Lakefront', topic='t2')
        self.add_fact('Lily', 'Lakefront')
        visible = self.committed(self.command('message.post', {'body': 'Pier'}, {'topic_id': 't2'}))['message_id']
        for mid in (visible, self.post('Raft')):
            self.committed(self.command('message.star', {'starred': True}, {'message_id': mid}, {'star_revision': 0}))
        self.follow()
        with patch('aim_next.search.MAX_MATCH_ROWS', 1):
            self.assertEqual(self.search('Lakefront', 'knowledge')['groups'][0]['results'][0]['id'], kept)
            self.assertEqual(self.search('tag:Starred', 'dossier')['groups'][0]['results'][0]['id'], visible)

    def test_post_destinations_filter_both_paths_and_keep_only_the_current_topic(self):
        self.second()
        self.sql("UPDATE topics SET title='Topic elsewhere' WHERE id='t2'")
        self.sql("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES ('extra','w1','Topic extra','owner',1)")
        self.follow()
        for word in ('To', 'Topic'):
            def destinations(**args):
                reply = self.store.view('owner', 'search', dict(query=word, post_destinations=True, **args))
                return [d['topicId'] for d in reply['destinations']]
            self.assertEqual(destinations(limit=1), ['t2'])
            self.assertEqual(destinations(current_topic_id='t1'), ['t1', 't2'])
            self.assertEqual(destinations(current_topic_id='t1', limit=1), ['t1'])
