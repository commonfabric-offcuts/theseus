"""Retire a landing seat's copies and archive expired evidence after publication."""
from __future__ import annotations

import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from aim_next import audit_copies, host_work  # noqa: E402
import config  # noqa: E402
import released_evidence_archive as archive  # noqa: E402
from tools.landing import backup_space, release_backup_cleanup  # noqa: E402
from landing_path_reading import Recorder, Refused, _atomic_write, _json_bytes  # noqa: E402

EVIDENCE_ITEM = re.compile(r'(?<![0-9a-z])([1-9][0-9]{2,})(?![0-9a-z])', re.IGNORECASE)
QUIET_SECONDS = 3600


def command(argv, body=None):
    return subprocess.run(argv, input=body, capture_output=True, text=True, check=True).stdout


def releases(settings, needed, *, recorder=None):
    if recorder is None:
        recorder = Recorder(settings)
    ordered = []
    args = {'limit': 50, 'order': 'deployment'}
    while True:
        page = recorder.view('releases', args)
        ordered.extend(page['items'])
        cursor = page['next_cursor']
        if cursor is None or (len(ordered) >= 2 and needed <= {row['release'] for row in ordered}):
            return ordered
        if cursor == args.get('cursor'):
            raise ValueError('The release read did not advance')
        args['cursor'] = cursor


def contains(parent, child):
    return parent == child or parent in child.parents


def owned_path(root, relative, protected):
    if not isinstance(relative, str) or not relative or Path(relative).is_absolute():
        raise ValueError('Declare paths relative to the seat work directory')
    target = root / relative
    if target != target.resolve() or target == root or not contains(root, target):
        raise ValueError('The declared path must stay inside the seat work directory without symlinks')
    if any(contains(directory, target) or contains(target, directory) for directory in protected):
        raise ValueError('The declared path overlaps a retained folder')
    return target


def protected_paths(settings):
    return [Path(settings[key]).resolve() for key in ('live', 'clone', 'instance', 'posts', 'coordinator')]


def read_specs(work, *, include_undeclared=False, unreadable=None):
    specs = []
    for source in sorted(work.glob('*-land/SPEC.json')):
        if not re.fullmatch(r'[1-9][0-9]*(?:-[1-9][0-9]*){0,7}-land', source.parent.name):
            continue
        if source.parent.is_symlink() or source.is_symlink():
            continue
        try:
            spec = json.loads(source.read_text())
            if not isinstance(spec, dict):
                raise ValueError('Expected a landing specification object')
        except (OSError, ValueError):
            if unreadable is None:
                raise
            unreadable.append(source.parent)
            continue
        if 'source_piece_ids' in spec:
            items = spec.get('items')
            if (not isinstance(items, list) or not (2 <= len(items) <= 8)
                    or any(type(number) is not int or number < 1 for number in items)
                    or len(set(items)) != len(items)
                    or source.parent.name != '-'.join(map(str, items)) + '-land'):
                continue
        elif source.parent.name.count('-') != 1:
            continue
        if include_undeclared or spec.get('cleanup') is not None:
            specs.append((source.parent, spec))
    return specs


def registered_worktrees(live):
    rows = command(['git', '-C', str(live), 'worktree', 'list', '--porcelain', '-z'])
    result = {}
    for record in rows.split('\0\0'):
        fields = dict(field.split(' ', 1) for field in record.split('\0') if ' ' in field)
        if 'worktree' in fields:
            result[Path(fields['worktree'])] = fields.get('HEAD')
    return result


def remove_evidence(folder):
    if not folder.exists():
        return
    if not folder.is_dir() or folder.is_symlink():
        raise ValueError('Expected an evidence directory at %s' % folder)
    # Landing attempts are sealed read-only after verification. Unseal only
    # the owned directories being removed, without following symlinks.
    for directory, _, _ in os.walk(folder):
        mode = os.stat(directory, follow_symlinks=False).st_mode
        if not mode & stat.S_IWUSR:
            os.chmod(directory, mode | stat.S_IWUSR)
    shutil.rmtree(folder)
    print('removed evidence', folder)


def publication_confirmed(folder, release):
    for receipt in folder.glob('publish-*/published-release'):
        if not receipt.parent.is_symlink() and not receipt.is_symlink():
            if receipt.is_file() and receipt.read_text().strip() == str(release):
                return True
    return False


def node_comparison_evidence(path):
    """Recognize a directly saved Node comparison or the seat's receipts wrapper."""
    for receipts in (path, path / 'receipts'):
        if receipts.is_symlink() or not receipts.is_dir():
            continue
        files = [receipts / name for name in ('binding.txt', 'carry.exit', 'live.exit', 'carry.tap', 'live.tap')]
        if not all(file.is_file() and not file.is_symlink() for file in files):
            continue
        try:
            with archive.regular_file(files[0]) as binding:
                contents = binding.read(4097)
        except (OSError, ValueError):
            continue
        if len(contents) <= 4096 and all(
                re.search(rb'^' + side + rb' .+ head [0-9a-f]{40} tree [0-9a-f]{40}$', contents, re.MULTILINE)
                for side in (b'carry', b'live')):
            return True
    return False


def loose_evidence(root, work, protected):
    # The landing evidence and its scratch areas share a dedicated parent in
    # the seat's cleanup root. Search its immediate siblings only.
    if work.parent == root or not contains(root, work.parent):
        return {}
    excluded = [work, work.parent / 'carry', work.parent / 'scratch', *protected]
    return {path: {int(number) for number in EVIDENCE_ITEM.findall(path.name)}
            for path in sorted(work.parent.iterdir())
            if path.is_dir() and not path.is_symlink()
            and not any(contains(directory, path) or contains(path, directory) for directory in excluded)
            and EVIDENCE_ITEM.search(path.name) and node_comparison_evidence(path)}


