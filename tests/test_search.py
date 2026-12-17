from __future__ import annotations

import http.client
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import threading
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlparse

from aim_next import store
from aim_next.dossier_tags import shown_tags
from aim_next.migrations import STEPS, migrate
from aim_next.profile import write_profile
from aim_next.search_index import SEARCH_UP
from aim_next.search_tags import tagged_candidates, word_suggestion
from aim_next.server import create_server
from reader_fixture import ReaderCase
from tests.historical_fixture import pre_delegation_message_rows, untimed_operation_fixture


ROOT = Path(__file__).resolve().parents[1]


class SearchCase(ReaderCase):
    def post(self, body, operation=None, **args):
        return self.committed(self.command('message.post', {'body': body, **args},
                                           target={'topic_id': 't1'}, op=operation))['message_id']

    def query(self, words, actor='owner', kinds=('dossier',), **options):
        result = self.store.view(actor, 'search', {'query': words, 'kinds': list(kinds), **options})
        self.assertNotIn('error', result, result)
        return result

    def group(self, words, actor='owner', kind='dossier', **options):
        return self.query(words, actor, (kind,), **options)['groups'][0]

    def tag(self, root, name, actor='owner'):
        self.committed(self.command('stack.tag', {'name': name, 'applied': True},
                                    target={'message_id': root}, expected={'tag_revision': 0}, actor=actor))

    def test_pencil_destinations_prioritize_current_and_recent_postable_topics(self):
        target = {"workspace_id": "w1"}
        version = self.store.view("owner", "workspace", target)["workspace"]["version"]
        self.committed(self.command("workspace.coordinator_set", {"actor_id": "agent-a"},
                                    target=target, expected={"workspace_revision": version}))
        self.committed(self.save_draft("another", {"kind": "new_topic", "id": "another", "workspace_id": "w1"},
                                       "t2", "Opening", opening={"workspace_id": "w1", "title": "Topic again"}))
        self.committed(self.prepare("another", "t2", submission="another", send_op="another-post"))
        self.committed(self.command("topic.create_and_send", {"submission_id": "another"},
                                    target={"topic_id": "t2"}, op="another-post"))
        self.post("An older topic's new activity")
        query = {"query": "Topic", "post_destinations": True, "limit": 1}

        def first(actor="owner", **args):
            result = self.store.view(actor, "search", {**query, **args})
            self.assertNotIn("error", result, result)
            return [row["topicId"] for row in result["destinations"]]

        self.assertEqual(first(), ["t1"])
        self.assertEqual(first(current_topic_id="t2"), ["t2"])
        self.assertEqual(first(actor="outsider"), [])
        topic = self.store.view("owner", "topic", {"topic_id": "t2"})["topic"]
        self.committed(self.command("topic.update", {"archived": True}, target={"topic_id": "t2"},
                                    expected={"topic_revision": topic["version"]}))
        self.assertEqual(first(current_topic_id="t2"), ["t1"])

    def test_pencil_short_titles_ignore_message_index_and_rank_word_starts(self):
        with sqlite3.connect(self.path) as db:
            db.executemany("INSERT INTO messages(id,topic_id,author_id,body,attachments,quotes,addressees,operation_id)"
                           " VALUES (?,'t1','owner','Report review','[]','[]','[]',?)",
                           ((f"report-{i}", f"report-op-{i}") for i in range(30001)))
            self.assertGreater(db.execute("SELECT count(*) FROM search_fts WHERE search_fts MATCH 're*'").fetchone()[0], 30000)
            db.executemany("INSERT INTO topics(id, workspace_id, title, creator_id, version, activity_ms, state) "
                           "VALUES (?, 'w1', ?, ?, 1, ?, ?)", [
                ("recent", "Readings", "owner", 20, "active"),
                ("word", "Daily—Review", "owner", 10, "active"),
                ("inside", "Spreadsheet", "owner", 40, "active"),
                ("build", "Release", "agent-a", 80, "active"),
                ("done", "Reports", "owner", 100, "done"),
                ("accent", "École", "owner", 10, "active"),
            ])
            db.execute("INSERT INTO pipelines VALUES ('w1',1,'Build','item','items',1,0,'{}',1)")
            db.executemany("INSERT INTO pipeline_pieces (id, workspace_id, kind, topic_id, version) "
                           "VALUES (?, 'w1', 'piece', ?, 1)", [('p1', 'build'), ('p2', 'word')])

        def matches(words, **extra):
            result = self.store.view('owner', 'search', {'query': words, 'post_destinations': True, **extra})
            self.assertFalse(result['partial'], result)
            return [row['topicId'] for row in result['destinations']]

        # A common letter used to compete with every matching message for the FTS budget.
        with patch('aim_next.search.BUDGET_SECONDS', 0):
            for query in ('R', 're', 'RE'):
                self.assertEqual(matches(query), ['recent', 'word', 'inside', 'build', 'done'])
            self.assertEqual(matches('re', current_topic_id='done', limit=2), ['done', 'recent'])
            self.assertEqual(matches('é'), ['accent'])
            self.assertEqual(matches('e\u0301'), ['accent'])
            self.assertEqual(matches('pread'), ['inside'])

    def test_pencil_short_prefix_only_ranks_recent_titles_when_the_top_page_is_settled(self):
        from aim_next.invite import name_key
        with sqlite3.connect(self.path) as db:
            db.executemany("INSERT INTO topics(id, workspace_id, title, creator_id, version, activity_ms, state) "
                           "VALUES (?, 'w1', ?, 'owner', 1, ?, 'active')",
                           ((f"recent-{i:04}", f"Review notes {i}", i) for i in range(2000)))
            db.execute("UPDATE topics SET title='Earlier Review', state='done' WHERE id='recent-0000'")

        def matches(words, **extra):
            answer = self.store.view('owner', 'search', {'query': words, 'post_destinations': True, **extra})
            self.assertFalse(answer['partial'])
            return [row['topicId'] for row in answer['destinations']]

        for words in ('r', 're'):
            with patch('aim_next.search.name_key', wraps=name_key) as normalize:
                self.assertEqual(matches(words, current_topic_id='recent-0000', limit=3),
                                 ['recent-0000', 'recent-1999', 'recent-1998'])
                self.assertLess(normalize.call_count, 500, 'A full page of top-ranked matches can stop early')

        # A full page containing lower-ranked matches cannot stop early. The
        # older word starts still beat recent substrings and done topics.
        self.sql("UPDATE topics SET title='Spreadsheet' WHERE id LIKE 'recent-%' AND activity_ms>10")
        self.assertEqual(matches('re', limit=3), ['recent-0010', 'recent-0009', 'recent-0008'])
        self.sql("UPDATE topics SET title='École' WHERE id='recent-0001'")
        self.assertEqual(matches('e\u0301', limit=1), ['recent-0001'])
        self.assertEqual(matches('absent'), [])

    def test_pencil_destination_eligibility_for_topics_and_conversations(self):
        def matches(actor='owner'):
            result = self.store.view(actor, 'search', {'query': 't', 'post_destinations': True})
            self.assertFalse(result['partial'], result)
            return {(row['kind'], row['topicId']) for row in result['destinations']}

        conversation, = self.sql("SELECT id FROM topics WHERE workspace_id='w1' AND kind='conversation'")[0]
        both = {('topic', 't1'), ('outcome', conversation)}
        self.assertEqual(matches(), both)
        self.assertEqual(matches('outsider'), set())
        self.participation('other-reader', True)
        self.assertEqual(matches('other-reader'), {('topic', 't1')})
        self.sql("UPDATE topics SET replaced_by=? WHERE id='t1'", (conversation,))
        self.assertEqual(matches(), {('outcome', conversation)})
        self.sql("UPDATE topics SET replaced_by=NULL WHERE id='t1'")
        self.sql("UPDATE workspaces SET coordinator_id=NULL WHERE id='w1'")
        self.assertEqual(matches(), {('topic', 't1')})
        self.sql("UPDATE workspaces SET coordinator_id='agent-a' WHERE id='w1'")
        self.sql("INSERT INTO outcome_ends (workspace_id, seq, state, set_by, set_ms) VALUES ('w1',1,'archived','owner',1)")
        self.assertEqual(matches(), set())
        self.sql("INSERT INTO outcome_ends (workspace_id, seq, state, set_by, set_ms) VALUES ('w1',2,'open','owner',2)")
        self.assertEqual(matches(), both)
        self.sql("INSERT INTO outcome_reached (workspace_id, words, reached_by, reached_ms) VALUES ('w1','Done','owner',3)")
        self.assertEqual(matches(), set())

    def test_pencil_post_checks_destination_and_audience_and_keeps_draft(self):
        topic = {"topic_id": "t1"}
        source = {"kind": "topic", "id": "t1"}
        destination = {"kind": "topic", "workspaceId": "w1", "topicId": "t1", "outcome": "Outcome", "topic": "Topic"}
        writing = "@agent-a Can you read this?"
        self.committed(self.save_draft("pencil-draft", source, "t1", writing, pencil_destination=destination))
        self.rejected(self.prepare("pencil-draft", "t1"), "INVALID_ARGUMENT")
        fence = {"open_destination": "topic", "pencil_draft": {"id": "pencil-draft", "generation": "gA", "revision": 1}}
        self.rejected(self.command("message.post", {"body": writing}, target=topic, expected=fence),
                      "DESTINATION_AUDIENCE_CHANGED")

        def archive(on):
            version = self.store.view("owner", "topic", topic)["topic"]["version"]
            self.committed(self.command("topic.update", {"archived": on}, target=topic,
                                        expected={"topic_revision": version}))

        post = {"body": writing, "addressees": ["agent-a"], "intent": "ask"}
        archive(True)
        blocked = self.command("message.post", post, target=topic, expected=fence)
        self.rejected(blocked, "DESTINATION_UNAVAILABLE")
        self.assertEqual(self.sql("SELECT body FROM messages WHERE body=?", (writing,)), [])
        draft = self.store.view("owner", "editor_state", {"source_ref": source, **topic})["draft"]
        self.assertEqual((draft["body"], draft["pencil_destination"]), (writing, destination))
        archive(False)
        reply = self.committed(self.command("message.post", post, target=topic, expected=fence))
        self.assertEqual(self.sql("SELECT reply_to,body FROM messages WHERE id=?", (reply["message_id"],)), [(None, writing)])
        self.rejected(self.command("message.post", post, target=topic, expected=fence), "PENCIL_DRAFT_CHANGED")
        self.assertEqual(self.sql("SELECT count(*) FROM messages WHERE body=?", (writing,)), [(1,)])

    def test_tag_search_finds_words_in_a_tagged_dossier_and_keeps_tags_personal(self):
        root = self.post('Greenhouse notes')
        hit = self.post('Perennial violet', reply_to=root)
        untagged = self.post('Perennial violet')
        self.tag(root, 'Seed orders')
        self.participation('other-reader', True)
        self.tag(untagged, 'Seed orders', 'other-reader')
        group = self.group('tag:"SEED   ORDERS" perennial vio')
        self.assertEqual([row['id'] for row in group['results']], [root])
        self.assertEqual(group['results'][0]['match']['message_id'], hit)
        self.assertEqual([row['id'] for row in self.group('tag:"seed orders"')['results']], [root])
        self.assertEqual([row['id'] for row in self.group('tag:"seed orders"', 'other-reader', topic_id='t1')['results']],
                         [untagged])
        self.assertEqual(self.group('tag:"seed orders" greenhouse', 'other-reader', topic_id='t1')['total'], 0)
        refused = self.store.view('agent-a', 'search', {'query': 'tag:"Seed orders"', 'topic_id': 't1'})
        self.assertEqual(refused['error']['code'], 'FORBIDDEN')

    def test_dossier_results_project_only_the_readers_tags_on_each_page(self):
        tagged = self.post('Greenhouse inspection')
        matched_reply = self.post('Greenhouse invoice', reply_to=tagged)
        untagged = self.post('Greenhouse schedule')
        self.participation('other-reader', True)
        for name in ('Summer', 'Glass panes', 'Inspection'):
            self.tag(tagged, name)
        self.tag(tagged, 'Private roster', 'other-reader')

        with patch('aim_next.search.shown_tags', wraps=shown_tags) as project:
            first = self.group('greenhouse', topic_id='t1', limit=1)
            project.assert_called_once()
            self.assertEqual(project.call_args.args[1:], ('owner', [untagged]))
        self.assertEqual(first['total'], 2)
        self.assertNotIn('tags', first['results'][0])
        second = self.group('greenhouse', topic_id='t1', limit=1, more=first['more'])
        row = second['results'][0]
        self.assertEqual((row['id'], row['match']['message_id']), (tagged, matched_reply))
        self.assertEqual((row['tags'], row['more_tags']), (['Glass panes', 'Inspection'], 1))
        self.assertIsNone(second['more'])

        other = self.group('greenhouse', 'other-reader', topic_id='t1')['results'][1]
        self.assertEqual((other['tags'], other['more_tags']), (['Private roster'], 0))
        agent = self.group('greenhouse', 'agent-a', topic_id='t1')['results'][1]
        self.assertNotIn('tags', agent)
        self.assertEqual(self.group('inspection', 'other-reader', topic_id='t1')['total'], 1)
        self.assertEqual(self.group('summer', topic_id='t1')['total'], 0)

    def test_tag_search_excludes_trash_and_signals_a_bounded_candidate_set(self):
        tagged = [self.post('Perennial violet') for _ in range(4)]
        for root in tagged:
            self.tag(root, 'Garden')
        self.committed(self.command('stack.trash', {'trashed': True}, target={'message_id': tagged[0]},
                                    expected={'trash_revision': 0}))
        self.assertEqual({row['id'] for row in self.group('tag:garden')['results']}, set(tagged[1:]))
        with patch('aim_next.search.MAX_MATCH_ROWS', 2):
            bounded = self.query('tag:garden perennial', topic_id='t1')
        self.assertTrue(bounded['partial'])
        group = bounded['groups'][0]
        self.assertIsNone(group['total'])
        self.assertIsNone(group['more'])
        self.assertEqual(len(group['results']), 2)

    def test_tag_only_results_have_distinct_current_unmarked_opening_words(self):
        peas = self.post('Sow peas')
        bulbs = self.post('Order flower bulbs')
        for identity in (peas, bulbs):
            self.tag(identity, 'Garden')
        self.committed(self.command('message.edit', {'body': 'Plant peas ' + 'x' * 200},
                                    target={'message_id': peas}, expected={'message_revision': 1}))
        rows = {row['id']: row for row in self.group('tag:garden')['results']}
        self.assertEqual(rows[bulbs]['excerpt'], 'Order flower bulbs')
        self.assertEqual(rows[peas]['excerpt'], ('Plant peas ' + 'x' * 200)[:160])
        self.assertTrue(all((row['match']['start'], row['match']['end']) == (0, 0) for row in rows.values()))
        self.committed(self.command('message.retract', target={'message_id': bulbs}))
        rows = self.group('tag:garden')['results']
        self.assertTrue(all('Order flower bulbs' not in row['excerpt'] for row in rows))

    def test_tag_search_matches_joined_words_and_retains_archived_dossiers(self):
        root = self.post('Spring orders')
        joined = self.post('Celestial bluebell')
        self.tag(root, 'Garden')
        self.committed(self.command('stack.join', {'into': root}, target={'message_id': joined},
                                    expected={'join_revision': 0}))
        seq = self.sql('SELECT seq FROM messages WHERE id=?', (joined,))[0][0]
        self.committed(self.command('stack.aside', {'through': seq}, target={'message_id': root},
                                    expected={'aside_revision': 0}))
        archived = self.group('tag:Garden "celestial bluebell"', kind='archived', workspace_id='w1')
        self.assertEqual([(row['id'], row['match']['message_id'], row['archived'])
                          for row in archived['results']], [(root, joined, True)])
        self.assertEqual(self.group('tag:Garden', kind='page', workspace_id='w1')['total'], 0)
        across = self.group('tag:Garden', everywhere=True)
        self.assertEqual([row['id'] for row in across['results']], [root])

    def test_tag_suggestions_are_bounded_counted_and_reader_owned(self):
        root = self.post('Spring orders')
        for i in range(10):
            self.tag(root, f'Garden {i}')
        reply = self.query('tag:', workspace_id='w1')
        suggestions = reply['tag_suggestions']
        self.assertEqual(len(suggestions), 11)
        self.assertEqual([(r['name'], r['place']) for r in suggestions[8:]],
                         [('Starred', True), ('Archived', True), ('Trash', True)])
        self.assertTrue(all(r['name'].startswith('Garden ') and r['count'] == 1
                            for r in suggestions[:8]))
        self.participation('other-reader', True)
        reply = self.query('tag:', 'other-reader', topic_id='t1')
        self.assertEqual(reply['tag_suggestions'], suggestions[8:])
        refused = self.store.view('agent-a', 'search', {'query': 'tag:', 'topic_id': 't1'})
        self.assertEqual(refused['error']['code'], 'FORBIDDEN')

    def test_word_search_offers_one_personal_tag_and_keeps_its_word_results(self):
        tagged = self.post('Routine greenhouse jobs')
        word = self.post('Seed orders arrived')
        self.participation('other-reader', True)
        with patch('aim_next.dossier_tags._now_ms', return_value=100):
            self.tag(tagged, 'Seed')
            self.tag(tagged, 'Seed orders')
        with patch('aim_next.dossier_tags._now_ms', return_value=200):
            self.tag(word, 'Seed stock')
        self.tag(word, 'Private seed list', 'other-reader')

        exact = self.query('sEEd', workspace_id='w1')
        self.assertEqual(exact['tag_suggestion'], {'name': 'Seed', 'count': 1})
        self.assertEqual([row['id'] for row in exact['groups'][0]['results']], [word])
        self.assertEqual(self.query('se', topic_id='t1')['tag_suggestion'], {'name': 'Seed stock', 'count': 1})
        self.assertEqual(self.query(' seed   or  ', everywhere=True)['tag_suggestion'], {'name': 'Seed orders', 'count': 1})
        self.assertNotIn('tag_suggestion', self.query('seed', 'other-reader', topic_id='t1'))
        self.assertNotIn('tag_suggestion', self.query('seed', 'agent-a', topic_id='t1'))
        self.assertNotIn('tag_suggestion', self.query('tag:seed', workspace_id='w1'))

    def test_place_filters_keep_current_private_stars_archived_and_trash_separate(self):
        archived = self.post('Archive greenhouse')
        trash = self.post('Trash greenhouse')
        star = self.post('Star greenhouse')
        reply = self.post('Seed plan', reply_to=star)
        self.post('Another greenhouse')
        seq = self.sql('SELECT seq FROM messages WHERE id=?', (archived,))[0][0]
        self.committed(self.command('stack.aside', {'through': seq}, target={'message_id': archived},
                                    expected={'aside_revision': 0}))
        self.committed(self.command('stack.trash', {'trashed': True}, target={'message_id': trash},
                                    expected={'trash_revision': 0}))
        self.committed(self.command('message.star', {'starred': True}, target={'message_id': reply},
                                    expected={'star_revision': 0}))
        for query, identity in (
                ('tag:archive', archived), ('tag:archived greenhouse', archived),
                ('tag:trash', trash), ('tag:trash greenhouse', trash),
                ('tag:starred', star), ('tag:star greenhouse', star)):
            with self.subTest(query=query):
                answer = self.query(query, workspace_id='w1')
                self.assertEqual([row['id'] for g in answer['groups'] for row in g['results']], [identity])
        self.participation('other-reader', True)
        self.assertEqual(self.group('tag:starred', 'other-reader', topic_id='t1')['total'], 0)
        self.committed(self.command('message.star', {'starred': False}, target={'message_id': reply},
                                    expected={'star_revision': 1}))
        self.assertEqual(self.group('tag:starred', workspace_id='w1')['total'], 0)

    def test_search_everywhere_looks_up_the_same_quoted_name_in_each_outcome(self):
        first = self.post('First lantern')
        self.tag(first, 'Garden "west"')
        self.committed(self.command('workspace.create', {'id': 'w2', 'title': 'Other garden', 'team': []}))
        source = {'kind': 'new_topic', 'id': 'second-garden', 'workspace_id': 'w2'}
        draft, submission = 'other-garden-draft', 'other-garden-send'
        self.committed(self.save_draft(draft, source, 't2', 'Second lantern',
                       opening={'workspace_id': 'w2', 'title': 'Other topic', 'participants': []}))
        self.committed(self.prepare(draft, 't2', submission=submission, send_op=submission))
        second = self.committed(self.command('topic.create_and_send', {'submission_id': submission},
                                target={'topic_id': 't2'}, op=submission))['message_id']
        self.tag(second, 'Garden "west"')
        query = r'tag:"Garden \"west\"" lantern'
        self.assertEqual([r['id'] for r in self.group(query, workspace_id='w1')['results']], [first])
        all_outcomes = self.group(query, everywhere=True)
        self.assertEqual({r['id'] for r in all_outcomes['results']}, {first, second})
        self.assertEqual(self.query('garden', workspace_id='w1')['tag_suggestion'],
                         {'name': 'Garden "west"', 'count': 1})
        self.assertEqual(self.query('garden', everywhere=True)['tag_suggestion'],
                         {'name': 'Garden "west"', 'count': 2})

    def add_fact(self, subject, words, *, topic='t1', sources=()):
        fact = self.command('knowledge.add', {'subject': subject, 'words': words, 'sources': list(sources)},
                            target={'topic_id': topic})
        return self.committed(fact)['fact_id']

    def test_knowledge_leads_default_search_and_pages_across_member_outcomes(self):
        self.committed(self.command('workspace.create', {'id': 'w2', 'title': 'Other garden', 'team': []}))
        draft = 'other-fact-topic'
        source = {'kind': 'new_topic', 'id': draft, 'workspace_id': 'w2'}
        self.committed(self.save_draft(draft, source, 't2', 'Spindle references',
                                      opening={'workspace_id': 'w2', 'title': 'Other topic', 'participants': []}))
        self.committed(self.prepare(draft, 't2', submission=draft, send_op=draft))
        self.committed(self.command('topic.create_and_send', {'submission_id': draft}, target={'topic_id': 't2'}, op=draft))

        first = self.add_fact('Spindle design', 'Copper rotor')
        second = self.add_fact('Spindle supplier', 'Copper ring', topic='t2')
        args = {'query': 'copper', 'everywhere': True, 'limit': 1}
        group = self.store.view('owner', 'search', args)['groups'][0]
        self.assertEqual((group['kind'], group['total']), ('knowledge', 2))
        hit = group['results'][0]
        self.assertEqual((hit['id'], hit['match']['fact_id'], hit['match']['revision']), (second, second, 1))
        self.assertEqual(hit['outcome'], {'id': 'w2', 'title': 'Other garden'})
        self.assertEqual(hit['url'], '?topic=t2')
        self.assertEqual(hit['excerpt'][hit['match']['start']:hit['match']['end']], 'Copper')
        next_page = self.store.view('owner', 'search', dict(args, more=group['more']))['groups'][0]
        self.assertEqual([row['id'] for row in next_page['results']], [first])
        narrow = self.group('copper', kind='knowledge', workspace_id='w1')
        self.assertEqual([row['id'] for row in narrow['results']], [first])
        member = self.group('copper', 'agent-a', kind='knowledge', everywhere=True)
        self.assertEqual([row['id'] for row in member['results']], [first])

        self.participation('other-reader', True)
        for options in ({'topic_id': 't1'}, {'everywhere': True}):
            self.assertEqual(self.group('copper', 'other-reader', kind='knowledge', **options)['total'], 0)

    def test_knowledge_matches_do_not_fill_the_other_search_groups_scan(self):
        dossier = self.post('Spindle bronze')
        for _ in range(5):
            self.add_fact('Spindle', 'Bronze rotor')
        with patch('aim_next.search.MAX_MATCH_ROWS', 4):
            result = self.query('bronze', kinds=('knowledge', 'dossier'))
        self.assertTrue(result['partial'])
        self.assertEqual(result['groups'][0]['kind'], 'knowledge')
        self.assertEqual(len(result['groups'][0]['results']), 4)
        self.assertEqual([hit['id'] for hit in result['groups'][1]['results']], [dossier])

    def test_knowledge_cap_preserves_complete_topic_count_and_continuation(self):
        draft = 'second-search-topic'
        source = {'kind': 'new_topic', 'id': draft, 'workspace_id': 'w1'}
        self.committed(self.save_draft(draft, source, 't2', 'Another opening',
                                      opening={'workspace_id': 'w1', 'title': 'Topic annex', 'participants': []}))
        self.committed(self.prepare(draft, 't2', submission=draft, send_op=draft))
        self.committed(self.command('topic.create_and_send', {'submission_id': draft}, target={'topic_id': 't2'}, op=draft))
        for _ in range(4):
            self.add_fact('Topic notes', 'Copper rotor')
        args = {'query': 'topic', 'everywhere': True, 'limit': 1}

        with patch('aim_next.search.MAX_MATCH_ROWS', 4):
            at_cap = self.store.view('owner', 'search', args)
            self.assertFalse(at_cap['partial'])
            self.add_fact('Topic notes', 'Another copper rotor')
            past_cap = self.store.view('owner', 'search', args)
            self.assertTrue(past_cap['partial'])
            knowledge = past_cap['groups'][0]
            self.assertEqual((knowledge['kind'], knowledge['total'], knowledge['more']), ('knowledge', None, None))
            topics = next(group for group in past_cap['groups'] if group['kind'] == 'topic')
            self.assertEqual(topics['total'], 2)
            self.assertIsNotNone(topics['more'])
            self.assertEqual([row['id'] for row in topics['results']], ['t2'])
            next_page = self.store.view('owner', 'search', dict(args, more=topics['more']))
            self.assertFalse(next_page['partial'])
            self.assertEqual([row['id'] for row in next_page['groups'][0]['results']], ['t1'])

    def test_large_escaped_sources_do_not_hide_the_fact_or_its_cursor(self):
        first = self.add_fact('Spindle', 'Bronze rotor')
        second = self.add_fact('Spindle', 'Bronze ring', sources=[
            {'kind': 'path', 'ref': head + '"' * 4093 + ':1'} for head in ('a', 'b')
        ])
        args = {'query': 'bronze', 'topic_id': 't1', 'limit': 1}
        group = self.store.view('owner', 'search', args)['groups'][0]
        self.assertEqual((group['kind'], group['total']), ('knowledge', 2))
        self.assertEqual([hit['id'] for hit in group['results']], [second])
        self.assertEqual(len(group['results'][0]['sources']), 1)
        next_page = self.store.view('owner', 'search', dict(args, more=group['more']))['groups'][0]
        self.assertEqual([hit['id'] for hit in next_page['results']], [first])

    def test_knowledge_search_caps_sources_and_uses_current_states(self):
        public = self.post('Retrofit reference')
        private = self.post('Private reference', whisper=True, addressees=['agent-a'])
        sources = [
            {'kind': 'message', 'ref': private, 'label': 'Private reference'},
            {'kind': 'message', 'ref': public, 'label': 'Retrofit reference'},
            {'kind': 'file', 'ref': 'unreadable-attachment'},
            {'kind': 'path', 'ref': 'src/rotor.py:12', 'label': 'Design notes'},
            {'kind': 'url', 'ref': 'https://example.test/rotor', 'label': 'Rotor'},
        ]
        current = self.add_fact('Spindle', 'Copper rotor', sources=sources)
        retired = self.add_fact('Spindle', 'Copper retired')
        wrong = self.add_fact('Spindle', 'Copper wrong')
        old = self.add_fact('Spindle', 'Copper obsolete')
        self.committed(self.command('knowledge.retire', target={'fact_id': retired}, expected={'fact_revision': 1}))
        self.committed(self.command('knowledge.mark_wrong', target={'fact_id': wrong}, expected={'fact_revision': 1}))
        updated = self.committed(self.command(
            'knowledge.supersede', {'subject': 'Spindle', 'words': 'Silver rotor', 'sources': []},
            target={'fact_id': old}, expected={'fact_revision': 1}))['fact_id']
        result, = self.group('copper', 'agent-b', kind='knowledge', topic_id='t1')['results']
        self.assertEqual(result['id'], current)
        self.assertEqual([source['ref'] for source in result['sources']], [public, 'src/rotor.py:12'])
        allowed = self.group('copper', 'agent-a', kind='knowledge', topic_id='t1')['results'][0]
        self.assertEqual({source['ref'] for source in allowed['sources']}, {private, public})
        self.assertEqual([row['id'] for row in self.group('silver', kind='knowledge')['results']], [updated])

    def test_knowledge_search_batches_only_readable_sources_on_each_page(self):
        self.committed(self.command('workspace.create', {'id': 'w2', 'title': 'Private notes', 'team': []}))
        draft = 'source-topic'
        source = {'kind': 'new_topic', 'id': draft, 'workspace_id': 'w2'}
        self.committed(self.save_draft(draft, source, 't2', 'Private references',
                                      opening={'workspace_id': 'w2', 'title': 'Private topic', 'participants': []}))
        self.committed(self.prepare(draft, 't2', submission=draft, send_op=draft))
        self.committed(self.command('topic.create_and_send', {'submission_id': draft}, target={'topic_id': 't2'}, op=draft))
        target = {'topic_id': 't2'}
        self.committed(self.command('participation.set', {'actor_id': 'agent-a', 'present': True}, target=target))
        addressed = self.committed(self.command(
            'message.post', {'body': 'Delivered source', 'intent': 'tell', 'addressees': ['agent-a']},
            target=target))['message_id']
        hidden = self.committed(self.command('message.post', {'body': 'Hidden source'}, target=target))['message_id']
        self.committed(self.command('participation.set', {'actor_id': 'agent-a', 'present': False}, target=target))
        self.committed(self.memory('a-private', actor='owner', scope={'kind': 'workspace', 'id': 'w2'}))
        self.committed(self.memory('b-draft', actor='owner', draft=True))
        self.committed(self.memory('c-shared', actor='owner', scope={'kind': 'workspace', 'id': 'w1'}))
        sources = [{'kind': 'message', 'ref': ref} for ref in (addressed, hidden)]
        sources += [{'kind': 'page', 'ref': ref} for ref in ('a-private', 'b-draft', 'c-shared')]
        facts = [self.add_fact('Fittings', 'Brass valves', sources=sources) for _ in range(6)]

        connect = store._connect
        reads = []

        def trace(*args, **kwargs):
            db, runtime = connect(*args, **kwargs)
            db.set_trace_callback(reads.append)
            return db, runtime

        cursor = {}
        for expected in (facts[3:][::-1], facts[:3][::-1]):
            with patch.object(store, '_connect', side_effect=trace):
                page = self.group('brass', 'agent-a', kind='knowledge', topic_id='t1', limit=3, **cursor)
            self.assertEqual([hit['id'] for hit in page['results']], expected)
            for hit in page['results']:
                self.assertEqual([source['ref'] for source in hit['sources']], [addressed, 'c-shared'])
            self.assertEqual(sum('from knowledge_sources' in sql.lower() for sql in reads), 1)
            reads.clear()
            cursor = {'more': page['more']}
        self.assertIsNone(cursor['more'])

    def test_search_everywhere_skips_outcomes_with_only_cleared_tags(self):
        root = self.post('Current garden')
        self.tag(root, 'Garden')
        params = {'actor': 'owner', 'workspace': None, 'topic': None, 'tag_key': 'garden'}

        def measured(db, lookup):
            steps = 0

            def tick():
                nonlocal steps
                steps += 1
                return 0

            db.set_progress_handler(tick, 1)
            try:
                return lookup(db), steps
            finally:
                db.set_progress_handler(None, 0)

        with sqlite3.connect(self.path) as db:
            db.row_factory = sqlite3.Row
            dossiers = lambda conn: tagged_candidates(conn, params, 1536)
            suggestion = lambda conn: word_suggestion(conn, 'owner', {'everywhere': True}, 'Garden')
            baseline, before = measured(db, dossiers)
            suggested, suggested_before = measured(db, suggestion)
            # Cleared workspaces on both sides exercise both indexed seeks.
            scopes = [(f'{side}-cleared-{index:04d}',) for side in ('a', 'z') for index in range(5000)]
            db.executemany("INSERT INTO workspaces(id,owner_id,title,purpose,version) "
                           "VALUES (?,'owner','Cleared tags','',1)", scopes)
            db.executemany("INSERT INTO tag_names(actor_id,workspace_id,name_key,name,dossier_count,holding_count,used_ms) "
                           "VALUES ('owner',?,'garden','Garden',0,0,1)", scopes)
            actual, after = measured(db, dossiers)
            suggested_after_name, suggested_after = measured(db, suggestion)

        self.assertEqual(baseline, ([root], False))
        self.assertEqual(actual, baseline)
        self.assertLessEqual(after, before + 100, (before, after))
        self.assertEqual(suggested, {'name': 'Garden', 'count': 1})
        self.assertEqual(suggested_after_name, suggested)
        self.assertLessEqual(suggested_after, suggested_before + 100, (suggested_before, suggested_after))
        self.assertEqual([r['id'] for r in self.group('tag:garden', everywhere=True)['results']], [root])

    def test_groups_dossier_matches_and_uses_a_scoped_cursor(self):
        a = self.post('Garden violet')
        b = self.post('Garden violet', reply_to=a)
        c = self.post('Garden violet')
        group = self.group('garden viol', limit=1)
        self.assertEqual(group['total'], 2)
        self.assertEqual([hit['id'] for hit in group['results']], [c])
        cursor = group['more']
        next_page = self.group('garden viol', limit=1, more=cursor)
        self.assertEqual(next_page['total'], 2)
        self.assertEqual([hit['id'] for hit in next_page['results']], [a])
        hit = next_page['results'][0]
        self.assertEqual(hit['match']['count'], 2)
        self.assertEqual(hit['match']['message_id'], b)
        self.assertEqual(hit['excerpt'][hit['match']['start']:hit['match']['end']], 'Garden')
        self.assertEqual(self.store.view('agent-a', 'search', {
            'query': 'garden viol', 'kinds': ['dossier'], 'more': cursor,
        })['error']['code'], 'INVALID_ARGUMENT')

    def test_message_create_edit_and_retract_update_one_indexed_source(self):
        root = self.post('Oldtopiary')
        one = self.group('oldtop')
        self.assertEqual([hint['id'] for hint in one['results']], [root])
        self.committed(self.command('message.edit', {'body': 'Newtopiary'},
                                    target={'message_id': root}, expected={'message_revision': 1}))
        self.assertEqual(self.group('oldtop')['total'], 0)
        self.assertEqual(self.group('newtop', actor='agent-a')['total'], 1)
        self.committed(self.command('message.retract', target={'message_id': root}))
        self.assertEqual(self.group('newtop')['total'], 0)

    def test_migration_rebuilds_search_from_retained_current_records(self):
        root = self.post('Oldwisteria')
        self.committed(self.command('message.edit', {'body': 'Newwisteria'},
                                    target={'message_id': root}, expected={'message_revision': 1}))
        messages = pre_delegation_message_rows(self.sql)
        revisions = self.sql('SELECT * FROM message_revisions ORDER BY message_id,revision')
        previous = next(before for before, _, up, _, _ in STEPS if up is SEARCH_UP)
        untimed_operation_fixture(self.path)
        self.assertTrue(migrate(self.path, 'test-instance', self.binding, previous)['migrated'])
        self.assertEqual(self.sql("SELECT name FROM sqlite_schema WHERE name GLOB 'search_*'"), [])
        self.assertEqual(pre_delegation_message_rows(self.sql), messages)
        self.assertEqual(self.sql('SELECT * FROM message_revisions ORDER BY message_id,revision'), revisions)
        # Query through the current reader after the search index is rebuilt.
        self.assertTrue(migrate(self.path, 'test-instance', self.binding)['migrated'])
        self.assertEqual(self.group('oldwisteria')['total'], 0)
        self.assertEqual([hit['id'] for hit in self.group('newwisteria')['results']], [root])

    def test_private_whispers_and_edit_holds_do_not_affect_hidden_results_or_totals(self):
        whisper = self.post('Asterprivate', whisper=True, addressees=['agent-a'])
        public = self.post('Asterheld')
        self.assertEqual(self.group('asterprivate', actor='agent-a')['results'][0]['id'], whisper)
        self.assertEqual(self.group('asterprivate', actor='agent-b')['total'], 0)
        self.assertEqual(self.group('asterprivate', actor='outsider', everywhere=True)['total'], 0)
        self.committed(self.command('message.edit_open', {'holder': 'laptop'},
                                    target={'message_id': public}))
        self.assertEqual(self.group('asterheld', actor='agent-a')['total'], 0)
        self.assertEqual(self.group('asterheld')['total'], 1)

    def test_pages_follow_current_revisions_and_show_only_draft_titles_to_agents(self):
        self.committed(self.memory(actor='owner', title='Orchid', body='Pergolafirst', draft=True))
        self.assertEqual(self.group('pergolafirst', kind='page')['total'], 1)
        self.assertEqual(self.group('pergolafirst', actor='agent-a', kind='page')['total'], 0)
        title = self.group('orchid', actor='agent-a', kind='page')['results'][0]
        self.assertEqual((title['match']['field'], title['excerpt']), ('title', 'Orchid'))
        self.assertEqual(self.group('orchid', kind='page')['results'][0]['match']['count'], 1)
        self.committed(self.memory(actor='owner', title='Orchid', body='Pergolasecond', revision=1, draft=False))
        self.assertEqual(self.group('pergolafirst', kind='page')['total'], 0)
        self.assertEqual(self.group('pergolasecond', actor='agent-a', kind='page')['total'], 1)

    def test_search_projects_notebook_metadata_in_the_match_query(self):
        for index in range(4):
            self.committed(self.memory(f'bench-{index}', actor='owner', title=f'Brass notes {index}',
                                       body='Valve fittings'))
        self.committed(self.memory('bench-3', actor='owner', title='Brass notes revised', revision=1,
                                   body='Valve fittings'))
        db, _ = store._connect(self.path)
        self.addCleanup(db.close)
        statements = []
        db.set_trace_callback(statements.append)
        result = self.store._view_search(db, 'owner', {'query': 'brass', 'kinds': ['page'], 'topic_id': 't1'})
        group, = result['groups']
        self.assertEqual([hit['title'] for hit in group['results']],
                         ['Brass notes revised', 'Brass notes 2', 'Brass notes 1', 'Brass notes 0'])
        self.assertEqual([hit['match']['revision'] for hit in group['results']], [2, 1, 1, 1])
        self.assertEqual(sum('memory_revisions' in sql.lower() for sql in statements), 1)

    def test_notebook_card_body_search_opens_the_current_saved_card(self):
        card_id = 'c-' + 'f' * 32
        fenced_id = 'c-' + 'd' * 32
        marker = lambda value: '<!-- theseus-card: ' + json.dumps({
            'id': value, 'aliases': [], 'color': None,
        }) + ' -->'
        body = ('## Opening card\n\nHoneysuckle.\n\n## Second card\n\n'
                'A café with a box of rare moss.\n\n'
                '```text\n## Fake heading\n' + marker(fenced_id) + '\n```\n\n' + marker(card_id))
        self.committed(self.memory(actor='owner', title='Plants', body=body))
        hit = self.group('"rare moss"', actor='agent-a', kind='page')['results'][0]
        self.assertEqual((hit['match']['card_id'], hit['match']['revision']), (card_id, 1))
        self.assertEqual(parse_qs(urlparse(hit['url']).query), {
            'cards': ['memory-one'], 'view': ['cards'], 'card': [card_id],
        })
        self.committed(self.memory(actor='owner', title='Plants', body='## Unsaved link\n\nRare moss.',
                                   revision=1))
        replacement = self.group('"rare moss"', actor='agent-a', kind='page')['results'][0]
        self.assertNotIn('card_id', replacement['match'])
        self.assertEqual(replacement['match']['revision'], 2)

    def test_notebook_card_target_follows_the_excerpt_when_a_term_occurs_earlier(self):
        first_id, second_id = 'c-' + '1' * 32, 'c-' + '2' * 32
        first, second = ('<!-- theseus-card: ' + json.dumps({
            'id': card_id, 'aliases': [], 'color': None,
        }) + ' -->' for card_id in (first_id, second_id))
        for revision, spacing in enumerate(('', 'spacing ' * 64)):
            with self.subTest(spacing=len(spacing)):
                body = ('## First card\n\nAn orchid.\n\n' + first + '\n\n' + spacing +
                        '\n\n## Second card\n\nAn orchid fern.\n\n' + second)
                self.committed(self.memory(actor='owner', title='Plant notes', body=body, revision=revision))
                hit = self.group('orchid fern', actor='agent-a', kind='page')['results'][0]
                match = hit['match']
                self.assertIn('orchid fern', hit['excerpt'])
                self.assertNotIn('theseus-card', hit['excerpt'])
                self.assertEqual(hit['excerpt'][match['start']:match['end']], 'orchid')
                self.assertEqual(match['card_id'], second_id)
                self.assertEqual(parse_qs(urlparse(hit['url']).query)['card'], [second_id])

        self.committed(self.memory(actor='owner', title='Plant notes', revision=2,
                                   body=body.replace('An orchid fern.', 'A fern.')))
        hit = self.group('orchid fern', actor='agent-a', kind='page')['results'][0]
        self.assertNotIn('card_id', hit['match'])
        self.assertNotIn('theseus-card', hit['excerpt'])
        self.assertEqual(self.group('theseus-card', actor='agent-a', kind='page')['total'], 0)

    def test_archive_and_trash_have_personal_search_visibility(self):
        root = self.post('Magnoliagrove')
        through = self.sql('SELECT seq FROM messages WHERE id=?', (root,))[0][0]
        self.committed(self.command('stack.aside', {'through': through}, target={'message_id': root},
                                    expected={'aside_revision': 0}))
        archived = self.group('magnoliagrove', kind='archived')
        self.assertTrue(archived['results'][0]['archived'])
        self.committed(self.command('stack.trash', {'trashed': True}, target={'message_id': root},
                                    expected={'trash_revision': 0}))
        self.assertEqual(self.group('magnoliagrove')['total'], 0)
        self.assertEqual(self.group('magnoliagrove', kind='trash')['total'], 1)
        self.assertEqual(self.group('magnoliagrove', actor='agent-a')['total'], 1)

    def test_cutoff_reports_partial_without_claiming_an_exact_total(self):
        self.post('Asterbudget')
        with patch('aim_next.search.BUDGET_SECONDS', 0):
            answer = self.query('asterbudget')
        self.assertTrue(answer['partial'])
        self.assertIsNone(answer['groups'][0]['total'])
        self.assertIsNone(answer['groups'][0]['more'])
        self.assertEqual(self.group('asterbudget')['total'], 1)

    def test_cover_link_and_release_notes_resolve_to_their_current_records(self):
        root = self.post('Clematis')
        self.committed(self.command('stack.cover', {'nature': 'Question', 'stands': 'Climbingroses'},
                                    target={'message_id': root}, expected={'cover_revision': 0}))
        cover = self.group('climbingros')['results'][0]
        self.assertEqual((cover['id'], cover['match']['field']), (root, 'stands'))

        destination = 'https://example.test/rosedirectory'
        args = {'url': destination, 'title': 'Rose reference', 'removed': False}
        self.committed(self.command('workspace.link_set', args, {'workspace_id': 'w1'}, {'link_revision': 0}))
        link = self.group('rosedirectory', kind='link')['results'][0]
        self.assertEqual(link['match']['address'], destination)
        self.committed(self.command('workspace.link_set', dict(args, removed=True),
                                    {'workspace_id': 'w1'}, {'link_revision': 1}))
        self.assertEqual(self.group('rosedirectory', kind='link')['total'], 0)

        release_number = 9
        self.store.record_release({'release': release_number, 'commit': 'a' * 40, 'items': [125],
                                   'deployed_at': '2026-11-29T07:54:00-08:00', 'source': 'deploy'})
        release = self.post('Release 9 includes Orchardbridge', operation='owner-dossier-9-125')
        self.assertEqual(self.group('orchardbridge', kind='release')['results'][0]['id'], release)

    def test_new_scope_or_different_query_cannot_use_an_old_cursor(self):
        self.post('Lilycursor')
        self.post('Lilycursor')
        cursor = self.group('lilycursor', limit=1)['more']
        for overrides in ({'query': 'different'}, {'topic_id': 't1'}):
            args = {'query': 'lilycursor', 'kinds': ['dossier'], 'more': cursor, **overrides}
            self.assertEqual(self.store.view('owner', 'search', args)['error']['code'], 'INVALID_ARGUMENT')

    def test_cli_and_http_read_the_same_scope_and_results(self):
        self.post('Lavendertransports')
        profile = self.path.parent / 'search.profile.json'
        write_profile(profile, str(self.path), 'test-instance', 'owner', binding=self.binding)
        process = subprocess.run([
            sys.executable, '-I', str(ROOT / 'bin' / 'aim-next'), '--profile', str(profile),
            'search', 'lavendertran', '--topic', 't1', '--kinds', 'dossier', '--json',
        ], check=True, capture_output=True, text=True)
        cli = json.loads(process.stdout)
        server = create_server(lambda: self.store, 'test-instance', 'owner', ROOT / 'web',
                               token='fixture-search-session')
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            connection = http.client.HTTPConnection(*server.server_address, timeout=3)
            try:
                connection.request('POST', '/api/view', json.dumps({
                    'name': 'search', 'args': {'query': 'lavendertran', 'topic_id': 't1', 'kinds': ['dossier']},
                }), {'Authorization': 'Bearer fixture-search-session', 'Origin': server.origin,
                     'Content-Type': 'application/json', 'X-AIM-Read-Class': 'background'})
                response = connection.getresponse()
                self.assertEqual(response.status, 200)
                answer = json.loads(response.read())
            finally:
                connection.close()
        finally:
            server.shutdown()
            server.server_close()
            thread.join(2)
        self.assertEqual(cli, answer)
        self.assertEqual(cli['groups'][0]['total'], 1)


if __name__ == '__main__':
    unittest.main()
