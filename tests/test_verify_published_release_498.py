from __future__ import annotations

import gzip
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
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
from release_group import verify_compared_carry  # noqa: E402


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

    def verify(self, folder):
        remote = self.records[0]['commit'] + '\trefs/heads/release\n'
        with patch.object(verification, 'Recorder', return_value=self.recorder), \
                patch.object(verification, 'read_command', return_value=remote):
            return verification.verify(self.settings, folder, 498, 9)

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

    def resolved_group(self):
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
        spec = {'base': base, 'source': source, 'tree': tree, 'source_piece_ids': ['a', 'b'], 'wt': str(self.live)}
        return spec, frozen, carry, second

    def test_group_conflict_needs_approval_of_the_recorded_carry(self):
        spec, frozen, carry, second = self.resolved_group()
        review_id = 'm-carry-review'
        rows = [{'item': 498, 'approved_head': frozen, 'review': review_id},
                {'item': 499, 'approved_head': second, 'review': 'm-guide-review'}]
        sources = [{'number': 498, 'frozen_head': frozen, 'carry': carry,
                    'audit': {'message_id': review_id, 'revision': 2}},
                   {'number': 499, 'frozen_head': second, 'carry': second}]
        record = {'measurements': {'train': {'kind': 'ordinary', 'group_head': spec['source'], 'items': rows}}}
        comparison = {'status': 'passed', 'base_commit': spec['base'], 'candidate_commit': spec['source'],
                      'tree': spec['tree'], 'sources': sources}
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

    def reviewed_group_packet(self, spec, frozen, carry, second):
        original = {'message_id': 'm-original-audit', 'revision': 1}
        approval = {'message_id': 'm-resolution-audit', 'revision': 2}
        rows = [{'item': 498, 'approved_head': frozen, 'review': original['message_id']},
                {'item': 499, 'approved_head': second, 'review': 'm-guide-review'}]
        sources = [{'number': 498, 'piece_id': 'a', 'frozen_head': frozen, 'carry': carry, 'base': spec['base'],
                    'audit': original},
                   {'number': 499, 'frozen_head': second, 'carry': second, 'base': spec['base']}]
        comparison = {'status': 'passed', 'base_commit': spec['base'], 'candidate_commit': spec['source'],
                      'tree': spec['tree'], 'sources': sources}
        proof = dict(approval, item=498, carry=carry, base=spec['base'], tree=self.git('rev-parse', carry + '^{tree}'))
        return rows, comparison, proof

    def seal_comparison(self, comparison):
        digest = hashlib.sha256(verification._json_bytes(comparison)).hexdigest()
        self.write(self.work / 'GROUP-PREMERGE.json', {'comparison': comparison, 'offer': {'comparison_sha256': digest}})

    def test_premerge_requires_the_separate_audit_and_its_exact_binding(self):
        spec, frozen, carry, second = self.resolved_group()
        _, comparison, proof = self.reviewed_group_packet(spec, frozen, carry, second)
        with self.assertRaisesRegex(verification.Refused, 'needs Audit approval of its exact carry'):
            verify_compared_carry(spec, comparison)
        comparison['sources'][0]['carry_audit'] = {'message_id': proof['message_id'], 'revision': proof['revision']}
        with self.assertRaisesRegex(verification.Refused, 'sealed group comparison'):
            verify_compared_carry(spec, comparison)
        comparison['carry_audits'] = [proof]
        verify_compared_carry(spec, comparison)
        for field, wrong in (('carry', second), ('base', self.base),
                             ('tree', spec['tree']), ('revision', proof['revision'] + 1)):
            with self.subTest(field=field):
                comparison['carry_audits'] = [dict(proof, **{field: wrong})]
                with self.assertRaisesRegex(verification.Refused, 'sealed group comparison'):
                    verify_compared_carry(spec, comparison)

    def test_publication_reads_the_separate_carry_verdict_from_the_train(self):
        spec, frozen, carry, second = self.resolved_group()
        rows, comparison, proof = self.reviewed_group_packet(spec, frozen, carry, second)
        comparison['sources'][0]['carry_audit'] = {'message_id': proof['message_id'], 'revision': proof['revision']}
        comparison['carry_audits'] = [proof]
        self.seal_comparison(comparison)
        train = {'kind': 'ordinary', 'group_head': spec['source'], 'items': rows, 'carry_audits': [proof]}
        record = {'measurements': {'train': train}}
        reviewer = Mock()
        reviewer.view.return_value = {'revision': 2, 'author_kind': 'agent',
                                      'body': f'(codex) ship — item 498, round 1 at {carry}'}
        verified = verification.check_approved_tree(self.live, self.work, spec, rows, frozen, reviewer, record)
        self.assertEqual(verified['carry_audits'], [proof])
        reviewer.view.assert_called_once_with('source', {'source_ref': {'kind': 'message', 'id': proof['message_id']}})
        train.pop('carry_audits')
        with self.assertRaisesRegex(verification.Refused, 'train and group comparison disagree'):
            verification.check_approved_tree(self.live, self.work, spec, rows, frozen, reviewer, record)
        train['carry_audits'] = [proof]
        reviewer.view.return_value['revision'] = 3
        with self.assertRaisesRegex(verification.Refused, 'needs Audit approval of its exact carry'):
            verification.check_approved_tree(self.live, self.work, spec, rows, frozen, reviewer, record)

    def test_recovery_keeps_the_original_receipts_and_requires_a_bound_public_recheck(self):
        spec, frozen, carry, second = self.resolved_group()
        rows, comparison, proof = self.reviewed_group_packet(spec, frozen, carry, second)
        self.seal_comparison(comparison)
        train = {'kind': 'ordinary', 'group_head': spec['source'], 'items': rows}
        train_path = self.work / 'TRAIN.json'
        packet_path = self.work / 'GROUP-PREMERGE.json'
        self.write(train_path, train)
        originals = {path: path.read_bytes() for path in (train_path, packet_path)}
        record = {'release': 9, 'commit': 'c' * 40, 'measurements': {'train': train}}
        recovery = {'release': record['release'], 'commit': record['commit'], 'carry_audits': [proof],
                    'train_sha256': hashlib.sha256(originals[train_path]).hexdigest(),
                    'premerge_sha256': hashlib.sha256(originals[packet_path]).hexdigest()}
        self.write(self.work / 'CARRY-AUDIT-RECOVERY.json', recovery)
        line = 'Publication recovery 9 %s %s %s' % (record['commit'], recovery['premerge_sha256'], recovery['train_sha256'])
        public = {'author_kind': 'agent', 'author': 'audit', 'topic_id': 't-build'}
        original = dict(public, revision=1, body=f'(codex) ship — item 498, round 1 at {frozen}')
        resolution = dict(public, revision=2, body=f'(codex) ship — item 498, round 1 at {carry}\n\n{line}')
        reviewer = Mock(settings={'workspace': 'work'}, binding={'actor_id': 'landing'})

        def read(name, args):
            if name == 'role_stations':
                return {'holders': [{'actor_id': 'audit'}], 'stations': {'audit': [0]}}
            if name == 'pipeline_clock':
                return {'record': {'lane': 'builder'}}
            if name == 'pipeline_landing_path':
                return {'freeze': {'by': 'builder', 'head_commit': frozen}}
            return original if args['source_ref']['id'] == rows[0]['review'] else resolution

        reviewer.view.side_effect = read
        result = verification.check_approved_tree(self.live, self.work, spec, rows, frozen, reviewer, record)
        self.assertEqual(result['carry_audit_recovery'], recovery)
        for path, raw in originals.items():
            self.assertEqual(path.read_bytes(), raw)
        resolution['body'] = f'(codex) ship — item 498, round 1 at {carry}'
        with self.assertRaisesRegex(verification.Refused, 'independent current Audit for publication recovery'):
            verification.check_approved_tree(self.live, self.work, spec, rows, frozen, reviewer, record)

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
