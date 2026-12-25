from __future__ import annotations

import re
import shlex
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


def pr_readiness_refusal(pr, *, number, repo):
    draft = pr.get('isDraft')
    if draft is True:
        command = shlex.join(['gh', 'pr', 'ready', str(number), '--repo', repo])
        return f'PR #{number} is a draft. Run `{command}`, then retry.'
    if draft is not False:
        return f'GitHub did not report the draft state of PR #{number}.'
    return None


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


if __name__ == '__main__':
    # The carry script uses this entry point for remote fetches.
    try:
        sys.stdout.write(read_command(sys.argv[1:]))
    except CommandFailed as error:
        print(error, file=sys.stderr)
        sys.exit(error.returncode)
