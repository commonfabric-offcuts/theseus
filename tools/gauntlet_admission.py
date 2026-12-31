from __future__ import annotations

"""Read-only admission at each caller's effect boundary; not a reservation."""
import json
import datetime
import hashlib
import re
import time
from pathlib import Path

from tools import base_move, train, releases, runner_runtime
from aim_next.judgment import SHA, source_diff


DEV_LOOKAHEAD_BRANCH = train.DEV_RELEASE_BRANCH
DEV_EARLY_BRANCH = 'release/first-01-lookahead'
DEV_LOOKAHEAD_WORKFLOW = '.github/workflows/dev-lookahead-verdict.yml'
LOOKAHEAD_CHECK_INPUTS = ('.github/workflows/checks.yml', '.github/check-baseline.json',
                          '.github/check-weights.json')
_PIPELINE_CHANGED = 'The admission pipeline changed while it was being read; read it afresh'


class Refused(Exception):
    def __init__(self, reason, *, waiter_decision=None):
        super().__init__(reason)
        self.waiter_decision = waiter_decision


def require(holds, words):
    if not holds:
        raise Refused(words)


def _json_call(run, argv, request=None):
    result = run(argv, **({'input': json.dumps(request)} if request is not None else {}))
    require(result.returncode == 0, 'The admission pipeline could not be read; no judged work is authorized')
    try:
        value = json.loads(result.stdout)
    except (ValueError, TypeError):
        raise Refused('The admission pipeline returned no complete JSON answer')
    require(isinstance(value, dict) and not value.get('error'), 'The admission pipeline refused its read')
    return value


def approved(config, run):
    return _approved(config, run, delays=(0, 0.05, 0.1))


def replay_approved(config, run):
    """Explain the final recorded attempt without retrying a fixed set of pages."""
    return _approved(config, run, delays=(0,))


def _approved(config, run, *, delays):
    outcome = getattr(config, 'pipeline_outcome', None)
    instance = getattr(config, 'pipeline_instance', None)
    broker = getattr(config, 'pipeline_broker', None)
    profile = getattr(config, 'pipeline_profile', None)
    require(outcome and instance and bool(broker) != bool(profile),
            'Judged admission needs pipeline_outcome, pipeline_instance and exactly one pipeline_broker or pipeline_profile')
    selected = broker or profile
    require(Path(selected).is_absolute(), 'The admission broker/profile path must be absolute')
    argv = [config.python, '-I', '-B', str(config.live / 'bin/aim-next'),
            '--broker' if broker else '--profile', str(selected)]
    binding = _json_call(run, argv + ['binding']).get('binding')
    require(isinstance(binding, dict) and binding.get('instance_id') == instance,
            'The admission binding belongs to another instance')
    for delay in delays:
        if delay:
            time.sleep(delay)
        snapshot = _approved_pages(run, argv, binding, instance, outcome)
        if snapshot is not None:
            return snapshot
    raise Refused(_PIPELINE_CHANGED)


