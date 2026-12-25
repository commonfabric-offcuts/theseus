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
from aim_next.ordinary_landing import VERDICT, audit_decision, independent_auditors, piece_build_lanes  # noqa: E402
from decisions import ordinary_offer_refusal  # noqa: E402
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
    require(train.get('kind') == 'ordinary' and train.get('group_head') == spec['source'] and train.get('items') == rows
            and review_id == row.get('review'), reason)
    check_carry_verdict(live, recorder, member['number'], member['frozen_head'], spec['base'], member['carry'], audit)


def check_carry_verdict(live, recorder, item, original, base, carry, audit, *, topic=None):
    reason = 'The conflict in item %s needs Audit approval of its exact carry' % item
    review_id, revision = audit.get('message_id'), audit.get('revision')
    require(isinstance(review_id, str) and bool(review_id)
            and type(revision) is int and revision > 0
            and git(live, 'rev-parse', carry + '^@').decode().splitlines() == [original, base], reason)
    source_ref = {'kind': 'message', 'id': review_id}
    message = recorder.view('source', {'source_ref': source_ref})
    require(message.get('revision') == revision and message.get('author_kind') == 'agent'
            and not any(message.get(key) for key in ('withheld', 'removal', 'whisper'))
            and (topic is None or (not message.get('withdrawal')
                                   and (message.get('topic_id'), message.get('source_ref')) == (topic, source_ref))), reason)
    first = next((line.strip() for line in (message.get('body') or '').splitlines()
                  if line.strip() and not line.lstrip().startswith('>')), '')
    verdict = VERDICT.fullmatch(first)
    require(verdict is not None and (verdict['status'].lower(), verdict['items'], verdict['head'].lower())
            == ('ship', str(item), carry), reason)
    return message, verdict['round']


def check_single_conflict(live, folder, attempt, spec, rows, original, recorder, record):
    base, carry, tree = spec['base'], spec['source'], spec['tree']
    train = (record.get('measurements') or {}).get('train') or {}
    require(len(rows) == 1 and spec.get('kind') == train.get('kind') == 'ordinary'
            and spec.get('carry') == carry and spec.get('review_head') == original
            and spec.get('approved_head') == original and isinstance(spec.get('review'), str) and spec['review']
            and train.get('items') == rows
            and (train.get('merge_commit'), train.get('merged_tree')) == (record['commit'], tree)
            and rows[0] == {'item': spec['items'][0], 'approved_head': carry, 'review': spec['review']},
            'The bound release train differs from the reviewed single carry')
    item = rows[0]['item']
    stage = folder / 'ITEM-STAGE-PRERETRY.json'
    if not stage.exists():
        stage = folder / 'ITEM-STAGE-PREMERGE.json'
    saved = read_json(stage)
    observed = saved['item']
    piece = observed.get('piece') or {}
    freeze = piece.get('freeze') or {}
    topic = spec['topic']
    require((saved.get('instance_id'), saved.get('workspace_id'))
            == (recorder.binding['instance_id'], recorder.settings['workspace'])
            and observed.get('number') == item
            and (piece.get('id'), piece.get('kind'), piece.get('items'), (piece.get('topic') or {}).get('id'))
            == (spec['piece'], 'piece', [item], topic)
            and freeze.get('head_commit') == original and freeze.get('judged') is False
            and not ordinary_offer_refusal(observed, carry, base)
            and piece['landing_offer'].get('item') == item,
            'The pre-merge receipt does not contain the bound piece and its exact landing offer')
    reading = piece.get('landing_path') or {}
    comparison = reading.get('node_comparison') or {}
    observation = reading.get('observation') or {}
    candidate = reading.get('candidate_commit', '')
    require(reading.get('path') == 'ordinary' and reading.get('needs_checking_again') is False
            and isinstance(candidate, str) and SHA.fullmatch(candidate)
            and piece.get('approval') and observation.get('approval') == piece['approval']
            and observation.get('freeze_revision') == freeze.get('piece_revision')
            and (reading.get('base_commit'), reading.get('carry_commit')) == (base, carry)
            and (comparison.get('status'), comparison.get('base_commit'), comparison.get('carry_commit'))
            == ('passed', base, carry),
            'The pre-merge receipt has no passing comparison for the exact carry')

    offer = piece['landing_offer']
    message, round_number = check_carry_verdict(
        live, recorder, item, original, base, carry, offer.get('audit') or {}, topic=topic)
    check_single_auditor(recorder, spec, piece, record, message, int(round_number))
    check_single_comparison(live, folder, attempt, spec, candidate, observation)


