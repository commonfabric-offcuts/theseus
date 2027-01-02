from __future__ import annotations

import json
import os
from pathlib import Path
import shlex
import subprocess
import sqlite3
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from aim_next import Store, delegation, owner_signal
from aim_next.health import report_lines
from aim_next.machine_health import GB
from aim_next.owner_signal import ACTIVE, NOTICE, PENDING, MAX_NOTICE_AGE_MS, SIGNAL_LIMIT, active_sender, format_batch
from aim_next.owner_signal_transport import SenderSettings, SignalTransport, deliver, sender_settings
from reader_fixture import ReaderCase


class OwnerSignalCase(ReaderCase):
    def setUp(self):
        super().setUp()
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT INTO actors(id,kind,name) VALUES ('tony','human','Tony')")
            db.execute("INSERT INTO workspace_members VALUES ('w1','tony')")
        self.sender_config = self.path.parent / "owner-signal.json"
        self.configure_sender()
        settings = patch("aim_next.owner_signal.active_sender", side_effect=self.fixture_settings)
        settings.start()
        self.addCleanup(settings.stop)

    def fixture_settings(self, db_path, instance_id, *, recipient="tony"):
        # Most cases use a clock close to zero and test the queue's transitions.
        sender = active_sender(db_path, instance_id, recipient=recipient)
        return sender._replace(activated_ms=0) if sender else None

    def configure_sender(self, origin="https://example.ts.net", script=None):
        if script is None:
            script = self.path.parent / "signal-fixture.sh"
            script.write_text("#!/bin/sh\nexit 0\n")
            script.chmod(0o700)
        self.sender_config.write_text(json.dumps({"instance_id": "test-instance",
                                                  "origin": origin, "script": str(script)}))

    def settings(self):
        return active_sender(self.path, "test-instance")

    def configure_second_wait_recipient(self):
        script = str(self.path.parent / "signal-fixture.sh")
        self.sender_config.write_text(json.dumps({
            "instance_id": "test-instance", "origin": "https://example.ts.net", "script": script,
            "recipients": {"other-reader": {"script": script, "ask_text": False}},
        }))
        self.sql("INSERT INTO workspace_members VALUES ('w1','other-reader')")

    def post_addressed(self, author, addressees, body, *, op=None, intent=None):
        args = {"body": body, "addressees": addressees}
        if intent is not None:
            args["intent"] = intent
        return self.committed(self.command("message.post", args, target={"topic_id": "t1"}, actor=author, op=op))

    def test_people_get_separate_signal_notices_without_duplicating_an_ask(self):
        self.configure_second_wait_recipient()
        self.post_addressed("agent-a", ["other-reader"], "An agent's update", intent="tell")
        revisions = {recipient: active_sender(self.path, "test-instance", recipient=recipient).revision
                     for recipient in ("tony", "other-reader")}
        start = 10_000
        with patch("aim_next.delivery._now_ms", return_value=start) as clock, \
                patch("aim_next.conversation._now_ms", side_effect=lambda: clock.return_value), \
                self.store.runner_guard("person-mention") as guard:
            token = self.store.acquire_runner(guard, lease_ms=120_000)["runner_token"]
            outgoing = self.post_addressed("tony", ["other-reader", "owner"], "A private Signal preview preference",
                                           op="person-mention-to-other")["message_id"]
            retried = self.post_addressed("tony", ["other-reader", "owner"], "A private Signal preview preference",
                                          op="person-mention-to-other")["message_id"]
            self.assertEqual(retried, outgoing)
            incoming = self.post_addressed("other-reader", ["tony"], "> Older writing\n\nHere's a first line\nSecond line",
                                           intent="tell")["message_id"]
            ask = self.post_addressed("tony", ["other-reader"], "Can you check this?", intent="ask")["message_id"]
            health = self.store.view("tony", "health", {})["owner_signal"]
            self.assertEqual({person["recipient"]: person["queued"] for person in health["recipients"]},
                             {"tony": 1, "other-reader": 2})
            clock.return_value += 60_000
            batches = {}
            for _ in revisions:
                result = self.store.claim_owner_signal(guard, token, revisions)
                self.assertEqual(result["status"], "claimed")
                batch = result["batch"]
                batches[batch["recipient"]] = batch
                self.store.finish_owner_signal(guard, token, batch["id"], batch["attempt"], "sent")
            self.assertEqual(set(batches), set(revisions))
            self.assertEqual(batches["tony"]["notice_ids"], [f"mention:{incoming}:tony"])
            self.assertEqual(batches["tony"]["body"], "Other fixture reader mentioned you: Here's a first line "
                             f"https://example.ts.net/?topic=t1&message={incoming}")
            self.assertCountEqual(batches["other-reader"]["notice_ids"],
                                  [f"mention:{outgoing}:other-reader", f"ask:{ask}:other-reader"])
            self.assertIn(f"Tony mentioned you https://example.ts.net/?topic=t1&message={outgoing}",
                          batches["other-reader"]["body"])
            self.assertNotIn("preview preference", batches["other-reader"]["body"])
            self.assertIsNone(self.store.claim_owner_signal(guard, token, revisions)["batch"])

    def test_recovered_connector_retires_a_refused_batch_for_its_exact_owner(self):
        self.configure_second_wait_recipient()
        revisions = {recipient: active_sender(self.path, "test-instance", recipient=recipient).revision
                     for recipient in ("tony", "other-reader")}
        start = 10_000
        notice = "connector:fixture-1"
        another = "connector:fixture-2"
        words = "agent-a can't use fixture_connector until you sign in again."
        with patch("aim_next.delivery._now_ms", return_value=start) as clock, \
                self.store.runner_guard("connector-signal") as guard:
            token = self.store.acquire_runner(guard, lease_ms=120_000)["runner_token"]
            with sqlite3.connect(self.path) as db:
                owner_signal.record_connector_alert(db, notice, words, "agent-a", "other-reader", start)
                owner_signal.record_connector_alert(db, another, words.replace("fixture_connector", "second_connector"),
                                                    "agent-a", "other-reader", start)
            clock.return_value += 60_001
            self.assertIsNone(self.store.claim_owner_signal(guard, token, {"tony": revisions["tony"]})["batch"])
            batch = self.store.claim_owner_signal(guard, token, revisions)["batch"]
            self.assertEqual(batch["recipient"], "other-reader")
            self.assertEqual(batch["notice_ids"], [notice, another])
            self.assertEqual(batch["body"].splitlines(), [
                words, words.replace("fixture_connector", "second_connector"), "https://example.ts.net/?health=",
            ])
            self.store.finish_owner_signal(guard, token, batch["id"], batch["attempt"], "not_sent")
            self.assertIn("owner_signal", self.store.view("other-reader", "health", {})["red"])

            def clear(notice_id):
                def action(db, now):
                    owner_signal.retire_connector_alert(db, notice_id)
                    return {"status": "recorded"}, True
                self.store._effect(guard, action)

            clear(notice)
            self.assertIn("owner_signal", self.store.view("other-reader", "health", {})["red"])
            clear(another)
            self.assertNotIn("owner_signal", self.store.view("other-reader", "health", {})["red"])
            self.assertIsNone(self.store.claim_owner_signal(guard, token, revisions)["batch"])

    def test_no_agent_notified_coexists_with_human_delivery_and_signal(self):
        self.configure_second_wait_recipient()
        self.participation("other-reader", True)
        self.participation("agent-a", False)

        def card(actor, message):
            items = self.store.view(actor, "topic_messages", {"topic_id": "t1"})["items"]
            return next(item for item in items if item["id"] == message)

        def deliveries(message):
            return self.sql("SELECT recipient_id, revision FROM deliveries WHERE message_id=?", (message,))

        alone = self.post_addressed("owner", [], "A note for people in this topic.")["message_id"]
        self.assertIn(("other-reader", 1), deliveries(alone))
        self.assertTrue(card("owner", alone)["no_agent_notified"])
        self.assertFalse(card("other-reader", alone)["no_agent_notified"])

        self.participation("agent-a", True)
        mixed = self.post_addressed("owner", [], "A note with an active agent in this topic.")["message_id"]
        self.assertIn(("agent-a", 1), deliveries(mixed))
        self.assertTrue(card("owner", mixed)["awaiting_reply"])
        self.assertFalse(card("owner", mixed)["no_agent_notified"])

        self.sql("UPDATE actors SET enabled=0 WHERE id='agent-a'")
        told = self.post_addressed("owner", ["other-reader"], "Your copy is ready.", intent="tell")["message_id"]
        self.assertIn(("other-reader", 1), deliveries(told))
        self.assertNotIn(("agent-a", 1), deliveries(told))
        self.assertEqual(self.sql("SELECT key FROM metadata WHERE key=?", (NOTICE + f"mention:{told}:other-reader",)),
                         [(NOTICE + f"mention:{told}:other-reader",)])
        self.assertTrue(card("owner", told)["no_agent_notified"])
        self.assertFalse(card("other-reader", told)["no_agent_notified"])

    def test_prepared_person_mention_queues_each_named_recipient(self):
        self.configure_second_wait_recipient()
        message = self.send("Both of you need this update", addressees=["tony", "other-reader"])["id"]
        self.assertCountEqual(self.sql("SELECT key FROM metadata WHERE key GLOB 'owner_signal.notice.*'"),
                              [(NOTICE + f"mention:{message}:{person}",) for person in ("tony", "other-reader")])

    def test_prepared_person_display_name_queues_a_signal_in_each_case(self):
        self.configure_second_wait_recipient()
        self.sql("UPDATE actors SET name='Cynthia' WHERE id='other-reader'")
        for spelling in ("cynthia", "Cynthia", "CYNTHIA"):
            with self.subTest(spelling=spelling):
                words = f"@{spelling} Here is the revised note."
                message = self.send(words, addressees=["agent-a"], intent="tell")["id"]
                recorded, recipients = self.sql("SELECT body,addressees FROM messages WHERE id=?", (message,))[0]
                self.assertEqual((recorded, json.loads(recipients)), (words, ["agent-a", "other-reader"]))
                self.assertEqual(self.sql(
                    "SELECT key FROM metadata WHERE key GLOB ?", (NOTICE + f"mention:{message}:*",)),
                    [(NOTICE + f"mention:{message}:other-reader",)])

    def test_explicit_choice_for_shared_display_name_queues_only_that_person(self):
        self.configure_second_wait_recipient()
        self.sql("UPDATE actors SET name='Cynthia' WHERE id IN ('tony', 'other-reader')")
        words = "@cynthia Please read this reply."
        message = self.send(words, addressees=["other-reader"], intent="tell")["id"]
        recorded, recipients = self.sql("SELECT body,addressees FROM messages WHERE id=?", (message,))[0]
        self.assertEqual((recorded, json.loads(recipients)), (words, ["other-reader"]))
        self.assertEqual(self.sql(
            "SELECT key FROM metadata WHERE key GLOB ?", (NOTICE + f"mention:{message}:*",)),
            [(NOTICE + f"mention:{message}:other-reader",)])

    def test_go_ahead_answer_queues_the_published_reply_for_its_human_asker(self):
        self.configure_second_wait_recipient()
        ask = self.committed(self.command("message.post", {
            "body": "Can we proceed?", "addressees": ["other-reader"], "intent": "ask", "go_ahead": True,
        }, target={"topic_id": "t1"}, actor="tony"))["message_id"]
        reply = self.committed(self.command("message.answer", {"answer": "yes"}, target={"message_id": ask},
                                            expected={"answer_revision": 0}, actor="other-reader"))["reply_id"]
        self.assertCountEqual(self.sql("SELECT key FROM metadata WHERE key GLOB 'owner_signal.notice.*'"),
                              [(NOTICE + f"ask:{ask}:other-reader",), (NOTICE + f"mention:{reply}:tony",)])

    @patch.object(delegation, "ENABLED", True)
    def test_agent_writing_for_a_person_does_not_queue_a_mention(self):
        self.configure_second_wait_recipient()
        self.committed(self.command("workspace.delegation_set", {"writer_id": "agent-a", "present": True},
                                    target={"workspace_id": "w1"}))
        request = self.envelope("message.post", {"topic_id": "t1"}, {
            "body": "An agent wrote this update for the person",
            "addressees": ["other-reader"], "intent": "tell",
            "divergence_reason": "Synthetic delegated mention",
        })
        request.update(for_actor="owner", for_workspace="w1")
        message = self.committed(self.store.command("agent-a", request))["message_id"]
        self.assertEqual(self.sql("SELECT author_id,writer_id FROM messages WHERE id=?", (message,)),
                         [("owner", "agent-a")])
        self.assertEqual(self.notices(), [])

    def test_reading_settles_a_mention_in_the_queue_and_before_transport_start(self):
        self.configure_second_wait_recipient()
        recipient = "other-reader"
        sender = active_sender(self.path, "test-instance", recipient=recipient)
        revisions = {recipient: sender.revision}
        start = 10_000
        with patch("aim_next.delivery._now_ms", return_value=start) as clock, \
                patch("aim_next.conversation._now_ms", side_effect=lambda: clock.return_value), \
                self.store.runner_guard("read-person-mention") as guard:
            token = self.store.acquire_runner(guard, lease_ms=120_000)["runner_token"]
            first = self.post_addressed("tony", [recipient], "Read before claiming")
            self.assertEqual(self.notices(), [("t1", first["message_id"], "tony")])
            self.committed(self.command("topic.read_through", {"seq": first["seq"]},
                                        target={"topic_id": "t1"}, actor=recipient))
            clock.return_value += 60_000
            self.assertIsNone(self.store.claim_owner_signal(guard, token, revisions)["batch"])

            second = self.post_addressed("tony", [recipient], "Read after claiming")
            self.store.renew_runner(guard, token, lease_ms=120_000)
            clock.return_value += 60_000
            batch = self.store.claim_owner_signal(guard, token, revisions)["batch"]
            self.assertEqual(batch["notice_ids"], [f"mention:{second['message_id']}:{recipient}"])
            start_args = (batch["id"], batch["attempt"], sender.origin, sender.script, sender.revision, lambda: None)
            self.assertEqual(self.store.authorize_owner_signal_start(*start_args, recipient=recipient)[1], batch["body"])
            self.committed(self.command("topic.read_through", {"seq": second["seq"]},
                                        target={"topic_id": "t1"}, actor=recipient))
            self.assertIsNone(self.store.authorize_owner_signal_start(*start_args, recipient=recipient)[1])

    def test_a_queued_mention_is_dropped_when_its_outcome_closes(self):
        self.configure_second_wait_recipient()
        recipient = "other-reader"
        revisions = {recipient: active_sender(self.path, "test-instance", recipient=recipient).revision}
        with patch("aim_next.delivery._now_ms", return_value=10_000) as clock, \
                patch("aim_next.conversation._now_ms", side_effect=lambda: clock.return_value), \
                self.store.runner_guard("closed-person-mention") as guard:
            token = self.store.acquire_runner(guard, lease_ms=120_000)["runner_token"]
            message = self.post_addressed("tony", [recipient], "While the outcome is open")
            self.assertEqual(self.notices(), [("t1", message["message_id"], "tony")])
            workspace = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]
            self.committed(self.command("outcome.end_set", {"state": "archived"}, target={"workspace_id": "w1"},
                                        expected={"workspace_revision": workspace["version"]}))
            clock.return_value += 60_000
            self.assertIsNone(self.store.claim_owner_signal(guard, token, revisions)["batch"])

    def notices(self):
        return self.sql("SELECT json_extract(value,'$.topic_id'),json_extract(value,'$.message_id'),"
                        "json_extract(value,'$.author_id') FROM metadata "
                        "WHERE key GLOB 'owner_signal.notice.*' ORDER BY rowid")

    def ask(self, words):
        return self.committed(self.command("message.post", {"body": words, "intent": "ask", "addressees": ["tony"]},
                                          target={"topic_id": "t1"}))["message_id"]

    def transport(self, spool):
        profile = SimpleNamespace(db_path=self.path, instance_id="test-instance", binding=self.binding)
        return SignalTransport(self.settings(), spool, profile)

    def claim(self, guard, token):
        return self.store.claim_owner_signal(guard, token, self.settings().revision)

    def test_only_committed_asks_addressed_to_tony_create_notices(self):
        target = {"topic_id": "t1"}
        tell = {"body": "A status update", "intent": "tell", "addressees": ["tony"]}
        self.committed(self.command("message.post", tell, target=target, actor="agent-a"))
        ask = {
            "body": "Should work proceed?",
            "intent": "ask",
            "addressees": ["tony"],
            "ask_wait": {"root_id": None, "cover_revision": 0, "questions": [{
                "actor_id": "tony", "text": "Should work proceed?", "options": ["Proceed", "Wait"],
                "default": "Wait", "reason": None,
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
        self.assertEqual(self.notices(), [("t1", message, "agent-a")])

    def set_state(self, args, actor="agent-a"):
        target = {"topic_id": "t1"}
        revision = self.store.view(actor, "topic", target)["topic"]["version"]
        return self.committed(self.command("topic.update", args, target=target,
                                           expected={"topic_revision": revision}, actor=actor))

    def test_reserved_id_must_still_be_human_before_queuing_or_claiming(self):
        with patch("aim_next.delivery._now_ms", return_value=10000) as clock:
            queued = self.ask("A question for the reserved human")
            self.assertEqual(self.notices(), [("t1", queued, "owner")])
            self.sql("UPDATE actors SET kind='agent' WHERE id='tony'")
            self.ask("An ordinary board question to an agent")
            waiting = self.set_state({"state": "waiting", "note": "Waiting on this agent", "waiting_on": ["tony"]})
            self.assertIsNone(waiting.get("wait_message_id"))
            self.assertEqual(self.notices(), [("t1", queued, "owner")])
            clock.return_value += 60000
            with self.store.runner_guard("signal-human-fixture") as guard:
                token = self.store.acquire_runner(guard, lease_ms=120000)["runner_token"]
                self.assertEqual(self.claim(guard, token)["status"], "idle")

    def test_operate_role_leaves_signal_with_the_reserved_human(self):
        self.committed(self.command("agent_roles.set", {"roles": ["operate"]}, {"actor_id": "agent-a"},
                                    {"role_revision": 0}, actor="tony"))
        self.committed(self.command("message.post", {"body": "An ordinary question", "intent": "ask",
                                                    "addressees": ["agent-a"]}, target={"topic_id": "t1"}))
        self.assertEqual(self.notices(), [])
        message = self.ask("A question for the reserved human")
        self.assertEqual(self.notices(), [("t1", message, "owner")])

    def test_no_sender_preserves_asks_and_waits_without_queuing_or_showing_signal(self):
        self.sender_config.unlink()
        waiting = self.set_state({"state": "waiting", "note": "May we ship?", "waiting_on": ["tony"]})
        ask = self.ask("A separate decision")
        for message in (waiting["wait_message_id"], ask):
            source = self.source({"kind": "message", "id": message}, actor="tony")
            self.assertEqual(source["question"]["waiting_on"], ["tony"])
        self.assertEqual(self.notices(), [])
        self.sender_config.write_text("{invalid settings")
        self.ask("A decision with invalid sender settings")
        self.assertEqual(self.notices(), [])
        health = self.store.view("tony", "health", {})
        self.assertNotIn("owner_signal", health)
        self.assertNotIn("owner_signal", health["red"])
        self.assertFalse(any("Signal to Tony" in line for line in report_lines(health, str)))
        self.assertNotIn("owner_signal_due_ms", self.store.runner_schedule([]))

    def test_enabling_sender_retires_legacy_pending_and_only_claims_new_notices(self):
        with patch("aim_next.delivery._now_ms", return_value=10_000) as clock, \
                patch("aim_next.conversation._now_ms", side_effect=lambda: clock.return_value), \
                patch("aim_next.owner_signal.active_sender", wraps=active_sender):
            legacy = self.ask("A queued notice predating sender activation")
            old_id, new_id = f"ask:{legacy}", f"ask:{legacy}:tony"
            with sqlite3.connect(self.path) as db:
                db.execute("UPDATE metadata SET key=?,value=json_remove(json_set(value,'$.id',?),'$.recipient') "
                           "WHERE key=?", (NOTICE + old_id, old_id, NOTICE + new_id))
                db.execute("UPDATE metadata SET key=replace(key,?,?),value=? WHERE key GLOB ? AND value=?",
                           (new_id, old_id, old_id, PENDING + "*", new_id))
            self.sender_config.unlink()
            self.ask("A decision while the sender is absent")
            self.assertNotIn("owner_signal", self.store.view("tony", "health", {}))
            self.assertEqual(self.notices(), [("t1", legacy, "owner")])

            self.configure_sender()
            activated = self.settings().activated_ms
            clock.return_value = activated + 1
            current = self.ask("A fresh decision with a sender")
            with self.store.runner_guard("signal-fixture") as guard:
                token = self.store.acquire_runner(guard, lease_ms=120_000)["runner_token"]
                self.assertEqual(self.claim(guard, token)["status"], "idle")
                archived = self.sql("SELECT json_extract(value,'$.retired') FROM metadata WHERE key=?",
                                    ("owner_signal.notice.ask:" + legacy,))
                self.assertEqual(archived, [(1,)])
                clock.return_value += 60_000
                batch = self.claim(guard, token)["batch"]
                self.assertEqual(batch["notice_ids"], [f"ask:{current}:tony"])
                self.assertNotIn(legacy, batch["body"])

    def test_configured_sender_retires_expired_notices_before_batching_fresh_ones(self):
        with patch("aim_next.delivery._now_ms", return_value=10_000) as clock, \
                patch("aim_next.conversation._now_ms", side_effect=lambda: clock.return_value):
            old = self.ask("An old pending question")
            clock.return_value += MAX_NOTICE_AGE_MS + 1
            new = self.ask("A current pending question")
            with self.store.runner_guard("signal-fixture") as guard:
                token = self.store.acquire_runner(guard, lease_ms=120_000)["runner_token"]
                self.assertEqual(self.claim(guard, token)["status"], "idle")
                self.assertEqual(self.claim(guard, token)["status"], "idle")
                self.assertEqual(len(self.notices()), 2)
                clock.return_value += 60_000
                batch = self.claim(guard, token)["batch"]
                self.assertEqual(batch["notice_ids"], [f"ask:{new}:tony"])
                self.assertNotIn(old, batch["body"])

    def test_a_said_wait_creates_one_exact_reply_target_and_a_reply_closes_it(self):
        self.assertEqual(self.sql("SELECT count(*) FROM messages WHERE author_id='agent-a'"), [(0,)])
        target = {"topic_id": "t1"}
        start = self.set_state({"state": "waiting", "note": "May we ship?", "waiting_on": ["tony"]})
        self.set_state({"note": "The same decision is still needed"})
        ask = start["wait_message_id"]
        self.assertEqual(self.notices(), [("t1", ask, "agent-a")])
        source = self.source({"kind": "message", "id": ask}, actor="tony")
        self.assertEqual((source["body"], source["intent"]), ("May we ship?", "ask"))
        self.assertEqual(source["question"]["waiting_on"], ["tony"])
        row, = source["question"]["choice_rows"]
        self.assertEqual((row["options"], row["default"]), (["No reply needed"], "Keep waiting for a reply."))

        self.committed(self.command("message.post", {"body": "An unrelated note"}, target=target, actor="tony"))
        self.assertEqual(self.store.view("tony", "topic", target)["topic"]["waiting_on"], ["tony"])
        self.committed(self.command("message.post", {"body": "Ship it", "reply_to": ask}, target=target, actor="tony"))
        topic = self.store.view("tony", "topic", target)["topic"]
        self.assertEqual((topic["waiting_on"], topic["asks"]), ([], []))

    def test_no_reply_needed_choice_clears_the_generated_wait(self):
        topic = {"topic_id": "t1"}
        start = self.set_state({"state": "waiting", "waiting_on": ["tony"]})
        ask = start["wait_message_id"]
        result = self.committed(self.command("message.choose", {"ordinal": 0}, {"message_id": ask},
                                             {"message_revision": 1}, actor="tony"))
        self.assertEqual(result["choice"]["option"], "No reply needed")
        self.assertEqual(self.store.view("tony", "topic", topic)["topic"]["waiting_on"], [])

    def test_manually_ending_the_wait_closes_its_question(self):
        start = self.set_state({"state": "waiting", "waiting_on": ["tony"]})
        self.set_state({"state": "active"}, actor="owner")
        source = self.source({"kind": "message", "id": start["wait_message_id"]}, actor="tony")
        self.assertEqual(source["question"]["state"], "resolved")
        self.assertEqual(self.sql("SELECT actor_id FROM topic_waiting WHERE topic_id='t1'"), [])

    def test_explicit_waits_claim_each_persons_question_and_clear_independently(self):
        self.configure_second_wait_recipient()
        recipients = ["other-reader", "tony"]
        revisions = {who: sender_settings(self.path, "test-instance", recipient=who).revision for who in recipients}
        target = {"topic_id": "t1"}
        start = time.time_ns() // 1_000_000 + 1000
        with patch("aim_next.delivery._now_ms", return_value=start) as clock, \
                patch("aim_next.conversation._now_ms", side_effect=lambda: clock.return_value), \
                self.store.runner_guard("explicit-waits-per-person") as guard:
            token = self.store.acquire_runner(guard, lease_ms=120_000)["runner_token"]
            self.set_state({"state": "waiting", "note": "Please check your part", "waiting_on": recipients})
            asks = dict(self.sql("SELECT actor_id, ask_message_id FROM topic_waiting WHERE topic_id='t1'"))
            self.assertEqual(set(asks), set(recipients))
            self.assertEqual(len(set(asks.values())), 2)
            self.set_state({"note": "The same two answers are still needed"})
            self.assertEqual(len(self.notices()), 2)

            clock.return_value += 60_000
            claimed = set()
            for _ in recipients:
                batch = self.store.claim_owner_signal(guard, token, revisions)["batch"]
                self.assertIsNotNone(batch)
                recipient = batch["recipient"]
                ask = asks[recipient]
                self.assertEqual(batch["notice_ids"], [f"ask:{ask}:{recipient}"])
                self.assertTrue(batch["body"].endswith(f"?topic=t1&message={ask}"))
                self.assertEqual("Please check your part" in batch["body"], recipient == "tony")
                claimed.add(recipient)
                self.assertEqual(self.store.finish_owner_signal(
                    guard, token, batch["id"], batch["attempt"], "sent")["status"], "recorded")
            self.assertEqual(claimed, set(recipients))

            self.set_state({"waiting_on": ["tony"]})
            removed = self.source({"kind": "message", "id": asks["other-reader"]}, actor="other-reader")
            self.assertEqual(removed["question"]["state"], "resolved")
            self.assertEqual(self.sql("SELECT actor_id,said FROM topic_waiting WHERE topic_id='t1'"), [("tony", 1)])
            self.committed(self.command("message.post", {"body": "Checked", "reply_to": asks["tony"]},
                                       target=target, actor="tony"))
            self.assertEqual(self.sql("SELECT actor_id FROM topic_waiting WHERE topic_id='t1'"), [])

    def test_access_loss_resolves_the_generated_question_before_a_new_wait(self):
        self.configure_second_wait_recipient()
        recipient = "other-reader"
        settings = sender_settings(self.path, "test-instance", recipient=recipient)
        start = time.time_ns() // 1_000_000 + 1000
        with patch("aim_next.delivery._now_ms", return_value=start) as clock, \
                patch("aim_next.conversation._now_ms", side_effect=lambda: clock.return_value), \
                self.store.runner_guard("wait-access-revoked") as guard:
            token = self.store.acquire_runner(guard, lease_ms=120_000)["runner_token"]
            args = {"state": "waiting", "waiting_on": [recipient]}
            old = self.set_state(dict(args, note="Before access changed"), actor="owner")["wait_message_id"]
            scope = {"workspace_id": "w1"}
            for present in (False, True):
                workspace = self.store.view("owner", "workspace", scope)["workspace"]
                self.committed(self.command("workspace.member_set", {"actor_id": recipient, "present": present},
                                            scope, {"workspace_revision": workspace["version"]}))
            new = self.set_state(dict(args, note="After access changed"), actor="owner")["wait_message_id"]
            self.assertNotEqual(old, new)
            self.assertEqual(self.source({"kind": "message", "id": old}, actor=recipient)["question"]["state"], "resolved")
            clock.return_value += 60_000
            batch = self.store.claim_owner_signal(guard, token, {recipient: settings.revision})["batch"]
            self.assertIsNotNone(batch)
            self.assertEqual(batch["notice_ids"], [f"ask:{new}:{recipient}"])

    def test_an_explicit_wait_reuses_an_open_ask_and_its_reply_clears_both(self):
        ask = self.ask("Proceed now?")
        start = self.set_state({"state": "waiting", "note": "Waiting for the decision", "waiting_on": ["tony"]})
        self.assertEqual(start["wait_message_id"], ask)
        self.assertEqual(self.notices(), [("t1", ask, "owner")])

        self.set_state({"state": "active"})
        source = self.source({"kind": "message", "id": ask}, actor="tony")
        self.assertEqual(source["question"]["waiting_on"], ["tony"])
        self.set_state({"state": "waiting", "waiting_on": ["tony"]})
        self.committed(self.command("message.post", {"body": "Proceed", "reply_to": ask},
                                   target={"topic_id": "t1"}, actor="tony"))
        topic = self.store.view("tony", "topic", {"topic_id": "t1"})["topic"]
        self.assertEqual((topic["waiting_on"], topic["asks"]), ([], []))

    def test_retiring_one_waits_asker_and_undo_leave_the_other_wait_intact(self):
        self.configure_second_wait_recipient()
        workspace = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]
        agent = self.committed(self.command("workspace.agent_invite", {"name": "Second asker", "harness": "codex"},
                                           {"workspace_id": "w1"}, {"workspace_revision": workspace["version"]}))["agent"]["id"]
        self.participation(agent, True)
        self.set_state({"state": "waiting", "note": "Tony's part", "waiting_on": ["tony"]}, actor="owner")
        self.set_state({"note": "Also check the other part", "waiting_on": ["tony", "other-reader"]}, actor=agent)
        waiting = "SELECT actor_id,ask_message_id,said FROM topic_waiting WHERE topic_id='t1' ORDER BY actor_id"
        both = self.sql(waiting)
        self.assertEqual([row[0] for row in both], ["other-reader", "tony"])
        self.assertTrue(all(row[1] and row[2] for row in both))
        retired = self.committed(self.command("agent.retire", target={"actor_id": agent}))
        self.assertEqual(self.sql(waiting), [both[1]])
        self.committed(self.command("message.post", {"body": "My part is done", "reply_to": both[1][1]},
                                    target={"topic_id": "t1"}, actor="tony"))
        self.assertEqual(self.sql(waiting), [])
        self.committed(self.command("agent.retire_undo", target={"retirement_id": retired["retirement_id"]}))
        self.assertEqual(self.sql(waiting), [both[0]])

    def test_undo_respects_an_explicit_end_to_topic_waiting(self):
        self.configure_second_wait_recipient()
        workspace = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]
        agent = self.committed(self.command("workspace.agent_invite", {"name": "Wait asker", "harness": "codex"},
                                           {"workspace_id": "w1"}, {"workspace_revision": workspace["version"]}))["agent"]["id"]
        self.participation(agent, True)
        self.set_state({"state": "waiting", "waiting_on": ["other-reader"]}, actor=agent)
        retired = self.committed(self.command("agent.retire", target={"actor_id": agent}))
        self.set_state({"state": "active", "note": "We no longer need an answer"}, actor="owner")
        self.committed(self.command("agent.retire_undo", target={"retirement_id": retired["retirement_id"]}))
        self.assertEqual(self.sql("SELECT actor_id FROM topic_waiting WHERE topic_id='t1'"), [])
        self.assertEqual(self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]["state_note"],
                         "We no longer need an answer")

    def test_machine_crossings_reach_only_tony_through_the_durable_worker(self):
        self.configure_second_wait_recipient()
        sent = self.path.parent / "sent.txt"
        script = self.path.parent / "signal-fixture.sh"
        script.write_text('#!/bin/sh\necho "$1" >> ' + shlex.quote(str(sent)) + '\necho "sent: fixture applied"\n')
        script.chmod(0o700)
        transport = self.transport(self.path.parent / "outbox")
        revision = self.settings().revision
        start = time.time_ns() // 1_000_000 + 1000

        with patch("aim_next.delivery._now_ms") as clock:
            clock.return_value = start

            def record(guard, token, free, source, percent):
                sample = dict(disk_free_bytes=free, disk_floor_bytes=50 * GB,
                              power_source=source, battery_percent=percent)
                return self.store.record_machine_health(guard, token, sample, revision)

            with self.store.runner_guard("machine-fixture") as guard:
                token = self.store.acquire_runner(guard, lease_ms=120_000)["runner_token"]
                self.assertFalse(record(guard, token, 52 * GB, "ac", 50)["alert"])
                clock.return_value += 60_000
                self.assertTrue(record(guard, token, 49 * GB, "battery", 29)["alert"])
                after = self.store.view("tony", "health", {})
                self.assertEqual(after["machine"]["disk_drop_gb_per_min"], 3)
                self.assertEqual(after["machine"]["disk_history"], [[start, 52 * GB], [start + 60_000, 49 * GB]])
                self.assertEqual(after["owner_signal"]["queued"], 3)
                self.assertIn("Disk: 49.0 GB free, 50 GB floor, dropping 3 GB/min.", report_lines(after, str))
                self.assertEqual(self.store.stop_runner(guard, token)["status"], "stopped")

            self.store = Store(self.path, "test-instance", expected_binding=self.binding)
            clock.return_value += 1
            with self.store.runner_guard("machine-fixture") as guard:
                token = self.store.acquire_runner(guard, lease_ms=120_000)["runner_token"]
                self.assertFalse(record(guard, token, None, None, None)["alert"])
                clock.return_value += 59_999
                self.assertFalse(record(guard, token, 45 * GB, "battery", 26)["alert"])
                self.assertEqual(self.store.view("tony", "health", {})["machine"]["disk_history"],
                                 [[start, 52 * GB], [start + 60_000, 49 * GB], [start + 120_000, 45 * GB]])
                batch = self.claim(guard, token)["batch"]
                self.assertEqual(batch["recipient"], "tony")
                self.assertEqual(len(batch["notice_ids"]), 3)
                self.assertIn("49.0 GB free, under its 50 GB floor", batch["body"])
                self.assertIn("now 29%", batch["body"])
                self.assertIn("switched to battery power", batch["body"])
                self.assertEqual(batch["body"].count("https://example.ts.net/?health="), 3)

                with patch("aim_next.owner_signal_transport.subprocess.Popen") as launcher:
                    self.assertIsNone(transport.advance(batch, clock.return_value))
                    argv = launcher.call_args.args[0]
                for _ in range(2):
                    checked = subprocess.run(argv, capture_output=True, text=True, timeout=10)
                    self.assertEqual(checked.returncode, 0, checked.stderr)
                self.assertEqual(sent.read_text().splitlines(), [batch["body"]])
                self.assertEqual(transport.advance(batch, clock.return_value), "sent")
                self.store.finish_owner_signal(guard, token, batch["id"], batch["attempt"], "sent")
                self.assertEqual(self.claim(guard, token)["status"], "idle")

                clock.return_value += 1_000
                self.assertFalse(record(guard, token, 50 * GB, "ac", 30)["alert"])
                clock.return_value += 1_000
                self.assertTrue(record(guard, token, 49 * GB, "battery", 29)["alert"])
                self.assertEqual(self.store.view("tony", "health", {})["owner_signal"]["queued"], 3)

    def test_claim_reuses_the_durable_batch_and_retries_a_confirmed_failure(self):
        origin = "https://example.ts.net:5193"
        self.configure_sender(origin)
        with patch("aim_next.delivery._now_ms", return_value=10_000) as clock, \
                patch("aim_next.conversation._now_ms", side_effect=lambda: clock.return_value):
            first = self.ask("First decision")
            clock.return_value = 12_000
            second = self.ask("Second decision")
            with self.store.runner_guard("signal-fixture") as guard:
                token = self.store.acquire_runner(guard, lease_ms=120_000)["runner_token"]
                self.assertEqual(self.store.runner_schedule(
                    [], signal_sender_revision=self.settings().revision)["owner_signal_due_ms"], 70_000)
                self.assertEqual(self.claim(guard, token)["status"], "idle")

                clock.return_value = 70_000
                batch = self.claim(guard, token)["batch"]
                self.assertIn(f"message={first}", batch["body"])
                self.assertTrue(batch["body"].endswith(f"message={second}"))
                self.store = Store(self.path, "test-instance", expected_binding=self.binding)
                self.assertEqual(self.claim(guard, token)["batch"], batch)

                def finish(attempt, outcome):
                    return self.store.finish_owner_signal(guard, token, batch["id"], attempt, outcome)["status"]

                self.assertEqual(finish(1, "not_sent"), "recorded")
                health = self.store.view("tony", "health", {})
                self.assertIn("owner_signal", health["red"])
                self.assertEqual(health["owner_signal"]["retrying"], 1)
                self.assertIn("  - Signal to Tony: 1 message will try again.", report_lines(health, str))
                self.assertEqual(self.claim(guard, token)["status"], "idle")
                clock.return_value = 130_000
                self.assertEqual(self.store.renew_runner(guard, token, lease_ms=120_000)["status"], "renewed")
                retry = self.claim(guard, token)["batch"]
                self.assertEqual((retry["id"], retry["attempt"], retry["body"]), (batch["id"], 2, batch["body"]))
                self.assertEqual(finish(1, "sent"), "stale")
                self.assertEqual(finish(2, "sent"), "recorded")
                self.assertNotIn("owner_signal", self.store.view("tony", "health", {})["red"])
                self.assertEqual(self.claim(guard, token)["status"], "idle")

                self.send("Another decision", addressees=["tony"], intent="ask")
                clock.return_value = 190_000
                batch = self.claim(guard, token)["batch"]
                self.assertEqual(finish(1, "unknown"), "recorded")
                health = self.store.view("tony", "health", {})
                self.assertEqual(health["owner_signal"]["unconfirmed"], 1)
                self.assertNotIn("owner_signal", health["red"])
                lines = report_lines(health, str)
                self.assertIn("Signal to Tony: 1 may not have arrived", lines)
                self.assertIn("  Signal didn't say whether it arrived, so it isn't sent again, in case it reaches Tony twice. "
                              "If it isn't on Tony's phone, check the board for the question or current Health.", lines)
                self.assertFalse(any(line.startswith("  - Signal to Tony") for line in lines))
                self.assertEqual(self.claim(guard, token)["status"], "idle")


    def test_retry_uses_current_question_and_retires_unreadable_sources(self):
        origin = "https://example.ts.net"
        with patch("aim_next.delivery._now_ms", return_value=10_000) as clock, \
                patch("aim_next.conversation._now_ms", side_effect=lambda: clock.return_value):
            obsolete = self.ask("Old words that must not leave the board")
            retained = self.ask("The first version of the remaining question")
            with self.store.runner_guard("signal-fixture") as guard:
                token = self.store.acquire_runner(guard, lease_ms=120_000)["runner_token"]
                clock.return_value = 70_000
                first = self.claim(guard, token)["batch"]
                self.assertIn(obsolete, first["body"])
                self.store.finish_owner_signal(guard, token, first["id"], 1, "not_sent")
                self.committed(self.command("message.unsend", {}, target={"message_id": obsolete}))
                self.committed(self.command("message.edit", {"body": "Revised question"},
                                            target={"message_id": retained}, expected={"message_revision": 1}))
                clock.return_value = 129_999
                self.assertEqual(self.store.renew_runner(guard, token, lease_ms=120_000)["status"], "renewed")
                clock.return_value = 130_000
                retry = self.claim(guard, token)["batch"]
                self.assertEqual(retry["body"], f"owner needs you: Revised question {origin}/?topic=t1&message={retained}")
                self.assertEqual(retry["notice_ids"], [f"ask:{retained}:tony"])
                self.store.finish_owner_signal(guard, token, retry["id"], 2, "not_sent")
                workspace = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]
                self.committed(self.command("workspace.member_set", {"actor_id": "tony", "present": False},
                                            target={"workspace_id": "w1"},
                                            expected={"workspace_revision": workspace["version"]}))
                clock.return_value = 249_998
                self.assertEqual(self.store.renew_runner(guard, token, lease_ms=120_000)["status"], "renewed")
                clock.return_value = 250_000
                self.assertEqual(self.claim(guard, token)["status"], "idle")
                self.assertNotIn("owner_signal_due_ms", self.store.runner_schedule(
                    [], signal_sender_revision=self.settings().revision))
                self.assertEqual(self.store.view("owner", "health", {})["owner_signal"]["retrying"], 0)

    def test_resuming_a_captured_attempt_fences_a_source_that_has_changed(self):
        with patch("aim_next.delivery._now_ms", return_value=10_000) as clock, \
                patch("aim_next.conversation._now_ms", side_effect=lambda: clock.return_value):
            ask = self.ask("Before the correction")
            with self.store.runner_guard("signal-fixture") as guard:
                token = self.store.acquire_runner(guard, lease_ms=120_000)["runner_token"]
                clock.return_value = 70_000
                claim = self.claim(guard, token)["batch"]
                self.committed(self.command("message.edit", {"body": "After the correction"},
                                            target={"message_id": ask}, expected={"message_revision": 1}))
                self.store = Store(self.path, "test-instance", expected_binding=self.binding)
                resumed = self.claim(guard, token)["batch"]
                self.assertEqual(resumed, dict(claim, allow_start=False))
                with tempfile.TemporaryDirectory() as directory:
                    transport = self.transport(Path(directory) / "outbox")
                    with patch("aim_next.owner_signal_transport.subprocess.Popen") as launcher:
                        self.assertEqual(transport.advance(resumed, clock.return_value), "not_sent")
                        launcher.assert_not_called()

    def test_replacing_settings_leaves_fresh_notices_for_the_matching_runner(self):
        root = self.path.parent
        scripts = {}
        for name in ("old", "new"):
            script = root / name
            log = root / (name + "-delivered")
            script.write_text("#!/bin/sh\nprintf '%s\\n' \"$1\" > " + shlex.quote(str(log))
                              + "\nprintf 'sent: fixture applied\\n'\n")
            script.chmod(0o700)
            scripts[name] = script
        profile = SimpleNamespace(db_path=self.path, instance_id="test-instance", binding=self.binding)
        self.configure_sender("https://old.example.ts.net", scripts["old"])
        old_sender = SignalTransport.configured(profile)
        old_revision = old_sender.settings.revision

        def worker_argv(sender, batch, now):
            with patch("aim_next.owner_signal_transport.subprocess.Popen") as launcher:
                self.assertIsNone(sender.advance(batch, now))
                launcher.assert_called_once()
                return launcher.call_args.args[0]

        def run_worker(argv):
            ran = subprocess.run(argv, capture_output=True, text=True, timeout=10)
            self.assertEqual(ran.returncode, 0, ran.stderr)

        start = time.time_ns() // 1_000_000 + 10_000
        with patch("aim_next.delivery._now_ms", return_value=start) as clock, \
                patch("aim_next.conversation._now_ms", side_effect=lambda: clock.return_value), \
                patch("aim_next.owner_signal.active_sender", wraps=active_sender):
            self.ask("Question for the old sender")
            with self.store.runner_guard("old-signal-runner") as guard:
                token = self.store.acquire_runner(guard, lease_ms=120_000)["runner_token"]
                clock.return_value += 60_000
                old_batch = self.store.claim_owner_signal(guard, token, old_revision)["batch"]
                argv = worker_argv(old_sender, old_batch, clock.return_value)

                self.configure_sender("https://new.example.ts.net", scripts["new"])
                timestamp = (clock.return_value + 1) * 1_000_000
                os.utime(self.sender_config, ns=(timestamp, timestamp))
                clock.return_value += 2
                fresh = self.ask("Question for the new sender")
                self.assertNotIn("owner_signal_due_ms", self.store.runner_schedule(
                    [], signal_sender_revision=old_revision))
                refused = self.store.claim_owner_signal(guard, token, old_revision)
                self.assertEqual((refused["status"], refused["batch"]), ("idle", None))
                self.assertEqual(self.store.view("tony", "health", {})["owner_signal"]["queued"], 1)

                run_worker(argv)
                self.assertFalse((root / "old-delivered").exists())
                self.assertEqual(old_sender.advance(old_batch, clock.return_value), "not_sent")
                self.assertEqual(self.store.stop_runner(guard, token)["status"], "stopped")

            new_sender = SignalTransport.configured(profile)
            new_revision = new_sender.settings.revision
            self.assertNotEqual(new_revision, old_revision)
            with self.store.runner_guard("new-signal-runner") as guard:
                token = self.store.acquire_runner(guard, lease_ms=120_000)["runner_token"]
                cancelled = self.store.claim_owner_signal(guard, token, new_revision)["batch"]
                self.assertEqual(cancelled, dict(old_batch, allow_start=False))
                self.assertEqual(new_sender.advance(cancelled, clock.return_value), "not_sent")
                self.store.finish_owner_signal(guard, token, cancelled["id"], cancelled["attempt"], "not_sent")
                clock.return_value += 60_000
                self.assertEqual(self.claim(guard, token)["status"], "idle")
                batch = self.store.claim_owner_signal(guard, token, new_revision)["batch"]
                self.assertEqual(batch["notice_ids"], [f"ask:{fresh}:tony"])
                self.assertIn("https://new.example.ts.net/", batch["body"])
                run_worker(worker_argv(new_sender, batch, clock.return_value))
                self.assertEqual(new_sender.advance(batch, clock.return_value), "sent")
                self.assertEqual((root / "new-delivered").read_text().splitlines(), [batch["body"]])

    def test_replacing_just_the_script_blocks_the_previous_runner(self):
        old = self.settings()
        script = self.path.parent / "replacement-script"
        script.write_text("#!/bin/sh\nexit 0\n")
        script.chmod(0o700)
        self.configure_sender(old.origin, script)
        new = self.settings()
        self.assertEqual(new.origin, old.origin)
        self.assertNotEqual(new.revision, old.revision)
        with patch("aim_next.delivery._now_ms", return_value=10_000) as clock, \
                patch("aim_next.conversation._now_ms", side_effect=lambda: clock.return_value):
            ask = self.ask("A decision for the replacement script")
            with self.store.runner_guard("replacement-script-runner") as guard:
                token = self.store.acquire_runner(guard, lease_ms=120_000)["runner_token"]
                clock.return_value += 60_000
                refused = self.store.claim_owner_signal(guard, token, old.revision)
                self.assertEqual((refused["status"], refused["batch"]), ("idle", None))
                batch = self.store.claim_owner_signal(guard, token, new.revision)["batch"]
                self.assertEqual(batch["notice_ids"], [f"ask:{ask}:tony"])

    def test_the_detached_worker_rechecks_the_bound_store_at_the_start_fence(self):
        origin = "https://example.ts.net"
        root = Path(self.temp.name)
        script, log = root / "sender", root / "deliveries"
        script.write_text("#!/bin/sh\nprintf '%s\\n' \"$1\" >> " + shlex.quote(str(log))
                          + "\nprintf 'sent: fixture applied\\n'\n")
        script.chmod(0o700)
        self.configure_sender(origin, script)
        outbox = root / "outbox"
        transport = self.transport(outbox)

        def prepare_worker(batch, wall):
            with patch("aim_next.owner_signal_transport.subprocess.Popen") as launcher:
                self.assertIsNone(transport.advance(batch, wall))
                launcher.assert_called_once()
                job = outbox / f"{batch['id']}-{batch['attempt']}"
                self.assertEqual(list(job.iterdir()), [])
                return launcher.call_args.args[0]

        def run_worker(argv):
            ran = subprocess.run(argv, capture_output=True, text=True, timeout=10)
            self.assertEqual(ran.returncode, 0, ran.stderr)

        start = int(time.time() * 1000) + 10_000
        with patch("aim_next.delivery._now_ms", return_value=start) as clock, \
                patch("aim_next.conversation._now_ms", side_effect=lambda: clock.return_value):
            self.ask("Eligible question")
            with self.store.runner_guard("signal-worker-fixture") as guard:
                token = self.store.acquire_runner(guard, lease_ms=120_000)["runner_token"]
                clock.return_value = start + 60_000
                valid = self.claim(guard, token)["batch"]
                run_worker(prepare_worker(valid, clock.return_value))
                self.assertEqual(transport.advance(valid, clock.return_value), "sent")
                self.assertEqual(log.read_text().splitlines(), [valid["body"]])
                self.store.finish_owner_signal(guard, token, valid["id"], 1, "sent")

                ask = self.ask("These words must stay on the board")
                clock.return_value = start + 119_999
                self.assertEqual(self.store.renew_runner(guard, token, lease_ms=120_000)["status"], "renewed")
                clock.return_value = start + 120_000
                first = self.claim(guard, token)["batch"]
                self.store.finish_owner_signal(guard, token, first["id"], 1, "not_sent")
                clock.return_value = start + 180_000
                retry = self.claim(guard, token)["batch"]
                argv = prepare_worker(retry, clock.return_value)

                # Revoke after the parent offered its still-allowed cached
                # attempt but before the actual worker can take the fence.
                self.committed(self.command("message.unsend", {}, target={"message_id": ask}))
                workspace = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]
                self.committed(self.command("workspace.member_set", {"actor_id": "tony", "present": False},
                                            target={"workspace_id": "w1"},
                                            expected={"workspace_revision": workspace["version"]}))
                run_worker(argv)
                self.assertEqual(transport.advance(retry, clock.return_value), "not_sent")
                self.assertEqual(log.read_text().splitlines(), [valid["body"]])

    def test_recipient_settings_change_only_their_own_queued_delivery(self):
        root = self.path.parent
        origin = "https://example.ts.net"
        owner_script, other_script = root / "owner-sender", root / "other-sender"
        owner_log, other_log = root / "owner-sent", root / "other-sent"
        for script, log in ((owner_script, owner_log), (other_script, other_log)):
            script.write_text("#!/bin/sh\nprintf '%s\\n' \"$1\" >> " + shlex.quote(str(log))
                              + "\nprintf 'sent: fixture applied\\n'\n")
            script.chmod(0o700)
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT INTO workspace_members VALUES ('w1','other-reader')")
        config = {"instance_id": "test-instance", "origin": origin, "script": str(owner_script),
                  "recipients": {"other-reader": {"script": str(other_script), "ask_text": True}}}

        def save_settings():
            temporary = self.sender_config.with_suffix(".new")
            temporary.write_text(json.dumps(config))
            temporary.replace(self.sender_config)

        save_settings()
        profile = SimpleNamespace(db_path=self.path, instance_id="test-instance", binding=self.binding)
        transport = SignalTransport.configured(profile)
        owner_settings = transport.settings
        old_other = sender_settings(self.path, "test-instance", recipient="other-reader")
        start = time.time_ns() // 1_000_000 + 10_000
        with patch("aim_next.delivery._now_ms", return_value=start) as clock, \
                patch("aim_next.conversation._now_ms", side_effect=lambda: clock.return_value):
            ask = self.committed(self.command("message.post", {
                "body": "Question text stays off the other phone",
                "intent": "ask", "addressees": ["tony", "other-reader"],
            }, target={"topic_id": "t1"}))["message_id"]
            with self.store.runner_guard("signal-recipient-test") as guard:
                token = self.store.acquire_runner(guard, lease_ms=120_000)["runner_token"]
                clock.return_value = start + 60_000
                owner_batch = self.claim(guard, token)["batch"]
                queued_owner_ask = self.ask("The owner's next queued question")
                author, name = self.sql("SELECT m.author_id,a.name FROM messages m JOIN actors a ON a.id=m.author_id "
                                        "WHERE m.id=?", (ask,))[0]
                notice = {"id": "ask:" + ask + ":other-reader", "topic_id": "t1", "message_id": ask,
                          "author_id": author, "author_name": name, "queued_ms": start, "recipient": "other-reader",
                          "body": "Question text stays off the other phone"}

                def other_batch(attempt, settings, *, notice_id=notice["id"]):
                    ids, body = format_batch([dict(notice, id=notice_id)], origin, ask_text=settings.ask_text)
                    batch = {"id": "other-batch", "attempt": attempt, "state": "sending", "body": body,
                             "notice_ids": ids, "due_ms": clock.return_value, "sender_revision": settings.revision,
                             "recipient": "other-reader"}
                    with sqlite3.connect(self.path) as db:
                        db.execute("INSERT OR REPLACE INTO metadata(key,value) VALUES (?,?)",
                                   (NOTICE + notice["id"], json.dumps(notice)))
                        db.execute("INSERT OR REPLACE INTO metadata(key,value) VALUES (?,?)",
                                   (ACTIVE + batch["id"], json.dumps(batch)))
                    return batch

                def worker_argv(batch):
                    with patch("aim_next.owner_signal_transport.subprocess.Popen") as launcher:
                        self.assertIsNone(transport.advance(batch, clock.return_value))
                        return launcher.call_args.args[0]

                def run_worker(argv):
                    ran = subprocess.run(argv, capture_output=True, text=True, timeout=10)
                    self.assertEqual(ran.returncode, 0, ran.stderr)

                old_batch = other_batch(1, old_other)
                owner_worker, stale_worker = worker_argv(owner_batch), worker_argv(old_batch)
                config["recipients"]["other-reader"]["ask_text"] = False
                save_settings()
                new_other = sender_settings(self.path, "test-instance", recipient="other-reader")
                self.assertEqual(sender_settings(self.path, "test-instance"), owner_settings)
                self.assertNotEqual(new_other.revision, old_other.revision)
                self.assertIsNone(sender_settings(self.path, "test-instance", recipient="outsider"))
                run_worker(stale_worker)
                self.assertEqual(transport.advance(old_batch, clock.return_value), "not_sent")
                self.assertFalse(other_log.exists())
                self.store.finish_owner_signal(guard, token, old_batch["id"], old_batch["attempt"], "not_sent")
                run_worker(owner_worker)
                self.assertEqual(transport.advance(owner_batch, clock.return_value), "sent")
                self.assertEqual(owner_log.read_text().splitlines(), [owner_batch["body"]])
                self.assertIn(notice["body"], owner_batch["body"])
                self.store.finish_owner_signal(guard, token, owner_batch["id"], owner_batch["attempt"], "sent")
                self.assertEqual(self.store.runner_schedule(
                    [], signal_sender_revision=owner_settings.revision)["owner_signal_due_ms"], start + 120_000)
                people = self.store.view("tony", "health", {})["owner_signal"]["recipients"]
                self.assertEqual({row["recipient"]: row["queued"] for row in people}, {"tony": 1, "other-reader": 1})
                self.assertIn(queued_owner_ask, [message for _, message, _ in self.notices()])

                mismatched = other_batch(2, new_other, notice_id=owner_batch["notice_ids"][0])
                run_worker(worker_argv(mismatched))
                self.assertEqual(transport.advance(mismatched, clock.return_value), "not_sent")
                self.assertFalse(other_log.exists())

                batch = other_batch(3, new_other)
                run_worker(worker_argv(batch))
                self.assertEqual(transport.advance(batch, clock.return_value), "sent")
                self.assertEqual(other_log.read_text().splitlines(), [batch["body"]])
                self.assertNotIn(notice["body"], batch["body"])
                self.assertIn(f"{origin}/?topic=t1&message={ask}", batch["body"])

    def test_committed_ask_sends_one_recipient_batch_per_person_and_rechecks_access(self):
        scripts, sent_markers = {}, {}
        for actor in ("tony", "other-reader"):
            scripts[actor] = self.path.parent / f"script-{actor}"
            sent_markers[actor] = self.path.parent / f"sent-{actor}"
            payload_check = ('case "$1" in *"Only the sender"*) ;; *) exit 2;; esac\n' if actor == "tony" else
                             'case "$1" in "owner asks you https://example.ts.net/?topic=t1&message=m-"*) ;; *) exit 2;; esac\n')
            scripts[actor].write_text("#!/bin/sh\n" + payload_check + ": > " + shlex.quote(str(sent_markers[actor]))
                                      + "\nprintf 'sent: fixture applied\\n'\n")
            scripts[actor].chmod(0o700)
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT INTO workspace_members VALUES ('w1','other-reader')")
        origin = "https://example.ts.net"
        self.sender_config.write_text(json.dumps({
            "instance_id": "test-instance", "origin": origin, "script": str(scripts["tony"]),
            "recipients": {"other-reader": {"script": str(scripts["other-reader"]), "ask_text": False}},
        }))
        profile = SimpleNamespace(db_path=self.path, instance_id="test-instance", binding=self.binding)
        transport = SignalTransport.configured(profile)
        revisions = transport.revisions
        self.assertEqual(set(revisions), {"tony", "other-reader"})
        start = time.time_ns() // 1_000_000 + 1000

        def deliver_batch(batch):
            with patch("aim_next.owner_signal_transport.subprocess.Popen") as launcher:
                self.assertIsNone(transport.advance(batch, clock.return_value))
                argv = launcher.call_args.args[0]
            run = subprocess.run(argv, capture_output=True, text=True, timeout=10)
            self.assertEqual(run.returncode, 0, run.stderr)
            result = transport.advance(batch, clock.return_value)
            self.assertEqual(self.store.finish_owner_signal(
                guard, token, batch["id"], batch["attempt"], result)["status"], "recorded")
            return result

        with patch("aim_next.delivery._now_ms", return_value=start) as clock, \
                patch("aim_next.conversation._now_ms", side_effect=lambda: clock.return_value), \
                self.store.runner_guard("per-person-claim") as guard:
            token = self.store.acquire_runner(guard, lease_ms=120_000)["runner_token"]
            ask = self.send("Only the sender with Ask text on gets these words",
                            addressees=["tony", "other-reader"], intent="ask")["id"]
            self.assertEqual(self.store.runner_schedule(
                [], signal_sender_revisions=revisions)["owner_signal_due_ms"], start + 60_000)
            health = self.store.view("tony", "health", {})
            self.assertEqual({row["recipient"]: row["queued"] for row in health["owner_signal"]["recipients"]},
                             {"tony": 1, "other-reader": 1})
            clock.return_value += 60_000
            for _ in revisions:
                batch = self.store.claim_owner_signal(guard, token, revisions)["batch"]
                self.assertIsNotNone(batch, "Both configured recipients must get their own batch")
                recipient = batch["recipient"]
                self.assertEqual(batch["notice_ids"], [f"ask:{ask}:{recipient}"])
                if recipient == "other-reader":
                    self.assertEqual(batch["body"], f"owner asks you {origin}/?topic=t1&message={ask}")
                self.assertEqual(deliver_batch(batch), "sent")
                self.assertTrue(sent_markers[recipient].exists())
            sent_markers["other-reader"].unlink()

            revoked = self.send("The recipient loses access before the worker starts",
                                addressees=["other-reader"], intent="ask")["id"]
            self.store.renew_runner(guard, token, lease_ms=120_000)
            clock.return_value += 60_000
            captured = self.store.claim_owner_signal(guard, token, revisions)["batch"]
            self.assertIsNotNone(captured, "An Ask to the other recipient alone must be claimable")
            self.assertEqual(captured["recipient"], "other-reader")
            self.assertEqual(captured["notice_ids"], [f"ask:{revoked}:other-reader"])
            workspace = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]
            self.committed(self.command("workspace.member_set", {"actor_id": "other-reader", "present": False},
                                        target={"workspace_id": "w1"},
                                        expected={"workspace_revision": workspace["version"]}))
            self.assertEqual(deliver_batch(captured), "not_sent")
            self.assertFalse(sent_markers["other-reader"].exists())


