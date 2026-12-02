import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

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

    def item(self, item, release, *, dirty=False, tree_name=None):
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
        spec = {'release': release, 'items': [item], 'cleanup': {
            'worktrees': [{'path': tree.name, 'head': self.head}], 'evidence': [evidence.name],
        }}
        (folder / 'SPEC.json').write_text(json.dumps(spec))
        return folder, tree, evidence

    def clean(self, item=35, release=15):
        with patch.object(cleanup, 'releases', return_value=self.records):
            return cleanup.clean(self.settings, item, release)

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
        spec.update(release=9, cleanup={
            'worktrees': [{'path': checkout.name, 'head': head}], 'evidence': [evidence.name],
        })
        (folder / 'SPEC.json').write_text(json.dumps(spec))
        attempt = folder / 'attempts' / '1'
        attempt.mkdir(parents=True)
        (attempt / 'land.exit').write_text('0\n')
        (Path(self.settings['posts']) / 'release-9.post.txt').write_text('Evidence: synthetic\n')
        (self.kit / 'post_dossier.sh').write_text("printf 'posted fixture\\n'\n")
        (self.kit / 'cards_add.py').write_text("print('on the page: fixture')\n")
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
        return folder, attempt, checkout, evidence, seat_work

    def test_publication_runs_cleanup_after_the_dossier_and_card(self):
        folder, attempt, checkout, evidence, seat_work = self.published_fixture()

        result = self.run_kit('publish.sh', '1300', attempt)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        phases, = folder.glob('publish-*/phases.txt')
        self.assertEqual(phases.read_text().splitlines(),
                         ['evidence exit 0', 'dossier exit 0', 'card exit 0', 'on-live not reached', 'cleanup exit 0'])
        self.assertEqual((phases.parent / 'published-release').read_text(), '9\n')
        self.assertFalse(checkout.exists())
        self.assertTrue(evidence.exists())
        receipt = json.loads((seat_work / '.released-work.jsonl').read_text())
        self.assertEqual(receipt['release'], 9)
        self.assertGreater(receipt['free_bytes'], 0)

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
