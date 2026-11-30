from __future__ import annotations

from pathlib import Path
import shlex
import sqlite3
import tempfile
import time
import unittest
from unittest.mock import patch

from aim_next import Store
from aim_next.health import report_lines
from aim_next.owner_signal import SIGNAL_LIMIT, format_batch
from aim_next.owner_signal_transport import SignalTransport, deliver
from reader_fixture import ReaderCase


class OwnerSignalCase(ReaderCase):
    def setUp(self):
        super().setUp()
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT INTO actors(id,kind,name) VALUES ('tony','human','Tony')")
            db.execute("INSERT INTO workspace_members VALUES ('w1','tony')")

    def notices(self):
        return self.sql("SELECT json_extract(value,'$.topic_id'),json_extract(value,'$.message_id'),"
                        "json_extract(value,'$.author_id'),json_extract(value,'$.note') FROM metadata "
                        "WHERE key GLOB 'owner_signal.notice.*' ORDER BY rowid")

    def test_only_committed_asks_addressed_to_tony_create_notices(self):
        target = {"topic_id": "t1"}
        tell = {"body": "A status update", "intent": "tell", "addressees": ["tony"]}
        self.committed(self.command("message.post", tell, target=target, actor="agent-a"))
        ask = {
            "body": "Should work proceed?",
            "intent": "ask",
            "addressees": ["tony"],
            "ask_wait": {"root_id": None, "cover_revision": 0, "questions": [{
                "actor_id": "tony", "text": "Should work proceed?", "options": [], "default": None,
                "reason": "A factual question without options",
            }]},
        }
        refused = self.command("message.post", dict(ask, blocks={"kind": "piece", "ref": "p-missing"}),
                               target=target, actor="agent-a")
        self.assertNotEqual(refused["status"], "committed")
        self.assertEqual(self.notices(), [])

        def post():
            return self.command("message.post", ask, target=target, actor="agent-a", op="owner-signal-test")

        message = self.committed(post())["message_id"]
        self.assertEqual(self.committed(post())["message_id"], message)
        self.store = Store(self.path, "test-instance", expected_binding=self.binding)
        self.assertEqual(self.notices(), [("t1", message, "agent-a", None)])

    def test_a_said_wait_queues_only_on_the_transition(self):
        target = {"topic_id": "t1"}

        def state(note):
            revision = self.store.view("owner", "topic", target)["topic"]["version"]
            self.committed(self.command("topic.update", {
                "state": "waiting", "note": note, "waiting_on": ["tony"],
            }, target=target, expected={"topic_revision": revision}))

        state("A decision is needed")
        state("The same decision is still needed")
        self.assertEqual(len(self.notices()), 1)
        self.assertEqual(self.notices()[0][2:], ("owner", "A decision is needed"))

    def test_claim_reuses_the_durable_batch_and_retries_a_confirmed_failure(self):
        target = {"topic_id": "t1"}
        origin = "https://example.ts.net:5193"
        with patch("aim_next.delivery._now_ms", return_value=10_000) as clock, \
                patch("aim_next.conversation._now_ms", side_effect=lambda: clock.return_value):
            first = self.send("First decision", addressees=["tony"], intent="ask")["id"]
            clock.return_value = 12_000
            second = self.send("Second decision", addressees=["tony"], intent="ask")["id"]
            with self.store.runner_guard("signal-fixture") as guard:
                token = self.store.acquire_runner(guard, lease_ms=120_000)["runner_token"]
                self.assertEqual(self.store.runner_schedule([])["owner_signal_due_ms"], 70_000)
                self.assertEqual(self.store.claim_owner_signal(guard, token, origin)["status"], "idle")

                clock.return_value = 70_000
                batch = self.store.claim_owner_signal(guard, token, origin)["batch"]
                self.assertIn(f"message={first}", batch["body"])
                self.assertTrue(batch["body"].endswith(f"message={second}"))
                self.store = Store(self.path, "test-instance", expected_binding=self.binding)
                self.assertEqual(self.store.claim_owner_signal(guard, token, origin)["batch"], batch)

                def finish(attempt, outcome):
                    return self.store.finish_owner_signal(guard, token, batch["id"], attempt, outcome)["status"]

                self.assertEqual(finish(1, "not_sent"), "recorded")
                health = self.store.view("tony", "health", {})
                self.assertIn("owner_signal", health["red"])
                self.assertEqual(health["owner_signal"]["retrying"], 1)
                self.assertIn("  - Signal to Tony: 1 message will try again.", report_lines(health, str))
                self.assertEqual(self.store.claim_owner_signal(guard, token, origin)["status"], "idle")
                clock.return_value = 130_000
                self.assertEqual(self.store.renew_runner(guard, token, lease_ms=120_000)["status"], "renewed")
                retry = self.store.claim_owner_signal(guard, token, origin)["batch"]
                self.assertEqual((retry["id"], retry["attempt"], retry["body"]), (batch["id"], 2, batch["body"]))
                self.assertEqual(finish(1, "sent"), "stale")
                self.assertEqual(finish(2, "sent"), "recorded")
                self.assertNotIn("owner_signal", self.store.view("tony", "health", {})["red"])
                self.assertEqual(self.store.claim_owner_signal(guard, token, origin)["status"], "idle")

                self.send("Another decision", addressees=["tony"], intent="ask")
                clock.return_value = 190_000
                batch = self.store.claim_owner_signal(guard, token, origin)["batch"]
                self.assertEqual(finish(1, "unknown"), "recorded")
                health = self.store.view("tony", "health", {})
                self.assertEqual(health["owner_signal"]["unconfirmed"], 1)
                self.assertNotIn("owner_signal", health["red"])
                lines = report_lines(health, str)
                self.assertIn("Signal to Tony: 1 may not have arrived", lines)
                self.assertFalse(any(line.startswith("  - Signal to Tony") for line in lines))
                self.assertEqual(self.store.claim_owner_signal(guard, token, origin)["status"], "idle")


