from __future__ import annotations

from contextlib import contextmanager
import datetime
import fcntl
import json
import os
import re
import shutil
import stat
from pathlib import Path

from aim_next import backup


BUNDLE_NAME = re.compile(r'[a-z][a-z0-9-]*-(\d{8}T\d{6})')
LANDING_NAME = re.compile(r'[1-9][0-9]*(?:-[1-9][0-9]*)?-land')


def _free_bytes(folder):
    volume = os.statvfs(folder)
    return volume.f_bavail * volume.f_frsize


def _timestamp(name):
    match = BUNDLE_NAME.fullmatch(name)
    if match:
        try:
            return datetime.datetime.strptime(match[1], '%Y%m%dT%H%M%S')
        except ValueError:
            pass
    return None


def _landing_bundles(work, backups):
    protected = set()
    for folder in work.iterdir():
        if not LANDING_NAME.fullmatch(folder.name) or folder.is_symlink() or not folder.is_dir():
            continue
        verified = folder / 'BACKUP-VERIFIED.json'
        if not verified.exists():
            continue
        deploy_end = folder / 'DEPLOY-END.json'
        if deploy_end.exists() and json.loads(deploy_end.read_text()).get('exit') == 0:
            continue
        path = Path(json.loads(verified.read_text())['bundle_path'])
        if path.parent == backups:
            protected.add(path)
    return protected


@contextmanager
def exclusive_bundle(path, identity):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        for entry in (os.fstat(fd), path.lstat()):
            if (entry.st_dev, entry.st_ino) != identity:
                raise OSError('the bundle directory changed during the retention pass')
        yield
    finally:
        os.close(fd)


def _remove(path, identity):
    with exclusive_bundle(path, identity):
        shutil.rmtree(path)


def _has_completion_record(path):
    try:
        backup.read_manifest(path, require_writer_record=True)
    except (backup.RecoveryError, OSError, ValueError, RecursionError):
        return False
    return True


def prune(backups, fresh, landing_work=None, *, deploy_only=False):
    """Keep the newest two completed bundles and report protected or unexpected entries."""
    backups, fresh = Path(backups), Path(fresh)
    result = {'kept': [], 'removed': [], 'skipped': [], 'free_bytes_before': None, 'free_bytes_after': None}
    if backups.is_symlink() or not backups.is_dir() or fresh.parent != backups or fresh.is_symlink() or not fresh.is_dir():
        result['reason'] = 'The fresh backup and its containing directory did not resolve to ordinary folders.'
        return result

    if not _has_completion_record(fresh):
        result['reason'] = 'The fresh backup has no complete manifest.'
        return result
    result['free_bytes_before'] = _free_bytes(backups)
    protected = _landing_bundles(Path(landing_work), backups) if landing_work is not None else set()
    candidates = []
    for path in backups.iterdir():
        info = path.lstat()
        stamp = _timestamp(path.name)
        if stamp is None or not stat.S_ISDIR(info.st_mode):
            result['skipped'].append({'name': path.name, 'reason': 'unexpected name or file type'})
        elif not _has_completion_record(path):
            result['skipped'].append({'name': path.name, 'reason': 'completion manifest unavailable'})
        else:
            candidates.append((stamp, path.name, path, (info.st_dev, info.st_ino)))
    candidates.sort(reverse=True)
    eligible = (name for _, name, _, _ in candidates if not deploy_only or name.startswith('pre-deploy-'))
    keep = set()
    for name in eligible:
        keep.add(name)
        if len(keep) == 2:
            break
    for _stamp, name, path, identity in candidates:
        if name in keep or path == fresh:
            result['kept'].append(name)
        elif path in protected or (landing_work is None and name.startswith('pre-merge-')):
            result['skipped'].append({'name': name, 'reason': 'an unfinished landing can still need this backup'})
        else:
            try:
                _remove(path, identity)
            except BlockingIOError:
                result['skipped'].append({'name': name, 'reason': 'the bundle is in use'})
            except OSError as error:
                result['skipped'].append({'name': name, 'reason': str(error)})
            else:
                result['removed'].append(name)
    try:
        result['free_bytes_after'] = _free_bytes(backups)
    except OSError as error:
        result['free_bytes_error'] = str(error)
    return result
