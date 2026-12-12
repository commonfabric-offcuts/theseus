from __future__ import annotations

import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import time


READ_BACKOFF = (5, 15, 30)
TRANSIENT = re.compile(
    r'\b(?:http(?:/\d+(?:\.\d+)?)?\s+|returned error:\s*|status(?: code)?[ :=]+)(?:502|504)\b'
    r'|\b(?:502 bad gateway|504 gateway time-?out|connection reset|econnreset)\b',
    re.IGNORECASE,
)
SHA = re.compile(r'[0-9a-f]{40}')


class CommandFailed(RuntimeError):
    def __init__(self, argv, result):
        self.returncode = result.returncode
        self.diagnostic = '\n'.join((result.stderr, result.stdout))
        super().__init__(str((argv, result.returncode, result.stdout[-2000:], result.stderr[-2000:])))


def run(argv):
    result = subprocess.run(argv, capture_output=True, text=True)
    if result.returncode:
        raise CommandFailed(argv, result)
    return result.stdout


def _transient(error):
    diagnostic = error.diagnostic if isinstance(error, CommandFailed) else str(error)
    return TRANSIENT.search(diagnostic) is not None


def retry_read(read, failure):
    """Retry a read on an explicit transient transport failure."""
    for delay in READ_BACKOFF:
        try:
            return read()
        except failure as error:
            if not _transient(error):
                raise
            print(f'GitHub read failed, retrying in {delay}s: {error}', flush=True)
            time.sleep(delay)
    return read()


def read_command(argv):
    return retry_read(lambda: run(argv), CommandFailed)


