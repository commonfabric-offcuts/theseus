from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
import unittest

from aim_next import invite
from aim_next.mention_reach import resolve
from aim_next.profile import read_binding, write_profile
from aim_next.store import _connect
import test_retirement_undo_287 as base
import test_hosted_seat_1002 as hosted
import test_mention_nonreceivers_1020 as mentions


class RetiredName(unittest.TestCase):
    setUp_store = base.RetirementUndoCase.setUp_store
    command = base.RetirementUndoCase.command
    create_topic = base.RetirementUndoCase.create_topic
    save_draft = base.RetirementUndoCase.save_draft
    prepare = base.RetirementUndoCase.prepare
    workspace = base.RetirementUndoCase.workspace
    sql = base.RetirementUndoCase.sql
    committed = base.RetirementUndoCase.committed
    refusal = base.RetirementUndoCase.refusal
    workspace_revision = base.RetirementUndoCase.workspace_revision
    post = base.RetirementUndoCase.post
    finalize = base.RetirementUndoCase.finalize
    undo = base.RetirementUndoCase.undo
    add = hosted.HostedSeatCore.add
    added = hosted.HostedSeatCore.added
    send_as = mentions.MentionReach1020.send_as

    def setUp(self):
        base.RetirementUndoCase.setUp(self)
        self.create_topic()
        self.folder = self.path.parent / 'profiles'
        self.folder.mkdir(mode=0o700)

    def invitation(self, name, op, *, workspace='w1', kind='workspace.agent_invite'):
        settings = {'harness': 'codex'} if kind == 'workspace.agent_invite' else {'role': 'Read the evidence'}
        return {'v': 1, 'instance_id': 'test-instance', 'operation_id': op, 'kind': kind,
                'target': {'workspace_id': workspace}, 'args': dict(settings, name=name),
                'expected': {'authority': self.pin, 'workspace_revision': self.workspace_revision(workspace=workspace)}}

    def retire(self, agent):
        return self.committed(self.command('agent.retire', {}, {'actor_id': agent}))

    def finish(self, result):
        self.now = result['undo_until_ms']
        self.assertIsNotNone(self.finalize(result['retirement_id']))

    def mention(self, token):
        with closing(_connect(self.path)[0]) as db:
            row = resolve(db, token)
            return row['id'] if row else None

    def test_name_stays_reserved_until_finalization_and_undo_keeps_the_original(self):
        before = self.invitation('Check writer', 'original')
        former = self.committed(self.store.command('owner', before))['agent']['id']
        retirement = self.retire(former)
        self.refusal(self.store.command('owner', self.invitation('Check writer', 'manual-hold')), 'NAME_TAKEN')
        self.refusal(self.add(name='Check writer'), 'NAME_TAKEN')
        self.assertIsNone(self.mention('check-writer'))
        self.committed(self.undo(retirement['retirement_id']))
        response = self.committed(self.store.command('owner', self.invitation('Check writer', 'after-undo')))
        self.assertEqual(response['agent']['id'], former)
        self.assertEqual(self.mention('check-writer'), former)

    def test_manual_and_hosted_paths_skip_every_historic_suffix_and_keep_receipts(self):
        original = self.invitation('Review Lead', 'original')
        first = invite.invite(self.store, 'owner', original, self.folder)
        self.assertTrue(first['sign_in']['written'], first)
        source = self.post('Old assignment', intent='tell', addressees=['review-lead'])
        # A different display name owns this suffix, even if it is disabled.
        self.store.register_actor('review-lead-2', 'agent', 'Another display name')
        self.sql("UPDATE actors SET enabled=0 WHERE id='review-lead-2'")
        self.finish(self.retire('review-lead'))
        hosted_seat = self.added(name='Review Lead')
        self.assertEqual(hosted_seat['agent'], {'id': 'review-lead-3', 'name': 'Review Lead', 'kind': 'agent'})
        seat = hosted_seat['seat']
        self.assertEqual(self.mention('REVIEW-LEAD.'), 'review-lead-3')
        self.assertEqual(self.sql('SELECT addressees FROM messages WHERE id=?', (source,)), [('["review-lead"]',)])
        self.finish(self.retire('review-lead-3'))
        self.sql("UPDATE hosted_seats SET end_state='ended' WHERE id=?", (seat['id'],))
        recycled = self.invitation('Review Lead', 'new-manual')
        self.assertEqual(self.store.invitation_place('owner', recycled), 'review-lead-4')
        current = invite.invite(self.store, 'owner', recycled, self.folder)
        self.assertEqual(current['result']['agent'], {'id': 'review-lead-4', 'name': 'Review Lead', 'kind': 'agent'})
        self.assertTrue(current['sign_in']['written'], current)
        historical = invite.invite(self.store, 'owner', original, self.folder)
        for receipt, exact in ((historical, 'review-lead'), (current, 'review-lead-4')):
            self.assertEqual(receipt['result']['agent']['id'], exact)
            self.assertEqual(read_binding(Path(receipt['sign_in']['path'])).actor_id, exact)
        retry = self.command('workspace.hosted_seat_retry', {}, {'workspace_id': 'w1', 'seat_request_id': seat['id']},
                             {'seat_revision': seat['version']})
        self.refusal(retry, 'SEAT_ENDED')
        self.assertEqual(self.mention('review-lead-3'), 'review-lead-4')

    def test_older_id_rules_and_occupied_profile_use_the_committed_allocation(self):
        # Model the legacy invitation's original ID using its normal creator
        # facts. The modern slug is free but the old name is still historical.
        self.store.register_actor('s-ren', 'agent', 'Søren')
        self.sql("INSERT INTO workspace_members VALUES ('w1','s-ren')")
        self.sql("INSERT INTO agent_invitations VALUES ('s-ren','w1','owner')")
        self.finish(self.retire('s-ren'))
        self.store.register_actor('soren', 'agent', 'Soren')
        planned = self.invitation('Søren', 'historical-name')
        path = self.folder / 'soren-2.profile.json'
        write_profile(path, self.path, 'test-instance', 'agent-a', binding=self.binding)
        denied = invite.invite(self.store, 'owner', planned, self.folder)
        self.refusal(denied, 'SIGN_IN_TAKEN')
        self.assertFalse(denied['recorded'])
        self.assertEqual(self.sql("SELECT id FROM actors WHERE id='soren-2'"), [])
        self.assertEqual(read_binding(path).actor_id, 'agent-a')
        path.unlink()
        answer = invite.invite(self.store, 'owner', planned, self.folder)
        self.assertEqual(answer['result']['agent']['id'], 'soren-2')
        self.assertEqual(self.mention('s-ren'), 'soren-2')
        self.assertEqual(self.mention('soren'), 'soren')

    def test_concurrent_manual_invite_and_hosted_add_choose_one_holder(self):
        former = self.committed(self.store.command('owner', self.invitation('Scribe', 'original')))['agent']['id']
        self.finish(self.retire(former))
        self.committed(self.command('workspace.create', {'id': 'w2', 'title': 'Second outcome'}))
        manual = self.invitation('Scribe', 'concurrent-manual')
        provider = self.invitation('Scribe', 'concurrent-hosted', workspace='w2', kind='workspace.hosted_seat_add')
        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = (pool.submit(invite.invite, self.store, 'owner', manual, self.folder),
                       pool.submit(self.store.command, 'owner', provider))
            answers = [future.result() for future in futures]
        self.assertEqual(sorted(result['status'] for result in answers), ['committed', 'rejected'])
        self.assertEqual(self.sql("SELECT id FROM actors WHERE name='Scribe' AND enabled=1"), [('scribe-2',)])
        self.refusal(next(result for result in answers if result['status'] == 'rejected'), 'NAME_TAKEN')

    def test_unicode_case_has_one_replacement_and_historical_mentions_keep_the_original_audience(self):
        original = self.committed(self.store.command('owner', self.invitation('Søren', 'original')))['agent']['id']
        previous = self.send_as('Please review @soren', addressees=[original])
        self.committed(self.command('participation.set', {'actor_id': original, 'present': True}, {'topic_id': 't1'}))
        delivered = self.send_as('The subscription reached @soren')
        self.finish(self.retire(original))
        # The reach advisory omits agents already on the outcome team. Rehire
        # in a separate outcome so only the new, unaddressed mention needs advice.
        self.committed(self.command('workspace.create', {'id': 'w2', 'title': 'Second outcome'}))
        new = self.committed(self.store.command('owner', self.invitation('SØREN', 'rehire', workspace='w2')))['agent']
        self.assertEqual(new, {'id': 'soren-2', 'name': 'SØREN', 'kind': 'agent'})
        same = self.committed(self.store.command('owner', self.invitation('Søren', 'retype', workspace='w2')))['agent']
        self.assertEqual(same, new)
        self.assertEqual(self.mention('soren'), 'soren-2')
        later = self.send_as('Please review @soren')
        old_view = self.store.view('owner', 'submission_mention_reach', {'submission_id': previous})
        delivered_view = self.store.view('owner', 'submission_mention_reach', {'submission_id': delivered})
        new_view = self.store.view('owner', 'submission_mention_reach', {'submission_id': later})
        self.assertEqual(old_view['items'], [])
        self.assertEqual(delivered_view['items'], [])
        self.assertEqual([item['actor_id'] for item in new_view['items']], ['soren-2'])

    def test_reused_name_matches_both_unicode_forms_and_reserves_unrelated_colliding_names(self):
        old = self.committed(self.store.command('owner', self.invitation('Café', 'original')))['agent']['id']
        self.finish(self.retire(old))
        self.refusal(self.store.command('owner', self.invitation('Café!', 'different-name')), 'NAME_TAKEN')
        decomposed = 'Cafe\u0301'
        new = self.committed(self.store.command('owner', self.invitation(decomposed, 'reuse')))['agent']
        self.assertEqual(new, {'id': 'cafe-2', 'name': decomposed, 'kind': 'agent'})
        self.assertEqual(self.mention('cafe'), 'cafe-2')
        same = self.committed(self.store.command('owner', self.invitation('Café', 'retype')))['agent']
        self.assertEqual(same, new)


if __name__ == '__main__':
    unittest.main()
