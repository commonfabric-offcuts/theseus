from __future__ import annotations

"""Real scratch Git, HTTP, Core and hosted stdio across deploy.

The app-server is the existing scripted subprocess fixture, not a model.
Only fault injection replaces a deploy command; successful cutovers use the
actual backup, fast-forward, migration, process signals and verification.
"""

from contextlib import redirect_stdout
import hashlib
import io
import json
import os
from pathlib import Path
import select
import shutil
import signal
import socket
import sqlite3
import subprocess
from tempfile import TemporaryDirectory
import time
import unittest
from unittest import mock
import urllib.request

from tools import codex_transition, deploy, release_check, runner_runtime
from test_codex_host import AGENT, HostCase, INSTANCE, ROOT


class Events:
    def __init__(self, case, process, directory):
        self.case, self.process, self.directory = case, process, directory
        self.events = []
        self.reader = (directory / 'stdout.log').open()
        self.watch = select.kqueue()
        self.watch.control([select.kevent(self.reader.fileno(), select.KQ_FILTER_VNODE,
                            select.KQ_EV_ADD | select.KQ_EV_CLEAR, select.KQ_NOTE_WRITE | select.KQ_NOTE_EXTEND)], 0)
        case.addCleanup(self.watch.close)
        case.addCleanup(self.reader.close)

    def event(self, name, **fields):
        deadline = time.monotonic() + 60
        while True:
            line = self.reader.readline()
            if line:
                value = json.loads(line)
                self.events.append(value)
                if value.get('event') == name and all(value.get(k) == v for k, v in fields.items()):
                    return value
            else:
                left = deadline - time.monotonic()
                self.case.assertGreater(left, 0, 'missing %s; events=%r; stderr=%s' %
                                        (name, self.events[-8:], (self.directory / 'stderr.log').read_text()[-2000:]))
                self.case.assertIsNone(self.process.poll(), 'runner ended before %s; events=%r; stderr=%s' %
                                      (name, self.events[-8:], (self.directory / 'stderr.log').read_text()[-2000:]))
                self.watch.control(None, 1, min(left, 5))


class DeployHostFixture(HostCase):
    def setUp(self):
        super().setUp()
        self.repo = self.root / 'checkout'
        self.repo.mkdir()
        # Export this checkout's actual runtime, including the policy under
        # construction, rather than embedding product bodies in the test.
        files = subprocess.check_output(['git', '-C', str(ROOT), 'ls-files', '-z', 'aim_next', 'bin', 'web']).split(b'\0')
        for name in [os.fsdecode(value) for value in files if value] + ['tools/runner_runtime.py', 'tools/steps_for.py']:
            target = self.repo / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(str(ROOT / name), str(target))
        self.git('init', '-q')
        self.git('config', 'user.name', 'Deploy fixture')
        self.git('config', 'user.email', 'deploy@example.invalid')
        self.base = self.commit('scratch runtime')
        self.instance = self.db.parent
        (self.instance / 'backups').mkdir(mode=0o700)
        # The fixture's explicitly bound CLI follows the scratch web checkout.
        self.cli.write_text('#!/usr/bin/python3 -I\nimport os,sys\nos.execv("/usr/bin/python3",'
                            '["/usr/bin/python3","-I",%r]+sys.argv[1:])\n' % str(self.repo / 'bin/aim-next'))
        with socket.socket() as probe:
            probe.bind(('127.0.0.1', 0))
            port = probe.getsockname()[1]
        self.deploy_config = deploy.Config(self.repo, self.instance, '/usr/bin/python3', self.lead_profile,
                                           port, None, self.lead_profile, 'host-fixture', self.map,
                                           None, None, None, None)
        self.started = []
        self.addCleanup(self.cleanup_processes)
        self.server = self.launch(deploy.server_argv(self.deploy_config), 'server', 1)
        ready = deploy.wait_line(self.instance / 'run-server-01/stdout.log', self.server)
        self.assertIsNotNone(ready, (self.instance / 'run-server-01/stderr.log').read_text())
        self.assertEqual(json.loads(ready)['status'], 'ready')
        self.source = runner_runtime.prepare(self.deploy_config, self.base)
        self.host = self.launch(deploy.supervisor_argv(self.deploy_config, self.source), 'runner', 1, self.source)
        self.events = Events(self, self.host, self.instance / 'run-runner-01')
        self.events.event('acquired')

    def git(self, *args):
        done = subprocess.run(['git', '-C', str(self.repo), *args], capture_output=True, text=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        return done.stdout.strip()

    def commit(self, message):
        self.git('add', '.')
        self.git('commit', '-qm', message)
        return self.git('rev-parse', 'HEAD')

    def candidate(self, name='web/index.html', suffix='\n<!-- scratch candidate -->\n'):
        with (self.repo / name).open('a') as handle:
            handle.write(suffix)
        target = self.commit('scratch candidate')
        self.git('reset', '--hard', self.base)
        return target

    def launch(self, argv, kind, number, source=None):
        directory = self.instance / ('run-%s-%02d' % (kind, number))
        process = deploy.start(self.deploy_config, self.base, argv, directory, {}, source=source)
        self.started.append(process)
        return process

    def cleanup_processes(self):
        for process in reversed(self.started):
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=12)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=5)
        # deploy.start creates a session for each captured process. Its direct
        # exit can precede an in-flight Git child; wait for those owned groups
        # before HostCase's earlier TemporaryDirectory cleanup removes .git.
        groups = {process.pid for process in self.started}
        group_keys = {str(group) for group in groups}
        deadline = time.monotonic() + 5
        observations = []
        while True:
            rows = subprocess.check_output(['ps', '-axo', 'pid=,pgid=,command='], text=True).splitlines()
            remaining = [row.strip() for row in rows if len(row.split(None, 2)) >= 2
                         and row.split(None, 2)[1] in group_keys]
            observations.append({'at': time.monotonic(), 'remaining': remaining})
            if not remaining or time.monotonic() >= deadline:
                break
            time.sleep(.05)
        print(json.dumps({'fixture_cleanup': 'deploy938', 'groups': sorted(groups), 'observations': observations}))
        self.assertEqual(remaining, [], 'owned deploy fixture group did not drain before directory cleanup')

    def perform(self, target, hook=None, *, executable_review=None, number=1, evidence_name='deploy-evidence',
                train=None):
        summary = self.root / 'check.json'
        # As in test_tools_deploy, this is an input fixture for the deploy's
        # release-check contract, not a claim that broad suites ran here.
        summary.write_text(json.dumps({'tool': release_check.TOOL, 'commit': target,
            'tree_unchanged': True, 'passed': True, 'required': list(release_check.REQUIRED),
            'steps': [{'name': name, 'exit': 0, 'passed': True} for name in release_check.REQUIRED]}))
        real_start, real_run = deploy.start, deploy.run
        self.evidence = self.root / evidence_name

        def start(*args, **kwargs):
            process = real_start(*args, **kwargs)
            self.started.append(process)
            return process

        def run(argv, **kwargs):
            return hook(real_run, argv, kwargs) if hook else real_run(argv, **kwargs)

        with mock.patch.object(deploy, 'start', start), mock.patch.object(deploy, 'run', run), \
                redirect_stdout(io.StringIO()):
            try:
                deploy.deploy(self.deploy_config, target, self.evidence, summary if train is None else None,
                              False, number=number, no_items=True, executable_review=executable_review, train=train)
            except deploy.Refused:
                for stage in ('04-backup', '06-migrate', '07-server', '09-runner'):
                    path = self.evidence / (stage + '.json')
                    if path.exists():
                        print(path.read_text(), file=__import__('sys').stderr)
                raise

    def read_record(self, name):
        return json.loads((self.evidence / (name + '.json')).read_text())


