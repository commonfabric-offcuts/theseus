from __future__ import annotations

"""Run a cover action and record its owner's reply using only temporary stores."""

from unittest.mock import patch

from test_cover_actions_1449 import CHECK, SEND
from test_dossier_covers import CoverCase


class CoverRuns(CoverCase):
    def setUp(self):
        super().setUp()
        self.root = self.post("Which draft?")
        self.target = {"message_id": self.root}
        self.committed(self.cover(self.root, {"stands": "Draft ready", "actions": [CHECK, SEND]}))

    def view(self):
        return self.store.view("owner", "dossier_cover", self.target)

    def press(self, key="check", actor="owner", revision=None, op=None):
        if revision is None:
            revision = self.view()["cover_revision"]
        return self.command("action.run", {"action_id": key}, self.target, {"cover_revision": revision}, actor, op)

    def finish(self, run, reply, outcome="done", actor="agent-a", key="check", op=None):
        return self.command("action.result", {"action_id": key, "run_message_id": run,
                                              "reply_message_id": reply, "outcome": outcome},
                            self.target, actor=actor, op=op)

    def test_run_once_posts_exact_tell_and_revises_only_its_action(self):
        self.sql("UPDATE actors SET name='Mae Li' WHERE id='owner'")
        first = self.press(op="once", revision=1)
        result = self.committed(first)
        self.assertEqual(first, self.press(op="once", revision=1))
        run = result["run_message_id"]
        self.assertEqual((result["message_id"], result["cover_revision"]), (run, 2))
        self.assertEqual(self.latest()[2:], ("owner", "Mae Li ran: Check the draft", '["agent-a"]', self.root))
        self.assertEqual(self.sql("SELECT intent FROM messages WHERE id=?", (run,)), [("tell",)])
        self.assertEqual(self.sql("SELECT recipient_id,state FROM deliveries WHERE message_id=?", (run,)),
                         [("agent-a", "pending")])
        self.assertEqual(self.sql("SELECT reason FROM delivery_reasons r JOIN deliveries d ON d.id=r.delivery_id "
                                  "WHERE d.message_id=?", (run,)), [("addressed",)])
        check, send = self.view()["cover"]["actions"]
        self.assertEqual(check["open"], {"run_message_id": run, "by": "owner", "at_ms": result["at_ms"],
                                         "credit": {"by": "owner"}})
        self.assertEqual(send, dict(SEND, open=None, runs=[]))
        self.assertEqual(self.rows()[-1][0]["revision_entry"]["changed_fields"], ["actions"])
        self.assertIn("acts", [a["kind"] for a in first["affected"]])
        self.rejected(self.press(revision=1), "REVISION_CONFLICT")
        self.rejected(self.press(), "ACTION_RUNNING")
        self.assertEqual(len(self.rows()), 2)
        self.assertEqual(self.sql("SELECT count(*) FROM messages WHERE reply_to=?", (self.root,)), [(1,)])
        self.committed(self.press("send", actor="agent-a"))
        self.assertEqual(self.latest()[3:], ("agent-a ran: Send the draft", '["agent-b"]', self.root))

    def test_invited_human_and_participant_can_run_read_only_member_and_stranger_cannot(self):
        self.participation("agent-b", False)
        self.rejected(self.press(actor="agent-b"), "FORBIDDEN")
        self.rejected(self.press(actor="outsider"), "FORBIDDEN")
        self.assertEqual(len(self.rows()), 1)
        version = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": "other-reader", "present": True},
                                    {"workspace_id": "w1"}, {"workspace_revision": version}))
        self.committed(self.press("send", "other-reader"))
        self.assertEqual(self.latest()[3], "Other fixture reader ran: Send the draft")
        self.participation("agent-b", True)
        self.committed(self.press(actor="agent-b"))

    def test_retry_boundary_and_late_result_do_not_close_replacement(self):
        initial = self.committed(self.press())
        run = initial["run_message_id"]
        with patch("aim_next.cover_runs._now_ms", return_value=initial["at_ms"] + 3599999):
            self.rejected(self.press(), "ACTION_RUNNING")
        with patch("aim_next.cover_runs._now_ms", return_value=initial["at_ms"] + 3600000):
            replacement = self.committed(self.press())["run_message_id"]
        self.assertNotEqual(replacement, run)
        self.committed(self.cover(self.root, {"actions": [SEND, CHECK]}, 3))
        reply = self.post("Late reply", actor="agent-a", reply_to=run)
        self.committed(self.finish(run, reply, "failed"))
        self.rejected(self.finish(run, reply), "INVALID_ARGUMENT")
        check = self.view()["cover"]["actions"][1]
        self.assertEqual(check["open"]["run_message_id"], replacement)
        self.assertEqual(check["runs"][0]["outcome"], "failed")
        self.assertEqual(set(check), set(CHECK) | {"open", "runs"})
        reply = self.post("Retried", actor="agent-a", reply_to=replacement)
        self.committed(self.finish(replacement, reply))
        self.assertIsNone(self.view()["cover"]["actions"][1]["open"])

    def test_only_owner_with_their_direct_visible_reply_can_finish_once(self):
        started = self.committed(self.press())
        run = started["run_message_id"]
        wrong = self.post("Misplaced", actor="agent-a", reply_to=self.root)
        impostor = self.post("Other", actor="agent-b", reply_to=run)
        reply = self.post("**All clear.**\nDetails", actor="agent-a", reply_to=run)
        for actor in ("owner", "agent-b"):
            self.rejected(self.finish(run, reply, actor=actor), "FORBIDDEN")
        for args in ((run, wrong), (run, impostor), (self.root, wrong), (run, reply, "ready"),
                     (run, reply, "done", "agent-b", "send")):
            self.rejected(self.finish(*args), "INVALID_ARGUMENT")
        self.assertEqual(len(self.rows()), 2)
        first = self.finish(run, reply, op="result1")
        self.assertEqual(first, self.finish(run, reply, op="result1"))
        result = self.committed(first)
        self.rejected(self.finish(run, reply, "failed"), "INVALID_ARGUMENT")
        check = self.view()["cover"]["actions"][0]
        self.assertIsNone(check["open"])
        self.assertEqual(check["runs"], [dict(outcome="done", run_message_id=run, reply_message_id=reply,
                                               reply_source={"kind": "message", "id": reply},
                                               credit={"by": "owner"}, started_ms=started["at_ms"], at_ms=result["at_ms"])])
        self.assertEqual(self.view()["cover_revision"], 3)

    def test_bounded_history_no_replaying_evicted_result_or_reused_action(self):
        ids = []
        for n in range(12):
            run = self.committed(self.press())["run_message_id"]
            reply = self.post("Result %s" % n, actor="agent-a", reply_to=run, exchange="Results")
            ids.append((run, reply))
            self.committed(self.finish(run, reply, "failed" if n % 2 else "done"))
        check, other = self.view()["cover"]["actions"]
        self.assertEqual([(r["run_message_id"], r["reply_message_id"]) for r in check["runs"]], ids[:-11:-1])
        self.assertEqual(other["runs"], [])
        self.rejected(self.finish(*ids[0]), "INVALID_ARGUMENT")
        run = self.committed(self.press())["run_message_id"]
        self.committed(self.cover(self.root, {"actions": [SEND]}, 26))
        self.committed(self.cover(self.root, {"actions": [CHECK]}, 27))
        reply = self.post("Late", actor="agent-a", reply_to=run, exchange="Results")
        self.rejected(self.finish(run, reply), "INVALID_ARGUMENT")
        self.assertEqual(self.view()["cover"]["actions"][0]["runs"], [])

    def test_run_and_result_keep_the_writer_and_pending_refresh_until_an_authored_change(self):
        refresh = self.committed(self.command("stack.cover_refresh", {}, self.target,
                                              {"cover_revision": 1}))["refresh"]
        self.assertEqual(refresh["state"], "pending")
        authored = self.view()["cover"]

        def preserved():
            view = self.view()
            self.assertEqual(view["refresh"], refresh)
            for field in ("by", "at_ms"):
                self.assertEqual(view["cover"][field], authored[field])
            self.assertEqual(view["cover"]["writer"], "agent-a")
            self.assertEqual(self.sql("SELECT actor_id,revision FROM cover_writers WHERE message_id=?", (self.root,)),
                             [("agent-a", 1)])

        run = self.committed(self.press("send"))["run_message_id"]
        preserved()
        reply = self.post("Could not send", actor="agent-b", reply_to=run)
        self.committed(self.finish(run, reply, "failed", "agent-b", "send"))
        preserved()
        self.committed(self.cover(self.root, {"actions": [CHECK, dict(SEND, text="Resend")]}, 3, actor="agent-b"))
        self.assertEqual(self.view()["refresh"]["state"], "completed")
        self.assertEqual(self.view()["cover"]["writer"], "agent-b")

    def test_missing_owner_and_private_root_cannot_leak_or_leave_partial_state(self):
        self.rejected(self.press("absent"), "INVALID_ARGUMENT")
        root = self.post("Private", whisper=True, addressees=["agent-a"])
        self.committed(self.cover(root, {"actions": [SEND]}))
        self.rejected(self.command("action.run", {"action_id": "send"}, {"message_id": root},
                                   {"cover_revision": 1}), "WHISPER_SHAPE")
        self.sql("UPDATE actors SET enabled=0 WHERE id='agent-b'")
        self.rejected(self.press("send"), "INVALID_RECIPIENT")
        self.assertEqual(self.sql("SELECT count(*) FROM messages WHERE reply_to IN (?,?)", (root, self.root)), [(0,)])
        self.assertEqual(len(self.rows()), 2)

    def test_cli_cover_shows_open_and_completed_run_and_durable_retries(self):
        cmd = ("action.run", self.root, "send", "--expected", "1", "--operation", "run-file")
        code, out, err = self.run_cli(*cmd)
        self.assertEqual(code, 0, err)
        run = self.latest()[0]
        self.assertIn(run, out)
        self.assertEqual(self.run_cli(*cmd)[0], 0)
        shown = self.run_cli("cover", self.root)[1]
        self.assertIn("Running", shown)
        self.assertIn(run, shown)
        reply = self.post("Sent", actor="agent-b", reply_to=run)
        cmd = ("action.result", self.root, "send", run, reply, "done", "--operation", "result-file")
        self.assertNotEqual(self.run_cli(*cmd)[0], 0)
        code, out, err = self.run_cli(*cmd, actor="agent-b")
        self.assertEqual(code, 0, err)
        self.assertIn(reply, out)
        self.assertEqual(self.run_cli(*cmd, actor="agent-b")[0], 0)
        shown = self.run_cli("cover", self.root)[1]
        for word in ("done", run, reply):
            self.assertIn(word, shown)
        self.assertNotIn("Running", shown)
        self.assertEqual(len(self.rows()), 3)

    def test_owner_running_own_action_gets_one_delivery(self):
        run = self.committed(self.press(actor="agent-a"))["run_message_id"]
        self.assertEqual(self.sql("SELECT recipient_id,state FROM deliveries WHERE message_id=?", (run,)),
                         [("agent-a", "pending")])
        reply = self.post("Checked", actor="agent-a", reply_to=run)
        self.committed(self.finish(run, reply))

    def test_press_is_not_an_answer_or_preview_acceptance(self):
        self.root = self.post("Which one?", actor="agent-a", intent="ask", addressees=["owner"],
                              ask_wait={"root_id": None, "cover_revision": 0, "questions": [
                                  {"actor_id": "owner", "text": "Which one?", "options": ["A", "B"],
                                   "default": "A", "reason": None}]})
        self.target = {"message_id": self.root}
        preview = self.post("See both drafts", actor="agent-a", reply_to=self.root)
        self.committed(self.cover(self.root, {"actions": [CHECK], "payload": self.payload(preview, kind="preview")},
                                  self.view()["cover_revision"]))
        self.committed(self.press())
        self.assertEqual(self.source({"kind": "message", "id": self.root})["question"]["waiting_on"], ["owner"])
        self.assertIsNone(self.view()["cover"]["payload"]["done"])
        self.post("Use A.", reply_to=self.root, addressees=["agent-a"], intent="tell")
        self.assertIsNotNone(self.view()["cover"]["payload"]["done"])

    def test_generated_run_cannot_be_changed_or_pulled_back(self):
        run = self.committed(self.press())["run_message_id"]
        target = {"message_id": run}
        self.rejected(self.command("message.edit", {"body": "Something else"}, target,
                                   {"message_revision": 1}), "FORBIDDEN")
        for mode in ("unsend", "retract"):
            self.rejected(self.command("message." + mode, target=target), "FORBIDDEN")
        self.assertEqual(self.sql("SELECT state FROM deliveries WHERE message_id=?", (run,)), [("pending",)])

    def test_outside_owner_cannot_receive_a_run_it_cannot_finish(self):
        self.sql("INSERT INTO metadata(key,value) VALUES ('outside_agent:agent-b',?)", ('{"topic_id":"t1"}',))
        self.rejected(self.press("send", revision=1), "INVALID_RECIPIENT")
        self.assertEqual(len(self.rows()), 1)

    def test_run_and_owner_response_do_not_take_or_create_conversation_work(self):
        topic = self.store.view("owner", "conversation", {"workspace_id": "w1"})["conversation"]["topic_id"]

        def post(body, actor="owner", **args):
            return self.committed(self.command("message.post", dict(body=body, **args),
                                               {"topic_id": topic}, actor=actor))["message_id"]

        for initial in ("agent-b", "agent-a"):
            with self.subTest(initial=initial):
                self.root = post("Which draft?")
                self.target = {"message_id": self.root}
                self.committed(self.cover(self.root, {"actions": [dict(SEND, owner=initial)]}))
                run = self.committed(self.press("send"))["run_message_id"]
                if initial != SEND["owner"]:
                    self.committed(self.cover(self.root, {"actions": [SEND]}, 2))
                reply = post("Sent", "agent-b", reply_to=run, intent="tell", addressees=["owner"],
                             reply_without_quote="The result reports on the entire run.")
                self.committed(self.finish(run, reply, "done", "agent-b", "send"))
                self.assertEqual(self.sql("SELECT message_id,settled FROM conversation_items WHERE message_id IN (?,?,?)",
                                          (self.root, run, reply)), [(self.root, 0)])

    def test_private_run_stays_in_the_whisper(self):
        self.root = self.post("Private", whisper=True, addressees=["agent-a"])
        self.target = {"message_id": self.root}
        self.committed(self.cover(self.root, {"actions": [CHECK]}))
        run = self.committed(self.press())["run_message_id"]
        reply = self.post("Checked privately", actor="agent-a", reply_to=run, whisper=True, addressees=["owner"])
        self.committed(self.finish(run, reply))
        for mid in (self.root, run, reply):
            self.rejected(self.store.view("agent-b", "dossier_cover", {"message_id": mid}), "FORBIDDEN")
        self.assertEqual(self.view()["cover"]["actions"][0]["runs"][0]["reply_message_id"], reply)

    def test_run_publication_rolls_back_when_cover_write_fails(self):
        from aim_next.contract import Refusal
        with patch("aim_next.covers.Covers._record_cover", side_effect=Refusal("TEST", "after publish")):
            self.rejected(self.press(), "TEST")
        self.assertEqual(self.sql("SELECT count(*) FROM messages WHERE reply_to=?", (self.root,)), [(0,)])
        self.assertEqual(self.view()["cover_revision"], 1)
        self.committed(self.press())

    def test_generated_agent_run_cannot_acquire_an_unfulfillable_message_update(self):
        run = self.committed(self.press("send", actor="agent-a"))["run_message_id"]
        self.rejected(self.command("message.refresh", target={"message_id": run},
                                   expected={"message_revision": 1}), "UPDATE_AUTHOR_REQUIRED")
        self.assertEqual(self.sql("SELECT count(*) FROM message_acts WHERE message_id=? AND kind='message_refresh'",
                                  (run,)), [(0,)])

    def test_generated_press_cannot_be_named_as_the_owners_acceptance(self):
        run = self.committed(self.press())["run_message_id"]
        self.rejected(self.cover(self.root, {"payload": self.payload(self.root, done_by=run)}, 2), "DONE_BY_OWNER")
        answer = self.post("Approved", reply_to=self.root)
        self.committed(self.cover(self.root, {"payload": self.payload(self.root, done_by=answer)}, 2))
        self.assertEqual(self.view()["cover"]["payload"]["done"]["message_id"], answer)

    def health_ask(self, *, edited=False):
        from test_pipeline_steering import PipelineCase

        self.committed(PipelineCase.on(self, ships_in_releases=True))
        if edited:
            self.root = self.post("Please check")
            self.committed(self.command("message.edit", {"body": "Please check, @agent-a", "asks": ["agent-a"]},
                                        {"message_id": self.root}, {"message_revision": 1}))
        else:
            self.root = self.post("Please check", addressees=["agent-a"], intent="ask")
        self.target = {"message_id": self.root}
        self.committed(self.cover(self.root, {"actions": [SEND, CHECK]}, actor="agent-b"))
        return self.sql("SELECT deadline_ms FROM health_watches WHERE source_id=? AND agent_id='agent-a'",
                        (self.root,))[0][0]

    def check_health_reminder(self, *, edited):
        deadline = self.health_ask(edited=edited)

        def visible():
            health = self.store.view("owner", "health", {})
            self.assertEqual([(row["message_id"], row["agent"]) for row in health.get("owner_posts", {}).get("items", [])],
                             [(self.root, "agent-a")])
            self.assertIn("owner_posts", self.store.view("owner", "health_light", {})["red"])

        def notices():
            return self.sql("SELECT body FROM messages WHERE author_id='theseus' AND body LIKE ?",
                            ("Health: agent-a has not answered this post%message=" + self.root + ")%",))

        with patch("aim_next.delivery._now_ms", return_value=deadline):
            self.store.settle_health_due(deadline)
            visible()
            run = self.committed(self.press("send", actor="agent-a"))["run_message_id"]
            if not edited:
                self.assertEqual(self.source({"kind": "message", "id": self.root})["question"]["waiting_on"], ["agent-a"])
            visible()
            reply = self.post("Sent", actor="agent-b", reply_to=run)
            self.committed(self.finish(run, reply, actor="agent-b", key="send"))
            visible()
        for elapsed, count in ((599_999, 0), (600_000, 1), (660_000, 1)):
            with patch("aim_next.delivery._now_ms", return_value=deadline + elapsed):
                self.store.settle_health_due(deadline + elapsed)
                visible()
                self.assertEqual(len(notices()), count)
        with patch("aim_next.delivery._now_ms", return_value=deadline + 700_000):
            self.post("Checked", actor="agent-a", reply_to=self.root)
            self.assertNotIn("owner_posts", self.store.view("owner", "health", {}))
            self.assertNotIn("owner_posts", self.store.view("owner", "health_light", {})["red"])
            self.committed(self.press("check", actor="agent-a"))
            self.assertEqual(self.sql("SELECT closed,noticed,deadline_ms FROM health_watches WHERE source_id=? "
                                      "AND agent_id='agent-a'", (self.root,)), [(1, 1, deadline)])
            self.assertEqual(len(notices()), 1)

    def test_run_keeps_original_ask_in_health_until_author_answers(self):
        self.check_health_reminder(edited=False)

    def test_run_keeps_edit_ask_in_health_until_author_answers(self):
        self.check_health_reminder(edited=True)

    def test_removing_linked_answer_after_run_restores_the_watch(self):
        deadline = self.health_ask(edited=True)
        self.committed(self.press("send", actor="agent-a"))
        other = self.post("The actual answer in another dossier.")
        self.committed(self.command("message.answered_in", {"answer_id": other}, self.target, actor="agent-a"))
        self.committed(self.command("message.retract", target={"message_id": other}))
        with patch("aim_next.delivery._now_ms", return_value=deadline):
            rows = self.store.view("owner", "health", {}).get("owner_posts", {}).get("items", [])
            self.assertEqual([(r["message_id"], r["agent"]) for r in rows], [(self.root, "agent-a")])

    def test_removing_linked_answer_keeps_an_authored_direct_answer_closed(self):
        deadline = self.health_ask(edited=True)
        self.committed(self.press("send", actor="agent-a"))
        other = self.post("Another dossier.")
        self.committed(self.command("message.answered_in", {"answer_id": other}, self.target, actor="agent-a"))
        self.post("Checked", actor="agent-a", reply_to=self.root)
        self.committed(self.command("message.retract", target={"message_id": other}))
        with patch("aim_next.delivery._now_ms", return_value=deadline):
            self.assertNotIn("owner_posts", self.store.view("owner", "health", {}))
            self.assertEqual(self.sql("SELECT closed FROM health_watches WHERE source_id=? AND agent_id='agent-a'",
                                      (self.root,)), [(1,)])

    def test_generated_run_cannot_be_linked_as_an_answer_in_another_dossier(self):
        deadline = self.health_ask()
        source = self.target
        self.root = self.post("Another dossier.")
        self.target = {"message_id": self.root}
        self.committed(self.cover(self.root, {"actions": [SEND]}))
        run = self.committed(self.press("send", actor="agent-a"))["run_message_id"]
        self.rejected(self.command("message.answered_in", {"answer_id": run}, source, actor="agent-a"),
                      "INVALID_ARGUMENT")
        with patch("aim_next.delivery._now_ms", return_value=deadline):
            self.assertIn("owner_posts", self.store.view("owner", "health", {}))
            reply = self.post("Checked and sent", actor="agent-b", reply_to=run)
            self.committed(self.command("message.answered_in", {"answer_id": reply}, source, actor="agent-a"))
            self.assertNotIn("owner_posts", self.store.view("owner", "health", {}))
