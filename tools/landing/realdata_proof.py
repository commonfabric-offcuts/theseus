#!/usr/bin/python3 -I
"""realdata_proof.py BACKUP_DIR OUT_DIR --rehearse WORKTREE

The landing's rehearsal of its schema step and its new code's first reads, on a disposable copy of the verified
backup just taken, never on the live store: one copy, one upgrade through the public aim_next.migrations.migrate with
WORKTREE's code, then that code's first reads and a server start on the copy. Exit 0 only when it migrated (or found
the copy already at its version), left no broken reference that was not there before, kept every compared row, and
integrity_check reads ok.
With --round-trip, it also checks every original table through the upgrade and rollback
and times a disposable deploy from requesting the server stop through candidate readiness.

A copy is bound to its own scratch authority and its people access is fenced before migration or serving. The fence
reports counts. Read checks report shapes and fingerprints. Every copy and scratch authority is deleted at the end,
and the deletion is read back. The migration runs in its own process with WORKTREE's code on its path."""
from __future__ import annotations

import argparse, fcntl, hashlib, json, os, shutil, subprocess, sys, tempfile, time
from contextlib import contextmanager
from pathlib import Path

KIT_CHECKOUT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(Path(__file__).resolve().parent), str(KIT_CHECKOUT)]
from aim_next.sqlite_runtime import BINARY, DIRECTORY, sqlite3  # noqa: E402
from aim_next import backup_clone, recovery_io  # noqa: E402
import config, rehearsal_checks  # noqa: E402

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('backup', type=Path)
parser.add_argument('out', type=Path)
parser.add_argument('--rehearse', type=Path, required=True)
parser.add_argument('--round-trip', action='store_true')
parser.add_argument('--base')
parser.add_argument('--proposed-merge')
args = parser.parse_args()
if args.round_trip and not (args.base and args.proposed_merge):
    parser.error('--round-trip requires --base and --proposed-merge')
