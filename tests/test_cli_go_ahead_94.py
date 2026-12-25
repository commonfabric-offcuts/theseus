from __future__ import annotations

import json
from pathlib import Path
import subprocess
import sys
from unittest import mock

from aim_next import Store
from aim_next.profile import write_profile
from test_agent_verbs import AgentVerbCase


class GoAheadCLICase(AgentVerbCase):
    def setUp(self):
        super().setUp()
        for actor in ("owner", "other-reader"):
            profile = Path(self.temp.name).resolve() / (actor + ".json")
            write_profile(profile, str(self.path.resolve()), "test-instance", actor, binding=self.binding)
            self.profiles[actor] = profile
        workspace = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]
        self.committed(self.command("workspace.member_set", {"actor_id": "other-reader", "present": True},
                                    target={"workspace_id": "w1"}, expected={"workspace_revision": workspace["version"]}))

    def ask(self, *options):
        code, out, err = self.run_cli("--json", "post", "t1", "--asks", "owner", *(options or ("--go-ahead",)),
                                      "--divergence-reason", "Independent decision fixture.", "May I check the draft?")
        self.assertEqual((code, err), (0, ""), out)
        return json.loads(out.splitlines()[-1])["result"]["message_id"]

    def waiters(self):
        topic = self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]
        return [(ask["actor_id"], ask["message_id"]) for ask in topic["asks"]]

    def answer(self, ask, choice, operation, actor="owner"):
        return self.run_cli("--json", "answer", ask, choice, "--operation", operation, actor=actor)

    def reply(self, output, ask, decision, revision, body):
        receipt, source = (json.loads(line) for line in output.splitlines()[-2:])
        answer = self.committed(receipt)
        self.assertEqual(receipt["kind"], "message.answer")
        self.assertEqual((answer["message_id"], answer["answer"], answer["answer_revision"]), (ask, decision, revision))
        self.assertEqual(source["source_ref"], {"kind": "message", "id": answer["reply_id"]})
        self.assertEqual((source["reply_to"], source["author"], source["body"]), (ask, "owner", body))
        return receipt

    def test_yes_from_the_bound_person_clears_the_wait_and_reads_back_the_reply(self):
        ask = self.ask()
        self.assertEqual(self.waiters(), [("owner", ask)])
        executable = Path(__file__).resolve().parents[1] / "bin" / "aim-next"
        run = subprocess.run([sys.executable, "-I", str(executable), "--profile", str(self.profiles["owner"]),
                              "--json", "answer", ask, "--go-ahead", "--operation", "agree"],
                             capture_output=True, timeout=30)
        self.assertEqual((run.returncode, run.stderr), (0, b""))
        receipt = self.reply(run.stdout.decode(), ask, "yes", 1, "✅ Go ahead")
        self.assertEqual(receipt["operation_id"], "agree")
        self.assertEqual(self.waiters(), [])
        request = json.loads((self.outbox("owner") / "agree.request.json").read_text())
        self.assertEqual(request["binding"], self.captured_for("owner"))
        self.assertEqual(request["command"]["expected"], {"answer_revision": 0, "authority": self.pin})
        self.assertEqual(json.loads((self.outbox("owner") / "agree.receipt.json").read_text()), receipt)

    def test_no_from_the_bound_person_clears_the_wait(self):
        ask = self.ask()
        code, out, err = self.answer(ask, "--no-go-ahead", "decline")
        self.assertEqual((code, err), (0, ""))
        self.reply(out, ask, "no", 1, "🚫 Don't")
        self.assertEqual(self.waiters(), [])

    def test_changed_decision_and_replay_keep_the_original_reply_id(self):
        ask = self.ask()
        code, out, err = self.answer(ask, "--go-ahead", "first")
        self.assertEqual((code, err), (0, ""))
        first = self.reply(out, ask, "yes", 1, "✅ Go ahead")
        code, out, err = self.answer(ask, "--no-go-ahead", "change")
        self.assertEqual((code, err), (0, ""))
        second = self.reply(out, ask, "no", 2, "🚫 Don't (I changed my answer)")
        self.assertNotEqual(first["result"]["reply_id"], second["result"]["reply_id"])
        messages = self.sql("SELECT id FROM messages ORDER BY seq")
        code, out, err = self.answer(ask, "--go-ahead", "first")
        self.assertEqual((code, err), (0, ""))
        self.assertEqual(self.reply(out, ask, "yes", 1, "✅ Go ahead"), first)
        code, out, _ = self.answer(ask, "--no-go-ahead", "first")
        self.assertEqual((code, json.loads(out)["error"]["code"]), (2, "OPERATION_PAYLOAD_MISMATCH"))
        code, out, err = self.answer(ask, "--no-go-ahead", "same-decision")
        self.assertEqual((code, err), (0, ""))
        no_op = self.committed(json.loads(out.splitlines()[-1]))
        self.assertEqual((no_op["answer_revision"], no_op["changed"]), (2, False))
        self.assertNotIn("reply_id", no_op)
        self.assertEqual(self.sql("SELECT id FROM messages ORDER BY seq"), messages)

    def test_retry_sends_the_original_request_if_core_never_received_it(self):
        ask = self.ask()
        with mock.patch.object(Store, "command", side_effect=OSError("Lost connection before sending")):
            code, _, err = self.answer(ask, "--no-go-ahead", "unsent")
        self.assertEqual(code, 1)
        self.assertIn("retry unsent", err)
        self.assertEqual(self.waiters(), [("owner", ask)])
        request = json.loads((self.outbox("owner") / "unsent.request.json").read_text())
        original = Store.command
        attempts = []

        def record_attempt(store, actor, envelope):
            attempts.append((actor, envelope))
            return original(store, actor, envelope)

        with mock.patch.object(Store, "command", record_attempt):
            code, out, err = self.run_cli("retry", "unsent", actor="owner")
        self.assertEqual((code, err), (0, ""))
        self.assertEqual(attempts, [("owner", request["command"])])
        receipt = json.loads((self.outbox("owner") / "unsent.receipt.json").read_text())
        self.assertIn("recorded no on %s at revision 1 (operation unsent)" % ask, out)
        self.assertIn("reply %s in t1\n🚫 Don't\n" % receipt["result"]["reply_id"], out)
        self.assertEqual(self.waiters(), [])

    def test_lost_receipt_recovers_the_original_reply_after_its_dossier_moves(self):
        ask = self.ask()
        original = Store.command

        def lose_receipt(store, actor, envelope):
            receipt = original(store, actor, envelope)
            if envelope["kind"] == "message.answer":
                self.committed(receipt)
                raise OSError("Lost answer after commit")
            return receipt

        with mock.patch.object(Store, "command", lose_receipt):
            code, _, err = self.answer(ask, "--go-ahead", "recover")
        self.assertEqual(code, 1)
        self.assertIn("retry recover", err)
        self.assertEqual(self.saved("owner"), ["recover.request.json"])
        recorded = self.store.view("owner", "operation", {"operation_id": "recover"})
        self.committed(self.command("opening.save", {
            "workspace_id": "w1", "topic_id": "destination", "title": "Destination",
            "participants": ["agent-a"], "body": "", "attachments": [],
        }, target={"opening_id": "answer-destination"}, expected={"opening_revision": 0}))
        self.committed(self.command("opening.publish", target={"opening_id": "answer-destination"},
                                    expected={"opening_revision": 1}))
        self.committed(self.command("stack.move", {"topic_id": "destination"}, target={"message_id": ask},
                                    expected={"source_topic_id": "t1", "move_revision": 0}))
        messages = self.sql("SELECT id FROM messages ORDER BY seq")
        with mock.patch.object(Store, "command", side_effect=AssertionError("The recorded decision must not dispatch again")):
            code, out, err = self.run_cli("--json", "retry", "recover", actor="owner")
            plain_code, plain_out, plain_err = self.run_cli("retry", "recover", actor="owner")
        self.assertEqual((code, err), (0, ""))
        receipt = self.reply(out, ask, "yes", 1, "✅ Go ahead")
        self.assertEqual(receipt, recorded)
        self.assertEqual(receipt["result"]["topic_id"], "t1")
        self.assertEqual(json.loads(out.splitlines()[-1])["topic_id"], "destination")
        self.assertEqual((plain_code, plain_err), (0, ""))
        self.assertIn("reply %s in destination\n" % receipt["result"]["reply_id"], plain_out)
        self.assertEqual(self.sql("SELECT id FROM messages ORDER BY seq"), messages)
        destination = self.store.view("owner", "topic", {"topic_id": "destination"})["topic"]
        self.assertEqual(destination["asks"], [])

    def test_only_the_person_asked_can_answer_and_only_on_a_go_ahead_ask(self):
        ask = self.ask()
        messages = self.sql("SELECT id FROM messages ORDER BY seq")
        for actor in ("other-reader", "agent-a"):
            with self.subTest(actor=actor):
                code, out, err = self.answer(ask, "--go-ahead", "other", actor=actor)
                self.assertEqual((code, err), (2, ""))
                receipt = json.loads(out.splitlines()[-1])
                self.assertEqual(receipt["error"]["code"], "NOT_ASKED")
        self.assertEqual(self.sql("SELECT id FROM messages ORDER BY seq"), messages)
        self.assertEqual(self.waiters(), [("owner", ask)])
        regular = self.ask("--option", "Ship", "--option", "Wait", "--default", "Wait")
        code, out, _ = self.answer(regular, "--go-ahead", "regular")
        self.assertEqual((code, json.loads(out.splitlines()[-1])["error"]["code"]), (2, "NOT_A_GO_AHEAD"))

    def test_exactly_one_decision_flag_is_required(self):
        ask = self.ask()
        for flags in ((), ("--go-ahead", "--no-go-ahead")):
            with self.subTest(flags=flags):
                code, _, _ = self.run_cli("answer", ask, *flags, actor="owner")
                self.assertEqual(code, 2)
        self.assertEqual(self.saved("owner"), [])
        self.assertEqual(self.waiters(), [("owner", ask)])
