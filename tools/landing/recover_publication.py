"""Read-only preconditions for publishing one ordinary record recovered after DATABASE_BUSY."""
from __future__ import annotations

from http.client import HTTPException
import json
from pathlib import Path
import shlex
import subprocess

import decisions
import migrate_record
from verify_published_release import CommandFailed, Recorder, Refused, read_json, require, verify
from aim_next.ordinary_landing import audit_decision
from aim_next.releases import Refusal, release_item, release_row
from tools import releases, train

RECOVERY_ERRORS = (Refused, CommandFailed, Refusal, train.Refused, HTTPException,
                   OSError, ValueError, TypeError, KeyError, IndexError, AttributeError, subprocess.SubprocessError)


def exact(left, right):
    # False and 0, or True and 1, must not be interchangeable in receipts.
    return json.dumps(left, sort_keys=True) == json.dumps(right, sort_keys=True)


def check_attempt(folder, attempt, spec, land):
    require(attempt.absolute() == attempt.resolve() and attempt.parent.resolve() == folder / 'attempts'
            and not any(p.is_symlink() or p.stat().st_mode & 0o222 for p in (attempt, *attempt.rglob('*'))),
            'Use the original sealed landing attempt without links')
    binding = (attempt / 'binding.txt').read_text().splitlines()
    require(binding[:4] == [f'folder {folder}', f'carry {spec["wt"]}',
                            f'carry head {spec["source"]} tree {spec["tree"]}', f'live head {spec["base"]}']
            and shlex.split((attempt / 'land.cmd').read_text())[-3:] == [str(folder), '--attempt', str(attempt)],
            'The attempt belongs to another landing or carry')
    node = (attempt / 'node-suite-tap/binding.txt').read_text().splitlines()
    require(node[0] == f'carry {spec["wt"]} head {spec["source"]} tree {spec["tree"]}'
            and f' head {spec["base"]} tree ' in node[1]
            and all('PREFLIGHT OK' in (attempt / name).read_text() for name in ('preflight-early.out', 'preflight.out')),
            'The original preflight or Node binding does not match the checked carry')
    phases = {'preflight-early': 0, 'node-suite': 0, 'viewport': 0, 'preflight': 0, 'land': 1}
    require((attempt / 'phases.txt').read_text().splitlines() == [f'{k} exit {v}' for k, v in phases.items()]
            and all((attempt / (k + '.exit')).read_text().strip() == str(v) for k, v in phases.items())
            and not (folder / 'DEPLOY-END.json').exists() and 'DEPLOY EXIT0' not in land,
            'Recovery requires passing carry checks followed by a failed landing')


def check_deploy(folder, spec, land, instance, workspace):
    evidence = folder / 'deploy'
    lines = land.splitlines()

    def phase(name):
        # deploy.record prints the first 400 characters of the same JSON to land.out.
        data = read_json(evidence / (name + '.json'))
        require([line for line in lines if line.startswith(name + ' ')] == [name + ' ' + json.dumps(data)[:400]],
                f'{name} does not match the sealed attempt')
        return data

    release = spec['release']
    saved = evidence / f'release-{release}.json'
    record = read_json(saved)
    receipt = phase('11-release')
    write, = receipt['writes']
    failure = json.loads(write['stdout'])
    require(exact(receipt['records'], [record]) and write['release'] == release and write['exit'] == 75
            and failure['ok'] is False and failure['error']['code'] == 'DATABASE_BUSY'
            and failure['error']['retryable'] is True, 'Expected one failed record-release write for this deployment')
    stop = read_json(folder / 'STOP.json')
    prefix = f'release {release} is live but the record of release {release} was not written'
    require(stop['phase'] == 'deploy' and stop['error'].startswith(prefix + ' (' + write['stdout'].strip()[:300] + ')')
            and stop['error'].endswith(' --record ' + str(saved))
            and [line for line in lines if line.startswith('STOP ')] == ['STOP deploy ' + stop['error'][:1500]],
            'The sealed failure was not this release record write')

    replay = read_json(folder / f'RECORD-RELEASE-{release}-RECOVERY.json')
    answer = json.loads(replay['stdout'])
    row = answer['release']
    expected = release_item(dict(release_row(record), recorded_ms=row['recorded_ms'], hosted_judgment=None))
    require(exact(replay['exit'], 0) and answer['ok'] is True and answer['recorded'] is True
            and answer['instance_id'] == instance and exact(row, expected),
            'The recovered receipt does not record the original deployment on this instance')
    health = phase('10-verify')
    require(exact([health[k] for k in ('cli_exit', 'root_status', 'runner_alive', 'server_alive')], [0, 200, True, True])
            and json.loads(health['cli'])['binding']['instance_id'] == instance,
            'Original deployment health or instance differs')
    require(exact(dict(phase('02-release')['record'], deployed_at=health['deployed_at'], evidence=str(evidence)), record),
            'The deployed release differs from the plan')
    schema = migrate_record.schema_versions(phase('06-migrate'))
    require(schema and schema[0] == schema[1], 'The deploy did not verify an unchanged schema')
    run = phase('02-run')
    checks = read_json(evidence / 'checks-run.json')
    result = json.loads(run['stdout'])
    report = phase('02-checks')
    stage = phase('03-stage')['piece']
    require(exact(run['exit'], 0) and run['held'] is None and result['ok'] is True and result['recorded'] is True
            and result['instance_id'] == instance and result['run_id'] and run['run'] == str(evidence / 'checks-run.json')
            and (checks['base']['commit'], checks['commit'], checks['outcome']) == (spec['base'], record['commit'], workspace)
            and exact(report['run'], checks) and exact(report['release_piece'], stage)
            and (report['candidate_release'], report['outcome'], report['worse']) == (release, workspace, [])
            and checks['steps'] and all(step['passed'] is True for step in checks['steps']),
            'The deployment checks did not pass on the recorded merge and base')
    releases.verify_record(record, evidence)
    train = read_json(folder / 'TRAIN.json')
    expected_train = dict(pr=spec['pr'], merge_commit=record['commit'], merged_tree=spec['tree'], kind='ordinary',
                          items=[dict(item=spec['items'][0], approved_head=spec['source'], review=spec['review'])],
                          hosted_run=None, judgment=None)
    merged = read_json(folder / 'MERGED.json')
    require(exact(train, expected_train) and merged['state'] == 'MERGED'
            and (merged['number'], merged['headRefOid'], merged['baseRefOid'], merged['mergeCommit']['oid'])
            == (spec['pr'], spec['source'], spec['base'], record['commit']),
            'The original single-item train differs from the reviewed carry')
    return row, phase('00-train'), stage


