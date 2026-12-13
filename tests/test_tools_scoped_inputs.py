from __future__ import annotations

import copy
import io
import json
from pathlib import Path
import subprocess
import unittest
from contextlib import redirect_stderr, redirect_stdout
from unittest.mock import call, patch

from tools import release_check
from tools import ci_input_reads as scoped
from tools.landing import hosted_checks


def fixture():
    # Synthetic graph, not a retained train or native execution.
    return {
        'tools/release_check.py': b'UNIT_STEPS = ("python-units", "node-units")\nNATIVE_STEPS = (NativeStep("one", "tests/one_native.mjs", ()), NativeStep("two", "tests/two_native.mjs", ()))\n',
        'tools/ci-input-reads.json': b'{}',
        'tests/one_native.mjs': b'import { x } from "./shared.mjs";\n',
        'tests/two_native.mjs': b'await check("two", async () => {});\n',
        'tests/shared.mjs': b'export const x = 1;\n',
        'tests/shared.test.mjs': b'import { x } from "./shared.mjs";\n',
        'aim_next/store.py': b'from __future__ import annotations\n',
        'web/app.mjs': b'export const x = 1;\n',
    }


class HostedChecksReadGate(unittest.TestCase):
    base, head = 'a' * 40, 'b' * 40
    branch = 'fixture/checked'
    path = 'tests/test_audit.py'
    old_call = b"open(known_name)\n"

    def push(self, ref):
        return ['/usr/bin/git', '-C', '/checkout', 'push', '--no-follow-tags', '--',
                'https://github.com/owner/repo.git', self.head + ':' + ref]

    def start(self, before, after, mode, *, push_error=None):
        argv = ['--repo', '/checkout', '--base', self.base, '--head', self.head,
                '--repository', 'owner/repo', mode]
        if mode == '--push-branch':
            argv.append(self.branch)
        trees = {self.base: before, self.head: after}
        console, errors = io.StringIO(), io.StringIO()
        with patch.object(scoped, 'git') as git, \
                patch.object(scoped, 'source_files', side_effect=lambda _, sha: trees[sha]) as source, \
                patch.object(hosted_checks.subprocess, 'run', side_effect=push_error) as dispatch, \
                redirect_stdout(console), redirect_stderr(errors):
            status = hosted_checks.main(argv)
        self.assertEqual([request.args[1] for request in source.call_args_list], [self.base, self.head])
        if mode == '--push-branch':
            git.assert_called_once_with(Path('/checkout'), 'check-ref-format', 'refs/heads/' + self.branch)
        else:
            git.assert_not_called()
        return status, errors.getvalue(), dispatch

    def test_same_read_list_dispatches_and_preserves_base_findings(self):
        before = dict(fixture(), **{self.path: self.old_call})
        after = dict(before, **{'web/app.mjs': b'export const x = 2;\n',
                               self.path: b'open( known_name )\n'})
        status, errors, dispatch = self.start(before, after, '--dispatch')
        self.assertEqual((status, errors), (0, ''))
        tag = 'theseus-checks/' + self.base + '/' + self.head
        self.assertEqual(dispatch.call_args_list, [
            call(self.push('refs/tags/' + tag), check=True),
            call(['gh', 'workflow', 'run', 'checks.yml', '--repo', 'owner/repo', '--ref', tag], check=True),
        ])

    def test_new_or_missing_reads_refuse_before_any_dispatch(self):
        before = dict(fixture(), **{self.path: self.old_call})
        for calls, expected in (
                (self.old_call + b"open(other_name)\n", "added read in 'tests/test_audit.py': 'open(other_name)'"),
                (b'pass\n', "missing read in 'tests/test_audit.py': 'open(known_name)'"),
                (self.old_call * 2, "added read in 'tests/test_audit.py': 'open(known_name)'")):
            for mode in ('--dispatch', '--push-branch'):
                with self.subTest(calls=calls, mode=mode):
                    status, errors, dispatch = self.start(before, dict(before, **{self.path: calls}), mode)
                    self.assertEqual(status, 2)
                    self.assertIn(expected, errors)
                    dispatch.assert_not_called()

    def test_discover_paths_change_if_a_read_literal_starts_resolving(self):
        before = dict(fixture(), **{self.path: b"open('docs/fixture.md')\n"})
        after = dict(before, **{'docs/fixture.md': b'a new committed file'})
        status, errors, dispatch = self.start(before, after, '--dispatch')
        self.assertEqual(status, 2)
        self.assertIn("added path 'docs/fixture.md'", errors)
        dispatch.assert_not_called()

    def test_existing_missing_input_does_not_hide_another_removal(self):
        signature, = scoped.read_calls(self.path, self.old_call.decode())[0]
        declarations = {self.path: {signature: {
            'scope': 'repository', 'inputs': ['web/gone.mjs', 'web/still-present.mjs'],
        }}}
        before = dict(fixture(), **{self.path: self.old_call,
                                    'tools/ci-input-reads.json': json.dumps(declarations).encode(),
                                    'web/still-present.mjs': b'export const present = true;\n'})
        after = dict(before)
        del after['web/still-present.mjs']
        status, errors, dispatch = self.start(before, after, '--dispatch')
        self.assertEqual(status, 2)
        self.assertIn("'web/still-present.mjs' missing from tracked source", errors)
        self.assertNotIn('web/gone.mjs', errors)
        dispatch.assert_not_called()

    def test_dispatch_stops_if_git_refuses_to_pin_the_head(self):
        files = fixture()
        push = self.push('refs/tags/theseus-checks/' + self.base + '/' + self.head)
        status, errors, dispatch = self.start(files, files, '--dispatch',
                                              push_error=subprocess.CalledProcessError(1, push))
        self.assertEqual(status, 2)
        self.assertIn('Hosted Checks stopped', errors)
        dispatch.assert_called_once_with(push, check=True)

    def test_equal_lists_push_the_exact_commit(self):
        files = fixture()
        status, errors, dispatch = self.start(files, files, '--push-branch')
        self.assertEqual((status, errors), (0, ''))
        dispatch.assert_called_once_with(self.push('refs/heads/' + self.branch), check=True)