def evidence_releases(recorder, candidates, ordered):
    shipped = {item: row['release'] for row in reversed(ordered) if row['source'] == 'deploy'
               for item in row['items']}
    for number in sorted(set().union(*candidates.values()) - shipped.keys()):
        try:
            item = recorder.view('pipeline_item', {'workspace_id': recorder.settings['workspace'],
                                                   'number': number})['item']
        except Refused as error:
            if not str(error).startswith('NOT_FOUND:'):
                raise
            continue
        if item['shipped'] is not None:
            shipped[number] = item['shipped']['release']
    return shipped


def quiet(path, cutoff, checkouts=(), device=None):
    info = path.lstat()
    if device is None:
        device = info.st_dev
    if not stat.S_ISDIR(info.st_mode) or info.st_dev != device or info.st_mtime > cutoff:
        return False
    for child in path.iterdir():
        if child.name == '.git' and (path not in checkouts or not stat.S_ISREG(child.lstat().st_mode)):
            return False
        if child.is_dir() and not child.is_symlink():
            if not quiet(child, cutoff, checkouts, device):
                return False
        elif child.lstat().st_mtime > cutoff:
            return False
    return True


def check_visible_index(tree):
    # Both status and unforced worktree removal trust assume-unchanged
    # and skip-worktree bits. Require normal, tracked entries only.
    entries = subprocess.check_output(['git', '--no-optional-locks', '-C', str(tree), 'ls-files', '-v', '-z'])
    if any(entry and not entry.startswith(b'H ') for entry in entries.split(b'\0')):
        raise ValueError('Git index flags may hide local changes')


def check_idle_copy(tree, common):
    git = ['git', '--no-optional-locks', '-C', str(tree)]
    admin = Path(command([*git, 'rev-parse', '--absolute-git-dir']).strip())
    if (admin.parent != common / 'worktrees' or admin != admin.resolve(strict=True)
            or (admin / 'gitdir').read_text().strip() != str(tree / '.git')):
        raise ValueError('The checkout no longer matches its registration')
    if any((admin / marker).exists() for marker in (
            'locked', 'index.lock', 'HEAD.lock', 'rebase-apply', 'rebase-merge', 'sequencer',
            'MERGE_HEAD', 'BISECT_START', 'CHERRY_PICK_HEAD', 'REVERT_HEAD')):
        raise ValueError('The checkout is locked or a Git operation is in progress')
    check_visible_index(tree)
    if command([*git, 'status', '--porcelain', '--untracked-files=all', '--ignored=matching',
                '--ignore-submodules=none']):
        raise ValueError('The checkout contains local changes')


def clear_expired_checkouts(live, path, deployed, registered, protected, archive_root, cutoff, removed):
    """Only detached, shipped copies in a quiet evidence directory can be inferred without a saved ref."""
    trees = [tree for tree in registered if contains(path, tree)]
    if not trees:
        return
    if (not archive_root or path != path.resolve(strict=True)
            or any(contains(other, path) or contains(path, other) for other in protected)
            or not quiet(path, cutoff, trees) or host_work.has_open_files(path)):
        raise ValueError('The evidence is active, protected or has no available archive')
    common = Path(command(['git', '-C', str(live), 'rev-parse', '--path-format=absolute', '--git-common-dir']).strip())
    ready = {}
    for tree in trees:
        copy = describe_checkout(live, tree, str(tree))
        if copy['ref'] is not None or copy['head'] != registered[tree]:
            raise ValueError('The checkout is on a branch or has changed')
        if not any(subprocess.run(['git', '-C', str(live), 'merge-base', '--is-ancestor', copy['head'], head],
                                  capture_output=True).returncode == 0 for head in deployed):
            raise ValueError('The checkout commit has not shipped with this evidence')
        check_idle_copy(tree, common)
        size = backup_space.allocated(tree)
        if size is None:
            raise ValueError('Could not measure the checkout')
        ready[tree] = copy, size
    for tree, (copy, size) in ready.items():
        if (archive.available_root(archive_root) is None or not same_checkout(tree, copy, registered_worktrees(live))
                or host_work.has_open_files(tree)):
            raise ValueError('The checkout or archive changed before retirement')
        check_idle_copy(tree, common)
        # No --force. Git checks for changes and worktree locks again at removal.
        command(['git', '-C', str(live), 'worktree', 'remove', str(tree)])
        del registered[tree]
        removed.append({'path': str(tree), 'bytes': size})


def prune_after_removal(live, archive_root):
    # Prune is repository-wide. An unrelated drive going offline must
    # never make its worktrees look abandoned.
    volumes = Path('/Volumes')
    for path in registered_worktrees(live):
        if volumes in path.parents and not os.path.ismount(volumes / path.relative_to(volumes).parts[0]):
            return
        if not (path / '.git').exists():
            return
    if archive.available_root(archive_root) is not None:
        # Keep dated registrations even on disconnect after the checks.
        command(['git', '-C', str(live), 'worktree', 'prune', '--expire=never'])


def retire_evidence(path, destination, archive_root, archived, archive_skips):
    if path.exists() and (path != path.resolve() or has_checkout(path)):
        archive_skips.append({'path': str(path), 'reason': 'contains a Git checkout or symlinked root'})
        return False
    if archive_root is None or not path.exists() and not path.is_symlink():
        remove_evidence(path)
        return True
    try:
        if archive.available_root(archive_root) is None:
            raise ValueError('The archive drive is unavailable')
        archived.append(str(archive.archive(path, archive_root, destination)))
        remove_evidence(path)
    except (OSError, ValueError) as error:
        archive_skips.append({'path': str(path), 'reason': str(error)})
        print('retained evidence %s: %s' % (path, error))
        return False
    return True


