from __future__ import annotations

import ast
import copy
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from tests import test_step_controls_1070 as S

C = S.CONTROLLER
REFUSAL = "refused: the copy refused post: ReplayError: message.post was not committed: "
ERROR = {'code': 'DIVERGENCE_REASON_REQUIRED',
         'message': 'Reply in an existing dossier or supply a divergence reason for the new stack: Message 2 (m-' + 'a' * 32 + ')',
         'retryable': False, 'details': {'topic_revision': 1}}


def tap(failures=(), count=41):
    failed = set(failures)
    lines = []
    for n in range(count):
        name = 'retained unit %02d' % n
        lines.extend(('# Subtest: ' + name, '%s %d - %s' % ('not ok' if n in failed else 'ok', n + 1, name)))
    return '\n'.join(lines) + '\n# tests %d\n# pass %d\n# fail %d\n# cancelled 0\n# skipped 0\n# todo 0\n' % (count, count-len(failed), len(failed))


class HostedPythonLogCase(unittest.TestCase):
    profile = {'runner_os': 'macOS', 'runner_arch': 'ARM64', 'image_os': 'macos26'}
    skipped_case = 'test_probe_uses_the_actual_hashed_environment (test_passkey_helper_344.PasskeyHelperCase)'
    skipped_reason = "'requires the installed Mac verifier environment'"

    def results(self, log, profile=None, shard=None):
        with TemporaryDirectory() as folder:
            out = Path(folder)
            (out / 'python-units.log').write_text(log)
            step = {'name': 'python-units', 'counts': C.python_counts(log)[0]}
            if shard is not None:
                step['python_shard'] = shard
            return C.unit_results(step, out, profile=profile)

    def test_eligible_skip_keeps_its_explicit_outcome(self):
        log = f'{self.skipped_case} ... skipped {self.skipped_reason}\nRan 1 test in 0.01s\nOK (skipped=1)\n'
        rows = self.results(log, self.profile)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]['name'], self.skipped_case)
        self.assertEqual(rows[0]['unit_status'], f'skipped {self.skipped_reason}')
        self.assertIs(rows[0]['passed'], False)
        self.assertIs(rows[0]['eligible_skip'], True)

    def test_eligible_skip_requires_a_matching_outcome_in_every_control(self):
        name = self.skipped_case
        log = f'{name} ... skipped {self.skipped_reason}\nRan 1 test in 0.01s\nOK (skipped=1)\n'
        rows = self.results(log, self.profile)
        profile = dict.fromkeys(C.PROFILE_FIELDS, 'fixture')
        profile.update(self.profile)

        def records(run_id, outcomes, env):
            return C.failure_records([('python-units', outcomes, env, '/fixture')],
                                     None, None, run_id)[0]

        candidate = records(3, rows, profile)
        shared = records(1, rows, profile)
        same_profile = records(2, rows, profile)
        different_profile = records(2, rows, dict(profile, image_version='changed'))
        ran = records(2, [{'name': name, 'passed': True}], profile)
        controls = [{'id': number, 'control_steps': ['python-units']} for number in (1, 2)]

        result = C.compare_failures(candidate, shared + same_profile, controls)
        self.assertTrue(result['passed'])
        self.assertEqual(result['approved_python_skips'][0]['matched_base_runs'], [1, 2])
        self.assertEqual(result['expected'], [])
        for second in (ran, different_profile):
            with self.subTest(control=second):
                result = C.compare_failures(candidate, shared + second, controls)
                self.assertFalse(result['passed'])
                self.assertEqual(result['unexpected'][0]['case']['name'], name)
                self.assertEqual(result['approved_python_skips'], [])

    def test_other_skip_identity_reason_and_profile_refuse(self):
        log = f'{self.skipped_case} ... skipped {self.skipped_reason}\nRan 1 test in 0.01s\nOK (skipped=1)\n'
        for text, profile in (
            (log.replace(self.skipped_case, 'test_other (fixture.Test)'), self.profile),
            (log.replace(self.skipped_reason, "'a different reason'"), self.profile),
            (log, dict(self.profile, image_os='macos25')),
            (log, None),
        ):
            with self.subTest(profile=profile), self.assertRaisesRegex(C.Refused, 'unapproved skipped'):
                self.results(text, profile)

    def test_joined_test_and_repeated_failed_subtests_keep_distinct_outcomes(self):
        first = 'test_one (fixture.Test)'
        second = 'test_two (fixture.Test)'
        failure = f'{"=" * 70}\nFAIL: {second} (param=0)\n{"-" * 70}\nTraceback\n'
        log = (
            f'{first} ... {second} ... \n'
            f'{failure}{failure}\nRan 2 tests in 0.01s\nFAILED (failures=2)\n'
        )
        receipt = {'unit_shards': 1, 'tests': 2,
                   'timing': {'wall_seconds': 0.02, 'slowest_tests': [
                       {'test': first, 'seconds': 0.01}, {'test': second, 'seconds': 0.002},
                   ]}}
        log += f'Wall time: 0.020s\nSlowest 25 tests:\n0.010s {first}\n0.002s {second}\n'
        rows = self.results(log + json.dumps(receipt))
        self.assertEqual([(r['name'], r['passed']) for r in rows],
                         [(first, True), (second, False), (second, False)])
        self.assertNotEqual(rows[1]['phase'], rows[2]['phase'])
        with self.assertRaisesRegex(C.Refused, 'unit outcomes disagree'):
            self.results(log.replace('failures=2', 'failures=1'))

    def test_repeated_import_binds_both_planned_source_files(self):
        name = 'test_images (test_topic_images.TopicImagesCase)'
        declaration = f'{name} ... ok\n'
        log = f'{declaration}{declaration}Ran 2 tests in 0.01s\nOK\n'
        original = 'tests/test_topic_images.py'
        imported = 'tests/test_file_tags_253.py'
        both = {'files': [original, imported]}
        self.assertEqual(C.assigned_python_copies(name, {3: both}), {3: 2})
        self.assertEqual(C.assigned_python_copies(name, {1: {'files': [original]}, 3: {'files': [imported]}}),
                         {1: 1, 3: 1})
        self.assertEqual(len(self.results(log, shard=both)), 2)
        for files in ([original], [imported], ['tests/test_unrelated.py']):
            with self.subTest(files=files), self.assertRaisesRegex(C.Refused, 'duplicate executed identity'):
                self.results(log, shard={'files': files})

    def test_one_control_failure_cannot_clear_two_executions_of_a_check(self):
        row = {'step': 'python-units', 'case': {'name': 'test_a (test_store.StoreCase)'},
               'comparison': 'unit-identity', 'unit_status': 'FAIL', 'run_id': 3}
        controls = [{'id': 2, 'control_steps': ['python-units']}]
        base_failure = dict(row, run_id=2)
        result = C.compare_failures([row, row], [base_failure], controls)
        self.assertEqual(len(result['expected']), 1)
        self.assertEqual(len(result['unexpected']), 1)
        self.assertTrue(C.compare_failures([row, row], [base_failure, base_failure], controls)['passed'])

    def test_only_the_destination_seat_fixture_suffix_varies(self):
        name = ('test_real_trusted_parent_cli_argv_and_present_missing_role_settings '
                '(test_destination_seats.SeatCase)')
        original = 'root="/fixture/.1332 A fixture-1234abcd"'
        same_case = 'root="/fixture/.1332 A fixture-abcd1234"'
        different_case = 'root="/fixture/.1332 B fixture-abcd1234"'
        self.assertEqual(C.python_subtest_key(name, original), C.python_subtest_key(name, same_case))
        self.assertNotEqual(C.python_subtest_key(name, original), C.python_subtest_key(name, different_case))
        other = 'test_other (fixture.Test)'
        self.assertNotEqual(C.python_subtest_key(other, original), C.python_subtest_key(other, same_case))

    def test_timing_receipt_binds_partition_and_refuses_fatal_or_truncated_tail(self):
        case = 'test_one (fixture.Test)'
        shard = {'index': 1, 'total': 4, 'files': ['tests/test_fixture.py']}
        receipt = {'unit_shards': 1, 'tests': 1, 'python_shard': shard,
                   'timing': {'wall_seconds': 0.021, 'slowest_tests': [{'test': case, 'seconds': 0.01}]}}
        text = (
            f'{case} ... ok\nRan 1 test in 0.01s\nOK\nWall time: 0.021s\nSlowest 25 tests:\n'
            f'0.010s {case}\nUNREAD1294_DIAGNOSTIC {{"phase":"fixture"}}\n'
        )
        log = text + json.dumps(receipt) + '\n'
        self.assertTrue(self.results(log, shard=shard)[0]['passed'])
        for broken in (log + 'Killed\n', log.rstrip()[:-1],
                       log.replace('0.010s', '0.011s'), log.replace('"index": 1', '"index": 2')):
            with self.subTest(broken=broken[-60:]), self.assertRaises(C.Refused):
                self.results(broken, shard=shard)


    def test_timed_footer_accepts_deploy_diagnostics_without_counting_them(self):
        case = 'test_one (fixture.Test)'
        shard = {'index': 1, 'total': 4, 'files': ['tests/test_fixture.py']}
        receipt = {'unit_shards': 1, 'tests': 1, 'python_shard': shard,
                   'timing': {'wall_seconds': 0.021, 'slowest_tests': [{'test': case, 'seconds': 0.01}]}}
        start = (f'{case} ... ok\nRan 1 test in 0.01s\nOK\nWall time: 0.021s\n'
                 f'Slowest 25 tests:\n0.010s {case}\n')
        stage = '03-stage ' + json.dumps({'entered': None, 'piece': {}, 'why': 'fixture'})
        plan = '00-plan ' + json.dumps({'commit': 'a' * 40, 'dry_run': False, 'live': 'x' * 500})[:400]
        cleanup = 'removed worktree /private/tmp/tmpabc123/seat/copy-32'
        tail = '\n'.join((stage, plan, cleanup, ''))
        log = start + tail + json.dumps(receipt) + '\n'
        self.assertTrue(self.results(log, shard=shard)[0]['passed'])
        for malformed in (stage.replace('03-stage', '99-unknown'), '03-stage 0',
                          '03-stage {"entered":null', plan[:-1], '03-stage ' + json.dumps(receipt),
                          cleanup.replace('/seat/copy-32', '/seat/data.sqlite3')):
            with self.subTest(record=malformed[:80]), self.assertRaises(C.Refused):
                self.results(start + malformed + '\n' + json.dumps(receipt), shard=shard)
        with self.assertRaises(C.Refused):
            self.results(start + tail, shard=shard)
        with self.assertRaises(C.Refused):
            self.results(f'{case} ... ok\nRan 1 test in 0.01s\nOK\n' + tail)


