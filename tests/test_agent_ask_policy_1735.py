from __future__ import annotations

import sqlite3

from aim_next.health import report_lines
from reader_fixture import ReaderCase


class AgentAskPolicyCase(ReaderCase):
    def send_args(self, body, intent="tell", recipients=("owner",)):
        return {"body": body, "intent": intent, "addressees": list(recipients),
                "reply_to": self.opening["id"], "reply_without_quote": "The question is its own fixture."}

    def post(self, args, actor="agent-a", operation=None):
        if actor.startswith("agent-"):
            args = dict(args, no_exchange="Exercise the individual fixture reply.")
        return self.store.command(actor, self.envelope(
            "message.post", {"topic_id": "t1"}, args, op=operation))

    def test_agent_tell_refuses_authored_question_to_any_person(self):
        before = self.public_state()
        args = self.send_args("Can we start now?", recipients=("agent-b", "owner"))
        receipt = self.post(dict(args, no_decision="An informational Tell."), operation="tell-question")
        self.rejected(receipt, "QUESTION_IN_TELL")
        self.assertTrue(receipt["recorded"])
        self.assertIn("--asks", receipt["error"]["message"])
        self.assertEqual(self.public_state(), before)

    def test_tell_ignores_quoted_and_literal_question_marks_at_publication(self):
        for body in (
            "> Is the quoted decision ready?\n\nThe answer is yes.",
            "Use `a?.b` and ``Can `this` work?`` in the sample.",
            "```js\nconst x = n ? a : b;\n```\nThe result is recorded.",
            "~~~text\nAny more questions?\n~~~\nThese are test inputs.",
            "See [the report](https://example.test/report?sort=name) and https://example.test/list?mode=all.",
            "The query string is ?topic=abc and the page uses /?view=queue.",
            "See /?health.",
            "See ?people and /?work-through.",
            "See (/?health).",
            "The examples are <https://example.test/?> and <mailto:fixture@example.test?subject=receipt>.",
        ):
            with self.subTest(body=body):
                self.committed(self.post(self.send_args(body)))
        self.rejected(self.post(self.send_args("**Could you open [the report](https://example.test/r?q=1)?**")), "QUESTION_IN_TELL")
        self.rejected(self.post(self.send_args("The choice is [**Which date?**](https://example.test/r?q=1).")), "QUESTION_IN_TELL")
        for body in ("Could you open /?view=queue?", "(Could you open /?view=queue?)",
                     "[Could you open this?](/?health)", "Ready?health is in the title."):
            with self.subTest(body=body):
                self.rejected(self.post(self.send_args(body)), "QUESTION_IN_TELL")

    def test_tell_ignores_the_passage_inserted_by_core(self):
        opening = self.committed(self.command("message.post", {"body": "Can you check this?"},
                                              {"topic_id": "t1"}))["message_id"]
        args = self.send_args("The checks passed.")
        args.pop("reply_without_quote")
        args.update(reply_to=opening, reply_passage={
            "source": {"kind": "message", "id": opening, "revision": 1}, "start": 0, "end": 19,
        })
        sent = self.committed(self.post(args))
        source = self.source({"kind": "message", "id": sent["message_id"]})
        self.assertEqual(source["body"], "> Can you check this?\n\nThe checks passed.")
        self.committed(self.command("message.edit", {"body": "> Can you check this?\n\nThe revised checks passed."},
                                    {"message_id": sent["message_id"]}, {"message_revision": 1}, actor="agent-a"))

    def test_edit_cannot_add_a_question_to_an_agent_tell(self):
        sent = self.committed(self.command("message.post", {
            "body": "All clear.", "addressees": ["owner"], "intent": "tell",
        }, {"topic_id": "t1"}, actor="agent-a"))
        target = {"message_id": sent["message_id"]}
        expected = {"message_revision": 1}
        first = self.command("message.edit", {"body": "Can you check this?"}, target, expected,
                             actor="agent-a", op="tell-edit")
        self.rejected(first, "QUESTION_IN_TELL")
        self.assertTrue(first["recorded"])
        original = self.source({"kind": "message", "id": sent["message_id"]})
        self.assertEqual((original["body"], original["revision"]), ("All clear.", 1))
        result = self.committed(self.command("message.edit", {"body": "The log contains `check?`."},
                                             target, expected, actor="agent-a"))
        self.assertEqual(result["revision"], 2)

    def test_tell_question_keeps_human_and_agent_only_paths(self):
        self.committed(self.post(self.send_args("Can you check this?", recipients=("agent-b",))))
        self.committed(self.post(self.send_args("Can you check this?", recipients=("agent-a",)), actor="owner"))
        self.participation("other-reader", True)
        self.committed(self.post(self.send_args("Can you check this?", recipients=("other-reader",)), actor="owner"))

    def test_recorded_choices_or_permission_are_required_for_every_human(self):
        args = self.send_args("When should we start?", intent="ask")
        args["go_ahead"] = False
        previous = self.public_state()
        self.rejected(self.post(args), "CHOICES_NEEDED")
        ask_wait = {"root_id": self.opening["id"], "cover_revision": 0, "questions": [
            {"actor_id": "owner", "text": args["body"], "options": [], "default": None,
             "reason": "Only the owner knows the timing."},
        ]}
        self.rejected(self.post(dict(args, ask_wait=ask_wait)), "CHOICES_NEEDED")
        self.assertEqual(self.public_state(), previous)
        self.participation("other-reader", True)
        previous = self.public_state()
        asked_both = dict(ask_wait, questions=[
            dict(ask_wait["questions"][0], options=["Start now", "Wait"], default="Wait", reason=None),
            dict(ask_wait["questions"][0], actor_id="other-reader"),
        ])
        self.rejected(self.post(dict(args, addressees=["owner", "other-reader"], ask_wait=asked_both)),
                      "CHOICES_NEEDED")
        self.assertEqual(self.public_state(), previous)
        permission = self.committed(self.post(dict(args, ask_wait=ask_wait, go_ahead=True)))
        question = self.source({"kind": "message", "id": permission["message_id"]})
        self.assertTrue(question["go_ahead"])

        cover = self.store.view("owner", "dossier_cover", {"message_id": self.opening["id"]})
        ask_wait["cover_revision"] = cover["cover_revision"]
        ask_wait["questions"][0].update(options=["Start now", "Wait"], default="Wait", reason=None)
        choice = self.committed(self.post(dict(args, ask_wait=ask_wait)))
        question = self.source({"kind": "message", "id": choice["message_id"]})
        self.assertEqual(question["question"]["choice_rows"][0]["options"], ["Start now", "Wait"])

    def test_frozen_reader_send_refuses_the_tell_and_keeps_its_writing(self):
        saved = dict(self.send_args("Could you answer from Reader?"), source_ref=self.opening,
                     topic_id="t1", generation="reader-generation", quotes=[], attachments=[])
        self.committed(self.command("draft.save", saved, {"draft_id": "reader-question"},
                                    {"draft_revision": 0}, actor="agent-a"))
        self.committed(self.command("submission.prepare", {
            "draft_id": "reader-question", "submission_id": "reader-question-submission",
            "send_operation_id": "reader-question-send",
        }, {"topic_id": "t1"}, {"draft_revision": 1}, actor="agent-a"))
        before = self.public_state()
        send = self.envelope("message.send", {"topic_id": "t1"}, {"submission_id": "reader-question-submission"},
                             op="reader-question-send")
        self.rejected(self.store.command("agent-a", send), "QUESTION_IN_TELL")
        self.assertEqual(self.public_state(), before)
        self.assertEqual(self.sql("SELECT json_extract(snapshot,'$.body') FROM submissions WHERE id=?",
                                  ("reader-question-submission",)), [("Could you answer from Reader?",)])

    def test_health_counts_refusals_per_seat_and_does_not_count_receipt_replays(self):
        with sqlite3.connect(str(self.path)) as db:
            db.executemany("INSERT INTO actors(id,kind,name) VALUES (?,'agent',?)",
                           ((f"scale-{index:03}", f"Other seat {index}") for index in range(120)))
            db.executemany("INSERT INTO metadata(key,value) VALUES (?,'1')",
                           ((f"fixture-history:{index}",) for index in range(10_000)))
        args = self.send_args("Could you send this?")
        first = self.post(args, operation="count-once")
        self.rejected(first, "QUESTION_IN_TELL")
        self.assertEqual(self.post(args, operation="count-once"), first)
        self.rejected(self.post(self.send_args("Could you check this?", intent="ask"), actor="agent-b"),
                      "CHOICES_NEEDED")
        report = self.store.view("owner", "health", {})
        counted = {row["actor_id"]: row["ask_refusals"] for row in report["agents"] if "ask_refusals" in row}
        self.assertEqual(len(report["agents"]), 100)
        self.assertEqual(counted, {
            "agent-a": {"question_in_tell": 1, "choices_needed": 0},
            "agent-b": {"question_in_tell": 0, "choices_needed": 1},
        })
        printed = "\n".join(report_lines(report, lambda _: "time"))
        self.assertIn("Sends refused: 1 question in a Tell, 0 Asks without choices or Go ahead.", printed)
        self.assertNotIn(args["body"], printed)
