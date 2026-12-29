from __future__ import annotations

"""Actual Git and executable read-only CLI stubs; no real dispatch or account."""
import base64
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
from unittest import mock

from tools import deploy
from tools.landing import admission_preflight as explain


class Admission987(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='gauntlet987-')
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.repo = self.root / 'repo'; self.repo.mkdir()
        self.git('init', '-q')
        self.git('config', 'user.email', 'scratch987@example.invalid')
        self.git('config', 'user.name', 'Scratch 987')
        (self.repo / 'first').write_text('base')
        self.base = self.commit('base')
        (self.repo / 'tools').mkdir()
        (self.repo / 'tools/deploy.py').write_text('# synthetic guarded change')
        self.head = self.commit('guarded\n\nPipeline: 987')
        (self.repo / 'ordinary').write_text('ordinary')
        self.ordinary = self.commit('ordinary\n\nPipeline: 988')
        self.git('checkout', '--detach', self.base)
        self.bin = self.repo / 'bin'; self.bin.mkdir()
        (self.bin / 'aim-next').write_text('''from __future__ import annotations
import json,sys
from pathlib import Path
root=Path(__file__).resolve().parents[2]
with (root/'reads').open('a') as f:f.write(json.dumps(sys.argv[1:])+'\\n')
if sys.argv[-1]=='binding':
 print(json.dumps({'v':1,'binding':{'instance_id':'scratch987','actor_id':'scratch987'}}))
else:
 request=json.load(sys.stdin);args=request['view']['args'];pages=json.loads((root/'pages').read_text())
 with (root/'cursors').open('a') as f:f.write(str(args.get('cursor',0))+'\\n')
 if isinstance(pages,list):
  print(json.dumps(pages[len((root/'cursors').read_text().splitlines())-1]))
 else:
  print(json.dumps(pages[str(args.get('cursor',0))]))
''')
        self.config = SimpleNamespace(live=self.repo, python='/usr/bin/python3', pipeline_broker=self.root/'core.sock',
            pipeline_profile=None, pipeline_outcome='work987', pipeline_instance='scratch987')
        self.pages({0:self.page()})

    def git(self, *args):
        return subprocess.check_output(['git', '-C', str(self.repo)] + list(args), text=True, stderr=subprocess.DEVNULL).strip()

    def commit(self, words):
        self.git('add', '.'); self.git('commit', '-qm', words)
        return self.git('rev-parse', 'HEAD')

    def page(self, pieces=None, approved=None, cursor=None, **more):
        return dict(instance_id='scratch987', workspace_id='work987', relevant_versions={'pipeline':1},
            pipeline={'enabled':True, 'ships_in_releases':True}, pieces=pieces or [], items=[],
            facts={'approved_waiting':approved or [], 'next_release':None}, next_cursor=cursor, **more)

    def piece(self, number, judged=False):
        return {'id':'p-'+str(number), 'items':[number], 'version':4, 'freeze':{'judged':judged,'base_commit':'a'*40,'head_commit':'b'*40,
                'files':['tools/deploy.py'] if judged else ['web/a'], 'piece_revision':2,'by':'scratch-builder','at_ms':1},
                'stage':{'stage_id':'wait'}, 'ahead':[]}

    def pages(self, values):
        (self.root/'pages').write_text(json.dumps(values))

    def test_2019_revision_change_discards_the_whole_attempt(self):
        stale = self.page([self.piece(42)], [42], cursor=100)
        moved = self.page()
        moved['relevant_versions']['pipeline'] = 2
        fresh = self.page([self.piece(77, True)], [77], cursor=100)
        last = self.page([self.piece(77, True)], [77])
        for page in (fresh, last):
            page['relevant_versions']['pipeline'] = 3
        self.pages([stale, moved, fresh, last])
        with mock.patch('time.sleep') as sleep:
            pieces, waiting, revision = deploy.gauntlet_admission.approved(self.config, deploy.run)
        self.assertEqual(([p['id'] for p in pieces], waiting, revision), (['p-77'], {77}, 3))
        self.assertEqual((self.root/'cursors').read_text().splitlines(), ['0', '100', '0', '100'])
        self.assertEqual((self.root/'reads').read_text().count('"binding"'), 1)
        sleep.assert_called_once_with(0.05)

    def test_2019_persistent_drift_exhausts_only_two_retries(self):
        moved = self.page()
        moved['relevant_versions']['pipeline'] = 2
        self.pages({0: self.page(cursor=100), 100: moved})
        with mock.patch('time.sleep') as sleep, self.assertRaises(deploy.Refused) as refusal:
            deploy.admit(self.config, self.head)
        self.assertEqual(str(refusal.exception), 'The admission pipeline changed while it was being read; read it afresh')
        self.assertEqual((self.root/'cursors').read_text().splitlines(), ['0', '100'] * 3)
        self.assertEqual(sleep.call_args_list, [mock.call(0.05), mock.call(0.1)])

    def test_2019_each_header_must_include_its_approved_pieces(self):
        first = self.page([self.piece(42)], [42], cursor=100)
        incomplete = self.page(approved=[42])
        moved = dict(incomplete, relevant_versions={'pipeline': 2})
        for pages, reads in [
                ([dict(first, pieces=[]), moved, self.page()], ['0']),
                ([first, moved, self.page()], ['0', '100']),
                ([first, incomplete], ['0', '100'])]:
            with self.subTest(pages=pages), mock.patch('time.sleep') as sleep:
                cursors = self.root/'cursors'
                cursors.unlink(missing_ok=True)
                self.pages(pages)
                with self.assertRaisesRegex(deploy.Refused, 'omitted an approved piece'):
                    deploy.admit(self.config, self.head)
                self.assertEqual(cursors.read_text().splitlines(), reads)
                sleep.assert_not_called()

    def test_2019_preflight_exhaustion_does_not_retry_cached_pages(self):
        candidate = self.proposed_merge(self.base, self.head, 987)
        moved = dict(self.page(), relevant_versions={'pipeline': 2})
        self.pages({0: self.page(cursor=100), 100: moved})
        with mock.patch('time.sleep') as sleep:
            report = explain.preflight(deploy, self.config, self.repo, candidate, [987])
        self.assertEqual(report['status'], 'refused')
        self.assertEqual(report['refusal'], 'The admission pipeline changed while it was being read; read it afresh')
        self.assertEqual(report['snapshot_refusal'], report['refusal'])
        self.assertIsNone(report['pipeline_revision'])
        self.assertEqual((self.root/'cursors').read_text().splitlines(), ['0', '100'] * 3)
        self.assertEqual(sleep.call_args_list, [mock.call(0.05), mock.call(0.1)])

    def test_2019_invalid_revision_or_inconsistent_facts_are_not_drift(self):
        for bad, reason in [(dict(self.page(), relevant_versions={'pipeline': True}), 'changed while'),
                            (dict(self.page(), relevant_versions=[1]), 'changed while'),
                            (self.page(approved=[42]), 'inconsistent approval facts'),
                            ({'error': {'code': 'UNAVAILABLE'}}, 'refused its read')]:
            with self.subTest(reason=reason), mock.patch('time.sleep') as sleep:
                cursors = self.root/'cursors'
                cursors.unlink(missing_ok=True)
                self.pages({0: self.page(cursor=100), 100: bad})
                with self.assertRaisesRegex(deploy.gauntlet_admission.Refused, reason):
                    deploy.gauntlet_admission.approved(self.config, deploy.run)
                sleep.assert_not_called()
                self.assertEqual(cursors.read_text().splitlines(), ['0', '100'])

    def test_2019_revision_change_cannot_mask_a_malformed_page(self):
        moved = self.page()
        moved['relevant_versions']['pipeline'] = 2
        incomplete = moved.copy()
        del incomplete['pieces']
        release = dict(self.piece(42), kind='release', release_number=7, freeze={'judged': True})
        owner = {'release': 7, 'piece_id': release['id'], 'items': [42], 'stage': release['stage']}
        for bad, reason in [(incomplete, 'answer is incomplete'),
                            (dict(moved, pieces=[{}]), 'malformed piece'),
                            (dict(moved, pieces=[dict(self.piece(42), stage=[1])]), 'malformed piece'),
                            (dict(moved, next_cursor=100), 'did not complete its pages'),
                            (dict(moved, release_piece={}), 'unaccounted open release'),
                            (dict(moved, release_piece=release, facts=dict(moved['facts'], next_release=owner)),
                             'no source freeze owner'),
                            (dict(moved, facts=[1]), 'omitted its approved/unshipped facts'),
                            (dict(moved, facts={}), 'omitted its approved/unshipped facts')]:
            with self.subTest(reason=reason), mock.patch('time.sleep') as sleep:
                # A third read would erroneously authorize the candidate.
                cursors = self.root/'cursors'
                cursors.unlink(missing_ok=True)
                self.pages([self.page(cursor=100), bad, self.page()])
                with self.assertRaisesRegex(deploy.gauntlet_admission.Refused, reason):
                    deploy.gauntlet_admission.approved(self.config, deploy.run)
                sleep.assert_not_called()
                self.assertEqual(cursors.read_text().splitlines(), ['0', '100'])

    def test_2019_malformed_waiting_freeze_stops_before_revision_retry(self):
        piece = self.piece(42)
        piece['freeze']['head_commit'] = 'bad'
        first = self.page([self.piece(42)], [42], cursor=100)
        second = dict(self.page(approved=[42]), relevant_versions={'pipeline': 2})
        fresh = dict(self.page(), relevant_versions={'pipeline': 3})
        for pages, reads in [
                ([dict(first, pieces=[piece]), second, fresh], ['0']),
                ([first, dict(second, pieces=[piece]), fresh], ['0', '100']),
                ([first, self.page([piece], [42])], ['0', '100'])]:
            with self.subTest(pages=pages), mock.patch('time.sleep') as sleep:
                cursors = self.root/'cursors'
                cursors.unlink(missing_ok=True)
                self.pages(pages)
                with self.assertRaisesRegex(deploy.Refused, 'malformed or inconsistent freeze'):
                    deploy.admit(self.config, self.head)
                sleep.assert_not_called()
                self.assertEqual(cursors.read_text().splitlines(), reads)

    def test_2019_revision_change_checks_the_release_source_snapshot(self):
        source = self.piece(42, True)
        release = dict(self.piece(42, True), id='release-42', kind='release', release_number=7)
        release['freeze'].update(source_piece_id=source['id'], source_piece_version=4)
        owner = {'release': 7, 'piece_id': release['id'], 'items': [42], 'stage': release['stage']}
        moved = dict(self.page(), relevant_versions={'pipeline': 2})
        moved['facts']['next_release'] = owner
        fresh = dict(self.page(), relevant_versions={'pipeline': 3})
        for sources, reason in [
                ([{}], 'malformed source identities'),
                ([dict(source, freeze=None)], 'every approved judged freeze'),
                ([dict(source, approval=[1])], 'canonical approval timing'),
                ([self.piece(77, True)], 'missing or unapproved items'),
                ([source], None)]:
            with self.subTest(sources=sources), mock.patch('time.sleep') as sleep:
                cursors = self.root/'cursors'
                cursors.unlink(missing_ok=True)
                moved['release_piece'] = dict(release, train_sources=sources)
                self.pages([self.page(cursor=100), moved, fresh])
                if reason:
                    with self.assertRaisesRegex(deploy.Refused, reason):
                        deploy.admit(self.config, self.head)
                    sleep.assert_not_called()
                    self.assertEqual(cursors.read_text().splitlines(), ['0', '100'])
                else:
                    # A single judged item may have no train commit or approval.
                    self.assertTrue(deploy.admit(self.config, self.head)['judged'])
                    sleep.assert_called_once_with(0.05)
                    self.assertEqual(cursors.read_text().splitlines(), ['0', '100', '0'])

        # Core accepts a short commit hint for a single judged item.
        cursors.unlink()
        moved['release_piece'] = dict(release, train_sources=[source], train_candidate=self.head[:8])
        self.pages([moved])
        self.assertTrue(deploy.admit(self.config, self.head)['judged'])
        self.assertEqual(cursors.read_text().splitlines(), ['0'])

    def test_2019_preflight_retries_fresh_pages_and_reports_the_new_blocker(self):
        candidate = self.proposed_merge(self.base, self.head, 987)
        moved = self.page()
        fresh = self.page([self.piece(42)], [42], cursor=100)
        last = self.page([self.piece(42)], [42])
        for page in (moved, fresh, last):
            page['relevant_versions']['pipeline'] = 2
        self.pages([self.page(cursor=100), moved, fresh, last])
        report = explain.preflight(deploy, self.config, self.repo, candidate, [987])
        self.assertEqual(report['status'], 'refused')
        self.assertIn('p-42', report['refusal'])
        self.assertEqual(report['pipeline_revision'], 2)
        self.assertEqual([row['piece_id'] for row in report['observed_waiters']], ['p-42'])
        self.assertEqual((self.root/'cursors').read_text().splitlines(), ['0', '100', '0', '100'])

    def test_2019_preflight_does_not_reuse_a_discarded_page_after_a_read_error(self):
        candidate = self.proposed_merge(self.base, self.head, 987)
        moved = self.page()
        moved['relevant_versions']['pipeline'] = 2
        self.pages([self.page(cursor=100), moved])
        run = deploy.run
        cursors = []

        def stop_on_restart(argv, **kwargs):
            if argv[-2:] == ['view', '-']:
                cursors.append(json.loads(kwargs['input'])['view']['args']['cursor'])
                if len(cursors) == 3:
                    raise OSError('could not start reader')
            return run(argv, **kwargs)

        with mock.patch.object(deploy, 'run', stop_on_restart):
            report = explain.preflight(deploy, self.config, self.repo, candidate, [987])
        self.assertEqual(cursors, [0, 100, 0])
        self.assertEqual(report['status'], 'refused')
        self.assertEqual(report['refusal'], 'could not start reader')
        self.assertEqual(report['snapshot_refusal'], report['refusal'])
        self.assertIsNone(report['pipeline_revision'])

    def test_987_blocker_after_first_page_names_piece_and_prevents_all_effects(self):
        # Now pages item summaries, but repeats all open pieces in each header.
        self.pages({0: self.page([self.piece(42)], [42], cursor=20),
                    20: dict(self.page([self.piece(42)], [42]), items=[{'number': 42}])})
        effects=[]
        with self.assertRaisesRegex(deploy.Refused, '42.*p-42|p-42.*42'):
            deploy.admit(self.config,self.head)
            effects.extend(['dispatch','merge','combine','stop'])
        self.assertEqual(effects,[])
        self.assertEqual((self.root/'cursors').read_text().splitlines(), ['0','20'])

    def test_987_ordinary_candidate_does_not_read_or_wait_on_pipeline(self):
        # Its base is the guarded source; only the ordinary delta is under consideration.
        self.git('checkout','--detach',self.head)
        (self.root/'pages').write_text('unavailable')
        self.assertFalse(deploy.admit(self.config,self.ordinary)['judged'])
        self.assertFalse((self.root/'reads').exists())

    def test_987_judged_only_and_unapproved_rows_are_not_ordinary_blockers(self):
        self.pages({0:self.page([self.piece(44,True),self.piece(45)], [44])})
        self.assertTrue(deploy.admit(self.config,self.head)['judged'])

    def test_987_unclassified_approved_row_refuses_explicitly(self):
        piece=self.piece(42);piece['freeze']=None
        self.pages({0:self.page([piece],[42])})
        with self.assertRaisesRegex(deploy.Refused,'classif'):
            deploy.admit(self.config,self.head)

    def test_987_foreign_unavailable_incomplete_and_cyclic_reads_do_not_authorize(self):
        for pages in [{0:{'error':{'code':'UNAVAILABLE'}}}, {0:{'instance_id':'foreign'}},
                      {0:self.page(cursor=0)}, {0:self.page(approved=[99])}]:
            with self.subTest(pages=pages):
                self.pages(pages)
                with self.assertRaises(deploy.Refused):deploy.admit(self.config,self.head)

    def test_987_missing_or_foreign_config_never_authorizes_judged_work(self):
        for field,value in [('pipeline_outcome',None),('pipeline_instance','foreign'),
                            ('pipeline_broker',None),('pipeline_profile',self.root/'second.json')]:
            before=getattr(self.config,field);setattr(self.config,field,value)
            try:
                with self.subTest(field=field),self.assertRaises(deploy.Refused):deploy.admit(self.config,self.head)
            finally:setattr(self.config,field,before)

    def test_987_malformed_and_future_freeze_never_skip_an_approved_piece(self):
        for field,value in [('head_commit','bad'),('piece_revision',99),('files',['web/a']),('by',None)]:
            piece=self.piece(42,True);piece['freeze'][field]=value
            self.pages({0:self.page([piece],[42])})
            with self.subTest(field=field),self.assertRaises(deploy.Refused):deploy.admit(self.config,self.head)

    def test_987_direct_deploy_floor_refuses_before_host_effects(self):
        self.pages({0:self.page([self.piece(42)],[42])})
        evidence=self.root/'not-created'
        from test_tools_deploy import summary
        file=self.root/'summary.json';file.write_text(json.dumps(summary()))
        with mock.patch.object(deploy.release_check,'judge_summary',return_value=([],[])), \
                mock.patch.object(deploy,'runner_policy',side_effect=AssertionError('host effect reached')):
            with self.assertRaisesRegex(deploy.Refused,'p-42'):
                deploy.deploy(self.config,self.head,evidence,file,False)
        self.assertFalse((evidence/'00-plan.json').exists())

    def test_987_admission_cli_refuses_before_executable_effects_and_allows_ordinary(self):
        config=self.root/'deploy.json'
        config.write_text(json.dumps(dict(live=str(self.repo),instance=str(self.root),
            server_profile='server.json',runner_profile='runner.json',routes='routes.json',
            runner_id='scratch-runner',port=12345,pipeline_outcome='work987',
            pipeline_instance='scratch987',pipeline_broker=str(self.root/'core.sock'))))
        tool=Path(deploy.__file__).resolve()
        self.pages({0:self.page([self.piece(42)],[42])})
        # A human's exact pre-dispatch CLI; following executable is never reached on refusal.
        effect=self.root/'effects'
        program=self.root/'launcher.py'
        program.write_text("import subprocess,sys\nfrom pathlib import Path\n"
            "r=subprocess.run(sys.argv[1:])\n"
            "if r.returncode:sys.exit(r.returncode)\n"
            "Path("+repr(str(effect))+").write_text('dispatch,merge,combine,stop')\n")
        def launch(head):
            return subprocess.run(['/usr/bin/python3','-I',str(program),'/usr/bin/python3','-I',
                str(tool),'admit',head,'--config',str(config)],capture_output=True,text=True)
        refused=launch(self.head)
        self.assertNotEqual(refused.returncode,0,refused.stdout+refused.stderr)
        self.assertIn('p-42',refused.stderr);self.assertFalse(effect.exists())
        self.git('checkout','--detach',self.head)
        allowed=launch(self.ordinary)
        self.assertEqual(allowed.returncode,0,allowed.stdout+allowed.stderr)
        self.assertEqual(effect.read_text(),'dispatch,merge,combine,stop')

    def test_987_second_admission_reads_new_blocker_at_effect_boundary(self):
        deploy.admit(self.config,self.head)
        self.pages({0:self.page([self.piece(42)],[42])})
        effects=[]
        with self.assertRaises(deploy.Refused):
            deploy.admit(self.config,self.head)
            effects.append('merge')
        self.assertEqual(effects,[])

    def test_987_judged_head_naming_two_items_is_refused_without_a_broker_read(self):
        self.git('checkout','--detach',self.head)
        (self.repo/'more').write_text('second')
        head=self.commit('mixed\n\nPipeline: 987, 999')
        self.git('checkout','--detach',self.base)
        with self.assertRaisesRegex(deploy.Refused,'alone|bundl'):
            deploy.admit(self.config,head)
        self.assertFalse((self.root/'reads').exists())


    def proposed_merge(self, predecessor, source, item):
        self.git('checkout', '--detach', predecessor)
        self.git('merge', '--no-ff', '-qm', 'Proposed release\n\nPipeline: %d' % item, source)
        candidate = self.git('rev-parse', 'HEAD')
        self.git('checkout', '--detach', predecessor)
        return candidate

    def test_315_cli_explains_a_single_proposed_merge_and_its_frozen_approval(self):
        candidate = self.proposed_merge(self.base, self.head, 987)
        piece = self.piece(987, True)
        piece['freeze'].update(base_commit=self.base, head_commit=self.head)
        piece['approval'] = {'at_ms': 2, 'seq': 11}
        self.pages({0: self.page([piece], [987])})
        config = self.root / 'deploy.json'
        config.write_text(json.dumps(dict(live=str(self.repo), instance=str(self.root),
            server_profile='server.json', runner_profile='runner.json', routes='routes.json',
            runner_id='scratch-runner', port=12345, pipeline_outcome='work987',
            pipeline_instance='scratch987', pipeline_broker=str(self.root / 'core.sock'))))
        guard_tool = Path(deploy.__file__).resolve()
        manifest = self.root / 'installed.json'
        guard_root = guard_tool.parents[1]
        files = {name: hashlib.sha256((guard_root / name).read_bytes()).hexdigest()
                 for name in explain.GUARD_POLICY_FILES if name != 'tools/deploy.py'}
        record = dict(checkout=str(guard_root), tool=str(guard_tool),
                      tool_sha256=hashlib.sha256(guard_tool.read_bytes()).hexdigest(), verified_file_sha256=files)
        manifest.write_text(json.dumps(record))
        command = ['/usr/bin/python3', '-I', '-B', str(Path(explain.__file__).resolve()),
                   candidate, '--item', '987', '--repo', str(self.repo),
                   '--guard', str(manifest), '--config', str(config)]
        result = subprocess.run(command, capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
        report = json.loads(result.stdout)
        self.assertEqual((report['status'], report['count'], report['items']), ('ready for early checks', 'single', [987]))
        self.assertEqual(report['pipeline_trailers'], [{'commit': candidate, 'items': [987]},
                                                        {'commit': self.head, 'items': [987]}])
        self.assertEqual(report['predecessor_tree'], self.git('rev-parse', self.base + '^{tree}'))
        self.assertEqual(report['candidate_tree'], self.git('rev-parse', candidate + '^{tree}'))
        self.assertEqual(report['pipeline_revision'], 1)
        self.assertEqual(report['source_snapshot'][0]['freeze']['head_commit'], self.head)
        self.assertEqual(report['source_snapshot'][0]['approval']['seq'], 11)
        self.assertEqual(report['protected_verdict'], 'not required')
        self.assertEqual(self.git('rev-parse', 'HEAD'), self.base)
        self.assertEqual((self.root / 'cursors').read_text().splitlines(), ['0'])
        missing = dict(record, verified_file_sha256={})
        stale = dict(record, tool_sha256='0' * 64)
        for changed, words in [(missing, 'does not verify installed admission policies'),
                               (stale, 'Installed guard bytes differ')]:
            manifest.write_text(json.dumps(changed))
            refused = subprocess.run(command, capture_output=True, text=True)
            self.assertEqual(refused.returncode, 1)
            self.assertIn(words, json.loads(refused.stdout)['refusal'])

    def test_316_preflight_records_and_compares_an_exact_dev_freeze(self):
        files = {'aim_next/store.py': 'SCHEMA_VERSION = "83"\n',
                 '.github/workflows/checks.yml': 'name: Checks\n',
                 '.github/check-baseline.json': '{}\n', '.github/check-weights.json': '{}\n'}
        for name, contents in files.items():
            path = self.repo / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(contents)
        self.git('add', *files)
        self.git('commit', '-qm', 'Predicted predecessor')
        predicted = self.git('rev-parse', 'HEAD')
        tree = self.git('rev-parse', 'HEAD^{tree}')
        (self.repo / 'tools').mkdir()
        (self.repo / 'tools/deploy.py').write_text('# synthetic guarded work')
        self.git('add', 'tools/deploy.py')
        self.git('commit', '-qm', 'Reviewed source')
        source = self.git('rev-parse', 'HEAD')
        proposed = self.proposed_merge(predicted, source, 316)
        self.git('checkout', '--detach', self.base)
        self.config.release_branch = 'release/first-01'
        piece = self.piece(316, True)
        piece['freeze'].update(base_commit=predicted, head_commit=source)
        piece['approval'] = {'by': 'auditor', 'at_ms': 2, 'seq': 11}
        self.pages({0:self.page([piece], [316])})

        report = explain.preflight(deploy, self.config, self.repo, proposed, [316],
                                   predecessor=predicted, predecessor_tree=tree, freeze_lookahead=True)
        self.assertIsNone(report['refusal'], report)
        self.assertEqual(report['freeze']['source_head'], source)
        self.assertEqual(report['freeze']['predecessor'], {'tree': tree, 'schema': '83'})
        self.assertEqual(report['freeze']['merge_items'], [316])
        self.assertEqual(report['freeze_input']['facts'], report['freeze'])
        proposal = report['freeze_input']['proposal']
        self.assertEqual(proposal['commit'], proposed)
        self.assertEqual(base64.b64decode(proposal['object']),
                         subprocess.check_output(['git', '-C', str(self.repo), 'cat-file', 'commit', proposed]))

        actual = self.git('commit-tree', tree, '-p', self.base, '-m', 'Actual predecessor')
        rebuilt = self.proposed_merge(actual, source, 316)
        self.assertNotEqual(rebuilt, proposed)
        matched = explain.preflight(deploy, self.config, self.repo, rebuilt, [316],
                                    frozen_lookahead=report['freeze'])
        self.assertIsNone(matched['refusal'], matched)
        self.assertTrue(matched['freeze_matches'])

        piece['approval'] = {'by': 'auditor', 'at_ms': 3, 'seq': 12}
        self.pages({0:self.page([piece], [316])})
        refused = explain.preflight(deploy, self.config, self.repo, rebuilt, [316],
                                    frozen_lookahead=report['freeze'])
        self.assertEqual(refused['status'], 'refused')
        self.assertIn('sources changed', refused['refusal'])

    def test_315_retire_merge_detects_stray_original_prompt_ancestor_even_with_the_same_tree(self):
        def prompt_commit(subject):
            (self.repo / 'first').write_text('prompt changes already shipped')
            self.git('add', 'first')
            self.git('commit', '-qm', subject + '\n\nPipeline: 297')
            return self.git('rev-parse', 'HEAD')
        live = prompt_commit('Dev carry of prompt changes')
        self.git('checkout', '--detach', self.base)
        original = prompt_commit('Original prompt changes')

        def retirement_source(parent):
            self.git('checkout', '--detach', parent)
            (self.repo / 'tools').mkdir(exist_ok=True)
            (self.repo / 'tools/deploy.py').write_text('# retirement record')
            self.git('add', 'tools/deploy.py')
            self.git('commit', '-qm', 'Retired agent records')
            return self.git('rev-parse', 'HEAD')

        clean = self.proposed_merge(live, retirement_source(live), 282)
        stray = self.proposed_merge(live, retirement_source(original), 282)
        self.assertEqual(self.git('rev-parse', clean + '^{tree}'), self.git('rev-parse', stray + '^{tree}'))
        clean_report = explain.preflight(deploy, self.config, self.repo, clean, [282])
        self.assertEqual(clean_report['items'], [282])
        self.assertEqual(clean_report['status'], 'ready for early checks')
        report = explain.preflight(deploy, self.config, self.repo, stray, [282])
        self.assertEqual((report['count'], report['items']), ('bundle', [282, 297]))
        self.assertEqual(report['pipeline_trailers'], [{'commit': stray, 'items': [282]},
                                                        {'commit': original, 'items': [297]}])
        self.assertEqual(report['protected_verdict'], 'pending')
        with self.assertRaises(deploy.Refused) as actual:
            deploy.admit(self.config, stray)
        self.assertEqual(report['refusal'], str(actual.exception))

    def test_315_approved_waiter_and_refusal_come_from_the_guard(self):
        candidate = self.proposed_merge(self.base, self.head, 987)
        self.pages({0: self.page([self.piece(42)], [42], cursor=20),
                    20: dict(self.page([self.piece(42)], [42]), items=[{'number': 42}])})
        report = explain.preflight(deploy, self.config, self.repo, candidate, [987])
        self.assertEqual(report['observed_waiters'], [{'piece_id': 'p-42', 'items': [42], 'unclassified': False, 'approval': None}])
        self.assertEqual(report['protected_verdict'], 'would read with producer context')
        self.assertEqual((self.root / 'cursors').read_text().splitlines(), ['0', '20'])
        with self.assertRaises(deploy.Refused) as actual:
            deploy.admit(self.config, candidate)
        self.assertEqual(report['refusal'], str(actual.exception))

    def test_315_lookahead_fences_the_predicted_tree_and_uses_only_its_delta(self):
        self.git('checkout', '--detach', self.head)
        (self.repo / 'tools/deploy.py').write_text('# subsequent guarded change')
        self.git('add', 'tools/deploy.py')
        self.git('commit', '-qm', 'Prospective Roles source')
        source = self.git('rev-parse', 'HEAD')
        candidate = self.proposed_merge(self.head, source, 292)
        self.git('checkout', '--detach', self.base)
        tree = self.git('rev-parse', self.head + '^{tree}')
        def inspect(expected):
            return explain.preflight(deploy, self.config, self.repo, candidate, [292],
                                     predecessor=self.head, predecessor_tree=expected)
        mismatch = inspect(self.git('rev-parse', self.base + '^{tree}'))
        self.assertEqual(mismatch['refusal'], 'The predecessor tree differs from the expected tree')
        self.assertFalse((self.root / 'reads').exists())
        report = inspect(tree)
        self.assertEqual((report['predecessor_kind'], report['predecessor_commit'], report['predecessor_tree']),
                         ('lookahead', self.head, tree))
        self.assertEqual((report['status'], report['items']), ('ready for early checks', [292]))
        self.assertEqual(self.git('rev-parse', 'HEAD'), self.base)


    def test_315_keeps_all_trailers_on_one_commit_and_checks_the_frozen_sources(self):
        self.git('checkout', '--detach', self.head)
        (self.repo / 'tools/deploy.py').write_text('# later guarded work')
        self.git('add', 'tools/deploy.py')
        self.git('commit', '-qm', 'Second source\n\nPipeline: 987\nPipeline: 315')
        source = self.git('rev-parse', 'HEAD')
        self.git('checkout', '--detach', self.base)
        first, second = self.piece(987, True), self.piece(315, True)
        first['freeze'].update(base_commit=self.base, head_commit=self.head)
        second['freeze'].update(base_commit=self.head, head_commit=source)
        first['approval'], second['approval'] = {'at_ms': 2, 'seq': 20}, {'at_ms': 3, 'seq': 30}
        self.pages({0: self.page([first, second], [987, 315])})
        candidate = self.proposed_merge(self.base, source, 315)
        def inspect():
            return explain.preflight(deploy, self.config, self.repo, candidate, [315])
        report = inspect()
        self.assertEqual(report['pipeline_trailers'][1], {'commit': source, 'items': [987, 315]})
        self.assertEqual(report['items'], [315, 987])
        self.assertEqual([piece['approval']['seq'] for piece in report['verified_sources']], [20, 30])
        with self.assertRaisesRegex(deploy.Refused, 'bundle') as actual:
            deploy.admit(self.config, source)
        self.assertEqual(report['refusal'], str(actual.exception))
        second['freeze']['at_ms'] = 4
        self.pages({0: self.page([first, second], [987, 315])})
        self.assertEqual(inspect()['source_refusal'], 'The approval predates the current frozen source')
        second['freeze'].update(head_commit=self.ordinary, at_ms=1)
        self.pages({0: self.page([first, second], [987, 315])})
        self.assertIn('merge-base --is-ancestor', inspect()['source_refusal'])

    def test_315_rejects_a_predicted_predecessor_on_a_different_fork(self):
        self.git('checkout', '--detach', self.base)
        self.git('commit', '-q', '--allow-empty', '-m', 'Current live advanced independently')
        live = self.git('rev-parse', 'HEAD')
        answer = explain.preflight(deploy, self.config, self.repo, self.ordinary, [988],
            predecessor=self.head, predecessor_tree=self.git('rev-parse', self.head + '^{tree}'))
        self.assertEqual(answer['live_commit'], live)
        self.assertEqual(answer['refusal'], 'The lookahead predecessor is not a fast-forward of current live')
        self.assertFalse((self.root / 'reads').exists())

    def test_315_malformed_pipeline_snapshot_returns_a_structured_refusal(self):
        page = self.page()
        page['facts'] = [1]
        self.pages({0: page})
        candidate = self.proposed_merge(self.base, self.head, 987)
        answer = explain.preflight(deploy, self.config, self.repo, candidate, [987])
        self.assertEqual(answer['status'], 'refused')
        self.assertEqual(answer['refusal'], 'The admission pipeline omitted its approved/unshipped facts')
        self.assertEqual(answer['snapshot_refusal'], answer['refusal'])
        self.assertIsNone(answer['pipeline_revision'])
        self.assertEqual((self.root/'cursors').read_text().splitlines(), ['0'])


    def test_315_folded_pipeline_values_stay_under_their_commit(self):
        self.git('checkout', '--detach', self.head)
        self.git('commit', '-q', '--allow-empty', '-m', 'Folded\n\nPipeline: 987\n  315')
        source = self.git('rev-parse', 'HEAD')
        self.git('checkout', '--detach', self.base)
        candidate = self.proposed_merge(self.base, source, 315)
        report = explain.preflight(deploy, self.config, self.repo, candidate, [315])
        self.assertEqual(report['pipeline_trailers'][1], {'commit': source, 'items': [987, 315]})
        self.assertEqual(report['count'], 'bundle')
        with self.assertRaisesRegex(deploy.Refused, 'bundle') as actual:
            deploy.admit(self.config, source)
        self.assertEqual(report['refusal'], str(actual.exception))


    def test_315_requires_the_actual_merge_and_its_own_planned_trailer(self):
        source = explain.preflight(deploy, self.config, self.repo, self.head, [987])
        self.assertIn('source head is insufficient', source['refusal'])
        candidate = self.proposed_merge(self.base, self.head, 282)
        wrong_item = explain.preflight(deploy, self.config, self.repo, candidate, [987])
        self.assertIn('does not name the planned Pipeline items in its own trailer', wrong_item['refusal'])
        self.assertEqual(wrong_item['items'], [282, 987])
        alternate_tree = self.git('commit-tree', self.base + '^{tree}', '-p', self.base, '-p', self.head,
                                  '-m', 'Proposed release\n\nPipeline: 987')
        wrong_tree = explain.preflight(deploy, self.config, self.repo, alternate_tree, [987])
        self.assertEqual(wrong_tree['refusal'], 'The proposed merge tree differs from its source parent tree')
        self.assertFalse((self.root / 'reads').exists())


if __name__ == '__main__':unittest.main()
