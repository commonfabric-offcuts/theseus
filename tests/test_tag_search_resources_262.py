from __future__ import annotations

import json
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from aim_next import media_removal
from reader_fixture import ReaderCase
import test_topic_images


class TaggedResourceSearchCase(ReaderCase):
    def ready(self, identity, name):
        png = (test_topic_images.MEDIA / 'one.png').read_bytes()
        test_topic_images.TopicImagesCase.ready(self, identity, name, data=png)

    def post(self, body, *, topic='t1', media=None):
        args = {'body': body}
        if media:
            args['attachments'] = [{'id': media}]
        return self.committed(self.command('message.post', args, {'topic_id': topic}))['message_id']

    def tag(self, target, actor='owner'):
        self.committed(self.command('stack.tag', {'name': 'Field kit', 'applied': True},
                                    target, {'tag_revision': 0}, actor=actor))

    def link(self, url, title, *, removed=False):
        return self.committed(self.command('workspace.link_set', {'url': url, 'title': title, 'removed': removed},
                                           {'workspace_id': 'w1'}, {'link_revision': 0}))['link']['seq']

    def another_topic(self, workspace='w1'):
        source = {'kind': 'new_topic', 'id': 'second-notes', 'workspace_id': workspace}
        self.committed(self.save_draft('second-draft', source, 't2', 'Notebook follow-up',
                                      opening={'workspace_id': workspace, 'title': 'Second topic',
                                               'participants': ['agent-a']}))
        self.committed(self.prepare('second-draft', 't2', submission='second-send', send_op='second-send'))
        self.committed(self.command('topic.create_and_send', {'submission_id': 'second-send'},
                                    {'topic_id': 't2'}, op='second-send'))

    def query(self, words='', *, actor='owner', kinds=('dossier', 'page', 'file', 'link'), **options):
        scope = options or {'topic_id': 't1'}
        reply = self.store.view(actor, 'search', {'query': f'tag:"Field kit" {words}'.strip(),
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
        targets = [{'message_id': dossier}, {'page_id': 'notes', 'topic_id': 't1'},
                   {'media_id': 'survey', 'topic_id': 't1'}, {'workspace_id': 'w1', 'link_seq': link}]
        for target in targets:
            self.tag(target)
        for words in ('', 'violet'):
            reply, groups = self.query(words)
            self.assertFalse(reply['partial'], reply)
            self.assertEqual(list(groups), ['dossier', 'page', 'file', 'link'])
            self.assertEqual({kind: group['total'] for kind, group in groups.items()},
                             dict.fromkeys(groups, 1))
            self.assertEqual([group['results'][0]['id'] for group in groups.values()],
                             [dossier, 'notes', 'survey', str(link)])
            self.assertEqual(groups['file']['results'][0]['match']['message_id'], file_carrier)
            self.assertEqual(groups['link']['results'][0]['match']['address'], url)
        self.assertEqual(self.query('Botany')[1]['page']['total'], 1)
        self.assertEqual(self.query('Botany')[1]['link']['total'], 1)
        self.assertEqual(self.query('Packet')[1]['file']['total'], 0)

        self.participation('other-reader', True)
        _, groups = self.query(actor='other-reader')
        self.assertTrue(all(group['total'] == 0 for group in groups.values()))
        self.tag(targets[1], 'other-reader')
        _, groups = self.query('violet', actor='other-reader')
        self.assertEqual({kind: group['total'] for kind, group in groups.items()},
                         {'dossier': 0, 'page': 1, 'file': 0, 'link': 0})
        self.rejected(self.store.view('agent-a', 'search', {'query': 'tag:"Field kit"', 'topic_id': 't1'}), 'FORBIDDEN')
        self.participation('other-reader', False)
        self.assertEqual(self.query(actor='other-reader', everywhere=True)[1]['page']['total'], 0)

    def test_file_open_target_ignores_other_topic_notebook_and_withheld_carriers(self):
        self.another_topic()
        self.ready('survey', 'Violet chart.png')
        self.ready('secret', 'Scarlet chart.png')
        older = self.post('Original carrier', media='survey')
        held = self.post('Withheld carrier only', media='survey')
        held_only = self.post('Withheld scarlet', media='secret')
        self.post('Another topic only', topic='t2', media='survey')
        self.post('Another topic scarlet', topic='t2', media='secret')
        self.committed(self.memory('notes', actor='owner', title='Notebook-only words',
                                       attachments=[{'id': 'survey'}, {'id': 'secret'}]))
        for media in ('survey', 'secret'):
            self.tag({'media_id': media, 'topic_id': 't1'})
        for mid in (held, held_only):
            self.committed(self.command('message.edit_open', {'holder': 'fixture'}, {'message_id': mid}))
        _, groups = self.query('violet', kinds=('file',), workspace_id='w1')
        self.assertEqual(groups['file']['total'], 1)
        row = groups['file']['results'][0]
        self.assertEqual(row['match']['message_id'], older)
        self.assertEqual(parse_qs(urlsplit(row['url']).query)['message'], [older])
        for word in ('withheld', 'another', 'notebook', 'scarlet'):
            with self.subTest(word=word):
                self.assertEqual(self.query(word, kinds=('file',), everywhere=True)[1]['file']['total'], 0)
        self.assertEqual(self.query('violet', kinds=('file',), topic_id='t2')[1]['file']['total'], 0)

        self.committed(self.command('message.edit_close', {'holder': 'fixture'}, {'message_id': held}))
        row = self.query('violet', kinds=('file',), everywhere=True)[1]['file']['results'][0]
        self.assertEqual(row['match']['message_id'], held)

    def test_resource_only_tag_suggestions_follow_the_search_scope(self):
        self.another_topic()
        self.committed(self.memory('notes', title='Botany notes'))
        link = self.link('https://example.test/field', 'Field guide')
        self.tag({'page_id': 'notes', 'topic_id': 't1'})
        self.tag({'workspace_id': 'w1', 'link_seq': link})
        for scope, count in (({'topic_id': 't1'}, 2), ({'topic_id': 't2'}, 1), ({'workspace_id': 'w1'}, 2)):
            with self.subTest(scope=scope):
                listed = self.store.view('owner', 'search', {'query': 'tag:', **scope})
                self.assertEqual(listed['tag_suggestions'][0], {'name': 'Field kit', 'place': False, 'count': count})
                ordinary = self.store.view('owner', 'search', {'query': 'field', **scope})
                self.assertEqual(ordinary['tag_suggestion'], {'name': 'Field kit', 'count': count})
        self.participation('other-reader', True)
        ordinary = self.store.view('other-reader', 'search', {'query': 'field', 'topic_id': 't1'})
        self.assertNotIn('tag_suggestion', ordinary)
        ordinary = self.store.view('agent-a', 'search', {'query': 'field', 'topic_id': 't1'})
        self.assertNotIn('tag_suggestion', ordinary)

    def test_search_keeps_an_openable_attachment_on_a_retracted_message(self):
        self.ready('survey', 'Violet chart.png')
        carrier = self.post('Attachment for the trail', media='survey')
        self.tag({'media_id': 'survey', 'topic_id': 't1'})
        self.committed(self.command('message.retract', target={'message_id': carrier}))
        narrowed = self.store.view('owner', 'topic_files_by_tag', {'topic_id': 't1', 'name': 'Field kit'})
        self.assertEqual(narrowed['items'][0]['source_ref']['id'], carrier)
        for words in ('', 'violet'):
            row = self.query(words, kinds=('file',))[1]['file']['results'][0]
            self.assertEqual((row['id'], row['match']['message_id']), ('survey', carrier))
        self.assertEqual(self.query('trail', kinds=('file',))[1]['file']['total'], 0)

    def test_card_preview_omits_the_saved_card_marker(self):
        identity = 'c-' + 'a' * 32
        marker = '<!-- theseus-card: ' + json.dumps({'id': identity, 'aliases': [], 'color': None}) + ' -->'
        body = '## First card\n\nViolet trail.\n\n' + marker
        self.committed(self.memory('notes', title='Plants', body=body))
        self.tag({'page_id': 'notes', 'topic_id': 't1'})
        row = self.query(kinds=('page',))[1]['page']['results'][0]
        self.assertIn('Violet trail.', row['excerpt'])
        self.assertNotIn('theseus-card', row['excerpt'])
        self.assertNotIn('card_id', row['match'])
        self.assertEqual(self.query('violet', kinds=('page',))[1]['page']['results'][0]['match']['card_id'], identity)
        self.assertEqual(self.query('theseus-card', kinds=('page',))[1]['page']['total'], 0)

    def test_removed_file_ceases_to_match_its_tag(self):
        test_topic_images.TopicImagesCase.ready(self, 'survey', 'Violet chart.txt',
                                               content_type='text/plain', data=b'Chart notes')
        self.post('Original carrier', media='survey')
        self.tag({'media_id': 'survey', 'topic_id': 't1'})
        self.assertEqual(self.query('violet', kinds=('file',))[1]['file']['total'], 1)
        approved = media_removal.plan(self.store, 'owner', {'media_ids': ['survey']})
        media_removal.remove(self.store, 'owner', dict(approved, operation_id='remove-survey'))
        self.assertEqual(self.query('violet', kinds=('file',))[1]['file']['total'], 0)

    def test_cap_counts_each_attachment_once_before_projecting_results(self):
        self.another_topic()
        for media in ('a', 'z'):
            self.ready(media, media + '.png')
            self.post('First carrier', media=media)
            self.tag({'media_id': media, 'topic_id': 't1'})
        self.post('Other tagged carrier', topic='t2', media='a')
        self.tag({'media_id': 'a', 'topic_id': 't2'})
        first = self.query(kinds=('file',), everywhere=True, limit=1)[1]['file']
        second = self.query(kinds=('file',), everywhere=True, limit=1, more=first['more'])[1]['file']
        self.assertEqual({r['id'] for r in first['results'] + second['results']}, {'a', 'z'})
        self.assertIsNone(second['more'])
        with patch('aim_next.search.MAX_MATCH_ROWS', 2):
            reply, groups = self.query(kinds=('file',), everywhere=True)
            self.assertFalse(reply['partial'])
            self.assertEqual({row['id'] for row in groups['file']['results']}, {'a', 'z'})
            self.committed(self.memory('notes'))
            self.tag({'page_id': 'notes', 'topic_id': 't1'})
            reply, groups = self.query(everywhere=True)
            self.assertTrue(reply['partial'])
            self.assertEqual(sum(len(group['results']) for group in groups.values()), 2)
            self.assertTrue(all(group['total'] is None and group['more'] is None for group in groups.values()))

    def test_duplicate_dossier_matches_do_not_spend_the_files_candidate_budget(self):
        root = self.post('Violet dossier')
        self.tag({'message_id': root})
        self.ready('survey', 'Violet chart.png')
        self.post('Attached chart', media='survey')
        self.tag({'media_id': 'survey', 'topic_id': 't1'})

        def reply(words):
            self.committed(self.command('message.post', {'body': words, 'reply_to': root}, {'topic_id': 't1'}))

        reply('Violet observation')
        with patch('aim_next.search.MAX_MATCH_ROWS', 2):
            answer, groups = self.query('violet', kinds=('dossier', 'file'))
            self.assertFalse(answer['partial'])
            self.assertEqual(groups['dossier']['results'][0]['match']['count'], 2)
            self.assertEqual([row['id'] for row in groups['file']['results']], ['survey'])

            reply('Violet again')
            answer, groups = self.query('violet', kinds=('dossier', 'file'))
            self.assertTrue(answer['partial'])
            self.assertEqual([row['id'] for row in groups['file']['results']], ['survey'])

    def test_tagged_links_follow_the_outcome_and_current_navigation_winner(self):
        self.another_topic()
        first = self.link('https://example.test/guide', 'Violet guide')
        self.tag({'workspace_id': 'w1', 'link_seq': first})
        self.assertEqual(self.query('violet', topic_id='t2')[1]['link']['total'], 1)
        self.link('https://example.test/archive/../guide', 'Removed alias', removed=True)
        self.assertEqual(self.query(kinds=('link',), workspace_id='w1')[1]['link']['total'], 0)
