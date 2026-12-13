from __future__ import annotations

import io
import json
from pathlib import Path
import unittest
from unittest import mock

from aim_next import cli, hosted_notice
from aim_next.profile import write_profile
from aim_next.store import Store
from reader_fixture import ReaderCase


class AgentPostingCarryCase(ReaderCase):
    """Current publication boundaries without synthetic root input defaults."""

    def post(self, actor, args, op=None):
        return self.store.command(actor, self.envelope(
            "message.post", {"topic_id": "t1"}, args, op=op))

    def public(self):
        return {table: self.sql("SELECT * FROM " + table) for table in
                ("messages", "message_acts", "deliveries", "ask_cover_links", "dossier_order")}

    def root(self):
        return self.opening["id"]

    def wait(self, root):
        return {"root_id": root, "cover_revision": 0, "questions": [{
            "actor_id": "owner", "text": "Proceed with this separate investigation?",
            "options": ["Proceed", "Hold"], "default": "Hold", "reason": None}]}

    def run_cli(self, *args, actor="agent-a", transcript=None):
        profile = Path(self.temp.name).resolve() / (actor + ".decision.json")
        if not profile.exists():
            write_profile(profile, self.path.resolve(), "test-instance", actor, binding=self.binding)
        stdout, stderr = io.StringIO(), io.StringIO()
        if transcript is not None:
            stdout = stderr = transcript
        code = cli.main(["--profile", str(profile), *args], stdin=io.BytesIO(), stdout=stdout, stderr=stderr)
        return code, stdout.getvalue(), stderr.getvalue()

    def test_an_ask_without_choices_tells_the_agent_before_posting(self):
        options = ("post", "t1", "--asks", "owner", "--no-go-ahead",
                   "--divergence-reason", "Separate fixture question")
        for body in ("Should we ship or wait?", "> Quoted text?\n\nWhat time?", "Please provide the order."):
            with self.subTest(body=body):
                code, output, _ = self.run_cli(*options, body, transcript=io.StringIO())
                self.assertEqual(code, 0, output)
                self.assertLess(output.index("This Ask has no buttons."), output.index("posted "))
                self.assertIn("--option TEXT and --default TEXT", output)
                message = next(line.split()[1] for line in output.splitlines() if line.startswith("posted "))
                self.assertEqual(self.source({"kind": "message", "id": message})["body"], body)

    def test_choice_advice_is_plain_only_and_preserves_explicit_wait(self):
        body = "Ship or wait?"
        command = ("reply", self.root(), "--asks", "owner", "--no-go-ahead", "--quote", "Opening")
        code, stdout, stderr = self.run_cli(*command, "--operation", "choice-hint", body)
        self.assertEqual(code, 0, stderr)
        self.assertIn("This Ask has no buttons.", stderr)
        message = stdout.split()[1]
        code, stdout, stderr = self.run_cli("--json", *command, "--operation", "choice-hint", body)
        self.assertEqual((code, stderr), (0, ""))
        self.assertNotIn("This Ask has no buttons.", stdout)
        receipt = next(record for record in map(json.loads, stdout.splitlines()) if record.get("status") == "committed")
        self.assertEqual(receipt["result"]["message_id"], message)
        cover = self.store.view("owner", "dossier_cover", {"message_id": self.root()})
        wait = self.wait(self.root())
        wait["cover_revision"] = cover["cover_revision"]
        code, stdout, stderr = self.run_cli(*command, "--ask-wait", json.dumps(wait), body)
        self.assertEqual(code, 0, stderr)
        self.assertNotIn("This Ask has no buttons.", stderr)
        stored = self.store.view("owner", "dossier_cover", {"message_id": self.root()})["cover"]["waiting"][-1]
        self.assertEqual((stored["options"], stored["default"]), (["Proceed", "Hold"], "Hold"))

        cover = self.store.view("owner", "dossier_cover", {"message_id": self.root()})
        wait["cover_revision"] = cover["cover_revision"]
        wait["questions"][0].update(options=[], default=None, reason="Free response.")
        code, _, stderr = self.run_cli(*command, "--ask-wait", json.dumps(wait), body)
        self.assertEqual(code, 0, stderr)
        self.assertIn("This Ask has no buttons.", stderr)
        stored = self.store.view("owner", "dossier_cover", {"message_id": self.root()})["cover"]["waiting"][-1]
        self.assertEqual((stored["options"], stored["default"], stored["reason"]), ([], None, "Free response."))

        wait["cover_revision"] = 0
        code, _, stderr = self.run_cli(*command, "--ask-wait", json.dumps(wait), body)
        self.assertEqual(code, 2)
        self.assertIn("REVISION_CONFLICT", stderr)
        self.assertIn("This Ask has no buttons.", stderr)

    def test_option_flags_publish_root_and_reply_with_the_current_cover(self):
        options = ("--asks", "owner", "--option", "Ship this build", "--option", "Wait 🪴", "--default", "Wait 🪴")
        command = ("post", "t1", "--divergence-reason", "A separate decision", *options)
        code, stdout, stderr = self.run_cli(*command, "Which build?")
        self.assertEqual(code, 0, stderr)
        root = stdout.split()[1]
        first = self.store.view("owner", "dossier_cover", {"message_id": root})
        self.assertGreater(first["cover_revision"], 0)
        command = ("reply", root, "--quote", "Which build?", *options, "--operation", "choice-flags")
        code, stdout, stderr = self.run_cli(*command, "Which build now?")
        self.assertEqual(code, 0, stderr)
        ask = stdout.split()[1]
        second = self.store.view("owner", "dossier_cover", {"message_id": root})
        for cover, message in [(first, root), (second, ask)]:
            row = next(row for row in cover["cover"]["waiting"] if row["ask_id"] == message)
            self.assertEqual((row["options"], row["default"]), (["Ship this build", "Wait 🪴"], "Wait 🪴"))
            self.assertNotIn("closes", row)
        question = self.source({"kind": "message", "id": ask}, "owner")["question"]
        self.assertNotIn("closes", question["choice_rows"][0])
        before_retry = self.public()
        self.assertEqual(self.run_cli(*command, "Which build now?")[1].split()[1], ask)
        changed = list(command)
        changed[changed.index("--default") + 1] = "Ship this build"
        code, _, stderr = self.run_cli(*changed, "Which build now?")
        self.assertEqual(code, 2)
        self.assertIn("OPERATION_PAYLOAD_MISMATCH", stderr)
        self.assertEqual(self.public(), before_retry)

    def test_option_flags_refuse_inapplicable_and_invalid_options(self):
        before = self.public()
        for flags in [
            ("--tells", "owner", "--option", "A"),
            ("--asks", "agent-b", "--option", "A"),
            ("--asks", "owner", "--go-ahead", "--option", "A"),
            ("--asks", "owner", "--ask-wait", "{}", "--option", "A"),
            ("--asks", "owner", "--option", "  "),
            ("--asks", "owner", *("--option", "A") * 5),
        ]:
            with self.subTest(flags=flags):
                code, _, stderr = self.run_cli("post", "t1", *flags, "Which build?")
                self.assertEqual(code, 2)
                self.assertIn("INVALID_ARGUMENT", stderr)
        self.assertEqual(self.public(), before)

    def test_closing_label_maps_to_a_stored_choice_for_post_and_reply(self):
        label = "Looks right · mArK dOnE"
        flags = ("--asks", "owner", "--option", "Keep open", "--option", label, "--default", "Keep open")
        code, stdout, stderr = self.run_cli("post", "t1", "--divergence-reason", "A separate decision",
                                            *flags, "--closes", label, "Does this look right?")
        self.assertEqual(code, 0, stderr)
        root = stdout.split()[1]
        first = self.store.view("owner", "dossier_cover", {"message_id": root})
        first_question = self.source({"kind": "message", "id": root}, "owner")["question"]
        reply = ("reply", root, "--quote", "Does this look right?", *flags, "--operation", "closing-choice")
        code, stdout, stderr = self.run_cli(*reply, "--closes", label, "Does the revision look right?")
        self.assertEqual(code, 0, stderr)
        message = stdout.split()[1]
        cover = self.store.view("owner", "dossier_cover", {"message_id": root})
        question = self.source({"kind": "message", "id": message}, "owner")["question"]
        for ask, snapshot, observed in ((root, first, first_question), (message, cover, question)):
            saved = json.loads(self.sql("SELECT value FROM ask_cover_links WHERE ask_id=?", (ask,))[0][0])
            self.assertEqual((saved["options"], saved["closes"]), (["Keep open", label], 1))
            wait = next(row for row in snapshot["cover"]["waiting"] if row["ask_id"] == ask)
            self.assertEqual(wait["closes"], 1)
            self.assertEqual(observed["choice_rows"][0]["closes"], 1)
        before_retry = self.public()
        self.assertEqual(self.run_cli(*reply, "--closes", label, "Does the revision look right?")[1].split()[1], message)
        code, _, stderr = self.run_cli(*reply, "Does the revision look right?")
        self.assertEqual(code, 2)
        self.assertIn("OPERATION_PAYLOAD_MISMATCH", stderr)
        self.assertEqual(self.public(), before_retry)

    def test_cli_rejects_an_ambiguous_or_inapplicable_closing_label(self):
        label = "Mark done"
        before = self.public()
        for flags in (
            ("--asks", "owner", "--option", label, "--closes", "mark done"),
            ("--asks", "owner", "--option", label, "--option", label, "--closes", label),
            ("--asks", "owner", "--option", label, "--closes", label, "--closes", label),
            ("--asks", "owner", "--go-ahead", "--option", label, "--closes", label),
            ("--asks", "owner", "--no-go-ahead", "--ask-wait", "{}", "--closes", label),
            ("--tells", "owner", "--option", label, "--closes", label),
        ):
            with self.subTest(flags=flags):
                code, _, stderr = self.run_cli("post", "t1", *flags, "Does this look right?")
                self.assertEqual(code, 2)
                self.assertIn("INVALID_ARGUMENT", stderr)
        self.assertEqual(self.public(), before)

    def test_core_rejects_invalid_closing_indices_and_labels_before_publication(self):
        wait = self.wait(self.root())
        question = wait["questions"][0]
        question["options"] = ["Proceed", "Mark done"]
        args = dict(body="Does this look right?", addressees=["owner"], intent="ask", go_ahead=False,
                    reply_to=self.root(), reply_without_quote="This synthetic Ask concerns the whole dossier.",
                    ask_wait=wait)
        before = self.public()
        for closes in (0, 2, -1, True, False, None, "1", 1.0, [1]):
            with self.subTest(closes=closes):
                question["closes"] = closes
                receipt = self.post("agent-a", args)
                self.rejected(receipt, "ASK_WAIT_REQUIRED")
                self.assertIn("The option that closes the dossier says Mark done", receipt["error"]["message"])
                self.assertFalse(receipt["recorded"])
        question["closes"] = 1
        self.rejected(self.post("agent-a", dict(args, go_ahead=True)), "ASK_WAIT_REQUIRED")
        self.assertEqual(self.public(), before)

    def test_fresh_asks_read_the_cover_after_attachment_upload(self):
        root = self.root()
        attachment = Path(self.temp.name) / "review.txt"
        attachment.write_text("A review to share.")
        publish = Store.publish_media
        for flags, options, default in [
            (("--no-go-ahead",), [], None),
            (("--option", "Ship", "--option", "Wait", "--default", "Wait"), ["Ship", "Wait"], "Wait"),
        ]:
            with self.subTest(options=options):
                cover = self.store.view("owner", "dossier_cover", {"message_id": root})
                updated = []
                stands = "Changed during upload for a button Ask." if options else "Changed during upload for a free-text Ask."

                def publish_after_cover_edit(store, actor, envelope, stream):
                    updated.append(self.committed(self.command("stack.cover", {"nature": "Tracking", "stands": stands},
                        target={"message_id": root}, expected={"cover_revision": cover["cover_revision"]})))
                    return publish(store, actor, envelope, stream)

                with mock.patch.object(Store, "publish_media", publish_after_cover_edit):
                    code, output, _ = self.run_cli("reply", root, "--quote", "Opening", "--asks", "owner",
                        "--attach", str(attachment), *flags, "When should we ship?", transcript=io.StringIO())
                self.assertEqual(len(updated), 1)
                self.assertGreater(updated[0]["cover_revision"], cover["cover_revision"])
                self.assertEqual(code, 0, output)
                if options:
                    self.assertNotIn("This Ask has no buttons.", output)
                else:
                    self.assertLess(output.index("attached "), output.index("This Ask has no buttons."))
                    self.assertLess(output.index("This Ask has no buttons."), output.index("posted "))
                message = next(line.split()[1] for line in output.splitlines() if line.startswith("posted "))
                source = self.source({"kind": "message", "id": message})
                self.assertEqual(source["attachments"][0]["name"], attachment.name)
                current = self.store.view("owner", "dossier_cover", {"message_id": root})
                self.assertEqual(current["cover"]["stands"], stands)
                question = next(row for row in current["cover"]["waiting"] if row["ask_id"] == message)
                self.assertEqual((question["options"], question["default"]), (options, default))

    def test_no_advisory_for_tells_human_asks_or_agent_only_asks(self):
        for actor, flag, receiver in [("agent-a", "--tells", "owner"),
                                      ("owner", "--asks", "agent-a"), ("agent-a", "--asks", "agent-b")]:
            with self.subTest(actor=actor, flag=flag, receiver=receiver):
                decision = ("--no-go-ahead",) if flag == "--asks" else ()
                code, stdout, stderr = self.run_cli("post", "t1", flag, receiver, *decision,
                    "--divergence-reason", "Separate fixture question", "Ship or wait?", actor=actor)
                self.assertEqual(code, 0, stderr)
                self.assertNotIn("This Ask has no buttons.", stdout + stderr)

    def test_target_ask_in_advises_only_plain_qualifying_published_asks(self):
        code, _, stderr = self.run_cli("target", "w1", "Initial target.")
        self.assertEqual(code, 0, stderr)
        body = "Ship or wait?"
        for name, as_json, choices in [("plain", False, []), ("structured", True, []),
                                        ("explicit", False, ["Ship", "Wait"])]:
            with self.subTest(name=name):
                topic_id = "target-" + name
                opening = {"opening_id": "opening-" + name}
                self.committed(self.command("opening.save", {
                    "workspace_id": "w1", "topic_id": topic_id, "title": topic_id,
                    "participants": ["agent-a"], "body": "", "attachments": [],
                }, target=opening, expected={"opening_revision": 0}))
                self.committed(self.command("opening.publish", {}, target=opening,
                                            expected={"opening_revision": 1}))
                wait = self.wait(None)
                wait["questions"][0].update(text=body, options=choices,
                    default=choices[0] if choices else None, reason=None if choices else "Free response.")
                code, stdout, stderr = self.run_cli(
                    *(("--json",) if as_json else ()),
                    "target", "w1", "--ask-in", topic_id, "--ask-wait", json.dumps(wait), body)
                self.assertEqual(code, 0, stderr)
                self.assertEqual("--ask-wait with options and a default" in stderr, name == "plain")
                self.assertNotIn("--ask-wait", stdout)
                if as_json:
                    receipt = next(row for row in map(json.loads, stdout.splitlines()) if row.get("status") == "committed")
                    ask = receipt["result"]["ask_message_id"]
                else:
                    self.assertIn("waits on the owner", stdout)
                    ask = self.sql("SELECT id FROM messages WHERE topic_id=? AND intent='ask'", (topic_id,))[0][0]
                cover = self.store.view("owner", "dossier_cover", {"message_id": ask})["cover"]
                stored = cover["waiting"][0]
                self.assertEqual({key: stored[key] for key in wait["questions"][0]}, wait["questions"][0])

    def test_shared_seat_instructions_name_choices_defaults_and_tells(self):
        instructions = hosted_notice.developer_instructions("agent-a", "/fixture/bin/aim-next", "/fixture/profile")
        self.assertIn("Decisions: ask with options and a default; FYIs are tells.", instructions)

    def test_hosted_and_cli_bound_agents_are_told_to_describe_item_numbers(self):
        rule = ("When writing to a person, give every pipeline item number a short description. "
                "Put lists of pipeline items in a table with columns for the number, what it does, and where it stands.")
        instructions = hosted_notice.developer_instructions("agent-a", "/fixture/bin/aim-next", "/fixture/profile")
        guide = (Path(__file__).resolve().parents[1] / "docs" / "agent-guide.md").read_text(encoding="utf-8")
        for source, text in (("hosted seat instructions", instructions), ("agent guide", guide)):
            with self.subTest(source=source):
                self.assertIn(rule, " ".join(text.split()))

    def test_agent_reply_missing_passage_refuses_without_side_effects(self):
        before = self.public()
        receipt = self.post("agent-a", {"body": "Answer", "reply_to": self.root()}, "missing-passage")
        self.rejected(receipt, "REPLY_PASSAGE_REQUIRED")
        self.assertEqual(self.public(), before)
        self.assertEqual(self.post("agent-a", {"body": "Answer", "reply_to": self.root()}, "missing-passage"), receipt)

    def test_agent_root_missing_reason_refuses_without_side_effects(self):
        before = self.public()
        receipt = self.post("agent-a", {"body": "Another subject"}, "missing-reason")
        self.rejected(receipt, "DIVERGENCE_REASON_REQUIRED")
        self.assertEqual(self.public(), before)
        self.assertEqual([r["root_id"] for r in receipt["error"]["details"]["candidates"]], [self.root()])

    def test_human_reply_without_passage_keeps_exact_writing(self):
        body = "  Human reply\n**unchanged** 🪴\n"
        mid = self.committed(self.post("owner", {"body": body, "reply_to": self.root()}))["message_id"]
        source = self.source({"kind": "message", "id": mid})
        self.assertEqual((source["body"], source["quotes"], source.get("reply_basis")), (body, [], None))

    def test_human_root_without_reason_keeps_exact_writing_and_no_cover(self):
        body = "  Human new subject\nunchanged\n"
        mid = self.committed(self.post("owner", {"body": body}))["message_id"]
        self.assertEqual(self.sql("SELECT body,reply_to FROM messages WHERE id=?", (mid,)), [(body, None)])
        self.assertEqual(self.sql("SELECT value FROM message_acts WHERE message_id=? AND kind='cover'", (mid,)), [])

    def test_new_agent_root_ask_keeps_reason_and_wait_in_one_atomic_send(self):
        args = {"body": "A separate question", "divergence_reason": "A different investigation",
                "addressees": ["owner"], "intent": "ask", "go_ahead": False, "ask_wait": self.wait(None)}
        first = self.post("agent-a", args, "root-question")
        mid = self.committed(first)["message_id"]
        cover = self.store.view("owner", "dossier_cover", {"message_id": mid})
        self.assertEqual(cover["cover"]["stands"], args["divergence_reason"])
        self.assertEqual(cover["cover"]["waiting"][0]["ask_id"], mid)
        self.assertEqual(cover["cover"]["waiting"][0]["default"], "Hold")
        history = self.sql("SELECT revision,value FROM message_acts WHERE message_id=? AND kind='cover' ORDER BY revision", (mid,))
        self.assertEqual([r[0] for r in history], [1, 2])
        self.assertEqual(json.loads(history[0][1])["waiting"], [])
        before = self.public()
        self.assertEqual(self.post("agent-a", args, "root-question"), first)
        self.assertEqual(self.public(), before)

    def test_agent_reply_ask_keeps_selected_passage_and_current_wait_contract(self):
        args = {"body": "Question about the opening", "reply_to": self.root(),
                "reply_passage": {"source": {"kind": "message", "id": self.root(), "revision": 1}, "start": 0, "end": 7},
                "addressees": ["owner"], "intent": "ask", "go_ahead": False, "ask_wait": self.wait(self.root())}
        first = self.post("agent-a", args, "quoted-question")
        mid = self.committed(first)["message_id"]
        source = self.source({"kind": "message", "id": mid})
        self.assertEqual(source["body"], "> Opening\n\nQuestion about the opening")
        self.assertEqual(source["reply_basis"]["excerpt"], "Opening")
        cover = self.store.view("owner", "dossier_cover", {"message_id": self.root()})["cover"]
        self.assertEqual(cover["waiting"][0]["ask_id"], mid)
        self.assertEqual(cover["waiting"][0]["default"], "Hold")
        self.assertEqual(self.post("agent-a", args, "quoted-question"), first)


def load_tests(loader, tests, pattern):
    return unittest.TestSuite(AgentPostingCarryCase(name) for name in loader.getTestCaseNames(AgentPostingCarryCase)
                              if name in AgentPostingCarryCase.__dict__)
