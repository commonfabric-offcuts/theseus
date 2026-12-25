from __future__ import annotations

import hashlib
import json
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import zipfile

from tools import deploy, gauntlet_admission
from tools.landing import decisions


class DevLookaheadFacts(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.repo = Path(directory.name)
        self.git('init', '-q')
        self.git('config', 'user.name', 'Lookahead Fixture')
        self.git('config', 'user.email', 'lookahead@example.test')
        self.write('aim_next/store.py', 'SCHEMA_VERSION = "83"\n')
        self.write('.github/workflows/checks.yml', 'name: Checks\n')
        self.write('.github/check-baseline.json', '{}\n')
        self.write('.github/check-weights.json', '{}\n')
        self.git('add', '.')
        self.git('commit', '-qm', 'Predicted predecessor')
        self.base = self.git('rev-parse', 'HEAD')
        self.write('aim_next/migrations.py', 'value = 1\n')
        self.git('add', '.')
        self.git('commit', '-qm', 'Frozen source')
        self.source = self.git('rev-parse', 'HEAD')
        self.source_tree = self.git('rev-parse', 'HEAD^{tree}')
        self.sources = [{'piece_id': 'p-fixture', 'items': [316],
                         'freeze': {'head_commit': self.source, 'base_commit': self.base, 'judged': True,
                                    'files': ['aim_next/migrations.py'], 'piece_revision': 1,
                                    'by': 'builder', 'at_ms': 5},
                         'approval': {'by': 'audit', 'at_ms': 10, 'seq': 15}}]

    def git(self, *args):
        return subprocess.check_output(['git', '-C', str(self.repo), *args], text=True).strip()

    def write(self, path, contents):
        target = self.repo / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(contents)

    def merge(self, base, message):
        return self.git('commit-tree', self.source_tree, '-p', base, '-p', self.source, '-m', message)

    def facts(self, merge, branch='release/first-01', sources=None):
        self.assertTrue(hasattr(gauntlet_admission, 'lookahead_facts'), 'protected lookahead freeze facts are missing')
        return gauntlet_admission.lookahead_facts(
            self.repo, branch, merge, self.sources if sources is None else sources)

    def test_a_new_merge_id_preserves_the_facts_for_an_equal_predecessor(self):
        frozen = self.merge(self.base, 'Predicted release')
        actual_base = self.git('commit-tree', self.git('rev-parse', self.base + '^{tree}'),
                               '-p', self.base, '-m', 'Landed predecessor')
        actual = self.merge(actual_base, 'Actual release')
        self.assertNotEqual(frozen, actual)
        early = self.facts(frozen)
        self.assertEqual(early, self.facts(actual))
        self.assertTrue(hasattr(gauntlet_admission, 'verify_lookahead_facts'), 'protected lookahead verification is missing')
        gauntlet_admission.verify_lookahead_facts(early, self.facts(actual))
        self.assertEqual(early['predecessor']['schema'], '83')
        self.assertEqual(early['candidate_tree'], self.source_tree)
        self.assertEqual(early['source_head'], self.source)

    def test_a_changed_predecessor_changes_the_facts_and_a_foreign_branch_refuses(self):
        frozen = self.merge(self.base, 'Predicted release')
        self.git('checkout', '-q', '--detach', self.base)
        self.write('.github/check-baseline.json', '{"changed":true}\n')
        self.git('add', '.')
        self.git('commit', '-qm', 'Changed predecessor input')
        changed = self.merge(self.git('rev-parse', 'HEAD'), 'Changed release')
        self.assertNotEqual(self.facts(frozen), self.facts(changed))
        with self.assertRaisesRegex(gauntlet_admission.Refused, 'predecessor'):
            gauntlet_admission.verify_lookahead_facts(self.facts(frozen), self.facts(changed))
        with self.assertRaisesRegex(gauntlet_admission.Refused, 'Dev release branch'):
            self.facts(frozen, branch='release/live73')

    def test_changed_approval_changes_the_facts(self):
        merge = self.merge(self.base, 'Predicted release')
        updated = dict(self.sources[0], approval={'by': 'audit', 'at_ms': 11, 'seq': 16})
        self.assertNotEqual(self.facts(merge), self.facts(merge, sources=[updated]))
        with self.assertRaisesRegex(gauntlet_admission.Refused, 'sources'):
            gauntlet_admission.verify_lookahead_facts(self.facts(merge), self.facts(merge, sources=[updated]))

    def protected_record(self, *, changed_history=False):
        early = self.merge(self.base, 'Early proposed merge\n\nPipeline: 316')
        base_tree = self.git('rev-parse', self.base + '^{tree}')
        current = self.git('commit-tree', base_tree, '-p', self.base, '-m', 'Actual Dev')
        candidate = self.merge(current, 'Actual merge\n\nPipeline: 316')
        dev, early_ref = gauntlet_admission.DEV_LOOKAHEAD_BRANCH, gauntlet_admission.DEV_EARLY_BRANCH
        controller_path = gauntlet_admission.DEV_LOOKAHEAD_WORKFLOW
        repository = 'fixture/theseus'
        repo = {'full_name': repository}
        handle = 'refs/heads/trusted-default'
        head, workflow_head = self.source, '1' * 40
        history = b'{"runs":[17]}'
        validation = b'{"passed":true}'
        details_url = 'https://github.com/' + repository + '/actions/runs/72'
        check = {'id': 73, 'head_sha': head, 'name': 'Verdict for ' + dev, 'external_id': '71-1',
                 'status': 'completed', 'conclusion': 'success',
                 'app': gauntlet_admission.train.VERDICT_APP, 'details_url': details_url}
        pull = {'number': 78, 'head': {'sha': head, 'repo': repo},
                'base': {'sha': current, 'ref': dev, 'repo': repo}}
        run_pull = {'number': 79, 'head': {'sha': head}, 'base': {'sha': self.base, 'ref': early_ref}}
        run = {'id': 71, 'run_attempt': 1, 'head_sha': head, 'workflow_id': 80, 'event': 'pull_request',
               'name': 'Checks', 'path': '.github/workflows/checks.yml', 'status': 'completed', 'conclusion': 'failure',
               'repository': repo, 'head_repository': repo, 'run_started_at': '2026-12-02T19:00:00Z',
               'pull_requests': [run_pull]}
        controller = {'id': 72, 'run_attempt': 1, 'head_sha': workflow_head, 'head_branch': 'trusted-default',
                      'workflow_id': 81, 'event': 'workflow_dispatch', 'path': controller_path,
                      'name': 'Dev Lookahead Verdict', 'status': 'completed', 'conclusion': 'success', 'repository': repo}
        state = {
            'producer': {'run_id': '71', 'run_attempt': '1', 'head_sha': head,
                         'pull_request': {'number': 79, 'base_ref': early_ref, 'base_sha': self.base}},
            'controller': {'run_id': '72', 'run_attempt': '1', 'workflow_sha': workflow_head,
                           'workflow_ref': repository + '/' + controller_path + '@' + handle},
            'base_comparison': {'at_run': {'sha': self.base, 'tree': base_tree},
                                'current': {'sha': self.base, 'tree': base_tree, 'ref': early_ref,
                                            'head_sha': head, 'number': 79}},
            'merge': {'first_parent': self.base, 'second_parent': head,
                      'tree': self.source_tree, 'rebuilt': self.source_tree},
            'dev_lookahead': {'current_base': current, 'source_head': head, 'tested_base': self.base,
                              'facts': self.facts(early), 'landing_pr': {'number': 78, 'head': head,
                                                                          'base': current, 'ref': dev},
                              'comparison': {'known_runs_sha256': hashlib.sha256(history).hexdigest(),
                                             'validation_sha256': hashlib.sha256(validation).hexdigest()}},
        }
        path = self.repo / 'proof.zip'
        with zipfile.ZipFile(path, 'w') as archive:
            archive.writestr('producer.json', json.dumps(state))
            archive.writestr('check-run.json', json.dumps(check))
            archive.writestr('history/known-runs.json', b'{}' if changed_history else history)
            archive.writestr('validation.json', validation)
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        routes = {
            '/actions/runs/71': run, '/actions/runs/72': controller, '/pulls/78': pull, '/check-runs/73': check,
            '/actions/workflows/80': {'id': 80, 'path': run['path']},
            '/actions/workflows/81': {'id': 81, 'path': controller_path}, '': {'default_branch': 'trusted-default'},
            '/git/ref/heads/trusted-default': {'object': {'sha': workflow_head}},
            '/actions/artifacts/82': {'id': 82, 'name': 'verdict-71-1-c1', 'digest': 'sha256:' + digest,
                                      'workflow_run': {'id': 72, 'head_sha': workflow_head}},
        }
        prefix = 'repos/' + repository
        github = SimpleNamespace(get=lambda route: routes[route[len(prefix):]])
        selectors = {'pr': 78, 'run': 71, 'check': 73,
                     'lookahead': {'id': 82, 'archive': {'path': str(path), 'sha256': digest}}}
        return SimpleNamespace(repository=repository, release_branch=dev, live=self.repo), candidate, current, selectors, github

    def test_authenticates_separate_early_and_landing_pull_requests(self):
        config, candidate, current, selectors, github = self.protected_record()
        observed = gauntlet_admission._producer(config, candidate, current, self.git, selectors, github)
        self.assertEqual(observed['base_commit'], current)
        self.assertEqual(observed['protected_lookahead']['tested_base'], self.base)
        self.assertEqual(observed['protected_lookahead']['original_pr']['number'], 79)
        self.assertEqual(observed['pr'], 78)

    def test_changed_comparison_refuses_even_in_a_controller_archive(self):
        config, candidate, current, selectors, github = self.protected_record(changed_history=True)
        with self.assertRaisesRegex(gauntlet_admission.Refused, 'comparison inputs differ'):
            gauntlet_admission._producer(config, candidate, current, self.git, selectors, github)

    def test_a_new_controller_tip_requires_a_refresh(self):
        config, candidate, current, selectors, github = self.protected_record()
        observed = github.get
        github.get = lambda route: ({'object': {'sha': '2' * 40}} if route.endswith('/git/ref/heads/trusted-default')
                                    else observed(route))
        with self.assertRaisesRegex(gauntlet_admission.Refused, 'controller branch moved'):
            gauntlet_admission._producer(config, candidate, current, self.git, selectors, github)

    def test_admission_rechecks_approval_after_the_protected_refresh(self):
        config, candidate, current, selectors, github = self.protected_record()
        self.git('checkout', '-q', '--detach', current)
        source = self.sources[0]
        piece = {'id': source['piece_id'], 'items': source['items'], 'freeze': source['freeze'],
                 'approval': source['approval'], 'version': 2}

        def run(argv):
            return subprocess.run(argv, capture_output=True, text=True)

        with patch.object(gauntlet_admission, '_approval_snapshot', return_value=([piece], {316}, 3, None)):
            result = gauntlet_admission.admit(config, candidate, run, producer=selectors, github=github)
            self.assertEqual(result['producer']['lookahead']['candidate_tree'], self.source_tree)
            piece['approval'] = {'by': 'audit', 'at_ms': 12, 'seq': 17}
            with self.assertRaisesRegex(gauntlet_admission.Refused, 'lookahead sources changed'):
                gauntlet_admission.admit(config, candidate, run, producer=selectors, github=github)
        with patch.object(gauntlet_admission, '_approval_snapshot', return_value=([], set(), 4, None)):
            with self.assertRaisesRegex(gauntlet_admission.Refused, 'missing or unapproved items'):
                gauntlet_admission.admit(config, candidate, run, producer=selectors, github=github)

    def test_single_judged_train_requires_the_archive_for_an_early_verdict(self):
        config, candidate, current, selectors, github = self.protected_record()
        self.git('checkout', '-q', '--detach', current)
        train = {'kind': 'judged-first', 'pr': selectors['pr'], 'judgment': {
            'producer_runs': [selectors['run']], 'verdict_checks': [selectors['check']], 'audit': 'm-fixture'}}
        with patch.object(gauntlet_admission, '_approval_snapshot', return_value=([], set(), 4, None)):
            with self.assertRaisesRegex(deploy.Refused, 'early Dev Verdict requires.*archive'):
                deploy.admit(config, candidate, trained=train, github=github)

    def add_standard_verdict(self, github, number):
        original_get = github.get

        def get(route):
            if route.endswith('/check-runs/%d' % number):
                found = original_get('repos/fixture/theseus/check-runs/73')
                return dict(found, id=number, conclusion='failure',
                            details_url='https://github.com/fixture/theseus/actions/runs/75')
            if route.endswith('/actions/runs/75'):
                found = original_get('repos/fixture/theseus/actions/runs/72')
                return dict(found, id=75, workflow_id=76, path='.github/workflows/verdict.yml',
                            name='Verdict', event='workflow_run', conclusion='failure')
            if route.endswith('/actions/workflows/76'):
                return {'id': 76, 'path': '.github/workflows/verdict.yml'}
            return original_get(route)

        github.get = get

    def test_single_judged_train_refuses_mixed_verdicts_before_and_after_merge(self):
        config, candidate, current, selectors, github = self.protected_record()
        self.git('checkout', '-q', '--detach', current)
        self.add_standard_verdict(github, 74)
        judgment = {'producer_runs': [selectors['run']], 'verdict_checks': [74, selectors['check']],
                    'audit': 'm-fixture'}
        options = decisions.admission_options('judged-first', deploy.admit, judgment, selectors['pr'])
        trained = {'kind': 'judged-first', 'pr': selectors['pr'], 'judgment': {
            **judgment, 'verdict_checks': [{'id': number} for number in judgment['verdict_checks']]}}
        with patch.object(gauntlet_admission, '_approval_snapshot', return_value=([], set(), 4, None)):
            for entry in (options, {'trained': trained}):
                with self.subTest(entry=entry), self.assertRaisesRegex(deploy.Refused, 'exactly one producer and one'):
                    deploy.admit(config, candidate, github=github, **entry)

    def test_standard_red_verdicts_keep_the_single_judged_train_contract(self):
        config, candidate, current, selectors, github = self.protected_record()
        self.git('checkout', '-q', '--detach', current)
        self.add_standard_verdict(github, 74)
        self.add_standard_verdict(github, 77)
        train = {'kind': 'judged-first', 'pr': selectors['pr'], 'judgment': {
            'producer_runs': [selectors['run']], 'verdict_checks': [74, 77], 'audit': 'm-fixture'}}
        with patch.object(gauntlet_admission, '_approval_snapshot', return_value=([], set(), 4, None)):
            result = deploy.admit(config, candidate, trained=train, github=github)
        self.assertEqual(result['items'], [316])
        self.assertIsNone(result['producer'])
