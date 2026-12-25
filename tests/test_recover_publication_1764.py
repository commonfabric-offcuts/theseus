"""A failed record write must never masquerade as a successful worker exit."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import shlex
import shutil
import unittest
from unittest.mock import patch

from aim_next import judgment
from aim_next.releases import release_item, release_row
from tools import releases
import test_landing_kit as kit
import test_verify_published_release_498 as service
import recover_publication as recovery
import viewport_checks


def write(path, data):
    path.write_text(json.dumps(data))


def seal(attempt, sealed=True):
    for path in (attempt, *attempt.rglob('*')):
        path.chmod(0o555 if sealed and path.is_dir() else 0o444 if sealed else 0o700)


def viewport(attempt, source, tree):
    root = attempt / 'viewport'
    phone = {'dimensions': {'width': 390, 'height': 844}, 'fixtureExit': {'code': 0}, 'results': [
        {'name': name, 'passed': True, 'unguarded': {'guard': False}} for name in sorted(viewport_checks.PHONE_SURFACES)]}
    windows = [dict(kind=kind, target=width, theme='light', passed=True)
               for kind in ('message', 'cover') for width in (288, 400, 900)]
    checks = {}
    for name, result, surfaces in [('phone-pan', phone, viewport_checks.phone_surfaces(phone)),
                                   ('window-fit', windows, viewport_checks.window_surfaces(windows))]:
        path = root / name / 'result.json'
        path.parent.mkdir(parents=True)
        write(path, result)
        checks[name] = dict(script=viewport_checks.SCRIPTS[name], exit=0, surfaces=surfaces,
                            sha256=hashlib.sha256(path.read_bytes()).hexdigest())
    write(root / 'receipt.json', dict(source=source, tree=tree, passed=True, checks=checks, seconds=3.2))


class RecoverPublication(kit.Seat):
    def setUp(self):
        super().setUp()
        # Exercise the actual Git, local service, publication and evidence readers.
        # Only the board and outbound side effects are fixtures.
        fixture = self.fixture = service.VerifyPublishedRelease()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        self.board = self.root / 'answers'
        cli = fixture.live / 'bin/aim-next'
        cli.parent.mkdir()
        cli.write_text('import json, sys\n'
                       f'answers = json.load(open({str(self.board)!r}))\n'
                       'if sys.argv[-1] == "binding": key = "binding"\n'
                       'elif "item" in sys.argv: key = "item"\n'
                       'else: key = json.load(sys.stdin)["view"]["name"]\n'
                       'print(json.dumps(answers[key]))\n')
        fixture.base = fixture.commit('Board fixture')
        self.folder_path = f = fixture.source()
        self.prefix, self.responses = fixture.serve()
        self.effects = self.root / 'effects'
        self.settings.update(live=str(fixture.live), work=str(fixture.work), remote=str(fixture.live),
                             release_branch='release', on_live=f'echo on-live >> "{self.effects}" && echo recorded')
        write(Path(self.settings['coordinator']) / 'deploy-trains.json',
              dict(self.settings, port=json.loads((fixture.config / 'deploy-trains.json').read_text())['port']))
        self.write_config()
        shutil.copytree(kit.ROOT / 'tools', self.kit.parent, dirs_exist_ok=True, ignore=shutil.ignore_patterns('__pycache__'))
        self.posts = Path(self.settings['posts'])
        self.dossier = self.posts / 'dossier-498.txt'
        self.saved = self.posts / 'release-9.post.txt'
        self.dossier.write_text('Release NNN is live\n\nEvidence: EVIDENCE_TO_FILL\n')
        (self.kit / 'post_dossier.sh').write_text(
            f'sed "s/Release NNN is live/Release 9 is live/" "{self.dossier}" > "{self.saved}"\n'
            f'echo dossier >> "{self.effects}"\necho posted\n')
        (self.kit / 'cards_add.py').write_text(f'print("card", file=open({str(self.effects)!r}, "a"))\n'
                                                'print("on the page: fixture")\n')
        cleanup = self.kit / 'cleanup_released_work.py'
        cleanup.write_text(cleanup.read_text().replace("    main()\n", "    print('fixture cleanup')\n"))
        self.attempt = a = f / 'attempts/first'
        (a / 'node-suite-tap').mkdir(parents=True)
        self.evidence = d = f / 'deploy'
        self.spec = spec = json.loads((f / 'SPEC.json').read_text())
        source, base, tree = spec['source'], spec['base'], spec['tree']
        spec.update(piece='p', topic='t', kind='ordinary', carry=source, review_head=source, review='approved',
                    wt='/carry', pr=7)
        write(f / 'SPEC.json', spec)
        self.record = record = fixture.records[0]
        record['deployed_at'] = '2026-12-06T10:00:00+00:00'
        write(f / 'MERGED.json', dict(number=7, headRefOid=source, baseRefOid=base, state='MERGED',
                                      mergeCommit={'oid': record['commit']}))
        train = dict(pr=7, kind='ordinary', items=[dict(item=498, approved_head=source, review='approved')],
                     merge_commit=record['commit'], merged_tree=tree, hosted_run=None, judgment=None)
        write(f / 'TRAIN.json', train)
        measured = dict(train, file=str(f / 'TRAIN.json'), release_branch='release', judgment='pending')
        record.update(releases.prepare_record(dict(record, measurements={'train': measured}), d))
        row = release_item(dict(release_row(record), recorded_ms=42, hosted_judgment=None))
        saved = d / 'release-9.json'
        write(saved, record)
        instance = 'landing-fixture'
        self.replay = f / 'RECORD-RELEASE-9-RECOVERY.json'
        write(self.replay, dict(exit=0, stdout=json.dumps(dict(instance_id=instance, release=row, ok=True, recorded=True))))
        failure = json.dumps(dict(ok=False, error=dict(code='DATABASE_BUSY', retryable=True)))
        self.stop = (f'release 9 is live but the record of release 9 was not written ({failure}); '
                     f'write it, and those after it, with: fixture record-release --profile fixture --record {saved}')
        write(f / 'STOP.json', dict(phase='deploy', error=self.stop))
        phases = {'preflight-early': 0, 'node-suite': 0, 'viewport': 0, 'preflight': 0, 'land': 1}
        for name, status in phases.items():
            (a / (name + '.exit')).write_text(f'{status}\n')
        (a / 'phases.txt').write_text(''.join(f'{name} exit {status}\n' for name, status in phases.items()))
        (a / 'binding.txt').write_text(f'folder {f}\ncarry /carry\ncarry head {source} tree {tree}\nlive head {base}\n')
        (a / 'node-suite-tap/binding.txt').write_text(f'carry /carry head {source} tree {tree}\nlive /live head {base} tree abc\n')
        for name in ('preflight-early.out', 'preflight.out'):
            (a / name).write_text('PREFLIGHT OK')
        (a / 'land.cmd').write_text(shlex.join(['land.py', str(f), '--attempt', str(a)]))
        (a / 'node-suite.out').write_text('carry: tests 5 pass 5 fail 0\nlive: tests 4 pass 4 fail 0\n'
                                          'every case that passed on live runs on the carry (4 cases, 0 stopped with a named reason)\n'
                                          'no new node failure\n')
        viewport(a, source, tree)
        approval = dict(at_ms=20, seq=9)
        piece = dict(id='p', kind='piece', topic={'id': 't'}, approval=approval, version=4, items=[498],
                     freeze=dict(head_commit=source, judged=False, at_ms=10, piece_revision=3),
                     stages_so_far=[dict(stage_id='review', round=2, left_outcome='approved', left_ms=20)])
        offered = dict(piece, landing_offer=dict(status='ready', base=base, head=source, message_id='m',
                                                 audit=dict(message_id='audit', revision=1)))
        write(f / 'ITEM-STAGE-PREMERGE.json', dict(item=dict(piece=offered)))
        path = dict(base_commit=base, carry_commit=source, candidate_commit='c' * 40, observation=dict(
            approval=approval, freeze_revision=3, piece_revision=4, release_count=8))
        write(f / 'LANDING-PATH-READING.json', dict(exit=0, candidate='c' * 40, stdout=json.dumps(dict(
            path, path='ordinary', needs_checking_again=False, refusal=None, guarded_paths=[]))))
        write(a / 'node-suite-tap/comparison.json', dict(path, piece_id='p', status='passed', exit=0, reason=None))
        stage = dict(id='r', stage='checks', release=9)
        checks = dict(commit=row['commit'], base={'commit': base}, outcome='w', steps=[dict(passed=True)])
        self.phases = {
            '00-train': dict(measured, live=base, guarded_changes=[]),
            '02-checks': dict(run=checks, outcome='w', candidate_release=9, worse=[], release_piece=stage),
            '02-run': dict(exit=0, held=None, run=str(d / 'checks-run.json'), stdout=json.dumps(
                dict(ok=True, instance_id=instance, recorded=True, run_id='run'))),
            '02-release': dict(record={k: v for k, v in record.items() if k not in ('deployed_at', 'evidence')}),
            '03-stage': dict(piece=stage),
            '06-migrate': dict(skipped=True, schema='108', why='compatible'),
            '10-verify': dict(root_status=200, cli_exit=0, runner_alive=True, server_alive=True,
                              cli=json.dumps(dict(binding=dict(instance_id=instance))), deployed_at=record['deployed_at']),
            '11-release': dict(records=[record], writes=[dict(exit=75, release=9, stdout=failure)]),
        }
        write(d / 'checks-run.json', checks)
        self.write_phases()
        released = dict(id='r', kind='release', source_piece_ids=['p'], items=[498], commit=row['commit'])
        self.answers = {
            'binding': dict(v=1, binding=dict(actor_id='tester', instance_id=instance)),
            'releases': dict(instance_id=instance, items=[row], next_cursor=None),
            'health': dict(instance_id=instance, runner={'live': True}, release=row),
            'source': dict(instance_id=instance, topic_id='t', revision=1, author_kind='agent',
                           source_ref=dict(kind='message', id='audit'), body=f'(codex) ship — item 498, round 2 at {source}'),
            'item': dict(instance_id=instance, workspace_id='w', item=dict(number=498, pieces=[piece, released],
                         shipped=dict(release=9, deployed_ms=row['deployed_ms']))),
        }
        write(self.board, self.answers)

    def write_phases(self):
        lines = []
        for phase, data in self.phases.items():
            write(self.evidence / (phase + '.json'), data)
            lines.append(phase + ' ' + json.dumps(data)[:400])
        (self.attempt / 'land.out').write_text('\n'.join(lines + ['STOP deploy ' + self.stop]) + '\n')
        seal(self.attempt)

    def publish(self, *mode):
        return self.run_kit('publish.sh', '498', self.attempt, *mode)

    def test_explicit_recovery_rechecks_the_original_and_never_republishes(self):
        def snapshot():
            return [(p, p.stat().st_mode, p.read_bytes()) for p in sorted(self.attempt.rglob('*')) if p.is_file()]
        evidence = snapshot()
        self.assertEqual(self.publish().returncode, 2)
        self.assertFalse(self.effects.exists())
        for _ in range(2):
            result = self.publish('--recover-record')
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr + self.receipts())
            self.assertEqual(self.effects.read_text().splitlines(), ['dossier', 'card', 'on-live'])
            self.assertEqual(snapshot(), evidence)
            self.assertIn('DATABASE_BUSY', self.saved.read_text())
        self.assertEqual(len(list(self.folder_path.glob('publish-*/postpublication-complete'))), 2)
        self.answers['health']['runner']['live'] = False
        write(self.board, self.answers)
        self.assertNotEqual(self.publish('--recover-record').returncode, 0)
        self.assertEqual(self.effects.read_text().splitlines(), ['dossier', 'card', 'on-live'])

    def test_callback_effect_with_failed_exit_needs_reconciliation(self):
        callback = self.root / 'callback'
        callback.write_text(f'echo on-live >> "{self.effects}"\necho recorded\n'
                            f'test -e "{self.root}/ran" || {{ touch "{self.root}/ran"; exit 1; }}\n')
        self.settings['on_live'] = f'bash "{callback}"'
        self.write_config()
        self.assertEqual(self.publish('--recover-record').returncode, 3)
        self.assertEqual(self.effects.read_text().splitlines(), ['dossier', 'card', 'on-live'])
        for command in (self.settings['on_live'], ''):
            self.settings['on_live'] = command
            self.write_config()
            result = self.publish('--recover-record')
            self.assertEqual(result.returncode, 3, result.stdout)
            self.assertIn('reconcile', result.stdout)
            self.assertEqual(self.effects.read_text().splitlines(), ['dossier', 'card', 'on-live'])
            self.assertFalse(list(self.folder_path.glob('publish-*/published-release')))

    def test_interruption_while_claiming_callback_cannot_repeat_publication(self):
        (self.folder_path / 'recovery-on-live-9').mkdir()
        result = self.publish('--recover-record')
        self.assertEqual(result.returncode, 3)
        self.assertIn('reconcile', result.stdout)
        self.assertFalse(self.effects.exists())
        self.assertFalse(list(self.folder_path.glob('publish-*/published-release')))

    def test_completed_callback_survives_interruption_before_publication_marker(self):
        script = self.kit / 'publish.sh'
        original = script.read_text()
        marker = next(line for line in original.splitlines() if '> "$P/published-release"' in line)
        script.write_text(original.replace(marker, '  exit 3'))
        self.assertEqual(self.publish('--recover-record').returncode, 3)
        script.write_text(original)
        prior = next(self.folder_path.glob('publish-*/on-live.exit')).parent
        self.assertFalse((prior / 'published-release').exists())
        for filename, invalid in [('on-live.exit', ''), ('on-live.out', ''), ('on-live.cmd', 'other')]:
            with self.subTest(receipt=filename):
                receipt = prior / filename
                actual = receipt.read_bytes()
                receipt.write_text(invalid)
                result = self.publish('--recover-record')
                self.assertEqual(result.returncode, 3, result.stdout)
                self.assertIn('reconcile', result.stdout)
                receipt.write_bytes(actual)
        result = self.publish('--recover-record')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(self.effects.read_text().splitlines(), ['dossier', 'card', 'on-live'])
        self.assertEqual(len(list(self.folder_path.glob('publish-*/postpublication-complete'))), 1)

    def receipts(self):
        return ''.join(p.read_text()[-900:] for p in self.folder_path.glob('publish-*/*.out'))

    def test_saved_request_cannot_skip_recovery_or_change_the_dossier(self):
        self.saved.write_text('Evidence: something else\n')
        original = self.dossier.read_bytes()
        result = self.publish('--recover-record')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('saved request differs', self.receipts())
        self.assertEqual(original, self.dossier.read_bytes())
        self.assertFalse(self.effects.exists())

    def test_guard_includes_the_recovery_entry_points(self):
        files = ['tools/landing/' + name for name in ('publish.sh', 'dossier_evidence.py', 'recover_publication.py')]
        self.assertEqual(judgment.guarded(files), files)

    def check(self):
        with patch.object(recovery, 'Recorder') as recorder:
            recorder.return_value.binding = self.answers['binding']['binding']
            recorder.return_value.view.side_effect = lambda name, args: self.answers[name]
            recovery.check_recovery(self.settings, self.spec, self.attempt, 498, self.answers['item'],
                                    (self.attempt / 'land.out').read_text())

    def test_different_evidence_stops_before_publication(self):
        self.check()
        f, a, d = self.folder_path, self.attempt, self.evidence
        for path, changes in [
            (f / 'MERGED.json', {'state': 'OPEN', 'headRefOid': 'other', 'baseRefOid': 'x'}),
            (f / 'TRAIN.json', {'merged_tree': '0' * 40, 'pr': 88, 'kind': 'judged-first', 'items': []}),
            (f / 'DEPLOY-START.json', {'source': '0' * 40, 'release': 8, 'merge': self.spec['base']}),
            (f / 'STOP.json', {'phase': 'merge', 'error': 'different failure'}),
            (f / 'LANDING-PATH-READING.json', {'exit': 1, 'candidate': '0' * 40}),
            (self.replay, {'exit': 75, 'stdout': '{"ok":false}'}),
            (a / 'node-suite-tap/comparison.json', {'piece_id': 'wrong', 'status': 'failed', 'exit': 1,
                                                   'carry_commit': 'x', 'candidate_commit': 'x', 'base_commit': 'x'}),
            (d / 'release-9.json', {'items': [499], 'commit': '0' * 40, 'deployed_at': 'yesterday'}),
            (d / 'checks-run.json', {'commit': '0' * 40}),
            (d / '11-release.json', {'writes': [], 'records': []}),
            (d / 'release-9-measurements.json', {'extra': 1}),
        ]:
            original = path.read_bytes()
            for key, value in changes.items():
                with self.subTest(file=path.name, key=key):
                    path.chmod(0o600)
                    write(path, dict(json.loads(original), **{key: value}))
                    path.chmod(0o400)
                    with self.assertRaises(recovery.RECOVERY_ERRORS):
                        self.check()
            path.chmod(0o600)
            path.write_bytes(original)
            path.chmod(0o400)
        for name, value in [('phases.txt', 'land exit 0'), ('land.exit', '0'), ('node-suite.exit', '1'),
                            ('preflight.exit', '1'), ('viewport.exit', '1'), ('binding.txt', 'wrong carry'),
                            ('land.cmd', 'another-attempt')]:
            with self.subTest(file=name):
                path = a / name
                original = path.read_bytes()
                path.chmod(0o600)
                path.write_text(value)
                path.chmod(0o400)
                with self.assertRaises(recovery.Refused):
                    self.check()
                path.chmod(0o600)
                path.write_bytes(original)
                path.chmod(0o400)
        self.check()
        self.assertFalse(self.effects.exists())

    def test_consistent_but_unsuitable_deploy_receipts_are_refused(self):
        for name, key, value in [
            ('10-verify', 'runner_alive', False), ('10-verify', 'root_status', 500),
            ('10-verify', 'cli_exit', 1), ('10-verify', 'server_alive', False),
            ('10-verify', 'deployed_at', 'yesterday'), ('00-train', 'release_branch', 'other'),
            ('02-checks', 'worse', ['new failure']), ('02-checks', 'outcome', 'other'),
            ('02-run', 'held', 'unresolved'), ('02-run', 'exit', 2), ('06-migrate', 'skipped', False),
            ('03-stage', 'piece', dict(id='r', stage='checks', release=8)),
            ('11-release', 'writes', [dict(release=9, exit=0, stdout='{"ok":true}')]),
            ('11-release', 'writes', [dict(release=9, exit=75, stdout=json.dumps(
                dict(ok=False, error=dict(code='OTHER', retryable=True))))]),
        ]:
            with self.subTest(phase=name, key=key), patch.dict(self.phases[name], {key: value}):
                seal(self.attempt, False)
                self.write_phases()
                with self.assertRaises(recovery.Refused):
                    self.check()
        self.assertFalse(self.effects.exists())

    def test_current_source_bound_record_and_serving_release_are_required(self):
        item = self.answers['item']['item']
        board = self.answers['releases']
        for obj, changes in [
            (self.spec, dict(kind='judged-first', items=[498, 499], source_piece_ids=['p'], review_head='other')),
            (item, dict(shipped={'release': 7}, number=499)),
            (item['pieces'][0], dict(approval=None, freeze={'head_commit': 'different'})),
            (item['pieces'][1], dict(source_piece_ids=['other'], commit='stale', items=[498, 499])),
            (self.answers['source'], dict(revision=2, withheld=True, body='hold', topic_id='other')),
            (board['items'][0], dict(deployed_at='later', evidence='elsewhere', previous='0' * 40, measurements={})),
            (board, dict(items=[dict(board['items'][0], release=10), board['items'][0]])),
            (self.answers['health'], dict(release={'release': 9, 'commit': 'not-live'}, runner={'live': False})),
            (self.settings, dict(release_branch='other')),
            (self.responses, {self.prefix + 'app.mjs': b'stale'}),
        ]:
            for key, value in changes.items():
                with self.subTest(field=key), patch.dict(obj, {key: value}):
                    with self.assertRaises(recovery.RECOVERY_ERRORS):
                        self.check()
        self.check()
        self.assertFalse(self.effects.exists())

    def test_a_missing_viewport_result_cannot_resume_from_a_saved_post(self):
        seal(self.attempt, False)
        (self.attempt / 'viewport/phone-pan/result.json').unlink()
        seal(self.attempt)
        self.saved.write_text('Evidence: old result\n')
        result = self.publish('--recover-record')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('passing viewport phase receipt', self.receipts())
        self.assertFalse(self.effects.exists())