def read_merge(worktree, live, remote, merge):
    """Fetch the recorded merge into both checkouts and read its Git identity."""
    carry_git = ['git', '-C', str(worktree)]
    live_git = ['git', '-C', str(live)]
    fetch = ['fetch', '--no-tags', remote, merge]
    read_command(carry_git + ['-c', 'core.hooksPath=/dev/null'] + fetch)
    read_command(live_git + ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'] + fetch)
    parents = run(carry_git + ['show', '-s', '--format=%P', merge]).split()
    tree = run(carry_git + ['rev-parse', merge + '^{tree}']).strip()
    return parents, tree


class RetryingClient:
    """Preserve the deployed train guard's read-only GitHub client contract."""
    def __init__(self, client, failure):
        self.client = client
        self.failure = failure

    def get(self, path):
        return retry_read(lambda: self.client.get(path), self.failure)


def verified_merge(pr, *, number, branch, base, head, tree, read_merge):
    if (pr.get('number'), pr.get('baseRefName'), pr.get('headRefOid'), pr.get('state')) != (number, branch, head, 'MERGED'):
        raise RuntimeError(f'PR #{number} does not name the merged approved head and release branch: {pr}')
    oid = (pr.get('mergeCommit') or {}).get('oid')
    if not SHA.fullmatch(oid or ''):
        raise RuntimeError(f'PR #{number} reports MERGED without a full merge commit: {pr}')
    parents, merged_tree = read_merge(oid)
    if list(parents) != [base, head] or merged_tree != tree:
        raise RuntimeError(f'PR #{number} merge {oid} has unexpected merge parents or tree: '
                           f'{parents}, {merged_tree}. Expected {[base, head]}, {tree}.')
    return oid


def merge_pull(argv, read_pr, *, number, branch, base, head, tree, read_merge, before_merge,
               on_retry_refusal=None):
    """Recover a committed merge, or retry once after a transient failure and a fresh OPEN read."""
    for attempt in range(2):
        try:
            authority = before_merge(attempt + 1)
        except Exception:
            if attempt and on_retry_refusal is not None:
                on_retry_refusal()
            raise
        if attempt == 0:
            first_authority = authority
        elif authority != first_authority:
            raise RuntimeError('The board approval changed before the merge retry')
        else:
            print(f'Retrying merge once for PR #{number} after the board check.', flush=True)
        failure = None
        try:
            print(run(argv), flush=True)
        except CommandFailed as error:
            failure = error
            print(f'GitHub merge command failed, checking PR #{number}: {error}', flush=True)

        pr = read_pr()
        if pr.get('number') != number or pr.get('baseRefName') != branch:
            raise RuntimeError(f'PR #{number} no longer names the expected PR and release branch: {pr}')
        if pr.get('headRefOid') != head:
            raise RuntimeError(f'PR #{number} no longer names the approved head: {pr}')
        state = pr.get('state')
        if state == 'MERGED':
            verified_merge(pr, number=number, branch=branch, base=base, head=head, tree=tree, read_merge=read_merge)
            return pr
        if state != 'OPEN' or failure is None:
            raise RuntimeError(f'PR #{number} reports {state} after the merge attempt: {pr}')
        if pr.get('baseRefOid') != base:
            raise RuntimeError(f'PR #{number} no longer names the expected release base: {pr}')
        if attempt or not _transient(failure):
            raise failure


COMPLETED_CANCEL = re.compile(
    r'\bhttp(?:/\d+(?:\.\d+)?)?\s+409\b|\b409\b.*completed|cannot cancel a workflow run that is completed',
    re.IGNORECASE,
)
RUN_NUMBER = re.compile(r'[1-9][0-9]{0,19}')


def _add_run_id(value, out):
    if type(value) is int and value > 0:
        out.add(value)
    elif isinstance(value, str) and RUN_NUMBER.fullmatch(value):
        out.add(int(value))
    elif isinstance(value, dict):
        for key in ('id', 'run', 'run_id'):
            _add_run_id(value.get(key), out)


def _collect_run_ids(record, out):
    if not isinstance(record, dict):
        return
    for key in ('hosted_run', 'producer', 'control', 'control_run', 'lookahead'):
        _add_run_id(record.get(key), out)
    judgment = record.get('judgment')
    if isinstance(judgment, dict):
        producer_runs = judgment.get('producer_runs')
        if isinstance(producer_runs, (list, tuple)):
            for entry in producer_runs:
                _add_run_id(entry, out)
        for key in ('control', 'control_run'):
            _add_run_id(judgment.get(key), out)


def _read_consumer_json(path, commits, runs):
    try:
        st = path.lstat()
    except FileNotFoundError:
        return None, True
    except OSError as error:
        print(f'WARNING: could not stat {path}: {error}', file=sys.stderr, flush=True)
        return None, False
    if not stat.S_ISREG(st.st_mode):
        print(f'WARNING: non-regular consumer entry {path}', file=sys.stderr, flush=True)
        return None, False
    try:
        raw_text = path.read_text(encoding='utf-8')
    except (OSError, UnicodeError) as error:
        print(f'WARNING: could not read {path}: {error}', file=sys.stderr, flush=True)
        return None, False
    try:
        parsed = json.loads(raw_text)
    except ValueError as error:
        print(f'WARNING: malformed JSON in {path}; shielding any referenced hashes/ids: {error}',
              file=sys.stderr, flush=True)
        commits.update(SHA.findall(raw_text))
        runs.update(int(m) for m in RUN_NUMBER.findall(raw_text))
        return None, False
    if not isinstance(parsed, dict):
        print(f'WARNING: non-object JSON in {path}; shielding any referenced hashes/ids',
              file=sys.stderr, flush=True)
        commits.update(SHA.findall(raw_text))
        runs.update(int(m) for m in RUN_NUMBER.findall(raw_text))
        return None, False
    return parsed, True


def _collect_sibling_consumers(search_roots, current_folder, live_base):
    commits, runs, visited = set(), set(), set()
    complete = True
    try:
        current_resolved = current_folder.resolve()
    except OSError as error:
        print(f'WARNING: could not resolve {current_folder}: {error}', file=sys.stderr, flush=True)
        return commits, runs, False
    for root in search_roots:
        if not root:
            continue
        root_path = Path(root)
        try:
            root_st = root_path.stat()
        except FileNotFoundError:
            continue
        except OSError as error:
            print(f'WARNING: could not inspect consumer root {root_path}: {error}', file=sys.stderr, flush=True)
            complete = False
            continue
        if not stat.S_ISDIR(root_st.st_mode):
            continue
        try:
            resolved_root = root_path.resolve()
            entries = [resolved_root / name for name in sorted(os.listdir(resolved_root))]
        except OSError as error:
            print(f'WARNING: could not list consumer root {root_path}: {error}', file=sys.stderr, flush=True)
            complete = False
            continue
        for sibling in entries:
            try:
                sib_st = sibling.lstat()
            except FileNotFoundError:
                continue
            except OSError as error:
                print(f'WARNING: could not stat {sibling}: {error}', file=sys.stderr, flush=True)
                complete = False
                continue
            if stat.S_ISLNK(sib_st.st_mode) or not stat.S_ISDIR(sib_st.st_mode):
                continue
            try:
                resolved = sibling.resolve()
            except OSError as error:
                print(f'WARNING: could not resolve {sibling}: {error}', file=sys.stderr, flush=True)
                complete = False
                continue
            if resolved in visited:
                continue
            visited.add(resolved)
            same = resolved == current_resolved
            for name in ('SPEC.json', 'TRAIN.json', 'JUDGED-PREFLIGHT.json'):
                data, ok = _read_consumer_json(sibling / name, commits, runs)
                if not ok:
                    complete = False
                if not isinstance(data, dict):
                    continue
                _collect_run_ids(data, runs)
                if same:
                    continue
                for key in ('carry', 'source', 'approved_head', 'review_head', 'merge_commit', 'candidate'):
                    value = data.get(key)
                    if isinstance(value, str) and SHA.fullmatch(value):
                        commits.add(value)
                judgment = data.get('judgment')
                if isinstance(judgment, dict) and isinstance(judgment.get('head'), str) and SHA.fullmatch(judgment['head']):
                    commits.add(judgment['head'])
                items = data.get('items')
                if isinstance(items, (list, tuple)):
                    for row in items:
                        if isinstance(row, dict) and isinstance(row.get('approved_head'), str) and SHA.fullmatch(row['approved_head']):
                            commits.add(row['approved_head'])
            if same:
                continue
            try:
                sibling_names = sorted(os.listdir(sibling))
            except OSError as error:
                print(f'WARNING: could not list {sibling}: {error}', file=sys.stderr, flush=True)
                complete = False
                continue
            merged = False
            if 'MERGED.json' in sibling_names:
                try:
                    merged_st = (sibling / 'MERGED.json').lstat()
                    merged = stat.S_ISREG(merged_st.st_mode)
                    if not merged:
                        complete = False
                except FileNotFoundError:
                    merged = False
                except OSError as error:
                    print(f'WARNING: could not stat {sibling / "MERGED.json"}: {error}', file=sys.stderr, flush=True)
                    complete = False
            group_names = [
                name for name in sibling_names
                if name == 'GROUP-PREMERGE.json' or (name.startswith('GROUP-COMPARISON-') and name.endswith('.json'))
            ]
            for group_name in group_names:
                raw, ok = _read_consumer_json(sibling / group_name, commits, runs)
                if not ok:
                    complete = False
                comp = raw.get('comparison') if isinstance(raw, dict) and 'comparison' in raw else raw
                if not isinstance(comp, dict):
                    if isinstance(raw, dict):
                        complete = False
                    continue
                if not merged and comp.get('base_commit') != live_base:
                    continue
                if isinstance(comp.get('candidate_commit'), str) and SHA.fullmatch(comp['candidate_commit']):
                    commits.add(comp['candidate_commit'])
                sources = comp.get('sources')
                if isinstance(sources, (list, tuple)):
                    for src in sources:
                        if isinstance(src, dict):
                            for key in ('carry', 'frozen_head'):
                                val = src.get(key)
                                if isinstance(val, str) and SHA.fullmatch(val):
                                    commits.add(val)
    return commits, runs, complete


def _ordinary_carry_commit(clone, old_carry, approved_head, old_base, live_base, guarded_fn):
    if not all(isinstance(v, str) and SHA.fullmatch(v) for v in (old_carry, approved_head, live_base)):
        return False
    if old_carry == approved_head:
        return False
    parents = subprocess.run(['git', '-C', str(clone), 'rev-parse', f'{old_carry}^@'],
                             capture_output=True, text=True)
    parts = parents.stdout.split() if parents.returncode == 0 else []
    if len(parts) != 2 or parts[0] != approved_head or not SHA.fullmatch(parts[1]):
        return False
    base = old_base if SHA.fullmatch(old_base or '') else parts[1]
    if base != parts[1]:
        return False
    on_live = subprocess.run(['git', '-C', str(clone), 'merge-base', '--is-ancestor', old_carry, live_base],
                             capture_output=True)
    if on_live.returncode != 1:
        return False
    diff = subprocess.run(['git', '-C', str(clone), 'diff', '--no-ext-diff', '--no-renames', '--name-only', '-z',
                           base, old_carry], capture_output=True)
    if diff.returncode != 0:
        return False
    changed = [p for p in diff.stdout.decode('utf-8', 'replace').split('\0') if p]
    return not guarded_fn(changed)


def _targets_other_base(workflow_run, release_branch):
    if not release_branch:
        return False
    prs = workflow_run.get('pull_requests')
    if not isinstance(prs, list) or not prs:
        return False
    bases = [((pr.get('base') or {}).get('ref')) for pr in prs if isinstance(pr, dict)]
    bases = [ref for ref in bases if isinstance(ref, str) and ref]
    return bool(bases) and release_branch not in bases


def cancel_replaced_carry_runs(folder, new_carry, live_base, pairs, *, settings=None):
    """Cancel active pull-request Checks runs on superseded ordinary carries with no evidence consumer."""
    kit = Path(__file__).resolve().parent
    root = kit.parents[1]
    for entry in (str(kit), str(root)):
        if entry not in sys.path:
            sys.path.insert(0, entry)
    import config  # noqa: E402
    from aim_next.judgment import guarded  # noqa: E402

    folder = Path(folder).resolve()
    try:
        spec = json.loads((folder / 'SPEC.json').read_text())
    except (OSError, ValueError) as error:
        print(f'WARNING: could not read SPEC.json before carry cancellation: {error}', file=sys.stderr, flush=True)
        return []
    if (not isinstance(spec, dict) or spec.get('kind') != 'ordinary'
            or any(spec.get(k) for k in ('judgment', 'lookahead', 'base_move', 'scoped', 'hosted_run'))):
        return []
    approved_head = spec.get('approved_head') or ''
    review_head = spec.get('review_head') or ''
    protected_own = {new_carry, approved_head, review_head}
    candidates = []
    seen = set()
    for old_carry, old_base in pairs:
        if SHA.fullmatch(old_carry or '') and old_carry not in protected_own and old_carry not in seen:
            seen.add(old_carry)
            candidates.append((old_carry, old_base or ''))
    if not candidates:
        return []
    settings = settings or config.load()
    roots = [settings.get('work'), settings.get('cleanup_root')]
    consumed_commits, consumed_runs, complete = _collect_sibling_consumers(roots, folder, live_base)
    if not complete:
        print('WARNING: skipping replaced-carry cancellation because consumer evidence is incomplete',
              file=sys.stderr, flush=True)
        return []
    repo = settings['repo']
    clone = settings['clone']
    release_branch = settings.get('release_branch') or ''
    cancelled = []
    for old_carry, old_base in candidates:
        if old_carry in consumed_commits:
            continue
        if not _ordinary_carry_commit(clone, old_carry, approved_head, old_base, live_base, guarded):
            continue
        query = f'repos/{repo}/actions/workflows/checks.yml/runs?head_sha={old_carry}&per_page=100'
        try:
            payload = json.loads(read_command(['gh', 'api', '-X', 'GET', query]))
        except (CommandFailed, OSError, ValueError) as error:
            print(f'WARNING: could not list workflow runs for replaced carry {old_carry[:8]}: {error}',
                  file=sys.stderr, flush=True)
            continue
        if not isinstance(payload, dict):
            continue
        rows = payload.get('workflow_runs')
        if not isinstance(rows, list):
            continue
        for workflow_run in rows:
            if not isinstance(workflow_run, dict):
                continue
            run_id = workflow_run.get('id')
            if (type(run_id) is not int or run_id < 1
                    or workflow_run.get('head_sha') != old_carry
                    or workflow_run.get('event') != 'pull_request'
                    or workflow_run.get('path') != '.github/workflows/checks.yml'
                    or workflow_run.get('status') == 'completed'
                    or _targets_other_base(workflow_run, release_branch)
                    or run_id in consumed_runs):
                continue
            try:
                retry_read(lambda: run(['gh', 'api', '-X', 'POST', f'repos/{repo}/actions/runs/{run_id}/cancel']),
                           CommandFailed)
            except CommandFailed as error:
                if COMPLETED_CANCEL.search(error.diagnostic):
                    continue
                print(f'WARNING: could not cancel replaced carry run {run_id} on {old_carry[:8]}: {error}',
                      file=sys.stderr, flush=True)
                continue
            print(f'Cancelled replaced carry run {run_id} on {old_carry}', flush=True)
            cancelled.append({'id': run_id, 'head_sha': old_carry})
    return cancelled


if __name__ == '__main__':
    # The carry script uses this entry point for remote fetches and replaced-carry run cleanup.
    if sys.argv[1:2] == ['--cancel-replaced-carry']:
        _, folder_arg, new_arg, live_arg, *pair_args = sys.argv[1:]
        parsed_pairs = [item.split(':', 1) if ':' in item else (item, '') for item in pair_args if item]
        cancel_replaced_carry_runs(folder_arg, new_arg, live_arg, parsed_pairs)
        sys.exit(0)
    try:
        sys.stdout.write(read_command(sys.argv[1:]))
    except CommandFailed as error:
        print(error, file=sys.stderr)
        sys.exit(error.returncode)
