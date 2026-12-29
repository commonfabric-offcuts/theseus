"""Record source and service verification after the dossier and cards read back."""
from __future__ import annotations

import hashlib
from http.client import HTTPConnection, HTTPException
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
from urllib.parse import quote

sys.path.insert(0, str(Path(__file__).resolve().parent))
import config  # noqa: E402
import startup_archive_carry  # noqa: E402
from cleanup_released_work import releases  # noqa: E402
from decisions import carry_refusal  # noqa: E402
from aim_next.ordinary_landing import VERDICT, audit_decision, independent_auditors, piece_build_lanes  # noqa: E402
from github_commands import CommandFailed, read_command  # noqa: E402
from landing_path_reading import Recorder, Refused, _atomic_write, _json_bytes  # noqa: E402
from release_group import require_group_archive, verify_carry, verify_premerge_packet  # noqa: E402
from released_evidence_archive import regular_file, sync_directory  # noqa: E402

SHA = re.compile(r'[0-9a-f]{40}')
SERVICE_TIMER = re.compile(r'launchctl|launchd|\.plist|crontab|setInterval|threading\.Timer|'
                           r'[Dd]aemon|subprocess\.Popen|\bPopen\(|os\.system')


def require(condition, message):
    if not condition:
        raise Refused(message)


def read_json(path):
    with regular_file(path) as source:
        return json.load(source)


def git(live, *args, env=None):
    return subprocess.run(['git', '-C', str(live), *args], env=env,
                          capture_output=True, check=True, timeout=15).stdout


def ref(live, name):
    return git(live, 'rev-parse', '--verify', name).decode().strip()


def get_local(port, path, limit):
    connection = HTTPConnection('127.0.0.1', port, timeout=5)
    try:
        connection.request('GET', path, headers={'Accept-Encoding': 'identity'})
        response = connection.getresponse()
        require(response.status == 200, 'The local server replied %s for %s' % (response.status, path))
        content = response.read(limit + 1)
        require(len(content) <= limit, 'The local server response exceeded the bound for %s' % path)
        return content
    finally:
        connection.close()


def current_service(settings, recorder, record, live):
    settings_file = Path(settings['coordinator']) / 'deploy-trains.json'
    deployment = read_json(settings_file)
    port = deployment['port']
    require(type(port) is int and 0 < port < 65536
            and Path(deployment['live']).resolve() == live
            and Path(deployment['instance']).resolve() == Path(settings['instance']).resolve(),
            'The local service must come from the selected landing instance')
    require(not git(live, 'status', '--porcelain'), 'The live checkout is dirty')
    # Use the released checkout's build rules, including its startup module graph.
    sys.path.insert(0, str(live))
    try:
        from aim_next.web_build import load
        expected = load(live / 'web')
    finally:
        sys.path.pop(0)
    build = json.loads(get_local(port, '/api/build', 4096))['build']
    require(build == expected.stamp, 'The local server build stamp differs from the released checkout')
    page = get_local(port, '/', 2 * 1024 * 1024)
    entry = '/b/%s/app.mjs' % build
    require(entry.encode() in page, 'The activated page does not use the served build')
    assets = {}
    for name in sorted(expected.files.keys() | expected.startup_modules.keys()):
        path = '/b/%s/%s' % (build, name)
        source = expected.asset(path)
        if source is None:
            continue
        body = get_local(port, quote(path), len(source))
        require(body == source, 'Served %s differs from the released asset' % name)
        assets[name] = hashlib.sha256(body).hexdigest()
    health = recorder.view('health', {})
    observed = health.get('release') or {}
    runner = health.get('runner') or {}
    require(runner.get('live') is True, 'The bound Health view did not confirm a live runner')
    require((observed.get('release'), observed.get('commit')) == (record['release'], record['commit'])
            and ref(live, 'HEAD') == record['commit']
            and json.loads(get_local(port, '/api/build', 4096)).get('build') == build,
            'Live changed during post-publication verification')
    remote_ref = 'refs/heads/' + settings['release_branch']
    remote = read_command(['git', '-C', str(live), 'ls-remote', '--refs', settings['remote'], remote_ref])
    require(remote.split() == [record['commit'], remote_ref] and not git(live, 'status', '--porcelain'),
            'The release ref or checkout changed during verification')
    return {'observed': 'live', 'build': {'stamp': build, 'entry': entry,
                                          'startup_modules': len(expected.startup_modules)},
            'served_assets': assets, 'runner': {'live': True, 'state': runner.get('state')},
            'read_ms': health.get('read_ms')}


