from __future__ import annotations

"""The everyday CLI verbs, run against temporary profiles and records only."""

import io
import json
import os
from pathlib import Path
import re
import select
import selectors
import signal
import sqlite3
import subprocess
import sys
import threading
import time
import types
import unittest
from unittest import mock

from aim_next import Store
from aim_next import cli, journal
from aim_next.contract import StoreError
from aim_next.effects_watch import NativeWatch, WatchError, WatchStopped
from aim_next.profile import load_profile
import test_agent_cli


ROOT = Path(__file__).resolve().parents[1]


class AgentVerbCase(test_agent_cli.AgentCLIBase):
    def run_cli(self, *argv, actor="agent-a", stdin=b""):
        stdout, stderr = io.StringIO(), io.StringIO()
        code = cli.main(["--profile", str(self.profiles[actor])] + list(argv),
                        stdin=io.BytesIO(stdin), stdout=stdout, stderr=stderr)
        return code, stdout.getvalue(), stderr.getvalue()

    def root_post_guidance(self, out, message):
        """Check the complete guidance, allowing the age of a fresh cover to vary."""
        age = re.search(r" · updated (\d+s) ago\n", out)
        self.assertIsNotNone(age, out)
        return (f"Cover next · No Now or Next row · updated {age[1]} ago\n"
                f"If these words change what is next, update the cover with aim-next cover {message}"
                " --expected 1 --now 'Current step' --next 'Next step'\n"
                f"to add or correct: aim-next edit {message} --expected 1 -\n")

    def watch_post(self, body, **kwargs):
        return self.run_cli("post", "t1", "--divergence-reason", "Separate watch delivery",
                            "--tells", "agent-b", body, **kwargs)

    def outbox(self, actor="agent-a"):
        return Path(self.temp.name).resolve() / (actor + ".outbox")

    def saved(self, actor="agent-a"):
        directory = self.outbox(actor)
        return sorted(path.name for path in directory.iterdir()) if directory.exists() else []

    def latest(self, topic="t1"):
        return self.sql("SELECT id,seq,author_id,body,addressees,reply_to FROM messages WHERE topic_id=? ORDER BY seq DESC LIMIT 1", (topic,))[0]


