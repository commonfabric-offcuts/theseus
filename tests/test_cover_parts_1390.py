from __future__ import annotations

import json
from unittest import mock

from test_agent_verbs import AgentVerbCase


class CoverPartsCase(AgentVerbCase):
    def test_plain_and_json_show_all_core_parts_in_order_without_writing(self):
        registry = self.store.view("agent-a", "visual_parts", {})
        self.assertEqual(len(registry["parts"]), 7)
        before = self.records()
        code, output, error = self.run_cli("cover", "--parts")
        self.assertEqual((code, error), (0, ""))
        expected = [line for part in registry["parts"]
                    for line in (part["title"], "  " + part["when_to_use"], "  " + part["example"])]
        self.assertEqual(output.splitlines(), expected)
        code, output, error = self.run_cli("cover", "--parts", "--json")
        self.assertEqual((code, error), (0, ""))
        self.assertEqual(json.loads(output), registry)
        self.assertEqual(self.records(), before)
        self.assertEqual(self.saved(), [])

    def test_plain_prints_changed_guidance_from_the_core_read(self):
        revised = [{"id": "fixture", "title": "Changed part", "data_shape": "Fixture shape",
                    "presentation": "Fixture presentation", "when_to_use": "Use the revised guidance.",
                    "example": "aim-next cover ROOT --who Example"}]
        with mock.patch("aim_next.visual_parts.visual_parts", return_value=revised):
            code, output, error = self.run_cli("cover", "--parts", actor="outsider")
        self.assertEqual((code, error), (0, ""))
        self.assertEqual(output, "Changed part\n  Use the revised guidance.\n  aim-next cover ROOT --who Example\n")

    def test_parts_refuses_dossier_and_cover_options_without_writing(self):
        before = self.records()
        for other in ((self.opening["id"],), ("--expected", "0"), ("--stands", ""),
                      ("--now", "Start"), ("--refresh",), ("--release-chart-on-change",), ("--no-hero",)):
            with self.subTest(other=other):
                code, output, _ = self.run_cli("cover", "--parts", *other)
                self.assertEqual((code, output), (2, ""))
        self.assertEqual(self.records(), before)
        self.assertEqual(self.saved(), [])