def compact_receipts(path, registered):
    """Keep receipt paths working for a publication retry, release the bulk copies."""
    if not path.exists() and not path.is_symlink():
        return 0
    info = path.lstat()
    if (not stat.S_ISDIR(info.st_mode) or path != path.resolve()
            or any(contains(path, tree) or contains(tree, path) for tree in registered)):
        raise ValueError('Landing evidence overlaps a symlink or registered checkout')
    folders, discard = [], []
    for directory, children, files in os.walk(path, followlinks=False):
        folder = Path(directory)
        folders.append(folder)
        if '.git' in children or '.git' in files:
            raise ValueError('Landing evidence contains a Git checkout')
        for name in children + files:
            entry = folder / name
            metadata = entry.lstat()
            if metadata.st_dev != info.st_dev or metadata.st_uid != os.getuid():
                raise ValueError('Landing evidence contains files on another volume or owned by another user')
            if stat.S_ISDIR(metadata.st_mode):
                continue
            required = (name in {'land.exit', 'binding.txt', 'node-suite.exit', 'node-suite.out'}
                        and folder.parent == path and path.name == 'attempts')
            small_receipt = (metadata.st_size < 1_000_000 and
                             (entry.suffix in {'.json', '.log', '.txt', '.cmd', '.out', '.exit'}
                              or name.endswith(('.stdout', '.stderr'))))
            if not stat.S_ISREG(metadata.st_mode) or not (required or small_receipt):
                discard.append(entry)
    if not discard:
        return 0
    if host_work.has_open_files(path):
        raise ValueError('Landing evidence is still open')
    writable = []
    try:
        for folder in folders:
            mode = stat.S_IMODE(folder.stat().st_mode)
            if not mode & stat.S_IWUSR:
                folder.chmod(mode | stat.S_IWUSR)
                writable.append((folder, mode))
        for entry in discard:
            entry.unlink(missing_ok=True)
        for folder in reversed(folders[1:]):
            if not any(folder.iterdir()):
                folder.rmdir()
    finally:
        for folder, mode in reversed(writable):
            if folder.exists():
                folder.chmod(mode)
    return len(discard)


def retired_paths(folder):
    receipt = folder / 'RETIRED-WORK.json'
    if receipt.is_symlink():
        raise ValueError('The retired work receipt must belong to its landing folder')
    if receipt.is_file():
        return json.loads(receipt.read_text())
    return {'worktrees': [], 'evidence': []}


def retire(folder, retired, kind, name):
    retired[kind].append(name)
    with tempfile.NamedTemporaryFile(mode='w', dir=folder, delete=False) as handle:
        temporary = Path(handle.name)
        try:
            json.dump(retired, handle)
            handle.flush()
            os.fsync(handle.fileno())
            temporary.replace(folder / 'RETIRED-WORK.json')
        finally:
            temporary.unlink(missing_ok=True)


def hosted_work(settings):
    seats = Path(settings['instance']).resolve() / 'hosted-runner' / 'seats'
    if not seats.is_dir() or seats != seats.resolve():
        return []
    return [work for work in sorted(seats.glob('seat-*/work'))
            if work.is_dir() and work == work.resolve()]


def recorded_copies(work, recorder, workspace):
    records = work / '.piece-copies'
    if not records.is_dir() or records.is_symlink():
        return
    try:
        seat = recorder.view('hosted_seat', {'workspace_id': workspace, 'seat_request_id': work.parent.name})['seat']
    except Refused as error:
        if not str(error).startswith('NOT_FOUND:'):
            raise
        return
    for source in sorted(records.glob('p-*.json')):
        try:
            with archive.regular_file(source) as body:
                raw = body.read(65537)
            if len(raw) > 65536:
                raise ValueError('Work-copy receipt exceeds its size limit')
            record = json.loads(raw)
            if (record['instance_id'], record['workspace_id'], record['actor_id']) != (
                    recorder.binding['instance_id'], workspace, seat['agent_id']):
                raise ValueError('Work-copy receipt belongs to a different instance, outcome or seat')
            if source.name != f"{record['piece_id']}-{record['head']}.json":
                raise ValueError('Work-copy receipt names a different piece or head')
            if type(record['freeze_revision']) is not int or record['freeze_revision'] < 1:
                raise ValueError('Work-copy receipt lacks its accepted freeze revision')
            for entry in record['worktrees'] + record['evidence']:
                if (not isinstance(entry, dict) or not isinstance(entry.get('identity'), list)
                        or len(entry['identity']) != 2 or any(type(value) is not int for value in entry['identity'])):
                    raise ValueError('Work-copy receipt lacks its directory identity')
            if any(not re.fullmatch(r'[0-9a-f]{40}', copy.get('head', '')) or 'ref' not in copy
                   for copy in record['worktrees']):
                raise ValueError('Work-copy receipt lacks an exact checkout head')
            copies = {owned_path(work, copy['path'], [records]): copy for copy in record['worktrees']}
            evidence = {owned_path(work, entry['path'], [records]): entry for entry in record['evidence']}
        except (OSError, ValueError, TypeError, KeyError) as error:
            print('retained work-copy receipt %s: %s' % (source, error))
            continue
        if (any(path.exists() for path in [*copies, *evidence])
                or any(held_evidence(work, record, entry).exists() for entry in evidence.values())):
            yield record, copies, evidence


def shipped_copy(recorder, record):
    piece = record['piece_id']
    try:
        clock = recorder.view('pipeline_clock', {'piece_id': piece})['clock']
        if clock['workspace_id'] != record['workspace_id'] or clock['lane'] != record['actor_id']:
            return None
        freeze = recorder.view('pipeline_freeze', {'piece_id': piece})['freeze']
        if not freeze or (freeze['head_commit'], freeze['by'], freeze['piece_revision']) != (
                record['head'], record['actor_id'], record['freeze_revision']):
            return None
        actual = clock['first_live']
        if not actual or actual['receipts'] != [actual['release']] or not clock['items']:
            return None
        context = recorder.view('pipeline_item', {'workspace_id': clock['workspace_id'], 'number': clock['items'][0]})['item']
    except Refused as error:
        if not str(error).startswith('NOT_FOUND:'):
            raise
        return None
    if not any(each['kind'] == 'release' and each['commit'] == actual['head'] and piece in each['source_piece_ids']
               and any(stage['left_outcome'] == 'shipped' for stage in each['stages_so_far']) for each in context['pieces']):
        return None
    return actual


