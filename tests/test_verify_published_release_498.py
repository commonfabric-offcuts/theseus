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
            self.group_packet = {'comparison': {'sources': group_sources}}
            self.write(folder / 'GROUP-PREMERGE.json', self.group_packet)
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

    def test_clean_group_refuses_extra_resolution_proof(self):
        folder = self.source(group=True)
        path = folder / 'GROUP-PREMERGE.json'
        for extra in ({'498': {}}, {'500': {}}, []):
            self.write(path, dict(self.group_packet, resolutions=extra))
            with self.subTest(extra=extra), self.assertRaisesRegex(verification.Refused, 'saved group resolutions'):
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
        source_id, carry_id = 'm-' + 'a' * 32, 'm-' + 'b' * 32
        original = {'message_id': source_id, 'revision': 1}
        resolution = {'message_id': carry_id, 'revision': 1}
        reviews = {'source': original, 'resolution': resolution}
        rows = [{'item': 498, 'approved_head': frozen, 'review': carry_id},
                {'item': 499, 'approved_head': second, 'review': 'm-guide-review'}]
        approval = {'at_ms': 5, 'seq': 25}
        sources = [{'number': 498, 'piece_id': 'a', 'frozen_head': frozen, 'carry': carry, 'base': base,
                    'observation': {'freeze_revision': 2, 'approval': approval}, 'audit': dict(resolution)},
                   {'number': 499, 'piece_id': 'b', 'frozen_head': second, 'carry': second,
                    'audit': {'message_id': 'm-guide-review', 'revision': 1}}]
        spec = {'base': base, 'source': source, 'tree': tree, 'source_piece_ids': ['a', 'b'],
                'items': [498, 499], 'kind': 'ordinary', 'release': 1300, 'group_reviews': {'498': reviews}}
        train = {'kind': 'ordinary', 'ordinary_group': True, 'merge_commit': 'c' * 40, 'merged_tree': tree, 'items': rows}
        record = {'measurements': {'train': dict(train, group_head=source)}, 'commit': train['merge_commit'],
                  'previous': base, 'release': 1300, 'deployed_ms': 10}
        comparison = {'status': 'passed', 'base_commit': base, 'candidate_commit': source,
                      'tree': tree, 'sources': sources}
        digest = hashlib.sha256(verification._json_bytes(comparison)).hexdigest()
        packet = {'comparison': comparison, 'offer': {'comparison_sha256': digest, 'items': [498, 499],
                  'source_piece_ids': ['a', 'b'], 'base': base, 'head': source, 'recipient': 'lead'}}
        freeze = dict(head_commit=frozen, by='freezer', at_ms=1, judged=False, piece_revision=2)
        piece = dict(kind='piece', id='a', items=[498], approval=approval, freeze=freeze, topic={'id': 'source-topic'},
                     stages_so_far=[dict(stage_id='review', left_ms=5, left_outcome='approved', round=1)])
        release = dict(kind='release', commit=record['commit'], items=[498, 499], source_piece_ids=['a', 'b'])
        messages = {}
        for seq, (mid, head) in enumerate(((source_id, frozen), (carry_id, carry)), 1):
            messages[mid] = dict(source_ref={'kind': 'message', 'id': mid}, author_kind='agent', author='independent',
                                 topic_id='source-topic', version=1, current_revision=1, revision=1, sent_ms=seq * 3,
                                 seq=seq * 2, body=f'> Reviewed.\n\n(codex) ship — item 498, round 1 at {head}\n')
        later = []

        def view(name, args):
            if name == 'source':
                return messages[args['source_ref']['id']]
            if name == 'pipeline_item':
                return {'item': dict(number=498, pieces=[piece, release] if not piece['items'] else [piece])}
            if name == 'role_stations':
                actors = ['independent', 'builder', 'landing', 'freezer', 'lead', 'former', 'second']
                return {'holders': [{'actor_id': actor} for actor in actors],
                        'stations': {'audit': list(range(len(actors))), 'build': [4]}}
            if name == 'workspace':
                return {'workspace': {'coordinator_id': 'lead'}}
            if name == 'pipeline_clock':
                return {'record': {'lane': 'builder', 'lanes': [{'lane': 'former'}]}}
            self.assertEqual(name, 'topic_messages')
            self.assertEqual(args['topic_id'], 'source-topic')
            return {'items': [m for m in later if m['seq'] > args['cursor']], 'next_cursor': None}

        reader = Mock(settings={'workspace': 'work', 'seat': 'landing'}, view=view)

        def admit():
            return verification.premerge_resolutions(self.live, reader, spec, packet)

        def publish():
            self.write(self.work / 'GROUP-PREMERGE.json', packet)
            return verification.check_approved_tree(self.live, self.work, spec, rows, frozen, reader, record, train)

        proofs = admit()
        self.assertEqual(proofs, admit())
        self.assertEqual(proofs['498']['source'], original)
        self.assertEqual(proofs['498']['resolution'], resolution)
        self.assertEqual(proofs['498']['tree'], self.git('rev-parse', carry + '^{tree}'))
        failure = 'needs Audit approval of its exact carry'
        for invalid in ({'500': {}}, []):
            with patch.dict(comparison, startup_archives=invalid):
                sealed = hashlib.sha256(verification._json_bytes(comparison)).hexdigest()
                with patch.dict(packet['offer'], comparison_sha256=sealed), \
                        self.assertRaisesRegex(verification.Refused, 'receipts must name group members'):
                    admit()
        # A resealed comparison alone cannot turn a conflict into a generated archive.
        with patch.dict(comparison, startup_archives={'498': {}}), patch.dict(spec, group_reviews={}):
            sealed = hashlib.sha256(verification._json_bytes(comparison)).hexdigest()
            with patch.dict(packet['offer'], comparison_sha256=sealed):
                for _ in range(2):
                    with self.assertRaisesRegex(verification.Refused, 'startup archive for item 498'):
                        admit()
        for invalid in ({}, {'498': {'source': original}}, {'498': {'source': original, 'resolution': original}}):
            with patch.dict(spec, group_reviews=invalid), self.assertRaisesRegex(verification.Refused, failure):
                admit()
        for actor in ('builder', 'landing', 'freezer', 'lead', 'former', 'other'):
            for mid in messages:
                with self.subTest(actor=actor, mid=mid), patch.dict(messages[mid], author=actor), \
                        self.assertRaisesRegex(verification.Refused, failure):
                    admit()
        for mid in messages:
            for changes in (dict(author_kind='person'), dict(topic_id='elsewhere'), dict(revision=2),
                            dict(current_revision=2), dict(edited_ms=12), dict(removal=True), dict(whisper=True),
                            dict(withheld=True), dict(withdrawal=True), dict(struck=True), dict(sent_ms=0),
                            dict(body='Ship the merge please'), dict(body=messages[mid]['body'].replace('498', '499')),
                            dict(body=messages[mid]['body'].replace('round 1', 'round 2')),
                            dict(body=messages[mid]['body'].replace('ship', 'hold')),
                            dict(body=messages[source_id if mid == carry_id else carry_id]['body'])):
                with self.subTest(mid=mid, changes=changes), patch.dict(messages[mid], changes), \
                        self.assertRaisesRegex(verification.Refused, failure):
                    admit()
        with patch.dict(packet['offer'], recipient='independent'), self.assertRaisesRegex(verification.Refused, failure):
            admit()
        for head, seq, sent in ((frozen, 3, 5), (frozen, 5, 9), (carry, 5, 9)):
            later.append(dict(author_id='second', sent_ms=sent, seq=seq, body=f'(codex) hold — item 498, round 1 at {head}'))
            with self.assertRaisesRegex(verification.Refused, failure):
                admit()
            later.clear()
        piece['items'] = []
        with self.assertRaisesRegex(verification.Refused, failure):
            publish()
        packet['resolutions'] = proofs
        self.assertEqual(publish(), {'group_resolutions': proofs})
        self.assertEqual(publish(), {'group_resolutions': proofs})
        with patch.dict(messages[carry_id], sent_ms=11), self.assertRaisesRegex(verification.Refused, failure):
            publish()
        for target, key in ((packet, 'resolutions'), (spec, 'group_reviews')):
            with patch.dict(target, {key: []}), self.assertRaisesRegex(verification.Refused, 'must be keyed by item'):
                publish()
        with patch.dict(proofs, {'499': proofs['498']}), self.assertRaisesRegex(verification.Refused, 'saved group resolutions'):
            publish()
        with patch.dict(proofs['498'], tree=tree), self.assertRaisesRegex(verification.Refused, failure):
            publish()
        with patch.dict(record, release=1293), patch.dict(spec, release=1293), \
                self.assertRaisesRegex(verification.Refused, failure):
            publish()
        with patch.dict(sources[0]['audit'], revision=3), \
                self.assertRaisesRegex(verification.Refused, 'saved group comparison no longer matches'):
            publish()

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
