from __future__ import annotations

import io
import json
import unittest
from unittest.mock import patch

from aim_next import cli

import test_agent_cli
import test_store

LONG = "🪴" * 600
REASON = "The wire format must appear first."


class AgentTldrCase(unittest.TestCase):
    setUp = test_store.StoreCase.setUp
    workspace = test_store.StoreCase.workspace
    create_topic = test_store.StoreCase.create_topic
    command = test_store.StoreCase.command
    save_draft = test_store.StoreCase.save_draft
    prepare = test_store.StoreCase.prepare
    sql = test_store.StoreCase.sql

    def committed(self, receipt):
        self.assertEqual(receipt["status"], "committed", receipt)
        return receipt["result"]

    def post(self, body, actor="agent-a", operation=None, **fields):
        return self.command("message.post", {"body": body, **fields}, {"topic_id": "t1"}, actor=actor, op=operation)

    def test_missing_lead_commits_and_counts_once_per_operation(self):
        self.create_topic()
        receipt = self.post(LONG, operation="long-reply")
        sent = self.committed(receipt)
        self.assertEqual(sent.get("warnings"), [{"code": "TLDR_MISSING", "actor_id": "agent-a",
                                             "operation_id": "long-reply", "length": 600}])
        self.assertEqual(self.post(LONG, operation="long-reply"), receipt)
        self.assertEqual(self.store.view("agent-a", "operation", {"operation_id": "long-reply"}), receipt)
        self.assertEqual(self.sql("SELECT body FROM messages WHERE id=?", (sent["message_id"],)), [(LONG,)])
        health = self.store.view("owner", "health", {})["tldr_missing"]
        self.assertEqual(health["count"], 1)
        self.assertGreater(health["last_ms"], 0)

    def test_threshold_and_leading_bold_sentence_shape(self):
        self.create_topic()
        for body in ("a" * 400, "a" * 500, f"@owner **It shipped.**\n\n{LONG}",
                     f"@owner, @agent-b: **Checks passed!**\n{LONG}",
                     f"**“完成了！”**\n{LONG}",
                     f"**Dr. Lee verified the U.S. deployment in v1.2.**\n{LONG}",
                     f"**Release No. 723 passed its checks.**\n{LONG}",
                     f"**The U.S. market starts tomorrow.**\n{LONG}",
                     "**" + "a" * 159 + ".**\n" + LONG):
            with self.subTest(lead=body[:40]):
                self.assertNotIn("warnings", self.committed(self.post(body)))
        for body in ("a" * 501, f"Here is **a late lead.**\n{LONG}", f"**No punctuation**\n{LONG}",
                     f"**Two lines\nwith punctuation.**\n{LONG}", f"**Checks passed. Release is ready.**\n{LONG}",
                     f"**検査が済んだ。準備は完了。**\n{LONG}",
                     f"**The rollout reached the U.S. It can expand tomorrow.**\n{LONG}",
                     "**" + "a" * 160 + ".**\n" + LONG):
            with self.subTest(lead=body[:40]):
                self.assertEqual(self.committed(self.post(body))["warnings"][0]["code"], "TLDR_MISSING")

    def test_ambiguous_initialism_boundary_does_not_increase_missing_count(self):
        self.create_topic()
        for lead in ("The rollout reached the U.S. Canada starts tomorrow.",
                     "The build ended at 5 p.m. Deployment resumed at 6 p.m.",
                     "The U.S. Treasury opens tomorrow."):
            with self.subTest(lead=lead):
                result = self.committed(self.post(f"**{lead}**\n{LONG}"))
                self.assertEqual([warning["code"] for warning in result["warnings"]], ["TLDR_AMBIGUOUS"])
        self.assertEqual(self.store.view("owner", "health", {})["tldr_missing"], {"count": 0, "last_ms": None})
        certain = self.committed(self.post(f"**The U.S. Treasury opens tomorrow. Staff must attend.**\n{LONG}"))
        self.assertEqual([warning["code"] for warning in certain["warnings"]], ["TLDR_MISSING"])
        self.assertEqual(self.store.view("owner", "health", {})["tldr_missing"]["count"], 1)

    def test_exception_is_recorded_and_humans_do_not_get_checked(self):
        self.create_topic()
        sent = self.committed(self.post(LONG, no_tldr=REASON))
        self.assertEqual(sent["no_tldr"], REASON)
        self.assertNotIn("warnings", sent)
        self.assertEqual(self.sql("SELECT body FROM messages WHERE id=?", (sent["message_id"],)), [(LONG,)])
        self.assertNotIn("warnings", self.committed(self.post(LONG, actor="owner")))
        refused = self.post(LONG, reply_to="nonexistent")
        self.assertEqual(refused["status"], "rejected")
        before = self.sql("SELECT count(*) FROM messages")
        late = self.post(LONG, subjects=[{}])
        self.assertEqual(late["status"], "rejected")
        self.assertEqual(self.sql("SELECT count(*) FROM messages"), before)
        self.assertEqual(self.store.view("owner", "health", {})["tldr_missing"], {"count": 0, "last_ms": None})
        self.assertEqual(self.committed(self.post(LONG, no_tldr=" "))["warnings"][0]["code"], "TLDR_MISSING")

    def test_quote_is_excluded_and_lead_is_read_in_the_authored_reply(self):
        self.create_topic()
        parent = self.committed(self.post("Evidence. " + LONG, actor="owner"))["message_id"]
        passage = {"source": {"kind": "message", "id": parent, "revision": 1}, "start": 0, "end": len("Evidence. " + LONG)}
        reply = {"reply_to": parent, "reply_passage": passage}
        short = self.committed(self.post("A short reply.", **reply))
        self.assertNotIn("warnings", short)
        self.assertGreater(len(self.sql("SELECT body FROM messages WHERE id=?", (short["message_id"],))[0][0]), 500)
        long = self.committed(self.post(LONG, **reply))
        self.assertEqual(long["warnings"][0]["length"], len(LONG))
        self.assertNotIn("warnings", self.committed(self.post(f"**Here is the result.**\n{LONG}", **reply)))

    def test_prepared_topic_send_preserves_the_exception(self):
        self.workspace()
        draft = {
            "source_ref": {"kind": "new_topic", "id": "agent-opening", "workspace_id": "w1"},
            "topic_id": "agent-topic", "generation": "synthetic-generation", "body": LONG,
            "opening": {"workspace_id": "w1", "title": "Agent's isolated topic", "participants": ["owner"]},
            "no_tldr": REASON,
        }
        self.committed(self.command("draft.save", draft, {"draft_id": "agent-opening"},
                                    {"draft_revision": 0}, actor="agent-a"))
        self.committed(self.command("submission.prepare", {"draft_id": "agent-opening", "submission_id": "opening",
                    "send_operation_id": "opening-send"}, {"topic_id": "agent-topic"},
                    {"draft_revision": 1}, actor="agent-a"))
        result = self.committed(self.command("topic.create_and_send", {"submission_id": "opening"},
                                {"topic_id": "agent-topic"}, actor="agent-a", op="opening-send"))
        self.assertEqual(result["no_tldr"], REASON)
        self.assertNotIn("warnings", result)

    def test_opening_which_only_quotes_its_source_does_not_warn(self):
        self.create_topic()
        parent = self.committed(self.post(LONG, actor="owner"))["message_id"]
        opening = {"workspace_id": "w1", "topic_id": "quoted-topic", "title": "Quoted opening",
                   "body": "", "attachments": [], "participants": [], "source_message_id": parent}
        self.committed(self.command("opening.save", opening, {"opening_id": "quoted-opening"},
                                    {"opening_revision": 0}, actor="agent-a"))
        result = self.committed(self.command("opening.publish", {}, {"opening_id": "quoted-opening"},
                                            {"opening_revision": 1}, actor="agent-a"))
        self.assertNotIn("warnings", result)
        words = self.sql("SELECT body FROM messages WHERE id=?", (result["message_id"],))[0][0]
        self.assertGreater(len(words), 500)
        self.assertTrue(words.startswith("> "))