def same_copy(path, copy):
    info = path.lstat()
    return stat.S_ISDIR(info.st_mode) and [info.st_dev, info.st_ino] == copy['identity']


def checkout_ref(path):
    ref = subprocess.run(['git', '-C', str(path), 'symbolic-ref', '--quiet', 'HEAD'], capture_output=True, text=True)
    if ref.returncode == 1:
        return None
    ref.check_returncode()
    return ref.stdout.strip()


def has_checkout_identity(copy):
    identity = copy.get('identity')
    head, ref = copy.get('head'), copy.get('ref', '')
    return (isinstance(head, str) and re.fullmatch(r'[0-9a-f]{40}', head) is not None
            and isinstance(identity, list) and len(identity) == 2
            and all(type(value) is int and value >= 0 for value in identity)
            and (ref is None or isinstance(ref, str) and ref.startswith('refs/heads/')))


def same_checkout(path, copy, registered):
    return (path == path.resolve(strict=True) and same_copy(path, copy)
            and registered.get(path) == copy['head']
            and not any(path in other.parents for other in registered)
            and command(['git', '-C', str(path), 'rev-parse', 'HEAD']).strip() == copy['head']
            and checkout_ref(path) == copy['ref'])


def checkout_key(path, copy):
    return (path, copy['head'], copy['ref'], *copy['identity'])


def checkout_claimed_elsewhere(claims, folder, path, copy):
    keys = (checkout_key(path, copy), (path,), ())
    return any(owner != folder for key in keys for owner in claims.get(key, ()))


def spec_shipped(spec, by_release):
    number, items = spec.get('release'), spec.get('items')
    if (type(number) is not int or number < 1 or not isinstance(items, list) or not items
            or any(type(item) is not int or item < 1 for item in items)):
        return False
    release = by_release.get(number)
    return release is not None and set(items) <= set(release['items'])


def carry_claims(settings, folder, spec):
    name, head = spec.get('wt'), spec.get('source')
    if not settings.get('worktrees') or not isinstance(name, str) or not isinstance(head, str):
        return
    path = Path(name)
    if not path.is_dir() or path != path.resolve() or Path(settings['worktrees']).resolve() not in path.parents:
        return
    attempts = folder / 'attempts'
    if attempts.is_symlink():
        return
    for receipt in [folder / 'CARRY-WORK-COPY.json', *attempts.glob('*/CARRY-WORK-COPY.json')]:
        if not receipt.exists() and not receipt.is_symlink():
            continue
        if receipt.parent.is_symlink() or receipt.is_symlink():
            continue
        try:
            with archive.regular_file(receipt) as data:
                copy = json.loads(data.read(8193))
            if not isinstance(copy, dict):
                raise ValueError('Expected a carry checkout object')
        except (OSError, ValueError):
            yield (path,)
            continue
        if copy.get('path') == name and copy.get('head') == head:
            yield checkout_key(path, copy) if has_checkout_identity(copy) else (path,)


def ends_with_relative_path(path, relative):
    if not isinstance(relative, str) or not relative:
        return False
    relative = Path(relative)
    parts = relative.parts
    return bool(parts and not relative.is_absolute() and '..' not in parts
                and path.parts[-len(parts):] == parts)


def describe_checkout(repository, path, name):
    registered = registered_worktrees(repository)
    head = registered.get(path)
    if head is None:
        raise ValueError('Declare a worktree registered in the landing repository')
    info = path.lstat()
    copy = {'path': name, 'head': head, 'ref': checkout_ref(path), 'identity': [info.st_dev, info.st_ino]}
    if not has_checkout_identity(copy) or not same_checkout(path, copy, registered):
        raise ValueError('The worktree changed while recording its checkout identity')
    return copy


def describe_copy(settings, relative):
    if not settings.get('cleanup_root'):
        raise ValueError('Set the landing seat cleanup_root before declaring work copies')
    root = Path(settings['cleanup_root']).resolve(strict=True)
    work = Path(settings['work']).resolve(strict=True)
    path = owned_path(root, relative, [*protected_paths(settings), work])
    return describe_checkout(settings['live'], path, relative)


def record_carry(settings, storage, supplied, *, judged=False):
    folder = storage if judged else storage.parent.parent
    spec = json.loads((folder / 'SPEC.json').read_text())
    if judged and spec.get('kind') != 'judged-first':
        raise ValueError('The copy must belong to a judged landing')
    path = Path(spec['wt'])
    canonical = path.resolve(strict=True)
    if Path(supplied).resolve() != canonical or (not judged and path != canonical):
        raise ValueError('The carry argument must name the worktree in SPEC.json')
    owned = path == canonical and Path(settings['worktrees']).resolve() in path.parents
    if judged and (not owned or path not in registered_worktrees(settings['clone'])):
        print('retained judged carry outside the landing seat worktrees', path)
        return
    if not owned:
        raise ValueError('The carry worktree must belong to the landing seat')
    copy = describe_checkout(settings['clone'], path, str(path))
    if copy['head'] != spec['source']:
        raise ValueError('The carry checkout must still be at the source commit in SPEC.json')
    receipt = storage / 'CARRY-WORK-COPY.json'
    if receipt.exists() or receipt.is_symlink():
        with archive.regular_file(receipt) as saved:
            if json.load(saved) != copy:
                raise ValueError('The saved carry checkout is different from this one')
    else:
        _atomic_write(receipt, _json_bytes(copy))