class DeployHost938Case(DeployHostFixture):
    turns = [{'hold': 'steer', 'reply': 'held writing kept', 'reply_to_delivery': True},
             {'hold': 'interrupt'}, {'reply': 'continued', 'reply_to_delivery': True}]

    def test_held_turn_delivery_retry_and_stop_continue_across_real_compatible_cutover(self):
        self.open_topic('Keep this work through the web release')
        first = self.events.event('host_dispatch', outcome='handed', mode='start')
        before = self.turns_rows()[0]
        claim_owner = self.sql('SELECT runner_token,runner_id,guard_generation FROM runner_state')
        child = self.sql('SELECT pid FROM hosted_children WHERE exited_ms IS NULL')[0][0]
        self.act('draft.save', {'source_ref': {'kind': 'topic', 'id': 't1'}, 'topic_id': 't1',
                               'generation': 'writing-generation', 'body': 'literal unsent writing\n  kept',
                               'attachments': [], 'quotes': []}, {'draft_id': 'held-writing'}, {'draft_revision': 0})
        writing = self.sql('SELECT revision,generation,payload FROM drafts WHERE id=?', ('held-writing',))
        policy = deploy.runner_policy(self.deploy_config, self.base)
        owner = deploy.kept_runner(self.deploy_config, policy)
        target = self.candidate()
        self.perform(target)
        self.assertEqual(self.git('rev-parse', 'HEAD'), target)
        self.assertEqual(self.read_record('00-plan')['runner_policy']['kind'], 'keep')
        backup = self.read_record('04-backup')
        self.assertEqual(backup['mode'], 'online')
        self.assertIsNone(backup['fallback_reason'])
        self.assertGreaterEqual(backup['snapshot_to_stop_seconds'], 0.)
        self.assertGreaterEqual(self.read_record('07-server')['unreachable_seconds'], 0.)
        self.assertEqual(set(self.read_record('03-stopped')), {'server', 'runner_final'})
        self.assertTrue(self.read_record('06-migrate')['skipped'])
        self.assertTrue(self.read_record('09-runner')['kept'])
        self.assertEqual(deploy.kept_runner(self.deploy_config, policy), owner)
        self.assertIsNone(self.host.poll())
        self.assertIsNotNone(self.server.poll())
        self.assertEqual(self.sql('SELECT pid FROM hosted_children WHERE exited_ms IS NULL'), [(child,)])
        after = self.turns_rows()[0]
        for key in ('recipient_id', 'thread_id', 'turn_id', 'attempt_id', 'client_id', 'announced_seq', 'final_status'):
            self.assertEqual(after[key], before[key], key)
        self.assertEqual(self.sql('SELECT runner_token,runner_id,guard_generation FROM runner_state'), claim_owner)
        self.assertIsNone(after['final_status'])
        self.assertEqual(self.sql('SELECT revision,generation,payload FROM drafts WHERE id=?', ('held-writing',)), writing)
        self.assertEqual([entry for entry in self.wire() if entry.get('in', {}).get('method') == 'turn/interrupt'], [])
        backups = list((self.instance / 'backups').glob('*/data.sqlite3'))
        self.assertEqual(len(backups), 1)
        with sqlite3.connect(str(backups[0])) as copied:
            self.assertEqual(copied.execute('PRAGMA integrity_check').fetchall(), [('ok',)])
            self.assertEqual(copied.execute('SELECT generation FROM drafts WHERE id="held-writing"').fetchall(), [('writing-generation',)])
        request = {'v': 1, 'instance_id': INSTANCE, 'operation_id': 'cutover-retried-command', 'kind': 'message.post',
                   'target': {'topic_id': 't1'}, 'args': {'body': 'One delivery after cutover'},
                   'expected': {'authority': dict(self.pin)}}
        committed = self.store.command('lead', request)
        retried = self.store.command('lead', request)
        self.assertEqual(committed['status'], 'committed')
        self.assertEqual(retried['result'], committed['result'])
        second = self.events.event('host_dispatch', outcome='handed', mode='steer')
        self.events.event('host_turn_end', status='completed')
        self.assertNotEqual(first['attempt'], second['attempt'])
        self.assertEqual([body.split('\n\n')[-1] for body in self.replies()], ['held writing kept'])
        self.assertEqual(self.pending(), [])
        self.assertEqual(len(self.turn_rpcs()), 2)
        self.assertEqual(self.sql('SELECT count(*) FROM messages WHERE body=?', ('One delivery after cutover',)), [(1,)])
        self.assertEqual(self.sql('SELECT count(*) FROM operations WHERE id=?', ('cutover-retried-command',)), [(1,)])
        self.assertEqual({row['thread_id'] for row in self.turns_rows()}, {self.thread})
        self.assertEqual({row['turn_id'] for row in self.turns_rows()}, {before['turn_id']})
        # A real operator stop after preservation still interrupts the held
        # next turn and leaves its delivery due for explicit continuation.
        self.post('A genuinely stopped job')
        self.events.event('host_dispatch', outcome='handed', mode='start')
        self.host.terminate()
        self.assertEqual(self.host.wait(timeout=20), 0)
        self.assertEqual(self.turns_rows()[-1]['final_status'], 'interrupted')
        self.assertEqual(len(self.pending()), 1)
        continued = self.launch(deploy.supervisor_argv(self.deploy_config), 'runner', 2, self.source)
        resumed = Events(self, continued, self.instance / 'run-runner-02')
        resumed.event('acquired')
        resumed.event('host_turn_end', status='completed')
        self.assertEqual([body.split('\n\n')[-1] for body in self.replies()], ['held writing kept', 'continued'])
        self.assertEqual(self.pending(), [])
        self.assertEqual([entry for entry in self.wire() if 'cli' in entry and entry['code'] != 0], [])
        continued.terminate()
        self.assertEqual(continued.wait(timeout=20), 0)
        self.assertEqual(self.sql('SELECT cleanup FROM hosted_children WHERE exited_ms IS NULL'), [])
        print(json.dumps({'case': '938 compatible', 'source': target, 'runner': owner, 'child': child,
                          'writing_kept': True, 'once': True, 'stop_continue': True}))

    def test_runtime_change_really_stops_and_restarts_host_and_migrates(self):
        target = self.candidate('aim_next/effects_runner.py', '\n# scratch runtime revision\n')
        server_exits = []

        def observe(real, argv, kwargs):
            if '-c' in argv and 'recovery.backup' in argv[-1]:
                server_exits.append(self.server.poll())
            return real(argv, **kwargs)

        self.perform(target, observe)
        self.assertEqual(server_exits, [None], 'same schema backs up before any stop')
        self.assertEqual(self.read_record('04-backup')['mode'], 'online')
        self.assertEqual(self.read_record('00-plan')['runner_policy']['kind'], 'restart')
        self.assertIn('runner', self.read_record('03-stopped'))
        self.assertEqual(self.read_record('06-migrate')['exit'], 0)
        self.assertIsNotNone(self.host.poll())
        new = self.read_record('09-runner')
        self.assertNotEqual(new['pid'], self.host.pid)
        self.assertEqual(runner_runtime.latest(self.deploy_config)['revision'], target)

    def legacy_host(self):
        self.host.terminate()
        self.assertEqual(self.host.wait(timeout=20), 0)
        self.host = self.launch(deploy.supervisor_argv(self.deploy_config, None), 'runner', 2)
        self.events = Events(self, self.host, self.instance / 'run-runner-02')
        self.events.event('acquired')
        self.assertIsNone(runner_runtime.latest(self.deploy_config))

    def test_legacy_candidate_without_policy_refuses_before_stopping_either_process(self):
        self.legacy_host()
        (self.repo / 'tools/runner_runtime.py').unlink()
        target = self.commit('scratch legacy candidate without policy')
        self.git('reset', '--hard', self.base)
        # The guarded policy deletion needs separate admission. Exercise the
        # runner-source check after that gate has passed.
        with mock.patch.object(deploy, 'admit', return_value={}), \
                self.assertRaisesRegex(deploy.Refused, 'runner source is incomplete'):
            self.perform(target)
        self.assertIsNone(self.server.poll())
        self.assertIsNone(self.host.poll())
        self.assertEqual(self.git('rev-parse', 'HEAD'), self.base)
        self.assertFalse((self.evidence / '03-stopped.json').exists())

    def test_legacy_symlink_instance_refuses_before_stopping_either_process(self):
        self.legacy_host()
        alias = self.root / 'instance-alias'
        alias.symlink_to(self.instance, target_is_directory=True)
        self.deploy_config = self.deploy_config._replace(instance=alias)
        target = self.candidate()
        with self.assertRaises(deploy.Refused):
            self.perform(target)
        self.assertIsNone(self.server.poll())
        self.assertIsNone(self.host.poll())
        self.assertEqual(self.git('rev-parse', 'HEAD'), self.base)
        self.assertFalse((self.evidence / '03-stopped.json').exists())

    def test_web_release_starts_a_new_runner_when_pinned_host_is_gone(self):
        self.host.terminate()
        self.assertEqual(self.host.wait(timeout=20), 0)
        target = self.candidate()
        self.perform(target)
        self.assertEqual(self.read_record('00-plan')['runner_policy']['kind'], 'restart')
        self.assertNotIn('runner', self.read_record('03-stopped'))
        self.assertEqual(self.read_record('06-migrate')['exit'], 0)
        launched = self.read_record('09-runner')
        self.assertNotEqual(launched['pid'], self.host.pid)
        self.assertTrue(self.read_record('10-verify')['runner_alive'])
        self.assertEqual(self.git('rev-parse', 'HEAD'), target)

    def test_failed_backup_keeps_host_alive_and_refuses_before_source_move(self):
        target = self.candidate()
        def failed(real, argv, kwargs):
            if '-c' in argv and 'recovery.backup' in argv[-1]:
                return subprocess.CompletedProcess(argv, 1, '', 'injected backup failure')
            return real(argv, **kwargs)
        with self.assertRaisesRegex(deploy.Refused, 'backup failed'):
            self.perform(target, failed)
        self.assertEqual(self.git('rev-parse', 'HEAD'), self.base)
        self.assertIsNone(self.host.poll())
        self.assertIsNone(self.server.poll())
        self.assertFalse((self.evidence / '05-fast-forward.json').exists())

    def test_moved_checkout_after_online_backup_discards_only_this_deploy_bundle(self):
        target = self.candidate()
        backups = self.instance/'backups'
        earlier = backups/'earlier'
        earlier.mkdir()
        (earlier/'owned-elsewhere').touch()
        completed = []

        def move_checkout(real, argv, kwargs):
            result = real(argv, **kwargs)
            if '-c' in argv and 'recovery.backup' in argv[-1] and result.returncode == 0:
                completed.append(Path(json.loads(result.stdout)['bundle_path']))
                self.assertTrue((completed[-1]/'manifest.json').exists())
                with (self.repo/'web/index.html').open('a') as handle:
                    handle.write('<!-- tracked change after the snapshot -->')
            return result

        with self.assertRaisesRegex(deploy.Refused, 'checkout.*before stop'):
            self.perform(target, move_checkout)
        self.assertIsNone(self.server.poll())
        self.assertIsNone(self.host.poll())
        self.assertEqual(len(completed), 1)
        self.assertEqual(list(backups.iterdir()), [earlier])
        self.assertTrue((earlier/'owned-elsewhere').exists())
        self.assertEqual(self.read_record('04-backup')['discarded'], True)

    def test_busy_online_backup_retries_after_the_server_stops(self):
        target = self.candidate()
        server_exits = []

        def block_copy(real, argv, kwargs):
            if '-c' in argv and 'recovery.backup' in argv[-1]:
                server_exits.append(self.server.poll())
                if server_exits == [None]:
                    writer = sqlite3.connect(str(self.db), isolation_level=None)
                    try:
                        writer.execute('BEGIN EXCLUSIVE')
                        return real(argv, **kwargs)
                    finally:
                        writer.close()
            return real(argv, **kwargs)

        self.perform(target, block_copy)
        self.assertEqual(len(server_exits), 2)
        self.assertIsNone(server_exits[0])
        self.assertIsNotNone(server_exits[1])
        backup = self.read_record('04-backup')
        self.assertEqual((backup['mode'], backup['fallback_reason']), ('stopped', 'DATABASE_BUSY'))
        self.assertEqual(list((self.instance/'backups').iterdir()), [Path(backup['path'])])

    def test_older_backup_source_skips_online_before_loading_newer_tools(self):
        recovery = self.repo/'aim_next/recovery.py'
        recovery.write_text(recovery.read_text().replace('SQLITE_COPY_TIMEOUT_SECONDS, ', ''))
        (self.repo/'tools/runner_runtime.py').unlink()
        target = self.instance/'backups'/'pre-deploy-fixture'
        attempt = deploy.take_backup(self.deploy_config, target, False, candidate=self.base)
        self.assertEqual(attempt.returncode, 0, attempt.stderr)
        self.assertEqual(json.loads(attempt.stdout), {'skip': 'online_backup_unavailable'})
        self.assertFalse(target.exists())
        self.assertIsNone(self.server.poll())

    def test_schema_move_takes_full_stop_and_failed_migration_starts_nothing(self):
        path = self.repo / 'aim_next/store.py'
        old = 'SCHEMA_VERSION = "' + self.source['schema'] + '"'
        words = path.read_text()
        self.assertEqual(words.count(old), 1)
        # A proposed schema with no matching migration is a real invalid
        # candidate. The legacy migration must reject it after the full stop.
        path.write_text(words.replace(old, 'SCHEMA_VERSION = "' + str(int(self.source['schema']) + 1) + '"'))
        target = self.commit('scratch missing migration')
        self.git('reset', '--hard', self.base)
        with self.assertRaisesRegex(deploy.Refused, 'migration failed'):
            self.perform(target)
        self.assertEqual(self.read_record('00-plan')['runner_policy']['kind'], 'restart')
        self.assertEqual(self.read_record('04-backup')['mode'], 'stopped')
        self.assertIsNone(self.read_record('04-backup')['fallback_reason'])
        self.assertIn('runner', self.read_record('03-stopped'))
        self.assertIsNotNone(self.host.poll())
        self.assertIsNotNone(self.server.poll())
        self.assertNotEqual(self.read_record('06-migrate')['exit'], 0)
        self.assertFalse((self.evidence / '07-server.json').exists())
        self.assertFalse((self.instance / 'run-runner-02').exists())

    def test_lost_lease_refuses_before_any_stop(self):
        target = self.candidate()
        pid = self.store.runner_status()['holder']['runner_pid']
        os.kill(pid, signal.SIGSTOP)
        try:
            with sqlite3.connect(str(self.db)) as record:
                record.execute('UPDATE runner_state SET lease_until_ms=0 WHERE id=1')
            self.assertTrue(self.store.runner_status()['lease_expired'])
            with self.assertRaisesRegex(deploy.Refused, 'owner cannot be confirmed|lost its lease'):
                self.perform(target)
        finally:
            os.kill(pid, signal.SIGCONT)
        self.assertIsNone(self.server.poll())
        self.assertIsNone(self.host.poll())
        self.assertFalse((self.evidence / '03-stopped.json').exists())