class SignalMessageTest(unittest.TestCase):
    def test_connector_lines_share_a_health_link_even_with_an_ask_between_them(self):
        origin = "https://example.ts.net"
        notices = [
            {"id": "connector:one", "connector_alert": "agent-a can't use gmail until you sign in again."},
            {"id": "ask:one", "topic_id": "t-1", "message_id": "m-1", "author_id": "design", "body": "Review this."},
            {"id": "connector:two", "connector_alert": "agent-a can't use drive until you sign in again."},
        ]
        ids, body = format_batch(notices, origin)
        self.assertEqual(ids, [notice["id"] for notice in notices])
        self.assertEqual(body.splitlines(), [
            notices[0]["connector_alert"],
            f"design needs you: Review this. {origin}/?topic=t-1&message=m-1",
            notices[2]["connector_alert"],
            f"{origin}/?health=",
        ])

    def test_batched_aside_preserves_exact_reply_links(self):
        origin = "https://example.ts.net:5193"
        first = {"id": "first", "topic_id": "t-1", "message_id": "m-1", "author_id": "design",
                 "author_name": "Designer", "body": "> Older words\n\nPlease choose the preview.\nDetails below."}
        second = {"id": "second", "topic_id": "t-2", "message_id": "m-2", "author_id": "architect",
                  "body": "Approve the next slice"}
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
    profile = SimpleNamespace(db_path=Path("/unused-fixture"), instance_id="fixture", binding={})

    def test_invalid_recipient_script_never_falls_back_to_the_owner_script(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            owner_script, other_script = root / "owner", root / "other"
            owner_script.write_text("#!/bin/sh\nexit 0\n")
            owner_script.chmod(0o700)
            config = {"instance_id": "fixture", "origin": "https://example.ts.net", "script": str(owner_script),
                      "recipients": {"other": {"script": str(other_script), "ask_text": True}}}
            (root / "owner-signal.json").write_text(json.dumps(config))
            db = root / "data.sqlite3"
            owner = sender_settings(db, "fixture")
            other_script.symlink_to(owner_script)
            with self.assertRaises(ValueError):
                sender_settings(db, "fixture", recipient="other")
            other_script.unlink()
            other_script.write_text("#!/bin/sh\nexit 0\n")
            other_script.chmod(0o777)
            with self.assertRaises(ValueError):
                sender_settings(db, "fixture", recipient="other")
            self.assertEqual(sender_settings(db, "fixture"), owner)

    def test_start_failure_fences_or_reconciles_a_late_detached_worker(self):
        for old_starts_first in (False, True):
            with self.subTest(old_starts_first=old_starts_first), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                script = root / "sender"
                log = root / "deliveries"
                script.write_text("#!/bin/sh\nprintf '%s\\n' \"$1\" >> " + shlex.quote(str(log))
                                  + "\nprintf 'sent: fixture applied\\n'\n")
                script.chmod(0o700)
                spool = root / "outbox"
                job = spool / "abc-1"
                batch, now = {"id": "abc", "attempt": 1, "body": "exact words", "sender_revision": "fixture"}, int(time.time() * 1000)
                old = SignalTransport(SenderSettings("https://example.ts.net", script, 0, "fixture"), spool, self.profile)
                with patch("aim_next.owner_signal_transport.subprocess.Popen"):
                    self.assertIsNone(old.advance(batch, now))
                self.assertFalse((job / "started").exists())

                # The replacement's local spawn fails while the old child can
                # still own this exact attempt. Control which reaches the fence.
                new = SignalTransport(SenderSettings("https://example.ts.net", script, 0, "fixture"), spool, self.profile)

                def authorize(take_fence):
                    return take_fence(), batch["body"]

                if old_starts_first:
                    real_popen = subprocess.Popen

                    def failed_spawn(*args, **kwargs):
                        with patch("aim_next.owner_signal_transport.subprocess.Popen", new=real_popen):
                            deliver(job, script, authorize)
                        raise OSError("replacement cannot spawn")
                else:
                    failed_spawn = OSError("replacement cannot spawn")
                with patch("aim_next.owner_signal_transport.subprocess.Popen", side_effect=failed_spawn):
                    outcome = new.advance(batch, now)
                deliver(job, script, authorize)
                self.assertEqual(outcome, None if old_starts_first else "not_sent")
                self.assertEqual(new.advance(batch, now), "sent" if old_starts_first else "not_sent")
                self.assertEqual(log.read_text().splitlines() if log.exists() else [],
                                 [batch["body"]] if old_starts_first else [])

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
            def authorize(take_fence):
                return take_fence(), body

            deliver(job, script, authorize)
            deliver(job, script, authorize)
            new_runner = SignalTransport(SenderSettings("https://example.ts.net", script, 0, "fixture"), spool, self.profile)
            outcome = new_runner.advance({"id": "abc", "attempt": 1, "body": body}, int(time.time() * 1000))
            self.assertEqual(outcome, "sent")
            self.assertEqual(log.read_text().splitlines(), [body])
