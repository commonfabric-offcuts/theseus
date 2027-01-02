from __future__ import annotations

import json
from unittest import mock

from aim_next.validation import VIEWS
import reader_fixture as fixtures
import test_message_exposure as exposure_fixture
import test_message_removal_151 as removal_fixture


# Explicit producer inventory, not a guessed call graph. All ordinary views
# cross _hand_over; these owners can return message words or attached media.
CONTENT_VIEWS = {
    'attention', 'changes', 'check_readings', 'coming_up', 'conversation', 'deliveries', 'delivery',
    'dossier_archive', 'dossier_trash', 'for_you', 'image_stars', 'jump_today', 'knowledge',
    'knowledge_fact', 'knowledge_page', 'knowledge_page_dossiers', 'knowledge_page_photos',
    'knowledge_page_sources', 'knowledge_page_view', 'knowledge_research', 'knowledge_subject_messages',
    'media', 'old_asks', 'open_ask_replies', 'outcome_checks', 'outcome_knowledge_facts', 'outcome_pulse',
    'outline_star_pages', 'person', 'pipeline', 'pipeline_item', 'release_card', 'search', 'source',
    'stars', 'topic_dossiers', 'topic_files', 'topic_images', 'topic_links', 'topic_messages',
    'topic_open_dossiers', 'topic_opening', 'topic_pulse', 'wiki_dossier_offer', 'workspace_opening',
    'workspace_team_agent_dossiers', 'workspace_team_card_day', 'workspace_team_card_messages',
    'workspace_team_card_output_history', 'workspace_team_card_outputs', 'workspace_team_card_topics',
    'workspace_team_cards', 'workspace_team_holds', 'workspace_topics',
}
REFERENCE_OR_PRIVATE_VIEWS = {
    'agent_invitation', 'agent_prompt', 'agent_prompt_history', 'agent_roles', 'assessment', 'assessments',
    'cover_review', 'dossier_cover', 'dossier_cover_revision', 'dossier_cover_revisions',
    'dossier_move_targets', 'dossier_moves', 'dossier_selection', 'dossier_wake', 'dossier_wake_audience',
    'editor_state', 'hosted_seat', 'id_links', 'imessage_chats', 'internal_link', 'knowledge_citation',
    'knowledge_kept', 'knowledge_page_destination', 'knowledge_page_discussion_counts',
    'knowledge_page_duplicates', 'knowledge_page_linked_from', 'knowledge_page_mentions_in',
    'knowledge_page_note_facts', 'knowledge_page_note_mentions', 'knowledge_page_source_facts',
    'knowledge_proposed', 'knowledge_question_answers', 'knowledge_recall', 'knowledge_subject_destination',
    'knowledge_task_history', 'knowledge_wiki', 'knowledge_wiki_check', 'knowledge_wiki_contents',
    'knowledge_wiki_sections', 'knowledge_wiki_setup', 'knowledge_wiki_suggestions', 'knowledge_wikis',
    'memory_current', 'memory_items', 'memory_selection', 'memory_stars', 'memory_status', 'message_acts',
    'opening', 'openings', 'operator_delegation', 'outcome_knowledge_pages', 'outcome_knowledge_wikis',
    'pipeline_day_cover', 'pipeline_events', 'pipeline_freeze', 'post_edit_hint', 'reply_destination',
    'reply_draft_history', 'schedule_definition', 'source_topics', 'stack_namer', 'stack_positions',
    'submission', 'submission_mention_reach', 'submissions', 'topic_membership', 'topic_pins',
    'visual_parts', 'wiki_dossier_wikis', 'workspace_links', 'workspace_team_agent_setup',
}
METADATA_VIEWS = {
    'actors', 'agent_retirement_preview', 'colors', 'cover_trial', 'current_rule', 'dossier_oldest_unread',
    'emoji_suggestions', 'folder_topic_count', 'health', 'health_light', 'hosted_seat_refresh',
    'hosted_seat_templates', 'hosted_seats', 'knowledge_page_kinds', 'knowledge_reading_mode',
    'knowledge_subject_counts', 'marks', 'my_operator_grants', 'onboarding_prompt', 'outcome_light',
    'outcome_live', 'outside_agent', 'people', 'people_admin', 'people_passkeys', 'people_sessions',
    'person_shared', 'pipeline_audit_window', 'pipeline_clock', 'pipeline_landing_path',
    'pipeline_predictions', 'pipeline_report', 'pipeline_row', 'pipeline_similar', 'rail_dimming',
    'rail_pins', 'reactions', 'releases', 'retirement', 'role_stations', 'tool', 'tools', 'topic',
    'topic_author_history', 'topic_dossier_counts', 'topic_mention_recipients', 'topic_open_timings',
    'topic_tools', 'topic_unread', 'unfollow_preview', 'unfollowed_outcomes', 'wakes', 'wiki_totals',
    'work_context', 'workspace', 'workspace_counts', 'workspace_members', 'workspace_retired',
    'workspace_retired_name', 'workspace_team', 'workspace_team_agent_topics',
    'workspace_team_card_calendar', 'workspaces',
}


