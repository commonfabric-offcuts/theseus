from __future__ import annotations

"""Gate E through the real Git binder and an isolated Core pipeline."""
import json
import os
import subprocess
import unittest
from unittest.mock import patch

from aim_next.design_approval import product_diff
from test_gauntlet_source_987 import Binder987, ROOT


class DesignApproval991(Binder987):
    topic = 'design-piece'

    def setUp(self):
        super().setUp()
        self.store.register_actor('tony', 'human', 'Agent owner')
        self.committed(self.command('agent_roles.set', {'roles': ['preview']}, {'actor_id': 'agent-b'},
                                    {'role_revision': 0}, actor='tony'))
        self.item_piece = self.piece([1], self.topic)
        self.committed(self.command('participation.set', {'actor_id': 'agent-b', 'present': True},
                                    {'topic_id': self.topic}))
        self.change('web/card.mjs', 'export const mode = "old";\n')
        self.change('web/startup-modules.json.gz', b'old archive\0')
        self.base = self.commit()
        self.change('web/card.mjs', 'export const mode = "approved";\n')
        self.approved_head = self.commit()

    def change(self, name, content):
        path = self.repo / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content if isinstance(content, bytes) else content.encode())

    def verdict(self, decision='approved', actor='agent-b', head=None, base=None, item=1):
        head = head or self.approved_head
        base = base or self.base
        body = f'@agent-a **Design {decision}: {item} at {head} from {base}.** The preview words.'
        return self.post(body, actor=actor, topic=self.topic, addressees=['agent-a'], intent='tell')

    def check(self, base, head, *, check_only=False, plain=False, reject=None):
        command = ['/usr/bin/python3', '-I', '-B']
        if os.getenv('PYTHONPYCACHEPREFIX'):
            command += ['-X', 'pycache_prefix=' + os.environ['PYTHONPYCACHEPREFIX']]
        command += [str(ROOT/'bin/aim-next'), '--profile', str(self.profile)]
        if not plain:
            command.append('--json')
        command += ['freeze', self.item_piece, '--repo', str(self.repo), '--base', base, '--head', head]
        if check_only:
            command.append('--check-design')
        answer = subprocess.run(command, capture_output=True, text=True)
        self.assertEqual(answer.returncode, 2 if reject else 0, answer.stdout + answer.stderr)
        result = answer.stdout if plain else json.loads(answer.stdout.strip().splitlines()[-1])
        if reject:
            self.rejected(result, reject)
        return result

    def current_source(self):
        reading = self.store.view('agent-a', 'pipeline_freeze', {'piece_id': self.item_piece, 'include_design': True})
        self.assertNotIn('error', reading, reading)
        return reading['design_source']

    def frozen_approval(self):
        return self.shown(self.item_piece)['freeze'].get('design_approval')

    def carried(self, message, base, head):
        version = self.version(self.item_piece)
        checked = self.check(base, head, check_only=True)['design_approval']
        self.assertEqual(checked['status'], 'carried')
        self.assertEqual(self.version(self.item_piece), version)
        self.check(base, head)
        record = self.frozen_approval()
        self.assertEqual(record, checked)
        self.assertEqual((record['source']['message_id'], record['source']['message_revision'],
                          record['source']['base_commit'], record['source']['head_commit']),
                         (message, 1, self.base, self.approved_head))
        self.assertEqual((record['base_commit'], record['head_commit']), (base, head))
        return record

    def test_test_only_and_generated_archive_carry_with_both_heads(self):
        message = self.verdict()
        self.check(self.base, self.approved_head)
        self.assertEqual(self.frozen_approval()['status'], 'approved')
        self.change('tests/test_local.py', 'assert True\n')
        test_head = self.commit()
        self.carried(message, self.base, test_head)

        self.git('checkout', '--detach', self.approved_head)
        self.change('web/startup-modules.json.gz', b'regenerated archive\0')
        archive_head = self.commit()
        carried = self.carried(message, self.base, archive_head)
        version = self.version(self.item_piece)
        self.assertFalse(self.check(self.base, archive_head)['result']['changed'])
        self.assertEqual(self.version(self.item_piece), version)
        self.assertEqual(self.frozen_approval(), carried)
        page = self.store.view('owner', 'pipeline', {'workspace_id': 'w1'})
        piece = next(piece for piece in page['pieces'] if piece['id'] == self.item_piece)
        self.assertEqual(piece['freeze']['design_approval'], carried)
        self.assertIsNone(piece['approval'], 'Design does not advance Audit')

    def test_rebase_to_unrelated_new_base_carries_before_first_freeze(self):
        message = self.verdict()
        self.git('checkout', '--detach', self.base)
        self.change('aim_next/other.py', 'version = 2\n')
        new_base = self.commit()
        self.git('cherry-pick', self.approved_head)
        head = self.git('rev-parse', 'HEAD')
        self.carried(message, new_base, head)

    def test_changed_web_line_and_docs_need_new_review(self):
        self.verdict()
        self.change('web/card.mjs', 'export const mode = "different";\n')
        head = self.commit()
        self.assertEqual(self.check(self.base, head, check_only=True)['design_approval']['status'], 'review_needed')
        self.check(self.base, head, reject='DESIGN_REVIEW_NEEDED')
        self.assertIsNone(self.shown(self.item_piece)['freeze'])

        self.git('checkout', '--detach', self.approved_head)
        self.change('docs/guide.md', 'A new step for the user.\n')
        head = self.commit()
        self.check(self.base, head, reject='DESIGN_REVIEW_NEEDED')
        self.assertIsNone(self.shown(self.item_piece)['freeze'])
        self.verdict(head=head)
        self.check(self.base, head)
        self.assertEqual(self.frozen_approval()['status'], 'approved')

    def test_changed_clew_source_needs_new_review(self):
        self.base = self.approved_head
        self.change('clew/src/cover.mjs', 'export const lines = 3;\n')
        self.change('clew/public/app.mjs', 'const lines = 3;\n')
        self.approved_head = self.commit()
        self.verdict()

        self.change('clew/public/app.mjs', 'const lines = 4;\n')
        self.check(self.base, self.commit(), reject='DESIGN_REVIEW_NEEDED')

        self.git('checkout', '--detach', self.approved_head)
        self.change('clew/src/cover.mjs', 'export const lines = 4;\n')
        self.change('clew/check-cover.mjs', 'assert.equal(lines, 4);\n')
        head = self.commit()
        self.assertEqual(self.check(self.base, head, check_only=True)['design_approval']['status'], 'review_needed')
        self.check(self.base, head, reject='DESIGN_REVIEW_NEEDED')
        self.assertIsNone(self.shown(self.item_piece)['freeze'])
        self.verdict(head=head)
        self.check(self.base, head)
        self.assertEqual(self.frozen_approval()['status'], 'approved')

    def test_unchanged_clew_product_carries_across_check_and_fixture_edits(self):
        self.base = self.approved_head
        product = ['clew/src/check-session.mjs', 'clew/public/index.html', 'clew/public/clew.css',
                   'clew/public/app.mjs', 'clew/public/fonts/face.woff2', 'clew/bundle.mjs']
        for path in product:
            self.change(path, 'approved')
        self.approved_head = self.commit()
        message = self.verdict()
        changed = product_diff(self.repo, self.base, self.approved_head)
        self.assertCountEqual(changed.split(b'\0')[1::2], [path.encode() for path in product])
        for path in ('README.md', 'check-cover.mjs', 'check-settings.py', 'cover.test.mjs', 'tests/cover.mjs',
                     'fixtures/ask.html', 'read-fixture.py', 'short-reply.py'):
            self.change('clew/' + path, 'test material')
        self.carried(message, self.base, self.commit())

    def test_product_paths_are_relative_to_the_repository_root(self):
        root_diff = product_diff(self.repo, self.base, self.approved_head)
        self.assertIn(b'web/card.mjs', root_diff)
        with patch.dict(os.environ, {'GIT_LITERAL_PATHSPECS': '1'}):
            self.assertEqual(product_diff(self.repo / 'web', self.base, self.approved_head), root_diff)

    def test_builder_cannot_supply_verdict_and_hold_wins(self):
        self.verdict(actor='agent-a')
        self.assertIsNone(self.current_source())
        self.verdict(item=2)
        self.assertIsNone(self.current_source())
        self.verdict()
        self.assertIsNotNone(self.current_source())
        self.verdict(decision='hold')
        self.assertEqual(self.current_source()['decision'], 'hold')
        self.change('web/card.mjs', 'export const mode = "after hold";\n')
        head = self.commit()
        self.check(self.base, head, reject='DESIGN_REVIEW_NEEDED')
        self.assertIsNone(self.shown(self.item_piece)['freeze'])

    def test_previous_builder_cannot_approve_after_lane_handoff(self):
        assignment = self.post('Record the Build lane for this fixture.', topic=self.topic)
        source = {'kind': 'message', 'id': assignment, 'revision': 1}

        def bind(lane, revision):
            event = {'kind': 'lane', 'lane': lane, 'work_class': 'core', 'source': source}
            self.committed(self.command('pipeline.clock_record', event, {'piece_id': self.item_piece},
                                        {'clock_revision': revision}, actor='owner'))

        bind('agent-b', 0)
        self.verdict()
        self.assertIsNone(self.current_source())

        bind('agent-a', 1)
        self.assertIsNone(self.current_source())
        self.change('tests/test_local.py', 'assert True\n')
        head = self.commit()
        self.assertEqual(self.check(self.base, head, check_only=True)['design_approval']['status'], 'review_needed')
        self.check(self.base, head)
        self.assertIsNone(self.frozen_approval())

    def test_late_design_receipt_does_not_refreeze_or_reopen_audit(self):
        self.change('tests/test_local.py', 'assert True\n')
        head = self.commit()
        first = self.check(self.base, head)['result']
        self.assertIsNone(self.frozen_approval())

        message = self.verdict()
        self.carried(message, self.base, head)
        freeze = self.shown(self.item_piece)['freeze']
        self.assertEqual(freeze['piece_revision'], first['freeze']['piece_revision'])
        self.assertEqual(self.sql('SELECT count(*) FROM pipeline_piece_freezes'), [(1,)])
        self.assertFalse(self.check(self.base, head)['result']['changed'])

    def test_repeating_a_freeze_after_hold_keeps_history_and_reports_review_needed(self):
        message = self.verdict()
        self.change('tests/test_local.py', 'assert True\n')
        head = self.commit()
        record = self.carried(message, self.base, head)
        self.verdict(decision='hold')
        version = self.version(self.item_piece)
        output = self.check(self.base, head, plain=True)
        self.assertIn('Design review needed', output)
        self.assertNotIn('Design approval carries', output)
        self.assertEqual(self.frozen_approval(), record)
        self.assertEqual(self.version(self.item_piece), version)

    def test_stale_message_revision_never_records_a_carry(self):
        message = self.verdict()
        source = self.current_source()
        self.assertIsNotNone(source)
        self.committed(self.command('message.edit',
            {'body': f'Design hold: 1 at {self.approved_head} from {self.base}.'}, {'message_id': message},
            {'message_revision': source['message_revision']}, actor='agent-b'))
        args = {'base_commit': self.base, 'head_commit': self.approved_head, 'files': ['web/card.mjs'],
                'design_comparison': {'source': source, 'approved_digest': 'a' * 64, 'candidate_digest': 'a' * 64}}
        version = self.version(self.item_piece)
        result = self.command('pipeline.freeze', args, {'piece_id': self.item_piece},
                              {'piece_revision': version}, actor='agent-a')
        self.rejected(result, 'DESIGN_APPROVAL_CHANGED')
        self.assertIsNone(self.shown(self.item_piece)['freeze'])
        self.assertEqual(self.version(self.item_piece), version)

    def test_legacy_verdict_cannot_use_a_base_frozen_after_approval(self):
        self.post(f'Approved: 1 at {self.approved_head}.', actor='agent-b', topic=self.topic)
        self.check(self.base, self.approved_head)
        self.assertIsNone(self.current_source())

    def test_existing_exact_freeze_binds_old_verdict_without_printed_base(self):
        self.check(self.base, self.approved_head)
        message = self.post(f'@agent-a **Approved: 1 at {self.approved_head}.** Preview approved.',
                            actor='agent-b', topic=self.topic, addressees=['agent-a'], intent='tell')
        self.change('tests/test_local.py', 'assert True\n')
        self.carried(message, self.base, self.commit())


def load_tests(loader, tests, pattern):
    return unittest.TestSuite(DesignApproval991(name) for name in DesignApproval991.__dict__
                              if name.startswith('test_'))
