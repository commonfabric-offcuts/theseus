"""Exercise the installed dossier step against a durable, disposable operation ledger."""
import json
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch

import test_landing_kit as kit


# Log each invocation before interposing on the existing fixture board. Some
# faults occur only after the board has durably recorded the operation.
FAULTS = r'''
import contextlib, io, json, os, runpy, sys
from pathlib import Path

root = Path(os.environ['STUB_DIR'])
calls = root / 'calls'
index = len(calls.read_text().splitlines()) if calls.exists() else 0
body = sys.stdin.read() if 'post' in sys.argv else ''
with calls.open('a') as f:
    print(json.dumps([sys.argv[1:], body]), file=f)
sys.stdin = io.StringIO(body)
plan = json.loads(os.environ['FAULTS'])
fault = plan[index] if index < len(plan) else ''
if fault == 'absent':
    print('release 9  abc1234  time  shipped 13001')
    sys.exit(0)
if fault == 'misleading':
    print('release 9  abc1234  time  shipped 1300')
    print('BINDING_MISMATCH: DATABASE_BUSY was not the cause', file=sys.stderr)
    sys.exit(75)
if fault == 'other':
    print('AUTHORITY_BUSY: wait', file=sys.stderr)
    sys.exit(75)
if fault == 'failed':
    print('DATABASE_BUSY: wrong exit', file=sys.stderr)
    sys.exit(1)
if fault == 'wrong-instance':
    print(json.dumps({'topic': {'id': 't-1'}, 'instance_id': 'unrelated'}))
if fault in ('page', 'page-ls', 'page-ps'):
    title = {'page': 'Topic', 'page-ls': 'Line\u2028break', 'page-ps': 'Paragraph\u2029break'}[fault]
    print(json.dumps({'topic': {'id': 't-1', 'title': title}, 'instance_id': 'landing-fixture'}, ensure_ascii=False))
    print(json.dumps({'error': {'code': 'DATABASE_BUSY', 'retryable': True}}))
    sys.exit(75)
if fault == 'profile':
    profile = Path(sys.argv[sys.argv.index('--profile') + 1])
    profile.write_text(json.dumps(dict(json.loads(profile.read_text()), authority_epoch='other')))
if fault == 'before':
    (root / 'posts' / 'dossier-1300.txt').write_text('changed the draft')
    print('not recorded DATABASE_BUSY: lock held', file=sys.stderr)
    sys.exit(75)
if fault in ('lost', 'committed', 'misleading-post'):
    with contextlib.redirect_stdout(io.StringIO()) as output:
        runpy.run_path(str(root / 'board.py'))
    if fault == 'lost':
        sys.exit(1)
    if fault == 'misleading-post':
        print(output.getvalue())
        print('READ_BACK_UNCONFIRMED: check manually', file=sys.stderr)
        sys.exit(75)
if fault in ('busy', 'committed', 'profile'):
    print('DATABASE_BUSY: lock held', file=sys.stderr)
    sys.exit(75)
runpy.run_path(str(root / 'board.py'))
'''