def retire_carry(settings, storage, verified_release, claims, retained, *, judged=False):
    receipt = storage / 'CARRY-WORK-COPY.json'
    if not receipt.exists() and not receipt.is_symlink():
        return
    folder = storage if judged else storage.parent.parent
    spec = json.loads((folder / 'SPEC.json').read_text())
    with archive.regular_file(receipt) as data:
        copy = json.load(data)
    if (spec['wt'], spec['source'], spec['release']) != (copy['path'], copy['head'], verified_release):
        raise ValueError('The carry receipt does not match the verified landing specification')
    repository, path = settings['clone'], Path(copy['path'])
    if not path.exists() and not path.is_symlink():
        return path
    reason = 'the carry checkout has changed'
    try:
        if (Path(settings['worktrees']).resolve() in path.parents and has_checkout_identity(copy)
                and same_checkout(path, copy, registered_worktrees(repository))):
            reason = 'another declaration claims this carry checkout'
            if not checkout_claimed_elsewhere(claims, folder, path, copy):
                reason = 'Git retained the dirty, locked or in-use carry checkout'
                check_visible_index(path)
                command(['git', '-C', repository, 'worktree', 'remove', str(path)])
                print('removed carry worktree', path)
                return path
    except (OSError, ValueError, subprocess.CalledProcessError):
        pass
    retained.append({'seat': settings.get('seat', 'landing seat'), 'path': str(path), 'reason': reason})
    return path


def held_evidence(work, record, entry):
    identity = [record['piece_id'], entry['path'], entry['identity']]
    return work / '.piece-copies' / (hashlib.sha256(_json_bytes(identity)).hexdigest() + '.evidence')


def archive_hosted_evidence(path, entry, held, destination, archive_root, archived, archive_skips):
    try:
        if not held.exists() and not held.is_symlink():
            if not path.exists():
                return
            if path != path.resolve() or not same_copy(path, entry) or has_checkout(path):
                raise ValueError('The marked evidence changed or contains a Git checkout')
            archive.archive(path, archive_root, destination)
            if not same_copy(path, entry):
                raise ValueError('The marked evidence was replaced during archiving')
            path.rename(held)
        if not same_copy(held, entry) or has_checkout(held):
            raise ValueError('The held evidence changed or contains a Git checkout: %s' % held)
        # Retry against the same checksummed archive if retirement was interrupted.
        archived.append(str(archive.archive(held, archive_root, destination)))
        remove_evidence(held)
    except (OSError, ValueError) as error:
        archive_skips.append({'path': str(path), 'reason': str(error)})


def has_checkout(path):
    return any('.git' in folders or '.git' in files
               for _, folders, files in os.walk(path, followlinks=False))


def clean_hosted(settings, recorder, areas, registered, by_release, keep, archive_root, archived, archive_skips):
    retained = []
    live = settings['live']
    workspace = settings['workspace']
    for work in areas:
        seat = work.parent.name
        candidates = {}
        evidence = {}
        proofs = {}
        records = list(recorded_copies(work, recorder, workspace))
        for record, copies, marked in records:
            for path, copy in copies.items():
                candidates.setdefault(path, []).append((record, copy))
            for path, entry in marked.items():
                evidence.setdefault(path, []).append((record['piece_id'], entry['identity']))

        def proof(record):
            key = (record['piece_id'], record['head'])
            if key not in proofs:
                actual = shipped_copy(recorder, record)
                if actual:
                    deployed = by_release.get(actual['release'])
                    if deployed is None:
                        page = recorder.view('releases', {'order': 'number', 'cursor': actual['release'] + 1, 'limit': 1})['items']
                        if page and page[0]['release'] == actual['release'] and page[0]['source'] == 'deploy':
                            deployed = by_release[actual['release']] = page[0]
                    if (deployed and deployed['commit'] == actual['head'] and set(actual['items']) <= set(deployed['items'])
                            and subprocess.run(['git', '-C', live, 'merge-base', '--is-ancestor', record['head'], deployed['commit']],
                                               capture_output=True).returncode == 0):
                        proofs[key] = deployed['release']
                        return proofs[key]
                proofs[key] = None
            return proofs[key]

        for path in sorted(tree for tree in registered if work in tree.parents):
            entries = candidates.get(path, [])
            try:
                options = [(record, copy) for record, copy in entries if same_copy(path, copy)]
            except OSError:
                options = []
            reason = 'no recorded piece owns this checkout'
            if entries and not options:
                reason = 'the checkout has changed'
            if len({record['piece_id'] for record, _ in options}) > 1:
                reason = 'more than one piece claims this checkout'
            elif options:
                valid = [(record, copy) for record, copy in options if proof(record)]
                if not valid:
                    reason = 'the recorded piece or checkout has not shipped'
                else:
                    _, copy = valid[-1]
                    reason = 'the checkout has changed'
                    try:
                        if same_checkout(path, copy, registered):
                            reason = 'Git retained the dirty, locked or in-use checkout'
                            check_visible_index(path)
                            command(['git', '-C', live, 'worktree', 'remove', str(path)])
                            print('removed worktree', path)
                            continue
                    except (OSError, ValueError, subprocess.CalledProcessError):
                        pass
            retained.append({'seat': seat, 'path': str(path), 'reason': reason})
        for path in sorted(candidates.keys() - registered.keys()):
            if path.exists():
                retained.append({'seat': seat, 'path': str(path), 'reason': 'not registered in the landing repository'})
        if archive_root is None or contains(work, archive_root) or contains(archive_root, work):
            continue
        for record, _, entries in records:
            shipped = proof(record) if entries else None
            if shipped is None or shipped in keep:
                continue
            for path, entry in entries.items():
                if (len({piece for piece, identity in evidence[path] if identity == entry['identity']}) > 1
                        or any(other != path and (contains(path, other) or contains(other, path)) for other in evidence)
                        or any(contains(path, other) or contains(other, path) for other in registered)):
                    continue
                destination = Path(str(shipped)) / 'hosted' / seat / record['piece_id'] / entry['path']
                archive_hosted_evidence(path, entry, held_evidence(work, record, entry), destination, archive_root,
                                        archived, archive_skips)
    return retained


