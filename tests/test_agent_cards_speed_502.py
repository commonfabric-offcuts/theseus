from __future__ import annotations

import unittest
from unittest import mock

from aim_next import speed_checks
from tools import agent_cards_speed


class AgentCardsSpeedCase(unittest.TestCase):
    def report(self):
        phases, samples, commits = [], [], []
        for index, (name, count) in enumerate(zip(("steady-1", "steady-2", "burst"), (24, 24, 55))):
            start, end = index * 60000, (index + 1) * 60000
            phases.append(dict(name=name, count=count, start_ms=start, end_ms=end))
            samples.append(dict(phase=name, started_ms=start + 10, finished_ms=start + 30))
            for step in range(count):
                at = start + step * 100 + 15
                commits.append(dict(phase=name, started_ms=at, finished_ms=at + 5, duration_ms=5,
                                    kind="message.post" if len(commits) < 50 else "message.thumb"))
        return dict(phases=phases, samples=samples, commits=commits, contention={},
                    reads=[dict(name="workspace_team", at_ms=121000, store_ms=43),
                           dict(name="workspace_team_cards", at_ms=122000, store_ms=19)])

    def measure(self, report):
        values = tuple(range(len(speed_checks.TOPIC_SOURCES)))
        with mock.patch.object(agent_cards_speed.release_speed, "sample_values", return_value=values):
            return agent_cards_speed.summary(report, quick=False)

    def test_reports_all_topic_measures_and_keeps_card_and_roster_store_times_apart(self):
        result = self.measure(self.report())
        self.assertEqual(result["median_post_ms"], 5)
        self.assertEqual(result["post_count"], 50)
        burst = result["phases"]["burst"]
        self.assertEqual(set(burst["topic"]), set(speed_checks.TOPIC_SOURCES))
        self.assertEqual(burst["team_reads_per_minute"], 2)
        self.assertEqual(burst["roster_reads_per_minute"], 1)
        self.assertEqual(burst["team_store_median_ms"], {"workspace_team": 43, "workspace_team_cards": 19})

    def test_rejects_an_incomplete_traffic_window(self):
        report = self.report()
        report["commits"].pop()
        with self.assertRaisesRegex(ValueError, "complete the traffic"):
            self.measure(report)

    def test_rejects_a_commit_finishing_after_its_minute(self):
        report = self.report()
        report["commits"][-1]["finished_ms"] = 180001
        with self.assertRaisesRegex(ValueError, "outside its scheduled phase"):
            self.measure(report)

    def test_rejects_topic_samples_taken_between_traffic_commits(self):
        report = self.report()
        report["samples"][1].update(started_ms=60025, finished_ms=60035)
        with self.assertRaisesRegex(ValueError, "while the topic probes ran"):
            self.measure(report)
