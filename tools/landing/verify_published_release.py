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
from aim_next.ordinary_landing import VERDICT  # noqa: E402
from github_commands import CommandFailed, read_command  # noqa: E402
from landing_path_reading import Recorder, Refused, _atomic_write, _json_bytes  # noqa: E402
from release_group import verify_premerge_packet  # noqa: E402
from released_evidence_archive import regular_file, sync_directory  # noqa: E402

SHA = re.compile(r'[0-9a-f]{40}')
CARRY_APPROVAL = re.compile(
    r'Approved the exact carry resolution for item (?P<item>[1-9][0-9]*), [^\n]+?, at '
    r'`(?P<carry>[0-9a-f]{40})`, tree `(?P<tree>[0-9a-f]{40})`, on verified Release [1-9][0-9]*\.')
PREMERGE = 'ITEM-STAGE-PREMERGE.json'
PRERETRY = 'ITEM-STAGE-PRERETRY.json'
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


def review_line(message):
    return next((line.strip() for line in (message.get('body') or '').splitlines()
                 if line.strip() and not line.lstrip().startswith('>')), '')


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
    verdict = VERDICT.fullmatch(review_line(message))
    require(verdict is not None and (verdict['status'].lower(), verdict['items'], verdict['head'].lower())
            == ('ship', str(member['number']), carry), reason)


def read_single_review(recorder, topic, audit, deployed_ms, reason):
    require(isinstance(audit, dict), reason)
    message_id, revision = audit.get('message_id'), audit.get('revision')
    require(isinstance(message_id, str) and message_id and type(revision) is int and revision > 0, reason)
    target = {'kind': 'message', 'id': message_id}
    message = recorder.view('source', {'source_ref': target})
    sent, edited = message.get('sent_ms'), message.get('edited_ms')
    require(message.get('source_ref') == target and message.get('topic_id') == topic
            and message.get('revision') == revision and message.get('author_kind') == 'agent'
            and isinstance(message.get('author'), str) and message['author']
            and type(sent) is int and 0 < sent <= deployed_ms
            and (edited is None if revision == 1 else type(edited) is int and sent <= edited <= deployed_ms)
            and not (message.get('withheld') or message.get('removal') or message.get('withdrawal')
                     or message.get('whisper')), reason)
    return message


def single_review_snapshot(folder, start, reason):
    if start is not None and 'review_snapshot' in start:
        selected = start['review_snapshot']
        require(isinstance(selected, dict) and set(selected) == {'file', 'sha256'}
                and selected['file'] in (PREMERGE, PRERETRY), reason)
        try:
            with regular_file(folder / selected['file']) as source:
                raw = source.read()
        except FileNotFoundError as error:
            raise Refused(reason) from error
        require(hashlib.sha256(raw).hexdigest() == selected['sha256'], reason)
        return json.loads(raw)
    try:
        return read_json(folder / PRERETRY)
    except FileNotFoundError:
        try:
            return read_json(folder / PREMERGE)
        except FileNotFoundError as error:
            raise Refused(reason) from error