def _approved_pages(run, argv, binding, instance, outcome):
    """Return None only for a revision crossing. Never carry state into a retry."""
    cursor, seen, pieces, expected, waiting = 0, set(), {}, None, None
    unseen = object()
    open_release = unseen
    for _ in range(1000):
        request = {'v': 1, 'binding': binding, 'view': {'name': 'pipeline',
            'args': {'workspace_id': outcome, 'section': 'now', 'cursor': cursor, 'limit': 100}}}
        page = _json_call(run, argv + ['view', '-'], request)
        require(page.get('instance_id') == instance and page.get('workspace_id') == outcome,
                'The admission pipeline belongs to another instance or outcome')
        require(isinstance(page.get('pipeline'), dict) and page['pipeline'].get('enabled') is True and
                page['pipeline'].get('ships_in_releases') is True, 'Admission needs the enabled release pipeline')
        versions = page.get('relevant_versions')
        version = versions.get('pipeline') if isinstance(versions, dict) else None
        require(type(version) is int and version > 0, _PIPELINE_CHANGED)
        changed = expected is not None and version != expected
        if changed:
            # Validate this page in isolation before retrying. Its approvals,
            # release and pieces need not agree with a different revision.
            waiting, open_release, pieces = None, unseen, {}
        expected = version
        facts = page.get('facts')
        numbers = facts.get('approved_waiting') if isinstance(facts, dict) else None
        require(isinstance(numbers, list) and all(type(n) is int and n > 0 for n in numbers),
                'The admission pipeline omitted its approved/unshipped facts')
        require(waiting is None or set(numbers) == waiting, 'The admission pipeline has inconsistent approval facts')
        waiting = set(numbers)
        require('next_release' in facts, 'The admission pipeline omitted its open-release facts')
        next_release = facts['next_release']
        require(next_release is None or isinstance(next_release, dict) and
                type(next_release.get('release')) is int and next_release['release'] > 0 and
                isinstance(next_release.get('piece_id'), str) and bool(next_release['piece_id']) and
                isinstance(next_release.get('items'), list) and bool(next_release['items']) and
                all(type(n) is int and n > 0 for n in next_release['items']) and
                len(set(next_release['items'])) == len(next_release['items']) and
                isinstance(next_release.get('stage'), dict) and bool(next_release['stage'].get('stage_id')),
                'The admission pipeline has malformed open-release facts')
        require(open_release is unseen or open_release == next_release,
                'The admission pipeline changed its open release while paging')
        open_release = next_release
        pending = waiting | (set(open_release['items']) if open_release else set())
        require(isinstance(page.get('pieces'), list) and isinstance(page.get('items'), list) and 'next_cursor' in page,
                'The admission pipeline answer is incomplete')
        for piece in page['pieces']:
            require(isinstance(piece, dict) and isinstance(piece.get('id'), str) and isinstance(piece.get('items'), list) and
                    all(type(n) is int and n > 0 for n in piece['items']) and
                    (piece.get('stage') is None or isinstance(piece['stage'], dict)),
                    'The admission pipeline has a malformed piece')
            value = {'id': piece['id'], 'items': piece['items'], 'freeze': piece.get('freeze'),
                     'version': piece.get('version'), 'stage': (piece.get('stage') or {}).get('stage_id'),
                     'approval': piece.get('approval')}
            # A later revision can invalidate the snapshot, never a local
            # classification error on this page or an earlier one.
            if not pending.isdisjoint(value['items']):
                _freeze(value)
            require(piece['id'] not in pieces or pieces[piece['id']] == value,
                    'The admission pipeline changed a piece while paging')
            pieces[piece['id']] = value
        # Core pages the item summaries, but every Now header contains all
        # open work pieces. A different page cannot fill a gap in this one.
        require(waiting <= {n for p in page['pieces'] for n in p['items']},
                'The admission pipeline omitted an approved piece')
        if open_release is not None:
            release = page.get('release_piece')
            require(isinstance(release, dict) and release.get('kind') == 'release' and
                    release.get('id') == open_release['piece_id'] and release.get('items') == open_release['items'] and
                    release.get('release_number') == open_release['release'] and
                    release.get('stage') == open_release['stage'] and type(release.get('version')) is int,
                    'The admission pipeline omitted or changed its open-release owner')
            value = {'id': release['id'], 'items': release['items'], 'freeze': release.get('freeze'),
                     'version': release['version'], 'stage': release['stage']['stage_id'], 'release': open_release['release'],
                     'train_sources': release.get('train_sources'), 'train_candidate': release.get('train_candidate')}
            _freeze(value)
            sources, candidate = value['train_sources'], value['train_candidate']
            if sources is not None or candidate is not None:
                # Combine stores the whole judged snapshot on its release.
                single = len(value['items']) == 1
                # For one item the optional commit is only a hint. _sources
                # checks exact identity when admission needs a producer.
                require(isinstance(sources, list) and (single or isinstance(candidate, str) and SHA.fullmatch(candidate)),
                        'The open judged bundle has no exact candidate/source snapshot')
                _source_records(sources, set(value['items']), allow_missing_approval=single)
            require(value['id'] not in pieces or pieces[value['id']] == value,
                    'The admission pipeline changed a release while paging')
            pieces[value['id']] = value
        else:
            require(page.get('release_piece') is None, 'The admission pipeline has an unaccounted open release')
        next_cursor = page['next_cursor']
        if next_cursor is not None:
            require(type(next_cursor) is int and next_cursor > cursor and next_cursor not in seen,
                    'The admission pipeline did not complete its pages')
        if changed:
            return None
        if next_cursor is None:
            return list(pieces.values()), pending, expected
        seen.add(cursor); cursor = next_cursor
    raise Refused('The admission pipeline exceeded its bounded read; no judged work is authorized')


def _freeze(piece):
    freeze = piece.get('freeze')
    if freeze is None:
        return None
    require(isinstance(freeze, dict), 'An approved piece has malformed freeze classification')
    source_version = freeze.get('source_piece_version') if piece.get('release') else piece.get('version')
    if piece.get('release'):
        require(isinstance(freeze.get('source_piece_id'), str) and bool(freeze['source_piece_id']) and
                freeze['source_piece_id'] != piece['id'], 'An open release has no source freeze owner')
    require(type(freeze.get('judged')) is bool and
            all(isinstance(freeze.get(k), str) and SHA.fullmatch(freeze[k]) for k in ('base_commit', 'head_commit')) and
            isinstance(freeze.get('files'), list) and all(isinstance(p, str) and p for p in freeze['files']) and
            type(freeze.get('piece_revision')) is int and type(source_version) is int and
            0 < freeze['piece_revision'] <= source_version and
            isinstance(freeze.get('by'), str) and bool(freeze['by']) and
            type(freeze.get('at_ms')) is int and freeze['at_ms'] > 0 and
            freeze['judged'] == bool(train.guarded(freeze['files'])),
            'An approved piece has malformed or inconsistent freeze classification')
    return freeze


def _approval(piece):
    value = piece.get('approval')
    require(isinstance(value, dict) and all(type(value.get(k)) is int and value[k] > 0 for k in ('at_ms', 'seq')),
            'The approved frozen source has no canonical approval timing')
    require(piece.get('freeze') is not None and value['at_ms'] >= piece['freeze']['at_ms'],
            'The approval predates the current frozen source')
    return value


def _release_sources(piece):
    """A one-item Combine exposes the same freeze twice, before and after the source leaves Wait."""
    sources = piece.get('train_sources')
    require(isinstance(sources, list), 'The open judged release has no source snapshot')
    if len(piece['items']) == 1:
        require(len(sources) == 1 and isinstance(sources[0], dict),
                'The single judged release needs one frozen source')
        source = sources[0]
        # Core reads the current source version for the outer freeze. The
        # train keeps the source version at Combine, before leaving Wait.
        outer = dict(_freeze(piece) or {})
        owner = outer.pop('source_piece_id', None)
        version = outer.pop('source_piece_version', None)
        require(owner == source.get('id') and type(version) is int and
                type(source.get('version')) is int and version >= source['version'] and
                outer == _freeze(source),
                'The single judged release freeze differs from its recorded source')
    return sources


