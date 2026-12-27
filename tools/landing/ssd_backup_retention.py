"""Pressure-triggered retirement of receipt-backed landing backups on the configured SSD."""
from __future__ import annotations

from collections import defaultdict
from contextlib import ExitStack
from dataclasses import dataclass, replace
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
from tempfile import NamedTemporaryFile
import time

from aim_next import backup, recovery_io as io
from tools.backup_retention import exclusive_bundle, LANDING_NAME, _free_bytes
from tools.landing import backup_claims, config, release_backup_cleanup as release, released_evidence_archive as archive

GIB = 1 << 30
DAY = 86400
ERRORS = (OSError, ValueError, TypeError, KeyError, RuntimeError, OverflowError, backup.RecoveryError, subprocess.SubprocessError)


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def unique(fields):
    record = dict(fields)
    require(len(record) == len(fields), 'ambiguous duplicate fields in retention evidence')
    return record


def read(path):
    require(path.parent.resolve() == path.parent, 'symlink in landing evidence')
    with archive.regular_file(path) as stream:
        record = json.load(stream, object_pairs_hook=unique)
    require(isinstance(record, dict), 'invalid landing record')
    return record


def present(path):
    # Unlike exists/lexists, an unreadable path is not proof of absence.
    try:
        path.lstat()
        return True
    except FileNotFoundError:
        return False


def marker(path, expected):
    if not present(path):
        return False
    with archive.regular_file(path) as stream:
        return stream.read(64).strip() == str(expected).encode() and not stream.read(1)


def holds(work, instance_id):
    path = work / 'backup-holds.json'
    try:
        info = io.checked(path, False, 'BUNDLE_INVALID')
        data = read(path)
    except ERRORS as error:
        raise ValueError('check the private backup-holds.json inventory') from error
    require(io.facts(path.lstat()) == io.facts(info), 'backup hold inventory changed')
    require(set(data) == {'instance_id', 'expires_ms', 'releases', 'paths'} and data['instance_id'] == instance_id,
            'missing or mismatched backup hold inventory')
    now = time.time()
    require(type(data['expires_ms']) is int and now < data['expires_ms'] / 1000 <= now + DAY
            and 0 <= now - info.st_mtime <= DAY, 'backup hold inventory is stale')
    numbers, paths = data['releases'], data['paths']
    require(isinstance(numbers, list) and all(type(n) is int and n > 0 for n in numbers)
            and isinstance(paths, list) and all(isinstance(p, str) and Path(p).is_absolute()
                                               and str(Path(p).resolve()) == p for p in paths),
            'invalid backup hold inventory')
    # The preserved recovery packet must survive even a mistaken refresh.
    return set(numbers) | {1219}, {Path(p) for p in paths}


@dataclass(frozen=True)
class Claim:
    path: Path
    folder: Path
    number: int
    digest: str
    identity: tuple
    deploy: bool
    finished: float


