from __future__ import annotations

from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from tools import browser_parts, ci_known_reds, compose_parts, known_reds, release_check


def json_bytes(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode()


class ComposeParts(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.commit = 'c' * 40
        self.tree = 'd' * 40
        self.names = [['chromium α', 'chromium β'], ['webkit α', 'webkit β']]
        self.plan = [
            {'id': engine, 'engine': engine, 'groups': [
                {'phase': 'run', 'select': 'all', 'count': len(names), 'sha256': sha256(json_bytes(names)).hexdigest()}
            ]}
            for engine, names in zip(('chromium', 'webkit'), self.names)
        ]
        override = patch.object(compose_parts, 'plan', return_value=self.plan)
        override.start()
        self.addCleanup(override.stop)
        self.native = ci_known_reds.NATIVE[compose_parts.MODE]

    def receipt(self, index, edit=lambda report: None, tree=None):
        assignment = self.plan[index - 1]
        engine = assignment['engine']
        out = self.root / ('check-%d' % (index - 1))
        path = out / 'native/compose/native.json'
        path.parent.mkdir(parents=True, exist_ok=True)
        phases = ['run:' + engine]
        report = {'composePart': {'index': index, 'assignment': assignment['id']}, 'results': [
            {'name': name, 'passed': nth == 0, 'actionRan': True, 'cleanupComplete': True, 'receiptPhase': 'run'}
            for nth, name in enumerate(self.names[index - 1])
        ], 'filter': '', 'partition': None, 'fixtureErrors': '', 'harnessError': None, 'browserClosed': True,
            'harnessCompleted': True, 'fixtureExitSignal': None, 'fixtureExitCode': 0,
            'shortFixture': {'exitCode': 0, 'exitSignal': None, 'errors': ''},
            'plannedPhases': phases, 'completedPhases': phases, 'pencilMutationSkips': [],
            'phaseCleanupEvidence': [
                {'phase': 'run', 'engine': engine, 'primary': None, 'browserCloseError': None, 'browserClosed': True}
            ]}
        edit(report)
        report_bytes = json_bytes(report)
        path.write_bytes(report_bytes)
        counts, good = release_check.native_counts(self.native, path.parent)
        part = dict(report['composePart'], report_sha256=sha256(report_bytes).hexdigest())
        result = {'name': compose_parts.MODE, 'tool': self.native.harness, 'argv': [
            'node', self.native.harness, '/chrome', str(path.parent), '', str(index)
        ], 'browser_part': part, 'counts': counts, 'passed': good, 'exit': 0 if good else 1,
            'started_at': str(index), 'finished_at': str(index)}
        (out / (compose_parts.MODE + '.log')).write_text('the cases finished\n')
        raw = json_bytes({'commit': self.commit, 'tree_unchanged': True,
                          'tree_after': {'head': self.commit, 'changes': ''}, 'steps': [result]})
        (out / 'summary.json').write_bytes(raw)
        (out / 'run.json').write_bytes(json_bytes({
            'merge': {'sha': self.commit, 'tree': tree or self.tree}, 'run': {'id': '22', 'attempt': '1'},
            'summary_sha256': sha256(raw).hexdigest()
        }))
        return result, out, report

    def summary(self, *parts):
        return {'commit': self.commit, 'steps': parts,
                'combined_from': ['check-0/summary.json', 'check-1/summary.json']}

    def test_producer_plan_requires_each_part_once(self):
        plan = compose_parts.jobs()
        self.assertEqual(browser_parts.planned_parts(plan), {compose_parts.MODE})
        for broken in (plan[:-1], plan + plan[:1]):
            with self.assertRaisesRegex(ValueError, 'exactly its planned parts'):
                browser_parts.planned_parts(broken)

    def test_local_quarantine_reads_only_the_bound_part(self):
        step, out, _ = self.receipt(1)
        self.assertEqual(list(known_reds.ended_cases(out, step, 'this run', allow_compose_part=True)), ['chromium β'])
        with self.assertRaises(known_reds.Refused):
            known_reds.ended_cases(out, step, 'the candidate', allow_compose_part=False)
        bad, out, _ = self.receipt(1, lambda row: row['results'][0].update(cleanupComplete=False))
        with self.assertRaisesRegex(known_reds.Refused, 'did not clean up'):
            known_reds.ended_cases(out, bad, 'this run', allow_compose_part=True)

    def test_join_preserves_the_actual_reds(self):
        one, _, _ = self.receipt(1)
        two, _, _ = self.receipt(2)
        combined = browser_parts.join(compose_parts.MODE, [two, one])
        self.assertTrue(release_check.ran_whole(combined))
        reds = known_reds.joined_compose_cases(self.summary(combined), self.root / 'release-check',
                                              combined, expected_tree=self.tree)
        self.assertEqual(list(reds), ['chromium β', 'webkit β'])
        self.assertFalse(combined['passed'])
        self.assertEqual(combined['counts']['tests'], 4)

    def test_ci_cases_refuse_unrun_duplicate_and_out_of_order_rows(self):
        for edit in (lambda r: r['results'][0].update(actionRan=False),
                     lambda r: r['results'][1].update(name=r['results'][0]['name']),
                     lambda r: r['results'].reverse(),
                     lambda r: r['results'][0].update(cleanupComplete=False),
                     lambda r: r.update(harnessCompleted=False)):
            with self.subTest(edit=edit):
                step, out, report = self.receipt(1, edit)
                inventory = [ci_known_reds.identity(row) for row in report['results']]
                with self.assertRaises(ci_known_reds.Refused):
                    ci_known_reds.cases(step, out, inventory)

    def test_deploy_refuses_wrong_tree_or_swapped_native_receipt(self):
        one, out, report = self.receipt(1)
        two, _, _ = self.receipt(2, tree='e' * 40)
        combined = browser_parts.join(compose_parts.MODE, [one, two])
        with self.assertRaisesRegex(known_reds.Refused, 'different source, tree or summary'):
            known_reds.joined_compose_cases(self.summary(combined), self.root / 'release-check',
                                            combined, expected_tree=self.tree)
        two, _, _ = self.receipt(2)
        combined = browser_parts.join(compose_parts.MODE, [one, two])
        replaced = deepcopy(report)
        replaced['phaseCleanupEvidence'][0]['browserClosed'] = False
        (out / 'native/compose/native.json').write_bytes(json_bytes(replaced))
        with self.assertRaisesRegex(known_reds.Refused, 'producer summary digest'):
            known_reds.joined_compose_cases(self.summary(combined), self.root / 'release-check',
                                            combined, expected_tree=self.tree)