def _own_sources(pieces, waiting, items):
    """The approved frozen judged source(s) of the candidate's item, from the pipeline alone; None when unreadable.

    Returns (approval time, sources, recorded release candidate or None). No Git is read here."""
    try:
        selected, recorded = [], None
        for piece in pieces:
            if not set(piece['items']) & items:
                continue
            if not set(piece['items']) <= items:
                return None
            if piece.get('release'):
                if not isinstance(piece.get('train_candidate'), str):
                    return None
                recorded = piece['train_candidate']
                selected.extend(_release_sources(piece))
            elif not set(piece['items']) <= waiting:
                return None
            else:
                selected.append(piece)
        times, seen, identities = [], set(), set()
        for source in selected:
            if not (isinstance(source, dict) and isinstance(source.get('id'), str) and source['id'] not in identities and
                    isinstance(source.get('items'), list) and bool(source['items']) and
                    all(type(n) is int and n > 0 for n in source['items']) and
                    len(set(source['items'])) == len(source['items']) and not seen.intersection(source['items'])):
                return None
            identities.add(source['id']); seen.update(source['items'])
            freeze = _freeze(source)
            if freeze is None or not freeze['judged']:
                return None
            times.append(_approval(source)['at_ms'])
        return (min(times), selected, recorded) if times and seen == items else None
    except (Refused, KeyError, TypeError, AttributeError):
        return None


def _lands_own_source(config, sources, recorded, candidate, base, run, git):
    """Whether this exact candidate lands those frozen sources; an item number in a trailer is never enough.

    The candidate must be the approved frozen head, the landing's carry of it (live merged into that head,
    parents [approved, live]), or the merge of one of those onto live with the same tree. An open release must
    record this candidate or the source it merges. The frozen files must be the source's actual diff."""
    try:
        def parents(commit):
            return git('rev-list', '--parents', '-n', '1', commit).split()[1:]

        def tree(commit):
            return git('rev-parse', commit + '^{tree}').strip()

        heads, merged = [candidate], parents(candidate)
        if len(merged) == 2 and merged[0] == base and tree(candidate) == tree(merged[1]):
            heads.append(merged[1])
        if recorded is not None and recorded not in heads:
            return False
        for source in sources:
            freeze = source['freeze']
            approved_head = freeze['head_commit']
            if not any(head == approved_head or parents(head) == [approved_head, base] for head in heads):
                return False
            if sorted(source_diff(config.live, freeze['base_commit'], approved_head, run=run)) != sorted(freeze['files']):
                return False
        return bool(sources)
    except (Refused, ValueError, KeyError, TypeError, IndexError, AttributeError):
        return False


def producer_selectors(value):
    """Omission is legacy; any explicit context has a complete positive tuple."""
    selectors = {'run', 'check', 'pr'}
    require(value is None or isinstance(value, dict) and set(value) in (selectors, selectors | {'lookahead'}) and
            all(type(value[k]) is int and value[k] > 0 for k in selectors),
            'Producer selectors must give run, check and pr together as positive integers')
    if value is not None and 'lookahead' in value:
        try:
            ref = base_move.fields(value['lookahead'], 'id archive')
            base_move.number(ref['id'])
            archive = base_move.fields(ref['archive'], 'path sha256')
            base_move.sha(archive['sha256'], 64)
            require(isinstance(archive['path'], str) and Path(archive['path']).is_absolute(),
                    'The Dev lookahead artifact archive path must be absolute')
        except base_move.Refused as error:
            raise Refused(str(error)) from error
    return value


def _protected_lookahead(ref, github, repository, controller, producer, check, base, pr):
    try:
        suffix = '%d-%d-c%d' % (producer['id'], producer['run_attempt'], controller['run_attempt'])
        archive = base_move.controller_archive(ref, github, repository, controller, 'verdict-' + suffix)
        record = base_move.loads(archive['producer.json'])
        verdict = base_move.loads(archive['check-run.json'])
        frozen = record['dev_lookahead']
        association = record['producer']['pull_request']
        comparison = record['base_comparison']
        merge = record['merge']
        require(record['producer']['run_id'] == str(producer['id'])
                and record['producer']['run_attempt'] == str(producer['run_attempt'])
                and record['producer']['head_sha'] == producer['head_sha']
                and record['controller']['run_id'] == str(controller['id'])
                and record['controller']['run_attempt'] == str(controller['run_attempt'])
                and record['controller']['workflow_sha'] == controller['head_sha']
                and record['controller']['workflow_ref'] == repository + '/' + DEV_LOOKAHEAD_WORKFLOW + '@refs/heads/' +
                controller['head_branch'],
                'The Dev lookahead record names another producer or controller')
        require(verdict['name'] == check['name'] == 'Verdict for ' + DEV_LOOKAHEAD_BRANCH
                and verdict['external_id'] == check['external_id'] and verdict['conclusion'] == 'success'
                and verdict['head_sha'] == check['head_sha'],
                'The Dev lookahead artifact names another Verdict')
        require(frozen['current_base'] == base and frozen['source_head'] == producer['head_sha']
                and frozen['tested_base'] == merge['first_parent'] == comparison['at_run']['sha']
                and comparison['at_run']['tree'] == comparison['current']['tree'] == frozen['facts']['predecessor']['tree']
                and merge['tree'] == merge['rebuilt'] == frozen['facts']['candidate_tree']
                and merge['second_parent'] == frozen['source_head']
                and association['base_ref'] == comparison['current']['ref'] == DEV_EARLY_BRANCH
                and association['number'] == comparison['current']['number']
                and comparison['current']['head_sha'] == frozen['source_head']
                and SHA.fullmatch(association['base_sha'])
                and frozen['landing_pr'] == {'number': pr, 'head': producer['head_sha'], 'base': base,
                                             'ref': DEV_LOOKAHEAD_BRANCH},
                'The Dev lookahead Verdict must be refreshed against current live')
        hashes = frozen['comparison']
        require(hashes['known_runs_sha256'] == hashlib.sha256(archive['history/known-runs.json']).hexdigest()
                and hashes['validation_sha256'] == hashlib.sha256(archive['validation.json']).hexdigest(),
                'The protected Dev lookahead comparison inputs differ')
        return dict(frozen, original_pr=association)
    except (base_move.Refused, OSError, ValueError, KeyError, TypeError) as error:
        raise Refused('The protected Dev lookahead record could not be authenticated: ' + str(error)) from error


