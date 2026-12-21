from __future__ import annotations

"""Owner-granted move decisions, through public commands on isolated stores."""

import json
from datetime import datetime
from pathlib import Path
from unittest import mock

from aim_next.profile import write_profile
from aim_next.team_calendar import HISTORY_ZONE
from test_agent_verbs import AgentVerbCase
from test_pipeline_steering import PipelineCase


class MoveApproverCase(PipelineCase):
    def setUp(self):
        super().setUp()
        self.participation("agent-b", True)
        self.committed(self.on())
        self.now = 1800000000000
        for module in ("pipeline", "conversation"):
            clock = mock.patch("aim_next.%s._now_ms" % module, side_effect=lambda: self.now)
            clock.start()
            self.addCleanup(clock.stop)
        self.add("First", section="later")
        self.add("Second", section="later")
        self.now += 1000

    def grant(self, who="agent-b", actor="owner", **args):
        return self.command("pipeline.move_approver", dict(approver_id=who, **args), {"workspace_id": "w1"}, actor=actor)

    def ask(self, words="Shall I move item #1 to Next?", actor="agent-a", recipient="agent-b"):
        return self.post(words, actor=actor, intent="ask", addressees=[recipient], go_ahead=True)

    def answer(self, ask, choice="yes", actor="agent-b", revision=0):
        return self.command("message.answer", {"answer": choice}, {"message_id": ask},
                            {"answer_revision": revision}, actor=actor)

    def approved(self):
        ask = self.ask()
        return ask, self.committed(self.answer(ask))["reply_id"]

    def blocked(self, message, number=1, section="next", actor="agent-a"):
        self.rejected(self.move(number, actor=actor, section=section, because_message_id=message), "OWNER_PLACED")
        self.assertEqual(self.section("later"), [1, 2])

    def test_grant_scope_citation_and_revoke(self):
        self.rejected(self.grant(actor="agent-a"), "FORBIDDEN")
        self.rejected(self.grant("outsider"), "INVALID_ARGUMENT")
        self.rejected(self.grant(approval_message_id=self.post("I approve.")), "INVALID_ARGUMENT")
        self.committed(self.grant())
        self.rejected(self.grant(None, actor="agent-b"), "FORBIDDEN")
        self.rejected(self.move(1, actor="agent-b", section="next"), "OWNER_PLACED")
        self.rejected(self.move(1, actor="agent-b", section="later"), "OWNER_PLACED")
        self.rejected(self.command("pipeline.configure", {"enabled": False}, {"workspace_id": "w1"}, actor="agent-b"), "FORBIDDEN")
        self.committed(self.grant(None))
        self.assertIsNone(self.store.view("owner", "pipeline", {"workspace_id": "w1"})["pipeline"]["move_approver"])

    def test_recorded_approval_history_window_and_owner_undo_twice(self):
        standing = self.post("Approve move Asks.", actor="owner")
        grant = self.committed(self.grant(approval_message_id=standing))
        self.committed(self.on(title="Still here"))
        for attempt in range(2):
            ask, yes = self.approved()
            self.blocked(yes, number=2)
            self.blocked(yes, section="dropped")
            self.blocked(yes, section="later")
            moved = self.committed(self.move(1, actor="agent-a", section="next", because_message_id=yes))
            event = self.item(1)["events"][-1]
            self.assertEqual(event["seq"], moved["event"])
            payload = event["payload"]
            self.assertEqual((payload["go_ahead"], payload["because_author_id"], payload["because_message_id"],
                              payload["because_grant_seq"], payload["because_approval_message_id"]),
                             ("agent-b", "agent-b", yes, grant["event"], standing))
            page = self.store.view("owner", "pipeline_events", {"workspace_id": "w1", "include_move_approvals": True,
                                   "window": {"from_ms": self.now, "until_ms": self.now + 1}})
            move = next(row for row in page["items"] if row["kind"] == "moved")
            self.assertEqual((move["because_author_id"], move["because_grant_seq"], move["section"]),
                             ("agent-b", grant["event"], "next"))
            self.committed(self.move(1, undo_of=moved["event"]))
            self.blocked(yes)
            self.now += 1000

    def test_no_standalone_self_authored_or_typed_approval(self):
        self.committed(self.grant())
        self.blocked(self.post("Move 1 to Next", actor="agent-b"))
        own = self.ask(actor="agent-b")
        self.rejected(self.answer(own), "NOT_ASKED")
        self.blocked(self.post("✅ Go ahead", actor="agent-b", reply_to=own, reply_without_quote="Entire question."))
        ask = self.ask()
        forged = self.post("✅ Go ahead", actor="agent-b", reply_to=ask, reply_without_quote="All of it.",
                           intent="tell", addressees=["agent-a"])
        self.blocked(forged)
        self.committed(self.grant("agent-a"))
        ask = self.ask(actor="agent-b", recipient="agent-a")
        yes = self.committed(self.answer(ask, actor="agent-a"))["reply_id"]
        self.blocked(yes)
        self.rejected(self.move(1, section="next", actor="agent-a"), "OWNER_PLACED")

    def test_no_other_question_or_agent_permission(self):
        self.rejected(self.answer(self.ask()), "NOT_ASKED")
        self.committed(self.grant())
        for text in ("May I publish?", "Move 1 to Next or Dropped?", "Move 1 to Next and 2 to Later?",
                     "Do not move 1 to Next?", "Move 101 to Next?", "Move 1 to Next? Also publish?",
                     "@agent-a Move item 1 to Next?", "**Move 1 to Next?**\n\nMove 2 there too.",
                     "Move item 1 to Next? Or Later.", "Move 1 to Next? Drop 2.", "Move 1 to Next? And 2 to Next.",
                     "Move 1 to Next? Instead put it in Candidates.", "> Move 1 to Next?\n\nPlease approve."):
            with self.subTest(text=text):
                self.rejected(self.answer(self.ask(text)), "NOT_ASKED")

    def test_revocation_replacement_and_new_grant_do_not_revive_old_answer(self):
        self.committed(self.grant())
        ask, yes = self.approved()
        for who in (None, "agent-a", "agent-b"):
            self.committed(self.grant(who))
            self.blocked(yes)

    def test_same_millisecond_and_changed_placement(self):
        self.committed(self.grant())
        self.now -= 1000
        self.rejected(self.answer(self.ask()), "NOT_ASKED")
        self.now += 1000
        ask = self.ask()
        self.now -= 1000
        same = self.committed(self.answer(ask))["reply_id"]
        self.blocked(same)
        self.now += 2000
        _, yes = self.approved()
        self.now -= 1000
        self.committed(self.move(1, above=2))
        self.blocked(yes)

    def test_an_older_ask_cannot_clear_a_new_owner_placement(self):
        self.committed(self.grant())
        ask = self.ask()
        self.now += 1000
        self.committed(self.move(1, above=2))
        self.now += 1000
        self.rejected(self.answer(ask), "NOT_ASKED")
        self.assertEqual(self.section("later"), [1, 2])

    def test_quotes_only_the_opening_move_question_and_allows_context(self):
        self.committed(self.grant())
        for text, proposal in (
                ("**Move item 1 to Next?**\n\nLane 5 is free and prerequisites are live.", "Move item 1 to Next?"),
                ("@agent-b please move item 1 to Next?", "please move item 1 to Next?"),
                ("Move item 1 to Next? Coder-5 is open.", "Move item 1 to Next?"),
                ("@agent-b **Move item 1 to Next?**\n\n" + "The builds finished. " * 26, "Move item 1 to Next?")):
            with self.subTest(text=text):
                ask = self.ask(text)
                answer = self.committed(self.answer(ask))
                basis = answer["reply_basis"]
                self.assertEqual(basis["excerpt"], proposal)
                self.assertEqual(text[basis["start"]:basis["end"]], proposal)
                self.blocked(answer["reply_id"], section="dropped")
                move = self.committed(self.move(1, actor="agent-a", section="next", because_message_id=answer["reply_id"]))
                self.committed(self.move(1, undo_of=move["event"]))
                self.now += 1000

    def test_human_move_approver_quotes_the_same_proposal(self):
        self.member("other-reader", True)
        self.committed(self.grant("other-reader"))
        ask = self.ask("Move 1 to Next?", actor="owner", recipient="other-reader")
        answer = self.committed(self.answer(ask, actor="other-reader"))
        self.assertEqual(answer["reply_basis"]["excerpt"], "Move 1 to Next?")
        self.committed(self.move(1, actor="agent-a", section="next", because_message_id=answer["reply_id"]))

    def test_explanations_respect_custom_section_names_and_quoted_history(self):
        self.committed(self.on(section_words={"next": "Ready (Q1)", "later": "Backlog"}))
        self.committed(self.grant())
        self.rejected(self.answer(self.ask("Move 1 to Ready (Q1)? Backlog is an option.")), "NOT_ASKED")
        earlier = self.post("Move 2 to Backlog?", actor="owner")
        ask = self.post("@agent-b, **Move 1 to Ready (Q1)?** The build is complete.",
                        intent="ask", addressees=["agent-b"], go_ahead=True, reply_to=earlier,
                        reply_passage={"source": {"kind": "message", "id": earlier, "revision": 1},
                                       "start": 0, "end": len("Move 2 to Backlog?")})
        answer = self.committed(self.answer(ask))
        self.assertEqual(answer["reply_basis"]["excerpt"], "Move 1 to Ready (Q1)?")
        self.blocked(answer["reply_id"], number=2)
        self.committed(self.move(1, actor="agent-a", section="next", because_message_id=answer["reply_id"]))

    def test_human_answer_to_older_ask_retains_ordinary_reply_without_move_rights(self):
        self.member("other-reader", True)
        self.committed(self.grant("other-reader"))
        ask = self.ask("Move 1 to Next?", actor="owner", recipient="other-reader")
        self.now += 1000
        self.committed(self.move(1, above=2))
        self.now += 1000
        answer = self.committed(self.answer(ask, actor="other-reader"))
        self.blocked(answer["reply_id"])

    def test_a_move_answer_cannot_set_aside_other_items(self):
        self.committed(self.grant())
        self.stages({"stage_id": "build", "name": "Build", "rounds": "together"})
        self.build_topic("piece-topic")
        numbers = [self.add(title, section="now", size="small") for title in ("Third", "Fourth")]
        self.committed(self.command("pipeline.piece_start", {"numbers": numbers, "topic_id": "piece-topic",
                                                             "stage_id": "build"}, {"workspace_id": "w1"}, actor="agent-a"))
        self.now += 1000
        ask = self.ask("Move 3 to Next?")
        yes = self.committed(self.answer(ask))["reply_id"]
        self.rejected(self.move(3, section="next", note="Postpone", actor="agent-a", because_message_id=yes), "OWNER_PLACED")
        self.assertEqual(self.section("now"), numbers)

    def test_changed_decision_and_edited_question(self):
        self.committed(self.grant())
        ask, yes = self.approved()
        no = self.committed(self.answer(ask, "no", revision=1))["reply_id"]
        self.blocked(yes)
        self.blocked(no)
        new = self.committed(self.answer(ask, revision=2))["reply_id"]
        self.blocked(yes)
        self.committed(self.command("message.edit", {"body": "Move 2 to Next?"}, {"message_id": ask},
                                    {"message_revision": 1}, actor="agent-a"))
        self.blocked(new)
        self.blocked(new, number=2)

    def test_editing_the_recorded_answer_invalidates_it(self):
        self.committed(self.grant())
        ask, yes = self.approved()
        body = self.sql("SELECT body FROM messages WHERE id=?", (yes,))[0][0]
        self.committed(self.command("message.edit", {"body": body + " No."}, {"message_id": yes},
                                    {"message_revision": 1}, actor="agent-b"))
        self.blocked(yes)

    def test_withdrawn_question(self):
        self.committed(self.grant())
        ask, yes = self.approved()
        self.committed(self.command("message.withdraw", target={"message_id": ask}, actor="agent-a"))
        self.blocked(yes)

    def member(self, actor, present):
        current = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]
        self.committed(self.command("workspace.member_set", {"actor_id": actor, "present": present},
                                    {"workspace_id": "w1"}, {"workspace_revision": current["version"]}))

    def test_removed_member_cannot_approve_even_if_still_in_topic(self):
        self.committed(self.grant())
        ask, yes = self.approved()
        self.member("agent-b", False)
        self.blocked(yes)
        self.rejected(self.answer(self.ask()), "NOT_ASKED")

    def test_held_and_retracted_reply_and_held_ask_do_not_move(self):
        self.member("other-reader", True)
        self.committed(self.grant("other-reader"))
        ask = self.ask(actor="owner", recipient="other-reader")
        yes = self.committed(self.answer(ask, actor="other-reader"))["reply_id"]
        for message, actor in ((ask, "owner"), (yes, "other-reader")):
            for action in ("open", "close"):
                self.committed(self.command("message.edit_" + action, {"holder": "h-test"},
                                            {"message_id": message}, actor=actor))
                if action == "open":
                    self.blocked(yes)
        self.committed(self.command("message.retract", target={"message_id": yes}, actor="other-reader"))
        self.blocked(yes)

    def test_same_number_and_same_approver_in_another_outcome(self):
        self.committed(self.grant())
        target = {"workspace_id": "w2"}
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Elsewhere",
                                                        "team": ["agent-a", "agent-b"], "coordinator": "agent-a"}))
        self.committed(self.command("pipeline.configure", {"enabled": True}, target))
        self.committed(self.command("pipeline.item_add", {"title": "Another", "section": "later",
                                                         "sources": [{"note": "fixture"}]}, target))
        source = {"kind": "new_topic", "id": "opening-tx", "workspace_id": "w2"}
        self.committed(self.save_draft("tx-draft", source, "tx", "An independent topic",
                                       opening=dict(target, title="Topic tx", participants=["agent-a", "agent-b"])))
        self.committed(self.prepare("tx-draft", "tx", submission="tx-sub", send_op="open-tx"))
        self.committed(self.command("topic.create_and_send", {"submission_id": "tx-sub"}, {"topic_id": "tx"}, op="open-tx"))
        self.now += 1000
        ask = self.post("Move 1 to Next?", topic="tx", addressees=["agent-b"], intent="ask", go_ahead=True)
        self.rejected(self.answer(ask), "NOT_ASKED")
        self.committed(self.command("pipeline.move_approver", {"approver_id": "agent-b"}, target))
        self.blocked(self.committed(self.answer(ask))["reply_id"])