def publication(folder, row, instance_id, current):
    """Publication can precede a retry. Verification and completion must be together."""
    number = row['release']
    attempts = [p for p in folder.iterdir() if p.name.startswith('publish-')]
    require(all(p.is_dir() and not p.is_symlink() for p in attempts), 'invalid publication directory')
    published = [p / 'published-release' for p in attempts if present(p / 'published-release')]
    require(len(published) == 1 and marker(published[0], number), 'missing or conflicting publication marker')
    expected = dict(instance_id=instance_id, release=number, items=row['items'], commit=row['commit'])
    # Directory times cannot order retries. finish() records phases last,
    # including for a failed attempt. A partial file is not a finished attempt.
    unfinished, completed, phases = [], [], {}
    for path in attempts:
        receipt = path / 'phases.txt'
        if not present(receipt):
            unfinished.append(path)
        else:
            with archive.regular_file(receipt) as stream:
                data = stream.read(4096)
                rows = [line for line in data.splitlines() if line.startswith((b'verify ', b'cleanup '))]
                require(not stream.read(1) and data.endswith(b'\n') and len(rows) == 2 and
                        re.fullmatch(rb'verify (exit [0-9]+|not reached)', rows[0]) and
                        re.fullmatch(rb'cleanup (exit [0-9]+|not reached)', rows[1]),
                        'incomplete publication phases')
                phases[path] = rows
        if present(path / 'postpublication-complete'):
            completed.append(path)
    if unfinished:
        require(current and len(unfinished) == 1 and not completed
                and os.environ.get('THESEUS_PUBLICATION_ATTEMPT') == str(unfinished[0]),
                'unfinished publication retry')
        attempt = unfinished[0]
    else:
        require(len(completed) == 1 and phases[completed[0]] == [b'verify exit 0', b'cleanup exit 0'],
                'missing or conflicting completed publication')
        attempt = completed[0]
    proof = read(attempt / 'RELEASE-VERIFICATION.json')
    require(all(proof.get(k) == v for k, v in expected.items()) and marker(attempt / 'verify.exit', 0),
            'no matching verified publication')
    complete = attempt / 'postpublication-complete'
    if not unfinished:
        require(marker(attempt / 'cleanup.exit', 0) and marker(complete, number),
                'incomplete prior publication')
        return max(p.lstat().st_mtime for p in [complete, published[0], attempt / 'cleanup.exit',
                                                attempt / 'verify.exit', attempt / 'RELEASE-VERIFICATION.json',
                                                *(p / 'phases.txt' for p in phases)])
    # The current publication has no completion marker during its own cleanup.
    # Its inspected rollback may protect others, but nothing here can be retired.
    require(not present(attempt / 'cleanup.exit'), 'publisher is no longer in cleanup')
    return float('inf')


def claims(work, root, releases, instance_id):
    """Collect all references, including incomplete and stopped attempts outside proof_specs."""
    owners = defaultdict(set)
    valid = {}
    referenced = re.compile(re.escape(str(root) + '/') + r'([a-z0-9-]+-[0-9]{8}T[0-9]{6})')
    for folder in work.iterdir():
        if not folder.name.endswith('-land'):
            continue
        require(folder.is_dir() and not folder.is_symlink(), 'ambiguous landing directory')
        records = {}
        for name in ('PRE-MERGE-BACKUP.json', 'BACKUP-VERIFIED.json', 'BACKUP-SPACE.json',
                     'deploy/04-backup.json', 'deploy-resume/04-backup.json', 'STOP.json', 'SPEC.json'):
            path = folder / name
            if not present(path):
                continue
            record = records[name] = read(path)
            # STOP.error can cite a whole path (including a file within
            # the bundle). Keep references in other landings even on retry.
            for match in referenced.finditer(json.dumps(record, ensure_ascii=False)):
                owners[root / match[1]].add(folder)
            for field in ('path', 'bundle_path'):
                if field in record:
                    owners[Path(record[field]).resolve()].add(folder)
            if name.endswith('/04-backup.json'):
                require('path' in record, 'deployment receipt lacks a path')
                if record.get('stdout'):
                    try:
                        returned = json.loads(record['stdout'], object_pairs_hook=unique)
                    except ValueError:
                        require(record.get('exit') != 0, 'ambiguous deployment receipt')
                    else:
                        if isinstance(returned, dict) and 'bundle_path' in returned:
                            owners[Path(returned['bundle_path']).resolve()].add(folder)
                            if name == 'deploy/04-backup.json':
                                records['returned'] = returned
        if ('STOP.json' in records or 'deploy-resume/04-backup.json' in records
                or not LANDING_NAME.fullmatch(folder.name)):
            continue
        try:
            spec = records['SPEC.json']
            number = spec['release']
            row = releases[number]
            items = row['items']
            require(type(number) is int and row['release'] == number and row['source'] == 'deploy'
                    and row['evidence'] == str(folder / 'deploy') and items and items == spec['items']
                    and all(type(n) is int and n > 0 for n in spec['items'])
                    and folder.name in (str(items[0]) + '-land', '-'.join(map(str, items)) + '-land'),
                    'wrong landing')
            end = read(folder / 'DEPLOY-END.json')
            require(end['release'] == number and end['merge'] == row['commit'] and type(end['exit']) is int and end['exit'] == 0,
                    'deployment not completed')
            finished = publication(folder, row, instance_id, number == max(releases))
        except ERRORS:
            continue
        for deploy in (True, False):
            try:
                if deploy:
                    outer, writer = records['deploy/04-backup.json'], records['returned']
                    require(type(outer['exit']) is int and outer['exit'] == 0
                            and not {'discarded', 'discard_error', 'skip'}.intersection(outer)
                            and 'skip' not in writer and outer['path'] == writer['bundle_path'],
                            'incomplete or discarded deployment backup')
                    pattern = release.DEPLOY_NAME
                else:
                    outer, writer = records['BACKUP-VERIFIED.json'], records['PRE-MERGE-BACKUP.json']
                    require(outer['verified'] is True and outer['bundle_path'] == writer['bundle_path']
                            and outer['bundle_digest'] == writer['bundle_digest'], 'unverified pre-merge backup')
                    pattern = re.compile(r'pre-merge-%d-[0-9]{8}T[0-9]{6}' % items[0])
                path, digest = release.bundle(writer, root, pattern)
                identity = writer['bundle_identity']
                require(isinstance(identity, list) and len(identity) == 2 and all(type(n) is int for n in identity)
                        and str(path) == writer['bundle_path'], 'invalid writer identity')
                snapshot = writer['snapshot_at_ms']
                require(type(snapshot) is int and snapshot > 0, 'missing writer timestamp')
                receipts = ['deploy/04-backup.json'] if deploy else ['PRE-MERGE-BACKUP.json', 'BACKUP-VERIFIED.json']
                newest = max(finished, snapshot / 1000, *((folder / r).lstat().st_mtime for r in receipts))
                valid[path] = Claim(path, folder, number, digest, tuple(identity), deploy, newest)
            except ERRORS:
                continue
    return {path: claim for path, claim in valid.items() if owners[path] == {claim.folder}}


