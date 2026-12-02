from __future__ import annotations

import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from aim_next import agent_prompts
import test_store as fixture


class AgentPromptCase(unittest.TestCase):
    setUp_store = fixture.StoreCase.setUp
    workspace = fixture.StoreCase.workspace
    command = fixture.StoreCase.command
    sql = fixture.StoreCase.sql

    def setUp(self):
        self.setUp_store()
        self.workspace()
        self.sql("INSERT INTO actors(id,kind,name) VALUES ('other-owner','human','Other owner')")
        self.sql("INSERT INTO actors(id,kind,name) VALUES ('tony','human','Reserved owner')")
        version = self.store.view('owner', 'workspace', {'workspace_id': 'w1'})['workspace']['version']
        self.committed(self.command('workspace.member_set', {'actor_id': 'tony', 'present': True},
                                    {'workspace_id': 'w1'}, {'workspace_revision': version}))

    def save(self, args, expected=0, *, actor='tony', agent='agent-a', op=None):
        return self.command('agent_prompt.save', args, {'actor_id': agent}, {'prompt_revision': expected}, actor=actor, op=op)

    def prompt(self, actor='tony', agent='agent-a', **args):
        return self.store.view(actor, 'agent_prompt', {'actor_id': agent, **args})

    def history(self, actor='tony', agent='agent-a', **args):
        return self.store.view(actor, 'agent_prompt_history', {'actor_id': agent, **args})

    def committed(self, result):
        self.assertEqual(result['status'], 'committed', result)
        return result['result']

    def refusal(self, answer, code):
        self.assertEqual((answer.get('error') or {}).get('code'), code, answer)

    def notebook(self, workspace, actor, body, *, item='source-page'):
        self.committed(self.command('memory.create', {'title': 'Role in the Notebook', 'body': body,
                                                     'attachments': [], 'references': []},
                                    {'item_id': item, 'owner_scope': {'kind': 'workspace', 'id': workspace}},
                                    {'item_revision': 0}, actor=actor))

    def checkout(self):
        temp = tempfile.TemporaryDirectory(prefix='theseus-prompt-seat-')
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        seats = root / 'docs' / 'seats'
        seats.mkdir(parents=True)
        source = patch.object(agent_prompts, '__file__', str(root / 'aim_next' / 'agent_prompts.py'))
        source.start()
        self.addCleanup(source.stop)
        return seats

    def test_save_cas_replay_and_bounded_history_keep_exact_versions(self):
        self.assertEqual(self.prompt()['current_version'], 0)
        self.assertIsNone(self.prompt()['prompt'])
        text = 'Read this first.\n  Keep its whitespace. ☑\n'
        first = self.save({'body': text}, op='same-prompt-save')
        self.assertEqual(self.committed(first)['version'], 1)
        self.assertEqual(self.save({'body': text}, op='same-prompt-save'), first)
        self.assertNotIn(text, repr(first))
        self.refusal(self.save({'body': 'Stale editor'}), 'REVISION_CONFLICT')
        self.refusal(self.save({'body': 'é' * 8193}, 1), 'PROMPT_TOO_LARGE')
        self.assertEqual(self.committed(self.save({'body': 'Second version'}, 1))['version'], 2)
        page = self.history(limit=1)
        self.assertEqual(page['next_cursor'], 2)
        self.assertEqual([row['version'] for row in page['items']], [2])
        self.assertNotIn('body', page['items'][0])
        next_page = self.history(limit=1, cursor=page['next_cursor'])
        self.assertEqual([row['version'] for row in next_page['items']], [1])
        self.assertIsNone(next_page['next_cursor'])
        original = self.prompt(version=1)['prompt']
        self.assertEqual((original['body'], original['editor_id'], original['source_kind']), (text, 'tony', 'edit'))
        self.assertEqual(self.prompt()['prompt']['body'], 'Second version')
        self.refusal(self.prompt(version=4), 'NOT_FOUND')

    def test_outcome_owner_adding_an_agent_gets_no_access_or_veto(self):
        self.committed(self.save({'body': 'An existing prompt'}))
        self.committed(self.command('workspace.create', {'id': 'other-work', 'title': 'Other work', 'team': ['agent-a']}, actor='other-owner'))
        for non_owner in ('owner', 'other-owner', 'agent-a', 'agent-b'):
            self.refusal(self.prompt(non_owner), 'FORBIDDEN')
            self.refusal(self.history(non_owner), 'FORBIDDEN')
            self.refusal(self.save({'body': 'Attempt to edit'}, 1, actor=non_owner), 'FORBIDDEN')
        self.assertTrue(self.prompt()['may_edit'])
        self.committed(self.save({'body': 'The only owner can edit'}, 1))

    def test_hosted_owner_and_human_inviter_take_precedence_and_agent_inviter_does_not(self):
        self.committed(self.command('workspace.coordinator_set', {'actor_id': 'agent-a'},
                                    {'workspace_id': 'w1'}, {'workspace_revision': self.team_version()}))
        manual = self.committed(self.command('workspace.agent_invite', {'name': 'Manual Guest', 'harness': 'codex'},
                                             {'workspace_id': 'w1'}, {'workspace_revision': self.team_version()},
                                             actor='agent-a'))['agent']['id']
        self.refusal(self.prompt('owner', manual), 'FORBIDDEN')
        self.refusal(self.prompt('agent-a', manual), 'FORBIDDEN')
        self.refusal(self.history('agent-a', manual), 'FORBIDDEN')
        self.refusal(self.save({'body': 'From an agent inviter'}, actor='agent-a', agent=manual), 'FORBIDDEN')
        self.assertTrue(self.prompt('tony', manual)['may_edit'])
        self.committed(self.save({'body': 'From the reserved owner'}, actor='tony', agent=manual))
        human_invited = self.committed(self.command('workspace.agent_invite', {'name': 'Human guest', 'harness': 'codex'},
                                                    {'workspace_id': 'w1'}, {'workspace_revision': self.team_version()}))['agent']['id']
        self.refusal(self.prompt('tony', human_invited), 'FORBIDDEN')
        self.committed(self.save({'body': 'From the human inviter'}, actor='owner', agent=human_invited))
        hosted = self.committed(self.command('workspace.hosted_seat_add', {'name': 'Hosted Guest', 'role': 'Original seat role'},
                                             {'workspace_id': 'w1'}, {'workspace_revision': self.team_version()}))['agent']['id']
        # A hosted seat has an invitation too. Its fixed seat record decides.
        self.sql('UPDATE agent_invitations SET inviter_id=? WHERE agent_id=?', ('other-owner', hosted))
        self.refusal(self.prompt('other-owner', hosted), 'FORBIDDEN')
        self.refusal(self.prompt('agent-a', hosted), 'FORBIDDEN')
        self.refusal(self.prompt('tony', hosted), 'FORBIDDEN')
        self.assertEqual(self.prompt('owner', hosted)['prompt']['body'], 'Original seat role')
        self.committed(self.save({'body': 'Hosted owner revision'}, 1, actor='owner', agent=hosted))

    def team_version(self):
        return self.store.view('owner', 'workspace', {'workspace_id': 'w1'})['workspace']['version']

    def test_notebook_import_uses_explicit_readable_revision(self):
        self.notebook('w1', 'owner', 'Read the old Notebook words.')
        self.committed(self.command('memory.revise', {'title': 'Edited role', 'body': 'Newer Notebook words',
                                                      'attachments': [], 'references': []},
                                    {'item_id': 'source-page'}, {'item_revision': 1}))
        self.committed(self.command('workspace.create', {'id': 'private-notes', 'title': 'Private'}, actor='other-owner'))
        self.notebook('private-notes', 'other-owner', 'Private words', item='private-page')
        self.refusal(self.save({'notebook': {'item_id': 'private-page', 'revision': 1}}), 'FORBIDDEN')
        self.refusal(self.save({'notebook': {'item_id': 'source-page'}}), 'INVALID_ARGUMENT')
        self.committed(self.save({'notebook': {'item_id': 'source-page', 'revision': 1}}))
        self.assertEqual(self.prompt()['prompt']['body'], 'Read the old Notebook words.')
        self.assertEqual(self.sql('SELECT source_item_id,source_revision FROM agent_prompt_versions'), [('source-page', 1)])
        self.assertNotIn('source_item_id', self.history()['items'][0])

    def test_seat_import_reads_exact_trusted_file_once_even_after_retries(self):
        path = self.checkout() / 'agent-a.md'
        path.write_bytes('Actual repository role ☑\r\n'.encode())
        self.refusal(self.save({'seat_file': True, 'body': 'Forged file words'}), 'INVALID_ARGUMENT')
        first = self.save({'seat_file': True}, op='seat-import')
        self.assertEqual(self.committed(first)['source_kind'], 'seat_file')
        self.assertEqual(self.prompt()['prompt']['body'], 'Actual repository role ☑\r\n')
        path.write_text('Changed since the operation')
        self.assertEqual(self.save({'seat_file': True}, op='seat-import'), first)
        self.refusal(self.save({'seat_file': True}, 1), 'SEAT_PROMPT_ALREADY_IMPORTED')
        self.assertTrue(self.prompt()['seat_file_imported'])
        self.assertEqual([row['version'] for row in self.history()['items']], [1])

    def test_seat_import_refuses_links_pipes_and_path_components(self):
        seats = self.checkout()
        path = seats / 'agent-a.md'
        other = seats.parent / 'outside.md'
        other.write_text('Outside the seat folder')
        path.symlink_to(other)
        self.refusal(self.save({'seat_file': True}), 'SEAT_PROMPT_UNAVAILABLE')
        path.unlink()
        os.mkfifo(path)
        self.refusal(self.save({'seat_file': True}), 'SEAT_PROMPT_UNAVAILABLE')
        self.sql("INSERT INTO actors(id,kind,name) VALUES ('../outside','agent','Other agent')")
        version = self.store.view('owner', 'workspace', {'workspace_id': 'w1'})['workspace']['version']
        self.committed(self.command('workspace.member_set', {'actor_id': '../outside', 'present': True},
                                    {'workspace_id': 'w1'}, {'workspace_revision': version}))
        self.refusal(self.save({'seat_file': True}, agent='../outside'), 'SEAT_PROMPT_UNAVAILABLE')
        self.assertEqual(self.history()['items'], [])

    def test_seat_file_read_releases_the_writer_and_commit_rechecks_version(self):
        def read_file(agent):
            self.assertEqual(agent, 'agent-a')
            self.committed(self.save({'body': 'Written while the file was being read'}))
            return 'Proposed file body'

        with patch.object(agent_prompts, '_seat_prompt_body', side_effect=read_file):
            self.refusal(self.save({'seat_file': True}), 'REVISION_CONFLICT')
        self.assertEqual(self.prompt()['prompt']['body'], 'Written while the file was being read')
        self.assertFalse(self.prompt()['seat_file_imported'])

    def test_file_error_replays_an_operation_committed_during_the_read(self):
        first = None

        def read_file(agent):
            nonlocal first
            with patch.object(agent_prompts, '_seat_prompt_body', return_value='The committed role'):
                first = self.save({'seat_file': True}, op='same-import')
            raise agent_prompts.Refusal('SEAT_PROMPT_UNAVAILABLE', 'File changed elsewhere')

        with patch.object(agent_prompts, '_seat_prompt_body', side_effect=read_file):
            replayed = self.save({'seat_file': True}, op='same-import')
        self.committed(first)
        self.assertEqual(replayed, first)
        self.assertEqual(self.prompt()['prompt']['body'], 'The committed role')


if __name__ == '__main__':
    unittest.main()
