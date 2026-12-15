from __future__ import annotations

import json
import sqlite3
from unittest.mock import patch

from aim_next.contract import LIMITS
from reader_fixture import ReaderCase


class WikiNotesCase(ReaderCase):
    def setUp(self):
        super().setUp()
        self.page = self.committed(self.command('knowledge.page_create', {'name': 'Willows', 'kind': 'Plant'},
                                                {'topic_id': 't1'}))['page_id']

    def open_notes(self, actor='owner'):
        return self.command('knowledge.page_notes_open', target={'page_id': self.page}, actor=actor)

    def pause(self, revision, actor='owner', operation=None):
        return self.command('knowledge.page_notes_pause', target={'page_id': self.page},
                            expected={'item_revision': revision}, actor=actor, op=operation)

    def mode(self, value):
        topic = self.store.view('owner', 'topic', {'topic_id': 't1'})['topic']
        self.committed(self.command('wiki.reading_mode_set', {'keeper_id': 'agent-b', 'mode': value},
                                    {'topic_id': 't1'}, {'topic_revision': topic['version']}))

    def mentioned_in(self, actor='owner', **args):
        result = self.store.view(actor, 'knowledge_page_mentions_in', {'page_id': self.page, **args})
        self.assertNotIn('error', result, result)
        return result

    def mentions(self, actor='owner', **args):
        result = self.store.view(actor, 'knowledge_page_note_mentions', {'page_id': self.page, **args})
        self.assertNotIn('error', result, result)
        return result

    def test_existing_wiki_page_gets_one_notebook_item_and_keeps_its_access(self):
        self.participation('other-reader', True)
        self.rejected(self.open_notes('other-reader'), 'FORBIDDEN')
        opened = self.committed(self.open_notes())
        item = opened['item_id']
        self.assertEqual(self.committed(self.open_notes('agent-a'))['item_id'], item)
        self.assertEqual(self.store.view('agent-a', 'knowledge_page', {'page_id': self.page})['page']['notes_page_id'], item)
        note = self.source(self.memory_ref(item), 'agent-a')
        self.assertEqual(note['title'], 'Willows')
        self.assertEqual(note['owner_scope'], {'kind': 'workspace', 'id': 'w1'})
        self.rejected(self.store.view('other-reader', 'memory_current', {'item_id': item}), 'FORBIDDEN')
        self.rejected(self.memory(item='n-wiki-other'), 'INVALID_ARGUMENT')
        self.rejected(self.command('memory.move', {'owner_scope': {'kind': 'topic', 'id': 't1'}},
                                   {'item_id': item}, {'item_revision': 1}), 'INVALID_ARGUMENT')

    def test_links_use_exact_current_revision_and_page_identity(self):
        link = '[Willows](?wiki_page=%s)' % self.page
        self.committed(self.memory('source-note', body=link + '\n' + link, actor='owner'))
        self.committed(self.command('knowledge.page_rename', {'name': 'Salix'}, {'page_id': self.page}))
        self.committed(self.memory('source-note', body='Observe. ' + link, revision=1, actor='owner'))
        self.assertEqual(self.sql('SELECT item_id,revision,page_id FROM page_links ORDER BY revision'),
                         [('source-note', 1, self.page), ('source-note', 2, self.page)])
        first = self.mentioned_in(limit=1)
        self.assertEqual(first['items'][0]['source'], self.memory_ref('source-note', 2))
        self.assertEqual(first['items'][0]['owner_scope'], {'kind': 'topic', 'id': 't1'})
        self.assertIsNone(first['next_cursor'])
        self.committed(self.memory('source-note', body=link, revision=2, actor='owner', draft=True))
        self.assertEqual(self.mentioned_in('agent-a')['items'], [])
        self.assertEqual(self.mentioned_in()['items'][0]['source']['revision'], 3)
        self.committed(self.memory('source-note', body='Removed link.', revision=3, actor='owner'))
        self.assertEqual(self.mentioned_in()['items'], [])

    def test_ten_saves_in_one_pause_address_the_live_keeper_once(self):
        item = self.committed(self.open_notes())['item_id']
        self.mode('live')
        for revision in range(1, 11):
            self.committed(self.memory(item, body='Observation %d.' % revision, revision=revision, actor='owner'))
        self.assertEqual(self.sql("SELECT id FROM messages WHERE operation_id LIKE 'wiki-notes-pause:%'"), [])
        self.rejected(self.pause(10), 'REVISION_CONFLICT')
        self.assertEqual(self.committed(self.pause(11, actor='agent-a'))['message_ids'], [])
        first = self.pause(11, operation='pause-replay')
        messages = self.committed(first)['message_ids']
        self.assertEqual(len(messages), 1)
        self.assertEqual(self.pause(11, operation='pause-replay'), first)
        self.assertEqual(self.committed(self.pause(11))['message_ids'], [])
        source = self.source({'kind': 'message', 'id': messages[0]})
        self.assertEqual(source['addressees'], ['agent-b'])
        self.assertEqual(source['intent'], 'tell')
        self.assertEqual(self.sql('SELECT ref FROM message_data_subjects WHERE message_id=?', (messages[0],)),
                         [(self.page,)])
        self.committed(self.memory(item, body='A later observation.', revision=11, actor='owner'))
        self.assertEqual(len(self.committed(self.pause(12))['message_ids']), 1)
        self.mode('nightly')
        self.committed(self.memory(item, body='Tomorrow’s observation.', revision=12, actor='owner'))
        self.assertEqual(self.committed(self.pause(13))['message_ids'], [])

    def test_33_unresolved_handles_preserve_the_live_keeper_notice(self):
        item = self.committed(self.open_notes())['item_id']
        self.mode('live')
        handles = ' '.join('@unresolved-%d' % index for index in range(33))
        self.committed(self.memory(item, body='Field notes: ' + handles, revision=1, actor='owner'))
        first = self.pause(2, operation='pause-with-unresolved-handles')
        result = self.committed(first)
        message, = result['message_ids']
        self.assertTrue(result['mentions_limited'])
        self.assertEqual(self.source({'kind': 'message', 'id': message})['addressees'], ['agent-b'])
        self.assertEqual(self.pause(2, operation='pause-with-unresolved-handles'), first)
        self.assertEqual(self.committed(self.pause(2))['message_ids'], [])
        self.assertEqual(self.mentions()['items'], [])

    def test_mention_audience_limit_rolls_back_mentions_and_keeps_the_keeper_notice(self):
        item = self.committed(self.open_notes())['item_id']
        topic = self.store.view('owner', 'topic', {'topic_id': 't1'})['topic']
        self.committed(self.command('wiki.reading_mode_set', {'keeper_id': 'agent-a', 'mode': 'live'},
                                    {'topic_id': 't1'}, {'topic_revision': topic['version']}))
        self.participation('other-reader', True)
        body = '@agent-a, check the first line.\n\n@agent-b, check the second line.'
        self.committed(self.memory(item, body=body, revision=1, actor='owner'))
        with patch.dict(LIMITS, {'recipients': 2}):
            result = self.committed(self.pause(2))
        message, = result['message_ids']
        self.assertTrue(result['mentions_limited'])
        source = self.source({'kind': 'message', 'id': message})
        self.assertEqual(source['addressees'], ['agent-a'])
        self.assertEqual(source['quotes'], [])
        self.assertEqual(self.mentions()['items'], [])

    def test_mentions_quote_the_paragraph_and_follow_its_words(self):
        item = self.committed(self.open_notes())['item_id']
        prefix = '🗺 First paragraph.\n\n'
        paragraph = '🌿 @agent-a, check the field guide.'
        self.committed(self.memory(item, body=prefix + paragraph, revision=1, actor='owner'))
        self.assertEqual(self.mentions()['items'], [])
        message, = self.committed(self.pause(2))['message_ids']
        note = self.mentions()['items'][0]
        self.assertEqual(note['source'], self.memory_ref(item, 2))
        self.assertEqual(note['recipient'], 'agent-a')
        self.assertEqual(note['recipient_kind'], 'agent')
        self.assertEqual(note['excerpt'], paragraph)
        self.assertEqual(note['paragraph'], {'start': len(prefix), 'end': len(prefix + paragraph)})
        self.assertFalse(note['earlier'])
        self.assertEqual(note['message_id'], message)
        stored = self.sql('SELECT quotes FROM messages WHERE id=?', (message,))[0][0]
        self.assertEqual(json.loads(stored), [{'source': self.memory_ref(item, 2), 'excerpt': paragraph}])
        self.participation('other-reader', True)
        hidden = self.source({'kind': 'message', 'id': message}, actor='other-reader')['quotes'][0]
        self.assertTrue(hidden['withheld'])
        self.assertEqual(hidden['excerpt'], '')
        self.rejected(self.store.view('other-reader', 'knowledge_page_note_mentions', {'page_id': self.page}), 'FORBIDDEN')
        self.committed(self.memory(item, body=paragraph + '\n\nMoved above.', revision=2, actor='owner'))
        moved = self.mentions()
        self.assertEqual(moved['note_revision'], 3)
        self.assertFalse(moved['items'][0]['earlier'])
        self.assertEqual(moved['items'][0]['paragraph'], {'start': 0, 'end': len(paragraph)})
        self.assertEqual(self.committed(self.pause(3))['message_ids'], [])
        self.committed(self.memory(item, body='The guide was checked.', revision=3, actor='owner'))
        note = self.mentions()['items'][0]
        self.assertTrue(note['earlier'])
        self.assertIsNone(note['paragraph'])
        self.assertEqual(note['message_id'], message)

    def test_team_person_gets_one_tell_per_paragraph_across_later_saves(self):
        workspace = self.store.view('owner', 'workspace', {'workspace_id': 'w1'})['workspace']
        self.committed(self.command('workspace.member_set', {'actor_id': 'other-reader', 'present': True},
                                    {'workspace_id': 'w1'}, {'workspace_revision': workspace['version']}))
        item = self.committed(self.open_notes())['item_id']
        first = '@other-reader and @Other-Reader, please check this.'
        second = '@other-reader, check the original too.'
        body = first + '\n\n' + second + '\n\n@outsider, check something else.'
        self.committed(self.memory(item, body=body, revision=1, actor='owner'))
        messages = self.committed(self.pause(2))['message_ids']
        self.assertEqual(len(messages), 2)
        self.assertCountEqual([row['excerpt'] for row in self.mentions('other-reader')['items']], [first, second])
        self.assertEqual({row['recipient_kind'] for row in self.mentions()['items']}, {'human'})
        delivered = self.sql(
            "SELECT d.message_id FROM deliveries d JOIN delivery_reasons r ON r.delivery_id=d.id "
            "WHERE d.recipient_id='other-reader' AND d.state='pending' AND r.reason='addressed'",
        )
        self.assertCountEqual([row[0] for row in delivered], messages)
        self.committed(self.memory(item, body=body + '\n\nNew independent words.', revision=2, actor='owner'))
        self.assertEqual(self.committed(self.pause(3))['message_ids'], [])
        for message in messages:
            notice = self.source({'kind': 'message', 'id': message}, actor='other-reader')
            self.assertEqual((notice['intent'], notice['addressees']), ('tell', ['other-reader']))
        self.assertEqual({row['message_id'] for row in self.mentions()['items']}, set(messages))

    def test_latest_agent_answer_skips_other_authors_and_retracted_replies(self):
        item = self.committed(self.open_notes())['item_id']
        self.committed(self.memory(item, body='@agent-a, check the field guide.', revision=1, actor='owner'))
        message, = self.committed(self.pause(2))['message_ids']
        self.assertIsNone(self.mentions()['items'][0]['answer'])

        def reply(actor, body):
            args = {'body': body, 'reply_to': message, 'reply_without_quote': 'Answer about the note.'}
            return self.committed(self.command('message.post', args, {'topic_id': 't1'}, actor=actor))['message_id']

        older = reply('agent-a', 'The guide calls it Salix.')
        newer = reply('agent-a', 'The updated entry calls it Salix.')
        reply('agent-b', 'Another reader wrote this.')
        answer = self.mentions('agent-b')['items'][0]['answer']
        prefix = '> Answer about the note.\n\n'
        self.assertEqual((answer['message_id'], answer['author_id'], answer['revision'], answer['body']),
                         (newer, 'agent-a', 1, prefix + 'The updated entry calls it Salix.'))
        self.committed(self.command('message.edit', {'body': prefix + 'The species is Salix alba.'},
                                    {'message_id': newer}, {'message_revision': 1}, actor='agent-a'))
        answer = self.mentions('agent-b')['items'][0]['answer']
        self.assertEqual((answer['message_id'], answer['revision'], answer['body']),
                         (newer, 2, prefix + 'The species is Salix alba.'))
        # Model a stored removal directly, since only people can issue a retraction.
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT INTO message_removals VALUES (?,'retracted','agent-a',1,'test-removal')", (newer,))
        self.assertEqual(self.mentions('agent-b')['items'][0]['answer']['message_id'], older)

    def test_draft_or_unavailable_agent_never_gets_a_note_notice(self):
        item = self.committed(self.open_notes())['item_id']
        self.mode('live')
        self.committed(self.memory(item, body='@agent-a, review this draft.', revision=1, actor='owner', draft=True))
        self.assertEqual(self.committed(self.pause(2))['message_ids'], [])
        self.assertEqual(self.mentions('agent-a')['items'], [])
        self.mode('off')
        self.committed(self.memory(item, body='@outsider, are you here?', revision=2, actor='owner', draft=False))
        self.assertEqual(self.committed(self.pause(3))['message_ids'], [])
