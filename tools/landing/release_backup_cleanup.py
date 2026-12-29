"""Retire only backups named by verified, bound releases."""
from __future__ import annotations

from contextlib import ExitStack
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
from tempfile import NamedTemporaryFile
import time

from tools.landing import config
from tools.landing import released_evidence_archive as archive

DEPLOY_NAME = re.compile(r'pre-deploy-[0-9]{8}T[0-9]{6}')
DIGEST = re.compile(r'[0-9a-f]{64}')
ARCHIVE_AGE = 24 * 60 * 60


def read(path):
    if path.parent != path.parent.resolve():
        raise ValueError('The receipt directory must not use a symlink')
    with archive.regular_file(path) as source:
        return json.load(source)


def bundle(receipt, root, name):
    path = Path(receipt['bundle_path'])
    digest = receipt['bundle_digest']
    if path.parent != root or not name.fullmatch(path.name) or not DIGEST.fullmatch(digest):
        raise ValueError('The receipt does not name an owned backup bundle')
    return path, digest


def verified_publication(folder, row, instance_id):
    """Match the saved verification to the still-bound deployment record."""
    release = row['release']
    expected = {'instance_id': instance_id, 'release': release, 'commit': row['commit'], 'items': row['items']}
    if row.get('evidence') != str(folder / 'deploy'):
        return None
    for proof in sorted(folder.glob('publish-*/RELEASE-VERIFICATION.json'), reverse=True):
        try:
            verification = read(proof)
        except (OSError, ValueError):
            continue
        if not isinstance(verification, dict) or any(verification.get(key) != value for key, value in expected.items()):
            continue
        try:
            with archive.regular_file(proof.parent / 'published-release') as source:
                if source.read(32).strip() == str(release).encode():
                    return True
        except (OSError, ValueError):
            continue
    return False


def recorded_bundles(folder, row, root, legacy):
    receipt = read(folder / 'deploy' / '04-backup.json')
    deploy = json.loads(receipt['stdout'])
    if receipt['exit'] != 0 or receipt['path'] != deploy['bundle_path']:
        raise ValueError('The deployment has no completed rollback bundle')
    rollback = bundle(deploy, root, DEPLOY_NAME)
    try:
        premerge = read(folder / 'BACKUP-VERIFIED.json')
    except FileNotFoundError:
        return rollback, None
    if premerge.get('verified') is not True:
        raise ValueError('The pre-merge backup receipt is incomplete')
    name = re.compile(r'pre-merge-%d-[0-9]{8}T[0-9]{6}' % row['items'][0])
    # An interrupted landing may have taken its pre-merge backup before
    # the SSD was configured. Keep that receipt and its bundle where they are.
    if root != legacy and Path(premerge['bundle_path']).parent == legacy:
        bundle(premerge, legacy, name)
        return rollback, None
    return rollback, bundle(premerge, root, name)



def checked_manifest(path, digest):
    from aim_next import backup

    manifest, actual = backup.read_manifest(path, require_writer_record=True)
    if actual != digest:
        raise ValueError('The bundle manifest differs from the backup receipt')
    return manifest


def verify_rollback(path, digest):
    from aim_next import recovery_io

    # The backup was inspected on its writing release. Verify the bytes
    # again without opening an older SQLite schema with the current code.
    manifest = checked_manifest(path, digest)
    recovery_io.hash_file(path / 'data.sqlite3', expected=manifest['database'], code='BUNDLE_INVALID')
    recovery_io.checked(path / 'media', True, 'BUNDLE_INVALID')
    for row in manifest['media']:
        if not re.fullmatch(r'[a-zA-Z0-9_-]{1,200}', row['name']):
            raise ValueError('The backup has an invalid media filename')
        recovery_io.hash_file(path / 'media' / row['name'],
                              expected={key: row[key] for key in ('size', 'sha256')}, code='BUNDLE_INVALID')


def retire_backups(settings, specs, releases, instance_id, *, worktrees=None):
    instance = Path(settings['instance']).resolve()
    backup_root = config.backup_setting(settings)
    result = {'rollback': None, 'removed': [], 'archived': [], 'expired': [], 'retained': []}
    if backup_root is None and not instance.is_dir():
        return result
    try:
        root = config.backup_directory(instance, backup_root)
    except config.BackupMountUnavailable as error:
        result.update(warnings=[str(error)], reclaimed_bytes=0)
        result['retained'].append({'path': backup_root, 'reason': str(error)})
        return result
    if root.is_symlink() or not root.is_dir():
        if backup_root is not None:
            result.update(warnings=['Configured backup directory unavailable'], reclaimed_bytes=0)
        return result
    setting = settings.get('archive_root')
    overflow = archive.available_root(setting) if setting else None
    if overflow is not None and (instance in overflow.parents or overflow == instance or overflow in instance.parents):
        raise ValueError('Backup overflow overlaps the instance backups')
    namespace = Path('release-backups') / hashlib.sha256(instance_id.encode()).hexdigest()
    if overflow is not None:
        destination = overflow / namespace
        if destination == root or destination in root.parents or root in destination.parents:
            raise ValueError('Backup overflow overlaps the active backup directory')
    lock = os.open(root / '.release-retention.lock', os.O_CREAT | os.O_NOFOLLOW | os.O_WRONLY, 0o600)
    with os.fdopen(lock, 'wb') as mutex:
        fcntl.flock(mutex, fcntl.LOCK_EX)
        if backup_root is not None:
            from tools.landing import ssd_backup_retention
            return ssd_backup_retention.sweep(settings, root, releases, instance_id, worktrees,
                                              overflow, namespace, result)
        return retire_locked(root, overflow, bool(setting), namespace, specs, releases, instance_id, result,
                             legacy=instance / 'backups', keep_count=1)


