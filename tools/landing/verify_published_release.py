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
import time
from urllib.parse import quote

sys.path.insert(0, str(Path(__file__).resolve().parent))
import config  # noqa: E402
import startup_archive_carry  # noqa: E402
from cleanup_released_work import releases  # noqa: E402
from aim_next.ordinary_landing import (  # noqa: E402
    audit_decision, independent_auditors, piece_build_lanes,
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


# The original group packet predates structured resolution evidence. This one
# audited transcript is a release-specific receipt, never a prose grammar.
def release_1293_reviews(record, spec, packet, train, member, tree, reason):
    def digest(value):
        return hashlib.sha256(_json_bytes(value)).hexdigest()

    require(record['commit'] == 'ba62274ca26dbe656dd0dfb1dac841f62d675e46'
            and record['previous'] == spec['base'] and record['deployed_ms'] == 1798819920071
            and member['number'] == 2304 and member['carry'] == '084ea9c20e5ccba21f9bb355fc3f75802746dc71'
            and tree == '81a42cc1b2283cfd76db5a831722f0c6116683a2'
            and digest(spec) == 'ffa708574a0a9ca588db313147c5b2712ab736a44554034b7975c09459668674'
            and digest(packet) == 'ae89e783fe274ddf40809bc5cba9a4d84cc36445c4d520cf2aea5b7110d6cf85'
            and digest(train) == '35f8bc3d659796288a6c9358a9a60e25dad09dd868daba1173d29464308879ef', reason)
    return {'source': {'message_id': 'm-8f01492d2dd54cbb8fcfbbfa49719b47', 'revision': 1},
            'resolution': {'message_id': 'm-74bcb44672be43c9b461477d92462a33', 'revision': 1}}


def group_review_context(recorder, spec, member, record, offer, reason):
    number, piece = member['number'], member['piece_id']
    workspace = {'workspace_id': recorder.settings['workspace']}
    item = recorder.view('pipeline_item', dict(workspace, number=number))['item']
    sources = [p for p in item['pieces'] if p['kind'] == 'piece' and p['id'] == piece]
    require(item['number'] == number and len(sources) == 1, reason)
    source = sources[0]
    if record is None:
        require(source['items'] == [number], reason)
    else:
        releases = [p for p in item['pieces'] if p['kind'] == 'release' and p['commit'] == record['commit']]
        require(len(releases) == 1 and releases[0]['items'] == spec['items']
                and releases[0]['source_piece_ids'] == spec['source_piece_ids'] and source['items'] == [], reason)
    freeze, approval = source['freeze'], source['approval']
    require(freeze and freeze['judged'] is False and freeze['head_commit'] == member['frozen_head']
            and freeze['piece_revision'] == member['observation']['freeze_revision']
            and approval and approval == member['observation']['approval'], reason)
    rounds = [s['round'] for s in source['stages_so_far'] if s['stage_id'] == 'review'
              and s['left_outcome'] == 'approved' and s['left_ms'] == approval['at_ms']]
    require(len(rounds) == 1, reason)
    clock = recorder.view('pipeline_clock', {'piece_id': piece})['record']
    roles = recorder.view('role_stations', workspace)
    actors = [h['actor_id'] for h in roles['holders']]
    holders = [actors[i] for i in roles['stations']['audit']]
    builders = [actors[i] for i in roles['stations']['build']]
    coordinator = recorder.view('workspace', workspace)['workspace']['coordinator_id']
    require(coordinator in builders or len(builders) == 1, reason)
    recipient = coordinator if coordinator in builders else builders[0]
    require(offer['recipient'] == recipient, reason)
    auditors = independent_auditors(holders, freeze['by'], recipient, piece_build_lanes(clock) | {recorder.settings['seat']})
    return source['topic']['id'], auditors, rounds[0], freeze['at_ms'], approval['at_ms']


def group_message(recorder, ref, topic, auditors, earliest, latest, reason):
    require(isinstance(ref, dict) and set(ref) == {'message_id', 'revision'}
            and isinstance(ref['message_id'], str) and re.fullmatch(r'm-[0-9a-f]{32}', ref['message_id'])
            and type(ref['revision']) is int and ref['revision'] > 0, reason)
    key = {'kind': 'message', 'id': ref['message_id']}
    message = recorder.view('source', {'source_ref': key})
    require(message.get('source_ref') == key and message.get('topic_id') == topic
            and message.get('author_kind') == 'agent' and message.get('author') in auditors
            and not any(message.get(k) for k in ('whisper', 'withdrawal', 'removal', 'withheld', 'struck'))
            and type(message.get('revision')) is int and type(message.get('current_revision')) is int
            and message['revision'] == message['current_revision'] == ref['revision']
            and type(message.get('seq')) is int and message['seq'] > 0
            and type(message.get('sent_ms')) is int and earliest <= message['sent_ms'] <= latest
            and ((ref['revision'] == 1 and not message.get('edited_ms')) or
                 (ref['revision'] > 1 and message['sent_ms'] <= message['edited_ms'] <= latest)), reason)
    return message


def check_reviewed_resolution(live, recorder, spec, packet, member, *, record=None, train=None):
    number, carry, frozen = member['number'], member['carry'], member['frozen_head']
    reason = 'The conflict in item %s needs Audit approval of its exact carry' % number
    key = str(number)
    offer = packet['offer']
    require(spec['kind'] == 'ordinary' and member['base'] == spec['base']
            and spec['source_piece_ids'][spec['items'].index(number)] == member['piece_id']
            and (offer['items'], offer['source_piece_ids'], offer['head'], offer['base'])
            == (spec['items'], spec['source_piece_ids'], spec['source'], spec['base'])
            and git(live, 'rev-parse', carry + '^@').decode().splitlines() == [frozen, spec['base']], reason)
    tree = ref(live, carry + '^{tree}')
    historical = record is not None and record['release'] == 1293
    if record is not None:
        saved = record['measurements']['train']
        rows = [{'item': m['number'], 'approved_head': m['frozen_head'], 'review': m['audit']['message_id']}
                for m in packet['comparison']['sources']]
        require(saved['kind'] == train['kind'] == 'ordinary' and train['ordinary_group'] is True
                and saved['group_head'] == spec['source'] and saved['items'] == train['items'] == rows
                and saved['merge_commit'] == train['merge_commit'] == record['commit']
                and saved['merged_tree'] == train['merged_tree'] == spec['tree']
                and record['release'] == spec['release'] and record['previous'] == spec['base'], reason)
    reviews = (release_1293_reviews(record, spec, packet, train, member, tree, reason) if historical
               else spec.get('group_reviews', {}).get(key))
    require(isinstance(reviews, dict) and set(reviews) == {'source', 'resolution'}
            and type(member['audit'].get('revision')) is int and member['audit'] in reviews.values(), reason)
    topic, auditors, review_round, frozen_ms, approved_ms = group_review_context(
        recorder, spec, member, record, offer, reason)
    cutoff = record['deployed_ms'] if record is not None else time.time_ns() // 1000000
    source = group_message(recorder, reviews['source'], topic, auditors, frozen_ms, approved_ms, reason)
    resolution = group_message(recorder, reviews['resolution'], topic, auditors, approved_ms, cutoff, reason)
    require(source['seq'] < resolution['seq'] and reviews['source'] != reviews['resolution']
            and audit_decision(source['body']) == ('ship', frozen, review_round, {number}), reason)
    decision = ('ship', carry, review_round, {number})
    if historical:
        require(topic == 't-2e0d0fa4572b48d484b6baa6508a42db' and review_round == 1
                and source['author'] == resolution['author'] == 'auditor'
                and (source['seq'], source['sent_ms']) == (77543, 1798771349707)
                and (resolution['seq'], resolution['sent_ms']) == (78686, 1798817066556)
                and hashlib.sha256(source['body'].encode()).hexdigest()
                == '373723e624c4423b5b46aab4d80134038d92c419ba53dbeae329d660d7773530'
                and hashlib.sha256(resolution['body'].encode()).hexdigest()
                == 'eddc3e4363fa4d7d6b1a12efd2b5448ff78cf40182d07d19c7724eb8b88d70c2', reason)
    else:
        require(audit_decision(resolution['body']) == decision, reason)
    # A Ship on the carry cannot lift a hold on the original review.
    for head, message in ((frozen, source), (carry, resolution)):
        check_latest_resolution_verdict(recorder, {'topic': topic, 'approved_head': head, 'source': head},
                                        {'deployed_ms': cutoff}, auditors, message, decision, reason)
    proof = dict(reviews, item=number, frozen_head=frozen, carry=carry, base=spec['base'], tree=tree,
                 comparison_sha256=offer['comparison_sha256'])
    if record is not None and not historical:
        require(_json_bytes(packet.get('resolutions', {}).get(key)) == _json_bytes(proof), reason)
    return proof


def premerge_resolutions(live, recorder, spec, packet):
    """Check each non-generated merge before the gate and again on every retry."""
    _, comparison = verify_premerge_packet(packet, spec)
    archives = comparison.get('startup_archives', {})
    require(isinstance(archives, dict) and set(archives) <= {str(m['number']) for m in comparison['sources']},
            'The startup archive receipts must name group members')
    require(isinstance(spec.get('group_reviews', {}), dict), 'The group reviews must be keyed by item')
    objects = git(live, 'rev-parse', '--path-format=absolute', '--git-path', 'objects').decode().strip()
    proofs = {}
    with tempfile.TemporaryDirectory(prefix='group-review-') as scratch:
        env = dict(os.environ, GIT_OBJECT_DIRECTORY=scratch, GIT_ALTERNATE_OBJECT_DIRECTORIES=objects)
        for member in comparison['sources']:
            key = str(member['number'])
            if key in archives:
                try:
                    startup_archive_carry.verify(live, member['frozen_head'], spec['base'], member['carry'],
                                                 archives[key])
                except startup_archive_carry.Refused as error:
                    raise Refused('The startup archive for item %s needs review' % key) from error
                continue
            try:
                expected = git(live, 'merge-tree', '--write-tree', spec['base'], member['frozen_head'], env=env)
            except subprocess.CalledProcessError as error:
                if error.returncode != 1:
                    raise
                proofs[key] = check_reviewed_resolution(live, recorder, spec, packet, member)
            else:
                require(ref(live, member['carry'] + '^{tree}') == expected.decode().strip(),
                        'The carry for item %s differs from its approved change' % key)
    require(set(spec.get('group_reviews', {})) == set(proofs), 'The group reviews differ from its conflicts')
    return proofs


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


def resolution_review(recorder, record, spec, number, original, reason):
    """Use the source piece's approved round and the same exclusions as an ordinary offer."""
    freeze, pieces = single_freeze(recorder, record, spec, number, original)
    source_id = freeze['source_piece_id']
    source = next((p for p in pieces if p['kind'] == 'piece' and p['id'] == source_id), None)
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
    return freeze, rounds[0], independent_auditors(holders, freeze['by'], recipient, lanes)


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
            if newer and newer[1] in (spec['approved_head'], spec['source']) and newer[2:] == decision[2:]:
                raise Refused(reason)
        if page['next_cursor'] is None:
            return
        require(page['next_cursor'] > cursor, reason)
        cursor = page['next_cursor']


def check_single_resolution(recorder, record, spec, train, rows, original):
    """Only a verdict recorded by this deployment can explain a conflicted carry."""
    number, carry = rows[0]['item'], spec['source']
    reason = 'The conflict in item %s needs Audit approval of its exact carry' % number
    saved = (record.get('measurements') or {}).get('train') or {}
    kind = spec.get('kind', 'ordinary')
    require(isinstance(train, dict) and isinstance(saved, dict) and saved.get('kind') == train.get('kind') == kind
            and saved.get('merge_commit') == record['commit'] and saved.get('merged_tree') == spec['tree']
            and saved.get('items') == rows and rows[0]['approved_head'] == carry
            and rows[0].get('review') == spec.get('review'), reason)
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
        ids = list(dict.fromkeys(re.findall(r'\bm-[0-9a-f]{32}\b', rows[0]['review'])))
        require(1 <= len(ids) <= 2, reason)

    freeze, approved_round, auditors = resolution_review(recorder, record, spec, number, original, reason)
    proof = None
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
        require(status == 'ship' and items == {number} and round_number == approved_round, reason)
        if kind == 'ordinary' and head == original:
            continue
        require(head == carry and proof is None, reason)
        check_latest_resolution_verdict(recorder, spec, record, auditors, message, decision, reason)
        proof = {'message_id': review_id, 'revision': revision, 'carry': carry}
    require(proof is not None, reason)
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
            if len(rows) == 1:
                require(spec.get('approved_head') == original and spec.get('review_head', original) == original
                        and spec.get('carry', source) == source, 'The recorded carry and approved head disagree')
                parents = git(live, 'rev-parse', source + '^@').decode().splitlines()
                if source != original:
                    require(parents == [original, base],
                            'The carry parents must be the approved head followed by the live predecessor')
                elif len(parents) > 1:
                    single_freeze(recorder, record, spec, rows[0]['item'], original)
            try:
                expected = clean_merge(base, original)
            except subprocess.CalledProcessError as error:
                if error.returncode != 1 or len(rows) != 1 or source == original:
                    raise
                return check_single_resolution(recorder, record, spec, train, rows, original)
            require(expected == tree, 'The carry changes more than the approved source')
            return
        resolutions = {}
        packet = read_json(folder / 'GROUP-PREMERGE.json')
        requested, saved = spec.get('group_reviews', {}), packet.get('resolutions', {})
        require(isinstance(requested, dict) and isinstance(saved, dict),
                'The saved group resolutions must be keyed by item')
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
                resolutions[str(member['number'])] = check_reviewed_resolution(
                    live, recorder, spec, packet, member, record=record, train=train)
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
        if not resolutions or record['release'] != 1293:
            require(set(requested) == set(saved) == set(resolutions),
                    'The saved group resolutions differ from the reviewed conflicts')
        if resolutions:
            proof['group_resolutions'] = resolutions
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
