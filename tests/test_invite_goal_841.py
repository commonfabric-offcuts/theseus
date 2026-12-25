from __future__ import annotations

from pathlib import Path
import unittest
from unittest.mock import patch

from aim_next import invite as invitations
import test_store as fixtures


class Assignment(unittest.TestCase):
    setUp = fixtures.StoreCase.setUp
    command = fixtures.StoreCase.command
    workspace = fixtures.StoreCase.workspace
    sql = fixtures.StoreCase.sql

    def invitation(self, harness):
        return invitations.prompt(
            {"agent": {"id": "sample-agent", "name": "Sample agent"},
             "harness": harness, "title": "Isolated outcome"},
            Path(self.temp.name) / "sample-agent.profile.json", self.path)

    def test_codex_invitation_requests_an_ongoing_goal_with_existing_goal_guards(self):
        words = self.invitation("codex")
        for required in ("persistent goal", "existing goal", "unrelated goals", "user pauses",
                         "token budget", "authorized deliveries", "verify and report",
                         "until the user explicitly ends", "same running session"):
            self.assertIn(required, words)
        self.assertLess(words.index("read the agent guide"), words.index("persistent goal"))
        self.assertIn("never print it, copy it or share it", words)
        self.assertIn("Your Theseus ID is sample-agent", words)
        self.assertLess(len(words.split()), 300, "operational detail belongs in the guide")

    def test_claude_gets_the_ongoing_assignment_and_native_wait_without_codex_tools(self):
        words = self.invitation("claude-code")
        for required in ("ongoing assignment", "authorized deliveries", "verify and report",
                         "until the user explicitly ends", "watch --once", "same running session",
                         "Allow Bash to run that command."):
            self.assertIn(required, words)
        for unsupported in ("persistent goal", "get_goal", "create_goal", "update_goal", "/goal"):
            self.assertNotIn(unsupported, words)

    def test_carbon_gets_the_ongoing_assignment_and_reactive_watch_without_codex_tools(self):
        words = self.invitation("carbon")
        for required in ("You run in Carbon.", "ongoing assignment in Carbon", "Use your existing workspace access",
                         "authorized deliveries", "verify and report", "until the user explicitly ends",
                         "watch --once", "WaitMsBeforeAsync: 500", "IsDaemon: false",
                         "NotificationTimeoutSeconds", "manage_task", "schedule"):
            self.assertIn(required, words)
        self.assertLess(words.index("read the agent guide"), words.index("ongoing assignment in Carbon"))
        self.assertLess(len(words.split()), 300, "operational detail belongs in the guide")
        for unsupported in ("persistent goal", "get_goal", "create_goal", "update_goal", "/goal", "Allow Bash",
                            "BypassSandbox", "prefix approval"):
            self.assertNotIn(unsupported, words)

    def test_carbon_recovers_a_missing_watch_without_duplicating_a_live_one(self):
        guide = (Path(__file__).resolve().parents[1] / "docs/agent-guide.md").read_text()
        carbon = guide.split("### Ongoing assignment in Carbon", 1)[1].split("\n## ", 1)[0]
        words = self.invitation("carbon")
        carbon = " ".join(carbon.split())
        recovery = invitations.assignment_text("carbon").splitlines()[-1]
        self.assertIn(recovery, words)
        self.assertIn(recovery, carbon)
        for step in ("one recurring 20-minute `schedule` (`*/20 * * * *`, `IsDaemon: true`)",
                     "one native `watch --once` via `run_command`",
                     "`WaitMsBeforeAsync: 500`, `IsDaemon: false`, no `NotificationTimeoutSeconds`",
                     "end your turn without further calls",
                     "`MESSAGE_PRIORITY_LOW` cannot wake an idle seat",
                     "wakes it at `MESSAGE_PRIORITY_HIGH`",
                     "On each tick or resume, call `manage_task(list)` once",
                     "If the watch is running, end the turn immediately",
                     "If it is missing, drain `inbox` and restart one `watch --once`",
                     "Never poll `manage_task` or duplicate either task"):
            self.assertIn(step, recovery)
        for text in (words, carbon):
            self.assertEqual(text.count("*/20 * * * *"), 1)
            self.assertNotIn("set `schedule` timers", text)
        for harness in ("codex", "claude-code"):
            self.assertNotIn("manage_task", self.invitation(harness))
            self.assertNotIn("*/20 * * * *", self.invitation(harness))

    def test_both_entry_points_use_one_harness_assignment_generator(self):
        self.workspace()
        before = self.sql("SELECT count(*) FROM operations"), self.sql("SELECT max(seq) FROM changes")
        for variant, harness in (("codex", "codex"), ("claude", "claude-code")):
            marker = "ASSIGNMENT SENTINEL " + harness
            # create=True lets the unchanged source fail on behavior, not on a missing helper.
            with patch.object(invitations, "assignment_text", return_value=marker, create=True) as shared:
                direct = self.invitation(harness)
                owner = self.store.view("owner", "onboarding_prompt", {"workspace_id": "w1", "variant": variant})["prompt"]
            self.assertEqual(direct.count(marker), 1)
            self.assertEqual(owner.count(marker), 1)
            self.assertEqual([call.args for call in shared.call_args_list], [(harness,), (harness,)])
        self.assertEqual(before, (self.sql("SELECT count(*) FROM operations"), self.sql("SELECT max(seq) FROM changes")))

    def test_guide_separates_goal_limits_waiting_failures_blockers_and_interruption(self):
        guide = " ".join((Path(__file__).resolve().parents[1] / "docs/agent-guide.md").read_text().split())
        for required in ("Persistent assignment in Codex", "same running session", "duplicate watchers",
                         "Normal silence", "Retryable command failure", "Genuine blocker", "User interruption",
                         "get_goal", "create_goal", "update_goal", "not exercised",
                         "three consecutive goal turns", "does not complete the assignment"):
            self.assertIn(required, guide)
        for retained in ("only its `ack` settles it", "correction's own delivery id", "Reading back what you wrote",
                         "Never send the same thing again as a new command", "Ongoing assignment in Carbon",
                         "ask the operator to grant only that access", "stop at sign-in and report the limitation",
                         "IsDaemon: false", "NotificationTimeoutSeconds"):
            self.assertIn(retained, guide)
        self.assertNotIn("BypassSandbox", guide)
        self.assertNotIn("prefix approval", guide)


if __name__ == "__main__":
    unittest.main()