def _github_reader(config, github):
    repository = getattr(config, 'repository', None)
    require(isinstance(repository, str) and re.fullmatch(r'[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+', repository)
            and isinstance(getattr(config, 'release_branch', None), str) and bool(config.release_branch),
            'Authenticated admission needs the repository and release branch')
    github = github or train.GhCli()
    prefix = 'repos/' + repository

    def get(path):
        try:
            value = github.get(prefix + path)
        except (train.Unreadable, OSError, ValueError) as error:
            raise Refused('The authenticated producer could not be read: ' + str(error))
        require(isinstance(value, dict), 'The authenticated producer read returned no object')
        return value

    return get, github


def _verdict_provenance(get, repository, branch, number):
    check = get('/check-runs/%d' % number)
    require(check.get('id') == number and check.get('status') == 'completed' and
            check.get('name') in ('Verdict', 'Verdict for ' + branch) and
            all((check.get('app') or {}).get(k) == v for k, v in train.VERDICT_APP.items()),
            'The check is not an authenticated protected Verdict')
    url = check.get('details_url')
    match = re.fullmatch(re.escape('https://github.com/' + repository + '/actions/runs/') + r'([1-9][0-9]*)',
                         url or '')
    require(match is not None, 'The Verdict has no separate controller run')
    controller = get('/actions/runs/' + match[1])
    early = controller.get('path') == DEV_LOOKAHEAD_WORKFLOW
    event = 'workflow_dispatch' if early else 'workflow_run'
    workflow_path = DEV_LOOKAHEAD_WORKFLOW if early else '.github/workflows/verdict.yml'
    workflow_name = 'Dev Lookahead Verdict' if early else 'Verdict'
    conclusions = ('success',) if early else ('success', 'failure')
    require(controller.get('id') == int(match[1]) and controller.get('event') == event and
            controller.get('name') == workflow_name and controller.get('path') == workflow_path and
            controller.get('status') == 'completed' and controller.get('conclusion') in conclusions and
            (controller.get('repository') or {}).get('full_name') == repository,
            'The protected Verdict controller is incomplete or foreign')
    identity = controller.get('workflow_id')
    require(type(identity) is int and identity > 0, 'The Verdict workflow is not registered')
    registered = get('/actions/workflows/%d' % identity)
    require(registered.get('id') == identity and registered.get('path') == workflow_path,
            'The Verdict workflow registration differs')
    return check, controller, early


def _require_archive(early, lookahead):
    if early:
        require(lookahead is not None, 'An early Dev Verdict requires its protected lookahead archive')
    else:
        require(lookahead is None, 'The protected lookahead archive requires an early Dev Verdict')


def judgment_ids(judgment):
    """Keep the judgment's complete run and check lists across either train representation."""
    require(isinstance(judgment, dict), 'Judged admission needs its judgment')
    result = {}
    for field in ('producer_runs', 'verdict_checks'):
        values = judgment.get(field)
        require(isinstance(values, list), 'Judged admission needs ' + field)
        result[field] = train.ids([value.get('id') if isinstance(value, dict) else value for value in values], field)
    return result


def _dev_verdict(get, config, producer, judgment):
    runs, checks = [producer['run']], [producer['check']]
    if judgment is not None:
        retained = judgment_ids(judgment)
        runs, checks = retained['producer_runs'], retained['verdict_checks']
        require((producer['run'], producer['check']) == (max(runs), max(checks)),
                'The selected producer and Verdict differ from the retained judgment')
    verdicts = {number: _verdict_provenance(get, config.repository, config.release_branch, number) for number in checks}
    early = any(verdict[2] for verdict in verdicts.values())
    if early:
        require(len(runs) == len(checks) == 1, 'Early Dev evidence needs exactly one producer and one protected Verdict')
    _require_archive(early, producer.get('lookahead'))
    return verdicts[producer['check']]


def _merge_evidence(git, candidate, trained):
    """Read only the file identified by the actual merge commit, beside TRAIN.json."""
    trailer = git('show', '-s', '--format=%(trailers:key=Theseus-Premerge,separator=%x1d)', candidate).strip()
    if not trailer:
        return None, None  # Older merges still require both live PR associations.
    match = re.fullmatch(r'Theseus-Premerge: ([0-9a-f]{64})', trailer)
    require(match is not None, 'Expected exactly one well-formed Theseus-Premerge trailer')
    digest = match[1]
    path = Path(trained['file']).parent / ('PREMERGE-' + digest + '.json')
    try:
        require(path.is_file() and not path.is_symlink(), 'Missing local pre-merge GitHub records')
        raw = path.read_bytes()
        require(base_move.digest(raw) == digest, 'The pre-merge records differ from the merge commit')
        records = base_move.loads(raw)
        base_move.fields(records, 'pr run verdict')
        require(all(isinstance(record, dict) for record in records.values()), 'Malformed pre-merge records')
    except (OSError, ValueError, RecursionError, base_move.Refused) as error:
        raise Refused('Unreadable pre-merge GitHub records: ' + str(error)) from error
    return records, {'sha256': digest, 'records': {
        key: base_move.digest(base_move.canonical(record)) for key, record in records.items()}}


