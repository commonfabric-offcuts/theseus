from __future__ import annotations

"""Read the installed admission guard against a proposed merge's local objects."""

import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys


GUARD_POLICY_FILES = (
    'tools/deploy.py', 'tools/gauntlet_admission.py', 'tools/train.py',
    'tools/releases.py', 'aim_next/judgment.py',
)


class Refused(Exception):
    pass


def require(condition, reason):
    if not condition:
        raise Refused(reason)


def installed_deployment(manifest):
    record = json.loads(manifest.read_text())
    checkout = Path(record['checkout'])
    tool = Path(record['tool'])
    require(checkout.is_absolute() and tool.is_absolute(), 'The installed guard needs absolute tool and checkout paths')
    checked = [(tool.resolve(), record['tool_sha256'])]
    checked.extend(((checkout / name).resolve(), digest) for name, digest in record['verified_file_sha256'].items())
    for path, digest in checked:
        require(hashlib.sha256(path.read_bytes()).hexdigest() == digest, 'Installed guard bytes differ for ' + path.name)
    verified = {path for path, _ in checked}
    missing = [name for name in GUARD_POLICY_FILES if (checkout / name).resolve() not in verified]
    require(not missing, 'The manifest does not verify installed admission policies: ' + ', '.join(missing))
    module_path = (checkout / 'tools/deploy.py').resolve()
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(checkout))
    from tools import deploy
    require(Path(deploy.__file__).resolve() == module_path, 'The deploy module came from a different checkout')
    return deploy


def local_git(repo, *args):
    require(args[0] in ('rev-parse', 'rev-list', 'log', 'diff', 'merge-base'), 'Preflight only reads Git objects')
    if args[0] == 'log':
        args = ('log', '--no-show-signature', *args[1:])
    return subprocess.run(['git', '-C', str(repo), *args], capture_output=True, text=True,
                          env=dict(os.environ, GIT_NO_LAZY_FETCH='1', GIT_OPTIONAL_LOCKS='0'))


