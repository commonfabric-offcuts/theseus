"""Remove a landing seat's declared copies after verified publication."""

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

sys.path.insert(0, str(Path(__file__).resolve().parent))
import config  # noqa: E402


def command(argv, body=None):
    return subprocess.run(argv, input=body, capture_output=True, text=True, check=True).stdout


def releases(settings, needed):
    cli = config.cli(settings)
    wrapper = json.loads(command([*cli, 'binding']))
    binding = wrapper['binding']
    if wrapper['v'] != 1 or binding['actor_id'] != settings['seat']:
        raise ValueError('The release read must use the landing seat binding')

    ordered = []
    args = {'limit': 50, 'order': 'deployment'}
    while True:
        query = json.dumps({'v': 1, 'binding': binding, 'view': {'name': 'releases', 'args': args}})
        page = json.loads(command([*cli, 'view', '-'], query))
        if page['instance_id'] != binding['instance_id']:
            raise ValueError('The release read was returned for a different instance')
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


def read_specs(work):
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
        if spec.get('cleanup') is not None:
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
    root = Path(settings['cleanup_root']).resolve(strict=True)
    live = Path(settings['live']).resolve(strict=True)
    work = Path(settings['work']).resolve(strict=True)
    protected = [Path(settings[key]).resolve() for key in ('live', 'clone', 'instance', 'posts', 'coordinator')]
    specs = read_specs(work)
    ordered = releases(settings, {spec['release'] for _, spec in specs if type(spec.get('release')) is int} | {release})
    by_release = {row['release']: row for row in ordered if row['source'] == 'deploy'}
    if release not in by_release or item not in by_release[release]['items']:
        raise ValueError('The item has no verified release record')
    if ordered[0]['commit'] != command(['git', '-C', str(live), 'rev-parse', 'HEAD']).strip():
        raise ValueError('The latest recorded release does not match the live checkout')
    keep = {row['release'] for row in ordered[:2]}
    declared = []
    for folder, spec in specs:
        cleanup = spec['cleanup']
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
        if number != release and number not in keep and publication_confirmed(folder, number):
            for name, path in evidence:
                remove_evidence(path)
                retire(folder, retired, 'evidence', name)
            for name in ('attempts', 'realdata'):
                remove_evidence(folder / name)

    command(['git', '-C', str(live), 'worktree', 'prune'])
    for path in retained:
        print('retained worktree for the seat to inspect', path)
    return {'release': release, 'free_bytes': shutil.disk_usage(root).free,
            'registered_worktrees': len(registered_worktrees(live)), 'retained': retained}


def main():
    settings = config.load()
    if not settings.get('cleanup_root'):
        return
    item, release = map(int, sys.argv[1:])
    root = Path(settings['cleanup_root']).resolve(strict=True)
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