def _check_saved_owners(trained, candidate, tree, saved, pull, run, check):
    """GitHub may drop both PR lists after merge. Match all other stable identities independently."""
    require(trained['kind'] == 'judged-first' and trained['merge_commit'] == candidate and
            trained['merged_tree'] == tree and trained['live'] == pull['base']['sha'] and
            trained['release_branch'] == pull['base']['ref'] and trained['pr'] == pull['number'] and
            trained['judgment']['head'] == run['head_sha'] and pull.get('merged') is True and
            pull.get('merge_commit_sha') == candidate, 'The deployed train differs from the merged PR')
    prior = saved['pr']
    require(prior['merged'] is False and prior['state'] == 'open' and prior['number'] == pull['number'] and
            type(prior['id']) is int and prior['id'] > 0 and prior['id'] == pull['id'] and
            isinstance(prior['head']['ref'], str) and bool(prior['head']['ref']) and all(
                prior[side]['repo']['full_name'] == pull[side]['repo']['full_name'] and
                prior[side]['sha'] == pull[side]['sha'] and prior[side]['ref'] == pull[side]['ref']
                for side in ('head', 'base')), 'The merged PR differs from its pre-merge record')
    producer, verdict = saved['run'], saved['verdict']
    for old, current, key, kind, fields in (
            (producer, run, 'producer_runs', 'run', ('run_attempt', 'run_started_at', 'workflow_id', 'event', 'path')),
            (verdict, check, 'verdict_checks', 'check', ('external_id', 'details_url'))):
        require(all(old[k] == current[k] for k in train.LISTED + fields) and
                dict({k: old[k] for k in train.LISTED}, kind=kind) in trained['judgment'][key],
                'The merged judgment differs from the preserved producer or Verdict')
    require(producer.get('head_branch') == run.get('head_branch') and
            all(producer[key]['full_name'] == run[key]['full_name'] for key in ('repository', 'head_repository')) and
            all(verdict['app'][k] == v for k, v in train.VERDICT_APP.items()),
            'The preserved repository or Verdict application differs')
    return producer, verdict


def _check_repository_ids(pull, run, check, controller, saved):
    """A direct judgment has one repository. Sparse PR links may omit its numeric ID."""
    repos = [controller['repository']]
    snapshots = [(pull, run, check)]
    if saved is not None:
        snapshots.append((saved['pr'], saved['run'], saved['verdict']))
    for pr, producer, verdict in snapshots:
        repos.extend((producer['repository'], producer['head_repository']))
        # The associations have already been validated, including the two-empty-lists exception.
        for linked in [pr] + producer['pull_requests'] + verdict['pull_requests']:
            repos.extend(linked[side].get('repo', {}) for side in ('head', 'base'))
    ids = [repo['id'] for repo in repos if 'id' in repo]
    require(all(type(i) is int and i > 0 for i in ids) and len(set(ids)) <= 1,
            'The GitHub repository IDs are invalid or inconsistent')


