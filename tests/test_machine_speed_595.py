from __future__ import annotations

import argparse
from copy import deepcopy
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from aim_next import speed_checks
from tools import machine_speed

COMMIT = "a" * 40
FIXTURE = "b" * 40


def release_side(value):
    return dict(commit=COMMIT, tools={"speed-node": "v22"}, steps=[
        dict(name=speed_checks.STEP, passed=True, series={source: [value] * 3 for source in speed_checks.SOURCES}),
    ])


def card_side(value):
    return {"reads": [
        {"name": "workspace_team", "status": 200, "store_ms": 45},
        {"name": "workspace_team_cards", "status": 200, "store_ms": value},
        {"name": "workspace_team_card_outputs", "status": 200, "store_ms": 17},
        {"name": "workspace_team_cards", "status": 503},
        {"name": "workspace_team_cards"},
        {"name": "workspace_team_card_calendar", "status": 500},
    ]}


class MachineSpeedTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.options = argparse.Namespace(repo=self.root, commit=COMMIT, fixture_revision=FIXTURE,
            out=self.root / "evidence", rounds=2, chrome="/tools/Chrome", playwright="/tools/playwright-core", node="/tools/node")
        for mock in (
            patch.object(machine_speed, "exact_commit", side_effect=lambda repo, revision: revision),
            patch.object(machine_speed.release_check, "chrome_path", return_value=self.options.chrome),
            patch.object(machine_speed.release_check, "playwright_path", return_value=self.options.playwright),
            patch.object(machine_speed.shutil, "which", return_value=self.options.node),
        ):
            mock.start()
            self.addCleanup(mock.stop)

    def run_with(self, *, last_recipe="fixture", last_card_side=None):
        def run_release(repo, base, candidate, path, **tools):
            self.assertEqual((repo, base, candidate), (self.root, COMMIT, COMMIT))
            self.assertEqual(tools, dict(chrome=self.options.chrome, playwright=self.options.playwright, node=self.options.node))
            path.mkdir(parents=True)
            return dict(release_side(110), base=release_side(90), archives={"live": "tree", "candidate": "tree"})

        def run_cards(options):
            self.assertEqual((options.base, options.candidate, options.fixture_revision, options.quick),
                             (COMMIT, COMMIT, FIXTURE, False))
            second = options.out.parent.name == "round-02"
            options.out.mkdir()
            report = options.out / "comparison.json"
            machine_speed.write_json(report, dict(base=COMMIT, candidate=COMMIT, fixture_revision=FIXTURE, quick=False,
                fixture={"agent_count": 8}, fixture_archive=last_recipe if second else "fixture",
                archives={"base": "tree", "candidate": "tree"}, harness={"test": "hash"},
                chrome="123", node="v22", playwright="1"))
            candidate = last_card_side if second and last_card_side is not None else card_side(23)
            machine_speed.write_json(options.out / "concurrent.json", dict(base=card_side(19), candidate=candidate))
            return report

        with patch.object(machine_speed.release_speed, "measure", side_effect=run_release), \
                patch.object(machine_speed.agent_cards_speed, "compare", side_effect=run_cards):
            return machine_speed.measure(self.options)

    def test_reuses_exact_harnesses_and_keeps_both_sides_of_each_round(self):
        path = self.run_with()
        report = json.loads(path.read_text())
        self.assertEqual(path, self.options.out / "machine-speed.json")
        self.assertTrue((self.options.out / "round-02" / "release" / "summary.json").is_file())
        cold = report["release_speed"][speed_checks.PREFIX + "cold-card"]
        self.assertEqual((cold["count"], cold["median"], cold["spread"]), (12, 100, 20))
        self.assertEqual((cold["median_margin"], cold["high_margin"]), (200, 190))
        store = report["agent_card_store"]
        self.assertNotIn("target", store["roster"])
        self.assertEqual(store["views"]["workspace_team_cards"], dict(
            unit="ms", count=4, min=19, median=21, max=23, spread=4, target=20, median_margin=-1, high_margin=-3))
        self.assertEqual(store["read_accounting"]["workspace_team_cards"], dict(success=4, http_errors=4, unfinished=4))
        self.assertEqual(store["read_accounting"]["workspace_team_card_calendar"], dict(success=0, http_errors=4, unfinished=0))

    def test_changed_fixture_does_not_publish_a_pooled_report(self):
        with self.assertRaisesRegex(ValueError, "changed between rounds"):
            self.run_with(last_recipe="different fixture")
        self.assertFalse((self.options.out / "machine-speed.json").exists())

    def test_requires_actual_card_store_times(self):
        report = deepcopy(card_side(23))
        del report["reads"][1]["store_ms"]
        with self.assertRaisesRegex(ValueError, "missed a Core store time"):
            self.run_with(last_card_side=report)
        self.assertFalse((self.options.out / "machine-speed.json").exists())

    def test_an_incomplete_release_reading_is_refused(self):
        report = dict(release_side(110), base=release_side(90))
        report["steps"][0]["series"][speed_checks.SOURCES[0]].pop()
        with self.assertRaisesRegex(ValueError, "missed samples"):
            machine_speed.collect_release(report, {source: [] for source in speed_checks.SOURCES})