BACKUP, OUT, REHEARSE = args.backup.resolve(), args.out.resolve(), args.rehearse.resolve()
ROUND_TRIP = args.round_trip
# Keep the source present until the rehearsal and any media-copy child are done.
BACKUP_FD = os.open(BACKUP, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
fcntl.flock(BACKUP_FD, fcntl.LOCK_SH | fcntl.LOCK_NB)
# The board's own landing seat reads the rehearsed copy; a board without a 'warp' actor has no binding for it.
ACTOR = config.get('seat') or 'warp'
# Optionally restrict the search for the newest readable root to one topic.
TOPIC = config.get('rehearsal_topic')


def exclusive(path, data, mode=0o600):
    """Creates the file or fails: no attempt's output is ever replaced, by a later attempt or by its own run."""
    fd = os.open(str(path), os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode)
    with os.fdopen(fd, 'wb') as stream:
        stream.write(data)


# Every attempt writes to a directory of its own, made here; one that exists already refuses before anything runs.
try:
    OUT.mkdir(parents=True, exist_ok=False)
except FileExistsError:
    print(json.dumps({'ok': False, 'refused': 'the attempt directory %s exists; each attempt writes to a new one' % OUT}))
    sys.exit(2)
(OUT / 'runs').mkdir()
SELF = Path(__file__).read_bytes()
# Each result keeps the exact helper bytes that produced it, beside it.
exclusive(OUT / 'helper.py', SELF, 0o644)
RESULT = {'started_at_ms': int(time.time() * 1000), 'backup': str(BACKUP),
          'script_sha256': hashlib.sha256(SELF).hexdigest(), 'helper': str(OUT / 'helper.py'), 'versions': {}}
# Each compared table with the order its rows are read in. A step that rebuilds a table (1060's memory_revisions:
# rename, copy every row, drop) may give the rows new rowids, so that table is read in its primary key's order.
TABLES = (('message_acts', 'rowid'), ('refresh_requests', 'rowid'), ('deliveries', 'rowid'),
          ('memory_items', 'rowid'), ('memory_revisions', 'item_id, revision'))


def sha_file(path):
    digest = hashlib.sha256()
    with open(path, 'rb') as stream:
        for block in iter(lambda: stream.read(1 << 20), b''):
            digest.update(block)
    return digest.hexdigest()


def git(wt, *args):
    return subprocess.run(['git', '-C', str(wt), *args], capture_output=True, text=True, check=True).stdout.strip()


def save(final=False):
    """Progress goes to RESULT.progress.json, which only this run writes; RESULT.json is written once, at the end."""
    raw = (json.dumps(RESULT, indent=1, sort_keys=True) + '\n').encode('utf-8')
    if final:
        exclusive(OUT / 'RESULT.json', raw, 0o644)
    else:
        (OUT / 'RESULT.progress.json').write_bytes(raw)


@contextmanager
def database_step(stage, operation):
    # Use Unix milliseconds so the release team can align these steps with residency samples.
    step = {'stage': stage, 'operation': operation, 'started_at_ms': time.time_ns() // 1_000_000}
    RESULT.setdefault('database_io', []).append(step)
    save()
    try:
        yield step
    finally:
        step['ended_at_ms'] = time.time_ns() // 1_000_000
        save()


def database_sha256(stage, path):
    with database_step(stage, 'hash') as step:
        if sys.platform == 'darwin' and hasattr(fcntl, 'F_NOCACHE'):
            step['method'] = 'F_NOCACHE'
            return backup_clone.scan(path)['sha256']
        step['method'] = 'buffered'
        return sha_file(path)


def copy_database(stage, source, dest):
    with database_step(stage, 'copy') as step, recovery_io.opened(source, code='BUNDLE_INVALID') as fd:
        if os.fstat(fd).st_dev == dest.parent.stat().st_dev and recovery_io._clone_file(fd, dest):
            step['method'] = 'clone'
        else:
            # A failed clone must never turn an occupied name into a write target.
            step['method'] = 'copy'
            with os.fdopen(fd, 'rb', closefd=False) as reader, dest.open('xb') as writer:
                os.fchmod(writer.fileno(), 0o600)
                shutil.copyfileobj(reader, writer, 1 << 20)


def pyc_count(root):
    return sum(1 for _ in Path(root).rglob('*.pyc'))


def snapshot(db_path, integrity=False, columns=None):
    """columns, a previous snapshot's 'columns', limits each table's row digest to the columns it had then, so a schema
    step that adds a column compares the rows it found; each added column is reported with its count of non-null
    values, which a step must leave at zero on rows it did not write."""
    db = sqlite3.connect('file:%s?mode=ro' % db_path, uri=True)
    try:
        meta = dict(db.execute("SELECT key,value FROM metadata WHERE key IN ('schema_version','commit_seq')"))
        rows, shape = {}, {}
        for table, order in TABLES:
            names = [r[1] for r in db.execute('PRAGMA table_info("%s")' % table)]
            kept = columns[table]['columns'] if columns else names
            digest, count = hashlib.sha256(), 0
            for row in db.execute('SELECT %s FROM "%s" ORDER BY %s' % (', '.join('"%s"' % c for c in kept), table, order)):
                digest.update(repr(row).encode('utf-8'))
                count += 1
            rows[table] = {'count': count, 'sha256': digest.hexdigest()}
            shape[table] = {'columns': names, 'added': {c: db.execute('SELECT COUNT(*) FROM "%s" WHERE "%s" IS NOT NULL' % (table, c)).fetchone()[0]
                                                        for c in names if c not in kept}}
        broken = db.execute('PRAGMA foreign_key_check').fetchall()
        value = {'schema_version': meta.get('schema_version'), 'commit_seq': meta.get('commit_seq'), 'rows': rows,
                 'acts_sequence': db.execute("SELECT COALESCE((SELECT seq FROM sqlite_sequence WHERE name='message_acts'), 0)").fetchone()[0],
                 'acts_table_sql_sha256': hashlib.sha256(db.execute(
                     "SELECT sql FROM sqlite_master WHERE name='message_acts'").fetchone()[0].encode()).hexdigest(),
                 'broken_references': len(broken), 'columns': shape}
        if integrity:
            value['integrity_check'] = 'ok' if db.execute('PRAGMA integrity_check').fetchone()[0] == 'ok' else 'failed'
        return value
    finally:
        db.close()


# One process per migration, run with the version's own code. Results describe the migration and refusal types.
CHILD = r'''
import json, sys
from aim_next import migrations
db, instance, binding, target, kit, tables = sys.argv[1:]
sys.path.insert(0, kit)
from rehearsal_checks import migrate
try:
    result, written, replaced = migrate(db, instance, json.loads(binding), target or None, json.loads(tables))
    print(json.dumps({'ok': True, 'result': result, 'written_tables': written, 'replaced_tables': replaced}))
except migrations.MigrationError as error:
    chain, cause = [], error.__cause__
    while cause is not None:
        chain.append({'type': type(cause).__module__ + '.' + type(cause).__name__})
        cause = cause.__cause__
    print(json.dumps({'ok': False, 'code': error.code, 'retryable': getattr(error, 'retryable', None), 'cause_chain': chain}))
'''

REBIND = r'''
import json, sys
from aim_next.instance_copy import bind_copied_database
db, instance, anchor = sys.argv[1], sys.argv[2], sys.argv[3]
print(json.dumps(bind_copied_database(db, instance, anchor)))
'''

STAGE_MEDIA = r'''
import json, sys
from contextlib import closing
from pathlib import Path
from aim_next.backup import media_rows
from aim_next.recovery_io import copy_file
import sqlite3

db, bundle = Path(sys.argv[1]), Path(sys.argv[2])
with closing(sqlite3.connect(db.as_uri() + '?mode=ro', uri=True)) as conn:
    media = media_rows(conn)
assert media == json.loads((bundle / 'manifest.json').read_text()).get('media', [])
if media:
    destination = db.with_name(db.name + '.media')
    destination.mkdir(mode=0o700)
    for row in media:
        name = row['name']
        copy_file(bundle / 'media' / name, destination / name,
                  {'size': row['size'], 'sha256': row['sha256']}, clone=True)
print(json.dumps({'files': len(media), 'bytes': sum(row['size'] for row in media)}))
'''

FRESH_BACKUP = r'''
import json, sys
from aim_next import recovery
db, instance, binding, destination = sys.argv[1:]
print(json.dumps(recovery.backup(db, instance, expected_binding=json.loads(binding), bundle_path=destination)))
'''

READ = r'''
import hashlib, json, sys
from aim_next.contract import READABLE
from aim_next.store import Store
from aim_next.whispers import VISIBLE
import sqlite3
db, instance, binding, actor, topic = sys.argv[1], sys.argv[2], json.loads(sys.argv[3]), sys.argv[4], sys.argv[5]
store = Store(db, instance, expected_binding=binding)
deliveries = store.view(actor, 'deliveries', {'limit': 50})
items = deliveries.get('items') or []
report = {'deliveries_ok': 'error' not in deliveries, 'deliveries_read': len(items),
          'request_deliveries_read': sum(1 for item in items if item.get('request')),
          'stack_root_sha256': None, 'stack_error': None, 'stack_ok': False, 'stack_keys': []}
if not report['deliveries_ok']:
    report['deliveries_error'] = deliveries['error']['code']
    print(json.dumps(report))
    sys.exit(0)

# Match the bound stack view's topic and message visibility when choosing a root from the copy.
scope = 'AND m.topic_id=:topic ' if topic else ''
with sqlite3.connect('file:%s?mode=ro' % db, uri=True) as conn:
    row = conn.execute(
        'SELECT m.id, m.topic_id FROM messages m JOIN topics t ON t.id=m.topic_id '
        'JOIN workspaces w ON w.id=t.workspace_id '
        f'WHERE m.reply_to IS NULL AND {READABLE} AND {VISIBLE} {scope}'
        'ORDER BY m.rowid DESC LIMIT 1',
        {'actor': actor, 'topic': topic}).fetchone()
if row is None:
    where = 'the configured rehearsal topic' if topic else 'the backup'
    report.update(stack_error='NO_READABLE_ROOT',
                  stack_note=f'The landing seat has no readable dossier root in {where}.')
else:
    root, root_topic = row
    stack = store.view(actor, 'stack_positions', {'topic_id': root_topic, 'message_ids': [root]})
    position = (stack.get('items') or [{}])[0].get('stack_position') or {}
    report.update(stack_root_sha256=hashlib.sha256(root.encode()).hexdigest(), stack_error=(stack.get('error') or {}).get('code'),
                  stack_ok='error' not in stack and 'level' in position, stack_keys=sorted(position))
print(json.dumps(report))
'''


def child(wt, home, code, argv, tag):
    env = {'PATH': '/usr/bin:/bin:/usr/sbin:/sbin', 'HOME': str(home / 'home'), 'TMPDIR': str(home / 'tmp'),
           'PYTHONPATH': str(wt)}
    started = int(time.time() * 1000)
    # The cache location is named on the command line: -I would ignore PYTHONPYCACHEPREFIX, and -B only stops writes.
    head = ['/usr/bin/python3', '-B', '-X', 'pycache_prefix=' + str(home / 'pyc'), '-c']
    r = subprocess.run([*head, code, *argv], capture_output=True, text=True, env=env, cwd=str(home),
                       pass_fds=(BACKUP_FD,))
    lines = [line for line in r.stdout.splitlines() if line.startswith('{')]
    answer = json.loads(lines[-1]) if r.returncode == 0 and lines else None
    stdout, stderr = OUT / 'runs' / (tag + '.stdout'), OUT / 'runs' / (tag + '.stderr')
    exclusive(stdout, (json.dumps(answer) + '\n').encode())
    exclusive(stderr, json.dumps({'bytes': len(r.stderr.encode()), 'sha256': hashlib.sha256(r.stderr.encode()).hexdigest()}).encode())
    record = {'tag': tag, 'worktree': str(wt), 'argv_head': head, 'code_sha256': hashlib.sha256(code.encode()).hexdigest(),
              'argv_sha256': hashlib.sha256(json.dumps(argv).encode()).hexdigest(),
              'exit': r.returncode, 'started_at_ms': started,
              'ended_at_ms': int(time.time() * 1000),
              'stdout': {'path': str(stdout), 'sha256': sha_file(stdout)},
              'stderr': {'path': str(stderr), 'sha256': sha_file(stderr)}, 'answer': answer}
    return record


def serve(wt, home, copy, instance, binding, *, stop_only=False, stop_requested_at=None):
    """The candidate's own server process on the upgraded copy, as 07-server and 10-verify meet it: started on a
    loopback port the OS picks, its ready line awaited, / and /api/bootstrap read, then stopped with SIGTERM. The
    server makes no outbound call. It runs as the configured seat through a profile bound to the copy's scratch authority."""
    import select, signal, urllib.error, urllib.request
    tag = 'predecessor' if stop_only else 'rehearse'
    profile = home / (tag + '-serve-profile.json')
    fd = os.open(str(profile), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w') as stream:
        json.dump({'v': 2, 'instance_id': instance, 'actor_id': ACTOR, 'db_path': str(copy),
                   'authority_path': binding['authority_path'], 'authority_id': binding['authority_id'],
                   'authority_epoch': binding['authority_epoch']}, stream)
    env = {'PATH': '/usr/bin:/bin:/usr/sbin:/sbin', 'HOME': str(home / 'home'), 'TMPDIR': str(home / 'tmp')}
    python = ['/usr/bin/python3', '-I', '-B', '-X', 'pycache_prefix=' + str(home / 'pyc')]
    server_argv = [*python, str(wt / 'bin' / 'aim-next-server'), '--profile', str(profile), '--port', '0']
    cli_argv = [*python, str(wt / 'bin' / 'aim-next'), '--profile', str(profile), 'binding']
    result = {'server_argv': server_argv, 'cli_argv': cli_argv, 'worktree_pyc_before': pyc_count(wt), 'ready': False}
    started = time.monotonic()
    proc = subprocess.Popen(server_argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, cwd=str(home))
    result['pid'] = proc.pid
    try:
        ready, _, _ = select.select([proc.stdout], [], [], 120)
        raw_line = proc.stdout.readline() if ready else b''
        ready_at = time.monotonic()
        evidence = OUT / 'runs' / (tag + '-serve-ready.txt')
        line = raw_line.decode('utf-8', 'replace').strip()
        try:
            parsed = json.loads(line)
        except ValueError:
            parsed = None
        result['ready'] = isinstance(parsed, dict) and parsed.get('status') == 'ready'
        result['ready_line_keys'] = sorted(parsed) if result['ready'] else None
        exclusive(evidence, json.dumps({'ready': result['ready'], 'bytes': len(raw_line),
                                        'sha256': hashlib.sha256(raw_line).hexdigest()}).encode())
        result['ready_line'] = {'path': str(evidence), 'sha256': sha_file(evidence)}
        result['ready_after_s'] = ready_at - started
        if result['ready'] and not stop_only:
            if stop_requested_at is not None:
                result['stop_to_ready_seconds'] = ready_at - stop_requested_at
            origin = parsed['url']
            result['root_status'] = urllib.request.urlopen(origin + '/', timeout=60).status
            # 10-verify reads /api/bootstrap without a session and keeps whatever status it answers.
            try:
                result['bootstrap_status'] = urllib.request.urlopen(origin + '/api/bootstrap', timeout=60).status
            except urllib.error.HTTPError as error:
                result['bootstrap_status'] = error.code
            # 10-verify's CLI read, through the scratch profile.
            cli = subprocess.run(cli_argv, capture_output=True, env=env, cwd=str(home))
            for stream, data in (('stdout', cli.stdout), ('stderr', cli.stderr)):
                result['cli_' + stream] = {'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}
            result['cli_exit'] = cli.returncode
    except Exception as error:
        result['error'] = type(error).__name__
    finally:
        if stop_only:
            result['stop_requested_at'] = time.monotonic()
        proc.send_signal(signal.SIGTERM)
        try:
            proc.wait(timeout=30)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
        result['exit'] = proc.returncode
        if stop_only:
            result['stop_seconds'] = time.monotonic() - result['stop_requested_at']
        err = proc.stderr.read()
        evidence = OUT / 'runs' / (tag + '-serve.stderr')
        exclusive(evidence, json.dumps({'bytes': len(err), 'sha256': hashlib.sha256(err).hexdigest()}).encode())
        result['stderr'] = {'path': str(evidence), 'sha256': sha_file(evidence)}
        result['stopped'] = proc.poll() is not None
        result['worktree_pyc_after'] = pyc_count(wt)
        result['pycache_prefix_files_after'] = sum(1 for p in (home / 'pyc').rglob('*') if p.is_file())
    return result


def prepare(name, wt):
    home = SCRATCH / name
    # The disposable backup requires its destination's parent to be private.
    home.mkdir(mode=0o700)
    for sub in ('home', 'tmp', 'pyc', 'authority'):
        (home / sub).mkdir(mode=0o700)
    copy = home / 'copy.sqlite3'
    copy_database(name, BACKUP / 'data.sqlite3', copy)
    # Verify the independent destination even if the filesystem cloned it.
    entry = {'worktree': str(wt), 'head': git(wt, 'rev-parse', 'HEAD'), 'tree': git(wt, 'rev-parse', 'HEAD^{tree}'),
             'clean': git(wt, 'status', '--porcelain') == '', 'copy': str(copy),
             'copy_sha256_before_rebind': database_sha256(name, copy)}
    assert entry['clean'], 'worktree is not clean: %s' % wt
    assert entry['copy_sha256_before_rebind'] == manifest['database']['sha256'], 'the copied database does not match the backup'
    instance = dict(sqlite3.connect('file:%s?mode=ro' % copy, uri=True).execute(
        "SELECT key,value FROM metadata WHERE key='instance_id'"))['instance_id']
    # For a rehearsal of an older server use the copy fence from the kit or the reviewed candidate.
    fence_checkout = KIT_CHECKOUT if (KIT_CHECKOUT / 'aim_next/instance_copy.py').is_file() else REHEARSE
    rebind = child(fence_checkout, home, REBIND, [str(copy), instance, str(home / 'authority' / 'authority.json')], name + '-rebind')
    assert rebind['exit'] == 0 and rebind['answer'], ('rebind failed', rebind)
    entry['rebind'] = rebind
    return home, copy, instance, rebind['answer']['binding'], entry


def migrate(name, wt, home, copy, instance, binding, target, step, original_tables=None):
    started = time.monotonic()
    argv = [str(copy), instance, json.dumps(binding), target or '', str(Path(__file__).resolve().parent),
            json.dumps(original_tables)]
    run = child(wt, home, CHILD, argv, '%s-%s' % (name, step))
    run['elapsed_seconds'] = time.monotonic() - started
    return run


def rehearse_readiness(entry):
    # Prepare a disposable predecessor checkout and store before starting the clock.
    checkout = SCRATCH / 'deploy-checkout'
    if BINARY is not None:
        from tools.sqlite_build import publish
        publish(SCRATCH, DIRECTORY, output=BINARY.parent)
    assert git(REHEARSE, 'rev-parse', args.proposed_merge + '^{tree}') == entry['tree']
    subprocess.run(['git', '-c', 'core.hooksPath=/dev/null', 'clone', '-q', '--shared', '--no-checkout',
                    '--', str(REHEARSE), str(checkout)], check=True)
    git(checkout, '-c', 'core.hooksPath=/dev/null', 'checkout', '-q', '--detach', args.base)
    home, copy, instance, binding, readiness = prepare('readiness', checkout)
    entry['readiness_copy'] = readiness
    media = child(checkout, home, STAGE_MEDIA, [str(copy), str(BACKUP)], 'readiness-media')
    entry['readiness_media'] = media
    assert media['answer'] is not None, 'could not stage the verified media for the disposable backup'

    stopped = serve(checkout, home, copy, instance, binding, stop_only=True)
    entry['readiness_stop'] = stopped
    assert stopped['ready'] and stopped['stopped'] and stopped['exit'] == 0 and not stopped.get('error'), (
        'the disposable predecessor server did not start and stop cleanly; read readiness_stop'
    )
    started = time.monotonic()
    backup = child(checkout, home, FRESH_BACKUP,
                   [str(copy), instance, json.dumps(binding), str(home / 'post-stop-backup')], 'readiness-backup')
    backup['elapsed_seconds'] = time.monotonic() - started
    entry['readiness_backup'] = backup
    assert backup['answer'] is not None, 'the disposable post-stop backup failed'

    started = time.monotonic()
    git(checkout, '-c', 'core.hooksPath=/dev/null', 'merge', '--ff-only', args.proposed_merge)
    entry['readiness_fast_forward'] = {'seconds': time.monotonic() - started, 'head': git(checkout, 'rev-parse', 'HEAD')}
    assert entry['readiness_fast_forward']['head'] == args.proposed_merge
    entry['readiness_up'] = migrate('readiness', checkout, home, copy, instance, binding, None, 'up')
    entry['serve'] = serve(checkout, home, copy, instance, binding, stop_requested_at=stopped['stop_requested_at'])
    if entry['serve'].get('ready'):
        entry['rehearsed_stop_to_ready_seconds'] = entry['serve']['stop_to_ready_seconds']
    return home, copy, instance, binding


scratch_parent = Path(config.get('scratch'))
free_before = shutil.disk_usage(scratch_parent).free
manifest = json.loads((BACKUP / 'manifest.json').read_text())
RESULT['backup_identity'] = {'manifest_sha256': sha_file(BACKUP / 'manifest.json'),
                             'manifest_database': manifest['database'],
                             'database_sha256': database_sha256('backup', BACKUP / 'data.sqlite3')}
assert RESULT['backup_identity']['database_sha256'] == manifest['database']['sha256'], 'backup database differs from its manifest'
SCRATCH = Path(tempfile.mkdtemp(prefix='realdata-', dir=scratch_parent))
RESULT['scratch'] = str(SCRATCH)
save()
ok = True
summary = {'result': str(OUT / 'RESULT.json')}
try:
    RESULT['managed_runtime'] = rehearsal_checks.check_runtime(REHEARSE)
    home, copy, instance, binding, entry = prepare('rehearse', REHEARSE)
    RESULT['versions']['rehearse'] = entry
    entry['before'] = snapshot(copy)
    original_tables = None
    if ROUND_TRIP:
        entry['before_all_tables'] = rehearsal_checks.snapshot(copy)
        original_tables = sorted(entry['before_all_tables']['tables'])
    entry['up'] = migrate('rehearse', REHEARSE, home, copy, instance, binding, None, 'up', original_tables)
    answer = entry['up']['answer'] or {}
    result = answer.get('result') or {}
    changed_schema = result.get('migrated') is True
    entry['after'] = snapshot(copy, integrity=True, columns=entry['before']['columns'])
    if ROUND_TRIP and changed_schema:
        before = entry['before_all_tables']
        entry['after_all_tables'] = rehearsal_checks.snapshot(copy, before)
        entry['rollback'] = migrate('rehearse', REHEARSE, home, copy, instance, binding, result['from_version'], 'down',
                                    original_tables)
        entry['rollback_all_tables'] = rehearsal_checks.snapshot(copy, before)
        rollback_answer = entry['rollback']['answer'] or {}
        entry['changed_on_upgrade'] = rehearsal_checks.changed_tables(
            before, entry['after_all_tables'], written=answer['written_tables'], replaced=answer['replaced_tables'])
        entry['changed_after_rollback'] = rehearsal_checks.changed_tables(
            before, entry['rollback_all_tables'], written=rollback_answer.get('written_tables', []),
            replaced=rollback_answer.get('replaced_tables', []), restored=True)
        # Startup and authenticated reads can record first exposures. Give
        # them their own copy and rehearse the deploy without snapshots in the interval.
        home, copy, instance, binding = rehearse_readiness(entry)
    # The new code opens the upgraded store as the server will and reads what 858 changed: request deliveries
    # (refresh_requests under message_acts) and a dossier's stack position (the level). Only counts and keys are
    # printed, never message words.
    entry['read'] = child(REHEARSE, home, READ, [str(copy), instance, json.dumps(binding), ACTOR, TOPIC or ''], 'rehearse-read')
    read = entry['read']['answer'] or {}
    if read.get('stack_note'):
        summary['reason'] = read['stack_note']
    if not (ROUND_TRIP and changed_schema):
        entry['serve'] = serve(REHEARSE, home, copy, instance, binding)
    # A landing with no schema step finds the copy already at its version: nothing migrates, and that is a pass
    # only when the version it reports is the one it found and the one the copy holds after.
    settled = result.get('migrated') is True or (result.get('migrated') is False and result.get('from_version') is not None
                                                and result.get('from_version') == result.get('schema_version'))
    ok = (answer.get('ok') is True and settled and str(result.get('schema_version')) == str(entry['after'].get('schema_version'))
          and read.get('deliveries_ok') is True and read.get('stack_ok') is True
          and entry['serve'].get('ready') is True and entry['serve'].get('root_status') == 200
          and entry['serve'].get('cli_exit') == 0 and entry['serve'].get('bootstrap_status') in (200, 401)
          and entry['serve'].get('error') is None
          and entry['after']['broken_references'] <= entry['before']['broken_references']
          and entry['after']['rows'] == entry['before']['rows']
          and ((ROUND_TRIP and changed_schema)
               or all(n == 0 for t in entry['after']['columns'].values() for n in t['added'].values()))
          and entry['after']['acts_sequence'] == entry['before']['acts_sequence']
          and entry['after']['integrity_check'] == 'ok')
    if ROUND_TRIP and changed_schema:
        before = entry['before_all_tables']
        rollback = (entry['rollback']['answer'] or {}).get('result') or {}
        ok = (ok and entry.get('rehearsed_stop_to_ready_seconds', float('inf')) < 60
              and (entry['readiness_up']['answer'] or {}).get('result') == result
              and rollback.get('migrated') is True and rollback.get('schema_version') == result['from_version']
              and not entry['changed_on_upgrade'] and not entry['changed_after_rollback']
              and before['integrity'] == entry['after_all_tables']['integrity'] == entry['rollback_all_tables']['integrity'] == ['ok']
              and entry['rollback_all_tables']['broken_references'] == before['broken_references']
              and not set(entry['after_all_tables']['broken_references']) - set(before['broken_references']))
    entry['passed'] = ok
except Exception as error:
    RESULT['error'] = type(error).__name__
    ok = False
finally:
    if SCRATCH.exists():
        shutil.rmtree(SCRATCH)
    RESULT['cleanup'] = {'scratch_exists_after': SCRATCH.exists(), 'disk_free_before': free_before,
                         'disk_free_after': shutil.disk_usage(str(SCRATCH.parent)).free}
    RESULT['ended_at_ms'] = int(time.time() * 1000)
    save(final=True)
print(json.dumps({'ok': ok, **summary}))
sys.exit(0 if ok and 'error' not in RESULT else 1)
