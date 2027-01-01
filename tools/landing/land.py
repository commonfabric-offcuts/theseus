from __future__ import annotations
import time
import datetime, hashlib, importlib.util, json, os, signal, subprocess, sys
from contextlib import ExitStack, nullcontext
from pathlib import Path

# land.py FOLDER [--preflight]: the landing of one approved head, from the landing folder FOLDER (SPEC.json,
# MERGE-BODY.txt), with this seat's settings from config.py. --preflight stops before any effect.
KIT = Path(__file__).resolve().parent
sys.path.insert(0, str(KIT))
import config, decisions, execution_compare, github_commands, land_detached, runner_visible  # noqa: E402
import startup_archive_carry  # noqa: E402
from github_commands import run  # noqa: E402
from shipping_instance import configured_instance, select_instance  # noqa: E402
from turn_boundary import wait_boundary  # noqa: E402
SETTINGS = config.load()
CO = Path(SETTINGS['coordinator']); SHIP = Path(SETTINGS['ship']); LIVE = Path(SETTINGS['live']); LANDDIR = Path(SETTINGS['work'])
try:
    INSTANCE = select_instance(SETTINGS['instance'], configured_instance(CO / 'deploy-trains.json'))
except ValueError as error:
    raise SystemExit('REFUSED: %s' % error) from error
CLI = config.cli(SETTINGS) + ['--json']
os.environ['THESEUS_INSTANCE'] = str(INSTANCE)
OUT = Path(sys.argv[1]).resolve()
REMOTE = SETTINGS['remote']; REPO = SETTINGS['repo']; BRANCH = SETTINGS['release_branch']; WORKSPACE = SETTINGS['workspace']
SPEC = json.loads((OUT/'SPEC.json').read_text())
WT = Path(SPEC['wt']); BASE = SPEC['base']; SOURCE = SPEC['source']; TREE = SPEC['tree']; PR = SPEC['pr']
ITEMS = SPEC['items']; PIECE = SPEC['piece']; TOPIC = SPEC['topic']; RELEASE = SPEC['release']; REVIEW = SPEC.get('review')
TITLE = SPEC['title']; FILES = SPEC['files']; KIND = SPEC.get('kind', 'ordinary'); JUDGMENT = SPEC.get('judgment')
PREFLIGHT = '--preflight' in sys.argv
RECONCILE_GROUP = '--reconcile-group' in sys.argv
GROUP_ORDINARY = 'source_piece_ids' in SPEC
if GROUP_ORDINARY:
    from landing_path_reading import Recorder, _atomic_write, _json_bytes
    from release_group import checked_group, clear_unmerged_gate, current_options, group_folder, resumed_group
PAIRED_ORDINARY = KIND == 'ordinary' and len(ITEMS) == 2 and not GROUP_ORDINARY
pair_offer_message = None
group_offer = None

def now(): return datetime.datetime.now().astimezone().isoformat()
def save(name, data): (OUT/name).write_text(json.dumps(data, indent=2)+'\n')
def git(*args): return run(['git', '-C', str(WT), *args]).strip()
def github_git(repo, *args):
    return github_commands.read_command(['git', '-C', str(repo), *args]).strip()

def read_pr():
    return json.loads(github_commands.read_command([
        'gh', 'pr', 'view', str(PR), '--repo', REPO, '--json',
        'number,state,headRefOid,baseRefName,baseRefOid,mergeable,mergeCommit',
    ]))

def read_merge(merge):
    observed = github_commands.read_merge(WT, LIVE, REMOTE, merge)
    if CAPTURE_PREMERGE:
        proof = git('show', '-s', '--format=%(trailers:key=Theseus-Premerge,separator=%x1d)', merge)
        if proof not in {'Theseus-Premerge: ' + digest for digest in prepared_digests}:
            raise RuntimeError('The merged commit does not bind the saved GitHub records')
    return observed

def remote_base():
    return github_git(WT, 'ls-remote', REMOTE, 'refs/heads/'+BRANCH).split()[0]

def item(name):
    raw = run(CLI+['item',WORKSPACE,str(ITEMS[0])]); (OUT/name).write_text(raw)
    return json.JSONDecoder().raw_decode(raw)[0]['item']

def require_offer(observed):
    if KIND != 'ordinary':
        return
    refusal = decisions.ordinary_offer_refusal(observed, SOURCE, BASE)
    if refusal:
        raise RuntimeError(refusal)

def read_group_offer():
    return checked_group(OUT, SPEC, current_options(Recorder(SETTINGS)), require_message=True)

def require_free_group_gate(observed):
    if observed.get('release_merge_pending'):
        raise RuntimeError('Confirm the admitted group merge before another landing can merge')

