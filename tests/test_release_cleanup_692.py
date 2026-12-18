from __future__ import annotations

import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import unittest
from unittest.mock import Mock, patch

from aim_next import audit_copies, backup
from tools.ci_known_reds import read_json
from tools.landing import backup_space, config, release_backup_cleanup, released_evidence_archive
from tools.landing.cleanup_released_work import compact_receipts
import test_recovery_activation


class ReleasedBackups(unittest.TestCase):
    def setUp(self):
        fixture = test_recovery_activation.RecoveryActivationCase(methodName='runTest')
        self.addCleanup(fixture.doCleanups)
        fixture.setUp()
        self.fixture = fixture
        self.root = fixture.path.parent / 'backups'
        self.root.mkdir(mode=0o700)
        self.work = fixture.root / 'landings'
        self.work.mkdir()
        self.settings = {'instance': str(fixture.path.parent)}
        self.specs, self.releases = [], {}
        self.instance = fixture.store.instance_id

    def released(self, item, release, day, *, verified=True, backup_time='121000'):
        folder = self.work / f'{item}-land'
        (folder / 'deploy').mkdir(parents=True)
        (folder / 'publish-run').mkdir()
        merger = str(release % 10) * 40
        proof = {'instance_id': self.instance, 'release': release, 'commit': merger, 'items': [item]}
        (folder / 'publish-run' / 'RELEASE-VERIFICATION.json').write_text(json.dumps(proof if verified else {}))
        (folder / 'publish-run' / 'published-release').write_text(str(release))
        self.specs.append((folder, {'release': release, 'items': [item]}))
        self.releases[release] = dict(proof, source='deploy', evidence=str(folder / 'deploy'))
        premerge = self.fixture.backup(name=self.root / f'pre-merge-{item}-202612{day:02}T120000')
        deploy = self.fixture.backup(name=self.root / f'pre-deploy-202612{day:02}T{backup_time}')
        (folder / 'BACKUP-VERIFIED.json').write_text(json.dumps(dict(premerge, verified=True)))
        (folder / 'deploy' / '04-backup.json').write_text(json.dumps({
            'exit': 0, 'path': deploy['bundle_path'], 'stdout': json.dumps(deploy)}))
        return Path(premerge['bundle_path']), deploy

    def clean(self):
        return release_backup_cleanup.retire_backups(self.settings, self.specs, self.releases, self.instance)

    def test_verified_cleanup_keeps_one_working_local_rollback(self):
        old_pre, old = self.released(691, 583, 7)
        current_pre, current = self.released(692, 584, 8)
        later_pre, later = self.released(693, 585, 9, verified=False)
        first = self.clean()
        self.assertEqual(first['rollback'], current['bundle_path'])
        self.assertEqual(set(first['removed']), {str(old_pre), str(current_pre), old['bundle_path']})
        self.assertFalse(current_pre.exists())
        self.assertTrue((self.work / '692-land' / 'PREMERGE-MANIFEST.json').is_file())
        self.assertTrue(later_pre.is_dir() and Path(later['bundle_path']).is_dir())
        self.assertEqual(self.clean()['removed'], [])
        request = self.fixture.request(backup=current)
        self.fixture.api().activate(request)
        self.assertEqual(self.fixture.records(request['candidate_path']), self.fixture.records(self.fixture.path))

    def test_configured_ssd_retains_two_rollbacks_and_preserves_old_receipts(self):
        legacy_pre, legacy = self.released(690, 582, 6)
        legacy_receipt = self.work / '690-land' / 'deploy' / '04-backup.json'
        original_receipt = released_evidence_archive.file_digest(legacy_receipt)
        self.root = self.fixture.root / 'overflow' / 'backups'
        self.root.mkdir(parents=True, mode=0o700)
        self.settings.update(coordinator=str(self.work), archive_root=str(self.root.parent))
        (self.work / 'deploy-trains.json').write_text(json.dumps({
            'instance': self.settings['instance'], 'backup_root': str(self.root)}))
        _, oldest = self.released(691, 583, 7)
        second_pre, second = self.released(692, 584, 8, backup_time='015500')
        before_switch = legacy_pre.parent / second_pre.name
        second_pre.rename(before_switch)
        receipt = self.work / '692-land' / 'BACKUP-VERIFIED.json'
        receipt.write_text(json.dumps(dict(read_json(receipt), bundle_path=str(before_switch))))
        _, newest = self.released(693, 585, 8, backup_time='011000')
        result = self.clean()
        self.assertEqual(result['rollback'], newest['bundle_path'])
        self.assertFalse(Path(oldest['bundle_path']).exists())
        self.assertEqual(len(result['archived']), 1)
        self.assertTrue(legacy_pre.exists())
        self.assertTrue(before_switch.exists())
        self.assertEqual(released_evidence_archive.file_digest(legacy_receipt), original_receipt)
        for deploy in (legacy, second, newest):
            backup.inspect(deploy['bundle_path'], expected_digest=deploy['bundle_digest'])
        request = self.fixture.request(backup=newest)
        self.fixture.api().activate(request)
        self.assertEqual(self.fixture.records(request['candidate_path']), self.fixture.records(self.fixture.path))

    def test_verified_release_order_wins_when_the_local_clock_moves_back(self):
        first_pre, first = self.released(691, 583, 8, backup_time='015500')
        second_pre, second = self.released(692, 584, 8, backup_time='011000')
        result = self.clean()
        self.assertEqual(result['rollback'], second['bundle_path'])
        self.assertEqual(set(result['removed']), {str(first_pre), str(second_pre), first['bundle_path']})
        self.assertTrue(Path(second['bundle_path']).is_dir())
        self.assertEqual(self.clean()['removed'], [])

    def test_an_unavailable_drive_and_a_held_bundle_keep_the_local_original(self):
        _old_pre, old = self.released(691, 583, 7)
        _new_pre, _current = self.released(692, 584, 8)
        overflow = self.fixture.root / 'overflow'
        self.settings['archive_root'] = str(overflow)
        self.assertEqual(self.clean()['archived'], [])
        self.assertTrue(Path(old['bundle_path']).is_dir())
        overflow.mkdir()
        with backup.reading_bundle(old['bundle_path']):
            self.assertEqual(self.clean()['archived'], [])
        done = self.clean()
        self.assertEqual(len(done['archived']), 1)
        self.assertFalse(Path(old['bundle_path']).exists())
        destination = Path(done['archived'][0])
        backup.inspect(str(destination / 'evidence'), expected_digest=old['bundle_digest'])
        self.assertEqual(self.clean()['expired'], [])
        expired = time.time() - release_backup_cleanup.ARCHIVE_AGE - 1
        os.utime(destination / 'SHA256.json', (expired, expired))
        with backup.reading_bundle(destination / 'evidence'):
            self.assertEqual(self.clean()['expired'], [])
            self.assertTrue(destination.is_dir())
        self.assertEqual(self.clean()['expired'], [str(destination)])
        self.assertFalse(destination.exists())

    def test_a_damaged_newer_rollback_cannot_displace_the_previous_point(self):
        _older_pre, older = self.released(691, 583, 8, backup_time='015500')
        newer_pre, newer = self.released(692, 584, 8, backup_time='011000')
        (Path(newer['bundle_path']) / 'data.sqlite3').write_bytes(b'broken')
        result = self.clean()
        self.assertEqual(result['rollback'], older['bundle_path'])
        self.assertTrue(newer_pre.exists())