class PostAndOutboxCase(AgentVerbCase):
    def test_addressed_agent_reads_check_guidance_in_the_cli(self):
        code, out, err = self.run_cli("--json", "post", "t1", "--asks", "owner", "--option", "Yes", "--option", "Later",
                                      "--default", "I'll wait.", "--divergence-reason", "An independent question.",
                                      "Can the crew start on Monday?")
        self.assertEqual((code, err), (0, ""), out)
        ask = json.loads(out.splitlines()[-1])["result"]["message_id"]
        check = self.committed(self.command("for_you.check", target={"ask_id": ask}))
        code, out, err = self.run_cli("read", "t1")
        self.assertEqual((code, err), (0, ""), out)
        self.assertIn("Is this still needed?", out)
        self.assertIn("from less than an hour ago", out)
        self.assertIn("aim-next reply " + check["question_id"] + " --tells owner --quote 'Is this still needed?'", out)
        self.assertIn("aim-next withdraw " + ask, out)

    def test_day_old_ask_review_preserves_sent_time_and_replays_saved_posts(self):
        choices = ("--option", "Yes", "--option", "Later", "--default", "I'll wait.")
        post = ("--json", "post", "t1", "--asks", "owner", "--divergence-reason", "Separate decisions.", *choices)
        code, out, err = self.run_cli(*post, "--operation", "saved-ask", "A previously saved Ask?")
        self.assertEqual((code, err), (0, ""), out)
        saved = json.loads(out.splitlines()[-1])
        first = saved["result"]["message_id"]
        second_topic = self.run_cli("start", "w1", "--title", "A different topic", "--with", "agent-a", "Another subject")
        self.assertEqual(second_topic[0], 0, second_topic)
        topic, = self.sql("SELECT id FROM topics WHERE title='A different topic'")[0]
        other_post = ("--json", "post", topic, "--asks", "owner", "--divergence-reason", "Separate decisions.", *choices)
        asks = []
        for index in range(5):
            code, out, err = self.run_cli(*other_post, f"Older Ask number {index}?")
            self.assertEqual((code, err), (0, ""), out)
            asks.append(json.loads(out.splitlines()[-1])["result"]["message_id"])
        sent = self.sql("SELECT sent_ms FROM messages WHERE id=?", (first,))[0][0]
        later = (time.time() + 86401)
        with mock.patch("time.time", return_value=later):
            def old_asks():
                rows = self.store.view("agent-a", "old_asks", {"recipients": ["owner"]})["items"]
                return {row["message_id"] for row in rows}

            self.assertIn(asks[0], old_asks())
            code, out, err = self.run_cli(*post, "--operation", "new-ask", "One more Ask?")
            self.assertEqual((code, err), (0, ""), out)
            new = json.loads(out.splitlines()[-1])
            self.assertIn(asks[0], old_asks())
            replay = self.run_cli(*post, "--operation", "saved-ask", "A previously saved Ask?")
            self.assertEqual(replay[0], 0, replay)
            self.assertEqual(json.loads(replay[1].splitlines()[-1]), saved)
            kept = self.run_cli("keep-ask", asks[0], "--reason", "The decision still holds up work.")
            self.assertEqual(kept[0], 0, kept)
            self.assertEqual(self.sql("SELECT sent_ms FROM messages WHERE id=?", (first,)), [(sent,)])
            withdrew = self.run_cli("withdraw", asks[1])
            self.assertEqual(withdrew[0], 0, withdrew)
            self.assertNotIn(asks[0], old_asks())
            self.assertNotIn(asks[1], old_asks())
            replay = self.run_cli(*post, "--operation", "new-ask", "One more Ask?")
            self.assertEqual(replay[0], 0, replay)
            self.assertEqual(json.loads(replay[1].splitlines()[-1]), new)

    def test_edit_attach_appends_a_verified_image_without_replacing_existing_ones(self):
        image = ROOT / "tests" / "fixtures" / "media" / "one.png"
        body = "Words to keep"
        code, output, problem = self.run_cli("post", "t1", "--divergence-reason", "Image edit fixture",
                                             "--attach", str(image), body)
        self.assertEqual(code, 0, (output, problem))
        message_id = self.latest()[0]
        source = {"source_ref": {"kind": "message", "id": message_id}}
        original = self.store.view("agent-a", "source", source)["attachments"][0]

        code, output, problem = self.run_cli("edit", message_id, "--expected", "1",
                                             "--attach", str(image), "-", stdin=body.encode())
        self.assertEqual(code, 0, (output, problem))
        self.assertIn("to revision 2", output)
        revised = self.store.view("agent-a", "source", source)
        self.assertEqual(revised["body"], body)
        old, added = revised["attachments"]
        self.assertEqual(old, original)
        self.assertTrue(added["inline"])
        self.assertNotEqual(added["id"], old["id"])
        self.assertEqual(added["sha256"], old["sha256"])

        code, output, problem = self.run_cli("edit", message_id, "--expected", "2",
                                             "--attach", str(image), "-", stdin=body.encode())
        self.assertEqual(code, 0, (output, problem))
        self.assertIn("to revision 3", output)
        repeated = self.store.view("agent-a", "source", source)
        self.assertEqual(repeated["attachments"][:2], revised["attachments"])
        self.assertEqual(len({item["id"] for item in repeated["attachments"]}), 3)

    def test_tell_with_a_choice_prompts_before_saving_or_uploading(self):
        root = self.opening["id"]
        before = self.latest()
        options = "| Option | Effect |\n| --- | --- |\n| A | Ship now |\n| B | Wait |"
        for command, body in (
            (("post", "t1"), options),
            (("reply", root, "--quote", "Opening message"), "The timing is **your call**."),
            (("reply", root, "--quote", "Opening message"), "The timing is *your* call."),
            (("reply", root, "--quote", "Opening message"), "The timing is _your_ call."),
            (("reply", root, "--quote", "Opening message"), "The timing is **_your_** call."),
            (("reply", root, "--quote", "Opening message"), "D and E are yours to choose."),
            (("reply", root, "--quote", "Opening message"), "The remaining options are yours."),
            (("reply", root, "--quote", "Opening message"), "Those paths remain yours to choose."),
        ):
            with self.subTest(command=command):
                code, out, _ = self.run_cli("--json", *command, "--tells", "owner", "--attach", "/missing", body)
                self.assertEqual(code, 2)
                error = json.loads(out.splitlines()[-1])["error"]
                self.assertEqual(error["code"], "CONFIRM_TELL_INTENT")
                for flag in ("--decide", "--option", "--default", "--no-decision"):
                    self.assertIn(flag, error["message"])
        self.assertEqual(self.saved(), [])
        self.assertEqual(self.latest(), before)

    def test_corrected_decision_ask_records_the_cover_wait_with_options(self):
        root = self.opening["id"]
        question = "When should we ship?"
        code, out, err = self.run_cli("reply", root, "--quote", "Opening message", "--decide", "owner",
                                      "--option", "Ship both fixes", "--option", "Wait for review", "--default", "Wait for review",
                                      question + "\n\nBoth fixes are ready. What happens after review?")
        self.assertEqual(code, 0, err)
        ask = self.latest()[0]
        cover = self.store.view("owner", "dossier_cover", {"message_id": root})["cover"]
        [wait] = cover["waiting"]
        self.assertEqual(wait["ask_id"], ask)
        self.assertEqual(wait["actor_id"], "owner")
        self.assertEqual(wait["text"], question)
        self.assertEqual(wait["options"], ["Ship both fixes", "Wait for review"])
        self.assertEqual(wait["default"], "Wait for review")
        answer = self.envelope("message.choose", {"message_id": ask}, {"ordinal": 0},
                               {"message_revision": 1}, op="decision-answer")
        self.committed(self.store.command("owner", answer))
        settled = self.store.view("owner", "dossier_cover", {"message_id": root})
        self.assertEqual((settled["cover"] or {}).get("waiting", []), [])
        source = self.store.view("owner", "source", {"source_ref": {"kind": "message", "id": ask}})
        self.assertEqual(source["question"]["choice_rows"][0]["answer"]["option"], "Ship both fixes")

    def test_reading_a_cover_decision_leaves_both_waits_and_each_answer_is_exact(self):
        root = self.opening["id"]
        self.participation("agent-b", True)

        def decide(agent, words):
            code, _, err = self.run_cli("reply", root, "--quote", "Opening message", "--decide", "owner",
                                        "--option", "Tuesday", "--option", "Wednesday", "--default", "Tuesday",
                                        words, actor=agent)
            self.assertEqual(code, 0, err)
            return self.latest()[:2]

        def waits():
            cover = self.store.view("owner", "dossier_cover", {"message_id": root})["cover"]
            return {wait["ask_id"] for wait in (cover or {}).get("waiting", [])}

        def unread():
            page = self.store.view("owner", "topic_messages", {"topic_id": "t1", "limit": 20})
            return {item["id"] for item in page["items"] if item["unread"]}

        earlier, _ = decide("agent-a", "When should the volunteers arrive?")
        decision, seq = decide("agent-b", "When should the doors open?")
        self.assertEqual(waits(), {earlier, decision})
        self.assertEqual(unread() & {earlier, decision}, {earlier, decision})
        self.committed(self.command("topic.read_through", {"from_seq": seq, "seq": seq},
                                    target={"topic_id": "t1"}))
        self.assertEqual(unread() & {earlier, decision}, {earlier})
        self.assertEqual(waits(), {earlier, decision})
        self.committed(self.command("message.post", {"body": "A note about the original topic.", "reply_to": root},
                                    target={"topic_id": "t1"}))
        self.assertEqual(waits(), {earlier, decision})
        self.committed(self.command("message.choose", {"ordinal": 0}, target={"message_id": decision},
                                    expected={"message_revision": 1}))
        self.assertEqual(waits(), {earlier})
        self.committed(self.command("message.post", {"body": "Wednesday works for our volunteers.",
                                    "reply_to": earlier, "addressees": ["agent-a"], "intent": "tell"},
                                    target={"topic_id": "t1"}))
        self.assertEqual(waits(), set())

    def test_decide_keeps_the_whole_question_with_literal_question_marks(self):
        root = self.opening["id"]
        for question in ("Should we file item No. 518 as a Fix or a Build?",
                         "Should Dr. Lee review the memo today?",
                         "Should Prof. Ng ask Acme Inc. to review the U.S. release at 3 p.m. today?",
                         "Should the button say ‘Ready?’ or ‘Continue’?",
                         'Should the banner say "Ready?" or "Continue"?',
                         "Should the label be ``Use `ready?` now?`` or `Continue`?"):
            with self.subTest(question=question):
                code, _, err = self.run_cli("reply", root, "--quote", "Opening message", "--decide", "owner",
                                            "--exchange", "Wording", "--option", "Ready", "--option", "Continue", "--default", "Continue",
                                            question + "\n\nThe footer stays as written.")
                self.assertEqual(code, 0, err)
                ask = self.latest()[0]
                cover = self.store.view("owner", "dossier_cover", {"message_id": root})["cover"]
                wait = next(row for row in cover["waiting"] if row["ask_id"] == ask)
                self.assertEqual(wait["text"], question)

    def test_decide_go_ahead_keeps_the_permission_path_and_default(self):
        root = self.opening["id"]
        code, _, err = self.run_cli("reply", root, "--quote", "Opening message", "--decide", "owner",
                                    "--go-ahead", "--default", "Keep the release on hold", "May I ship?")
        self.assertEqual(code, 0, err)
        ask = self.latest()[0]
        source = self.store.view("owner", "source", {"source_ref": {"kind": "message", "id": ask}})
        self.assertTrue(source["go_ahead"])
        [wait] = self.store.view("owner", "dossier_cover", {"message_id": root})["cover"]["waiting"]
        self.assertEqual((wait["ask_id"], wait["default"]), (ask, "Keep the release on hold"))

    def test_decide_requires_a_person_question_choices_and_default(self):
        cases = (
            (("--decide", "owner", "--option", "Ship"), "When should we ship?", "DECISION_DETAILS_REQUIRED"),
            (("--decide", "owner", "--default", "Wait"), "When should we ship?", "DECISION_DETAILS_REQUIRED"),
            (("--decide", "owner", "--option", "Ship", "--default", "Wait"), "Ship.\n\nIs that clear?", "DECISION_QUESTION_REQUIRED"),
            (("--decide", "owner", "--option", "Ship", "--default", "Wait"),
             "Dr. Lee reviewed the memo. Should we ship?", "DECISION_QUESTION_REQUIRED"),
            (("--decide", "owner", "--option", "Ship", "--default", "Wait"), "No. Should we ship?", "DECISION_QUESTION_REQUIRED"),
            (("--decide", "owner", "--option", "Ship", "--default", "Wait"),
             "The incident banner reads ‘Retry now?’ while the relay is offline.", "DECISION_QUESTION_REQUIRED"),
            (("--decide", "owner", "--option", "Ship", "--default", "Wait"),
             "The fallback is \u0060Retry now?\u0060 while the relay is offline.", "DECISION_QUESTION_REQUIRED"),
            (("--decide", "agent-b", "--option", "Ship", "--default", "Wait"), "When should we ship?", "INVALID_ARGUMENT"),
        )
        for flags, body, expected in cases:
            with self.subTest(flags=flags, body=body):
                code, out, _ = self.run_cli("--json", "post", "t1", *flags, body)
                self.assertEqual(code, 2)
                error = json.loads(out.splitlines()[-1])["error"]
                self.assertEqual(error["code"], expected)
                if expected == "DECISION_QUESTION_REQUIRED":
                    self.assertIn("bold opening, give it one sentence", error["message"])
                    self.assertIn("question immediately after it", error["message"])
        self.assertEqual(self.saved(), [])

    def test_tell_exception_and_saved_retry_leave_outgoing_text_unchanged(self):
        body = "The log originally said: the timing is yours. The launch already happened."
        kwargs = ("reply", self.opening["id"], "--quote", "Opening message", "--tells", "owner", "--operation", "saved-info")
        confirmed = (*kwargs, "--no-decision", "Reporting a past decision", body)
        code, _, err = self.run_cli(*confirmed)
        self.assertEqual(code, 0, err)
        sent = self.latest()
        self.assertEqual(sent[3], "> Opening message\n\n" + body)
        operation = self.store.view("agent-a", "operation", {"operation_id": "saved-info"})
        self.assertEqual(operation["result"]["no_decision"], "Reporting a past decision")
        code, _, err = self.run_cli(*confirmed)
        self.assertEqual(code, 0, err)
        self.assertEqual(self.latest(), sent)
        code, out, _ = self.run_cli("--json", "post", "t1", "--tells", "owner", "--no-decision", "  ", body)
        self.assertEqual(code, 2)
        self.assertEqual(json.loads(out)["error"]["code"], "INVALID_ARGUMENT")

    def test_tell_guard_ignores_quotes_code_status_tables_and_agent_tells(self):
        body = ("> The decision is yours.\n\n```md\n| Option | Effect |\n| --- | --- |\n| A | Ship |\n```\n\n"
                "The example contains `which do you want` and ``Literal `code`: *your* call`` in code spans.\n\n"
                "| Item | State |\n| --- | --- |\n| Review | Done |")
        post = ("post", "t1", "--divergence-reason", "Separate fixture subject")
        code, _, err = self.run_cli(*post, "--tells", "owner", body)
        self.assertEqual(code, 0, err)
        self.participation("agent-b", True)
        code, _, err = self.run_cli(*post, "--tells", "agent-b", "The order is your call.")
        self.assertEqual(code, 0, err)

    def test_tell_guard_uses_explicit_addresses_for_each_choice(self):
        self.participation("agent-b", True)
        reply = ("reply", self.opening["id"], "--quote", "Opening message", "--tells", "owner,agent-b")
        body = "@owner The checks passed.\n\n@[agent-b] The timing is yours to choose."
        code, _, err = self.run_cli(*reply, body)
        self.assertEqual(code, 0, err)
        before = self.latest()
        code, out, _ = self.run_cli("--json", *reply, body + "\n\n@owner The release date is yours to choose.")
        self.assertEqual(code, 2)
        self.assertEqual(json.loads(out.splitlines()[-1])["error"]["code"], "CONFIRM_TELL_INTENT")
        self.assertEqual(self.latest(), before)

    def test_post_saves_the_request_before_dispatch_and_the_receipt_after(self):
        seen = []
        original = Store.command

        def command(store, actor, envelope):
            # The request already sits in the outbox when Core receives it,
            # and no receipt exists yet.
            seen.append(self.saved())
            return original(store, actor, envelope)
        with mock.patch.object(Store, "command", command):
            code, out, err = self.run_cli("post", "t1", "--divergence-reason", "Independent greeting", "--tells", "owner", "Hello from the CLI")
        self.assertEqual((code, err), (0, ""))
        message = self.latest()
        self.assertEqual(message[2:5], ("agent-a", "Hello from the CLI", '["owner"]'))
        self.assertEqual(out, "posted %s in t1 (1 deliveries queued)\n" % message[0]
                         + self.root_post_guidance(out, message[0]))
        [request] = seen[0]
        operation = request[:-len(".request.json")]
        self.assertTrue(request.endswith(".request.json"))
        self.assertEqual(self.saved(), [operation + ".receipt.json", request])
        saved = json.loads((self.outbox() / request).read_text())
        self.assertEqual(saved["binding"], self.captured)
        self.assertEqual(saved["command"]["kind"], "message.post")
        self.assertEqual(saved["command"]["args"], {"body": "Hello from the CLI", "addressees": ["owner"],
                                                   "intent": "tell", "divergence_reason": "Independent greeting"})
        receipt = json.loads((self.outbox() / (operation + ".receipt.json")).read_text())
        self.assertEqual(receipt, self.store.view("agent-a", "operation", {"operation_id": operation}))
        # The saved request is also a valid legacy command request.
        self.assertEqual(self.invoke("command", request_path=self.outbox() / request, value=None)[:2], (0, receipt))

    def test_unrecorded_post_keeps_its_request_and_retry_sends_it_unchanged(self):
        blocker = sqlite3.connect(str(self.path), isolation_level=None)
        self.addCleanup(blocker.close)
        blocker.execute("BEGIN IMMEDIATE")
        code, out, err = self.run_cli("post", "t1", "--divergence-reason", "Independent input", "-", stdin="Through stdin é\n".encode("utf-8"))
        self.assertEqual(code, 75)
        self.assertIn("DATABASE_BUSY", err)
        [request] = self.saved()
        operation = request[:-len(".request.json")]
        self.assertIn("retry " + operation, err)
        blocker.rollback()
        count = self.sql("SELECT count(*) FROM messages")[0][0]
        code, out, err = self.run_cli("retry", operation)
        self.assertEqual((code, err), (0, ""))
        self.assertEqual(out, "recorded %s (message.post)\n" % operation)
        self.assertEqual(self.latest()[3], "Through stdin é\n")
        code, out, _ = self.run_cli("--json", "retry", operation)
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(out), self.store.view("agent-a", "operation", {"operation_id": operation}))
        self.assertEqual(self.sql("SELECT count(*) FROM messages")[0][0], count + 1)
        self.assertEqual(self.saved(), [operation + ".receipt.json", request])

    def test_refusals_are_recorded_and_reported_with_their_exit(self):
        code, out, err = self.run_cli("post", "t1", "--divergence-reason", "Check a new recipient", "--tells", "outsider", "Nobody can reply")
        self.assertEqual((code, out), (2, ""))
        self.assertIn("rejected REPLY_PATH_UNAVAILABLE", err)
        self.assertEqual(len(self.saved()), 2)
        code, out, err = self.run_cli("retry", "../escape")
        self.assertEqual(code, 2)
        code, out, err = self.run_cli("retry", "cli-never-saved")
        self.assertEqual((code, out), (2, ""))
        self.assertIn("INVALID_REQUEST", err)
        code, out, err = self.run_cli("--json", "retry", "cli-never-saved")
        self.assertEqual((code, json.loads(out)["error"]["code"], err), (2, "INVALID_REQUEST", ""))
        code, out, err = self.run_cli("post", "t1", "--outbox", "relative", "x")
        self.assertEqual(code, 2)
        # The legacy verbs are unchanged and take none of the new options.
        self.assertEqual(self.run_cli("--json", "binding")[0], 2)
        self.assertEqual(json.loads(self.run_cli("binding")[1]), {"v": 1, "binding": self.captured})

    def test_a_final_unrecorded_refusal_is_not_offered_for_retry(self):
        code, out, err = self.run_cli("post", "t1", "--tells", "x" * 201, "Never sendable")
        self.assertEqual((code, out), (2, ""))
        [request] = self.saved()
        operation = request[:-len(".request.json")]
        self.assertEqual(err, "not recorded INVALID_ARGUMENT: Invalid addressee (operation %s)\n" % operation)
        # A reply context that cannot exist is a recorded refusal.
        code, out, err = self.run_cli("post", "t1", "--reply-to", "m-missing", "Replying to nothing")
        self.assertEqual(code, 2)
        self.assertIn("rejected INVALID_REPLY", err)
        self.assertNotIn("retry", err)

    def test_text_that_is_not_utf8_is_an_invalid_request_and_nothing_is_saved(self):
        # Python gives argv bytes that are not UTF-8 as lone surrogates.
        before = self.records()
        for argv in (["post", "t1", "caf\udce9 bad byte"], ["start", "w1", "--title", "T\udcff", "words"],
                     ["post", "t1", "--tells", "own\udcffer", "hi"], ["post", "t1", "--reply-to", "m-\udcff", "hi"]):
            with self.subTest(argv=argv):
                code, out, err = self.run_cli(*argv)
                self.assertEqual((code, out), (2, ""))
                self.assertEqual(err, "INVALID_REQUEST: Use bounded UTF-8 text, or a saved request with an exact binding.\n")
                code, out, err = self.run_cli("--json", *argv)
                self.assertEqual((code, err), (2, ""))
                self.assertEqual([json.loads(line)["error"]["code"] for line in out.splitlines()], ["INVALID_REQUEST"])
        self.assertEqual(self.saved(), [])
        self.assertEqual(self.records(), before)
        # The real entry point receives the bytes themselves.
        prefix = os.environ.get("PYTHONPYCACHEPREFIX")
        interpreter = [sys.executable, "-I"] + (["-X", "pycache_prefix=" + prefix] if prefix else [])
        ran = subprocess.run(interpreter + [str(ROOT / "bin" / "aim-next"), "--profile", str(self.profiles["agent-a"]), "--json",
                                            "post", "t1", b"caf\xe9"], stdin=subprocess.DEVNULL, capture_output=True)
        self.assertEqual((ran.returncode, ran.stderr), (2, b""))
        self.assertEqual(json.loads(ran.stdout)["error"]["code"], "INVALID_REQUEST")
        self.assertEqual(self.saved(), [])

    def test_an_unconfirmed_post_names_its_operation_for_retry(self):
        original = Store.command
        for failure, exit_code, prefix in ((KeyboardInterrupt(), 130, "CLI_INTERRUPTED"),
                                           (StoreError("lost"), 1, "CLI_REQUEST_UNCONFIRMED")):
            with self.subTest(failure=prefix):
                def command(store, actor, envelope):
                    original(store, actor, envelope)
                    raise failure
                body = "Hello once " + prefix
                with mock.patch.object(Store, "command", command):
                    code, out, err = self.run_cli("post", "t1", "--divergence-reason", "Unconfirmed delivery", body)
                self.assertEqual((code, out), (exit_code, ""))
                [operation] = [name[:-len(".request.json")] for name in self.saved() if name.endswith(".request.json")
                               and json.loads((self.outbox() / name).read_text())["command"]["args"]["body"] == body]
                self.assertEqual(err, "%s: operation %s may be recorded; `retry %s` returns its outcome without sending it twice.\n" % (
                    prefix, operation, operation))
                code, out, err = self.run_cli("retry", operation)
                self.assertEqual((code, out, err), (0, "recorded %s (message.post)\n" % operation, ""))
                self.assertEqual(self.sql("SELECT count(*) FROM messages WHERE body=?", (body,)), [(1,)])

    def test_output_lost_after_the_receipt_names_its_operation(self):
        class Broken(io.StringIO):
            def write(self, text):
                raise OSError("closed")
        stderr = io.StringIO()
        code = cli.main(["--profile", str(self.profiles["agent-a"]), "post", "t1", "--divergence-reason", "Test output delivery", "Printed nowhere"],
                        stdin=io.BytesIO(b""), stdout=Broken(), stderr=stderr)
        self.assertEqual(code, 1)
        [receipt] = [name for name in self.saved() if name.endswith(".receipt.json")]
        operation = receipt[:-len(".receipt.json")]
        self.assertEqual(stderr.getvalue(), "CLI_OUTPUT_UNCONFIRMED: operation %s may be recorded; "
                         "`retry %s` returns its outcome without sending it twice.\n" % (operation, operation))

    def test_retry_sends_only_a_request_saved_for_this_binding(self):
        blocker = sqlite3.connect(str(self.path), isolation_level=None)
        self.addCleanup(blocker.close)
        blocker.execute("BEGIN IMMEDIATE")
        self.assertEqual(self.run_cli("post", "t1", "Saved by agent-a")[0], 75)
        blocker.rollback()
        [request] = self.saved()
        operation = request[:-len(".request.json")]
        self.outbox("agent-b").mkdir(mode=0o700)
        (self.outbox("agent-b") / request).write_bytes((self.outbox() / request).read_bytes())
        before = self.records()
        code, out, err = self.run_cli("retry", operation, actor="agent-b")
        self.assertEqual((code, out), (2, ""))
        self.assertIn("BINDING_MISMATCH", err)
        self.assertEqual(self.records(), before)
        # --json reports the CLI's own refusal as a result line, not silence.
        code, out, err = self.run_cli("--json", "retry", operation, actor="agent-b")
        self.assertEqual((code, err), (2, ""))
        self.assertEqual(json.loads(out)["error"]["code"], "BINDING_MISMATCH")
        self.assertEqual(self.records(), before)

    def test_unwritable_outbox_sends_nothing(self):
        blocked = Path(self.temp.name) / "not-a-directory"
        blocked.write_text("")
        before = self.records()
        code, out, err = self.run_cli("--outbox", str(blocked), "post", "t1", "Never sent")
        self.assertEqual(code, 1)
        self.assertIn("CLI_OUTBOX_UNAVAILABLE", err)
        self.assertEqual(self.records(), before)