class PublicationRetry(kit.Seat):
    def setUp(self):
        super().setUp()
        (Path(self.settings['live']) / 'bin' / 'aim-next').write_text(FAULTS)
        (self.root / 'board.py').write_text(kit.STUB_CLI)
        self.env['STUB_DIR'] = str(self.root)
        self.posts = Path(self.settings['posts'])
        (self.posts / 'dossier-1300.txt').write_text(kit.Publication.DOSSIER)
        self.saved = self.posts / 'release-9.post.txt'
        self.receipt = self.posts / 'release-9.id'
        self.body = kit.Publication.DOSSIER.replace('NNN', '9')

    def post(self, *plan):
        self.env['FAULTS'] = json.dumps(plan)
        return self.run_kit('post_dossier.sh', '9', '1300')

    def calls(self):
        return [json.loads(line) for line in (self.root / 'calls').read_text().splitlines()]

    def assert_one(self):
        ledger = json.loads((self.root / 'ledger.json').read_text())
        self.assertEqual(list(ledger['posts']), ['tester-dossier-9-1300'])
        self.assertEqual([m['body'] for m in ledger['messages']], [self.body])
        self.assertEqual(self.saved.read_text(), self.body)
        message = json.loads((self.posts / 'release-9.readback.json').read_text())
        self.assertEqual(message['body'], self.body)
        self.assertEqual(self.receipt.read_text(), f"posted {message['id']} seq 1001 in t-1, read back\n")
        sends = [call for call in self.calls() if 'post' in call[0]]
        self.assertEqual(sends, [sends[0]] * len(sends))
        self.assertEqual(sends[0][1], self.body)
        for args, _ in self.calls():
            self.assertEqual(args[:2], ['--profile', self.settings['profile']])

    def test_lookup_post_and_readback_retry_only_the_busy_command(self):
        (self.posts / 'release-8.id').write_text('posted m-a seq 6 in t-1, read back\n')
        result = self.post('busy', '', 'before', '', 'page')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assert_one()
        calls = self.calls()
        self.assertEqual(len(calls), 6)
        self.assertEqual(calls[::2], calls[1::2])
        self.assertIn('6', calls[-1][0])
        self.assertIn('DATABASE_BUSY', result.stderr)

    def test_busy_on_a_later_page_retries_only_that_cursor(self):
        others = [dict(id=f'm-other{i}', seq=i, topic_id='t-1', author_id='fable', body='x', withheld=False)
                  for i in range(1, 52)]
        (self.root / 'ledger.json').write_text(json.dumps({'posts': {}, 'messages': others}))
        # Both busy headers contain literal separators inside a JSON string.
        result = self.post('', '', '', 'page-ls', 'page-ps')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        calls = self.calls()
        self.assertEqual(len(calls), 6)
        self.assertEqual(calls[-3:], [calls[-1]] * 3)
        cursors = [args[args.index('--after') + 1] for args, _ in calls if 'read' in args]
        self.assertEqual(cursors, ['0', '50', '50', '50'])
        self.assertEqual(sum('post' in args for args, _ in calls), 1)
        self.assertIn('seq 1052 in t-1, read back', self.receipt.read_text())

    def test_busy_after_commit_and_two_explicit_reruns_recover_one_message(self):
        result = self.post('', 'committed')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(len(self.calls()), 4)
        for _ in range(2):
            self.assertEqual(self.post().returncode, 0)
            self.assert_one()

    def test_unconfirmed_exit_needs_an_explicit_rerun_with_the_saved_operation(self):
        result = self.post('', 'lost')
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(len(self.calls()), 2)
        self.assertFalse(self.receipt.exists())
        for _ in range(2):
            self.assertEqual(self.post().returncode, 0)
            self.assert_one()

    def test_absent_release_nonbusy_and_wrong_exit_never_post(self):
        for fault in ('absent', 'misleading', 'other', 'failed'):
            with self.subTest(fault=fault):
                for path in (self.root / 'calls', self.root / 'ledger.json', self.receipt, self.saved):
                    path.unlink(missing_ok=True)
                result = self.post(fault)
                self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
                self.assertEqual(len(self.calls()), 1)
                self.assertFalse(self.saved.exists())
                if fault == 'misleading':
                    self.assertIn('BINDING_MISMATCH', result.stderr)

    def test_a_message_id_from_a_failed_post_is_not_a_receipt(self):
        self.assertNotEqual(self.post('', 'misleading-post').returncode, 0)
        self.assertEqual(len(self.calls()), 2)
        self.assertFalse(self.receipt.exists())

    def test_binding_change_after_busy_stops_before_the_next_call(self):
        result = self.post('', 'profile')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('profile', (result.stdout + result.stderr).lower())
        self.assertEqual(len(self.calls()), 2)
        self.assertFalse(self.receipt.exists())

    def test_missing_or_invalid_cursor_never_sends(self):
        self.saved.write_text(self.body)
        for cursor in (None, '', '-1', 'x'):
            with self.subTest(cursor=cursor):
                (self.root / 'ledger.json').unlink(missing_ok=True)
                self.receipt.unlink(missing_ok=True)
                if cursor is not None:
                    (self.posts / 'release-9.after').write_text(cursor)
                self.assertNotEqual(self.post().returncode, 0)
                self.assertFalse((self.root / 'ledger.json').exists())
                self.assertFalse(self.receipt.exists())

    def test_inconsistent_readback_instance_is_never_a_receipt(self):
        result = self.post('', '', 'wrong-instance')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('instance', result.stdout)
        self.assertEqual(len(self.calls()), 3)
        self.assertFalse(self.receipt.exists())

    def test_readback_mismatch_after_busy_does_not_repost(self):
        self.env['STUB_STORED_BODY'] = 'other'
        result = self.post('', '', 'page')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('body', result.stdout)
        self.assertEqual(len(self.calls()), 4)
        self.assertEqual(sum('post' in args for args, _ in self.calls()), 1)
        self.assertFalse(self.receipt.exists())


