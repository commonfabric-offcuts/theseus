from __future__ import annotations

import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from tools import gauntlet_admission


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
        self.write('change.py', 'value = 1\n')
        self.git('add', '.')
        self.git('commit', '-qm', 'Frozen source')
        self.source = self.git('rev-parse', 'HEAD')
        self.source_tree = self.git('rev-parse', 'HEAD^{tree}')
        self.sources = [{'piece_id': 'p-fixture', 'items': [316],
                         'freeze': {'head_commit': self.source},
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