class ReadingVerbCase(AgentVerbCase):
    def test_durability_refusal_reaches_plain_json_and_legacy_cli_before_dispatch(self):
        before = self.records()
        mode = journal.preferred()
        other = "delete" if mode == "wal" else "wal"
        # Exercise real Store validation without switching the fixture's journal.
        with mock.patch.object(journal, "preferred", return_value=other):
            code, result, diagnostic = self.invoke("command", self.memory_command())
            plain = self.run_cli("inbox")
            json_code, out, err = self.run_cli("--json", "inbox")
        self.assertEqual((code, diagnostic, json_code, err), (2, "", 2, ""))
        self.assertEqual(json.loads(out), result)
        self.assertIs(result["recorded"], False)
        error = result["error"]
        self.assertIs(error["retryable"], False)
        self.assertEqual(error["code"], "SQLITE_DURABILITY_MISMATCH")
        self.assertIn("The selected durability settings are not active", error["message"])
        self.assertIn("SQLite", error["message"])
        self.assertEqual(plain, (2, "", error["code"] + ": " + error["message"] + "\n"))
        self.assertEqual(self.sql("PRAGMA journal_mode"), [(mode,)])
        self.assertEqual(self.records(), before)

    def test_unrecognized_store_text_stays_private_on_both_cli_paths(self):
        message = "The selected durability settings are not active at /private/fixture"
        with mock.patch.object(Store, "_open", side_effect=StoreError(message)):
            code, result, diagnostic = self.invoke("binding")
            plain = self.run_cli("inbox")
        self.assertEqual((code, diagnostic), (2, ""))
        self.assertEqual(result["error"]["code"], "PROFILE_UNAVAILABLE")
        self.assertNotIn("/private/fixture", str(result))
        self.assertEqual(plain, (2, "", "PROFILE_UNAVAILABLE: " + result["error"]["message"] + "\n"))

    def post(self, actor, body, topic="t1", **args):
        if args.get("addressees"):
            args.setdefault("intent", "tell")
        receipt = self.store.command(actor, self.envelope("message.post", {"topic_id": topic}, dict(args, body=body)))
        return self.committed(receipt)["message_id"]

    def test_topics_keeps_a_filed_topic_in_the_flat_list(self):
        self.committed(self.command("folder.create", {"name": "Filed", "topic_ids": ["t1"]},
                                    target={"workspace_id": "w1"}))
        code, out, err = self.run_cli("topics", "w1")
        self.assertEqual((code, err), (0, ""))
        self.assertTrue(any(line.startswith("t1  Topic") for line in out.splitlines()), out)

    def test_outcomes_topics_read_and_inbox(self):
        self.committed(self.command("opening.save", {"workspace_id": "w1", "topic_id": "t0", "title": "Older topic",
            "participants": ["agent-a"], "body": "Quiet", "attachments": []}, target={"opening_id": "o0"},
            expected={"opening_revision": 0}))
        self.committed(self.command("opening.publish", {}, target={"opening_id": "o0"}, expected={"opening_revision": 1}))
        long_body = "Line one\n" + "x" * 2000
        long_id = self.post("owner", long_body)
        code, out, _ = self.run_cli("outcomes")
        # Each outcome ends with where it stands (item 86): the owner's post is work on it, said at its time.
        latest = self.sql("SELECT max(activity_ms) FROM topics WHERE workspace_id='w1'")[0][0]
        at = time.strftime("%Y-%m-%d %H:%M", time.localtime(latest / 1000.0))
        self.assertEqual((code, out), (0, "w1  Isolated test  (owner owner, to keep)  worked on at %s\n" % at))
        code, out, _ = self.run_cli("topics", "w1")
        self.assertEqual(code, 0)
        # The outcome's conversation comes first, on its own line, then its topics.
        conversation, *topics = out.splitlines()
        self.assertRegex(conversation, r"^conversation t-[0-9a-f]{32} \(agent-a answers; 0 new\)$")
        self.assertEqual([line.split("  ")[0] for line in topics], ["t0", "t1"], "641: posting in t1 does not move it above the newer t0")
        code, out, _ = self.run_cli("read", "t1")
        self.assertEqual(code, 0)
        seq = self.sql("SELECT seq FROM messages WHERE id=?", (long_id,))[0][0]
        self.assertIn("#%s %s owner\n  Line one\n  %s\n" % (seq, long_id, "x" * 2000), out)
        self.assertTrue(out.startswith("t1  Topic\n"))
        code, out, _ = self.run_cli("read", "t1", "--after", str(seq))
        self.assertEqual(out, "t1  Topic\nno messages after #%s\n" % seq)
        code, out, _ = self.run_cli("read", "t1", "--limit", "1")
        self.assertIn("more after #", out)
        code, out, _ = self.run_cli("inbox")
        self.assertEqual(code, 0)
        lines = out.splitlines()
        items = sorted(self.store.view("agent-a", "deliveries", {})["items"], key=lambda item: item["seq"])
        self.assertEqual(len(lines), len(items))
        self.assertTrue(lines[-1].startswith('delivery "Topic" #%s owner: Line one xxx' % seq), lines[-1])
        self.assertTrue(lines[-1].endswith("[%s in t1]" % items[-1]["id"]))
        code, out, _ = self.run_cli("--json", "inbox")
        self.assertEqual(json.loads(out.splitlines()[0])["items"][0]["topic"]["title"], items[0]["topic"]["title"])
        code, out, err = self.run_cli("read", "t-missing")
        self.assertEqual((code, out), (2, ""))
        self.assertIn("FORBIDDEN", err)

    def test_plain_output_escapes_control_characters_from_other_actors(self):
        body = "\x1b]0;owned\x07hello \x1b[2J\x9b31m\nsecond\r#9 m-fake owner\ttabbed"
        self.post("owner", body, addressees=["agent-a"])
        for verb in ("read", "inbox"):
            with self.subTest(verb=verb):
                code, out, _ = self.run_cli(*((verb, "t1") if verb == "read" else (verb,)))
                self.assertEqual(code, 0)
                for control in ("\x1b", "\x07", "\r", "\x9b"):
                    self.assertNotIn(control, out)
                self.assertIn("\\x1b]0;owned\\x07hello \\x1b[2J\\x9b31m", out)
        code, out, _ = self.run_cli("read", "t1")
        self.assertIn("\n  second\\x0d#9 m-fake owner\ttabbed\n", out)
        code, out, _ = self.run_cli("--json", "inbox")
        self.assertNotIn("\x9b", out)
        self.assertIn(body, [item["message"]["body"] for item in json.loads(out)["items"]])

    def test_start_names_its_opening_and_publish_finishes_it(self):
        blocker = sqlite3.connect(str(self.path), isolation_level=None)
        self.addCleanup(blocker.close)
        blocker.execute("BEGIN IMMEDIATE")
        code, out, err = self.run_cli("start", "w1", "--title", "Resumed", "--with", "agent-b", "Opening words")
        self.assertEqual((code, out), (75, ""))
        [request] = self.saved()
        saved = json.loads((self.outbox() / request).read_text())["command"]
        opening, topic = saved["target"]["opening_id"], saved["args"]["topic_id"]
        self.assertIn("retry %s" % saved["operation_id"], err)
        self.assertIn("start: opening %s will start topic %s; once its save is recorded, `publish %s` starts it." % (
            opening, topic, opening), err)
        blocker.rollback()
        self.assertEqual(self.run_cli("retry", saved["operation_id"])[0], 0)
        self.assertEqual(self.sql("SELECT count(*) FROM topics WHERE id=?", (topic,)), [(0,)])
        code, out, err = self.run_cli("publish", opening)
        self.assertEqual((code, err), (0, ""))
        message = self.sql("SELECT id FROM messages WHERE topic_id=?", (topic,))[0][0]
        self.assertEqual(out, 'started %s "Resumed" in w1 with %s\n' % (topic, message))
        self.assertEqual(self.sql("SELECT actor_id FROM topic_participants WHERE topic_id=? ORDER BY actor_id", (topic,)),
                         [("agent-a",), ("agent-b",)])
        self.assertEqual(self.run_cli("publish", opening), (0, "already published %s as %s with %s\n" % (opening, topic, message), ""))
        code, out, err = self.run_cli("publish", "o-unknown")
        self.assertEqual((code, out), (2, ""))
        self.assertIn("FORBIDDEN", err)

    def test_a_start_or_post_named_by_its_operation_returns_the_same_topic_and_message_when_sent_again(self):
        # A deploy that stopped after opening a fix topic runs again: the same operation answers with what it made.
        topics = lambda: self.sql("SELECT count(*) FROM topics")[0][0]
        answers = lambda result: (result[0], [json.loads(line) for line in result[1].splitlines()], result[2])
        before = topics()
        first = self.run_cli("--json", "start", "w1", "--title", "Fix it", "--with", "agent-b", "--operation", "fix-units-abc", "It got worse")
        self.assertEqual(first[0], 0, first[2])
        again = self.run_cli("--json", "start", "w1", "--title", "Fix it", "--with", "agent-b", "--operation", "fix-units-abc", "It got worse")
        self.assertEqual(answers(again), answers(first))
        self.assertEqual(topics(), before + 1)
        [(topic,)] = self.sql("SELECT id FROM topics WHERE title='Fix it'")
        self.assertIn(topic, first[1])
        post = ("--json", "post", topic, "--divergence-reason", "New failure", "--tells", "agent-b", "--operation", "fix-post-units-abc", "Worse again")
        sent = self.run_cli(*post)
        self.assertEqual(sent[0], 0, sent[2])
        self.assertEqual(answers(self.run_cli(*post)), answers(sent))
        self.assertEqual(self.sql("SELECT count(*) FROM messages WHERE topic_id=?", (topic,)), [(2,)])
        # The same name for different words is refused, and sends nothing.
        code, out, _ = self.run_cli(*post[:-1], "Other words")
        self.assertEqual((code, json.loads(out)["error"]["code"]), (2, "OPERATION_PAYLOAD_MISMATCH"))
        code, out, _ = self.run_cli("--json", "start", "w1", "--title", "Fix it now", "--operation", "fix-units-abc", "It got worse")
        self.assertEqual((code, json.loads(out)["error"]["code"]), (2, "OPERATION_PAYLOAD_MISMATCH"))
        self.assertEqual((topics(), self.sql("SELECT count(*) FROM messages WHERE topic_id=?", (topic,))), (before + 1, [(2,)]))
        # A request saved but never recorded keeps its name: other words under it are refused before they are sent.
        blocker = sqlite3.connect(str(self.path), isolation_level=None)
        self.addCleanup(blocker.close)
        blocker.execute("BEGIN IMMEDIATE")
        retry = ("post", topic, "--divergence-reason", "Retry after contention", "--tells", "agent-b",
                 "--operation", "fix-post-units-def")
        self.assertEqual(self.run_cli(*retry, "First words")[0], 75)
        blocker.rollback()
        code, out, _ = self.run_cli("--json", *retry, "Later words")
        self.assertEqual((code, json.loads(out)["error"]["code"]), (2, "OPERATION_PAYLOAD_MISMATCH"))
        self.assertEqual(self.run_cli(*retry, "First words")[0], 0)
        self.assertEqual([row[0] for row in self.sql("SELECT body FROM messages WHERE topic_id=? ORDER BY seq", (topic,))][1:],
                         ["Worse again", "First words"])
        # Without --operation, each start is its own topic.
        self.assertEqual(self.run_cli("start", "w1", "--title", "Fix it", "words")[0], 0)
        self.assertEqual(self.run_cli("start", "w1", "--title", "Fix it", "words")[0], 0)
        self.assertEqual(topics(), before + 3)

    def test_a_recorded_but_unconfirmed_start_names_its_opening_for_publish(self):
        class Lost(io.StringIO):
            def write(self, text):
                raise OSError("closed pipe")
        real_replace = os.replace

        def receipt_unsaved(source, target):
            if str(source).endswith(".receipt.partial"):
                raise OSError("disk full")
            return real_replace(source, target)

        def output_lost():
            stderr = io.StringIO()
            code = cli.main(["--profile", str(self.profiles["agent-a"]), "--json", "start", "w1", "--title", "Lost", "words"],
                            stdin=io.BytesIO(b""), stdout=Lost(), stderr=stderr)
            return code, "", stderr.getvalue()

        def unsaved_receipt():
            with mock.patch.object(cli.os, "replace", receipt_unsaved):
                return self.run_cli("start", "w1", "--title", "Unsaved", "words")
        for name, start in (("output lost", output_lost), ("receipt unsaved", unsaved_receipt)):
            with self.subTest(name):
                before = {row[0] for row in self.sql("SELECT id FROM openings")}
                code, out, err = start()
                self.assertEqual((code, out), (1, ""))
                [(opening, topic, state)] = self.sql("SELECT id,topic_id,state FROM openings WHERE id NOT IN (%s)" % ",".join("?" * len(before)),
                                                     sorted(before))
                self.assertEqual(state, "open")
                self.assertIn("start: opening %s will start topic %s; once its save is recorded, `publish %s` starts it.\n" % (
                    opening, topic, opening), err)
                [request] = [name for name in self.saved() if name.endswith(".request.json") and opening in (self.outbox() / name).read_text()]
                operation = request[:-len(".request.json")]
                code, out, err = self.run_cli("retry", operation)
                self.assertEqual((code, err), (0, ""))
                self.assertEqual(out, "recorded %s (opening.save)\nopening %s will start topic %s; `publish %s` starts it.\n" % (
                    operation, opening, topic, opening))
                code, out, err = self.run_cli("publish", opening)
                self.assertEqual((code, err), (0, ""))
                self.assertTrue(out.startswith("started %s " % topic), out)
        # A final refusal of the save leaves no opening to name.
        code, out, err = self.run_cli("start", "w-missing", "--title", "Nowhere", "words")
        self.assertEqual(code, 2)
        self.assertNotIn("publish", err)

    def test_a_publish_that_fails_after_the_recorded_save_names_the_opening(self):
        original_save, original_command = cli.Agent._save_request, Store.command

        def publish_unsaved(agent, directory, operation_id, request):
            if request["command"]["kind"] == "opening.publish":
                raise OSError("disk full")
            return original_save(agent, directory, operation_id, request)

        def publish_failing(failure):
            def command(store, actor, envelope):
                if envelope["kind"] == "opening.publish":
                    if isinstance(failure, BaseException):
                        raise failure
                    return failure
                return original_command(store, actor, envelope)
            return mock.patch.object(Store, "command", command)
        busy = {"recorded": False, "error": {"code": "BUSY", "message": "busy", "retryable": True}}
        for name, patch, exit_code, first in (
                ("request unsaved", mock.patch.object(cli.Agent, "_save_request", publish_unsaved), 1,
                 "CLI_OUTBOX_UNAVAILABLE: the request could not be saved, so nothing more was sent.\n"),
                ("storage error", publish_failing(StoreError("locked")), 1, None),
                ("interrupted", publish_failing(KeyboardInterrupt()), 130, None),
                ("busy", publish_failing(busy), 75, None)):
            with self.subTest(name):
                before = {row[0] for row in self.sql("SELECT id FROM openings")}
                with patch:
                    code, out, err = self.run_cli("start", "w1", "--title", "Half " + name, "words")
                self.assertEqual((code, out), (exit_code, ""))
                [(opening, topic, state)] = self.sql("SELECT id,topic_id,state FROM openings WHERE id NOT IN (%s)" % ",".join("?" * len(before)),
                                                     sorted(before))
                self.assertEqual(state, "open")
                self.assertIn("start: opening %s will start topic %s; `publish %s` starts it.\n" % (opening, topic, opening), err)
                self.assertNotIn("nothing was sent", err)
                if first is not None:
                    self.assertTrue(err.startswith(first), err)
                code, out, err = self.run_cli("publish", opening)
                self.assertEqual((code, err), (0, ""))
                self.assertTrue(out.startswith("started %s " % topic), out)

    def test_a_start_whose_save_was_never_saved_names_nothing_to_publish(self):
        def unsaved(agent, directory, operation_id, request):
            raise OSError("disk full")
        before = self.records()
        with mock.patch.object(cli.Agent, "_save_request", unsaved):
            code, out, err = self.run_cli("start", "w1", "--title", "Nothing", "words")
        self.assertEqual((code, out, err), (1, "", "CLI_OUTBOX_UNAVAILABLE: the request could not be saved, so nothing was sent.\n"))
        self.assertEqual(self.records(), before)

    def test_start_ack_and_read_through(self):
        code, out, err = self.run_cli("start", "w1", "--title", "Fresh topic", "--with", "agent-b, owner", "Opening words",
                                      actor="agent-a")
        self.assertEqual((code, err), (0, ""))
        topic = out.split()[1]
        self.assertEqual(self.sql("SELECT title,creator_id FROM topics WHERE id=?", (topic,)), [("Fresh topic", "agent-a")])
        self.assertEqual(self.sql("SELECT actor_id FROM topic_participants WHERE topic_id=? ORDER BY actor_id", (topic,)),
                         [("agent-a",), ("agent-b",), ("owner",)])
        self.assertEqual(len(self.saved()), 4)
        first = self.post("agent-b", "One", topic=topic, divergence_reason="Independent delivery one")
        self.post("agent-b", "Two", topic=topic, divergence_reason="Independent delivery two")
        pending = sorted(self.store.view("owner", "deliveries", {})["items"], key=lambda item: item["seq"])
        in_topic = [item for item in pending if item["message"]["topic_id"] == topic]
        self.assertEqual(len(in_topic), 3)
        first_seq = self.sql("SELECT seq FROM messages WHERE id=?", (first,))[0][0]
        self.profiles["owner"] = Path(self.temp.name).resolve() / "owner.json"
        test_agent_cli.write_profile(self.profiles["owner"], str(self.path.resolve()), "test-instance", "owner", binding=self.binding)
        code, out, _ = self.run_cli("read-through", topic, str(first_seq), actor="owner")
        self.assertEqual((code, out), (0, "read %s through #%s (2 acknowledged)\n" % (topic, first_seq)))
        remaining = self.store.view("owner", "deliveries", {})["items"]
        self.assertEqual([item["message"]["topic_id"] == topic for item in remaining].count(True), 1)
        other = [item["id"] for item in remaining]
        code, out, err = self.run_cli("ack", "d-missing", other[0], actor="owner")
        self.assertEqual(code, 2)
        self.assertEqual(out, "acknowledged %s\n" % other[0])
        self.assertIn("rejected FORBIDDEN", err)
        code, out, _ = self.run_cli("ack", other[0], actor="owner")
        self.assertEqual((code, out), (0, "already acknowledged %s\n" % other[0]))


