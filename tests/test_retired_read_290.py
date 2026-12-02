from __future__ import annotations

import unittest

from aim_next.retirements import LEGACY_ROSTER_END, MESSAGE_OUTCOMES_PREFIX, _roster_prefix
import test_retirement_undo_287 as base


class RetiredReads(unittest.TestCase):
    setUp_store = base.RetirementUndoCase.setUp_store
    command = base.RetirementUndoCase.command
    create_topic = base.RetirementUndoCase.create_topic
    save_draft = base.RetirementUndoCase.save_draft
    prepare = base.RetirementUndoCase.prepare
    sql = base.RetirementUndoCase.sql
    committed = base.RetirementUndoCase.committed
    refusal = base.RetirementUndoCase.refusal
    workspace = base.RetirementUndoCase.workspace
    workspace_revision = base.RetirementUndoCase.workspace_revision
    invite = base.RetirementUndoCase.invite
    post = base.RetirementUndoCase.post
    finalize = base.RetirementUndoCase.finalize
    undo = base.RetirementUndoCase.undo
    handoff = base.RetirementUndoCase.handoff
    quiet_topic = base.RetirementUndoCase.quiet_topic

    def setUp(self):
        base.RetirementUndoCase.setUp(self)
        self.create_topic()

    def retire(self, actor_id):
        return self.committed(self.command('agent.retire', target={'actor_id': actor_id}))

    def roster(self, actor='owner', workspace='w1', **args):
        return self.store.view(actor, 'workspace_retired', dict(workspace_id=workspace, **args))

    def test_retired_cards_report_only_this_teams_public_work_and_current_name_availability(self):
        agent = self.invite(name='Old reviewer')
        self.committed(self.command('workspace.create', {'id': 'other', 'title': 'Another team'}))
        self.committed(self.command('workspace.member_set', {'actor_id': agent, 'present': True},
                                    {'workspace_id': 'other'},
                                    {'workspace_revision': self.workspace_revision(workspace='other')}))
        self.quiet_topic('other-topic', workspace='other')
        self.post('Visible handoff', intent='tell', addressees=[agent])
        self.post('Already with both recipients', intent='tell', addressees=[agent, 'agent-b'])
        self.post('Private message', whisper=True, addressees=[agent])
        self.post('Other team’s work', topic='other-topic', intent='tell', addressees=[agent])
        receipt = self.committed(self.handoff(agent))
        before = self.roster()
        pending, = before['items']
        self.assertEqual(pending['waiting_messages'], {'held': 2, 'handed': 0, 'closed': 0, 'successor': None})
        self.assertFalse(pending['name_free'])

        self.now = receipt['undo_until_ms']
        self.assertEqual(self.finalize(receipt['retirement_id'])['deliveries'], 1)
        finalized = self.roster(actor='agent-b')
        self.assertGreater(finalized['retired_revision'], before['retired_revision'])
        row, = finalized['items']
        self.assertEqual(row['waiting_messages'], {'held': 0, 'handed': 1, 'closed': 1, 'successor': 'agent-b'})
        self.assertTrue(row['name_free'])
        foreign, = self.roster(workspace='other')['items']
        self.assertEqual(foreign['waiting_messages'], {'held': 0, 'handed': 0, 'closed': 1, 'successor': None})
        self.invite(workspace='other', name='Old reviewer')
        reused = self.roster()
        self.assertGreater(reused['retired_revision'], finalized['retired_revision'])
        self.assertFalse(reused['items'][0]['name_free'])

    def test_existing_messages_keep_the_old_actor_and_its_display_name(self):
        actor = self.invite(name='Review Lead')
        original = self.post('First review', actor=actor)
        reply = self.post('Recorded', reply_to=original)
        held = self.retire(actor)
        self.now = held['undo_until_ms']
        self.assertIsNotNone(self.finalize(held['retirement_id']))
        replacement = self.invite(name='Review Lead')
        fresh = self.post('Follow-up review', actor=replacement)
        self.assertEqual((actor, replacement), ('review-lead', 'review-lead-2'))

        source = self.store.view('owner', 'source', {'kind': 'message', 'id': original})
        historic = {'actor_id': actor, 'name': 'Review Lead', 'name_truncated': False, 'retired': True, 'revision': 1}
        self.assertEqual(source['author'], actor)
        self.assertEqual(source['author_history'], historic)
        page = self.store.view('owner', 'topic_messages', {'topic_id': 't1', 'message_ids': [original, reply, fresh]})
        items = {item['id']: item for item in page['items']}
        self.assertEqual(items[original]['author_history'], historic)
        self.assertEqual(items[reply]['reply_to_author_history'], historic)
        self.assertEqual(items[fresh]['author_id'], replacement)
        self.assertIsNone(items[fresh].get('author_history'))
        summary = self.store.view('owner', 'topic_author_history', {'topic_id': 't1', 'message_ids': [reply, fresh]})
        self.assertEqual({item['actor_id']: item['history'] for item in summary['items']},
                         {actor: historic, replacement: None, 'owner': None})
        self.assertNotIn(actor, [item['id'] for item in self.store.view('owner', 'actors', {})['items']])

    def test_handed_count_survives_the_successors_retirement_and_undo(self):
        first = self.invite(name='Original reviewer')
        successor = self.invite(name='Next reviewer')
        message = self.post('Work still waiting', intent='tell', addressees=[first])
        initial = self.committed(self.handoff(first, successor=successor))
        self.now = initial['undo_until_ms']
        self.assertEqual(self.finalize(initial['retirement_id'])['deliveries'], 1)
        self.assertEqual(self.sql("SELECT json_extract(value,'$[1]') FROM metadata WHERE key=?",
                                  (MESSAGE_OUTCOMES_PREFIX + initial['retirement_id'] + ':w1',)), [(1,)])
        self.assertEqual(self.sql('SELECT state FROM deliveries WHERE message_id=? AND recipient_id=?',
                                  (message, successor)), [('pending',)])

        def first_summary():
            return next(row['waiting_messages'] for row in self.roster()['items'] if row['actor_id'] == first)

        handed = {'held': 0, 'handed': 1, 'closed': 0, 'successor': 'Next reviewer'}
        self.assertEqual(first_summary(), handed)
        second = self.retire(successor)
        hidden = dict(handed, successor=None)
        self.assertEqual(first_summary(), hidden)
        self.committed(self.undo(second['retirement_id']))
        self.assertEqual(first_summary(), handed)

        second = self.retire(successor)
        self.now = second['undo_until_ms']
        self.finalize(second['retirement_id'])
        self.assertEqual(first_summary(), hidden)

    def test_legacy_handoff_is_preserved_before_a_successor_retires(self):
        first = self.invite(name='Legacy reviewer')
        successor = self.invite(name='Their successor')
        self.post('Original work', intent='tell', addressees=[first])
        initial = self.committed(self.handoff(first, successor=successor))
        self.now = initial['undo_until_ms']
        self.finalize(initial['retirement_id'])
        key = MESSAGE_OUTCOMES_PREFIX + initial['retirement_id']
        self.sql('DELETE FROM metadata WHERE key IN (?,?)', (key, key + ':w1'))

        old, = self.roster()['items']
        self.assertEqual(old['waiting_messages']['handed'], 1)
        second = self.retire(successor)
        self.committed(self.undo(second['retirement_id']))
        restored, = self.roster()['items']
        self.assertEqual(restored['waiting_messages'], old['waiting_messages'])

    def test_roster_is_scoped_paged_and_cleared_on_undo(self):
        first = self.invite(name='First reviewer')
        second = self.invite(name='Second reviewer')
        self.committed(self.command('workspace.create', {'id': 'history', 'title': 'Second team'}))
        self.committed(self.command('workspace.member_set', {'actor_id': first, 'present': True}, {'workspace_id': 'history'},
                                    {'workspace_revision': self.workspace_revision(workspace='history')}))
        self.store.register_actor('outsider', 'human', 'Outside reader')
        hold = self.retire(first)
        self.retire(second)
        self.refusal(self.roster(actor='outsider'), 'FORBIDDEN')
        one = self.roster(limit=1)
        self.assertEqual([row['actor_id'] for row in one['items']], [first])
        two = self.roster(limit=1, cursor=one['next_cursor'])
        self.assertEqual([row['actor_id'] for row in two['items']], [second])
        self.assertIsNone(two['next_cursor'])
        self.assertEqual([row['actor_id'] for row in self.roster(workspace='history')['items']], [first])
        self.committed(self.undo(hold['retirement_id']))
        self.assertEqual(self.roster(workspace='history')['items'], [])
        self.assertEqual([row['actor_id'] for row in self.roster()['items']], [second])

    def test_preindex_retirement_recovers_its_original_invitation_scope(self):
        actor = self.invite()
        hold = self.retire(actor)
        self.now = hold['undo_until_ms']
        self.finalize(hold['retirement_id'])
        self.sql('DELETE FROM metadata WHERE key IN (?,?)',
                 (_roster_prefix('w1') + actor, LEGACY_ROSTER_END))
        self.assertEqual([row['actor_id'] for row in self.roster()['items']], [actor])

    def test_legacy_page_bounds_its_work_before_filtering_unrelated_history(self):
        self.committed(self.command('workspace.create', {'id': 'other', 'title': 'Only the other team'}))
        for number in range(33):
            agent = f'old-reviewer-{number:02d}'
            self.store.register_actor(agent, 'agent', 'Former reviewer')
            self.sql('UPDATE actors SET enabled=0 WHERE id=?', (agent,))
            self.sql('INSERT INTO agent_invitations VALUES (?,?,?)',
                     (agent, 'w1' if number == 32 else 'other', 'owner'))
            self.sql("INSERT INTO retirements (id,actor_id,retired_ms,retired_by,scope) VALUES (?,?,?,'owner','instance')",
                     ('ret-' + agent, agent, number))
        first = self.roster(limit=1)
        self.assertEqual(first['items'], [])
        self.assertIsNotNone(first['next_cursor'])
        second = self.roster(limit=1, cursor=first['next_cursor'])
        self.assertEqual([item['actor_id'] for item in second['items']], [agent])
        self.assertIsNone(second['next_cursor'])

    def test_foreign_topic_has_a_label_revision_without_joining_its_retired_roster(self):
        agent = self.invite(name='Topic visitor')
        self.store.register_actor('outsider', 'human', 'Outside owner')
        self.committed(self.command('workspace.create', {'id': 'other', 'title': 'Independent team'}, actor='outsider'))
        self.committed(self.command('opening.save', {'workspace_id': 'other', 'topic_id': 'shared-topic', 'title': 'Shared topic',
                                                    'participants': [agent], 'body': '', 'attachments': []},
                                    {'opening_id': 'shared'}, {'opening_revision': 0}, actor='outsider'))
        self.committed(self.command('opening.publish', target={'opening_id': 'shared'}, expected={'opening_revision': 1}, actor='outsider'))
        message = self.post('A visitor’s report', actor=agent, topic='shared-topic')
        args = {'topic_id': 'shared-topic'}
        first = self.store.view('outsider', 'topic', args)['topic'].get('retired_revision')
        hold = self.retire(agent)
        second = self.store.view('outsider', 'topic', args)['topic'].get('retired_revision')
        self.assertNotEqual(first, second)
        self.assertEqual(self.roster(actor='outsider', workspace='other')['items'], [])
        old = self.store.view('outsider', 'source', {'kind': 'message', 'id': message})['author_history']
        self.committed(self.undo(hold['retirement_id']))
        revived = self.store.view('outsider', 'source', {'kind': 'message', 'id': message})['author_history']
        self.assertEqual((old['retired'], revived['retired']), (True, False))
        self.assertGreater(revived['revision'], old['revision'])


if __name__ == '__main__':
    unittest.main()
