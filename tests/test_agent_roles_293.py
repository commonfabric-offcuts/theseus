from __future__ import annotations

import sqlite3
import unittest
from unittest.mock import patch

from aim_next.agent_roles import AGENT_ROLES, resolve_role
import test_store as fixture


class RoleCase(unittest.TestCase):
    setUp_store = fixture.StoreCase.setUp
    workspace = fixture.StoreCase.workspace
    command = fixture.StoreCase.command
    sql = fixture.StoreCase.sql

    def setUp(self):
        self.setUp_store()
        self.workspace()
        self.store.register_actor('tony', 'human', 'Reserved owner')
        self.store.register_actor('other-owner', 'human', 'Other outcome owner')

    def write(self, roles, revision=0, *, actor='tony', agent='agent-a', op=None):
        return self.command('agent_roles.set', {'roles': roles}, {'actor_id': agent},
                            {'role_revision': revision}, actor=actor, op=op)

    def roles(self, reader='tony', agent='agent-a', **args):
        return self.store.view(reader, 'agent_roles', {'actor_id': agent, **args})

    def accepted(self, receipt):
        self.assertEqual(receipt['status'], 'committed', receipt)
        return receipt['result']

    def forbidden(self, result):
        self.assertEqual((result.get('error') or {}).get('code'), 'FORBIDDEN', result)

    def team(self, workspace='w1', reader='owner', view='workspace_members'):
        return {row['actor_id']: row for row in self.store.view(reader, view, {'workspace_id': workspace})['items']}

    def team_version(self):
        return self.store.view('owner', 'workspace', {'workspace_id': 'w1'})['workspace']['version']

    def resolve(self, role, workspace='w1'):
        with sqlite3.connect(self.path) as db:
            return resolve_role(db, workspace, role)

    def test_revisions_replay_and_paginate_while_preserving_previous_exact_sets(self):
        self.assertEqual(self.roles()['role_revision'], 0)
        self.assertEqual(self.roles()['catalog'], list(AGENT_ROLES))
        first = self.write(['audit', 'operate', 'preview'], op='save-roles-once')
        self.assertEqual(self.accepted(first)['roles'], ['preview', 'audit', 'operate'])
        self.assertEqual(self.write(['audit', 'operate', 'preview'], op='save-roles-once'), first)
        self.assertTrue(self.accepted(self.write(['operate', 'preview', 'audit'], 1))['unchanged'])
        self.assertEqual(self.write(['build'])['error']['code'], 'REVISION_CONFLICT')
        self.assertEqual(self.accepted(self.write([], 1))['role_revision'], 2)
        page = self.roles(limit=1)
        self.assertEqual(page['roles'], [])
        self.assertEqual(page['next_before_version'], 2)
        self.assertEqual([(row['version'], row['roles'], row['editor_id']) for row in page['history']], [(2, [], 'tony')])
        earlier = self.roles(before_version=page['next_before_version'], limit=1)
        self.assertEqual(earlier['history'][0]['roles'], ['preview', 'audit', 'operate'])
        self.assertIsNone(earlier['next_before_version'])

    def test_role_edits_reject_bad_keys_duplicates_and_invalid_history_positions(self):
        for roles in (['designer'], ['design'], ['triage'], ['filing'], ['coordinate'],
                      ['build', 'build'], ['Build'], [['build']], 'build', None):
            with self.subTest(roles=roles):
                self.assertEqual(self.write(roles)['error']['code'], 'INVALID_ARGUMENT')
        for before in (0, -1, True, None, '2'):
            with self.subTest(before=before):
                self.assertEqual(self.roles(before_version=before)['error']['code'], 'INVALID_ARGUMENT')
        self.assertEqual(self.roles()['history'], [])

    def test_legacy_assignments_keep_their_history_and_resolve_combined_roles(self):
        masks = [1, 16, 2, 4, 64, 1 | 2 | 8 | 32 | 64]
        with sqlite3.connect(self.path) as db:
            db.executemany(
                "INSERT INTO agent_role_versions(actor_id,version,role_mask,editor_id,recorded_ms) "
                "VALUES('agent-a',?,?,'tony',10)", enumerate(masks, start=1))
        reads = self.roles()['history']
        self.assertEqual([(row['version'], row['roles']) for row in reversed(reads)], [
            (1, ['preview']), (2, ['preview']), (3, ['intake']), (4, ['intake']), (5, []),
            (6, ['intake', 'build', 'preview', 'audit']),
        ])
        for role in ('intake', 'build', 'preview', 'audit'):
            self.assertEqual(self.resolve(role), {'status': 'assigned', 'actor_id': 'agent-a'})
        self.assertEqual(self.resolve('operate'), {'status': 'unassigned', 'actor_id': None})
        kept = self.accepted(self.write(['audit', 'preview', 'intake', 'build'], 6))
        self.assertEqual(kept['role_revision'], 6)
        self.assertTrue(kept['unchanged'])
        self.assertEqual(self.sql('SELECT role_mask FROM agent_role_versions ORDER BY version'), [(mask,) for mask in masks])
        self.accepted(self.write(['operate'], 6))
        self.assertEqual(self.resolve('operate'), {'status': 'assigned', 'actor_id': 'agent-a'})
        self.assertEqual(self.resolve('preview'), {'status': 'unassigned', 'actor_id': None})

    def test_adding_agent_to_an_unrelated_outcome_grants_only_roster_visibility(self):
        self.accepted(self.write(['intake']))
        self.accepted(self.command('workspace.create', {'id': 'other-work', 'title': 'Other work', 'team': ['agent-a']},
                                   actor='other-owner'))
        for no_access in ('owner', 'other-owner', 'agent-a', 'agent-b'):
            self.forbidden(self.roles(no_access))
            self.forbidden(self.write(['build'], 1, actor=no_access))
        for view in ('workspace_members', 'workspace_team'):
            with self.subTest(view=view):
                other = self.team('other-work', 'other-owner', view)['agent-a']
                self.assertEqual((other['roles'], other['role_revision'], other['can_edit_roles']), (['intake'], 1, False))
                self.assertNotIn('history', other)
                self.assertNotIn('roles', self.team(view=view)['owner'])
                self.forbidden(self.store.view('other-owner', view, {'workspace_id': 'w1'}))
        self.accepted(self.write(['preview'], 1))
        for view in ('workspace_members', 'workspace_team'):
            self.assertEqual(self.team(view=view)['agent-a']['roles'], ['preview'])

    def test_hosted_owner_and_human_inviter_take_precedence_and_agent_inviter_does_not(self):
        manual = self.accepted(self.command('workspace.agent_invite', {'name': 'Invited agent', 'harness': 'codex'},
                                           {'workspace_id': 'w1'}, {'workspace_revision': self.team_version()},
                                           actor='agent-a'))['agent']['id']
        self.forbidden(self.write(['intake'], actor='owner', agent=manual))
        self.forbidden(self.roles('agent-a', manual))
        self.forbidden(self.write(['audit'], actor='agent-a', agent=manual))
        self.accepted(self.write(['audit'], actor='tony', agent=manual))
        self.assertEqual(self.roles('tony', manual)['roles'], ['audit'])
        human_invited = self.accepted(self.command('workspace.agent_invite', {'name': 'Human guest', 'harness': 'codex'},
                                                  {'workspace_id': 'w1'}, {'workspace_revision': self.team_version()}))['agent']['id']
        self.forbidden(self.write(['preview'], actor='tony', agent=human_invited))
        self.accepted(self.write(['preview'], actor='owner', agent=human_invited))
        hosted = self.accepted(self.command('workspace.hosted_seat_add', {'name': 'Hosted agent', 'role': 'Original seat words'},
                                           {'workspace_id': 'w1'}, {'workspace_revision': self.team_version()}))['agent']['id']
        self.sql('UPDATE agent_invitations SET inviter_id=? WHERE agent_id=?', ('other-owner', hosted))
        self.forbidden(self.write(['audit'], actor='other-owner', agent=hosted))
        self.forbidden(self.write(['audit'], actor='agent-a', agent=hosted))
        self.forbidden(self.write(['audit'], agent=hosted))
        self.accepted(self.write(['build'], actor='owner', agent=hosted))
        for view in ('workspace_members', 'workspace_team'):
            self.assertTrue(self.team(view=view)[hosted]['can_edit_roles'])
        self.assertEqual(self.roles('owner', hosted)['roles'], ['build'])

    def test_resolver_uses_only_the_latest_enabled_set_and_requires_one_holder(self):
        self.assertEqual(self.resolve('build'), {'status': 'unassigned', 'actor_id': None})
        self.accepted(self.write(['build']))
        self.assertEqual(self.resolve('build'), {'status': 'assigned', 'actor_id': 'agent-a'})
        self.accepted(self.write(['build'], agent='agent-b'))
        self.assertEqual(self.resolve('build'), {'status': 'ambiguous', 'actor_id': None})
        self.sql("UPDATE actors SET enabled=0 WHERE id='agent-b'")
        self.assertEqual(self.resolve('build'), {'status': 'assigned', 'actor_id': 'agent-a'})
        self.accepted(self.write(['audit'], 1))
        self.assertEqual(self.resolve('build'), {'status': 'unassigned', 'actor_id': None})
        self.assertEqual(self.resolve('audit'), {'status': 'assigned', 'actor_id': 'agent-a'})

    def test_audit_primary_uses_the_start_of_each_current_assignment(self):
        with patch('aim_next.agent_roles._now_ms', return_value=100):
            self.accepted(self.write(['audit'], agent='agent-b'))
        with patch('aim_next.agent_roles._now_ms', return_value=200):
            self.accepted(self.write(['audit']))
        with patch('aim_next.agent_roles._now_ms', return_value=300):
            self.accepted(self.write(['audit', 'build'], 1, agent='agent-b'))
        self.assertEqual(self.resolve('audit')['actor_id'], 'agent-b')
        with patch('aim_next.agent_roles._now_ms', return_value=400):
            self.accepted(self.write(['build'], 2, agent='agent-b'))
            self.accepted(self.write(['audit', 'build'], 3, agent='agent-b'))
        self.assertEqual(self.resolve('audit')['actor_id'], 'agent-a')
        with patch('aim_next.agent_roles._now_ms', return_value=400):
            self.accepted(self.write([], 1))
            self.accepted(self.write(['audit'], 2))
        self.assertEqual(self.resolve('audit')['actor_id'], 'agent-a')
        self.sql("UPDATE actors SET enabled=0 WHERE id='agent-a'")
        self.assertEqual(self.resolve('audit')['actor_id'], 'agent-b')

    def test_ending_or_ended_hosted_seat_leaves_resolution_but_keeps_roles(self):
        self.accepted(self.write(['build']))
        created = self.accepted(self.command('workspace.hosted_seat_add', {'name': 'Build seat', 'role': 'Build work'},
                                            {'workspace_id': 'w1'}, {'workspace_revision': self.team_version()}))
        hosted, seat = created['agent']['id'], created['seat']
        self.accepted(self.write(['build'], actor='owner', agent=hosted))
        self.sql("UPDATE hosted_seats SET state='ready', stage='ready' WHERE id=?", (seat['id'],))
        self.assertEqual(self.resolve('build'), {'status': 'ambiguous', 'actor_id': None})
        self.accepted(self.command('workspace.hosted_seat_end', {}, {'workspace_id': 'w1', 'seat_request_id': seat['id']},
                                   {'seat_revision': seat['version']}))
        self.assertEqual(self.resolve('build'), {'status': 'assigned', 'actor_id': 'agent-a'})
        self.sql("UPDATE hosted_seats SET end_state='ended' WHERE id=?", (seat['id'],))
        self.assertEqual(self.sql('SELECT enabled FROM actors WHERE id=?', (hosted,)), [(1,)])
        self.assertEqual(self.resolve('build'), {'status': 'assigned', 'actor_id': 'agent-a'})
        self.assertEqual(self.roles('owner', hosted)['roles'], ['build'])

    def test_hosted_role_cannot_take_or_block_work_until_its_seat_is_ready(self):
        created = self.accepted(self.command('workspace.hosted_seat_add', {'name': 'Build seat', 'role': 'Build work'},
                                            {'workspace_id': 'w1'}, {'workspace_revision': self.team_version()}))
        hosted, seat = created['agent']['id'], created['seat']
        self.accepted(self.write(['build'], actor='owner', agent=hosted))
        self.assertEqual(seat['state'], 'pending')
        self.assertEqual(self.resolve('build'), {'status': 'unassigned', 'actor_id': None})
        self.accepted(self.write(['build']))
        self.assertEqual(self.resolve('build'), {'status': 'assigned', 'actor_id': 'agent-a'})

        for state in ('preparing', 'refused'):
            with self.subTest(state=state):
                self.sql('UPDATE hosted_seats SET state=? WHERE id=?', (state, seat['id']))
                self.assertEqual(self.resolve('build'), {'status': 'assigned', 'actor_id': 'agent-a'})
                self.assertEqual(self.team(view='workspace_team')[hosted]['roles'], ['build'])

        self.accepted(self.write([], 1))
        self.assertEqual(self.resolve('build'), {'status': 'unassigned', 'actor_id': None})
        self.sql("UPDATE hosted_seats SET state='ready', stage='ready' WHERE id=?", (seat['id'],))
        self.assertEqual(self.resolve('build'), {'status': 'assigned', 'actor_id': hosted})
        self.accepted(self.write(['build'], 2))
        self.assertEqual(self.resolve('build'), {'status': 'ambiguous', 'actor_id': None})

    def test_role_in_another_outcome_cannot_take_or_block_private_work(self):
        self.accepted(self.command('workspace.create', {'id': 'other-work', 'title': 'Other work'}, actor='other-owner'))
        outside = self.accepted(self.command('workspace.agent_invite', {'name': 'Outside agent', 'harness': 'codex'},
                                            {'workspace_id': 'other-work'}, {'workspace_revision': 1},
                                            actor='other-owner'))['agent']['id']
        self.accepted(self.write(['build'], actor='other-owner', agent=outside))
        self.assertEqual(self.resolve('build', 'other-work'), {'status': 'assigned', 'actor_id': outside})
        self.assertEqual(self.resolve('build'), {'status': 'unassigned', 'actor_id': None})
        self.accepted(self.write(['build']))
        self.assertEqual(self.resolve('build'), {'status': 'assigned', 'actor_id': 'agent-a'})