class SignalMessageTest(unittest.TestCase):
    def test_batched_aside_preserves_exact_reply_links(self):
        origin = "https://example.ts.net:5193"
        first = {"id": "first", "topic_id": "t-1", "message_id": "m-1", "author_id": "design",
                 "author_name": "Designer", "body": "> Older words\n\nPlease choose the preview.\nDetails below."}
        second = {"id": "second", "topic_id": "t-2", "message_id": "m-2", "author_id": "architect",
                  "note": "Approve the next slice"}
        ids, body = format_batch([first, second], origin)
        self.assertEqual(ids, ["first", "second"])
        self.assertEqual(body, "Designer needs you: Please choose the preview. "
                         f"{origin}/?topic=t-1&message=m-1 | architect needs you: Approve the next slice "
                         f"{origin}/?topic=t-2&message=m-2")

    def test_no_batch_truncates_a_reply_link_to_fit_the_transport(self):
        origin = "https://example.ts.net:5193"
        notices = [{"id": str(i), "topic_id": "t-" + "a" * 32, "author_id": "build-master",
                    "message_id": f"m-{i:032x}", "body": "Request " + "word " * 400}
                   for i in range(10)]
        ids, body = format_batch(notices, origin)
        self.assertGreater(len(ids), 1)
        self.assertLess(len(ids), len(notices))
        self.assertLessEqual(len(body), SIGNAL_LIMIT)
        for line, notice in zip(body.split(" | "), notices):
            self.assertTrue(line.endswith(f"{origin}/?topic={notice['topic_id']}&message={notice['message_id']}"))


class SignalTransportTest(unittest.TestCase):
    def test_a_new_runner_recovers_the_receipt_without_sending_twice(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            script = root / "sender"
            log = root / "deliveries"
            script.write_text("#!/bin/sh\nprintf '%s\\n' \"$1\" >> " + shlex.quote(str(log))
                              + "\nprintf 'sent: fixture applied\\n'\n")
            script.chmod(0o700)
            spool = root / "outbox"
            job = spool / "abc-1"
            job.mkdir(parents=True)
            body = "Designer needs you: Please choose https://example.ts.net/?topic=t&message=m"
            (job / "request").write_text(body)
            deliver(job, script)
            deliver(job, script)
            new_runner = SignalTransport("https://example.ts.net", script, spool)
            outcome = new_runner.advance({"id": "abc", "attempt": 1, "body": body}, int(time.time() * 1000))
            self.assertEqual(outcome, "sent")
            self.assertEqual(log.read_text().splitlines(), [body])