def check_activation(live, base, merge):
    additions = git(live, 'diff', '--no-ext-diff', '--unified=0', base, merge, '--',
                    'aim_next', 'bin', 'web', 'tools', '.github',
                    ':(exclude)tools/landing/verify_published_release.py').decode(errors='replace').splitlines()
    service_additions = []
    path = ''
    for line in additions:
        if line.startswith('+++ '):
            path = line[4:]
        elif line.startswith('+') and SERVICE_TIMER.search(line[1:]):
            service_additions.append({'path': path, 'line': line[1:]})

    def grep(pattern, area):
        process = subprocess.run(['git', '-C', str(live), 'grep', '-n', '-E', pattern, merge, '--', area],
                                 capture_output=True, text=True, timeout=15)
        if process.returncode not in (0, 1):
            process.check_returncode()
        return [line.split(':', 1)[1] for line in process.stdout.splitlines()]

    callers = [line for line in grep(r'_pin_due_schedule\(|_deliver_schedule_run\(', 'aim_next')
               if not re.search(r'\bdef _(?:pin_due_schedule|deliver_schedule_run)\(', line)]
    registered = grep(r'"schedule[._a-z]*"', 'aim_next/validation.py')
    return {'service_timer_additions': service_additions, 'schedule_callers': callers,
            'schedule_registrations': registered}


def check_reviewed_resolution(live, recorder, record, spec, rows, row, member):
    reason = 'The conflict in item %s needs Audit approval of its exact carry' % member['number']
    train = (record.get('measurements') or {}).get('train') or {}
    audit = member.get('audit') or {}
    review_id = audit.get('message_id')
    revision = audit.get('revision')
    carry = member['carry']
    require(train.get('kind') == 'ordinary' and train.get('group_head') == spec['source'] and train.get('items') == rows
            and isinstance(review_id, str) and bool(review_id) and review_id == row.get('review')
            and type(revision) is int and revision > 0
            and git(live, 'rev-parse', carry + '^@').decode().splitlines()
            == [member['frozen_head'], spec['base']], reason)
    message = recorder.view('source', {'source_ref': {'kind': 'message', 'id': review_id}})
    require(message.get('revision') == revision and message.get('author_kind') == 'agent'
            and not (message.get('withheld') or message.get('removal') or message.get('whisper')), reason)
    first = next((line.strip() for line in (message.get('body') or '').splitlines()
                  if line.strip() and not line.lstrip().startswith('>')), '')
    verdict = VERDICT.fullmatch(first)
    require(verdict is not None and (verdict['status'].lower(), verdict['items'], verdict['head'].lower())
            == ('ship', str(member['number']), carry), reason)


def shipped_piece(recorder, spec, record):
    """Recover the source of this release, even after combination emptied its member list."""
    number, = spec['items']
    item = recorder.view('pipeline_item', {'workspace_id': recorder.settings['workspace'], 'number': number})['item']
    pieces = [p for p in item['pieces'] if p['kind'] == 'piece' and p['id'] == spec.get('piece')]
    shipped = [p for p in item['pieces'] if p['kind'] == 'release' and p['commit'] == record['commit']]
    require(len(pieces) == len(shipped) == 1, 'The shipped item must identify one source and one release')
    piece, release = pieces[0], shipped[0]
    freeze, approval = piece['freeze'], piece['approval']
    require(item['number'] == number and item['shipped']['release'] == record['release']
            and release['items'] == [number] and release['source_piece_ids'] == [piece['id']]
            and any(s['left_outcome'] == 'shipped' for s in release['stages_so_far'])
            and piece['topic']['id'] == spec['topic'] and freeze['head_commit'] == spec.get('approved_head')
            and freeze['judged'] is False and type(approval['seq']) is int and approval['seq'] > 0
            and freeze['at_ms'] <= approval['at_ms'],
            'The shipped source and approved freeze must match the single carry')
    return piece


