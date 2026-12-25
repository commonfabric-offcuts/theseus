from __future__ import annotations

from unittest.mock import patch

from aim_next import snoozes
from aim_next.delivery import _now_ms
from aim_next.dossier_feed import _stage
from aim_next.stacks import StackRoots
from reader_fixture import ReaderCase
import test_ask_snooze_1587 as timers
import test_build_topics as topics
import test_dossier_bytag_255 as tags


class SnoozedDossiers(ReaderCase):
    ask = timers.SnoozeCase.ask
    member = timers.SnoozeCase.member
    snooze = timers.SnoozeCase.snooze
    undo = timers.SnoozeCase.undo
    post = timers.SnoozeCase.post
    tag = tags.NarrowedDossiersCase.tag

    def setUp(self):
        super().setUp()
        self.until = _now_ms() + 3600000

    def check(self, root, stage, until=None, questions=1):
        for name, options in (("topic_open_dossiers", {}), ("topic_open_dossiers", {"one_dossier": True}),
                              ("topic_open_dossiers_by_tag", {"name": "Project"}),
                              ("topic_open_dossiers_by_tag", {"name": "Project", "one_dossier": True}),
                              ("dossier_tagged", {"name": "Project"})):
            # A tagged human excerpt can trigger a second snapshot to record
            # first exposure. Each snapshot must use its own timer read.
            with self.subTest(view=name, options=options), patch.object(snoozes, "read", wraps=snoozes.read) as read, \
                    patch.object(self.store, "_read_once", wraps=self.store._read_once) as snapshot:
                result = self.store.view("owner", name, dict(options, topic_id="t1"))
                self.assertNotIn("error", result, result)
                self.assertGreater(snapshot.call_count, 0)
                self.assertEqual(read.call_count, snapshot.call_count)
                if until and name != "dossier_tagged":
                    self.assertNotIn(root, [item["root_id"] for item in result["items"]])
                    row = next(row for row in result["snoozed"] if row["root_id"] == root)
                    self.assertEqual(row["until_ms"], until)
                    continue
                row = next(row for row in result["items"] if row["root_id"] == root)
                self.assertEqual(row["stage"], stage)
                awake = stage == "Waiting on you"
                self.assertEqual(row["waits"], awake)
                self.assertEqual("wait_counts" in row, awake)
                if awake:
                    self.assertEqual(row["wait_counts"], {"questions": questions if options.get("one_dossier") else 1, "to_accept": 0})
                if until is None:
                    self.assertNotIn("snoozed_until_ms", row)
                else:
                    self.assertEqual(row["snoozed_until_ms"], until)

    def test_covered_wait_is_private_and_restores_on_undo_and_expiry(self):
        self.member("other-reader", True)
        root = self.ask(asked=["owner", "other-reader"])
        self.tag(root)
        for _ in range(2):
            self.committed(self.snooze(root))
            self.check(root, "Snoozed", self.until)
            other = self.store.view("other-reader", "topic_open_dossiers", {"topic_id": "t1"})
            row = next(row for row in other["items"] if row["root_id"] == root)
            self.assertEqual(row["stage"], "Waiting on you")
            self.assertNotIn("snoozed_until_ms", row)
            self.undo(root)
            self.check(root, "Waiting on you")
        self.committed(self.snooze(root))
        with patch("time.time", return_value=(self.until + 1) / 1000):
            self.check(root, "Waiting on you")

    def test_uncovered_human_ask_gets_a_stage_and_a_wake_time(self):
        self.member("other-reader", True)
        root = self.ask(actor="other-reader")
        self.tag(root)
        self.assertIsNone(self.store.view("owner", "dossier_cover", {"message_id": root})["cover"])
        self.committed(self.snooze(root))
        self.check(root, "Snoozed", self.until)

    def test_an_awake_ask_wins_then_replies_share_the_earliest_wake(self):
        root = self.post("Choose a date")
        first = self.ask(reply_to=root)
        second = self.ask(actor="agent-b", reply_to=root)
        self.tag(root)
        self.committed(self.snooze(first, until_ms=self.until + 60000))
        self.check(root, "Waiting on you")
        self.committed(self.snooze(second))
        self.check(root, "Snoozed", self.until)
        self.undo(second)
        self.check(root, "Waiting on you", questions=2)

    def test_archiving_suspends_the_wake_and_bringing_back_restores_it(self):
        root = self.ask()
        self.tag(root)
        self.committed(self.snooze(root))
        for action, key, target, values in (
                ("topic.update", "topic", "t1", ({"archived": True}, {"archived": False})),
                ("outcome.end_set", "workspace", "w1", ({"state": "archived"}, {"state": "open"}))):
            for closed, args in zip((True, False), values):
                where = {key + "_id": target}
                version = self.store.view("owner", key, where)[key]["version"]
                self.committed(self.command(action, args, where, {key + "_revision": version}))
                if closed:
                    for name, options in (("topic_open_dossiers", {}), ("topic_open_dossiers_by_tag", {"name": "Project"}),
                                          ("dossier_tagged", {"name": "Project"})):
                        with self.subTest(action=action, view=name):
                            page = self.store.view("owner", name, dict(options, topic_id="t1"))
                            if name != "dossier_tagged":
                                self.assertFalse(page.get("snoozed"))
                                continue
                            row = next(item for item in page["items"] if item["root_id"] == root)
                            self.assertNotEqual(row["stage"], "Snoozed")
                            self.assertNotIn("snoozed_until_ms", row)
                else:
                    self.check(root, "Snoozed", self.until)

    def test_settled_asks_cannot_move_a_live_wake_earlier_even_with_a_retained_timer(self):
        root = self.post("Opening day")
        self.tag(root)
        first = self.ask(reply_to=root)
        self.committed(self.snooze(first))
        self.committed(self.command("message.withdraw", target={"message_id": first}, actor="agent-a"))
        second = self.ask(reply_to=root)
        self.committed(self.snooze(second))
        self.post("Friday", actor="owner", reply_to=second)
        self.assertEqual(timers.SnoozeCase.timers(self), {})
        last = self.ask(actor="agent-b", reply_to=root)
        self.committed(self.snooze(last, until_ms=self.until + 60000))
        # Normal settlement clears both timers. Exercise a stale timer snapshot
        # independently so the list never treats the timer as proof of a wait.
        stale = snoozes.Timers(True, {first: self.until, second: self.until, last: self.until + 60000}, {})
        with patch.object(snoozes, "read", return_value=stale):
            self.check(root, "Snoozed", self.until + 60000)

    def test_moving_and_the_first_page_share_one_reader_snapshot(self):
        root = self.ask()
        self.committed(self.snooze(root))
        self.post("Another open dossier")
        with patch.object(snoozes, "read", wraps=snoozes.read) as read:
            result = self.store.view("owner", "topic_open_dossiers", {
                "topic_id": "t1", "limit": 1, "include_notices": True, "include_moving": True})
            self.assertEqual(read.call_count, 1)
        self.assertNotIn(root, [row["root_id"] for row in result.get("moving", {}).get("items", [])])
        row, = result["snoozed"]
        self.assertEqual((row["root_id"], row["until_ms"]), (root, self.until))

    def test_unrelated_timers_do_not_require_a_stack_lookup(self):
        topics.BuildTopicsCase.topic(self, "t2")
        unrelated = self.ask(topic="t2")
        self.committed(self.snooze(unrelated))
        root = self.ask()
        self.committed(self.snooze(root, until_ms=self.until + 1000))
        self.tag(root)
        resolve = StackRoots.root

        def local(ancestry, message):
            self.assertNotEqual(message, unrelated)
            return resolve(ancestry, message)

        with patch.object(StackRoots, "root", local):
            self.check(root, "Snoozed", self.until + 1000)

    def test_stage_precedence(self):
        cover = {"waiting": [{"actor_id": "another-reader"}]}
        self.assertEqual(_stage(cover, None, True), "Snoozed")
        self.assertEqual(_stage(cover, "checking", True), "Checking")
        self.assertEqual(_stage(cover, "to_accept", True), "Waiting on you")
        for payload in ({"shipment": {"release": 23}}, {"done": {"how": "release", "release": 23}}):
            self.assertEqual(_stage(dict(cover, payload=payload), None, True), "Live · Release 23")