class BoundaryCase(fixtures.ReaderCase):
    post = removal_fixture.RemovalCase.post
    remove = removal_fixture.RemovalCase.remove
    source_view = removal_fixture.RemovalCase.source_view

    def test_identity_only_views_do_not_fabricate_first_exposure(self):
        message = self.post()
        routes = [('current_rule', {'workspace_id': 'w1'}), ('work_context', {'workspace_id': 'w1'}),
            ('topic', {'topic_id': 't1'}), ('topic_unread', {'topic_id': 't1'}),
            ('cover_review', {'topic_id': 't1'}),
            ('marks', {'topic_id': 't1'}),
            ('workspace', {'workspace_id': 'w1'}), ('workspace_counts', {'workspace_ids': ['w1']}), ('workspace_members', {'workspace_id': 'w1'}),
            ('actors', {}), ('reactions', {'message_id': message}),
            ('source_topics', {'message_id': message}),
            ('stack_positions', {'topic_id': 't1', 'message_ids': [message]}), ('message_acts', {'topic_id': 't1'}),
            ('dossier_cover', {'message_id': message}), ('stack_namer', {'message_id': message})]
        for name, args in routes:
            with self.subTest(view=name):
                answer = self.store.view('agent-a', name, args)
                self.assertNotIn('error', answer, answer)
                self.assertNotIn('Removal fixture exact words', json.dumps(answer))
                self.assertEqual(self.sql('SELECT * FROM message_first_exposures WHERE message_id=?', (message,)), [])

        # The topic list now includes the latest message excerpt. Reading
        # it must actually cross the first-exposure boundary.
        answer = self.store.view('agent-a', 'workspace_topics', {'workspace_id': 'w1'})
        self.assertIn('Removal fixture exact words', json.dumps(answer))
        self.assertEqual(self.sql('SELECT by FROM message_first_exposures WHERE message_id=?', (message,)), [('agent-a',)])

    def test_people_counts_pending_writing_without_exposing_it(self):
        # Other routes may hand over the words. Exercise this one on its own
        # and prove a real content read crosses the boundary afterwards.
        def count():
            answer = self.store.view('agent-a', 'people', {})
            self.assertNotIn('error', answer, answer)
            self.assertNotIn('Removal fixture exact words', json.dumps(answer))
            return next(item['new'] for item in answer['items'] if item['id'] == 'owner')

        before = count()
        message = self.post()
        seen = 'SELECT by FROM message_first_exposures WHERE message_id=?'
        self.assertEqual(self.sql(seen, (message,)), [])
        for _ in range(2):
            self.assertEqual(count(), before + 1)
            self.assertEqual(self.sql(seen, (message,)), [])
        self.assertIn('Removal fixture exact words', json.dumps(self.source_view(message, actor='agent-a')))
        self.assertEqual(self.sql(seen, (message,)), [('agent-a',)])

    def test_complete_registry_has_one_projection_dispatch_and_two_reviewed_special_cases(self):
        groups = [CONTENT_VIEWS, REFERENCE_OR_PRIVATE_VIEWS, METADATA_VIEWS, {'capabilities', 'operation'}]
        self.assertEqual(set(VIEWS), set.union(*groups))
        self.assertEqual(sum(map(len, groups)), len(VIEWS))
        owners = []
        def crossed(db, fence, actor, kind, args, handler, between, marks, *, read_only, data_version):
            self.assertFalse(read_only)
            owners.append(handler.__name__)
            return {'crossed': handler.__name__}
        with mock.patch.object(self.store, '_hand_over', side_effect=crossed):
            for name in sorted(set(VIEWS) - {'capabilities', 'operation'}):
                args = {'ids': []} if name == 'id_links' else {}
                self.assertEqual(self.store.view('owner', name, args, probe_passkey_helper=False),
                                 {'crossed': '_view_' + name}, name)
        self.assertEqual(len(owners), len(VIEWS) - 2)
        self.assertNotIn('body', self.store.view('owner', 'capabilities', {}))
        self.assertEqual(self.store.view('owner', 'operation', {'operation_id': 'no-such-operation'})['status'], 'unknown')

    def test_projection_boundary_refuses_unsent_content_even_if_a_producer_omits_access_check(self):
        message = self.post()
        self.committed(self.remove(message))
        leaked = {'id': message, 'author_id': 'owner', 'body': 'Removal fixture exact words'}
        with mock.patch.object(self.store, '_view_workspace', return_value=leaked):
            answer = self.store.view('agent-a', 'workspace', {'workspace_id': 'w1'})
        self.assertEqual(answer.get('error', {}).get('code'), 'FORBIDDEN')
        self.assertNotIn('Removal fixture exact words', json.dumps(answer))

    def test_unsent_join_root_does_not_leak_through_another_messages_titlebar(self):
        root = self.post(body='The removed root words')
        child = self.post(body='The surviving joined message')
        self.committed(self.command('stack.join', {'into': root}, target={'message_id': child}, expected={'join_revision': 0}))
        self.committed(self.remove(root))
        shown = self.source_view(child)
        self.assertNotIn('error', shown, shown)
        self.assertEqual(shown['dossier']['root_id'], child)
        self.assertIsNone(shown['acts']['joined'])
        self.assertNotIn('The removed root words', json.dumps(shown))

    def test_a_late_unread_mark_on_unsent_identity_is_refused(self):
        message = self.post()
        self.committed(self.remove(message))
        self.rejected(self.command('message.mark', {'marked': True}, target={'message_id': message},
            expected={'mark_revision': 0}, actor='agent-a'), 'FORBIDDEN')


