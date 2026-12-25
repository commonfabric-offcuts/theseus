from __future__ import annotations

"""Retire old hosted rollouts. Only the guarded runner may remove an original."""

from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import stat
import tempfile
import threading
import time

from . import delivery, host_work, route_pins
from .hosted_recovery import ROLLOUT_AGE_MS


ROLLOUT = re.compile(r'rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-([0-9a-f-]{36})\.jsonl')
RETRY_SECONDS = 3600


def configured(instance):
    # The pinned runtime contains aim_next, not the landing kit. Use its
    # explicit instance selection and never fall back to another installation.
    try:
        home = Path(pwd.getpwuid(os.getuid()).pw_dir)
        source = Path(os.environ.get('THESEUS_LANDING_CONFIG') or home / '.config/theseus/landing.json')
        settings = json.loads(source.read_text(), object_pairs_hook=route_pins._unique)
        selected = [path for path in (settings.get('instance'), os.environ.get('THESEUS_INSTANCE'))
                    if path is not None]
        root = Path(settings['archive_root'])
        instance = instance.resolve(strict=True)
        if (selected and all(Path(path).is_absolute() and Path(path).resolve(strict=True) == instance for path in selected)
                and Path('/Volumes') in root.parents and '..' not in root.parts):
            return Archive(root)
    except (OSError, ValueError, TypeError, KeyError, AttributeError, RuntimeError):
        pass
    return None


def mounted(root):
    mount = Path('/Volumes') / root.relative_to('/Volumes').parts[0]
    return (os.path.ismount(mount) and root.is_dir() and root.resolve(strict=True) == root
            and root.stat().st_dev == mount.stat().st_dev)


def _stamp(info):
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_nlink != 1:
        raise ValueError('Not a private regular file')
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def _unchanged(path, stamp):
    return path.resolve(strict=True) == path and _stamp(path.lstat()) == stamp


def _rollouts(folder, depth=0):
    # Only descend YYYY/MM/DD. Filter leaf names before any file stat/open.
    with os.scandir(folder) as entries:
        for entry in entries:
            if depth == 3:
                match = ROLLOUT.fullmatch(entry.name)
                if match:
                    yield match[1], Path(entry.path)
            elif (len(entry.name) == (4 if depth == 0 else 2) and entry.name.isdigit()
                  and entry.is_dir(follow_symlinks=False)):
                yield from _rollouts(entry.path, depth + 1)


def _digest(stream, output=None, *, stopping):
    checksum = hashlib.sha256()
    while not stopping.is_set():
        block = stream.read(1024 * 1024)
        if not block:
            return checksum.hexdigest()
        checksum.update(block)
        if output is not None:
            output.write(block)
    raise InterruptedError()


def _open(path):
    return os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb')


@dataclass(frozen=True)
class VerifiedCopy:
    candidate: dict
    source: Path
    original: tuple
    archive: Path
    saved: tuple
    checksum: str
    reclaimed: int

    def intact(self, root):
        try:
            return (mounted(root) and _unchanged(self.archive, self.saved)
                    and _unchanged(self.source, self.original))
        except (OSError, RuntimeError, ValueError):
            return False