def resolution_review(recorder, spec, piece):
    freeze, approval, path = piece['freeze'], piece['approval'], piece['landing_path']
    review, = [s for s in piece['stages_so_far'] if s['stage_id'] == 'review'
               and s['left_outcome'] == 'approved' and s['left_ms'] == approval['at_ms']]
    wait, = [s for s in piece['stages_so_far'] if s['stage_id'] == 'wait'
             and s['left_outcome'] == 'combined' and s['entered_ms'] == approval['at_ms']]
    # Combination invalidates the transient landing offer. Its recorded observation
    # still ties the carry to the freeze revision and exact approval that shipped.
    require(path['path'] == 'ordinary' and path['base_commit'] == spec['base']
            and path['carry_commit'] == spec['source'] and path['observation']['approval'] == approval
            and path['observation']['freeze_revision'] == freeze['piece_revision'],
            'The ordinary landing observation must bind this approved freeze and carry')
    workspace = recorder.settings['workspace']
    clock = recorder.view('pipeline_clock', {'piece_id': piece['id']})['clock']
    roles = recorder.view('role_stations', {'workspace_id': workspace})
    indices = roles['stations']['audit']
    require(roles['workspace_id'] == clock['workspace_id'] == workspace and clock['piece_id'] == piece['id']
            and clock['items'] == spec['items']
            and all(type(i) is int and 0 <= i < len(roles['holders']) for i in indices),
            'The single carry needs its original build lanes and current Audit holders')
    authors = independent_auditors([roles['holders'][i]['actor_id'] for i in indices],
                                   freeze['by'], recorder.settings['seat'], piece_build_lanes(clock))
    return current_resolution_verdict(recorder, spec, authors, review['round'], approval['at_ms'], wait['left_ms'])


def current_resolution_verdict(recorder, spec, authors, review_round, approved, combined):
    """Read newest first. A train reference locates a message, never grants approval."""
    number, = spec['items']
    reason = 'Item %s needs a current, unedited Audit verdict for this exact resolution' % number
    locators = re.findall(r'(?<!\w)(?:#[1-9][0-9]*|m-[0-9a-f]{32})(?!\w)', spec['review'])
    require(len(locators) == 1 and authors, reason)
    args = {'topic_id': spec['topic'], 'direction': 'before', 'limit': 50}
    while True:
        page = recorder.view('topic_messages', args)
        for row in reversed(page['items']):
            if row['sent_ms'] < approved:
                raise Refused(reason)
            if row['author_id'] not in authors or row['whisper']:
                continue
            # Feed words may be truncated. Read the full current public source,
            # including for any later decision that could supersede this one.
            ref = {'kind': 'message', 'id': row['id']}
            message = recorder.view('source', {'source_ref': ref})
            require(message['source_ref'] == ref and message['topic_id'] == row['topic_id'] == spec['topic']
                    and message['author'] == row['author_id'] and message['author_kind'] == row['author_kind'] == 'agent'
                    and message['seq'] == row['seq'] and message['sent_ms'] == row['sent_ms']
                    and message['revision'] == message['current_revision'] == row['revision']
                    and not any(value[key] for value in (row, message)
                                for key in ('withheld', 'whisper', 'withdrawal', 'removal')), reason)
            decision = audit_decision(message['body'])
            named = locators[0] in (row['id'], '#' + str(row['seq']))
            if not named and (not decision or number not in decision[3]):
                continue
            # Old train receipts pin no edit revision. Only original words can be proven.
            require(named and type(message['revision']) is int and message['revision'] == 1
                    and message['edited_ms'] is None and row['edited_ms'] is None
                    and message['sent_ms'] <= combined
                    and decision == ('ship', spec['source'], review_round, {number}), reason)
            return {'message_id': row['id'], 'revision': message['revision'], 'round': review_round,
                    'author': message['author']}
        cursor = page['next_cursor']
        require(type(cursor) is int and 0 < cursor < args.get('cursor', 2**63), reason)
        args['cursor'] = cursor


