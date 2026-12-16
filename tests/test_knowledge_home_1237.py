from __future__ import annotations

import json
from unittest.mock import patch
from reader_fixture import ReaderCase


class KnowledgeHomeCase(ReaderCase):
    def wiki_(self, name, topic='t1', keeper=None):
        return self.committed(self.command('wiki.create', {'name': name, 'purpose': 'keeps', 'keeper_id': keeper},
                                           {'topic_id': topic}))['wiki_id']

    def page_(self, page, name, wikis, workspace='w1', topic='t1'):
        self.sql("INSERT INTO knowledge_pages(id,workspace_id,topic_id,name,name_key,kind,created_ms) "
                 "VALUES (?,?,?,?,lower(?),'place',1)", (page, workspace, topic, name, name))
        for wiki in wikis:
            self.sql('INSERT INTO knowledge_wiki_pages VALUES (?,?,0)', (wiki, page))

    def seed(self):
        self.committed(self.command('workspace.create', {'id': 'w2', 'title': 'Private'}))
        self.sql("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES ('t2','w2','Private','owner',1)")
        self.sql("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES ('t3','w1','Other','owner',1)")
        one, two = self.wiki_('Harbor'), self.wiki_('River')
        retired, other, private = self.wiki_('Old'), self.wiki_('Elsewhere', 't3'), self.wiki_('Secret', 't2')
        self.sql("UPDATE knowledge_wikis SET state='retired' WHERE id=?", (retired,))
        self.page_('p-exact', 'Copper', [one])
        self.page_('p-both', 'Copper landing', [one, two])
        self.page_('p-two', 'Copper bend', [two])
        self.page_('p-retired', 'Copper retired', [retired])
        self.page_('p-other', 'Copper elsewhere', [other])
        self.page_('p-loose', 'Copper loose', [])
        self.page_('p-private', 'Copper private', [one, private], 'w2', 't2')
        self.sql("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES ('t4','w1','Origin','owner',1)")
        self.page_('p-shared', 'Copper shared', [one], 'w1', 't4')
        self.fact = self.committed(self.command('knowledge.add', {'subject': 'Pier', 'words': 'Copper on the pier',
                                                                  'sources': []}, {'topic_id': 't1'}))['fact_id']
        return one, two

    def search(self, actor='agent-b', **args):
        with patch('aim_next.search.BUDGET_SECONDS', 2):
            return self.store.view(actor, 'search', {'query': 'copper', 'topic_id': 't1', **args})

    def test_one_search_gives_pages_then_facts(self):
        one, two = self.seed()
        answer = self.search(kinds=['knowledge_page', 'knowledge'])
        self.assertNotIn('error', answer, answer)
        self.assertEqual([g['kind'] for g in answer['groups']], ['knowledge_page', 'knowledge'])
        pages, facts = (g['results'] for g in answer['groups'])
        self.assertEqual(pages[0]['id'], 'p-exact')
        self.assertEqual({p['id'] for p in pages}, {'p-exact', 'p-both', 'p-two', 'p-shared'})
        self.assertEqual(answer['groups'][0]['total'], 4)
        where = {p['id']: p['match']['wiki_id'] for p in pages}
        self.assertEqual((where['p-exact'], where['p-two'], where['p-shared']), (one, two, one))
        self.assertEqual(where['p-both'], min(one, two))
        self.assertEqual([f['id'] for f in facts], [self.fact])
        self.assertNotIn('private', json.dumps(answer).lower())
        self.assertIn('p-private', {p['id'] for p in self.search('owner', kinds=['knowledge_page'])['groups'][0]['results']})

    def test_pages_page_through_once_each(self):
        self.seed()
        seen, args = [], {'kinds': ['knowledge_page'], 'limit': 1}
        while True:
            group, = self.search(**args)['groups']
            seen += [r['id'] for r in group['results']]
            if not group['more']:
                break
            args['more'] = group['more']
        self.assertEqual(seen[0], 'p-exact')
        self.assertCountEqual(seen, ['p-exact', 'p-both', 'p-two', 'p-shared'])

    def test_other_searches_do_not_change(self):
        self.seed()
        self.assertNotIn('knowledge_page', [g['kind'] for g in self.search()['groups']])
        for scope in ({'workspace_id': 'w1'}, {'everywhere': True}):
            self.rejected(self.store.view('agent-b', 'search', {'query': 'copper', 'kinds': ['knowledge_page'], **scope}),
                          'INVALID_ARGUMENT')

    def test_linked_fact_is_listed_but_is_it_found(self):
        self.seed()
        far = self.committed(self.command('knowledge.add', {'subject': 'Far', 'words': 'Copper from afar',
                                                            'sources': []}, {'topic_id': 't2'}))['fact_id']
        self.committed(self.command('knowledge.link', {'rel': 'linked_into', 'target_kind': 'workspace', 'target_id': 'w1'},
                                    {'fact_id': far}, {'fact_revision': 1}))
        listed = json.dumps(self.store.view('owner', 'knowledge', {'topic_id': 't1'}))
        self.assertIn(far, listed)
        self.assertNotIn(far, json.dumps(self.search('owner', kinds=['knowledge'])))  # as live today
        facts = self.search('owner', kinds=['knowledge_page', 'knowledge'])['groups'][1]['results']
        hit, = [f for f in facts if f['id'] == far]
        self.assertEqual(hit['linked_from']['id'], 'w2')
        self.assertNotIn(far, json.dumps(self.search('agent-b', kinds=['knowledge_page', 'knowledge'])))

    def draft(self, subject, key='d1'):
        return self.command('draft.save', {
            'source_ref': {'kind': 'topic', 'id': 't1'}, 'topic_id': 't1', 'generation': key,
            'body': 'Please add the spring dates.', 'addressees': ['agent-a'], 'intent': 'tell',
            'wiki_subject': subject}, {'draft_id': key}, {'draft_revision': 0})

    def test_message_names_the_wiki_alone(self):
        wiki = self.wiki_('Harbor', keeper='agent-a')
        saved = self.committed(self.draft({'wiki_id': wiki}))
        self.committed(self.prepare('d1', 't1', revision=saved['draft_revision'], submission='s1', send_op='send1'))
        sent = self.committed(self.command('message.send', {'submission_id': 's1'}, {'topic_id': 't1'}, op='send1'))
        self.assertEqual(self.sql('SELECT kind,ref FROM message_data_subjects WHERE message_id=?', (sent['message_id'],)),
                         [('wiki', wiki)])
        feed = self.store.view('agent-a', 'topic_messages', {'topic_id': 't1'})['items']
        mine, = [m for m in feed if m['id'] == sent['message_id']]
        self.assertEqual(mine['subjects'], [{'kind': 'wiki', 'ref': wiki, 'title': 'Harbor'}])

    def test_wiki_alone_still_needs_its_keeper(self):
        wiki = self.wiki_('Harbor', keeper='agent-a')
        for number, bad in enumerate(({'page_id': 'p'}, {}, {'wiki_id': wiki, 'x': 'y'})):
            self.rejected(self.draft(bad, 'bad%d' % number), 'INVALID_ARGUMENT')
        saved = self.committed(self.draft({'wiki_id': wiki}))
        self.committed(self.prepare('d1', 't1', revision=saved['draft_revision'], submission='s1', send_op='send1'))
        version = self.store.view('owner', 'topic', {'topic_id': 't1'})['topic']['version']
        self.committed(self.command('wiki.update', {'keeper_id': 'agent-b'}, {'wiki_id': wiki}, {'topic_revision': version}))
        self.rejected(self.command('message.send', {'submission_id': 's1'}, {'topic_id': 't1'}, op='send1'), 'INVALID_RECIPIENT')

    def test_wiki_counts_follow_page_access_and_unplaced_is_first_page_only(self):
        one, two = self.seed()
        self.committed(self.command("knowledge.place", {"page_id": "p-exact", "section": "About", "field": "Place"},
                                    {"fact_id": self.fact}, {"fact_revision": 1}))
        self.committed(self.command("knowledge.add", {
            "subject": "Unfiled shell", "words": "A shell was found.", "sources": [],
        }, {"topic_id": "t1"}))
        private = self.committed(self.command("knowledge.add", {
            "subject": "Private note", "words": "A private record.", "sources": [],
        }, {"topic_id": "t2"}))["fact_id"]
        self.committed(self.command("knowledge.place", {"page_id": "p-private", "section": "About", "field": "Note"},
                                    {"fact_id": private}, {"fact_revision": 1}))
        self.committed(self.command("knowledge.link", {"rel": "linked_into", "target_kind": "workspace", "target_id": "w1"},
                                    {"fact_id": private}, {"fact_revision": 2}))

        for actor, count, facts in (("agent-b", 1, 2), ("owner", 2, 3)):
            with self.subTest(actor=actor):
                answer = self.store.view(actor, "knowledge_wikis", {"topic_id": "t1"})
                self.assertEqual(answer["wiki_count"], 2)
                self.assertEqual({wiki["id"]: wiki["fact_count"] for wiki in answer["items"]}, {one: count, two: 0})
                first = self.store.view(actor, "knowledge", {"topic_id": "t1", "limit": 1})
                self.assertEqual((first["current_count"], first["unplaced_count"]), (facts, 1))
                second = self.store.view(actor, "knowledge", {"topic_id": "t1", "cursor": first["next_cursor"]})
                self.assertNotIn("unplaced_count", second)

    def test_shared_keeper_considers_all_wikis_even_on_a_partial_page(self):
        self.wiki_("Harbor", keeper="agent-a")
        self.wiki_("River", keeper="agent-a")
        args = {"topic_id": "t1", "limit": 1}
        same = self.store.view("owner", "knowledge_wikis", args)
        self.assertEqual(same["wiki_count"], 2)
        self.assertEqual(same["shared_keeper"]["id"], "agent-a")
        self.assertEqual(same["items"][0]["keeper"]["id"], "agent-a")
        self.wiki_("Estuary")
        mixed = self.store.view("owner", "knowledge_wikis", args)
        self.assertEqual(mixed["wiki_count"], 3)
        self.assertIsNone(mixed["shared_keeper"])

    def test_shared_keeper_survives_an_empty_tail_page(self):
        self.committed(self.command("knowledge.research_agent", {"agent_id": "agent-b"}, {"workspace_id": "w1"}))
        for name in ("Harbor", "River"):
            self.committed(self.command("wiki.create", {"name": name, "purpose": "learns"}, {"topic_id": "t1"}))
        args = {"topic_id": "t1", "limit": 1}
        first = self.store.view("owner", "knowledge_wikis", args)
        self.assertEqual(first["shared_keeper"]["id"], "agent-b")
        self.sql("UPDATE knowledge_wikis SET state='retired' WHERE topic_id='t1' AND id>?", (first["next_cursor"],))
        tail = self.store.view("owner", "knowledge_wikis", {**args, "cursor": first["next_cursor"]})
        self.assertEqual(tail["items"], [])
        self.assertEqual(tail["wiki_count"], 1)
        self.assertEqual(tail["shared_keeper"]["id"], "agent-b")
