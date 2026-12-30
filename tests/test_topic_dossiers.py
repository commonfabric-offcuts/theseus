from __future__ import annotations

import sqlite3
import json
import unittest
from hashlib import sha256
from io import BytesIO
from unittest.mock import patch

from aim_next.contract import LIMITS, Refusal, _json
from aim_next.dossier_feed import _archived, recent_members
from aim_next.message_edit import Reading, reading
from aim_next.stacks import StackRoots
from aim_next.store import _connect
from test_stacks import StackCase


class DossierAncestryParity(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        self.db.executescript("""
            CREATE TABLE messages (id TEXT PRIMARY KEY, topic_id TEXT, reply_to TEXT, author_id TEXT, private_to TEXT);
            CREATE TABLE message_acts (message_id TEXT, kind TEXT, owner TEXT, revision INTEGER, value TEXT,
                                       PRIMARY KEY(message_id, kind, owner, revision));
            CREATE TABLE message_removals (message_id TEXT PRIMARY KEY, kind TEXT);
        """)
        self.siblings = ["independent-%d" % i for i in range(8)]
        for sibling in self.siblings:
            self.message(sibling)

    def message(self, id, parent=None, *, topic="t", author="owner", private_to=None):
        self.db.execute("INSERT INTO messages VALUES (?, ?, ?, ?, ?)", (id, topic, parent, author, private_to))

    def join(self, source, destination, revision=1):
        self.db.execute("INSERT INTO message_acts VALUES (?, 'join', '', ?, ?)",
                        (source, revision, json.dumps({"into": destination})))

    def both_paths(self, actor, ids, expected):
        for batch in (False, True):
            roots = StackRoots(self.db, actor)
            if batch:
                roots.prefetch(ids + self.siblings)
                self.assertIn(ids[0], roots.parents)
            self.assertEqual([roots.root(mid) for mid in ids], expected)

    def test_batch_follows_only_same_topic_visible_parents_and_current_joins(self):
        self.message("root")
        self.message("destination")
        self.message("parent", "root")
        self.message("reply", "parent")
        self.message("joined", "parent")
        self.join("joined", "destination")
        self.message("cleared", "parent")
        self.join("cleared", "destination")
        self.join("cleared", None, revision=2)
        self.message("remote", topic="other")
        self.message("cross-topic", "parent")
        self.join("cross-topic", "remote")
        self.message("hidden", "root", private_to="recipient")
        self.message("hidden-parent", "hidden")
        self.message("gone", "root")
        self.message("unsent-parent", "gone")
        self.message("withdrawn", "root")
        self.message("withdrawn-parent", "withdrawn")
        self.db.executemany("INSERT INTO message_removals VALUES (?, ?)", [("gone", "unsent"), ("withdrawn", "retracted")])
        ids = ["reply", "joined", "cleared", "cross-topic", "hidden-parent", "unsent-parent", "withdrawn-parent"]
        expected = ["root", "destination", "root", "cross-topic", "hidden-parent", "unsent-parent", "root"]
        self.both_paths("outside", ids, expected)
        expected[4] = "root"
        self.both_paths("recipient", ids, expected)

    def test_batch_preserves_cycles_depth_and_reuse_of_an_earlier_root(self):
        self.message("root")
        self.message("one", "root")
        self.message("two", "one")
        self.message("three", "two")
        self.message("cycle-a", "cycle-b")
        self.message("cycle-b", "cycle-a")
        with patch("aim_next.stacks.JOIN_DEPTH", 3):
            self.both_paths("owner", ["one", "three"], ["root", "root"])
            for batch in (False, True):
                for id, refusal in (("three", "too deep"), ("cycle-a", "cyclic join")):
                    roots = StackRoots(self.db, "owner")
                    if batch:
                        roots.prefetch([id] + self.siblings)
                    with self.assertRaisesRegex(Refusal, refusal):
                        roots.root(id)


def placement_counts(counts):
    return {name: counts[name] for name in ("open", "archived", "done", "open_dossiers") if name in counts}


class TopicDossiersCase(StackCase):
    def test_open_dossier_draft_marker_is_opt_in_and_reader_owned(self):
        root = self.post("Earlier dossier")
        self.post("Later dossier")
        self.committed(self.save_draft("second-topic", {"kind": "new_topic", "id": "second", "workspace_id": "w1"},
                                       "t2", "Other topic", opening={"workspace_id": "w1", "title": "Other", "participants": []}))
        self.committed(self.prepare("second-topic", "t2", submission="second-topic", send_op="send-second-topic"))
        self.committed(self.command("topic.create_and_send", {"submission_id": "second-topic"},
                                    target={"topic_id": "t2"}, op="send-second-topic"))
        draft = {"source_ref": {"kind": "message", "id": root}, "topic_id": "t1",
                 "generation": "draft-1230", "body": "Private draft words",
                 "attachments": [], "quotes": [], "addressees": []}
        target = {"draft_id": "draft-1230"}
        self.committed(self.command("draft.save", dict(draft, topic_id="t2"), target={"draft_id": "other-destination"},
                                    expected={"draft_revision": 0}))
        self.committed(self.prepare("other-destination", "t2", submission="elsewhere", send_op="send-elsewhere"))
        self.committed(self.command("draft.save", draft, target=target, expected={"draft_revision": 0}))
        args = {"topic_id": "t1", "limit": 1, "one_dossier": True}
        first = self.store.view("owner", "topic_open_dossiers", args)
        self.assertFalse(first["items"][0]["reply_draft"])
        args["cursor"] = first["next_cursor"]
        second = self.store.view("owner", "topic_open_dossiers", args)["items"][0]
        self.assertEqual(second["root_id"], root)
        self.assertIs(second["reply_draft"], True)
        self.assertNotIn("Private draft words", json.dumps(second))
        other = self.store.view("agent-a", "topic_open_dossiers", args)["items"][0]
        self.assertIs(other["reply_draft"], False)
        ordinary = self.store.view("owner", "topic_open_dossiers", dict(args, one_dossier=False))["items"][0]
        self.assertNotIn("reply_draft", ordinary)
        self.committed(self.command("draft.save", dict(draft, body=""), target=target, expected={"draft_revision": 1}))
        cleared = self.store.view("owner", "topic_open_dossiers", args)["items"][0]
        self.assertIs(cleared["reply_draft"], False)

    def page(self, cursor=None, limit=2):
        args = {"topic_id": "t1", "limit": limit}
        if cursor is not None:
            args["cursor"] = cursor
        page = self.store.view("owner", "topic_dossiers", args)
        self.assertNotIn("error", page, page)
        return page

    def counts(self):
        return self.store.view("owner", "topic_dossier_counts", {"topic_id": "t1"})["counts"]

    def archive(self, root):
        seq = self.sql("SELECT max(seq) FROM messages WHERE topic_id='t1'")[0][0]
        self.committed(self.command("stack.aside", {"through": seq}, target={"message_id": root},
                                    expected={"aside_revision": 0}, actor="owner"))

    def test_front_pages_share_the_scan_across_a_read_through(self):
        kept = self.post("An archived root that stays in Open dossiers")
        self.archive(kept)
        self.committed(self.star(kept))
        latest = self.post("Newest visible dossier", addressees=["owner"], intent="tell")
        args = {"topic_id": "t1"}
        with patch("aim_next.dossier_feed._archived", wraps=_archived) as classified:
            opening = self.store.view("owner", "topic_opening", args)["feed"]
            first_scan = classified.call_count
            self.assertGreater(first_scan, 0)
            self.committed(self.command("topic.read_through", {"seq": opening["newest_seq"]},
                                        {"topic_id": "t1"}, actor="owner"))
            listing = self.store.view("owner", "topic_open_dossiers", args)
            self.assertEqual(listing["counts"], dict(placement_counts(opening["counts"]), trashed=0))
            self.assertEqual(opening["counts"]["unread_by_author"], {"agent-a": 2})
            self.assertEqual(self.counts()["unread_by_author"], {})
            self.assertEqual([row["root_id"] for row in listing["items"]][:2], [latest, kept])
            self.assertEqual(classified.call_count, first_scan, "both views reuse the same reader checkpoint")
            notices = self.store.view("owner", "topic_open_dossiers", dict(args, include_notices=True, limit=1))
            self.assertEqual((notices["notice_count"], notices["notice_unread"]), (1, 0))
            self.assertEqual(classified.call_count, first_scan, "the notice summary reuses the warm visible roots")

            self.committed(self.join(latest, opening["dossiers"][-1]["root_id"]))
            joined = self.store.view("owner", "topic_opening", args)["feed"]
            self.assertGreater(classified.call_count, first_scan)
            self.assertNotIn(latest, [row["root_id"] for row in joined["dossiers"]])
            self.assertEqual(joined["counts"]["open"], opening["counts"]["open"] - 1)

    def test_cached_front_is_reader_specific_and_topic_access_is_checked_again(self):
        private = self.post("Private root", actor="owner", addressees=["agent-a"], whisper=True)
        args = {"topic_id": "t1"}
        for actor, can_see in (("agent-a", True), ("agent-b", False), ("agent-a", True)):
            result = self.store.view(actor, "topic_open_dossiers", args)
            self.assertEqual(private in [row["root_id"] for row in result["items"]], can_see)
            self.assertEqual(result["counts"]["open"], 2 if can_see else 1)
        self.committed(self.command("workspace.member_set", {"actor_id": "agent-b", "present": False},
                                    {"workspace_id": "w1"},
                                    {"workspace_revision": self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]}))
        self.assertEqual(self.store.view("agent-b", "topic_open_dossiers", args)["error"]["code"], "FORBIDDEN")

    def test_counts_rescan_when_the_content_stamp_is_malformed(self):
        self.post("Another visible root")
        expected = self.counts()
        stamp = json.loads(self.sql("SELECT value FROM metadata WHERE key='health_light'")[0][0])
        stamp["seq"] = float(stamp["seq"])
        self.sql("UPDATE metadata SET value=? WHERE key='health_light'", (json.dumps(stamp),))
        with patch("aim_next.dossier_feed._archived", wraps=_archived) as classified:
            self.assertEqual(self.counts(), expected)
            self.assertGreater(classified.call_count, 0)

    def test_opening_matches_point_reads_on_a_branching_dossier(self):
        parent = self.post("A single opening")
        branches = [self.post("Branch %d" % i, reply_to=parent) for i in range(4)]
        for branch in branches:
            self.post("First reply", reply_to=branch)
            self.post("More recent reply", reply_to=branch)
        args = {"topic_id": "t1"}
        with patch.object(StackRoots, "prefetch", return_value=None):
            point = self.store.view("owner", "topic_opening", args)
        batch = self.store.view("owner", "topic_opening", args)
        self.assertNotIn("error", point)
        self.assertEqual(batch, point)

    def test_newest_dossiers_page_separately_from_their_replies(self):
        opening = self.page()["dossiers"][0]["root_id"]
        first, middle, newest = [self.post("Dossier %d" % n) for n in range(3)]
        replies = [self.post("Reply %d" % n, actor="owner", reply_to=newest) for n in range(32)]
        page = self.page()
        self.assertEqual(placement_counts(page["counts"]), {"open": 4, "archived": 0, "done": 0})
        self.assertEqual([row["root_id"] for row in page["dossiers"]], [newest, middle])
        self.assertCountEqual([row["id"] for row in page["items"]], [newest, middle] + replies[-2:])
        self.assertEqual(page["newest_seq"], page["items"][-1]["seq"])
        older = self.page(page["next_cursor"])
        self.assertEqual([row["root_id"] for row in older["dossiers"]], [first, opening])
        self.assertIsNone(older["next_cursor"])
        older_replies = self.store.view("owner", "topic_messages", {
            "topic_id": "t1", "dossier_id": newest, "cursor": page["dossiers"][0]["message_cursor"], "limit": 5})
        self.assertEqual([row["id"] for row in older_replies["items"]], replies[-7:-2])
        self.assertIsNotNone(older_replies["next_cursor"])

    def test_last_sent_reply_survives_four_new_replies_without_moving_history(self):
        root = self.post("Closed dossier")
        self.committed(self.command("stack.level", {"level": "folded"}, {"message_id": root},
                                    {"level_revision": 0}))
        previous = self.post("Older writing", actor="owner", reply_to=root)
        sent = self.post("My last reply", actor="owner", reply_to=previous)
        replies = [self.post("New %d" % n, reply_to=root, addressees=["owner"], intent="tell")
                   for n in range(4)]
        for page in (self.page(), self.store.view("owner", "topic_opening", {"topic_id": "t1"})["feed"]):
            members = [item for item in page["items"] if item["stack_position"]["root_id"] == root]
            self.assertEqual([item["id"] for item in members], [root, sent, *replies])
            self.assertEqual([item["id"] for item in members[2:] if item["unread"]], replies)
            cursor = page["dossiers"][0]["message_cursor"]
            self.assertEqual(cursor, members[-2]["seq"])
            earlier = self.store.view("owner", "topic_messages", {
                "topic_id": "t1", "dossier_id": root, "cursor": cursor, "limit": 8})
            self.assertEqual([item["id"] for item in earlier["items"]], [previous, sent, *replies[:2]])

    def test_withdrawn_question_keeps_the_prior_sent_row_and_the_history_cursor(self):
        root = self.post("Closed dossier")
        self.committed(self.command("stack.level", {"level": "folded"}, {"message_id": root},
                                    {"level_revision": 0}))
        sent = self.post("Still visible", actor="owner", reply_to=root)
        question = self.post("Is it ready?", actor="owner", reply_to=root, addressees=["agent-a"], intent="ask")
        self.committed(self.command("message.withdraw", target={"message_id": question}))
        replies = [self.post("New %d" % n, reply_to=root, addressees=["owner"], intent="tell")
                   for n in range(4)]
        for history in ("recent", "past the topic probe"):
            if history != "recent":
                for n in range(64):
                    self.post("Elsewhere %d" % n, reply_to=self.opening["id"])
            with self.subTest(history=history):
                for page in (self.page(), self.store.view("owner", "topic_opening", {"topic_id": "t1"})["feed"]):
                    group = next(row for row in page["dossiers"] if row["root_id"] == root)
                    members = [item for item in page["items"] if item["stack_position"]["root_id"] == root]
                    self.assertEqual([item["id"] for item in members], [root, sent, *replies])
                    self.assertEqual(group["new_after_sent"], {
                        "sent_id": sent, "count": 4, "first_id": replies[0], "through": members[-1]["seq"]})
                    self.assertEqual(group["message_cursor"], members[-2]["seq"])
                    earlier = self.store.view("owner", "topic_messages", {
                        "topic_id": "t1", "dossier_id": root, "cursor": group["message_cursor"], "limit": 8})
                    self.assertEqual([item["id"] for item in earlier["items"]], [sent, question, *replies[:2]])
                    self.assertTrue(earlier["items"][1]["withdrawal"])

    def test_sent_candidate_skips_retracted_and_held_replies_but_the_tail_keeps_them(self):
        root = self.post("Latest usable reply")
        sent = self.post("Keep this reply", actor="owner", reply_to=root)
        removed = self.post("Retracted", actor="owner", reply_to=root)
        self.committed(self.command("message.retract", target={"message_id": removed}))
        held = self.post("In edit", actor="owner", reply_to=root)
        newest = self.post("Latest", reply_to=root)

        def check():
            db, _ = _connect(self.path)
            token = reading.set(Reading(True, 0, {held}, "test"))
            try:
                own = {}
                tail = recent_members(db, "owner", "t1", [{"id": root}], sent=own)[root]
                self.assertEqual([row["id"] for row in tail], [newest, held, removed])
                self.assertEqual(own[root]["id"], sent)
            finally:
                reading.reset(token)
                db.close()

        check()
        for n in range(64):
            self.post("Unrelated %d" % n, reply_to=self.opening["id"])
        check()

    def test_full_opening_keeps_each_sent_row_and_the_right_three_new_replies(self):
        self.archive(self.opening["id"])
        groups = {}
        for n in range(8):
            root = self.post("Repairs %d" % n)
            self.committed(self.command("stack.level", {"level": "folded"}, {"message_id": root},
                                        {"level_revision": 0}))
            sent = self.post("My reply", actor="owner", reply_to=root)
            replies = [self.post("Report %d" % i, reply_to=root, addressees=["owner"], intent="tell")
                       for i in range(3 + n % 2)]
            groups[root] = (sent, replies)
        page = self.store.view("owner", "topic_opening", {"topic_id": "t1"})["feed"]
        self.assertLessEqual(len(page["items"]), 32)
        self.assertIsNotNone(page["next_cursor"])
        seen = []
        for batch in (page, self.page(cursor=page["next_cursor"], limit=8)):
            for row in batch["dossiers"]:
                root = row["root_id"]
                seen.append(root)
                sent, replies = groups[root]
                ids = [item["id"] for item in batch["items"] if item["stack_position"]["root_id"] == root]
                self.assertIn(sent, ids)
                self.assertEqual(ids[-3:], replies[-3:])
                if len(replies) == 4:
                    self.assertIn(replies[0], ids)
        self.assertCountEqual(seen, groups.keys())

    def test_byte_limit_defers_a_partial_sent_group_without_skipping_it(self):
        from aim_next.conversation import _bounded_topic_messages, _json_bytes, plain

        self.archive(self.opening["id"])
        groups = {}
        for n in range(2):
            root = self.post("Track %d" % n)
            sent = self.post("Reader reply", actor="owner", reply_to=root)
            replies = [self.post("Report %d" % i, reply_to=root, addressees=["owner"], intent="tell")
                       for i in range(3)]
            groups[root] = [root, sent, *replies]

        def one_byte_short(answer, args, byte_limit, **scope):
            self.assertEqual(len(answer["items"]), 10)
            return _bounded_topic_messages(answer, args, _json_bytes(plain(answer)) - 1, **scope)

        with patch("aim_next.conversation._bounded_topic_messages", one_byte_short):
            first = self.store.view("owner", "topic_opening", {"topic_id": "t1"})["feed"]
        self.assertIsNotNone(first["next_cursor"])
        for batch in (first, self.page(first["next_cursor"])):
            self.assertEqual(len(batch["dossiers"]), 1)
            root = batch["dossiers"][0]["root_id"]
            self.assertEqual([item["id"] for item in batch["items"]], groups.pop(root))
        self.assertFalse(groups)

    def test_long_new_run_after_a_send_keeps_the_first_and_newest_three(self):
        root = self.post("A long run")
        sent = self.post("My reply", actor="owner", reply_to=root)
        replies = [self.post("Report %d" % n, reply_to=root, addressees=["owner"], intent="tell")
                   for n in range(14)]
        page = self.page(limit=1)
        self.assertLessEqual(len(page["items"]), 10)
        ids = [row["id"] for row in page["items"]]
        self.assertEqual(ids[:3], [root, sent, replies[0]])
        self.assertEqual(ids[-3:], replies[-3:])
        self.assertEqual(page["dossiers"][0]["new_after_sent"],
                         {"sent_id": sent, "count": 14, "first_id": replies[0], "through": page["items"][-1]["seq"]})

    def test_sent_preview_follows_visible_membership_beyond_the_recent_window(self):
        root = self.post("A shared dossier")
        public = self.post("Before the whisper", actor="owner", reply_to=root)
        sent = self.post("Private follow-up", actor="owner", reply_to=public, addressees=["agent-a"], whisper=True)
        for n in range(3):
            self.post("Later %d" % n, reply_to=root)
        # Simulate a full topic probe without the older writing.
        for n in range(64):
            self.post("Elsewhere %d" % n, reply_to=self.opening["id"])
        page = self.page()
        writing = [row["id"] for row in page["items"] if row["author_id"] == "owner"
                   and row["stack_position"]["root_id"] == root]
        self.assertEqual(writing, [sent])
        self.participation("agent-b", True)
        other = self.store.view("agent-b", "topic_dossiers", {"topic_id": "t1"})
        self.assertNotIn("error", other)
        self.assertNotIn(sent, {row["id"] for row in other["items"]})
        self.assertNotIn(public, {row["id"] for row in other["items"]})

    def read_all(self):
        through = self.sql("SELECT max(seq) FROM messages WHERE topic_id='t1'")[0][0]
        self.committed(self.command("topic.read_through", {"seq": through}, {"topic_id": "t1"}))

    def reload_feed(self):
        answer = self.store.view("owner", "topic_opening", {"topic_id": "t1"})
        self.assertNotIn("error", answer, answer.get("error"))
        self.assertLessEqual(len(_json(answer).encode()), LIMITS["summary_utf8_bytes"])
        self.assertLessEqual(len(answer["feed"]["items"]), 32)
        return answer["feed"]

    def test_reload_keeps_only_visible_unfolded_incoming_addresses_in_their_current_dossier(self):
        self.archive(self.opening["id"])
        root = self.post("One open dossier", actor="owner")
        other = self.post("Joined into the first")
        kept = self.post("Read but still whole", reply_to=other, addressees=["owner"], intent="tell")
        self.committed(self.join(other, root))
        folded = self.post("Folded by me", reply_to=root, addressees=["owner"], intent="tell")
        self.committed(self.fold(folded))
        self.post("Unaddressed", reply_to=root)
        gone = self.post("Withdrawn", reply_to=root, addressees=["owner"], intent="ask")
        self.committed(self.command("message.withdraw", target={"message_id": gone}, actor="agent-a"))
        self.participation("other-reader", True)
        self.post("Private", actor="other-reader", reply_to=root, addressees=["agent-a"], whisper=True)
        tail = [self.post("Recent %d" % n, actor="owner", reply_to=root) for n in range(2)]
        self.read_all()
        for feed in (self.reload_feed(), self.reload_feed(), self.store.view("owner", "topic_dossiers", {"topic_id": "t1"})):
            self.assertEqual([item["id"] for item in feed["items"]], [root, kept, *tail])
            self.assertNotIn("earlier_to_you", feed["dossiers"][0])
            self.assertEqual(feed["dossiers"][0]["message_cursor"], feed["items"][-2]["seq"])
        self.committed(self.fold(kept))
        self.assertNotIn(kept, {item["id"] for item in self.reload_feed()["items"]})
        self.committed(self.fold(kept, False, revision=1))
        self.assertIn(kept, {item["id"] for item in self.reload_feed()["items"]})

    def test_reload_keeps_a_read_address_when_the_rest_of_its_exchange_is_clipped(self):
        self.archive(self.opening["id"])
        root = self.post("Two discussions", actor="owner")
        addressed = self.post("To the reader", reply_to=root, addressees=["owner"], intent="tell", exchange="Signage")
        for n in range(12):
            self.post("Receipt %d " % n + "é" * 600, reply_to=root, exchange="Receipts")
        self.read_all()
        complete = self.reload_feed()
        self.assertIsNone(complete["dossiers"][0]["message_cursor"])
        with patch.dict(LIMITS, summary_utf8_bytes=24000):
            feed = self.reload_feed()
        cards = {item["id"]: item for item in feed["items"]}
        self.assertNotIn("dossier_layout_extra", cards[addressed])
        self.assertNotIn("earlier_to_you", feed["dossiers"][0])
        self.assertIsNotNone(feed["dossiers"][0]["message_cursor"])

    def test_reload_budgets_newest_first_across_dossiers_and_preserves_history(self):
        self.archive(self.opening["id"])
        roots = [self.post("Dossier %d" % n, actor="owner") for n in range(2)]
        older = [self.post("Older %d" % n, reply_to=roots[n % 2], addressees=["owner"], intent="tell")
                 for n in range(33)]
        for root in roots:
            for n in range(2):
                self.post("Recent %d" % n, reply_to=root, actor="owner")
        self.read_all()
        for _ in range(2):
            feed = self.reload_feed()
            ids = [item["id"] for item in feed["items"]]
            self.assertEqual(len(set(ids)), 32)
            self.assertEqual([mid for mid in ids if mid in older], older[-26:])
            for group in feed["dossiers"]:
                root = group["root_id"]
                behind = set(older[roots.index(root)::2]) - set(ids)
                self.assertEqual(group["earlier_to_you"], len(behind))
                cursor, history = group["message_cursor"], []
                while cursor is not None:
                    page = self.store.view("owner", "topic_messages", {
                        "topic_id": "t1", "dossier_id": root, "cursor": cursor, "exchange_layout": True, "limit": 5})
                    history.extend(item["id"] for item in page["items"])
                    cursor = page["next_cursor"]
                self.assertCountEqual(history, older[roots.index(root)::2])
                self.assertEqual(set(history) - set(ids), behind)

    def test_reload_counts_only_missing_addresses_after_the_editor_and_byte_cut(self):
        self.archive(self.opening["id"])
        root = self.post("Heavy replies", actor="owner")
        older = [self.post("Older %d " % n + "é" * 1000, reply_to=root, addressees=["owner"], intent="tell",
                           long_reason="Exercise the size of multibyte replies in a bounded opening.") for n in range(10)]
        tail = [self.post("Tail %d" % n, actor="owner", reply_to=root) for n in range(2)]
        self.read_all()
        with patch.dict(LIMITS, summary_utf8_bytes=30000):
            feed = self.reload_feed()
            delivered = [item["id"] for item in feed["items"] if item["id"] in older]
            self.assertTrue(0 < len(delivered) < len(older))
            self.assertEqual(delivered, older[-len(delivered):])
            self.assertEqual(feed["dossiers"][0]["earlier_to_you"], len(older) - len(delivered))
        draft = "x" * 117000
        self.committed(self.save_draft("reload-draft", {"kind": "topic", "id": "t1"}, "t1", draft))
        answer = self.store.view("owner", "topic_opening", {"topic_id": "t1"})
        self.assertEqual(answer["editor"]["draft"]["body"], draft)
        self.assertLessEqual(len(_json(answer).encode()), LIMITS["summary_utf8_bytes"])
        feed = answer["feed"]
        ids = [item["id"] for item in feed["items"]]
        self.assertEqual(ids[-2:], tail)
        self.assertEqual(feed["dossiers"][0]["earlier_to_you"], len(set(older) - set(ids)))

    def test_opening_projects_unread_and_read_waiting_replies_without_skipping_pages(self):
        self.archive(self.opening["id"])
        root = self.post("Folded dossier", actor="owner")
        closed = self.post("Withdrawn decision", reply_to=root, addressees=["owner"], intent="ask")
        waiting = self.post("Still need your decision?", reply_to=root, addressees=["owner"], intent="ask")
        last_read = self.sql("SELECT seq FROM messages WHERE id=?", (waiting,))[0][0]
        self.committed(self.command("topic.read_through", {"seq": last_read}, {"topic_id": "t1"}))
        self.committed(self.command("message.withdraw", target={"message_id": closed}, actor="agent-a"))
        unread = self.post("Unread update", reply_to=root, addressees=["owner"], intent="tell")
        self.participation("other-reader", True)
        hidden = self.post("Private reply to another reader", actor="other-reader", reply_to=root,
                           addressees=["agent-a"], whisper=True)
        fillers = [self.post("Intervening reply %s" % n, actor="owner", reply_to=root) for n in range(4)]

        opening = self.store.view("owner", "topic_opening", {"topic_id": "t1"})
        self.assertNotIn("error", opening, opening)
        page = opening["feed"]
        cards = {row["id"]: row for row in page["items"]}
        self.assertEqual(list(cards), [root, waiting, unread] + fillers[-2:])
        self.assertFalse(cards[waiting]["unread"])
        self.assertIn("owner", cards[waiting]["question"]["waiting_on"])
        self.assertTrue(cards[unread]["unread"])
        self.assertNotIn(hidden, cards)
        self.assertEqual(page["counts"]["unread_by_author"], {"agent-a": 1})

        cursor = page["dossiers"][0]["message_cursor"]
        self.assertEqual(cursor, cards[fillers[-2]]["seq"])
        earlier_ids = []
        while cursor is not None:
            earlier = self.store.view("owner", "topic_messages", {
                "topic_id": "t1", "dossier_id": root, "cursor": cursor, "limit": 2,
            })
            self.assertNotIn("error", earlier, earlier)
            earlier_ids.extend(row["id"] for row in earlier["items"])
            cursor = earlier["next_cursor"]
        self.assertCountEqual(earlier_ids, [waiting, closed, unread] + fillers[:-2])
        self.assertEqual(set(cards) | set(earlier_ids), {root, waiting, closed, unread, *fillers})
        self.assertEqual(self.store.view("outsider", "topic_opening", {"topic_id": "t1"})["error"]["code"],
                         "FORBIDDEN")

    def test_unread_preview_follows_join_and_move_to_its_current_root(self):
        root = self.post("Current dossier", actor="owner")
        joined = self.post("Older root now joined", addressees=["owner"], intent="tell")
        self.committed(self.join(joined, root))
        self.post("Newer reply", actor="owner", reply_to=root)
        self.post("Newest reply", actor="owner", reply_to=root)
        self.assertIn(joined, [row["id"] for row in self.page(limit=1)["items"]])

        self.committed(self.command("opening.save", {
            "workspace_id": "w1", "topic_id": "moved-topic", "title": "Destination",
            "participants": [], "body": "", "attachments": [],
        }, {"opening_id": "destination"}, {"opening_revision": 0}))
        self.committed(self.command("opening.publish", target={"opening_id": "destination"},
                                    expected={"opening_revision": 1}))
        self.committed(self.command("stack.move", {"topic_id": "moved-topic"}, {"message_id": root},
                                    {"source_topic_id": "t1", "move_revision": 0}))
        feed = self.store.view("owner", "topic_dossiers", {"topic_id": "moved-topic"})
        self.assertNotIn("error", feed, feed)
        row = next(row for row in feed["items"] if row["id"] == joined)
        self.assertTrue(row["unread"])
        self.assertEqual(row["stack_position"]["root_id"], root)
        self.assertNotIn(joined, [row["id"] for row in self.page()["items"]])

    def test_attention_previews_fit_the_row_and_opening_budgets(self):
        self.archive(self.opening["id"])
        root = self.post("Long dossier", actor="owner")
        unread = [self.post("Unread %d " % n + "é" * 80, reply_to=root, addressees=["owner"], intent="tell")
                  for n in range(16)]
        recent = [self.post("Recent reply", actor="owner", reply_to=root) for _ in range(2)]
        page = self.page(limit=1)
        self.assertEqual([row["id"] for row in page["items"]], [root, *unread[:6], *recent])
        self.assertEqual(page["counts"]["unread_by_author"], {"agent-a": len(unread)})
        with patch("aim_next.dossier_feed.ATTENTION_PREVIEW_BYTES", 5000):
            limited = self.page(limit=1)
            ids = [row["id"] for row in limited["items"]]
            self.assertLess(len(ids), len(page["items"]))
            self.assertEqual(ids[-2:], recent)
            self.assertEqual(limited["dossiers"], page["dossiers"])

        with patch.dict(LIMITS, summary_utf8_bytes=16000):
            opening = self.store.view("owner", "topic_opening", {"topic_id": "t1"})
            self.assertNotIn("error", opening, opening)
            self.assertLessEqual(len(_json(opening).encode("utf-8")), LIMITS["summary_utf8_bytes"])
        trimmed = opening["feed"]
        ids = [row["id"] for row in trimmed["items"]]
        self.assertLess(len(ids), len(page["items"]))
        self.assertEqual(ids[0], root)
        self.assertEqual(ids[-2:], recent)
        self.assertEqual(trimmed["dossiers"], [dict(page["dossiers"][0], earlier_to_you=len(set(unread) - set(ids)))])

    def test_large_saved_draft_gets_space_before_sparse_reply_previews(self):
        self.archive(self.opening["id"])
        root = self.post("Dossier with saved writing", actor="owner")
        for index in range(10):
            self.post("Older unread %d " % index + "é" * 900, reply_to=root, addressees=["owner"], intent="tell",
                      long_reason="Keep the complete multi-byte preview for the feed size limit.")
        recent = [self.post("New reply", actor="owner", reply_to=root) for _ in range(2)]
        draft = "Saved topic draft " + "x" * 109983
        self.committed(self.save_draft("long-topic-draft", {"kind": "topic", "id": "t1"}, "t1", draft))
        opening = self.store.view("owner", "topic_opening", {"topic_id": "t1"})
        self.assertNotIn("error", opening, opening)
        self.assertIsNotNone(opening["editor"])
        self.assertEqual(opening["editor"]["draft"]["body"], draft)
        feed = opening["feed"]
        by_id = {row["id"]: row for row in feed["items"]}
        self.assertTrue(set([root, *recent]).issubset(by_id))
        self.assertLess(len(by_id), len(self.page(limit=1)["items"]))
        self.assertEqual(feed["dossiers"][0]["message_cursor"], by_id[recent[0]]["seq"])
        self.assertLessEqual(len(_json(opening).encode("utf-8")), LIMITS["summary_utf8_bytes"])

    def publish_preview_file(self, media_id):
        media = {"media_id": media_id}
        body = b"fixture attachment"
        operation = "publish-" + media_id
        self.committed(self.command("media.begin", {
            "name": "preview.txt", "content_type": "text/plain", "size_bytes": len(body),
            "sha256": sha256(body).hexdigest(), "publish_operation_id": operation,
        }, media, {"media_revision": 0}, actor="agent-a"))
        publish = self.envelope("media.publish", media, {}, {"media_revision": 1}, op=operation)
        self.committed(self.store.publish_media("agent-a", publish, BytesIO(body)))
        return {"id": media_id}

    def test_attachment_annotation_still_leaves_room_for_the_saved_draft(self):
        self.archive(self.opening["id"])
        root = self.post("Dossier with an attachment", actor="owner")
        attachment = self.publish_preview_file("preview-file")
        attached = self.post("Older attachment", reply_to=root, addressees=["owner"], intent="tell",
                             attachments=[attachment])
        self.sql("INSERT INTO attachment_removals VALUES (?, ?, ?, ?)",
                 ("preview-file", "owner", 1234, "remove-preview-file"))
        for index in range(9):
            self.post("Older unread %d " % index + "é" * 900, reply_to=root, addressees=["owner"], intent="tell",
                      long_reason="Keep the complete multi-byte preview for the feed size limit.")
        recent = [self.post("New reply", actor="owner", reply_to=root) for _ in range(2)]

        source = {"kind": "topic", "id": "t1"}
        self.committed(self.save_draft("near-limit-draft", source, "t1", "a" * 90000))
        with patch("aim_next.media_removal.project"):
            without_annotation = self.store.view("owner", "topic_opening", {"topic_id": "t1"})
        size = len(_json(without_annotation).encode("utf-8"))
        draft = "a" * (90000 + LIMITS["summary_utf8_bytes"] - size - 2)
        self.committed(self.save_draft("near-limit-draft", source, "t1", draft, revision=1))
        opening = self.store.view("owner", "topic_opening", {"topic_id": "t1"})
        self.assertNotIn("error", opening, opening)
        self.assertIsNotNone(opening["editor"])
        self.assertEqual(opening["editor"]["draft"]["body"], draft)
        cards = {row["id"]: row for row in opening["feed"]["items"]}
        self.assertEqual(cards[attached]["attachments"][0]["removal"]["at_ms"], 1234)
        self.assertEqual(opening["feed"]["dossiers"][0]["message_cursor"], cards[recent[0]]["seq"])
        self.assertLessEqual(len(_json(opening).encode("utf-8")), LIMITS["summary_utf8_bytes"])

    def test_feed_budget_counts_removal_annotations_across_dossiers(self):
        self.archive(self.opening["id"])
        attachments = [self.publish_preview_file("preview-file-%d" % n) for n in range(8)]
        roots = []
        for index in range(8):
            root = self.post("Dossier %d" % index, actor="owner")
            roots.append(root)
            for reply in range(6):
                self.post("Older file update %d %s" % (reply, "é" * 500), reply_to=root,
                          addressees=["owner"], intent="tell", attachments=attachments)
            self.post("New reply", actor="owner", reply_to=root)
            self.post("Latest reply", actor="owner", reply_to=root)
        for attachment in attachments:
            identity = attachment["id"]
            self.sql("INSERT INTO attachment_removals VALUES (?, ?, ?, ?)",
                     (identity, "owner", 1234, "remove-" + identity))

        page = self.page(limit=8)
        self.assertCountEqual([row["root_id"] for row in page["dossiers"]], roots)
        self.assertTrue(any(row["attachments"][0]["removal"] for row in page["items"] if row["attachments"]))
        self.assertLessEqual(len(_json(page).encode("utf-8")), LIMITS["summary_utf8_bytes"])

    def test_combined_opening_fits_the_browser_card_limit_with_eight_dossiers(self):
        self.archive(self.opening["id"])
        asks, roots = [], []
        for index in range(8):
            root = self.post("Dossier %d" % index, actor="owner")
            roots.append(root)
            asks.append(self.post("Still waiting?", reply_to=root, addressees=["owner"], intent="ask"))
            self.post("Older unread reply", reply_to=root, addressees=["owner"], intent="tell")
            self.post("Recent update", actor="owner", reply_to=root)
            self.post("Latest update", actor="owner", reply_to=root)
        opening = self.store.view("owner", "topic_opening", {"topic_id": "t1"})
        self.assertNotIn("error", opening, opening)
        cards = {row["id"] for row in opening["feed"]["items"]}
        self.assertEqual(len(cards), 32)
        self.assertTrue(set(roots + asks).issubset(cards))
        self.assertEqual([row["earlier_to_you"] for row in opening["feed"]["dossiers"]], [1] * 8)
        fallback = self.store.view("owner", "topic_dossiers", {"topic_id": "t1"})
        self.assertEqual({row["id"] for row in fallback["items"]}, cards)
        self.assertEqual(fallback["dossiers"], opening["feed"]["dossiers"])
        self.assertEqual(len(self.page(limit=8)["items"]), 40)

    def test_waiting_preview_survives_a_truncated_exchange_layout(self):
        root = self.post("Labelled dossier", actor="owner")
        waiting = self.post("Old decision?", reply_to=root, addressees=["owner"], intent="ask", exchange="Decision")
        last_read = self.sql("SELECT seq FROM messages WHERE id=?", (waiting,))[0][0]
        self.committed(self.command("topic.read_through", {"seq": last_read}, {"topic_id": "t1"}))
        for index in range(12):
            self.post("Older receipt %d " % index + "é" * 600, reply_to=root, exchange="Receipts")
        recent = [self.post("Brief update", reply_to=root, exchange="Receipts") for _ in range(2)]
        last_read = self.sql("SELECT seq FROM messages WHERE id=?", (recent[-1],))[0][0]
        self.committed(self.command("topic.read_through", {"seq": last_read}, {"topic_id": "t1"}))

        complete = self.page(limit=1)
        self.assertIsNone(complete["dossiers"][0]["message_cursor"])
        with patch.dict(LIMITS, summary_utf8_bytes=22000):
            partial = self.page(limit=1)
        cards = {row["id"]: row for row in partial["items"]}
        self.assertEqual(list(cards), [root, waiting, *recent])
        self.assertNotIn("dossier_layout_extra", cards[waiting])
        self.assertEqual(partial["dossiers"][0]["message_cursor"], cards[recent[0]]["seq"])

    def test_recent_reply_fallback_seeks_members_even_with_unrelated_history(self):
        history = self.post("Independent history", actor="owner")
        target = self.post("Quiet dossier", actor="owner")
        replies = [self.post("Visible reply %d" % index, actor="owner", reply_to=target)
                   for index in range(3)]
        seed = self.post("An unrelated reply", actor="owner", reply_to=history)

        def grow(count, start):
            # Keep the tip full of replies in another dossier. Only the
            # direct fallback query is measured against these synthetic rows.
            with sqlite3.connect(str(self.path)) as db:
                columns = [row[1] for row in db.execute("PRAGMA table_info(messages)") if row[1] != "seq"]
                names = ",".join(columns)
                original = dict(zip(columns, db.execute(
                    "SELECT " + names + " FROM messages WHERE id=?", (seed,)).fetchone()))
                records = []
                for index in range(start, start + count):
                    key = "unrelated-reply-%d" % index
                    row = dict(original, id=key, operation_id=key)
                    records.append([row[name] for name in columns])
                db.executemany("INSERT INTO messages(" + names + ") VALUES (" +
                               ",".join("?" for _ in columns) + ")", records)

        def observe():
            db, _ = _connect(self.path)
            steps = [0]

            def count():
                steps[0] += 1
                return 0

            db.set_progress_handler(count, 1)
            try:
                rows = recent_members(db, "owner", "t1", [{"id": target}])[target]
                self.assertEqual([row["id"] for row in rows], list(reversed(replies)))
                return steps[0]
            finally:
                db.close()

        grow(80, 0)
        before = observe()
        grow(1500, 80)
        after = observe()
        self.assertLessEqual(after, before + 100, (before, after))

    def test_counts_use_personal_archive_and_current_canonical_roots(self):
        opening = self.page()["dossiers"][0]["root_id"]
        old, destination, joined, trashed = [self.post("Dossier %d" % n) for n in range(4)]
        self.archive(old)
        self.archive(joined)
        self.committed(self.join(joined, destination))
        self.committed(self.command("stack.trash", {"trashed": True}, target={"message_id": trashed},
                                    expected={"trash_revision": 0}, actor="owner"))
        self.assertEqual(placement_counts(self.page()["counts"]), {"open": 2, "archived": 1, "done": 0})
        self.assertEqual(self.counts(), self.page()["counts"])
        self.assertEqual([row["root_id"] for row in self.page()["dossiers"]], [destination, opening])
        self.post("A reply by this reader leaves it in Archive", actor="owner", reply_to=old)
        self.assertEqual(placement_counts(self.counts()), {"open": 2, "archived": 1, "done": 0})
        self.post("A reply for the reader brings it back", reply_to=old, addressees=["owner"], intent="tell")
        self.assertEqual(placement_counts(self.counts()), {"open": 3, "archived": 0, "done": 0})

    def test_counts_and_pages_respect_access_and_bad_cursors(self):
        for name in ("topic_dossiers", "topic_dossier_counts"):
            self.assertIn("error", self.store.view("outsider", name, {"topic_id": "t1"}))
        self.assertEqual(placement_counts(self.page()["counts"]), {"open": 1, "archived": 0, "done": 0})
        self.assertIsNone(self.page()["next_cursor"])
        self.assertIn("error", self.store.view("owner", "topic_dossiers", {"topic_id": "t1", "cursor": [True, 1, 2]}))

    def test_another_readers_whisper_is_absent_from_counts_and_previews(self):
        self.participation("agent-b", True)
        args = {"topic_id": "t1"}
        before = self.store.view("agent-b", "topic_dossier_counts", args)["counts"]
        hidden = self.post("A private dossier", actor="owner", addressees=["agent-a"], whisper=True)
        unseen = self.store.view("agent-b", "topic_dossiers", args)
        self.assertEqual(unseen["counts"], before)
        self.assertNotIn(hidden, [row["id"] for row in unseen["items"]])
        seen = self.store.view("agent-a", "topic_dossiers", args)
        self.assertEqual(seen["counts"]["open"], before["open"] + 1)
        self.assertIn(hidden, [row["root_id"] for row in seen["dossiers"]])

    def test_window_projects_in_place_gaps_and_restores_only_the_requested_range(self):
        roots = [self.post("Dossier %d" % n) for n in range(6)]
        frontier = self.page(limit=4)["next_cursor"]
        args = {"topic_id": "t1", "window": {"root_ids": [roots[4], roots[2]], "through": frontier}}
        counts = self.store.view("owner", "topic_dossier_counts", args)
        self.assertNotIn("error", counts, counts)
        gaps = counts["gaps"]
        self.assertEqual([(row["after"], row["count"]) for row in gaps], [(None, 1), (roots[4], 1)])
        for gap, wanted in zip(gaps, [roots[5], roots[3]]):
            self.assertIsNotNone(gap["first_ms"])
            answer = self.store.view("owner", "topic_dossiers", {
                "topic_id": "t1", "cursor": gap["cursor"], "through": gap["through"]})
            self.assertEqual([row["root_id"] for row in answer["dossiers"]], [wanted])
            self.assertIsNone(answer["next_cursor"])
        args["window"]["through"] = None
        args["window"]["root_ids"].append(roots[5])
        self.archive(roots[1])
        counts = self.store.view("owner", "topic_dossier_counts", args)
        self.assertEqual(placement_counts(counts["counts"]), {"open": 6, "archived": 1, "done": 0})
        self.assertEqual([(row["after"], row["count"]) for row in counts["gaps"]], [(roots[4], 1), (roots[2], 2)])

    def test_open_list_pages_canonical_metadata_beyond_the_feed(self):
        older = self.post("# Older trail\n\nBody stays in the feed", addressees=["owner"], intent="ask")
        starred = self.post("Recent crossing")
        reply = self.post("Reply has its own words", reply_to=starred)
        self.committed(self.star(reply))
        self.committed(self.name(starred, "Creek crossing"))
        archived = self.post("Archived trail")
        self.archive(archived)
        trashed = self.post("Trashed trail")
        self.committed(self.command("stack.trash", {"trashed": True}, target={"message_id": trashed},
                                    expected={"trash_revision": 0}, actor="owner"))
        view = lambda **args: self.store.view("owner", "topic_open_dossiers", {"topic_id": "t1", **args})
        page = view(limit=1)
        self.assertEqual(page["counts"], dict(placement_counts(self.counts()), trashed=1))
        self.assertEqual(page["items"][0]["root_id"], starred)
        self.assertEqual(page["items"][0]["title"], "Creek crossing")
        self.assertTrue(page["items"][0]["starred"])
        older_row = view(limit=1, cursor=page["next_cursor"])["items"][0]
        self.assertEqual(older_row["root_id"], older)
        self.assertEqual(older_row["title"], "Older trail")
        self.assertTrue(older_row["waits"])
        self.assertGreater(older_row["unread"], 0)
        self.assertEqual(set(older_row), {"root_id", "title", "unread", "waits", "starred", "kind", "stage",
                                         "wait_counts", "placement", "activity_ms"})
        self.assertIsNone(older_row["placement"]["through"])
        self.assertEqual(older_row["placement"]["aside_revision"], 0)
        self.post("Another reader brings it back", reply_to=archived, addressees=["owner"], intent="tell")
        self.assertIn(archived, [row["root_id"] for row in view()["items"]])
        self.assertIn("error", view(cursor=[True, 1, 2]))
        self.assertIn("error", self.store.view("outsider", "topic_open_dossiers", {"topic_id": "t1"}))

    def test_open_list_does_not_expose_another_readers_whisper(self):
        self.participation("agent-b", True)
        args = {"topic_id": "t1"}
        hidden = self.post("A private title", actor="owner", addressees=["agent-a"], whisper=True)
        denied = self.store.view("agent-b", "topic_open_dossiers", args)
        self.assertNotIn(hidden, [row["root_id"] for row in denied["items"]])
        counts = self.store.view("agent-b", "topic_dossier_counts", args)["counts"]
        self.assertEqual(denied["counts"], dict(placement_counts(counts), trashed=0))
        visible = self.store.view("agent-a", "topic_open_dossiers", args)
        self.assertIn(hidden, [row["root_id"] for row in visible["items"]])

    def test_open_list_notices_use_visible_membership_and_public_agent_openings(self):
        lone = self.post("A notice")
        self.post("An ordinary opening", actor="owner")
        self.post("A question", addressees=["owner"], intent="ask")
        self.post("A private post", actor="owner", addressees=["agent-a"], whisper=True)
        hidden_reply = self.post("Notice with a whisper")
        self.participation("agent-b", True)
        self.post("Private reply", actor="owner", addressees=["agent-b"], reply_to=hidden_reply, whisper=True)
        replied = self.post("Notice with a reply")
        self.post("Public reply", actor="owner", reply_to=replied)
        joined_into = self.post("Notice with an older joined post")
        self.committed(self.act("stack.join", lone, {"into": joined_into}))
        plain = self.post("A newer notice")
        foreground = self.post("A newer ordinary opening", actor="owner")
        args = {"topic_id": "t1"}
        for reader, expected in (("owner", {plain}), ("agent-a", {hidden_reply, plain})):
            ordinary = self.store.view(reader, "topic_open_dossiers", args)["items"]
            self.assertFalse(any("notice" in item for item in ordinary))
            notices = self.store.view(reader, "topic_open_dossiers", dict(args, include_notices=True))["items"]
            self.assertEqual({row["root_id"] for row in notices if row.get("notice")}, expected)
            for row in notices:
                if row["root_id"] in expected:
                    self.assertEqual(row["notice"], {"seq": row["placement"]["observed_through"], "aside_revision": 0})
            front = self.store.view(reader, "topic_open_dossiers", dict(args, include_notices=True, limit=1))
            self.assertEqual([row["root_id"] for row in front["items"]], [foreground])
            self.assertEqual(front["notice_count"], len(expected))
            self.assertEqual(front["notice_unread"], sum(row["unread"] for row in notices if "notice" in row))

    def test_open_list_displays_kinds_without_replacing_legacy_birth_words(self):
        recorded = {}
        expected = {}
        for prior, label in (("Feature", "Build"), ("research", "Question"),
                             ("This case follows the first release.", None), ("Other", None), ("Hand-off", "Hand-off")):
            root = self.post(prior, actor="owner")
            self.committed(self.command("stack.cover", {"nature": "Build", "stands": "Work in progress."},
                                        target={"message_id": root}, expected={"cover_revision": 0}))
            self.sql("UPDATE message_acts SET value=json_set(value,'$.birth.nature',?) "
                     "WHERE message_id=? AND kind='cover'", (prior, root))
            recorded[root] = prior
            expected[root] = label
        empty = self.post("A card without a cover", actor="owner")
        expected[empty] = None
        rows = self.store.view("owner", "topic_open_dossiers", {"topic_id": "t1", "limit": 20})["items"]
        self.assertEqual({row["root_id"]: row["kind"] for row in rows if row["root_id"] in expected}, expected)
        for root, prior in recorded.items():
            read = self.store.view("owner", "dossier_cover", {"message_id": root})
            self.assertEqual(read["cover"]["birth"]["nature"], prior)

    def test_dossier_unread_lookup_matches_joined_delivery_and_mark_without_changing_rail_rows(self):
        root = self.post("Water gauge", actor="owner")
        joined = self.post("Yesterday’s reading")
        self.committed(self.join(joined, root))
        joined_seq = self.sql("SELECT seq FROM messages WHERE id=?", (joined,))[0][0]
        self.committed(self.command("topic.read_through", {"seq": joined_seq, "from_seq": joined_seq},
                                    target={"topic_id": "t1"}, actor="owner"))
        latest = self.post("Today’s reading", reply_to=root, addressees=["owner"], intent="tell")
        mark = {"message_id": joined}
        self.committed(self.command("message.mark", {"marked": True}, target=mark, expected={"mark_revision": 0}, actor="owner"))

        def lookup(actor="owner", root_id=root):
            return self.store.view(actor, "dossier_oldest_unread", {"topic_id": "t1", "root_id": root_id})

        def agent_attention():
            answer = self.store.view("owner", "topic_unread", {"topic_id": "t1", "agent_attention": True})
            return answer["agent_attention"]["unread_by_author"]

        before = self.records()
        self.assertEqual(lookup()["oldest_unread"]["id"], joined)
        self.assertEqual(self.counts()["unread_by_author"], {"agent-a": 2})
        self.assertEqual(agent_attention(), {"agent-a": 2})
        self.assertNotIn("agent_attention", self.store.view("owner", "topic_unread", {"topic_id": "t1"}))
        rail = self.store.view("owner", "topic_open_dossiers", {"topic_id": "t1"})
        self.assertNotIn("oldest_unread", next(row for row in rail["items"] if row["root_id"] == root))
        self.assertEqual(self.records(), before)
        self.assertIn("error", lookup("outsider"))
        self.assertIn("error", lookup(root_id=joined))

        self.committed(self.command("message.mark", {"marked": False}, target=mark, expected={"mark_revision": 1}, actor="owner"))
        self.assertEqual(lookup()["oldest_unread"]["id"], latest)
        self.assertEqual(self.counts()["unread_by_author"], {"agent-a": 1})
        self.assertEqual(agent_attention(), {"agent-a": 1})
        seq = self.sql("SELECT seq FROM messages WHERE id=?", (latest,))[0][0]
        self.committed(self.command("topic.read_through", {"seq": seq, "from_seq": seq}, target={"topic_id": "t1"}, actor="owner"))
        self.assertIsNone(lookup()["oldest_unread"])
        self.assertEqual(self.counts()["unread_by_author"], {})
        self.assertEqual(agent_attention(), {})

    def test_dossier_unread_lookup_never_reveals_a_hidden_root_or_reply(self):
        self.participation("agent-b", True)
        public = self.post("Public route")
        hidden = self.post("Private route", actor="owner", addressees=["agent-a"], whisper=True)
        self.post("Private reply", actor="owner", addressees=["agent-a"], whisper=True, reply_to=public)
        args = {"topic_id": "t1", "root_id": hidden}
        refusal = self.store.view("agent-b", "dossier_oldest_unread", args)["error"]
        args["root_id"] = "m-" + "0" * 32
        self.assertEqual(self.store.view("agent-b", "dossier_oldest_unread", args)["error"], refusal)
        args["root_id"] = public
        self.assertEqual(self.store.view("agent-b", "dossier_oldest_unread", args)["oldest_unread"]["id"], public)
