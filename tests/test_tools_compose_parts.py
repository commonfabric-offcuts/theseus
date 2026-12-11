from __future__ import annotations

from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from tools import base_move, browser_parts, ci_known_reds, compose_parts, compose_receipts, deploy, known_reds, own_case_receipt, release_check


def json_bytes(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode()


class HistoricalComposePool(unittest.TestCase):
    def test_exact_filtered_pool_receipt_keeps_its_historical_phase_plan(self):
        title = 'item 652 sends the saved message'
        names = [engine + ' ' + title for engine in compose_receipts.ENGINES]
        phases = compose_receipts.LEGACY_PHASES
        native = {'results': [{'name': name, 'passed': True, 'ms': 1} for name in names],
                  'browserClosed': True, 'harnessCompleted': True, 'plannedPhases': phases, 'completedPhases': phases,
                  'fixtureExitCode': 0, 'fixtureExitSignal': None, 'fixtureErrors': '',
                  'shortFixture': {'exitCode': 0, 'exitSignal': None, 'errors': ''}, 'measured': [], 'shots': []}
        log = '\n'.join(['PASS ' + name for name in names] + ['2 passed, 0 failed']) + '\n'
        files = {'c1/evidence/native.json': json_bytes(native), 'c1/native-compose.log': log.encode()}
        step = {'counts': {'tests': 2, 'pass': 2, 'fail': 0, 'failed': [], 'browser_closed': True}}
        expected = [(compose_parts.MODE, title, None, engine) for engine in compose_receipts.ENGINES]
        actual, _ = own_case_receipt.compose_results(files, step, 'item 652', expected)
        self.assertEqual(actual, expected)
        files['c1/evidence/native.json'] = json_bytes(dict(native, completedPhases=phases[:-1]))
        with self.assertRaisesRegex(base_move.Refused, 'phase or teardown'):
            own_case_receipt.compose_results(files, step, 'item 652', expected)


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

    def receipt(self, index, edit=lambda report: None):
        assignment = self.plan[index - 1]
        engine = assignment['engine']
        out = self.root / ('check-%d' % (index - 1))
        path = out / 'native/compose/native.json'
        path.parent.mkdir(parents=True, exist_ok=True)
        phase = assignment['groups'][0]['phase']
        phases = [phase + ':' + engine]
        report = {'composePart': {'index': index, 'assignment': assignment['id']}, 'results': [
            {'name': name, 'passed': nth == 0, 'actionRan': True, 'cleanupComplete': True, 'receiptPhase': phase}
            for nth, name in enumerate(self.names[index - 1])
        ], 'filter': '', 'partition': None, 'fixtureErrors': '', 'harnessError': None, 'browserClosed': True,
            'harnessCompleted': True, 'fixtureExitSignal': None, 'fixtureExitCode': 0,
            'shortFixture': {'exitCode': 0, 'exitSignal': None, 'errors': ''},
            'plannedPhases': phases, 'completedPhases': phases, 'pencilMutationSkips': [],
            'phaseCleanupEvidence': [
                {'phase': phase, 'engine': engine, 'primary': None, 'browserCloseError': None, 'browserClosed': True}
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
        raw = json_bytes({'commit': self.commit, 'tree_unchanged': True, 'only': [compose_parts.MODE],
                          'tree_after': {'head': self.commit, 'changes': ''}, 'steps': [result]})
        (out / 'summary.json').write_bytes(raw)
        (out / 'run.json').write_bytes(json_bytes({
            'merge': {'sha': self.commit, 'tree': self.tree}, 'run': {'id': '22', 'attempt': '1'},
            'summary_sha256': sha256(raw).hexdigest(),
            'shard': {'name': 'browser Compose ' + assignment['id'], 'steps': [compose_parts.MODE]}
        }))
        return result, out, report

    def test_producer_plan_requires_each_part_once(self):
        plan = compose_parts.jobs()
        self.assertEqual(browser_parts.planned_parts(plan), {compose_parts.MODE})
        for broken in (plan[:-1], plan + plan[:1]):
            with self.assertRaisesRegex(ValueError, 'exactly its planned parts'):
                browser_parts.planned_parts(broken)
        for edits in ({'name': 'arbitrary job'}, {'steps': 'native-compose,native-rail'}, {'timeout_minutes': 100}):
            with self.subTest(edits=edits), self.assertRaisesRegex(ValueError, 'reviewed dedicated shard'):
                browser_parts.planned_parts([dict(plan[0], **edits), *plan[1:]])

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
        self.assertEqual(combined['counts']['failed'], ['chromium β', 'webkit β'])
        self.assertFalse(combined['passed'])
        self.assertEqual(combined['counts']['tests'], 4)

    def test_direct_deploy_refuses_a_complete_bounded_bundle_from_another_attempt(self):
        def all_pass(report):
            for row in report['results']:
                row['passed'] = True

        one, _, _ = self.receipt(1, all_pass)
        two, _, _ = self.receipt(2, all_pass)
        combined = browser_parts.join(compose_parts.MODE, [one, two])
        self.assertTrue(release_check.ran_whole(combined))
        self.assertTrue(combined['passed'])
        other = [{'name': name, 'passed': True, 'exit': 0}
                 for name in release_check.REQUIRED if name != compose_parts.MODE]
        folder = self.root / 'release-check'
        folder.mkdir()
        summary = folder / 'summary.json'
        # Both original shards belong to attempt 1. A summary claiming
        # attempt 2 cannot authenticate which attempt the deploy selected.
        summary.write_bytes(json_bytes({
            'tool': release_check.TOOL, 'commit': self.commit, 'tree_unchanged': True, 'passed': True,
            'run': {'id': '22', 'attempt': '2'}, 'steps': [combined, *other],
            'combined_from': ['check-0/summary.json', 'check-1/summary.json'],
        }))
        self.assertEqual(release_check.judge_summary(summary, self.commit), ([], []))
        judge = release_check.judge_summary_document

        def judge_and_replace_summary(*args, **kwargs):
            result = judge(*args, **kwargs)
            # A later summary read would not see the bounded receipt used
            # for the release-check verdict.
            summary.write_bytes(json_bytes({'steps': other}))
            return result

        with patch.object(release_check, 'judge_summary_document', side_effect=judge_and_replace_summary), \
                patch.object(deploy, 'admit') as admit, patch.object(deploy, 'record'):
            with self.assertRaisesRegex(deploy.Refused, 'bounded Compose requires authenticated train evidence'):
                deploy.deploy(SimpleNamespace(), self.commit, self.root / 'deploy', summary, dry=True)
        admit.assert_not_called()

    def test_a_bounded_live_summary_cannot_admit_a_standalone_known_red(self):
        one, _, _ = self.receipt(1)
        two, _, _ = self.receipt(2)
        combined = browser_parts.join(compose_parts.MODE, [one, two])
        summary = self.root / 'live-summary.json'
        summary.write_bytes(json_bytes({
            'tool': release_check.TOOL, 'commit': self.commit, 'tree_unchanged': True, 'steps': [combined],
        }))
        with self.assertRaisesRegex(known_reds.Refused, 'bounded Compose requires authenticated train evidence'):
            known_reds.live_cases({'step': compose_parts.MODE, 'live_summary': str(summary)}, self.commit)

    def test_failed_normal_control_never_attests_pencil_mutation_gating(self):
        self.plan[0]['groups'][0].update(phase='runPencil', select='mutation-controls')
        step, _, report = self.receipt(1)
        with self.assertRaisesRegex(ValueError, 'failed normal control'):
            compose_parts.read_part(report, step['browser_part'], 1)

    def test_ci_cases_refuse_unrun_duplicate_and_out_of_order_rows(self):
        for edit in (lambda r: r['results'][0].update(actionRan=False),
                     lambda r: r['results'][1].update(name=r['results'][0]['name']),
                     lambda r: r['results'].reverse(),
                     lambda r: r['results'][0].update(cleanupComplete=False),
                     lambda r: r['phaseCleanupEvidence'][0].update(browserClosed=False),
                     lambda r: r.update(harnessCompleted=False)):
            with self.subTest(edit=edit):
                step, out, report = self.receipt(1, edit)
                inventory = [ci_known_reds.identity(row) for row in report['results']]
                with self.assertRaises(ci_known_reds.Refused):
                    ci_known_reds.cases(step, out, inventory)

    def test_ci_refuses_a_swapped_original_native_receipt(self):
        step, out, report = self.receipt(1)
        changed = deepcopy(report)
        changed['phaseCleanupEvidence'][0]['browserClosed'] = False
        (out / 'native/compose/native.json').write_bytes(json_bytes(changed))
        inventory = [ci_known_reds.identity(row) for row in report['results']]
        with self.assertRaisesRegex(ci_known_reds.Refused, 'producer summary digest'):
            ci_known_reds.cases(step, out, inventory)


class PencilProof(unittest.TestCase):
    def test_checked_source_and_mutation_cleanup_are_required(self):
        css = 'web/aim.css'
        composer = 'web/inline-composer.mjs'
        inputs = {'tests/reader_compose_native.mjs': b"  {name:'blur',file:'web/aim.css',from:'a',to:'b'},",
                  css: b'original checked css', composer: b'original checked composer'}
        original = sha256(inputs[css]).hexdigest()
        mutant = sha256(b'mutated css').hexdigest()
        name = 'webkit item 673 mutant blur: floats at the bottom'
        rows = [{'name': name, 'passed': True, 'expectedFailure': True, 'mutationCaught': True, 'observedPassed': False},
                {'name': name.replace(' mutant ', ' restored '), 'passed': True}]
        proof = {'engine': 'webkit', 'name': 'blur', 'file': css,
                 'originalSha256': original, 'mutantSha256': mutant, 'servedMutantSha256': mutant,
                 'restoredSha256': original, 'servedRestoredSha256': original}
        report = {'pencilInputHashes': {css: original, composer: sha256(inputs[composer]).hexdigest()},
                  'pencilMutations': [{'engine': 'webkit', 'name': 'blur', 'case': name, 'file': css,
                                       'applied': True, 'caught': True, 'proof': proof}],
                  'pencilCleanupEvidence': [{'label': 'page routes', 'engine': 'webkit', 'routes': [{'settled': True}],
                                             'cleanup': []},
                                            {'label': 'mutation blur', 'engine': 'webkit', 'primary': None, 'cleanup': []}]}
        compose_parts.verify_mutations(rows, report, read_source=inputs.__getitem__)
        with self.assertRaisesRegex(ValueError, 'original digest'):
            compose_parts.verify_mutations(rows, report, read_source=dict(inputs, **{css: b'other tree'}).__getitem__)
        cross_file = deepcopy(report)
        entry = cross_file['pencilMutations'][0]
        cross_original = report['pencilInputHashes'][composer]
        entry['file'] = composer
        entry['proof'].update(file=composer, originalSha256=cross_original,
                              restoredSha256=cross_original, servedRestoredSha256=cross_original)
        with self.assertRaisesRegex(ValueError, 'checked rule file'):
            compose_parts.verify_mutations(rows, cross_file, read_source=inputs.__getitem__)
        bad_restoration = deepcopy(report)
        bad_restoration['pencilMutations'][0]['proof']['servedRestoredSha256'] = mutant
        with self.assertRaisesRegex(ValueError, 'exact restored source'):
            compose_parts.verify_mutations(rows, bad_restoration, read_source=inputs.__getitem__)
        with self.assertRaisesRegex(ValueError, 'missing Pencil mutation proofs'):
            compose_parts.verify_mutations(rows, dict(report, pencilMutations=None), read_source=inputs.__getitem__)
        with self.assertRaisesRegex(ValueError, 'missing or duplicated'):
            compose_parts.verify_mutations(rows, dict(report, pencilCleanupEvidence=[]),
                                           read_source=inputs.__getitem__)
        caught_assertion = 'AssertionError: the checked mutation produced the expected failure'
        nested = deepcopy(report)
        nested['pencilCleanupEvidence'].append({'label': 'late agent menu', 'engine': 'webkit',
                                                'primary': caught_assertion, 'cleanup': []})
        with self.assertRaisesRegex(ValueError, 'unexpected primary'):
            compose_parts.verify_mutations(rows, nested, read_source=inputs.__getitem__)
        rows[0]['error'] = 'AggregateError: ' + caught_assertion
        compose_parts.verify_mutations(rows, nested, read_source=inputs.__getitem__)
        nested['pencilCleanupEvidence'][-1]['engine'] = 'chromium'
        with self.assertRaisesRegex(ValueError, 'unexpected primary'):
            compose_parts.verify_mutations(rows, nested, read_source=inputs.__getitem__)
        outer = deepcopy(report)
        outer['pencilCleanupEvidence'][1]['primary'] = caught_assertion
        with self.assertRaisesRegex(ValueError, 'unexpected primary'):
            compose_parts.verify_mutations(rows, outer, read_source=inputs.__getitem__)
        unclean = deepcopy(report)
        unclean['pencilCleanupEvidence'][0]['routes'][0]['settled'] = False
        with self.assertRaisesRegex(ValueError, 'cleanup reported an error'):
            compose_parts.verify_mutations(rows, unclean, read_source=inputs.__getitem__)


class PythonPartitionProof(unittest.TestCase):
    def test_partition_log_binds_timing_and_check_count_to_assigned_files(self):
        with TemporaryDirectory() as folder:
            out = Path(folder)
            tests = 'tests/test_sample.py'
            name = 'test_one (test_sample.Sample)'
            plan = {'name': 'python units 1 of 2', 'python_shard': '1/2', 'files': [tests]}
            identity = {'index': 1, 'total': 2, 'files': [tests]}
            raw = {'checkout': folder, 'python_shard': identity}
            receipt = {'shard': {'name': plan['name']}}
            argv = ['/python', folder + '/tools/unit_shards.py', '--root', folder, '--shard', '1/2']
            log = out / 'python-units.log'

            def write(case_log, timing, count):
                counts, _ = release_check.python_counts(case_log, allow_empty=True)
                log.write_text(case_log + json.dumps({
                    'unit_shards': 1, 'tests': count, 'python_shard': identity, 'timing': timing}) + '\n')
                return {'name': 'python-units', 'argv': argv, 'counts': counts, 'timing': timing,
                        'python_shard': identity}

            text = name + ' ... ok\n\nRan 1 test in 0.01s\n\nOK\n'
            timing = {'wall_seconds': 0.02, 'files': {tests: 0.01}, 'slowest_tests': []}
            step = write(text, timing, 1)
            self.assertEqual(ci_known_reds.python_partition(step, raw, plan, receipt, out),
                             {ci_known_reds.key({'name': name})})
            step = write(text, dict(timing, files={'tests/test_unassigned.py': 0.01}), 1)
            with self.assertRaisesRegex(ci_known_reds.Refused, 'wrong Python partition log metadata'):
                ci_known_reds.python_partition(step, raw, plan, receipt, out)
            step = write('\nRan 0 tests in 0.00s\n\nOK\n', dict(timing, files={}), 1)
            with self.assertRaisesRegex(ci_known_reds.Refused, 'wrong Python partition log metadata'):
                ci_known_reds.python_partition(step, raw, plan, receipt, out)
