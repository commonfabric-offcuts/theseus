from __future__ import annotations

"""Best-effort retention for the private exports made by tools/runner_runtime.py."""

from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import threading

SHA = re.compile('[0-9a-f]{40}')
REQUIRED = {'aim_next/store.py', 'bin/aim-next-runner', 'tools/runner_runtime.py'}
KEEP = 10
PLAN_LIMIT = 128
RETIRED = re.compile(r'([0-9a-f]{40})\.retiring-([0-9a-f]{64})')


def pinned(instance):
    root = Path(__file__).parents[1]
    return root.parent == instance / 'runner-sources' and bool(SHA.fullmatch(root.name))


def _references(paths):
    return {part.lower() for path in paths for part in Path(path).parts if SHA.fullmatch(part.lower())}


def seat_pins(db, directory):
    """Once, with the first owned schedule. A launch plan can predate its files."""
    try:
        # Include refused seats too. A retry or retirement can still use the
        # immutable plan without another setup step. Bound the scan itself.
        pins, seats = set(), []
        rows = db.execute("SELECT id, plan FROM hosted_seats INDEXED BY hosted_seats_active "
                          "WHERE end_state IS NOT 'ended' LIMIT ?", (PLAN_LIMIT + 1,))
        for index, (identity, plan) in enumerate(rows):
            if index == PLAN_LIMIT:
                return None
            if plan is None:
                continue
            record = json.loads(plan)
            if record['config'] != str(directory / 'seats' / identity / 'route.json'):
                return None  # Host directory changed. The old plan is still authoritative.
            pins.update(_references(record[key] for key in
                                    ('cli', 'codex_executable', 'profile', 'config', 'cwd', 'codex_home')))
            seats.append(identity)
        return {'revisions': sorted(pins), 'seats': seats}
    except Exception:
        # Uncertain references veto cleanup, never an otherwise valid wake.
        return None


def _connector_paths(servers):
    values = set()
    for server in (servers or {}).values():
        if 'command' not in server:
            continue
        values.add(server['command'])
        args = server['args']
        for index, value in enumerate(args):
            # Bare words are usually flags or data. A named CLI operand
            # needs a definite path even when it contains no slash.
            if value == '--cli' and (index + 1 == len(args) or not os.path.isabs(args[index + 1])):
                raise ValueError('unresolved connector CLI')
            values.add(value)
    return values


def _connector_pins(values):
    # Resolve on the worker, before any removals. Connector arguments can
    # name a CLI via an alias outside the exports, including --cli=/path
    # and env CLI=/path. An absolute filename may itself contain '='.
    pins = _references(values)
    for value in values:
        key, separator, operand = value.partition('=')
        name = operand if separator and '/' not in key else value
        path = Path(name)
        if path.is_absolute():
            pins.update(_references([path.resolve(strict=True)]))
        elif (separator and key in ('--cli', 'CLI')) or ('/' in name and '://' not in name):
            raise ValueError('unresolved relative connector path')
    return pins


def _managed_connectors(directory, identities):
    # A ready route may have operator-installed connectors before SeatHost
    # adopts it. Read only its launch configuration, never the seat profile.
    paths = set()
    for identity in identities:
        if not re.fullmatch('seat-[0-9a-f]{32}', identity):
            raise ValueError('invalid seat')
        path = directory / 'seats' / identity
        if path.resolve() != path:
            raise ValueError('invalid seat path')
        try:
            with _directory(path) as seat:
                route = json.loads(_file(seat, 'route.json')[0])
                paths.update(_connector_paths(route.get('mcp_servers')))
        except FileNotFoundError:
            continue  # New launches have a plan before their route exists.
    return paths


def start(loop, pins):
    """Copy startup references on the owner thread. The worker never touches Core."""
    if pins is None:
        return
    try:
        root = Path(__file__).parents[1]
        paths = [loop.executable, *loop.routes.values()]
        protected = set(pins['revisions'])
        connectors = set()
        for thread in loop.host.threads.values():
            config = thread.config
            connectors.update(_connector_paths(config.mcp_servers))
            paths.extend((config.cli, config.codex_executable, config.profile_path, config.config_path,
                          config.cwd, config.destination['codex_home'], *config.writable_roots))
        protected.update(_references(paths))
        managed = (loop.seats.directory, pins['seats']) if pins['seats'] else None
        threading.Thread(target=prune, args=(root, loop.live_revision, protected, managed, connectors),
                         name='runner-source-retention', daemon=True).start()
    except Exception:
        return


@contextmanager
def _directory(name, parent=None):
    fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
    try:
        info = os.fstat(fd)
        if info.st_uid != os.getuid() or info.st_mode & 0o022:
            raise ValueError('not a private runner directory')
        yield fd
    finally:
        os.close(fd)


def _file(folder, name):
    info = os.stat(name, dir_fd=folder, follow_symlinks=False)
    if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.getuid()
            or info.st_mode & 0o022 or info.st_size > 32 * 1024 * 1024):
        raise ValueError('unexpected runner file')
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=folder)
    with os.fdopen(fd, 'rb') as stream:
        if not os.path.samestat(info, os.fstat(fd)):
            raise ValueError('unexpected runner file')
        return stream.read(), info