def clean(settings, item, release, *, before_effects=None, attempt=None, recorder=None):
    if attempt is not None:
        attempt = attempt.resolve()
    live = Path(settings['live']).resolve(strict=True)
    work = Path(settings['work']).resolve(strict=True)
    cleanup_enabled = bool(settings.get('cleanup_root'))
    root = Path(settings.get('cleanup_root') or work).resolve(strict=True)
    protected = protected_paths(settings)
    archive_setting = settings.get('archive_root')
    archive_root = archive.available_root(archive_setting) if archive_setting else None
    if archive_root is not None and any(contains(directory, archive_root) or contains(archive_root, directory)
                                        for directory in [root, work, *protected]):
        raise ValueError('The archive drive overlaps a landing, source or instance directory')
    unreadable = []
    specs = read_specs(work, include_undeclared=True,
                       unreadable=None if cleanup_enabled or archive_setting else unreadable)
    declared_specs = {folder for folder, spec in specs if archive_setting
                      or cleanup_enabled and spec.get('cleanup') is not None}
    needed = {spec['release'] for folder, spec in specs
              if folder in declared_specs and type(spec.get('release')) is int} | {release}
    proof_specs = [(folder, spec) for folder, spec in specs
                    if any(folder.glob('publish-*/RELEASE-VERIFICATION.json'))]
    needed.update(spec['release'] for _, spec in proof_specs if type(spec.get('release')) is int)
    areas = hosted_work(settings)
    if recorder is None and (areas or proof_specs):
        recorder = Recorder(settings)
    ordered = releases(settings, needed, recorder=recorder)
    registered = registered_worktrees(live)
    excluded = [*protected, *areas]
    if settings.get('scratch'):
        excluded.append(Path(settings['scratch']).resolve())
    loose = loose_evidence(root, work, excluded) if archive_root else {}
    # Historical seat copies directly under cleanup_root are worktrees, not
    # evidence folders. Never infer ownership of arbitrary sibling directories.
    standalone = {path: {int(n) for n in EVIDENCE_ITEM.findall(path.name)}
                  for path in registered if cleanup_enabled and archive_root and path.parent == root
                  and re.match(r'item-[1-9][0-9]{2,}(?:-|$)', path.name)}
    if loose or standalone:
        recorder = recorder or Recorder(settings)
        shipped = evidence_releases(recorder, {**loose, **standalone}, ordered)
        missing = set(shipped.values()) - {row['release'] for row in ordered}
        if missing:
            ordered = releases(settings, needed | missing, recorder=recorder)
    by_release = {row['release']: row for row in ordered if row['source'] == 'deploy'}
    if release not in by_release or item not in by_release[release]['items']:
        raise ValueError('The item has no verified release record')
    if ordered[0]['commit'] != command(['git', '-C', str(live), 'rev-parse', 'HEAD']).strip():
        raise ValueError('The latest recorded release does not match the live checkout')
    if before_effects:
        before_effects(by_release[release]['commit'])
    keep = {row['release'] for row in ordered[:2]}
    declared = []
    active = list(unreadable)
    claimed_copies = {(): set(unreadable)}
    retry_carries = set()
    if not cleanup_enabled:
        # A retired setting can leave relative declarations without their original root.
        folders = {folder for folder, _ in proof_specs}
        if attempt is not None:
            folders.add(attempt.parent.parent)
        retry_carries.update(Path(spec['wt']) for folder, spec in specs
                             if folder in folders and isinstance(spec.get('wt'), str))
    for folder, spec in specs:
        shipped_spec = spec_shipped(spec, by_release)
        if not shipped_spec:
            active.append(folder)
            if isinstance(spec.get('wt'), str) and spec['wt']:
                active.append(Path(spec['wt']).resolve())
            for key in carry_claims(settings, folder, spec):
                claimed_copies.setdefault(key, set()).add(folder)
            if retry_carries:
                retired = retired_paths(folder)
                for copy in (spec.get('cleanup') or {}).get('worktrees', []):
                    name = copy.get('path')
                    if name in retired['worktrees']:
                        continue
                    for path in retry_carries:
                        if ends_with_relative_path(path, name):
                            key = checkout_key(path, copy) if has_checkout_identity(copy) else (path,)
                            claimed_copies.setdefault(key, set()).add(folder)
        if folder not in declared_specs:
            continue
        cleanup = (spec.get('cleanup') or {}) if cleanup_enabled else {}
        retired = retired_paths(folder)
        copies = [(copy, owned_path(root, copy['path'], [*protected, work]))
                  for copy in cleanup.get('worktrees', []) if copy['path'] not in retired['worktrees']]
        evidence = [(name, owned_path(root, name, [*protected, work]))
                    for name in cleanup.get('evidence', []) if name not in retired['evidence']]
        if not shipped_spec:
            active.extend(path for _, path in evidence)
        declared.append((folder, spec, copies, evidence, retired))
        for copy, path in copies:
            if has_checkout_identity(copy):
                claimed_copies.setdefault(checkout_key(path, copy), set()).add(folder)
            elif not shipped_spec:
                # An unshipped legacy declaration cannot distinguish occupants at its path.
                claimed_copies.setdefault((path,), set()).add(folder)
    own_paths = {path for _, _, copies, _, _ in declared for _, path in copies}
    targets = sorted([*own_paths, *(path for _, _, _, evidence, _ in declared for _, path in evidence)])
    if any(contains(left, right) for left, right in zip(targets, targets[1:])):
        raise ValueError('Cleanup declarations overlap')

    if any(contains(tree, path) for path in targets if path not in own_paths for tree in registered):
        raise ValueError('Declared evidence is inside a registered worktree')
    retained = []
    removed = []
    archived = []
    archive_skips = []
    seat_retained = (clean_hosted(settings, recorder, areas, registered, by_release,
                                  keep | {release}, archive_root, archived, archive_skips) if areas else [])
    backups = (release_backup_cleanup.retire_backups(settings, proof_specs, by_release, recorder.binding['instance_id'])
               if proof_specs else {})
    verified = {folder: spec for folder, spec in proof_specs if spec_shipped(spec, by_release)
                and release_backup_cleanup.verified_publication(folder, by_release[spec['release']], recorder.binding['instance_id'])}
    compacted = {}
    audits = []
    if recorder:
        try:
            audits = audit_copies.retire(recorder.binding['instance_id'],
                                         lambda saved: audit_copies.settled(recorder.view, saved))
        except (OSError, ValueError) as error:
            archive_skips.append({'path': str(audit_copies.root_for(recorder.binding['instance_id'])), 'reason': str(error)})
    handled_carries = set()
    if attempt is not None:
        handled_carries.add(retire_carry(settings, attempt, release, claimed_copies, seat_retained))
    for folder, spec in verified.items():
        if spec.get('kind') == 'judged-first':
            handled_carries.add(retire_carry(settings, folder, spec['release'], claimed_copies, seat_retained, judged=True))
        for status in (folder / 'attempts').glob('*/land.exit'):
            if status.parent != attempt and status.parent == status.parent.resolve():
                with archive.regular_file(status) as source:
                    if source.read(32).strip() == b'0':
                        handled_carries.add(retire_carry(settings, status.parent, spec['release'], claimed_copies, seat_retained))
    seat = settings.get('seat', 'landing seat')
    cutoff = time.time() - QUIET_SECONDS
    eligible_loose = {}
    expired = {}
    for path, numbers in {**loose, **standalone}.items():
        if (not numbers or any(contains(path, other) or contains(other, path) for other in targets)
                or not all(n in shipped and shipped[n] not in keep | {release}
                           and shipped[n] in by_release and n in by_release[shipped[n]]['items'] for n in numbers)):
            continue
        expired[path] = {by_release[shipped[n]]['commit'] for n in numbers}
        if path in loose:
            eligible_loose[path] = max(shipped[n] for n in numbers)
    for folder, spec, _, evidence, _ in declared:
        if (archive_root and spec_shipped(spec, by_release) and spec['release'] not in keep | {release}
                and (folder in verified or publication_confirmed(folder, spec['release']))):
            for path in [*(p for _, p in evidence), folder / 'attempts', folder / 'realdata']:
                expired[path] = {by_release[spec['release']]['commit']}
    blocked = [*excluded, *active, *own_paths, *(handled_carries - {None})]
    if attempt:
        blocked.append(attempt)
    for path, commits in expired.items():
        try:
            if path in eligible_loose and not quiet(path, cutoff, registered):
                eligible_loose.pop(path)
                continue
            clear_expired_checkouts(live, path, commits, registered, blocked, archive_root, cutoff, removed)
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            archive_skips.append({'path': str(path), 'reason': str(error)})
            eligible_loose.pop(path, None)
    if removed:
        prune_after_removal(live, archive_root)
    for path in sorted(registered):
        if (path not in handled_carries and root in path.parents and path not in own_paths
                and not any(area in path.parents for area in areas)):
            retained.append(str(path))
            seat_retained.append({'seat': seat, 'path': str(path), 'reason': 'no recorded piece owns this checkout'})
    for folder, spec, copies, evidence, retired in declared:
        number = spec.get('release')
        if not spec_shipped(spec, by_release):
            seat_retained.extend({'seat': seat, 'path': str(path), 'reason': 'the recorded piece has not shipped'}
                                 for _, path in copies if path in registered)
            continue
        for copy, path in copies:
            if path.exists():
                reason = 'the declaration has no saved checkout identity'
                if has_checkout_identity(copy):
                    reason = 'the checkout has changed'
                    try:
                        if same_checkout(path, copy, registered):
                            reason = 'more than one declaration claims this checkout'
                            if not checkout_claimed_elsewhere(claimed_copies, folder, path, copy):
                                reason = 'Git retained the dirty, locked or in-use checkout'
                                check_visible_index(path)
                                command(['git', '-C', str(live), 'worktree', 'remove', str(path)])
                                reason = None
                    except (OSError, ValueError, subprocess.CalledProcessError):
                        pass
                if reason:
                    retained.append(str(path))
                    seat_retained.append({'seat': seat, 'path': str(path), 'reason': reason})
                    continue
                print('removed worktree', path)
            retire(folder, retired, 'worktrees', copy['path'])
        if folder in verified:
            for _, path in evidence:
                try:
                    compacted[str(path)] = compact_receipts(path, registered)
                except (OSError, ValueError) as error:
                    archive_skips.append({'path': str(path), 'reason': str(error)})
        elif (number != release and number not in keep and publication_confirmed(folder, number)
                and (archive_root is not None or not archive_setting)):
            archive_base = Path(str(number)) / folder.name
            for name, path in evidence:
                if any(contains(path, tree) for tree in registered):
                    continue
                if retire_evidence(path, archive_base / 'declared' / name, archive_root, archived, archive_skips):
                    retire(folder, retired, 'evidence', name)
            for name in ('attempts', 'realdata'):
                path = folder / name
                if any(contains(path, tree) or contains(tree, path) for tree in registered):
                    archive_skips.append({'path': str(path), 'reason': 'overlaps a registered worktree'})
                    continue
                retire_evidence(path, archive_base / 'landing' / name, archive_root, archived, archive_skips)

    for folder in verified:
        for name in ('attempts', 'realdata'):
            path = folder / name
            try:
                compacted[str(path)] = compact_receipts(path, registered)
            except (OSError, ValueError) as error:
                archive_skips.append({'path': str(path), 'reason': str(error)})

    print('test temp sweep', json.dumps(host_work.sweep_test_temp(settings.get('instance'))))

    for path, number in eligible_loose.items():
        if not any(contains(path, tree) or contains(tree, path) for tree in registered):
            retire_evidence(path, Path(str(number)) / 'loose' / path.name, archive_root, archived, archive_skips)

    for row in seat_retained:
        print('retained worktree for %(seat)s %(path)s: %(reason)s' % row)
    return {'release': release, 'commit': by_release[release]['commit'], 'free_bytes': shutil.disk_usage(root).free,
            'registered_worktrees': len(registered_worktrees(live)), 'retained': retained,
            'retained_by_seat': seat_retained,
            'removed_worktrees': removed, 'worktree_bytes_reclaimed': sum(row['bytes'] for row in removed),
            **backup_space.seat_work_report(areas, Path(settings['instance'])),
            'archived': archived, 'archive_skips': archive_skips, 'backups': backups,
            'compacted': compacted, 'audit_copies_removed': audits,
            'archive_unavailable': bool(archive_setting and archive_root is None)}


