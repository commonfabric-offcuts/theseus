from __future__ import annotations

"""Atomic target Asks and start lines under the public agent posting rules."""

import json
import sys

from test_agent_verbs import AgentVerbCase
from test_tools_start_line import CLI, StartLineCase
from tools import start_line


def wait(root=None):
    return {"root_id": root, "cover_revision": 0, "questions": [
        {"actor_id": "owner", "text": "Use the new target?", "options": ["Use it", "Keep the old one"],
         "default": "Keep the old one", "reason": None}]}


class InlineTargetCase(AgentVerbCase):
    def setUp(self):
        super().setUp()
        self.root = self.opening["id"]
        self.assertEqual(self.run_cli("target", "w1", "The original target.")[0], 0)
        self.version = self.store.view("agent-a", "outcome_checks", {"workspace_id": "w1"})["relevant_versions"]["checks"]

    def propose(self, ask, op=None, **extra):
        return self.command("target.propose", {"text": "A revised target.", "ask": {
            "topic_id": "t1", "body": "Use the new target?", **ask}, **extra},
            {"workspace_id": "w1"}, {"target_revision": self.version}, actor="agent-a", op=op)

    def records(self):
        return (self.sql("SELECT id FROM messages ORDER BY seq"),
                self.sql("SELECT revision,ask_message_id,outcome FROM outcome_target_revisions ORDER BY revision"),
                self.sql("SELECT actor_id,ask_message_id FROM topic_waiting"),
                self.sql("SELECT ask_id FROM ask_cover_links"))

    def test_root_and_proposal_are_one_replayable_operation(self):
        ask = {"ask_wait": wait(), "divergence_reason": "The new target needs its own decision."}
        first = self.propose(ask, op="change-target")
        mid = self.committed(first)["ask_message_id"]
        self.assertEqual(self.propose(ask, op="change-target"), first)
        self.rejected(self.propose(dict(ask, divergence_reason="A different reason."), op="change-target"),
                      "OPERATION_PAYLOAD_MISMATCH")
        self.assertEqual(self.records(), ([(self.root,), (mid,)], [(1, None, "accepted"), (2, mid, None)],
                                          [("owner", mid)], [(mid,)]))
        self.assertEqual(self.sql("SELECT author_id,intent,addressees FROM messages WHERE id=?", (mid,)),
                         [("agent-a", "ask", '["owner"]')])

    def test_refusals_preserve_both_the_target_and_topic(self):
        before = self.records()
        reply = {"reply_to": self.root, "ask_wait": wait(self.root)}
        passage = {"source": dict(self.opening, revision=2), "start": 0, "end": 7}
        for error, ask in [
            ("DIVERGENCE_REASON_REQUIRED", {"ask_wait": wait()}),
            ("CHOICES_NEEDED", {"divergence_reason": "New goal."}),
            ("REPLY_PASSAGE_REQUIRED", reply),
            ("REPLY_SOURCE_CHANGED", dict(reply, reply_passage=passage)),
            ("INVALID_REPLY_PASSAGE", dict(reply, reply_passage=passage, reply_without_quote="Whole note.")),
            ("INVALID_ARGUMENT", dict(reply, reply_without_quote="Whole note.", exchange=" ")),
            ("INVALID_ARGUMENT", dict(reply, reply_without_quote="Whole note.", addressees=["agent-b"])),
            ("INVALID_ARGUMENT", {"ask_wait": wait(), "divergence_reason": "New goal.", "exchange": "Reply"}),
        ]:
            with self.subTest(error=error, ask=ask):
                self.rejected(self.propose(ask), error)
                self.assertEqual(self.records(), before)

    def test_late_target_error_rolls_back_the_published_reply_and_label(self):
        before = self.records()
        ask = {"reply_to": self.root, "ask_wait": wait(self.root), "reply_without_quote": "The whole proposal.",
               "exchange": "Wording"}
        refused = self.propose(ask, origin_note="x" * 501)
        self.rejected(refused, "INVALID_ARGUMENT")
        self.assertIn("origin_note", refused["error"]["message"])
        self.assertEqual(self.records(), before)
        self.assertEqual(self.sql("SELECT message_id FROM message_exchanges"), [])

    def test_an_active_exchange_still_requires_a_label_and_keeps_the_reply_basis(self):
        for index in range(4):
            self.committed(self.command("message.post", {"reply_to": self.root, "body": str(index)}, {"topic_id": "t1"}))
        ask = {"reply_to": self.root, "ask_wait": wait(self.root), "reply_without_quote": "The whole proposal."}
        before = self.records()
        self.rejected(self.propose(ask), "EXCHANGE_REQUIRED")
        self.assertEqual(self.records(), before)
        first = self.propose(dict(ask, exchange="Wording"), op="labelled-ask")
        mid = self.committed(first)["ask_message_id"]
        self.assertEqual(self.propose(dict(ask, exchange="Wording"), op="labelled-ask"), first)
        self.assertEqual(self.sql("SELECT message_id,label FROM message_exchanges"), [(mid, "Wording")])
        source = self.source({"kind": "message", "id": mid})
        self.assertEqual(source["reply_basis"]["reason"], ask["reply_without_quote"])
        self.assertEqual(source["reply_to"], self.root)
        self.rejected(self.command("message.edit", {"body": "Drop the reason."}, {"message_id": mid},
                                   {"message_revision": 1}, actor="agent-a"), "REPLY_BASIS_REQUIRED")

    def cli_ask(self, root, *flags):
        code, out, err = self.run_cli("--json", "target", "w1", "--ask-in", "t1", "--ask-wait",
                                      json.dumps(wait(root)), *flags, "A revised target.")
        self.assertEqual(code, 0, (out, err))
        result = next(row for row in map(json.loads, out.splitlines()) if row.get("kind") == "target.propose")
        return self.source({"kind": "message", "id": self.committed(result)["ask_message_id"]})

    def test_cli_root_and_exact_passage(self):
        root = self.cli_ask(None, "--divergence-reason", "New objective.")
        self.assertIsNone(root["reply_to"])
        reply = self.cli_ask(self.root, "--reply-to", self.root, "--exchange", "Wording",
                             "--quote-revision", "1", "--quote-start", "0", "--quote-end", "7")
        self.assertEqual(reply["reply_basis"]["excerpt"], "Opening")
        self.assertTrue(reply["body"].startswith("> Opening\n\n"))
        self.assertEqual(reply["quotes"][0]["excerpt"], "Opening")

    def test_cli_reason_and_text_selection(self):
        source = self.cli_ask(self.root, "--reply-to", self.root, "--without-quote", "The whole proposal.")
        self.assertEqual(source["reply_basis"]["reason"], "The whole proposal.")
        # A different dossier has an independent cover revision.
        other = self.committed(self.command("message.post", {"body": "A different line."}, {"topic_id": "t1"}))["message_id"]
        reply = self.cli_ask(other, "--reply-to", other, "--quote", "different")
        self.assertEqual(reply["reply_basis"]["excerpt"], "different")

    def test_cli_never_drops_inline_flags_on_an_existing_ask_or_a_plain_proposal(self):
        before = self.records()
        for flags in [("--reply-to", self.root), ("--ask", self.root, "--exchange", "Wording"),
                      ("--quote-start", "0"), ("--without-quote", "Whole note."), ("--divergence-reason", "New goal.")]:
            with self.subTest(flags=flags):
                code, out, err = self.run_cli("target", "w1", *flags, "New words.")
                self.assertNotEqual(code, 0)
                self.assertIn("goes with --ask-in", out + err)
                self.assertEqual(self.records(), before)


