"""Make room for a backup before the landing writes it or stops Live."""
from __future__ import annotations

import argparse
from itertools import chain
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from aim_next import host_work, recovery_io
from tools.landing import config

TARGET = 50_000_000_000
MINIMUM = 47_000_000_000


class InsufficientSpace(ValueError):
    def __init__(self, reading):
        self.reading = reading
        super().__init__('Backup disk guard: ' + json.dumps(reading, sort_keys=True))


def allocated(path):
    if path.is_symlink() or not path.exists():
        return 0
    try:
        result = subprocess.run(['/usr/bin/du', '-skx', str(path)], capture_output=True, timeout=15, check=True)
        return int(result.stdout.split(None, 1)[0]) * 1024
    except (OSError, ValueError, IndexError, subprocess.SubprocessError):
        return None


def largest_folders(instance, settings, volume, database):
    paths = [instance / 'backups', database.with_name(database.name + '.media'), database,
             host_work.temp_scope(instance)[0], Path('/private/tmp')]
    if settings:
        paths.append(Path(settings.get('cleanup_root') or settings['work']))
    device = volume.stat().st_dev
    sizes = {}
    for path in paths:
        try:
            if not path.is_symlink() and path.stat().st_dev == device:
                sizes[str(path)] = allocated(path)
        except OSError:
            continue
    return dict(sorted(sizes.items(), key=lambda item: item[1] or 0, reverse=True))


def clone_available(source, volume):
    try:
        if source.stat().st_dev != volume.stat().st_dev:
            return False
        with recovery_io.opened(source, code='BUNDLE_INVALID') as descriptor:
            with tempfile.TemporaryDirectory(prefix='.backup-clone-probe-', dir=volume) as scratch:
                return recovery_io._clone_file(descriptor, Path(scratch) / 'sample')
    except (OSError, recovery_io.RecoveryError):
        return False


def expected_bytes(db, volume):
    # Charge a full database and WAL. A successful clone probe on this
    # destination allows media's shared APFS blocks to be excluded.
    bytes_needed = 0
    for path in (db, db.with_name(db.name + '-wal')):
        try:
            bytes_needed += path.stat().st_size
        except FileNotFoundError:
            pass
    media = db.with_name(db.name + '.media')
    if media.is_dir() and not media.is_symlink():
        with os.scandir(media) as entries:
            files = (entry for entry in entries if entry.is_file(follow_symlinks=False))
            first = next(files, None)
            if first is not None and not clone_available(Path(first.path), volume):
                for entry in chain((first,), files):
                    try:
                        bytes_needed += entry.stat(follow_symlinks=False).st_size
                    except FileNotFoundError:
                        continue
    return bytes_needed


def landing_settings(instance):
    if not config.path().is_file():
        return None
    settings = config.load()
    return settings if Path(settings['instance']).resolve() == instance else None


def guard(instance, *, settings=None, database=None):
    instance = Path(instance).resolve(strict=True)
    folder = instance / 'backups'
    if folder.is_symlink():
        raise ValueError('The backup directory must not be a symlink')
    volume = folder if folder.is_dir() else instance
    database = database or instance / 'data.sqlite3'
    cost = expected_bytes(database, volume)
    first = shutil.disk_usage(volume).free
    result = {'free_before': first, 'estimated_backup_bytes': cost, 'projected_free': first - cost}
    if result['projected_free'] >= TARGET:
        return result
    try:
        if settings is None:
            settings = landing_settings(instance)
        if settings:
            from tools.landing import cleanup_released_work
            result['cleanup'] = cleanup_released_work.prune_before_backup(settings)
        else:
            result['cleanup'] = {'test_temp': host_work.sweep_test_temp(instance)}
    except (OSError, ValueError, RuntimeError, SystemExit, subprocess.SubprocessError) as error:
        result['cleanup_error'] = str(error)
    free = shutil.disk_usage(volume).free
    result.update(free_after=free, projected_free=free - cost)
    if result['projected_free'] < MINIMUM:
        result['largest_folders_bytes'] = largest_folders(instance, settings, volume, database)
        raise InsufficientSpace(result)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('instance', type=Path)
    parser.add_argument('database', type=Path)
    parser.add_argument('receipt', type=Path)
    args = parser.parse_args()
    try:
        reading = guard(args.instance, database=args.database)
    except InsufficientSpace as error:
        args.receipt.write_text(json.dumps(error.reading, indent=2) + '\n')
        parser.exit(2, str(error) + '\n')
    args.receipt.write_text(json.dumps(reading, indent=2) + '\n')


if __name__ == '__main__':
    main()
