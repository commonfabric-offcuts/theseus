from __future__ import annotations

import json
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools' / 'landing'))
import decisions
import github_commands as github

BASE, HEAD, MERGE, TREE = ('a' * 40, 'b' * 40, 'c' * 40, 'd' * 40)
BRANCH = 'release/first'
PR = 42
TRANSIENT = (1, '', 'HTTP 504: Gateway Timeout')
SPEC = dict(piece='p-landing', topic='t-landing', items=[133], release=115,
            approved_head=HEAD, source=HEAD)


def pull(state, **changes):
    value = dict(number=PR, state=state, baseRefName=BRANCH, baseRefOid=BASE,
                 headRefOid=HEAD, mergeCommit={'oid': MERGE} if state == 'MERGED' else None)
    value.update(changes)
    return (0, json.dumps(value), '')


def board_item(stage='wait', **changes):
    piece = dict(id=SPEC['piece'], kind='piece', topic={'id': SPEC['topic']}, items=SPEC['items'],
                 freeze={'head_commit': HEAD, 'at_ms': 1000}, approval={'at_ms': 2000, 'seq': 10})
    piece.update(changes)
    return dict(piece=piece, stage={'stage_id': stage})


class GitHubCommands(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.gate_attempts = []
        self.gh = self.root / 'gh'
        self.gh.write_text(f'#!{sys.executable}\n' + '''\
import json
from pathlib import Path
import sys

root = Path(__file__).parent
calls = root / 'calls'
index = len(calls.read_text().splitlines()) if calls.exists() else 0
with calls.open('a') as log:
    log.write(json.dumps(sys.argv[1:]) + '\\n')
status, stdout, stderr = json.loads((root / 'responses').read_text())[index]
sys.stdout.write(stdout)
sys.stderr.write(stderr)
sys.exit(status)
''')
        self.gh.chmod(0o700)
        sleeper = patch.object(github.time, 'sleep')
        self.sleep = sleeper.start()
        self.addCleanup(sleeper.stop)
        logger = patch.object(github, 'print', create=True)
        logger.start()
        self.addCleanup(logger.stop)

    def responses(self, *responses):
        (self.root / 'responses').write_text(json.dumps(responses))

    def calls(self):
        return [json.loads(line)[:2] for line in (self.root / 'calls').read_text().splitlines()]

    def read(self):
        return github.read_command([str(self.gh), 'pr', 'view', str(PR)])

    def read_pr(self):
        return json.loads(self.read())

    def merge(self, parents=(BASE, HEAD), tree=TREE, board=None, reuse_combine=False, on_retry_refusal=None,
              capture=None):
        checked = []

        def read_merge(oid):
            checked.append(oid)
            return parents, tree

        def before_merge(attempt):
            self.gate_attempts.append(attempt)
            observed = board(attempt) if board else board_item()
            return decisions.merge_authority(SPEC, observed, reuse_combine)

        pr = github.merge_pull(
            [str(self.gh), 'pr', 'merge', str(PR), '--match-head-commit', HEAD],
            self.read_pr, number=PR, branch=BRANCH, base=BASE, head=HEAD,
            tree=TREE, read_merge=read_merge, before_merge=before_merge, on_retry_refusal=on_retry_refusal,
            capture=capture,
        )
        self.assertEqual(checked, [MERGE])
        return pr

    def test_read_retries_504_502_and_reset_with_bounded_backoff(self):
        self.responses(TRANSIENT, (1, '', 'HTTP 502: Bad Gateway'),
                       (1, '', 'Recv failure: Connection reset by peer'), pull('OPEN'))
        self.assertEqual(json.loads(self.read())['state'], 'OPEN')
        self.assertEqual([call.args[0] for call in self.sleep.call_args_list], [5, 15, 30])
        self.assertEqual(self.calls(), [['pr', 'view']] * 4)

    def test_read_exhaustion_surfaces_last_error(self):
        self.responses(TRANSIENT, TRANSIENT, TRANSIENT, (1, '', 'last reply: HTTP 504'))
        with self.assertRaisesRegex(github.CommandFailed, 'last reply'):
            self.read()
        self.assertEqual(len(self.calls()), 4)
        self.assertEqual(self.sleep.call_count, 3)

    def test_permanent_read_failure_stops_immediately(self):
        self.responses((1, '', 'HTTP 403: Forbidden'))
        with self.assertRaisesRegex(github.CommandFailed, 'Forbidden'):
            self.read()
        self.assertEqual(self.calls(), [['pr', 'view']])
        self.sleep.assert_not_called()

    def test_carry_read_entry_point_preserves_the_final_exit(self):
        self.responses((128, '', 'The requested URL returned error: 403'))
        result = subprocess.run([sys.executable, '-I', github.__file__, str(self.gh),
                                 'fetch', 'origin', HEAD], capture_output=True, text=True)
        self.assertEqual(result.returncode, 128)
        self.assertIn('error: 403', result.stderr)
        self.assertEqual(self.calls(), [['fetch', 'origin']])

    def test_merge_success_reads_and_verifies_before_deploy(self):
        self.responses((0, 'merged', ''), pull('MERGED'))
        self.assertEqual(self.merge()['mergeCommit']['oid'], MERGE)
        self.assertEqual(self.calls(), [['pr', 'merge'], ['pr', 'view']])

    def test_timeout_after_commit_reuses_the_verified_merge(self):
        self.responses(TRANSIENT, pull('MERGED'))
        board = lambda attempt: board_item(stage='wait' if attempt == 1 else 'review')
        self.assertEqual(self.merge(board=board)['state'], 'MERGED')
        self.assertEqual(self.calls(), [['pr', 'merge'], ['pr', 'view']])
        self.assertEqual(self.gate_attempts, [1])

    def test_open_pr_at_approved_head_retries_merge_once(self):
        self.responses(TRANSIENT, pull('OPEN'), TRANSIENT, pull('MERGED'))
        self.assertEqual(self.merge()['state'], 'MERGED')
        self.assertEqual(self.calls(), [['pr', 'merge'], ['pr', 'view']] * 2)
        self.assertEqual(self.gate_attempts, [1, 2])

    def test_premerge_trailer_is_reserved_and_existing_records_are_immutable(self):
        records = dict(pr={'number': PR}, run={'id': 11}, verdict={'id': 12})
        body = 'Fixture\n\nPipeline: 133\n'
        with self.assertRaisesRegex(RuntimeError, 'reserved'):
            github.save_premerge(self.root, body + 'theseus-premerge: injected\n', records, Path.write_bytes)
        self.assertEqual(list(self.root.glob('PREMERGE-*')), [])
        digest = github.save_premerge(self.root, body, records, Path.write_bytes)
        self.assertEqual(github.save_premerge(self.root, body, records, Path.write_bytes), digest)
        saved = self.root / ('PREMERGE-' + digest + '.json')
        saved.write_bytes(b'changed')
        with self.assertRaisesRegex(RuntimeError, 'records changed'):
            github.save_premerge(self.root, body, records, Path.write_bytes)
        self.assertEqual(saved.read_bytes(), b'changed')

    def test_late_first_merge_requires_the_same_authority_and_git_identity(self):
        def capture():
            if self.gate_attempts:
                raise github.CaptureRefused('capture refused')

        for state, options, reason in (
            ('OPEN', {}, 'capture refused'),
            ('CLOSED', {}, 'capture refused'),
            ('MERGED', {'parents': (HEAD, BASE)}, 'unexpected merge parents'),
            ('MERGED', {'board': lambda n: board_item(approval={'at_ms': 2000, 'seq': n})},
             'board approval changed'),
            ('MERGED', {}, None),
        ):
            with self.subTest(state=state, reason=reason):
                self.gate_attempts.clear()
                (self.root / 'calls').write_text('')
                self.responses(TRANSIENT, pull('OPEN'), pull(state))
                if reason:
                    with self.assertRaisesRegex(RuntimeError, reason):
                        self.merge(capture=capture, **options)
                else:
                    self.assertEqual(self.merge(capture=capture)['state'], 'MERGED')
                    self.assertEqual(self.gate_attempts, [1, 2])
                self.assertEqual(self.calls(), [['pr', 'merge'], ['pr', 'view'], ['pr', 'view']])

    def test_first_capture_refusal_never_reads_or_merges_the_pr(self):
        def capture():
            raise github.CaptureRefused('capture refused')

        with self.assertRaisesRegex(github.CaptureRefused, 'capture refused'):
            self.merge(capture=capture)
        self.assertFalse((self.root / 'calls').exists())

    def test_resource_refusal_after_confirmed_open_retry_reconciles_the_reservation(self):
        self.responses(TRANSIENT, pull('OPEN'), pull('OPEN'))
        reconciled = []

        def board(attempt):
            if attempt == 2:
                raise RuntimeError('Projected free bytes below the landing floor')
            return board_item()

        def reconcile():
            reconciled.append(self.read_pr())

        with self.assertRaisesRegex(RuntimeError, 'below the landing floor'):
            self.merge(board=board, on_retry_refusal=reconcile)
        self.assertEqual(self.gate_attempts, [1, 2])
        self.assertEqual(self.calls(), [['pr', 'merge'], ['pr', 'view'], ['pr', 'view']])
        self.assertEqual([(pr['state'], pr['baseRefOid']) for pr in reconciled], [('OPEN', BASE)])

    def test_open_pr_does_not_retry_if_the_piece_left_wait(self):
        self.responses(TRANSIENT, TRANSIENT, pull('OPEN'))

        with self.assertRaisesRegex(RuntimeError, 'left Wait'):
            self.merge(board=lambda attempt: board_item(stage='wait' if attempt == 1 else 'review'))
        self.assertEqual(self.calls(), [['pr', 'merge'], ['pr', 'view'], ['pr', 'view']])
        self.assertEqual(self.gate_attempts, [1, 2])

    def test_open_pr_cannot_retry_after_its_piece_or_approved_candidate_changes(self):
        for changes, error, text in (
            ({'id': 'p-successor'}, RuntimeError, 'bound piece'),
            ({'freeze': {'head_commit': 'e' * 40}}, ValueError, 'not the landing head'),
            ({'approval': None}, ValueError, 'no approval'),
            ({'approval': {'at_ms': 3000, 'seq': 11}}, RuntimeError, 'board approval changed'),
        ):
            with self.subTest(changes=changes):
                (self.root / 'calls').write_text('')
                self.responses(TRANSIENT, pull('OPEN'))
                with self.assertRaisesRegex(error, text):
                    self.merge(board=lambda attempt: board_item(**(changes if attempt == 2 else {})))
                self.assertEqual(self.calls(), [['pr', 'merge'], ['pr', 'view']])

    def test_combined_release_can_retry_in_checks_with_the_same_candidate(self):
        self.responses(TRANSIENT, pull('OPEN'), (0, 'merged', ''), pull('MERGED'))

        def board(attempt):
            return board_item(stage='combine' if attempt == 1 else 'checks', kind='release',
                              release_number=SPEC['release'], commit=HEAD, approval=None,
                              freeze={'head_commit': HEAD, 'at_ms': 1000, 'source_piece_version': attempt})

        self.assertEqual(self.merge(board=board, reuse_combine=True)['state'], 'MERGED')
        self.assertEqual(self.calls(), [['pr', 'merge'], ['pr', 'view']] * 2)

    def test_combined_release_cannot_retry_for_a_different_candidate(self):
        self.responses(TRANSIENT, pull('OPEN'))

        def board(attempt):
            return board_item(stage='checks', kind='release', release_number=SPEC['release'],
                              commit=HEAD if attempt == 1 else 'e' * 40, approval=None)

        with self.assertRaisesRegex(RuntimeError, 'approved landing candidate'):
            self.merge(board=board, reuse_combine=True)
        self.assertEqual(self.calls(), [['pr', 'merge'], ['pr', 'view']])

    def test_open_pr_after_two_failures_stops(self):
        self.responses(TRANSIENT, pull('OPEN'), TRANSIENT, pull('OPEN'))
        with self.assertRaisesRegex(github.CommandFailed, 'Gateway Timeout'):
            self.merge()
        self.assertEqual(self.calls(), [['pr', 'merge'], ['pr', 'view']] * 2)

    def test_merge_recheck_failure_stops_without_a_second_merge(self):
        self.responses(TRANSIENT, TRANSIENT, TRANSIENT, TRANSIENT, TRANSIENT)
        with self.assertRaisesRegex(github.CommandFailed, 'Gateway Timeout'):
            self.merge()
        self.assertEqual(self.calls(), [['pr', 'merge']] + [['pr', 'view']] * 4)

    def test_open_after_reported_merge_success_cannot_retry(self):
        self.responses((0, '', ''), pull('OPEN'))
        with self.assertRaisesRegex(RuntimeError, 'reports OPEN'):
            self.merge()
        self.assertEqual(self.calls(), [['pr', 'merge'], ['pr', 'view']])

    def test_changed_head_branch_base_and_closed_pr_refuse_retry(self):
        for response, message in (
            (pull('OPEN', headRefOid='d' * 40), 'approved head'),
            (pull('OPEN', baseRefName='elsewhere'), 'release branch'),
            (pull('OPEN', baseRefOid='d' * 40), 'release base'),
            (pull('CLOSED'), 'CLOSED'),
        ):
            with self.subTest(message=message):
                (self.root / 'calls').write_text('')
                self.responses(TRANSIENT, response)
                with self.assertRaisesRegex(RuntimeError, message):
                    self.merge()
                self.assertEqual(self.calls(), [['pr', 'merge'], ['pr', 'view']])

    def test_nontransient_merge_failure_reconciles_without_retry(self):
        self.responses((1, '', 'HTTP 403: Forbidden'), pull('OPEN'))
        with self.assertRaisesRegex(github.CommandFailed, 'Forbidden'):
            self.merge()
        self.assertEqual(self.calls(), [['pr', 'merge'], ['pr', 'view']])

    def test_recovered_merge_with_wrong_parents_or_tree_refuses(self):
        for parents, tree in (((HEAD, BASE), TREE), ((BASE, HEAD), 'e' * 40)):
            with self.subTest(parents=parents, tree=tree):
                (self.root / 'calls').write_text('')
                self.responses(TRANSIENT, pull('MERGED'))
                with self.assertRaisesRegex(RuntimeError, 'unexpected merge parents or tree'):
                    self.merge(parents, tree)
                self.assertEqual(self.calls(), [['pr', 'merge'], ['pr', 'view']])

    def test_merged_without_commit_does_not_continue(self):
        self.responses(TRANSIENT, pull('MERGED', mergeCommit=None))
        with self.assertRaisesRegex(RuntimeError, 'without a full merge commit'):
            self.merge()
        self.assertEqual(self.calls(), [['pr', 'merge'], ['pr', 'view']])

    def test_deploy_api_client_retries_read_errors(self):
        self.responses(TRANSIENT, (0, '{"state":"merged"}', ''))

        class ReadError(Exception):
            pass

        def get(path):
            result = subprocess.run([str(self.gh), 'api', '-X', 'GET', path],
                                    capture_output=True, text=True)
            if result.returncode:
                raise ReadError(result.stderr)
            return json.loads(result.stdout)

        client = github.RetryingClient(SimpleNamespace(get=get), ReadError)
        self.assertEqual(client.get('/fixture/pulls/42'), {'state': 'merged'})
        self.assertEqual(self.calls(), [['api', '-X']] * 2)


class ReadMerge(unittest.TestCase):
    def test_fetches_recorded_merge_into_both_real_git_checkouts(self):
        with tempfile.TemporaryDirectory() as scratch:
            remote, carry, live = (Path(scratch) / name for name in ('remote', 'carry', 'live'))

            def git(repo, *args):
                return subprocess.check_output([
                    'git', '-C', str(repo), '-c', 'user.name=Landing Fixture',
                    '-c', 'user.email=landing@example.test', '-c', 'commit.gpgsign=false',
                    '-c', 'core.hooksPath=/dev/null', *args,
                ], text=True).strip()

            for repo in (remote, carry, live):
                repo.mkdir()
                git(repo, 'init', '-q')

            file = remote / 'record.txt'
            file.write_text('before\n')
            git(remote, 'add', file.name)
            git(remote, 'commit', '-qm', 'live predecessor')
            base = git(remote, 'rev-parse', 'HEAD')
            for repo in (carry, live):
                git(repo, 'fetch', '-q', str(remote), base)
                git(repo, 'checkout', '-q', '--detach', base)

            file.write_text('after\n')
            git(remote, 'commit', '-qam', 'approved change')
            head = git(remote, 'rev-parse', 'HEAD')
            tree = git(remote, 'rev-parse', 'HEAD^{tree}')
            merge = git(remote, 'commit-tree', tree, '-p', base, '-p', head, '-m', 'recorded merge')
            git(remote, 'update-ref', 'refs/heads/release', merge)

            self.assertEqual(github.read_merge(carry, live, str(remote), merge), ([base, head], tree))
            for repo in (carry, live):
                self.assertEqual(git(repo, 'rev-parse', merge + '^{tree}'), tree)
                self.assertEqual(git(repo, 'rev-parse', 'HEAD'), base)


if __name__ == '__main__':
    unittest.main()