def _producer(config, candidate, base, git, selectors, github, *, verdict=None, waive_success=False,
              capture=None, merged_train=None, saved=None):
    get, github = _github_reader(config, github)
    repository, branch = config.repository, config.release_branch
    lookahead = selectors.get('lookahead')
    require(lookahead is None or branch == DEV_LOOKAHEAD_BRANCH,
            'Protected lookahead requires the Dev release branch')
    run = get('/actions/runs/%d' % selectors['run'])
    head = run.get('head_sha')
    require(isinstance(head, str) and SHA.fullmatch(head), 'The producer names no complete source head')
    require(run.get('id') == selectors['run'] and type(run.get('run_attempt')) is int and run['run_attempt'] > 0 and
            run.get('event') == 'pull_request' and run.get('name') == 'Checks' and
            run.get('path') == '.github/workflows/checks.yml' and
            run.get('status') == 'completed' and run.get('conclusion') in ('success', 'failure') and
            (run.get('repository') or {}).get('full_name') == repository and
            (run.get('head_repository') or {}).get('full_name') == repository,
            'The producer is incomplete, cancelled or has a foreign source/workflow')
    for identity, path in ((run.get('workflow_id'), '.github/workflows/checks.yml'),):
        require(type(identity) is int and identity > 0, 'The producer workflow is not registered')
        registered = get('/actions/workflows/%d' % identity)
        require(registered.get('id') == identity and registered.get('path') == path,
                'The producer workflow registration differs')
    stamp = run.get('run_started_at')
    try:
        parsed = datetime.datetime.fromisoformat(stamp.replace('Z', '+00:00')) if isinstance(stamp, str) else None
        require(parsed is not None and parsed.utcoffset() is not None, 'The producer has no authenticated start time')
        started = int(parsed.timestamp() * 1000)
        require(started > 0, 'The producer has no authenticated start time')
    except (ValueError, OverflowError, OSError):
        raise Refused('The producer has no authenticated start time')
    pull = get('/pulls/%d' % selectors['pr'])
    def bound_pr(value, expected=base):
        return isinstance(value, dict) and value.get('number') == selectors['pr'] and \
            (value.get('head') or {}).get('sha') == head and \
            (value.get('base') or {}).get('sha') == expected and (value.get('base') or {}).get('ref') == branch
    require(bound_pr(pull) and (pull['head'].get('repo') or {}).get('full_name') == repository and
            (pull['base'].get('repo') or {}).get('full_name') == repository,
            'The producer PR source or current live base differs')
    check, controller, early = verdict or _verdict_provenance(get, repository, branch, selectors['check'])
    _require_archive(early, lookahead)
    require(controller['id'] != selectors['run'], 'The Verdict has no separate controller run')
    # Only an explicit Dev failure can qualify. All other authentication checks still apply.
    allowed_failure = waive_success and branch == DEV_LOOKAHEAD_BRANCH and check.get('conclusion') == 'failure'
    require(check.get('head_sha') == head and (check.get('conclusion') == 'success' or allowed_failure) and
            check.get('external_id') == '%d-%d' % (selectors['run'], run['run_attempt']),
            'The exact producer attempt has no successful protected Verdict')

    def check_association(owner):
        prs = owner.get('pull_requests')
        require(isinstance(prs, list) and len(prs) == 1 and bound_pr(prs[0]),
                'The producer/Verdict PR binding is missing or stale')
        if capture is not None or saved is not None:
            # GitHub embeds sparse PRs. No optional identity it does supply may contradict the PR.
            linked = prs[0]
            require(linked.get('id', pull['id']) == pull['id'] and
                    linked['head'].get('ref', pull['head']['ref']) == pull['head']['ref'],
                    'The associated PR identity or source branch differs')
            for side in ('head', 'base'):
                repo = linked[side].get('repo', {})
                require(repo.get('full_name', repository) == repository,
                        'The associated PR repository differs')

    if lookahead is None:
        if capture is not None or saved is not None:
            require(run.get('head_branch', pull['head']['ref']) == pull['head']['ref'],
                    'The producer source branch differs from the PR')
        if saved is not None:
            previous = _check_saved_owners(merged_train, candidate, git('rev-parse', candidate + '^{tree}').strip(),
                                           saved, pull, run, check)
            for owner in previous:
                check_association(owner)
        if saved is None or run.get('pull_requests') != [] or check.get('pull_requests') != []:
            for owner in (run, check):
                check_association(owner)
        if capture is not None or saved is not None:
            _check_repository_ids(pull, run, check, controller, saved)
        if capture is not None:
            require(pull.get('merged') is False and pull.get('state') == 'open' and type(pull.get('id')) is int and
                    pull['id'] > 0 and isinstance(pull['head'].get('ref'), str) and bool(pull['head']['ref']),
                    'Pre-merge evidence requires the exact open PR')
            capture.update(pr=pull, run=run, verdict=check)
    protected = None
    if lookahead is not None:
        default = get('').get('default_branch')
        require(isinstance(default, str) and bool(default) and controller.get('head_branch') == default,
                'The Dev lookahead Verdict is not on the protected default branch')
        require((get('/git/ref/heads/' + default).get('object') or {}).get('sha') == controller.get('head_sha'),
                'The protected controller branch moved after the Dev lookahead refresh')
        protected = _protected_lookahead(lookahead, github, repository, controller, run, check, base, selectors['pr'])
        original = protected['original_pr']
        prs = run.get('pull_requests')
        require(isinstance(prs, list) and len(prs) == 1 and prs[0].get('number') == original['number'] and
                (prs[0].get('head') or {}).get('sha') == head and
                (prs[0].get('base') or {}).get('ref') == DEV_EARLY_BRANCH and
                (prs[0].get('base') or {}).get('sha') == original['base_sha'],
                'The original producer PR binding is missing or stale')
    require(git('rev-parse', head + '^{tree}').strip() == git('rev-parse', candidate + '^{tree}').strip(),
            'The candidate tree differs from the authenticated judged source')
    if candidate != head:
        require(git('rev-list', '--parents', '-n', '1', candidate).split()[1:] == [base, head],
                'The landing is not the exact judged source merged onto current live')
    return dict({k: selectors[k] for k in ('run', 'check', 'pr')}, attempt=run['run_attempt'], head_commit=head, base_commit=base,
                tree=git('rev-parse', head + '^{tree}').strip(), started_at_ms=started,
                controller_run=controller['id'], producer_conclusion=run['conclusion'],
                verdict_conclusion=check['conclusion'], verdict_app=dict(train.VERDICT_APP),
                **({'protected_lookahead': protected} if protected is not None else {}))


def _sources(config, pieces, waiting, items, candidate, run, git, judged_head):
    selected = []
    for piece in pieces:
        own = set(piece['items']) & items
        if not own:
            continue
        require(set(piece['items']) <= items, 'A judged bundle omits items of its frozen piece')
        if piece.get('release'):
            require(piece.get('train_candidate') in (candidate, judged_head),
                    'The open judged bundle has no exact candidate/source snapshot')
            selected.extend(_release_sources(piece))
        else:
            require(set(piece['items']) <= waiting, 'The judged bundle includes an unapproved source')
            selected.append(piece)
    result = _source_records(selected, items)
    for source in result:
        freeze = source['freeze']
        git('merge-base', '--is-ancestor', freeze['head_commit'], candidate)
        try:
            paths = source_diff(config.live, freeze['base_commit'], freeze['head_commit'], run=run)
        except ValueError as error:
            raise Refused('The judged bundle frozen source could not be read: ' + str(error))
        require(sorted(paths) == sorted(freeze['files']), 'The judged bundle frozen files differ from actual source')
    return sorted(result, key=lambda source: (source['approval']['at_ms'], source['approval']['seq']))