def check_single_tree(live, spec, rows, original, recorder, record):
    base, source, tree = spec['base'], spec['source'], spec['tree']
    measurements = (record or {}).get('measurements')
    train = measurements.get('train') if isinstance(measurements, dict) else None
    train = train if isinstance(train, dict) else {}
    piece = None
    # A carry or a later edit merges cleanly with its own ancestor. Bind
    # every ordinary single to Core before choosing any verification path.
    if len(rows) == 1 and not (train.get('kind') == spec.get('kind') == 'judged-first'):
        piece = shipped_piece(recorder, spec, record)
        require(spec.get('kind', 'ordinary') == 'ordinary' and rows[0]['approved_head'] == source,
                'The ordinary train must name the exact released source')
        problem = carry_refusal(spec, git(live, 'rev-parse', source + '^@').decode().splitlines())
        require(problem is None, problem)
    if 'startup_archive' in spec:
        require(spec.get('kind', 'ordinary') == 'ordinary'
                and spec.get('approved_head') == original, 'The startup archive receipt needs its original ordinary carry')
        return {'startup_archive': startup_archive_carry.verify(live, original, base, source, spec['startup_archive'])}
    with startup_archive_carry.merge_tree(live, [base, original]) as (expected, paths, env):
        if not paths:
            require(expected == tree, 'The carry changes more than the approved source')
            return
        archive = os.fsencode(startup_archive_carry.ARCHIVE)
        require(set(paths) != {archive}, 'An archive-only conflict needs the generated archive receipt')
        require(piece is not None and source != original and spec['kind'] == train.get('kind') == 'ordinary'
                and spec['carry'] == rows[0]['approved_head'] == source and rows[0]['review'] == spec['review']
                and train['items'] == rows and train['merge_commit'] == record['commit'] and train['merged_tree'] == tree
                and train['pr'] == spec['pr'], 'The deployed train must identify the exact single ordinary carry')
        changed = git(live, 'diff', '--no-ext-diff', '--no-renames', '--ignore-submodules=none',
                      '--name-only', '-z', expected, tree, '--', env=env).split(b'\0')
        require(set(filter(None, changed)) <= set(paths) | {archive},
                'The resolution changes files outside the merge conflicts')
        proof = {'piece_id': piece['id'], 'frozen_head': original, 'base': base, 'carry': source, 'tree': tree,
                 'conflicts': sorted(path.decode() for path in paths)}
        # Git can choose a stale archive cleanly while the modules conflict.
        startup_archive_carry.require_archive_blob(live, source, env)
        _, proof['archive'] = startup_archive_carry.bundle(live, tree, base, env, build=False)
        proof['audit'] = resolution_review(recorder, spec, piece)
        return {'reviewed_resolution': proof}


def check_approved_tree(live, folder, spec, rows, original, recorder, record):
    base, source, tree = spec['base'], spec['source'], spec['tree']
    if 'source_piece_ids' not in spec:
        return check_single_tree(live, spec, rows, original, recorder, record)
    require('startup_archive' not in spec, 'The startup archive receipt needs its original ordinary carry')
    objects = git(live, 'rev-parse', '--path-format=absolute', '--git-path', 'objects').decode().strip()
    # merge-tree writes only to this disposable object store.
    with tempfile.TemporaryDirectory(prefix='release-verification-') as scratch:
        env = dict(os.environ, GIT_OBJECT_DIRECTORY=scratch, GIT_ALTERNATE_OBJECT_DIRECTORIES=objects)

        def clean_merge(left, right):
            return git(live, 'merge-tree', '--write-tree', left, right, env=env).decode().strip()

        packet = read_json(folder / 'GROUP-PREMERGE.json')
        comparison = packet['comparison']
        sources = comparison['sources']
        require([(member['number'], member['frozen_head']) for member in sources]
                == [(row['item'], row['approved_head']) for row in rows] and 2 <= len(sources) <= 8,
                'The saved group comparison differs from the approved sources')
        carries = [member['carry'] for member in sources]
        require(all(isinstance(carry, str) and SHA.fullmatch(carry) for carry in carries)
                and git(live, 'rev-parse', source + '^@').decode().splitlines() == carries,
                'The group does not contain all recorded carries')
        archives = comparison.get('startup_archives', {})
        group_archive = comparison.get('group_startup_archive')
        require(isinstance(archives, dict) and set(archives) <= {str(member['number']) for member in sources},
                'The startup archive receipts must name group members')
        if 'offer' in packet or archives or 'group_startup_archive' in comparison:
            verify_premerge_packet(packet, spec)
        if 'group_startup_archive' in spec:
            require(spec['group_startup_archive'] == group_archive,
                    'The group specification startup archive differs from the saved comparison')
        verified = {}
        for row, member in zip(rows, sources):
            number = str(member['number'])
            if number in archives:
                verified[number] = startup_archive_carry.verify(
                    live, member['frozen_head'], base, member['carry'], archives[number])
                continue
            try:
                expected = clean_merge(base, member['frozen_head'])
            except subprocess.CalledProcessError as error:
                if error.returncode != 1:
                    raise
                verify_premerge_packet(packet, spec)
                check_reviewed_resolution(live, recorder, record, spec, rows, row, member)
            else:
                require(ref(live, member['carry'] + '^{tree}') == expected,
                        'The carry for item %s differs from its approved change' % member['number'])
        checked_tree, computed_archive = verify_carry(
            live, source, base, [dict(member, base=member.get('base', base)) for member in sources])
        require(checked_tree == tree, 'The group tree differs from the compared tree')
        require_group_archive(comparison, computed_archive)
        if 'group_startup_archive' in spec:
            require(spec['group_startup_archive'] == computed_archive,
                    'The group specification startup archive differs from the saved comparison')
        proof = {'startup_archives': verified} if verified else {}
        if computed_archive is not None:
            proof['group_startup_archive'] = computed_archive
        return proof or None