class NonbrowserVerdictCase(unittest.TestCase):
    git = S.StepControlsCase.git
    collect = S.StepControlsCase.collect
    known = S.StepControlsCase.known

    def setUp(self):
        S.StepControlsCase.setUp(self)
        self.required.append('wake-replay')
        self.plan = [{'name': n, 'steps': n} for n in self.required]
        p = self.repo / 'tools/release_check.py'
        p.write_text(p.read_text().replace("REQUIRED = ('python-units','node-units','native-reader')",
                                          "REQUIRED = ('python-units','node-units','native-reader','wake-replay')")
                     + "REPLAY_FILE = 'tests/traffic.json'\n")
        (self.repo / 'tests/traffic.json').write_text('{"routed":["fixture"]}')
        self.git('add', '.')
        self.git('-c', 'user.name=fixture', '-c', 'user.email=fixture@invalid', 'commit', '-qm', 'replay catalog')
        self.sha = self.git('rev-parse', 'HEAD').strip()
        self.tree = self.git('rev-parse', 'HEAD^{tree}').strip()
        self.merge = {'sha': self.sha, 'tree': self.tree,
                      'first_parent': self.git('rev-parse', 'HEAD^').strip(), 'second_parent': None}

    def bundle(self, run_id, failures=(), replay=None, python=None):
        folder, run = S.StepControlsCase.bundle(self, run_id)
        for index, name in enumerate(self.required):
            out = folder / 'shards' / ('check-%d' % index)
            raw = json.loads((out / 'summary.json').read_text())
            step = raw['steps'][0]
            if name == 'node-units':
                log = tap(failures)
                (out / (name + '.log')).write_text(log)
                counts, good = C.node_counts(log)
                step = dict(step, counts=counts, passed=good, exit=0 if good else 1)
            elif name == 'python-units' and python:
                log = 'test_one (fixture.Test) ... %s\nRan 1 test in 0.01s\nFAILED (%s=1)\n' % (python, 'errors' if python == 'ERROR' else 'failures')
                (out / (name + '.log')).write_text(log)
                step = dict(step, counts=C.python_counts(log)[0], passed=False, exit=1)
            elif name == 'wake-replay':
                report = out / 'replay/candidate-1'
                report.mkdir(parents=True)
                counts = {'fixture': {'lost': [], 'wakes': 1, 'delays': [0.01], 'median': 0.01}}
                if replay is None:
                    (report / 'replay.json').write_text(json.dumps({'agents': counts}))
                    log, code, good = 'replay finished\n', 0, True
                else:
                    error = dict(ERROR, **replay)
                    log, code, good = REFUSAL + repr(error) + '\n', 2, False
                    counts = C.replay_counts(report)[0]
                (out / 'wake-replay-candidate-1.log').write_text(log)
                runs = [{'exit': code, 'passed': good, 'counts': counts,
                         'log': '/producer/wake-replay-candidate-1.log', 'started_at': 't1', 'finished_at': 't2'}]
                step = C.replay_step(runs, 't0')
            self.save_step(folder, index, step)
        return folder, run

    def save_step(self, folder, index, step):
        out = folder / 'shards' / ('check-%d' % index)
        raw = json.loads((out / 'summary.json').read_text())
        raw.update(steps=[step], passed=step['passed'], failed=[] if step['passed'] else [step['name']])
        (out / 'summary.json').write_text(json.dumps(raw))
        rp = out / 'run.json'
        receipt = json.loads(rp.read_text())
        receipt['summary_sha256'] = hashlib.sha256((out / 'summary.json').read_bytes()).hexdigest()
        rp.write_text(json.dumps(receipt))
        provenance = json.loads((folder / 'release-check/provenance.json').read_text())
        entry = next(x for x in provenance['shards'] if x['artifact'] == out.name)
        entry['receipt'] = receipt
        (folder / 'release-check/provenance.json').write_text(json.dumps(provenance))
        summary = json.loads((folder / 'release-check/summary.json').read_text())
        summary['steps'] = [json.loads((folder / 'shards' / ('check-%d' % i) / 'summary.json').read_text())['steps'][0]
                            for i in range(len(self.required))]
        summary['passed'] = all(s['passed'] for s in summary['steps'])
        summary['failed'] = sorted(s['name'] for s in summary['steps'] if not s['passed'])
        (folder / 'release-check/summary.json').write_text(json.dumps(summary))

    def read(self, pair, history=False):
        folder, run = pair
        return C.read_evidence(folder / 'release-check/summary.json', folder / 'release-check/provenance.json',
                               folder / 'shards', self.repo, self.sha, run, {'ref': None, 'sha': None},
                               self.merge, history=history)

    def compare(self, candidate, controls):
        known, records = self.known(self.collect([p[0] for p in controls]))
        observed, raw = self.read(candidate)
        failed, _ = C.failure_records(observed, self.repo, self.sha, 99)
        return C.compare_failures(failed, known, records), failed, raw

    def node_cases(self, result):
        return [r['case']['name'] for r in result if r['step'] == 'node-units']

    def test_same_forty_failures_are_inherited_and_raw_failure_is_preserved(self):
        result, failed, raw = self.compare(self.bundle(99, range(40)), [self.bundle(i, range(40)) for i in range(1, 4)])
        self.assertTrue(result['passed'], result)
        self.assertEqual(len(self.node_cases(result['expected'])), 40)
        self.assertFalse(raw['passed'])
        self.assertTrue(all(x['matched_base_runs'] == [1, 2, 3] for x in result['expected'] if x['step'] == 'node-units'))

    def test_forty_first_new_failure_is_named(self):
        result, _, _ = self.compare(self.bundle(99, range(41)), [self.bundle(i, range(40)) for i in range(1, 4)])
        self.assertFalse(result['passed'])
        self.assertEqual(self.node_cases(result['unexpected']), ['retained unit 40'])

    def test_one_control_disagreeing_prevents_inheritance(self):
        result, _, _ = self.compare(self.bundle(99, range(40)), [self.bundle(1, range(40)), self.bundle(2, range(39)), self.bundle(3, range(40))])
        self.assertEqual(self.node_cases(result['unexpected']), ['retained unit 39'])

    def test_green_candidate_with_red_controls_passes(self):
        result, _, _ = self.compare(self.bundle(99), [self.bundle(i, range(40)) for i in range(1, 4)])
        self.assertTrue(result['passed'], result)
        self.assertEqual(self.node_cases(result['unexpected']), [])

    def test_matching_terminal_replay_refusal_is_inherited(self):
        error = {'message': ERROR['message'].replace('a' * 32, 'b' * 32)}
        result, _, _ = self.compare(self.bundle(99, replay=error), [self.bundle(i, replay={}) for i in range(1, 4)])
        self.assertTrue(result['passed'], result)
        self.assertEqual(len([r for r in result['expected'] if r['step'] == 'wake-replay']), 1)

    def test_changed_replay_refusal_words_are_new(self):
        result, _, _ = self.compare(self.bundle(99, replay={'message': 'Different refusal'}), [self.bundle(i, replay={}) for i in range(1, 4)])
        self.assertEqual([r['step'] for r in result['unexpected']], ['wake-replay'])

    def test_green_replay_control_prevents_inheritance(self):
        result, _, _ = self.compare(self.bundle(99, replay={}), [self.bundle(1, replay={}), self.bundle(2), self.bundle(3, replay={})])
        self.assertEqual([r['step'] for r in result['unexpected']], ['wake-replay'])

    def test_python_assertion_failure_and_error_have_recorded_identities(self):
        for status in ('FAIL', 'ERROR'):
            with self.subTest(status=status):
                pair = self.bundle(90 if status == 'FAIL' else 91, python=status)
                observed, _ = self.read(pair)
                failed, _ = C.failure_records(observed, self.repo, self.sha, 99)
                self.assertEqual([x['case']['name'] for x in failed if x['step'] == 'python-units'], ['test_one (fixture.Test)'])

    def test_no_eligible_controls_does_not_clear_unit_failure(self):
        observed, _ = self.read(self.bundle(99, [0]))
        failures, _ = C.failure_records(observed, self.repo, self.sha, 99)
        verdict = C.compare_failures(failures, copy.deepcopy(failures), [])
        self.assertEqual(self.node_cases(verdict['unexpected']), ['retained unit 00'])

    def test_missing_unit_outcome_is_refused_on_candidate_and_control(self):
        pair = self.bundle(99, [0])
        p = pair[0] / 'shards/check-1/node-units.log'
        p.write_text(p.read_text().replace('not ok 1 - retained unit 00\n', ''))
        for history in (False, True):
            with self.subTest(history=history), self.assertRaises(C.Refused): self.read(pair, history)

    def test_forged_unit_counts_and_skipped_outcomes_refuse(self):
        for mode in ('counts', 'skip', 'duplicate', 'fatal-tail'):
            with self.subTest(mode=mode):
                pair = self.bundle(80 + ['counts', 'skip', 'duplicate', 'fatal-tail'].index(mode), [0])
                p = pair[0] / 'shards/check-1/node-units.log'
                original = p.read_text()
                changed = {'counts': original.replace('# fail 1', '# fail 0'),
                           'skip': original.replace('not ok 1 - retained unit 00', 'ok 1 - retained unit 00 # SKIP'),
                           'duplicate': original.replace('retained unit 01', 'retained unit 00'),
                           'fatal-tail': original + 'Error: unrelated process crash\n'}[mode]
                p.write_text(changed)
                with self.assertRaises(C.Refused): self.read(pair)

    def test_missing_replay_report_without_a_terminal_refusal_refuses(self):
        pair = self.bundle(99, replay={})
        p = pair[0] / 'shards/check-3/wake-replay-candidate-1.log'
        for text in ('', 'Killed\n', REFUSAL + '{broken\n', REFUSAL + repr(ERROR) + '\nError: fatal tail\n'):
            p.write_text(text)
            with self.subTest(text=text), self.assertRaises(C.Refused): self.read(pair)

    def test_refusal_cannot_hide_a_present_but_unreadable_replay_report(self):
        pair = self.bundle(99, replay={})
        (pair[0] / 'shards/check-3/replay/candidate-1/replay.json').write_text('{broken')
        with self.assertRaises(C.Refused): self.read(pair)

    def test_replay_summary_and_exit_still_bind_the_terminal_record(self):
        pair = self.bundle(99, replay={})
        p = pair[0] / 'shards/check-3/summary.json'
        step = json.loads(p.read_text())['steps'][0]
        step['counts']['pass'] = 1
        self.save_step(pair[0], 3, step)
        with self.assertRaises(C.Refused): self.read(pair)

    def test_source_and_digest_refusal_still_precede_comparison(self):
        pair = self.bundle(99, [0])
        p = pair[0] / 'shards/check-1/summary.json'
        p.write_text(p.read_text() + '\n')
        with self.assertRaisesRegex(C.Refused, 'original summary digest'): self.read(pair)

    def test_duplicate_passing_node_names_do_not_admit_an_ambiguous_failure(self):
        for number, failed in ((101, []), (102, [0])):
            pair = self.bundle(number, failed)
            path = pair[0] / 'shards/check-1/node-units.log'
            path.write_text(path.read_text().replace('retained unit 39', 'retained unit 38'))
            observed, _ = self.read(pair)
            failures, _ = C.failure_records(observed, self.repo, self.sha, number)
            self.assertEqual([f['case']['name'] for f in failures if f['step'] == 'node-units'],
                             ['retained unit 00'] if failed else [])


    def test_actual_completed_unittest_log_accepts_its_buffered_json_diagnostics(self):
        log = (Path(__file__).parent / 'fixtures/unittest-buffered-tail-1084.txt').read_text()
        out = self.root / 'retained-python'
        out.mkdir()
        (out / 'python-units.log').write_text(log)
        counts, passed = C.python_counts(log)
        self.assertTrue(passed)
        self.assertEqual(counts, {'tests': 102, 'status': 'OK'})
        C.unit_evidence({'name': 'python-units', 'counts': counts}, out)

    def test_python_completion_does_not_hide_a_crash_or_truncated_tail(self):
        for n, tail in enumerate(('Traceback (most recent call last):\nRuntimeError: process failed\n',
                                  'Error: process failed\n', '{"incomplete":',
                                  '{"diagnostic":true}\nFatal Python error: process failed\n')):
            out = self.root / ('bad-python-%d' % n)
            out.mkdir()
            log = 'test_one (fixture.Test) ... ok\nRan 1 test in 0.01s\nOK\n' + tail
            (out / 'python-units.log').write_text(log)
            with self.subTest(tail=tail), self.assertRaises(C.Refused):
                C.unit_evidence({'name': 'python-units', 'counts': {'tests': 1, 'status': 'OK'}}, out)

    def test_python_changed_failure_kind_is_not_inherited(self):
        result, _, _ = self.compare(self.bundle(99, python='ERROR'),
                                     [self.bundle(i, python='FAIL') for i in range(1, 4)])
        self.assertEqual([r['case']['name'] for r in result['unexpected']], ['test_one (fixture.Test)'])

    def test_python_identical_failure_kind_is_inherited(self):
        result, _, _ = self.compare(self.bundle(99, python='ERROR'),
                                     [self.bundle(i, python='ERROR') for i in range(1, 4)])
        self.assertTrue(result['passed'], result)
        self.assertEqual([r['unit_status'] for r in result['expected'] if r['step'] == 'python-units'], ['ERROR'])

    def check_replay_literal_id(self, prefix):
        original = {'message': 'Rejected ' + prefix + '-' + 'a' * 32}
        changed = {'message': 'Rejected ' + prefix + '-' + 'b' * 32}
        pairs = [self.bundle(i, replay=original) for i in range(1, 4)]
        result, _, _ = self.compare(self.bundle(99, replay=changed), pairs)
        self.assertEqual([r['step'] for r in result['unexpected']], ['wake-replay'])

    def test_replay_topic_ids_remain_significant(self):
        self.check_replay_literal_id('t')

    def test_replay_piece_ids_remain_significant(self):
        self.check_replay_literal_id('p')

    def test_replay_draft_ids_remain_significant(self):
        self.check_replay_literal_id('d')

    def test_replay_checkout_prefixes_remain_significant(self):
        pairs = [self.bundle(i, replay={'message': 'Rejected /fixture/problem'}) for i in range(1, 4)]
        candidate = self.bundle(99, replay={'message': 'Rejected /other/problem'})
        for index in range(len(self.required)):
            out = candidate[0] / 'shards' / ('check-%d' % index)
            path = out / 'summary.json'
            raw = json.loads(path.read_text())
            raw['checkout'] = '/other'
            path.write_text(json.dumps(raw))
            self.save_step(candidate[0], index, raw['steps'][0])
        report = candidate[0] / 'shards/check-2/native/reader/native.json'
        data = json.loads(report.read_text())
        data['results'][0]['error'] = data['results'][0]['error'].replace('/fixture/', '/other/')
        report.write_text(json.dumps(data))
        result, _, _ = self.compare(candidate, pairs)
        self.assertEqual([r['step'] for r in result['unexpected']], ['wake-replay'])


if __name__ == '__main__':
    unittest.main()