def prune_before_backup(settings):
    work = Path(settings['work']).resolve(strict=True)
    mutex = os.open(work / '.released-work.lock', os.O_CREAT | os.O_WRONLY | os.O_NOFOLLOW, 0o600)
    with os.fdopen(mutex, 'wb') as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        recorder = Recorder(settings)
        rows = recorder.view('releases', {'limit': 1, 'order': 'deployment'})['items']
        if rows and rows[0]['source'] == 'deploy' and rows[0]['items']:
            return clean(settings, rows[0]['items'][0], rows[0]['release'], recorder=recorder)
        return {'test_temp': host_work.sweep_test_temp(settings['instance']),
                'audit_copies_removed': audit_copies.retire(
                    recorder.binding['instance_id'], lambda saved: audit_copies.settled(recorder.view, saved))}


def disk_available(path):
    row = command(['/bin/df', '-P', '-k', str(path)]).splitlines()[1].split()
    return row[0], int(row[3]) * 1024


def measure_cleanup(settings, item, release, root, *, attempt=None):
    recorder = Recorder(settings)
    measurements = root / '.released-work-disk'
    if measurements.is_symlink():
        raise ValueError('Disk readings require a real directory in the landing seat')
    measurements.mkdir(mode=0o700, exist_ok=True)
    start = measurements / f'{release}.start.json'
    finished = measurements / f'{release}.finished.json'
    attachment = measurements / f'{release}.json'
    attached = measurements / f'{release}.attached'
    if attached.is_symlink():
        raise ValueError('The disk attachment receipt must be a regular file')
    sweep_again = attached.is_file()
    first = {}
    context = {'instance_id': recorder.binding['instance_id'], 'item': item}
    carry = {'attempt': attempt} if attempt is not None else {}

    def before_effects(commit):
        exact = {'workspace_id': settings['workspace'], 'release': release, 'commit': commit}
        if start.exists() or start.is_symlink():
            with archive.regular_file(start) as body:
                first.update(json.load(body))
            if any(first[key] != value for key, value in dict(exact, **context).items()):
                raise ValueError('The saved disk reading belongs to another release')
        else:
            device, free = disk_available(root)
            first.update(exact, **context, device=device, before_bytes=free)
            _atomic_write(start, _json_bytes(first))

    if not finished.exists() and not finished.is_symlink():
        result = clean(settings, item, release, before_effects=before_effects, **carry)
        device, free = disk_available(root)
        if device != first['device']:
            raise ValueError('The landing volume changed during cleanup')
        record = {key: first[key] for key in ('workspace_id', 'release', 'commit', 'before_bytes')}
        reading = dict(record, after_bytes=free)
        result['free_bytes_before'] = reading['before_bytes']
        result['disk-freed'] = dict(reading, bytes=reading['after_bytes'] - reading['before_bytes'])
        _atomic_write(finished, _json_bytes(dict(context, reading=reading, result=result)))
    with archive.regular_file(finished) as body:
        completed = json.load(body)
    reading = completed['reading']
    if (any(completed[key] != value for key, value in context.items())
            or (reading['workspace_id'], reading['release']) != (settings['workspace'], release)):
        raise ValueError('The finished disk reading belongs to another release')
    _atomic_write(attachment, _json_bytes(reading))
    config.cli(settings)
    command(['/usr/bin/python3', '-I', '-B', str(Path(settings['live']) / 'bin/aim-next-admin'),
             'record-release-disk', '--profile', settings['profile'], '--record', str(attachment)])
    if not sweep_again:
        _atomic_write(attached, b'confirmed\n')
        return completed['result']
    # A later housekeeping pass can retire evidence that became eligible
    # after publication. It leaves the first observed disk reading in place.
    result = clean(settings, item, release, **carry)
    result['free_bytes_before'] = reading['before_bytes']
    result['disk-freed'] = completed['result']['disk-freed']
    return result