def _copy(root, candidate, path, stopping):
    info = path.lstat()
    original = _stamp(info)
    if (time.time_ns() - info.st_mtime_ns < ROLLOUT_AGE_MS * 1000000
            or not _unchanged(path, original) or host_work.has_open_files(path)):
        return None
    with _open(path) as source:
        if _stamp(os.fstat(source.fileno())) != original:
            return None
        header = json.loads(source.readline(8 * 1024 * 1024), object_pairs_hook=route_pins._unique)
        if header['type'] != 'session_meta' or header['payload']['id'] != candidate['thread']:
            return None
        source.seek(0)
        if stopping.is_set() or not mounted(root):
            return None
        folder = root
        for name in ('codex-rollouts', hashlib.sha256(os.fsencode(candidate['home'])).hexdigest()):
            folder = folder / name
            folder.mkdir(mode=0o700, exist_ok=True)
            directory = folder.lstat()
            if (not stat.S_ISDIR(directory.st_mode) or directory.st_uid != os.getuid()
                    or directory.st_mode & 0o077 or directory.st_dev != root.stat().st_dev):
                return None
        target = folder / path.name
        if target.exists():
            checksum = _digest(source, stopping=stopping)
        else:
            with tempfile.NamedTemporaryFile(dir=folder) as temporary:
                checksum = _digest(source, temporary, stopping=stopping)
                temporary.flush()
                os.fsync(temporary.fileno())
                if not _unchanged(path, original) or not mounted(root) or stopping.is_set():
                    return None
                # Atomic publication without overwriting a concurrent copy.
                os.link(temporary.name, target)
        if _stamp(os.fstat(source.fileno())) != original:
            return None
    saved = _stamp(target.lstat())
    with _open(target) as archive:
        if (saved[2] != info.st_size or saved != _stamp(os.fstat(archive.fileno()))
                or _digest(archive, stopping=stopping) != checksum or not _unchanged(target, saved)):
            return None
    directory_fd = os.open(folder, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(directory_fd)
    finally:
        os.close(directory_fd)
    return VerifiedCopy(candidate, path, original, target, saved, checksum, info.st_blocks * 512)


class Archive:
    """One background copy at a time. Restart discards permission to unlink."""

    def __init__(self, root):
        self.root = root
        self.stopping = threading.Event()
        self.worker = self.result = None
        self.after = ''
        self.due = 0

    def close(self):
        # Let the temporary file context unwind, even just after os.link.
        # A stuck drive must not hold runner shutdown indefinitely.
        self.stopping.set()
        if self.worker:
            self.worker.join(timeout=2)

    def _prepare(self, candidates):
        try:
            if not mounted(self.root):
                return
        except (OSError, RuntimeError, ValueError):
            return
        matches = {}
        for home in {row['home'] for row in candidates}:
            allowed = {row['thread'] for row in candidates if row['home'] == home}
            try:
                sessions = Path(home) / 'sessions'
                if (not sessions.is_dir() or sessions.resolve(strict=True) != sessions
                        or self.root == sessions or sessions in self.root.parents or self.root in sessions.parents):
                    continue
                found = {}
                for thread, path in _rollouts(sessions):
                    if self.stopping.is_set():
                        return
                    if thread in allowed:
                        # Ambiguous duplicates stay in place.
                        found[home, thread] = path if (home, thread) not in found else None
                matches.update(found)
            except (OSError, RuntimeError):
                continue
        for candidate in candidates:
            if self.stopping.is_set():
                return
            path = matches.get((candidate['home'], candidate['thread']))
            if path is None:
                continue
            try:
                self.result = _copy(self.root, candidate, path, self.stopping)
                if self.result:
                    return
            except (OSError, RuntimeError, ValueError, TypeError, KeyError):
                # A bad rollout must not prevent other seats from archiving.
                continue

    def _retire(self, copy, core, host):
        thread = copy.candidate['thread']
        if thread in host.threads or not copy.intact(self.root):
            return
        # Only Core can reserve the thread. A later assessment cannot
        # attach between this commit and removal, even across a restart.
        decision = core('reserve_hosted_rollout', copy.candidate, copy.checksum)
        if decision['status'] != 'reserved' or not copy.intact(self.root):
            return
        if (self.stopping.is_set() or thread in host.threads
                or delivery._now_ms() >= decision['lease_until_ms']):
            return
        try:
            copy.source.unlink()
            host.log.write('rollout_archived', thread=thread, source=str(copy.source),
                           archive=str(copy.archive), sha256=copy.checksum, bytes=copy.original[2],
                           bytes_reclaimed=copy.reclaimed)
        except (OSError, RuntimeError, ValueError):
            pass

    def tick(self, now, core, host):
        if self.stopping.is_set() or now < self.due or (self.worker and self.worker.is_alive()):
            return
        if self.worker is not None:
            self.worker = None
            copy, self.result = self.result, None
            if copy is not None:
                self.after = copy.candidate['key']
                self._retire(copy, core, host)
            if not self.after:
                self.due = now + RETRY_SECONDS
            return
        page = core('hosted_rollout_page', self.after)
        if page['status'] != 'ok':
            return
        self.after = page['after']
        eligible = [row for row in page['candidates'] if row['thread'] not in host.threads]
        if eligible:
            self.worker = threading.Thread(target=self._prepare, args=(eligible,), daemon=True)
            try:
                self.worker.start()
                return
            except RuntimeError:
                self.worker = None
        if not self.after:
            self.due = now + RETRY_SECONDS