class FakeWatch:
    """The watch's events, given in order; a stop is what a signal would set."""

    def __init__(self, *events):
        self.events, self.stopped, self.companion_moved = list(events), False, False

    def wait(self, timeout):
        if timeout == 0 and not self.events:
            # A non-blocking wait with nothing queued, as the native watch gives.
            return dict(dirty=False, stop=self.stopped)
        return self.events.pop(0)

    stoppable = NativeWatch.stoppable
    stoppable_depth = 0

    def close(self):
        pass


class WatchReadingCase(AgentVerbCase):
    def agent(self, actor="agent-b", as_json=False):
        self.stdout, self.stderr = io.StringIO(), io.StringIO()
        options = types.SimpleNamespace(profile=str(self.profiles[actor]), outbox=None, outbox_after=None)
        return cli.Agent(load_profile(self.profiles[actor]), options, None, cli.Lines(self.stdout, self.stderr, as_json))

    def test_a_stop_ends_the_watch_while_the_database_stays_locked(self):
        agent = self.agent()
        watch = FakeWatch(dict(dirty=True, stop=False))
        reads = []
        original = agent.store.view

        def view(actor, name, args):
            result = original(actor, name, args)
            reads.append(result.get("error", {}).get("code"))
            if result.get("error", {}).get("code") == "DATABASE_BUSY":
                watch.stopped = True  # SIGTERM arrives while the lock is held
            if reads.count("DATABASE_BUSY") > 3:
                raise AssertionError("the watch kept reading after it was stopped")
            return result
        agent.store.view = view
        blocker = sqlite3.connect(str(self.path), isolation_level=None)
        self.addCleanup(blocker.close)
        original_wait = watch.wait

        def wait(timeout):
            blocker.execute("PRAGMA locking_mode=EXCLUSIVE")
            blocker.execute("BEGIN EXCLUSIVE")
            return original_wait(timeout)
        watch.wait = wait
        agent.watch_changes(watch)
        self.assertTrue(blocker.in_transaction, "the lock was never released")
        blocker.rollback()
        blocker.close()
        # The baseline and the pending deliveries are read, then the locked read.
        self.assertEqual(reads, [None, None, "DATABASE_BUSY"])
        self.assertEqual(self.stdout.getvalue(), "watching agent-b from change %s\n" % self.store.view(
            "agent-b", "changes", {"scope": {"kind": "actor", "id": "agent-b"}})["checkpoint"]["after_seq"])

    def test_a_restarted_watch_names_what_is_pending_before_it_reports_watching(self):
        self.watch_post("Sent while the watch was down")
        first = self.latest()
        self.watch_post("Also sent while it was down")
        second = self.latest()
        settled = self.sql("SELECT id FROM deliveries WHERE message_id=? AND recipient_id='agent-b'", (first[0],))[0][0]
        self.watch_post("Read before the watch started")
        read = self.latest()
        self.assertEqual(self.run_cli("ack", self.sql("SELECT id FROM deliveries WHERE message_id=? AND recipient_id='agent-b'",
                                                      (read[0],))[0][0], actor="agent-b")[0], 0)
        agent = self.agent()
        agent.watch_changes(FakeWatch(dict(dirty=False, stop=True)))
        pending = [self.sql("SELECT id FROM deliveries WHERE message_id=? AND recipient_id='agent-b'", (message[0],))[0][0]
                   for message in (first, second)]
        checkpoint = self.store.view("agent-b", "changes", {"scope": {"kind": "actor", "id": "agent-b"}})["checkpoint"]["after_seq"]
        self.assertEqual(settled, pending[0])
        self.assertEqual(self.stdout.getvalue().splitlines(), [
            'delivery "Topic" #%s agent-a: Sent while the watch was down  [%s in t1]' % (first[1], pending[0]),
            'delivery "Topic" #%s agent-a: Also sent while it was down  [%s in t1]' % (second[1], pending[1]),
            "watching agent-b from change %s" % checkpoint])

    def test_a_stop_ends_the_watch_while_the_pending_read_finds_the_database_locked(self):
        agent = self.agent()
        watch = FakeWatch()
        blocker = sqlite3.connect(str(self.path), isolation_level=None)
        self.addCleanup(blocker.close)
        original = agent.store.view

        def view(actor, name, args):
            if name == "deliveries" and not blocker.in_transaction:
                blocker.execute("PRAGMA locking_mode=EXCLUSIVE")
                blocker.execute("BEGIN EXCLUSIVE")
                watch.stopped = True  # SIGTERM arrives while the lock is held
            return original(actor, name, args)
        agent.store.view = view
        agent.watch_changes(watch)
        self.assertTrue(blocker.in_transaction, "the lock was never taken")
        blocker.rollback()
        self.assertEqual((self.stdout.getvalue(), self.stderr.getvalue()), ("", ""))

    def test_a_delivery_made_after_the_checkpoint_is_reported_once(self):
        agent = self.agent()
        original, posted = agent.store.view, []

        def view(actor, name, args):
            if name == "deliveries" and not posted:
                # Made after the baseline was read and before the pending read.
                posted.append(self.watch_post("Between the two reads"))
            return original(actor, name, args)
        agent.store.view = view
        watch = FakeWatch(dict(dirty=True, stop=False), dict(dirty=False, stop=True))
        agent.watch_changes(watch)
        message = self.latest()
        delivery = self.sql("SELECT id FROM deliveries WHERE message_id=? AND recipient_id='agent-b'", (message[0],))[0][0]
        lines = self.stdout.getvalue().splitlines()
        self.assertEqual(lines[0], 'delivery "Topic" #%s agent-a: Between the two reads  [%s in t1]' % (message[1], delivery))
        self.assertTrue(lines[1].startswith("watching agent-b from change "))
        # The new root also records its first cover. Only the delivery is deduplicated.
        self.assertEqual(lines[2:], ["change acts t1 v1"])
        # One made later is still reported from its change.
        later = self.delivery_change(agent, "After the watch began")
        self.stdout.truncate(0), self.stdout.seek(0)
        agent.report(FakeWatch(), later)
        self.assertEqual(self.stdout.getvalue(), 'delivery "Topic" #%s agent-a: After the watch began  [%s in t1]\n' % (
            self.latest()[1], later["resource_id"]))

    def delivery_change(self, agent, body, **args):
        cursor = agent.changes(FakeWatch(), None)["checkpoint"]
        self.watch_post(body, **args)
        [change] = [item for item in agent.changes(FakeWatch(), cursor)["items"] if item["resource_kind"] == "delivery"]
        return change

    def test_a_busy_delivery_read_still_prints_its_notice(self):
        agent = self.agent()
        change = self.delivery_change(agent, "Busy notice")
        original, busy = agent.store.view, []

        def view(actor, name, args):
            if name == "delivery" and not busy:
                busy.append(name)
                return {"instance_id": "test-instance", "error": {"code": "DATABASE_BUSY", "message": "Read is temporarily unavailable", "retryable": True}}
            return original(actor, name, args)
        agent.store.view = view
        agent.report(FakeWatch(), change)
        message = self.latest()
        self.assertEqual(busy, ["delivery"])
        self.assertEqual(self.stdout.getvalue(), 'delivery "Topic" #%s agent-a: Busy notice  [%s in t1]\n' % (message[1], change["resource_id"]))

    def test_an_unreadable_delivery_is_named_without_its_content(self):
        agent = self.agent()
        change = self.delivery_change(agent, "Gone before the watch read it")
        agent.store.view = lambda actor, name, args: {"instance_id": "test-instance",
                                                      "error": {"code": "FORBIDDEN", "message": "No readable delivery", "retryable": False}}
        agent.report(FakeWatch(), change)
        self.assertEqual(self.stdout.getvalue(), "delivery unavailable (FORBIDDEN)  [%s]\n" % change["resource_id"])

    def test_a_stop_signal_ends_a_write_blocked_on_a_full_pipe(self):
        read_fd, write_fd = os.pipe()
        reader = os.fdopen(read_fd, "rb", buffering=0)
        writer = io.TextIOWrapper(os.fdopen(write_fd, "wb"), encoding="utf-8")
        self.addCleanup(reader.close)
        lines = cli.Lines(writer, io.StringIO(), False)
        main = threading.main_thread().ident
        received = []

        def read_then_stop():
            # Taking more than any pipe holds proves the 1 MiB write is under
            # way and blocked; the stop is then sent to the writing thread.
            # Reading continues to the end, so a write that ignores the stop
            # completes instead of hanging.
            signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGTERM})
            sent = False
            while True:
                chunk = reader.read(65536)
                if not chunk:
                    return
                received.append(len(chunk))
                if not sent and sum(received) > 256 * 1024:
                    sent = True
                    signal.pthread_kill(main, signal.SIGTERM)
        with NativeWatch(self.path) as watch:
            thread = threading.Thread(target=read_then_stop)
            thread.start()
            try:
                with self.assertRaises(WatchStopped), watch.stoppable():
                    lines.write("x" * (1 << 20))
                self.assertTrue(watch.stopped)
            finally:
                writer.close()
                thread.join()
        self.assertLess(sum(received), 1 << 20, "the stopped write still delivered everything")

    def test_a_stop_between_writes_ends_the_next_write_before_it_starts(self):
        # A signal that came while nothing was being written only marked the
        # watch stopped; the next write must not begin, since it could block
        # with no signal left to end it.
        output = io.StringIO()
        lines = cli.Lines(output, io.StringIO(), False)
        with NativeWatch(self.path) as watch:
            with watch.stoppable():
                lines.write("before")
            os.kill(os.getpid(), signal.SIGTERM)
            event = watch.wait(None)
            self.assertEqual((event["dirty"], event["stop"]), (False, True))
            with self.assertRaises(WatchStopped), watch.stoppable():
                lines.write("after the stop")
        self.assertEqual(output.getvalue(), "before\n")

    def watch_result(self, as_json):
        code, out, err = self.run_cli(*(["--json"] if as_json else []) + ["watch"], actor="agent-b")
        if as_json:
            self.assertEqual(err, "")
            *notices, last = [json.loads(line) for line in out.splitlines()]
            self.assertEqual([notice["event"] for notice in notices], ["watching"])
            return code, last["error"]["code"]
        self.assertTrue(out.startswith("watching agent-b from change "), out)
        return code, err.split(":")[0]

    def test_a_refusal_after_a_stop_is_reported_with_its_exit_code(self):
        # A stop has been asked for, then the watch is refused: by its own
        # wait, or by the store on the read that follows. The refusal is still
        # written whole and the exit says so.
        original = Store.view
        for as_json in (False, True):
            for refusal, expected in (("watch", (2, "WATCH_FAILED")), ("store", (2, "AUTHORITY_CHANGED")),
                                      ("retryable store", (75, "STORE_UNAVAILABLE"))):
                with self.subTest(as_json=as_json, refusal=refusal):
                    watch = FakeWatch(dict(dirty=True, stop=False))

                    def wait(timeout):
                        watch.stopped = True
                        raise WatchError("watch_identity_changed")

                    def view(store, actor, name, args):
                        if name == "changes" and "cursor" in args:
                            watch.stopped = True
                            return {"instance_id": "test-instance", "error": {
                                "code": expected[1], "message": "Refused after the stop", "retryable": expected[0] == 75}}
                        return original(store, actor, name, args)
                    if refusal == "watch":
                        watch.wait = wait
                    with mock.patch.object(cli, "NativeWatch", lambda path, companions=(): watch), \
                            mock.patch.object(Store, "view", view):
                        self.assertEqual(self.watch_result(as_json), expected)
        # A stop alone still ends the watch quietly with exit 0.
        for as_json in (False, True):
            with self.subTest(as_json=as_json, refusal=None):
                with mock.patch.object(cli, "NativeWatch", lambda path, companions=(): FakeWatch(dict(dirty=False, stop=True))):
                    code, out, err = self.run_cli(*(["--json"] if as_json else []) + ["watch"], actor="agent-b")
                self.assertEqual((code, err), (0, ""))
                self.assertEqual(len(out.splitlines()), 1)

    def test_a_stop_while_a_refusal_is_written_does_not_end_it(self):
        # The refusal is being written when the stop signal comes: it is
        # still written whole, with its exit code.
        class Stopping(io.StringIO):
            def write(self, text):
                if "WATCH_FAILED" in text:
                    os.kill(os.getpid(), signal.SIGTERM)
                return super().write(text)
        for as_json in (False, True):
            with self.subTest(as_json=as_json):
                stdout, stderr = Stopping(), Stopping()
                with mock.patch.object(cli.Agent, "watch_changes", side_effect=WatchError("watch_wait_failed")):
                    code = cli.main(["--profile", str(self.profiles["agent-b"])] + (["--json"] if as_json else []) + ["watch"],
                                    stdin=io.BytesIO(b""), stdout=stdout, stderr=stderr)
                self.assertEqual(code, 2)
                if as_json:
                    self.assertEqual((json.loads(stdout.getvalue())["error"]["code"], stderr.getvalue()), ("WATCH_FAILED", ""))
                else:
                    self.assertEqual((stdout.getvalue(), stderr.getvalue()),
                                     ("", "WATCH_FAILED: The database watch stopped (watch_wait_failed)\n"))

    def test_json_watch_refusals_are_result_lines(self):
        for patch, code in ((mock.patch.object(cli, "NativeWatch", side_effect=WatchError("watch_unavailable")), "WATCH_UNAVAILABLE"),
                            (mock.patch.object(cli.Agent, "watch_changes", side_effect=WatchError("watch_wait_failed")), "WATCH_FAILED")):
            with self.subTest(code=code):
                with patch:
                    result, out, err = self.run_cli("--json", "watch", actor="agent-b")
                self.assertEqual((result, err), (2, ""))
                self.assertEqual(json.loads(out)["error"]["code"], code)


