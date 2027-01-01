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
import decisions  # noqa: E402
import startup_archive_carry  # noqa: E402
from cleanup_released_work import releases  # noqa: E402
from aim_next.ordinary_landing import (  # noqa: E402
    VERDICT, audit_decision, independent_auditors, piece_build_lanes,
)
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
    # Check the served graph against the released bytes before making any
    # request derived from the page. The session marker varies by listener.
    maps = re.findall(rb'<script type="importmap">(.*?)</script>', page, re.S)
    require(len(maps) == 1 and maps == re.findall(rb'<script type="importmap">(.*?)</script>', expected.index, re.S),
            'The served import map differs from the released build')
    imports = json.loads(maps[0])['imports']
    entry = imports['/app.mjs']
    require(('<meta name="aim-next-build" content="%s">' % build).encode() in page
            and ('<script type="module" src="%s"></script>' % entry).encode() in page,
            'The activated page does not use the served build')
    assets = {}
    for name in sorted(expected.files.keys() | expected.startup_modules.keys()):
        if name.endswith(('.mjs', '.js')):
            path = imports.get('/' + name)
            require(expected.content_modules.get(path) == name and imports.get('/c/' + name) == path,
                    'The served module address differs for %s' % name)
        else:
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


def single_freeze(recorder, record, spec, number, original):
    """A carry cannot be relabelled as the originally reviewed head in SPEC."""
    reason = 'The recorded head differs from the Audit release freeze for item %s' % number
    workspace = recorder.settings['workspace']
    item = recorder.view('pipeline_item', {'workspace_id': workspace, 'number': number})['item']
    pieces = [p for p in item['pieces'] if p['kind'] == 'release' and p['commit'] == record['commit']
              and p['items'] == [number] and p['topic']['id'] == spec['topic']]
    require(len(pieces) == 1, reason)
    freeze = pieces[0].get('freeze') or {}
    require(freeze.get('head_commit') == original, reason)
    return freeze, item['pieces']


def pair_transfer(folder, recorder, record, spec, original, reason):
    """The active offer disappears on shipment. Bind the saved transfer to both current item views."""
    members = spec['items']
    merge = read_json(folder / 'ORDINARY-MERGE.json')
    # land.item saves the raw CLI output, which may have more records after the item.
    with regular_file(folder / 'ITEM-STAGE-PREDEPLOY.json') as receipt:
        observed = json.JSONDecoder().raw_decode(receipt.read().decode())[0]['item']
    require(len(set(members)) == 2 and spec['kind'] == 'ordinary'
            and spec.get('review_head') == original and spec.get('carry', original) == spec['source']
            and merge.get('merge_commit') == record['commit'] and merge.get('parents') == [spec['base'], spec['source']]
            and observed['stage']['stage_id'] == 'checks'
            and not decisions.ordinary_pair_transfer_refusal(observed, spec, record['commit'], merge['offer_message_id']),
            reason)
    transferred = observed['piece']
    offer = transferred['landing_offer']
    freeze = transferred['freeze']
    source_id = spec['piece']
    require(offer['item'] == members[0] and offer['recipient'] == recorder.settings['seat']
            and transferred['source_piece_ids'] == [source_id] and freeze['source_piece_id'] == source_id
            and freeze['head_commit'] == original and freeze['judged'] is False, reason)
    keys = ('base_commit', 'head_commit', 'files', 'judged', 'by', 'at_ms', 'piece_revision',
            'source_piece_id', 'source_piece_version')
    approved = None
    for number in members:
        item = recorder.view('pipeline_item', {'workspace_id': recorder.settings['workspace'], 'number': number})['item']
        releases = [p for p in item['pieces'] if p['kind'] == 'release' and p['commit'] == record['commit']]
        sources = [p for p in item['pieces'] if p['kind'] == 'piece' and p['id'] == source_id]
        require(item['number'] == number and len(releases) == len(sources) == 1, reason)
        release, source = releases[0], sources[0]
        expected = dict(source['freeze'], source_piece_id=source_id, source_piece_version=source['version'])
        require(release['id'] == transferred['id'] and release['items'] == members
                and release['source_piece_ids'] == [source_id] and release['topic']['id'] == spec['topic']
                and source['items'] == [] and source['topic']['id'] == spec['topic']
                and release['freeze'] == expected and all(freeze.get(k) == expected[k] for k in keys), reason)
        stages = source['stages_so_far']
        require(stages and stages[-1]['stage_id'] == 'wait' and stages[-1]['left_outcome'] == 'combined'
                and stages[-1]['entered_ms'] == source['approval']['at_ms'], reason)
        # Compare the approval and review history, ignoring mutable presentation data.
        facts = source['approval'], source['stages_so_far'], release['freeze']
        require(approved is None or approved == facts, reason)
        approved = facts
    return freeze, source, offer['audit']


