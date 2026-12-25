"""A snoozed dossier is private to the reader and returns once."""

from __future__ import annotations

from unittest.mock import patch

from aim_next.delivery import _now_ms
from reader_fixture import ReaderCase
import test_needs_you_1567 as counts
import test_ask_snooze_1587 as timers
import test_archived_publication_1717 as archived


class SnoozedRail(ReaderCase):
    read = counts.NeedsYouCase.read
    ask = timers.SnoozeCase.ask
    post = timers.SnoozeCase.post
    member = timers.SnoozeCase.member
    for_you = timers.SnoozeCase.for_you
    snooze = timers.SnoozeCase.snooze
    undo = timers.SnoozeCase.undo
    assert_counts = archived.ArchivedPublicationCase.assert_counts
    position = archived.ArchivedPublicationCase.position

    def setUp(self):
        super().setUp()
        self.until = _now_ms() + 3600000

    def run_due(self, now):
        # Use the real health transaction so the read cache also sees the commit.
        with patch("time.time", return_value=(now + 1) / 1000):
            receipt = self.store.settle_health_due(now)
            self.assertIn(receipt["status"], ("settled", "unchanged"))

    def page(self, **options):
        return self.store.view("owner", "topic_open_dossiers", dict(topic_id="t1", **options))

    def opened(self):
        return [row["root_id"] for row in self.page()["items"]]

    def sleeping(self):
        return [(row["root_id"], row["until_ms"]) for row in self.page().get("snoozed", [])]

    def wake(self, row):
        return self.command("ask.unsnooze", {"if_until_ms": row["until_ms"], "if_aside_revision": row["aside_revision"]},
                            {"message_id": row["root_id"]})

    def test_expiry_returns_once_above_newer_dossiers_with_the_question(self):
        root = self.post("Decide on Tuesday")
        self.read(root)
        ask = self.ask(reply_to=root)
        self.committed(self.snooze(ask))
        for _ in range(2):
            self.assertNotIn(root, self.opened())
            row, = self.page(one_dossier=True)["snoozed"]
            self.assertEqual((row["root_id"], row["title"], row["until_ms"]), (root, "Decide on Tuesday", self.until))
            self.assertTrue(self.position(ask)["below"])
            self.assertEqual(self.position(ask)["aside_until_ms"], self.until)
            self.assertEqual(self.page()["counts"]["archived"], 0)
            self.assert_counts(0, {})
            self.assertEqual(self.for_you()["snoozed"]["count"], 1)
        self.post("Another dossier", actor="owner")
        self.run_due(self.until)
        self.assertEqual(self.opened()[0], root)
        self.assertEqual(self.page()["items"][0]["unread"], 0)
        with patch("time.time", return_value=(self.until + 1) / 1000):
            self.assertEqual(self.page(one_dossier=True)["items"][0]["wait_counts"]["questions"], 1)
            self.assertEqual(self.for_you()["count"], 1)
        self.assertEqual(self.sleeping(), [])
        self.assert_counts(0, {})
        newer = self.post("Newer still", actor="owner")
        self.run_due(self.until + 1)
        self.assertEqual(self.opened()[0], newer)

    def test_unsnooze_clears_all_timers_and_stale_rail_action_is_guarded(self):
        root = self.post("Two decisions")
        a = self.ask(reply_to=root)
        b = self.ask(reply_to=root, actor="agent-b")
        self.committed(self.snooze(a, until_ms=self.until + 5000))
        self.assertIn(root, self.opened())
        self.committed(self.snooze(b))
        self.assertEqual(self.sleeping(), [(root, self.until)])
        row, = self.page()["snoozed"]
        self.committed(self.snooze(b, until_ms=self.until + 10000))
        self.rejected(self.wake(row), "SNOOZE_CHANGED")
        self.assertEqual(self.sleeping(), [(root, self.until + 5000)])
        self.post("Another dossier", actor="owner")
        self.undo(b)
        self.assertEqual(self.opened()[0], root)
        self.assertEqual(self.for_you()["snoozed"]["count"], 0)
        self.assertEqual(self.page(one_dossier=True)["items"][0]["wait_counts"]["questions"], 2)
        self.assertEqual(self.sleeping(), [])

    def test_ended_ask_leaves_the_dossier_deadline_but_no_question_signal(self):
        first = self.ask()
        second = self.ask()
        for ask, delta in ((first, 1), (second, 0)):
            self.committed(self.snooze(ask, until_ms=self.until + delta))
            self.committed(self.command("message.withdraw", target={"message_id": ask}, actor="agent-a"))
        self.assertEqual(self.for_you()["snoozed"]["count"], 0)
        self.assertEqual(self.sleeping(), [(second, self.until), (first, self.until + 1)])
        self.committed(self.wake(self.page()["snoozed"][0]))
        self.assertEqual(self.opened()[0], second)
        self.assertEqual(self.sleeping(), [(first, self.until + 1)])
        with patch("aim_next.owner_signal.record_ask") as record:
            with patch("time.time", return_value=(self.until + 2) / 1000):
                self.assertEqual(self.store.settle_health_due(self.until + 1)["status"], "settled")
            record.assert_not_called()
        self.assertEqual(self.opened()[:2], [first, second])
        self.assert_counts(0, {})

    def test_later_unread_prevents_hiding(self):
        root = self.ask()
        self.post("New details", reply_to=root, intent="tell", addressees=["owner"])
        self.committed(self.snooze(root))
        self.assertIn(root, self.opened())
        self.assertEqual(self.sleeping(), [])
        self.assertGreater(self.page()["items"][0]["unread"], 0)

    def test_mention_or_reply_returns_now_and_deadline_does_not_reorder_again(self):
        for named in (True, False):
            root = self.post("Opening")
            mine = self.post("Reader", reply_to=root, actor="owner")
            ask = self.ask(reply_to=root)
            self.committed(self.snooze(ask))
            self.post("General", reply_to=root)
            self.assertEqual(self.sleeping(), [(root, self.until)])
            newer = self.post("Second", actor="owner")
            if named:
                self.post("Naming you", reply_to=root, addressees=["owner"], intent="tell")
            else:
                self.post("Answer", reply_to=mine)
            self.assertEqual(self.opened()[:2], [root, newer])
            self.assertEqual(self.sleeping(), [])
            later = self.post("Third", actor="owner")
            self.run_due(self.until)
            self.assertEqual(self.opened()[0], later)

    def test_newer_manual_archive_supersedes_timer_and_expiry(self):
        root = self.ask()
        self.committed(self.snooze(root))
        row, = self.page()["snoozed"]
        seq = self.sql("SELECT seq FROM messages WHERE id=?", (root,))[0][0]
        self.committed(self.command("stack.aside", {"through": seq}, {"message_id": root}, {"aside_revision": 1}))
        self.rejected(self.wake(row), "SNOOZE_CHANGED")
        self.assertEqual(self.sleeping(), [])
        self.assert_counts(0, {root: 0})
        self.run_due(self.until)
        self.assertNotIn(root, self.opened())
        self.assert_counts(0, {root: 0})

    def test_ended_deadline_survives_another_asks_reschedule(self):
        root = self.post("Plan")
        self.read(root)
        a = self.ask(reply_to=root)
        b = self.ask(reply_to=root, actor="agent-b")
        self.committed(self.snooze(a))
        self.committed(self.snooze(b, until_ms=self.until + 5000))
        self.committed(self.command("message.withdraw", target={"message_id": a}, actor="agent-a"))
        self.committed(self.snooze(b, until_ms=self.until + 10000))
        self.assertEqual(self.sleeping(), [(root, self.until)])
        self.run_due(self.until)
        self.assertEqual(self.opened()[0], root)
        self.assert_counts(0, {})
        self.assertEqual([row["message_id"] for row in self.for_you()["snoozed"]["items"]], [b])

    def test_star_and_pagination_do_not_duplicate_an_active_reminder(self):
        root = self.ask()
        self.committed(self.command("message.star", {"starred": True}, {"message_id": root}, {"star_revision": 0}))
        self.committed(self.command("stack.name", {"name": "Custom title"}, {"message_id": root}, {"name_revision": 0}))
        for title in ("Another", "Last"):
            self.post(title, actor="owner")
        self.committed(self.snooze(root))
        page = self.page(limit=1)
        self.assertEqual([(row["root_id"], row["title"]) for row in page["snoozed"]], [(root, "Custom title")])
        self.assert_counts(0, {})
        self.assertTrue(page["next_cursor"])
        while page["next_cursor"]:
            page = self.page(limit=1, cursor=page["next_cursor"])
            self.assertNotIn("snoozed", page)
            self.assertNotIn(root, [row["root_id"] for row in page["items"]])
        self.assertEqual(self.sleeping(), [(root, self.until)])

    def test_earlier_tell_and_personal_mark_survive_snooze_and_manual_wake(self):
        root = self.post("Read this again")
        self.read(root)
        self.committed(self.command("message.mark", {"marked": True}, {"message_id": root}, {"mark_revision": 0}))
        earlier = self.post("Before the question", reply_to=root, intent="tell", addressees=["owner"])
        ask = self.ask(reply_to=root)
        self.committed(self.snooze(ask))
        self.assertEqual(self.sleeping(), [(root, self.until)])
        self.assert_counts(2, {})
        self.committed(self.wake(self.page()["snoozed"][0]))
        self.assert_counts(2, {})
        self.assertEqual(self.page()["items"][0]["unread"], 2)
        self.assertEqual(self.sql("SELECT state FROM deliveries WHERE message_id=? AND recipient_id='owner'",
                                  (earlier,))[0][0], "pending")
        marks = self.sql("SELECT message_id,revision FROM message_marks WHERE actor_id='owner'")
        self.assertEqual(dict(marks), {root: 1})

    def test_expiry_is_visible_before_health_commits(self):
        root = self.ask()
        self.committed(self.snooze(root))
        self.assertEqual(self.sleeping(), [(root, self.until)])
        self.assertTrue(self.position(root)["below"])
        with patch("time.time", return_value=(self.until + 1) / 1000):
            self.assertEqual(self.sleeping(), [])
            self.assertEqual(self.opened()[0], root)
            row = self.page(one_dossier=True)["items"][0]
            self.assertEqual(row["wait_counts"]["questions"], 1)
            position = self.position(root)
            self.assertIsNone(position["through"])
            self.assertFalse(position["below"])
            self.assertNotIn("aside_until_ms", position)
            self.assertEqual(position["aside_revision"], 1)
            self.assert_counts(0, {})

    def test_disappeared_ask_never_becomes_a_mark_or_blocks_wake(self):
        for manual in (True, False):
            root = self.post("Still here", actor="owner")
            ask = self.ask(reply_to=root)
            self.committed(self.snooze(ask))
            row, = self.page()["snoozed"]
            # Exercise a stored tombstone even when today's unsend fences
            # would refuse removal after the reader has snoozed the Ask.
            self.sql("INSERT INTO message_removals VALUES (?,'unsent','agent-a',1,?)", (ask, ask))
            with patch("aim_next.owner_signal.record_ask") as record:
                if manual:
                    self.committed(self.wake(row))
                else:
                    self.run_due(self.until)
                record.assert_not_called()
            self.assertEqual(self.opened()[0], root)
            self.assertEqual(self.sleeping(), [])
            self.assertEqual(self.sql("SELECT * FROM message_marks WHERE actor_id='owner'"), [])
            self.assertEqual(self.sql("SELECT * FROM metadata WHERE key GLOB 'ask.snooze*'"), [])

    def test_shortening_after_a_later_mark_retires_old_placement_and_restores_ask_on_time(self):
        ask = self.ask()
        later = self.post("Keep for later", reply_to=ask)
        self.read(later)
        old = self.until + 3600000
        self.committed(self.snooze(ask, until_ms=old))
        stale, = self.page()["snoozed"]
        self.committed(self.command("message.mark", {"marked": True}, {"message_id": later}, {"mark_revision": 0}))
        self.committed(self.snooze(ask))
        self.assertEqual(self.sleeping(), [])
        self.assertIsNone(self.position(ask)["through"])
        self.rejected(self.wake(stale), "SNOOZE_CHANGED")
        self.assertEqual(self.for_you()["count"], 0)
        self.assertEqual(self.for_you()["snoozed"]["items"][0]["until_ms"], self.until)
        self.assertEqual(self.page()["items"][0]["unread"], 1)
        self.run_due(self.until)
        with patch("time.time", return_value=(self.until + 1) / 1000):
            self.assertEqual(self.for_you()["items"][0]["wait"]["ask_id"], ask)
            self.assertEqual(self.page(one_dossier=True)["items"][0]["wait_counts"]["questions"], 1)
            self.assertFalse(self.position(ask)["below"])
            newer = self.post("Next", actor="owner")
        self.run_due(old)
        self.assertEqual(self.opened()[0], newer)
        self.assertEqual(dict(self.sql("SELECT message_id,revision FROM message_marks WHERE actor_id='owner'")),
                         {later: 1})

    def test_snoozing_a_second_ask_reads_the_cards_but_preserves_personal_marks(self):
        first = self.ask()
        second = self.ask(reply_to=first, actor="agent-b")
        self.committed(self.snooze(first))
        self.assertIn(first, self.opened())
        self.committed(self.command("message.mark", {"marked": True}, {"message_id": first}, {"mark_revision": 0}))
        self.committed(self.snooze(second, until_ms=self.until + 5000))
        self.assertEqual(self.sleeping(), [(first, self.until)])
        self.assertEqual(dict(self.sql("SELECT message_id,revision FROM message_marks WHERE actor_id='owner'")),
                         {first: 1})
        self.assert_counts(1, {})
        for message in (first, second):
            self.assertEqual(self.sql("SELECT state FROM deliveries WHERE recipient_id='owner' AND message_id=?",
                                      (message,))[0][0], "acknowledged")
        self.committed(self.wake(self.page()["snoozed"][0]))
        self.assertEqual(self.page()["items"][0]["unread"], 1)
        self.assertEqual(dict(self.sql("SELECT message_id,revision FROM message_marks WHERE actor_id='owner'")),
                         {first: 1})
