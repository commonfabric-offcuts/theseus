from __future__ import annotations

from pathlib import Path

from aim_next.contract import Refusal
from reader_fixture import ReaderCase
import test_media


class WikiNewPageCase(ReaderCase):
    begin = test_media.MediaCase.begin
    publish = test_media.MediaCase.publish
    ready = test_media.MediaCase.ready
    read_all = test_media.MediaCase.read_all

    def setUp(self):
        super().setUp()
        self.wiki = self.committed(self.command('wiki.create', {
            'name': 'Family records', 'purpose': 'keeps',
        }, {'topic_id': 't1'}))['wiki_id']

    def create(self, name, op, **options):
        args = dict(name=name, kind='Person', allow_duplicate=False, instructions='',
                    attachments=[], photo_ref=None)
        return self.command('knowledge.wiki_page_create', dict(args, **options), {'wiki_id': self.wiki}, op=op)

    def undo(self, op, actor='owner'):
        return self.command('knowledge.wiki_page_create_undo', {}, {
            'wiki_id': self.wiki, 'operation_id': op,
        }, actor=actor)

    def contents(self):
        return self.store.view('owner', 'knowledge_wiki_contents', {'wiki_id': self.wiki})['items']

    def test_duplicate_choice_create_and_undo_keep_pages_and_notes_consistent(self):
        existing = self.committed(self.create('Sam Rivera', 'wiki-create-original'))
        lookup = self.store.view('owner', 'knowledge_page_duplicates', {
            'workspace_id': 'w1', 'name': 'Sam', 'prefix': True, 'wiki_id': self.wiki,
        })
        self.assertEqual([row['id'] for row in lookup['pages']], [existing['page_id']])
        self.assertEqual(lookup['pages'][0]['wiki_id'], self.wiki)
        self.rejected(self.create('Sam', 'wiki-create-duplicate'), 'DUPLICATE_PAGE')
        self.assertEqual([row['id'] for row in self.contents()], [existing['page_id']])

        first = self.committed(self.create('Sam', 'wiki-create-confirmed', allow_duplicate=True, instructions='Family notes'))
        repeat = self.committed(self.create('Sam', 'wiki-create-confirmed', allow_duplicate=True, instructions='Family notes'))
        self.assertEqual(first['page_id'], repeat['page_id'])
        self.assertEqual([row['id'] for row in self.contents()], [existing['page_id'], first['page_id']])
        notes = self.store.view('owner', 'memory_current', {'item_id': first['notes_page_id']})
        self.assertEqual(notes['body'], 'Family notes')

        self.rejected(self.undo('wiki-create-confirmed', actor='agent-a'), 'FORBIDDEN')
        self.committed(self.undo('wiki-create-confirmed'))
        self.assertEqual([row['id'] for row in self.contents()], [existing['page_id']])
        deleted = self.store.view('owner', 'memory_current', {'item_id': first['notes_page_id']})
        self.assertTrue(deleted.get('deleted') or deleted.get('error', {}).get('code') == 'PAGE_DELETED', deleted)
        protected = self.store.view('owner', 'memory_current', {'item_id': existing['notes_page_id']})
        self.assertFalse(protected['deleted'])

    def test_edited_notes_prevent_undo_and_unknown_photo_rolls_back(self):
        made = self.committed(self.create('Harbor', 'wiki-create-edited'))
        self.committed(self.command('memory.revise', {
            'title': 'Harbor', 'body': 'A reading added later', 'attachments': [], 'references': [],
        }, {'item_id': made['notes_page_id']}, {'item_revision': 1}))
        self.rejected(self.undo('wiki-create-edited'), 'REVISION_CONFLICT')
        self.assertEqual([row['id'] for row in self.contents()], [made['page_id']])

        self.rejected(self.create('Failed image', 'wiki-create-with-photo',
                                  attachments=[{'id': 'unknown-photo'}], photo_ref='unknown-photo'), 'INVALID_ARGUMENT')
        self.rejected(self.create('Failed attachment', 'wiki-create-with-attachment',
                                  attachments=[{'id': 'unknown-photo'}]), 'FORBIDDEN')
        self.assertEqual([row['id'] for row in self.contents()], [made['page_id']])
        self.assertEqual(len(self.sql("SELECT id FROM knowledge_pages WHERE workspace_id='w1'")), 1)
        notes = self.store.view('owner', 'memory_current', {'item_id': made['notes_page_id']})
        self.assertEqual(notes['body'], 'A reading added later')

    def test_new_pages_leave_position_zero_for_home_in_an_empty_learns_wiki(self):
        self.wiki = self.committed(self.command('wiki.create', {
            'name': 'Field Guide', 'purpose': 'learns',
        }, {'topic_id': 't1'}))['wiki_id']
        self.committed(self.create('Orange poppy', 'wiki-first-research-page'))
        self.committed(self.create('Harbor sand', 'wiki-second-research-page'))
        self.assertEqual(self.sql('SELECT position FROM knowledge_wiki_pages WHERE wiki_id=? ORDER BY position',
                                  (self.wiki,)), [(1,), (2,)])

    def test_description_tells_the_research_keeper_once_and_only_proposes_facts(self):
        self.wiki = self.committed(self.command('wiki.create', {
            'name': 'Field Guide', 'purpose': 'learns',
        }, {'topic_id': 't1'}))['wiki_id']
        self.committed(self.command('knowledge.research_agent', {'agent_id': 'agent-b'}, {'workspace_id': 'w1'}))
        instructions = 'The ferry boards at the east dock. @agent-a has been there.'
        first = self.create('Ferry', 'wiki-description', instructions=instructions)
        page = self.committed(first)
        self.assertTrue(page['description_requested'])
        self.assertEqual(self.create('Ferry', 'wiki-description', instructions=instructions), first)
        key = f"wiki-notes-pause:{page['notes_page_id']}:{page['notes_revision']}"
        notice, = self.sql("SELECT id FROM messages WHERE operation_id=?", (key,))
        notice_id = notice[0]
        saved = self.source({'kind': 'message', 'id': notice_id}, 'agent-b')
        self.assertEqual(saved['intent'], 'tell')
        self.assertEqual(saved['addressees'], ['agent-b'])
        self.assertEqual(set(self.sql('SELECT kind,ref FROM message_data_subjects WHERE message_id=?', (notice_id,))),
                         {('page', page['page_id']), ('wiki', self.wiki)})
        self.assertEqual(self.sql("SELECT id FROM messages WHERE operation_id LIKE 'wiki-notes-mention:%'"), [])

        topic = self.store.view('owner', 'topic', {'topic_id': 't1'})['topic']
        self.committed(self.command('wiki.reading_mode_set', {'keeper_id': 'agent-b', 'mode': 'live'},
                                    {'topic_id': 't1'}, {'topic_revision': topic['version']}))
        paused = self.committed(self.command('knowledge.page_notes_pause', target={'page_id': page['page_id']},
                                             expected={'item_revision': page['notes_revision']}))
        self.assertEqual(len(paused['message_ids']), 1)
        mention = self.source({'kind': 'message', 'id': paused['message_ids'][0]})
        self.assertEqual(mention['addressees'], ['agent-a'])
        self.assertEqual(self.sql("SELECT id FROM messages WHERE operation_id=?", (key,)), [(notice_id,)])

        proposed = self.committed(self.command('knowledge.propose', {
            'subject': 'Boarding', 'words': 'The ferry boards at the east dock.', 'why': 'From the description',
            'source': {'kind': 'page', 'ref': page['notes_page_id'], 'revision': page['notes_revision'],
                       'line_start': 1, 'line_end': 1},
        }, {'wiki_id': self.wiki, 'topic_id': 't1'}, actor='agent-b'))
        result = self.store.view('owner', 'knowledge_proposed', {
            'wiki_id': self.wiki, 'notes_page_id': page['page_id'], 'task': False,
        })
        self.assertEqual(result['count'], 1)
        self.assertEqual(self.store.view('owner', 'knowledge_fact', {'fact_id': proposed['fact_id']})['fact']['state'],
                         'proposed')
        self.assertFalse(self.committed(self.create('Empty ferry page', 'wiki-description-empty'))['description_requested'])

    def test_current_link_keeps_the_page_and_an_old_link_does_not(self):
        made = self.committed(self.create('Field notebook', 'wiki-create-linked'))
        target = {'item_id': 'other-notebook', 'owner_scope': {'kind': 'workspace', 'id': 'w1'}}
        words = {'title': 'Index', 'body': '[Field notebook](?wiki_page=' + made['page_id'] + ')',
                 'attachments': [], 'references': []}
        self.committed(self.command('memory.create', words, target, {'item_revision': 0}))
        self.rejected(self.undo('wiki-create-linked'), 'REVISION_CONFLICT')
        self.committed(self.command('memory.revise', dict(words, body='An unrelated link'), {'item_id': 'other-notebook'},
                                    {'item_revision': 1}))
        self.committed(self.undo('wiki-create-linked'))
        self.assertEqual(self.contents(), [])

    def test_recorded_fact_citation_keeps_the_page_and_its_notes(self):
        instructions = 'Harbor hours\nThe ferry boards at the east dock.'
        made = self.committed(self.create('Ferry', 'wiki-create-cited', instructions=instructions))
        source = {'kind': 'page', 'ref': made['notes_page_id'], 'revision': 1, 'line_start': 2, 'line_end': 2}
        proposal = self.committed(self.command('knowledge.propose', {
            'subject': 'Ferry boarding', 'words': 'The ferry boards at the east dock.',
            'why': 'The harbor Notes give the boarding location.', 'source': source,
        }, {'wiki_id': self.wiki, 'topic_id': 't1'}, actor='agent-a'))
        self.committed(self.command('knowledge.record_proposed', {
            'facts': [{'fact_id': proposal['fact_id'], 'fact_revision': 1}],
        }, {'wiki_id': self.wiki}))
        fact_args = {'fact_id': proposal['fact_id']}
        fact = self.store.view('owner', 'knowledge_fact', fact_args)['fact']
        self.assertEqual(fact['state'], 'current')
        self.assertEqual([{key: citation[key] for key in source} for citation in fact['sources']], [source])

        self.committed(self.create('Unfiled timetable', 'wiki-create-uncited'))
        self.committed(self.undo('wiki-create-uncited'))
        self.rejected(self.undo('wiki-create-cited'), 'REVISION_CONFLICT')
        self.assertEqual([row['id'] for row in self.contents()], [made['page_id']])
        notes = self.store.view('owner', 'memory_current', {'item_id': made['notes_page_id']})
        self.assertEqual(notes['body'], instructions)
        self.assertFalse(notes['deleted'])
        self.assertEqual(self.store.view('owner', 'knowledge_fact', fact_args)['fact']['sources'], fact['sources'])

    def test_member_can_read_the_photo_through_notes_and_an_outside_actor_cannot(self):
        png = (Path(__file__).parent / 'fixtures' / 'media' / 'one.png').read_bytes()
        self.ready('page-portrait', png, content_type='image/png')
        made = self.committed(self.create('Portrait', 'wiki-create-portrait',
                                          attachments=[{'id': 'page-portrait'}], photo_ref='page-portrait'))
        self.assertEqual(made['photo_ref'], 'page-portrait')
        args = {'media_id': made['photo_ref'],
                'source_ref': {'kind': 'memory', 'id': made['notes_page_id'], 'revision': 1}}
        with self.store.open_media('agent-b', args) as image:
            self.assertEqual(self.read_all(image), png)
        with self.assertRaises(Refusal) as refused:
            with self.store.open_media('outsider', args):
                self.fail('An outside actor received the Wiki photo')
        self.assertEqual(refused.exception.code, 'FORBIDDEN')

        outsider = self.command('knowledge.wiki_page_create', {
            'name': 'Outside attempt', 'kind': 'Person', 'allow_duplicate': False,
            'instructions': '', 'attachments': [], 'photo_ref': None,
        }, {'wiki_id': self.wiki}, actor='outsider')
        self.rejected(outsider, 'FORBIDDEN')
        self.assertEqual([row['id'] for row in self.contents()], [made['page_id']])
        self.assertEqual(self.sql("SELECT name FROM knowledge_pages WHERE workspace_id='w1'"), [('Portrait',)])