def _source_records(selected, items, *, allow_missing_approval=False):
    """Validate a complete source list without any Git or producer reads."""
    seen, identities, result = set(), set(), []
    for piece in selected:
        require(isinstance(piece, dict) and isinstance(piece.get('id'), str) and piece['id'] not in identities and
                isinstance(piece.get('items'), list) and bool(piece['items']) and
                all(type(n) is int and n > 0 for n in piece['items']) and
                len(set(piece['items'])) == len(piece['items']) and not seen.intersection(piece['items']),
                'The judged bundle has duplicate or malformed source identities')
        identities.add(piece['id']); seen.update(piece['items'])
        freeze = _freeze(piece)
        require(freeze is not None and freeze['judged'], 'The judged bundle needs every approved judged freeze')
        approval = None if allow_missing_approval and piece.get('approval') is None else _approval(piece)
        result.append({'piece_id': piece['id'], 'items': piece['items'], 'freeze': freeze, 'approval': approval})
    require(seen == items, 'The judged bundle has missing or unapproved items')
    return result


def lookahead_facts(repo, branch, candidate, sources, *, predecessor=None):
    """Read stable Git facts and the caller's independently verified board approvals."""
    require(branch == DEV_LOOKAHEAD_BRANCH, 'Protected lookahead requires the Dev release branch')
    require(Path(repo).is_absolute() and isinstance(candidate, str) and SHA.fullmatch(candidate),
            'Protected lookahead needs an absolute checkout and a complete merge commit')
    require(isinstance(sources, list) and bool(sources), 'Protected lookahead needs approved sources')

    def git(*args):
        return runner_runtime.git(repo, *args)

    def tree(commit):
        return git('rev-parse', commit + '^{tree}').decode('ascii').strip()

    try:
        if predecessor is None:
            parents = git('rev-list', '--parents', '-n', '1', candidate).decode('ascii').split()
            require(len(parents) == 3, 'Protected lookahead requires a merge with two parents')
            _, predecessor, source = parents
            candidate_tree = tree(candidate)
            values = git('show', '-s', '--format=%(trailers:key=Pipeline,valueonly,separator=%x1d)',
                         candidate).decode('utf-8').strip()
            merge_items = sorted(set(releases.trailer_items(values)))
        else:
            require(SHA.fullmatch(predecessor), 'Protected lookahead needs an exact current predecessor')
            source = candidate
            candidate_tree = git('merge-tree', '--write-tree', predecessor, source).decode('ascii').strip()
            require(SHA.fullmatch(candidate_tree), 'The Dev candidate could not be rebuilt on current live')
            merge_items = []
        require(tree(source) == candidate_tree, 'Protected lookahead candidate differs from its frozen source tree')
        effective_diff = git('diff', '--raw', '--no-renames', '--no-abbrev', '--no-ext-diff',
                             '--no-textconv', '-z', predecessor, candidate)
        check_inputs = {}
        for name, commit in (('predecessor', predecessor), ('candidate', candidate)):
            check_inputs[name] = {
                path: git('rev-parse', '--verify', commit + ':' + path).decode('ascii').strip()
                for path in LOOKAHEAD_CHECK_INPUTS
            }
        return {'version': 2, 'branch': branch, 'candidate_tree': candidate_tree, 'source_head': source,
                'predecessor': {'tree': tree(predecessor), 'schema': runner_runtime.schema(repo, predecessor)},
                'sources': sources, 'merge_items': merge_items,
                'changes_sha256': hashlib.sha256(effective_diff).hexdigest(),
                'check_inputs': check_inputs}
    except (runner_runtime.Refused, releases.Malformed, OSError, UnicodeError) as error:
        raise Refused('Could not read protected lookahead inputs from Git') from error


def verify_lookahead_facts(frozen, observed):
    """Compare source facts after independently authenticating the protected record."""
    require(isinstance(frozen, dict) and frozen.keys() == observed.keys(),
            'The protected lookahead freeze record is incomplete')
    for key, value in observed.items():
        require(frozen[key] == value, 'The protected lookahead ' + key + ' changed')


