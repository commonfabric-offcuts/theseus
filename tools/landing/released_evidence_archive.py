"""Copy expired landing evidence to a verified archive before local retirement."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import shutil
import stat


def available_root(setting):
    root = Path(setting)
    if not root.is_absolute() or root != root.resolve() or root == Path(root.anchor):
        raise ValueError('The archive root must be an absolute directory without symlinks')
    volumes = Path('/Volumes')
    if volumes in root.parents:
        mount = volumes / root.relative_to(volumes).parts[0]
        if not os.path.ismount(mount):
            return None
    elif not root.is_dir():
        return None
    if root.exists() and not root.is_dir():
        raise ValueError('The archive root must be a directory')
    return root


def regular_file(path):
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    source = os.fdopen(descriptor, 'rb')
    if not stat.S_ISREG(os.fstat(descriptor).st_mode):
        source.close()
        raise ValueError('Expected a regular evidence file: %s' % path)
    return source


def file_digest(path):
    digest = hashlib.sha256()
    with regular_file(path) as source:
        for block in iter(lambda: source.read(1024 * 1024), b''):
            digest.update(block)
    return digest.hexdigest()


def manifest(root):
    """Include directories so an empty or missing directory is detectable."""
    entries = {}

    def visit(directory):
        if not stat.S_ISDIR(directory.lstat().st_mode):
            raise ValueError('Expected a real evidence directory: %s' % directory)
        for path in sorted(directory.iterdir()):
            name = path.relative_to(root).as_posix()
            mode = path.lstat().st_mode
            if stat.S_ISDIR(mode):
                entries[name] = None
                visit(path)
            elif stat.S_ISREG(mode):
                entries[name] = file_digest(path)
            elif stat.S_ISLNK(mode):
                entries[name] = {'link': os.readlink(path)}
            else:
                raise ValueError('Evidence contains a special file: %s' % path)

    visit(root)
    return entries


def sync_directory(path):
    descriptor = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def write_archive(source, destination, entries, *, private=False):
    # The cleanup ledger serializes these copies. A retry can discard only
    # the unfinished stage for this exact source and destination.
    staged = destination.with_name('.archive-incomplete-' + destination.name)
    owner = staged / 'SOURCE'
    if staged.is_symlink():
        raise ValueError('Archive staging must not be a symlink')
    if staged.exists():
        children = list(staged.iterdir())
        if children:
            with regular_file(owner) as previous:
                recorded = previous.read().decode()
                if recorded != str(source) and (children != [owner] or not str(source).startswith(recorded)):
                    raise ValueError('Archive staging belongs to a different source')
        shutil.rmtree(staged)
    staged.mkdir(mode=0o700)
    try:
        with owner.open('x', encoding='utf-8') as receipt:
            receipt.write(str(source))
            receipt.flush()
            os.fsync(receipt.fileno())
        payload = staged / 'evidence'
        payload.mkdir(mode=0o700 if private else 0o777)
        for name, digest in entries.items():
            target = payload / name
            if digest is None:
                target.mkdir(mode=0o700 if private else 0o777)
            elif isinstance(digest, dict):
                target.symlink_to(digest['link'])
            else:
                with regular_file(source / name) as original, target.open('xb') as copy:
                    if private:
                        os.fchmod(copy.fileno(), 0o600)
                    shutil.copyfileobj(original, copy)
                    copy.flush()
                    os.fsync(copy.fileno())
        if manifest(payload) != entries or manifest(source) != entries:
            raise ValueError('Evidence changed or the archived copy failed its checksum')
        with (staged / 'SHA256.json').open('x', encoding='utf-8') as receipt:
            json.dump(entries, receipt, sort_keys=True, indent=2)
            receipt.write('\n')
            receipt.flush()
            os.fsync(receipt.fileno())
        for name in reversed(list(entries)):
            if entries[name] is None:
                sync_directory(payload / name)
        sync_directory(payload)
        sync_directory(staged)
        staged.rename(destination)
    finally:
        if staged.exists():
            shutil.rmtree(staged)


def archive(source, root, relative, *, private=False):
    """Read back the published copy. A partially retired source can be retried."""
    entries = manifest(source)
    if private and any(isinstance(entry, dict) for entry in entries.values()):
        raise ValueError('A private backup archive cannot contain symlinks')
    destination = root / relative
    if destination != destination.resolve() or root not in destination.parents:
        raise ValueError('The archive destination must stay inside its root without symlinks')
    destination.parent.mkdir(parents=True, exist_ok=True)
    if not destination.exists():
        write_archive(source, destination, entries, private=private)
    with regular_file(destination / 'SHA256.json') as receipt:
        recorded = json.load(receipt)
    if (manifest(destination / 'evidence') != recorded
            or any(name not in recorded or recorded[name] != digest for name, digest in entries.items())):
        raise ValueError('The archive contents do not match the recorded and remaining source evidence')
    for directory in destination.parents:
        sync_directory(directory)
        if directory == root:
            break
    if manifest(source) != entries:
        raise ValueError('The source evidence changed while its archive was being verified')
    return destination
