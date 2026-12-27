"""Publication retries for a single ordinary carry with a manual conflict resolution."""
from contextlib import redirect_stderr
from copy import deepcopy
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools' / 'landing'))
import verify_published_release as verification  # noqa: E402


class ReviewedSingleCarry(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.live = self.root / 'live'
        self.live.mkdir()
        self.git('init', '-q')
        self.git('config', 'user.name', 'Fixture')
        self.git('config', 'user.email', 'fixture@example.test')
        self.git('config', 'commit.gpgsign', 'false')
        self.folder = self.root / '1300-land'
        (self.folder / 'deploy').mkdir(parents=True)
        self.settings = dict(work=str(self.root), live=str(self.live), workspace='build', seat='builder')
        self.binding = {'instance_id': 'isolated'}
        self.review_id = 'm-' + 'a' * 32
        self.archive = verification.startup_archive_carry.ARCHIVE
        bundler = patch.object(verification.startup_archive_carry, 'bundle', return_value=(b'', {'checked': True}))
        self.bundle = bundler.start()
        self.addCleanup(bundler.stop)
        self.build()

    def git(self, *args):
        return subprocess.check_output(['git', '-C', str(self.live), *args], text=True).strip()

    def commit(self, tree, *parents):
        return self.git('commit-tree', tree, '-m', 'Fixture', *(part for p in parents for part in ('-p', p)))

    def build(self, *, conflict=True, archive=False, extra=False, reverse=False, reverse_release=False,
              direct=False, edited_child=False):
        def tree(version):
            for name, data in {'web/app.mjs': version if conflict else 'same',
                               'only-approved': str(version in ('approved', 'resolution')),
                               'only-live': str(version in ('live', 'resolution')),
                               'web/other': 'extra' if extra and version == 'resolution' else 'unrelated',
                               self.archive: version if archive else 'unchanged'}.items():
                path = self.live / name
                path.parent.mkdir(exist_ok=True)
                path.write_text(data + '\n')
            self.git('add', '.')
            return self.git('write-tree')

        root = self.commit(tree('start'))
        base = self.commit(tree('live'), root)
        frozen = self.commit(tree('approved'), base if direct else root)
        resolved = tree('resolution')
        if direct:
            carry = frozen
            resolved = self.git('rev-parse', frozen + '^{tree}')
        else:
            carry = self.commit(resolved, *([base, frozen] if reverse else [frozen, base]))
        reviewed = carry
        if edited_child:
            (self.live / 'post-review').write_text('Added after Audit')
            self.git('add', '.')
            resolved = self.git('write-tree')
            carry = self.commit(resolved, reviewed)
        merge = self.commit(resolved, *([carry, base] if reverse_release else [base, carry]))
        latest = self.commit(resolved, merge)
        self.git('update-ref', 'HEAD', latest)
        review = 'Audit approved the carry in #34122 after reviewing the resolution.'
        self.spec = dict(kind='ordinary', items=[1300], piece='piece', topic='topic', release=1003, pr=7,
                         review=review, approved_head=frozen, review_head=frozen, source=carry, carry=carry,
                         base=base, tree=resolved)
        self.train = dict(kind='ordinary', pr=7, merge_commit=merge, merged_tree=resolved,
                          items=[dict(item=1300, approved_head=carry, review=review)])
        self.record = dict(release=1003, source='deploy', commit=merge, previous=base, items=[1300],
                           evidence=str(self.folder / 'deploy'), measurements={'train': deepcopy(self.train)},
                           deployed_at='2026-12-18T22:08:48-08:00')
        self.start = dict(release=1003, merge=merge, base=base, source=carry, tree=resolved)
        self.write('deploy/10-verify.json', dict(root_status=200, cli_exit=0, server_alive=True, runner_alive=True,
                                                deployed_at=self.record['deployed_at']))
        self.piece = dict(kind='piece', id='piece', topic={'id': 'topic'}, approval=dict(at_ms=20, seq=30),
                          freeze=dict(head_commit=frozen, judged=False, at_ms=10, by='coder', piece_revision=3),
                          landing_path=dict(path='ordinary', base_commit=base, carry_commit=reviewed,
                                            observation=dict(approval=dict(at_ms=20, seq=30), freeze_revision=3)),
                          stages_so_far=[dict(stage_id='review', left_outcome='approved', left_ms=20, round=2),
                                         dict(stage_id='wait', left_outcome='combined', entered_ms=20, left_ms=50)])
        self.release = dict(kind='release', commit=merge, source_piece_ids=['piece'], items=[1300],
                            stages_so_far=[dict(left_outcome='shipped')])
        self.item = dict(number=1300, shipped={'release': 1003}, pieces=[self.piece, self.release])
        self.clock = dict(workspace_id='build', piece_id='piece', lane='coder', items=[1300])
        self.roles = dict(workspace_id='build', holders=[dict(actor_id='audit')], stations={'audit': [0]})
        fields = dict(topic_id='topic', seq=34122, author_kind='agent', revision=1, edited_ms=None,
                      sent_ms=40, withheld=False, whisper=False, removal=None, withdrawal=None)
        self.row = dict(fields, id=self.review_id, author_id='audit', preview=True, body='> preview')
        self.message = dict(fields, source_ref=dict(kind='message', id=self.review_id), author='audit',
                            current_revision=1, body=f'> Review this carry.\n\n(codex) ship — item 1300, round 2 at {reviewed}')
        self.sources = {self.review_id: self.message}
        self.pages = {None: dict(items=[self.row], next_cursor=None)}
        self.latest = dict(release=1004, commit=latest, source='deploy', items=[1301])

    def view(self, name, args):
        if name == 'releases':
            return dict(items=[self.latest, self.record], next_cursor=None)
        if name == 'pipeline_item':
            self.assertEqual(args, dict(workspace_id='build', number=1300))
            return {'item': self.item}
        if name == 'pipeline_clock':
            self.assertEqual(args, {'piece_id': 'piece'})
            return {'clock': self.clock}
        if name == 'role_stations':
            self.assertEqual(args, dict(workspace_id='build'))
            return self.roles
        if name == 'topic_messages':
            self.assertEqual((args['topic_id'], args['direction']), ('topic', 'before'))
            return self.pages[args.get('cursor')]
        self.assertEqual(name, 'source')
        return self.sources[args['source_ref']['id']]

    def write(self, name, data):
        (self.folder / name).write_text(json.dumps(data))

    def verify(self):
        self.write('SPEC.json', self.spec)
        self.write('TRAIN.json', self.train)
        self.write('DEPLOY-START.json', self.start)
        with patch.object(verification, 'Recorder', return_value=self):
            return verification.verify(self.settings, self.folder, 1300, 1003)

    def test_retry_uses_current_source_despite_truncated_feed_and_validates_bundle(self):
        self.build(archive=True)
        result = self.verify()
        self.assertEqual(result, self.verify())
        self.assertEqual(self.bundle.call_count, 2)
        self.assertEqual(self.bundle.call_args.args[:3], (self.live, self.spec['tree'], self.spec['base']))
        self.assertEqual(self.bundle.call_args.kwargs, {'build': False})
        proof = result['reviewed_resolution']
        self.assertEqual(proof['archive'], {'checked': True})
        self.assertEqual(proof['conflicts'], ['web/app.mjs', self.archive])
        self.assertEqual(proof['audit'], dict(message_id=self.review_id, revision=1, round=2, author='audit'))
        self.assertEqual((result['release'], result['items'], result['commit'], result['instance_id'],
                          result['runtime']['observed']),
                         (1003, [1300], self.record['commit'], 'isolated', 'original deployment'))
        self.bundle.side_effect = ValueError('stale bundle')
        with self.assertRaisesRegex(ValueError, 'stale bundle'):
            self.verify()

    def test_missing_train_cannot_turn_the_resolved_carry_into_its_own_freeze(self):
        self.record['measurements'] = {}
        del self.spec['approved_head']
        with self.assertRaisesRegex(verification.Refused, 'shipped source and approved freeze'):
            self.verify()
        self.spec['approved_head'] = self.spec['review_head'] = self.spec['source']
        with self.assertRaisesRegex(verification.Refused, 'shipped source and approved freeze'):
            self.verify()

    def test_module_resolution_checks_even_an_unchanged_archive(self):
        self.bundle.side_effect = ValueError('unchanged archive is stale')
        with self.assertRaisesRegex(ValueError, 'unchanged archive is stale'):
            self.verify()
        self.bundle.assert_called_once()

    def test_one_parent_source_must_be_the_shipped_freeze_not_a_later_edit(self):
        self.build(direct=True)
        self.assertNotIn('reviewed_resolution', self.verify())
        self.build(edited_child=True)
        with self.assertRaisesRegex(verification.Refused, 'parents'):
            self.verify()
        self.spec['approved_head'] = self.spec['review_head'] = self.spec['source']
        with self.assertRaisesRegex(verification.Refused, 'shipped source and approved freeze'):
            self.verify()
        self.record['measurements'] = {}
        with self.assertRaisesRegex(verification.Refused, 'shipped source and approved freeze'):
            self.verify()

    def test_clean_merge_and_sole_archive_receipt_do_not_use_manual_review(self):
        self.build(conflict=False)
        self.sources.clear()
        self.assertNotIn('reviewed_resolution', self.verify())
        self.bundle.assert_not_called()
        self.build(conflict=False, archive=True)
        self.sources.clear()
        with self.assertRaisesRegex(verification.Refused, 'archive-only'):
            self.verify()
        receipt = dict(checked=True, approved_head=self.spec['approved_head'], base=self.spec['base'],
                       carry=self.spec['source'])
        self.spec['startup_archive'] = receipt
        self.assertEqual(self.verify()['startup_archive'], receipt)
        with patch.dict(self.piece['freeze'], head_commit=self.spec['source']), \
                self.assertRaisesRegex(verification.Refused, 'shipped source and approved freeze'):
            self.verify()
        receipt['checked'] = False
        with self.assertRaisesRegex(ValueError, 'differs from the carry receipt'):
            self.verify()

    def test_prose_and_copied_proof_cannot_replace_current_authority(self):
        self.write('verdict.json', self.message)
        self.spec['reviewed_resolution'] = dict(audit=self.message)
        self.pages[None]['items'] = []
        with self.assertRaisesRegex(verification.Refused, 'current, unedited'):
            self.verify()
        self.pages[None]['items'] = [self.row]
        for bad in ('Audit approved', '#34123', '#34122 and #34123'):
            self.spec['review'] = self.train['items'][0]['review'] = self.record['measurements']['train']['items'][0]['review'] = bad
            with self.subTest(review=bad), self.assertRaises(verification.Refused):
                self.verify()

    def test_source_must_be_current_public_independent_and_exact(self):
        body = self.message['body']
        for key, value in [('body', body.replace('ship', 'hold')), ('body', body.replace('1300', '1301')),
                           ('body', body.replace('round 2', 'round 1')), ('body', '> ' + body.splitlines()[-1]),
                           ('body', body.replace(self.spec['source'], self.spec['approved_head'])),
                           ('author', 'other'), ('author_kind', 'human'), ('topic_id', 'elsewhere'), ('seq', 123),
                           ('source_ref', dict(kind='message', id='other')), ('withheld', True), ('removal', True),
                           ('withdrawal', True), ('whisper', True), ('current_revision', 2), ('edited_ms', 45)]:
            with self.subTest(key=key, value=value), patch.dict(self.message, {key: value}), self.assertRaises(verification.Refused):
                verification.resolution_review(self, self.spec, self.piece)
        for changes in (dict(revision=2), dict(sent_ms=19), dict(sent_ms=51)):
            with self.subTest(changes=changes), patch.dict(self.row, changes), patch.dict(self.message, changes), \
                    patch.dict(self.message, current_revision=self.message['revision']), self.assertRaises(verification.Refused):
                verification.resolution_review(self, self.spec, self.piece)
        for target, changes in [(self.roles, dict(stations={'audit': []})), (self.clock, dict(lane='audit')),
                                (self.piece['freeze'], dict(by='audit')), (self.settings, dict(seat='audit'))]:
            with self.subTest(changes=changes), patch.dict(target, changes), self.assertRaises(verification.Refused):
                verification.resolution_review(self, self.spec, self.piece)

    def test_later_hold_supersedes_both_message_id_and_number_across_pages(self):
        other = 'm-' + 'b' * 32
        self.pages[34130] = self.pages[None]
        self.pages[None] = dict(items=[dict(self.row, id=other, seq=34130)], next_cursor=34130)
        newer = dict(self.message, source_ref=dict(kind='message', id=other), seq=34130, body='Follow-up')
        self.sources[other] = newer
        for locator in (self.spec['review'], self.review_id):
            with self.subTest(locator=locator), patch.dict(self.spec, review=locator):
                self.assertEqual(verification.resolution_review(self, self.spec, self.piece)['message_id'], self.review_id)
                with patch.dict(newer, body=self.message['body'].replace('ship', 'hold')), self.assertRaises(verification.Refused):
                    verification.resolution_review(self, self.spec, self.piece)

    def test_shipped_source_freeze_train_and_predecessor_cannot_be_substituted(self):
        wrong = 'f' * 40
        for target, changes in [
            (self.spec, dict(approved_head=self.spec['source'], review_head=self.spec['source'])),
            (self.spec, dict(review_head=wrong)), (self.spec, dict(carry=wrong)),
            (self.piece['freeze'], dict(head_commit=wrong)), (self.piece['freeze'], dict(judged=True)),
            (self.piece['approval'], dict(seq=42)), (self.piece['landing_path'], dict(base_commit=wrong)),
            (self.piece['landing_path'], dict(carry_commit=wrong)), (self.piece['freeze'], dict(piece_revision=4)),
            (self.release, dict(source_piece_ids=['other'])), (self.record, dict(previous=wrong)),
            (self.record, dict(measurements={})), (self.record['measurements']['train'], dict(merged_tree=wrong)),
            (self.record['measurements']['train'], dict(merge_commit=wrong)), (self.train, dict(kind='judged')),
            (self.train['items'][0], dict(approved_head=self.spec['approved_head'])),
            (self.train['items'][0], dict(review='#12345')), (self.start, dict(tree=wrong)),
        ]:
            with self.subTest(changes=changes), patch.dict(target, changes), self.assertRaises(verification.Refused):
                self.verify()

    def test_git_order_and_conflict_scope_remain_mandatory(self):
        for changes in (dict(reverse=True), dict(reverse_release=True), dict(extra=True),
                        dict(conflict=False, extra=True), dict(conflict=False, archive=True)):
            with self.subTest(changes=changes), self.assertRaises(verification.Refused):
                self.build(**changes)
                self.verify()

    def test_post_review_edit_rejected_even_if_every_local_receipt_and_board_head_were_updated(self):
        original = self.message['body']
        self.build(archive=True)
        self.message['body'] = original
        with self.assertRaisesRegex(verification.Refused, 'current, unedited'):
            self.verify()

    def test_broken_receipt_does_not_write_cleanup_proof(self):
        self.verify()
        target = self.folder / 'RELEASE-VERIFICATION.json'
        with patch.object(verification, 'Recorder', return_value=self), \
                patch.object(verification.config, 'load', return_value=self.settings), redirect_stderr(io.StringIO()):
            for broken in ('{', 'null', '[]', '{}'):
                (self.folder / 'TRAIN.json').write_text(broken)
                self.assertEqual(verification.main([str(self.folder), '1300', '1003', str(target)]), 2)
                self.assertFalse(target.exists())
