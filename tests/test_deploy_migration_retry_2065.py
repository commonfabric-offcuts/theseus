from __future__ import annotations

"""Stop and fast-forward once, even when the migration loses its first lock."""
from contextlib import redirect_stdout
import io
import json
from pathlib import Path
import subprocess
import time
from unittest import mock

from aim_next import initialize, journal
from aim_next.authority import Authority
from aim_next.profile import write_profile
from tools import deploy
from tools.landing import migrate_record
import test_tools_deploy as fixtures


BUSY = '{"ok":false,"error":{"code":"AUTHORITY_BUSY","message":"reader","retryable":true}}\n'


def attempts(evidence):
    return [json.loads(line) for line in (evidence / '06-migration-attempts.jsonl').read_text().splitlines()]


class ReaderReleases(fixtures.Restarting):
    def server_database(self, database):
        database = database.resolve()
        binding = initialize(database, 'i-1', [{'id': 'fixture-server', 'kind': 'human'}],
                             authority_path=database.parent.parent / 'control' / 'authority.json')['binding']
        write_profile(self.instance / 'tony.profile.json', str(database), 'i-1', 'fixture-server', binding=binding)
        self.authority = Authority(database, 'i-1', binding)

    def test_reader_yields_before_restart_and_only_the_last_receipt_goes_to_landing(self):
        host = fixtures.FakeHost(self.config)
        receipts = []
        printed = io.StringIO()

        def run(argv, **kw):
            if 'migrate' not in argv:
                return host(argv, **kw)
            self.assertEqual(self.kills, [(222, 15), (111, 15)])
            self.assertEqual(self.started, [])
            self.assertLess(len(receipts), 3)
            host.calls.append(argv)
            # Use this checkout's real admin against the disposable fixture.
            # Explicit DELETE also takes the exclusive guard on pre-WAL runtimes.
            command = list(argv)
            command[3] = str(Path(deploy.__file__).resolve().parents[1] / 'bin/aim-next-admin')
            if journal.preferred() == 'delete':
                command.extend(['--journal-mode', 'delete'])
            result = subprocess.run(command, capture_output=True, text=True, **kw)
            receipts.append(dict(exit=result.returncode, stdout=result.stdout, stderr=result.stderr))
            return result

        with self.authority.shared() as reader:
            def wait(seconds):
                self.assertGreater(seconds, 0)
                self.assertEqual(attempts(self.evidence), receipts)
                self.assertFalse((self.evidence / '06-migrate.json').exists())
                if len(receipts) == 2:
                    reader.close()

            with mock.patch.object(fixtures, 'redirect_stdout', return_value=redirect_stdout(printed)), \
                    mock.patch.object(deploy, 'time', wraps=time) as clock:
                clock.sleep.side_effect = wait
                self.completed(run)

        self.assertEqual([r['exit'] for r in receipts], [75, 75, 0])
        for r in receipts[:2]:
            self.assertEqual(json.loads(r['stdout'])['error']['code'], 'AUTHORITY_BUSY')
        self.assertEqual(attempts(self.evidence), receipts)
        self.assertEqual(host.ran('migrate'), [host.ran('migrate')[0]] * 3)
        self.assertEqual(len(host.ran('merge')), 1)
        self.assertEqual(self.kills, [(222, 15), (111, 15)])
        self.assertEqual(len(self.started), 2)
        final = json.loads((self.evidence / '06-migrate.json').read_text())
        self.assertEqual(final, receipts[-1])
        version = json.loads(final['stdout'])['schema_version']
        self.assertEqual(migrate_record.read(printed.getvalue()), (version, version))

    def test_schema_step_with_long_diagnostics_still_reaches_landing_intact(self):
        host = fixtures.FakeHost(self.config)
        printed = io.StringIO()
        output = json.dumps(dict(ok=True, instance_id='i-1', from_version='9', schema_version='10', migrated=True))

        def run(argv, **kw):
            if 'migrate' in argv:
                return subprocess.CompletedProcess(argv, 0, output, 'warning\n' * 70)
            return host(argv, **kw)

        with mock.patch.object(fixtures, 'redirect_stdout', return_value=redirect_stdout(printed)):
            self.completed(run)
        self.assertEqual(migrate_record.read(printed.getvalue()), ('9', '10'))
        self.assertEqual(attempts(self.evidence), [dict(exit=0, stdout=output, stderr='warning\n' * 70)])