class MoveApproverCLI(AgentVerbCase):
    def ok(self, *argv, actor="agent-a"):
        code, out, err = self.run_cli(*argv, actor=actor)
        self.assertEqual((code, err), (0, ""), out)
        return out

    def test_cli_owner_grant_explicit_answer_move_and_revoke(self):
        owner = Path(self.temp.name).resolve() / "owner.json"
        write_profile(owner, str(self.path.resolve()), "test-instance", "owner", binding=self.binding)
        self.profiles["owner"] = owner
        self.participation("agent-b", True)
        self.ok("pipeline-on", "w1")
        self.ok("add", "w1", "--title", "Urgent", "--section", "later", "--note", "n", "-", actor="owner")
        self.assertIn("FORBIDDEN", self.run_cli("move-approver", "w1", "agent-b")[2])
        self.ok("move-approver", "w1", "agent-b", actor="owner")
        self.assertIn("agent-b", self.ok("move-approver", "w1"))
        self.ok("post", "t1", "--asks", "agent-b", "--go-ahead", "--divergence-reason", "Decision on timing.",
                "Move 1 to Candidates?")
        ask = self.latest()[0]
        out = self.ok("--json", "answer", ask, "--go-ahead", actor="agent-b")
        reply = json.loads(out.splitlines()[-2])["result"]["reply_id"]
        self.ok("move", "w1", "1", "--to", "candidates", "--because", reply)
        record = self.ok("item", "w1", "1")
        self.assertIn("on agent-b's word (%s)" % reply, record)
        self.assertIn("grant event", record)
        day = datetime.now(HISTORY_ZONE).date().isoformat()
        history = self.ok("move-approver", "w1", "--day", day)
        self.assertIn("Item 1 to candidates by agent-a", history)
        self.assertIn("on agent-b's word under grant event", history)
        default = self.store.view("owner", "pipeline_events", {"workspace_id": "w1", "window": {
            "from_ms": self.sql("SELECT ms FROM pipeline_events WHERE kind='moved'")[0][0],
            "until_ms": self.sql("SELECT ms+1 FROM pipeline_events WHERE kind='moved'")[0][0]}})
        self.assertFalse(any(event["kind"] == "moved" for event in default["items"]))
        self.ok("move-approver", "w1", "--clear", actor="owner")
        self.assertNotIn("agent-b", self.ok("move-approver", "w1"))