class CodexTransitionFixture(DeployHostFixture):
    def provision(self, config=None, profile=None, *, extra=()):
        source = self.root / 'connector-status.json'
        source.write_text(json.dumps({'fixture_status': {'url': 'https://example.invalid/mcp'}}))
        source.chmod(0o600)
        return super().provision(config, profile, extra=('--permission-mode', 'full',
            '--model', 'gpt-6.1-terra', '--reasoning-effort', 'high', '--mcp-servers', str(source), *extra))

    def review(self, previous, candidate, *, wrapper=None):
        def executable(path):
            return {'path': str(path), 'sha256': hashlib.sha256(path.read_bytes()).hexdigest()}
        path = self.root / ('transition-to-' + candidate.name + '.json')
        record = {'v': 1, 'instance_id': INSTANCE,
                  'previous': executable(previous), 'candidate': executable(candidate),
                  'connectors': {AGENT: {'fixture_status': {'auth_status': 'oAuth', 'required_tools': ['status_probe']}}}}
        if wrapper is not None:
            record.update(v=2, installed_wrapper=executable(wrapper))
        path.write_text(json.dumps(record))
        path.chmod(0o600)
        return {'path': str(path), 'sha256': hashlib.sha256(path.read_bytes()).hexdigest()}

    def read_judged_fixture(self, config, target, evidence, train, known_reds, github):
        # Pin the offline train receipt to the real fixture Git checkout. The
        # GitHub producer and its verdict are exercised in test_tools_train.
        live = self.git('rev-parse', 'HEAD')
        items, _ = deploy.shipped_between(config, live, target)
        return {'file': str(train), 'pr': 12, 'kind': 'judged-first', 'merge_commit': target,
                'merged_tree': self.git('rev-parse', target + '^{tree}'), 'release_branch': 'fixture',
                'live': live, 'items': [{'item': item, 'approved_head': target, 'review': 'fixture'} for item in items],
                'hosted_run': None, 'judgment': 'passed'}

    def staged_binary(self, previous=None):
        candidate = self.root / 'codex-candidate'
        candidate.write_text((previous or self.codex).read_text().replace('0.167.0-alpha.3.2', '0.177.4'))
        candidate.chmod(0o700)
        return candidate

    def attested_signatures(self, *expected):
        run = subprocess.run

        def attest(argv, **options):
            # The fixture executables are Python scripts. The version probes
            # and every other subprocess use the real executable.
            if argv[:3] == ['/usr/bin/codesign', '--verify', '--strict']:
                return subprocess.CompletedProcess(argv, 0 if not expected or Path(argv[3]) in expected else 1)
            return run(argv, **options)

        return mock.patch.object(codex_transition.subprocess, 'run', side_effect=attest)


