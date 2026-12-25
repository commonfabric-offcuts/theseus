from __future__ import annotations

from contextlib import closing
from copy import deepcopy
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest import mock
from unittest.mock import patch

from aim_next import check_reading, host_work, outcome_rules, speed_checks
from fixtures.scale_1250 import open_seed
from tools import release_speed, release_speed_fixture, release_speed_seed
import test_host_work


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

            routine = subprocess.run([
                sys.executable, "-I", str(checkout / "tools/release_speed_fixture.py"),
                str(checkout), str(root), "--quick", "--seed-only", "--routine",
            ], capture_output=True, text=True)
            self.assertNotEqual(routine.returncode, 0)
            self.assertIn("does not match the requested history", routine.stderr)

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

    def test_routine_speed_fixture_keeps_the_existing_board(self):
        checkout = Path(__file__).resolve().parents[1]
        with TemporaryDirectory(prefix="speed-routine-") as folder:
            root = Path(folder) / "seed"
            command = [sys.executable, "-I", str(checkout / "tools/release_speed_fixture.py"),
                       str(checkout), str(root), "--quick", "--seed-only"]
            fixture = json.loads(subprocess.check_output([*command, "--routine"]))
            self.assertEqual(
                (fixture["messages"], fixture["topics"], fixture["notebooks"], fixture["stars"], fixture["notebook_stars"],
                 fixture["large_messages"], fixture["medium_messages"]),
                (402, 13, 50, 25, 30, 95, 82),
            )
            self.assertEqual(fixture["resident"], "m-00000000000000000000000000000547")
            self.assertNotIn("agent_activity", fixture)
            self.assertNotIn("set_aside_dossiers", fixture)
            store, _ = open_seed(root)
            team = store.view("reader", "workspace_team", {"workspace_id": "w"})
            self.assertNotIn("error", team, team)
            self.assertEqual({row["actor_id"] for row in team["items"]}, {"owner", "reader", "worker"})

            mismatched = subprocess.run(command, capture_output=True, text=True)
            self.assertNotEqual(mismatched.returncode, 0)
            self.assertIn("does not match the requested history", mismatched.stderr)

    def test_landing_receipt_refuses_dedicated_agent_history(self):
        for field in ("agent_activity", "set_aside_dossiers"):
            with self.subTest(field=field):
                with self.assertRaisesRegex(ValueError, "used the dedicated agent fixture"):
                    release_speed.steps({"repetitions": speed_checks.REPEATS, "version": "test",
                                         "fixture": {field: {}}})

    def test_speed_comparison_puts_disposable_data_in_the_selected_instance_temp(self):
        with TemporaryDirectory(prefix="speed-owned-") as directory:
            root = Path(directory)
            playwright = root / "playwright"
            playwright.mkdir()
            (playwright / "package.json").write_text('{"version":"fixture"}')
            receipt = {"version": "fixture", "fixture": {"messages": 31458}}

            for returncode in (0, 1, -9, None):
                with self.subTest(returncode=returncode):
                    evidence = root / str(returncode)
                    instance = root / ("selected-%s" % returncode)

                    seed_commands, late_metadata = [], {}

                    def check_lease(scratch, options):
                        expected, _ = host_work.temp_scope(instance)
                        self.assertEqual(scratch.parent, expected)
                        self.assertEqual({options["env"][name] for name in ("TMPDIR", "TMP", "TEMP")}, {str(expected)})
                        self.assertEqual(options["pass_fds"], (int(options["env"]["AIM_SPEED_TEMP_LEASE"]),))
                        self.assertEqual(host_work.sweep_test_temp(instance)["status"], "in use")

                    def prepare(browser, live, candidate, archives, *, seed_board):
                        seed_board(live, browser / "base-fixture")
                        seed_board(candidate, browser / "candidate-fixture", root / "pristine")
                        return {}

                    def run(argv, **options):
                        if argv[0] == "/usr/bin/python3":
                            check_lease(Path(argv[4]).parent.parent, options)
                            seed_commands.append(argv[5:])
                            return subprocess.CompletedProcess(argv, 0)
                        check_lease(Path(argv[4]).parent, options)
                        if returncode == 0:
                            self.assertEqual(seed_commands, [["--seed-only", "--routine"],
                                ["--seed-only", "--routine", "--copy-from", str(root / "pristine")]])
                        browser_path = Path(argv[4])
                        browser_path.mkdir()
                        if returncode == 0:
                            late_metadata[browser_path.parent.name] = [[".DS_Store"]]
                            late_metadata[browser_path.name] = [[".DS_Store", "._speed"]]
                        (browser_path / "instance.sqlite3").write_bytes(b"disposable")
                        (browser_path / "speed.json").write_text(json.dumps(receipt))
                        options["stdout"].write("browser record\n")
                        if returncode in (0, 1):
                            (browser_path / "closed").write_text("1\n")
                        if returncode is None:
                            raise subprocess.TimeoutExpired(argv, options["timeout"])
                        return subprocess.CompletedProcess(argv, returncode)

                    with patch.dict(os.environ, {"THESEUS_LOCK_DIR": str(root / "locks")}), \
                            patch.object(host_work, "TEST_TEMP", root / "owned"), \
                            patch.object(release_speed.release_check, "chrome_path", return_value="chrome"), \
                            patch.object(release_speed.release_check, "playwright_path", return_value=str(playwright)), \
                            patch.object(release_speed, "archive_digests", return_value=("archive", "seed")), \
                            patch.object(release_speed, "steps", return_value={"base": {}, "candidate": {}}), \
                            patch.object(release_speed.subprocess, "check_output", return_value="node"), \
                            patch.object(release_speed.subprocess, "run", side_effect=run), \
                            patch.object(os, "rmdir", side_effect=test_host_work.HostWorkTests.finder_writes(late_metadata)):
                        os.environ.pop("THESEUS_INSTANCE", None)
                        if returncode is None:
                            with self.assertRaises(subprocess.TimeoutExpired):
                                release_speed.measure(root, "base", "candidate", evidence, node="node", instance=instance)
                        elif returncode:
                            with self.assertRaisesRegex(ValueError, "browser check failed"):
                                release_speed.measure(root, "base", "candidate", evidence, node="node", instance=instance)
                        else:
                            result = release_speed.measure(root, "base", "candidate", evidence, node="node",
                                                           instance=instance, prepare=prepare)
                            self.assertEqual(result["commit"], "candidate")
                            self.assertEqual(result["fixture"], receipt["fixture"])
                        owned, _ = host_work.temp_scope(instance)
                        leftovers = [path for path in owned.iterdir() if path.name != host_work.OWNER_FILE]
                        if returncode in (-9, None):
                            self.assertEqual(len(leftovers), 1)
                            self.assertTrue((leftovers[0] / "browser/instance.sqlite3").is_file())
                        else:
                            self.assertEqual(leftovers, [])
                        self.assertTrue(all(not pending for pending in late_metadata.values()))
                    self.assertEqual(json.loads((evidence / "speed.json").read_text()), receipt)
                    self.assertEqual((evidence / "browser.log").read_text(), "browser record\n")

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

    def test_window_limits_hold_even_when_live_is_slower_or_the_trees_match(self):
        timing = dict(check_id="window", name="Window paint", kind="measure", better="lower",
                      source="release-check:speed-window-card", target_value=25, unit="ms", repeats=3)
        reads = dict(timing, check_id="reads", name="Window views", unit="reads", target_value=4,
                     source="release-check:speed-window-commit-reads")
        old = dict(speed_checks.definitions()[0], target_value=25)
        checks = [old, timing, reads]

        def series(samples, gate):
            return dict(result="measured", detail={"runs": samples, "speed_gate": gate}, tools={"speed": "same"})

        for gate in (speed_checks.MATCHING_TREES, speed_checks.CONFIRM_TIMINGS):
            with self.subTest(gate=gate):
                live = {check["check_id"]: series([100, 100, 100], gate) for check in checks}
                candidate = {old["check_id"]: series([102, 103, 104], gate),
                             "window": series([35, 35, 36], gate), "reads": series([4, 5, 4], gate)}
                stopped = outcome_rules.regressions(checks, {}, candidate, rerun=live)["worse"]
                self.assertEqual({row["check_id"] for row in stopped}, {"window", "reads"})

                candidate.update(window=series([24, 25, 26], gate), reads=series([4, 4, 4], gate))
                self.assertEqual(outcome_rules.regressions(checks, {}, candidate, rerun=live)["worse"], [])
                del candidate["reads"]
                stopped = outcome_rules.regressions(checks, {}, candidate, rerun=live)["worse"]
                self.assertEqual([(row["check_id"], row.get("missing")) for row in stopped], [("reads", True)])
        readings = check_reading.readings(checks, [{
            "name": speed_checks.STEP, "values": {timing["source"]: [24, 25, 26], reads["source"]: [4, 5, 4]},
        }])
        self.assertEqual([(row["check_id"], row["value"]) for row in readings], [("window", 25), ("reads", 5)])

    def test_hard_timing_judges_first_and_confirmation_samples_together(self):
        timing = next(d for d in speed_checks.definitions() if d["check_id"] == "speed-window-card")
        check = dict(timing, target_value=25)

        def reading(replay, first=None):
            detail = {"runs": first or [26, 27, 28], "speed_gate": speed_checks.MATCHING_TREES}
            if replay is not None:
                detail["replay_runs"] = replay
            return {check["check_id"]: {"result": "measured", "detail": detail}}

        self.assertEqual(outcome_rules.regressions([check], {}, reading([22, 23, 24]))["worse"], [])
        self.assertEqual(outcome_rules.regressions([check], {}, reading([28, 29, 30], first=[22, 24, 25]))["worse"], [])
        readings = check_reading.readings([check], [{
            "name": speed_checks.STEP, "values": {check["source"]: [26, 27, 28]},
            "replay": {check["source"]: [22, 23, 24]}, "speed_gate": speed_checks.MATCHING_TREES,
        }])
        self.assertEqual(readings[0]["value"], 25)
        unbreached = check_reading.readings([check], [{
            "name": speed_checks.STEP, "values": {check["source"]: [22, 24, 25]},
            "replay": {check["source"]: [28, 29, 30]}, "speed_gate": speed_checks.MATCHING_TREES,
        }])
        self.assertEqual(unbreached[0]["value"], 24)
        for replay, kind in ((None, "fewer"), ([22, 24, 25], "failed"), ([25, 28, 28], "failed")):
            with self.subTest(replay=replay):
                [failure] = outcome_rules.regressions([check], {}, reading(replay))["worse"]
                self.assertEqual(failure["kind"], kind)
        bad_gate = {check["check_id"]: {"result": "measured", "detail": {"runs": [22, 23, 24], "speed_gate": "unknown"}}}
        [gate_failure] = outcome_rules.regressions([check], {}, bad_gate)["worse"]
        self.assertEqual((gate_failure["kind"], gate_failure.get("missing")), ("fewer", True))
        self.assertEqual(speed_checks.hard_limit(130, "ms", spread=12), 149.5)
        self.assertEqual(speed_checks.hard_limit(130, "ms", spread=24), 154)
        self.assertEqual(speed_checks.hard_limit(20, "ms", spread=2), 25)
        self.assertEqual(speed_checks.hard_limit(5, "reads", spread=9), 5)

    def test_matching_trees_replay_a_hard_timing_breach(self):
        timing = next(d for d in speed_checks.definitions() if d["check_id"] == "speed-window-card")
        check = dict(timing, target_value=25)
        source = check["source"]

        def reading(ms):
            return dict(name=speed_checks.STEP, passed=True, series={source: [ms] * 3})

        first = dict(commit="candidate", tools={"speed": "same"}, steps=[reading(30)], finished_at="finish",
                     archives={"live": "a" * 64, "candidate": "a" * 64},
                     base=dict(commit="base", tools={"speed": "same"}, steps=[reading(22)]))
        replay = dict(first, steps=[reading(24)])
        with patch.object(release_speed, "measure", side_effect=[first, replay]) as measure, \
                patch.object(release_speed, "runtime_trees", return_value={"web": "same"}):
            result = release_speed.confirm(Path("."), "base", "candidate", Path("test-evidence"), [check])
        self.assertEqual(measure.call_count, 2)
        self.assertEqual(result["steps"][0]["replay"][source], [24, 24, 24])

    def test_window_readings_measure_page_work_and_allow_zero_views_after_a_commit(self):
        measured = dict(
            noWindows={"opening": {"firstCard": 20, "ready": 30}},
            withWindows={"opening": {"firstCard": 21, "ready": 40, "burst": 10, "restoreStart": 11,
                                     "windowReads": [{"started": 12, "finished": 15},
                                                     {"started": 16, "finished": 22},
                                                     {"started": 24, "finished": None}]},
                         "commit": 2, "views": []},
            outcome={"titlePainted": 42, "cardsAttached": 45, "navigationShown": 54,
                     "firstCard": 58, "ready": 60, "burst": 44, "afterReads": 14,
                     "reads": [{"name": "workspace_topics", "started": 5, "finished": 44, "status": 200}]},
        )
        self.assertEqual(release_speed.window_speed_values({"windowSpeed": measured}), (6, 18, 58, 0))
        for mutate, message in (
            (lambda m: m["withWindows"]["opening"].pop("restoreStart"), "complete its opening trace"),
            (lambda m: m["withWindows"]["opening"].__setitem__("restoreStart", True), "complete its opening trace"),
            (lambda m: m["withWindows"]["opening"]["windowReads"][0].pop("started"), "complete its opening trace"),
            (lambda m: m["outcome"].pop("navigationShown"), "complete its cold-outcome trace"),
            (lambda m: m["outcome"]["reads"].clear(), "complete its cold-outcome trace"),
            (lambda m: m["withWindows"].pop("commit"), "did not observe a live commit"),
        ):
            broken = deepcopy(measured)
            mutate(broken)
            with self.assertRaisesRegex(ValueError, message):
                release_speed.window_speed_values({"windowSpeed": broken})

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
                return release_speed.archive_digests(repo, commit_id, repo / ("src-" + commit_id),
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
            filtered_archive, filtered_seed = archive(filtered)
            self.assertNotEqual(filtered_archive, docs_archive[0])
            self.assertEqual(filtered_seed, docs_archive[1])
            (repo / ".gitattributes").write_text("aim_next/fixture export-ignore\n")
            git("add", ".gitattributes")
            git("commit", "-qm", "Filter a seed input")
            seed_filtered = git("rev-parse", "HEAD")
            self.assertEqual(release_speed.runtime_trees(repo, seed_filtered), live_trees)
            self.assertNotEqual(archive(seed_filtered)[1], docs_archive[1])


class SpeedSeedCase(unittest.TestCase):
    def test_seed_only_imports_and_reads_only_core_and_recipe_sources(self):
        with TemporaryDirectory(prefix="speed-seed-closure-") as folder:
            root = Path(folder).resolve()
            proof = """
import os
from pathlib import Path
import runpy
import sys
from urllib.parse import unquote, urlsplit

script, checkout, board = map(Path, sys.argv[1:])
sys.pycache_prefix = str(board.parent / "bytecode")
recipe = {script, checkout / "tests/fixtures/scale_1250.py", checkout / "tests/fixtures/scale_history.py"}

def require_seed_input(path):
    if isinstance(path, (str, bytes, os.PathLike)):
        name = os.fsdecode(path)
        actual = Path(unquote(urlsplit(name).path) if name.startswith("file:") else name).resolve()
        if actual.is_relative_to(checkout) and not (actual.is_relative_to(checkout / "aim_next") or actual in recipe):
            raise AssertionError(f"Seed-only used a non-seed input {actual}")

def track(event, arguments):
    if event in ("open", "sqlite3.connect"):
        require_seed_input(arguments[0])

sys.addaudithook(track)
sys.argv = [str(script), str(checkout), str(board), "--seed-only", "--routine", "--quick"]
runpy.run_path(str(script), run_name="__main__")
for module in tuple(sys.modules.values()):
    require_seed_input(getattr(module, "__file__", None))
"""
            run = subprocess.run([sys.executable, "-I", "-B", "-c", proof, str(release_speed.FIXTURE),
                                  str(release_speed.HARNESS), str(root / "seed")], capture_output=True, text=True)
            self.assertEqual(run.returncode, 0, run.stderr)
            self.assertEqual(json.loads(run.stdout)["messages"], 402)

    def test_only_the_pristine_snapshot_reaches_independent_copies(self):
        with TemporaryDirectory(prefix="speed-seed-test-") as folder:
            root = Path(folder).resolve()
            cache = root / "ssd"
            cache.mkdir()
            board = root / "original"

            def fixture(target, *args):
                freeze_time = """
from itertools import count
import runpy
import sys
import time
import uuid
time.time = lambda: 1797032200.0
if "--copy-from" not in sys.argv:
    identifiers = count(1 << 120)
    uuid.uuid4 = lambda: uuid.UUID(int=next(identifiers))
sys.argv = sys.argv[1:]
runpy.run_path(sys.argv[0], run_name="__main__")
"""
                return json.loads(subprocess.check_output(
                    [sys.executable, "-I", "-B", "-c", freeze_time, str(release_speed.FIXTURE),
                     str(release_speed.HARNESS), str(target), "--quick", "--routine", "--seed-only", *map(str, args)],
                    text=True))

            def metadata(board):
                with closing(sqlite3.connect((board / "instance.sqlite3").as_uri() + "?mode=ro", uri=True)) as db:
                    return dict(db.execute("SELECT key,value FROM metadata"))

            def contents(board):
                with closing(sqlite3.connect((board / "instance.sqlite3").as_uri() + "?mode=ro", uri=True)) as db:
                    authority = ("authority_id", "authority_epoch", "authority_path")
                    lines = tuple(f"INSERT INTO \"metadata\" VALUES('{field}'," for field in authority)
                    return sorted(row for row in db.iterdump() if not row.startswith(lines))

            shape = fixture(board)
            self.assertEqual(fixture(root / "fresh"), shape)
            key = {"commit": "a" * 40, "recipe": "b" * 64, "seed_archive": "c" * 64}
            with release_speed_seed.for_deploy(cache) as seeds:
                seeds.save(board, key, 51000)
                self.assertFalse(seeds.latest.exists())
                with closing(sqlite3.connect(board / "instance.sqlite3")) as db:
                    db.execute("INSERT INTO metadata(key,value) VALUES ('tab_performance:reader:test', 'written')")
                    db.commit()
                self.assertIn("tab_performance:reader:test", metadata(board))
                seeds.publish(key["commit"], key, {"recipe": key["recipe"]})
            with release_speed_seed.for_deploy(cache) as seeds:
                self.assertEqual(seeds.proof(), {"recipe": key["recipe"]})
                raw = root / "unpacked"
                raw.mkdir()
                self.assertEqual(seeds.unpack(seeds.latest, raw, key), 51000)
                for field in ("seed_archive", "recipe"):
                    with self.subTest(field=field), self.assertRaisesRegex(ValueError, "different seed inputs or recipe"):
                        seeds.unpack(seeds.latest, raw, dict(key, **{field: "wrong"}))
                for side in ("base", "candidate"):
                    target = root / side
                    self.assertEqual(fixture(target, "--copy-from", raw), shape)
                    copied = metadata(target)
                    self.assertNotIn("tab_performance:reader:test", copied)
                    self.assertEqual(copied["authority_path"], str(target / "control/authority.json"))
                    self.assertNotEqual(copied["authority_id"], metadata(board)["authority_id"])
                    self.assertEqual(contents(target), contents(root / "fresh"))
                self.assertNotEqual(metadata(root / "base")["authority_id"], metadata(root / "candidate")["authority_id"])
            self.assertEqual(list(cache.glob("speed-seed-*")), [])

    def test_matching_inputs_copy_the_retained_seed_on_both_sides(self):
        with TemporaryDirectory(prefix="speed-seed-reuse-") as folder:
            root = Path(folder)
            runs = []

            def board(checkout, destination, source=None):
                runs.append((checkout, source is not None))
                destination.mkdir()
                for name in release_speed_seed.FILES:
                    (destination / name).write_bytes((source / name).read_bytes() if source else b"pristine")

            with release_speed_seed.for_deploy(root) as seeds:
                base, candidate = "a" * 40, "b" * 40
                live, next_ = root / "live", root / "next"
                core = {"live": "c" * 64, "candidate": "c" * 64}
                check = dict(base=base, candidate=candidate, recipe="recipe", seed_board=board)
                cold = release_speed.prepare_seeds(seeds, root / "cold", live, next_, core, **check, reuse=True)
                self.assertEqual(runs, [(live, False), (next_, True)])
                self.assertEqual(cold["boards"]["candidate"]["source"], "paired")
                seeds.publish(candidate, cold["candidate_key"], {"recipe": "recipe"})
                before = seeds.latest.read_bytes()
                runs.clear()

                warm = release_speed.prepare_seeds(seeds, root / "warm", live, next_, core, **check, reuse=True)
                self.assertEqual(runs, [(live, True), (next_, True)])
                self.assertEqual([side["source"] for side in warm["boards"].values()], ["retained", "retained"])
                self.assertFalse(seeds.candidate.exists())
                self.assertEqual(seeds.latest.read_bytes(), before)

                core["candidate"] = "d" * 64
                runs.clear()
                changed = release_speed.prepare_seeds(seeds, root / "changed", live, next_, core, **check, reuse=True)
                self.assertEqual(runs, [(live, True), (next_, False)])
                self.assertEqual(changed["boards"]["candidate"]["action"], "seeded")
                runs.clear()
                repeat = release_speed.prepare_seeds(seeds, root / "repeat", live, next_, core, **check,
                                                     reuse=True, retain=False)
                self.assertEqual(runs, [(live, True), (next_, True)])
                self.assertEqual(repeat["boards"]["candidate"]["source"], "captured")
                runs.clear()
                trial = release_speed.prepare_seeds(seeds, root / "unqualified", live, next_, core, **check,
                                                    reuse=False, retain=False)
                self.assertEqual(runs, [(live, False), (next_, False)])
                self.assertEqual([side["action"] for side in trial["boards"].values()], ["seeded", "seeded"])

    def test_an_optional_qualification_failure_keeps_the_completed_first_pair(self):
        check = next(d for d in speed_checks.definitions() if d["check_id"] == "speed-window-card")
        reading = {"name": speed_checks.STEP, "passed": True, "series": {check["source"]: [1, 1, 1]}}
        tools = {"speed": "same"}
        first = {"commit": "candidate", "tools": tools, "steps": [reading], "finished_at": "finish",
                 "archives": {"live": "a" * 64, "candidate": "a" * 64},
                 "base": {"commit": "base", "tools": tools, "steps": [reading]},
                 "speed_seed": {"boards": {side: {"action": "seeded", "ms": 4, "capture_ms": 1}
                                           for side in ("base", "candidate")}}}
        seeds = mock.Mock()
        seeds.proof.return_value = None
        failures = (subprocess.TimeoutExpired("probe", 1), release_speed.release_check.Refused("Browser unavailable"))
        for failure in failures:
            with self.subTest(failure=type(failure).__name__), \
                    patch.object(release_speed, "measure", side_effect=[deepcopy(first), failure]) as measure, \
                    patch.object(release_speed, "runtime_trees", return_value={"web": "same"}):
                result = release_speed.confirm(Path("."), "base", "candidate", Path("test-evidence"), [check], seeds=seeds)
            self.assertEqual(measure.call_count, 2)
            self.assertEqual(result["speed_seed"]["qualification"]["status"], "unavailable")
            self.assertNotIn("qualification_proof", result["speed_seed"])

    def test_a_damaged_retained_seed_falls_back_to_fresh_boards(self):
        with TemporaryDirectory(prefix="speed-seed-miss-") as folder:
            root = Path(folder).resolve()
            (root / release_speed_seed.LATEST).write_bytes(b"incomplete tar")
            with release_speed_seed.for_deploy(root) as seeds, mock.patch.object(release_speed, "seed_fixture") as fixture:
                browser = root / "browser"
                recorded = release_speed.prepare_seeds(seeds, browser, root / "live", root / "next",
                                                       {"live": "a", "candidate": "b"}, base="a", candidate="b",
                                                       recipe="recipe", reuse=True, retain=False)
                self.assertEqual(fixture.call_args_list, [mock.call(root / "live", browser / "base-fixture"),
                                                         mock.call(root / "next", browser / "candidate-fixture")])
                self.assertIn("cache_miss", recorded["boards"]["base"])
                with self.assertRaises(release_speed.SeedUnavailable):
                    release_speed.prepare_seeds(seeds, root / "qualification", root / "live", root / "next",
                                                {"live": "a", "candidate": "b"}, base="a", candidate="b",
                                                recipe="recipe", reuse=True, qualify=True)
                self.assertEqual(fixture.call_count, 2)

    def test_qualification_proof_must_be_a_regular_file(self):
        with TemporaryDirectory(prefix="speed-seed-proof-") as folder:
            os.mkfifo(Path(folder) / "qualification.json")
            with release_speed_seed.for_deploy(folder) as seeds, \
                    mock.patch.object(Path, "read_text", side_effect=AssertionError("proof is a FIFO")):
                self.assertIsNone(seeds.proof())

    def test_equivalence_compares_both_sides_and_uses_the_fresh_floor(self):
        all_timings = speed_checks.TIMINGS | speed_checks.HARD_TIMINGS
        def step():
            return {"name": speed_checks.STEP, "passed": True,
                    "series": {source: [90, 100, 110] if source in all_timings else [0, 0, 0]
                               for source in speed_checks.SOURCES}}

        tools = {"release-speed": "same"}
        fresh = {"commit": "c", "tools": tools, "fixture": {"messages": 31458},
                 "archives": dict(live="a" * 64, candidate="b" * 64), "steps": [step()],
                 "base": {"commit": "b", "tools": tools, "steps": [step()]}}
        copied = deepcopy(fresh)
        timing = speed_checks.SOURCES[0]
        hard_timing = sorted(speed_checks.HARD_TIMINGS)[0]
        copied["steps"][0]["series"][timing] = [125, 125, 125]
        copied["base"]["steps"][0]["series"][timing] = [75, 75, 75]
        count = next(source for source in speed_checks.SOURCES if source not in all_timings)
        copied["steps"][0]["series"][count] = [0, 1, 1]
        self.assertEqual(release_speed.seed_equivalence(fresh, copied), {})
        copied["base"]["steps"][0]["series"][timing] = [74, 74, 74]
        copied["steps"][0]["series"][hard_timing] = [126, 126, 126]
        self.assertEqual(set(release_speed.seed_equivalence(fresh, copied)),
                         {"base/" + timing, "candidate/" + hard_timing})
        copied["archives"]["live"] = "e" * 64
        with self.assertRaisesRegex(release_speed.SeedUnavailable, "different tools, archived trees or fixture shape"):
            release_speed.seed_equivalence(fresh, copied)
