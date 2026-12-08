from __future__ import annotations

import json
import unittest

import test_workspace_team_278 as fixture


class TeamAgentEditorCase(unittest.TestCase):
    setUp = fixture.TeamCase.setUp
    command = fixture.TeamCase.command
    committed = fixture.TeamCase.committed
    team = fixture.TeamCase.team
    workspace = fixture.TeamCase.workspace

    def test_team_projects_roles_and_keeps_prompt_metadata_with_its_agent_owner(self):
        self.workspace()
        self.store.register_actor('other-owner', 'human', 'Other outcome owner')
        agent = self.committed(self.command(
            'workspace.agent_invite', {'name': 'Invited agent', 'harness': 'codex'},
            {'workspace_id': 'w1'}, {'workspace_revision': 1}))['agent']['id']
        target = {'actor_id': agent}
        saved = self.committed(self.command(
            'agent_roles.set', {'roles': ['build', 'operate']}, target, {'role_revision': 0}))
        self.assertEqual(saved['role_revision'], 1)
        first_text = 'Read the queue.\nKeep these private words.'
        later_text = 'Use these private words on the next delivery.'
        self.committed(self.command('agent_prompt.save', {'body': first_text}, target, {'prompt_revision': 0}))
        self.committed(self.command('agent_prompt.save', {'body': later_text}, target, {'prompt_revision': 1}))

        own = self.team()[agent]
        self.assertTrue(own['can_edit_roles'])
        self.assertEqual(own['roles'], ['build', 'operate'])
        self.assertEqual(own['role_revision'], 1)
        self.assertEqual(own['prompt']['version'], 2)
        self.assertEqual(own['prompt']['editor_name'], 'owner')
        self.assertIsInstance(own['prompt']['recorded_ms'], int)
        self.assertNotIn('private words', json.dumps(own))
        self.assertNotIn('roles', self.team()['owner'])

        self.committed(self.command('workspace.create',
                                    {'id': 'other', 'title': 'Other outcome', 'team': [agent]},
                                    actor='other-owner'))
        other = self.store.view('other-owner', 'workspace_team', {'workspace_id': 'other'})
        elsewhere = next(row for row in other['items'] if row['actor_id'] == agent)
        self.assertEqual(elsewhere['roles'], own['roles'])
        self.assertFalse(elsewhere['can_edit_roles'])
        self.assertIsNone(elsewhere['prompt'])
        for view in ('agent_prompt', 'agent_prompt_history'):
            refused = self.store.view('other-owner', view, target)
            self.assertEqual(refused['error']['code'], 'FORBIDDEN')
        for kind, args, rev in (
            ('agent_roles.set', {'roles': []}, {'role_revision': 1}),
            ('agent_prompt.save', {'body': 'Overwrite'}, {'prompt_revision': 2}),
        ):
            refused = self.command(kind, args, target, rev, actor='other-owner')
            self.assertEqual(refused['error']['code'], 'FORBIDDEN')

        history = self.store.view('owner', 'agent_prompt_history', dict(target, limit=1))
        self.assertEqual(history['next_cursor'], 2)
        self.assertEqual(history['items'][0]['editor_name'], own['prompt']['editor_name'])
        self.assertNotIn('body', history['items'][0])
        previous = self.store.view('owner', 'agent_prompt', dict(target, version=1))
        self.assertEqual(previous['prompt']['body'], first_text)