def check_single_reviewed_resolution(live, folder, recorder, record, spec, rows, frozen, start):
    number, = spec['items']
    base, carry, tree = spec['base'], spec['source'], spec['tree']
    topic = spec.get('topic')
    deployed_ms = record.get('deployed_ms')
    reason = 'The conflict in item %s needs Audit approval of its exact carry' % number
    train = (record.get('measurements') or {}).get('train') or {}
    require(spec.get('kind', 'ordinary') == train.get('kind') == 'ordinary'
            and train.get('items') == rows and train.get('merge_commit') == record['commit']
            and train.get('merged_tree') == tree and record['previous'] == base
            and spec.get('review_head') == frozen and isinstance(topic, str) and topic
            and type(deployed_ms) is int and deployed_ms > 0
            and isinstance(spec.get('piece'), str) and spec['piece']
            and rows == [{'item': number, 'approved_head': carry, 'review': spec.get('review')}]
            and git(live, 'rev-parse', carry + '^@').decode().splitlines() == [frozen, base]
            and ref(live, carry + '^{tree}') == tree, reason)

    premerge = single_review_snapshot(folder, start, reason)
    require(isinstance(premerge, dict) and isinstance(premerge.get('item'), dict), reason)
    observed = premerge['item']
    require(isinstance(observed.get('piece'), dict), reason)
    piece = observed['piece']
    require(isinstance(piece.get('landing_offer'), dict), reason)
    offer = piece['landing_offer']
    require(isinstance(offer.get('audit'), dict), reason)
    audit = offer['audit']
    piece_topic, freeze = piece.get('topic'), piece.get('freeze')
    require(premerge.get('instance_id') == recorder.binding['instance_id']
            and observed.get('number') == number and piece.get('id') == spec.get('piece')
            and piece.get('items') == [number] and isinstance(piece_topic, dict) and piece_topic.get('id') == topic
            and isinstance(freeze, dict) and freeze.get('head_commit') == frozen
            and (offer.get('status'), offer.get('item'), offer.get('head'), offer.get('base'))
            == ('ready', number, carry, base) and audit.get('message_id') == rows[0]['review'], reason)

    original = read_single_review(recorder, topic, audit, deployed_ms, reason)
    approved = VERDICT.fullmatch(review_line(original))
    require(approved is not None and (approved['status'].lower(), approved['items']) == ('ship', str(number))
            and approved['head'].lower() in (frozen, carry), reason)
    identity = {'frozen_head': frozen, 'base': base, 'carry': carry, 'tree': tree}
    if 'carry_review' not in spec:
        require(approved['head'].lower() == carry, reason)
        return dict(identity, message_id=audit['message_id'], revision=audit['revision'])

    # A separate exact resolution review can accompany the original Audit verdict,
    # as for Release 670. Anchor its author to Audit in the pre-merge offer and
    # its words to the exact carried commit and tree in the release record.
    saved = spec['carry_review']
    require(isinstance(saved, dict) and set(saved) == {*identity, 'message_id', 'revision'}
            and all(saved.get(key) == value for key, value in identity.items()), reason)
    review = read_single_review(recorder, topic, saved, deployed_ms, reason)
    line = review_line(review)
    verdict = VERDICT.fullmatch(line)
    approval = CARRY_APPROVAL.fullmatch(line)
    require(review['author'] == original['author'] and (
        verdict is not None and (verdict['status'].lower(), verdict['items'], verdict['head'].lower())
        == ('ship', str(number), carry)
        or approval is not None and (approval['item'], approval['carry'], approval['tree'])
        == (str(number), carry, tree)), reason)
    return saved


def check_approved_tree(live, folder, spec, rows, original, recorder, record, *, start=None):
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
                if error.returncode != 1 or len(spec['items']) != 1 or spec.get('kind', 'ordinary') != 'ordinary':
                    raise
                return {'carry_review': check_single_reviewed_resolution(
                    live, folder, recorder, record, spec, rows, original, start)}
            require(expected == tree, 'The carry changes more than the approved source')
            return
        packet = read_json(folder / 'GROUP-PREMERGE.json')
        comparison = packet['comparison']
        sources = comparison['sources']
        require([(member['number'], member['frozen_head']) for member in sources]
                == [(row['item'], row['approved_head']) for row in rows] and len(sources) == 2,
                'The saved group comparison differs from the approved sources')
        carries = [member['carry'] for member in sources]
        require(all(isinstance(carry, str) and SHA.fullmatch(carry) for carry in carries)
                and git(live, 'rev-parse', source + '^@').decode().splitlines() == carries,
                'The group does not contain both recorded carries')
        archives = comparison.get('startup_archives', {})
        require(isinstance(archives, dict) and set(archives) <= {str(member['number']) for member in sources},
                'The startup archive receipts must name group members')
        if archives:
            verify_premerge_packet(packet, spec)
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
        require(clean_merge(*carries) == tree, 'The group tree differs from the clean merge of its approved carries')
        return {'startup_archives': verified} if verified else None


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
    tree_proof = check_approved_tree(live, folder, spec, rows, original, recorder, record, start=start)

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
    if tree_proof:
        result.update(tree_proof)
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