class MigrationStops(fixtures.DeployCase):
    def exercise(self, replies, *, duration=0, oversleep=0):
        host = fixtures.FakeHost(self.config)
        calls, waits = [], []
        now = 0
        self.kills.clear()

        def run(argv, **kw):
            nonlocal now
            if 'migrate' not in argv:
                return host(argv, **kw)
            self.assertLess(now, 30)
            self.assertEqual(self.kills, [(222, 15), (111, 15)])
            code, out = replies[len(calls)]
            now += duration
            calls.append(dict(exit=code, stdout=out, stderr='diagnostic %d' % len(calls)))
            return subprocess.CompletedProcess(argv, code, out, calls[-1]['stderr'])

        def wait(seconds):
            nonlocal now
            self.assertGreater(seconds, 0)
            self.assertLessEqual(now + seconds, 30)
            waits.append(seconds)
            now += seconds + oversleep

        with mock.patch.object(deploy, 'time', wraps=time) as clock:
            clock.monotonic.side_effect = lambda: now
            clock.sleep.side_effect = wait
            self.assertIn('migration failed', self.refused(run))
        self.assertEqual(len(host.ran('merge')), 1)
        self.assertEqual(self.kills, [(222, 15), (111, 15)])
        self.assertNotIn('07-server', self.records())
        self.assertNotIn('09-runner', self.records())
        self.assertEqual(len(calls), len(replies))
        self.assertEqual(json.loads((self.evidence / '06-migrate.json').read_text()), calls[-1])
        self.assertEqual(self.printed.getvalue().count('\n06-migrate '), 1)
        self.assertIsNone(migrate_record.read(self.printed.getvalue()))
        self.assertTrue((self.evidence / '06-migration-attempts.jsonl').is_file())
        self.assertEqual(attempts(self.evidence), calls)
        return len(calls), waits

    def test_sustained_contention_charges_command_time_and_caps_the_last_sleep(self):
        self.assertEqual(self.exercise([(75, BUSY)] * 3, duration=9.625), (3, [0.5, 0.5, 0.125]))

    def test_no_retry_after_a_slow_first_attempt_or_delayed_wake(self):
        self.assertEqual(self.exercise([(75, BUSY)], duration=31), (1, []))
        self.evidence = self.evidence.parent / 'delayed'
        self.assertEqual(self.exercise([(75, BUSY)], oversleep=30), (1, [0.5]))

    def test_a_permanent_error_after_busy_is_terminal(self):
        self.assertEqual(self.exercise([(75, BUSY), (2, 'permanent')]), (2, [0.5]))

    def test_only_the_exact_typed_admin_refusal_can_retry(self):
        success = dict(ok=True, migrated=False, from_version='9', schema_version='9')
        for i, reply in enumerate([
            (2, BUSY), (1, BUSY), (75, 'AUTHORITY_BUSY'), (75, '[]'), (75, '{}'), (75, BUSY + BUSY),
            (75, BUSY.replace('true', '1')), (75, BUSY.replace('true', 'false')),
            (75, BUSY.replace('false', 'true')), (75, BUSY.replace('false', '0')),
            (75, BUSY.replace('"ok":false,', '')), (75, BUSY.replace('"error":', '"error":{},"error":')),
            (75, BUSY.replace('"reader"', 'null')), (75, BUSY.replace('"reader"', '""')),
            (75, BUSY.replace('"reader"', '"reader","retryable":false')),
            (75, BUSY.replace('"reader"', '"reader","extra":true')),
            (75, BUSY.replace('reader', '\udcff')), (75, '\ufeff' + BUSY),
            (75, BUSY.replace('AUTHORITY_BUSY', 'DATABASE_BUSY')),
            (75, BUSY.replace('AUTHORITY_BUSY', 'JOURNAL_UNCONFIRMED')),
            (75, BUSY.replace('AUTHORITY_BUSY', 'RUNNER_GUARD_HELD')),
            (0, BUSY), (0, 'not JSON'), (0, '{"ok":true}'),
            (0, json.dumps(dict(success, error={}))), (0, json.dumps(dict(success, migrated=0))),
            (0, json.dumps(dict(success, schema_version='10'))), (0, json.dumps(dict(success, migrated=True))),
            (0, json.dumps(dict(success, migrated=True, schema_version='8'))),
        ]):
            with self.subTest(reply=reply):
                self.evidence = self.evidence.parent / ('failure-%d' % i)
                self.assertEqual(self.exercise([reply]), (1, []))