def inspect(claim, instance_id, *, retiring=False):
    path = claim.path
    info = io.checked(path, True, 'BUNDLE_INVALID')
    require(tuple(io.identity(info)) == claim.identity and info.st_dev == path.parent.stat().st_dev,
            'directory differs from the writer receipt')
    manifest = release.checked_manifest(path, claim.digest)
    require(manifest['metadata']['instance_id'] == instance_id, 'foreign backup')
    require({p.name for p in path.iterdir()} == {'manifest.json', 'media', 'data.sqlite3'},
            'unexpected contents in backup')
    media = path / 'media'
    require(io.checked(media, True, 'BUNDLE_INVALID').st_dev == info.st_dev, 'nested volume')
    files = {row['name']: row for row in manifest['media']}
    require(len(files) == len(manifest['media']) and {p.name for p in media.iterdir()} == set(files)
            and all(re.fullmatch(r'[a-zA-Z0-9_-]{1,200}', name) for name in files),
            'unexpected media in backup')
    sizes = {media / name: row['size'] for name, row in files.items()}
    sizes[path / 'data.sqlite3'] = manifest['database']['size']
    sizes[path / 'manifest.json'] = (path / 'manifest.json').lstat().st_size
    newest = max(info.st_mtime, media.lstat().st_mtime, claim.finished)
    fingerprint = []
    for child, size in sorted(sizes.items()):
        entry = io.checked(child, False, 'BUNDLE_INVALID')
        require(entry.st_dev == info.st_dev and entry.st_size == size, 'unexpected backup file')
        newest = max(newest, entry.st_mtime)
        fingerprint.append((entry.st_ino, entry.st_ctime_ns, entry.st_mtime_ns))
    if retiring:
        require(newest <= time.time() - DAY, 'recent backup or incomplete publication')
    return sum(sizes.values()), fingerprint


def observed_size(path):
    """Count private files in a familiar layout without trusting or opening their contents."""
    try:
        volume = path.parent.stat().st_dev
        with io.opened(path, directory=True) as folder:
            require(os.fstat(folder).st_dev == volume, 'unrelated volume')
            names = set(os.listdir(folder))
            require(names == {'manifest.json', 'data.sqlite3', 'media'}, 'unknown layout')
            with io.opened(path / 'media', directory=True) as media:
                require(os.fstat(media).st_dev == volume, 'nested volume')
                total = 0
                for directory, files in ((folder, names - {'media'}), (media, os.listdir(media))):
                    for name in files:
                        info = io.check_info(os.stat(name, dir_fd=directory, follow_symlinks=False))
                        require(info.st_dev == volume, 'unexpected device')
                        total += info.st_size
                return total
    except ERRORS:
        return None