class AgentTldrCLICase(test_agent_cli.AgentCLIBase):
    def run_cli(self, *args):
        stdout, stderr = io.StringIO(), io.StringIO()
        code = cli.main(["--profile", str(self.profiles["agent-a"]), *args],
                        stdin=io.BytesIO(), stdout=stdout, stderr=stderr)
        self.assertEqual(code, 0, stderr.getvalue() or stdout.getvalue())
        return stdout.getvalue(), stderr.getvalue()

    def test_reply_warns_on_stderr_and_preserves_the_receipt(self):
        out, err = self.run_cli("--json", "reply", self.opening["id"], "--quote", "Opening message", LONG)
        self.assertIn("TLDR_MISSING", err)
        receipts = [json.loads(line) for line in out.splitlines()]
        receipt = next(each for each in receipts if each.get("kind") == "message.post")
        self.assertEqual(receipt["result"]["warnings"][0]["length"], 600)
        out, err = self.run_cli("--json", "reply", self.opening["id"], "--quote", "Opening message",
                                "--no-tldr", REASON, LONG)
        self.assertNotIn("TLDR_MISSING", err)
        receipts = [json.loads(line) for line in out.splitlines()]
        self.assertEqual(next(each for each in receipts if each.get("kind") == "message.post")["result"]["no_tldr"], REASON)

    def test_decision_question_can_follow_a_summary(self):
        self.committed(self.command("person.prose_set", {"mode": "detailed"}))
        body = "**The carry is ready.**\n\nShould we ship today?\n\n" + LONG
        out, err = self.run_cli("--json", "reply", self.opening["id"], "--quote", "Opening message",
                                "--decide", "owner", "--option", "Ship", "--option", "Hold", "--default", "Hold", body)
        self.assertNotIn("TLDR_MISSING", err)
        receipts = [json.loads(line) for line in out.splitlines()]
        result = next(each for each in receipts if each.get("kind") == "message.post")["result"]
        row = self.sql("SELECT value FROM ask_cover_links WHERE ask_id=?", (result["message_id"],))
        self.assertEqual(json.loads(row[0][0])["text"], "Should we ship today?")

    def test_ambiguous_summary_keeps_the_ask_question_and_prints_its_advisory(self):
        self.committed(self.command("person.prose_set", {"mode": "detailed"}))
        body = "**The U.S. Treasury opens tomorrow.**\n\nShould we go today?\n\n" + LONG
        out, err = self.run_cli("--json", "reply", self.opening["id"], "--quote", "Opening message",
                                "--decide", "owner", "--option", "Go", "--option", "Wait", "--default", "Wait", body)
        self.assertIn("TLDR_AMBIGUOUS", err)
        self.assertNotIn("TLDR_MISSING", err)
        result = next(each["result"] for each in map(json.loads, out.splitlines()) if each.get("kind") == "message.post")
        self.assertEqual([warning["code"] for warning in result["warnings"]], ["TLDR_AMBIGUOUS"])
        row = self.sql("SELECT value FROM ask_cover_links WHERE ask_id=?", (result["message_id"],))
        self.assertEqual(json.loads(row[0][0])["text"], "Should we go today?")

    def quiet_topic(self, title):
        out, _ = self.run_cli("--json", "start", "w1", "--title", title, "")
        return next(each["result"]["topic"]["id"] for each in map(json.loads, out.splitlines())
                    if each.get("kind") == "opening.publish")

    def test_target_ask_returns_its_warning_and_preserves_an_exception(self):
        self.run_cli("target", "w1", "The current target.")
        wait = json.dumps({"root_id": None, "cover_revision": 0, "questions": [
            {"actor_id": "owner", "text": "Use the new words?", "options": [], "default": None,
             "reason": "The owner can answer in their own words."}]})
        topic = self.quiet_topic("Target Ask")
        out, err = self.run_cli("--json", "target", "w1", "--ask-in", topic, "--ask-wait", wait, "--long", REASON, LONG)
        self.assertIn("TLDR_MISSING", err)
        receipts = [json.loads(line) for line in out.splitlines()]
        receipt = next(each for each in receipts if each.get("kind") == "target.propose")
        result = receipt["result"]
        body = self.sql("SELECT body FROM messages WHERE id=?", (result["ask_message_id"],))[0][0]
        self.assertEqual(result["warnings"][0]["length"], len(body))
        self.assertEqual(self.store.view("agent-a", "operation", {"operation_id": receipt["operation_id"]}), receipt)
        topic = self.quiet_topic("Second target Ask")
        out, err = self.run_cli("--json", "target", "w1", "--ask-in", topic,
                                "--ask-wait", wait, "--no-tldr", REASON, "--long", REASON, LONG)
        self.assertNotIn("TLDR_MISSING", err)
        receipts = [json.loads(line) for line in out.splitlines()]
        result = next(each for each in receipts if each.get("kind") == "target.propose")["result"]
        self.assertEqual(result["no_tldr"], REASON)
        self.assertEqual(self.store.view("owner", "health", {})["tldr_missing"]["count"], 1)
        self.assertEqual(self.store.view("owner", "health", {})["agent_prose_override"]["count"], 2)

    def test_new_state_wait_retains_the_advisory_for_its_ask(self):
        with patch("aim_next.owner_signal.wait_recipients", return_value=["owner"]):
            topic = self.quiet_topic("First state wait")
            out, err = self.run_cli("--json", "state", topic, "waiting", "--waiting-on", "owner", "--note", "x" * 600)
            self.assertIn("TLDR_MISSING", err)
            receipt = next(each for each in map(json.loads, out.splitlines()) if each.get("kind") == "topic.update")
            self.assertEqual(receipt["result"]["warnings"][0]["length"], 600)
            self.assertIn("wait_message_id", receipt["result"])

            topic = self.quiet_topic("Second state wait")
            out, err = self.run_cli("--json", "state", topic, "waiting", "--waiting-on", "owner", "--note", "x" * 600,
                                    "--no-tldr", REASON)
            self.assertNotIn("TLDR_MISSING", err)
            receipt = next(each for each in map(json.loads, out.splitlines()) if each.get("kind") == "topic.update")
            self.assertEqual(receipt["result"]["no_tldr"], REASON)

    def test_start_warns_or_preserves_its_exception_through_publish(self):
        _, err = self.run_cli("start", "w1", "--title", "Opening without a summary", LONG)
        self.assertIn("TLDR_MISSING", err)
        out, err = self.run_cli("--json", "start", "w1", "--title", "Opening with an exception", "--no-tldr", REASON, LONG)
        self.assertNotIn("TLDR_MISSING", err)
        receipts = [json.loads(line) for line in out.splitlines()]
        self.assertEqual(next(each for each in receipts if each.get("kind") == "opening.publish")["result"]["no_tldr"], REASON)