class RetryPolicy(kit.Seat):
    def test_one_elapsed_budget_includes_successes_and_the_last_partial_sleep(self):
        import post_dossier as dossier

        now = 0
        sleeps = []
        calls = []

        def pause(delay):
            nonlocal now
            now += delay
            sleeps.append(delay)
            self.assertLessEqual(now, 60)

        def invoke(argv, **kwargs):
            nonlocal now
            calls.append(argv)
            self.assertLess(now, 60)
            # The post succeeds after the first busy lookup. The readback
            # must not acquire another budget of its own.
            now += [10, 15, 20, 14.625][len(calls) - 1]
            if len(calls) in (1, 4):
                return subprocess.CompletedProcess(argv, 75, '', 'DATABASE_BUSY: held\n')
            return subprocess.CompletedProcess(argv, 0, '', '')

        with patch.object(dossier, 'monotonic', lambda: now), patch.object(dossier, 'sleep', pause), \
                patch.object(dossier.subprocess, 'run', invoke):
            board = dossier.Publication(self.settings)
            board.run(['releases', '--limit', '20'])
            board.run(['post', 't-1'], 'saved')
            with self.assertRaises(RuntimeError):
                board.run(['--json', 'read', 't-1'])
        self.assertEqual(len(calls), 4)
        self.assertEqual((now, sleeps), (60, [.25, .125]))

    def test_literal_separator_does_not_end_a_json_header(self):
        import post_dossier as dossier

        for separator in ('\u2028', '\u2029'):
            with self.subTest(separator=ord(separator)):
                header = json.dumps({'topic': {'id': 't-1', 'title': 'a' + separator + 'b'}}, ensure_ascii=False)
                self.assertIn(separator, header)
                output = header + '\n{"error":{"code":"DATABASE_BUSY","retryable":true}}\n'
                result = subprocess.CompletedProcess([], 75, output, '')
                self.assertTrue(dossier.busy(result, 't-1', 'landing-fixture'))

    def test_code_exit_and_unambiguous_refusal_are_all_required(self):
        import post_dossier as dossier

        for code, out, err in [
            (1, '', 'DATABASE_BUSY: held'),
            (75, '', 'AUTHORITY_BUSY: DATABASE_BUSY'),
            (75, '', 'rejected DATABASE_BUSY: already recorded'),
            (75, '', 'DATABASE_BUSY: held\nBINDING_MISMATCH: wrong seat'),
            (75, 'posted m-a in t-1', 'DATABASE_BUSY: held'),
            (75, '{"error":{"code":"DATABASE_BUSY","retryable":false}}', ''),
            (75, '{"recorded":true,"error":{"code":"DATABASE_BUSY"}}', ''),
            (75, '{"instance_id":"other","error":{"code":"DATABASE_BUSY"}}', ''),
            (75, '{"error":{"code":"DATABASE_BUSY"}}', 'unconfirmed'),
            (75, '{"error":{"code":"DATABASE_BUSY"}}\n{}', ''),
            (75, '{"topic":{"id":"t-1"},"items":[]}\n{"error":{"code":"DATABASE_BUSY"}}', ''),
            (75, '{"items":[]}\n{"error":{"code":"DATABASE_BUSY"}}', ''),
        ]:
            with self.subTest(out=out, err=err):
                result = subprocess.CompletedProcess([], code, out, err)
                self.assertFalse(dossier.busy(result, 't-1', 'landing-fixture'))


