from __future__ import annotations

"""A pending slot and a result notice each belong to one reader and one action."""

import json
import sqlite3

from test_action_schedules_1637 import DAILY, HOURLY, HOUR, MINUTE, NOW, ScheduleCase
from test_cover_actions_1449 import CHECK, SEND


class ScheduledActions(ScheduleCase):
    def page(self, actor="owner", **args):
        return self.store.view(actor, "for_you", args)

    def seen(self, result, actor="owner"):
        return self.command("action.notice_seen", {"action_id": "check", "reply_id": result["reply_message_id"]},
                            self.target, actor=actor)

    def due(self, plan=HOURLY, **options):
        self.committed(self.config(dict(plan, confirm_first=True, **options)))
        self.renew(NOW + HOUR)
        return self.action()["ask_id"]

    def choose(self, ask, ordinal, actor="owner", op=None, now=NOW + HOUR + MINUTE):
        with self.clock(now):
            return self.command("message.choose", {"ordinal": ordinal}, {"message_id": ask},
                                {"message_revision": 1}, actor, op)

    def test_result_notice_replacement_visibility_and_delayed_dismissal(self):
        self.committed(self.config(HOURLY))
        self.tick(NOW + HOUR)
        first = self.finish(self.notices()[0][0], NOW + HOUR + MINUTE)
        page = self.page(window=True, releases=True)
        self.assertEqual(page["count"], 0)
        self.assertEqual(page["items"], [])
        self.assertEqual(page["action_notices"], [dict(
            root_id=self.root, action_id="check", text=CHECK["text"], owner="agent-a",
            reply_id=first["reply_message_id"], outcome="done", at_ms=first["at_ms"],
            topic_id="t1", workspace_id="w1")])
        self.assertFalse(self.page("other-reader").get("action_notices"))
        self.assertFalse(self.page("agent-a").get("action_notices"))
        self.assertFalse(self.page(exclude_workspace_id="w1").get("action_notices"))
        self.assertFalse(self.sql("SELECT 1 FROM topic_waiting WHERE actor_id='owner'"))
        self.tick(NOW + 2 * HOUR)
        second = self.finish(self.notices()[1][0], NOW + 2 * HOUR + MINUTE, "failed")
        self.assertFalse(self.committed(self.seen(first))["changed"])
        self.assertFalse(self.committed(self.seen(second, "other-reader"))["changed"])
        notice, = self.page(workspace_id="w1")["action_notices"]
        self.assertEqual((notice["reply_id"], notice["outcome"]), (second["reply_message_id"], "failed"))
        self.assertTrue(self.committed(self.seen(second))["changed"])
        self.assertFalse(self.committed(self.seen(second))["changed"])
        self.assertFalse(self.page().get("action_notices"))

    def test_read_reply_hides_notice_without_a_read_hook(self):
        self.committed(self.config(dict(kind="once", once_at=NOW + HOUR, tz="UTC")))
        self.tick(NOW + HOUR)
        result = self.finish(self.notices()[0][0], NOW + HOUR + MINUTE)
        self.assertEqual(len(self.page()["action_notices"]), 1)
        seq = self.sql("SELECT seq FROM messages WHERE id=?", (result["reply_message_id"],))[0][0]
        self.committed(self.command("topic.read_through", {"seq": seq}, {"topic_id": "t1"}))
        self.assertFalse(self.page().get("action_notices"))
        self.assertTrue(self.committed(self.seen(result))["changed"])

    def test_off_and_manual_suppress_notices_and_options_are_snapshotted(self):
        self.committed(self.config(dict(DAILY, tell_when_done=False)))
        self.tick(NOW + HOUR)
        self.committed(self.config({"tell_when_done": True}, revision=2, now=NOW + HOUR))
        self.finish(self.notices()[0][0], NOW + HOUR + MINUTE)
        self.assertFalse(self.page().get("action_notices"))
        run = self.committed(self.command("action.run", {"action_id": "check"}, self.target, {"cover_revision": 3}))
        self.finish(run["message_id"], NOW + 2 * HOUR)
        self.assertFalse(self.page().get("action_notices"))

    def test_confirmed_once_uses_exact_ask_and_credit_only_once(self):
        ask = self.due(dict(kind="once", once_at=NOW + HOUR, tz="UTC"))
        self.assertFalse(self.notices())
        self.assertNotIn("schedule", self.action())
        self.assertEqual(self.action()["waiting_on"], "owner")
        row = self.sql("SELECT author_id,reply_to,go_ahead,intent,quotes FROM messages WHERE id=?", (ask,))[0]
        self.assertEqual(row[:4], ("agent-a", self.root, 0, "ask"))
        self.assertEqual(json.loads(row[4])[0]["excerpt"], CHECK["text"])
        q = json.loads(self.sql("SELECT value FROM ask_cover_links WHERE ask_id=?", (ask,))[0][0])
        self.assertEqual((q["options"], q["text"]), (["Run", "Skip"], "Run Check the draft now?"))
        self.rejected(self.choose(ask, 0, "agent-b"), "NOT_ASKED")
        receipt = self.choose(ask, 0, op="same-choice")
        self.committed(receipt)
        self.assertEqual(receipt, self.choose(ask, 0, op="same-choice"))
        self.rejected(self.choose(ask, 0), "QUESTION_NOT_WAITING")
        self.assertNotIn("ask_id", self.action())
        self.assertEqual(self.action()["open"]["credit"], {"confirmed_by": "owner"})
        self.assertFalse(self.sql("SELECT 1 FROM metadata WHERE key=?", ("action-confirm:" + ask,)))
        run, = self.notices()
        result = self.finish(run[0], NOW + HOUR + 2 * MINUTE)
        self.assertEqual(result["credit"], {"confirmed_by": "owner"})
        self.assertEqual(self.page()["action_notices"][0]["reply_id"], result["reply_message_id"])

    def test_rollover_withdraws_only_old_slot_and_skip_does_not_run(self):
        ask = self.due()
        self.tick(NOW + HOUR)
        self.assertEqual(ask, self.action()["ask_id"])
        self.tick(NOW + 2 * HOUR)
        action = self.action()
        other = action["ask_id"]
        self.assertNotEqual(other, ask)
        self.assertEqual(self.sql("SELECT by FROM message_withdrawals WHERE message_id=?", (ask,)), [("agent-a",)])
        self.assertEqual(self.sql("SELECT ask_id FROM ask_cover_links WHERE active=1"), [(other,)])
        self.rejected(self.choose(ask, 0), "QUESTION_NOT_WAITING")
        self.committed(self.choose(other, 1, now=NOW + 2 * HOUR + MINUTE))
        self.rejected(self.choose(other, 0), "QUESTION_NOT_WAITING")
        self.assertNotIn("waiting_on", self.action())
        self.assertEqual([r["reason"] for r in self.action()["runs"]], ["said skip", "not confirmed"])
        self.assertFalse(self.notices())
        self.assertFalse(self.sql("SELECT key FROM metadata WHERE key GLOB 'action-confirm:*'"))

    def test_reconfigure_withdraws_before_a_delayed_click(self):
        ask = self.due()
        self.committed(self.config(None, revision=2, now=NOW + HOUR))
        self.rejected(self.choose(ask, 0), "QUESTION_NOT_WAITING")
        self.assertNotIn("ask_id", self.action())
        self.assertFalse(self.notices())

    def test_new_definition_cannot_inherit_consent(self):
        ask = self.due()
        self.committed(self.cover(self.root, {"actions": [dict(CHECK, risky="New risk"), SEND]}, 2))
        self.rejected(self.choose(ask, 0), "QUESTION_NOT_WAITING")
        self.assertFalse(self.notices())

    def test_free_text_reply_cannot_authorize_a_run(self):
        ask = self.due()
        self.post("Run", reply_to=ask, addressees=["agent-a"], intent="tell")
        self.assertNotIn("ask_id", self.action())
        self.rejected(self.choose(ask, 0), "QUESTION_NOT_WAITING")
        self.assertFalse(self.notices())
