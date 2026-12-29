"""Only disposable landing trees and private recovery fixtures are used here."""
from __future__ import annotations

from contextlib import ExitStack
import fcntl
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import unittest
from unittest.mock import patch

from aim_next import backup
from tools.landing import release_backup_cleanup, ssd_backup_retention as ssd
import test_release_cleanup_692 as fixtures


class ConfiguredSSD(unittest.TestCase):
    released = fixtures.ReleasedBackups.released

    def setUp(self):
        fixtures.ReleasedBackups.setUp(self)
        self.root = self.fixture.root / 'landing-backups-test'
        self.root.mkdir(mode=0o700)
        self.live = self.fixture.root / 'live'
        self.live.mkdir()
        self.settings.update(work=str(self.work), coordinator=str(self.work), live=str(self.live))
        (self.work / 'deploy-trains.json').write_text(json.dumps(dict(
            instance=self.settings['instance'], backup_root=str(self.root))))
        self.hold_file = self.work / 'backup-holds.json'
        self.holds()
        self.pre, old = self.released(1, 101, 3)
        self.old = Path(old['bundle_path'])
        self.folder = self.work / '1-land'
        self.proof = self.folder / 'publish-run'
        fixtures.age(self.folder, self.old, self.pre)
        # Order by bound release even when local names run backwards.
        _, previous = self.released(2, 102, 2)
        _, current = self.released(3, 103, 1)
        self.previous = Path(previous['bundle_path'])
        self.current = Path(current['bundle_path'])
        self.trees = {self.live}
        self.free = self.patched(ssd, '_free_bytes', return_value=59 * ssd.GIB)
        self.observe = ssd.check_open_files
        self.open_files = self.patched(ssd, 'check_open_files')

    def patched(self, owner, name, **kw):
        mock = patch.object(owner, name, **kw)
        self.addCleanup(mock.stop)
        return mock.start()

    def holds(self, **changes):
        value = dict(instance_id=self.instance, expires_ms=int((time.time() + 3600) * 1000), releases=[], paths=[])
        self.hold_file.write_text(json.dumps(dict(value, **changes)))
        self.hold_file.chmod(0o600)

    def clean(self):
        return release_backup_cleanup.retire_backups(self.settings, self.specs, self.releases, self.instance,
                                                     worktrees=lambda: self.trees)

    def protected(self):
        result = self.clean()
        self.assertEqual(result['removed'], [], result)
        self.assertTrue(self.pre.is_dir() and self.old.is_dir())
        return result

    def test_pressure_rechecks_space_and_retries_once_with_durable_receipts(self):
        self.free.return_value = 60 * ssd.GIB
        self.protected()
        self.free.side_effect = [n * ssd.GIB for n in (59, 59, 59, 101)]
        with (self.work / '.released-work.lock').open('w') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            result = self.clean()
        self.assertEqual(len(result['removed']), 1, result)
        self.assertEqual(self.open_files.call_count, 3)
        receipt = Path(result['retirements'][0])
        original = receipt.read_bytes()
        record = json.loads(original)
        self.assertEqual(record['path'], result['removed'][0])
        self.assertEqual(record['free_change_bytes'], 42 * ssd.GIB)
        self.assertEqual(record['rollback_releases'], [103, 102])
        self.assertTrue(record['logical_bytes'] > 0)
        self.free.side_effect = None
        self.free.return_value = 59 * ssd.GIB
        result = self.clean()
        self.assertEqual(len(result['removed']), 1)
        self.assertEqual(self.clean()['removed'], [])
        self.assertEqual(receipt.read_bytes(), original)
        self.assertEqual(len(list(receipt.parent.glob('*.json'))), 2)
        self.assertTrue((self.folder / 'PREMERGE-MANIFEST.json').is_file())
        self.assertTrue(self.current.is_dir() and self.previous.is_dir())

    def test_space_recovered_before_intent_stops_the_entire_pass(self):
        self.assert_recovery_stops_retirement(101)

    def test_space_recovery_uses_the_configured_stop_threshold(self):
        self.settings['backup_stop_gib'] = 75
        self.assert_recovery_stops_retirement(76)

    def test_space_recovered_during_the_last_scan_cancels_the_intent(self):
        self.holds(paths=[str(self.pre)])
        ledger = self.work / '.backup-retirements'
        claims = ssd.claims

        def scan(*args):
            if any(ledger.glob('*.intent')):
                self.free.return_value = 101 * ssd.GIB
            return claims(*args)

        with patch.object(ssd, 'claims', side_effect=scan):
            result = self.protected()
        self.assertEqual(result['free_after'], 101 * ssd.GIB)
        self.assertEqual(result['reclaimed_bytes'], 0)
        self.assertEqual(list(ledger.iterdir()), [])
        self.free.return_value = 59 * ssd.GIB
        self.assertEqual(self.clean()['removed'], [str(self.old)])

    def assert_recovery_stops_retirement(self, recovered):
        self.free.side_effect = lambda _: (59 if self.free.call_count == 1 else recovered) * ssd.GIB
        with patch.object(ssd, 'persist', wraps=ssd.persist) as persist:
            result = self.protected()
            persist.assert_not_called()
        self.assertEqual(self.free.call_count, 2)
        self.assertEqual(result['free_after'], recovered * ssd.GIB)
        self.assertEqual(result['reclaimed_bytes'], 0)
        self.assertEqual(result['retirements'], [])

    def test_missing_or_ambiguous_holds_and_registered_worktrees(self):
        self.hold_file.unlink()
        self.assertTrue(self.protected()['warnings'])
        for invalid in ('{', '{}', '{"paths":[],"paths":["held"]}'):
            self.hold_file.write_text(invalid)
            self.assertTrue(self.protected()['warnings'])
        for overrides in (dict(expires_ms=1), dict(instance_id='foreign'), dict(paths=['relative']),
                          dict(releases=[101]), dict(paths=[str(self.old), str(self.pre)])):
            with self.subTest(overrides=overrides):
                self.holds(**overrides)
                self.protected()
        self.holds()
        self.trees.update({self.old / 'media', self.pre})
        self.protected()
        self.trees.clear()
        self.protected()
        self.open_files.assert_not_called()

    def test_a_stopped_or_open_landing_retains_both_copies_even_outside_proof_specs(self):
        (self.folder / 'STOP.json').write_text('{}')
        self.protected()
        (self.folder / 'STOP.json').unlink()
        other = self.work / '5-land'
        (other / 'deploy').mkdir(parents=True)
        (other / 'deploy' / '04-backup.json').write_text(json.dumps(dict(path=str(self.old), exit=1)))
        (other / 'PRE-MERGE-BACKUP.json').write_text(json.dumps(dict(bundle_path=str(self.pre))))
        self.protected()
        self.open_files.assert_not_called()

    def test_retry_needs_both_completion_markers_in_the_verified_attempt(self):
        marker = self.proof / 'published-release'
        earlier = self.folder / 'publish-first'
        earlier.mkdir()
        (earlier / 'phases.txt').write_text('verify exit 1\ncleanup not reached\n')
        marker.rename(earlier / marker.name)
        complete = self.proof / 'postpublication-complete'
        complete.rename(earlier / complete.name)
        fixtures.age(earlier)
        self.protected()
        (earlier / complete.name).rename(complete)
        (self.proof / 'cleanup.exit').write_text('1')
        fixtures.age(self.folder)
        os.utime(self.proof, None)
        self.protected()
        (self.proof / 'cleanup.exit').write_text('0')
        fixtures.age(self.folder)
        os.utime(self.proof, None)
        self.assertCountEqual(self.clean()['removed'], [str(self.old), str(self.pre)])

    def test_running_retry_with_an_older_directory_time_still_protects_the_landing(self):
        retry = self.folder / 'publish-retry'
        retry.mkdir()
        fixtures.age(retry)
        os.utime(self.proof, None)
        self.assertLess(retry.stat().st_mtime_ns, self.proof.stat().st_mtime_ns)
        self.protected()
        (retry / 'phases.txt').write_text('verify exit 1\ncleanup not rea')
        fixtures.age(retry)
        self.protected()
        (retry / 'phases.txt').write_text('verify exit 0\ncleanup exit 0\n')
        (retry / 'postpublication-complete').write_text('101')
        fixtures.age(retry)
        self.protected()
        self.open_files.assert_not_called()

    def test_discarded_or_missing_copies_cannot_replace_a_real_rollback(self):
        source = self.work / '3-land' / 'deploy' / '04-backup.json'
        recorded = json.loads(source.read_bytes())
        for name, value in [('discarded', True), ('discard_error', 'busy'), ('exit', 1)]:
            source.write_text(json.dumps(dict(recorded, **{name: value})))
            self.assertTrue(self.protected()['warnings'])
        source.write_text(json.dumps(recorded))
        self.current.rename(self.root / 'renamed')
        self.protected()
        self.open_files.assert_not_called()

    def test_a_replacement_with_identical_bytes_is_not_a_verified_rollback(self):
        moved = self.fixture.root / 'saved-current-rollback'
        self.current.rename(moved)
        shutil.copytree(moved, self.current)
        self.assertNotEqual(moved.stat().st_ino, self.current.stat().st_ino)
        self.protected()
        self.open_files.assert_not_called()

    @unittest.skipUnless(Path('/usr/sbin/lsof').is_file(), 'Darwin lsof')
    def test_native_inspection_retains_a_reader_and_then_allows_one_retirement(self):
        self.holds(paths=[str(self.pre)])
        self.open_files.side_effect = self.observe
        with (self.old / 'data.sqlite3').open('rb'):
            self.protected()
        self.assertEqual(self.clean()['removed'], [str(self.old)])
        self.assertEqual(self.open_files.call_count, 4)
        self.assertEqual(self.clean()['removed'], [])

    @unittest.skipUnless(Path('/usr/sbin/lsof').is_file(), 'Darwin lsof')
    def test_unlocked_reader_arriving_during_final_claim_scan_stops_discard(self):
        self.holds(paths=[str(self.pre)])
        ledger = self.work / '.backup-retirements'
        claims = ssd.claims
        readers = []

        def scan(*args):
            if any(ledger.glob('*.intent')) and not readers:
                readers.append(stack.enter_context((self.old / 'data.sqlite3').open('rb')))
            return claims(*args)

        def observe(path, fd):
            if readers:
                self.assert_exclusive(self.work)
                self.assert_exclusive(path)
            self.observe(path, fd)

        self.open_files.side_effect = observe
        with ExitStack() as stack, patch.object(ssd, 'claims', side_effect=scan):
            result = self.protected()
            self.assertEqual(len(readers), 1)
            self.assertIn('open file or inconclusive open-file check', str(result['warnings']))
            self.assertEqual(result['retirements'], [])
            self.assertEqual(list(ledger.glob('*.intent')), [])
        self.open_files.side_effect = self.observe
        self.assertEqual(self.clean()['removed'], [str(self.old)])
        self.assertEqual(self.clean()['removed'], [])

    def test_shared_readers_and_an_unrelated_replacement_survive(self):
        with backup.reading_bundle(self.pre), backup.reading_bundle(self.old):
            self.protected()
        for path in (self.pre, self.old):
            path.rename(path.with_suffix('.saved'))
            shutil.copytree(path.with_suffix('.saved'), path)
            fixtures.age(path)
        self.protected()
        self.open_files.assert_not_called()

    def test_a_hold_arriving_during_the_first_inspection_blocks_discard(self):
        self.open_files.side_effect = lambda *_: self.holds(releases=[101])
        self.protected()
        self.open_files.assert_called_once()

    def test_inconclusive_second_inspection_and_replacement_before_discard(self):
        self.holds(paths=[str(self.pre)])
        self.open_files.side_effect = [None, subprocess.TimeoutExpired('lsof', 15)]
        self.protected()
        self.assertEqual(self.open_files.call_count, 2)

        def swap(path, fd):
            if self.open_files.call_count == 4:
                path.rename(self.root / 'original')
                path.mkdir(mode=0o700)
                (path / 'unrelated').touch()

        self.open_files.side_effect = swap
        self.protected()
        self.assertTrue((self.old / 'unrelated').exists())
        self.assertTrue((self.root / 'original' / 'manifest.json').is_file())

    def test_an_error_once_discard_starts_keeps_the_intent_and_blocks_retry(self):
        with patch.object(backup, 'discard', side_effect=OSError('discard interrupted')) as discard:
            result = self.protected()
            self.assertIn('discard interrupted', str(result['warnings']))
            self.assertIn('unfinished retirement', str(self.protected()['warnings']))
            discard.assert_called_once()
        self.assertEqual(len(list((self.work / '.backup-retirements').glob('*.intent'))), 1)

    def test_missing_final_receipt_leaves_a_visible_intent_and_cannot_repeat_discard(self):
        original = ssd.persist

        def interrupt(path, row):
            if path.suffix == '.json':
                raise KeyboardInterrupt
            original(path, row)

        with patch.object(ssd, 'persist', side_effect=interrupt), self.assertRaises(KeyboardInterrupt):
            self.clean()
        self.assertEqual(sum(p.exists() for p in [self.pre, self.old]), 1)
        again = self.clean()
        self.assertEqual(again['removed'], [])
        self.assertIn('unfinished retirement', str(again['warnings']))

    def test_same_device_and_unverified_archives_retain_the_original_and_report_no_gain(self):
        self.holds(paths=[str(self.pre)])
        overflow = self.fixture.root / 'archive'
        overflow.mkdir()
        self.settings.update(archive_root=str(overflow))
        with patch.object(ssd.archive, 'archive') as archive:
            result = self.protected()
            self.assertIn('shares backup device', str(result['warnings']))
            self.assertEqual(result['reclaimed_bytes'], 0)
            self.assertGreater(result['retained_bytes'], 0)
            archive.assert_not_called()
        with patch.object(ssd, 'archive_drive', side_effect=OSError('unreadable device')):
            result = self.protected()
            self.assertIn('unreadable device', str(result['warnings']))
            self.assertEqual(result['reclaimed_bytes'], 0)

        original = ssd.archive.archive

        def damage(*args, **kwargs):
            target = original(*args, **kwargs)
            db = target / 'evidence' / 'data.sqlite3'
            db.write_bytes(b'!' * db.stat().st_size)
            return target

        with patch.object(ssd, 'archive_drive', return_value=[42, 12]), \
                patch.object(ssd.archive, 'archive', side_effect=damage) as archive:
            result = self.protected()
            archive.assert_called_once()
            self.assertEqual(result['reclaimed_bytes'], 0)
            self.assertEqual(result['retirements'], [])
            self.assertEqual(result['archived'], [])

    def test_oldest_release_first_and_exact_stop_boundary(self):
        older_pre, older = self.released(4, 99, 4)
        earlier = Path(older['bundle_path'])
        fixtures.age(self.work / '4-land', older_pre, earlier)
        self.free.side_effect = [n * ssd.GIB for n in (59, 59, 59, 100, 100, 100, 101)]
        result = self.clean()
        self.assertCountEqual(result['removed'], [str(earlier), str(older_pre)])
        self.assertTrue(self.old.exists() and self.pre.exists())
        self.assertEqual(result['reclaimed_bytes'], 42 * ssd.GIB)

    def test_fresh_writer_timestamp_and_recent_verification_each_block_retirement(self):
        writer = self.folder / 'PRE-MERGE-BACKUP.json'
        writer.write_text(json.dumps(dict(json.loads(writer.read_bytes()), snapshot_at_ms=time.time_ns() // 1000000)))
        past = time.time() - 2 * ssd.DAY
        os.utime(writer, (past, past))
        os.utime(self.folder / 'deploy' / '04-backup.json', None)
        self.protected()
        self.open_files.assert_not_called()

    def test_conflicting_publication_markers_and_wrong_commit_are_not_proof(self):
        conflict = self.folder / 'publish-other'
        conflict.mkdir()
        other = conflict / 'published-release'
        other.write_text('200')
        fixtures.age(conflict)
        os.utime(self.proof, None)
        self.protected()
        other.unlink()
        conflict.rmdir()
        proof = self.proof / 'RELEASE-VERIFICATION.json'
        proof.write_text(json.dumps(dict(json.loads(proof.read_bytes()), commit='a' * 40)))
        fixtures.age(self.folder)
        self.protected()
        self.open_files.assert_not_called()

    def test_failed_prior_rollback_publication_and_same_size_corruption_block_cleanup(self):
        prior = self.work / '2-land' / 'publish-run' / 'cleanup.exit'
        prior.write_text('1')
        self.protected()
        prior.write_text('0')
        db = self.current / 'data.sqlite3'
        db.write_bytes(b'!' * db.stat().st_size)
        self.protected()
        self.open_files.assert_not_called()

    def test_external_stop_error_or_path_to_a_file_under_a_bundle_is_a_hold(self):
        other = self.work / '55-land'
        other.mkdir()
        (other / 'STOP.json').write_text(json.dumps(dict(error='inspect %s and %s now' % (
            self.old / 'data.sqlite3', self.pre))))
        self.protected()
        self.open_files.assert_not_called()

    def test_new_stop_in_another_landing_during_final_probe_blocks_discard(self):
        self.holds(paths=[str(self.pre)])
        other = self.work / '55-land'

        def intervene(*args):
            if self.open_files.call_count == 2:
                other.mkdir()
                (other / 'STOP.json').write_text(json.dumps(dict(error='retain ' + str(self.old))))

        self.open_files.side_effect = intervene
        with patch.object(backup, 'discard') as discard:
            self.protected()
            discard.assert_not_called()
        self.assertEqual(self.open_files.call_count, 2)
        self.assertEqual(list((self.work / '.backup-retirements').glob('*.intent')), [])

    def assert_exclusive(self, path):
        fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
        try:
            with self.assertRaises(BlockingIOError):
                fcntl.flock(fd, fcntl.LOCK_SH | fcntl.LOCK_NB)
        finally:
            os.close(fd)

    def test_writers_and_retirement_are_mutually_exclusive_through_discard(self):
        self.holds(paths=[str(self.pre)])
        with ssd.backup_claims.lock(self.work):
            self.protected()
        self.assertTrue(self.old.is_dir())
        original = backup.discard

        def discard(*args, **kw):
            self.assert_exclusive(self.work)
            self.assert_exclusive(self.old)
            original(*args, **kw)

        with patch.object(backup, 'discard', side_effect=discard):
            self.assertEqual(self.clean()['removed'], [str(self.old)])
        with ssd.backup_claims.lock(self.work, retiring=True):
            pass

    def test_reference_writers_and_publication_start_take_the_same_work_lock(self):
        from tools import deploy

        other = self.work / '55-land'
        (other / 'deploy').mkdir(parents=True)
        (other / 'deploy-resume').mkdir()
        write, create = Path.write_text, ssd.backup_claims.mkdtemp
        writes = []

        def check():
            with self.assertRaises(BlockingIOError):
                with ssd.backup_claims.lock(self.work, retiring=True):
                    self.fail('unserialized backup reference')

        def receipt(path, *args, **kw):
            check()
            writes.append(path)
            return write(path, *args, **kw)

        def begin(**kw):
            check()
            return create(**kw)

        with patch.object(Path, 'write_text', receipt), patch.object(ssd.backup_claims, 'mkdtemp', begin):
            ssd.backup_claims.write(other, 'STOP.json', dict(error=str(self.old)))
            ssd.backup_claims.write(other, 'PRE-MERGE-BACKUP.json', dict(bundle_path=str(self.pre)))
            for name in ('deploy', 'deploy-resume'):
                deploy.record(other / name, '04-backup', dict(path=str(self.old)))
            retry = Path(ssd.backup_claims.begin_publication(other))
        self.assertEqual(len(writes), 4)
        self.assertEqual(retry.parent, other)
        self.assertTrue(retry.is_dir() and retry.name.startswith('publish-'))
        self.protected()

    def test_last_instant_hold_or_change_to_a_keeper_blocks_discard(self):
        self.holds(paths=[str(self.pre)])
        db = self.previous / 'data.sqlite3'

        def intervene(*args):
            if self.open_files.call_count == 2:
                self.holds(releases=[101])
            if self.open_files.call_count == 4:
                db.write_bytes(b'?' * db.stat().st_size)

        self.open_files.side_effect = intervene
        self.protected()
        self.holds(paths=[str(self.pre)])
        self.protected()
        self.assertEqual(self.open_files.call_count, 4)

    def test_no_writes_when_only_a_shared_device_archive_or_ambiguous_stage_is_available(self):
        self.holds(paths=[str(self.pre)])
        overflow = self.fixture.root / 'archive'
        self.settings['archive_root'] = str(overflow)
        target = overflow / 'release-backups' / ssd.hashlib.sha256(self.instance.encode()).hexdigest()
        stage = target / ('.archive-incomplete-' + self.old.name)
        stage.mkdir(parents=True)
        evidence = stage / 'SOURCE'
        evidence.write_text(str(self.old))
        with patch.object(ssd, 'archive_drive', return_value=[42, 12]):
            self.protected()
        self.assertEqual(evidence.read_text(), str(self.old))

    def test_exact_manifest_and_both_premerge_receipts_are_required(self):
        self.holds(paths=[str(self.old)])
        writer = self.folder / 'PRE-MERGE-BACKUP.json'
        original = writer.read_bytes()
        writer.unlink()
        self.protected()
        for key, bad in [('bundle_identity', [1, 2]), ('bundle_digest', '1' * 64), ('bundle_path', str(self.old))]:
            writer.write_text(json.dumps(dict(json.loads(original), **{key: bad})))
            fixtures.age(self.folder)
            self.protected()
        writer.write_bytes(original)
        fixtures.age(self.folder)
        manifest = self.pre / 'manifest.json'
        manifest.write_bytes(manifest.read_bytes() + b' ')
        fixtures.age(self.pre)
        self.protected()
        self.open_files.assert_not_called()

    def test_lease_cannot_be_used_to_discard_a_substitute_directory(self):
        identity = backup.io.identity(self.old.stat())
        with ssd.exclusive_bundle(self.old, tuple(identity)) as fd:
            moved = self.fixture.root / 'moved'
            self.old.rename(moved)
            self.old.mkdir(mode=0o700)
            with self.assertRaises(backup.RecoveryError):
                backup.discard(self.old, identity, locked_fd=fd)
            self.assertTrue((moved / 'manifest.json').is_file())
            self.assertTrue(self.old.is_dir())

    def test_no_proofs_still_warns_on_count_and_reports_unknown_sizes(self):
        self.releases.clear()
        self.free.return_value = 200 * ssd.GIB
        self.settings['backup_warn_count'] = 7
        (self.root / 'unrelated').symlink_to(self.previous)
        result = self.protected()
        self.assertEqual(result['skipped_count'], 7)
        self.assertEqual(result['unknown_sizes'], 1)
        self.assertGreater(result['retained_bytes'], 0)
        self.assertIn('7 skipped backup entries', result['warnings'])
        self.assertEqual(result['reclaimed_bytes'], 0)

    def test_protected_release_survives_a_missing_entry_in_the_inventory(self):
        pre, held = self.released(5, 1219, 5)
        fixtures.age(self.work / '5-land', pre, Path(held['bundle_path']))
        self.released(6, 1220, 6)
        self.released(7, 1221, 7)
        result = self.clean()
        self.assertCountEqual(result['removed'], [str(self.old), str(self.pre)])
        self.assertTrue(pre.exists() and Path(held['bundle_path']).exists())

    def test_only_the_current_rollback_can_still_be_waiting_for_its_own_cleanup(self):
        run = self.work / '3-land' / 'publish-run'
        (run / 'cleanup.exit').unlink()
        (run / 'postpublication-complete').unlink()
        (run / 'phases.txt').unlink()
        self.protected()
        with patch.dict(os.environ, THESEUS_PUBLICATION_ATTEMPT=str(run)):
            crashed = run.parent / 'publish-crashed'
            crashed.mkdir()
            self.protected()
            crashed.rmdir()
            result = self.clean()
        self.assertCountEqual(result['removed'], [str(self.old), str(self.pre)])
        self.assertTrue(self.current.exists() and self.previous.exists())

    def test_a_writer_stalled_either_side_of_manifest_rename_is_untouchable(self):
        # A retry can reuse the same name after a previous landing's STOP.
        # Keep its stale identity and digest receipts in place.
        self.old.rename(self.fixture.root / 'saved')
        self.holds(paths=[str(self.pre)])
        replace = os.replace
        observed = []

        def paused(source, target):
            if Path(target) != self.old / 'manifest.json':
                return replace(source, target)
            for complete in (False, True):
                if complete:
                    replace(source, target)
                fixtures.age(self.old)
                self.assertEqual(Path(target).exists(), complete)
                with ssd.exclusive_bundle(self.old, tuple(backup.io.identity(self.old.stat()))):
                    pass
                self.protected()
                observed.append(complete)

        flush = backup.io.flush_path

        def flush_held(path, *args):
            if path == self.old and (path / 'manifest.json').exists():
                self.protected()
                flush(path, *args)
                self.protected()
                observed.append('flushed')
            else:
                flush(path, *args)

        with patch.object(os, 'replace', side_effect=paused), patch.object(
                backup.io, 'flush_path', side_effect=flush_held):
            written = self.fixture.backup(name=self.old)
        self.assertEqual(observed, [False, True, 'flushed'])
        self.protected()
        backup.inspect(str(self.old), expected_digest=written['bundle_digest'])
        self.open_files.assert_not_called()


class FileObservation(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        media = self.root / 'media'
        media.mkdir(mode=0o700)
        self.files = [self.root / 'manifest.json', self.root / 'data.sqlite3', media / 'attachment']
        for child in self.files:
            child.write_bytes(b'isolated')

    @unittest.skipUnless(Path('/usr/sbin/lsof').is_file(), 'Darwin lsof')
    def test_local_probe_observes_the_lease_and_a_reader_without_flock(self):
        root = self.root
        with ssd.exclusive_bundle(root, tuple(backup.io.identity(root.stat()))) as fd:
            ssd.check_open_files(root, fd)
            for child in self.files:
                with child.open('rb'), self.assertRaises(ValueError):
                    ssd.check_open_files(root, fd)
            ssd.check_open_files(root, fd)

    def test_require_exact_lease_and_every_closed_entry(self):
        lease = 'p%d\nf17\n' % os.getpid()
        closed = ['lsof: no file use located: %s\n' % p for p in [*self.files, self.root / 'media']]
        output = lease + ''.join(closed)
        with patch.object(subprocess, 'run', return_value=subprocess.CompletedProcess([], 1, output, '')):
            ssd.check_open_files(self.root, 17)
        for status, stdout, stderr in ((0, output, ''), (1, '', ''), (1, output, 'warning'),
                                       (2, output, ''), (1, output[:-1], ''), (1, lease, ''),
                                       (1, ''.join(closed), ''), (1, output.replace('f17', 'f16'), ''),
                                       (1, output.replace(closed[1], closed[0]), ''),
                                       (1, output.replace(closed[2], ''), ''),
                                       (1, output + 'f18\n', ''), (1, output + 'p3\nf4\n', '')):
            with self.subTest(status=status, stdout=stdout, stderr=stderr), patch.object(
                    subprocess, 'run', return_value=subprocess.CompletedProcess([], status, stdout, stderr)):
                with self.assertRaises(ValueError):
                    ssd.check_open_files(self.root, 17)
