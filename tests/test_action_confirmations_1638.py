from __future__ import annotations

"""A pending slot and a result notice each belong to one reader and one action."""

import json
import sqlite3
from unittest.mock import patch

from aim_next import cover_values
from aim_next.contract import Refusal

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
        self.assertEqual(self.page(workspace_ids=["w2", "w1"])["action_notices"], page["action_notices"])
        self.assertNotIn("action_notices", self.page(workspace_ids=["w2"]))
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

    def sight(self, reply, version=1, actor="owner", **args):
        seq, = self.sql("SELECT seq FROM messages WHERE id=?", (reply,))[0]
        sighting = dict(seq=seq, from_seq=seq, seen_revisions={reply: version})
        return self.committed(self.command("topic.read_through", dict(sighting, **args), {"topic_id": "t1"}, actor=actor))

    def result_reply(self, *, addressed=False, subscriber=True):
        if not subscriber:
            self.participation("owner", False)
        self.committed(self.config(HOURLY))
        self.tick(NOW + HOUR)
        run = self.notices()[0][0]
        args = dict(intent="tell", addressees=["agent-b"]) if addressed else {}
        reply = self.post("Result", actor="agent-a", reply_to=run, exchange="Scheduled action result", **args)
        states = self.sql("SELECT state FROM deliveries WHERE recipient_id='owner' AND message_id=?", (reply,))
        self.assertEqual(states, ([("acknowledged" if addressed else "pending",)] if subscriber else []))
        return run, reply

    def record_result(self, run, reply):
        with self.clock(NOW + HOUR + MINUTE):
            return self.committed(self.command("action.result", dict(action_id="check", run_message_id=run,
                                                reply_message_id=reply, outcome="done"), self.target, actor="agent-a"))

    def test_settled_subscription_copy_is_not_a_sighting(self):
        run, reply = self.result_reply(addressed=True)
        result = self.record_result(run, reply)
        self.assertEqual(self.page()["count"], 0)
        self.assertEqual(self.page()["action_notices"][0]["reply_id"], reply)
        self.sight(reply, actor="agent-b")
        self.assertTrue(self.page()["action_notices"])
        self.assertEqual(self.sight(reply)["acknowledged"], 0)
        self.assertFalse(self.page().get("action_notices"))
        self.assertEqual(self.page()["count"], 0)
        self.assertTrue(self.committed(self.seen(result))["changed"])

    def test_sighting_without_delivery_hides_only_the_displayed_revision(self):
        run, reply = self.result_reply(subscriber=False)
        self.record_result(run, reply)
        self.sight(reply, seen_revisions={run: 1})
        self.assertTrue(self.page()["action_notices"])
        self.assertEqual(self.sight(reply)["acknowledged"], 0)
        self.assertFalse(self.page().get("action_notices"))
        words = self.source({"kind": "message", "id": reply})["body"]
        self.committed(self.command("message.edit", {"body": words + " revised"}, {"message_id": reply},
                                    {"message_revision": 1}, "agent-a"))
        self.sight(reply)
        self.assertTrue(self.page()["action_notices"])
        self.sight(reply, 2)
        self.assertFalse(self.page().get("action_notices"))

    def test_before_result_sighting_without_delivery_is_remembered(self):
        run, reply = self.result_reply(subscriber=False)
        self.sight(reply)
        self.record_result(run, reply)
        self.assertFalse(self.page().get("action_notices"))

    def test_read_range_without_delivery_observes_first_revision_only(self):
        run, reply = self.result_reply(subscriber=False)
        self.record_result(run, reply)
        seq, = self.sql("SELECT seq FROM messages WHERE id=?", (reply,))[0]
        self.committed(self.command("topic.read_through", {"seq": seq - 1}, {"topic_id": "t1"}))
        self.assertTrue(self.page()["action_notices"])
        self.committed(self.command("topic.read_through", {"seq": seq, "from_seq": seq}, {"topic_id": "t1"}))
        self.assertFalse(self.page().get("action_notices"))
        words = self.source({"kind": "message", "id": reply})["body"]
        self.committed(self.command("message.edit", {"body": words + " revised"}, {"message_id": reply},
                                    {"message_revision": 1}, "agent-a"))
        self.committed(self.command("topic.read_through", {"seq": seq, "from_seq": seq}, {"topic_id": "t1"}))
        self.assertTrue(self.page()["action_notices"])
        self.committed(self.command("topic.read_through", {"seq": seq}, {"topic_id": "t1"}))
        self.assertFalse(self.page().get("action_notices"))

    def test_sighting_advances_only_the_setters_read_stamp_once(self):
        run, reply = self.result_reply(subscriber=False)
        self.record_result(run, reply)
        def stamps():
            return dict(self.sql("SELECT key,value FROM metadata WHERE key LIKE 'browser_read_seq:%'"))
        before = stamps()
        self.sight(reply)
        after = stamps()
        self.assertGreater(int(after["browser_read_seq:owner"]), int(before.get("browser_read_seq:owner", "0")))
        self.assertEqual(dict(before, **{"browser_read_seq:owner": after["browser_read_seq:owner"]}), after)
        self.sight(reply)
        self.assertEqual(stamps(), after)

    def test_sighting_follows_a_moved_result(self):
        from test_moved_dossiers_1170 import MovedPointersCase
        run, reply = self.result_reply(subscriber=False)
        self.record_result(run, reply)
        MovedPointersCase.quiet_topic(self, "destination")
        MovedPointersCase.move(self, self.root)
        self.sight(reply)
        self.assertEqual(self.page()["action_notices"][0]["topic_id"], "destination")
        seq, = self.sql("SELECT seq FROM messages WHERE id=?", (reply,))[0]
        self.committed(self.command("topic.read_through", {"seq": seq}, {"topic_id": "destination"}))
        self.assertFalse(self.page().get("action_notices"))

    def test_only_current_result_keeps_a_sighting_record(self):
        run, reply = self.result_reply(subscriber=False)
        other = self.post("Waiting for the cable", actor="agent-a", reply_to=run, exchange="Scheduled action status")
        self.sight(other)
        def records():
            return self.sql("SELECT value FROM metadata WHERE key GLOB 'action-sight:*'")
        self.assertEqual(len(records()), 2)
        self.record_result(run, reply)
        self.assertEqual(records(), [("owner",)])
        self.assertTrue(self.page()["action_notices"])
        self.tick(NOW + 2 * HOUR)
        replacement = self.finish(self.notices()[1][0], NOW + 2 * HOUR + MINUTE)
        self.assertEqual(records(), [("owner",)])
        self.sight(reply)
        self.assertTrue(self.page()["action_notices"])
        self.assertTrue(self.committed(self.seen(replacement))["changed"])
        self.assertFalse(records())

    def test_deliberate_ack_counts_as_reading_the_result(self):
        run, reply = self.result_reply()
        self.record_result(run, reply)
        delivery, = self.sql("SELECT id FROM deliveries WHERE recipient_id='owner' AND message_id=?", (reply,))[0]
        self.committed(self.command("delivery.ack", {}, {"delivery_id": delivery}))
        self.assertFalse(self.page().get("action_notices"))

    def test_reply_and_thumb_read_the_exact_result_without_a_delivery(self):
        run, reply = self.result_reply(subscriber=False)
        self.record_result(run, reply)
        self.post("Thanks", reply_to=reply)
        self.assertFalse(self.page().get("action_notices"))
        self.tick(NOW + 2 * HOUR)
        replacement = self.finish(self.notices()[1][0], NOW + 2 * HOUR + MINUTE)
        self.assertTrue(self.page()["action_notices"])
        self.committed(self.thumb(replacement["reply_message_id"]))
        self.assertFalse(self.page().get("action_notices"))

    def legacy_reply(self):
        run, reply = self.result_reply(addressed=True)
        # Simulate a C1 launch and reply from before sighting tracking existed.
        with sqlite3.connect(self.path) as db:
            self.assertEqual(db.execute("DELETE FROM metadata WHERE key GLOB 'action-sight:*' "
                                        "OR key GLOB 'action-unseen:*'").rowcount, 2)
        return run, reply

    def test_other_readers_thumb_cannot_overwrite_an_upgrade_read(self):
        run, reply = self.legacy_reply()
        self.sight(reply)
        self.committed(self.thumb(reply, actor="agent-b"))
        self.record_result(run, reply)
        self.assertFalse(self.page().get("action_notices"))

    def legacy_move(self, topic):
        from test_moved_dossiers_1170 import MovedPointersCase
        run, reply = self.legacy_reply()
        MovedPointersCase.quiet_topic(self, "destination")
        self.committed(self.command("participation.set", {"actor_id": "agent-a", "present": True},
                                    target={"topic_id": "destination"}))
        self.committed(self.command("topic.read_through", {"seq": 10**9}, {"topic_id": topic}))
        MovedPointersCase.move(self, self.root)
        self.record_result(run, reply)

    def test_legacy_range_seen_before_move_counts_in_the_source(self):
        self.legacy_move("t1")
        self.assertFalse(self.page().get("action_notices"))

    def test_legacy_range_seen_before_move_cannot_count_in_the_destination(self):
        self.legacy_move("destination")
        self.assertTrue(self.page().get("action_notices"))

    def test_read_across_upgrade_before_recording_the_result(self):
        run, reply = self.legacy_reply()
        self.sight(reply)
        self.record_result(run, reply)
        self.assertFalse(self.page().get("action_notices"))

    def test_thumb_across_upgrade_before_recording_the_result(self):
        run, reply = self.legacy_reply()
        self.committed(self.thumb(reply))
        self.record_result(run, reply)
        self.assertFalse(self.page().get("action_notices"))

    def test_read_across_upgrade_does_not_hide_a_later_edit(self):
        run, reply = self.legacy_reply()
        seq, = self.sql("SELECT seq FROM messages WHERE id=?", (reply,))[0]
        self.committed(self.command("topic.read_through", {"seq": seq}, {"topic_id": "t1"}))
        words = self.source({"kind": "message", "id": reply})["body"]
        self.committed(self.command("message.edit", {"body": words + " revised"}, {"message_id": reply},
                                    {"message_revision": 1}, "agent-a"))
        self.sight(reply)
        self.record_result(run, reply)
        self.assertTrue(self.page()["action_notices"])
        self.sight(reply, 2)
        self.assertFalse(self.page().get("action_notices"))

    def test_earlier_high_water_mark_does_not_read_a_future_reply(self):
        self.committed(self.command("topic.read_through", {"seq": 10**9}, {"topic_id": "t1"}))
        run, reply = self.legacy_reply()
        self.sight(reply, seen_revisions={run: 1})
        self.sight(reply, actor="agent-b")
        self.record_result(run, reply)
        self.assertTrue(self.page()["action_notices"])

    def test_range_read_across_upgrade_before_recording_the_result(self):
        run, reply = self.legacy_reply()
        seq, = self.sql("SELECT seq FROM messages WHERE id=?", (reply,))[0]
        self.committed(self.command("topic.read_through", {"seq": seq, "from_seq": 1}, {"topic_id": "t1"}))
        self.record_result(run, reply)
        self.assertFalse(self.page().get("action_notices"))

    def test_result_for_an_already_posted_reply_can_still_be_read(self):
        run, reply = self.legacy_reply()
        self.record_result(run, reply)
        self.assertTrue(self.page()["action_notices"])
        self.sight(reply)
        self.assertFalse(self.page().get("action_notices"))

    def test_removed_action_discards_unfinished_reply_watch(self):
        run, reply = self.result_reply(subscriber=False)
        self.sight(reply)
        self.assertTrue(self.sql("SELECT 1 FROM metadata WHERE key GLOB 'action-sight:*'"))
        self.committed(self.cover(self.root, {"actions": [SEND]}, 2))
        self.assertFalse(self.sql("SELECT 1 FROM metadata WHERE key GLOB 'action-sight:*'"))

    def test_delegate_reply_does_not_read_for_the_setter(self):
        from test_delegated_post_303 import DelegatedPost
        run, reply = self.result_reply()
        self.record_result(run, reply)
        with patch("aim_next.delegation.ENABLED", True):
            self.committed(DelegatedPost.grant(self, writer="agent-b"))
            envelope = DelegatedPost.request(self, "delegate", body="An update", reply_to=reply,
                                             reply_without_quote="Reporting progress on behalf of the setter")
            self.committed(self.store.command("agent-b", envelope))
        self.assertTrue(self.page()["action_notices"])
        self.sight(reply)
        self.assertFalse(self.page().get("action_notices"))

    def test_old_delivery_cannot_read_a_result_moved_beyond_the_setters_reach(self):
        from test_moved_dossiers_1170 import MovedPointersCase
        MovedPointersCase.quiet_topic(self, "destination")
        self.participation("other-reader", True)
        self.committed(self.config(HOURLY, actor="other-reader"))
        self.tick(NOW + HOUR)
        result = self.finish(self.notices()[0][0], NOW + HOUR + MINUTE)
        reply = result["reply_message_id"]
        delivery, = self.sql("SELECT id FROM deliveries WHERE recipient_id='other-reader' AND message_id=?", (reply,))[0]
        self.assertTrue(self.page("other-reader")["action_notices"])
        MovedPointersCase.move(self, self.root)
        self.assertFalse(self.page("other-reader").get("action_notices"))
        ack = self.command("delivery.ack", {}, {"delivery_id": delivery}, actor="other-reader")
        self.committed(ack)
        self.assertEqual(ack["affected"], [])
        self.committed(self.command("participation.set", {"actor_id": "other-reader", "present": True},
                                    target={"topic_id": "destination"}))
        self.assertTrue(self.page("other-reader")["action_notices"])

    def test_settled_sightings_leave_the_reader_range_and_edits_rearm_it(self):
        from aim_next import action_notices
        run, reply = self.result_reply(subscriber=False)
        self.record_result(run, reply)
        self.sight(reply)
        self.assertEqual(self.sql("SELECT count(*) FROM metadata WHERE key GLOB 'action-unseen:*'"), [(0,)])
        words = self.source({"kind": "message", "id": reply})["body"]
        self.committed(self.command("message.edit", {"body": words + " revised"}, {"message_id": reply},
                                    {"message_revision": 1}, "agent-a"))
        self.assertEqual(self.sql("SELECT count(*) FROM metadata WHERE key GLOB 'action-unseen:*'"), [(1,)])
        with sqlite3.connect(self.path) as db:
            db.row_factory = sqlite3.Row
            steps = []
            db.executemany("INSERT INTO metadata(key,value) VALUES (?,?)",
                           (("action-sight:old-%d" % i, "owner") for i in range(5000)))
            db.set_progress_handler(lambda: steps.append(1) or 0, 100)
            for versions in ({}, {"unknown": 1}, None):
                action_notices.read_through(self.store, db, "owner", "t1", 0, 10**9, versions, original_only=True)
            db.set_progress_handler(None, 0)
            self.assertLess(len(steps), 12)
        self.sight(reply, 2)
        self.assertFalse(self.page().get("action_notices"))

    def test_read_reply_hides_notice_but_retains_exact_dismissal(self):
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
        self.assertNotIn("confirmation_slot_ms", self.action())
        self.assertEqual(self.action()["open"]["credit"], {"confirmed_by": "owner"})
        self.assertFalse(self.sql("SELECT 1 FROM metadata WHERE key=?", ("action-confirm:" + ask,)))
        run, = self.notices()
        result = self.finish(run[0], NOW + HOUR + 2 * MINUTE)
        self.assertEqual(result["credit"], {"confirmed_by": "owner"})
        self.assertEqual(self.page()["action_notices"][0]["reply_id"], result["reply_message_id"])

    def test_once_confirmation_keeps_the_slot_when_the_runner_is_early(self):
        slot = NOW + 2 * HOUR
        plan = dict(kind="once", once_at=slot, tz="UTC", aim="ready", confirm_first=True)
        due = self.committed(self.config(plan))["schedule"]["next_ms"]
        self.assertLess(due, slot)
        self.renew(due)
        action = self.action(due)
        self.assertNotIn("schedule", action)
        self.assertEqual(action.get("confirmation_slot_ms"), slot)
        self.assertEqual(self.shown(self.root, "agent-b")["actions"][0].get("confirmation_slot_ms"), slot)

    def test_once_confirmation_keeps_the_slot_when_the_runner_is_late(self):
        slot = NOW + HOUR
        now = slot + 3 * MINUTE
        self.committed(self.config(dict(kind="once", once_at=slot, tz="UTC", confirm_first=True)))
        self.renew(now)
        action = self.action(now)
        self.assertNotIn("schedule", action)
        self.assertEqual(action.get("confirmation_slot_ms"), slot)
        self.committed(self.choose(action["ask_id"], 1, now=now))
        self.assertNotIn("confirmation_slot_ms", self.action(now))

    def test_unreadable_confirmation_omits_the_slot(self):
        ask = self.due()
        self.assertEqual(self.action(NOW + HOUR).get("confirmation_slot_ms"), NOW + HOUR)
        self.rejected(self.store.view("outsider", "source", {"source_ref": {"kind": "message", "id": ask}}),
                      "FORBIDDEN")
        # Check the projection itself as well as the outer cover read.
        value, writer, _ = self.rows()[-1]
        with self.clock(NOW + HOUR), sqlite3.connect(self.path) as db:
            db.row_factory = sqlite3.Row
            cover = cover_values.shown(db, "outsider", value, writer, NOW, "owner", root=self.root)
        self.assertNotIn("confirmation_slot_ms", cover["actions"][0])

    def test_rollover_withdraws_only_old_slot_and_skip_does_not_run(self):
        ask = self.due()
        self.tick(NOW + HOUR)
        self.assertEqual(ask, self.action()["ask_id"])
        self.assertEqual(self.action(NOW + HOUR).get("confirmation_slot_ms"), NOW + HOUR)
        self.tick(NOW + 2 * HOUR)
        action = self.action(NOW + 2 * HOUR)
        other = action["ask_id"]
        self.assertNotEqual(other, ask)
        self.assertEqual(action.get("confirmation_slot_ms"), NOW + 2 * HOUR)
        self.assertEqual(action["schedule"]["slot_ms"], NOW + 3 * HOUR)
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
        self.assertNotIn("confirmation_slot_ms", self.action())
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

    def test_pending_once_survives_concurrent_manual_result(self):
        ask = self.due(dict(kind="once", once_at=NOW + HOUR, tz="UTC"))
        with self.clock(NOW + HOUR + MINUTE):
            manual = self.committed(self.command("action.run", {"action_id": "check"}, self.target,
                                                  {"cover_revision": 2}))
        self.finish(manual["message_id"], NOW + HOUR + 2 * MINUTE)
        self.assertEqual(self.action()["ask_id"], ask)
        self.committed(self.choose(ask, 1, now=NOW + HOUR + 3 * MINUTE))
        self.assertFalse(self.page().get("action_notices"))

    def test_replacement_refusal_cannot_orphan_a_wait(self):
        ask = self.due()
        with patch.object(self.store, "_publish", side_effect=Refusal("INVALID_RECIPIENT", "Not available")):
            self.tick(NOW + 2 * HOUR)
        self.assertFalse(self.sql("SELECT 1 FROM ask_cover_links WHERE active=1"))
        self.assertFalse(self.sql("SELECT 1 FROM metadata WHERE key=?", ("action-confirm:" + ask,)))
        self.assertEqual([r["reason"] for r in self.action()["runs"]], ["unavailable", "not confirmed"])
        self.tick(NOW + 3 * HOUR)
        self.assertEqual(self.sql("SELECT ask_id FROM ask_cover_links WHERE active=1"), [(self.action()["ask_id"],)])

    def test_write_access_loss_cancels_the_wait(self):
        ask = self.due()
        with patch.object(self.store, "_may_say", return_value=False):
            self.tick(NOW + 2 * HOUR)
        self.assertFalse(self.state())
        self.rejected(self.choose(ask, 0), "QUESTION_NOT_WAITING")
        self.assertFalse(self.sql("SELECT 1 FROM ask_cover_links WHERE active=1"))

    def test_activity_skip_is_not_new_activity(self):
        self.committed(self.config(dict(kind="after_activity", min_gap_hours=1, tz="UTC", confirm_first=True)))
        self.post("New report", reply_to=self.root)
        self.tick(NOW + MINUTE)
        ask = self.action()["ask_id"]
        self.committed(self.choose(ask, 1, now=NOW + MINUTE + 1))
        self.tick(NOW + 2 * MINUTE)
        self.assertNotIn("ask_id", self.action())
        self.post("Actual activity", reply_to=self.root)
        self.tick(NOW + 3 * MINUTE)
        self.assertNotEqual(ask, self.action()["ask_id"])

    def test_rollover_prevents_reopening_stale_confirmation(self):
        ask = self.due()
        closed = self.committed(self.command("message.close_stale", {"generation": 0}, {"message_id": ask},
                                             {"message_revision": 1}))
        self.assertNotIn("confirmation_slot_ms", self.action(NOW + HOUR))
        self.tick(NOW + 2 * HOUR)
        reply = closed["choice"]["reply_id"]
        self.rejected(self.command("message.reopen_stale", {"reply_id": reply}, {"message_id": ask}),
                      "STALE_ANSWER_CHANGED")
        self.assertEqual(self.sql("SELECT ask_id FROM ask_cover_links WHERE active=1"), [(self.action()["ask_id"],)])

    def test_single_owner_delivery_and_retracted_confirmation_stays_spent(self):
        ask = self.due()
        result = self.committed(self.choose(ask, 0))
        reply = result["choice"]["reply_id"]
        run = self.action()["open"]["run_message_id"]
        self.assertEqual(self.sql("SELECT message_id FROM deliveries WHERE recipient_id='agent-a' AND state='pending' "
                                  "AND message_id IN (?,?)", (reply, run)), [(run,)])
        self.committed(self.command("message.retract", {}, {"message_id": reply}))
        self.assertFalse(self.sql("SELECT 1 FROM ask_cover_links WHERE active=1"))
        self.rejected(self.choose(ask, 0), "QUESTION_NOT_WAITING")
        self.assertEqual(len(self.notices()), 1)
        with sqlite3.connect(self.path) as db:
            self.assertFalse(self.store._retirement_open_ask(db, ask, "t1"))

    def test_launch_respects_preference_changed_during_confirmation(self):
        ask = self.due()
        self.committed(self.config({"tell_when_done": False}, revision=2, now=NOW + HOUR))
        self.committed(self.choose(ask, 0))
        self.assertFalse(self.state()["tell_when_done"])
        self.finish(self.action()["open"]["run_message_id"], NOW + HOUR + 2 * MINUTE)
        self.assertFalse(self.page().get("action_notices"))

    def test_reading_an_edited_reply_hides_its_notice(self):
        self.committed(self.config(DAILY))
        self.tick(NOW + HOUR)
        reply = self.finish(self.notices()[0][0], NOW + HOUR + MINUTE)["reply_message_id"]
        seq = self.sql("SELECT seq FROM messages WHERE id=?", (reply,))[0][0]
        words = self.source({"kind": "message", "id": reply})["body"]
        self.committed(self.command("message.edit", {"body": words + " revised"}, {"message_id": reply},
                                    {"message_revision": 1}, "agent-a"))
        self.assertTrue(self.page()["action_notices"])
        self.committed(self.command("topic.read_through", {"seq": seq}, {"topic_id": "t1"}))
        self.assertFalse(self.page().get("action_notices"))

    def test_previous_owner_losing_reach_cannot_block_cancellation(self):
        ask = self.due()
        actual = self.store._topic

        def access(db, actor, *args, **kwargs):
            if actor == "agent-a":
                raise Refusal("FORBIDDEN", "Owner no longer reads this topic")
            return actual(db, actor, *args, **kwargs)

        with patch.object(self.store, "_topic", side_effect=access):
            self.committed(self.config(None, revision=2, now=NOW + HOUR))
        self.assertFalse(self.state())
        self.assertEqual(self.sql("SELECT by FROM message_withdrawals WHERE message_id=?", (ask,)), [("agent-a",)])
        self.rejected(self.choose(ask, 0), "QUESTION_NOT_WAITING")

    def test_neither_party_retaining_reach_cannot_break_renewal(self):
        ask = self.due()
        with patch.object(self.store, "_topic", side_effect=Refusal("FORBIDDEN", "Access revoked")):
            self.tick(NOW + 2 * HOUR)
        self.assertFalse(self.state())
        self.assertFalse(self.sql("SELECT 1 FROM ask_cover_links WHERE active=1"))
        self.assertFalse(self.sql("SELECT 1 FROM metadata WHERE key=?", ("action-confirm:" + ask,)))

    def test_notice_uses_launched_action_and_seeks_reader_range(self):
        from aim_next import action_notices
        self.committed(self.config(DAILY))
        self.tick(NOW + HOUR)
        result = self.finish(self.notices()[0][0], NOW + HOUR + MINUTE)
        self.committed(self.cover(self.root, {"actions": [dict(CHECK, text="Different task"), SEND]}, 3))
        with sqlite3.connect(self.path) as db:
            db.row_factory = sqlite3.Row
            db.executemany("INSERT INTO metadata(key,value) VALUES (?,?)",
                           (("action-notice:other-reader:root-%d:check" % i, "unrelated") for i in range(5000)))
            statements = []
            db.set_trace_callback(statements.append)
            notice, = action_notices.pending(db, "owner", None, None, None)
            self.assertEqual((notice["text"], notice["reply_id"]), (CHECK["text"], result["reply_message_id"]))
            self.assertFalse(action_notices.pending(db, "owner", None, None, self.root))
            query = next(s for s in statements if "FROM metadata n" in s)
            plan = [r["detail"] for r in db.execute("EXPLAIN QUERY PLAN " + query)]
            self.assertTrue(any("SEARCH n " in row and "key>?" in row and "key<?" in row for row in plan), plan)
            self.assertFalse(any("SCAN " in row for row in plan), plan)

    def test_generated_question_cannot_be_edited_or_used_after_its_slot(self):
        ask = self.due()
        self.assertEqual(self.action(NOW + 2 * HOUR - 1).get("confirmation_slot_ms"), NOW + HOUR)
        self.assertNotIn("confirmation_slot_ms", self.action(NOW + 2 * HOUR))
        self.rejected(self.command("message.edit", {"body": "Do something else?"},
                                   {"message_id": ask}, {"message_revision": 1}, "agent-a"), "FORBIDDEN")
        for ordinal in [0, 1]:
            self.rejected(self.choose(ask, ordinal, now=NOW + 2 * HOUR), "QUESTION_NOT_WAITING")
        self.assertFalse(self.notices())
        self.tick(NOW + 2 * HOUR + MINUTE)
        fresh = self.action()["ask_id"]
        self.assertNotEqual(ask, fresh)
        self.committed(self.choose(fresh, 0, now=NOW + 2 * HOUR + 2 * MINUTE))
        self.assertEqual(len(self.notices()), 1)

    def test_permission_is_checked_before_the_choice_adds_a_reply(self):
        ask = self.due()

        def may_say(db, topic, actor, **kwargs):
            return bool(db.execute("SELECT 1 FROM messages WHERE reply_to=? AND author_id=?", (ask, actor)).fetchone())

        with patch.object(self.store, "_may_say", side_effect=may_say):
            self.rejected(self.choose(ask, 0), "FORBIDDEN")
        self.assertFalse(self.notices())
        self.assertFalse(self.sql("SELECT 1 FROM messages WHERE reply_to=?", (ask,)))
        self.assertEqual(self.action()["ask_id"], ask)

    def test_reopening_after_missed_slot_cannot_renew_consent(self):
        def end(state):
            revision = self.sql("SELECT version FROM workspaces WHERE id='w1'")[0][0]
            self.committed(self.command("outcome.end_set", {"state": state}, {"workspace_id": "w1"},
                                        {"workspace_revision": revision}))

        ask = self.due()
        end("archived")
        self.tick(NOW + 2 * HOUR)
        self.assertFalse(self.sql("SELECT 1 FROM message_withdrawals WHERE message_id=?", (ask,)))
        end("open")
        self.rejected(self.choose(ask, 0, now=NOW + 2 * HOUR + MINUTE), "QUESTION_NOT_WAITING")
        self.tick(NOW + 3 * HOUR)
        self.assertNotEqual(self.action()["ask_id"], ask)
        self.assertFalse(self.notices())

    def test_conversation_retains_original_item_and_only_one_confirmation(self):
        topic = self.store.view("owner", "conversation", {"workspace_id": "w1"})["conversation"]["topic_id"]
        self.root = self.committed(self.command("message.post", {"body": "Which draft?"}, {"topic_id": topic}))["message_id"]
        self.target = {"message_id": self.root}
        self.committed(self.cover(self.root, {"actions": [CHECK]}))
        ask = self.due()
        self.assertEqual(self.sql("SELECT ask_id FROM conversation_waits WHERE actor_id='owner'"), [(ask,)])
        self.tick(NOW + 2 * HOUR)
        second = self.action()["ask_id"]
        self.assertNotEqual(ask, second)
        self.assertEqual(self.sql("SELECT ask_id FROM conversation_waits WHERE actor_id='owner'"), [(second,)])
        self.committed(self.choose(second, 0, now=NOW + 2 * HOUR + MINUTE))
        self.assertFalse(self.sql("SELECT 1 FROM conversation_waits"))
        self.assertEqual(self.sql("SELECT message_id,settled FROM conversation_items"), [(self.root, 0)])

    def test_two_successive_confirmations_run_once_each(self):
        self.committed(self.config(dict(HOURLY, confirm_first=True)))
        for i in (1, 2):
            now = NOW + i * HOUR
            self.tick(now)
            ask = self.action()["ask_id"]
            self.committed(self.choose(ask, 0, now=now + MINUTE))
            self.rejected(self.choose(ask, 0, now=now + MINUTE), "QUESTION_NOT_WAITING")
            result = self.finish(self.action()["open"]["run_message_id"], now + 2 * MINUTE)
            self.assertEqual(len(self.notices()), i)
            self.assertEqual(result["credit"], {"confirmed_by": "owner"})
            notice, = self.page()["action_notices"]
            self.assertEqual(notice["reply_id"], result["reply_message_id"])

    def test_skip_still_works_when_owner_leaves_after_one_time_ask(self):
        ask = self.due(dict(kind="once", once_at=NOW + HOUR, tz="UTC"))
        topic = self.store._topic

        def access(db, actor, *args, **kwargs):
            if actor == "agent-a":
                raise Refusal("FORBIDDEN", "Owner no longer reads this topic")
            return topic(db, actor, *args, **kwargs)

        with patch.object(self.store, "_topic", side_effect=access):
            self.rejected(self.choose(ask, 0), "FORBIDDEN")
            self.committed(self.choose(ask, 1))
        self.assertNotIn("ask_id", self.action())
        self.assertEqual(self.action()["runs"][0]["reason"], "said skip")
        self.assertFalse(self.notices())

    def test_generated_question_cannot_be_given_an_impossible_update_request(self):
        ask = self.due()
        self.rejected(self.command("message.refresh", target={"message_id": ask},
                                   expected={"message_revision": 1}), "UPDATE_AUTHOR_REQUIRED")

    def test_generated_question_cannot_answer_health_watch_in_another_dossier(self):
        from test_pipeline_steering import PipelineCase

        self.committed(PipelineCase.on(self, ships_in_releases=True))
        source = self.post("Please check", addressees=["agent-a"], intent="ask")
        ask = self.due()
        self.rejected(self.command("message.answered_in", {"answer_id": ask}, {"message_id": source},
                                   actor="agent-a"), "INVALID_ARGUMENT")
        self.assertFalse(self.sql("SELECT 1 FROM health_post_answers WHERE source_id=?", (source,)))