class StartLinePostingCase(StartLineCase):
    def test_direct_reply_post_preserves_reason_and_retries_the_same_operation(self):
        number = self.add("Kite lengths", "Show lengths.")
        cli = start_line.LiveCli(CLI, self.profiles["agent-a"], sys.executable)
        args = ("t1", "The line includes your correction.", "line-reply", number, "owner", self.opening["id"])
        first = cli.post(*args)
        mid = self.committed(first)["message_id"]
        self.assertEqual(cli.post(*args), first)
        self.assertTrue(self.source({"kind": "message", "id": mid})["reply_basis"]["reason"].strip())
        self.assertEqual(self.count(), 2)

    def test_open_rewrite_dissent_retry_and_cut_keep_the_actual_brief(self):
        number = self.add("Kite lengths", "Show lengths.")
        first = self.opened(number, "--owner-decides")
        line = "Show lengths in metres."
        self.reply(first["message_id"], "Please use metres.")
        revised = self.opened(number, line=line)
        self.assertEqual(revised["brief"], line)
        self.reply(revised["message_id"], "👎")
        dissent = self.opened(number)
        self.assertEqual(dissent["brief"], line)
        self.reply(dissent["message_id"], "Use feet instead.")
        latest = self.opened(number, line="Show lengths in feet.", expect=("The start line now reads:\n" + line,))
        self.assertEqual(latest["brief"], "Show lengths in feet.")
        before = self.count(), self.runs()
        retry = self.opened(number)
        self.assertEqual((retry["message_id"], retry["rewrites"], retry["posted"]), (latest["message_id"], [], False))
        self.assertEqual(self.cut_ok(number)["brief"], latest["brief"])
        self.assertEqual((self.count(), self.runs()), before)
