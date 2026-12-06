from __future__ import annotations

from pathlib import Path
import json
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

from aim_next import speed_checks
from fixtures.scale_1250 import open_seed
from tools import release_speed, release_speed_fixture


class SpeedGateCase(unittest.TestCase):
    def test_release_speed_fixture_surfaces_agent_activity_and_outputs(self):
        checkout = Path(__file__).resolve().parents[1]
        with TemporaryDirectory(prefix="speed-agents-") as folder:
            root = Path(folder) / "seed"
            output = subprocess.check_output([
                sys.executable, "-I", str(checkout / "tools/release_speed_fixture.py"),
                str(checkout), str(root), "--quick", "--seed-only",
            ])
            fixture = json.loads(output)
            store, ledger = open_seed(root)

            def fixture_view(name, **args):
                answer = store.view("reader", name, args)
                self.assertNotIn("error", answer, answer)
                return answer

            rail = fixture_view("workspace_topics", workspace_id="w", limit=7)["items"]
            self.assertLessEqual({fixture["target_topic"], fixture["medium_topic"]},
                                 {row["id"] for row in rail})

            agents = fixture["agent_activity"]
            self.assertEqual(len(agents), 8)
            plan = release_speed_fixture.activity_plan(quick=False)
            self.assertEqual(plan["scale-triage"], {"commands": 50_000, "posts": 6500, "hosted_turns": 6000})
            self.assertEqual(plan["scale-builder"], {"commands": 25_000, "posts": 7500, "hosted_turns": 3000})
            self.assertEqual(agents, release_speed_fixture.activity_plan(quick=True))
            shares = [entry["posts"] / entry["commands"] for entry in agents.values()]
            self.assertEqual((min(shares), max(shares)), (.13, .74))
            team = {row["actor_id"]: row for row in fixture_view("workspace_team", workspace_id="w")["items"]}
            self.assertEqual(set(team) - {"owner", "reader"}, set(agents))
            self.assertEqual({actor for actor in agents if team[actor]["kind"] == "hosted"},
                             {actor for actor, entry in agents.items() if entry["hosted_turns"]})
            self.assertEqual(team["scale-triage"]["now"]["state"], "working")
            self.assertTrue(all(team[actor]["last_recorded_act"] for actor in agents))
            self.assertEqual(team["scale-triage"]["holds"]["deliveries"]["count"], 1)
            self.assertEqual(team["scale-reviewer"]["holds"]["deliveries"]["count"], 0)

            set_aside = fixture["set_aside_dossiers"]
            cases = set_aside["cases"]
            self.assertEqual({(case["starred"], case["trigger"]) for case in cases},
                             {(starred, trigger) for starred in (False, True) for trigger in (
                                 "agent discussion", "cover change", "names reader", "answers reader", "unaddressed")})
            positions = fixture_view("stack_positions", topic_id=set_aside["topic_id"],
                                     message_ids=[case["root_id"] for case in cases])
            saved = {row["message_id"]: row["stack_position"] for row in positions["items"]}
            for case in cases:
                position = saved[case["root_id"]]
                self.assertEqual(position["aside_revision"], 1)
                self.assertEqual(position["through"], case["through"])

            builder = "scale-builder"
            topic = f"{builder}-work"
            summary = next(row for row in ledger["messages"]
                           if row["topic_id"] == topic and "signed field summary" in row["body"])
            cover = fixture_view("dossier_cover", message_id=summary["id"])["cover"]
            self.assertEqual((cover["by"], cover["payload"]["message_id"]), (builder, summary["id"]))
            page = fixture_view("source", source_ref={"kind": "memory", "id": f"{builder}-page-0", "revision": 1})
            self.assertEqual(page["author"], builder)
            self.assertEqual([entry["id"] for entry in page["attachments"]], [f"{builder}-field-log"])
            [release] = fixture_view("releases", limit=1)["items"]
            self.assertEqual(len(release["items"]), 2)
            for number in release["items"]:
                item = fixture_view("pipeline_item", workspace_id="w", number=number)["item"]
                [piece] = [piece for piece in item["pieces"] if piece["kind"] == "piece"]
                self.assertEqual((item["glyph"], piece["started"]["by"]), ("shipped", builder))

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