class BackupAdmission(unittest.TestCase):
    def test_settings_only_preflight_and_backup_refuse_missing_mount_before_disk_work(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            settings = {'instance': str(root), 'coordinator': str(root)}
            target = Path('/Volumes/unmounted-1370/backups')
            (root / 'deploy-trains.json').write_text(json.dumps(
                {'instance': str(root), 'backup_root': str(target)}))
            with patch.object(backup_space, 'landing_settings', return_value=settings), \
                    patch.object(config.os.path, 'ismount', return_value=False) as mounted, \
                    patch.object(backup_space, 'expected_bytes', return_value=0) as estimate, patch.object(Path, 'mkdir') as create:
                for supplied in (settings, None):
                    for writing in (False, True):
                        with self.assertRaisesRegex(config.BackupMountUnavailable, 'SSD not attached'):
                            backup_space.guard(root, settings=supplied, create=writing, cleanup=writing)
                        mounted.assert_called_with(target.parent)
                estimate.assert_not_called()
                create.assert_not_called()

    def test_seat_report_warns_only_above_one_gb_on_internal_work(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            small, large, external, link = [root / ('seat-' + name) / 'work'
                                            for name in ('small', 'large', 'ssd', 'link')]
            for work in [small, large, external]:
                work.mkdir(parents=True)
            link.parent.mkdir()
            link.symlink_to(external)
            output = [Mock(stdout=b'976562\tfile\n'), Mock(stdout=b'976563\tfile\n')]
            with patch.object(backup_space, 'same_volume', side_effect=lambda path, _: path != external), \
                    patch.object(backup_space.subprocess, 'run', side_effect=output) as du:
                report = backup_space.seat_work_report([small, large, external, link], root)
            self.assertEqual([call.args[0] for call in du.call_args_list],
                             [['/usr/bin/du', '-skx', str(path)] for path in (small, large)])
            self.assertEqual(list(report['largest_seat_work_bytes']), [str(large), str(small)])
            warning, = report['seat_work_warnings']
            self.assertEqual((warning['seat'], warning['bytes'], warning['limit_bytes']),
                             ('seat-large', 1_000_000_512, 1_000_000_000))

    def test_seat_report_counts_hardlinks_per_seat_and_accepts_an_aliased_parent(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            alias = root / 'alias'
            alias.symlink_to(root)
            a, b = [root / name / 'work' for name in ('seat-a', 'seat-b')]
            a.mkdir(parents=True)
            b.mkdir(parents=True)
            (a / 'pack').write_bytes(os.urandom(65536))
            os.link(a / 'pack', b / 'pack')
            with patch.object(backup_space, 'SEAT_WARNING', 32768):
                report = backup_space.seat_work_report([alias / 'seat-a/work', alias / 'seat-b/work'], root)
            self.assertEqual({r['seat'] for r in report['seat_work_warnings']}, {'seat-a', 'seat-b'})
            self.assertEqual(report['unmeasured_seat_work'], [])

    def test_prune_and_resample_between_target_and_floor(self):
        with tempfile.TemporaryDirectory() as folder:
            instance = Path(folder).resolve()
            free = [49_000_000_000, 49_900_000_000, 41_500_000_000, 40_500_000_000]
            readings = [shutil._ntuple_diskusage(90_000_000_000, 90_000_000_000 - n, n) for n in free]
            database = instance / 'data.sqlite3'
            with database.open('wb') as stream:
                stream.truncate(1_000_000_000)
            with patch.object(backup_space.shutil, 'disk_usage', side_effect=readings), \
                    patch.object(backup_space, 'landing_settings', return_value=None), \
                    patch.object(backup_space.host_work, 'sweep_test_temp', return_value={'status': 'swept'}) as prune:
                result = backup_space.guard(instance)
                self.assertEqual(result['projected_free'], 48_900_000_000)
                prune.assert_called_once_with(instance)
                with self.assertRaises(backup_space.InsufficientSpace) as stopped:
                    backup_space.guard(instance)
                self.assertEqual(stopped.exception.reading['projected_free'], 39_500_000_000)
                self.assertIn(str(database), stopped.exception.reading['largest_folders_bytes'])

    def test_separate_volume_leaves_the_system_floor_independent_of_backup_cost(self):
        with tempfile.TemporaryDirectory() as folder:
            scratch = Path(folder).resolve()
            instance = scratch / 'instance'
            ssd = scratch / 'ssd'
            instance.mkdir()
            ssd.mkdir()
            for system_free, backup_free, admitted in ((41, 9, True), (39, 9, False), (51, 2, False)):
                with self.subTest(system_free=system_free, backup_free=backup_free, admitted=admitted), \
                        patch.object(backup_space, 'same_volume', return_value=False), \
                        patch.object(backup_space, 'expected_bytes', return_value=3_000_000_000) as estimate, \
                        patch.object(backup_space, 'landing_settings', return_value=None), \
                        patch.object(backup_space.host_work, 'sweep_test_temp', return_value={}), \
                        patch.object(backup_space.shutil, 'disk_usage') as disk_usage:
                    disk_usage.side_effect = lambda path: Mock(free=(
                        backup_free if path == ssd else system_free) * 1_000_000_000)
                    if admitted:
                        reading = backup_space.guard(instance, backup_root=ssd)
                        self.assertIn('warning', reading)
                    else:
                        with self.assertRaises(backup_space.InsufficientSpace) as stopped:
                            backup_space.guard(instance, backup_root=ssd)
                        reading = stopped.exception.reading
                    self.assertEqual(reading['projected_free'], system_free * 1_000_000_000)
                    self.assertEqual(reading['backup_projected_free'], (backup_free - 3) * 1_000_000_000)
                    estimate.assert_called_once_with(instance / 'data.sqlite3', ssd)

    def test_unmounted_configured_ssd_refuses_even_with_a_mountpoint_folder(self):
        folder = Path('/Volumes') / 'unmounted-ssd' / 'backups'
        with tempfile.TemporaryDirectory() as instance, \
                patch.object(config.os.path, 'ismount', return_value=False), \
                patch.object(backup_space, 'expected_bytes') as estimate:
            with self.assertRaisesRegex(ValueError, 'SSD not attached'):
                backup_space.guard(instance, backup_root=folder, create=True)
            estimate.assert_not_called()
            self.assertFalse((Path(instance) / 'backups').exists())

    def test_preflight_checks_both_volumes_without_retiring_work(self):
        with tempfile.TemporaryDirectory() as folder:
            scratch = Path(folder).resolve()
            instance = scratch / 'instance'
            ssd = scratch / 'ssd'
            instance.mkdir()
            ssd.mkdir()
            for system_free, backup_free in ((41, 9), (39, 9), (41, 2)):
                with self.subTest(system_free=system_free, backup_free=backup_free), \
                        patch.object(backup_space, 'same_volume', return_value=False), \
                        patch.object(backup_space, 'expected_bytes', return_value=3_000_000_000), \
                        patch.object(backup_space.host_work, 'sweep_test_temp') as prune, \
                        patch.object(backup_space.shutil, 'disk_usage') as disk_usage:
                    disk_usage.side_effect = lambda path: Mock(free=(
                        backup_free if path == ssd else system_free) * 1_000_000_000)
                    if system_free == 41 and backup_free == 9:
                        reading = backup_space.guard(instance, backup_root=ssd, cleanup=False)
                        self.assertIn('warning', reading)
                    else:
                        with self.assertRaises(backup_space.InsufficientSpace) as stopped:
                            backup_space.guard(instance, backup_root=ssd, cleanup=False)
                        reading = stopped.exception.reading
                    self.assertEqual(reading['projected_free'], system_free * 1_000_000_000)
                    self.assertEqual(reading['backup_projected_free'], (backup_free - 3) * 1_000_000_000)
                    prune.assert_not_called()


class NativeSpeedCleanup(unittest.TestCase):
    def test_native_startup_failure_records_safe_cleanup(self):
        node = shutil.which('node')
        if node is None:
            self.skipTest('Node is required for the native runner')
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            playwright = root / 'playwright'
            playwright.mkdir()
            (playwright / 'index.mjs').write_text('throw Error("fixture import failed");\n')
            harness = Path(__file__).resolve().parents[1] / 'tools' / 'release_speed_native.mjs'
            receipt = root / 'reading'
            result = subprocess.run([node, str(harness), 'chrome', str(playwright), str(receipt), 'base', 'head'],
                                    capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('fixture import failed', result.stderr)
            self.assertTrue((receipt / 'closed').is_file())
            self.assertTrue((receipt / 'speed.json').is_file())


class OwnedCopies(unittest.TestCase):
    def test_reply_classifies_only_matching_audit_verdicts(self):
        topic = 't-request'
        head = 'a' * 40
        self.assertIsNone(audit_copies.verdict(topic, 'I read the proposal.'))
        done = audit_copies.verdict(topic, f'(codex) ship — item 692, round 2 at {head}')
        saved = {'topic': topic, 'head': head, 'round': 2, 'item': 692}
        self.assertTrue(done(saved))
        self.assertFalse(done(dict(saved, round=1)))

    def test_verdict_and_review_departure_remove_only_matching_audit_copies(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            repository = root / 'repo'
            subprocess.run(['git', 'init', '-q', str(repository)], check=True)
            git = ['git', '-C', str(repository), '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test']
            (repository / 'source.py').write_text('value = 1\n')
            subprocess.run([*git, 'add', '.'], check=True)
            subprocess.run([*git, 'commit', '-qm', 'test'], check=True)
            head = subprocess.check_output([*git, 'rev-parse', 'HEAD'], text=True).strip()
            stage = {'stage_id': 'review', 'round': 2, 'entered_ms': 1}
            piece = {'id': 'p-fixture', 'topic': {'id': 't-request'}, 'freeze': {'head_commit': head}, 'stage': stage}
            board = {'workspace_id': 'build', 'instance_id': 'test', 'item': {'number': 692, 'piece': piece}}
            legacy = root / 'audit-manual'
            legacy.mkdir()
            with patch.object(audit_copies, 'TEMP', root), patch.object(audit_copies.host_work, 'has_open_files', return_value=False):
                one = audit_copies.create('test', 'auditor', board, repository)
                two = audit_copies.create('test', 'other', board, repository)
                self.assertEqual((one / 'source.py').read_text(), 'value = 1\n')
                done = audit_copies.verdict('t-request', f'(codex) hold — item 692, round 2 at {head}')
                self.assertEqual(audit_copies.retire('test', done, 'auditor'), [str(one.parent)])
                self.assertFalse(one.exists())
                self.assertTrue(two.exists() and legacy.exists())
                view = Mock(return_value=board)
                self.assertEqual(audit_copies.retire('test', lambda saved: audit_copies.departure(view, saved)), [])
                stage['stage_id'] = 'wait'
                self.assertEqual(audit_copies.retire('test', lambda saved: audit_copies.departure(view, saved)), [str(two.parent)])
                self.assertEqual(audit_copies.retire('test', done), [])
                self.assertTrue(legacy.exists())

    def test_read_backwards_finds_an_already_recorded_verdict_in_the_same_page_as_an_older_post(self):
        head = 'a' * 40
        verb = f'(codex) ship — item 692, round 2 at {head}'
        piece = {'id': 'p-fixture', 'topic': {'id': 't-request'}, 'freeze': {'head_commit': head},
                 'stage': {'stage_id': 'review', 'round': 2, 'entered_ms': 1000}}
        saved = dict(audit_copies.review(piece), instance='test', workspace='build', item=692, actor='auditor')
        view = Mock(side_effect=[
            {'instance_id': 'test', 'item': {'piece': piece}},
            {'instance_id': 'test', 'items': [
                {'sent_ms': 500, 'author_id': 'coder', 'body': 'Build request'},
                {'sent_ms': 1500, 'author_id': 'auditor', 'body': verb},
                {'sent_ms': None, 'author_id': 'coder', 'body': 'Message without a timestamp'}],
             'next_cursor': None}])
        self.assertTrue(audit_copies.settled(view, saved))

    def test_compaction_preserves_in_place_receipts_and_skips_checkouts(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder).resolve() / 'attempts'
            attempt = path / 'run'
            scratch = attempt / 'scratch'
            scratch.mkdir(parents=True)
            (attempt / 'land.exit').write_text('0\n')
            (scratch / 'timing.json').write_text('{}')
            (scratch / 'instance.sqlite3').write_text('data')
            (scratch / 'long.log').write_bytes(b'x' * 1_000_000)
            with patch('tools.landing.cleanup_released_work.host_work.has_open_files', return_value=False):
                self.assertEqual(compact_receipts(path, {}), 2)
                self.assertEqual(compact_receipts(path, {}), 0)
                self.assertTrue((attempt / 'land.exit').is_file())
                self.assertEqual([f.name for f in scratch.iterdir()], ['timing.json'])
                (scratch / '.git').touch()
                with self.assertRaisesRegex(ValueError, 'Git checkout'):
                    compact_receipts(path, {})
