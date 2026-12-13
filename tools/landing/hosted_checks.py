#!/usr/bin/python3 -I
from __future__ import annotations

"""Audit exact committed reads before starting GitHub Checks."""

import argparse
from pathlib import Path
import re
import subprocess
import sys

if __name__ == '__main__':
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from tools import ci_input_reads


def start_checks(repo, base, head, repository, *, push_branch=None):
    """Start one Checks run after the comparison succeeds."""
    ci_input_reads.require(re.fullmatch(r'[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+', repository), 'name the GitHub OWNER/REPO')
    if push_branch is not None:
        ci_input_reads.git(repo, 'check-ref-format', 'refs/heads/' + push_branch)
    counts = ci_input_reads.require_matching_reads(repo, base, head)
    print('Read audit matched %(paths)d paths and %(read_sites)d read sites '
          'with %(findings)d existing findings.' % counts, flush=True)
    # Push the audited value directly. The dispatch tag is named for that
    # value and base. Git accepts its existing value or creates it, and a
    # conflicting tag refuses because this push never forces an update.
    remote = 'https://github.com/' + repository + '.git'
    tag = 'theseus-checks/' + base + '/' + head
    ref = 'refs/tags/' + tag if push_branch is None else 'refs/heads/' + push_branch
    subprocess.run(['/usr/bin/git', '-C', str(repo), 'push', '--no-follow-tags', '--',
                    remote, head + ':' + ref], check=True)
    if push_branch is None:
        subprocess.run(['gh', 'workflow', 'run', 'checks.yml', '--repo', repository, '--ref', tag], check=True)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo', required=True, type=Path, help='candidate checkout with both commits')
    parser.add_argument('--base', required=True, help='verified base commit')
    parser.add_argument('--head', required=True, help='exact candidate commit')
    parser.add_argument('--repository', required=True, help='GitHub OWNER/REPO')
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--dispatch', action='store_true', help='dispatch on a tag pinned to the audited head')
    mode.add_argument('--push-branch', metavar='BRANCH', help='push the audited head to the PR branch')
    args = parser.parse_args(argv)
    try:
        start_checks(args.repo, args.base, args.head, args.repository, push_branch=args.push_branch)
    except (ci_input_reads.Refused, OSError, subprocess.CalledProcessError) as error:
        print('Hosted Checks stopped: %s' % error, file=sys.stderr)
        return 2
    return 0


if __name__ == '__main__':
    sys.exit(main())