class OutcomeInventoryCase(exposure_fixture.HeldOutcomeCase):
    # Run only the seven inherited named positive producer tests, plus the two
    # named cases below, never this fixture's broad inherited test collection.
    def hands(self, name):
        reader, read, which = self.producers()[name]
        self.world()
        message = getattr(self, which)
        self.assertEqual(self.sql('SELECT * FROM message_first_exposures WHERE message_id=?', (message,)), [])
        self.assertNotEqual(read()[0], '')
        self.assertEqual(self.sql('SELECT by FROM message_first_exposures WHERE message_id=?', (message,)), [(reader,)])
        author = 'other-reader' if which == 'mk' else 'owner'
        refused = self.command('message.unsend', target={'message_id': message}, actor=author)
        self.rejected(refused, 'MESSAGE_SEEN'); self.assertFalse(refused['recorded'])

    def test_pipeline_item_words_cross_the_same_first_exposure_boundary(self):
        self.world()
        answer = self.view('agent-b', 'pipeline_item', {'workspace_id': 'w1', 'number': 2})
        self.assertIn('Hold the piece until the schema lands', json.dumps(answer))
        self.assertEqual(self.sql('SELECT by FROM message_first_exposures WHERE message_id=?', (self.mc,)), [('agent-b',)])
        self.assertEqual(self.sql('SELECT by FROM message_first_exposures WHERE message_id=?', (self.mi,)), [])

    def test_light_counts_keep_message_identity_without_handing_its_words(self):
        self.world()
        for name, args in [('outcome_light', {'workspace_id': 'w1'}), ('workspaces', {}), ('pipeline_row', {'workspace_id': 'w1'})]:
            with self.subTest(view=name):
                answer = self.view('agent-a', name, args)
                self.assertNotIn('Hold the piece until the schema lands', json.dumps(answer))
                self.assertEqual(self.sql('SELECT * FROM message_first_exposures'), [])

    def test_unsent_item_source_and_gathering_leave_no_placeholder_or_count(self):
        self.world()
        message = removal_fixture.RemovalCase.post(self)
        self.sql("INSERT INTO pipeline_item_sources VALUES ('w1',2,2,?,NULL,NULL,'owner',1)", (message,))
        self.sql('UPDATE pipeline_items SET gathering=? WHERE workspace_id=\'w1\' AND number=2', (json.dumps({'message_id': message}),))
        self.committed(self.command('message.unsend', target={'message_id': message}))
        item = self.view('owner', 'pipeline_item', {'workspace_id': 'w1', 'number': 2})['item']
        self.assertIsNone(item['gathering'])
        self.assertEqual(item['sources']['count'], 1)
        self.assertEqual(item['sources']['messages'], 0)
        self.assertEqual(item['sources']['shown'], [{'kind': 'note', 'text': 'a test'}])

    def test_retracted_block_cannot_hold_work_when_another_question_keeps_the_topic_waiting(self):
        self.world()
        message = self.asked('A topic block', to=('agent-a',), actor='owner', topic='t1', blocks={'kind': 'piece', 'ref': self.piece})
        self.asked('Another question', to=('agent-a',), actor='owner', topic='t1')
        self.committed(self.command('message.retract', target={'message_id': message}))
        answer = self.view('agent-a', 'pipeline', {'workspace_id': 'w1'})
        self.assertNotIn('A topic block', json.dumps(answer))


class AccountInventoryCase(exposure_fixture.HeldAccountCase):
    def test_account_is_first_exposure_and_unsent_account_is_absent(self):
        message = self.world()
        self.committed(self.command('message.unsend', target={'message_id': message}))
        self.assertIsNone(self.account('agent-b'))

    def test_account_fetch_records_its_exact_identity(self):
        message = self.world()
        self.assertEqual(self.account('agent-b')['message_id'], message)
        self.assertEqual(self.sql('SELECT by FROM message_first_exposures WHERE message_id=?', (message,)), [('agent-b',)])
