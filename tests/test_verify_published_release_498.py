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
        self.messages = {}
        self.runner_live = True

    def git(self, *args):
        return subprocess.check_output(['git', '-C', str(self.live), *args], text=True).strip()

    def commit(self, title):
        self.git('add', '.')
        self.git('commit', '-q', '-m', title)
        return self.git('rev-parse', 'HEAD')

    def board(self, name, args):
        if name == 'releases':
            return {'items': self.records, 'next_cursor': None}
        if name == 'source':
            return self.messages[args['source_ref']['id']]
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

    def resolved_single(self):
        app = self.live / 'web' / 'app.mjs'
        archive = self.live / 'web' / web_build.STARTUP_ARCHIVE
        archive.write_bytes(b'\x00prior archive')
        fork = self.commit('Start both source branches')
        self.git('checkout', '-qb', 'frozen', fork)
        app.write_text('export const answerFeedback = true;\n')
        archive.write_bytes(b'\x00frozen archive')
        frozen = self.commit('Frozen answer feedback')
        self.git('checkout', '-q', 'release')
        app.write_text('export const payloadShipment = true;\n')
        archive.write_bytes(b'\x00predecessor archive')
        base = self.commit('Verified predecessor')
        app.write_text('export const answerFeedback = true, payloadShipment = true;\n')
        archive.write_bytes(b'\x00regenerated archive')
        self.commit('Resolve the text and archive conflicts')
        tree = self.git('rev-parse', 'HEAD^{tree}')
        carry = self.git('commit-tree', tree, '-p', frozen, '-p', base, '-m', 'Reviewed carry')
        self.git('reset', '--hard', base)
        self.git('merge', '-q', '--no-ff', '-m', 'Publish the reviewed carry', carry)
        merge = self.git('rev-parse', 'HEAD')

        folder = self.work / '498-land'
        evidence = folder / 'deploy'
        evidence.mkdir(parents=True)
        spec = {'release': 9, 'items': [498], 'kind': 'ordinary', 'topic': 'topic', 'piece': 'piece',
                'base': base, 'source': carry, 'carry': carry, 'tree': tree,
                'approved_head': frozen, 'review_head': frozen, 'review': 'm-frozen',
                'carry_review': {'message_id': 'm-carry', 'revision': 2, 'carry': carry,
                                 'frozen_head': frozen, 'base': base, 'tree': tree}}
        train = {'kind': 'ordinary', 'merge_commit': merge, 'merged_tree': tree,
                 'items': [{'item': 498, 'approved_head': carry, 'review': 'm-frozen'}]}
        premerge = {'instance_id': self.recorder.binding['instance_id'], 'item': {'number': 498, 'piece': {
            'id': 'piece', 'items': [498], 'topic': {'id': 'topic'}, 'freeze': {'head_commit': frozen},
            'landing_offer': {'status': 'ready', 'item': 498, 'head': carry, 'base': base,
                              'audit': {'message_id': 'm-frozen', 'revision': 1}}}}}
        self.write(folder / 'SPEC.json', spec)
        self.write(folder / 'TRAIN.json', train)
        self.write(folder / 'ITEM-STAGE-PREMERGE.json', premerge)
        self.write(folder / 'DEPLOY-START.json', dict(spec, merge=merge))
        deployed_at = '2026-12-06T10:00:00Z'
        self.write(evidence / '10-verify.json', {'root_status': 200, 'cli_exit': 0, 'server_alive': True,
                                                  'runner_alive': True, 'deployed_at': deployed_at})
        self.records = [{'release': 9, 'source': 'deploy', 'commit': merge, 'items': [498],
                         'previous': base, 'evidence': str(evidence), 'deployed_at': deployed_at, 'deployed_ms': 4000,
                         'measurements': {'train': train}}]
        for message_id, revision, body in (
                ('m-frozen', 1, f'(codex) ship — item 498, round 2 at {frozen}'),
                ('m-carry', 2, f'> Please review the resolution.\n\n'
                 f'Approved the exact carry resolution for item 498, answer feedback, at `{carry}`, '
                 f'tree `{tree}`, on verified Release 8.')):
            self.messages[message_id] = {
                'source_ref': {'kind': 'message', 'id': message_id}, 'topic_id': 'topic',
                'author': 'auditor', 'author_kind': 'agent', 'revision': revision, 'body': body,
                'sent_ms': 2000, 'edited_ms': 3000 if revision == 2 else None,
            }
        (self.live / 'next').write_text('Later release\n')
        self.records.insert(0, {'release': 10, 'source': 'deploy', 'commit': self.commit('Later release'),
                                'items': [510]})
        return folder, spec, premerge

    def test_single_reviewed_text_and_archive_resolution_verifies_the_published_tree(self):
        folder, spec, _ = self.resolved_single()
        receipt = self.verify(folder)
        self.assertEqual(receipt['tree'], spec['tree'])
        self.assertEqual(receipt['carry_review'], spec['carry_review'])
        self.assertEqual(receipt['runtime']['observed'], 'original deployment')

    def test_single_premerge_offer_can_already_bind_the_exact_carry_review(self):
        folder, spec, _ = self.resolved_single()
        spec.pop('carry_review')
        spec.pop('kind')
        self.write(folder / 'SPEC.json', spec)
        self.messages['m-frozen']['body'] = f"(codex) ship — item 498, round 2 at {spec['source']}"
        receipt = self.verify(folder)
        self.assertEqual(receipt['carry_review'], {
            'message_id': 'm-frozen', 'revision': 1, 'carry': spec['source'],
            'frozen_head': spec['approved_head'], 'base': spec['base'], 'tree': spec['tree'],
        })

    def test_single_retried_merge_uses_its_newer_premerge_review_revision(self):
        folder, spec, latest = self.resolved_single()
        original = self.messages['m-frozen']
        original.update(revision=2, edited_ms=3000)
        with self.assertRaisesRegex(verification.Refused, 'needs Audit approval of its exact carry'):
            self.verify(folder)
        latest['item']['piece']['landing_offer']['audit']['revision'] = 2
        self.write(folder / 'ITEM-STAGE-PRERETRY.json', latest)
        self.assertEqual(self.verify(folder)['carry_review'], spec['carry_review'])

    def test_single_publication_uses_the_snapshot_recorded_for_the_successful_merge(self):
        folder, spec, stale = self.resolved_single()
        premerge = folder / 'ITEM-STAGE-PREMERGE.json'
        start_path = folder / 'DEPLOY-START.json'
        start = json.loads(start_path.read_text())
        start['review_snapshot'] = {
            'file': premerge.name, 'sha256': hashlib.sha256(premerge.read_bytes()).hexdigest(),
        }
        self.write(start_path, start)
        stale['item']['piece']['landing_offer']['audit']['revision'] = 2
        self.write(folder / 'ITEM-STAGE-PRERETRY.json', stale)

        self.assertEqual(self.verify(folder)['carry_review'], spec['carry_review'])

        premerge.write_bytes(premerge.read_bytes() + b' ')
        with self.assertRaisesRegex(verification.Refused, 'needs Audit approval of its exact carry'):
            self.verify(folder)

    def test_single_resolution_refuses_missing_or_mismatched_exact_review(self):
        folder, spec, premerge = self.resolved_single()
        carry_review = spec['carry_review']
        for field, replacement in (
                ('revision', 3), ('frozen_head', spec['base']), ('base', spec['approved_head']),
                ('tree', '1' * 40), ('carry', spec['base']), ('message_id', 'm-frozen')):
            with self.subTest(field=field):
                changed = dict(spec, carry_review=dict(carry_review, **{field: replacement}))
                self.write(folder / 'SPEC.json', changed)
                with self.assertRaisesRegex(verification.Refused, 'needs Audit approval of its exact carry'):
                    self.verify(folder)
        without_review = {name: value for name, value in spec.items() if name != 'carry_review'}
        self.write(folder / 'SPEC.json', without_review)
        with self.assertRaisesRegex(verification.Refused, 'needs Audit approval of its exact carry'):
            self.verify(folder)
        self.write(folder / 'SPEC.json', spec)
        review = self.messages['m-carry']
        for field, replacement in (('author', 'builder'), ('topic_id', 'another-topic'), ('whisper', True),
                                   ('withdrawal', {'kind': 'withdrawn'}),
                                   ('edited_ms', 4001),
                                   ('body', review['body'].replace(spec['tree'], '1' * 40))):
            with self.subTest(review=field):
                self.messages['m-carry'] = dict(review, **{field: replacement})
                with self.assertRaisesRegex(verification.Refused, 'needs Audit approval of its exact carry'):
                    self.verify(folder)
        self.messages['m-carry'] = dict(review, sent_ms=4001, revision=1, edited_ms=None)
        self.write(folder / 'SPEC.json', dict(spec, carry_review=dict(carry_review, revision=1)))
        with self.assertRaisesRegex(verification.Refused, 'needs Audit approval of its exact carry'):
            self.verify(folder)
        self.write(folder / 'SPEC.json', spec)
        self.messages['m-carry'] = review
        self.messages['m-frozen']['revision'] = 2
        with self.assertRaisesRegex(verification.Refused, 'needs Audit approval of its exact carry'):
            self.verify(folder)
        self.messages['m-frozen']['revision'] = 1
        changed_train = dict(self.records[1]['measurements']['train'], merged_tree='1' * 40)
        self.records[1]['measurements']['train'] = changed_train
        with self.assertRaisesRegex(verification.Refused, 'needs Audit approval of its exact carry'):
            self.verify(folder)
        self.records[1]['measurements']['train'] = json.loads((folder / 'TRAIN.json').read_text())
        premerge['item']['piece']['landing_offer']['base'] = spec['approved_head']
        self.write(folder / 'ITEM-STAGE-PREMERGE.json', premerge)
        with self.assertRaisesRegex(verification.Refused, 'needs Audit approval of its exact carry'):
            self.verify(folder)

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
