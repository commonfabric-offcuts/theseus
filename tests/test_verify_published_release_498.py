from __future__ import annotations

from copy import deepcopy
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
from served_modules import page_imports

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
        imports = page_imports(build.index, build.stamp)
        responses = {'/': build.index, '/api/build': json.dumps({'build': build.stamp}).encode()}
        for name in build.files.keys() | build.startup_modules.keys():
            path = imports.get('/' + name, '/b/' + build.stamp + '/' + name)
            content = build.asset(path)
            if content is not None:
                responses[quote(path)] = content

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
        return imports, responses

    def verify(self, folder):
        remote = self.records[0]['commit'] + '\trefs/heads/release\n'
        with patch.object(verification, 'Recorder', return_value=self.recorder), \
                patch.object(verification, 'read_command', return_value=remote):
            return verification.verify(self.settings, folder, 498, 9)

    def test_group_checks_both_approved_carries_and_every_served_asset(self):
        folder = self.source(group=True)
        imports, responses = self.serve()
        receipt = self.verify(folder)
        self.assertEqual(receipt['items'], [498, 499])
        self.assertEqual(len(receipt['approved_heads']), 2)
        self.assertEqual(receipt['runtime']['served_assets']['startup-app.mjs'],
                         hashlib.sha256(responses[imports['/startup-app.mjs']]).hexdigest())
        self.assertEqual(receipt['runtime']['build']['startup_modules'], 2)
        responses[imports['/startup-app.mjs']] = b'broken asset'
        with self.assertRaisesRegex(verification.Refused, 'startup-app.mjs differs'):
            self.verify(folder)

    def test_wrong_map_is_refused_even_when_the_entry_and_stamp_match(self):
        folder = self.source(group=True)
        imports, responses = self.serve()
        path = imports['/startup-app.mjs'].encode()
        self.assertIn(path, responses['/'])
        responses['/'] = responses['/'].replace(path, b'/c/unrelated.0123456789ab.mjs', 1)
        with self.assertRaisesRegex(verification.Refused, 'import map differs'):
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

    def single_carry(self, *, clean=False, reverse_carry=False, reverse_release=False, ordinary=False, extra=False):
        # Release 1221 shape: first merge Live into the reviewed head, then
        # publish that carry on Live. Only the latter is the release commit.
        folder = self.source()
        spec = json.loads((folder / 'SPEC.json').read_text())
        frozen = spec['approved_head']
        self.git('checkout', '-q', '--detach', self.base)
        if not clean:
            (self.live / 'web' / 'app.mjs').write_text('export const live = true;\n')
        (self.live / 'live.txt').write_text('Live change\n')
        base = self.commit('Live predecessor')
        self.git('checkout', '-q', '--detach', frozen)
        (self.live / 'live.txt').write_text('Live change\n')
        if extra:
            (self.live / 'extra').write_text('Not in either parent\n')
        self.git('add', '.')
        tree = self.git('write-tree')
        left, right = (base, frozen) if reverse_carry else (frozen, base)
        carry = self.git('commit-tree', tree, '-p', left, '-p', right, '-m', 'Carry on Live')
        left, right = (carry, base) if reverse_release else (base, carry)
        merge = self.git('commit-tree', tree, '-p', left, '-p', right, '-m', 'Publish carry')
        self.git('checkout', '-q', '--detach', merge)
        audit = 'm-' + 'a' * 32
        original_review = 'm-' + 'b' * 32
        judgment = None if ordinary else {'audit': audit, 'producer_runs': [1], 'verdict_checks': [2]}
        kind = 'ordinary' if ordinary else 'judged-first'
        review = f'Original in {original_review}. Resolution in {audit}.'
        spec.update(base=base, tree=tree, source=carry, carry=carry, review_head=frozen, review=review,
                    topic='topic', kind=kind, judgment=judgment)
        train = dict(merge_commit=merge, merged_tree=tree, kind=kind, judgment=judgment,
                     items=[dict(item=498, approved_head=carry, review=review)])
        self.write(folder / 'SPEC.json', spec)
        self.write(folder / 'TRAIN.json', train)
        self.write(folder / 'DEPLOY-START.json', dict(spec, merge=merge))
        self.train = dict(train, judgment='pending' if ordinary else dict(judgment, head=carry))
        self.records[0].update(commit=merge, previous=base, measurements={'train': self.train}, deployed_ms=300)
        self.recorder.settings = {'workspace': 'workspace', 'seat': 'landing'}
        self.review = dict(author='reviewer', author_kind='agent', topic_id='topic', revision=1, seq=10, sent_ms=200,
                           body=f'> Read the resolution.\n\n(codex) ship — item 498, round 2 at {carry}\n')
        self.freeze = dict(head_commit=frozen, at_ms=100, by='builder', source_piece_id='piece')
        self.round = dict(stage_id='review', round=2, left_ms=150, left_outcome='approved')
        self.later = []

        def board(name, args):
            if name == 'workspace':
                return {'workspace': {'coordinator_id': 'recipient'}}
            if name == 'role_stations':
                self.assertEqual(args, {'workspace_id': 'workspace'})
                actors = ('reviewer', 'landing', 'former', 'other', 'recipient')
                return {'holders': [{'actor_id': actor} for actor in actors],
                        'stations': {'audit': [0, 1, 2, 3, 4], 'build': [1, 4]}}
            if name == 'pipeline_clock':
                self.assertEqual(args, {'piece_id': 'piece'})
                return {'record': dict(lane='builder', lanes=[dict(lane='former')])}
            if name == 'topic_messages':
                self.assertEqual(args['topic_id'], 'topic')
                return self.later[args['cursor'] - 10] if self.later else {'items': [], 'next_cursor': None}
            if name == 'pipeline_item':
                self.assertEqual(args, {'workspace_id': 'workspace', 'number': 498})
                source = dict(id='piece', kind='piece', approval={'at_ms': 150}, stages_so_far=[self.round])
                release = dict(kind='release', commit=merge, topic={'id': 'topic'}, items=[498], freeze=self.freeze)
                return {'item': {'pieces': [source, release]}}
            if name == 'source':
                ref = args['source_ref']
                self.assertIn(ref['id'], [audit, original_review])
                if ref['id'] == original_review:
                    return dict(self.review, seq=5, body=f'(codex) ship — item 498, round 2 at {frozen}')
                return self.review
            return self.board(name, args)

        self.recorder.view.side_effect = board
        return folder, spec

    def paired_carry(self, **options):
        # Release 1289 shape. One source transferred both members to the release.
        folder, spec = self.single_carry(ordinary=True, **options)
        members = [498, 499]
        spec.update(items=members, piece='piece')
        self.records[0].update(items=members)
        self.train['items'].append(dict(self.train['items'][0], item=499))
        self.write(folder / 'SPEC.json', spec)
        self.write(folder / 'TRAIN.json', dict(self.train, judgment=None))
        merge = self.train['merge_commit']
        self.freeze.update(source_piece_version=6, judged=False, base_commit=self.base,
                           files=['web/app.mjs'], piece_revision=3)
        frozen = {k: v for k, v in self.freeze.items() if not k.startswith('source_piece_')}
        combined = dict(stage_id='wait', entered_ms=150, left_ms=250, left_outcome='combined')
        source = dict(id='piece', kind='piece', items=[], version=6, topic={'id': 'topic'},
                      freeze=frozen, approval={'at_ms': 150}, stages_so_far=[self.round, combined])
        release = dict(id='release', kind='release', commit=merge, topic={'id': 'topic'}, items=members,
                       freeze=self.freeze, source_piece_ids=['piece'], release_number=None)
        self.pair_views = {n: deepcopy(dict(number=n, pieces=[source, release])) for n in members}
        self.audit_id, self.original_id = 'm-' + 'a' * 32, 'm-' + 'b' * 32
        offer = dict(status='ready', item=498, items=members, source_piece_id='piece', head=spec['source'],
                     recipient='landing',
                     base=spec['base'], message_id='m-' + 'c' * 32, merge_commit=merge,
                     audit=[dict(item=n, message_id=self.audit_id, revision=1) for n in members])
        self.transfer = dict(piece=dict(release, release_number=9, landing_offer=offer),
                             stage=dict(stage_id='checks'))
        self.merge_proof = dict(merge_commit=merge, parents=[spec['base'], spec['source']],
                                offer_message_id=offer['message_id'])
        self.write(folder / 'ITEM-STAGE-PREDEPLOY.json', dict(item=self.transfer))
        self.write(folder / 'ORDINARY-MERGE.json', self.merge_proof)
        self.review['body'] = self.review['body'].replace('item 498,', 'item 498 and 499,')
        self.original_review = dict(self.review, seq=5, sent_ms=140,
                                    body=self.review['body'].replace(spec['source'], spec['approved_head']))
        previous = self.recorder.view.side_effect

        def board(name, args):
            if name == 'pipeline_item':
                return {'item': self.pair_views[args['number']]}
            if name == 'source' and args['source_ref']['id'] == self.original_id:
                return self.original_review
            return previous(name, args)

        self.recorder.view.side_effect = board
        return folder, spec

    def test_pair_conflict_checks_both_transferred_items_and_retries_after_live_moves(self):
        folder, spec = self.paired_carry()
        self.serve()
        result = self.verify(folder)
        self.assertEqual(result['runtime']['observed'], 'live')
        self.assertEqual(result['items'], [498, 499])
        self.assertEqual(result['resolution'], dict(message_id=self.audit_id, revision=1, carry=spec['source']))
        self.assertEqual(result['approved_heads'], [spec['source'], spec['approved_head']])
        (self.live / 'later').write_text('Next release')
        self.records.insert(0, dict(release=10, source='deploy', commit=self.commit('Later'), items=[500]))
        retry = self.verify(folder)
        self.assertEqual(retry['resolution'], result['resolution'])
        self.assertEqual(retry['runtime']['observed'], 'original deployment')

    def test_pair_conflict_refuses_a_later_verdict_for_either_member_on_either_head(self):
        folder, spec = self.paired_carry()
        self.serve()
        for head in (spec['source'], spec['approved_head']):
            for which in ('498', '499', '498 and 499'):
                row = dict(author_id='other', sent_ms=300, body=f'(codex) hold — item {which}, round 2 at {head}')
                self.later = [dict(items=[], next_cursor=11), dict(items=[row], next_cursor=None)]
                with self.subTest(which=which, head=head), self.assertRaisesRegex(verification.Refused, 'Audit'):
                    self.verify(folder)
        for changes in (dict(sent_ms=301), dict(author_id='former'), dict(body=row['body'].replace('round 2', 'round 1'))):
            with self.subTest(changes=changes), patch.dict(row, changes):
                self.assertEqual(self.verify(folder)['runtime']['observed'], 'live')

    def test_pair_conflict_refuses_a_different_transfer_or_review(self):
        folder, spec = self.paired_carry()
        source, release = self.pair_views[499]['pieces']
        offer = self.transfer['piece']['landing_offer']
        for target, change in (
            (release, dict(id='wrong')), (release, dict(items=[498])), (release, dict(source_piece_ids=['split'])),
            (release['freeze'], dict(by='other')), (source, dict(items=[499])), (source, dict(version=7)),
            (source['freeze'], dict(head_commit=spec['source'])), (source['approval'], dict(at_ms=140)),
            (source['stages_so_far'][0], dict(round=1)), (self.train['items'][1], dict(review='other')),
            (self.train, dict(merged_tree='f' * 40)), (self.train, dict(merge_commit='e' * 40)),
            (self.original_review, dict(revision=2, edited_ms=145)),
            (self.original_review, dict(sent_ms=151)), (self.original_review, dict(seq=11)),
            (self.review, dict(sent_ms=149)), (self.review, dict(withheld=True)),
            (self.review, dict(author='landing')), (self.review, dict(author='recipient')),
            (self.original_review, dict(body=self.review['body'])), (self.review, dict(author='former')),
            (self.review, dict(revision=2, edited_ms=210)), (self.review, dict(sent_ms=301)),
            (self.review, dict(body=self.review['body'].replace('498 and 499', '499'))),
            (self.review, dict(body=self.review['body'].replace('round 2', 'round 1'))),
            (self.review, dict(body=self.review['body'].replace('ship', 'hold'))),
            (self.review, dict(body=self.review['body'].replace(spec['source'], spec['approved_head']))),
            (offer, dict(source_piece_id='wrong')), (offer, dict(items=[499])), (offer, dict(item=499)),
            (offer, dict(recipient='other')), (offer['audit'][1], dict(revision=True)),
            (self.freeze, dict(files=[])), (source['stages_so_far'][-1], dict(left_outcome='set aside')),
            (offer['audit'][1], dict(message_id=self.original_id)), (offer['audit'][0], dict(revision=2)),
            (self.merge_proof, dict(offer_message_id='wrong')), (self.merge_proof, dict(parents=[spec['source'], spec['base']])),
            (self.transfer['stage'], dict(stage_id='combine')), (spec, dict(review_head=spec['source'])),
            (spec, dict(approved_head=spec['source'], review_head=spec['source'])),
            (spec, dict(kind='judged-first', approved_head=spec['source'], review_head=spec['source'])),
        ):
            with self.subTest(change=change), patch.dict(target, change):
                self.write(folder / 'SPEC.json', spec)
                self.write(folder / 'ITEM-STAGE-PREDEPLOY.json', dict(item=self.transfer))
                self.write(folder / 'ORDINARY-MERGE.json', self.merge_proof)
                with self.assertRaises(verification.Refused):
                    self.verify(folder)

    def test_pair_conflict_checks_each_row_even_when_both_receipts_agree(self):
        folder, spec = self.paired_carry()
        for which, changes in ((0, dict(approved_head=spec['approved_head'])), (1, dict(review=self.audit_id))):
            with self.subTest(which=which), patch.dict(self.train['items'][which], changes):
                self.write(folder / 'TRAIN.json', dict(self.train, judgment=None))
                with self.assertRaises(verification.Refused):
                    self.verify(folder)
        for review in (self.audit_id, self.original_id, self.audit_id + ' ' + self.audit_id):
            for row in self.train['items']:
                row['review'] = review
            self.write(folder / 'TRAIN.json', dict(self.train, judgment=None))
            self.write(folder / 'SPEC.json', dict(spec, review=review))
            with self.subTest(review=review), self.assertRaises(verification.Refused):
                self.verify(folder)

    def test_pair_conflict_refuses_a_later_single_ship_even_in_preview(self):
        folder, spec = self.paired_carry()
        self.serve()
        later_id = 'm-' + 'd' * 32
        self.later = [dict(items=[dict(author_id='reviewer', sent_ms=200, preview=True, id=later_id)],
                           next_cursor=None)]
        # Resolve the preview separately from the two cited message reads.
        previous = self.recorder.view.side_effect

        def board(name, args):
            if name == 'source' and args['source_ref']['id'] == later_id:
                return dict(self.review, seq=11, body=f'(codex) ship — item 499, round 2 at {spec["source"]}')
            return previous(name, args)

        self.recorder.view.side_effect = board
        with self.assertRaisesRegex(verification.Refused, 'Audit'):
            self.verify(folder)

    def test_pair_conflict_checks_carry_parents(self):
        folder, _ = self.paired_carry(reverse_carry=True)
        with self.assertRaisesRegex(verification.Refused, 'parents'):
            self.verify(folder)

    def test_pair_conflict_checks_release_parents(self):
        folder, _ = self.paired_carry(reverse_release=True)
        with self.assertRaisesRegex(verification.Refused, 'released commit'):
            self.verify(folder)

    def test_pair_clean_merge_still_uses_git_without_a_resolution(self):
        folder, _ = self.paired_carry(clean=True)
        (folder / 'ITEM-STAGE-PREDEPLOY.json').unlink()
        self.serve()
        self.assertNotIn('resolution', self.verify(folder))

    def test_pair_clean_merge_cannot_authorize_extra_changes_with_a_verdict(self):
        folder, _ = self.paired_carry(clean=True, extra=True)
        with self.assertRaisesRegex(verification.Refused, 'changes more'):
            self.verify(folder)

    def test_single_conflict_reaches_service_checks_twice_and_retries_after_live_moves(self):
        folder, spec = self.single_carry()
        self.serve()
        for _ in range(2):
            result = self.verify(folder)
            self.assertEqual(result['runtime']['observed'], 'live')
            self.assertEqual(result['tree'], spec['tree'])
            self.assertEqual(result['resolution'], dict(message_id=spec['judgment']['audit'], revision=1,
                                                        carry=spec['source']))
            self.assertEqual(result['approved_heads'], [spec['source'], spec['approved_head']])
        self.runner_live = False
        with self.assertRaisesRegex(verification.Refused, 'live runner'):
            self.verify(folder)
        (self.live / 'later').write_text('Newer deployment\n')
        self.records.insert(0, dict(release=10, source='deploy', commit=self.commit('Later'), items=[499]))
        self.assertEqual(self.verify(folder)['runtime']['observed'], 'original deployment')

    def test_single_ordinary_resolution_needs_the_carry_verdict_not_the_original(self):
        folder, spec = self.single_carry(ordinary=True)
        self.serve()
        self.assertEqual(self.verify(folder)['resolution']['message_id'], 'm-' + 'a' * 32)
        for review in ('Audit approved the resolution.', 'm-' + 'b' * 32):
            with self.subTest(review=review), patch.dict(self.train['items'][0], review=review):
                self.write(folder / 'SPEC.json', dict(spec, review=review))
                self.write(folder / 'TRAIN.json', dict(self.train, judgment=None))
                with self.assertRaisesRegex(verification.Refused, 'Audit'):
                    self.verify(folder)
        self.write(folder / 'SPEC.json', spec)
        self.write(folder / 'TRAIN.json', dict(self.train, judgment=None))
        self.review['body'] = f"(codex) hold — item 498, round 2 at {spec['source']}"
        with self.assertRaisesRegex(verification.Refused, 'Audit'):
            self.verify(folder)

    def test_later_hold_supersedes_ordinary_carry_ship_in_the_approved_round(self):
        self.check_later_hold(ordinary=True)

    def test_later_hold_supersedes_judged_carry_ship_in_the_approved_round(self):
        self.check_later_hold(ordinary=False)

    def check_later_hold(self, *, ordinary):
        folder, spec = self.single_carry(ordinary=ordinary)
        self.serve()
        # A former builder cannot supersede the cited Ship. An independent
        # second auditor on the next page can, including at the cutoff.
        for head in (spec['source'], spec['approved_head']):
            body = f'(codex) hold — item 498, round 2 at {head}'
            hold = dict(author_id='other', sent_ms=250, body=body)
            self.later = [dict(items=[dict(hold, author_id='former')], next_cursor=11),
                          dict(items=[hold], next_cursor=None)]
            for sent_ms in (250, 300):
                hold.update(sent_ms=sent_ms)
                with self.subTest(head=head, sent_ms=sent_ms), patch.object(verification, 'current_service') as service:
                    with self.assertRaisesRegex(verification.Refused, 'Audit'):
                        self.verify(folder)
                    service.assert_not_called()
            hold.update(sent_ms=301)
            self.assertEqual(self.verify(folder)['runtime']['observed'], 'live')
            hold.update(sent_ms=250, body=body.replace('round 2', 'round 1'))
            self.assertEqual(self.verify(folder)['runtime']['observed'], 'live')

    def test_single_ordinary_verdict_needs_the_approved_round_and_an_independent_reviewer(self):
        folder, _ = self.single_carry(ordinary=True)
        self.serve()
        for change in (dict(author='former'), dict(author='landing'), dict(author='recipient'),
                       dict(body=self.review['body'].replace('round 2', 'round 1'))):
            with self.subTest(change=change), patch.dict(self.review, change):
                with self.assertRaisesRegex(verification.Refused, 'Audit'):
                    self.verify(folder)

    def test_single_conflict_refuses_wrong_or_unavailable_approval(self):
        folder, spec = self.single_carry()
        body = self.review['body']
        for change in (dict(author='someone-else'), dict(author_kind='person'), dict(topic_id='elsewhere'),
                       dict(sent_ms=99), dict(withdrawal={'reason': 'wrong head'}),
                       dict(whisper=True), dict(removal={'kind': 'unsent'}), dict(withheld=True),
                       dict(sent_ms=301), dict(revision=2, edited_ms=301), dict(body='Approved the fix'),
                       dict(body=body.replace('ship', 'hold')), dict(body=body.replace('498', '499')),
                       dict(body=body.replace(spec['source'], spec['approved_head']))):
            with self.subTest(change=change), patch.dict(self.review, change):
                with self.assertRaisesRegex(verification.Refused, 'Audit'):
                    self.verify(folder)

    def test_single_conflict_refuses_inconsistent_receipts(self):
        folder, spec = self.single_carry()
        for target, change in ((self.train, dict(merged_tree='1' * 40)), (self.train, dict(merge_commit='2' * 40)),
                               (self.train, dict(items=[])), (self.train, dict(judgment=None)),
                               (self.train['judgment'], dict(head=spec['approved_head'])),
                               (self.train['judgment'], dict(audit='m-' + 'b' * 32)),
                               (self.freeze, dict(by='reviewer')), (self.freeze, dict(head_commit=spec['base']))):
            with self.subTest(change=change), patch.dict(target, change):
                with self.assertRaisesRegex(verification.Refused, 'Audit'):
                    self.verify(folder)
        train = json.loads((folder / 'TRAIN.json').read_text())
        train['judgment']['audit'] = 'm-' + 'b' * 32
        self.write(folder / 'TRAIN.json', train)
        with self.assertRaisesRegex(verification.Refused, 'Audit'):
            self.verify(folder)

    def test_single_conflict_refuses_reversed_carry_parents(self):
        folder, _ = self.single_carry(reverse_carry=True)
        with self.assertRaisesRegex(verification.Refused, 'parents'):
            self.verify(folder)

    def test_single_clean_merge_refuses_reversed_carry_parents_even_with_matching_tree(self):
        folder, _ = self.single_carry(clean=True, reverse_carry=True)
        self.serve()
        with self.assertRaisesRegex(verification.Refused, 'parents'):
            self.verify(folder)

    def test_single_clean_carry_needs_no_resolution_verdict(self):
        folder, _ = self.single_carry(clean=True)
        self.review.clear()
        self.serve()
        self.assertEqual(self.verify(folder)['runtime']['observed'], 'live')
        self.assertNotIn('source', [call.args[0] for call in self.recorder.view.call_args_list])

    def test_single_clean_tree_mismatch_cannot_use_the_audit_fallback(self):
        folder, _ = self.single_carry(clean=True, extra=True)
        with self.assertRaisesRegex(verification.Refused, 'changes more'):
            self.verify(folder)
        self.assertNotIn('source', [call.args[0] for call in self.recorder.view.call_args_list])

    def test_single_conflict_cannot_be_relabelled_as_a_direct_release(self):
        folder, spec = self.single_carry()
        self.write(folder / 'SPEC.json', dict(spec, approved_head=spec['source'], review_head=spec['source']))
        self.serve()
        with self.assertRaisesRegex(verification.Refused, 'freeze'):
            self.verify(folder)

    def test_single_nonconflict_git_error_still_stops_verification(self):
        folder, _ = self.single_carry()
        git = verification.git

        def fail_merge(live, command, *args, **kwargs):
            if command == 'merge-tree':
                raise subprocess.CalledProcessError(128, command)
            return git(live, command, *args, **kwargs)

        with patch.object(verification, 'git', fail_merge), self.assertRaises(subprocess.CalledProcessError):
            self.verify(folder)
        self.assertNotIn('source', [call.args[0] for call in self.recorder.view.call_args_list])

    def test_single_conflict_refuses_reversed_release_parents(self):
        folder, _ = self.single_carry(reverse_release=True)
        with self.assertRaisesRegex(verification.Refused, 'released commit'):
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
