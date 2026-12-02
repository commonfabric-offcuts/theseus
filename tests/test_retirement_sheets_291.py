from __future__ import annotations

from pathlib import Path
import unittest

from aim_next.invite import invite
import test_retired_read_290 as base


class RetirementSheets(unittest.TestCase):
    setUp_store = base.RetiredReads.setUp_store
    command = base.RetiredReads.command
    create_topic = base.RetiredReads.create_topic
    workspace = base.RetiredReads.workspace
    save_draft = base.RetiredReads.save_draft
    prepare = base.RetiredReads.prepare
    sql = base.RetiredReads.sql
    committed = base.RetiredReads.committed
    refusal = base.RetiredReads.refusal
    workspace_revision = base.RetiredReads.workspace_revision
    post = base.RetiredReads.post
    finalize = base.RetiredReads.finalize
    retire = base.RetiredReads.retire
    roster = base.RetiredReads.roster

    def setUp(self):
        base.RetiredReads.setUp(self)

    def invitation(self, name, operation, **args):
        return {'v': 1, 'instance_id': 'test-instance', 'operation_id': operation, 'kind': 'workspace.agent_invite',
                'target': {'workspace_id': 'w1'}, 'args': dict(name=name, harness='codex', **args),
                'expected': {'authority': self.pin, 'workspace_revision': self.workspace_revision()}}

    def prior(self, name, actor='owner'):
        return self.store.view(actor, 'workspace_retired_name', {'workspace_id': 'w1', 'name': name})

    def test_preview_checks_real_owner_and_counts_only_requests_and_answers(self):
        reviewer = self.committed(self.store.command('owner', self.invitation('Reviewer', 'invite')))['agent']['id']
        report = self.post('Public report', actor=reviewer)
        self.committed(self.command('message.refresh', target={'message_id': report}, expected={'message_revision': 1}))
        self.post('The ordinary work', intent='tell', addressees=[reviewer])
        preview = {'workspace_id': 'w1', 'actor_id': reviewer}
        self.refusal(self.store.view('agent-a', 'agent_retirement_preview', preview), 'FORBIDDEN')
        answer = self.store.view('owner', 'agent_retirement_preview', preview)
        self.assertEqual(answer['requests_and_answers'], 1)
        self.assertIn('agent-b', [person['actor_id'] for person in answer['successors']])
        self.assertNotIn(reviewer, [person['actor_id'] for person in answer['successors']])

    def test_confirming_a_stale_successor_cannot_retire_the_agent(self):
        reviewer = self.committed(self.store.command('owner', self.invitation('Reviewer', 'invite')))['agent']['id']
        preview = self.store.view('owner', 'agent_retirement_preview', {'workspace_id': 'w1', 'actor_id': reviewer})
        self.assertIn('agent-b', [agent['actor_id'] for agent in preview['successors']])
        self.committed(self.command('workspace.member_set', target={'workspace_id': 'w1'},
                                    args={'actor_id': 'agent-b', 'present': False},
                                    expected={'workspace_revision': self.workspace_revision()}))
        result = self.command('agent.retire', target={'actor_id': reviewer},
                              args={'workspace_id': 'w1', 'handoff_to': 'agent-b'})
        self.refusal(result, 'TEAM_CHANGED')
        self.assertEqual(self.sql('SELECT enabled FROM actors WHERE id=?', (reviewer,))[0][0], 1)

    def test_name_hint_and_reopening_the_undo_window_follow_core_state(self):
        reviewer = self.committed(self.store.command('owner', self.invitation('Reviewer', 'invite')))['agent']['id']
        result = self.retire(reviewer)
        self.assertIsNone(self.prior('Reviewer')['retired_ms'])
        self.assertEqual(self.roster()['items'][0]['undo'], {
            'retirement_id': result['retirement_id'], 'remaining_ms': result['undo_until_ms'] - self.now})
        self.assertNotIn('undo', self.roster(actor='agent-a')['items'][0])
        self.now = result['undo_until_ms']
        self.assertNotIn('undo', self.roster()['items'][0])
        self.finalize(result['retirement_id'])
        prior = self.prior('Reviewer')
        self.assertIsNotNone(prior['retired_ms'])
        self.assertIsNone(self.prior('Reviewer', actor='agent-b')['retired_ms'])
        replacement = self.committed(self.store.command('owner', self.invitation('Reviewer', 'replacement')))
        self.assertEqual(replacement['agent']['id'], 'reviewer-2')
        self.assertIsNone(self.prior('Reviewer')['retired_ms'])

    def test_mac_setup_prompt_is_preserved_by_exact_invitation_replay(self):
        folder = self.path.parent / 'sign-in'
        request = self.invitation('Mac Scribe', 'mac-setup',
                                  setup={'roles': ['build', 'audit'], 'prompt': 'Preserve the original lines.\nSecond line.'})
        missing = invite(self.store, 'owner', request, folder)
        self.assertFalse(missing['sign_in']['written'])
        folder.mkdir(mode=0o700)
        final = invite(self.store, 'owner', request, folder)
        self.assertEqual(final['result'], missing['result'])
        self.assertEqual(Path(final['sign_in']['path']).stem, 'mac-scribe.profile')
        self.assertIn('Your roles on this outcome are build, audit.', final['sign_in']['prompt'])
        self.assertIn('Preserve the original lines.\nSecond line.', final['sign_in']['prompt'])
        collision = self.invitation('Mac Scribe', 'other-runtime', setup={'roles': [], 'prompt': 'Another setup'})
        self.refusal(invite(self.store, 'owner', collision, folder), 'NAME_TAKEN')
        changed = dict(request, args=dict(request['args'], setup={'roles': [], 'prompt': 'Unrelated'}))
        self.refusal(invite(self.store, 'owner', changed, folder), 'OPERATION_PAYLOAD_MISMATCH')


if __name__ == '__main__':
    unittest.main()
