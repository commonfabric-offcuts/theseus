from __future__ import annotations

import fcntl
import json
import os
from pathlib import Path
import selectors
import shlex
import signal
import subprocess
from unittest.mock import patch

import test_landing_kit as fixture


def isolate_cleanup(kit):
    # Keep the real cleanup entry point, flock and ledger. Stub only the
    # destructive sweep and its board calls in this disposable kit.
    script = kit / 'cleanup_released_work.py'
    script.rename(kit / 'sweep.py')
    script.write_text("import sys\nfrom pathlib import Path\nsys.path.insert(0, str(Path(__file__).parent))\n"
                      "import sweep\nsweep.measure_cleanup = lambda *args, **kwargs: {'cleaned': True}\nsweep.main()\n")


class PublicationHook(fixture.Seat):
    def publication(self):
        folder = Path(self.settings['work']) / '1300-land'
        attempt = folder / 'attempts' / 'A'
        attempt.mkdir(parents=True)
        (attempt / 'land.exit').write_text('0\n')
        (folder / 'SPEC.json').write_text(json.dumps({'items': [1300], 'release': 9}))
        posted = folder / 'publish-original'
        posted.mkdir()
        (posted / 'published-release').write_text('9\n')
        (self.kit / 'verify_published_release.py').write_text("print('verified published release')\n")
        return folder, attempt

    def test_only_successful_cleanup_runs_the_hook_and_a_warning_keeps_publication(self):
        folder, attempt = self.publication()
        (self.kit / 'warm_database.py').write_text(
            "from pathlib import Path\nimport sys\nif sys.argv[1] == '--completed': sys.exit(0)\np = Path(sys.argv[1])\n"
            "assert (p / 'cleanup.exit').read_text().strip() == '0'\n"
            "assert (p / 'postpublication-complete').read_text().strip() == sys.argv[2] == '9'\n"
            "print('hook after cleanup')\nsys.exit(2)\n")
        cleanup = self.kit / 'cleanup_released_work.py'
        cleanup.write_text("raise SystemExit(1)\n")
        self.assertEqual(self.run_kit('publish.sh', 1300, attempt).returncode, 3)
        self.assertFalse(list(folder.glob('publish-*/warm-database.*')))
        cleanup.write_text("print('cleaned')\n")
        result = self.run_kit('publish.sh', 1300, attempt)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        completed, = folder.glob('publish-*/postpublication-complete')
        self.assertIn('WARNING', result.stdout)
        self.assertEqual((completed.parent / 'warm-database.out').read_text(), 'hook after cleanup\n')
        self.assertEqual((completed.parent / 'warm-database.exit').read_text(), '2\n')

    def test_cleanup_still_excludes_a_queued_sweep_before_the_reader_takes_any_lock(self):
        folder, attempt = self.publication()
        isolate_cleanup(self.kit)
        lock = folder.parent / '.released-work.lock'
        (self.kit / 'warm_database.py').write_text(
            "import fcntl, sys\nif sys.argv[1] == '--completed': sys.exit(0)\n"
            f"with open({str(lock)!r}, 'ab') as contender:\n"
            "    try: fcntl.flock(contender, fcntl.LOCK_EX | fcntl.LOCK_NB)\n"
            "    except BlockingIOError: print('cleanup still owns the lock')\n"
            "    else: sys.exit('sweep entered before the read')\n")
        result = self.run_kit('publish.sh', 1300, attempt)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        receipt, = folder.glob('publish-*/warm-database.out')
        self.assertEqual(receipt.read_text(), 'cleanup still owns the lock\n')
        with lock.open('ab') as contender:
            fcntl.flock(contender, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def test_background_bookkeeping_child_cannot_pin_locks_after_publication(self):
        import warm_database

        folder, attempt = self.publication()
        (folder / 'publish-original/published-release').unlink()
        (Path(self.settings['posts']) / 'release-9.post.txt').write_text('Evidence: fixture\n')
        (self.kit / 'post_dossier.sh').write_text("echo 'posted fixture'\n")
        (self.kit / 'cards_add.py').write_text("print('on the page: fixture')\n")
        isolate_cleanup(self.kit)
        (self.kit / 'warm_database.py').write_text("print('read')\n")
        hook = self.root / 'hook with spaces.sh'
        hook.write_text(
            '[[ "$1" = 1300 && "$2" = "live 9" ]] || exit 4\n'
            '/bin/sleep 30 </dev/null >/dev/null 2>&1 &\n'
            'echo "$!"\n')
        self.settings['on_live'] = '/bin/bash ' + shlex.quote(str(hook))
        self.write_config()
        self.env['LANDING_LOCK_HELD'] = '1'
        with patch.dict(os.environ, self.env, clear=True), \
                warm_database.host_work.lock('landing-pending', fcntl.LOCK_EX) as pending, \
                warm_database.host_work.lock('landing-running', fcntl.LOCK_EX) as running:
            result = subprocess.run(['/bin/bash', str(self.kit / 'publish.sh'), '1300', str(attempt)],
                                    env=self.env, pass_fds=(pending, running), capture_output=True, text=True, timeout=15)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        receipt, = folder.glob('publish-*/on-live.out')
        child = int(receipt.read_text())
        try:
            locks = [folder.parent / '.released-work.lock', folder / '.publication.lock']
            locks.extend(Path(self.env['THESEUS_LOCK_DIR']) / name for name in warm_database.LOCKS)
            for path in locks:
                with self.subTest(lock=path.name), path.open('r+b') as contender:
                    fcntl.flock(contender, fcntl.LOCK_EX | fcntl.LOCK_NB)
            os.kill(child, 0)  # The hook's background child still outlives the publisher.
        finally:
            os.kill(child, signal.SIGTERM)

    def test_standalone_retry_cannot_reenter_cleanup_during_the_scan(self):
        folder, attempt = self.publication()
        cleanup = self.kit / 'cleanup_released_work.py'
        cleanup.write_text(f"with open({str(folder / 'sweeps')!r}, 'a') as out: out.write('sweep\\n')\n"
                           "print('cleaned')\n")
        # Hold the first process in its warm hook until the contender has exited.
        (self.kit / 'warm_database.py').write_text(
            "import os, sys\nif sys.argv[1] == '--completed': sys.exit(0)\nos.write(int(os.environ['READY_FD']), b'1')\n"
            "assert sys.stdin.readline() == 'finish\\n'\nprint('read')\n")
        read, write = os.pipe()
        with os.fdopen(read, 'rb') as ready, os.fdopen(write, 'wb') as signal, \
                selectors.DefaultSelector() as selector, subprocess.Popen(
                    ['/bin/bash', str(self.kit / 'publish.sh'), '1300', str(attempt)],
                    stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                    env=dict(self.env, READY_FD=str(write)), pass_fds=(write,)) as first:
            signal.close()
            try:
                selector.register(ready, selectors.EVENT_READ)
                self.assertTrue(selector.select(10))
                self.assertEqual(ready.read(1), b'1')
                result = self.run_kit('publish.sh', 1300, attempt)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('another publication', result.stderr)
                self.assertEqual((folder / 'sweeps').read_text(), 'sweep\n')
            finally:
                out, err = first.communicate('finish\n', timeout=10)
            self.assertEqual(first.returncode, 0, out + err)
        self.assertEqual(len(list(folder.glob('publish-*/cleanup.exit'))), 1)


class WarmPass(fixture.Seat):
    def setUp(self):
        super().setUp()
        import warm_database
        self.warm = warm_database
        self.folder = Path(self.settings['work']) / '1300-land'
        self.publication = self.folder / 'publish-original'
        self.publication.mkdir(parents=True)
        (self.folder / 'SPEC.json').write_text(json.dumps({'items': [1300], 'release': 9}))
        (self.folder / 'deploy').mkdir()
        (self.folder / 'deploy/10-verify.json').write_text('{"deployed_at":"2026-12-26T17:30:00-08:00"}')
        self.database = Path(self.settings['instance']) / 'data.sqlite3'
        self.database.parent.mkdir()
        self.database.write_bytes(b'x' * (2 * warm_database.BLOCK + 17))
        self.claim = self.folder / 'warm-9.started'
        self.proof = dict(release=9, items=[1300], instance_id='landing-fixture',
                          runtime={'observed': 'live'}, commit='a' * 40)
        (self.folder / 'DEPLOY-START.json').write_text(json.dumps(dict(release=9, merge=self.proof['commit'])))
        self.complete()
        self.enter(patch.dict(os.environ, {'THESEUS_LOCK_DIR': self.env['THESEUS_LOCK_DIR']}))
        self.pressure = self.enter(patch.object(warm_database, 'pressure', return_value=b'1'))
        self.head = self.enter(patch.object(subprocess, 'check_output', return_value='a' * 40))

    def enter(self, patcher):
        self.addCleanup(patcher.stop)
        return patcher.start()

    def complete(self):
        for name, value in [('verify.exit', '0'), ('cleanup.exit', '0'), ('postpublication-complete', '9'),
                            ('RELEASE-VERIFICATION.json', json.dumps(self.proof))]:
            (self.publication / name).write_text(value + '\n')

    def read(self):
        return self.warm.warm(self.settings, self.publication, 9)

    def test_one_bounded_sequential_read_per_release_including_retry(self):
        original = self.warm.regular_file
        reads = []

        def record(path):
            stream = original(path)
            if path == self.database:
                read = stream.read

                def measured(size):
                    reads.append((stream.tell(), size))
                    return read(size)
                stream.read = measured
            return stream

        with patch.object(self.warm, 'regular_file', side_effect=record):
            result = self.read()
            self.assertEqual(result['status'], 'read')
            self.assertEqual((result['instance_id'], result['release']), ('landing-fixture', 9))
            self.assertEqual(result['bytes'], self.database.stat().st_size)
            self.assertLessEqual(result['cleanup_ms'], result['completed_ms'])
            self.assertEqual(result['deployed_at'], '2026-12-26T17:30:00-08:00')
            self.assertEqual(self.claim.read_text(), 'publish-original\n')
            self.publication = self.folder / 'publish-retry'
            self.publication.mkdir()
            self.complete()
            self.assertEqual(self.read()['status'], 'already started')
        block = self.warm.BLOCK
        self.assertEqual(reads, [(0, block), (block, block), (2 * block, 17)])

    def test_separate_attempts_cannot_supply_each_others_receipts(self):
        other = self.folder / 'publish-first'
        other.mkdir()
        for name in ['postpublication-complete', 'cleanup.exit', 'verify.exit']:
            receipt = self.publication / name
            receipt.rename(other / name)
            with self.assertRaises(FileNotFoundError):
                self.read()
            receipt.symlink_to(other / name)
            with self.assertRaises(OSError):
                self.read()
            receipt.unlink()
            receipt.write_text('8\n')
            with self.assertRaises(ValueError):
                self.read()
            self.complete()
        self.assertFalse(self.claim.exists())
        self.pressure.assert_not_called()

    def test_historical_publication_and_advanced_checkout_do_not_warm(self):
        self.proof['runtime']['observed'] = 'original deployment'
        self.complete()
        with self.assertRaisesRegex(ValueError, 'current'):
            self.read()
        self.proof['runtime']['observed'] = 'live'
        self.complete()
        self.head.return_value = 'b' * 40
        with self.assertRaisesRegex(ValueError, 'changed'):
            self.read()
        self.assertFalse(self.claim.exists())

    def test_abnormal_unknown_or_failed_pressure_probe_never_opens_database(self):
        self.database.unlink()
        for level in (b'2', b'4', b'', b'01'):
            self.pressure.return_value = level
            with self.assertRaisesRegex(ValueError, 'pressure'):
                self.read()
        self.pressure.side_effect = subprocess.TimeoutExpired('sysctl', 3)
        with self.assertRaises(subprocess.TimeoutExpired):
            self.read()
        self.assertFalse(self.claim.exists())

    def test_database_symlink_and_profile_mismatch_are_refused(self):
        self.database.unlink()
        self.database.symlink_to(self.folder / 'SPEC.json')
        with self.assertRaises(SystemExit):
            self.read()
        self.database.unlink()
        other = Path(self.settings['profile'])
        profile = json.loads(other.read_text())
        profile['db_path'] += '.other'
        other.write_text(json.dumps(profile))
        with self.assertRaises(SystemExit):
            self.read()
        self.assertFalse(self.claim.exists())

    def test_receipt_for_another_instance_cannot_authorize_a_read(self):
        self.proof['instance_id'] = 'a-different-instance'
        self.complete()
        with self.assertRaisesRegex(ValueError, 'different verified instance'):
            self.read()
        self.pressure.assert_not_called()
        self.assertFalse(self.claim.exists())

    def test_recovery_requires_matching_verification_and_deployment(self):
        self.assertEqual(self.warm.completed(self.settings, self.folder, 9), self.publication)
        self.proof['commit'] = 'b' * 40
        self.complete()
        self.assertIsNone(self.warm.completed(self.settings, self.folder, 9))
        self.claim.write_text('publish-original\n')
        with self.assertRaisesRegex(ValueError, 'claim without matching verified cleanup'):
            self.warm.completed(self.settings, self.folder, 9)

    def test_either_foreign_lock_stops_publication_even_with_environment_hint(self):
        with patch.dict(os.environ, {'LANDING_LOCK_HELD': '1'}):
            for name in self.warm.LOCKS:
                with self.warm.host_work.lock(name, fcntl.LOCK_EX):
                    with self.assertRaises(BlockingIOError):
                        self.read()
        self.assertFalse(self.claim.exists())
        self.assertEqual(self.read()['status'], 'read')

    def test_standalone_holds_both_locks_for_the_read(self):
        def check_locks():
            for name in self.warm.LOCKS:
                with self.assertRaises(BlockingIOError):
                    with self.warm.host_work.lock(name, fcntl.LOCK_EX | fcntl.LOCK_NB):
                        self.fail('another landing entered')
            return b'1'
        self.pressure.side_effect = check_locks
        self.assertEqual(self.read()['status'], 'read')

    def test_direct_housekeeping_and_read_exclude_each_other(self):
        with (self.folder.parent / '.released-work.lock').open('ab') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            with patch.object(self.warm, 'HOUSEKEEPING_WAIT', 0), self.assertRaises(BlockingIOError):
                self.read()
            self.assertFalse(self.claim.exists())

            def finish_sweep(delay):
                self.assertFalse(self.claim.exists())
                self.pressure.assert_not_called()
                fcntl.flock(lock, fcntl.LOCK_UN)

            def check_mutex():
                with self.assertRaises(BlockingIOError):
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                return b'1'

            self.pressure.side_effect = check_mutex
            with patch.object(self.warm.time, 'sleep', side_effect=finish_sweep) as wait:
                self.assertEqual(self.read()['status'], 'read')
            wait.assert_called_once()

    def test_inherited_housekeeping_descriptor_must_match_this_work_directory(self):
        (self.folder.parent / '.released-work.lock').touch()
        with (self.folder / 'other.lock').open('ab') as other, \
                patch.dict(os.environ, {'THESEUS_CLEANUP_FD': str(other.fileno())}):
            with self.assertRaisesRegex(ValueError, 'wrong lock'):
                self.read()
        self.assertFalse(self.claim.exists())
        self.pressure.assert_not_called()

    def test_inherited_pair_must_match_and_stay_exclusive(self):
        with self.warm.host_work.lock('landing-pending', fcntl.LOCK_EX) as pending, \
                self.warm.host_work.lock('landing-running', fcntl.LOCK_EX) as running:
            for fd in (pending, running):
                os.write(fd, b'{"label":"8 1300"}')
            with self.assertRaisesRegex(ValueError, 'different landing'):
                self.read()
            for fd in (pending, running):
                os.pwrite(fd, b'{"label":"9 1300"}', 0)
            self.assertEqual(self.read()['status'], 'read')
            for name in self.warm.LOCKS:
                with self.assertRaises(BlockingIOError):
                    with self.warm.host_work.lock(name, fcntl.LOCK_SH | fcntl.LOCK_NB):
                        self.fail('landing lock downgraded')

    def test_interrupted_scan_cannot_be_repeated(self):
        original = self.warm.regular_file

        def interrupted(path):
            stream = original(path)
            if path == self.database:
                stream.read = lambda size: b''
            return stream
        with patch.object(self.warm, 'regular_file', side_effect=interrupted):
            with self.assertRaisesRegex(OSError, 'shrank'):
                self.read()
        self.assertEqual(self.read()['status'], 'already started')


class PublicationRetries(fixture.Seat):
    def test_group_retry_preserves_the_wrappers_locks_across_python_and_bash(self):
        self.retry('group', after_marker=False)

    def test_restart_after_marker_recovers_only_the_unclaimed_scan(self):
        self.retry('group', after_marker=True)

    def test_ordinary_lost_result_cannot_sweep_after_the_scan(self):
        self.retry('ordinary', after_marker=False)

    def test_judged_lost_result_cannot_sweep_after_the_scan(self):
        self.retry('judged', after_marker=False)

    def test_ordinary_restart_after_marker_recovers_only_the_unclaimed_scan(self):
        self.retry('ordinary', after_marker=True)

    def test_judged_restart_after_marker_recovers_only_the_unclaimed_scan(self):
        self.retry('judged', after_marker=True)

    def retry(self, mode, *, after_marker):
        import release_group
        import warm_database

        # Use an isolated checkout, verification and cleanup. Exercise the real
        # parent, publisher, profile checks, locks and read in separate processes.
        live = self.settings['live']
        subprocess.run(['git', '-C', live, 'init', '-q'], check=True)
        subprocess.run(['git', '-C', live, '-c', 'user.name=Fixture', '-c', 'user.email=a@example.test',
                        'commit', '-qm', 'synthetic', '--allow-empty'], check=True)
        head = subprocess.check_output(['git', '-C', live, 'rev-parse', 'HEAD'], text=True).strip()
        database = Path(self.settings['instance']) / 'data.sqlite3'
        database.parent.mkdir()
        database.write_bytes(b'fixture')
        folder = Path(self.settings['work']) / ('1300-1301-land' if mode == 'group' else '1300-land')
        attempt = folder / 'attempts' / 'initial'
        attempt.mkdir(parents=True)
        spec = dict(items=[1300], release=9)
        if mode == 'group':
            spec.update(items=[1300, 1301], source_piece_ids=['a', 'b'])
        elif mode == 'judged':
            spec.update(kind='judged-first')
        else:
            (attempt / 'land.exit').write_text('0\n')
        (folder / 'SPEC.json').write_text(json.dumps(spec))
        (folder / 'DEPLOY-START.json').write_text(json.dumps(dict(release=9, merge=head)))
        (folder / 'deploy').mkdir()
        (folder / 'deploy/10-verify.json').write_text('{"deployed_at":"2026-12-26T17:30:00-08:00"}')
        first = folder / 'publish-first'
        first.mkdir()
        (first / 'published-release').write_text('9\n')
        (first / 'cleanup.exit').write_text('1\n')
        (self.kit / 'release_group.py').write_text('import sys\nassert sys.argv[1] == "verify-publication"\n')
        proof = dict(release=9, items=spec['items'], instance_id='landing-fixture',
                     runtime={'observed': 'live'}, commit=head)
        if after_marker:
            (first / 'verify.exit').write_text('0\n')
            (first / 'RELEASE-VERIFICATION.json').write_text(json.dumps(proof))
            (first / 'cleanup.exit').write_text('0\n')
            marker = first / 'postpublication-complete'
            marker.write_text('9\n')
            marker_ns = marker.stat().st_mtime_ns
        (self.kit / 'verify_published_release.py').write_text(
            f"import sys\nfrom pathlib import Path\nPath(sys.argv[4]).write_text({json.dumps(proof)!r})\n"
            "print('verified published release')\n")
        isolate_cleanup(self.kit)
        helper = self.kit / 'warm_database.py'
        helper.rename(self.kit / 'reader.py')
        helper.write_text("import sys\nfrom pathlib import Path\nsys.path.insert(0, str(Path(__file__).parent))\n"
                          "import reader\nreader.pressure = lambda: b'1'\nsys.exit(reader.main(sys.argv[1:]))\n")
        if mode == 'group':
            with patch.dict(os.environ, self.env, clear=True), patch.object(release_group, 'KIT', self.kit), \
                    patch.object(release_group, 'verified_release', return_value={'attempt': attempt}), \
                    warm_database.host_work.lock('landing-pending', fcntl.LOCK_EX) as pending, \
                    warm_database.host_work.lock('landing-running', fcntl.LOCK_EX) as running:
                for fd in (pending, running):
                    os.write(fd, b'{"label":"9 1300"}')
                self.assertEqual(release_group.publish_recorded(folder), 0)
                self.assertEqual(release_group.publish_recorded(folder), 0)
        else:
            args = (folder, '--judged') if mode == 'judged' else (attempt,)
            for _ in range(2):
                result = self.run_kit('publish.sh', 1300, *args)
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertIn('already verified and cleaned', result.stdout)
        self.assertEqual(len(list(folder.glob('publish-*/postpublication-complete'))), 1)
        if after_marker:
            self.assertEqual(list(folder.glob('publish-*')), [first])
            self.assertEqual(marker.stat().st_mtime_ns, marker_ns)
            receipt, = folder.glob('warm-recovery-*/warm-database.out')
            self.assertEqual(json.loads(receipt.read_text())['cleanup_ms'], marker_ns // 1_000_000)
            expected = first
        else:
            self.assertFalse(list(folder.glob('warm-recovery-*')))
            receipt, = folder.glob('publish-*/warm-database.out')
            expected = receipt.parent
        self.assertEqual(json.loads(receipt.read_text())['bytes'], len(b'fixture'))
        self.assertEqual((receipt.parent / 'warm-database.exit').read_text(), '0\n')
        self.assertEqual((folder / 'warm-9.started').read_text().strip(), expected.name)