def preflight(deployment, config, repo, candidate, planned, *, predecessor=None, predecessor_tree=None,
              freeze_lookahead=False, frozen_lookahead=None):
    guard = deployment.gauntlet_admission
    check_lookahead = frozen_lookahead is not None
    protected_lookahead = freeze_lookahead or check_lookahead
    report = {'status': 'refused', 'refusal': None, 'live_commit': None,
              'predecessor_kind': 'live' if predecessor is None else 'lookahead',
              'predecessor_commit': predecessor, 'candidate_commit': candidate,
              'predecessor_tree': None, 'candidate_tree': None, 'guarded_paths': [],
              'pipeline_trailers': [], 'planned_items': sorted(planned), 'items': [], 'count': None,
              'pipeline_revision': None, 'observed_waiters': [], 'source_snapshot': [],
              'verified_sources': [], 'protected_verdict': None}
    read_errors = (Refused, guard.Refused, OSError, ValueError, TypeError, KeyError, AttributeError,
                   subprocess.CalledProcessError)

    def git(*args, root=repo):
        answer = local_git(root, *args)
        require(answer.returncode == 0, 'Could not read Git objects for ' + ' '.join(args))
        return answer.stdout.strip()

    # The real guard gets its base from HEAD and normally looks for the merge
    # beside the running instance. Substitute just the Git repository and HEAD
    # read for this calculation. The bound CLI still comes from actual live.
    board_reads = {}
    replay = False

    def read(argv, **kwargs):
        if argv[:3] == ['git', '-C', str(config.live)]:
            if argv[3:] == ['rev-parse', 'HEAD']:
                return subprocess.CompletedProcess(argv, 0, base + '\n', '')
            return local_git(repo, *argv[3:])
        board = [config.python, '-I', '-B', str(config.live / 'bin/aim-next')]
        selected = ['--broker', str(config.pipeline_broker)] if config.pipeline_broker else [
            '--profile', str(config.pipeline_profile)]
        require(argv[:6] == board + selected and argv[6:] in (['binding'], ['view', '-']),
                'The installed guard requested an operation outside read-only Git and pipeline access')
        key = (tuple(argv), kwargs.get('input'))
        # A retry must read fresh pages. Replay only for the explanation below,
        # so it sees the same final attempt as the guard, including read errors.
        if not replay:
            try:
                board_reads[key] = deployment.run(argv, **kwargs)
            except read_errors as error:
                board_reads[key] = error
        require(key in board_reads, 'The admission pipeline answer is incomplete')
        if isinstance(board_reads[key], Exception):
            raise board_reads[key]
        return board_reads[key]

    try:
        require(isinstance(candidate, str) and guard.SHA.fullmatch(candidate), 'Admission names the full candidate commit')
        require(planned and all(type(item) is int and item > 0 for item in planned), 'Name the planned release item or items')
        live = report['live_commit'] = git('rev-parse', 'HEAD', root=config.live)
        base = report['predecessor_commit'] = live if predecessor is None else predecessor
        require(isinstance(base, str) and guard.SHA.fullmatch(base), 'The admission release base is not a full commit')
        require(predecessor is None or predecessor_tree and guard.SHA.fullmatch(predecessor_tree),
                'A lookahead predecessor needs its expected full tree')
        require(not freeze_lookahead or predecessor is not None,
                'A protected lookahead freeze needs a proposed predecessor')
        require(not check_lookahead or predecessor is None,
                'Protected lookahead verification uses the actual live predecessor')
        report['predecessor_tree'] = git('rev-parse', '--verify', base + '^{tree}')
        report['candidate_tree'] = git('rev-parse', '--verify', candidate + '^{tree}')
        require(predecessor_tree is None or report['predecessor_tree'] == predecessor_tree,
                'The predecessor tree differs from the expected tree')
        if predecessor is not None:
            require(local_git(repo, 'merge-base', '--is-ancestor', live, base).returncode == 0,
                    'The lookahead predecessor is not a fast-forward of current live')
        parents = git('rev-list', '--parents', '-n', '1', candidate).split()
        require(len(parents) == 3 and parents[1] == base,
                'The proposed merge must have the predecessor as its first parent; a source head is insufficient')
        require(report['candidate_tree'] == git('rev-parse', '--verify', parents[2] + '^{tree}'),
                'The proposed merge tree differs from its source parent tree')

        paths = guard.source_diff(repo, base, candidate, run=lambda argv: local_git(repo, *argv[3:]))
        guarded = report['guarded_paths'] = guard.train.guarded(paths)
        require(not protected_lookahead or guarded, 'Ordinary carries use the ordinary preflight')
        records = []
        fmt = '--format=%H%x1f%(trailers:key=Pipeline,valueonly,separator=%x1d)'
        for record in git('log', '-z', fmt, base + '..' + candidate).split('\0'):
            commit, _, words = record.partition('\x1f')
            items = [item for line in words.splitlines() if line.strip()
                     for item in guard.releases.trailer_items(line.strip())]
            if items:
                records.append({'commit': commit, 'items': items})
        report['pipeline_trailers'] = records
        items = {item for row in records for item in row['items']}
        report['items'] = sorted(items)
        merger_items = next((set(row['items']) for row in records if row['commit'] == candidate), set())
        require(merger_items == set(planned), 'The proposed merge does not name the planned Pipeline items in its own trailer')
        report['count'] = ('bundle' if len(items) > 1 else 'single') if guarded else 'ordinary'
        report['protected_verdict'] = 'pending' if guarded and len(items) > 1 else 'not required'
    except read_errors as error:
        report['refusal'] = str(error)
        return report

    try:
        decision = guard.admit(config, candidate, read)
        # This read has no authenticated producer. Any waiter it passed
        # relied on approval order, which never applies to protected runs.
        if protected_lookahead:
            require(not decision['passed_waiters'], 'Protected lookahead cannot pass waiters by approval order')
        report['passed_waiters'] = []
        report['status'] = 'ready for early checks'
    except read_errors as error:
        report['refusal'] = str(error)
        # A refusal may have cleared some waiters before finding a blocker.
        # Older installed guards have no such evidence. Protected reads never
        # clear a waiter by source approval order, even on mixed refusals.
        decision = (getattr(error, 'waiter_decision', None)
                    if isinstance(error, guard.Refused) and not protected_lookahead else None)
    if not guarded:
        return report

    # A bundle can be refused before admission reads the board at all.
    replay = bool(board_reads)
    try:
        # Older installed guards already read just once.
        snapshot = getattr(guard, 'replay_approved', guard.approved) if replay else guard.approved
        pieces, waiting, report['pipeline_revision'] = snapshot(config, read)
        blocked = []
        for piece in pieces:
            if set(piece['items']) & items:
                sources = piece.get('train_sources') if piece.get('release') else [piece]
                report['source_snapshot'].extend({
                    'piece_id': source.get('id'), 'items': source.get('items'),
                    'piece_revision': source.get('version'), 'freeze': source.get('freeze'),
                    'approval': source.get('approval'),
                } for source in sources or [])
            pending = set(piece['items']) if piece.get('release') else (set(piece['items']) & waiting) - items
            if pending:
                freeze = guard._freeze(piece)
                if not freeze or not freeze['judged']:
                    blocked.append({'piece_id': piece['id'], 'items': sorted(pending),
                                    'unclassified': freeze is None, 'approval': piece.get('approval')})
        report['observed_waiters'] = blocked
        if decision and decision.get('passed_waiters'):
            if decision.get('pipeline_revision') != report['pipeline_revision']:
                report.update(status='refused', refusal='The pipeline changed while verifying passed waiters')
                return report
            report['passed_waiters'] = decision['passed_waiters']
        if blocked and len(items) == 1:
            report['protected_verdict'] = 'would read with producer context'
    except read_errors as error:
        report['snapshot_refusal'] = str(error)
        if protected_lookahead:
            report.update(status='refused', refusal=str(error))
        return report

    if len(items) > 1 or blocked or protected_lookahead:
        try:
            report['verified_sources'] = guard._sources(config, pieces, waiting, items, candidate,
                                                        read, git, parents[2])
            if protected_lookahead and report['refusal'] is None:
                require(items == set(planned), 'Protected lookahead ranges must match the planned items')
                observed = guard.lookahead_facts(repo, config.release_branch, candidate, report['verified_sources'])
                if check_lookahead:
                    guard.verify_lookahead_facts(frozen_lookahead, observed)
                    report['freeze_matches'] = True
                else:
                    proposal = subprocess.check_output(
                        ['git', '-C', str(repo), 'cat-file', 'commit', candidate],
                        env=dict(os.environ, GIT_NO_LAZY_FETCH='1'))
                    require(0 < len(proposal) <= 16384, 'The proposed merge commit exceeds the freeze input bound')
                    report['freeze'] = observed
                    report['freeze_input'] = {
                        'facts': observed,
                        'proposal': {'commit': candidate, 'object': base64.b64encode(proposal).decode('ascii')},
                    }
        except read_errors as error:
            report['source_refusal'] = str(error)
            if protected_lookahead:
                report.update(status='refused', refusal=str(error))
    return report


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('candidate', help='full proposed merge commit')
    parser.add_argument('--item', action='append', type=int, required=True, help='planned item, repeat for a bundle')
    parser.add_argument('--guard', type=Path, required=True, help='verified installed deploy guard manifest')
    parser.add_argument('--config', type=Path, required=True, help='actual live deploy config')
    parser.add_argument('--repo', type=Path, required=True, help='checkout already containing the proposed merge')
    parser.add_argument('--predecessor', help='full commit expected before a lookahead landing')
    parser.add_argument('--predecessor-tree', help='full expected tree of the predecessor')
    lookahead = parser.add_mutually_exclusive_group()
    lookahead.add_argument('--freeze-lookahead', action='store_true',
                           help='record the Dev source and approval facts for a protected lookahead')
    lookahead.add_argument('--verify-lookahead', type=Path, metavar='REPORT',
                           help='compare a saved source freeze against actual Dev without issuing a Verdict')
    options = parser.parse_args(argv)
    try:
        deployment = installed_deployment(options.guard)
        try:
            config = deployment.load_config(options.config)
        except deployment.Refused as error:
            raise Refused(str(error)) from error
        frozen = None
        if options.verify_lookahead is not None:
            frozen = json.loads(options.verify_lookahead.read_text())['freeze']
            require(isinstance(frozen, dict), 'The protected lookahead report lacks freeze facts')
        answer = preflight(deployment, config, options.repo.resolve(), options.candidate, options.item,
                           predecessor=options.predecessor, predecessor_tree=options.predecessor_tree,
                           freeze_lookahead=options.freeze_lookahead, frozen_lookahead=frozen)
    except (Refused, OSError, ValueError, TypeError, KeyError, AttributeError, ImportError) as error:
        answer = {'status': 'refused', 'refusal': str(error)}
    print(json.dumps(answer, indent=2, sort_keys=True))
    return int(answer['refusal'] is not None)


if __name__ == '__main__':
    sys.exit(main())
