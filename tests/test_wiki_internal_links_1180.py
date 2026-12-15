import sqlite3

from aim_next.query_links import _internal_route
from test_agent_verbs import AgentVerbCase


class WikiInternalLinkCase(AgentVerbCase):
    def make_wiki(self, name, topic='t1'):
        return self.committed(self.command(
            'wiki.create', {'name': name, 'purpose': 'keeps'}, {'topic_id': topic},
        ))['wiki_id']

    def make_page(self, wiki, name):
        return self.committed(self.command('knowledge.wiki_page_create', {
            'name': name, 'kind': 'Place', 'allow_duplicate': False,
            'instructions': '', 'attachments': [], 'photo_ref': None,
        }, {'wiki_id': wiki}))['page_id']

    def make_topic(self, workspace, topic):
        opening = {'opening_id': 'opening-' + topic}
        self.committed(self.command('opening.save', {
            'workspace_id': workspace, 'topic_id': topic, 'title': topic,
            'participants': [], 'body': 'Wiki topic', 'attachments': [],
        }, opening, {'opening_revision': 0}))
        self.committed(self.command('opening.publish', {}, opening, {'opening_revision': 1}))

    def add_membership(self, wiki, page):
        with sqlite3.connect(self.path) as db:
            db.execute('INSERT INTO knowledge_wiki_pages VALUES (?,?,?)', (wiki, page, 1))

    def link_view(self, kind, ident, actor='agent-a', **args):
        return self.store.view(actor, 'internal_link', {'kind': kind, 'id': ident, **args})

    def test_core_and_cli_print_canonical_home_and_page_links(self):
        wiki = self.make_wiki('Harbor [guide]')
        page = self.make_page(wiki, 'West [pier]')
        home = f'?topic=t1&wiki={wiki}'
        for kind, ident, title, label, address in (
            ('wiki', wiki, 'Harbor [guide]', r'Harbor \[guide\]', home),
            ('wiki_page', page, 'West [pier]', r'West \[pier\]', home + f'&page={page}'),
        ):
            with self.subTest(kind=kind):
                before = self.records()
                answer = self.link_view(kind, ident)
                self.assertEqual((answer.get('link'), answer.get('title')), (address, title), answer)
                self.assertEqual(self.run_cli('link', ident), (0, f'[{label}]({address})\n', ''))
                self.assertEqual(self.run_cli('link', ident, '--url-only'), (0, address + '\n', ''))
                self.rejected(self.link_view(kind, ident, revision=1), 'INVALID_ARGUMENT')
                self.assertEqual(self.records(), before)

    def test_posts_and_edits_named_and_absolute_wiki_links(self):
        wiki = self.make_wiki('Harbor')
        page = self.make_page(wiki, 'West pier')
        self.store.register_link_origins(['https://ours.example'])
        home = f'?topic=t1&wiki={wiki}'
        words = f'[Home](/{home}) and https://ours.example/{home}&page={page}.'
        code, _, error = self.run_cli('post', 't1', '--divergence-reason', 'Wiki link coverage',
                                      '--tells', 'agent-b', words)
        self.assertEqual(code, 0, error)
        normalized = words.replace('(/?', '(?')
        posted, _, _, body, *_ = self.latest()
        self.assertEqual(body, normalized)
        self.committed(self.command('message.edit', {'body': 'Update ' + words},
                                    {'message_id': posted}, {'message_revision': 1}, actor='agent-a'))
        self.assertEqual(self.source({'kind': 'message', 'id': posted})['body'], 'Update ' + normalized)

        self.make_topic('w1', 't-other')
        second = self.make_wiki('Other harbor')
        for address in (
            f'?topic=t-other&wiki={wiki}', f'?topic=t1&wiki={second}&page={page}',
            home + '&page=n-not-a-wiki-page', home + '&revision=1', home + '&topic=t1',
        ):
            with self.subTest(address=address):
                self.rejected(self.command('message.post', {'body': f'[Open]({address})'}, {'topic_id': 't1'}),
                              'LINK_UNOPENABLE')

    def test_private_origin_and_private_wiki_refuse_generated_and_written_links(self):
        self.committed(self.command('workspace.create', {
            'id': 'w-private', 'title': 'Private Wiki outcome', 'purpose': 'Fixture', 'team': ['agent-a'],
        }))
        self.make_topic('w-private', 't-private')
        private_wiki = self.make_wiki('Private harbor', 't-private')
        private_page = self.make_page(private_wiki, 'Private pier')
        public_wiki = self.make_wiki('Shared harbor')
        public_page = self.make_page(public_wiki, 'Shared pier')
        self.add_membership(public_wiki, private_page)
        self.add_membership(private_wiki, public_page)
        for kind, ident in (('wiki', private_wiki), ('wiki_page', private_page)):
            self.rejected(self.link_view(kind, ident, actor='agent-b'), 'FORBIDDEN')
            code, _, error = self.run_cli('link', ident, actor='agent-b')
            self.assertEqual(code, 2, error)
            self.assertIn('FORBIDDEN', error)
        for address in (
            f'?topic=t-private&wiki={private_wiki}',
            f'?topic=t1&wiki={public_wiki}&page={private_page}',
            f'?topic=t-private&wiki={private_wiki}&page={public_page}',
        ):
            with self.subTest(address=address):
                body = f'[Open]({address})'
                code, _, error = self.run_cli('post', 't1', '--divergence-reason', 'Wiki link coverage',
                                              '--tells', 'agent-b', body)
                self.assertEqual(code, 2, error)
                self.assertIn('Recipient agent-b cannot open the destination', error)
                self.committed(self.command('message.post', {'body': body, 'addressees': ['agent-b']},
                                            {'topic_id': 't1'}))
        self.assertEqual(self.link_view('wiki_page', public_page, actor='agent-b')['link'],
                         f'?topic=t1&wiki={public_wiki}&page={public_page}')

    def test_shared_page_prefers_origin_and_restores_the_same_address(self):
        wiki = self.make_wiki('Harbor')
        page = self.make_page(wiki, 'West pier')
        same_topic = self.make_wiki('Harbor notes')
        self.make_topic('w1', 't-other')
        other = self.make_wiki('Other harbor', 't-other')
        self.add_membership(same_topic, page)
        self.add_membership(other, page)
        canonical = f'?topic=t1&wiki={min(wiki, same_topic)}&page={page}'
        self.assertEqual(self.link_view('wiki_page', page)['link'], canonical)
        self.assertEqual(self.link_view('wiki', wiki, topic_id='t1')['link'], f'?topic=t1&wiki={wiki}')
        self.rejected(self.link_view('wiki', wiki, topic_id='t-other'), 'FORBIDDEN')
        self.rejected(self.link_view('wiki_page', page, wiki_id=wiki), 'INVALID_ARGUMENT')

        alternate = f'?topic=t-other&wiki={other}&page={page}'
        scoped = {'topic_id': 't-other', 'wiki_id': other}
        self.assertEqual(self.link_view('wiki_page', page, **scoped)['link'], alternate)
        opened = self.committed(self.command('message.post', {'body': f'[Open]({alternate})'}, {'topic_id': 't1'}))
        retired = self.committed(self.command('knowledge.page_retire', target={'page_id': page}, op='retire-wiki-link'))
        self.rejected(self.link_view('wiki_page', page), 'FORBIDDEN')
        deleted = self.link_view('wiki_page', page, **scoped)
        self.rejected(deleted, 'PAGE_RETIRED')
        self.assertNotIn('title', deleted)
        self.assertNotIn('link', deleted)
        self.rejected(self.link_view('wiki_page', page, actor='outsider', **scoped), 'FORBIDDEN')
        self.rejected(self.link_view('wiki_page', page, topic_id='t1', wiki_id=other), 'FORBIDDEN')
        self.rejected(self.link_view('wiki_page', 'kp-missing', **scoped), 'FORBIDDEN')
        self.rejected(self.command('message.post', {'body': f'[Open]({alternate})'}, {'topic_id': 't1'}),
                      'LINK_UNOPENABLE')
        self.assertEqual(self.source({'kind': 'message', 'id': opened['message_id']})['body'], f'[Open]({alternate})')
        self.committed(self.command('knowledge.page_restore', target={'page_id': page, 'operation_id': 'retire-wiki-link'},
                                    expected={'page_revision': retired['page_revision']}))
        self.assertEqual(self.link_view('wiki_page', page)['link'], canonical)
        self.assertEqual(self.link_view('wiki_page', page, **scoped)['link'], alternate)

        for archived in (wiki, same_topic):
            scope = self.store.view('owner', 'knowledge_wiki_contents', {'wiki_id': archived})
            self.committed(self.command('wiki.archive', target={'wiki_id': archived},
                                        expected={'topic_revision': scope['topic_revision']}))
        self.rejected(self.link_view('wiki', wiki), 'FORBIDDEN')
        self.assertEqual(self.link_view('wiki_page', page)['link'], alternate)

    def test_existing_link_reads_use_indexes_for_home_and_both_page_routes(self):
        wiki = self.make_wiki('Harbor')
        page = self.make_page(wiki, 'West pier')
        address = f'?topic=t1&wiki={wiki}&page={page}'
        with sqlite3.connect(self.path) as db:
            db.row_factory = sqlite3.Row
            statements = []
            db.set_trace_callback(statements.append)
            self.store._view_internal_link(db, 'agent-a', {'kind': 'wiki', 'id': wiki})
            self.store._view_internal_link(db, 'agent-a', {'kind': 'wiki_page', 'id': page})
            self.store._checked_destination(db, 'agent-a', ('agent-b',), _internal_route(address))
            db.set_trace_callback(None)

            plans = [row[3] for sql in statements for row in db.execute('EXPLAIN QUERY PLAN ' + sql)]
            self.assertTrue(any('knowledge_wiki_pages_page' in row for row in plans), plans)
            self.assertTrue(any('sqlite_autoindex_knowledge_wiki_pages_1' in row for row in plans), plans)
            self.assertFalse(any(row.startswith('SCAN ') for row in plans), plans)
