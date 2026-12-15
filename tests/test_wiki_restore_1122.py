from __future__ import annotations

from reader_fixture import ReaderCase


class WikiRestoreCase(ReaderCase):
    def make_wiki(self, purpose='keeps', keeper='agent-b'):
        return self.committed(self.command('wiki.create', {
            'name': 'Field guide', 'purpose': purpose, 'keeper_id': keeper, 'cadence': 'weekly',
        }, {'topic_id': 't1'}))['wiki_id']

    def make_page(self, wiki, name, *, op=None):
        return self.committed(self.command('knowledge.wiki_page_create', {
            'name': name, 'kind': 'Person', 'allow_duplicate': False, 'instructions': 'Original notes',
            'attachments': [], 'photo_ref': None,
        }, {'wiki_id': wiki}, op=op))

    def make_fact(self, page):
        fact = self.committed(self.command('knowledge.add', {
            'subject': 'A field observation', 'words': 'The record contains a quartz sample.', 'sources': [],
        }, {'topic_id': 't1'}))['fact_id']
        self.committed(self.command('knowledge.place', {'page_id': page, 'field': 'Sample', 'section': 'Notes'},
                                    {'fact_id': fact}, {'fact_revision': 1}))
        return fact

    def view(self, name, args, actor='owner'):
        result = self.store.view(actor, name, args)
        self.assertNotIn('error', result, result)
        return result

    def contents(self, wiki):
        return [(row['id'], row['position'])
                for row in self.view('knowledge_wiki_contents', {'wiki_id': wiki})['items']]

    def page(self, wiki, page):
        return self.view('knowledge_page', {'wiki_id': wiki, 'page_id': page})

    def search(self, kind, **scope):
        answer = self.view('search', dict(scope, query='quartz', kinds=[kind]))
        self.assertFalse(answer['partial'])
        group, = answer['groups']
        return [hit['id'] for hit in group['results']]

    def expect_topic(self):
        return {'topic_revision': self.view('topic', {'topic_id': 't1'})['topic']['version']}

    def delete_page(self, page, *, op=None, actor='owner'):
        return self.command('knowledge.page_retire', target={'page_id': page}, op=op, actor=actor)

    def restore_page(self, page, delete, *, revision=None, op=None, actor='owner'):
        return self.command('knowledge.page_restore',
                            target={'page_id': page, 'operation_id': delete['operation_id']},
                            expected={'page_revision': delete['result']['page_revision'] if revision is None else revision},
                            op=op, actor=actor)

    def archive(self, wiki, *, expected=None, op=None, actor='owner'):
        return self.command('wiki.archive', target={'wiki_id': wiki},
                            expected=self.expect_topic() if expected is None else expected, actor=actor, op=op)

    def restore_wiki(self, wiki, archive, *, revision=None, op=None, actor='owner'):
        return self.command('wiki.restore', target={'wiki_id': wiki, 'operation_id': archive['operation_id']},
                            expected={'topic_revision': archive['result']['topic_revision'] if revision is None else revision},
                            actor=actor, op=op)

    def test_undo_delete_restores_exact_contents_facts_and_notes(self):
        wiki = self.make_wiki()
        before = self.make_page(wiki, 'Left Bank')['page_id']
        created = self.make_page(wiki, 'Quartz Ridge')
        page = created['page_id']
        after = self.make_page(wiki, 'Right Bank')['page_id']
        fact = self.make_fact(page)
        original, original_contents = self.page(wiki, page), self.contents(wiki)
        self.assertEqual([row['fact_id'] for row in original['items']], [fact])

        deleted = self.delete_page(page, op='delete-page')
        self.assertTrue(self.committed(deleted)['changed'])
        self.assertEqual(self.delete_page(page, op='delete-page'), deleted)
        self.assertEqual([row[0] for row in self.contents(wiki)], [before, after])
        self.rejected(self.store.view('owner', 'knowledge_page', {'wiki_id': wiki, 'page_id': page}), 'FORBIDDEN')
        self.assertEqual(self.sql('SELECT state,about,revision FROM knowledge_facts WHERE id=?', (fact,)),
                         [('current', page, 2)])
        self.assertEqual(self.search('knowledge', workspace_id='w1'), [fact])
        self.assertEqual(self.search('knowledge_page', wiki_id=wiki), [])

        restored = self.restore_page(page, deleted, op='restore-page')
        self.assertTrue(self.committed(restored)['changed'])
        self.assertEqual(self.restore_page(page, deleted, op='restore-page'), restored)
        self.assertEqual(self.contents(wiki), original_contents)
        self.assertEqual(self.page(wiki, page), original)
        self.assertEqual(self.view('memory_current', {'item_id': created['notes_page_id']})['body'], 'Original notes')
        self.assertEqual(self.search('knowledge_page', wiki_id=wiki), [page])

    def test_description_preserves_history_and_delete_undo_restores_it_in_place(self):
        wiki = self.make_wiki()
        self.make_page(wiki, 'Left Bank')
        page = self.make_page(wiki, 'Quartz Ridge')['page_id']
        self.make_page(wiki, 'Right Bank')
        original_fact = self.make_fact(page)
        contents = self.contents(wiki)
        target = {'wiki_id': wiki, 'page_id': page}

        def header(actor='owner'):
            return self.view('knowledge_wiki_sections', target, actor)['page']

        def description(words, current=None, *, actor='owner', op=None):
            return self.command('knowledge.page_description_set', {
                'words': words, 'fact_id': current['fact_id'] if current else None,
            }, target, {'fact_revision': current['fact_revision'] if current else 0}, actor=actor, op=op)

        self.assertIsNone(header()['description'])
        self.assertTrue(header('agent-a')['can_edit'])
        self.assertFalse(self.view('knowledge_wiki_contents', {'wiki_id': wiki}, 'agent-a')['can_manage'])
        self.rejected(description('Outsider', actor='outsider'), 'FORBIDDEN')
        first = description('A rocky shoreline', actor='agent-a', op='new-line')
        created = self.committed(first)['description']
        self.assertEqual(description('A rocky shoreline', actor='agent-a', op='new-line'), first)
        self.rejected(description('Double submit'), 'REVISION_CONFLICT')
        self.assertEqual(header()['description'], created)
        second = self.committed(description('A sandy shoreline', created))['description']
        self.assertEqual(header()['description'], second)
        self.rejected(description('Stale writing', created), 'REVISION_CONFLICT')
        history = self.view('knowledge_page', dict(target, section='About', history=True))['items']
        self.assertEqual([(row['words'], row['state'], row['field']) for row in history],
                         [('A sandy shoreline', 'current', 'Description'), ('A rocky shoreline', 'superseded', 'Description')])
        self.assertEqual(self.view('knowledge_wiki_sections', dict(target, delete_preview=True))['fact_count'], 2)

        initial_revision = header()['page_revision']
        renamed = self.committed(self.command('knowledge.page_rename', {'name': 'Harbor Ridge'},
                                              {'page_id': page}, {'page_revision': initial_revision}))
        self.rejected(self.command('knowledge.page_retire', target={'page_id': page},
                                   expected={'page_revision': initial_revision}), 'REVISION_CONFLICT')
        self.assertEqual(header()['description'], second)
        deleted = self.command('knowledge.page_retire', target={'page_id': page},
                               expected={'page_revision': renamed['page_revision']}, op='delete-described-page')
        self.committed(deleted)
        self.assertNotIn(page, [page_id for page_id, _ in self.contents(wiki)])
        self.rejected(self.store.view('owner', 'knowledge_wiki_sections', target), 'FORBIDDEN')
        self.committed(self.restore_page(page, deleted))
        self.assertEqual(self.contents(wiki), contents)
        self.assertEqual(header()['description'], second)
        self.assertEqual({row['fact_id'] for row in self.page(wiki, page)['items']},
                         {original_fact, second['fact_id']})
        self.assertIsNone(self.committed(description('', second))['description'])
        self.assertIsNone(header()['description'])

    def test_description_refusal_rolls_back_new_fact(self):
        wiki = self.make_wiki()
        page = self.make_page(wiki, 'Quartz Ridge')['page_id']
        self.sql("INSERT INTO knowledge_fields VALUES ('t1','Description','description','many')")
        before = self.sql('SELECT id,state FROM knowledge_facts')
        self.rejected(self.command('knowledge.page_description_set', {'walk': False, 'words': 'New line'},
                                   {'wiki_id': wiki, 'page_id': page}, {'fact_revision': 0}), 'INVALID_ARGUMENT')
        self.rejected(self.command('knowledge.page_description_set', {'fact_id': None, 'words': 'New line'},
                                   {'wiki_id': wiki, 'page_id': page}, {'fact_revision': 0}), 'FIELD_CARDINALITY')
        self.assertEqual(self.sql('SELECT id,state FROM knowledge_facts'), before)

    def test_delete_undo_checks_receipt_ownership_access_and_generation(self):
        wiki = self.make_wiki()
        page = self.make_page(wiki, 'Quartz Ridge')['page_id']
        other = self.make_page(wiki, 'Slate Ridge', op='create-other')['page_id']
        first = self.delete_page(page, actor='agent-a')
        first_revision = self.committed(first)['page_revision']
        no_change = self.committed(self.delete_page(page))
        self.assertFalse(no_change['changed'])
        self.assertNotIn('page_revision', no_change)
        self.rejected(self.restore_page(page, first), 'FORBIDDEN')
        self.rejected(self.restore_page(other, first, actor='agent-a'), 'FORBIDDEN')
        self.rejected(self.restore_page(page, first, revision=first_revision - 1, actor='agent-a'), 'REVISION_CONFLICT')
        self.sql("DELETE FROM workspace_members WHERE workspace_id='w1' AND actor_id='agent-a'")
        self.rejected(self.restore_page(page, first, actor='agent-a'), 'FORBIDDEN')
        self.sql("INSERT INTO workspace_members(workspace_id,actor_id) VALUES ('w1','agent-a')")
        self.committed(self.restore_page(page, first, actor='agent-a'))

        second = self.delete_page(page, actor='agent-a')
        second_revision = self.committed(second)['page_revision']
        self.rejected(self.restore_page(page, first, actor='agent-a'), 'REVISION_CONFLICT')
        self.rejected(self.restore_page(page, first, revision=second_revision, actor='agent-a'), 'REVISION_CONFLICT')
        self.committed(self.restore_page(page, second, actor='agent-a'))

        self.committed(self.command('knowledge.wiki_page_create_undo',
                       target={'wiki_id': wiki, 'operation_id': 'create-other'}))
        self.rejected(self.restore_page(other, {'operation_id': 'create-other',
                                               'result': {'page_revision': second_revision}}), 'FORBIDDEN')
        self.assertEqual([row[0] for row in self.contents(wiki)], [page])

    def test_delete_undo_refuses_to_replace_a_new_research_home(self):
        wiki = self.make_wiki('learns')
        target = {'wiki_id': wiki}
        original = self.committed(self.command('knowledge.wiki_questions', {'questions': ['Where?']}, target))
        deleted = self.delete_page(original['home_page_id'])
        self.committed(deleted)
        replacement = self.committed(self.command('knowledge.wiki_questions', {'questions': ['When?']}, target))
        self.assertNotEqual(original['home_page_id'], replacement['home_page_id'])
        self.rejected(self.restore_page(original['home_page_id'], deleted), 'REVISION_CONFLICT')
        archived = self.archive(wiki)
        self.committed(archived)
        self.rejected(self.restore_page(original['home_page_id'], deleted), 'REVISION_CONFLICT')
        self.committed(self.restore_wiki(wiki, archived))
        self.assertEqual(self.contents(wiki), [(replacement['home_page_id'], 0)])
        self.assertEqual([item['id'] for item in self.view('knowledge_research', target)['open_questions']],
                         [replacement['facts'][0]['fact_id']])

    def test_archive_hides_wiki_and_stops_its_keeper_with_pages_intact(self):
        wiki = self.make_wiki()
        other = self.make_wiki()
        page = self.make_page(wiki, 'Quartz Ridge')['page_id']
        fact = self.make_fact(page)
        before = self.contents(wiki)
        before_page = self.page(wiki, page)
        original = self.view('knowledge_wiki', {'wiki_id': wiki})['wiki']
        self.committed(self.command('wiki.reading_mode_set', {'keeper_id': 'agent-b', 'mode': 'nightly'},
                                    {'topic_id': 't1'}, self.expect_topic()))

        self.rejected(self.archive(wiki, actor='agent-b'), 'FORBIDDEN')
        self.rejected(self.archive(wiki, expected={'topic_revision': 0}), 'REVISION_CONFLICT')
        expected = self.expect_topic()
        archived = self.archive(wiki, expected=expected, op='archive-wiki')
        self.assertEqual(self.committed(archived)['state'], 'archived')
        self.assertEqual(self.archive(wiki, expected=expected, op='archive-wiki'), archived)
        self.assertEqual([row['id'] for row in self.view('knowledge_wikis', {'topic_id': 't1'})['items']], [other])
        kept = self.view('knowledge_kept', {}, 'agent-b')
        self.assertEqual([row['id'] for row in kept['wikis']['items']], [other])
        self.assertEqual([row['topic_id'] for row in kept['topics']['items']], ['t1'])
        for view in ('knowledge_wiki', 'knowledge_wiki_contents'):
            self.rejected(self.store.view('owner', view, {'wiki_id': wiki}), 'FORBIDDEN')
        self.rejected(self.store.view('owner', 'search', {'wiki_id': wiki, 'query': 'quartz'}), 'FORBIDDEN')
        self.rejected(self.command('wiki.ran', target={'wiki_id': wiki}, actor='agent-b'), 'FORBIDDEN')
        self.assertEqual(self.search('knowledge', workspace_id='w1'), [fact])
        self.assertEqual(self.view('knowledge_page', {'page_id': page})['page']['state'], 'current')

        self.rejected(self.restore_wiki(wiki, archived, actor='agent-a'), 'FORBIDDEN')
        self.rejected(self.restore_wiki(other, archived), 'FORBIDDEN')
        self.rejected(self.restore_wiki(wiki, archived, revision=0), 'REVISION_CONFLICT')
        self.committed(self.archive(other))
        self.send('A new message on the shared topic.')
        restored = self.restore_wiki(wiki, archived, op='restore-wiki')
        self.assertEqual(self.committed(restored)['state'], 'current')
        self.assertEqual(self.restore_wiki(wiki, archived, op='restore-wiki'), restored)
        self.assertEqual(self.view('knowledge_wiki', {'wiki_id': wiki})['wiki'], original)
        self.assertEqual(self.contents(wiki), before)
        self.assertEqual(self.page(wiki, page), before_page)
        self.committed(self.command('wiki.ran', target={'wiki_id': wiki}, actor='agent-b'))

    def test_learns_archive_stops_research_and_old_undo_cannot_restore_it(self):
        wiki = self.make_wiki('learns', keeper=None)
        target = {'wiki_id': wiki}
        self.committed(self.command('knowledge.research_agent', {'agent_id': 'agent-b'}, {'workspace_id': 'w1'}))
        questions = self.committed(self.command('knowledge.wiki_questions', {'questions': ['What changed?']}, target))
        question = questions['facts'][0]['fact_id']
        before = self.view('knowledge_research', target, 'agent-b')
        first = self.archive(wiki)
        self.committed(first)
        self.assertEqual(self.view('knowledge_kept', {}, 'agent-b')['wikis']['items'], [])
        self.rejected(self.store.view('agent-b', 'knowledge_research', target), 'FORBIDDEN')
        self.rejected(self.command('wiki.ran', target=target, actor='agent-b'), 'FORBIDDEN')
        self.rejected(self.command('knowledge.wiki_questions', {'questions': ['When?']}, target), 'FORBIDDEN')
        self.rejected(self.command('knowledge.research', {'question_id': question},
                                   {'workspace_id': 'w1'}), 'INVALID_ARGUMENT')
        self.rejected(self.command('knowledge.propose', {
            'kind': 'question', 'subject': 'When?', 'words': 'When?', 'why': 'More evidence is needed.',
            'source': {'kind': 'message', 'ref': self.opening['id']},
        }, dict(target, topic_id='t1'), actor='agent-b'), 'FORBIDDEN')

        self.committed(self.restore_wiki(wiki, first))
        after = self.view('knowledge_research', target, 'agent-b')
        self.assertEqual(after['open_questions'], before['open_questions'])
        second = self.archive(wiki)
        revision = self.committed(second)['topic_revision']
        self.rejected(self.restore_wiki(wiki, first), 'REVISION_CONFLICT')
        self.rejected(self.restore_wiki(wiki, first, revision=revision), 'REVISION_CONFLICT')
        self.committed(self.restore_wiki(wiki, second))