class Reachability(unittest.TestCase):
    def compute(self, before, after):
        self.assertIsNotNone(scoped, 'actual input reachability API must exist')
        return scoped.scope_trees(before, after)

    def test_shared_helper_selects_every_reader_and_proves_omission(self):
        before = fixture(); after = dict(before, **{'tests/shared.mjs': b'export const x = 2;\n'})
        result = self.compute(before, after)
        self.assertIn('native-one', result['steps'])
        self.assertIn('node-units', result['steps'])
        self.assertNotIn('native-two', result['steps'])
        self.assertEqual(result['coverage']['native-two']['changed_inputs'], [])

    def test_product_inputs_are_never_external_or_empty(self):
        before = fixture(); after = dict(before, **{'web/app.mjs': b'export const x = 2;\n'})
        result = self.compute(before, after)
        self.assertEqual(set(result['steps']), set(result['required']))
        self.assertTrue(all('web/app.mjs' in row['changed_inputs'] for row in result['coverage'].values()))

    def test_new_and_deleted_helpers_use_both_trees(self):
        before = fixture(); after = dict(before)
        after['tests/new.mjs'] = after.pop('tests/shared.mjs')
        after['tests/one_native.mjs'] = b'import { x } from "./new.mjs";\n'
        after['tests/shared.test.mjs'] = b'import { x } from "./new.mjs";\n'
        result = self.compute(before, after)
        self.assertIn('native-one', result['steps']); self.assertIn('node-units', result['steps'])
        self.assertEqual(set(result['changed']), {'tests/shared.mjs', 'tests/new.mjs', 'tests/one_native.mjs', 'tests/shared.test.mjs'})

    def test_unknown_and_undeclared_reads_refuse(self):
        self.assertIsNotNone(scoped)
        before = fixture(); after = dict(before, **{'opaque.txt': b'unknown'})
        with self.assertRaisesRegex(scoped.Refused, 'unknown readers'):
            scoped.scope_trees(before, after)
        after = dict(before, **{'tests/shared.mjs': b'const x = readFileSync(dynamic);'})
        with self.assertRaisesRegex(scoped.Refused, 'undeclared'):
            scoped.scope_trees(before, after)

    def test_changed_declarations_and_discovery_select_all(self):
        for path in ('tools/ci-input-reads.json', 'tools/ci_input_reads.py'):
            before = fixture(); before[path] = b'{}' if path.endswith('.json') else b'# old\n'
            after = dict(before); after[path] += b'\n'
            result = self.compute(before, after)
            self.assertEqual(result['steps'], result['required'])

    def test_dynamic_product_declaration_keeps_real_product_edges(self):
        self.assertIsNotNone(scoped)
        from tools import ci_input_reads
        before = fixture(); path = 'tests/shared.mjs'
        before[path] = b'const x = readFileSync(dynamic);'
        calls, _ = ci_input_reads.read_calls(path, before[path].decode())
        before['tools/ci-input-reads.json'] = json.dumps({path: {key: {'scope': 'generated/system/product', 'inputs': []} for key in calls}}).encode()
        after = dict(before, **{'web/app.mjs': b'changed'})
        result = self.compute(before, after)
        self.assertIn('web/app.mjs', result['coverage']['native-one']['changed_inputs'])

    def test_python_package_hooks_and_nested_discovery_are_real_readers(self):
        before = fixture()
        before.update({'tests/pkg/__init__.py': b'from . import helper\n',
                       'tests/pkg/helper.py': b'x = 1\n', 'tests/pkg/test_case.py': b'x = 1\n'})
        after = dict(before, **{'tests/pkg/helper.py': b'x = 2\n'})
        result = self.compute(before, after)
        self.assertIn('tests/pkg/helper.py', result['coverage']['python-units']['changed_inputs'])
        self.assertIn('tests/pkg/__init__.py', scoped.python_files(before))
        self.assertIn('tests/pkg/test_case.py', scoped.python_files(before))
        after = dict(before, **{'tools/unknown.data': b'opaque'})
        with self.assertRaisesRegex(scoped.Refused, 'unknown readers'):
            scoped.scope_trees(before, after)


if __name__ == '__main__':
    unittest.main()