def check_open_files(path, fd):
    # Darwin lsof +D exits 1 for unmatched names. With -V it must explicitly
    # account for *every* closed entry as well as finding our exact lease.
    # Never accept a bare exit code, an incomplete walk or another descriptor.
    media = path / 'media'
    with io.opened(media, directory=True) as directory:
        children = [media, path / 'manifest.json', path / 'data.sqlite3']
        children.extend(media / name for name in os.listdir(directory))
    expected = ['lsof: no file use located: ' + str(child) for child in children]
    probe = subprocess.run(['/usr/sbin/lsof', '-nP', '-V', '-Fpf', '+D', str(path)],
                           capture_output=True, text=True, timeout=15)
    fields = probe.stdout.splitlines()
    require(probe.returncode == 1 and not probe.stderr and probe.stdout.endswith('\n') and
            fields[:2] == ['p%d' % os.getpid(), 'f%d' % fd] and sorted(fields[2:]) == sorted(expected),
            'open file or inconclusive open-file check')


def persist(path, row):
    """Install a durable, create-only receipt. Never replace an earlier operation."""
    with NamedTemporaryFile(dir=path.parent, mode='w') as stage:
        json.dump(row, stage, sort_keys=True)
        stage.flush()
        io.full_flush(stage.fileno())
        os.link(stage.name, path)
    io.flush_path(path.parent, True)


def overlaps(path, protected):
    return any(path == p or p in path.parents or path in p.parents for p in protected)


def protections(settings, root, instance_id, worktrees):
    work = Path(settings['work']).resolve(strict=True)
    require(config.backup_setting(settings) == str(root)
            and config.backup_directory(settings['instance'], str(root)) == root,
            'configured backup directory changed')
    numbers, paths = holds(work, instance_id)
    require(worktrees is not None, 'worktree inventory unavailable')
    registered = {Path(p).resolve() for p in worktrees()}
    require(registered and Path(settings['live']).resolve() in registered, 'incomplete worktree inventory')
    paths.update(registered)
    paths.update((work, Path(settings['instance']).resolve()))
    require('seat-evidence' not in root.parts, 'seat evidence is protected')
    return numbers, paths


def archive_drive(root, destination, overflow):
    """Check the actual destination, including intermediate mounts."""
    require(overflow and overflow.is_dir() and destination.resolve() == destination
            and 'seat-evidence' not in destination.parts, 'backup archive unavailable or protected')
    device = overflow.stat().st_dev
    require(device != root.stat().st_dev, 'archive shares backup device')
    for parent in (destination, *destination.parents):
        if parent == overflow:
            break
        if present(parent):
            require(parent.is_dir() and parent.stat().st_dev == device, 'archive device changed')
    return io.identity(overflow.stat())


