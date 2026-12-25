from __future__ import annotations

from contextlib import redirect_stdout
import hashlib
import io
import json
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from aim_next.work_copies import prepare_source, save_source
from aim_next.cli_outcome import PipelineVerbs
from tools.landing import backup_space

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools' / 'landing'))
import cleanup_released_work as cleanup  # noqa: E402
import test_landing_kit as kit_fixture  # noqa: E402
import test_recovery_activation  # noqa: E402


class ReleasedWork(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.parent = Path(temporary.name).resolve()
        self.root = self.parent / 'seat'
        self.live = self.parent / 'live'
        self.work = self.root / 'land'
        self.work.mkdir(parents=True)
        self.settings = {
            'cleanup_root': str(self.root), 'live': str(self.live),
            'work': str(self.work), 'clone': str(self.live),
            'instance': str(self.parent / 'instance'),
            'posts': str(self.root / 'posts'), 'coordinator': str(self.parent / 'config'),
        }
        self.git('init', '--quiet', str(self.live), repository=self.parent)
        self.git('-c', 'user.email=fixture@example.test', '-c', 'user.name=Fixture',
                 'commit', '--quiet', '--allow-empty', '-m', 'Synthetic live')
        self.head = self.git('rev-parse', 'HEAD').strip()
        self.records = [
            {'release': number, 'items': [number + 20], 'source': 'deploy', 'commit': self.head}
            for number in (15, 14, 12)
        ]

    def git(self, *args, repository=None):
        return subprocess.check_output(['git', '-C', str(repository or self.live), *args], text=True)

    def item(self, item, release, *, dirty=False, tree_name=None, legacy=False):
        folder = self.work / ('%d-land' % item)
        (folder / 'attempts' / 'first').mkdir(parents=True)
        (folder / 'attempts' / 'first' / 'node.out').touch()
        (folder / 'attempts' / 'first').chmod(0o500)
        (folder / 'publish-first').mkdir()
        (folder / 'publish-first' / 'published-release').write_text('%d\n' % release)
        (folder / 'TRAIN.json').touch()
        evidence = self.root / ('evidence-%d' % item)
        evidence.mkdir()
        tree = self.root / (tree_name or 'copy-%d' % item)
        self.git('worktree', 'add', '--quiet', '--detach', str(tree), self.head)
        if dirty:
            (tree / 'unfinished.txt').touch()
        copy = {'path': tree.name, 'head': self.head} if legacy else cleanup.describe_copy(self.settings, tree.name)
        spec = {'release': release, 'items': [item], 'cleanup': {'worktrees': [copy], 'evidence': [evidence.name]}}
        (folder / 'SPEC.json').write_text(json.dumps(spec))
        return folder, tree, evidence

    def clean(self, item=35, release=15):
        with patch.object(cleanup, 'releases', return_value=self.records), redirect_stdout(io.StringIO()):
            return cleanup.clean(self.settings, item, release)

    def test_lost_disk_attachment_reply_reuses_the_receipt_before_another_sweep(self):
        self.settings.update(workspace='w', profile='/fixture/profile.json')

        def completed(settings, item, release, *, before_effects=None):
            if before_effects:
                before_effects(self.head)
            return {'release': release}

        with patch.object(cleanup, 'Recorder', return_value=Mock(binding={'instance_id': 'fixture'})), patch.object(
                cleanup, 'clean', side_effect=completed) as sweep, patch.object(
                cleanup, 'disk_available', side_effect=[('disk', 100), ('disk', 120)]) as df, patch.object(
                cleanup.config, 'cli'), patch.object(
                cleanup, 'command', side_effect=[subprocess.CalledProcessError(1, 'lost reply'), '{}', '{}']):
            with self.assertRaises(subprocess.CalledProcessError):
                cleanup.measure_cleanup(self.settings, 35, 15, self.root)
            replayed = cleanup.measure_cleanup(self.settings, 35, 15, self.root)
            self.assertEqual(sweep.call_count, 1)
            later = cleanup.measure_cleanup(self.settings, 35, 15, self.root)
            self.assertEqual(sweep.call_count, 2)
            self.assertEqual(df.call_count, 2)
        self.assertEqual(replayed['disk-freed'], later['disk-freed'])
        self.assertEqual(replayed['disk-freed']['bytes'], 20)

    def test_a_refused_freeze_cannot_register_hosted_work_copies(self):
        from aim_next import cli_outcome

        actor = SimpleNamespace(
            options=SimpleNamespace(repo=str(self.live), base=self.head, head=self.head, piece='p-old',
                                    broker=None, profile='/fixture/profile.json', work_copy=[], keep_evidence=[], check_design=False),
            profile=SimpleNamespace(db_path=self.parent / 'instance' / 'data.sqlite3'),
            binding={'instance_id': 'fixture', 'actor_id': 'blue'},
            view=Mock(return_value={'workspace_id': 'w', 'piece_revision': 6, 'design_source': None}),
            command=Mock(side_effect=cleanup.Refused('closed piece')),
        )
        with patch.object(cli_outcome, 'source_diff', return_value=[]), patch.object(
                cli_outcome, 'source_test_bodies', return_value={}), patch.object(
                cli_outcome.work_copies, 'prepare_source', return_value=object()), patch.object(
                cli_outcome.work_copies, 'save_source') as saved:
            with self.assertRaisesRegex(cleanup.Refused, 'closed piece'):
                PipelineVerbs.do_freeze(actor)
            saved.assert_not_called()

    def test_broker_freeze_uses_the_bound_outbox_parent_as_the_hosted_seat(self):
        from aim_next import cli_outcome

        seat = self.parent / 'seat-bound'
        options = SimpleNamespace(repo=str(self.live), base=self.head, head=self.head, piece='p-old',
                                  broker='/fixture/socket', profile=None, work_copy=[], keep_evidence=[], check_design=False)
        actor = SimpleNamespace(
            options=options, profile=SimpleNamespace(db_path=self.parent / 'instance' / 'data.sqlite3',
                                                     outbox_path=seat / 'outbox'),
            binding={'instance_id': 'fixture', 'actor_id': 'blue'},
            view=Mock(return_value={'workspace_id': 'w', 'piece_revision': 6, 'design_source': None}),
            command=Mock(return_value={'freeze': {'judged': False, 'piece_revision': 7}}),
            out=Mock(),
        )
        with patch.object(cli_outcome, 'source_diff', return_value=[]), patch.object(
                cli_outcome, 'source_test_bodies', return_value={}), patch.object(
                cli_outcome.work_copies, 'prepare_source', return_value='copy') as prepared, patch.object(
                cli_outcome.work_copies, 'save_source') as saved:
            PipelineVerbs.do_freeze(actor)
        self.assertEqual(prepared.call_args.kwargs['seat_dir'], seat.resolve())
        saved.assert_called_once_with('copy', 7)

    def test_removes_only_released_clean_copies_and_expired_evidence(self):
        old, old_tree, old_evidence = self.item(32, 12)
        _, prior_tree, prior_evidence = self.item(34, 14, dirty=True)
        current, current_tree, current_evidence = self.item(35, 15)
        _, open_tree, open_evidence = self.item(36, 16)
        backup = self.parent / 'instance' / 'backups'
        backup.mkdir(parents=True)
        unrelated = self.parent / 'other-seat'
        self.git('worktree', 'add', '--quiet', '--detach', str(unrelated), self.head)

        record = self.clean()
        self.assertEqual(record['retained'], [str(prior_tree)])
        self.assertFalse(old_tree.exists())
        self.assertFalse(current_tree.exists())
        self.assertFalse(old_evidence.exists())
        self.assertFalse((old / 'attempts').exists())
        for retained in [old / 'SPEC.json', old / 'TRAIN.json', current / 'attempts',
                         prior_tree, prior_evidence, current_evidence, open_tree, open_evidence,
                         unrelated, backup]:
            self.assertTrue(retained.exists(), retained)
        self.assertEqual(record['registered_worktrees'], 4)
        self.assertEqual(self.clean()['retained'], [str(prior_tree)])

    def test_hosted_cleanup_keeps_dirty_unshipped_and_unrecorded_copies_and_archives_marked_evidence(self):
        self.settings['workspace'] = 'w'
        self.settings['archive_root'] = str(self.parent / 'archive')
        Path(self.settings['archive_root']).mkdir()
        instance = Path(self.settings['instance'])
        blue = instance / 'hosted-runner' / 'seats' / 'seat-blue' / 'work'
        green = blue.parent.parent / 'seat-green' / 'work'
        for work in (blue, green):
            work.mkdir(parents=True)
        clean, dirty, open_tree, unknown = blue / 'clean', blue / 'dirty', green / 'open', green / 'unknown'
        reused, moved = blue / 'reused', blue / 'moved'
        borrowed, abandoned, switched = green / 'borrowed', blue / 'abandoned', blue / 'switched'
        for tree in (clean, dirty, open_tree, unknown, reused, borrowed, abandoned, switched):
            self.git('worktree', 'add', '--quiet', '--detach', str(tree), self.head)
        (dirty / 'uncommitted').write_text('retain')
        evidence = blue / 'evidence'
        evidence.mkdir()
        (evidence / 'proof').write_text('shipped proof')
        mixed = blue / 'mixed'
        mixed.mkdir()
        self.git('init', '--quiet', str(mixed / 'local-clone'))
        (mixed / 'local-clone' / 'unsaved').write_text('keep this checkout')

        def register(source, actor, piece, copies=(), keep=()):
            prepared = prepare_source(instance, {'instance_id': 'fixture', 'actor_id': actor}, 'w', piece,
                                      source, self.head, copies, keep, seat_dir=source.parent.parent)
            save_source(prepared, 6)

        register(clean, 'blue', 'p-shipped', [dirty, reused, switched], [evidence, mixed])
        register(open_tree, 'green', 'p-open')
        register(borrowed, 'blue', 'p-shipped')
        register(abandoned, 'blue', 'p-abandoned')
        self.git('worktree', 'move', str(reused), str(moved))
        self.git('worktree', 'add', '--quiet', '--detach', str(reused), self.head)
        self.git('switch', '-c', 'new-work', repository=switched)

        def view(name, args):
            if name == 'hosted_seat':
                return {'seat': {'agent_id': args['seat_request_id'].removeprefix('seat-')}}
            if name == 'pipeline_item':
                return {'item': {'pieces': [{'kind': 'release', 'commit': self.head, 'source_piece_ids': ['p-shipped'],
                                              'stages_so_far': [{'left_outcome': 'shipped'}]}]}}
            shipped = args['piece_id'] in ('p-shipped', 'p-abandoned')
            actor = 'blue' if shipped else 'green'
            if name == 'pipeline_freeze':
                return {'freeze': {'head_commit': self.head, 'by': actor, 'piece_revision': 6}}
            self.assertEqual(name, 'pipeline_clock')
            return {'clock': {'workspace_id': 'w', 'lane': actor, 'items': [32] if shipped else [36],
                              'first_live': {'release': 12, 'head': self.head, 'items': [32], 'receipts': [12]}
                              if shipped else None}}

        recorder = Mock(binding={'instance_id': 'fixture'})
        recorder.view.side_effect = view
        with patch.object(cleanup, 'Recorder', return_value=recorder):
            receipt = self.clean()
        self.assertFalse(clean.exists())
        for kept in (dirty, open_tree, unknown, reused, moved, borrowed, abandoned, switched, mixed / 'local-clone' / 'unsaved'):
            self.assertTrue(kept.exists())
        self.assertEqual({row['path']: row['seat'] for row in receipt['retained_by_seat']},
                         {str(dirty): 'seat-blue', str(open_tree): 'seat-green', str(unknown): 'seat-green',
                          str(reused): 'seat-blue', str(moved): 'seat-blue', str(borrowed): 'seat-green',
                          str(abandoned): 'seat-blue', str(switched): 'seat-blue'})
        self.assertFalse(evidence.exists())
        archived = Path(receipt['archived'][0])
        self.assertEqual((archived / 'evidence' / 'proof').read_text(), 'shipped proof')
        self.assertIn('proof', json.loads((archived / 'SHA256.json').read_text()))
        self.assertTrue(any('contains a Git checkout' in row['reason'] for row in receipt['archive_skips']))

    def test_hosted_evidence_retries_after_an_interrupted_local_retirement(self):
        source = self.root / 'evidence'
        source.mkdir()
        (source / 'proof').write_text('checked source')
        info = source.stat()
        entry = {'identity': [info.st_dev, info.st_ino]}
        held = self.root / 'pending'
        archive = self.parent / 'archive'
        archive.mkdir()
        destination = Path('12/hosted/evidence')
        archived, skips = [], []
        with patch.object(cleanup, 'remove_evidence', side_effect=OSError('interrupted')):
            cleanup.archive_hosted_evidence(source, entry, held, destination, archive, archived, skips)
        self.assertFalse(source.exists())
        self.assertTrue(held.exists())
        source.mkdir()
        (source / 'new').write_text('unrelated evidence')
        cleanup.archive_hosted_evidence(source, entry, held, destination, archive, archived, skips)
        self.assertFalse(held.exists())
        self.assertEqual((source / 'new').read_text(), 'unrelated evidence')
        self.assertEqual((archive / destination / 'evidence' / 'proof').read_text(), 'checked source')

    def test_refuses_an_unverified_item_or_a_symlink_before_cleanup(self):
        _, old_tree, evidence = self.item(32, 12)
        with self.assertRaisesRegex(ValueError, 'no verified release record'):
            self.clean(item=99)
        self.assertTrue(old_tree.exists())
        evidence.rmdir()
        evidence.symlink_to(self.live, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, 'without symlinks'):
            self.clean()
        self.assertTrue(old_tree.exists())
        self.assertTrue(self.live.joinpath('.git').is_dir())

    def test_removed_path_is_free_for_an_unreleased_item_to_reuse(self):
        old, tree, _ = self.item(32, 12, tree_name='reusable')
        self.clean()
        self.assertFalse(tree.exists())

        _, newer_tree, _ = self.item(36, 16, tree_name=tree.name)
        self.assertEqual(tree, newer_tree)
        self.clean()
        self.assertTrue(newer_tree.exists())
        retired = json.loads((old / 'RETIRED-WORK.json').read_text())
        self.assertEqual(retired['worktrees'], [tree.name])

    def test_landing_retains_a_locked_copy_reused_at_the_same_commit(self):
        folder, tree, _ = self.item(34, 14)
        self.git('worktree', 'lock', str(tree))
        first = self.clean()
        self.assertIn(str(tree), first['retained'])
        self.assertTrue(any('locked' in row['reason'] for row in first['retained_by_seat']))

        self.git('worktree', 'unlock', str(tree))
        self.git('switch', '-c', 'new-work', repository=tree)
        self.assertEqual(self.git('rev-parse', 'HEAD', repository=tree).strip(), self.head)
        second = self.clean()
        self.assertTrue(tree.is_dir())
        self.assertIn({'seat': 'landing seat', 'path': str(tree), 'reason': 'the checkout has changed'},
                      second['retained_by_seat'])
        self.assertFalse((folder / 'RETIRED-WORK.json').exists())

        # The new occupant can be declared for another landing while the old
        # declaration remains. Its own release must ship before removal.
        new = self.work / '36-land'
        new.mkdir()
        (new / 'SPEC.json').write_text(json.dumps({'release': 16, 'items': [36], 'cleanup': {
            'worktrees': [cleanup.describe_copy(self.settings, tree.name)], 'evidence': [],
        }}))
        _, unrelated, _ = self.item(35, 15)
        self.clean()
        self.assertTrue(tree.is_dir())
        self.assertFalse(unrelated.exists())
        self.records.insert(0, {'release': 16, 'items': [36], 'source': 'deploy', 'commit': self.head})
        self.clean(item=36, release=16)
        self.assertFalse(tree.exists())

    def test_verified_judged_landing_retires_its_automatically_recorded_carry(self):
        folder, carry, evidence = self.item(35, 15)
        spec = json.loads((folder / 'SPEC.json').read_text())
        spec.update(kind='judged-first', wt=str(carry), source=self.head, cleanup={'worktrees': [], 'evidence': [evidence.name]})
        (folder / 'SPEC.json').write_text(json.dumps(spec))
        self.settings['worktrees'] = str(self.root)
        self.records[0]['evidence'] = str(folder / 'deploy')
        receipt = {'release': 15, 'items': [35], 'commit': self.head, 'instance_id': 'judge-fixture'}
        (folder / 'publish-first' / 'RELEASE-VERIFICATION.json').write_text(json.dumps(receipt))
        cleanup.record_carry(self.settings, folder, str(carry), judged=True)
        (evidence / 'summary.json').write_text('{}')
        (evidence / 'large.dump').write_text('disposable')
        recorder = Mock()
        recorder.binding = {'instance_id': 'judge-fixture'}
        size = backup_space.allocated(carry)
        with patch.object(cleanup, 'Recorder', return_value=recorder), patch.object(cleanup.host_work, 'has_open_files', return_value=False):
            self.assertEqual(self.clean()['removed_worktrees'], [{'path': str(carry), 'bytes': size}])
            self.assertEqual(self.clean()['removed_worktrees'], [])
        self.assertFalse(carry.exists())
        self.assertTrue((evidence / 'summary.json').exists())
        self.assertFalse((evidence / 'large.dump').exists())

    def test_recording_a_judged_carry_leaves_external_checkouts_to_their_owner(self):
        folder, carry, _ = self.item(35, 15)
        spec = {'kind': 'judged-first', 'wt': str(carry), 'source': self.head, 'release': 15, 'items': [35]}
        (folder / 'SPEC.json').write_text(json.dumps(spec))
        self.settings['worktrees'] = str(self.root / 'registered-carries')
        alias = self.parent / 'carry-alias'
        alias.symlink_to(carry, target_is_directory=True)
        for path in (carry, alias):
            with self.subTest(path=path), redirect_stdout(io.StringIO()) as report:
                (folder / 'SPEC.json').write_text(json.dumps(dict(spec, wt=str(path))))
                cleanup.record_carry(self.settings, folder, str(path), judged=True)
                self.assertIn('retained judged carry', report.getvalue())
                self.assertFalse((folder / 'CARRY-WORK-COPY.json').exists())
                self.assertTrue(carry.is_dir())

    def test_judged_publication_keeps_an_unshipped_claim_when_cleanup_roots_are_unset(self):
        folder, carry, _ = self.item(35, 15)
        spec = {'kind': 'judged-first', 'wt': str(carry), 'source': self.head, 'release': 15, 'items': [35]}
        (folder / 'SPEC.json').write_text(json.dumps(spec))
        self.settings['worktrees'] = str(self.root)
        self.records[0]['evidence'] = str(folder / 'deploy')
        receipt = {'release': 15, 'items': [35], 'commit': self.head, 'instance_id': 'judge-fixture'}
        (folder / 'publish-first' / 'RELEASE-VERIFICATION.json').write_text(json.dumps(receipt))
        cleanup.record_carry(self.settings, folder, str(carry), judged=True)
        other = self.work / '36-land'
        other.mkdir()
        (other / 'SPEC.json').write_text(json.dumps(dict(spec, release=16, items=[36])))
        cleanup.record_carry(self.settings, other, str(carry), judged=True)
        del self.settings['cleanup_root']
        recorder = Mock()
        recorder.binding = {'instance_id': 'judge-fixture'}
        with patch.object(cleanup, 'Recorder', return_value=recorder):
            result = self.clean()
        self.assertTrue(carry.exists())
        self.assertIn('another declaration claims this carry checkout',
                      [row['reason'] for row in result['retained_by_seat'] if row['path'] == str(carry)])

    def test_landing_retains_two_declarations_for_the_same_checkout(self):
        folder, tree, _ = self.item(34, 14)
        new = self.work / '36-land'
        new.mkdir()
        other = json.loads((folder / 'SPEC.json').read_text())
        other.update(release=16, items=[36])
        other['cleanup']['evidence'] = []
        (new / 'SPEC.json').write_text(json.dumps(other))
        receipt = self.clean()
        self.assertTrue(tree.is_dir())
        self.assertIn('more than one declaration claims this checkout',
                      [row['reason'] for row in receipt['retained_by_seat'] if row['path'] == str(tree)])

    def test_unshipped_spec_alone_keeps_unlocked_declared_checkout_on_retries(self):
        old, tree, _ = self.item(32, 12)
        self.settings['worktrees'] = str(self.root)
        self.git('worktree', 'lock', str(tree))
        self.assertIn(str(tree), self.clean()['retained'])
        self.git('worktree', 'unlock', str(tree))
        new = self.work / '36-land'
        new.mkdir()
        spec = dict(release=16, items=[36], wt=str(tree), source=self.head)
        (new / 'SPEC.json').write_text(json.dumps(spec))
        for _ in range(2):
            result = self.clean()
            self.assertTrue(tree.is_dir())
            self.assertEqual(cleanup.registered_worktrees(self.live)[tree], self.head)
            self.assertIn(str(tree), result['retained'])
            self.assertNotIn(tree.name, cleanup.retired_paths(old)['worktrees'])
            self.assertEqual(result['removed_worktrees'], [])
            self.assertEqual(result['worktree_bytes_reclaimed'], 0)

    def test_expired_declared_checkout_is_counted_once_after_lock_clears(self):
        _, tree, _ = self.item(32, 12)
        self.git('worktree', 'lock', str(tree))
        self.assertEqual(self.clean()['removed_worktrees'], [])
        self.git('worktree', 'unlock', str(tree))
        size = backup_space.allocated(tree)
        self.assertGreater(size, 0)
        result = self.clean()
        self.assertFalse(tree.exists())
        self.assertNotIn(tree, cleanup.registered_worktrees(self.live))
        self.assertEqual(result['removed_worktrees'], [{'path': str(tree), 'bytes': size}])
        self.assertEqual(result['worktree_bytes_reclaimed'], size)
        retry = self.clean()
        self.assertEqual(retry['removed_worktrees'], [])
        self.assertEqual(retry['worktree_bytes_reclaimed'], 0)

    def test_unshipped_spec_alone_keeps_aliased_hosted_copy_until_released(self):
        self.settings['workspace'] = 'w'
        work = Path(self.settings['instance']) / 'hosted-runner/seats/seat-blue/work'
        work.mkdir(parents=True)
        tree = work / 'released'
        self.git('worktree', 'add', '--quiet', '--detach', str(tree), self.head)
        copy = cleanup.describe_checkout(self.live, tree, tree.name)
        alias = self.parent / 'alias'
        alias.symlink_to(work)
        new = self.work / '36-land'
        new.mkdir()
        (new / 'SPEC.json').write_text(json.dumps(dict(release=16, items=[36], wt=str(alias / tree.name))))
        record = {'piece_id': 'p-shipped', 'head': self.head}
        recorder = Mock(binding={'instance_id': 'fixture'})
        with patch.object(cleanup, 'Recorder', return_value=recorder), \
                patch.object(cleanup, 'recorded_copies', return_value=[(record, {tree: copy}, {})]), \
                patch.object(cleanup, 'shipped_copy', return_value={'release': 12, 'head': self.head, 'items': [32]}):
            for _ in range(2):
                result = self.clean()
                self.assertIn(tree, cleanup.registered_worktrees(self.live))
                self.assertIn(str(tree), [row['path'] for row in result['retained_by_seat']])
                self.assertEqual(result['removed_worktrees'], [])
            size = backup_space.allocated(tree)
            self.records.insert(0, dict(release=16, items=[36], source='deploy', commit=self.head))
            self.assertEqual(self.clean(36, 16)['removed_worktrees'], [{'path': str(tree), 'bytes': size}])
            self.assertFalse(tree.exists())

    def test_landing_retains_checkout_also_claimed_by_an_unshipped_legacy_declaration(self):
        old, tree, _ = self.item(34, 14)
        new = self.work / '36-land'
        new.mkdir()
        legacy = {'path': tree.name, 'head': self.head}
        (new / 'SPEC.json').write_text(json.dumps({
            'release': 16, 'items': [36], 'cleanup': {'worktrees': [legacy], 'evidence': []},
        }))
        _, unrelated, _ = self.item(35, 15)
        receipt = self.clean()
        self.assertTrue(tree.is_dir())
        self.assertFalse(unrelated.exists())
        self.assertFalse((old / 'RETIRED-WORK.json').exists())
        self.assertIn('more than one declaration claims this checkout',
                      [row['reason'] for row in receipt['retained_by_seat'] if row['path'] == str(tree)])

    def test_carry_recording_and_cleanup_share_the_landing_work_lock(self):
        lock = self.work / '.released-work.lock'
        flock = Mock(wraps=cleanup.fcntl.flock)

        def locked(*args, **kwargs):
            identity = lock.stat()
            self.assertTrue(any(mode == cleanup.fcntl.LOCK_EX
                                and os.path.samestat(os.fstat(handle.fileno()), identity)
                                for (handle, mode), _ in flock.call_args_list))
            return {}

        with patch.object(cleanup.fcntl, 'flock', flock), patch.object(cleanup.config, 'load', return_value=self.settings):
            with patch.object(sys, 'argv', ['cleanup', '--record-carry', 'attempt', 'carry']):
                with patch.object(cleanup, 'record_carry', side_effect=locked) as record:
                    cleanup.main()
                    record.assert_called_once()
            without_cleanup = dict(self.settings)
            del without_cleanup['cleanup_root']
            flock.reset_mock()
            with patch.object(cleanup.config, 'load', return_value=without_cleanup):
                with patch.object(sys, 'argv', ['cleanup', '34', '14']):
                    with patch.object(cleanup, 'measure_cleanup', side_effect=locked) as sweep:
                        cleanup.main()
                        sweep.assert_called_once()

    def test_landing_retains_replaced_checkout_and_legacy_declaration(self):
        _, legacy, _ = self.item(32, 12, legacy=True)
        _, replaced, _ = self.item(34, 14)
        moved = replaced.with_name('other-copy')
        self.git('worktree', 'move', str(replaced), str(moved))
        self.git('worktree', 'add', '--quiet', '--detach', str(replaced), self.head)
        receipt = self.clean()
        reasons = {row['path']: row['reason'] for row in receipt['retained_by_seat']}
        self.assertEqual(reasons[str(legacy)], 'the declaration has no saved checkout identity')
        self.assertEqual(reasons[str(replaced)], 'the checkout has changed')
        self.assertTrue(all(copy.is_dir() for copy in (legacy, replaced, moved)))

    def age(self, folder):
        old = time.time() - cleanup.QUIET_SECONDS - 30
        for path in [*folder.rglob('*'), folder]:
            os.utime(path, (old, old), follow_symlinks=False)

    def expired_checkout(self, release=12, *, declared=False):
        folder, _, marked = self.item(release + 20, release)
        container = marked if declared else folder / 'realdata'
        container.mkdir(exist_ok=True)
        (container / 'receipt.txt').write_text('keep this receipt')
        tree = container / 'checkout'
        self.git('worktree', 'add', '--quiet', '--detach', str(tree), self.head)
        archive = self.parent / 'archive'
        archive.mkdir(exist_ok=True)
        self.settings['archive_root'] = str(archive)
        self.age(container)
        return tree, archive

    def test_expired_checkout_is_removed_before_its_receipts_are_archived(self):
        tree, archive = self.expired_checkout()
        size = backup_space.allocated(tree)
        declared = self.root / 'copy-32'
        declared_size = backup_space.allocated(declared)
        with patch.object(cleanup, 'command', wraps=cleanup.command) as commands:
            result = self.clean()
        self.assertGreater(size, 0)
        self.assertNotIn(tree, cleanup.registered_worktrees(self.live))
        self.assertCountEqual(result['removed_worktrees'], [{'path': str(tree), 'bytes': size},
                                                          {'path': str(declared), 'bytes': declared_size}])
        self.assertEqual(result['worktree_bytes_reclaimed'], size + declared_size)
        self.assertEqual(sum('prune' in call.args[0] for call in commands.call_args_list), 1)
        archived = archive / '12/32-land/landing/realdata/evidence'
        self.assertEqual((archived / 'receipt.txt').read_text(), 'keep this receipt')
        self.assertFalse((archived / 'checkout').exists())
        self.assertEqual(self.clean()['removed_worktrees'], [])

    def assert_hidden_edits_retained(self, flag):
        (self.live / 'tracked').write_text('shipped')
        self.git('add', 'tracked')
        self.git('-c', 'user.email=fixture@example.test', '-c', 'user.name=Fixture',
                 'commit', '--quiet', '-m', 'Track a file')
        self.head = self.git('rev-parse', 'HEAD').strip()
        for record in self.records:
            record['commit'] = self.head
        tree, _ = self.expired_checkout()
        declared = self.root / 'copy-32'
        for path in (tree, declared):
            self.git('update-index', '--' + flag, 'tracked', repository=path)
            (path / 'tracked').write_text('unpublished ' + flag)
            self.assertFalse(self.git('status', '--porcelain', repository=path))
        self.age(tree.parent)
        result = self.clean()
        for path in (tree, declared):
            self.assertIn(str(path), result['retained'])
            self.assertIn(path, cleanup.registered_worktrees(self.live))
            self.assertEqual((path / 'tracked').read_text(), 'unpublished ' + flag)

    def test_expired_checkout_preserves_assume_unchanged_edits_and_registration(self):
        self.assert_hidden_edits_retained('assume-unchanged')

    def test_expired_checkout_preserves_skip_worktree_edits_and_registration(self):
        self.assert_hidden_edits_retained('skip-worktree')

    def test_expired_and_declared_copies_preserve_ignored_notes_and_registrations(self):
        tree, _ = self.expired_checkout()
        declared = self.root / 'copy-32'
        (self.live / '.git/info/exclude').write_text('run.note\n')
        for path in (tree, declared):
            (path / 'run.note').write_bytes(b'unpublished')
            self.assertFalse(self.git('status', '--porcelain', repository=path))
            self.assertIn('!! run.note', self.git('status', '--porcelain', '--ignored=matching', repository=path))
        self.age(tree.parent)
        for _ in range(2):
            result = self.clean()
            for path in (declared, tree):
                self.assertIn(path, cleanup.registered_worktrees(self.live))
                self.assertIn(str(path), result['retained'])
                self.assertEqual((path / 'run.note').read_bytes(), b'unpublished')

    def test_expired_cleanup_preserves_ignored_carry_notes(self):
        folder, carry, _ = self.item(35, 15)
        spec = {'kind': 'judged-first', 'wt': str(carry), 'source': self.head, 'release': 15, 'items': [35]}
        (folder / 'SPEC.json').write_text(json.dumps(spec))
        self.settings['worktrees'] = str(self.root)
        cleanup.record_carry(self.settings, folder, str(carry), judged=True)
        (self.live / '.git/info/exclude').write_text('run.note\n')
        (carry / 'run.note').write_bytes(b'unpublished')
        retained = []
        cleanup.retire_carry(self.settings, folder, 15, {}, retained, [], judged=True)
        self.assertIn(carry, cleanup.registered_worktrees(self.live))
        self.assertEqual((carry / 'run.note').read_bytes(), b'unpublished')
        self.assertEqual(retained[0]['path'], str(carry))

    def test_expired_cleanup_preserves_ignored_hosted_notes(self):
        self.settings['workspace'] = 'w'
        work = Path(self.settings['instance']) / 'hosted-runner/seats/seat-test/work'
        work.mkdir(parents=True)
        tree = work / 'released'
        self.git('worktree', 'add', '--quiet', '--detach', str(tree), self.head)
        copy = cleanup.describe_checkout(self.live, tree, tree.name)
        (self.live / '.git/info/exclude').write_text('run.note\n')
        (tree / 'run.note').write_bytes(b'unpublished')
        record = {'piece_id': 'p-shipped', 'head': self.head}
        with patch.object(cleanup, 'recorded_copies', return_value=[(record, {tree: copy}, {})]), \
                patch.object(cleanup, 'shipped_copy', return_value={'release': 12, 'head': self.head, 'items': [32]}):
            retained = cleanup.clean_hosted(self.settings, Mock(), [work], cleanup.registered_worktrees(self.live),
                                            {12: self.records[2]}, set(), None, [], [], {}, [])
        self.assertIn(tree, cleanup.registered_worktrees(self.live))
        self.assertEqual((tree / 'run.note').read_bytes(), b'unpublished')
        self.assertEqual(retained[0]['path'], str(tree))

    def test_expired_checkout_does_not_prune_a_disconnected_worktree(self):
        tree, _ = self.expired_checkout()
        other = self.parent / 'other'
        self.git('worktree', 'add', '--quiet', '--detach', str(other), self.head)
        other.rename(self.parent / 'offline')
        with patch.object(cleanup, 'command', wraps=cleanup.command) as commands:
            self.clean()
        self.assertFalse(tree.exists())
        self.assertIn(other, cleanup.registered_worktrees(self.live))
        self.assertFalse(any('prune' in call.args[0] for call in commands.call_args_list))

    def test_expired_prune_checks_each_volume_and_rechecks_the_archive(self):
        external = Path('/Volumes/other-1370/work')
        with patch.object(cleanup, 'registered_worktrees', return_value={external: self.head}), \
                patch.object(os.path, 'ismount', return_value=False) as mounted, \
                patch.object(cleanup, 'command') as command:
            cleanup.prune_after_removal(self.live, self.parent)
            mounted.assert_called_once_with(external.parent)
            command.assert_not_called()
        with patch.object(cleanup, 'registered_worktrees', return_value={self.live: self.head}), \
                patch.object(cleanup.archive, 'available_root', return_value=None), \
                patch.object(cleanup, 'command') as command:
            cleanup.prune_after_removal(self.live, self.parent)
            command.assert_not_called()

    def test_expired_declared_evidence_retries_after_ssd_returns(self):
        tree, archive = self.expired_checkout(declared=True)
        with patch.object(cleanup.archive, 'available_root', return_value=None):
            record = self.clean()
        self.assertTrue(record['archive_unavailable'])
        self.assertIn(str(tree), record['retained'])
        self.assertIn(tree, cleanup.registered_worktrees(self.live))
        self.assertTrue((tree.parent / 'receipt.txt').is_file())
        self.clean()
        self.assertFalse(tree.exists())
        self.assertTrue((archive / '12/32-land/declared/evidence-32/evidence/receipt.txt').is_file())

    def test_expired_evidence_preserves_active_dirty_locked_and_unreleased_work(self):
        tree, archive = self.expired_checkout()

        def retained():
            record = self.clean()
            self.assertIn(str(tree), record['retained'])
            self.assertIn(tree, cleanup.registered_worktrees(self.live))
            self.assertTrue((tree.parent / 'receipt.txt').is_file())
            self.assertFalse((archive / '12/32-land/landing/realdata').exists())

        os.utime(tree)
        retained()
        self.age(tree.parent)
        with patch.object(cleanup.host_work, 'has_open_files', return_value=True):
            retained()
        self.git('worktree', 'lock', str(tree))
        retained()
        self.git('worktree', 'unlock', str(tree))
        (tree / 'mine').write_text('unsaved')
        self.age(tree.parent)
        retained()
        self.git('add', 'mine', repository=tree)
        retained()
        self.git('-c', 'user.email=fixture@example.test', '-c', 'user.name=Fixture',
                 'commit', '--quiet', '-m', 'Not yet shipped', repository=tree)
        self.age(tree.parent)
        retained()
        self.assertEqual((tree / 'mine').read_text(), 'unsaved')

    def test_expired_checkout_keeps_active_claim_and_newest_two_releases(self):
        tree, _ = self.expired_checkout()
        claim = self.work / '36-land'
        claim.mkdir()
        alias = self.parent / 'alias'
        alias.symlink_to(tree.parent)
        (claim / 'SPEC.json').write_text(json.dumps({'release': 16, 'items': [36], 'wt': str(alias / tree.name)}))
        prior, _ = self.expired_checkout(14)
        current, _ = self.expired_checkout(15)
        result = self.clean()
        self.assertCountEqual([row['path'] for row in result['removed_worktrees']],
                              [str(self.root / ('copy-%s' % n)) for n in (32, 34, 35)])
        for path in (tree, prior, current):
            self.assertIn(str(path), result['retained'])
            self.assertIn(path, cleanup.registered_worktrees(self.live))

    def test_expired_checkout_in_loose_comparison_and_standalone_seat_copy(self):
        self.work = self.root / 'evidence' / 'landing'
        self.work.mkdir(parents=True)
        self.settings.update(work=str(self.work), archive_root=str(self.parent / 'archive'))
        (self.parent / 'archive').mkdir()
        self.records[2]['items'] = [320]
        folder = self.work.parent / 'compare-320'
        folder.mkdir()
        (folder / 'binding.txt').write_text(''.join(
            f'{side} fixture head {self.head} tree {self.head}\n' for side in ('carry', 'live')))
        for name in ('carry.exit', 'live.exit', 'carry.tap', 'live.tap'):
            (folder / name).write_text('receipt')
        copies = [folder / 'control', self.root / 'item-320-control', self.root / 'item-399']
        for copy in copies:
            self.git('worktree', 'add', '--quiet', '--detach', str(copy), self.head)
        self.age(self.root)
        with patch.object(cleanup, 'Recorder') as recorder:
            recorder.return_value.binding = {'instance_id': 'fixture'}
            recorder.return_value.settings = {'workspace': 'w'}
            recorder.return_value.view.return_value = {'item': {'shipped': None}}
            result = self.clean()
        self.assertTrue((self.parent / 'archive/12/loose/compare-320/evidence/binding.txt').exists())
        self.assertEqual({row['path'] for row in result['removed_worktrees']}, set(map(str, copies[:2])))
        self.assertIn(str(copies[2]), result['retained'])
        self.assertIn(copies[2], cleanup.registered_worktrees(self.live))

    def test_cleanup_receipt_reports_internal_seat_usage_without_following_links(self):
        self.settings['workspace'] = 'w'
        seats = Path(self.settings['instance']) / 'hosted-runner/seats'
        work = seats / 'seat-test/work'
        work.mkdir(parents=True)
        (work / 'file').write_bytes(b'data' * 8192)
        (work / 'link').symlink_to(self.live)
        (seats / 'seat-external').mkdir()
        (seats / 'seat-external/work').symlink_to(self.live)
        with patch.object(cleanup, 'Recorder') as reader, \
                patch.object(backup_space, 'SEAT_WARNING', 1, create=True), \
                patch.object(backup_space, 'same_volume', return_value=True):
            reader.return_value.binding = {'instance_id': 'fixture'}
            report = self.clean()
        self.assertEqual(list(report['largest_seat_work_bytes']), [str(work)])
        self.assertEqual(report['seat_work_warnings'][0]['seat'], 'seat-test')
        self.assertTrue((work / 'file').is_file())

    def test_archives_declared_and_automatic_evidence_with_checksums(self):
        folder, _, declared = self.item(32, 12)
        payload = b'old landing proof\n'
        (declared / 'proof').write_bytes(payload)
        (declared / 'proof-link').symlink_to('proof')
        scratch = folder / 'realdata' / 'empty'
        scratch.mkdir(parents=True)
        self.item(34, 14)
        destination = self.parent / 'archive'
        destination.mkdir()
        self.settings['archive_root'] = str(destination)

        result = self.clean()
        expected = destination / '12' / '32-land'
        archived = expected / 'declared' / declared.name
        self.assertEqual((archived / 'evidence' / 'proof').read_bytes(), payload)
        manifest = json.loads((archived / 'SHA256.json').read_text())
        self.assertEqual(manifest, {'proof': hashlib.sha256(payload).hexdigest(),
                                    'proof-link': {'link': 'proof'}})
        self.assertEqual(os.readlink(archived / 'evidence' / 'proof-link'), 'proof')
        self.assertTrue((expected / 'landing' / 'realdata' / 'evidence' / 'empty').is_dir())
        self.assertTrue((expected / 'landing' / 'attempts' / 'evidence' / 'first' / 'node.out').is_file())
        self.assertFalse(declared.exists())
        self.assertFalse((folder / 'attempts').exists())
        self.assertTrue((self.work / '34-land' / 'attempts').is_dir())
        self.assertEqual(len(result['archived']), 3)
        self.assertEqual(self.clean()['archived'], [])

    def test_missing_drive_keeps_evidence_and_a_mismatched_archive_keeps_the_source(self):
        folder, _, declared = self.item(32, 12)
        (declared / 'proof').write_text('before')
        drive = self.parent / 'archive'
        self.settings['archive_root'] = str(drive)
        self.assertTrue(self.clean()['archive_unavailable'])
        self.assertTrue(declared.is_dir())
        self.assertTrue((folder / 'attempts').is_dir())
        drive.mkdir()
        archived = cleanup.archive.archive(declared, drive, Path('12/32-land/declared') / declared.name)
        (archived / 'evidence' / 'proof').write_text('bad copy')
        result = self.clean()
        self.assertTrue(declared.is_dir(), 'the original should be retained when its archive is damaged')
        self.assertIn('archive contents do not match', result['archive_skips'][0]['reason'])
        self.assertEqual((declared / 'proof').read_text(), 'before')
        self.assertFalse((folder / 'attempts').exists(), 'unrelated archival still runs')

    def test_archive_retry_finishes_a_partially_retired_source(self):
        _, _, declared = self.item(32, 12)
        (declared / 'first').write_text('one')
        (declared / 'second').write_text('two')
        drive = self.parent / 'archive'
        drive.mkdir()
        self.settings['archive_root'] = str(drive)
        original_remove = cleanup.remove_evidence

        def interrupt(path):
            if path == declared:
                (declared / 'first').unlink()
                raise OSError('interrupted removal')
            original_remove(path)

        with patch.object(cleanup, 'remove_evidence', side_effect=interrupt):
            result = self.clean()
        self.assertEqual(result['archive_skips'], [{'path': str(declared), 'reason': 'interrupted removal'}])
        self.clean()
        self.assertFalse(declared.exists())
        archived = drive / '12' / '32-land' / 'declared' / declared.name / 'evidence'
        self.assertEqual((archived / 'first').read_text(), 'one')
        self.assertEqual((archived / 'second').read_text(), 'two')

    def test_an_interrupted_copy_reuses_its_own_staging_path(self):
        _, _, declared = self.item(32, 12)
        (declared / 'proof').write_text('complete evidence')
        drive = self.parent / 'archive'
        destination = drive / '12' / '32-land' / 'declared'
        staged = destination / ('.archive-incomplete-' + declared.name)
        (staged / 'evidence').mkdir(parents=True)
        (staged / 'SOURCE').write_text(str(declared))
        (staged / 'evidence' / 'proof').write_text('half')
        self.settings['archive_root'] = str(drive)
        self.clean()
        self.assertFalse(staged.exists())
        self.assertFalse(declared.exists())
        self.assertEqual((destination / declared.name / 'evidence' / 'proof').read_text(), 'complete evidence')

    def test_undeclared_sibling_requires_every_item_to_be_released_old_and_quiet(self):
        evidence_root = self.root / 'landing-evidence'
        self.work = evidence_root / 'landing'
        self.work.mkdir(parents=True)
        self.settings['work'] = str(self.work)
        self.records[2]['items'] = [320, 321, 322, 323, 324, 484]
        destination = self.parent / 'archive'
        destination.mkdir()
        self.settings['archive_root'] = str(destination)
        old = time.time() - cleanup.QUIET_SECONDS - 10
        names = ('compare-320-321', 'compare-484', 'compare-322-399', 'carry', 'scratch',
                 'recent-323', 'unknown', 'open-324', 'operator-reference-484', 'compare-unrelated-484')
        registered = evidence_root / 'open-324'
        self.git('worktree', 'add', '--quiet', '--detach', str(registered), self.head)
        os.utime(registered / '.git', (old, old))
        for name in names:
            path = evidence_root / name
            path.mkdir(exist_ok=True)
            (path / 'receipt').write_text(name)
            if name not in ('operator-reference-484', 'compare-unrelated-484'):
                receipts = path if name == 'compare-484' else path / 'receipts'
                receipts.mkdir(exist_ok=True)
                sha = 'a' * 40
                (receipts / 'binding.txt').write_text(
                    f'carry fixture head {sha} tree {sha}\nlive fixture head {sha} tree {sha}\n')
                for member in ('carry.exit', 'live.exit', 'carry.tap', 'live.tap'):
                    (receipts / member).write_text('fixture')
            if name != 'recent-323':
                for member in [*path.rglob('*'), path]:
                    os.utime(member, (old, old))
        recorder = Mock()
        recorder.settings = {'workspace': 'fixture'}
        recorder.binding = {'instance_id': 'fixture'}
        recorder.view.return_value = {'item': {'shipped': None}}
        with patch.object(cleanup, 'Recorder', return_value=recorder):
            self.clean()
        for name in names[:2]:
            self.assertFalse((evidence_root / name).exists())
            self.assertTrue((destination / '12' / 'loose' / name / 'evidence' / 'receipt').is_file())
        unrelated = evidence_root / 'operator-reference-484'
        self.assertTrue(unrelated.is_dir(), 'an unrelated directory with a shipped number must stay')
        self.assertEqual((unrelated / 'receipt').read_text(), 'operator-reference-484')
        for name in names[2:]:
            self.assertTrue((evidence_root / name).is_dir(), name)


class PublishedWork(kit_fixture.Seat):
    def published_fixture(self, releases_ahead=()):
        live = Path(self.settings['live'])
        seat_work = self.root / 'seat-work'
        seat_work.mkdir()
        self.settings['cleanup_root'] = str(seat_work)
        self.write_config()

        def git(*args):
            return subprocess.check_output(['git', '-C', str(live), *args], text=True).strip()

        git('init', '--quiet')
        git('-c', 'user.email=fixture@example.test', '-c', 'user.name=Fixture',
            'commit', '--quiet', '--allow-empty', '-m', 'Synthetic live')
        head = git('rev-parse', 'HEAD')
        checkout = seat_work / 'item-copy'
        git('worktree', 'add', '--quiet', '--detach', str(checkout), head)
        evidence = seat_work / 'item-evidence'
        evidence.mkdir()
        folder = self.folder()
        spec = json.loads((folder / 'SPEC.json').read_text())
        described = self.run_kit('cleanup_released_work.py', '--describe-copy', checkout.name)
        self.assertEqual(described.returncode, 0, described.stdout + described.stderr)
        spec.update(release=9, cleanup={
            'worktrees': [json.loads(described.stdout)], 'evidence': [evidence.name],
        })
        (folder / 'SPEC.json').write_text(json.dumps(spec))
        attempt = folder / 'attempts' / '1'
        attempt.mkdir(parents=True)
        (attempt / 'land.exit').write_text('0\n')
        (Path(self.settings['posts']) / 'release-9.post.txt').write_text('Evidence: synthetic\n')
        (self.kit / 'post_dossier.sh').write_text("printf 'posted fixture\\n'\n")
        (self.kit / 'cards_add.py').write_text("print('on the page: fixture')\n")
        (self.kit / 'verify_published_release.py').write_text(
            'import sys\nfrom pathlib import Path\nPath(sys.argv[4]).write_text("{}\\n")\n'
            'print("verified published release fixture")\n')
        binding = {'instance_id': 'landing-fixture', 'actor_id': 'tester'}
        releases = [
            {'release': number, 'items': [item], 'source': 'deploy', 'commit': head,
             'evidence': str(Path(self.settings['work']) / f'{item}-land' / 'deploy')}
            for number, item in [*releases_ahead, (9, 1300)]
        ]
        (live / 'bin' / 'aim-next').write_text(
            'import json,sys\n'
            f'binding = {binding!r}\n'
            'if sys.argv[-1] == "binding":\n'
            '    print(json.dumps({"v": 1, "binding": binding}))\n'
            'else:\n'
            '    query = json.load(sys.stdin)\n'
            '    assert query["binding"] == binding\n'
            '    assert query["view"]["name"] == "releases"\n'
            f'    print(json.dumps({{"instance_id": "landing-fixture", "items": {releases!r}, "next_cursor": None}}))\n'
        )
        (live / 'bin' / 'aim-next-admin').write_text(
            'import json, sys\n'
            'from pathlib import Path\n'
            'assert sys.argv[1] == "record-release-disk"\n'
            'receipt = json.loads(Path(sys.argv[-1]).read_text())\n'
            f'assert receipt["commit"] == {head!r}\n'
            'assert receipt["before_bytes"] > 0 and receipt["after_bytes"] > 0\n'
            'print(json.dumps({"recorded": True}))\n')
        return folder, attempt, checkout, evidence, seat_work

    def phases_lines(self, folder):
        phases, = folder.glob('publish-*/phases.txt')
        return phases, phases.read_text().splitlines()

    def test_publication_runs_cleanup_after_the_dossier_and_card(self):
        folder, attempt, checkout, evidence, seat_work = self.published_fixture()

        result = self.run_kit('publish.sh', '1300', attempt)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        phases, lines = self.phases_lines(folder)
        self.assertEqual(lines,
                         ['evidence exit 0', 'dossier exit 0', 'card exit 0', 'on-live not reached',
                          'verify exit 0', 'cleanup exit 0'])
        self.assertEqual((phases.parent / 'published-release').read_text(), '9\n')
        self.assertTrue((phases.parent / 'RELEASE-VERIFICATION.json').is_file())
        self.assertFalse(checkout.exists())
        self.assertTrue(evidence.exists())
        records = self.released_work_records(seat_work)
        self.assertEqual(len(records), 1)
        receipt = records[0]
        self.assertEqual(receipt['release'], 9)
        self.assertGreater(receipt['free_bytes'], 0)
        reading = receipt['disk-freed']
        self.assertEqual(reading['bytes'], reading['after_bytes'] - reading['before_bytes'])
        again = self.run_kit('publish.sh', '1300', attempt)
        self.assertEqual(again.returncode, 0, again.stdout + again.stderr)
        latest = json.loads((seat_work / '.released-work.jsonl').read_text().splitlines()[-1])
        self.assertEqual(latest['disk-freed'], reading)

    def released_work_records(self, seat_work):
        raw = str((seat_work / '.released-work.jsonl').read_text())
        return [json.loads(line) for line in raw.splitlines()]

    def test_publication_finishes_cleanup_when_the_backup_mount_is_detached(self):
        folder, attempt, checkout, _, seat_work = self.published_fixture(releases_ahead=((10, 1301),))
        shutil.copyfile(kit_fixture.ROOT / 'tools' / 'backup_retention.py', self.kit.parent / 'backup_retention.py')
        instance = Path(self.settings['instance'])
        instance.mkdir()
        volumes = self.root / 'volumes'
        mount = volumes / 'backup-ssd'
        backups = mount / 'backups'
        backups.mkdir(mode=0o700, parents=True)
        legacy = instance / 'backups' / 'pre-deploy-20261208T120000' / 'manifest.json'
        legacy.parent.mkdir(parents=True)
        legacy.write_text('legacy rollback fixture')
        legacy_stat = legacy.stat()
        mounted = self.root / 'mounted'
        # Wrap the isolated copy of config.py so mount state toggles cleanly without rewriting source text.
        (self.kit / 'config.py').rename(self.kit / '_real_config.py')
        (self.kit / 'config.py').write_text(
            'import sys\n'
            'from pathlib import Path\n'
            'sys.path.insert(0, str(Path(__file__).resolve().parent))\n'
            'import _real_config\n'
            'from _real_config import *\n'
            'def backup_directory(instance, setting=None, *, create=False):\n'
            f'    volumes = Path({str(volumes)!r})\n'
            '    if setting is not None:\n'
            '        target = Path(setting)\n'
            '        if volumes in target.parents:\n'
            '            mount = volumes / target.relative_to(volumes).parts[0]\n'
            f'            if not Path({str(mounted)!r}).exists():\n'
            "                raise BackupMountUnavailable('SSD not attached: %s' % mount)\n"
            '    return _real_config.backup_directory(instance, setting, create=create)\n'
            "if __name__ == '__main__':\n"
            '    sys.exit(_real_config.main(sys.argv[1:]))\n')
        deploy = Path(self.settings['coordinator']) / 'deploy-trains.json'
        deploy.write_text(json.dumps({'instance': str(instance), 'backup_root': str(backups)}))
        source = test_recovery_activation.RecoveryActivationCase(methodName='runTest')
        self.addCleanup(source.doCleanups)
        source.setUp()

        def write_bundles(landing, item, day):
            premerge = source.backup(name=backups / f'pre-merge-{item}-202612{day:02}T120000')
            rollback = source.backup(name=backups / f'pre-deploy-202612{day:02}T120000')
            (landing / 'BACKUP-VERIFIED.json').write_text(json.dumps(dict(premerge, verified=True)))
            (landing / 'deploy').mkdir()
            (landing / 'deploy' / '04-backup.json').write_text(json.dumps({
                'exit': 0, 'path': rollback['bundle_path'], 'stdout': json.dumps(rollback),
            }))
            return Path(premerge['bundle_path']), Path(rollback['bundle_path'])

        live_head = cleanup.command(['git', '-C', self.settings['live'], 'rev-parse', 'HEAD']).strip()
        (self.kit / 'verify_published_release.py').write_text(
            'import json, sys\nfrom pathlib import Path\n'
            "proof = {'instance_id': 'landing-fixture', 'items': [int(sys.argv[2])], "
            f"'release': int(sys.argv[3]), 'commit': {live_head!r}}}\n"
            'Path(sys.argv[4]).write_text(json.dumps(proof))\n'
            'print("verified published release fixture")\n')
        premerge, rollback = write_bundles(folder, 1300, 9)

        result = self.run_kit('publish.sh', '1300', attempt)

        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        _, lines = self.phases_lines(folder)
        self.assertEqual(lines[-2:], ['verify exit 0', 'cleanup exit 0'])
        self.assertFalse(checkout.exists())
        records = self.released_work_records(seat_work)
        self.assertEqual(len(records), 1)
        record = records[0]
        self.assertEqual(record['disk-freed']['release'], 9)
        self.assertEqual(record['backups']['retained'], [
            {'path': str(backups), 'reason': f'SSD not attached: {mount}'},
        ])
        self.assertTrue(premerge.is_dir())
        self.assertTrue(rollback.is_dir())
        self.assertTrue(legacy.is_file())
        after_detached = legacy.stat()
        self.assertEqual((after_detached.st_ino, after_detached.st_size, after_detached.st_mtime_ns),
                         (legacy_stat.st_ino, legacy_stat.st_size, legacy_stat.st_mtime_ns))

        mounted.touch()
        following = self.folder('1301')
        spec_path = following / 'SPEC.json'
        following_spec = {
            'items': [1301], 'wt': str(Path(self.settings['worktrees']) / 'tester-land-1301'),
            'guard': self.settings['guard'], 'kind': 'ordinary', 'execution_changes': [],
            'cleanup': {'worktrees': [], 'evidence': []}, 'piece': None, 'topic': None,
            'release': 10, 'title': None, 'review': None, 'review_head': None, 'approved_head': None, 'pr': None,
        }
        spec_path.write_text(json.dumps(following_spec))
        (Path(self.settings['posts']) / 'release-10.post.txt').write_text('Evidence: synthetic\n')
        following_attempt = following / 'attempts' / '1'
        following_attempt.mkdir(parents=True)
        (following_attempt / 'land.exit').write_text('0\n')
        _, newest_rollback = write_bundles(following, 1301, 10)
        attached = self.run_kit('publish.sh', '1301', following_attempt)

        self.assertEqual(attached.returncode, 0, attached.stdout + attached.stderr)
        record = self.released_work_records(seat_work)[-1]
        self.assertEqual(record['disk-freed']['release'], 10)
        self.assertEqual(record['backups']['rollback'], str(newest_rollback))
        self.assertIn(str(premerge), record['backups']['removed'])
        self.assertFalse(premerge.exists())
        self.assertTrue((folder / 'PREMERGE-MANIFEST.json').is_file())
        self.assertTrue(rollback.is_dir())
        self.assertTrue(newest_rollback.is_dir())
        self.assertTrue(legacy.is_file())
        after_attached = legacy.stat()
        self.assertEqual((after_attached.st_ino, after_attached.st_size, after_attached.st_mtime_ns),
                         (legacy_stat.st_ino, legacy_stat.st_size, legacy_stat.st_mtime_ns))

    def test_a_landing_without_optional_cleanup_roots_still_records_disk_space(self):
        _, attempt, checkout, _, _ = self.published_fixture()
        del self.settings['cleanup_root']
        self.write_config()
        result = self.run_kit('publish.sh', '1300', attempt)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        record = json.loads((Path(self.settings['work']) / '.released-work.jsonl').read_text())
        self.assertEqual(record['disk-freed']['release'], 9)
        self.assertTrue(checkout.exists())

    def published_carry_fixture(self):
        folder, attempt, checkout, _, seat_work = self.published_fixture()
        self.settings.update(clone=self.settings['live'], worktrees=str(seat_work))
        self.write_config()
        spec_path = folder / 'SPEC.json'
        spec = json.loads(spec_path.read_text())
        carry = seat_work / 'carry'
        repository = self.settings['live']
        head = subprocess.check_output(['git', '-C', repository, 'rev-parse', 'HEAD'], text=True).strip()
        subprocess.run(['git', '-C', repository, 'worktree', 'add', '-q', '--detach', str(carry), head], check=True)
        spec_path.write_text(json.dumps(dict(spec, wt=str(carry), source=head)))
        return attempt, checkout, carry

    def test_verified_publication_retry_removes_only_the_recorded_carry(self):
        attempt, checkout, carry = self.published_carry_fixture()
        refused = self.run_kit('cleanup_released_work.py', '--record-carry', attempt, checkout)
        self.assertNotEqual(refused.returncode, 0)
        self.assertIn('must name the worktree in SPEC.json', refused.stderr)
        recorded = self.run_kit('cleanup_released_work.py', '--record-carry', attempt, carry)
        self.assertEqual(recorded.returncode, 0, recorded.stdout + recorded.stderr)
        verify = self.kit / 'verify_published_release.py'
        passing = verify.read_text()
        verify.write_text('raise SystemExit("fixture verification failed")\n')
        failed = self.run_kit('publish.sh', '1300', attempt)
        self.assertNotEqual(failed.returncode, 0)
        self.assertTrue(carry.is_dir())
        verify.write_text(passing)
        passed = self.run_kit('publish.sh', '1300', attempt)
        self.assertEqual(passed.returncode, 0, passed.stdout + passed.stderr)
        self.assertFalse(carry.exists())
        result = json.loads((carry.parent / '.released-work.jsonl').read_text())
        self.assertNotIn(str(carry), [row['path'] for row in result['retained_by_seat']])

    def test_publication_retry_retains_a_carry_claimed_by_a_new_landing(self):
        self.assert_publication_retry_keeps_claimed_carry(carry_receipt=False)

    def test_publication_retry_retains_a_checkout_claimed_by_another_carry_receipt(self):
        self.assert_publication_retry_keeps_claimed_carry(carry_receipt=True)

    def test_unshipped_spec_alone_keeps_unlocked_carry_on_publication_retry(self):
        self.assert_publication_retry_keeps_claimed_carry(carry_receipt=False, spec_only=True)

    def test_publication_retry_retains_legacy_claim_after_cleanup_opt_out(self):
        self.assert_publication_retry_keeps_claimed_carry(carry_receipt=False, opt_out=True)

    def assert_publication_retry_keeps_claimed_carry(self, *, carry_receipt, opt_out=False, spec_only=False):
        attempt, _, carry = self.published_carry_fixture()
        recorded = self.run_kit('cleanup_released_work.py', '--record-carry', attempt, carry)
        self.assertEqual(recorded.returncode, 0, recorded.stdout + recorded.stderr)
        repo = ['git', '-C', self.settings['live']]
        subprocess.run([*repo, 'worktree', 'lock', str(carry)], check=True)
        first = self.run_kit('publish.sh', '1300', attempt)
        self.assertEqual(first.returncode, 0, first.stdout + first.stderr)
        self.assertTrue(carry.is_dir())
        subprocess.run([*repo, 'worktree', 'unlock', str(carry)], check=True)
        new = self.folder('1301')
        spec_path = new / 'SPEC.json'
        spec = json.loads(spec_path.read_text())
        copy = cleanup.describe_copy(self.settings, carry.name)
        spec['release'] = 10
        if carry_receipt or spec_only:
            spec.update(wt=str(carry), source=copy['head'])
            spec.pop('cleanup', None)
        else:
            if opt_out:
                copy = {'path': copy['path'], 'head': copy['head']}
            spec['cleanup'] = {'worktrees': [copy], 'evidence': []}
        spec_path.write_text(json.dumps(spec))
        if carry_receipt:
            new_attempt = new / 'attempts' / 'newer'
            new_attempt.mkdir(parents=True)
            recorded = self.run_kit('cleanup_released_work.py', '--record-carry', new_attempt, carry)
            self.assertEqual(recorded.returncode, 0, recorded.stdout + recorded.stderr)
        ledger_root = carry.parent
        if opt_out:
            del self.settings['cleanup_root']
            self.write_config()
            ledger_root = Path(self.settings['work'])
            attempt = Path(os.path.relpath(attempt))
        for _ in range(2 if spec_only else 1):
            again = self.run_kit('publish.sh', '1300', attempt)
            self.assertEqual(again.returncode, 0, again.stdout + again.stderr)
            self.assertTrue(carry.is_dir())
            self.assertIn(carry, cleanup.registered_worktrees(self.settings['live']))
            result = json.loads(self.wait_for_landing_file(ledger_root / '.released-work.jsonl').splitlines()[-1])
            self.assertIn({'seat': 'tester', 'path': str(carry), 'reason': 'another declaration claims this carry checkout'},
                          result['retained_by_seat'])
            self.assertNotIn(str(carry), [row['path'] for row in result['removed_worktrees']])

    def test_measurement_only_does_not_retire_a_legacy_landing_after_opt_out(self):
        folder, attempt, checkout, evidence, _ = self.published_fixture(releases_ahead=((11, 1302), (10, 1301)))
        (folder / 'publish-before').mkdir()
        (folder / 'publish-before' / 'published-release').write_text('9\n')
        del self.settings['cleanup_root']
        self.write_config()
        result = self.run_kit('cleanup_released_work.py', '1302', '11')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertTrue(attempt.exists())
        self.assertTrue(checkout.exists())
        self.assertTrue(evidence.exists())

    def test_verification_failure_retains_the_work_and_publication_can_retry(self):
        folder, attempt, checkout, _, _ = self.published_fixture()
        verifier = self.kit / 'verify_published_release.py'
        calls = self.root / 'on-live-calls'
        hook = self.root / 'on-live.sh'
        hook.write_text("printf 'call\\n' >> " + shlex.quote(str(calls)) + "\nprintf 'ran hook\\n'\n")
        self.settings['on_live'] = '/bin/bash ' + shlex.quote(str(hook))
        self.write_config()
        passing = verifier.read_text()
        verifier.write_text('import sys\nsys.exit("mismatched artifact")\n')
        result = self.run_kit('publish.sh', '1300', attempt)
        self.assertNotEqual(result.returncode, 0)
        self.assertTrue(checkout.exists())
        publications = list(folder.glob('publish-*/published-release'))
        self.assertEqual(len(publications), 1, 'record publication even when verification fails')
        self.assertEqual(publications[0].read_text(), '9\n')
        self.assertEqual(list(folder.glob('publish-*/postpublication-complete')), [])
        verifier.write_text(passing)
        result = self.run_kit('publish.sh', '1300', attempt)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertFalse(checkout.exists())
        self.assertEqual(calls.read_text().splitlines(), ['call'])
        completed, = folder.glob('publish-*/postpublication-complete')
        self.assertIn('verify exit 0', (completed.parent / 'phases.txt').read_text())
        self.assertIn('on-live not reached', (completed.parent / 'phases.txt').read_text())

    def test_judged_publication_uses_the_same_verification_and_cleanup(self):
        folder, attempt, checkout, _, _ = self.published_fixture()
        specification = folder / 'SPEC.json'
        specification.write_text(json.dumps(dict(json.loads(specification.read_text()), kind='judged-first')))
        (attempt / 'land.exit').unlink()
        result = self.run_kit('publish.sh', '1300', folder, '--judged')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        publication, = folder.glob('publish-*/RELEASE-VERIFICATION.json')
        self.assertEqual((publication.parent / 'published-release').read_text(), '9\n')
        self.assertFalse(checkout.exists())

    def test_publication_recovery_after_two_intervening_releases(self):
        folder, attempt, _, evidence, _ = self.published_fixture(releases_ahead=((11, 1302), (10, 1301)))
        failure = folder / 'publish-failed'
        failure.mkdir()
        (failure / 'phases.txt').write_text('dossier exit 0\ncard exit 1\n')

        def newest_cleanup():
            result = self.run_kit('cleanup_released_work.py', '1302', '11')
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

        newest_cleanup()
        self.assertEqual((attempt / 'land.exit').read_text(), '0\n')
        self.assertTrue(evidence.exists())
        recovered = self.run_kit('publish.sh', '1300', attempt)
        self.assertEqual(recovered.returncode, 0, recovered.stdout + recovered.stderr)
        completed, = folder.glob('publish-*/published-release')
        self.assertEqual(completed.read_text(), '9\n')
        self.assertIn('cleanup exit 0', (completed.parent / 'phases.txt').read_text())
        self.assertTrue((attempt / 'land.exit').exists())

        newest_cleanup()
        self.assertFalse(attempt.exists())
        self.assertFalse(evidence.exists())
        self.assertTrue(completed.exists())
        self.assertTrue((completed.parent / 'phases.txt').exists())


if __name__ == '__main__':
    unittest.main()
