from __future__ import annotations

import json
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from aim_next import media_removal
from reader_fixture import ReaderCase
from resource_fixture import SearchResources
import test_topic_images


class ResourceSearchCase(SearchResources, ReaderCase):
    def post(self, body, *, topic='t1', media=None):
        args = {'body': body}
        if media:
            args['attachments'] = [{'id': media}]
        return self.committed(self.command('message.post', args, {'topic_id': topic}))['message_id']

    def query(self, words='violet', *, actor='owner', kinds=('dossier', 'page', 'file', 'link'), **options):
        scope = options or {'topic_id': 't1'}
        reply = self.store.view(actor, 'search', {'query': words,
                                                  'kinds': list(kinds), **scope})
        self.assertNotIn('error', reply, reply)
        return reply, {group['kind']: group for group in reply['groups']}

    def test_groups_match_each_kind_own_text_and_keep_readers_separate(self):
        dossier = self.post('Violet itinerary')
        self.committed(self.memory('notes', title='Botany notes', body='Violet observations'))
        self.ready('survey', 'Violet chart.png')
        file_carrier = self.post('Packet for the hike', media='survey')
        url = 'https://example.test/field/violet'
        link = self.link(url, 'Botany guide')
        for words in ('violet', 'Violet'):
            reply, groups = self.query(words, workspace_id='w1')
            self.assertFalse(reply['partial'], reply)
            self.assertEqual(list(groups), ['dossier', 'page', 'file', 'link'])
            self.assertEqual({kind: group['total'] for kind, group in groups.items()},
                             dict.fromkeys(groups, 1))
            self.assertEqual([group['results'][0]['id'] for group in groups.values()],
                             [dossier, 'notes', 'survey', str(link)])
            self.assertEqual(groups['file']['results'][0]['match']['message_id'], file_carrier)
            self.assertEqual(groups['link']['results'][0]['match']['address'], url)
        self.assertEqual(self.query('Botany')[1]['page']['total'], 1)
        self.assertEqual(self.query('Botany', workspace_id='w1')[1]['link']['total'], 1)
        self.assertEqual(self.query('Packet')[1]['file']['total'], 0)

        self.participation('other-reader', True)
        _, groups = self.query('violet', actor='other-reader')
        self.assertEqual({kind: group['total'] for kind, group in groups.items()},
                         {'dossier': 1, 'page': 1, 'file': 1, 'link': 0})
        self.participation('other-reader', False)
        self.assertEqual(self.query(actor='other-reader', everywhere=True)[1]['page']['total'], 0)

    def test_file_open_target_ignores_other_topic_notebook_and_withheld_carriers(self):
        self.another_topic()
        self.ready('survey', 'Violet chart.png')
        self.ready('secret', 'Scarlet chart.png')
        older = self.post('Original carrier', media='survey')
        held = self.post('Withheld carrier only', media='survey')
        held_only = self.post('Withheld scarlet', media='secret')
        foreign = self.post('Another topic only', topic='t2', media='survey')
        self.post('Another topic scarlet', topic='t2', media='secret')
        self.committed(self.memory('notes', actor='owner', title='Notebook-only words',
                                       attachments=[{'id': 'survey'}, {'id': 'secret'}]))
        for mid in (held, held_only):
            self.committed(self.command('message.edit_open', {'holder': 'fixture'}, {'message_id': mid}))
        def visible_files():
            return self.store.view('owner', 'topic_files', {'topic_id': 't1'})['items']

        row, = visible_files()
        self.assertEqual((row['attachment']['id'], row['source_ref']['id']), ('survey', older))
        # Ordinary search includes Notebook attachments. Verify its page
        # destination separately from the message chosen by the files rail.
        result, = self.query('violet', kinds=('file',))[1]['file']['results']
        self.assertEqual(result['match']['page_id'], 'notes')
        self.assertEqual(parse_qs(urlsplit(result['url']).query)['page'], ['notes'])
        elsewhere, = self.query('violet', kinds=('file',), topic_id='t2')[1]['file']['results']
        self.assertEqual(elsewhere['match']['message_id'], foreign)
        self.assertEqual(parse_qs(urlsplit(elsewhere['url']).query)['message'], [foreign])
        for word in ('withheld', 'another', 'notebook'):
            with self.subTest(word=word):
                self.assertEqual(self.query(word, kinds=('file',))[1]['file']['total'], 0)
        self.committed(self.command('message.edit_close', {'holder': 'fixture'}, {'message_id': held}))
        self.assertEqual(visible_files()[0]['source_ref']['id'], held)

    def test_files_keep_an_openable_attachment_on_a_retracted_message(self):
        self.ready('survey', 'Violet chart.png')
        carrier = self.post('Attachment for the trail', media='survey')
        self.committed(self.command('message.retract', target={'message_id': carrier}))
        ordinary = self.store.view('owner', 'topic_files', {'topic_id': 't1'})
        self.assertEqual(ordinary['items'][0]['source_ref']['id'], carrier)
        self.assertEqual(ordinary['items'][0]['attachment']['id'], 'survey')
        self.assertEqual(self.query('trail', kinds=('file',))[1]['file']['total'], 0)

    def test_card_preview_omits_the_saved_card_marker(self):
        identity = 'c-' + 'a' * 32
        marker = '<!-- theseus-card: ' + json.dumps({'id': identity, 'aliases': [], 'color': None}) + ' -->'
        body = '## First card\n\nViolet trail.\n\n' + marker
        self.committed(self.memory('notes', title='Plants', body=body))
        row = self.query('plants', kinds=('page',))[1]['page']['results'][0]
        self.assertIn('Violet trail.', row['excerpt'])
        self.assertNotIn('theseus-card', row['excerpt'])
        self.assertNotIn('card_id', row['match'])
        self.assertEqual(self.query('violet', kinds=('page',))[1]['page']['results'][0]['match']['card_id'], identity)
        self.assertEqual(self.query('theseus-card', kinds=('page',))[1]['page']['total'], 0)

    def test_removed_file_is_absent_from_the_files_rail(self):
        test_topic_images.TopicImagesCase.ready(self, 'survey', 'Violet chart.txt',
                                               content_type='text/plain', data=b'Chart notes')
        self.post('Original carrier', media='survey')
        self.assertEqual(self.query('violet', kinds=('file',))[1]['file']['total'], 1)
        approved = media_removal.plan(self.store, 'owner', {'media_ids': ['survey']})
        media_removal.remove(self.store, 'owner', dict(approved, operation_id='remove-survey'))
        self.assertEqual(self.store.view('owner', 'topic_files', {'topic_id': 't1'})['items'], [])

    def test_cap_counts_each_attachment_once_before_projecting_results(self):
        self.another_topic()
        for media in ('a', 'z'):
            self.ready(media, 'Violet ' + media + '.png')
            self.post('First carrier', media=media)
        self.post('Other carrier', topic='t2', media='a')
        first = self.query(kinds=('file',), everywhere=True, limit=1)[1]['file']
        second = self.query(kinds=('file',), everywhere=True, limit=1, more=first['more'])[1]['file']
        self.assertEqual({r['id'] for r in first['results'] + second['results']}, {'a', 'z'})
        self.assertIsNone(second['more'])
        with patch('aim_next.search.MAX_MATCH_ROWS', 2):
            reply, groups = self.query(kinds=('file',))
            self.assertFalse(reply['partial'])
            self.assertEqual({row['id'] for row in groups['file']['results']}, {'a', 'z'})
            self.committed(self.memory('notes', title='Violet notebook'))
            reply, groups = self.query(everywhere=True)
            self.assertTrue(reply['partial'])
            self.assertEqual(sum(len(group['results']) for group in groups.values()), 2)
            self.assertTrue(all(group['total'] is None and group['more'] is None for group in groups.values()))

    def test_duplicate_dossier_matches_and_file_search_under_the_scan_cap(self):
        root = self.post('Violet dossier')
        self.committed(self.command('message.post', {'body': 'Violet observation', 'reply_to': root}, {'topic_id': 't1'}))
        self.ready('survey', 'Violet chart.png')
        self.post('Attached chart', media='survey')
        with patch('aim_next.search.MAX_MATCH_ROWS', 2):
            answer, groups = self.query('violet', kinds=('dossier',))
            self.assertFalse(answer['partial'])
            self.assertEqual(groups['dossier']['results'][0]['match']['count'], 2)
            answer, groups = self.query('violet', kinds=('dossier', 'file'))
            self.assertTrue(answer['partial'])
            self.assertEqual([row['id'] for row in groups['file']['results']], ['survey'])

    def test_links_follow_the_outcome_and_current_removal(self):
        self.another_topic()
        self.link('https://example.test/guide', 'Violet guide')
        self.assertEqual(self.query('violet', workspace_id='w1')[1]['link']['total'], 1)
        self.committed(self.command('workspace.link_set', {
            'url': 'https://example.test/guide', 'title': 'Violet guide', 'removed': True,
        }, {'workspace_id': 'w1'}, {'link_revision': 1}))
        self.assertEqual(self.query(kinds=('link',), workspace_id='w1')[1]['link']['total'], 0)