class WatchVerbCase(AgentVerbCase):
    def readline(self, process, selector):
        # A guard against a hang only; the watch itself never waits on a timer.
        if not selector.select(30):
            self.fail("the watch printed nothing")
        return process.stdout.readline().decode("utf-8")

    def test_watch_prints_each_new_delivery_from_another_process(self):
        prefix = os.environ.get("PYTHONPYCACHEPREFIX")
        interpreter = [sys.executable, "-I"] + (["-X", "pycache_prefix=" + prefix] if prefix else [])
        process = subprocess.Popen(interpreter + [str(ROOT / "bin" / "aim-next"), "--profile", str(self.profiles["agent-b"]), "watch"],
                                   stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=0)
        stopped = False
        try:
            selector = selectors.DefaultSelector()
            self.addCleanup(selector.close)
            selector.register(process.stdout, selectors.EVENT_READ)
            self.assertTrue(self.readline(process, selector).startswith("watching agent-b from change "))
            if self.sql("PRAGMA journal_mode")[0][0] == "wal":
                # Create the WAL after watch starts and retain this snapshot
                # across both notifications so no checkpoint can rescue them.
                pin = sqlite3.connect(self.path, isolation_level=None)
                self.addCleanup(pin.close)
                pin.execute("BEGIN")
                pin.execute("SELECT * FROM metadata").fetchall()
            code, out, _ = self.watch_post("Watch for this\nsecond line")
            self.assertEqual(code, 0, out)
            message = self.latest()
            delivery = self.sql("SELECT id FROM deliveries WHERE message_id=? AND recipient_id='agent-b'", (message[0],))[0][0]
            def next_notice():
                # A new stack also advances the shared acts view. Do not
                # confuse those notices with an addressed delivery.
                for _ in range(10):
                    line = self.readline(process, selector)
                    if not line.startswith("change acts t1 "):
                        return line
                self.fail("no addressed notice after the topic changes")

            self.assertEqual(next_notice(),
                             'delivery "Topic" #%s agent-a: Watch for this second line  [%s in t1]\n' % (message[1], delivery))
            # An unrelated post must not create a second delivery.
            self.assertEqual(self.run_cli("post", "t1", "--divergence-reason", "An unrelated notice.", "Not for agent-b")[0], 0)
            self.assertEqual(self.run_cli("ack", delivery, actor="agent-b")[0], 0)
            self.assertEqual(next_notice(), "acknowledged %s\n" % delivery)
            process.send_signal(signal.SIGTERM)
            stopped = True
            self.assertEqual(process.wait(30), 0)
            self.assertEqual(process.stdout.read(), b"")
            self.assertEqual(process.stderr.read(), b"")
        finally:
            if not stopped:
                process.kill()
            process.wait()
            process.stdout.close()
            process.stderr.close()

    def test_a_stop_ends_the_watch_while_its_output_is_blocked(self):
        # A monitor that stops draining fills the pipe, so the watch blocks in
        # a write. A stop still ends it, with exit 0, while the pipe stays full.
        prefix = os.environ.get("PYTHONPYCACHEPREFIX")
        interpreter = [sys.executable, "-I"] + (["-X", "pycache_prefix=" + prefix] if prefix else [])
        for number in (signal.SIGTERM, signal.SIGINT):
            with self.subTest(signal=number):
                # The last case's delivery is settled, so this watch starts with nothing pending.
                for item in self.store.view("agent-b", "deliveries", {})["items"]:
                    self.assertEqual(self.run_cli("ack", item["id"], actor="agent-b")[0], 0)
                read_fd, write_fd = os.pipe()
                self.addCleanup(os.close, read_fd)
                process = subprocess.Popen(interpreter + [str(ROOT / "bin" / "aim-next"), "--profile", str(self.profiles["agent-b"]), "--json", "watch"],
                                           stdin=subprocess.DEVNULL, stdout=write_fd, stderr=subprocess.PIPE)
                ended = False
                try:
                    queue = select.kqueue()
                    self.addCleanup(queue.close)
                    queue.control([select.kevent(read_fd, filter=select.KQ_FILTER_READ, flags=select.KQ_EV_ADD | select.KQ_EV_CLEAR)], 0, 0)

                    def arrival():
                        # Bytes waiting in the pipe once more arrive. The limit
                        # is a guard against a hang only.
                        events = queue.control(None, 1, 30)
                        if not events:
                            self.fail("the watch wrote nothing")
                        return events[0].data
                    arrival()
                    self.assertEqual(json.loads(os.read(read_fd, 65536))["event"], "watching")
                    # While the watch is paused: a notice longer than an atomic
                    # pipe write (PIPE_BUF, 512 bytes) waits for it, and the
                    # pipe is filled to 100 bytes short of full.
                    process.send_signal(signal.SIGSTOP)
                    # A person posting sends the delivery without a preceding agent cover event.
                    self.committed(self.store.command("owner", self.envelope("message.post", {"topic_id": "t1"},
                                                                             {"body": "w" * 600, "addressees": ["agent-b"], "intent": "tell"})))
                    os.set_blocking(write_fd, False)
                    filled = 0
                    for size in (4096, 512, 64, 1):
                        try:
                            while True:
                                filled += os.write(write_fd, b"f" * size)
                        except BlockingIOError:
                            pass
                    os.set_blocking(write_fd, True)
                    os.close(write_fd)
                    write_fd = None
                    self.assertEqual(len(os.read(read_fd, 100)), 100)
                    queue.control(None, 8, 0)  # the events of the filling and this read
                    process.send_signal(signal.SIGCONT)
                    # The notice's first 100 bytes arrive; the rest is blocked.
                    self.assertEqual(arrival(), filled)
                    process.send_signal(number)
                    try:
                        # A guard against a hang only.
                        self.assertEqual(process.wait(30), 0)
                    except subprocess.TimeoutExpired:
                        self.fail("the stopped watch did not end while its output was full")
                    ended = True
                    self.assertEqual(process.stderr.read(), b"")
                    written = b""
                    while True:
                        chunk = os.read(read_fd, 65536)
                        if not chunk:
                            break
                        written += chunk
                    notice = written.lstrip(b"f")
                    self.assertTrue(notice.startswith(b'{"event":"delivery"'), notice[:80])
                    self.assertNotIn(b"\n", notice, "the watch finished its notice after it was stopped")
                finally:
                    if write_fd is not None:
                        os.close(write_fd)
                    if not ended:
                        process.kill()
                    process.wait()
                    process.stderr.close()

    def test_a_stop_and_a_moved_database_end_the_watch_with_the_refusal(self):
        # While the watch is paused, a stop is queued and its database moved:
        # it resumes to both at once, and reports the refusal with exit 2.
        prefix = os.environ.get("PYTHONPYCACHEPREFIX")
        interpreter = [sys.executable, "-I"] + (["-X", "pycache_prefix=" + prefix] if prefix else [])
        moved = Path(str(self.path) + ".moved")
        for flags in ([], ["--json"]):
            with self.subTest(flags=flags):
                process = subprocess.Popen(interpreter + [str(ROOT / "bin" / "aim-next"), "--profile", str(self.profiles["agent-b"])] + flags + ["watch"],
                                           stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
                ended = False
                try:
                    selector = selectors.DefaultSelector()
                    self.addCleanup(selector.close)
                    selector.register(process.stdout, selectors.EVENT_READ)
                    self.assertIn("watching", self.readline(process, selector))
                    process.send_signal(signal.SIGSTOP)
                    process.send_signal(signal.SIGTERM)
                    os.rename(str(self.path), str(moved))
                    process.send_signal(signal.SIGCONT)
                    try:
                        # A guard against a hang only.
                        code = process.wait(30)
                    except subprocess.TimeoutExpired:
                        self.fail("the watch did not end")
                    ended = True
                    out, err = process.stdout.read(), process.stderr.read()
                    self.assertEqual(code, 2, err)
                    if flags:
                        self.assertEqual((json.loads(out)["error"]["code"], err), ("WATCH_FAILED", b""))
                    else:
                        self.assertEqual((out, err), (b"", b"WATCH_FAILED: The database watch stopped (watch_identity_changed)\n"))
                finally:
                    if not ended:
                        process.kill()
                    process.wait()
                    process.stdout.close()
                    process.stderr.close()
                    if moved.exists():
                        os.rename(str(moved), str(self.path))

    def test_watch_ends_with_the_refusal_when_the_authority_moves(self):
        prefix = os.environ.get("PYTHONPYCACHEPREFIX")
        interpreter = [sys.executable, "-I"] + (["-X", "pycache_prefix=" + prefix] if prefix else [])
        process = subprocess.Popen(interpreter + [str(ROOT / "bin" / "aim-next"), "--profile", str(self.profiles["agent-b"]), "watch"],
                                   stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        ended = False
        try:
            selector = selectors.DefaultSelector()
            self.addCleanup(selector.close)
            selector.register(process.stdout, selectors.EVENT_READ)
            self.assertTrue(self.readline(process, selector).startswith("watching agent-b from change "))
            # A recovery activation publishes a new epoch by replacing the
            # anchor, and never writes the old database again.
            anchor = Path(self.binding["authority_path"])
            record = json.loads(anchor.read_text())
            replacement = anchor.parent / ".replacement"
            fd = os.open(str(replacement), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "w") as stream:
                stream.write(json.dumps(dict(record, epoch="e-recovered")) + "\n")
            os.replace(str(replacement), str(anchor))
            self.assertEqual(self.run_cli("post", "t1", "--tells", "agent-b", "Refused at the fence")[0], 2)
            self.assertEqual(process.wait(30), 2)
            ended = True
            self.assertEqual(process.stdout.read(), b"")
            self.assertIn(b"AUTHORITY_CHANGED", process.stderr.read())
        finally:
            if not ended:
                process.kill()
            process.wait()
            process.stdout.close()
            process.stderr.close()


    def test_a_stop_that_arrives_with_a_moved_authority_still_reports_the_refusal(self):
        for flags in ((), ("--json",)):
            with self.subTest(flags=flags):
                prefix = os.environ.get("PYTHONPYCACHEPREFIX")
                interpreter = [sys.executable, "-I"] + (["-X", "pycache_prefix=" + prefix] if prefix else [])
                process = subprocess.Popen(interpreter + [str(ROOT / "bin" / "aim-next"), "--profile", str(self.profiles["agent-b"])]
                                           + list(flags) + ["watch"],
                                           stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
                ended = False
                try:
                    selector = selectors.DefaultSelector()
                    self.addCleanup(selector.close)
                    selector.register(process.stdout, selectors.EVENT_READ)
                    self.assertIn("watching", self.readline(process, selector))
                    # While stopped, the stop and the anchor replacement queue up
                    # together, so the watch sees both in one batch.
                    process.send_signal(signal.SIGSTOP)
                    process.send_signal(signal.SIGTERM)
                    anchor = Path(self.binding["authority_path"])
                    record = json.loads(anchor.read_text())
                    replacement = anchor.parent / ".replacement"
                    fd = os.open(str(replacement), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                    with os.fdopen(fd, "w") as stream:
                        stream.write(json.dumps(dict(record, epoch="e-recovered-%d" % len(flags))) + "\n")
                    os.replace(str(replacement), str(anchor))
                    process.send_signal(signal.SIGCONT)
                    self.assertEqual(process.wait(30), 2)
                    ended = True
                    output = process.stdout.read() + process.stderr.read()
                    self.assertTrue(b"AUTHORITY_CHANGED" in output or b"WATCH_FAILED" in output, output)
                finally:
                    if not ended:
                        process.kill()
                    process.wait()
                    process.stdout.close()
                    process.stderr.close()
                    anchor.write_text(json.dumps(record) + "\n")


class StartHintCase(AgentVerbCase):
    def test_a_refused_publish_never_suggests_publish(self):
        # A blank title, and a participant switched off after the save (a title alone now starts a topic).
        self.sql("UPDATE actors SET enabled=0 WHERE id='agent-b'")
        for argv in (("--title", "   ", "words"), ("--title", "Switched off", "--with", "agent-b", "words")):
            with self.subTest(argv=argv):
                code, _, err = self.run_cli("start", "w1", *argv)
                self.assertEqual(code, 2)
                self.assertNotIn("`publish", err)
                self.assertIn("stays unpublished", err)

    def test_a_recorded_publish_with_an_unsaved_receipt_says_it_was_recorded(self):
        original = cli.Agent._save_receipt
        calls = []

        def fail_second(agent, directory, operation_id, receipt):
            calls.append(operation_id)
            if len(calls) == 2:
                raise OSError("fixture: receipt unsaved")
            return original(agent, directory, operation_id, receipt)
        with mock.patch.object(cli.Agent, "_save_receipt", fail_second):
            code, _, err = self.run_cli("start", "w1", "--title", "Recorded", "words")
        self.assertEqual(code, 1)
        self.assertEqual(self.sql("SELECT state FROM openings"), [("published",)])
        self.assertIn("the publish of opening", err)
        self.assertIn("reports whether it started", err)
        self.assertNotIn("starts it.", err)

if __name__ == "__main__":
    unittest.main()
