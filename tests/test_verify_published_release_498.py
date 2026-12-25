from __future__ import annotations

import gzip
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest.mock import Mock, patch
from urllib.parse import quote

from aim_next import web_build

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools' / 'landing'))
import verify_published_release as verification  # noqa: E402


class VerifyPublishedRelease(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.live = self.root / 'live'
        self.live.mkdir()
        self.git('init', '-q', '-b', 'release')
        self.git('config', 'user.name', 'Fixture')
        self.git('config', 'user.email', 'fixture@example.test')
        self.git('config', 'commit.gpgsign', 'false')
        web = self.live / 'web'
        web.mkdir()
        (web / 'index.html').write_bytes(web_build.BOOT_TAG + web_build.ENTRY)
        (web / 'boot.js').write_text('console.log("boot")\n')
        (web / 'app.mjs').write_text('export const before = true;\n')
        (web / 'aim.css').write_text('p {color: black;}\n')
        self.base = self.commit('Before release')
        self.work = self.root / 'landing'
        self.work.mkdir()
        self.config = self.root / 'config'
        self.config.mkdir()
        self.settings = {'live': str(self.live), 'work': str(self.work), 'coordinator': str(self.config),
                         'instance': str(self.root / 'instance'), 'remote': 'fixture', 'release_branch': 'release'}
        self.recorder = Mock()
        self.recorder.binding = {'instance_id': 'publication-fixture'}
        self.recorder.settings = self.settings
        self.recorder.view.side_effect = self.board
        self.records = []
        self.runner_live = True

    def git(self, *args):
        return subprocess.check_output(['git', '-C', str(self.live), *args], text=True).strip()

    def commit(self, title):
        self.git('add', '.')
        self.git('commit', '-q', '-m', title)
        return self.git('rev-parse', 'HEAD')

    def board(self, name, _args):
        if name == 'releases':
            return {'items': self.records, 'next_cursor': None}
        self.assertEqual(name, 'health')
        return {'runner': {'live': self.runner_live, 'state': 'running'}, 'release': self.records[0], 'read_ms': 42}

    def source(self, *, group=False, unrelated_carry=False):
        self.git('checkout', '-qb', 'first', self.base)
        app = self.live / 'web' / 'app.mjs'
        app.write_text('export const after = true;\n')
        digest = hashlib.sha256()
        web_build._hash_files(digest, {'app.mjs': app.read_bytes()})
        packed = {'version': 1, 'source': digest.hexdigest(),
                  'files': {'app.mjs': 'export const after = true;\n',
                            'startup-app.mjs': 'export const startup = true;\n'}}
        (self.live / 'web' / web_build.STARTUP_ARCHIVE).write_bytes(gzip.compress(json.dumps(packed).encode()))
        first = self.commit('Approved app')
        rows = [{'item': 498, 'approved_head': first}]
        source = first
        if group:
            self.git('checkout', '-qb', 'second', self.base)
            (self.live / 'web' / 'aim.css').write_text('p {color: green;}\n')
            second = self.commit('Approved stylesheet')
            carry = second
            if unrelated_carry:
                (self.live / 'extra').write_text('Outside the approved diff\n')
                carry = self.commit('Extra carry change')
            rows.append({'item': 499, 'approved_head': second})
            self.git('checkout', '-qb', 'group', first)
            self.git('merge', '-q', '--no-ff', '-m', 'Group both sources', carry)
            source = self.git('rev-parse', 'HEAD')
        self.git('checkout', '-q', 'release')
        self.git('merge', '-q', '--no-ff', '-m', 'Publish the tested tree', source)
        commit = self.git('rev-parse', 'HEAD')
        tree = self.git('rev-parse', 'HEAD^{tree}')
        items = [row['item'] for row in rows]
        folder = self.work / ('-'.join(map(str, items)) + '-land')
        evidence = folder / 'deploy'
        evidence.mkdir(parents=True)
        spec = {'release': 9, 'base': self.base, 'source': source, 'tree': tree,
                'approved_head': first, 'items': items}
        if group:
            spec['source_piece_ids'] = ['piece-a', 'piece-b']
            group_sources = [{'number': row['item'], 'frozen_head': row['approved_head'], 'carry': head}
                             for row, head in zip(rows, [first, carry])]
            self.write(folder / 'GROUP-PREMERGE.json', {'comparison': {'sources': group_sources}})
        self.write(folder / 'SPEC.json', spec)
        self.write(folder / 'TRAIN.json', {'merge_commit': commit, 'merged_tree': tree, 'items': rows})
        self.write(folder / 'DEPLOY-START.json', dict(spec, merge=commit))
        deployed_at = '2026-12-06T10:00:00Z'
        self.write(evidence / '10-verify.json', {'root_status': 200, 'cli_exit': 0, 'server_alive': True,
                                                  'runner_alive': True, 'deployed_at': deployed_at})
        self.records = [{'release': 9, 'source': 'deploy', 'commit': commit, 'items': items,
                         'previous': self.base, 'evidence': str(evidence), 'deployed_at': deployed_at}]
        return folder

    def write(self, path, data):
        path.write_text(json.dumps(data), encoding='utf-8')

    def serve(self):
        build = web_build.load(self.live / 'web')
        prefix = '/b/' + build.stamp + '/'
        responses = {'/': build.index, '/api/build': json.dumps({'build': build.stamp}).encode()}
        for name in build.files.keys() | build.startup_modules.keys():
            content = build.asset(prefix + name)
            if content is not None:
                responses[quote(prefix + name)] = content

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                payload = responses.get(self.path)
                self.send_response(200 if payload is not None else 404)
                self.end_headers()
                if payload is not None:
                    self.wfile.write(payload)

            def log_message(self, *_args):
                pass

        server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.write(self.config / 'deploy-trains.json',
                   dict(self.settings, port=server.server_port))
        return prefix, responses

    def verify(self, folder, **options):
        remote = self.records[0]['commit'] + '\trefs/heads/release\n'
        with patch.object(verification, 'Recorder', return_value=self.recorder), \
                patch.object(verification, 'read_command', return_value=remote):
            return verification.verify(self.settings, folder, 498, 9, **options)

    def single_conflict(self, *, reversed_parents=False):
        css = self.live / 'web' / 'aim.css'
        self.git('checkout', '-qb', 'frozen', self.base)
        css.write_text('p {color: green;}\n')
        original = self.commit('Frozen stylesheet')
        self.git('checkout', '-q', 'release')
        css.write_text('p {color: blue;}\n')
        base = self.commit('Previous release')
        css.write_text('p {color: blue; background: green;}\n')
        self.git('add', '.')
        tree = self.git('write-tree')
        parents = [base, original] if reversed_parents else [original, base]
        carry = self.git('commit-tree', tree, '-p', parents[0], '-p', parents[1], '-m', 'Reviewed carry')
        candidate = self.git('commit-tree', tree, '-p', base, '-p', carry, '-m', 'Compared candidate')
        release = self.git('commit-tree', tree, '-p', base, '-p', carry, '-m', 'Release')
        self.git('reset', '--hard', release)

        folder = self.work / '498-land'
        deploy = folder / 'deploy'
        node = folder / 'attempts' / 'run' / 'node-suite-tap'
        deploy.mkdir(parents=True)
        node.mkdir(parents=True)
        attempt = node.parent
        (attempt / 'land.exit').write_text('0\n')
        audit = {'message_id': 'm-exact-carry', 'revision': 2}
        spec = {'items': [498], 'kind': 'ordinary', 'release': 9, 'piece': 'piece-a',
                'topic': 'topic-a', 'approved_head': original, 'review_head': original, 'review': 'm-original',
                'base': base, 'source': carry, 'carry': carry, 'tree': tree}
        self.write(folder / 'SPEC.json', spec)
        train = {'kind': 'ordinary', 'items': [{'item': 498, 'approved_head': carry, 'review': 'm-original'}],
                 'merge_commit': release, 'merged_tree': tree}
        self.write(folder / 'TRAIN.json', train)
        self.write(folder / 'DEPLOY-START.json', dict(spec, merge=release))
        deployed_at = '2026-12-06T10:00:00Z'
        self.write(deploy / '10-verify.json', {'root_status': 200, 'cli_exit': 0, 'server_alive': True,
                                              'runner_alive': True, 'deployed_at': deployed_at})
        comparison = {'status': 'passed', 'base_commit': base, 'carry_commit': carry}
        observation = {'approval': {'seq': 10, 'at_ms': 20}, 'freeze_revision': 1}
        path = dict(comparison, path='ordinary', needs_checking_again=False, candidate_commit=candidate,
                    node_comparison=comparison, observation=observation)
        offer = {'item': 498, 'status': 'ready', 'head': carry, 'base': base,
                 'audit': audit, 'message_id': 'm-offer', 'recipient': 'lander'}
        piece = {'id': spec['piece'], 'kind': 'piece', 'items': [498], 'topic': {'id': spec['topic']},
                 'freeze': {'head_commit': original, 'piece_revision': 1, 'judged': False,
                            'by': 'builder', 'at_ms': 9},
                 'stages_so_far': [{'stage_id': 'review', 'round': 1, 'entered_ms': 10,
                                    'left_outcome': 'approved', 'left_ms': 20},
                                   {'stage_id': 'review', 'round': 2, 'entered_ms': 22,
                                    'left_outcome': 'approved', 'left_ms': 24}],
                 'approval': observation['approval'], 'landing_path': path, 'landing_offer': offer}
        self.write(folder / 'ITEM-STAGE-PREMERGE.json',
                   {'instance_id': 'publication-fixture', 'workspace_id': 'first-steps',
                    'item': {'number': 498, 'piece': piece}})
        self.write(node / 'comparison.json',
                   dict(comparison, exit=0, candidate_commit=candidate, observation=observation, piece_id=spec['piece']))
        (node / 'binding.txt').write_text(f'carry /fixture/carry head {carry} tree {tree}\n'
                                         f'live /fixture/live head {base} tree {self.git("rev-parse", base + "^{tree}")}\n')
        self.settings['workspace'] = 'first-steps'
        self.records = [{'release': 9, 'source': 'deploy', 'commit': release, 'items': [498], 'previous': base,
                         'evidence': str(deploy), 'deployed_at': deployed_at, 'deployed_ms': 40,
                         'measurements': {'train': train}}]
        source_ref = {'kind': 'message', 'id': audit['message_id']}
        self.review = {'source_ref': source_ref, 'topic_id': spec['topic'], 'author_kind': 'agent', 'revision': 2,
                       'author': 'reviewer', 'sent_ms': 30,
                       'body': f'> Resolved the source conflict.\n\n(codex) ship — item 498, round 1 at {carry}\n'}
        self.frozen_review = dict(self.review, sent_ms=19, source_ref={'kind': 'message', 'id': spec['review']},
                                  body=f'(codex) ship — item 498, round 1 at {original}\n')
        self.audit_holders = [{'actor_id': 'reviewer'}]
        self.build_lanes = [{'lane': 'builder'}]

        def board(name, args):
            if name == 'source':
                if args['source_ref']['id'] == spec['review']:
                    return self.frozen_review
                self.assertEqual(args, {'source_ref': source_ref})
                return self.review
            if name == 'pipeline_clock':
                self.assertEqual(args, {'piece_id': spec['piece']})
                return {'record': {'piece_id': spec['piece'], 'lanes': self.build_lanes}}
            if name == 'role_stations':
                self.assertEqual(args, {'workspace_id': 'first-steps'})
                return {'workspace_id': 'first-steps', 'holders': self.audit_holders,
                        'stations': {'audit': list(range(len(self.audit_holders)))}}
            return self.board(name, args)

        self.recorder.view.side_effect = board
        return folder, attempt

    def test_single_conflict_verifies_exact_carry_with_its_own_audit(self):
        folder, attempt = self.single_conflict()
        self.serve()
        for selected in (attempt, Path(os.path.relpath(attempt))):
            result = self.verify(folder, attempt=selected)
            self.assertEqual(result['items'], [498])
            self.assertEqual(result['tree'], self.git('rev-parse', 'HEAD^{tree}'))
        symlink = attempt.with_name('another-attempt')
        symlink.symlink_to(attempt)
        with self.assertRaisesRegex(verification.Refused, 'must belong to this landing attempt'):
            self.verify(folder, attempt=symlink)
        self.audit_holders.clear()
        self.assertEqual(self.verify(folder, attempt=attempt)['items'], [498])
        self.frozen_review['edited_ms'] = 23
        with self.assertRaisesRegex(verification.Refused, 'independent Audit verdict'):
            self.verify(folder, attempt=attempt)

    def test_single_conflict_refuses_changed_approval_comparison_or_binding(self):
        folder, attempt = self.single_conflict()
        stage = folder / 'ITEM-STAGE-PREMERGE.json'
        spec = json.loads((folder / 'SPEC.json').read_text())
        for key, value in [('revision', 3), ('topic_id', 'other-topic'),
                           ('body', self.review['body'].replace(' ship ', ' hold ')),
                           ('body', self.review['body'].replace(spec['source'], spec['approved_head']))]:
            with self.subTest(key=key), patch.dict(self.review, {key: value}):
                with self.assertRaisesRegex(verification.Refused, 'needs Audit approval'):
                    self.verify(folder, attempt=attempt)
        for key, value in [('author', 'builder'), ('author', 'other-agent'), ('sent_ms', 41),
                           ('body', self.review['body'].replace('round 1', 'round 2'))]:
            with self.subTest(key=key, value=value), patch.dict(self.review, {key: value}):
                with self.assertRaisesRegex(verification.Refused, 'independent Audit verdict'):
                    self.verify(folder, attempt=attempt)
        with patch.object(self, 'build_lanes', [{'lane': 'reviewer'}]):
            with self.assertRaisesRegex(verification.Refused, 'independent Audit verdict'):
                self.verify(folder, attempt=attempt)

        for path, replace, error in [
            (stage, lambda body: body.replace('m-exact-carry', ''), 'needs Audit approval'),
            (stage, lambda body: body.replace('publication-fixture', 'different-instance'), 'pre-merge receipt'),
            (attempt / 'node-suite-tap' / 'comparison.json',
             lambda body: body.replace('passed', 'failed'), 'no passing comparison for the offered candidate'),
            (attempt / 'node-suite-tap' / 'binding.txt',
             lambda body: body.replace(self.git('rev-parse', 'HEAD^{tree}'), '0' * 40), 'compared Git trees'),
            (folder / 'DEPLOY-START.json',
             lambda body: body.replace(self.git('rev-parse', 'HEAD^{tree}'), '0' * 40), 'receipts disagree'),
        ]:
            with self.subTest(path=path.name):
                saved = path.read_text()
                changed = replace(saved)
                self.assertNotEqual(changed, saved)
                path.write_text(changed)
                try:
                    with self.assertRaisesRegex(verification.Refused, error):
                        self.verify(folder, attempt=attempt)
                finally:
                    path.write_text(saved)
        self.serve()
        self.assertEqual(self.verify(folder, attempt=attempt)['items'], [498])

    def test_single_conflict_refuses_carry_with_wrong_parent_order(self):
        folder, attempt = self.single_conflict(reversed_parents=True)
        with self.assertRaisesRegex(verification.Refused, 'needs Audit approval'):
            self.verify(folder, attempt=attempt)

    def test_group_checks_both_approved_carries_and_every_served_asset(self):
        folder = self.source(group=True)
        prefix, responses = self.serve()
        receipt = self.verify(folder)
        self.assertEqual(receipt['items'], [498, 499])
        self.assertEqual(len(receipt['approved_heads']), 2)
        self.assertEqual(receipt['runtime']['served_assets']['startup-app.mjs'],
                         hashlib.sha256(responses[prefix + 'startup-app.mjs']).hexdigest())
        self.assertEqual(receipt['runtime']['build']['startup_modules'], 2)
        responses[prefix + 'startup-app.mjs'] = b'broken asset'
        with self.assertRaisesRegex(verification.Refused, 'startup-app.mjs differs'):
            self.verify(folder)

    def test_group_refuses_an_unapproved_change_in_one_carry(self):
        folder = self.source(group=True, unrelated_carry=True)
        with self.assertRaisesRegex(verification.Refused, 'carry for item 499 differs'):
            self.verify(folder)

    def test_group_conflict_needs_approval_of_the_recorded_carry(self):
        css = self.live / 'web' / 'aim.css'
        self.git('checkout', '-qb', 'frozen', self.base)
        css.write_text('p {color: green;}\n')
        frozen = self.commit('Approved stylesheet')
        self.git('checkout', '-q', 'release')
        css.write_text('p {color: blue;}\n')
        base = self.commit('Previous release')
        css.write_text('p {color: blue; background: green;}\n')
        self.commit('Resolved stylesheet')
        carry = self.git('commit-tree', 'HEAD^{tree}', '-p', frozen, '-p', base, '-m', 'Carry the stylesheet')
        self.git('checkout', '-qb', 'second', base)
        (self.live / 'note.txt').write_text('Approved guide\n')
        second = self.commit('Approved guide')
        self.git('checkout', '--detach', '-q', carry)
        self.git('merge', '-q', '--no-ff', '-m', 'Group both carries', second)
        source, tree = self.git('rev-parse', 'HEAD'), self.git('rev-parse', 'HEAD^{tree}')
        review_id = 'm-carry-review'
        rows = [{'item': 498, 'approved_head': frozen, 'review': review_id},
                {'item': 499, 'approved_head': second, 'review': 'm-guide-review'}]
        sources = [{'number': 498, 'frozen_head': frozen, 'carry': carry,
                    'audit': {'message_id': review_id, 'revision': 2}},
                   {'number': 499, 'frozen_head': second, 'carry': second}]
        spec = {'base': base, 'source': source, 'tree': tree, 'source_piece_ids': ['a', 'b']}
        record = {'measurements': {'train': {'kind': 'ordinary', 'group_head': source, 'items': rows}}}
        comparison = {'status': 'passed', 'base_commit': base, 'candidate_commit': source,
                      'tree': tree, 'sources': sources}
        digest = hashlib.sha256(verification._json_bytes(comparison)).hexdigest()
        packet = {'comparison': comparison, 'offer': {'comparison_sha256': digest}}
        self.write(self.work / 'GROUP-PREMERGE.json', packet)
        review = {'author_kind': 'agent', 'revision': 2,
                  'body': f'> Reviewed the carry.\n\n(codex) ship — item 498, round 1 at {carry}\n'}
        recorded_review = Mock()
        recorded_review.view.return_value = review

        verification.check_approved_tree(self.live, self.work, spec, rows, frozen, recorded_review, record)
        recorded_review.view.assert_called_once_with('source', {'source_ref': {'kind': 'message', 'id': review_id}})
        review['revision'] = 3
        with self.assertRaisesRegex(verification.Refused, 'needs Audit approval of its exact carry'):
            verification.check_approved_tree(self.live, self.work, spec, rows, frozen, recorded_review, record)
        sources[0]['audit']['revision'] = 3
        self.write(self.work / 'GROUP-PREMERGE.json', packet)
        with self.assertRaisesRegex(verification.Refused, 'saved group comparison no longer matches'):
            verification.check_approved_tree(self.live, self.work, spec, rows, frozen, recorded_review, record)
        sources[0]['audit']['revision'] = 2
        self.write(self.work / 'GROUP-PREMERGE.json', packet)
        review['revision'] = 2
        review['body'] = f'(codex) ship — item 498, round 1 at {frozen}\n'
        with self.assertRaisesRegex(verification.Refused, 'needs Audit approval of its exact carry'):
            verification.check_approved_tree(self.live, self.work, spec, rows, frozen, recorded_review, record)

    def test_historical_retry_uses_the_original_runner_receipt(self):
        folder = self.source()
        (self.live / 'next').write_text('Later release\n')
        now = self.commit('Later verified release')
        self.records.insert(0, {'release': 10, 'source': 'deploy', 'commit': now, 'items': [510]})
        result = self.verify(folder)
        self.assertEqual(result['runtime']['observed'], 'original deployment')
        self.assertEqual(self.recorder.view.call_count, 1)


if __name__ == '__main__':
    unittest.main()
