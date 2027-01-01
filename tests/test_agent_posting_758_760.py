from __future__ import annotations

import io
import json
import shlex
from pathlib import Path
import unittest
from unittest import mock

from aim_next import cli, hosted_notice, invite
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

    def run_cli(self, *args, actor="agent-a", transcript=None, stdin=b""):
        profile = Path(self.temp.name).resolve() / (actor + ".decision.json")
        if not profile.exists():
            write_profile(profile, self.path.resolve(), "test-instance", actor, binding=self.binding)
        stdout, stderr = io.StringIO(), io.StringIO()
        if transcript is not None:
            stdout = stderr = transcript
        code = cli.main(["--profile", str(profile), *args], stdin=io.BytesIO(stdin), stdout=stdout, stderr=stderr)
        return code, stdout.getvalue(), stderr.getvalue()

    def test_mention_guard_refuses_before_upload_and_the_corrected_reply_addresses_both_agents(self):
        self.participation("outsider", True)
        body = "For @outsider, could you check the notes?"
        command = ("reply", self.root(), "--quote", "Opening", "--asks", "agent-b", "--no-go-ahead")
        before = self.public(), self.sql("SELECT * FROM operations")
        attachment = Path(self.temp.name) / "notes.txt"
        attachment.write_text("Test notes")
        with mock.patch.object(Store, "publish_media") as upload:
            code, output, advice = self.run_cli(*command, "--attach", str(attachment), body)
        self.assertEqual((code, output), (2, ""))
        upload.assert_not_called()
        self.assertEqual((self.public(), self.sql("SELECT * FROM operations")), before)
        self.assertIn("UNADDRESSED_MENTION", advice)
        self.assertIn("--mentions-only NAME,...", advice)
        example = next(line for line in advice.splitlines() if line.startswith("aim-next "))
        output, error = io.StringIO(), io.StringIO()
        code = cli.main(["--json", *shlex.split(example)[1:]], stdin=io.BytesIO(body.encode()),
                        stdout=output, stderr=error)
        self.assertEqual(code, 0, error.getvalue())
        receipt = next(result for result in map(json.loads, output.getvalue().splitlines())
                       if result.get("kind") == "message.post")
        sent = self.source({"kind": "message", "id": receipt["result"]["message_id"]})
        self.assertEqual(sent["addressees"], ["agent-b", "outsider"])
        self.assertEqual(sent["quotes"][0]["excerpt"], "Opening")

    def test_mention_only_override_keeps_recipients_explicit_in_an_outcome_member_post(self):
        body = "For @owner, as context. The result is ready."
        post = ("post", "t1", "--divergence-reason", "Test the send guard", "--tells", "agent-b")
        code, stdout, error = self.run_cli("--json", *post, "--operation", "mention-refusal", body)
        self.assertEqual((code, error), (2, ""))
        refused = json.loads(stdout)
        self.assertFalse(refused["recorded"])
        self.assertEqual(refused["error"]["code"], "UNADDRESSED_MENTION")
        self.assertIn("--tells agent-b,owner", refused["error"]["message"])
        self.assertFalse((Path(self.temp.name) / "agent-a.outbox" / "mention-refusal.request.json").exists())
        code, output, error = self.run_cli(*post, "--mentions-only", "owner", body)
        self.assertEqual(code, 0, error)
        sent = self.source({"kind": "message", "id": output.split()[1]})
        self.assertEqual(sent["addressees"], ["agent-b"])
        self.assertEqual(sent["body"], body)

    def test_mention_scan_ignores_quotes_code_email_self_and_unknown_names(self):
        body = ("For @agent-a, document `@owner` and user@owner. Unknown @new-handle.\n"
                "> @owner in a quote\n\n"
                "```text\n@owner in code\n```\n\n"
                "~~~\n@owner in tilde code\n~~~")
        reply = ("reply", self.root(), "--quote", "Opening", "--tells", "agent-b")
        code, output, error = self.run_cli(*reply, body)
        self.assertEqual(code, 0, error)
        self.assertTrue(self.source({"kind": "message", "id": output.split()[1]})["body"].endswith(body))

    def test_known_actor_without_a_reply_path_is_explained_and_can_be_a_reference(self):
        body = "@outsider has an example we can use."
        reply = ("reply", self.root(), "--quote", "Opening", "--tells", "agent-b")
        code, _, error = self.run_cli(*reply, body)
        self.assertEqual(code, 2)
        self.assertIn("@outsider cannot be reached in this topic.", error)
        self.assertIn("--tells agent-b --mentions-only outsider", error)
        code, output, error = self.run_cli(*reply, "--mentions-only", "outsider", body)
        self.assertEqual(code, 0, error)
        self.assertEqual(self.source({"kind": "message", "id": output.split()[1]})["addressees"], ["agent-b"])

    def test_corrected_ask_to_a_person_preserves_the_binding_and_prompts_for_choices(self):
        body = "Could @owner review the notes?"
        reply = ("reply", self.root(), "--without-quote=--generated", "--asks", "agent-b", "--no-go-ahead")
        code, _, advice = self.run_cli(*reply, body)
        self.assertEqual(code, 2)
        self.assertIn("Fill in the two --option values", advice)
        example = next(line for line in advice.splitlines() if line.startswith("aim-next "))
        self.assertIn("--asks agent-b,owner", example)
        self.assertIn("--without-quote=--generated", example)
        suggested = example.replace("--option '' --option '' --default ''",
                                    "--option Review --option Wait --default Wait")
        output, error = io.StringIO(), io.StringIO()
        code = cli.main(shlex.split(suggested)[1:], stdin=io.BytesIO(body.encode()), stdout=output, stderr=error)
        self.assertEqual(code, 0, error.getvalue())
        sent = self.source({"kind": "message", "id": output.getvalue().split()[1]})
        self.assertEqual(sent["addressees"], ["agent-b", "owner"])

    def test_markdown_after_a_leading_mention_does_not_hide_the_name(self):
        reply = ("reply", self.root(), "--quote", "Opening", "--tells", "agent-b")
        code, _, advice = self.run_cli(*reply, "@owner > The notes are ready.")
        self.assertEqual(code, 2)
        self.assertIn("--tells agent-b,owner", advice)

    def test_adding_a_person_to_a_decision_like_tell_explains_the_intent_choice(self):
        reply = ("reply", self.root(), "--quote", "Opening", "--tells", "agent-b")
        code, _, advice = self.run_cli(*reply, "@owner, it is your call.")
        self.assertEqual(code, 2)
        self.assertIn("UNADDRESSED_MENTION", advice)
        self.assertIn("Use --decide for a decision, or add --no-decision REASON", advice)

    def test_multiline_mention_advice_preserves_argument_bytes(self):
        self.assertEqual(cli._advice_arg("One\nTwo'\x80"), "$'One\\012Two\\'\\302\\200'")

    def test_topic_name_can_match_when_an_outside_actor_uses_the_same_name(self):
        import sqlite3
        with sqlite3.connect(self.path) as db:
            db.execute("UPDATE actors SET name='Reviewer' WHERE id IN ('agent-b','outsider')")
        reply = ("reply", self.root(), "--quote", "Opening", "--tells", "owner")
        code, _, advice = self.run_cli(*reply, "This is for @Reviewer.")
        self.assertEqual(code, 2)
        self.assertIn("--tells owner,agent-b", advice)
        self.assertNotIn("@outsider", advice)

    def test_saved_send_with_an_unaddressed_mention_replays_at_the_original_identity(self):
        command = ("reply", self.root(), "--quote", "Opening", "--tells", "agent-b", "--operation", "before-mentions")
        body = "We used @owner's notes. The example is @owner."
        with mock.patch.object(cli.Agent, "check_post_mentions"):
            code, output, error = self.run_cli(*command, body)
        self.assertEqual(code, 0, error)
        message = output.split()[1]
        before = self.public(), self.sql("SELECT * FROM operations")
        for invoke in ((*command, body), ("retry", "before-mentions")):
            code, output, error = self.run_cli("--json", *invoke)
            self.assertEqual(code, 0, error)
            self.assertEqual(json.loads(output.splitlines()[-1])["result"]["message_id"], message)
        self.assertEqual((self.public(), self.sql("SELECT * FROM operations")), before)

    def test_first_ask_records_the_refusal_without_an_upload_and_the_example_sends_once(self):
        body = "What should we send first?"
        root = self.root()
        before = self.public()
        operations = self.sql("SELECT * FROM operations")
        attachment = Path(self.temp.name) / "review.txt"
        attachment.write_text("A review to share.")
        command = ("reply", root, "--asks", "owner", "--quote", "Opening")
        with mock.patch.object(Store, "publish_media") as upload:
            code, output, advice = self.run_cli(*command, "--attach", str(attachment), body)
        self.assertEqual((code, output), (2, ""))
        upload.assert_not_called()
        self.assertEqual(self.public(), before)
        self.assertEqual(len(self.sql("SELECT * FROM operations")), len(operations) + 1)
        self.assertIn("CHOICES_NEEDED", advice)
        self.assertIn("Give owner something to press.", advice)
        lines = advice.splitlines()
        example = next(line for line in lines if line.startswith("aim-next reply "))
        self.assertEqual(shlex.split(example), [
            "aim-next", "reply", root, "--quote", "PASSAGE", "--asks", "owner",
            "--option", "", "--option", "", "--default", "I'll wait.", "-",
        ])
        other = lines.index("The person can always press Other… and write their own answer.")
        self.assertLess(lines.index(example), other)
        self.assertLess(other, lines.index("Use --go-ahead for permission to act."))
        self.assertIn("Leave the choice to the person.", advice)
        self.assertIn('If you\'ll wait, say "I\'ll wait."', advice)
        self.assertIn("Send each as its own reply with its own --exchange label.", advice)
        filled = example.replace("PASSAGE", "Opening").replace("--option ''", "--option Summary", 1)
        filled = filled.replace("--option ''", "--option Report")
        stdout, stderr = io.StringIO(), io.StringIO()
        profile = Path(self.temp.name).resolve() / "agent-a.decision.json"
        code = cli.main(["--profile", str(profile), *shlex.split(filled)[1:]],
                        stdin=io.BytesIO(body.encode()), stdout=stdout, stderr=stderr)
        self.assertEqual(code, 0, stderr.getvalue())
        message = stdout.getvalue().split()[1]
        source = self.source({"kind": "message", "id": message})
        self.assertTrue(source["body"].endswith(body))
        self.assertEqual(source["quotes"][0]["excerpt"], "Opening")
        self.assertEqual(source["question"]["choice_rows"][0]["default"], "I'll wait.")
        self.assertEqual(len(self.public()["messages"]), len(before["messages"]) + 1)

    def test_refused_attachment_sends_replay_through_the_saved_operation(self):
        root = self.root()
        attachment = Path(self.temp.name) / "review.txt"
        attachment.write_text("A review to share.")
        before = self.public()
        for flag, error in (("--tells", "QUESTION_IN_TELL"), ("--asks", "CHOICES_NEEDED")):
            with self.subTest(flag=flag), mock.patch.object(Store, "publish_media") as upload:
                send = ("--json", "reply", root, "--quote", "Opening", flag, "owner", "--attach", str(attachment))
                code, stdout, _ = self.run_cli(*send, "--operation", "with-file", "Could you review this?")
                self.assertEqual(code, 2, stdout)
                refused = json.loads(stdout.splitlines()[-1])
                self.rejected(refused, "INVALID_ARGUMENT")
                self.assertFalse(refused["recorded"])
                code, stdout, _ = self.run_cli(*send, "Could you review this?")
                self.assertEqual(code, 2, stdout)
                receipt = json.loads(stdout.splitlines()[-1])
                self.rejected(receipt, error)
                self.assertTrue(receipt["recorded"])
                code, stdout, _ = self.run_cli("--json", "retry", receipt["operation_id"])
                self.assertEqual(code, 2, stdout)
                self.assertEqual(json.loads(stdout.splitlines()[-1]), receipt)
                upload.assert_not_called()
        self.assertEqual(self.public(), before)

    def test_root_ask_example_preserves_the_reason_for_a_new_subject(self):
        code, _, advice = self.run_cli("post", "t1", "--asks", "owner",
            "--divergence-reason", "A separate fixture", "What format?")
        self.assertEqual(code, 2)
        example = next(line for line in advice.splitlines() if line.startswith("aim-next post "))
        self.assertIn("--divergence-reason 'A separate fixture'", example)
        filled = example.replace("--option ''", "--option PDF", 1)
        filled = filled.replace("--option ''", "--option Text")
        code, stdout, stderr = self.run_cli(*shlex.split(filled)[1:-1], "What format?")
        self.assertEqual(code, 0, stderr)
        cover = self.store.view("owner", "dossier_cover", {"message_id": stdout.split()[1]})["cover"]
        self.assertEqual(cover["stands"], "A separate fixture")

    def test_multiple_authored_questions_are_counted_and_choices_can_still_send(self):
        root = self.root()
        command = ("reply", root, "--asks", "owner", "--quote", "Opening")
        bodies = [
            "What time?\nWhat date?\nWho will attend?\n\n> Quoted question?\n\n~~~\nCode?\n~~~",
            "1. Confirm the time\n2. Confirm the date\n3. Confirm who will attend",
        ]
        for body in bodies:
            with self.subTest(body=body):
                code, output, advice = self.run_cli(*command, "--no-go-ahead", body)
                self.assertEqual((code, output), (2, ""))
                self.assertIn("CHOICES_NEEDED", advice)
                self.assertLess(advice.index("Give owner"), advice.index("3 questions or numbered items"))
                self.assertLess(advice.index("3 questions or numbered items"), advice.index("aim-next reply"))
                code, stdout, stderr = self.run_cli("--json", *command, "--option", "Ship",
                    "--option", "Wait", "--default", "Wait", body)
                self.assertEqual(code, 0, stderr)
                self.assertIn("3 questions or numbered items", stderr)
                self.assertEqual(json.loads(stdout.splitlines()[-1])["status"], "committed")

    def test_open_answer_records_and_replays_the_refusal(self):
        root = self.root()
        command = ("reply", root, "--asks", "owner", "--quote", "Opening", "--operation", "open-answer")
        reason = "Only you know the project name."
        body = "What is the project name?"
        before = self.public()
        receipts = []
        for _ in range(2):
            code, stdout, _ = self.run_cli("--json", *command, "--open-answer", reason, body)
            self.assertEqual(code, 2, stdout)
            receipt = json.loads(stdout.splitlines()[-1])
            self.rejected(receipt, "CHOICES_NEEDED")
            self.assertTrue(receipt["recorded"])
            receipts.append(receipt)
        self.assertEqual(receipts[0], receipts[1])
        self.assertEqual(self.public(), before)
        code, _, stderr = self.run_cli(*command, "--open-answer", "A different reason.", body)
        self.assertEqual(code, 2)
        self.assertIn("OPERATION_PAYLOAD_MISMATCH", stderr)

    def test_go_ahead_refuses_multiple_authored_questions(self):
        command = ("reply", self.root(), "--asks", "owner", "--quote", "Opening", "--go-ahead")
        before = self.public(), self.sql("SELECT * FROM operations")
        attachment = Path(self.temp.name) / "review.txt"
        attachment.write_text("A review to share.")
        for body in ("Which week?\nWhich colour?", "1. Confirm the week\n2. Confirm the colour"):
            with self.subTest(body=body), mock.patch.object(Store, "publish_media") as upload:
                code, _, advice = self.run_cli(*command, "--attach", str(attachment), body)
                self.assertEqual(code, 2)
                self.assertIn("CHOICES_NEEDED", advice)
                self.assertIn("2 questions or numbered items", advice)
                upload.assert_not_called()
        self.assertEqual((self.public(), self.sql("SELECT * FROM operations")), before)
        code, _, stderr = self.run_cli(*command, "Which week?\n\n> Quoted question?\n\n~~~\nCode?\n~~~")
        self.assertEqual(code, 0, stderr)

    def test_unknown_ask_recipients_are_explained_before_a_mode_is_required(self):
        before = self.public(), self.sql("SELECT * FROM operations")
        for recipients in ("week,colour,scope", "owner,week,colour,scope"):
            with self.subTest(recipients=recipients):
                code, _, advice = self.run_cli("reply", self.root(), "--asks", recipients,
                                               "--quote", "Opening", "Which week?")
                self.assertEqual(code, 2)
                self.assertIn("INVALID_RECIPIENT", advice)
                self.assertIn("--asks takes person or agent IDs", advice)
                self.assertIn("week, colour, scope", advice)
                self.assertNotIn("GO_AHEAD_REQUIRED", advice)
        for malformed in ("x" * 201, "week\tcolour"):
            with self.subTest(length=len(malformed)):
                code, _, advice = self.run_cli("reply", self.root(), "--asks", malformed,
                                              "--quote", "Opening", "Which week?")
                self.assertEqual(code, 2)
                self.assertIn("INVALID_RECIPIENT", advice)
                self.assertIn("--asks takes person or agent IDs", advice)
        code, _, advice = self.run_cli("reply", self.root(), "--decide", "unknown",
                                     "--option", "A", "--option", "B", "--default", "I'll wait.",
                                     "--quote", "Opening", "Which week?")
        self.assertEqual(code, 2)
        self.assertIn("INVALID_RECIPIENT: --decide takes person IDs.", advice)
        self.assertNotIn("--asks", advice)
        self.assertEqual((self.public(), self.sql("SELECT * FROM operations")), before)

    def test_cli_reports_only_the_unanswered_ask_it_replaces_on_send_and_retry(self):
        root = self.root()
        command = ("reply", root, "--asks", "owner", "--go-ahead", "--quote", "Opening")
        code, stdout, stderr = self.run_cli(*command, "--exchange", "Crew  week", "May I book the first week?")
        self.assertEqual(code, 0, stderr)
        first = stdout.split()[1]
        seq = self.source({"kind": "message", "id": first})["seq"]
        code, stdout, stderr = self.run_cli(*command, "--exchange", "paint-color", "May I buy red paint?")
        self.assertEqual(code, 0, stderr)
        self.assertNotIn("Replaced unanswered Ask", stdout)
        replacement = ("post", "t1", "--reply-to", root, *command[2:], "--exchange", "crew week",
                       "--operation", "replace-crew-week", "May I book the second week?")
        code, stdout, stderr = self.run_cli(*replacement)
        self.assertEqual(code, 0, stderr)
        second = stdout.split()[1]
        self.assertIn(f"Replaced unanswered Ask #{seq} {first} (exchange: Crew  week).", stdout)
        before = self.public()
        code, stdout, stderr = self.run_cli("--json", *replacement)
        self.assertEqual((code, stderr), (0, ""))
        result = json.loads(stdout.splitlines()[-1])["result"]
        self.assertEqual(result["message_id"], second)
        self.assertEqual(result["replaced_questions"], [{"message_id": first, "seq": seq, "label": "Crew  week"}])
        self.assertEqual(self.public(), before)
        answer = self.committed(self.command("message.answer", {"answer": "yes"}, target={"message_id": second},
                                             expected={"answer_revision": 0}))
        reply = self.source({"kind": "message", "id": answer["reply_id"]}, actor="agent-a")
        self.committed(self.command("topic.read_through", {"seq": reply["seq"]}, target={"topic_id": "t1"},
                                    actor="agent-a"))
        code, stdout, stderr = self.run_cli(*command, "--exchange", "crew week", "May I book the third week?")
        self.assertEqual(code, 0, stderr)
        self.assertNotIn("Replaced unanswered Ask", stdout)

    def test_raw_open_answers_are_refused_and_recorded_legacy_waits_still_replay(self):
        root = self.root()
        body = "What is the project code?"
        command = ("reply", root, "--asks", "owner", "--quote", "Opening")
        wait = self.wait(root)
        question = wait["questions"][0]
        automatic_reason = "No choices or default were supplied; waiting for your response."
        question.update(text=body, options=[], default=None, reason=automatic_reason)
        raw = {"body": body, "addressees": ["owner"], "intent": "ask", "reply_to": root,
               "reply_without_quote": "A fixture reply.", "go_ahead": False, "ask_wait": wait}
        before = self.public()
        for default, reason in [(None, automatic_reason),
                                ("Wait", "No choices were supplied; waiting for your response.")]:
            with self.subTest(reason=reason):
                question.update(default=default, reason=reason)
                receipt = self.post("agent-a", raw)
                self.rejected(receipt, "CHOICES_NEEDED")
                self.assertTrue(receipt["recorded"])
        question.update(default=None, reason=automatic_reason)
        code, _, stderr = self.run_cli(*command, "--ask-wait", json.dumps(wait), body)
        self.assertEqual(code, 2)
        self.assertIn("CHOICES_NEEDED", stderr)
        self.assertEqual(self.public(), before)

        wait["questions"].append(dict(question, options=["Report", "Wait"], default="Wait", reason=None))
        attachment = Path(self.temp.name) / "review.txt"
        attachment.write_text("A file that must never be uploaded.")
        with mock.patch.object(Store, "publish_media") as upload:
            code, _, stderr = self.run_cli(*command, "--ask-wait", json.dumps(wait), "--attach", str(attachment), body)
        self.assertEqual(code, 2)
        self.assertIn("CHOICES_NEEDED", stderr)
        upload.assert_not_called()
        wait["questions"].pop()
        self.assertEqual(self.public(), before)

        legacy = (*command, "--no-go-ahead", "--operation", "old-ask")
        # Record the same request a pre-upgrade CLI produced.
        with mock.patch.object(Store, "_check_ask_wait", return_value=(root, [dict(question)])):
            code, stdout, stderr = self.run_cli(*legacy, "--ask-wait", json.dumps(wait), body)
        self.assertEqual(code, 0, stderr)
        old_message = stdout.split()[1]
        code, stdout, stderr = self.run_cli(*legacy, body)
        self.assertEqual(code, 0, stderr)
        self.assertEqual(stdout.split()[1], old_message)

        cover = self.store.view("owner", "dossier_cover", {"message_id": root})
        wait["cover_revision"] = cover["cover_revision"]
        question["reason"] = "The project code is only in your records."
        actual = (*command, "--ask-wait", json.dumps(wait), "--operation", "explicit-raw", body)
        for _ in range(2):
            code, stdout, stderr = self.run_cli(*actual)
            self.assertEqual(code, 2, stdout)
            self.assertIn("CHOICES_NEEDED", stderr)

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
            (("--go-ahead",), [], None),
            (("--option", "Ship", "--option", "Wait", "--default", "Wait"), ["Ship", "Wait"], "Wait"),
        ]:
            with self.subTest(options=options):
                cover = self.store.view("owner", "dossier_cover", {"message_id": root})
                updated = []
                stands = "Changed during upload for a button Ask." if options else "Changed during upload for a permission Ask."

                def publish_after_cover_edit(store, actor, envelope, stream):
                    updated.append(self.committed(self.command("stack.cover", {"nature": "Tracking", "stands": stands},
                        target={"message_id": root}, expected={"cover_revision": cover["cover_revision"]})))
                    return publish(store, actor, envelope, stream)

                with mock.patch.object(Store, "publish_media", publish_after_cover_edit):
                    code, output, _ = self.run_cli("reply", root, "--quote", "Opening", "--asks", "owner",
                        "--attach", str(attachment), *flags, "May I ship this?", transcript=io.StringIO())
                self.assertEqual(len(updated), 1)
                self.assertGreater(updated[0]["cover_revision"], cover["cover_revision"])
                self.assertEqual(code, 0, output)
                self.assertLess(output.index("attached "), output.index("posted "))
                message = next(line.split()[1] for line in output.splitlines() if line.startswith("posted "))
                source = self.source({"kind": "message", "id": message})
                self.assertEqual(source["attachments"][0]["name"], attachment.name)
                current = self.store.view("owner", "dossier_cover", {"message_id": root})
                self.assertEqual(current["cover"]["stands"], stands)
                question = next(row for row in current["cover"]["waiting"] if row["ask_id"] == message)
                self.assertEqual((question["options"], question["default"]), (options, default))

    def test_human_ask_opening_counts_authored_question_only(self):
        for body, clean in [
                ("> Is this ready?\n\nPlease decide.", False),
                ("> Context.\n\n**Should Dr. Lee ship?** A check passed.", True),
                ("> Context.\n\n**@owner** May I ship?", False),
                ("@[owner]\nMay I ship?", False),
                ("Can I use the [report](https://example.org/" + "a" * 2000 + ")?", True),
                ("[" + "é" * 119 + "?](https://example.org/?)", True),
                ("[" + "é" * 120 + "?](https://example.org/?)", False),
                ("I chose A. Should I proceed?", False),
                ("Check [the report](https://example.org/?)", False),
                ("Use `ready?` as the label.", False),
                ("?", False)]:
            with self.subTest(body=body):
                self.assertEqual(cli._short_ask_opening(body), clean)

    def test_human_ask_question_first_boundary_and_leading_name(self):
        command = ("post", "t1", "--divergence-reason", "A separate decision",
                   "--asks", "owner", "--option", "Ship", "--option", "Wait", "--default", "Wait")
        for body, warn in [
                ("**" + "é" * 119 + "?** More detail.", False),
                ("é" * 120 + "?", True),
                ("Please decide.", True),
                ("Ready. May I ship?", True),
                ("@owner May I ship?", True),
                ("**May I ship?** The checks passed.", False)]:
            with self.subTest(body=body):
                code, output, advice = self.run_cli(*command, body)
                self.assertEqual(code, 0, advice)
                sent = self.source({"kind": "message", "id": output.split()[1]})
                self.assertEqual(sent["body"], body)
                self.assertNotIn("120 characters", output)
                self.assertEqual("120 characters" in advice, warn, advice)

    def test_human_ask_advice_matches_guides_and_preserves_json_and_replay(self):
        body = "@owner **May I ship?**"
        command = ("--json", "reply", self.root(), "--quote", "Opening", "--asks", "owner,agent-b",
                   "--option", "Ship", "--option", "Wait", "--default", "Wait", "--operation", "ask-advice", body)
        code, output, advice = self.run_cli(*command)
        self.assertEqual(code, 0, output)
        receipt = next(row for row in map(json.loads, output.splitlines()) if row.get("kind") == "message.post")
        sent = self.source({"kind": "message", "id": receipt["result"]["message_id"]})
        self.assertEqual(sent["addressees"], ["owner", "agent-b"])
        self.assertTrue(sent["body"].endswith(body))
        self.assertEqual(sent["quotes"][0]["excerpt"], "Opening")
        self.assertNotIn("120 characters", output)
        rules = """1. The first sentence of an Ask is the question itself, ending in "?", in 120 characters or fewer.
2. Then at most three short facts, one per choice where that helps.
3. No "@name" at the start, since the card already says who's asked."""
        self.assertEqual(advice.count(rules), 1, advice)
        docs = Path(cli.__file__).resolve().parents[1] / "docs"
        for guide in [docs / "agent-guide.md", *(docs / "seats").glob("*.md")]:
            self.assertIn(rules, guide.read_text(), guide)
        before = self.public()
        for retry in [command, ("--json", "retry", "ask-advice")]:
            code, output, advice = self.run_cli(*retry)
            self.assertEqual(code, 0, output)
            self.assertNotIn("120 characters", output + advice)
            self.assertEqual(self.public(), before)

    def test_human_ask_checks_the_visible_link_label_before_looking_for_a_question(self):
        command = ("reply", self.root(), "--quote", "Opening", "--exchange", "Check links",
                   "--asks", "owner", "--option", "Ship", "--option", "Wait", "--default", "Wait")
        for body, warn in [
                ("[Checks passed.](https://example.org) May I ship?", True),
                ("[@owner](https://example.org) May I ship?", True),
                ("Can I share [this](https://example.org/?) today?", False),
                ("[Can I share this?](https://example.org/a(b)) The check passed.", False),
                ("[Check](https://example.org/?) [this](<https://example.org/?>).", True)]:
            with self.subTest(body=body):
                code, output, advice = self.run_cli(*command, body)
                self.assertEqual(code, 0, advice)
                self.assertTrue(self.source({"kind": "message", "id": output.split()[1]})["body"].endswith(body))
                self.assertEqual("120 characters" in advice, warn)

    def test_human_ask_advice_is_independent_of_decision_extraction(self):
        command = ("reply", self.root(), "--quote", "Opening")
        choices = ("--option", "Ship", "--option", "Wait", "--default", "Wait")
        late = "I chose A. Should I proceed?"
        linked = "Can I send the [report](https://example.org/" + "a" * 2000 + ")?"
        for body, warn in [(late, True), (linked, False)]:
            with self.subTest(body=body[:22]):
                code, output, advice = self.run_cli(*command, "--asks", "owner", *choices, body)
                self.assertEqual(code, 0, advice)
                self.assertTrue(self.source({"kind": "message", "id": output.split()[1]})["body"].endswith(body))
                self.assertEqual("120 characters" in advice, warn)
        # A saved decision uses literal text, including its URL, and the existing wait limit.
        self.assertEqual(cli._first_decision_question(late), late)
        self.assertIsNone(cli._first_decision_question(linked))
        code, _, advice = self.run_cli(*command, "--decide", "owner", *choices, linked)
        self.assertEqual(code, 2)
        self.assertIn("DECISION_QUESTION_REQUIRED", advice)
        self.assertNotIn("120 characters", advice)

    def test_human_ask_go_ahead_still_posts_twice_with_advice(self):
        command = ("reply", self.root(), "--quote", "Opening", "--asks", "owner", "--go-ahead")
        ids = set()
        for body in ("Please approve the release.", "Ready. May I ship?"):
            code, output, advice = self.run_cli(*command, body)
            self.assertEqual(code, 0, advice)
            self.assertEqual(advice.count("120 characters"), 1)
            ids.add(output.split()[1])
        self.assertEqual(len(ids), 2)

    def test_human_ask_decide_only_advises_after_a_successful_send(self):
        command = ("reply", self.root(), "--quote", "Opening", "--decide", "owner",
                   "--option", "Ship", "--option", "Wait", "--default", "Wait")
        code, _, advice = self.run_cli(*command, "Please decide.")
        self.assertEqual(code, 2)
        self.assertIn("DECISION_QUESTION_REQUIRED", advice)
        self.assertNotIn("120 characters", advice)
        for body, warn in [("**The checks passed.** May I ship?", True), ("**May I ship?**", False)]:
            code, output, advice = self.run_cli(*command, body)
            self.assertEqual(code, 0, advice)
            self.assertEqual("120 characters" in advice, warn, advice)
            self.assertTrue(self.source({"kind": "message", "id": output.split()[1]})["body"].endswith(body))

    def test_no_advisory_for_tells_human_asks_or_agent_only_asks(self):
        for actor, flag, receiver in [("agent-a", "--tells", "owner"),
                                      ("owner", "--asks", "agent-a"), ("agent-a", "--asks", "agent-b")]:
            with self.subTest(actor=actor, flag=flag, receiver=receiver):
                decision = ("--no-go-ahead",) if flag == "--asks" else ()
                body = "The release is ready." if flag == "--tells" else "Ship or wait?"
                code, stdout, stderr = self.run_cli("post", "t1", flag, receiver, *decision,
                    "--divergence-reason", "Separate fixture question", body, actor=actor)
                self.assertEqual(code, 0, stderr)
                self.assertNotIn("CHOICES_NEEDED", stdout + stderr)
                code, stdout, stderr = self.run_cli("post", "t1", flag, receiver, *decision,
                    "--divergence-reason", "Separate fixture request", "Please review.", actor=actor)
                self.assertEqual(code, 0, stderr)
                self.assertNotIn("120 characters", stdout + stderr)

    def test_target_ask_in_requires_choices_before_publication(self):
        code, _, stderr = self.run_cli("target", "w1", "Initial target.")
        self.assertEqual(code, 0, stderr)
        body = "Ship or wait?"
        for as_json, choices in ((False, []), (True, []), (False, ["Ship", "Wait"]), (True, ["Ship", "Wait"])):
            name = ("json" if as_json else "plain") + ("-choices" if choices else "-open")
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
                self.assertNotIn("--ask-wait", stdout)
                if as_json:
                    receipt = next(row for row in map(json.loads, stdout.splitlines())
                                   if row.get("kind") == "target.propose")
                    self.assertEqual(stderr, "")
                if not choices:
                    self.assertEqual(code, 2, stderr)
                    if as_json:
                        self.rejected(receipt, "CHOICES_NEEDED")
                    else:
                        self.assertEqual(stdout, "")
                        self.assertIn("CHOICES_NEEDED", stderr)
                    self.assertEqual(self.sql("SELECT id FROM messages WHERE topic_id=? AND intent='ask'",
                                              (topic_id,)), [])
                    continue
                self.assertEqual(code, 0, stderr)
                self.assertNotIn("--ask-wait with options and a default", stderr)
                if as_json:
                    ask = self.committed(receipt)["ask_message_id"]
                else:
                    self.assertIn("waits on the owner", stdout)
                    ask = self.sql("SELECT id FROM messages WHERE topic_id=? AND intent='ask'", (topic_id,))[0][0]
                cover = self.store.view("owner", "dossier_cover", {"message_id": ask})["cover"]
                stored = cover["waiting"][0]
                self.assertEqual({key: stored[key] for key in wait["questions"][0]}, wait["questions"][0])

    def test_invitation_and_hosted_instructions_explain_questions_and_choices(self):
        agent = {"id": "agent-a", "name": "Fixture agent"}
        invitations = [invite.prompt({"agent": agent, "harness": harness, "title": "Fixture"},
                                     "/fixture/profile", "/fixture/record")
                       for harness in ("codex", "claude-code", "carbon")]
        hosted = hosted_notice.developer_instructions("agent-a", "/fixture/bin/aim-next", "/fixture/profile")
        self.assertIn("Decisions: ask with options and a default; FYIs are tells.", hosted)
        for instructions in [*invitations, hosted]:
            with self.subTest(instructions=instructions[:70]):
                self.assertIn("A Tell to a person cannot ask a question.", instructions)
                self.assertIn("A new Ask needs choices or Go ahead.", instructions)
                self.assertIn("When you need an answer from a person, ask one question and give two to four choices "
                              "and a default. They can always press Other… and write their own.", instructions)
                self.assertIn("Use --go-ahead to ask for permission.", instructions)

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
