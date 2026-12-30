from __future__ import annotations

"""Direct judged landings retain GitHub's pre-merge PR bindings across both deploy admissions."""

import copy
import hashlib
import json
from pathlib import Path
import shutil
import unittest
from unittest import mock

from tools import deploy, train
from tools.landing import github_commands
import test_judged_train_1087 as bundle1087
import test_tools_train as train_fixture


class MergedEvidence(bundle1087.DeployEntry1087):
    """Local Git merge and real deploy in dry mode, with the host and GitHub replaced."""

    def setUp(self):
        super().setUp()
        repo, number = train_fixture.REPOSITORY, train_fixture.PR
        self.config = self.config._replace(release_branch=train.DEV_RELEASE_BRANCH)
        remote = bundle1087.Remote(self.head, self.L, repository=repo, branch=train.DEV_RELEASE_BRANCH,
                                   pr_number=number)
        self.github.answers.update(remote.rows)
        self.pr = remote.row('/pulls/%d' % number)
        self.pr.update(id=700, merged=False, state='open')
        self.pr['head']['ref'] = 'scratch/judged'
        self.check = remote.row('/check-runs/201')
        self.producer = remote.row('/actions/runs/101')
        self.judgment = json.loads(self.manifest.read_text())['judgment']

    def no_waiters(self, argv, **kwargs):
        response = self.host_run(argv, **kwargs)
        if argv[-2:] == ['view', '-']:
            page = json.loads(response.stdout)
            page['pieces'] = page['pieces'][:1]
            page['facts']['approved_waiting'] = [481]
            response.stdout = json.dumps(page)
        return response

    def capture(self):
        records = {}
        with mock.patch.object(deploy, 'run', self.no_waiters):
            answer = deploy.admit(self.config, self.merged, github=self.github, judgment=self.judgment,
                                  producer={'pr': train_fixture.PR, 'run': 101, 'check': 201}, capture=records)
        self.assertIsNone(answer['producer'])
        self.assertEqual(answer['passed_waiters'], [])
        self.reads = 0
        return records

    def prepare(self, *, retry=False, empty=True, duplicate=False, alter=None):
        folder = self.manifest.parent
        records = copy.deepcopy(self.capture())
        if alter:
            alter(records)
        self.digest = github_commands.save_premerge(folder, 'Pipeline: 481\n', records, Path.write_bytes)
        self.proof = folder / ('PREMERGE-' + self.digest + '.json')
        self.assertEqual(json.loads(self.proof.read_bytes()), records)
        body = (folder / 'JUDGED-MERGE-BODY.txt').read_text()
        if retry:
            self.pr['title'] = 'Later attempt'
            other = github_commands.save_premerge(folder, 'Pipeline: 481\n', self.capture(), Path.write_bytes)
            self.assertNotEqual(self.digest, other)
            self.assertTrue((folder / ('PREMERGE-' + other + '.json')).is_file())
        if duplicate:
            body += 'Theseus-Premerge: ' + self.digest + '\n'
        # The first attempt can have succeeded even if its reply was lost.
        self.merged = self.merge(self.head, onto=self.config.release_branch, trailer=body)
        self.pr.update(state='closed', merged=True, merge_commit_sha=self.merged)
        self.manifest = self.train(self.merged, [self.head], kind='judged-first', judgment=self.judgment)
        if empty:
            self.producer['pull_requests'] = []
            self.check['pull_requests'] = []

    def verify_deploy(self):
        self.trained(self.host_run, self.manifest, self.merged, self.github)
        self.assertEqual(self.reads, 2)
        records = json.loads(self.proof.read_bytes())
        expected = {'sha256': self.digest, 'records': {
            k: hashlib.sha256(json.dumps(v, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
            for k, v in records.items()}}
        for step in ('00-admission', '02-admission'):
            answer = self.evidence_of(step)
            self.assertEqual(answer['premerge'], expected)
            self.assertEqual([w['piece_id'] for w in answer['passed_waiters']], ['p-42'])
            if self.check['conclusion'] == 'failure':
                self.assertIsNone(answer['producer'])
            else:
                self.assertEqual(answer['producer']['run'], 101)
        kept = self.evidence_of('02-release')['record']['measurements']['train']
        self.assertEqual(kept['admission']['premerge'], expected)
        self.assertEqual(kept['judgment']['verdict_checks'][0]['conclusion'], self.check['conclusion'])

    def refused_before_effects(self, reason):
        with self.assertRaisesRegex(deploy.Refused, reason):
            self.deployed(self.host_run, self.manifest, self.merged, self.github)
        self.assertEqual(self.kills, [])
        self.assertEqual(self.fake.written, [])
        self.assertFalse((self.evidence / '02-checks.json').exists())

    def test_premerge_green_recover_first_attempt_in_fresh_folder(self):
        self.prepare(retry=True)
        fresh = self.manifest.parent / 'recovery'
        fresh.mkdir()
        self.manifest = Path(shutil.copyfile(self.manifest, fresh / 'TRAIN.json'))
        self.refused_before_effects('Missing local pre-merge')
        target = fresh / self.proof.name
        target.symlink_to(self.proof)
        self.refused_before_effects('Missing local pre-merge')
        target.unlink()
        target.write_bytes(self.proof.read_bytes() + b'\n')
        self.refused_before_effects('records differ from the merge commit')
        self.proof = Path(shutil.copyfile(self.proof, target))
        self.reads = 0
        self.verify_deploy()

    def test_premerge_zero_waiters_still_rechecks_and_grants_no_producer_credit(self):
        self.prepare()
        self.trained(self.no_waiters, self.manifest, self.merged, self.github)
        self.assertEqual(self.reads, 2)
        for step in ('00-admission', '02-admission'):
            answer = self.evidence_of(step)
            self.assertIsNone(answer['producer'])
            self.assertEqual(answer['passed_waiters'], [])
            self.assertEqual(answer['premerge']['sha256'], self.digest)

    def test_premerge_earlier_waiter_leaves_capture_empty(self):
        self.approval = bundle1087.START - 2
        records = {}
        with mock.patch.object(deploy, 'run', self.host_run), self.assertRaisesRegex(deploy.Refused, 'p-42'):
            deploy.admit(self.config, self.merged, github=self.github, judgment=self.judgment,
                         producer={'pr': train_fixture.PR, 'run': 101, 'check': 201}, capture=records)
        self.assertEqual(records, {})

    def test_premerge_matching_digest_cannot_replace_saved_associations(self):
        self.prepare(alter=lambda records: records['verdict'].update(pull_requests=[]))
        self.refused_before_effects('binding is missing or stale')

    def test_premerge_matching_digest_cannot_replace_the_run_attempt(self):
        self.prepare(alter=lambda records: records['run'].update(run_attempt=2))
        self.refused_before_effects('differs from the preserved producer')

    def test_premerge_conflicting_embedded_identity_refuses(self):
        for owner in (self.producer, self.check):
            linked = owner['pull_requests'][0]
            for row, change in ((linked, {'id': 701}), (linked['head'], {'ref': 'other'}),
                                (linked['base']['repo'], {'full_name': 'other/repo'})):
                with self.subTest(change=change), mock.patch.dict(row, change):
                    with self.assertRaisesRegex(deploy.Refused, 'associated PR'):
                        self.capture()

    def set_repo_ids(self, number):
        for repo in (self.pr['head']['repo'], self.pr['base']['repo'],
                     self.producer['repository'], self.producer['head_repository']):
            repo['id'] = number

    def test_premerge_conflicting_repo_ids_cannot_publish_a_capture(self):
        self.set_repo_ids(10)
        for repo in (self.pr['head']['repo'], self.pr['base']['repo'], self.producer['repository'],
                     self.producer['head_repository'], self.check['pull_requests'][0]['base']['repo']):
            with self.subTest(repo=repo), mock.patch.dict(repo, id=99):
                records = {}
                with mock.patch.object(deploy, 'run', self.no_waiters), self.assertRaisesRegex(
                        deploy.Refused, 'repository ID'):
                    deploy.admit(self.config, self.merged, github=self.github, judgment=self.judgment,
                                 producer={'pr': train_fixture.PR, 'run': 101, 'check': 201}, capture=records)
                self.assertEqual(records, {})

    def test_premerge_preserved_repo_ids_must_match_even_when_live_owners_agree(self):
        self.set_repo_ids(10)
        self.prepare()
        self.set_repo_ids(99)
        self.refused_before_effects('repository ID')

    def test_premerge_rechecks_repo_ids_after_both_pr_lists_clear(self):
        self.set_repo_ids(10)
        self.prepare()
        original = deploy.runner_policy

        def changed(*args, **kwargs):
            self.producer['head_repository']['id'] = 99
            return original(*args, **kwargs)

        with mock.patch.object(deploy, 'runner_policy', side_effect=changed):
            self.refused_before_effects('repository ID')
        self.assertEqual(self.reads, 2)
        self.assertEqual(self.evidence_of('00-admission')['premerge']['sha256'], self.digest)

    def test_premerge_sparse_links_may_omit_repository_ids(self):
        self.set_repo_ids(10)
        self.producer['pull_requests'][0]['head']['repo'] = {'id': 10}
        self.prepare()
        self.verify_deploy()

    def test_premerge_dev_failure_with_later_waiter_keeps_red_judgment(self):
        self.check['conclusion'] = self.producer['conclusion'] = 'failure'
        self.prepare()
        self.verify_deploy()

    def test_premerge_failure_still_refused_for_earlier_waiter(self):
        self.check['conclusion'] = 'failure'
        self.prepare()
        self.approval = bundle1087.START - 2
        self.refused_before_effects('no successful protected Verdict')

    def test_premerge_both_live_associations_remain_valid(self):
        self.prepare(empty=False)
        self.verify_deploy()

    def test_premerge_empty_at_preflight_even_without_waiters_refuses(self):
        self.check['pull_requests'] = self.producer['pull_requests'] = []
        with self.assertRaisesRegex(deploy.Refused, 'binding is missing or stale'):
            self.capture()

    def test_premerge_mixed_missing_null_or_wrong_association_refuses(self):
        self.prepare(empty=False)
        for row in (self.producer, self.check):
            with mock.patch.dict(row):
                row['pull_requests'] = []
                self.refused_before_effects('binding is missing or stale')
                del row['pull_requests']
                self.refused_before_effects('binding is missing or stale')
                row['pull_requests'] = None
                self.refused_before_effects('binding is missing or stale')
                row['pull_requests'] = [{'number': 17}]
                self.refused_before_effects('binding is missing or stale')

    def test_premerge_same_head_different_pr_ref_or_attempt_refuses(self):
        self.prepare()
        with mock.patch.dict(self.pr['head'], ref='other'):
            self.refused_before_effects('differs from its pre-merge record')
        with mock.patch.dict(self.pr, id=701):
            self.refused_before_effects('differs from its pre-merge record')
        self.producer['run_attempt'] = 2
        self.check['external_id'] = '101-2'
        self.refused_before_effects('differs from the preserved producer')

    def test_premerge_merged_pr_is_checked_again_after_train_validation(self):
        self.prepare()
        with mock.patch.object(deploy, 'run', self.host_run):
            self.evidence.mkdir(parents=True, exist_ok=True)
            taken = deploy.take_train(self.config, self.merged, self.evidence, self.manifest, None, self.github)
            for row, change in ((self.pr, {'merged': 1}), (self.pr, {'merge_commit_sha': self.head}),
                                (self.pr['base'], {'sha': self.head}), (self.pr['base'], {'ref': 'wrong'}),
                                (self.pr['head'], {'sha': self.L}), (self.pr['head']['repo'], {'full_name': 'x/y'}),
                                (self.pr['base']['repo'], {'full_name': 'x/y'})):
                with self.subTest(change=change), mock.patch.dict(row, change):
                    with self.assertRaisesRegex(deploy.Refused, 'merged PR|PR source'):
                        deploy.admit(self.config, self.merged, github=self.github, trained=taken, started_landing=True)

    def test_premerge_rechecks_evidence_at_second_floor(self):
        self.prepare()
        original = deploy.runner_policy

        def changed(*args, **kwargs):
            self.proof.write_bytes(self.proof.read_bytes() + b'\n')
            return original(*args, **kwargs)

        with mock.patch.object(deploy, 'runner_policy', side_effect=changed):
            self.refused_before_effects('records differ from the merge commit')
        self.assertEqual(self.reads, 2)

    def test_premerge_duplicate_merge_trailer_refuses(self):
        self.prepare(duplicate=True)
        self.refused_before_effects('exactly one well-formed')

    def test_premerge_unbound_premerge_file_never_supplies_missing_associations(self):
        self.config = self.config._replace(release_branch=train_fixture.BRANCH)
        self.pr['base']['ref'] = train_fixture.BRANCH
        for row in (self.producer, self.check):
            row['pull_requests'][0]['base']['ref'] = train_fixture.BRANCH
        github_commands.save_premerge(self.manifest.parent, 'Pipeline: 481\n', self.capture(), Path.write_bytes)
        self.pr.update(state='closed', merged=True, merge_commit_sha=self.merged)
        self.producer['pull_requests'] = self.check['pull_requests'] = []
        self.refused_before_effects('binding is missing or stale')


def load_tests(loader, tests, pattern):
    return unittest.TestSuite(MergedEvidence(name) for name in loader.getTestCaseNames(MergedEvidence)
                              if name.startswith('test_premerge_'))


if __name__ == '__main__':
    unittest.main()