def admit(config, candidate, run, *, started_landing=False, producer=None, github=None, judgment=None,
          capture=None, merged_train=None):
    producer = producer_selectors(producer)
    require(judgment is None or producer is not None, 'A retained judgment needs its producer selectors')
    lookahead = producer is not None and 'lookahead' in producer
    require(capture is None or (type(capture) is dict and not capture and not started_landing and
                                producer is not None and not lookahead and merged_train is None),
            'Pre-merge capture requires a new buffer and a direct judged preflight')
    require(isinstance(candidate, str) and SHA.fullmatch(candidate), 'Admission names the full candidate commit')
    def git(*args):
        answer = run(['git', '-C', str(config.live)] + list(args))
        require(answer.returncode == 0, 'The admission candidate is not a fast-forward of live' if args[0] == 'merge-base'
                else 'The admission candidate/base diff could not be read')
        return answer.stdout
    base = git('rev-parse', 'HEAD').strip()
    require(SHA.fullmatch(base), 'The admission release base is not a full commit')
    try:
        # Ordinary heads still do not consult the pipeline or start a gauntlet.
        # The binder checks ancestry here; admission keeps its judged check below.
        paths = source_diff(config.live, base, candidate, run=run, check_ancestry=False)
    except ValueError as error:
        raise Refused('The admission candidate/base diff could not be read: ' + str(error))
    guarded = train.guarded(paths)
    if not guarded:
        require(capture is None, 'Pre-merge records require a judged change')
        require(not lookahead, 'Protected lookahead is only used for a judged Dev train')
        return {'judged': False, 'base_commit': base, 'head_commit': candidate, 'blocked': []}
    git('merge-base', '--is-ancestor', base, candidate)
    items = set()
    for line in git('log', '--format=%(trailers:key=Pipeline,valueonly,separator=%x1d)', base + '..' + candidate).splitlines():
        if line.strip():
            try:
                items.update(releases.trailer_items(line.strip()))
            except releases.Malformed as error:
                raise Refused(str(error))
    require(len(items) <= 1 or producer is not None,
            'A judged bundle needs its complete authenticated producer/Verdict context')
    pieces, waiting, version = approved(config, run)
    blocked = []
    for piece in pieces:
        pending = sorted(set(piece['items']) if piece.get('release') else (set(piece['items']) & waiting) - items)
        if not pending:
            continue
        freeze = _freeze(piece)
        if freeze is not None and freeze['judged']:
            continue
        blocked.append({'piece_id': piece['id'], 'items': pending, 'unclassified': freeze is None, 'piece': piece})
    context, sources, passed = None, [], []
    # Do not expose a snapshot until source, approval order and all other gates pass.
    pending_capture = {} if capture is not None else None
    saved = receipt = None
    if (started_landing is True and merged_train is not None and merged_train.get('kind') == 'judged-first'
            and not lookahead and 'scoped' not in merged_train and 'base_move' not in merged_train):
        saved, receipt = _merge_evidence(git, candidate, merged_train)
    bound = []

    def approval_order(rows):
        """(later, remaining) of these blockers by approval order, or None when the rule does not apply.

        A single judged change waits only for ordinary work approved no later than itself.
        Unclassified pieces, an open release and an own approval that is unreadable or not
        bound to this exact candidate block as before. Git is read only when a waiter would pass."""
        if not rows or len(items) != 1 or lookahead:
            return None
        own = _own_sources(pieces, waiting, items)
        if own is None:
            return None
        later, remaining = [], []
        for row in rows:
            piece = row['piece']
            try:
                approval = None if row['unclassified'] or piece.get('release') else _approval(piece)
            except Refused:
                approval = None
            if approval is not None and approval['at_ms'] > own[0]:
                later.append({'piece_id': piece['id'], 'items': row['items'], 'approved_at_ms': approval['at_ms'],
                              'after_judged_approval_ms': own[0]})
            else:
                remaining.append(row)
        if later:
            if not bound:
                bound.append(_lands_own_source(config, own[1], own[2], candidate, base, run, git))
            if not bound[0]:
                return None
        return later, remaining

    if producer is not None:
        try:
            verdict = None
            if getattr(config, 'release_branch', None) == DEV_LOOKAHEAD_BRANCH:
                # Every retained Verdict is classified before selecting the admission path.
                get, github = _github_reader(config, github)
                verdict = _dev_verdict(get, config, producer, judgment)
            needs_producer = len(items) > 1 or bool(blocked) or lookahead
            if needs_producer or capture is not None or saved is not None:
                # Even an empty queue can gain a waiter between preflight and deploy.
                # In that case authenticate the records, without granting producer credit.
                cleared = approval_order(blocked)
                waive = cleared is not None and bool(cleared[0]) and not cleared[1]
                verified = _producer(config, candidate, base, git, producer, github, verdict=verdict,
                                     waive_success=waive or not needs_producer, capture=pending_capture,
                                     merged_train=merged_train, saved=saved)
                if needs_producer:
                    context = verified
        except (AttributeError, KeyError, IndexError, TypeError) as error:
            raise Refused('The authenticated producer context is malformed: ' + str(error))
    if len(items) > 1 or (blocked or lookahead) and context is not None:
        sources = _sources(config, pieces, waiting, items, candidate, run, git, context['head_commit'])
        require(all(source['approval']['at_ms'] <= context['started_at_ms'] for source in sources),
                'The judged bundle contains a source approved after its producer began')
        if context['verdict_conclusion'] == 'failure':
            # Validate the same sources and timing as a successful producer before discarding it.
            passed.extend(cleared[0])
            blocked, context, sources = [], None, []
    if lookahead:
        frozen = context.pop('protected_lookahead')
        observed = lookahead_facts(config.live, config.release_branch, candidate, sources,
                                   predecessor=base if candidate == context['head_commit'] else None)
        verify_lookahead_facts(frozen['facts'], observed)
        context['lookahead'] = {'artifact': producer['lookahead']['id'], 'tested_base': frozen['tested_base'],
                                'candidate_tree': observed['candidate_tree']}
    if context is not None:
        remaining = []
        for row in blocked:
            piece = row['piece']
            try:
                approval = _approval(piece)
            except Refused:
                approval = None
            if not row['unclassified'] and not piece.get('release') and approval is not None and \
                    approval['at_ms'] > context['started_at_ms']:
                passed.append({'piece_id': piece['id'], 'items': row['items'], 'approved_at_ms': approval['at_ms']})
            else:
                remaining.append(row)
        blocked = remaining
    cleared = approval_order(blocked)
    if cleared is not None and cleared[0]:
        passed.extend(cleared[0])
        blocked = cleared[1]
    if blocked:
        names = '; '.join('%s (items %s%s)' % (p['piece_id'], ', '.join(map(str, p['items'])),
                         ', classification missing' if p['unclassified'] else '') for p in blocked)
        raise Refused('Approved, unshipped work is waiting: %s. Land ordinary heads first (classify unknown freezes), '
                      'then carry and rerun the judged head on live; nothing else waits on its gauntlet.' % names,
                      waiter_decision={'pipeline_revision': version, 'passed_waiters': passed})
    if capture is not None:
        capture.update(pending_capture)
    return {'judged': True, 'base_commit': base, 'head_commit': candidate, 'guarded_paths': guarded,
            'items': sorted(items), 'pipeline_revision': version, 'blocked': [],
            'sources': sources, 'producer': context, 'passed_waiters': passed,
            **({'premerge': receipt} if receipt is not None else {})}
