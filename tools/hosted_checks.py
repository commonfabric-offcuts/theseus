#!/usr/bin/python3 -I
from __future__ import annotations

"""Audit exact committed reads before starting GitHub Checks."""

import argparse
from pathlib import Path
import re
import subprocess
import sys
from urllib.parse import quote

if __name__ == '__main__':
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from tools import ci_input_reads
from tools.landing import github_commands


def start_checks(repo, base, head, repository, branch, *, push):
    """Start one Checks run after the comparison succeeds."""
    ci_input_reads.require(re.fullmatch(r'[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+', repository), 'name the GitHub OWNER/REPO')
    ref = 'refs/heads/' + branch
    ci_input_reads.git(repo, 'check-ref-format', ref)
    counts = ci_input_reads.require_matching_reads(repo, base, head)
    if push:
        command = ['/usr/bin/git', '-C', str(repo), 'push', '--',
                   'https://github.com/' + repository + '.git', head + ':' + ref]
    else:
        remote = github_commands.read_command(
            ['gh', 'api', 'repos/' + repository + '/git/ref/heads/' + quote(branch), '--jq', '.object.sha']).strip()
        ci_input_reads.require(remote == head, 'dispatch branch does not name the audited head ' + head)
        command = ['gh', 'workflow', 'run', 'checks.yml', '--repo', repository, '--ref', branch]
    print('Read audit matched %(paths)d paths and %(read_sites)d read sites '
          'with %(findings)d existing findings.' % counts, flush=True)
    subprocess.run(command, check=True)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo', required=True, type=Path, help='candidate checkout with both commits')
    parser.add_argument('--base', required=True, help='verified base commit')
    parser.add_argument('--head', required=True, help='exact candidate commit')
    parser.add_argument('--repository', required=True, help='GitHub OWNER/REPO')
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--dispatch-ref', metavar='BRANCH', help='dispatch on a branch already at the audited head')
    mode.add_argument('--push-branch', metavar='BRANCH', help='push the audited head to the PR branch')
    args = parser.parse_args(argv)
    try:
        start_checks(args.repo, args.base, args.head, args.repository,
                     args.push_branch if args.push_branch is not None else args.dispatch_ref,
                     push=args.push_branch is not None)
    except (ci_input_reads.Refused, github_commands.CommandFailed, OSError, subprocess.CalledProcessError) as error:
        print('Hosted Checks stopped: %s' % error, file=sys.stderr)
        return 2
    return 0


if __name__ == '__main__':
    sys.exit(main())
