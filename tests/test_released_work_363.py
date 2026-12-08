from __future__ import annotations

from contextlib import redirect_stdout
import fcntl
import hashlib
import io
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from aim_next.work_copies import prepare_source, save_source
from aim_next.cli_outcome import PipelineVerbs

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools' / 'landing'))
import cleanup_released_work as cleanup  # noqa: E402
import test_landing_kit as kit_fixture  # noqa: E402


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
                                    broker=None, profile='/fixture/profile.json', work_copy=[], keep_evidence=[]),
            profile=SimpleNamespace(db_path=self.parent / 'instance' / 'data.sqlite3'),
            binding={'instance_id': 'fixture', 'actor_id': 'blue'},
            view=Mock(return_value={'workspace_id': 'w', 'piece_revision': 6}),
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
                                  broker='/fixture/socket', profile=None, work_copy=[], keep_evidence=[])
        actor = SimpleNamespace(
            options=options, profile=SimpleNamespace(db_path=self.parent / 'instance' / 'data.sqlite3',
                                                     outbox_path=seat / 'outbox'),
            binding={'instance_id': 'fixture', 'actor_id': 'blue'},
            view=Mock(return_value={'workspace_id': 'w', 'piece_revision': 6}),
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

    def test_periodic_archive_moves_only_verified_old_evidence_and_owned_old_test_folders(self):
        folder, tree, declared = self.item(32, 12)
        _, fresh_tree, fresh_evidence = self.item(35, 15)
        (declared / "proof").write_text("original evidence")
        drive = self.parent / "archive"
        drive.mkdir()
        self.settings["archive_root"] = str(drive)
        tests_root = self.parent / "managed-test-temp"
        old = time.time() - 2 * cleanup.host_work.TEMP_MAX_AGE
        with patch.object(cleanup.host_work, "TEST_TEMP", tests_root), patch.dict(
                os.environ, {"THESEUS_LOCK_DIR": str(self.parent / "locks")}), patch.object(
                cleanup, "releases", return_value=self.records), patch.object(
                cleanup, "different_volume", return_value=True), patch.object(
                cleanup.host_work, "has_open_files", side_effect=lambda path: path.name == "busy"), redirect_stdout(io.StringIO()):
            managed = cleanup.host_work.test_temp(instance=self.settings["instance"])
            stale, recent, busy = (managed / name for name in ("expired", "recent", "busy"))
            for path in (stale, recent, busy):
                path.mkdir()
                (path / "reading").write_text(path.name)
            for path in (stale, busy):
                os.utime(path / "reading", (old, old))
                os.utime(path, (old, old))
            result = cleanup.archive_due(self.settings)
            self.assertEqual(result["release"], 15)
            self.assertFalse(stale.exists())
            self.assertFalse(declared.exists())
            self.assertFalse((folder / "attempts").exists())
            for path in (recent, busy, folder / "SPEC.json", folder / "publish-first", tree, fresh_tree, fresh_evidence):
                self.assertTrue(path.exists(), path)
            reading = drive / "test-temp" / managed.name / "expired" / "evidence" / "reading"
            self.assertEqual(reading.read_text(), "expired")
            self.assertEqual(cleanup.archive_due(self.settings)["archived"], [])
            ledger = self.root / ".scheduled-archive.jsonl"
            passes = [json.loads(line) for line in ledger.read_text().splitlines()]
            self.assertEqual([entry["release"] for entry in passes], [15, 15])
            self.assertEqual(passes[0]["archived"], result["archived"])
            self.assertGreaterEqual(passes[0]["free_bytes"], 0)

    def test_periodic_archive_refuses_same_volume_or_unavailable_drive_and_defers_when_busy(self):
        _, tree, declared = self.item(32, 12)
        drive = self.parent / "archive"
        self.settings["archive_root"] = str(drive)
        with patch.dict(os.environ, {"THESEUS_LOCK_DIR": str(self.parent / "locks")}), redirect_stdout(io.StringIO()):
            self.assertEqual(cleanup.archive_due(self.settings)["status"], "archive unavailable")
            drive.mkdir()
            self.assertEqual(cleanup.archive_due(self.settings)["status"], "archive on source volume")
            with cleanup.host_work.comparison():
                self.assertEqual(cleanup.archive_due(self.settings)["status"], "busy")
            with cleanup.host_work.lock("landing-running", fcntl.LOCK_EX):
                self.assertEqual(cleanup.archive_due(self.settings)["status"], "busy")
            with cleanup.host_work.lock("landing-pending", fcntl.LOCK_EX):
                self.assertEqual(cleanup.archive_due(self.settings)["status"], "busy")
            with cleanup.released_work_lock(self.settings, fcntl.LOCK_EX):
                self.assertEqual(cleanup.archive_due(self.settings)["status"], "busy")
        self.assertTrue(tree.exists())
        self.assertTrue(declared.exists())

    def test_periodic_archive_keeps_source_when_archived_file_is_corrupt(self):
        _, tree, declared = self.item(32, 12)
        (declared / "proof").write_text("original")
        drive = self.parent / "archive"
        drive.mkdir()
        self.settings["archive_root"] = str(drive)
        archived = cleanup.archive.archive(declared, drive, Path("12/32-land/declared") / declared.name)
        (archived / "evidence" / "proof").write_text("changed")
        with patch.dict(os.environ, {"THESEUS_LOCK_DIR": str(self.parent / "locks")}), patch.object(
                cleanup, "releases", return_value=self.records), patch.object(
                cleanup, "different_volume", return_value=True), patch.object(
                cleanup.host_work, "TEST_TEMP", self.parent / "absent-temp"), patch.object(
                cleanup.host_work, "has_open_files", return_value=False), redirect_stdout(io.StringIO()):
            result = cleanup.archive_due(self.settings)
        self.assertEqual((declared / "proof").read_text(), "original")
        self.assertTrue(tree.exists())
        self.assertIn("archive contents do not match", result["archive_skips"][0]["reason"])

    def test_publication_defers_old_test_folder_on_missing_drive_and_periodic_run_retries_it(self):
        drive = self.parent / "archive"
        self.settings["archive_root"] = str(drive)
        old = time.time() - 2 * cleanup.host_work.TEMP_MAX_AGE
        archive = cleanup.archive.archive
        copies = []

        def checked_copy(source, root, relative):
            if source.parent.name == cleanup.host_work.ARCHIVE_HOLD:
                with cleanup.host_work.lock(lease, fcntl.LOCK_SH | fcntl.LOCK_NB):
                    copies.append(source)
                    if len(copies) == 1:
                        raise OSError("interrupted SSD copy")
            return archive(source, root, relative)

        with patch.dict(os.environ, {"THESEUS_LOCK_DIR": str(self.parent / "locks")}), patch.object(
                cleanup.host_work, "TEST_TEMP", self.parent / "owned-temp"), patch.object(
                cleanup.host_work, "has_open_files", return_value=False), patch.object(
                cleanup, "releases", return_value=self.records), patch.object(
                cleanup, "different_volume", return_value=True), patch.object(
                cleanup.archive, "archive", side_effect=checked_copy), redirect_stdout(io.StringIO()):
            instance = self.settings["instance"]
            managed = cleanup.host_work.test_temp(instance=instance)
            _, lease = cleanup.host_work.temp_scope(instance)
            stale = managed / "old-test"
            stale.mkdir()
            details = stale / "details"
            details.write_text("disposable test output")
            loose = managed / "loose"
            loose.write_text("expired scratch")
            for path in (stale, details, loose):
                os.utime(path, (old, old))

            publication = self.clean()["test_temp"]
            self.assertEqual(publication["archive_status"], "deferred")
            self.assertEqual(publication["archive_reason"], "archive unavailable")
            self.assertIn(str(stale), publication["retained"])
            self.assertIn(str(loose), publication["removed"])
            self.assertTrue(details.is_file())
            self.assertFalse(loose.exists())

            drive.mkdir()
            interrupted = cleanup.archive_due(self.settings)
            held = managed / cleanup.host_work.ARCHIVE_HOLD / stale.name
            self.assertEqual(interrupted["archive_skips"][0]["reason"], "interrupted SSD copy")
            self.assertFalse(stale.exists())
            self.assertTrue((held / details.name).is_file())
            cleanup.host_work.sweep_test_temp(instance)
            self.assertTrue((held / details.name).is_file())

            resumed = cleanup.archive_due(self.settings)
            self.assertEqual(copies, [held, held])
            self.assertFalse(held.exists())
            self.assertIn(str(stale), resumed["test_temp"]["removed"])
            saved = drive / "test-temp" / managed.name / stale.name / "evidence" / details.name
            self.assertEqual(saved.read_text(), "disposable test output")

    def test_periodic_archive_records_release_refusal_in_its_ledger(self):
        _, _, declared = self.item(32, 12)
        drive = self.parent / "archive"
        drive.mkdir()
        self.settings["archive_root"] = str(drive)
        self.records[0]["commit"] = "a" * 40
        with patch.dict(os.environ, {"THESEUS_LOCK_DIR": str(self.parent / "locks")}), patch.object(
                cleanup, "releases", return_value=self.records), patch.object(cleanup, "different_volume", return_value=True):
            result = cleanup.archive_due(self.settings)
        self.assertEqual(result["status"], "refused")
        self.assertIn("does not match the live checkout", result["reason"])
        logged = json.loads((self.root / ".scheduled-archive.jsonl").read_text())
        self.assertEqual(logged["reason"], result["reason"])
        self.assertTrue(declared.exists())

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
            {'release': number, 'items': [item], 'source': 'deploy', 'commit': head}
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

    def test_publication_runs_cleanup_after_the_dossier_and_card(self):
        folder, attempt, checkout, evidence, seat_work = self.published_fixture()

        result = self.run_kit('publish.sh', '1300', attempt)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        phases, = folder.glob('publish-*/phases.txt')
        self.assertEqual(phases.read_text().splitlines(),
                         ['evidence exit 0', 'dossier exit 0', 'card exit 0', 'on-live not reached',
                          'verify exit 0', 'cleanup exit 0'])
        self.assertEqual((phases.parent / 'published-release').read_text(), '9\n')
        self.assertTrue((phases.parent / 'RELEASE-VERIFICATION.json').is_file())
        self.assertFalse(checkout.exists())
        self.assertTrue(evidence.exists())
        receipt = json.loads((seat_work / '.released-work.jsonl').read_text())
        self.assertEqual(receipt['release'], 9)
        self.assertGreater(receipt['free_bytes'], 0)
        reading = receipt['disk-freed']
        self.assertEqual(reading['bytes'], reading['after_bytes'] - reading['before_bytes'])
        again = self.run_kit('publish.sh', '1300', attempt)
        self.assertEqual(again.returncode, 0, again.stdout + again.stderr)
        latest = json.loads((seat_work / '.released-work.jsonl').read_text().splitlines()[-1])
        self.assertEqual(latest['disk-freed'], reading)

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

    def test_publication_retry_retains_legacy_claim_after_cleanup_opt_out(self):
        self.assert_publication_retry_keeps_claimed_carry(carry_receipt=False, opt_out=True)

    def assert_publication_retry_keeps_claimed_carry(self, *, carry_receipt, opt_out=False):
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
        if carry_receipt:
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
        again = self.run_kit('publish.sh', '1300', attempt)
        self.assertEqual(again.returncode, 0, again.stdout + again.stderr)
        self.assertTrue(carry.is_dir())
        result = json.loads(self.wait_for_landing_file(ledger_root / '.released-work.jsonl').splitlines()[-1])
        self.assertIn({'seat': 'tester', 'path': str(carry), 'reason': 'another declaration claims this carry checkout'},
                      result['retained_by_seat'])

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