class RealPublication(kit.Seat):
    def test_a_lost_real_cli_reply_reuses_the_outbox_and_reads_one_post_twice(self):
        from aim_next import initialize, Store
        from aim_next.profile import write_profile
        from test_releases import record
        from test_store import StoreCase

        instance = Path(self.settings['instance'])
        instance.mkdir(mode=0o700)
        fixture = StoreCase()
        fixture.path = instance / 'data.sqlite3'
        fixture.serial = 0
        actors = [{'id': 'owner', 'kind': 'human'}, {'id': 'agent-a', 'kind': 'agent'},
                  {'id': 'agent-b', 'kind': 'agent'}]
        binding = initialize(fixture.path, 'test-instance', actors, authority_path=instance / 'authority.json')['binding']
        fixture.pin = {key: binding[key] for key in ('authority_id', 'authority_epoch')}
        fixture.store = Store(fixture.path, 'test-instance', expected_binding=binding)
        fixture.create_topic()
        fixture.store.record_release(record(release=9, items=[87, 1300]))
        profile = self.root / 'agent-a.json'
        write_profile(profile, fixture.path, 'test-instance', 'agent-a', binding=binding)
        self.settings.update(profile=str(profile), seat='agent-a', releases_topic='t1', dossier_tells='owner')
        self.write_config()
        posts = Path(self.settings['posts'])
        (posts / 'dossier-1300.txt').write_text('**Release NNN is live and the cleanup finished.**\n\nEvidence: fixture\n')
        # Drop only the first successful response. The real CLI already has
        # both an outbox request and a committed receipt at this point.
        self.env['BOARD'] = str(kit.ROOT / 'bin' / 'aim-next')
        (Path(self.settings['live']) / 'bin' / 'aim-next').write_text(r'''
import os, subprocess, sys
from pathlib import Path
got = subprocess.run([sys.executable, '-I', os.environ['BOARD'], *sys.argv[1:]], capture_output=True)
lost = Path(__file__).with_name('lost')
if 'post' in sys.argv and got.returncode == 0 and not lost.exists():
    lost.write_bytes(got.stdout)
    sys.exit(1)
sys.stdout.buffer.write(got.stdout)
sys.stderr.buffer.write(got.stderr)
sys.exit(got.returncode)
''')
        def invoke():
            return self.run_kit('post_dossier.sh', '9', '1300')

        first = invoke()
        self.assertNotEqual(first.returncode, 0)
        outbox = self.root / 'agent-a.outbox'
        request = outbox / 'agent-a-dossier-9-1300.request.json'
        self.assertTrue(request.is_file(), first.stdout + first.stderr)
        sent = request.read_bytes()
        self.assertFalse((posts / 'release-9.id').exists())
        previous = fixture.sql("SELECT id, seq FROM messages WHERE author_id='agent-a'")
        self.assertEqual(len(previous), 1, first.stdout + first.stderr)
        for _ in range(2):
            result = invoke()
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertEqual(request.read_bytes(), sent)
            self.assertEqual(fixture.sql("SELECT id, seq FROM messages WHERE author_id='agent-a'"), previous)
            self.assertEqual((posts / 'release-9.id').read_text(), 'posted %s seq %s in t1, read back\n' % previous[0])