def _snapshot(folder, root, digest=None):
    marker, info = _file(folder, 'source.json')
    actual = hashlib.sha256(marker).hexdigest()
    if digest and actual != digest:
        return None
    record = json.loads(marker)
    files = record['files']
    if (set(record) != {'v', 'revision', 'root', 'schema', 'files'}
            or type(record['v']) is not int or record['v'] != 1 or record['revision'] != root.name
            or record['root'] != str(root) or not isinstance(record['schema'], str)
            or not record['schema'].isdigit() or not isinstance(files, dict) or not REQUIRED <= files.keys()):
        return None
    # Match the complete exported tree. Never recurse into an unknown directory
    # or use a manifest string as a path to remove.
    parents = {str(parent) for path in files for parent in Path(path).parents}
    device = os.fstat(folder).st_dev
    inventory = {'source.json': info}
    for path, dirs, names, current in os.fwalk('.', dir_fd=folder):
        for name in dirs:
            info = os.stat(name, dir_fd=current, follow_symlinks=False)
            key = str(Path(path) / name)
            if (key not in parents or not stat.S_ISDIR(info.st_mode)
                    or info.st_dev != device or info.st_uid != os.getuid() or info.st_mode & 0o022):
                return None
            inventory[key] = info
        for name in names:
            key = str(Path(path) / name)
            if key == 'source.json':
                continue
            if key not in files or not (key.startswith(('bin/', 'aim_next/')) or key == 'tools/runner_runtime.py'):
                return None
            data, info = _file(current, name)
            if files[key] != {'executable': bool(info.st_mode & 0o111), 'sha256': hashlib.sha256(data).hexdigest(),
                              'oid': hashlib.sha1(b'blob %d\0' % len(data) + data).hexdigest()}:
                return None
            inventory[key] = info
    if not digest and (inventory.keys() - parents - {'source.json'}) != files.keys():
        return None
    return inventory, actual


def _remove(parent, folder, revision, inventory, digest):
    # Move the complete export out of the launch namespace before unlinking
    # anything. A stopped worker cannot leave a partial export at a valid SHA.
    retired = revision
    if SHA.fullmatch(revision):
        retired = revision + '.retiring-' + digest
        # Even an empty foreign directory must not be replaced by rename.
        try:
            os.stat(retired, dir_fd=parent, follow_symlinks=False)
        except FileNotFoundError:
            os.rename(revision, retired, src_dir_fd=parent, dst_dir_fd=parent)
        else:
            return
    if not os.path.samestat(os.fstat(folder), os.stat(retired, dir_fd=parent, follow_symlinks=False)):
        return
    for path, dirs, names, current in os.fwalk('.', topdown=False, dir_fd=folder):
        for name in names + dirs:
            key = str(Path(path) / name)
            if key == 'source.json':
                continue
            expected = inventory[key]
            actual = os.stat(name, dir_fd=current, follow_symlinks=False)
            if not os.path.samestat(expected, actual):
                return
            if stat.S_ISDIR(expected.st_mode):
                os.rmdir(name, dir_fd=current)
            elif actual.st_ctime_ns == expected.st_ctime_ns:
                os.unlink(name, dir_fd=current)
            else:
                return
    # A busy file or interrupted daemon leaves the matching marker for
    # next startup. Do not treat arbitrary partial exports as retirements.
    if os.listdir(folder) != ['source.json'] or not os.path.samestat(
            inventory['source.json'], os.stat('source.json', dir_fd=folder, follow_symlinks=False)):
        return
    os.unlink('source.json', dir_fd=folder)
    os.rmdir(retired, dir_fd=parent)


def _latest(parent):
    # The supervisor can be restarted from the latest numbered run even
    # when its pinned source predates the current Live checkout.
    with _directory(parent.parent) as instance:
        runs = [name for name in os.listdir(instance) if re.fullmatch('run-runner-[0-9]+', name)]
        if not runs:
            return None
        with _directory(max(runs, key=lambda name: int(name.rsplit('-', 1)[1])), instance) as launch:
            record = json.loads(_file(launch, 'source.json')[0])
            revision = record['revision']
            if not SHA.fullmatch(revision) or record['root'] != str(parent / revision):
                raise ValueError('unknown runner launch')
            return revision


def prune(root, live, protected, managed=None, connectors=()):
    try:
        parent = root.parent
        if (parent.name != 'runner-sources' or parent.resolve() != parent
                or not SHA.fullmatch(root.name) or not SHA.fullmatch(live)):
            return
        protected = protected | {live, root.name, _latest(parent)}
        # Keep resolution outside the missing-route exception for new seats.
        # A missing connector target must veto the entire pass.
        values = set(connectors)
        if managed:
            values.update(_managed_connectors(*managed))
        protected.update(_connector_pins(values))
        with _directory(parent) as fd:
            with _directory(root.name, fd) as running:
                if not _snapshot(running, root):
                    return
            entries = []
            for name in os.listdir(fd):
                if not SHA.fullmatch(name) and not RETIRED.fullmatch(name):
                    continue
                try:
                    info = os.stat(name, dir_fd=fd, follow_symlinks=False)
                    if stat.S_ISDIR(info.st_mode) and info.st_dev == os.fstat(fd).st_dev:
                        entries.append((info.st_mtime_ns, name, info))
                except OSError:
                    continue
            count = 0
            for stamp, name, info in sorted(entries, reverse=True):
                try:
                    with _directory(name, fd) as folder:
                        if not os.path.samestat(info, os.fstat(folder)):
                            continue
                        retired = RETIRED.fullmatch(name)
                        revision, digest = retired.groups() if retired else (name, None)
                        snapshot = _snapshot(folder, parent / revision, digest)
                        if not snapshot:
                            continue
                        if not retired:
                            count += 1
                            if count <= KEEP or name in protected:
                                continue
                        current = os.stat(name, dir_fd=fd, follow_symlinks=False)
                        if os.path.samestat(info, current) and current.st_mtime_ns == stamp:
                            _remove(fd, folder, name, *snapshot)
                except (OSError, ValueError, KeyError, TypeError, RecursionError):
                    continue
    except Exception:
        # A missing or busy tree, a malformed marker or unavailable filesystem
        # support must never interrupt the runner or its startup.
        return
