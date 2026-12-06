"""Retire a landing seat's copies and archive expired evidence after publication."""
from __future__ import annotations

import fcntl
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
from aim_next import host_work  # noqa: E402
import config  # noqa: E402
import released_evidence_archive as archive  # noqa: E402
from landing_path_reading import Recorder, Refused  # noqa: E402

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


def read_specs(work, *, include_undeclared=False):
    specs = []
    for source in sorted(work.glob('*-land/SPEC.json')):
        if not re.fullmatch(r'[1-9][0-9]*(?:-[1-9][0-9]*)?-land', source.parent.name):
            continue
        if source.parent.is_symlink() or source.is_symlink():
            continue
        spec = json.loads(source.read_text())
        if 'source_piece_ids' in spec:
            items = spec.get('items') or []
            if len(items) != 2 or source.parent.name != '-'.join(map(str, items)) + '-land':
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


def quiet(path, cutoff):
    if path.lstat().st_mtime > cutoff:
        return False
    for child in path.iterdir():
        if child.name == '.git':
            return False
        if child.is_dir() and not child.is_symlink():
            if not quiet(child, cutoff):
                return False
        elif child.lstat().st_mtime > cutoff:
            return False
    return True


def retire_evidence(path, destination, archive_root, archived, archive_skips):
    if archive_root is None or not path.exists() and not path.is_symlink():
        remove_evidence(path)
        return True
    try:
        archived.append(str(archive.archive(path, archive_root, destination)))
        remove_evidence(path)
    except (OSError, ValueError) as error:
        archive_skips.append({'path': str(path), 'reason': str(error)})
        print('retained evidence %s: %s' % (path, error))
        return False
    return True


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


def clean(settings, item, release):
    live = Path(settings['live']).resolve(strict=True)
    work = Path(settings['work']).resolve(strict=True)
    cleanup_enabled = bool(settings.get('cleanup_root'))
    root = Path(settings.get('cleanup_root') or work).resolve(strict=True)
    protected = [Path(settings[key]).resolve() for key in ('live', 'clone', 'instance', 'posts', 'coordinator')]
    archive_setting = settings.get('archive_root')
    archive_root = archive.available_root(archive_setting) if archive_setting else None
    if archive_root is not None and any(contains(directory, archive_root) or contains(archive_root, directory)
                                        for directory in [root, work, *protected]):
        raise ValueError('The archive drive overlaps a landing, source or instance directory')
    specs = read_specs(work, include_undeclared=bool(archive_setting))
    needed = {spec['release'] for _, spec in specs if type(spec.get('release')) is int} | {release}
    ordered = releases(settings, needed)
    loose = loose_evidence(root, work, [*protected, Path(settings.get('scratch') or work).resolve()]) if archive_root else {}
    if loose:
        recorder = Recorder(settings)
        shipped = evidence_releases(recorder, loose, ordered)
        missing = set(shipped.values()) - {row['release'] for row in ordered}
        if missing:
            ordered = releases(settings, needed | missing, recorder=recorder)
    by_release = {row['release']: row for row in ordered if row['source'] == 'deploy'}
    if release not in by_release or item not in by_release[release]['items']:
        raise ValueError('The item has no verified release record')
    if ordered[0]['commit'] != command(['git', '-C', str(live), 'rev-parse', 'HEAD']).strip():
        raise ValueError('The latest recorded release does not match the live checkout')
    keep = {row['release'] for row in ordered[:2]}
    declared = []
    for folder, spec in specs:
        cleanup = (spec.get('cleanup') or {}) if cleanup_enabled else {}
        retired = retired_paths(folder)
        copies = [(copy, owned_path(root, copy['path'], [*protected, work]))
                  for copy in cleanup.get('worktrees', []) if copy['path'] not in retired['worktrees']]
        evidence = [(name, owned_path(root, name, [*protected, work]))
                    for name in cleanup.get('evidence', []) if name not in retired['evidence']]
        declared.append((folder, spec, copies, evidence, retired))
    targets = sorted(path for _, _, copies, evidence, _ in declared for _, path in [*copies, *evidence])
    if any(contains(left, right) for left, right in zip(targets, targets[1:])):
        raise ValueError('Cleanup declarations overlap')

    registered = registered_worktrees(live)
    for _, _, _, evidence, _ in declared:
        if any(contains(path, tree) or contains(tree, path) for _, path in evidence for tree in registered):
            raise ValueError('Declared evidence overlaps a registered worktree')
    retained = []
    archived = []
    archive_skips = []
    for folder, spec, copies, evidence, retired in declared:
        number = spec.get('release')
        if number not in by_release or not set(spec['items']) <= set(by_release[number]['items']):
            continue
        for copy, path in copies:
            if path.exists():
                if registered.get(path) != copy['head']:
                    retained.append(str(path))
                    continue
                try:
                    command(['git', '-C', str(live), 'worktree', 'remove', str(path)])
                except subprocess.CalledProcessError:
                    retained.append(str(path))
                    continue
                print('removed worktree', path)
            retire(folder, retired, 'worktrees', copy['path'])
        if (number != release and number not in keep and publication_confirmed(folder, number)
                and (archive_root is not None or not archive_setting)):
            archive_base = Path(str(number)) / folder.name
            for name, path in evidence:
                if retire_evidence(path, archive_base / 'declared' / name, archive_root, archived, archive_skips):
                    retire(folder, retired, 'evidence', name)
            for name in ('attempts', 'realdata'):
                path = folder / name
                if archive_root is not None and any(contains(path, tree) or contains(tree, path) for tree in registered):
                    archive_skips.append({'path': str(path), 'reason': 'overlaps a registered worktree'})
                    continue
                retire_evidence(path, archive_base / 'landing' / name, archive_root, archived, archive_skips)

    print('test temp sweep', json.dumps(host_work.sweep_test_temp(settings.get('instance'))))

    cutoff = time.time() - QUIET_SECONDS
    for path, numbers in loose.items():
        eligible = all(number in shipped and shipped[number] not in keep | {release}
                       and shipped[number] in by_release and number in by_release[shipped[number]]['items']
                       for number in numbers)
        if (eligible and not any(contains(path, other) or contains(other, path) for other in [*targets, *registered])
                and quiet(path, cutoff)):
            number = max(shipped[item] for item in numbers)
            retire_evidence(path, Path(str(number)) / 'loose' / path.name, archive_root, archived, archive_skips)

    command(['git', '-C', str(live), 'worktree', 'prune'])
    for path in retained:
        print('retained worktree for the seat to inspect', path)
    return {'release': release, 'free_bytes': shutil.disk_usage(root).free,
            'registered_worktrees': len(registered_worktrees(live)), 'retained': retained,
            'archived': archived, 'archive_skips': archive_skips,
            'archive_unavailable': bool(archive_setting and archive_root is None)}


def main():
    settings = config.load()
    if not settings.get('cleanup_root') and not settings.get('archive_root'):
        return
    item, release = map(int, sys.argv[1:])
    root = Path(settings.get('cleanup_root') or settings['work']).resolve(strict=True)
    ledger = root / '.released-work.jsonl'
    descriptor = os.open(ledger, os.O_CREAT | os.O_APPEND | os.O_WRONLY | os.O_NOFOLLOW, 0o600)
    with os.fdopen(descriptor, 'a', encoding='utf-8') as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        before = shutil.disk_usage(root).free
        result = clean(settings, item, release)
        result['free_bytes_before'] = before
        handle.write(json.dumps(result) + '\n')
    print(json.dumps(result))


if __name__ == '__main__':
    main()
