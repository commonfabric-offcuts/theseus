from __future__ import annotations

import json
import shlex
from concurrent.futures import ThreadPoolExecutor
from unittest import mock

from aim_next.contract import Refusal
from test_agent_verbs import AgentVerbCase


class CoverTrialTest(AgentVerbCase):
    def setUp(self):
        super().setUp()
        self.root = self.opening["id"]
        self.participation("agent-b", True)

    def setting(self, agent="agent-a", enabled=True, actor="owner"):
        return self.command("cover_trial.set", {"enabled": enabled},
                            {"workspace_id": "w1", "actor_id": agent}, actor=actor)

    def counts(self, agent="agent-a"):
        return self.store.view("owner", "cover_trial", {"workspace_id": "w1", "actor_id": agent})["counts"]

    def cover(self, actor="agent-a", revision=0, root=None):
        return self.committed(self.command("stack.cover", {
            "nature": "Build", "stands": "The first draft is ready.",
            "sections": {"how": "| Slot | Work |\n| --- | --- |\n| Now | Compare. |\n| Next | Review. |"},
        }, {"message_id": root or self.root}, {"cover_revision": revision}, actor=actor))

    def current(self, root=None):
        return self.store.view("owner", "dossier_cover", {"message_id": root or self.root})

    def reply(self, actor="agent-a", parent=None, op=None, **extra):
        target = parent or self.root
        return self.command("message.post", {
            "body": "The work has moved.", "reply_to": target, "reply_without_quote": "Status fixture.", **extra,
        }, {"topic_id": "t1"}, actor=actor, op=op)

    def check(self, revision, **update):
        return {"root_id": self.root, "cover_revision": revision, **({"update": update} if update else {})}

    def test_refusal_is_unrecorded_and_a_checked_reply_clears_only_its_dossier(self):
        self.cover()
        self.assertNotIn("cover_check", self.committed(self.reply()))
        self.committed(self.setting())
        untouched = self.public_state()
        before_cover = self.current()
        for op in ("blocked-one", "blocked-one", "blocked-two"):
            receipt = self.reply(op=op)
            self.rejected(receipt, "COVER_CHECK_NEEDED")
            self.assertFalse(receipt["recorded"])
            self.assertEqual(receipt["error"]["details"]["cover_check"], {
                "root_id": self.root, "cover_revision": 1, "stands": "The first draft is ready.",
                "now": "Compare.", "next": "Review.",
            })
            self.assertFalse(self.store.view("agent-a", "operation", {"operation_id": op})["recorded"])
        self.assertEqual(self.public_state(), untouched)
        self.assertEqual(self.current(), before_cover)
        self.assertEqual(self.counts(), {"stopped": 2, "given_up": 1, "updated": 0, "ok": 0})

        other = self.committed(self.command("message.post", {
            "body": "Another subject.",
        }, {"topic_id": "t1"}))["message_id"]
        self.cover(root=other)
        self.rejected(self.reply(parent=other), "COVER_CHECK_NEEDED")
        update = self.check(1, stands="The draft was checked.", now="Review.", next="Send the findings.")
        first = self.reply(op="checked-update", cover_check=update)
        self.assertEqual(self.committed(first)["cover_check"]["action"], "updated")
        self.assertEqual(self.reply(op="checked-update", cover_check=update), first)
        self.assertEqual(self.current()["cover"]["stands"], "The draft was checked.")
        self.assertEqual(self.current()["cover_revision"], 2)
        self.assertEqual(self.committed(self.reply(cover_check=self.check(2)))["cover_check"]["action"], "ok")
        self.assertEqual(self.current()["cover_revision"], 2)
        self.assertEqual(self.counts(), {"stopped": 3, "given_up": 1, "updated": 1, "ok": 1})

    def test_same_cover_revision_cannot_be_reused_by_another_writer(self):
        self.cover()
        for agent in ("agent-a", "agent-b"):
            self.committed(self.setting(agent))
        self.committed(self.reply(cover_check=self.check(1, stands="First writer's newer cover.")))
        for check in (self.check(1), self.check(1, stands="Late competing update.")):
            before = self.public_state()
            stale = self.reply(actor="agent-b", cover_check=check)
            self.rejected(stale, "REVISION_CONFLICT")
            self.assertFalse(stale["recorded"])
            self.assertEqual(stale["error"]["details"]["cover_check"]["stands"], "First writer's newer cover.")
            self.assertEqual(self.current()["cover_revision"], 2)
            self.assertEqual(self.public_state(), before)

    def test_overlapping_replies_commit_one_cover_and_one_message(self):
        self.cover()
        agents = ("agent-a", "agent-b")
        for agent in agents:
            self.committed(self.setting(agent))
        before = len(self.public_state()["messages"])
        requests = [self.envelope("message.post", {"topic_id": "t1"}, {
            "body": f"Reply from {agent}.", "reply_to": self.root, "reply_without_quote": "Concurrent fixture.",
            "cover_check": self.check(1, stands=f"New cover from {agent}."),
        }) for agent in agents]
        with ThreadPoolExecutor(max_workers=2) as workers:
            results = list(workers.map(self.store.command, agents, requests))
        self.assertEqual(sorted(receipt["status"] for receipt in results), ["committed", "rejected"])
        winner = agents[next(i for i, receipt in enumerate(results) if receipt["recorded"])]
        stale = next(receipt for receipt in results if not receipt["recorded"])
        self.rejected(stale, "REVISION_CONFLICT")
        self.assertEqual(self.current()["cover"]["stands"], f"New cover from {winner}.")
        self.assertEqual(self.current()["cover_revision"], 2)
        self.assertEqual(len(self.public_state()["messages"]), before + 1)

    def test_cover_effect_rolls_back_when_a_later_reply_effect_refuses(self):
        self.cover()
        self.committed(self.setting())
        before, cover = self.public_state(), self.current()
        with mock.patch.object(type(self.store), "_touch_topic", side_effect=Refusal("TEST_REFUSAL", "Refuse publication")):
            self.rejected(self.reply(cover_check=self.check(1, stands="Would publish together.")), "TEST_REFUSAL")
        self.assertEqual(self.current(), cover)
        self.assertEqual(self.public_state(), before)
        self.assertEqual(self.counts(), {"stopped": 0, "given_up": 0, "updated": 0, "ok": 0})

    def test_repeating_the_same_cover_words_requires_explicit_confirmation(self):
        self.cover()
        self.committed(self.setting())
        for update in ({"stands": "The first draft is ready."}, {"now": "Compare.", "next": "Review."}):
            self.rejected(self.reply(cover_check=self.check(1, **update)), "COVER_CHECK_NEEDED")
            self.assertEqual(self.current()["cover_revision"], 1)
        self.assertEqual(self.counts(), {"stopped": 2, "given_up": 1, "updated": 0, "ok": 0})
        self.committed(self.reply(cover_check=self.check(1)))
        self.assertEqual(self.counts(), {"stopped": 2, "given_up": 0, "updated": 0, "ok": 1})

    def test_repeating_the_steps_from_a_stands_table_is_also_a_noop(self):
        self.committed(self.command("stack.cover", {
            "nature": "Build", "stands": "| Slot | Work |\n| --- | --- |\n| Now | Compare. |\n| Next | Review. |",
        }, {"message_id": self.root}, {"cover_revision": 0}, actor="agent-a"))
        self.committed(self.setting())
        self.rejected(self.reply(cover_check=self.check(1, now="Compare.", next="Review.")), "COVER_CHECK_NEEDED")
        self.assertEqual(self.current()["cover_revision"], 1)

    def test_checked_reply_clears_stops_from_a_dossier_joined_into_this_one(self):
        other = self.committed(self.command("message.post", {"body": "Another subject."},
                                            {"topic_id": "t1"}))["message_id"]
        self.cover()
        self.cover(root=other)
        self.committed(self.setting())
        self.rejected(self.reply(), "COVER_CHECK_NEEDED")
        self.rejected(self.reply(parent=other), "COVER_CHECK_NEEDED")
        self.assertEqual(self.counts()["given_up"], 2)
        self.committed(self.command("stack.join", {"into": self.root},
                                    {"message_id": other}, {"join_revision": 0}))
        self.assertEqual(self.counts()["given_up"], 1)
        self.committed(self.reply(parent=other, cover_check=self.check(self.current()["cover_revision"])))
        self.assertEqual(self.counts()["given_up"], 0)

    def test_replies_under_another_writers_cover_do_not_stop_or_count_as_checked(self):
        parent = self.committed(self.reply())["message_id"]
        self.cover(actor="agent-b")
        self.committed(self.setting())

        with self.subTest(reply_to="a person"):
            self.assertNotIn("cover_check", self.committed(self.reply()))

        with self.subTest(reply_opens="a wait"):
            result = self.committed(self.reply(parent=parent, intent="ask", go_ahead=False, addressees=["agent-b"]))
            self.assertNotIn("cover_check", result)
            question = self.store.view("agent-b", "source", {
                "source_ref": {"kind": "message", "id": result["message_id"]},
            })["question"]
            self.assertEqual(question["waiting_on"], ["agent-b"])

        with self.subTest(reply_settles="a wait"):
            ask = self.committed(self.reply(parent=parent, actor="agent-b", intent="ask",
                                            go_ahead=False, addressees=["agent-a"]))["message_id"]
            source = {"source_ref": {"kind": "message", "id": ask}}
            self.assertEqual(self.store.view("agent-a", "source", source)["question"]["waiting_on"], ["agent-a"])
            result = self.committed(self.reply(parent=ask, intent="tell", addressees=["agent-b"],
                                               no_exchange="Settle the waiting question once."))
            self.assertNotIn("cover_check", result)
            self.assertEqual(self.store.view("agent-a", "source", source)["question"]["waiting_on"], [])

        self.assertEqual(self.current()["cover_revision"], 1)
        self.assertEqual(self.counts(), {"stopped": 0, "given_up": 0, "updated": 0, "ok": 0})
        self.committed(self.command("stack.cover", {"stands": "Agent A rewrote the cover."},
                                    {"message_id": self.root}, {"cover_revision": 1}, actor="agent-a"))
        self.rejected(self.reply(parent=parent), "COVER_CHECK_NEEDED")

    def test_cli_reply_under_a_persons_cover_keeps_the_ordinary_post_send_reminder(self):
        self.cover(actor="owner")
        command = ("reply", self.root, "--without-quote", "Status fixture.", "The work has moved.")
        code, out, err = self.run_cli(*command)
        self.assertEqual(code, 0, err)
        reminder = next(line for line in out.splitlines() if line.startswith("Cover next"))
        self.assertIn("Review.", reminder)

        self.committed(self.setting())
        code, out, err = self.run_cli(*command)
        self.assertEqual(code, 0, err)
        trial_reminder = next(line for line in out.splitlines() if line.startswith("Cover next"))
        self.assertEqual(trial_reminder.rsplit(" · ", 1)[0], reminder.rsplit(" · ", 1)[0])
        self.assertIn("posted ", out)
        self.assertEqual(self.counts(), {"stopped": 0, "given_up": 0, "updated": 0, "ok": 0})

    def test_owner_done_revision_does_not_change_the_editorial_writer(self):
        other_agent = self.committed(self.reply(actor="agent-b"))["message_id"]
        self.cover()
        self.committed(self.command("stack.cover", {
            "payload": {"text": "The reviewed reply", "message_id": other_agent},
        }, {"message_id": self.root}, {"cover_revision": 1}, actor="agent-a"))
        self.committed(self.command("message.thumb", {"thumbed": True}, {"message_id": other_agent},
                                    {"thumb_revision": 0}, actor="owner"))
        cover = self.current()
        self.assertEqual(cover["cover_revision"], 3)
        self.assertEqual(cover["cover"]["by"], "owner")
        self.assertEqual(cover["cover"]["writer"], "agent-a")
        self.committed(self.setting())
        self.rejected(self.reply(parent=other_agent), "COVER_CHECK_NEEDED")

    def test_invalid_reply_does_not_increment_the_stopped_count(self):
        self.cover()
        self.committed(self.setting())
        self.rejected(self.reply(intent="tell", addressees=["outsider"]), "REPLY_PATH_UNAVAILABLE")
        self.assertEqual(self.counts()["stopped"], 0)

    def test_closed_outcome_does_not_count_a_cover_refusal(self):
        self.cover()
        self.committed(self.setting())
        workspace = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]
        self.committed(self.command("outcome.end_set", {"state": "archived"}, {"workspace_id": "w1"},
                                    {"workspace_revision": workspace["version"]}))
        self.rejected(self.reply(), "OUTCOME_ARCHIVED")
        self.assertEqual(self.counts()["stopped"], 0)

    def test_reply_can_update_the_cover_and_open_a_linked_wait_together(self):
        self.cover()
        self.committed(self.setting())
        wait = {"root_id": self.root, "cover_revision": 1, "questions": [{
            "actor_id": "owner", "text": "When should we ship?",
            "options": ["Today", "After review"], "default": "After review", "reason": None,
        }]}
        args = {"body": "When should we ship?", "intent": "ask", "go_ahead": False,
                "addressees": ["owner"], "ask_wait": wait}
        self.rejected(self.reply(**args), "COVER_CHECK_NEEDED")
        result = self.committed(self.reply(cover_check=self.check(1, stands="The release is ready to review."), **args))
        current = self.current()["cover"]
        self.assertEqual(current["stands"], "The release is ready to review.")
        self.assertEqual([entry["ask_id"] for entry in current["waiting"]], [result["message_id"]])
        self.assertEqual(result["cover_check"]["action"], "updated")
        stale = self.reply(cover_check=self.check(1), **args)
        self.rejected(stale, "REVISION_CONFLICT")
        self.assertFalse(stale["recorded"])
        self.assertEqual(stale["error"]["details"]["cover_check"]["stands"], current["stands"])

    def test_uncovered_and_private_replies_and_reactions_are_exempt(self):
        self.committed(self.setting())
        self.assertNotIn("cover_check", self.committed(self.reply()))
        secret = self.committed(self.command("message.post", {
            "body": "Private concern.", "whisper": True, "addressees": ["agent-a"],
        }, {"topic_id": "t1"}))["message_id"]
        self.cover(root=secret)
        reply = self.committed(self.reply(parent=secret, whisper=True, addressees=["owner"]))
        self.assertTrue(reply["whisper"])
        self.assertNotIn("cover_check", reply)
        self.committed(self.command("message.thumb", {"thumbed": True}, {"message_id": self.root},
                                    {"thumb_revision": 0}, actor="agent-a"))
        self.assertEqual(self.counts(), {"stopped": 0, "given_up": 0, "updated": 0, "ok": 0})

    def test_only_the_owner_or_coordinator_can_enroll_an_outcome_agent(self):
        self.rejected(self.setting(actor="agent-b"), "FORBIDDEN")
        self.rejected(self.setting(agent="outsider"), "FORBIDDEN")
        self.rejected(self.setting(agent="owner"), "FORBIDDEN")
        self.assertIn("error", self.store.view("agent-b", "cover_trial", {"workspace_id": "w1", "actor_id": "agent-a"}))
        workspace = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]
        self.committed(self.command("workspace.coordinator_set", {"actor_id": "agent-b"}, {"workspace_id": "w1"},
                                    {"workspace_revision": workspace["version"]}))
        code, output, problem = self.run_cli("cover-trial", "w1", "agent-a", "on", actor="agent-b")
        self.assertEqual(code, 0, problem)
        self.assertIn("is on", output)
        self.committed(self.setting(enabled=False))
        self.cover()
        self.assertNotIn("cover_check", self.committed(self.reply()))

    def test_another_outcome_cannot_disable_or_read_this_outcomes_trial(self):
        self.cover()
        self.committed(self.setting())
        self.rejected(self.reply(), "COVER_CHECK_NEEDED")
        self.committed(self.command("workspace.create", {
            "id": "w2", "title": "Other outcome", "team": ["agent-a"],
        }, actor="other-reader"))
        other = {"workspace_id": "w2", "actor_id": "agent-a"}
        self.committed(self.command("cover_trial.set", {"enabled": False}, other, actor="other-reader"))
        view = self.store.view("other-reader", "cover_trial", other)
        self.assertEqual(view["counts"], {"stopped": 0, "given_up": 0, "updated": 0, "ok": 0})
        self.assertTrue(self.store.view("owner", "cover_trial", {"workspace_id": "w1", "actor_id": "agent-a"})["enabled"])
        self.rejected(self.reply(), "COVER_CHECK_NEEDED")
        self.assertEqual(self.counts()["stopped"], 2)

    def test_prepared_reply_keeps_the_check_in_the_frozen_submission(self):
        self.cover()
        self.committed(self.setting())
        self.committed(self.command("draft.save", {
            "source_ref": {"kind": "message", "id": self.root}, "topic_id": "t1",
            "body": "Frozen words.", "generation": "cover-g", "reply_without_quote": "A draft fixture.",
            "attachments": [], "quotes": [], "addressees": [],
        }, {"draft_id": "cover-draft"}, {"draft_revision": 0}, actor="agent-a"))
        self.committed(self.command("submission.prepare", {
            "draft_id": "cover-draft", "submission_id": "prepared", "send_operation_id": "send-checked",
            "cover_check": self.check(1, stands="Frozen cover change."),
        }, {"topic_id": "t1"}, {"draft_revision": 1}, actor="agent-a"))
        self.assertEqual(self.current()["cover_revision"], 1)
        sent = self.command("message.send", {"submission_id": "prepared"}, {"topic_id": "t1"},
                            actor="agent-a", op="send-checked")
        self.assertEqual(self.committed(sent)["cover_check"]["action"], "updated")
        self.assertEqual(self.current()["cover"]["stands"], "Frozen cover change.")
        self.assertEqual(self.counts()["updated"], 1)

    def test_cli_explains_refusal_in_order_and_keeps_revision_on_saved_retry(self):
        self.cover()
        command = ("reply", self.root, "--without-quote", "Status fixture.")
        code, out, err = self.run_cli(*command, "The work has moved.")
        self.assertEqual(code, 0, err)
        self.assertIn("Cover next", out)
        self.committed(self.setting())
        code, _, err = self.run_cli(*command, "--operation", "blocked-cli", "-", stdin=b"The work has moved.")
        self.assertEqual(code, 2, err)
        lines = [line for line in err.splitlines() if not line.startswith("You posted")]
        self.assertEqual(lines[:4], ["Not sent. Does the cover still say the right thing?",
                                     "Stands: The first draft is ready.", "Now: Compare.", "Next: Review."])
        retry = shlex.split(lines[4].split(": ", 1)[1])
        self.assertEqual(retry[0], "aim-next")
        self.assertIn("--cover-revision", retry)
        self.assertIn("--cover-root", retry)
        self.assertNotIn("--operation", retry)
        self.assertEqual(retry[retry.index("--now") + 1], "")
        self.assertEqual(retry[retry.index("--next") + 1], "")
        self.assertIn("--cover-ok", lines[5])
        outbox = self.outbox() / "cover-custom"
        code, _, err = self.run_cli("--o", str(outbox), *command, "--oper", "blocked-with-abbreviation", "Two\nlines")
        self.assertEqual(code, 2, err)
        hint = next(line for line in err.splitlines() if line.startswith("Update the cover with the reply:"))
        self.assertNotIn("blocked-with-abbreviation", hint)
        self.assertIn(f"--o {outbox}", hint)
        self.assertIn("$'Two\\u000alines'", hint)
        unfenced, _, error = self.run_cli(*command, "--cover-ok", "-", stdin=b"The work has moved.")
        self.assertEqual(unfenced, 2, error)
        self.assertIn("from the cover you read", error)
        fixed = (*command, "--operation", "checked-cli", "--cover-root", self.root, "--cover-revision", "1",
                 "--now", "Review.", "--next", "Ship.", "-")
        code, _, err = self.run_cli(*fixed, stdin=b"The work has moved.")
        self.assertEqual(code, 0, err)
        latest = self.latest()
        first = json.loads((self.outbox() / "checked-cli.request.json").read_text())
        self.assertEqual(first["command"]["args"]["cover_check"]["cover_revision"], 1)
        self.assertEqual(self.current()["cover_revision"], 2)
        code, _, err = self.run_cli(*fixed, stdin=b"The work has moved.")
        self.assertEqual(code, 0, err)
        self.assertEqual(self.latest(), latest)
        self.assertEqual(self.counts(), {"stopped": 2, "given_up": 0, "updated": 1, "ok": 0})

    def test_cli_retry_refreshes_the_fence_inside_an_explicit_linked_wait(self):
        self.cover()
        self.committed(self.setting())
        wait = {"root_id": self.root, "cover_revision": 1, "questions": [{
            "actor_id": "owner", "text": "When should we ship?",
            "options": ["Today", "After review"], "default": "After review", "reason": None,
        }]}
        self.cover(actor="agent-b", revision=1)
        code, _, err = self.run_cli(
            "reply", self.root, "--without-quote", "Status fixture.", "--asks", "owner", "--no-go-ahead",
            "--ask-wait", json.dumps(wait), "--cover-ok", "--cover-root", self.root, "--cover-revision", "1",
            "When should we ship?")
        self.assertEqual(code, 2, err)
        self.assertIn("The cover changed since it was read.", err)
        hint = next(line for line in err.splitlines() if line.startswith("If the cover still holds:"))
        retry = shlex.split(hint.split(": ", 1)[1])
        checked = json.loads(retry[retry.index("--ask-wait") + 1])
        self.assertEqual(checked, dict(wait, cover_revision=2))
        code, _, err = self.run_cli(*retry[3:])
        self.assertEqual(code, 0, err)
        self.assertEqual(self.current()["cover"]["waiting"][0]["options"], wait["questions"][0]["options"])

    def test_mention_retry_preserves_the_observed_cover_and_requested_action(self):
        self.cover()
        self.committed(self.setting())
        body = "@agent-b can review the draft."
        command = ("reply", self.root, "--without-quote", "Status fixture.", "--cover-root", self.root)
        for revision, flags in ((1, ("--stands", "Ready for review.", "--next", "Review.")), (2, ("--cover-ok",))):
            with self.subTest(flags=flags):
                code, _, error = self.run_cli(*command, "--cover-revision", str(revision), *flags, body)
                self.assertEqual(code, 2, error)
                self.assertIn("UNADDRESSED_MENTION", error)
                retry = shlex.split(next(line for line in error.splitlines() if line.startswith("aim-next ")))
                self.assertEqual(retry[retry.index("--tells") + 1], "agent-b")
                self.assertEqual(retry[retry.index("--cover-root") + 1], self.root)
                self.assertEqual(retry[retry.index("--cover-revision") + 1], str(revision))
                self.assertTrue(all(flag in retry for flag in flags), retry)
                code, _, error = self.run_cli(*retry[3:], stdin=body.encode())
                self.assertEqual(code, 0, error)
                self.assertEqual(self.current()["cover_revision"], 2)
        self.assertEqual(self.current()["cover"]["stands"], "Ready for review.")
        self.assertEqual(self.counts(), {"stopped": 0, "given_up": 0, "updated": 1, "ok": 1})
