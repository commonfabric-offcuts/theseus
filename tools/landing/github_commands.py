from __future__ import annotations

import re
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


def save_premerge(folder, body, records, write):
    """Retain each attempt by digest, including a first attempt that succeeds late."""
    import hashlib
    import json

    if re.search(r'(?im)^\s*Theseus-Premerge\s*:', body):
        raise RuntimeError('Theseus-Premerge is reserved for the verified GitHub records')
    if set(records) != {'pr', 'run', 'verdict'} or not all(isinstance(v, dict) for v in records.values()):
        raise RuntimeError('The deploy guard did not capture all three GitHub records')
    data = json.dumps(records, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()
    digest = hashlib.sha256(data).hexdigest()
    target = folder / ('PREMERGE-' + digest + '.json')
    if target.exists() or target.is_symlink():
        if target.is_symlink() or not target.is_file() or target.read_bytes() != data:
            raise RuntimeError('The saved pre-merge GitHub records changed')
    else:
        write(target, data)

    # Keep the final trailer block together, including Pipeline and Train-Item.
    body = body.rstrip()
    trailer = 'Theseus-Premerge: ' + digest
    final = body.rsplit('\n\n', 1)[-1]
    separator = '\n' if re.search(r'(?im)^(?:Pipeline|Train-Item):', final) else '\n\n'
    generated = body + separator + trailer + '\n'
    write(folder / 'JUDGED-MERGE-BODY.txt', generated.encode())
    return digest


class CaptureRefused(RuntimeError):
    """The open PR could not be authenticated for this attempt."""


def merge_pull(argv, read_pr, *, number, branch, base, head, tree, read_merge, before_merge,
               on_retry_refusal=None, capture=None):
    """Recover a committed merge, or retry once after a transient failure and a fresh OPEN read."""
    for attempt in range(2):
        recovered = None
        if capture is not None:
            try:
                capture()
            except CaptureRefused:
                if not attempt:
                    raise
                # The first request can commit after our OPEN read. Never retry
                # the write after a refusal. Verify its merge and authority below.
                recovered = read_pr()
                if recovered.get('state') != 'MERGED':
                    raise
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
        elif recovered is not None:
            verified_merge(recovered, number=number, branch=branch, base=base, head=head, tree=tree,
                           read_merge=read_merge)
            return recovered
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


if __name__ == '__main__':
    # The carry script uses this entry point for remote fetches.
    try:
        sys.stdout.write(read_command(sys.argv[1:]))
    except CommandFailed as error:
        print(error, file=sys.stderr)
        sys.exit(error.returncode)