def check_single_auditor(recorder, spec, piece, record, message, round_number):
    reason = 'The conflict needs an independent Audit verdict for the approved Review round'
    approval_ms = piece['approval']['at_ms']
    review = next((stage for stage in piece.get('stages_so_far', ())
                   if (stage.get('stage_id'), stage.get('left_outcome'), stage.get('left_ms'))
                   == ('review', 'approved', approval_ms)), {})
    freeze, offer = piece['freeze'], piece['landing_offer']
    author = message['author']
    require(bool(author) and review.get('round') == round_number
            and freeze['at_ms'] <= message['sent_ms'] <= record['deployed_ms'], reason)
    workspace = recorder.settings['workspace']
    clock = recorder.view('pipeline_clock', {'piece_id': spec['piece']})['record']
    require(clock.get('piece_id') == spec['piece']
            and independent_auditors([author], freeze['by'], offer['recipient'], piece_build_lanes(clock)), reason)
    stations = recorder.view('role_stations', {'workspace_id': workspace})
    require(stations.get('workspace_id') == workspace, reason)
    if any(stations['holders'][i]['actor_id'] == author for i in stations['stations']['audit']):
        return
    # The same reviewer can still verify the carry after leaving the Audit role.
    source_ref = {'kind': 'message', 'id': spec['review']}
    frozen_review = recorder.view('source', {'source_ref': source_ref})
    require((frozen_review.get('author'), frozen_review.get('topic_id')) == (author, spec['topic'])
            and frozen_review.get('source_ref') == source_ref
            and frozen_review.get('author_kind') == 'agent'
            and not any(frozen_review.get(key) for key in ('withheld', 'removal', 'whisper', 'withdrawal'))
            and freeze['at_ms'] <= frozen_review['sent_ms'] <= approval_ms
            and (frozen_review.get('edited_ms') or 0) <= approval_ms
            and audit_decision(frozen_review.get('body'))
            == ('ship', freeze['head_commit'], round_number, {spec['items'][0]}), reason)


def check_single_comparison(live, folder, attempt, spec, candidate, observation):
    require(attempt is not None, 'The reviewed carry needs its successful landing attempt')
    absolute = Path(os.path.abspath(attempt))
    require(absolute.parent == folder / 'attempts' and absolute == attempt.resolve(strict=True),
            'The comparison receipt must belong to this landing attempt')
    attempt = absolute
    base, carry, tree = spec['base'], spec['source'], spec['tree']
    receipts = attempt / 'node-suite-tap'
    require(receipts == receipts.resolve(strict=True), 'The comparison receipt must belong to this landing attempt')
    compared = read_json(receipts / 'comparison.json')
    with regular_file(attempt / 'land.exit') as exit_receipt:
        require(exit_receipt.read().strip() == b'0', 'The landing attempt did not complete successfully')
    require((compared.get('status'), compared.get('exit'), compared.get('piece_id'), compared.get('observation'),
             compared.get('base_commit'), compared.get('carry_commit'), compared.get('candidate_commit'))
            == ('passed', 0, spec['piece'], observation, base, carry, candidate),
            'The landing attempt has no passing comparison for the offered candidate')
    # The preflight and the final landing can create different commit IDs for the same tree.
    # The Node receipt binds the tested tree to the exact carry and predecessor.
    with regular_file(receipts / 'binding.txt') as binding:
        carry_line, base_line = binding.readline().decode().rstrip(), binding.readline().decode().rstrip()
    base_tree = ref(live, base + '^{tree}')
    require(re.fullmatch(r'carry .+ head %s tree %s' % (carry, tree), carry_line)
            and re.fullmatch(r'live .+ head %s tree %s' % (base, base_tree), base_line),
            'The compared Git trees differ from the released carry or its predecessor')


def check_approved_tree(live, folder, spec, rows, original, recorder, record, *, attempt=None):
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
            try:
                expected = clean_merge(base, original)
            except subprocess.CalledProcessError as error:
                if error.returncode != 1 or len(rows) != 1 or spec.get('kind') != 'ordinary':
                    raise
                check_single_conflict(live, folder, attempt, spec, rows, original, recorder, record)
            else:
                require(expected == tree, 'The carry changes more than the approved source')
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


def verify(settings, folder, item, release, *, attempt=None):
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
    archive_proof = check_approved_tree(live, folder, spec, rows, original, recorder, record, attempt=attempt)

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
        folder, item, release, receipt, *attempt = argv
        require(len(attempt) <= 1, 'Use at most one landing attempt')
        answer = verify(config.load(), Path(folder), int(item), int(release), attempt=Path(attempt[0]) if attempt else None)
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