class DeployCodexTransitionCase(CodexTransitionFixture):
    def test_forward_and_reverse_use_the_same_full_deploy_and_keep_existing_threads(self):
        self.act('workspace.create', {'id': 'w1', 'title': 'Host transition', 'team': [AGENT], 'coordinator': None}, {})
        workspace = self.store.view('lead', 'workspace', {'workspace_id': 'w1'})['workspace']
        added = self.act('workspace.hosted_seat_add', {'name': 'Fixture scribe', 'role': 'Read fixture evidence.',
                         'model': 'gpt-6.1-terra', 'reasoning_effort': 'high'},
                         {'workspace_id': 'w1'}, {'workspace_revision': workspace['version']})
        seat = added['seat_request_id']
        self.events.event('seat_step', seat_id=seat, state='ready')
        before = self.store.hosted_seat_executable_plans(str(self.codex))[0]
        self.events.event('host_resume', thread=before['thread_id'])

        old_version, new_version = '0.167.0-alpha.3.2', '0.177.4'
        candidate_binary = self.staged_binary()
        broker = self.repo / 'aim_next' / 'codex_broker.py'
        old_code = broker.read_text()
        self.assertIn(old_version, old_code)
        broker.write_text(old_code.replace(old_version, new_version))
        forward = self.commit('scratch reviewed version')
        broker.write_text(old_code)
        reverse = self.commit('scratch reviewed reversal')
        self.git('reset', '--hard', self.base)
        forward_review = self.review(self.codex, candidate_binary)
        reverse_review = self.review(candidate_binary, self.codex)

        train = self.root / 'train.json'
        with self.attested_signatures(), \
                mock.patch.object(deploy, 'take_train', side_effect=self.read_judged_fixture), \
                mock.patch.object(deploy, 'admit', return_value={'judged': True}):
            with self.assertRaisesRegex(deploy.Refused, 'without a reviewed executable transition'):
                self.perform(forward, evidence_name='missing-review', train=train)
            with self.assertRaisesRegex(deploy.Refused, 'differs from the reviewed file'):
                self.perform(forward, executable_review=dict(forward_review, sha256='0' * 64),
                             evidence_name='stale-review', train=train)
            with self.assertRaisesRegex(deploy.Refused, 'requires a judged-first train'):
                self.perform(forward, executable_review=forward_review, evidence_name='missing-train')
            self.assertIsNone(self.host.poll())
            self.assertIsNone(self.server.poll())
            self.assertEqual(self.git('rev-parse', 'HEAD'), self.base)
            for number, target, review, expected in [
                    (1, forward, forward_review, candidate_binary), (2, reverse, reverse_review, self.codex)]:
                self.perform(target, executable_review=review, number=number,
                             evidence_name='transition-%s' % number, train=train)
                self.assertEqual(self.read_record('06-codex-transition')['status'], 'changed')
                proof = self.read_record('09-codex-transition-ready')
                self.assertEqual(proof['revision'], target)
                self.assertGreater(proof['seconds_until_ready'], 0)
                self.assertEqual(self.git('rev-parse', 'HEAD'), target)
                self.assertEqual(json.loads(self.config.read_text())['codex_executable'], str(expected))
                managed = self.store.hosted_seat_executable_plans(str(expected))[0]
                self.assertEqual([managed[key] for key in ('id', 'thread_id', 'model', 'reasoning_effort')],
                                 [before[key] for key in ('id', 'thread_id', 'model', 'reasoning_effort')])
                print(json.dumps({'direction': number, 'seconds_until_ready': proof['seconds_until_ready']}))
        reads = [line['in']['params'] for line in self.wire() if line.get('in', {}).get('method') == 'mcpServerStatus/list']
        self.assertGreaterEqual(len(reads), 3)
        self.assertEqual({entry['detail'] for entry in reads}, {'toolsAndAuthOnly'})
        methods = {line['in']['method'] for line in self.wire() if 'in' in line}
        self.assertFalse({'tools/call', 'resources/read', 'mcpServer/oauth/login'} & methods)

    def test_interrupted_route_write_resumes_the_admitted_transition_once(self):
        candidate_binary = self.staged_binary()
        broker = self.repo / 'aim_next' / 'codex_broker.py'
        broker.write_text(broker.read_text().replace('0.167.0-alpha.3.2', '0.177.4'))
        target = self.commit('scratch transition that loses its deploy process')
        self.git('reset', '--hard', self.base)
        review = self.review(self.codex, candidate_binary)
        train = self.root / 'train.json'
        replace, start = codex_transition._replace, deploy.start

        def interrupted(*args):
            replace(*args)
            raise InterruptedError('deploy interrupted after replacing a route')

        def capture_start(*args, **kwargs):
            process = start(*args, **kwargs)
            self.started.append(process)
            return process

        with self.attested_signatures(), \
                mock.patch.object(deploy, 'take_train', side_effect=self.read_judged_fixture), \
                mock.patch.object(deploy, 'admit', return_value={'judged': True}), redirect_stdout(io.StringIO()):
            with mock.patch.object(codex_transition, '_replace', side_effect=interrupted):
                with self.assertRaisesRegex(deploy.Refused, 'deploy interrupted after replacing a route'):
                    self.perform(target, executable_review=review, train=train)
            self.assertEqual(self.git('rev-parse', 'HEAD'), target)
            self.assertIsNotNone(self.host.poll())
            self.assertIsNotNone(self.server.poll())
            self.assertEqual(json.loads(self.config.read_text())['codex_executable'], str(candidate_binary))
            self.assertIsNotNone(codex_transition.load_pending(self.deploy_config))
            self.assertFalse((self.evidence / '11-release.json').exists())
            with self.assertRaisesRegex(deploy.Refused, 'resume the pending'):
                self.perform(target, executable_review=review, train=train, evidence_name='different-try')
            self.evidence = self.root / 'deploy-evidence'
            with mock.patch.object(deploy, 'start', side_effect=capture_start):
                with mock.patch.object(deploy, 'publish_deployment', side_effect=InterruptedError('before release write')):
                    with self.assertRaisesRegex(InterruptedError, 'before release write'):
                        deploy.resume_codex_transition(self.deploy_config, self.evidence)
                self.assertIsNotNone(codex_transition.load_pending(self.deploy_config))
                self.assertFalse((self.evidence / '11-release.json').exists())
                deploy.resume_codex_transition(self.deploy_config, self.evidence)
            with self.assertRaisesRegex(deploy.Refused, 'give the evidence directory'):
                deploy.resume_codex_transition(self.deploy_config, self.evidence)
        self.assertEqual(len(self.started), 4, 'only one replacement server and supervisor were launched')
        self.assertIsNone(codex_transition.load_pending(self.deploy_config))
        self.assertEqual(self.read_record('09-codex-transition-ready')['revision'], target)
        self.assertEqual(self.read_record('11-release')['records'][-1]['commit'], target)

    def test_interruption_between_the_captured_stop_signals_keeps_a_resumable_journal(self):
        binary = self.staged_binary()
        broker = self.repo / 'aim_next' / 'codex_broker.py'
        broker.write_text(broker.read_text().replace('0.167.0-alpha.3.2', '0.177.4'))
        target = self.commit('scratch transition interrupted during stop')
        self.git('reset', '--hard', self.base)
        review = self.review(self.codex, binary)
        train = self.root / 'train.json'
        wait_exit, start = deploy.wait_exit, deploy.start

        def lose_deploy(pid):
            wait_exit(pid)
            raise InterruptedError('after first stop')

        def capture_start(*args, **kwargs):
            process = start(*args, **kwargs)
            self.started.append(process)
            return process

        with self.attested_signatures(), mock.patch.object(deploy, 'take_train', side_effect=self.read_judged_fixture), \
                mock.patch.object(deploy, 'admit', return_value={'judged': True}), redirect_stdout(io.StringIO()):
            with mock.patch.object(deploy, 'wait_exit', side_effect=lose_deploy):
                with self.assertRaisesRegex(InterruptedError, 'after first stop'):
                    self.perform(target, executable_review=review, train=train)
            self.assertIsNotNone(self.host.poll())
            self.assertIsNone(self.server.poll())
            self.assertEqual(self.git('rev-parse', 'HEAD'), self.base)
            self.assertIsNotNone(codex_transition.load_pending(self.deploy_config))
            with mock.patch.object(deploy, 'start', side_effect=capture_start):
                deploy.resume_codex_transition(self.deploy_config, self.evidence)
        self.assertIsNotNone(self.server.poll())
        self.assertEqual(len(self.started), 4)
        self.assertEqual(self.read_record('11-release')['records'][-1]['commit'], target)
        self.assertIsNone(codex_transition.load_pending(self.deploy_config))

    def test_recovers_the_server_after_activation_without_replacing_the_runner(self):
        binary = self.staged_binary()
        broker = self.repo / 'aim_next' / 'codex_broker.py'
        broker.write_text(broker.read_text().replace('0.167.0-alpha.3.2', '0.177.4'))
        target = self.commit('scratch transition with interrupted release publication')
        self.git('reset', '--hard', self.base)
        review = self.review(self.codex, binary)
        train = self.root / 'train.json'
        start = deploy.start

        def capture_start(*args, **kwargs):
            process = start(*args, **kwargs)
            self.started.append(process)
            return process

        with self.attested_signatures(), mock.patch.object(deploy, 'take_train', side_effect=self.read_judged_fixture), \
                mock.patch.object(deploy, 'admit', return_value={'judged': True}), redirect_stdout(io.StringIO()):
            with mock.patch.object(deploy, 'publish_deployment', side_effect=InterruptedError('before release write')):
                with self.assertRaisesRegex(InterruptedError, 'before release write'):
                    self.perform(target, executable_review=review, train=train)
            stopped_server, supervisor = self.started[-2:]
            request = self.read_record('09-codex-transition-ready')['request_sha256']
            owner = self.store.hosted_executable_activation(request)
            self.assertIsNotNone(owner)
            verified_at = self.read_record('10-verify')['deployed_at']
            stopped_server.terminate()
            stopped_server.wait(timeout=10)
            self.assertIsNone(supervisor.poll())
            self.assertFalse((self.evidence / '11-release.json').exists())
            with mock.patch.object(deploy, 'start', side_effect=capture_start):
                # The first observation finds no server. Simulate a foreign
                # listener at the final process read after the healthy probes.
                with mock.patch.object(deploy, 'running_servers', side_effect=[[], [1]]):
                    with self.assertRaisesRegex(deploy.Refused, 'did not pass verification again'):
                        deploy.resume_codex_transition(self.deploy_config, self.evidence)
                self.assertFalse((self.evidence / '11-release.json').exists())
                deploy.resume_codex_transition(self.deploy_config, self.evidence)
        self.assertEqual(len(self.started), 5, 'the recovery launches only one replacement server')
        self.assertEqual(self.read_record('07-server-recovery')['pid'], self.started[-1].pid)
        self.assertIsNone(supervisor.poll())
        self.assertEqual(self.store.hosted_executable_activation(request), owner)
        self.assertEqual(self.read_record('11-release')['records'][-1]['deployed_at'], verified_at)
        self.assertIsNone(codex_transition.load_pending(self.deploy_config))

    def test_failed_readiness_can_land_a_reviewed_reversal_without_recording_the_failed_commit(self):
        candidate_binary = self.staged_binary()
        broker = self.repo / 'aim_next' / 'codex_broker.py'
        original = broker.read_text()
        broker.write_text(original.replace('0.167.0-alpha.3.2', '0.177.4'))
        target = self.commit('scratch transition with failed readiness\n\nPipeline: 1135')
        broker.write_text(original)
        revert = self.commit('scratch reviewed fast-forward reversal\n\nTrain-Item: Revert 1135')
        self.git('reset', '--hard', self.base)
        forward = self.review(self.codex, candidate_binary)
        reverse = self.review(candidate_binary, self.codex)
        train = self.root / 'train.json'
        start = deploy.start
        verify = deploy.verify_executable_transition

        def capture_start(*args, **kwargs):
            process = start(*args, **kwargs)
            self.started.append(process)
            return process

        def refuse_activation(*args):
            verify(*args)
            raise deploy.Refused('unready fixture')

        with self.attested_signatures(), \
                mock.patch.object(deploy, 'take_train', side_effect=self.read_judged_fixture), \
                mock.patch.object(deploy, 'admit', return_value={'judged': True}), redirect_stdout(io.StringIO()):
            with mock.patch.object(deploy, 'verify_executable_transition', side_effect=refuse_activation):
                with self.assertRaisesRegex(deploy.Refused, 'unready fixture'):
                    self.perform(target, executable_review=forward, train=train)
            self.assertFalse((self.evidence / '11-release.json').exists())
            with self.assertRaisesRegex(deploy.Refused, 'unverified Codex transition'):
                deploy.server_starts(self.deploy_config, require_ready_for=target)
            candidate_binary.unlink()
            with mock.patch.object(deploy, 'start', side_effect=capture_start):
                deploy.resume_codex_transition(self.deploy_config, self.evidence, revert=revert, train=train, review=reverse)
        self.evidence /= 'reversal'
        releases_recorded = self.read_record('11-release')['records']
        self.assertEqual([(row['previous'], row['commit']) for row in releases_recorded], [(self.base, revert)])
        self.assertEqual(releases_recorded[0]['items'], [])
        self.assertEqual(json.loads(self.config.read_text())['codex_executable'], str(self.codex))
        self.assertEqual(self.read_record('09-codex-transition-ready')['revision'], revert)
        self.assertIsNone(codex_transition.load_pending(self.deploy_config))