def clear_failed_group_merge():
    clear_unmerged_gate(OUT, SPEC, Recorder(SETTINGS), read_pr(), BRANCH, remote_base,
                        identity=f'{attempt_dir}:failed-merge')

def require_deploy_resources(receipt):
    # Measure the installed guard's database and backup volumes without retiring work during preflight.
    backup_space = deployment.backup_space
    try:
        reading = backup_space.guard(deploy_config.instance, database=deployment.backup_database(deploy_config),
                                     backup_root=backup_root, cleanup=False)
    except backup_space.InsufficientSpace as error:
        save(receipt, error.reading)
        raise
    try:
        reading['chrome'] = deployment.release_check.chrome_path()
    finally:
        save(receipt, reading)

CAPTURE_PREMERGE = KIND == 'judged-first' and SPEC.get('lookahead') is None
MERGE_BODY = OUT / ('JUDGED-MERGE-BODY.txt' if CAPTURE_PREMERGE else 'MERGE-BODY.txt')
prepared_digests = set()


def save_premerge(records):
    from landing_path_reading import _atomic_write
    return github_commands.save_premerge(OUT, original_body, records, _atomic_write)


def capture_premerge():
    # The rehearsal can take minutes. Authenticate again on every merge attempt,
    # before the existing final resource and board authority checks.
    records = {}
    try:
        deployment.admit(deploy_config, pre, capture=records, **admission_options)
    except deployment.Refused as error:
        raise github_commands.CaptureRefused(str(error)) from error
    prepared_digests.add(save_premerge(records))


def before_merge(attempt):
    global pair_offer_message, group_offer
    require_deploy_resources('DEPLOY-RESOURCES-PREMERGE.json')
    receipt = 'ITEM-STAGE-PREMERGE.json' if attempt == 1 else 'ITEM-STAGE-PRERETRY.json'
    observed = item(receipt)
    if GROUP_ORDINARY:
        pr = read_pr()
        if ((pr['number'], pr['state'], pr['headRefOid'], pr['baseRefName'], pr['baseRefOid'])
                != (PR, 'OPEN', SOURCE, BRANCH, BASE) or remote_base() != BASE):
            raise RuntimeError('The group pull request or release predecessor changed before merge admission')
        group_offer, comparison = read_group_offer()
        packet = {'offer': group_offer, 'comparison': comparison}
        from verify_published_release import premerge_resolutions
        resolutions = premerge_resolutions(WT, Recorder(SETTINGS), SPEC, packet)
        if resolutions:
            packet['resolutions'] = resolutions
        path = OUT / 'GROUP-PREMERGE.json'
        if attempt > 1 and json.loads(path.read_text()) != packet:
            raise RuntimeError('The group choice changed before the merge retry')
        _atomic_write(path, _json_bytes(packet))
        Recorder(SETTINGS).group('pipeline.release_group_merge_gate', {'action': 'admit', 'message_id': group_offer['message_id']},
                                 group_offer['plan_revision'], identity=f'{attempt_dir}:merge:{attempt}')
        return group_offer, comparison
    require_free_group_gate(observed)
    require_offer(observed)
    carry_read = None
    if not REUSE_COMBINE and not (observed.get('piece') or {}).get('freeze') and 'carry_read' in SPEC:
        ref = SPEC['carry_read']
        raw = run(CLI + ['read', ref['topic'], '--after', str(ref['seq'] - 1), '--limit', '1'])
        carry_read = decisions.message_from_read([json.loads(line) for line in raw.splitlines() if line.strip()],
                                                 ref['id'])
    authority = decisions.merge_authority(SPEC, observed, REUSE_COMBINE, carry_read)
    if PAIRED_ORDINARY:
        pair_offer_message = observed['piece']['landing_offer']['message_id']
        return authority, pair_offer_message
    return authority

def stage(name, argv):
    # Stage moves may need fable's authority; a refusal is recorded, never worked around.
    try: (OUT/name).write_text(run(CLI+argv)); return True
    except RuntimeError as error:
        save(name.replace('.json','-REFUSED.json'), {'at': now(), 'error': str(error)[:4000]}); print('STAGE REFUSED', name, flush=True); return False