def verify(settings, folder, item, release):
    recorder = Recorder(settings)
    live = Path(settings['live']).resolve(strict=True)
    spec = read_json(folder / 'SPEC.json')
    items = spec['items']
    require(isinstance(items, list) and items and items[0] == item
            and all(type(number) is int and number > 0 for number in items)
            and spec['release'] == release and folder.parent == Path(settings['work']).resolve(),
            'The landing specification must name this item and release')
    ordered = releases(settings, {release}, recorder=recorder)
    record = next((row for row in ordered if row['release'] == release and row['source'] == 'deploy'), None)
    evidence = folder / 'deploy'
    require(record is not None and record['items'] == items and record['evidence'] == str(evidence)
            and evidence == evidence.resolve(),
            'The board has no matching verified deployment for this publication')
    start = read_json(folder / 'DEPLOY-START.json')
    train = read_json(folder / 'TRAIN.json')
    merge, base, source, tree = record['commit'], spec['base'], spec['source'], spec['tree']
    require(all(isinstance(value, str) and SHA.fullmatch(value) for value in (merge, base, source, tree)),
            'Release and landing source identities must be full Git hashes')
    require((start['release'], start['merge'], start['base'], start['source'], start['tree'])
            == (release, merge, base, source, tree) and record['previous'] == base
            and (train['merge_commit'], train['merged_tree']) == (merge, tree),
            'The deployment and train receipts disagree with the verified release')
    require(ref(live, merge + '^{tree}') == ref(live, source + '^{tree}') == tree
            and git(live, 'rev-parse', merge + '^@').decode().splitlines() == [base, source],
            'The released commit does not contain the recorded carry as its exact tree')
    rows = train['items']
    require([row['item'] for row in rows] == items, 'The approved train items differ from the release')
    approved = [row['approved_head'] for row in rows]
    original = spec.get('approved_head') or source
    if 'source_piece_ids' not in spec:
        approved.append(original)
    for head in dict.fromkeys(approved):
        require(isinstance(head, str) and SHA.fullmatch(head), 'The train has no exact approved head')
        git(live, 'merge-base', '--is-ancestor', head, merge)
    archive_proof = check_approved_tree(live, folder, spec, rows, original, recorder, record)
    if archive_proof and 'reviewed_resolution' in archive_proof:
        require(train['kind'] == spec['kind'] and train['pr'] == spec['pr'],
                'The saved train differs from the deployed ordinary train')

    deployment = read_json(evidence / '10-verify.json')
    require((deployment.get('root_status'), deployment.get('cli_exit'), deployment.get('server_alive'),
             deployment.get('runner_alive'), deployment.get('deployed_at'))
            == (200, 0, True, True, record['deployed_at']),
            'The verified release has no matching deployment health receipt')
    latest = ordered[0]
    observed_live = ref(live, 'HEAD')
    require(latest['source'] == 'deploy' and latest['commit'] == observed_live,
            'The latest bound deployment differs from the live checkout')
    if latest['release'] == release:
        runtime = current_service(settings, recorder, record, live)
    else:
        # An older publication can be retried after the service has moved on.
        git(live, 'merge-base', '--is-ancestor', merge, observed_live)
        runtime = {'observed': 'original deployment', 'deployed_at': deployment['deployed_at'],
                   'runner': {'live': True}, 'root_status': deployment['root_status']}
    result = {'release': release, 'items': items, 'commit': merge, 'tree': tree, 'source': source,
              'activation': check_activation(live, base, merge),
              'approved_heads': list(dict.fromkeys(approved)), 'runtime': runtime,
              'instance_id': recorder.binding['instance_id']}
    if archive_proof:
        result.update(archive_proof)
    return result


def main(argv):
    try:
        folder, item, release, receipt = argv
        answer = verify(config.load(), Path(folder), int(item), int(release))
        target = Path(receipt)
        _atomic_write(target, _json_bytes(answer))
        sync_directory(target.parent)
    except (Refused, CommandFailed, ValueError, KeyError, TypeError, OSError,
            HTTPException, subprocess.SubprocessError) as error:
        print('Published release verification stopped: %s' % error, file=sys.stderr)
        return 2
    print('verified published release %d %s' % (answer['release'], answer['commit']))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