def resolution_review(recorder, freeze, source, reason):
    """Use the source piece's approved round and the same exclusions as an ordinary offer."""
    source_id = freeze['source_piece_id']
    require(source and source.get('approval'), reason)
    rounds = [stage['round'] for stage in source['stages_so_far']
              if stage['stage_id'] == 'review' and stage['left_outcome'] == 'approved'
              and stage['left_ms'] == source['approval']['at_ms']]
    require(len(rounds) == 1, reason)
    clock = recorder.view('pipeline_clock', {'piece_id': source_id})['record']
    workspace = {'workspace_id': recorder.settings['workspace']}
    roles = recorder.view('role_stations', workspace)
    actors = [holder['actor_id'] for holder in roles['holders']]
    builders = [actors[i] for i in roles['stations']['build']]
    coordinator = recorder.view('workspace', workspace)['workspace']['coordinator_id']
    require(coordinator in builders or len(builders) == 1, reason)
    recipient = coordinator if coordinator in builders else builders[0]
    holders = [actors[i] for i in roles['stations']['audit']]
    lanes = piece_build_lanes(clock) | {recorder.settings['seat']}
    return rounds[0], independent_auditors(holders, freeze['by'], recipient, lanes)


def check_latest_resolution_verdict(recorder, spec, record, auditors, message, decision, reason):
    """Check the frozen head and its carry from the cited Ship through deployment."""
    cursor = message['seq']
    while True:
        page = recorder.view('topic_messages', {'topic_id': spec['topic'], 'cursor': cursor, 'limit': 50})
        for row in page['items']:
            if row['sent_ms'] > record['deployed_ms']:
                return
            if row['author_id'] not in auditors or row.get('whisper') or row.get('removal'):
                continue
            if row.get('preview'):
                row = recorder.view('source', {'source_ref': {'kind': 'message', 'id': row['id']}})
            require(not row.get('withheld') and (row.get('edited_ms') or 0) <= record['deployed_ms'], reason)
            newer = audit_decision(row['body'])
            # The ordinary offer takes the latest verdict per item. A Hold on either member supersedes a joint Ship.
            if (newer and newer[1] in (spec['approved_head'], spec['source'])
                    and newer[2] == decision[2] and newer[3] <= decision[3]):
                raise Refused(reason)
        if page['next_cursor'] is None:
            return
        require(page['next_cursor'] > cursor, reason)
        cursor = page['next_cursor']