def check_approval(folder, attempt, spec, item, row, stage, recorder):
    before = read_json(folder / 'ITEM-STAGE-PREMERGE.json')['item']
    offered = before['piece']
    source, = [piece for piece in item['pieces'] if piece['id'] == spec['piece']]
    released, = [piece for piece in item['pieces'] if piece['id'] == stage['id']]
    require((stage['release'], stage['stage']) == (spec['release'], 'checks')
            and (released['kind'], released['source_piece_ids'], released['items'], released['commit'])
            == ('release', [spec['piece']], spec['items'], row['commit'])
            and item['shipped'] == {'release': spec['release'], 'deployed_ms': row['deployed_ms']},
            'The item is not in the checked release of this source piece')
    freeze = source['freeze']
    require((source['kind'], source['topic']['id'], freeze['head_commit'], freeze['judged'])
            == ('piece', spec['topic'], spec['approved_head'], False)
            and (offered['id'], offered['items']) == (spec['piece'], spec['items'])
            and exact(offered['freeze'], freeze) and exact(offered['approval'], source['approval'])
            and not decisions.ordinary_offer_refusal(before, spec['source'], spec['base']),
            'The pre-merge offer, freeze or approval has changed')
    decisions.proof(spec, source)
    audit = offered['landing_offer']['audit']
    message = recorder.view('source', {'source_ref': {'kind': 'message', 'id': audit['message_id']}})
    review = [s for s in source['stages_so_far'] if s['stage_id'] == 'review'][-1]
    require(review['left_outcome'] == 'approved' and review['left_ms'] == source['approval']['at_ms']
            and message['source_ref'] == {'kind': 'message', 'id': audit['message_id']}
            and message['topic_id'] == spec['topic'] and message['revision'] == audit['revision']
            and message['author_kind'] == 'agent' and not any(message.get(k) for k in
                ('withheld', 'removal', 'whisper', 'withdrawal', 'struck'))
            and audit_decision(message['body']) == ('ship', spec['approved_head'], review['round'], set(spec['items'])),
            'The current Audit verdict does not approve this exact frozen source')
    comparison = read_json(attempt / 'node-suite-tap/comparison.json')
    reading = read_json(folder / 'LANDING-PATH-READING.json')
    path = json.loads(reading['stdout'])
    observation = dict(approval=source['approval'], freeze_revision=freeze['piece_revision'],
                       piece_revision=offered['version'], release_count=spec['release'] - 1)
    require(exact(reading['exit'], 0) and path['path'] == 'ordinary' and path['needs_checking_again'] is False
            and path['refusal'] is None and not path['guarded_paths']
            and comparison['piece_id'] == spec['piece'] and comparison['status'] == 'passed'
            and exact(comparison['exit'], 0) and comparison['reason'] is None and all(
                (p['base_commit'], p['carry_commit'], p['candidate_commit']) ==
                (spec['base'], spec['source'], reading['candidate']) and exact(p['observation'], observation)
                for p in (path, comparison)), 'The checked carry does not match the approved landing path')


def check_recovery(settings, spec, attempt, number, answer, land):
    folder = attempt.resolve().parent.parent
    require(folder == Path(settings['work']).resolve() / f'{number}-land'
            and spec['kind'] == 'ordinary' and 'source_piece_ids' not in spec
            and exact(spec['items'], [number]) and answer['item']['number'] == number
            and spec['approved_head'] == spec['review_head'] and spec['source'] == spec['carry']
            and type(spec['release']) is int and spec['release'] > 0, 'Expected one ordinary item in its landing folder')
    check_attempt(folder, attempt, spec, land)
    recorder = Recorder(settings)
    instance = recorder.binding['instance_id']
    require(answer['instance_id'] == instance and answer['workspace_id'] == settings['workspace'],
            'The item is from another instance or workspace')
    recovered, deployed, stage = check_deploy(folder, spec, land, instance, settings['workspace'])
    train = recovered['measurements']['train']
    require(train['file'] == str(folder / 'TRAIN.json') and train['release_branch'] == settings['release_branch']
            and exact(train, dict(read_json(folder / 'TRAIN.json'), file=train['file'],
                                  release_branch=settings['release_branch'], judgment='pending'))
            and exact(deployed, dict(train, live=spec['base'], guarded_changes=[])),
            'The recorded train differs from the one deployed')
    check_approval(folder, attempt, spec, answer['item'], recovered, stage, recorder)
    # Run the same service, checkout, remote and approved-tree checks as after
    # publication, but never use the historical-release fallback for recovery.
    verify(settings, folder, number, spec['release'], recovered=recovered, recorder=recorder)
