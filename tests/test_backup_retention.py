from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from aim_next.backup import reading_bundle
from aim_next.recovery_io import encode
from tools.backup_retention import prune


DROP = Path(__file__).resolve().parents[1] / 'tools' / 'landing' / 'drop_premerge_backup.py'


def bundle(folder, name):
    path = folder / name
    path.mkdir(mode=0o700)
    manifest = path / 'manifest.json'
    manifest.write_bytes(encode({'v': 1, 'metadata': {}, 'database': {'size': 0, 'sha256': '0' * 64}, 'media': []}))
    manifest.chmod(0o600)
    return path


class Retention(unittest.TestCase):
    def test_newest_two_and_protected_backups_survive(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            backups = root / 'backups'
            backups.mkdir()
            old = bundle(backups, 'pre-deploy-20261203T120000')
            landing_source = bundle(backups, 'pre-merge-311-20261203T120100')
            reader_source = bundle(backups, 'pre-deploy-20261203T120200')
            prior = bundle(backups, 'pre-merge-312-20261203T120300')
            fresh = bundle(backups, 'pre-deploy-20261203T120400')
            unknown = bundle(backups, 'keep-the-operator-copy')
            alias = backups / 'pre-deploy-20261203T121000'
            alias.symlink_to(unknown, target_is_directory=True)
            work = root / 'work'
            landing = work / '311-land'
            landing.mkdir(parents=True)
            (landing / 'BACKUP-VERIFIED.json').write_text(json.dumps({'bundle_path': str(landing_source), 'verified': True}))

            with reading_bundle(reader_source):
                result = prune(backups, fresh, work)
            self.assertEqual(result['kept'], [fresh.name, prior.name])
            self.assertEqual(result['removed'], [old.name])
            self.assertIsInstance(result['free_bytes_before'], int)
            self.assertIsInstance(result['free_bytes_after'], int)
            skipped = {row['name']: row['reason'] for row in result['skipped']}
            self.assertEqual(skipped[reader_source.name], 'the bundle is in use')
            self.assertIn('unfinished landing', skipped[landing_source.name])
            self.assertIn(alias.name, skipped)
            self.assertIn(unknown.name, skipped)
            self.assertFalse(old.exists())
            self.assertTrue(alias.is_symlink() and unknown.is_dir())

            (landing / 'DEPLOY-END.json').write_text('{"exit":0}')
            result = prune(backups, fresh, work)
            self.assertEqual(set(result['removed']), {reader_source.name, landing_source.name})
            self.assertEqual({path.name for path in backups.iterdir()}, {prior.name, fresh.name, unknown.name, alias.name})

    def test_truncated_manifest_does_not_displace_a_completed_backup(self):
        with tempfile.TemporaryDirectory() as folder:
            backups = Path(folder).resolve()
            older = bundle(backups, 'pre-deploy-20261203T120000')
            failed = bundle(backups, 'pre-deploy-20261203T120100')
            fresh = bundle(backups, 'pre-deploy-20261203T120200')
            marker = failed / 'manifest.json'
            complete = marker.read_bytes()
            for incomplete in (b'', complete[:len(complete)//2], complete[:-1]):
                with self.subTest(incomplete=incomplete):
                    marker.write_bytes(incomplete)
                    result = prune(backups, fresh)
                    self.assertEqual(result['kept'], [fresh.name, older.name])
                    self.assertEqual(result['removed'], [])
                    self.assertIn({'name': failed.name, 'reason': 'completion manifest unavailable'}, result['skipped'])

    def test_pruning_requires_the_new_bundle_to_be_complete(self):
        with tempfile.TemporaryDirectory() as folder:
            backups = Path(folder).resolve()
            old = bundle(backups, 'pre-deploy-20261203T120000')
            bundle(backups, 'pre-deploy-20261203T120100')
            bundle(backups, 'pre-deploy-20261203T120200')
            incomplete = backups / 'pre-deploy-20261203T120300'
            incomplete.mkdir()
            self.assertEqual(prune(backups, incomplete)['removed'], [])
            self.assertTrue(old.exists())


class DropPremergeBackup(unittest.TestCase):
    def test_retention_may_already_have_removed_the_premerge_bundle(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            live, instance, landing, scratch = (root / name for name in ('live', 'instance', 'landing', 'scratch'))
            backups, deploy = instance / 'backups', landing / 'deploy'
            for directory in (live / 'aim_next', backups, deploy, scratch):
                directory.mkdir(parents=True)
            deploy_bundle = backups / 'pre-deploy-20261203T120200'
            premerge = backups / 'pre-merge-311-20261203T120100'
            deploy_bundle.mkdir()
            (deploy_bundle / 'verified-digest').write_text('checked fixture bundle')
            (live / 'aim_next' / '__init__.py').touch()
            (live / 'aim_next' / 'backup.py').write_text(
                'from pathlib import Path\n'
                'def inspect(bundle_path, *, expected_digest):\n'
                '    assert (Path(bundle_path) / "verified-digest").read_text() == expected_digest\n'
                '    return {"media": []}\n'
            )
            env = dict(os.environ, GIT_ALLOW_PROTOCOL='file')
            env.pop('THESEUS_INSTANCE', None)

            def git(*args):
                return subprocess.check_output(['git', '-C', str(live), '-c', 'user.name=Backup Fixture',
                                                '-c', 'user.email=fixture@example.invalid', *args],
                                               text=True, env=env).strip()

            def save(path, value):
                path.write_text(json.dumps(value))

            git('init', '-q')
            git('add', 'aim_next')
            git('commit', '-qm', 'Code that wrote the backup')
            git('commit', '-q', '--allow-empty', '-m', 'Release with backup retention')
            merge = git('rev-parse', 'HEAD')
            save(landing / 'TRAIN.json', {'merge_commit': merge})
            save(landing / 'BACKUP-VERIFIED.json', {'bundle_path': str(premerge)})
            save(deploy / '11-release.json', {'records': [{'commit': merge, 'release': 2}]})
            save(deploy / '12-release-branch.json', {'success': True})
            save(deploy / '04-backup.json', {'exit': 0, 'path': str(deploy_bundle), 'stdout': json.dumps({
                'bundle_path': str(deploy_bundle), 'bundle_digest': 'checked fixture bundle',
            })})
            config = root / 'landing.json'
            save(config, dict(
                live=str(live), instance=str(instance), scratch=str(scratch), seat='fixture', profile='unused',
                workspace='fixture', work=str(root), clone=str(live), worktrees=str(root), remote='fixture',
                repo='fixture/fixture', release_branch='release/test', coordinator=str(root), guard='fixture',
                ship=str(root), posts=str(root), cards_note='fixture', releases_topic='fixture', dossier_tells='fixture',
            ))
            env['THESEUS_LANDING_CONFIG'] = str(config)
            argv = [sys.executable, '-I', str(DROP), str(landing)]
            premerge.mkdir()
            # Even an explicit backup_root alias for the legacy layout must
            # go through the normal publication and hold checks.
            trains = root / 'deploy-trains.json'
            save(trains, dict(instance=str(instance), backup_root=str(backups)))
            deferred = subprocess.run(argv, capture_output=True, text=True, env=env)
            self.assertEqual(deferred.returncode, 2, deferred.stderr)
            self.assertIn('verified publication cleanup', deferred.stdout)
            self.assertTrue(premerge.is_dir())
            self.assertFalse((landing / 'PREMERGE-DROPPED.json').exists())
            trains.unlink()
            save(deploy / '13-backup-retention.json', {'kept': [premerge.name, deploy_bundle.name]})
            protected = subprocess.run(argv, check=True, capture_output=True, text=True, env=env)
            self.assertTrue(json.loads(protected.stdout)['retained'])
            self.assertTrue(premerge.is_dir())
            self.assertFalse((landing / 'PREMERGE-DROPPED.json').exists())
            premerge.rmdir()
            save(deploy / '13-backup-retention.json', {'kept': [deploy_bundle.name], 'removed': [premerge.name]})
            check = subprocess.run([*argv, '--check'], check=True, capture_output=True, text=True, env=env)
            self.assertTrue(json.loads(check.stdout)['already_absent'])
            receipt = landing / 'PREMERGE-DROPPED.json'
            self.assertFalse(receipt.exists())
            (deploy_bundle / 'verified-digest').unlink()
            deploy_bundle.rmdir()
            premerge.mkdir()
            refused = subprocess.run(argv, capture_output=True, text=True, env=env)
            self.assertNotEqual(refused.returncode, 0)
            self.assertTrue(premerge.is_dir())
            self.assertFalse(receipt.exists())
            premerge.rmdir()
            subprocess.run(argv, check=True, capture_output=True, text=True, env=env)
            result = json.loads(receipt.read_text())
            self.assertTrue(result['already_absent'])
            self.assertTrue(result['dropped_absent'])
            self.assertIsNone(result['deploy_inspected_with'])
            self.assertFalse(premerge.exists())
            replay = subprocess.run(argv, check=True, capture_output=True, text=True, env=env)
            self.assertEqual(json.loads(replay.stdout), result)