def check_resolution(folder, recorder, record, spec, train, rows, original):
    """Only a verdict recorded by this deployment can explain a conflicted carry."""
    numbers, carry = [row['item'] for row in rows], spec['source']
    reason = 'The conflict in %s needs Audit approval of its exact carry' % numbers
    saved = (record.get('measurements') or {}).get('train') or {}
    kind = spec.get('kind', 'ordinary')
    require(isinstance(train, dict) and isinstance(saved, dict) and saved.get('kind') == train.get('kind') == kind
            and saved.get('merge_commit') == record['commit'] and saved.get('merged_tree') == spec['tree']
            and saved.get('items') == rows and numbers == spec['items']
            and all(row['approved_head'] == carry and row.get('review') == spec.get('review') for row in rows), reason)
    if kind == 'judged-first':
        judgment = saved.get('judgment')
        local = train.get('judgment')
        require(isinstance(judgment, dict) and judgment.get('head') == carry
                and isinstance(local, dict) and local == spec.get('judgment')
                and judgment.get('audit') == local.get('audit') and isinstance(local.get('audit'), str)
                and re.fullmatch(r'm-[0-9a-f]{32}', local['audit']), reason)
        ids = [local['audit']]
    else:
        # An ordinary train can cite both the original review and the resolution.
        # Its later hosted judgment is about the published merge, not the carry.
        require(kind == 'ordinary' and isinstance(rows[0].get('review'), str), reason)
        ids = re.findall(r'\bm-[0-9a-f]{32}\b', rows[0]['review'])
        if len(numbers) == 1:
            ids = list(dict.fromkeys(ids))
            require(1 <= len(ids) <= 2, reason)
        else:
            require(len(ids) == len(set(ids)) == 2, reason)

    pair = len(numbers) == 2
    if pair:
        freeze, source, audit = pair_transfer(folder, recorder, record, spec, original, reason)
    else:
        freeze, pieces = single_freeze(recorder, record, spec, numbers[0], original)
        source = next((p for p in pieces if p['kind'] == 'piece' and p['id'] == freeze['source_piece_id']), None)
    approved_round, auditors = resolution_review(recorder, freeze, source, reason)
    proof = None
    original_ship = None
    for review_id in ids:
        message = recorder.view('source', {'source_ref': {'kind': 'message', 'id': review_id}})
        revision = message.get('revision')
        require(message.get('author_kind') == 'agent' and message.get('author') in auditors
                and message.get('topic_id') == spec['topic']
                and not (message.get('withheld') or message.get('removal') or message.get('whisper')
                         or message.get('withdrawal'))
                and type(revision) is int and revision > 0
                and freeze['at_ms'] <= message['sent_ms'] <= record['deployed_ms']
                and (revision == 1 or message['sent_ms'] <= message['edited_ms'] <= record['deployed_ms']), reason)
        decision = audit_decision(message.get('body') or '')
        require(decision is not None, reason)
        status, head, round_number, items = decision
        require(status == 'ship' and items == set(numbers) and round_number == approved_round, reason)
        if pair:
            require(revision == 1 and not message.get('edited_ms'), reason)
        if kind == 'ordinary' and head == original:
            original_ship = message
            continue
        require(head == carry and proof is None, reason)
        if pair:
            require(audit == [dict(item=n, message_id=review_id, revision=revision) for n in numbers]
                    and all(type(entry['revision']) is int for entry in audit), reason)
        check_latest_resolution_verdict(recorder, spec, record, auditors, message, decision, reason)
        proof = {'message_id': review_id, 'revision': revision, 'carry': carry}
        carry_ship = message
    require(proof is not None, reason)
    if pair:
        require(original_ship and original_ship['seq'] < carry_ship['seq']
                and original_ship['sent_ms'] <= source['approval']['at_ms'] <= carry_ship['sent_ms'], reason)
    return {'resolution': proof}


def check_approved_tree(live, folder, spec, rows, original, recorder, record, train=None):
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
            pair = len(rows) == 2 and spec.get('kind', 'ordinary') == 'ordinary'
            if len(rows) == 2:
                saved = (record.get('measurements') or {}).get('train') or {}
                require(saved.get('kind', spec.get('kind')) == spec.get('kind')
                        and not saved.get('ordinary_group'), 'The recorded pair and deployment disagree')
            if len(rows) == 1 or pair:
                require(spec.get('approved_head') == original and spec.get('review_head', original) == original
                        and spec.get('carry', source) == source, 'The recorded carry and approved head disagree')
                parents = git(live, 'rev-parse', source + '^@').decode().splitlines()
                if source != original:
                    require(parents == [original, base],
                            'The carry parents must be the approved head followed by the live predecessor')
                elif pair and len(parents) > 1:
                    pair_transfer(folder, recorder, record, spec, original, 'The pair differs from its Audit freeze')
                elif len(parents) > 1:
                    single_freeze(recorder, record, spec, rows[0]['item'], original)
            try:
                expected = clean_merge(base, original)
            except subprocess.CalledProcessError as error:
                if error.returncode != 1 or (len(rows) != 1 and not pair) or source == original:
                    raise
                return check_resolution(folder, recorder, record, spec, train, rows, original)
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
    proof = check_approved_tree(live, folder, spec, rows, original, recorder, record, train)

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
    if proof:
        result.update(proof)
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