phase='preflight'
group_runner_hold = ExitStack()
waited_before_merge = False
try:
    if PIECE and not RECONCILE_GROUP and (not isinstance(REVIEW, str) or not REVIEW.strip()):
        raise RuntimeError('SPEC["review"] must be a non-empty string whenever SPEC["piece"] is set')
    merge_record = OUT / 'MERGED.json'
    assert GROUP_ORDINARY or not merge_record.exists(), 'Read the existing attempt before proceeding'
    if KIND == 'judged-first':
        (OUT/'JUDGED-PREFLIGHT.json').unlink(missing_ok=True)
    assert git('rev-parse','HEAD') == SOURCE and git('rev-parse','HEAD^{tree}') == TREE
    assert not git('status','--porcelain')
    if KIND == 'ordinary' and not PREFLIGHT and not RECONCILE_GROUP:
        from viewport_checks import require_receipt
        if '--attempt' not in sys.argv:
            raise ValueError('An ordinary landing needs the attempt with its required viewport phase')
        attempt_dir = Path(sys.argv[sys.argv.index('--attempt') + 1]).resolve()
        if attempt_dir.parent != (OUT / 'attempts').resolve():
            raise ValueError('The viewport receipt must belong to this landing’s attempt')
        require_receipt(attempt_dir, SOURCE, TREE)
    # The review was written of one head; the landing merges exactly that head, or live merged into it.
    if GROUP_ORDINARY:
        assert OUT == group_folder(LANDDIR, SPEC) and PIECE == SPEC['source_piece_ids'][0]
        assert not (OUT/'DEPLOY-START.json').exists(), 'Read the existing group deployment before retrying'
        if not PREFLIGHT or RECONCILE_GROUP:
            attempt_dir = Path(sys.argv[sys.argv.index('--attempt') + 1]).resolve()
            assert attempt_dir.parent == OUT / 'attempts'
            if not RECONCILE_GROUP:
                assert (attempt_dir / 'node-suite.exit').read_text().strip() == '0'
    else:
        _refusal = decisions.carry_refusal(SPEC, git('rev-parse', SOURCE+'^@').split())
        assert _refusal is None, _refusal
        if 'startup_archive' in SPEC:
            assert KIND == 'ordinary', 'Generated startup archive receipts apply to ordinary carries'
            startup_archive_carry.verify(WT, SPEC['approved_head'], BASE, SOURCE, SPEC['startup_archive'])
    # The node comparison reads execution_changes only after the whole suite; a malformed entry refuses here instead.
    _refusal = execution_compare.entries_problem(SPEC.get('execution_changes') or [])
    assert _refusal is None, _refusal
    # Live may have moved past the source's base by a merge that changed no tree (a judged head landed as the
    # same tree): the merge of SOURCE onto BASE is then exactly SOURCE's tree. Anything else needs a carry first.
    _mb=git('merge-base',BASE,SOURCE)
    assert _mb==BASE or git('rev-parse',_mb+'^{tree}')==git('rev-parse',BASE+'^{tree}'), ('live moved with a different tree; carry first', _mb)
    assert run(['git','-C',str(LIVE),'rev-parse','HEAD']).strip() == BASE, 'live is not at BASE'
    assert not run(['git','-C',str(LIVE),'status','--porcelain','--untracked-files=no']).strip()
    group_resume_merge = None
    if GROUP_ORDINARY:
        pr = read_pr()
        if RECONCILE_GROUP:
            land_detached.require_detached(OUT)
            clear_unmerged_gate(OUT, SPEC, Recorder(SETTINGS), pr, BRANCH, remote_base,
                                identity=f'{attempt_dir}:reconcile')
            print('GROUP MERGE RECONCILED', flush=True)
            sys.exit(0)
        if pr['state'] == 'MERGED':
            group_resume_merge = github_commands.verified_merge(pr, number=PR, branch=BRANCH, base=BASE, head=SOURCE,
                                                              tree=TREE, read_merge=read_merge)
            if merge_record.exists() and json.loads(merge_record.read_text())['mergeCommit']['oid'] != group_resume_merge:
                raise RuntimeError('The saved group merge differs from the verified pull request')
            resumed_group(OUT, SPEC, Recorder(SETTINGS), group_resume_merge)
            _atomic_write(merge_record, _json_bytes(pr))
        else:
            assert not merge_record.exists(), 'The saved group merge no longer matches GitHub'
            read_group_offer()
    assert remote_base() == (group_resume_merge or BASE)
    latest = json.loads(run(CLI+['releases','--limit','1']))['items'][0]
    assert latest['release']==RELEASE-1 and latest['commit']==BASE, latest
    if not GROUP_ORDINARY:
        pr=read_pr()
    save('PR-BEFORE.json',pr)
    assert (group_resume_merge or pr['state']=='OPEN') and pr['headRefOid']==SOURCE and pr['baseRefName']==BRANCH, pr
    guard=json.loads((CO/SPEC['guard']).read_text())
    assert hashlib.sha256(Path(guard['tool']).read_bytes()).hexdigest()==guard['tool_sha256']
    for relative,digest in guard['verified_file_sha256'].items():
        assert hashlib.sha256((Path(guard['checkout'])/relative).read_bytes()).hexdigest()==digest
    # Rehearsal runs from the kit, which can have a different physical
    # parent from both the installed deploy guard and the carry worktree.
    run([sys.executable, '-IB', str(KIT / 'rehearsal_checks.py'), str(WT), guard['checkout']])
    sys.path.insert(0,guard['checkout'])
    from tools import deploy as deployment, releases, train
    if GROUP_ORDINARY:
        if not callable(getattr(releases, 'shipped_group', None)):
            raise RuntimeError('Install a release guard with approved group ordering before merging an ordinary group')
        guard_max = getattr(train, 'MAX_ORDINARY_GROUP_ITEMS', 2)
        if len(ITEMS) > guard_max:
            raise RuntimeError(
                f'Install a release guard supporting {len(ITEMS)}-item ordinary groups '
                f'(installed guard supports at most {guard_max}) before merging'
            )
    if 'lookahead' in SPEC and SPEC['lookahead'] is None:
        raise RuntimeError('A lookahead landing needs its protected archive')
    admission_options = decisions.admission_options(KIND, deployment.admit, JUDGMENT, PR, SPEC.get('lookahead'))
    if CAPTURE_PREMERGE:
        import inspect
        if 'capture' not in inspect.signature(deployment.admit).parameters:
            raise RuntimeError('Install a deploy guard supporting pre-merge GitHub records before judged preflight')
    # LANDED ON READS (Tony, Nov 23 6:42), item 1182: the installed guard predates live's file classification, under which
    # live's PLANNING_PATHS (aim_next/judgment.py at BASE) are planning inputs, not deploy-tool files, and Core freezes a
    # piece that changes only them as ordinary. The installed guard's guarded list is read through live's rule for this
    # process only: those paths leave it, every other guarded path stays. Receipt: LAND-ON-READS.json. 1182 removes this.
    import ast as _ast
    _live_planning=()
    for _node in _ast.parse(git('show',BASE+':aim_next/judgment.py')).body:
        if isinstance(_node,_ast.Assign) and any(getattr(t,'id',None)=='PLANNING_PATHS' for t in _node.targets):
            _live_planning=tuple(_ast.literal_eval(_node.value))
    _installed_guarded=train.guarded; _planning_receipt=[]
    def _guarded_on_live_rule(paths):
        kept_=list(_installed_guarded(paths)); dropped_=[p for p in kept_ if p in _live_planning]
        if dropped_ and not _planning_receipt:
            _planning_receipt.append(dropped_)
            with open(OUT/'LAND-ON-READS.json','a') as receipt:
                receipt.write(json.dumps({'at':now(),'base':BASE,'source':SOURCE,'installed_guarded':kept_,
                    'live_planning_paths':list(_live_planning),'ordinary_under_live':dropped_,
                    'rule':'Tony Nov 23 6:42: land on reads, fix the tool after','tool_item':1182})+'\n')
            print('LANDED ON READS: live classifies', dropped_, 'as planning inputs', flush=True)
        return [p for p in kept_ if p not in _live_planning]
    train.guarded=_guarded_on_live_rule
    trailer=run(['git','interpret-trailers','--parse',str(OUT/'MERGE-BODY.txt')]).strip()
    assert trailer.startswith('Pipeline:') and releases.trailer_items(trailer.split(':',1)[1].strip())==ITEMS,trailer
    changed=git('diff','--name-only',BASE,SOURCE).splitlines()
    # The landed train classifies by the guarded list alone (aim_next/judgment.py); no input-declaration exemption.
    kept=train.guarded(changed); additions=[]
    assert len(changed)==FILES, len(changed)
    if KIND == 'ordinary': assert not kept, kept
    spec=importlib.util.spec_from_file_location('ship_warp',SHIP)
    ship=importlib.util.module_from_spec(spec);spec.loader.exec_module(ship)
    current=item('ITEM-PRELAND.json')
    if not GROUP_ORDINARY:
        require_free_group_gate(current)
    release_piece_record=current.get('piece') or {}
    REUSE_COMBINE=release_piece_record.get('kind')=='release'
    if not (GROUP_ORDINARY and REUSE_COMBINE and group_resume_merge):
        assert release_piece_record.get('id')==PIECE, current.get('piece')
    # The combine names the piece's own build topic; a SPEC naming any other topic is refused here, not after the deploy.
    if not GROUP_ORDINARY:
        assert ((current.get('piece') or {}).get('topic') or {}).get('id')==TOPIC, ('SPEC topic is not the piece\'s build topic', TOPIC, ((current.get('piece') or {}).get('topic') or {}).get('id'))
    # A release piece fable has already combined is reused as it stands: its number, members, source commit and stage are
    # checked here, before any effect, and no ENTER-WAIT or second combine is attempted on it.
    if PAIRED_ORDINARY and REUSE_COMBINE:
        raise RuntimeError('The ordinary pair must transfer its offer when it combines the verified GitHub merge')
    if REUSE_COMBINE:
        assert str(release_piece_record.get('release_number'))==str(RELEASE), ('release piece number', release_piece_record.get('release_number'), RELEASE)
        expected_release_commits = (group_resume_merge,) if GROUP_ORDINARY else (None, SOURCE)
        assert release_piece_record.get('commit') in expected_release_commits, ('release piece commit', release_piece_record.get('commit'), expected_release_commits)
        assert sorted(int(i) for i in (release_piece_record.get('items') or []))==sorted(ITEMS), ('release piece items', release_piece_record.get('items'), ITEMS)
        # A release piece already moved to Checks by a deploy that did not land is reused there, not entered again.
        assert current['stage']['stage_id'] in ('combine','checks'), ('release piece stage', current['stage']['stage_id'])
    if not GROUP_ORDINARY and ('--require-offer' in sys.argv or KIND == 'ordinary' and REUSE_COMBINE):
        require_offer(current)
    # Even a keep preflight can lead to a runner stop. Visibility may normalize a resumed
    # supervisor, and the installed deploy tool can choose restart on a fresh policy read.
    if not PREFLIGHT or '--check-detachment' in sys.argv:
        land_detached.require_detached(OUT)
    # Export and verify source before the outer wait; legacy/runtime/schema changes still wait.
    deploy_config=deployment.load_config(str(CO/'deploy-trains.json'))
    backup_root = config.backup_setting(SETTINGS)
    run(['git','-C',str(LIVE),'-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false',
         'fetch','--no-tags',str(WT),SOURCE])
    host_policy=deployment.runner_policy(deploy_config,SOURCE)
    # 987: the admission read before any boundary, merge or allocation; refuses a judged candidate while an ordinary approved head is unshipped.
    # The pre-merge admission reads the candidate's own commits for their Pipeline trailers; the carry's commits carry
    # none and the merge commit carries them, so the candidate admitted here is the exact merge this landing makes:
    # the carry's tree on live and the carry, with the merge subject and body, built locally and never pushed.
    original_body = (OUT/'MERGE-BODY.txt').read_text()
    (OUT/'PRE-MERGE-MESSAGE.txt').write_text(TITLE+'\n\n'+original_body)
    pre=group_resume_merge or git('commit-tree',TREE,'-p',BASE,'-p',SOURCE,'-F',str(OUT/'PRE-MERGE-MESSAGE.txt')).strip()
    save('PRE-MERGE.json',{'candidate':pre,'tree':TREE,'parents':[BASE,SOURCE],'message':str(OUT/'PRE-MERGE-MESSAGE.txt')})
    run(['git','-C',str(LIVE),'-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false','fetch','--no-tags',str(WT),pre])
    group = None
    if GROUP_ORDINARY:
        group_carries = git('show', '-s', '--format=%P', SOURCE).split()
        group = (SOURCE, group_carries, ITEMS)
    items, _ = deployment.shipped_between(deploy_config, BASE, pre, group=group)
    if items != ITEMS:
        raise RuntimeError(f'Prospective merge ships Pipeline items {items}. Landing expects {ITEMS}.')
    if not group_resume_merge:
        require_deploy_resources('DEPLOY-RESOURCES-PREFLIGHT.json')
    if '--record-landing-path' in sys.argv and not REUSE_COMBINE and not GROUP_ORDINARY:
        reading = subprocess.run([sys.executable, '-I', '-B', str(KIT/'landing_path_reading.py'),
                                  'record', PIECE, pre, '--repo', str(WT),
                                  *(arg for number in ITEMS for arg in ('--item', str(number)))],
                                 capture_output=True, text=True)
        save('LANDING-PATH-READING.json', {'candidate':pre,'exit':reading.returncode,
                                           'stdout':reading.stdout,'stderr':reading.stderr})
        if reading.returncode:
            print('LANDING PATH', reading.stderr.strip(), flush=True)
    if KIND == 'judged-first':
        github = github_commands.RetryingClient(train.GhCli(), train.Unreadable)
        judgment = train.on_commit(github, REPO, JUDGMENT, SOURCE, 'the audited pull request head')
        admission_options['github'] = github
    preview = {'capture': {}} if CAPTURE_PREMERGE else {}
    admission = deployment.admit(deploy_config, pre, **admission_options, **preview)
    if CAPTURE_PREMERGE and PREFLIGHT:
        # A standalone preflight also retains its records. Only an actual merge attempt can authorize a digest.
        save_premerge(preview['capture'])
    if KIND == 'judged-first':
        save('JUDGED-PREFLIGHT.json', {'candidate': pre, 'judgment': judgment,
                                      'admission': admission})
    print('PREFLIGHT OK: stage', current['stage'] and current['stage']['stage_id'], 'changed', len(changed), 'guard', guard['head'][:8], flush=True)
    save('RUNNER-POLICY-PREMERGE.json',host_policy)
    print('RUNNER POLICY',host_policy['kind'],host_policy['reason'],flush=True)
    if PREFLIGHT:
        turns,detail=ship.open_turns(); print('open hosted turns now:', turns, detail, flush=True); sys.exit(0)
    # A landing has one boundary wait, spent before the deploy where the runner is stopped; here the open turns are only read.
    if host_policy['kind']=='restart': print('open hosted turns before the backup:', *ship.open_turns(), flush=True)
    if PIECE and not REUSE_COMBINE and not GROUP_ORDINARY and current['stage']['stage_id']=='build':
        assert stage('ENTER-REVIEW.json', ['enter-stage',PIECE,'review','--round','1','--left','passed','--note',REVIEW]), 'enter review refused'
    if PIECE and not REUSE_COMBINE and not GROUP_ORDINARY and item('ITEM-STAGE-CURRENT.json')['stage']['stage_id']!='wait':
        assert stage('ENTER-WAIT.json', ['enter-stage',PIECE,'wait','--left','approved','--note',REVIEW]), 'enter wait refused'
    if PIECE and REUSE_COMBINE:
        assert item('ITEM-STAGE-CURRENT.json')['stage']['stage_id'] in ('combine','checks'), 'the release piece left Combine and Checks'
    if KIND == 'judged-first' and WT == WT.resolve() and Path(SETTINGS['worktrees']).resolve() in WT.parents:
        run([sys.executable, '-I', '-B', str(KIT / 'cleanup_released_work.py'),
             '--record-judged-carry', str(OUT), str(WT)])
    if backup_root is not None:
        config.backup_directory(INSTANCE, backup_root)
    if not (OUT/'BACKUP-VERIFIED.json').exists():
        # The backup copies the live database page by page and gives up when a writer keeps it busy (DATABASE_BUSY,
        # retryable); with six seats writing, three tries a few seconds apart are what a quiet moment costs.
        for attempt_no in range(3):
            try: print(run(['/usr/bin/python3','-I',str(KIT/'backup_live.py'),str(OUT)]),flush=True); break
            except RuntimeError as error:
                if 'DATABASE_BUSY' not in str(error) or attempt_no==2: raise
                print('backup: database busy; trying again', flush=True); time.sleep(5)
    assert json.loads((OUT/'BACKUP-VERIFIED.json').read_text())['verified']
    # The schema step and the new code's first reads, on a disposable copy of the backup just taken, before anything
    # is merged or stopped: a refusal here leaves the service, GitHub and the release record as they were.
    phase='rehearsal'
    rehearsal_root = OUT / 'realdata' / ('rehearse-landing-%d' % int(time.time()))
    round_trip = ['--round-trip', '--base', BASE, '--proposed-merge', pre] if KIND == 'judged-first' else []
    rehearsal=subprocess.run(['/usr/bin/python3','-I',str(KIT/'realdata_proof.py'),
                              json.loads((OUT/'BACKUP-VERIFIED.json').read_text())['bundle_path'],str(rehearsal_root),
                              '--rehearse',str(WT), *round_trip],capture_output=True,text=True)
    save('REHEARSAL.json',{'at':now(),'exit':rehearsal.returncode,'stdout':rehearsal.stdout[-2000:],'stderr':rehearsal.stderr[-2000:]})
    print('REHEARSAL exit',rehearsal.returncode,rehearsal.stdout.strip()[-300:],flush=True)
    assert rehearsal.returncode==0, 'the upgrade rehearsal on the fresh backup failed; nothing was merged or stopped'
    if KIND == 'judged-first':
        upgrade = json.loads((rehearsal_root/'RESULT.json').read_text())['versions']['rehearse']['up']['answer']['result']
        if upgrade['migrated']:
            phase='scale-rehearsal'
            old, new = upgrade['from_version'], upgrade['schema_version']
            scratch = Path(SETTINGS['scratch'])
            fixture = scratch / ('production-scale-' + old)
            if not fixture.exists():
                fixture = scratch / 'production-scale'
            scale_root = OUT / 'realdata' / ('rehearse-scale-%d' % int(time.time()))
            scale = subprocess.run(['/usr/bin/python3','-I','-B',str(KIT/'scale_rehearsal.py'),str(fixture),str(scale_root),
                                    '--rehearse',str(WT),'--from-version',old,'--to-version',new,'--require-production'],
                                   capture_output=True,text=True)
            save('SCALE-REHEARSAL.json', {'at':now(),'exit':scale.returncode,'result':str(scale_root/'RESULT.json'),
                                         'stdout':scale.stdout[-2000:],'stderr':scale.stderr[-2000:]})
            print('SCALE REHEARSAL exit', scale.returncode, scale.stdout.strip()[-300:], flush=True)
            assert scale.returncode == 0, 'the production-scale schema rehearsal failed; read SCALE-REHEARSAL.json'
    # The runner must be one the deploy can see before anything is merged: a refusal here changes nothing.
    print('RUNNER VISIBLE', runner_visible.ensure(LANDDIR), flush=True)
    if GROUP_ORDINARY:
        group_runner_hold.enter_context(runner_visible.hold(LANDDIR))
        if deployment.runner_policy(deploy_config, pre)['kind'] == 'restart':
            wait_boundary(INSTANCE, SETTINGS['seat'])
            waited_before_merge = True
    phase='merge'
    if group_resume_merge:
        merge = github_commands.verified_merge(read_pr(), number=PR, branch=BRANCH, base=BASE, head=SOURCE,
                                               tree=TREE, read_merge=read_merge)
        assert merge == group_resume_merge, 'GitHub changed the verified merge'
        group_offer, _ = resumed_group(OUT, SPEC, Recorder(SETTINGS), merge)
        print('Reusing verified group merge', merge, flush=True)
    else:
        try:
            pr=github_commands.merge_pull(
                ['gh', 'pr', 'merge', str(PR), '--repo', REPO, '--merge', '--match-head-commit', SOURCE,
                 '--subject', TITLE, '--body-file', str(MERGE_BODY)],
                read_pr, number=PR, branch=BRANCH, base=BASE, head=SOURCE, tree=TREE, read_merge=read_merge,
                before_merge=before_merge, capture=capture_premerge if CAPTURE_PREMERGE else None,
                on_retry_refusal=clear_failed_group_merge if GROUP_ORDINARY else None,
            )
        except github_commands.CommandFailed:
            if GROUP_ORDINARY:
                clear_failed_group_merge()
            raise
        if GROUP_ORDINARY:
            _atomic_write(merge_record, _json_bytes(pr))
        else:
            save('MERGED.json',pr)
        merge=pr['mergeCommit']['oid']
    log = run(releases.log_argv(WT, BASE, merge))
    if GROUP_ORDINARY:
        group_logs = [run(releases.log_argv(WT, BASE, carry, topo_order=True)) for carry in group_carries]
        items, _ = releases.shipped_group(log, merge, SOURCE, ITEMS, group_logs)
    else:
        items, _ = releases.shipped(log)
    assert items == ITEMS, items
    if GROUP_ORDINARY:
        comparison = json.loads((OUT/'GROUP-PREMERGE.json').read_text())['comparison']
        train_items = [{'item': source['number'], 'approved_head': source['frozen_head'],
                        'review': source['audit']['message_id']} for source in comparison['sources']]
    else:
        train_items = [{'item':n,'approved_head':SOURCE,'review':REVIEW} for n in ITEMS]
    train_record = {'pr':PR,'merge_commit':merge,'merged_tree':TREE,'kind':KIND,
                    'items':train_items,'hosted_run':None,'judgment':JUDGMENT}
    if GROUP_ORDINARY:
        train_record['ordinary_group'] = True
    if 'lookahead' in SPEC:
        train_record['lookahead'] = SPEC['lookahead']
    save('TRAIN.json', train_record)
    phase='combine'
    if not (PAIRED_ORDINARY or GROUP_ORDINARY):
        stage('STAGE-NOTE.json', ['stage-note',PIECE,REVIEW]) if PIECE else save('STAGE-NOTE.json',{'skipped':'no piece'})
    if PIECE and REUSE_COMBINE:
        existing_piece = release_piece_record['id']
        combine_receipt = 'COMBINE-RECOVERED.json' if GROUP_ORDINARY else 'COMBINE.json'
        save(combine_receipt,{'reused':existing_piece,'release':RELEASE,'merge':merge})
        current=item('COMBINE-READBACK.json')
        assert current['piece']['id']==existing_piece and current['stage']['stage_id'] in ('combine','checks'), ('release piece changed', current['piece'].get('id'), current['stage'])
        release_piece=existing_piece
    elif PIECE:
        extra = []
        selected_pieces = PIECE
        if PAIRED_ORDINARY:
            # merge_pull already verified both parents and the exact carried tree.
            save('ORDINARY-MERGE.json', {'offer_message_id': pair_offer_message, 'parents': [BASE, SOURCE], 'merge_commit': merge})
            extra = ['--ordinary-merge', str(OUT/'ORDINARY-MERGE.json')]
        if GROUP_ORDINARY:
            _atomic_write(OUT/'ORDINARY-GROUP.json', _json_bytes(
                {'offer_message_id': group_offer['message_id'], 'parents': [BASE, SOURCE],
                 'merge_commit': merge, 'plan_revision': group_offer['plan_revision']}))
            extra = ['--ordinary-group', str(OUT/'ORDINARY-GROUP.json')]
            selected_pieces = ','.join(SPEC['source_piece_ids'])
        assert stage('COMBINE.json', ['combine',WORKSPACE,'--release',str(RELEASE),'--pieces',selected_pieces,
                                     '--topic',TOPIC,'--commit',merge,*extra]), 'combine refused'
        current=item('COMBINE-READBACK.json')
        release_piece=current['piece']['id']
        if PAIRED_ORDINARY or GROUP_ORDINARY:
            refusal = (decisions.ordinary_group_transfer_refusal(current, SPEC, merge, group_offer) if GROUP_ORDINARY
                       else decisions.ordinary_pair_transfer_refusal(current, SPEC, merge, pair_offer_message))
            if refusal:
                raise RuntimeError(refusal)
            # The release owns this progress note. Changing the source here
            # would make its exact offer and comparison stale.
            assert stage('STAGE-NOTE.json', ['stage-note',release_piece,REVIEW]), 'stage note refused'
    else:
        save('COMBINE.json',{'skipped':'no piece'})
    if PIECE and current['stage']['stage_id']!='checks':
        assert stage('CHECKS-STAGE.json', ['enter-stage',release_piece,'checks','--left','approved','--note',REVIEW]), 'enter checks refused'
    # The keepalive is held from this check until the deploy ends, so no runner it resumes can appear in between; a
    # runner the deploy cannot see stops the landing here, with the server still up (377's first deploy).
    with nullcontext() if GROUP_ORDINARY else runner_visible.hold(LANDDIR):
        land_detached.require_detached(OUT)
        print('RUNNER VISIBLE', runner_visible.ensure(LANDDIR), flush=True)
        host_policy=deployment.runner_policy(deploy_config,merge)
        save('RUNNER-POLICY-PREDEPLOY.json',host_policy)
        if host_policy['kind']=='restart' and not waited_before_merge: wait_boundary(INSTANCE, SETTINGS['seat'])
        if PAIRED_ORDINARY or GROUP_ORDINARY:
            current = item('ITEM-STAGE-PREDEPLOY.json')
            refusal = (decisions.ordinary_group_transfer_refusal(current, SPEC, merge, group_offer) if GROUP_ORDINARY
                       else decisions.ordinary_pair_transfer_refusal(current, SPEC, merge, pair_offer_message))
            if refusal or (current.get('stage') or {}).get('stage_id') != 'checks':
                raise RuntimeError(refusal or 'The release left Checks before deploy')
        phase='deploy'
        deploy_start = {'at': now(), 'release': RELEASE, 'merge': merge, 'source': SOURCE, 'base': BASE, 'tree': TREE}
        if GROUP_ORDINARY:
            deploy_start['attempt'] = str(attempt_dir)
        save('DEPLOY-START.json', deploy_start)
        for sig in ship.STOPS: signal.signal(sig,signal.SIG_IGN)
        github = github_commands.RetryingClient(train.GhCli(), train.Unreadable)
        deployment.deploy(deploy_config,merge,OUT/'deploy',None,False,number=RELEASE,train=OUT/'TRAIN.json',github=github)
        save('DEPLOY-END.json',{'at':now(),'exit':0,'release':RELEASE,'merge':merge});print('DEPLOY EXIT0',merge,flush=True)
    group_runner_hold.close()
    try:
        refreshed = subprocess.run([sys.executable, '-I', '-B', str(KIT/'landing_path_reading.py'), 'refresh'],
                                   capture_output=True, text=True, timeout=120)
        refresh = {'exit':refreshed.returncode,'stdout':refreshed.stdout,'stderr':refreshed.stderr}
    except (OSError, subprocess.SubprocessError) as error:
        refresh = {'exit':None,'stderr':str(error)}
    try:
        save('LANDING-PATH-REFRESH.json', dict(refresh, release=RELEASE, merge=merge))
        if refresh['exit'] != 0:
            print('LANDING PATH refresh needs attention in LANDING-PATH-REFRESH.json', flush=True)
    except OSError as error:
        print('LANDING PATH refresh receipt could not be written:', error, flush=True)
except BaseException as error:
    if not ((PREFLIGHT or RECONCILE_GROUP) and isinstance(error, SystemExit) and error.code == 0):
        save('STOP.json',{'at':now(),'phase':phase,'error':str(error)[:4000]});print('STOP',phase,str(error)[:1500],flush=True)
    raise
finally:
    group_runner_hold.close()
