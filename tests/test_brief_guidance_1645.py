"""What invited, onboarded and hosted agents read before posting to people."""
from pathlib import Path
import unittest

from aim_next import agent_tldr, broker_routes, codex_host, invite
import test_hosted_routes
import test_store as fixtures


class BriefGuidance(unittest.TestCase):
    setUp = fixtures.StoreCase.setUp
    command = fixtures.StoreCase.command
    workspace = fixtures.StoreCase.workspace
    sql = fixtures.StoreCase.sql

    def test_guide_and_shared_prompt_explain_both_audiences(self):
        guide = (Path(__file__).resolve().parents[1] / "docs" / "agent-guide.md").read_text()
        for source, text in (("guide", guide), ("prompt", agent_tldr.GUIDANCE)):
            with self.subTest(source=source):
                words = " ".join(text.replace("**", "").replace("`", "").split())
                for phrase in ("Brief", "600 authored characters", "100 words", "25 words", "bold",
                               "Core's quote", "leading @mentions", "Markdown link URLs", "attachments",
                               "dossier cover", "note", "Detailed", "1,500 characters", "strictest",
                               "--long REASON", "Health", "agent-only", "500 characters",
                               "160 characters", "--no-tldr REASON"):
                    self.assertIn(phrase, words)

    def test_invites_and_onboarding_include_the_guidance_once(self):
        self.workspace()
        profile = Path(self.temp.name) / "sample-agent.profile.json"
        prompts = {}
        for harness in invite.HARNESSES:
            prompts[harness] = invite.prompt(
                {"agent": {"id": "sample-agent", "name": "Sample agent"},
                 "harness": harness, "title": "Isolated outcome"}, profile, self.path)
        for variant in ("codex", "claude"):
            prompts["onboarding " + variant] = self.store.view(
                "owner", "onboarding_prompt", {"workspace_id": "w1", "variant": variant})["prompt"]
        for route, text in prompts.items():
            with self.subTest(route=route):
                self.assertEqual(text.count(agent_tldr.GUIDANCE), 1)
                self.assertEqual(text.count("--long REASON"), 1)


class HostedBriefGuidance(unittest.TestCase):
    setUp = test_hosted_routes.HostedRouteCase.setUp
    provision = test_hosted_routes.HostedRouteCase.provision
    save = test_hosted_routes.HostedRouteCase.save

    def test_start_and_resume_include_one_rule_and_a_valid_brief_example(self):
        for mode in ("workspace", "full"):
            with self.subTest(mode=mode):
                self.save(dict(self.value, v=2, permission_mode=mode, reasoning_effort=None, instructions=""))
                config = broker_routes.load_hosted_config(self.config)
                text = codex_host.thread_settings(config)["developerInstructions"]
                self.assertEqual(text, codex_host.thread_settings(config)["developerInstructions"])
                self.assertEqual(text.count(agent_tldr.GUIDANCE), 1)
                self.assertEqual(text.count("--long REASON"), 1)
                example, = (line for line in text.splitlines() if line.startswith("**"))
                self.assertLessEqual(len(example.split()), 25)
                self.assertEqual(agent_tldr.lead_end(example), len(example))