def keep_manifest(folder, path):
    target = folder / 'PREMERGE-MANIFEST.json'
    data = (path / 'manifest.json').read_bytes()
    if target.exists() or target.is_symlink():
        with archive.regular_file(target) as stored:
            if stored.read() != data:
                raise ValueError('The retained pre-merge manifest differs from the source')
    else:
        with NamedTemporaryFile(dir=folder) as staged:
            staged.write(data)
            staged.flush()
            os.fsync(staged.fileno())
            os.link(staged.name, target)
    archive.sync_directory(folder)


def remove_recorded(path, digest, before_remove):
    from tools.backup_retention import exclusive_bundle

    info = path.lstat()
    with exclusive_bundle(path, (info.st_dev, info.st_ino)):
        checked_manifest(path, digest)
        before_remove()
        shutil.rmtree(path)


def retire_locked(root, overflow, overflow_configured, namespace, specs, releases, instance_id, result, *,
                  legacy, keep_count):
    from aim_next import backup

    records = []
    for folder, spec in specs:
        row = releases.get(spec.get('release'))
        if row is None or row['items'] != spec.get('items'):
            continue
        try:
            if verified_publication(folder, row, instance_id):
                records.append((row["release"], folder, *recorded_bundles(folder, row, root, legacy)))
        except (OSError, ValueError, KeyError, TypeError) as error:
            result['retained'].append({'path': str(folder), 'reason': str(error)})

    # The release number is assigned by the bound board. Local backup
    # filenames can move backwards after a clock correction.
    candidates = sorted(((number, *bundle) for number, _, bundle, _ in records),
                        key=lambda entry: entry[0], reverse=True)
    with ExitStack() as retained:
        keepers = []
        for number, path, digest in candidates:
            if not path.exists() and not path.is_symlink():
                continue
            try:
                with ExitStack() as candidate:
                    candidate.enter_context(backup.reading_bundle(path))
                    verify_rollback(path, digest)
                    retained.enter_context(candidate.pop_all())
            except (backup.RecoveryError, OSError, ValueError, KeyError, TypeError) as error:
                result['retained'].append({'path': str(path), 'reason': str(error)})
                continue
            keepers.append((number, path))
            if len(keepers) == keep_count:
                break
        if not keepers:
            return result
        rollback_release, rollback = keepers[0]
        result['rollback'] = str(rollback)
        oldest_keeper = keepers[-1][0]

        for number, folder, _, premerge in records:
            if premerge is None or number > rollback_release:
                continue
            path, digest = premerge
            if not path.exists() and not path.is_symlink():
                continue
            try:
                remove_recorded(path, digest, lambda: keep_manifest(folder, path))
                result['removed'].append(str(path))
            except (backup.RecoveryError, OSError, ValueError) as error:
                result['retained'].append({'path': str(path), 'reason': str(error)})
        for number, path, digest in candidates:
            if number >= oldest_keeper or (not path.exists() and not path.is_symlink()):
                continue
            if overflow_configured and overflow is None:
                result['retained'].append({'path': str(path), 'reason': 'Backup overflow is unavailable'})
                continue
            try:
                if overflow is None:
                    remove_recorded(path, digest, lambda: None)
                    result['removed'].append(str(path))
                else:
                    relative = namespace / path.name
                    remove_recorded(path, digest, lambda: archive.archive(path, overflow, relative, private=True))
                    result['archived'].append(str(overflow / relative))
            except (backup.RecoveryError, OSError, ValueError) as error:
                result['retained'].append({'path': str(path), 'reason': str(error)})
        if overflow is not None:
            expire_archived(root, overflow / namespace, {path.name for _, path, _ in candidates}, result)
    return result


def expire_archived(root, directory, names, result):
    from tools.backup_retention import exclusive_bundle

    if not directory.is_dir() or directory != directory.resolve():
        return
    cutoff = time.time() - ARCHIVE_AGE
    for destination in directory.iterdir():
        source = root / destination.name
        if (destination.name not in names or destination != destination.resolve()
                or source.exists() or source.is_symlink()):
            continue
        try:
            with archive.regular_file(destination / 'SHA256.json') as receipt:
                if os.fstat(receipt.fileno()).st_mtime > cutoff:
                    continue
            with archive.regular_file(destination / 'SOURCE') as receipt:
                if receipt.read(4096) != os.fsencode(source):
                    continue
            payload = destination / 'evidence'
            info = payload.lstat()
            with exclusive_bundle(payload, (info.st_dev, info.st_ino)):
                shutil.rmtree(destination)
            result['expired'].append(str(destination))
        except (OSError, ValueError) as error:
            result['retained'].append({'path': str(destination), 'reason': str(error)})