PACKAGED_WRAPPER_FIXTURE = """#!/bin/sh
set -eu
entry="$0"
while [ -L "$entry" ]; do
  parent=$(CDPATH= cd -P -- "$(dirname -- "$entry")" && pwd)
  entry=$(readlink "$entry")
  case "$entry" in /*) ;; *) entry="$parent/$entry" ;; esac
done
bin_dir=$(CDPATH= cd -P -- "$(dirname -- "$entry")" && pwd)
exec "$bin_dir/../CodexCLI.app/Contents/MacOS/codex" "$@"
"""


class DeployWrapperTransitionCase(CodexTransitionFixture):
    def provision(self, config=None, profile=None, *, extra=()):
        if not hasattr(self, 'signed_previous'):
            package = self.root / 'packaged'
            self.signed_previous = package / 'CodexCLI.app' / 'Contents' / 'MacOS' / 'codex'
            self.signed_previous.parent.mkdir(parents=True)
            self.codex.replace(self.signed_previous)
            self.codex = package / 'bin' / 'codex'
            self.codex.parent.mkdir()
            self.codex.write_text(PACKAGED_WRAPPER_FIXTURE)
            self.codex.chmod(0o700)
        return super().provision(config, profile, extra=extra)

    def wrapper_setup(self):
        self.act('workspace.create', {'id': 'w1', 'title': 'Wrapper transition', 'team': [AGENT], 'coordinator': None}, {})
        workspace = self.store.view('lead', 'workspace', {'workspace_id': 'w1'})['workspace']
        added = self.act('workspace.hosted_seat_add', {'name': 'Fixture scribe', 'role': 'Read fixture evidence.',
                         'model': 'gpt-6.1-terra', 'reasoning_effort': 'high'},
                         {'workspace_id': 'w1'}, {'workspace_revision': workspace['version']})
        self.events.event('seat_step', seat_id=added['seat_request_id'], state='ready')
        plans = self.store.hosted_seat_executable_plans(str(self.codex))
        self.assertEqual(len(plans), 1)
        self.events.event('host_resume', thread=plans[0]['thread_id'])
        candidate = self.staged_binary(self.signed_previous)
        broker = self.repo / 'aim_next' / 'codex_broker.py'
        original = broker.read_text()
        broker.write_text(original.replace('0.167.0-alpha.3.2', '0.177.4'))
        target = self.commit('scratch wrapper switch\n\nPipeline: 1135')
        broker.write_text(original)
        revert = self.commit('scratch signed fallback\n\nTrain-Item: Revert 1135')
        self.git('reset', '--hard', self.base)
        return plans, candidate, target, revert

    def check_selection(self, executable, before, *, advances):
        route = json.loads(self.config.read_text())
        self.assertEqual(route['codex_executable'], str(executable))
        self.assertEqual(route['thread_id'], self.thread)
        plans = self.store.hosted_seat_executable_plans(str(executable))
        self.assertEqual(plans, [dict(before[0], version=before[0]['version'] + advances)])
        self.assertEqual(self.store.hosted_seat_executable_plans(str(self.codex)), [])
        self.assertEqual(json.loads(Path(plans[0]['config']).read_text())['codex_executable'], str(executable))

    def test_wrapper_routes_and_managed_plans_switch_to_the_signed_candidate(self):
        plans, candidate, target, _ = self.wrapper_setup()
        raw = self.config.read_bytes()
        with self.attested_signatures(self.signed_previous, candidate):
            signed_only = self.review(self.signed_previous, candidate)
            with self.assertRaisesRegex(codex_transition.Refused, 'does not use the reviewed current executable'):
                codex_transition.prepare(self.deploy_config, self.base, target, signed_only)

            another = self.root / 'another-signed-previous'
            shutil.copy2(str(self.signed_previous), str(another))
            wrong_package = self.review(another, candidate, wrapper=self.codex)
            with self.assertRaisesRegex(codex_transition.Refused, 'does not select the reviewed signed previous'):
                codex_transition.prepare(self.deploy_config, self.base, target, wrong_package)

            self.codex.write_text(PACKAGED_WRAPPER_FIXTURE + '# Different launcher bytes\n')
            changed = self.review(self.signed_previous, candidate, wrapper=self.codex)
            with self.assertRaisesRegex(codex_transition.Refused, 'differs from the reviewed 0.167 package launcher'):
                codex_transition.prepare(self.deploy_config, self.base, target, changed)
            self.codex.write_text(PACKAGED_WRAPPER_FIXTURE)
            forward = self.review(self.signed_previous, candidate, wrapper=self.codex)
            from aim_next.hosted_seats import EXECUTABLE_KEY
            key = EXECUTABLE_KEY + plans[0]['id']
            with sqlite3.connect(str(self.db)) as db:
                db.execute('INSERT INTO metadata(key,value) VALUES (?,?)', (key, str(another)))
            try:
                with self.assertRaisesRegex(codex_transition.Refused, 'managed seat does not use the exact staged'):
                    codex_transition.prepare(self.deploy_config, self.base, target, forward)
            finally:
                with sqlite3.connect(str(self.db)) as db:
                    db.execute('DELETE FROM metadata WHERE key=?', (key,))
            self.assertEqual(self.config.read_bytes(), raw)
            self.assertIsNone(self.host.poll())
            self.assertIsNone(self.server.poll())
            self.assertEqual(self.store.hosted_seat_executable_plans(str(self.codex)), plans)
            with mock.patch.object(deploy, 'take_train', side_effect=self.read_judged_fixture), \
                    mock.patch.object(deploy, 'admit', return_value={'judged': True}):
                self.perform(target, executable_review=forward, train=self.root / 'train.json')
        self.check_selection(candidate, plans, advances=1)
        proof = self.read_record('09-codex-transition-ready')
        self.assertEqual(proof['revision'], target)
        self.assertIsNotNone(self.store.hosted_executable_activation(proof['request_sha256']))
        self.assertIsNone(codex_transition.load_pending(self.deploy_config))

    def test_wrapper_failure_recovers_the_staged_signed_fallback_and_old_threads(self):
        plans, candidate, target, revert = self.wrapper_setup()
        forward = self.review(self.signed_previous, candidate, wrapper=self.codex)
        reverse = self.review(candidate, self.signed_previous)
        train = self.root / 'train.json'
        start = deploy.start
        verify = deploy.verify_executable_transition

        def capture_start(*args, **kwargs):
            process = start(*args, **kwargs)
            self.started.append(process)
            return process

        def refuse_activation(*args):
            verify(*args)
            raise deploy.Refused('unready wrapper fixture')

        with self.attested_signatures(self.signed_previous, candidate), \
                mock.patch.object(deploy, 'take_train', side_effect=self.read_judged_fixture), \
                mock.patch.object(deploy, 'admit', return_value={'judged': True}), redirect_stdout(io.StringIO()):
            with mock.patch.object(deploy, 'verify_executable_transition', side_effect=refuse_activation):
                with self.assertRaisesRegex(deploy.Refused, 'unready wrapper fixture'):
                    self.perform(target, executable_review=forward, train=train)
            self.check_selection(candidate, plans, advances=1)
            self.assertFalse((self.evidence / '11-release.json').exists())
            pending = codex_transition.load_pending(self.deploy_config)
            self.assertEqual(pending['selection']['installed_wrapper']['path'], str(self.codex))
            self.assertTrue(all('rollback' in entry for entry in pending['selection']['routes']))
            rollback_path = next((self.evidence / 'codex-transition').glob('*-rollback.json'))
            rollback_bytes = rollback_path.read_bytes()
            rollback_path.write_bytes(rollback_bytes + b' ')
            with self.assertRaisesRegex(codex_transition.Refused, 'differs from its recorded hash'):
                deploy.resume_codex_transition(self.deploy_config, self.evidence, revert=revert, train=train, review=reverse)
            rollback_path.write_bytes(rollback_bytes)
            candidate.unlink()
            with mock.patch.object(deploy, 'start', side_effect=capture_start):
                deploy.resume_codex_transition(self.deploy_config, self.evidence, revert=revert, train=train, review=reverse)
        self.check_selection(self.signed_previous, plans, advances=2)
        self.evidence /= 'reversal'
        proof = self.read_record('09-codex-transition-ready')
        self.assertEqual(proof['revision'], revert)
        self.assertIsNotNone(self.store.hosted_executable_activation(proof['request_sha256']))
        records = self.read_record('11-release')['records']
        self.assertEqual([(row['previous'], row['commit'], row['items']) for row in records],
                         [(self.base, revert, [])])
        self.assertIsNone(codex_transition.load_pending(self.deploy_config))



