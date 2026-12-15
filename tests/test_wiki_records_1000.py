from __future__ import annotations

import io
import json
from pathlib import Path
import sqlite3
from unittest.mock import patch

from aim_next import cli
from aim_next import search as search_core
from aim_next.contract import LIMITS
from aim_next.profile import write_profile
from reader_fixture import ReaderCase


class WikiRecordsCase(ReaderCase):
    def make_wiki(self, *, name='Field journal', purpose='keeps', keeper='agent-b', topic='t1'):
        return self.committed(self.command('wiki.create', {
            'name': name, 'purpose': purpose, 'keeper_id': keeper,
            'keeps': 'Weather observations', 'cadence': 'weekly',
        }, {'topic_id': topic}))['wiki_id']

    def topic_revision(self):
        return self.store.view('owner', 'topic', {'topic_id': 't1'})['topic']['version']

    def reading_mode(self, mode, keeper='agent-b', *, actor='owner', operation=None):
        return self.command('wiki.reading_mode_set', {'keeper_id': keeper, 'mode': mode},
                            {'topic_id': 't1'}, {'topic_revision': self.topic_revision()}, actor=actor, op=operation)

    def mode(self, actor='owner'):
        return self.store.view(actor, 'knowledge_reading_mode', {'topic_id': 't1', 'keeper_id': 'agent-b'})

    def wiki(self, wiki_id, actor='owner'):
        return self.store.view(actor, 'knowledge_wiki', {'wiki_id': wiki_id})

    def setup(self, actor='owner'):
        return self.store.view(actor, 'knowledge_wiki_setup', {'topic_id': 't1'})

    def test_setup_matches_wiki_create_access_and_allows_the_first_wiki(self):
        setup = self.setup()
        self.assertIsNone(setup['research_agent'])
        self.assertEqual(setup['keepers'], [])
        self.assertEqual([agent['id'] for agent in setup['researchers']], ['agent-a', 'agent-b'])
        for actor, can_create in [('owner', True), ('agent-a', True), ('agent-b', False)]:
            wikis = self.store.view(actor, 'knowledge_wikis', {'topic_id': 't1'})
            self.assertEqual(wikis['items'], [])
            self.assertIs(wikis['can_create'], can_create)
            self.assertIs(self.setup(actor)['can_create'], can_create)
        self.assertEqual(self.setup('agent-b')['researchers'], [])
        self.participation('outsider', True)
        self.rejected(self.setup('outsider'), 'FORBIDDEN')
        args = {'name': 'First Wiki', 'purpose': 'keeps'}
        self.rejected(self.command('wiki.create', args, {'topic_id': 't1'}, actor='agent-b'), 'FORBIDDEN')
        wiki = self.committed(self.command('wiki.create', args, {'topic_id': 't1'}))['wiki_id']
        self.assertIsNone(self.wiki(wiki)['wiki']['keeper_id'])
        self.assertEqual(self.setup()['keepers'], [])

    def test_contents_names_keeper_and_reports_manager_access(self):
        wiki = self.make_wiki(keeper=None)
        args = {'wiki_id': wiki}
        for actor, manages in [('owner', True), ('agent-a', True), ('agent-b', False)]:
            view = self.store.view(actor, 'knowledge_wiki_contents', args)
            self.assertIs(view['can_manage'], manages)
            self.assertIsNone(view['wiki']['keeper_id'])
            self.assertIsNone(view['wiki']['keeper_name'])
        revision = self.topic_revision()
        written = self.committed(self.command('wiki.update', {'keeper_id': 'agent-b'}, args,
                                              {'topic_revision': revision}))
        contents = self.store.view('agent-b', 'knowledge_wiki_contents', args)
        self.assertEqual(contents['topic_revision'], written['topic_revision'])
        self.assertEqual(contents['wiki']['keeper_id'], 'agent-b')
        self.assertEqual(contents['wiki']['keeper_name'], self.setup()['keepers'][0]['name'])

    def test_wiki_settings_distinguish_configured_and_reachable_keeper(self):
        wiki = self.make_wiki()
        settings = self.wiki(wiki)
        name = settings['wiki']['keeper_name']
        self.assertTrue(name)
        self.assertEqual(settings['reachable_keeper_name'], name)
        self.assertTrue(settings['can_update'])
        self.assertFalse(self.wiki(wiki, actor='agent-b')['can_update'])

        self.sql("UPDATE actors SET enabled=0 WHERE id='agent-b'")
        settings = self.wiki(wiki)
        self.assertEqual(settings['wiki']['keeper_id'], 'agent-b')
        self.assertEqual(settings['wiki']['keeper_name'], name)
        self.assertIsNone(settings['reachable_keeper_name'])

    def test_setup_prefers_this_topic_and_rechecks_availability(self):
        self.sql("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES ('other','w1','Elsewhere','owner',1)")
        self.make_wiki(keeper='agent-b')
        self.make_wiki(keeper='agent-b', topic='other')
        self.make_wiki(keeper='agent-a', topic='other')
        self.make_wiki(purpose='learns', keeper='agent-a')
        self.committed(self.command('knowledge.research_agent', {'agent_id': 'agent-a'}, {'workspace_id': 'w1'}))
        self.sql("INSERT INTO hosted_seats(id,workspace_id,agent_id,inviter_id,owner_id,role,state,stage,version,created_ms) "
                 "VALUES ('setup-seat','w1','agent-b','owner','owner','Keeps records','ready','ready',1,0)")
        before = self.setup()
        self.assertEqual([keeper['id'] for keeper in before['keepers']], ['agent-b', 'agent-a'])
        self.assertEqual(before['research_agent'], before['keepers'][1])
        self.assertEqual(set(before['research_agent']), {'id', 'name'})
        self.sql("UPDATE hosted_seats SET end_state='ended' WHERE id='setup-seat'")
        self.assertEqual(self.setup()['keepers'], [before['research_agent']])
        self.assertEqual(self.setup()['researchers'], [before['research_agent']])
        self.sql("DELETE FROM workspace_members WHERE workspace_id='w1' AND actor_id='agent-a'")
        after = self.setup()
        self.assertEqual(after['keepers'], [])
        self.assertIsNone(after['research_agent'])

    def test_setup_caps_distinct_keepers_within_the_outcome(self):
        self.committed(self.command('workspace.create', {'id': 'w2', 'title': 'Other', 'team': ['agent-a']}))
        self.sql("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES ('elsewhere','w2','Other','owner',1)")
        self.make_wiki(keeper='agent-a', topic='elsewhere')
        for index in range(12):
            keeper = f'fixture-keeper-{index:02}'
            self.sql("INSERT INTO actors(id,kind,name) VALUES (?,'agent',?)", (keeper, keeper))
            self.sql("INSERT INTO workspace_members(workspace_id,actor_id) VALUES ('w1',?)", (keeper,))
            self.make_wiki(keeper=keeper)
        self.make_wiki(keeper='fixture-keeper-00')
        self.sql("UPDATE actors SET enabled=0 WHERE id='fixture-keeper-00'")
        self.sql("UPDATE knowledge_wikis SET state='retired' WHERE keeper_id='fixture-keeper-01'")
        self.assertEqual([keeper['id'] for keeper in self.setup()['keepers']], [
            f'fixture-keeper-{index:02}' for index in range(2, 12)
        ])
        self.sql("UPDATE actors SET enabled=1 WHERE id='fixture-keeper-00'")
        self.assertEqual([keeper['id'] for keeper in self.setup()['keepers']], [
            'fixture-keeper-00', *(f'fixture-keeper-{index:02}' for index in range(2, 11))
        ])

    def test_record_settings_conflicts_and_keeper_only_run(self):
        wiki = self.make_wiki(purpose='learns')
        record = self.wiki(wiki)
        self.assertEqual(record['wiki']['purpose'], 'learns')
        self.assertEqual(record['wiki']['keeps'], 'Weather observations')
        target = {'wiki_id': wiki}
        expected = {'topic_revision': record['topic_revision']}
        settings = {'keeps': 'Rain and wind', 'cadence': 'paused', 'approve_first': True, 'keeper_id': 'agent-a'}
        self.committed(self.command('wiki.update', settings, target, expected))
        self.rejected(self.command('wiki.update', {'keeps': 'Stale writing'}, target, expected), 'REVISION_CONFLICT')
        row = self.wiki(wiki)['wiki']
        self.assertEqual({key: row[key] for key in settings}, settings)
        self.rejected(self.command('wiki.ran', target=target, actor='agent-b'), 'FORBIDDEN')
        with patch('aim_next.wiki_records._now_ms', return_value=12345):
            first = self.command('wiki.ran', target=target, actor='agent-a', op='keeper-run')
        with patch('aim_next.wiki_records._now_ms', return_value=1000):
            replay = self.command('wiki.ran', target=target, actor='agent-a', op='keeper-run')
            self.committed(self.command('wiki.ran', target=target, actor='agent-a'))
        self.assertEqual(first, replay)
        self.assertEqual(self.wiki(wiki)['wiki']['last_run_ms'], 12345)
        self.assertFalse(self.sql("SELECT 1 FROM knowledge_wiki_pages WHERE wiki_id=?", (wiki,)))

    def test_reading_modes_reuse_topic_participation_and_remove_the_keeper(self):
        self.make_wiki()
        self.assertEqual(self.mode()['mode'], 'off')
        self.committed(self.reading_mode('nightly'))
        self.assertEqual(self.mode()['mode'], 'nightly')
        self.assertEqual(self.sql("SELECT active,epoch FROM topic_participants WHERE topic_id='t1' AND actor_id='agent-b'"), [(1, 1)])
        self.committed(self.reading_mode('live'))
        self.assertEqual(self.mode()['mode'], 'live')
        self.assertEqual(self.sql("SELECT active,epoch FROM topic_participants WHERE topic_id='t1' AND actor_id='agent-b'"), [(1, 1)])
        self.committed(self.reading_mode('off'))
        self.assertEqual(self.mode()['mode'], 'off')
        self.assertEqual(self.sql("SELECT active,epoch FROM topic_participants WHERE topic_id='t1' AND actor_id='agent-b'"), [(0, 2)])
        self.committed(self.reading_mode('off'))
        self.committed(self.reading_mode('nightly'))
        self.assertEqual(self.sql("SELECT active,epoch FROM topic_participants WHERE topic_id='t1' AND actor_id='agent-b'"), [(1, 3)])
        self.participation('agent-b', False)
        self.assertEqual(self.mode()['mode'], 'off')
        self.participation('agent-b', True)
        self.assertEqual(self.mode()['mode'], 'off')
        self.committed(self.reading_mode('live'))
        self.assertEqual(self.mode()['mode'], 'live')

    def test_access_and_failed_enrollment_leave_mode_and_membership_intact(self):
        wiki = self.make_wiki()
        self.rejected(self.wiki(wiki, 'outsider'), 'FORBIDDEN')
        self.rejected(self.mode('outsider'), 'FORBIDDEN')
        self.rejected(self.reading_mode('nightly', keeper='outsider'), 'FORBIDDEN')
        self.rejected(self.reading_mode('live', actor='agent-b'), 'FORBIDDEN')
        with patch.dict(LIMITS, {'topic_participants': 1}):
            self.rejected(self.reading_mode('live'), 'TOO_MANY_PARTICIPANTS')
        self.assertEqual(self.sql("SELECT mode FROM knowledge_reading_modes"), [])
        self.assertEqual(self.sql("SELECT actor_id FROM topic_participants WHERE actor_id IN ('outsider','agent-b')"), [])

    def test_shared_page_and_fact_appear_in_both_wikis_and_recheck_origin_access(self):
        first = self.make_wiki()
        second = self.make_wiki(purpose='learns')
        self.committed(self.command('workspace.create', {
            'id': 'w2', 'title': 'Watershed', 'team': ['agent-a'],
        }))
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES ('t2','w2','River','owner',1)")
            pages = [('p-shared', 'w2', 't2', 'Copper bluff'), ('p-other', 'w1', 't1', 'Copper harbor')]
            db.executemany(
                "INSERT INTO knowledge_pages(id,workspace_id,topic_id,name,name_key,kind,created_ms) "
                "VALUES (?,?,?,?,lower(?),'place',1)", [(*page, page[-1]) for page in pages],
            )
            db.executemany("INSERT INTO knowledge_wiki_pages (wiki_id,page_id,position) VALUES (?,'p-shared',0)",
                           [(first,), (second,)])
        fact = self.committed(self.command('knowledge.add', {
            'subject': 'Copper', 'words': 'Copper plates on the bluff', 'sources': [],
        }, {'topic_id': 't2'}))['fact_id']
        with sqlite3.connect(self.path) as db:
            db.execute("UPDATE knowledge_facts SET about='p-shared' WHERE id=?", (fact,))

        def matching(actor='agent-a', **scope):
            answer = self.store.view(actor, 'search', {'query': 'copper', **scope})
            self.assertNotIn('error', answer, answer)
            self.assertFalse(answer['partial'])
            return {group['kind']: [item['id'] for item in group['results']] for group in answer['groups']}

        for wiki in (first, second):
            self.assertEqual(matching(wiki_id=wiki), {'knowledge': [fact], 'knowledge_page': ['p-shared']})
        self.assertNotIn('knowledge_page', matching(everywhere=True))
        self.assertEqual(matching(everywhere=True)['knowledge'], [fact])
        with sqlite3.connect(self.path) as db:
            db.execute("UPDATE knowledge_pages SET state='retired' WHERE id='p-shared'")
        retired = matching(wiki_id=first)
        self.assertEqual(retired['knowledge'], [fact])
        self.assertFalse(retired.get('knowledge_page'))
        with sqlite3.connect(self.path) as db:
            db.execute("DELETE FROM workspace_members WHERE workspace_id='w2' AND actor_id='agent-a'")
        self.assertTrue(all(not matches for matches in matching(wiki_id=first).values()))
        self.rejected(self.store.view('outsider', 'search', {'query': 'copper', 'wiki_id': first}), 'FORBIDDEN')
        self.rejected(self.store.view('owner', 'search', {'query': 'copper', 'wiki_id': first, 'topic_id': 't1'}),
                      'INVALID_ARGUMENT')

    def test_all_wikis_count_and_group_matches_without_returning_unreadable_wikis(self):
        self.committed(self.command('workspace.create', {'id': 'w2', 'title': 'River', 'team': ['agent-b']}))
        self.committed(self.command('workspace.create', {'id': 'w3', 'title': 'Private'}))
        for topic, workspace, title in (('t2', 'w2', 'River'), ('t3', 'w3', 'Private')):
            opening = {'opening_id': 'open-' + topic}
            self.committed(self.command('opening.save', {
                'workspace_id': workspace, 'topic_id': topic, 'title': title,
                'participants': [], 'body': '', 'attachments': [],
            }, opening, {'opening_revision': 0}))
            self.committed(self.command('opening.publish', target=opening, expected={'opening_revision': 1}))
        primary = self.make_wiki(name='Harbor Wiki', keeper=None)
        second = self.make_wiki(name='River Wiki', keeper=None, topic='t2')
        self.make_wiki(name='Empty Wiki', keeper=None)
        hidden = self.make_wiki(name='Private Wiki', keeper=None, topic='t3')
        archived = self.make_wiki(name='Archived Wiki', keeper=None)
        self.sql("UPDATE knowledge_wikis SET state='retired' WHERE id=?", (archived,))
        self.committed(self.command('participation.set', {'actor_id': 'agent-b', 'present': True}, {'topic_id': 't3'}))
        for page_id, workspace, topic, name in (
            ('p-harbor', 'w1', 't1', 'Copper harbor'),
            ('p-river', 'w2', 't2', 'River bend'),
            ('p-hidden-origin', 'w3', 't3', 'Copper private page'),
            ('p-hidden-wiki', 'w1', 't1', 'Copper in inaccessible Wiki'),
            ('p-archived', 'w1', 't1', 'Copper in archived Wiki'),
        ):
            self.sql("INSERT INTO knowledge_pages(id,workspace_id,topic_id,name,name_key,kind,created_ms) "
                     "VALUES (?,?,?,?,lower(?),'place',1)", (page_id, workspace, topic, name, name))
        for wiki_id, page_id in ((primary, 'p-harbor'), (second, 'p-harbor'), (hidden, 'p-harbor'),
                                 (second, 'p-river'), (primary, 'p-hidden-origin'),
                                 (hidden, 'p-hidden-wiki'), (archived, 'p-archived')):
            self.sql("INSERT INTO knowledge_wiki_pages VALUES (?,?,0)", (wiki_id, page_id))

        def cite(page_id, topic, words):
            fact = self.committed(self.command('knowledge.add', {
                'subject': 'Observation', 'words': words, 'sources': [],
            }, {'topic_id': topic}))['fact_id']
            self.sql("UPDATE knowledge_facts SET about=? WHERE id=?", (page_id, fact))
            return fact

        harbor_facts = [cite('p-harbor', 't1', 'Copper in the harbor'),
                        cite('p-harbor', 't1', 'Copper markers on the pier')]
        river_fact = cite('p-river', 't2', 'Copper on the river bend')
        cite('p-hidden-origin', 't3', 'Copper in a private outcome')
        cite('p-harbor', 't3', 'Copper fact from a private outcome')

        def search(**args):
            return self.store.view('agent-b', 'search', {'query': 'copper', 'all_wikis': True, **args})

        result = search()
        self.assertNotIn('error', result, result)
        self.assertEqual(result['wiki_count'], 3)
        self.assertFalse(result['partial'])
        group, = result['groups']
        self.assertEqual(group['total'], 2)
        pages = {page['id']: page for page in group['results']}
        self.assertEqual(set(pages), {'p-harbor', 'p-river'})
        self.assertEqual(pages['p-harbor']['wiki'], dict(id=primary, name='Harbor Wiki', topic_id='t1'))
        self.assertEqual(pages['p-river']['wiki'], dict(id=second, name='River Wiki', topic_id='t2'))
        self.assertEqual(pages['p-harbor']['match_count'], 3)
        self.assertCountEqual([match['id'] for match in pages['p-harbor']['matches']], ['p-harbor', *harbor_facts])
        self.assertEqual([match['id'] for match in pages['p-river']['matches']], [river_fact])
        self.assertEqual(search(query='quartz')['wiki_count'], 3)
        count = search(query='')
        self.assertEqual(count['wiki_count'], 3)
        self.assertEqual(count['groups'], [dict(kind='knowledge_page', results=[], total=0, more=None)])
        self.assertFalse(count['partial'])
        self.assertEqual([page['id'] for page in search(kinds=['knowledge_page'])['groups'][0]['results']],
                         ['p-harbor'])
        self.assertNotIn('Private Wiki', json.dumps(result))

        first = search(limit=1)['groups'][0]
        last = search(limit=1, more=first['more'])['groups'][0]
        self.assertCountEqual([first['results'][0]['id'], last['results'][0]['id']], pages)
        self.assertIsNone(last['more'])
        single = self.store.view('agent-b', 'search', {'query': 'copper', 'wiki_id': primary})
        self.assertEqual(single['scope'], {'wiki': primary})
        self.assertEqual([group['kind'] for group in single['groups']], ['knowledge', 'knowledge_page'])
        self.assertNotIn('wiki_count', single)
        self.rejected(self.store.view('agent-b', 'search', {'query': '', 'wiki_id': primary}), 'INVALID_ARGUMENT')
        self.rejected(self.store.view('agent-b', 'knowledge_wiki', {'wiki_id': hidden}), 'FORBIDDEN')
        self.rejected(self.store.view('agent-b', 'search', {
            'query': 'copper', 'wiki_id': primary, 'more': first['more'],
        }), 'INVALID_ARGUMENT')
        self.sql("DELETE FROM workspace_members WHERE workspace_id='w2' AND actor_id='agent-b'")
        refreshed = search()
        self.assertEqual(refreshed['wiki_count'], 2)
        self.assertEqual([page['id'] for page in refreshed['groups'][0]['results']], ['p-harbor'])
        with patch.object(search_core, 'MAX_MATCH_ROWS', 1):
            limited = search()
        self.assertTrue(limited['partial'])
        self.assertEqual(limited['wiki_count'], 2)
        self.assertIsNone(limited['groups'][0]['total'])

    def test_wiki_search_ranks_exact_page_names_before_newer_matches(self):
        wiki = self.make_wiki(keeper=None)
        self.committed(self.command('workspace.create', {'id': 'w2', 'title': 'Private'}))
        self.sql("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES ('t2','w2','Private','owner',1)")
        private = self.make_wiki(keeper=None, topic='t2')
        for page_id, workspace, topic, name, memberships in (
            ('exact', 'w1', 't1', 'West Pier', [wiki]),
            ('older', 'w1', 't1', 'West Pier Survey', [wiki]),
            ('newer', 'w1', 't1', 'West Pier Map', [wiki]),
            ('fact-page', 'w1', 't1', 'Harbor', [wiki]),
            ('private-origin', 'w2', 't2', 'West Pier', [wiki, private]),
            ('private-wiki', 'w1', 't1', 'West Pier', [private]),
        ):
            self.sql("INSERT INTO knowledge_pages(id,workspace_id,topic_id,name,name_key,kind,created_ms) "
                     "VALUES (?,?,?,?,lower(?),'place',1)", (page_id, workspace, topic, name, name))
            for member in memberships:
                self.sql("INSERT INTO knowledge_wiki_pages VALUES (?,?,0)", (member, page_id))
        fact = self.committed(self.command('knowledge.add', {
            'subject': 'West Pier', 'words': 'A record about the pier.', 'sources': [],
        }, {'topic_id': 't1'}))['fact_id']
        self.sql("UPDATE knowledge_facts SET about='fact-page' WHERE id=?", (fact,))
        query = '  wEsT   pIeR  '

        for scope, expected in (
            ({'wiki_id': wiki, 'kinds': ['knowledge_page']}, ['exact', 'newer', 'older']),
            ({'all_wikis': True}, ['exact', 'fact-page', 'newer', 'older']),
        ):
            with self.subTest(scope=scope):
                args = {'query': query, 'limit': 1, **scope}
                result_ids = []
                while True:
                    response = self.store.view('agent-b', 'search', args)
                    self.assertNotIn('error', response, response)
                    self.assertFalse(response['partial'])
                    group, = response['groups']
                    self.assertEqual(group['total'], len(expected))
                    page, = group['results']
                    if not result_ids:
                        self.rejected(self.store.view('agent-b', 'search', {
                            **args, 'query': 'wEsT-pIeR', 'more': group['more'],
                        }), 'INVALID_ARGUMENT')
                    result_ids.append(page['id'])
                    self.assertLessEqual(len(result_ids), len(expected))
                    if not group['more']:
                        break
                    args['more'] = group['more']
                self.assertEqual(result_ids, expected)

                with patch.object(search_core, 'MAX_MATCH_ROWS', 2):
                    response = self.store.view('agent-b', 'search', {'query': query, **scope})
                self.assertTrue(response['partial'])
                group, = response['groups']
                self.assertEqual(group['results'][0]['id'], 'exact')
                self.assertIsNone(group['more'])

        other_fact = self.committed(self.command('knowledge.add', {
            'subject': 'Survey', 'words': 'A view of the West Pier.', 'sources': [],
        }, {'topic_id': 't1'}))['fact_id']
        self.sql("UPDATE knowledge_facts SET about='exact' WHERE id=?", (other_fact,))
        across = self.store.view('agent-b', 'search', {'query': query, 'all_wikis': True})
        exact = across['groups'][0]['results'][0]
        self.assertEqual(exact['id'], 'exact')
        self.assertEqual([match['id'] for match in exact['matches']], [other_fact, 'exact'])
        facts_only = self.store.view('agent-b', 'search', {'query': query, 'all_wikis': True,
                                                        'kinds': ['knowledge']})
        self.assertEqual([page['id'] for page in facts_only['groups'][0]['results']], ['exact', 'fact-page'])
        self.assertEqual([match['id'] for match in facts_only['groups'][0]['results'][0]['matches']], [other_fact])

    def test_wiki_search_ranks_a_quoted_name_and_keeps_phrase_matching(self):
        wiki = self.make_wiki(keeper=None)
        for page_id, name in (('exact', 'West Pier'), ('survey', 'West Pier Survey'), ('reverse', 'Pier West')):
            self.sql("INSERT INTO knowledge_pages(id,workspace_id,topic_id,name,name_key,kind,created_ms) "
                     "VALUES (?,'w1','t1',?,lower(?),'place',1)", (page_id, name, name))
            self.sql("INSERT INTO knowledge_wiki_pages VALUES (?,?,0)", (wiki, page_id))

        for scope in ({'wiki_id': wiki, 'kinds': ['knowledge_page']}, {'all_wikis': True}):
            with self.subTest(scope=scope):
                args = {'query': '  " wEsT   pIeR "  ', 'limit': 1, **scope}
                response = self.store.view('agent-b', 'search', args)
                self.assertNotIn('error', response, response)
                first, = response['groups']
                self.assertEqual(first['total'], 2)
                self.assertEqual([page['id'] for page in first['results']], ['exact'])
                self.assertIsNotNone(first['more'])
                response = self.store.view('agent-b', 'search', {**args, 'more': first['more']})
                self.assertNotIn('error', response, response)
                second, = response['groups']
                self.assertEqual([page['id'] for page in second['results']], ['survey'])
                self.assertIsNone(second['more'])

    def test_wiki_search_uses_the_name_key_even_when_fts_folds_case_differently(self):
        wiki = self.make_wiki(keeper=None)
        for page_id, name, key in (
            ('exact', 'Straße', 'strasse'), ('exact-newer', 'STRASSE', 'strasse'),
            ('newer', 'Strasse Survey', 'strasse survey'),
        ):
            self.sql("INSERT INTO knowledge_pages(id,workspace_id,topic_id,name,name_key,kind,created_ms) "
                     "VALUES (?,'w1','t1',?,?,'place',1)", (page_id, name, key))
            self.sql("INSERT INTO knowledge_wiki_pages VALUES (?,?,0)", (wiki, page_id))

        for scope in ({'wiki_id': wiki, 'kinds': ['knowledge_page']}, {'all_wikis': True}):
            with self.subTest(scope=scope):
                response = self.store.view('agent-b', 'search', {'query': 'STRASSE', **scope})
                self.assertNotIn('error', response, response)
                group, = response['groups']
                self.assertEqual([page['id'] for page in group['results']], ['exact-newer', 'exact', 'newer'])
                exact = group['results'][1]
                hit = exact['matches'][0] if 'all_wikis' in scope else exact
                match = hit['match']
                self.assertEqual(hit['excerpt'][match['start']:match['end']], 'Straße')

    def test_all_wikis_search_checks_scope_and_returns_empty_for_a_reader_without_wikis(self):
        wiki = self.make_wiki(keeper=None)
        args = {'query': 'copper', 'all_wikis': True}
        result = self.store.view('outsider', 'search', args)
        self.assertEqual(result['wiki_count'], 0)
        self.assertEqual(result['groups'], [dict(kind='knowledge_page', results=[], total=0, more=None)])
        for invalid in (dict(wiki_id=wiki), dict(topic_id='t1'), dict(everywhere=True),
                        dict(all_wikis=False), dict(kinds=['topic']), dict(include_set_aside=True)):
            self.rejected(self.store.view('owner', 'search', {**args, **invalid}), 'INVALID_ARGUMENT')

    def test_all_wikis_search_uses_fts_and_actor_membership_indexes(self):
        params = dict(actor='owner', expression='copper', open='[', close=']',
                      wiki=None, page_name_key='copper', page_kind='knowledge_page', fact_kind='knowledge', matches=10)
        count_plan = str(self.sql("EXPLAIN QUERY PLAN " + search_core.READABLE_WIKI_COUNT, params))
        for index in ('actor_workspaces', 'workspace_topics', 'knowledge_wiki_topic'):
            self.assertIn(index, count_plan)
        self.assertNotRegex(count_plan, r'\bSCAN (reader|t|k)\b')
        for exact, other, indexes in (
            (search_core.WIKI_PAGE_EXACT, search_core.WIKI_PAGE_MATCH, ()),
            (search_core.ALL_WIKI_EXACT, search_core.ALL_WIKI_MATCH, ('knowledge_wiki_pages_page',)),
        ):
            match_plan = str(self.sql('EXPLAIN QUERY PLAN ' + exact, params))
            for index in ('knowledge_page_name', 'actor_workspaces', 'search_document_source', *indexes):
                self.assertIn(index, match_plan)
            self.assertNotRegex(match_plan, r'\b(search_fts|fact|f)\b')
            other_plan = str(self.sql('EXPLAIN QUERY PLAN ' + other + search_core.WIKI_MATCH_ORDER, params))
            self.assertIn('search_fts VIRTUAL TABLE INDEX', other_plan)
            self.assertNotIn('TEMP B-TREE FOR ORDER BY', other_plan)
            for plan in (match_plan, other_plan):
                self.assertNotRegex(plan, r'\bSCAN (d|p|f|t|w|k|origin|member|candidate|reader)\b')

    def test_cli_records_one_keeper_run_and_reads_back_its_wiki(self):
        wiki = self.make_wiki()
        profile = Path(self.temp.name) / 'wiki-profile.json'
        write_profile(profile, self.path, 'test-instance', 'agent-b', binding=self.binding)

        def run(*args):
            output, errors = io.StringIO(), io.StringIO()
            code = cli.main(
                ['--profile', str(profile), '--json', 'wiki', *args],
                stdout=output, stderr=errors,
            )
            self.assertEqual(code, 0, errors.getvalue())
            return json.loads(output.getvalue().splitlines()[-1])

        with patch('aim_next.wiki_records._now_ms', return_value=13579):
            self.assertEqual(run('ran', wiki, '--operation', 'fixture-wiki-run')['result']['last_run_ms'], 13579)
        self.assertEqual(run('show', wiki)['wiki']['last_run_ms'], 13579)