def retire(settings, claim, instance_id, releases, keepers, worktrees, overflow, namespace, result, *, stop_bytes):
    path, root = claim.path, claim.path.parent
    work = Path(settings['work']).resolve(strict=True)
    archived = None

    def recheck():
        numbers, protected = protections(settings, root, instance_id, worktrees)
        require(claim.number not in numbers and not overlaps(path, protected), 'held release or protected path')
        # A closed file in any other landing can name a new rollback hold.
        current = claims(work, root, releases, instance_id)
        require(current.get(path) == claim, 'backup evidence changed')
        for keeper, snapshot in keepers.items():
            require(current.get(keeper.path) == keeper and keeper.number > claim.number
                    and inspect(keeper, instance_id) == snapshot, 'rollback evidence changed')
        if archived:
            require(not overlaps(archived, protected) and archive_drive(root, archived, overflow) == drive
                    and inspect(copy, instance_id) == copied, 'archive changed or protected')
        return inspect(claim, instance_id, retiring=True), protected

    with exclusive_bundle(path, claim.identity) as fd:
        source, protected = recheck()
        release.verify_rollback(path, claim.digest)
        check_open_files(path, fd)
        if not claim.deploy:
            release.keep_manifest(claim.folder, path)
        elif settings.get('archive_root'):
            require(overflow is not None and archive.available_root(settings['archive_root']) == overflow,
                    'backup archive unavailable')
            destination = overflow / namespace / path.name
            stage = destination.with_name('.archive-incomplete-' + path.name)
            require(not overlaps(destination, protected) and not overlaps(stage, protected)
                    and not present(stage), 'archive protected or unfinished')
            drive = archive_drive(root, destination, overflow)
            archived = archive.archive(path, overflow, namespace / path.name, private=True)
            require(archived == destination and archive_drive(root, archived, overflow) == drive,
                    'archive destination changed')
            payload = archived / 'evidence'
            copy = replace(claim, path=payload, identity=tuple(io.identity(payload.lstat())))
            copied = inspect(copy, instance_id)
            release.verify_rollback(payload, claim.digest)
            result['archived'].append(str(archived))
        ledger = work / '.backup-retirements'
        ledger.mkdir(mode=0o700, exist_ok=True)
        io.checked(ledger, True, 'BUNDLE_INVALID')
        archive.sync_directory(work)
        record = dict(instance_id=instance_id, path=str(path), identity=claim.identity,
                      release=claim.number, digest=claim.digest)
        key = hashlib.sha256(json.dumps(record, sort_keys=True).encode()).hexdigest()
        record.update(logical_bytes=source[0], rollback_releases=[k.number for k in keepers])
        if archived:
            record.update(archive=str(archived), archive_identity=copy.identity)
        # Keep the source at its recorded absolute path. The only publication
        # before discard is an intent, so a crash cannot strand a moved backup.
        intent = ledger / (key + '.intent')
        done = ledger / (key + '.json')
        require(not present(done) and not present(intent), 'prior retirement requires review')
        require(recheck()[0] == source, 'backup changed before intent')
        with backup_claims.lock(work, retiring=True):
            # Verification and archiving can outlast the space pressure.
            before = _free_bytes(root)
            if before > stop_bytes:
                return before
            record.update(free_before=before, started_ms=time.time_ns() // 1000000)
            persist(intent, record)
            ready = False
            try:
                check_open_files(path, fd)
                require(recheck()[0] == source, 'backup changed before removal')
                remaining = _free_bytes(root)
                if remaining > stop_bytes:
                    return remaining
                # Readers without flock can arrive during the full landing scan.
                # Keep both locks and do no further scans before discard.
                check_open_files(path, fd)
                ready = True
            finally:
                if not ready:
                    # No discard started. A later pass can safely try again.
                    intent.unlink()
                    archive.sync_directory(ledger)
            backup.discard(path, list(claim.identity), locked_fd=fd)
        archive.sync_directory(root)
        after = _free_bytes(root)
        record.update(free_after=after, free_change_bytes=after - before, reclaimed_bytes=max(0, after - before),
                      finished_ms=time.time_ns() // 1000000)
        persist(done, record)
        result['removed'].append(str(path))
        result['retirements'].append(str(done))
        result['reclaimed_bytes'] += record['reclaimed_bytes']
        return after


def check_ledger(work):
    ledger = work / '.backup-retirements'
    if not present(ledger):
        return
    io.checked(ledger, True, 'BUNDLE_INVALID')
    for intent in ledger.iterdir():
        if intent.suffix != '.intent':
            continue
        done = intent.with_suffix('.json')
        require(present(done), 'unfinished retirement requires review')
        receipt = read(done)
        require('finished_ms' in receipt and all(receipt.get(k) == v for k, v in read(intent).items()),
                'ambiguous retirement receipt')


def sweep(settings, root, releases, instance_id, worktrees, overflow, namespace, result):
    """Run inside released-work and release-retention locks, including admission retries."""
    warnings = result['warnings'] = []
    result.update(retirements=[], retained_bytes=0, unknown_sizes=0, reclaimed_bytes=0)
    start, stop, limit = (settings.get('backup_start_gib', 60), settings.get('backup_stop_gib', 100),
                          settings.get('backup_warn_count', 8))
    paths, sizes, reasons = [], {}, {}
    try:
        paths = sorted(p for p in root.iterdir() if p.name != '.release-retention.lock')
        free = result['free_before'] = result['free_after'] = _free_bytes(root)
        require(all(type(n) is int and n > 0 for n in (start, stop, limit)) and start < stop,
                'invalid backup retention thresholds')
        pressure = free < start * GIB
        if pressure:
            warnings.append('Backup volume below %d GiB free' % start)
        work = Path(settings['work']).resolve(strict=True)
        check_ledger(work)
        inventory = claims(work, root, releases, instance_id)
        for path in paths:
            try:
                require(path in inventory, 'no unique, verified landing and writer')
                sizes[path] = inspect(inventory[path], instance_id)[0]
            except ERRORS as error:
                reasons[path] = str(error)
        held, protected = protections(settings, root, instance_id, worktrees)
        numbers = sorted(releases, reverse=True)[:2]
        rollbacks = {c.number: c for p, c in inventory.items() if p in sizes and c.deploy}
        require(len(numbers) == 2 and all(n in rollbacks for n in numbers),
                'current and previous rollback copies required')
        candidates = []
        for path in sorted(sizes, key=lambda p: inventory[p].number):
            claim = inventory[path]
            if claim.number in numbers:
                reasons[path] = 'protected rollback' if claim.deploy else 'fewer than two newer releases'
            elif claim.number in held or overlaps(path, protected):
                reasons[path] = 'held release or protected path'
            elif claim.finished > time.time() - DAY:
                reasons[path] = 'recent backup or incomplete publication'
            elif pressure:
                candidates.append(claim)
        # Avoid hashing multi-GiB databases unless an actual retirement is possible.
        if candidates:
            stop_bytes = stop * GIB
            with ExitStack() as leases:
                keepers = {}
                for number in numbers:
                    keeper = rollbacks[number]
                    leases.enter_context(backup.reading_bundle(keeper.path))
                    snapshot = inspect(keeper, instance_id)
                    release.verify_rollback(keeper.path, keeper.digest)
                    require(inspect(keeper, instance_id) == snapshot, 'rollback changed during verification')
                    keepers[keeper] = snapshot
                require(len({k.identity for k in keepers}) == 2, 'two distinct verified rollback copies required')
                result['rollback'] = str(rollbacks[numbers[0]].path)
                for claim in candidates:
                    if free > stop_bytes:
                        break
                    try:
                        free = retire(settings, claim, instance_id, releases, keepers, worktrees,
                                      overflow, namespace, result, stop_bytes=stop_bytes)
                    except ERRORS as error:
                        reasons[claim.path] = str(error)
                        warnings.append('Retained %s (%s)' % (claim.path.name, error))
                        check_ledger(work)
                        free = _free_bytes(root)
                    result['free_after'] = free
    except ERRORS as error:
        warnings.append('SSD retirement held: %s' % error)
    for path in paths:
        if str(path) in result['removed']:
            continue
        # Observed sizes are only for reporting, never retirement authority.
        amount = sizes[path] if path in sizes else observed_size(path)
        result['retained'].append(dict(path=str(path), bytes=amount,
                                       reason=reasons.get(path, 'retained by backup policy')))
        result['retained_bytes'] += amount or 0
        result['unknown_sizes'] += int(amount is None)
    result['retained_count'] = len(result['retained'])
    result['skipped_count'] = sum(r['reason'] != 'protected rollback' for r in result['retained'])
    if type(limit) is int and result['skipped_count'] >= limit:
        warnings.append('%d skipped backup entries' % result['skipped_count'])
    uncertain = len(set(paths) - set(sizes))
    if uncertain:
        warnings.append('%d entries have uncertain ownership or size' % uncertain)
    if warnings:
        warnings.append('Retained %d entries, %d known logical bytes, %d sizes unknown, %d bytes reclaimed'
                        % (result['retained_count'], result['retained_bytes'],
                           result['unknown_sizes'], result['reclaimed_bytes']))
    return result
