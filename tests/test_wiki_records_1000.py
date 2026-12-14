from __future__ import annotations

import io
import json
from pathlib import Path
import sqlite3
from unittest.mock import patch

from aim_next import cli
from aim_next.contract import LIMITS
from aim_next.profile import write_profile
from reader_fixture import ReaderCase


class WikiRecordsCase(ReaderCase):
    def make_wiki(self, *, purpose='keeps', keeper='agent-b', topic='t1'):
        return self.committed(self.command('wiki.create', {
            'name': 'Field journal', 'purpose': purpose, 'keeper_id': keeper,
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