class CodexActivationEvidenceCase(unittest.TestCase):
    def test_a_visible_receipt_without_the_runner_core_confirmation_does_not_activate(self):
        owner = {'pid': 42, 'version': 7, 'started_ms': 100}
        receipt = {'owner': owner, 'request_sha256': 'a' * 64}
        transition = mock.Mock()
        transition.store.hosted_executable_activation.return_value = None
        with TemporaryDirectory() as folder:
            directory = Path(folder)
            ready = directory / 'codex-transition-active-7.json'
            ready.write_text(json.dumps(receipt))
            ready.chmod(0o600)
            with mock.patch.object(deploy, 'current_transition_owner', return_value=owner), \
                    mock.patch.object(deploy.time, 'monotonic', side_effect=[0, 0, 9]), \
                    mock.patch.object(deploy.time, 'sleep'):
                with self.assertRaisesRegex(deploy.Refused, 'did not confirm activation'):
                    deploy.confirm_transition_activation(transition, directory, receipt)
            transition.store.hosted_executable_activation.assert_called_once_with('a' * 64)
            transition.store.hosted_executable_activation.return_value = owner
            with mock.patch.object(deploy, 'current_transition_owner', return_value=owner):
                deploy.confirm_transition_activation(transition, directory, receipt)

    def test_a_new_request_does_not_hide_the_prior_generation_that_activated(self):
        request = 'a' * 64
        first = {'pid': 42, 'version': 7, 'started_ms': 100}
        second = {'pid': 43, 'version': 8, 'started_ms': 200}
        original = {'owner': first, 'request_sha256': request}
        transition = mock.Mock()
        transition.store.hosted_executable_activation.return_value = first
        with TemporaryDirectory() as folder:
            directory = Path(folder)
            for name, value in (('codex-transition-active-7.json', original),
                                ('codex-transition-admitted.json', dict(original, owner=second))):
                path = directory / name
                path.write_text(json.dumps(value))
                path.chmod(0o600)
            self.assertEqual(deploy.saved_transition_activation(transition, directory), original)


if __name__ == '__main__':
    unittest.main()
