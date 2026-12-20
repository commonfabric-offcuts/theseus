from __future__ import annotations

import json
from pathlib import Path

from aim_next.profile import write_profile
from test_agent_verbs import AgentVerbCase


class CitedPromptCLICase(AgentVerbCase):
    def setUp(self):
        super().setUp()
        self.sql("INSERT INTO agent_invitations VALUES ('agent-b','w1','owner')")
        self.sql("UPDATE actors SET name='Alex' WHERE id='agent-a'")
        path = Path(self.temp.name).resolve() / "owner.json"
        write_profile(path, str(self.path.resolve()), "test-instance", "owner", binding=self.binding)
        self.profiles["owner"] = path

    def read_json(self, *args, actor="agent-a", stdin=b""):
        code, out, err = self.run_cli("--json", *args, actor=actor, stdin=stdin)
        self.assertEqual(code, 0, (err, out[:500]))
        return json.loads(out.splitlines()[-1])

    def request(self, text="Update agent-b's prompt."):
        return self.committed(self.command("message.post", {"body": text, "intent": "tell",
                                                              "addressees": ["agent-a"]},
                                           {"topic_id": "t1"}))["message_id"]

    def test_cited_read_write_owner_history_and_replay_refused(self):
        mid = self.request()
        because = ["--because", mid]
        before = self.read_json("agent-prompt", "agent-b", *because)
        self.assertEqual(before["current_version"], 0)
        self.read_json("agent-prompt-save", "agent-b", "--expected", "0", *because, "-", stdin=b"New\nprompt")
        self.assertIn("newer", self.run_cli("agent-prompt", "agent-b", *because)[2])
        history = self.read_json("agent-prompt", "agent-b", "--history", actor="owner")
        self.assertEqual(history["items"][0]["because_message_id"], mid)
        plain = self.run_cli("agent-prompt", "agent-b", "--history", actor="owner")[1]
        self.assertIn("Alex (agent-a)", plain)
        self.assertIn(mid, plain)
        self.read_json("agent-prompt-save", "agent-b", "--expected", "1", "Owner edit", actor="owner")
        old = self.read_json("agent-prompt", "agent-b", "--version", "1", actor="owner")
        self.assertEqual(old["prompt"]["body"], "New\nprompt")
        page = self.read_json("agent-prompt", "agent-b", "--history", "--before-version", "2", actor="owner")
        self.assertEqual([row["version"] for row in page["items"]], [1])

    def test_invalid_citations_stale_revision_private_history_and_incomplete_sources(self):
        for flags in [[], ["--because", "missing"], ["--because", self.request("Other work")]]:
            for command in [("agent-prompt", "agent-b"), ("agent-prompt-save", "agent-b", "--expected", "0", "New")]:
                code, _, err = self.run_cli(*command, *flags)
                self.assertNotEqual(code, 0)
                self.assertIn("FORBIDDEN", err)
        mid = self.request()
        self.assertIn("FORBIDDEN", self.run_cli("agent-prompt", "agent-b", "--history")[2])
        for actor in ("agent-a", "owner"):
            code, _, err = self.run_cli("agent-prompt", "agent-b", "--because", mid, "--history", actor=actor)
            self.assertNotEqual(code, 0)
            self.assertIn("INVALID_ARGUMENT", err)
            self.assertIn("--history", err)
        self.assertIn("REVISION_CONFLICT", self.run_cli("agent-prompt-save", "agent-b", "--expected", "3",
                                                       "--because", mid, "New")[2])
        for flags in [("--notebook", "page"), ("Text", "--notebook-revision", "1"),
                      ("Text", "--notebook", "page", "--notebook-revision", "1")]:
            self.assertNotEqual(self.run_cli("agent-prompt-save", "agent-b", "--expected", "0", "--because", mid, *flags)[0], 0)
        self.assertIsNone(self.read_json("agent-prompt", "agent-b", "--because", mid)["prompt"])

    def test_notebook_revision(self):
        self.committed(self.memory(item="page", body="From Notebook"))
        self.read_json("agent-prompt-save", "agent-b", "--expected", "0", "--because", self.request(),
                       "--notebook", "page", "--notebook-revision", "1")
        prompt = self.read_json("agent-prompt", "agent-b", actor="owner")["prompt"]
        self.assertEqual((prompt["body"], prompt["source_kind"]), ("From Notebook", "notebook"))
