from __future__ import annotations

import gzip
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest.mock import Mock, patch
from urllib.parse import quote
import zipfile

from aim_next import web_build

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO / 'tools' / 'landing'))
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
        for package, module in [('aim_next', 'web_build.py'), ('tools', 'steps_for.py')]:
            (self.live / package).mkdir()
            (self.live / package / '__init__.py').touch()
            shutil.copyfile(REPO / package / module, self.live / package / module)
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

    def serve(self, build=None):
        if build is None:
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
        # Force the already-imported kit to reject this graph, as the old 8 MiB loader did.
        with patch.object(web_build, 'STARTUP_ARCHIVE_LIMIT', 1):
            self.assertFalse(web_build.load(self.live / 'web').startup_modules)
            receipt = self.verify(folder)
            self.assertIs(sys.modules['aim_next.web_build'], web_build)
        self.assertEqual(receipt['release'], 9)
        self.assertEqual(receipt['instance_id'], 'publication-fixture')
        self.assertEqual(receipt['commit'], self.records[0]['commit'])
        self.assertEqual(receipt['runtime']['observed'], 'live')
        self.assertEqual(receipt['items'], [498, 499])
        self.assertEqual(len(receipt['approved_heads']), 2)
        self.assertEqual(receipt['runtime']['served_assets']['startup-app.mjs'],
                         hashlib.sha256(responses[prefix + 'startup-app.mjs']).hexdigest())
        self.assertEqual(receipt['runtime']['build']['startup_modules'], 2)
        responses[prefix + 'startup-app.mjs'] = b'broken asset'
        with self.assertRaisesRegex(verification.Refused, 'startup-app.mjs differs'):
            self.verify(folder)

    def test_missing_released_loader_or_dependency_never_falls_back_to_the_kit(self):
        for relative in ('aim_next/web_build.py', 'tools/steps_for.py'):
            with self.subTest(relative=relative):
                path = self.live / relative
                path.unlink()
                with self.assertRaisesRegex(verification.Refused, 'Cannot load the released web build'):
                    verification.released_build(self.live)
                self.git('restore', relative)

    def test_released_loader_cannot_link_back_to_the_kit(self):
        path = self.live / 'aim_next/web_build.py'
        path.unlink()
        path.symlink_to(web_build.__file__)
        with self.assertRaisesRegex(verification.Refused, 'loader must be in the released checkout'):
            verification.released_build(self.live)

    def test_preloaded_older_kit_checks_release_1212(self):
        kit = self.root / 'older-kit'
        self.git('rm', '-qr', 'aim_next', 'tools', 'web')
        for destination, commit, paths in (
                (kit, 'd8b2c20773e68373366a261b4e91b55beb2a0625', ['aim_next', 'tools']),
                (self.live, '0b08e9b742a553d755fd93345e5f01822a1b1fc1',
                 ['aim_next', 'tools/__init__.py', 'tools/steps_for.py', 'web'])):
            archive = subprocess.check_output(['git', 'archive', '--format=zip', commit, *paths], cwd=REPO)
            with zipfile.ZipFile(io.BytesIO(archive)) as files:
                files.extractall(destination)
        # Only the verifier changes in the old kit. The server uses the archived release.
        shutil.copyfile(verification.__file__, kit / 'tools/landing/verify_published_release.py')
        loader = self.live / 'aim_next/web_build.py'
        build = runpy.run_path(str(loader))['load'](self.live / 'web')
        self.assertEqual(build.stamp, 'd1f7a3e8635d565d8c58')
        prefix, responses = self.serve(build)
        head = self.commit('Release 1212 fixture')

        def verify_older_kit():
            result = subprocess.run([sys.executable, '-I', '-B', str(REPO / 'tests/fixtures/publication_1853.py'),
                                     str(kit), str(self.config / 'deploy-trains.json'), head],
                                    capture_output=True, text=True, timeout=90)
            self.assertEqual(result.returncode, 0, result.stderr)
            return json.loads(result.stdout)

        proof = verify_older_kit()
        self.assertEqual(proof['kit_loader'], str(kit / 'aim_next/web_build.py'))
        self.assertEqual((proof['kit_stamp'], proof['kit_modules']), ('59c4883d96bf4b4d39d7', 0))
        self.assertNotIn('refusal', proof)
        self.assertEqual(proof['released_loader'], str(loader))
        runtime = proof['runtime']
        self.assertEqual(runtime['build'], {'stamp': build.stamp, 'entry': prefix + 'app.mjs', 'startup_modules': 443})
        self.assertEqual(len(runtime['served_assets']), 514)
        self.assertIn('startup-app.mjs', runtime['served_assets'])
        self.assertEqual(runtime['served_assets'], {
            name: hashlib.sha256(responses[quote(prefix + name)]).hexdigest()
            for name in build.files.keys() | build.startup_modules.keys() if name != 'index.html'})

        original = responses[prefix + 'startup-app.mjs']
        responses[prefix + 'startup-app.mjs'] = bytes([original[0] ^ 1]) + original[1:]
        self.assertIn('startup-app.mjs differs', verify_older_kit()['refusal'])
        responses[prefix + 'startup-app.mjs'] = original
        responses['/api/build'] = json.dumps({'build': proof['kit_stamp']}).encode()
        self.assertIn('build stamp differs', verify_older_kit()['refusal'])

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
        (self.live / 'aim_next/web_build.py').unlink()
        (self.live / 'next').write_text('Later release\n')
        now = self.commit('Later verified release')
        self.records.insert(0, {'release': 10, 'source': 'deploy', 'commit': now, 'items': [510]})
        result = self.verify(folder)
        self.assertEqual(result['runtime']['observed'], 'original deployment')
        self.assertEqual(self.recorder.view.call_count, 1)


if __name__ == '__main__':
    unittest.main()
