from __future__ import annotations

from contextlib import closing
from unittest.mock import patch

from aim_next import owner_signal, store as storage
from aim_next.delivery import _now_ms
from reader_fixture import ReaderCase
import test_ask_snooze_1587 as timers
import test_for_you_721 as inbox
import test_needs_you_1567 as counts


class AcceptSnoozeCase(ReaderCase):
    cover = inbox.ForYouCase.cover
    preview = inbox.ForYouCase.preview
    post = inbox.ForYouCase.post
    ask = inbox.ForYouCase.ask
    for_you = inbox.ForYouCase.for_you
    read = counts.NeedsYouCase.read
    view = counts.NeedsYouCase.view
    member = timers.SnoozeCase.member
    snooze = timers.SnoozeCase.snooze
    undo = timers.SnoozeCase.undo
    timers = timers.SnoozeCase.timers

    def setUp(self):
        super().setUp()
        self.until = _now_ms() + timers.DAY

    def assert_waits(self, count):
        self.assertEqual(self.for_you()["count"], count)
        for row in (self.view("workspace_topics", workspace_id="w1")["items"][0],
                    self.view("workspaces")["items"][0],
                    self.view("workspace_counts", workspace_ids=["w1"])["items"][0]):
            self.assertEqual(row["wait_counts"], {"questions": 0, "to_accept": count})
            self.assertEqual(row["needs_you"], count)
            self.assertEqual(row["cover_waiting"], count)

    def follow(self, revision, *, unfollowed):
        self.committed(self.command("outcome.unfollow_set", {"unfollowed": unfollowed},
                                    {"workspace_id": "w1"}, {"unfollow_revision": revision}))

    def test_unfollow_hides_a_snoozed_preview_but_keeps_an_uncovered_ask(self):
        # The coordinator wrote both messages and cannot stand in for either.
        _, delivery = self.preview("Sketch", "Draft")
        self.committed(self.snooze(delivery))
        for revision in (0, 2):
            self.follow(revision, unfollowed=True)
            for options in ({}, {"window": True, "releases": True}):
                self.assertEqual(self.for_you(**options)["snoozed"], {"count": 0, "items": []})
            self.follow(revision + 1, unfollowed=False)
            section = self.for_you()["snoozed"]
            self.assertEqual(section["count"], 1)
            item, = section["items"]
            self.assertEqual((item["message_id"], item["until_ms"]), (delivery, self.until))

        ask = self.ask("When?")
        self.committed(self.snooze(ask))
        self.follow(4, unfollowed=True)
        section = self.for_you()["snoozed"]
        self.assertEqual(section["count"], 1)
        self.assertEqual([r["message_id"] for r in section["items"]], [ask])

    def test_unfollow_does_not_queue_a_preview_wake_for_a_later_follow(self):
        _, delivery = self.preview("Plan", "Ready")
        ask = self.ask("Proceed?")
        for message in (delivery, ask):
            self.committed(self.snooze(message))
        self.follow(0, unfollowed=True)
        with patch.object(owner_signal, "_configured_senders", return_value={"owner": object()}), \
                patch("time.time", return_value=self.until / 1000):
            timers.SnoozeCase.run_due(self, self.until)
            self.assertEqual([row["wait"]["ask_id"] for row in self.for_you()["items"]], [ask])
            self.follow(1, unfollowed=False)
            self.assertEqual(self.for_you()["count"], 2)
            prefix = owner_signal.NOTICE + f"wake:{self.until}:ask:"
            self.assertEqual(self.sql("SELECT key FROM metadata WHERE key GLOB ?", (prefix + "*",)),
                             [(prefix + ask + ":owner",)])

    def mixed_timers(self):
        first, second = self.post("First"), self.post("Second")
        own = self.ask("May we send this?", root=first)
        other = self.post("Check copy", reply_to=second, intent="ask", addressees=["agent-b"])
        for root, message in ((first, own), (second, other)):
            self.cover(root, payload={"kind": "preview", "message_id": message, "text": "Ready"})
            self.committed(self.snooze(message))
        return own, other

    def test_unfollow_routes_a_question_linked_as_a_preview_by_who_still_owes_an_answer(self):
        own, other = self.mixed_timers()
        self.follow(0, unfollowed=True)
        section = self.for_you()["snoozed"]
        self.assertEqual(section["count"], 1)
        self.assertEqual([r["message_id"] for r in section["items"]], [own])
        self.follow(1, unfollowed=False)
        self.assertCountEqual([r["message_id"] for r in self.for_you()["snoozed"]["items"]], [own, other])

    def test_only_the_owners_open_question_can_wake_through_unfollow(self):
        own, other = self.mixed_timers()
        self.follow(0, unfollowed=True)
        with patch.object(owner_signal, "_configured_senders", return_value={"owner": object()}), \
                patch("time.time", return_value=self.until / 1000):
            timers.SnoozeCase.run_due(self, self.until)
            self.assertEqual([row["wait"]["ask_id"] for row in self.for_you()["items"]], [own])
            prefix = owner_signal.NOTICE + f"wake:{self.until}:ask:"
            self.assertEqual(self.sql("SELECT key FROM metadata WHERE key GLOB ?", (prefix + "*",)),
                             [(prefix + own + ":owner",)])

    def test_unfollow_rechecks_a_queued_wake_for_a_preview_on_someone_elses_question(self):
        own, other = self.mixed_timers()
        with patch.object(owner_signal, "_configured_senders", return_value={"owner": object()}), \
                patch("time.time", return_value=self.until / 1000):
            timers.SnoozeCase.run_due(self, self.until)
        ids = [f"wake:{self.until}:ask:{m}:owner" for m in (own, other)]

        def visible():
            with closing(storage._connect(self.path)[0]) as db:
                def actionable(topic, row):
                    return self.store._owner_signal_actionable(db, topic, row, "owner")
                return [row["id"] for row in owner_signal._visible_notices(db, ids, actionable, 0, "owner")]

        self.assertEqual(visible(), ids)
        self.follow(0, unfollowed=True)
        self.assertEqual(visible(), ids[:1])

    def test_preview_uses_title_and_wakes_without_reading_or_accepting(self):
        root, message = self.preview("Launch", "Please see attached.", waiting=True)
        self.cover(root, payload={"kind": "preview", "text": "Ready to send", "message_id": message})
        self.read(message)
        self.assert_waits(1)
        for _ in range(2):
            self.committed(self.snooze(message))
            self.assert_waits(0)
            section = self.for_you(window=True, releases=True)["snoozed"]
            self.assertEqual(section["count"], 1)
            item, = section["items"]
            self.assertEqual((item["kind"], item["line"], item["asked_by"], item["message_id"], item["until_ms"]),
                             ("preview", "Ready to send", "agent-a", message, self.until))
            self.assertTrue(self.undo(message)["changed"])
            self.assert_waits(1)
            wait = self.for_you()["items"][0]["wait"]
            self.assertEqual((wait["kind"], wait["message_id"]), ("preview", message))
            self.assertFalse(self.view("dossier_cover", message_id=root)["cover"]["payload"]["done"])

    def test_snoozing_a_delivery_keeps_an_independent_question_in_the_same_dossier(self):
        root, message = self.preview("Brief", "Sketch")
        ask = self.ask("Choose a date", root=root)
        self.committed(self.snooze(message))
        self.cover(root, payload={"kind": "preview", "text": "Revised sketch", "message_id": message})
        page = self.for_you()
        self.assertEqual(page["snoozed"]["items"][0]["line"], "Revised sketch")
        self.assertEqual([item["wait"]["ask_id"] for item in page["items"]], [ask])
        row = self.view("workspace_counts", workspace_ids=["w1"])["items"][0]
        self.assertEqual(row["wait_counts"], {"questions": 1, "to_accept": 0})
        self.assertEqual(row["cover_waiting"], 1)
        self.committed(self.snooze(ask))
        self.assertEqual(self.for_you()["snoozed"]["count"], 2)
        self.assertTrue(self.undo(message)["changed"])
        # Once the whole dossier has moved, waking it clears both clocks.
        self.assertEqual(self.for_you()["items"][0]["wait"]["ask_id"], ask)
        self.assertEqual(self.for_you()["snoozed"]["items"], [])

    def test_an_earlier_preview_timer_wakes_the_dossier_of_a_later_snoozed_ask(self):
        root, message = self.preview("Plans", "Sketch")
        ask = self.ask("When shall we meet?", root=root)
        self.committed(self.snooze(message))
        self.committed(self.snooze(ask, until_ms=self.until + 10000))
        row, = self.view("topic_open_dossiers", topic_id="t1")["snoozed"]
        self.assertEqual((row["root_id"], row["until_ms"]), (root, self.until))
        with patch("time.time", return_value=(self.until + 1) / 1000):
            self.assertEqual(self.store.settle_health_due(self.until)["status"], "settled")
        self.assertEqual(self.view("topic_open_dossiers", topic_id="t1")["items"][0]["root_id"], root)

    def test_due_wake_uses_preview_identity_and_orders_it_ahead_of_a_later_wait(self):
        _, message = self.preview("Design", "Ready")
        self.committed(self.snooze(message))
        _, later = self.preview("Layout", "Review this")
        now = self.until + 1
        with patch("time.time", return_value=now / 1000), patch.object(
                owner_signal, "record_ask", wraps=owner_signal.record_ask) as signal:
            for _ in range(2):
                timers.SnoozeCase.run_due(self, now)
            self.assertEqual(signal.call_count, 1)
            self.assertEqual(signal.call_args.args[1:5], ("t1", message, "agent-a", ["owner"]))
            self.assertTrue(signal.call_args.kwargs["wake"])
            page = self.for_you(window=True, releases=True)
            self.assertEqual(page["snoozed"]["count"], 0)
            self.assertEqual([item["wait"]["message_id"] for item in page["items"]], [message, later])
            self.assertEqual(page["items"][0]["wait"]["snooze"], {"until_ms": self.until, "woke_ms": now})

    def test_signal_rechecks_a_read_delivery_as_a_wait_only_for_its_wake(self):
        with patch.object(owner_signal, "_configured_senders", return_value={"owner": object()}):
            root, message = self.preview("Brief", "Ready")
            self.read(message)
            self.committed(self.snooze(message))
            with patch("time.time", return_value=self.until / 1000):
                timers.SnoozeCase.run_due(self, self.until)
        notice = f"wake:{self.until}:ask:{message}:owner"

        def visible():
            with closing(storage._connect(self.path)[0]) as db:
                def actionable(topic, row):
                    return self.store._owner_signal_actionable(db, topic, row, "owner")
                return [row["id"] for row in owner_signal._visible_notices(
                    db, [f"mention:{message}:owner", notice], actionable, 0, "owner")]

        self.assertEqual(visible(), [notice])
        self.cover(root, payload=None)
        self.assertEqual(visible(), [])
        self.assertEqual(self.timers(), {})

    def test_owner_accepts_while_snoozed_and_undo_does_not_restore_the_timer(self):
        root, message = self.preview("Quote", "Estimate")
        self.committed(self.snooze(message))
        for revision, thumbed in enumerate((True, False)):
            self.committed(self.command("message.thumb", {"thumbed": thumbed}, {"message_id": message},
                                        {"thumb_revision": revision}))
            self.assertEqual(self.timers(), {})
            self.assertEqual(self.for_you()["snoozed"]["count"], 0)
            self.assertEqual(self.for_you()["count"], int(not thumbed))
            if thumbed:
                self.rejected(self.snooze(message), "NOT_WAITING")

    def test_an_answer_that_accepts_the_preview_also_retires_its_timer(self):
        for kind in ("thumb", "choice", "reply", "go-ahead", "stale"):
            with self.subTest(kind=kind):
                root, delivery = self.preview(kind, "Layout")
                ask = self.ask("Use this layout?", root=root, go_ahead=kind == "go-ahead")
                self.committed(self.snooze(delivery))
                if kind == "thumb":
                    self.committed(self.command("message.thumb", {"thumbed": True}, {"message_id": ask},
                                                {"thumb_revision": 0}))
                elif kind == "choice":
                    self.committed(self.command("message.choose", {"ordinal": 0}, {"message_id": ask},
                                                {"message_revision": 1}))
                elif kind == "go-ahead":
                    self.committed(self.command("message.answer", {"answer": "yes"}, {"message_id": ask},
                                                {"answer_revision": 0}))
                elif kind == "stale":
                    self.committed(self.command("message.close_stale", {"generation": 0}, {"message_id": ask},
                                                {"message_revision": 1}))
                else:
                    self.post("Use it", actor="owner", reply_to=ask, intent="tell", addressees=["agent-a"])
                self.assertTrue(self.view("dossier_cover", message_id=root)["cover"]["payload"]["done"])
                self.assertEqual(self.for_you()["snoozed"]["count"], 0)
                self.assertFalse(self.undo(delivery)["changed"])

    def test_an_answer_to_another_writer_does_not_retire_a_delivery_timer(self):
        root, delivery = self.preview("Brief", "Draft")
        ask = self.ask("Set a date?", root=root, author="agent-b")
        self.committed(self.snooze(delivery))
        self.committed(self.command("message.thumb", {"thumbed": True}, {"message_id": ask}, {"thumb_revision": 0}))
        self.assertEqual(self.for_you()["snoozed"]["items"][0]["message_id"], delivery)

    def test_only_replacing_or_removing_the_deliverable_clears_the_timer(self):
        root, old = self.preview("Drawing", "Version 1")
        self.committed(self.snooze(old))
        self.cover(root, stands="In review")
        self.assertEqual(self.for_you()["snoozed"]["count"], 1)
        new = self.post("Updated", reply_to=root)
        self.cover(root, payload={"kind": "page", "text": "Version 2", "message_id": new})
        self.assertEqual(self.timers(), {})
        self.rejected(self.snooze(old), "NOT_WAITING")
        self.assertEqual(self.for_you()["items"][0]["wait"]["message_id"], new)
        self.committed(self.snooze(new))
        self.cover(root, payload=None)
        self.assertEqual(self.timers(), {})
        self.rejected(self.snooze(new), "NOT_WAITING")
        self.assertEqual(self.for_you()["count"], 0)

    def test_private_release_and_other_reader_cannot_start_a_preview_timer(self):
        private = self.post("Confidential", actor="owner", whisper=True, addressees=["agent-a"])
        reply = self.post("Draft", reply_to=private, whisper=True, addressees=["owner"])
        self.cover(private, nature="Design", payload={"kind": "preview", "text": "Draft", "message_id": reply})
        self.rejected(self.snooze(reply), "NOT_WAITING")
        self.member("other-reader", True)
        root, message = self.preview("Atlas", "Map")
        self.rejected(self.snooze(message, "other-reader"), "NOT_WAITING")
        self.rejected(self.snooze(root), "NOT_WAITING")
        self.committed(self.snooze(message))
        self.cover(root, payload={"kind": "release", "text": "Shipped", "message_id": message})
        self.assertEqual(self.timers(), {})
        self.rejected(self.snooze(message), "NOT_WAITING")
