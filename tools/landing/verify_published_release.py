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
from aim_next.ordinary_landing import audit_decision, piece_build_lanes  # noqa: E402
from github_commands import CommandFailed, read_command  # noqa: E402
from landing_path_reading import Recorder, Refused, _atomic_write, _json_bytes  # noqa: E402
from release_group import carry_audits, require_group_archive, verify_carry, verify_premerge_packet  # noqa: E402
from released_evidence_archive import file_digest, regular_file, sync_directory  # noqa: E402
from tools.train import carry_audit_rows, Refused as TrainRefused  # noqa: E402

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


def read_ship(recorder, audit, item, head, reason):
    review_id, revision = audit.get('message_id'), audit.get('revision')
    require(isinstance(review_id, str) and bool(review_id) and type(revision) is int and revision > 0, reason)
    message = recorder.view('source', {'source_ref': {'kind': 'message', 'id': review_id}})
    require(message.get('revision') == revision and message.get('author_kind') == 'agent'
            and not any(message.get(key) for key in ('withheld', 'removal', 'withdrawal', 'whisper')), reason)
    verdict = audit_decision(message.get('body'))
    require(verdict is not None and (verdict[0], verdict[1], verdict[3]) == ('ship', head, {item}), reason)
    return message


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
    read_ship(recorder, audit, member['number'], carry, reason)


def read_recovery(folder, record, rows):
    """Only already recorded deployments can supply a separate publication recovery."""
    path = folder / 'CARRY-AUDIT-RECOVERY.json'
    try:
        recovery = read_json(path)
    except FileNotFoundError:
        return None
    require(isinstance(recovery, dict) and set(recovery) == {'release', 'commit', 'premerge_sha256',
                                                           'train_sha256', 'carry_audits'},
            'Carry Audit recovery names the original release, receipts and independent verdicts')
    require((recovery['release'], recovery['commit']) == (record['release'], record['commit']),
            'Carry Audit recovery belongs to a different release')
    for field, name in (('premerge_sha256', 'GROUP-PREMERGE.json'), ('train_sha256', 'TRAIN.json')):
        require(file_digest(folder / name) == recovery[field],
                'Carry Audit recovery names different original receipts')
    try:
        carry_audit_rows(recovery['carry_audits'], rows)
    except TrainRefused as error:
        raise Refused(str(error)) from error
    return recovery


def check_recovery_verdict(recorder, row, member, proof, recovery):
    reason = 'The conflict in item %s needs an independent current Audit for publication recovery' % row['item']
    source = read_ship(recorder, member.get('audit') or {}, row['item'], row['approved_head'], reason)
    message = read_ship(recorder, proof, row['item'], proof['carry'], reason)
    roles = recorder.view('role_stations', {'workspace_id': recorder.settings['workspace']})
    holders = roles['holders']
    auditors = {holders[index]['actor_id'] for index in roles['stations']['audit']}
    clock = recorder.view('pipeline_clock', {'piece_id': member['piece_id']})['record']
    freeze = recorder.view('pipeline_landing_path', {'piece_id': member['piece_id']})['freeze']
    require(freeze and freeze['head_commit'] == row['approved_head'], reason)
    excluded = {freeze['by'], recorder.binding['actor_id'], *piece_build_lanes(clock)}
    author = message.get('author')
    require(author in auditors - excluded and message.get('topic_id') == source.get('topic_id')
            and bool(message.get('topic_id'))
            and audit_decision(message['body'])[2] == audit_decision(source['body'])[2], reason)
    words = 'Publication recovery %d %s %s %s' % (recovery['release'], recovery['commit'],
                                                 recovery['premerge_sha256'], recovery['train_sha256'])
    require(words in (line.strip() for line in message['body'].splitlines()), reason)


def check_approved_tree(live, folder, spec, rows, original, recorder, record):
    base, source, tree = spec['base'], spec['source'], spec['tree']
    if 'startup_archive' in spec:
        require('source_piece_ids' not in spec and spec.get('kind', 'ordinary') == 'ordinary'
                and spec.get('approved_head') == original, 'The startup archive receipt needs its original ordinary carry')
        return {'startup_archive': startup_archive_carry.verify(live, original, base, source, spec['startup_archive'])}
    objects = git(live, 'rev-parse', '--path-format=absolute', '--git-path', 'objects').decode().strip()
    # merge-tree writes only to this disposable object store.
    with tempfile.TemporaryDirectory(prefix='release-verification-') as scratch:
        env = dict(os.environ, GIT_OBJECT_DIRECTORY=scratch, GIT_ALTERNATE_OBJECT_DIRECTORIES=objects)

        def clean_merge(left, right):
            return git(live, 'merge-tree', '--write-tree', left, right, env=env).decode().strip()

        if 'source_piece_ids' not in spec:
            require(clean_merge(base, original) == tree, 'The carry changes more than the approved source')
            return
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
        train = ((record or {}).get('measurements') or {}).get('train') or {}
        sealed = comparison.get('carry_audits')
        recovery = read_recovery(folder, record, rows)
        if sealed is not None or recovery is not None:
            require(train.get('kind') == 'ordinary' and train.get('group_head') == source and train.get('items') == rows
                    and train.get('carry_audits') == sealed and not (sealed is not None and recovery is not None),
                    'The verified train and group comparison disagree about the exact carry Audit')
            verify_premerge_packet(packet, spec)
        if sealed is not None:
            require(carry_audits(live, base, sources, archives) == sealed and bool(sealed),
                    'The sealed group comparison does not bind the exact carry Audit verdicts')
        supplied = {proof['item']: proof for proof in (sealed if sealed is not None
                                                       else recovery['carry_audits'] if recovery is not None else ())}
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
                proof = supplied.pop(row['item'], None)
                if sealed is None and recovery is None:
                    check_reviewed_resolution(live, recorder, record, spec, rows, row, member)
                else:
                    reason = 'The conflict in item %s needs Audit approval of its exact carry' % member['number']
                    require(proof is not None and proof['carry'] == member['carry'] and proof['base'] == base
                            and proof['tree'] == ref(live, member['carry'] + '^{tree}')
                            and (member.get('audit') or {}).get('message_id') == row.get('review')
                            and git(live, 'rev-parse', member['carry'] + '^@').decode().splitlines()
                            == [member['frozen_head'], base], reason)
                    if recovery is None:
                        read_ship(recorder, proof, row['item'], proof['carry'], reason)
                    else:
                        check_recovery_verdict(recorder, row, member, proof, recovery)
            else:
                require(ref(live, member['carry'] + '^{tree}') == expected,
                        'The carry for item %s differs from its approved change' % member['number'])
        require(not supplied, 'A carry Audit names a member that did not need conflict review')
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
        if sealed is not None:
            proof['carry_audits'] = sealed
        if recovery is not None:
            proof['carry_audit_recovery'] = recovery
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
    if 'source_piece_ids' in spec:
        sealed_train = (record.get('measurements') or {}).get('train') or {}
        require(train.get('carry_audits') == sealed_train.get('carry_audits'),
                'The landing train differs from the verified release carry Audit')
    approved = [row['approved_head'] for row in rows]
    original = spec.get('approved_head') or source
    if 'source_piece_ids' not in spec:
        approved.append(original)
    for head in dict.fromkeys(approved):
        require(isinstance(head, str) and SHA.fullmatch(head), 'The train has no exact approved head')
        git(live, 'merge-base', '--is-ancestor', head, merge)
    archive_proof = check_approved_tree(live, folder, spec, rows, original, recorder, record)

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