def main():
    settings = config.load()
    if len(sys.argv) == 3 and sys.argv[1] == '--describe-copy':
        print(json.dumps(describe_copy(settings, sys.argv[2])))
        return
    # Carry recording and removal share this lock even when cleanup_root is unset.
    work = Path(settings['work']).resolve(strict=True)
    lock = os.open(work / '.released-work.lock', os.O_CREAT | os.O_WRONLY | os.O_NOFOLLOW, 0o600)
    with os.fdopen(lock, 'wb') as mutex:
        fcntl.flock(mutex, fcntl.LOCK_EX)
        if len(sys.argv) == 4 and sys.argv[1] in ('--record-carry', '--record-judged-carry'):
            record_carry(settings, Path(sys.argv[2]), sys.argv[3], judged=sys.argv[1] == '--record-judged-carry')
            return
        item, release = map(int, sys.argv[1:3])
        attempt = Path(sys.argv[3]) if len(sys.argv) == 4 else None
        root = Path(settings.get('cleanup_root') or work).resolve(strict=True)
        ledger = root / '.released-work.jsonl'
        descriptor = os.open(ledger, os.O_CREAT | os.O_APPEND | os.O_WRONLY | os.O_NOFOLLOW, 0o600)
        with os.fdopen(descriptor, 'a', encoding='utf-8') as handle:
            fcntl.flock(handle, fcntl.LOCK_EX)
            result = measure_cleanup(settings, item, release, root, attempt=attempt)
            handle.write(json.dumps(result) + '\n')
    print(json.dumps(result))


if __name__ == '__main__':
    main()
