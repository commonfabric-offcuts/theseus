from __future__ import annotations

from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest

from aim_next import speed_checks
from tools import release_speed


class SpeedGateCase(unittest.TestCase):
    def test_timing_floor_uses_separated_samples_and_the_live_median(self):
        timing = speed_checks.definitions()[0]
        for live, candidate, tripped in (
            ([20, 22, 24], [25, 26, 27], False),
            ([20, 22, 24], [29, 30, 31], False),   # Exactly 5 ms.
            ([20, 22, 24], [30, 31, 32], True),
            ([80, 100, 120], [135, 140, 150], False),  # Exactly 15% of the Live median.
            ([80, 100, 120], [136, 140, 150], True),
            ([80, 100, 120], [110, 130, 150], False),  # Overlapping samples.
        ):
            with self.subTest(live=live, candidate=candidate):
                self.assertEqual(speed_checks.timing_trips(timing, live, candidate), tripped)

    def test_runtime_identity_reads_the_three_trees_at_the_exact_commits(self):
        with TemporaryDirectory(prefix="speed-trees-") as folder:
            repo = Path(folder)

            def git(*args):
                return subprocess.check_output(
                    ["git", "-C", folder, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", *args],
                    stderr=subprocess.STDOUT, text=True).strip()

            def commit(words):
                git("add", "-A")
                git("commit", "-qm", words)
                return git("rev-parse", "HEAD")

            git("init", "-q")
            for name in ("aim_next", "web", "tools"):
                tree = repo / name
                tree.mkdir()
                (tree / "fixture").write_text("original\n")
            live = commit("Live")
            (repo / "README.md").write_text("docs only\n")
            docs = commit("Docs")
            (repo / "tools" / "fixture").write_text("changed tools\n")
            tools = commit("Tool change")
            live_trees = release_speed.runtime_trees(repo, live)
            self.assertEqual(set(live_trees), {"aim_next", "web", "tools"})
            self.assertEqual(release_speed.runtime_trees(repo, docs), live_trees)
            self.assertNotEqual(release_speed.runtime_trees(repo, tools), live_trees)

            def archive(commit_id):
                return release_speed.archive(repo, commit_id, repo / ("src-" + commit_id),
                                             repo / (commit_id + ".tar"))

            docs_archive = archive(docs)
            self.assertEqual(archive(live), docs_archive)
            git("checkout", "--quiet", docs)
            (repo / ".gitattributes").write_text("web/fixture export-ignore\n")
            # Keep the archives and extracted fixtures out of the commit.
            git("add", ".gitattributes")
            git("commit", "-qm", "Filter a file at archive time")
            filtered = git("rev-parse", "HEAD")
            self.assertEqual(release_speed.runtime_trees(repo, filtered), live_trees)
            self.assertNotEqual(archive(filtered), docs_archive)
