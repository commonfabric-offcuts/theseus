from __future__ import annotations

"""The opening's recent completions follow this reader's Done shelf."""

import sqlite3
from unittest.mock import patch

from aim_next import dossier_feed, removal
from aim_next.contract import LIMITS, _json
from aim_next.store import _connect
from test_stacks import StackCase


NOW = 1_800_000_000_000
DAY = 25 * 60 * 60 * 1000


class RecentDoneCase(StackCase):
    def feed(self, now=NOW, actor="owner"):
        with patch.object(dossier_feed, "_now_ms", return_value=now):
            result = self.store.view(actor, "topic_opening", {"topic_id": "t1"})
        self.assertNotIn("error", result, result)
        return result["feed"]

    def mark(self, root, stamp=NOW, *, actor="owner", **options):
        seq, = self.sql("SELECT seq FROM messages WHERE id=?", (root,))[0]
        with patch("aim_next.stacks._now_ms", return_value=stamp):
            return self.committed(self.command("stack.aside", dict(through=seq, **(options or {"done": True})),
                                               {"message_id": root}, {"aside_revision": 0}, actor=actor, op="mark-" + root))

    def test_only_current_dated_done_roots_for_this_reader(self):
        newest, older, opened, trashed, kept, starred, returned, legacy = [self.post() for _ in range(8)]
        self.mark(newest)
        self.mark(older, NOW - 1)
        self.mark(opened)
        self.committed(self.command("stack.aside", {"through": None}, {"message_id": opened}, {"aside_revision": 1}))
        self.mark(trashed)
        self.committed(self.command("stack.trash", {"trashed": True}, {"message_id": trashed}, {"trash_revision": 0}))
        self.mark(kept, keep=True)
        self.committed(self.star(starred))
        self.mark(starred)
        self.mark(returned)
        self.post("Back in the feed", reply_to=returned, addressees=["owner"], intent="tell")
        self.mark(legacy)
        self.sql("UPDATE message_acts SET value=json_remove(value,'$.done_ms') "
                 "WHERE kind='aside' AND message_id=?", (legacy,))
        feed = self.feed()
        self.assertEqual(feed["counts"]["done"], 3)
        self.assertEqual(feed["done_recent"], [
            {"message_id": newest, "done_ms": NOW, "operation_id": "mark-" + newest},
            {"message_id": older, "done_ms": NOW - 1, "operation_id": "mark-" + older}])
        self.assertNotIn("done_recent_more", feed)
        self.assertEqual(self.feed(actor="agent-a")["done_recent"], [])
        self.assertEqual(self.feed()["done_recent"], feed["done_recent"])
        self.committed(self.star(starred, False, 1))
        self.assertEqual(self.feed()["done_recent"][0]["message_id"], starred)

    def test_only_visible_words_record_exposure_on_open(self):
        self.post("Topic start")
        done = self.post("Done words", actor="owner")
        visible = self.post("Visible words", actor="owner")
        self.mark(done, actor="agent-a")
        for attempt in range(2):
            with patch.object(removal, "content_ids", wraps=removal.content_ids) as checked:
                feed = self.feed(actor="agent-a")
            if attempt:
                # Once exposure is recorded, this snapshot is final.
                self.assertEqual(checked.call_count, 1)
            self.assertEqual([mark["message_id"] for mark in feed["done_recent"]], [done])
            self.assertIn(visible, [item["id"] for item in feed["items"]])
            self.assertNotIn("Done words", _json(feed))
            self.assertEqual(self.sql("SELECT message_id FROM message_first_exposures "
                                      "WHERE message_id IN (?,?) AND by='agent-a'", (done, visible)), [(visible,)])
            self.assertEqual(self.sql("SELECT message_id FROM message_exposures "
                                      "WHERE message_id IN (?,?) AND actor_id='agent-a'", (done, visible)), [(visible,)])

    def test_warm_list_expires_at_the_boundary_without_scanning_or_aliasing(self):
        root = self.post()
        self.mark(root, NOW - DAY)
        args = {"topic_id": "t1"}
        with patch.object(dossier_feed, "_now_ms", return_value=NOW):
            self.assertEqual(self.store.view("owner", "topic_open_dossiers", args)["counts"]["done"], 1)
        with patch.object(dossier_feed, "_topic_root_rows", side_effect=AssertionError("read the saved page")):
            first, = self.feed()["done_recent"]
            self.assertEqual(first["message_id"], root)
            first["operation_id"] = "edited by caller"
            self.assertEqual(self.feed()["done_recent"][0]["operation_id"], "mark-" + root)
            expired = self.feed(NOW + 1)
            self.assertEqual(expired["done_recent"], [])
            self.assertEqual(expired["counts"]["done"], 1)

    def test_clock_rollback_cannot_show_a_future_mark_or_cache_its_absence(self):
        root = self.post()
        self.mark(root)
        self.assertEqual(self.feed(NOW - 1)["done_recent"], [])
        self.assertEqual(self.feed()["done_recent"][0]["message_id"], root)
        self.assertEqual(self.feed(NOW - 1)["done_recent"], [])
        self.assertEqual(self.feed()["done_recent"][0]["message_id"], root)

    def test_recent_marks_never_displace_a_saved_draft_or_sparse_replies(self):
        for i in range(12):
            self.mark(self.post(), NOW - i)
        root = self.post("Question", actor="owner")
        older = self.post("An unread reply", reply_to=root, intent="tell", addressees=["owner"])
        for i in range(2):
            self.post("Recent", reply_to=root, actor="owner")
        draft = "Draft " + "x" * 96000
        self.committed(self.save_draft("draft", {"kind": "topic", "id": "t1"}, "t1", draft))
        with patch.object(dossier_feed, "_now_ms", return_value=NOW):
            args = {"topic_id": "t1"}
            full = self.store.view("owner", "topic_opening", args)
            self.assertEqual(len(full["feed"].pop("done_recent")), 12)
            expected = [item["id"] for item in full["feed"]["items"]]
            self.assertIn(older, expected)
            with patch.dict(LIMITS, summary_utf8_bytes=len(_json(full).encode())):
                tight = self.store.view("owner", "topic_opening", args)
            self.assertEqual(tight["editor"]["draft"]["body"], draft)
            self.assertEqual([item["id"] for item in tight["feed"]["items"]], expected)
            self.assertEqual(tight["reply_editor"]["source_ref"], full["reply_editor"]["source_ref"])
            self.assertNotIn("done_recent", tight["feed"])

    def test_tight_opening_keeps_a_prefix_and_reports_the_omission(self):
        for i in range(8):
            self.mark(self.post(), NOW - i)
        args = {"topic_id": "t1"}
        with patch.object(dossier_feed, "_now_ms", return_value=NOW):
            page = self.store.view("owner", "topic_opening", args)
            feed = page["feed"]
            marks = feed["done_recent"]
            feed.update(done_recent=marks[:3], done_recent_more=True)
            with patch.dict(LIMITS, summary_utf8_bytes=len(_json(page).encode())):
                limited = self.feed()
            self.assertEqual(limited["done_recent"], marks[:3])
            self.assertIs(limited["done_recent_more"], True)
            self.assertEqual(self.feed()["done_recent"], marks)

    def test_newest_hundred_and_last_hidden_completion_expire_independently(self):
        # Put the oldest completions on the newest roots. A scan that
        # stops after the first hundred would miss the latest marks.
        with sqlite3.connect(self.path) as db:
            for i in range(102):
                mid = "root-%d" % i
                seq = db.execute("INSERT INTO messages(id,topic_id,author_id,body,attachments,quotes,addressees,"
                                 "operation_id,sent_ms) VALUES (?,'t1','owner','Done','[]','[]','[]',?,?)",
                                 (mid, "post-" + mid, NOW - DAY - 1000)).lastrowid
                db.execute("INSERT INTO message_acts(kind,message_id,topic_id,seq,owner,actor_id,value,at_ms,revision) "
                           "VALUES ('aside',?,'t1',?,'owner','owner',json_object('through',?,'done_ms',?,"
                           "'done',json_object('manual',json('true'),'operation_id',?)),?,1)",
                           (mid, seq, seq, NOW - i, "mark-" + mid, NOW - i))
        with patch.object(dossier_feed, "_topic_root_rows", wraps=dossier_feed._topic_root_rows) as scan:
            first = self.feed()
            self.assertEqual(first["counts"]["done"], 102)
            self.assertEqual([row["message_id"] for row in first["done_recent"]],
                             ["root-%d" % i for i in range(100)])
            self.assertIs(first.get("done_recent_more"), True)
            self.assertIs(self.feed(NOW + DAY - 100)["done_recent_more"], True)
            exact = self.feed(NOW + DAY - 99)
            self.assertEqual(exact["done_recent"], first["done_recent"])
            self.assertNotIn("done_recent_more", exact)
            self.assertEqual(self.feed(NOW + DAY)["done_recent"], first["done_recent"][:1])
            self.assertEqual(scan.call_count, 1)

    def traced_feed(self, walks, actor="owner"):
        statements = []

        def connect(*args, **kwargs):
            db, runtime = _connect(*args, **kwargs)
            db.set_trace_callback(statements.append)
            return db, runtime

        with patch("aim_next.store._connect", connect):
            feed = self.feed(actor=actor)
        timelines = [q for q in statements if " AS sent_seq" in q and " AS event_ms" in q]
        self.assertEqual(len(timelines), walks, timelines)
        return feed

    def test_saved_replies_keep_two_readers_with_the_same_roots_separate(self):
        self.participation("other-reader", True)
        first = self.post("First thread")
        root = self.post("Visible to everyone")
        private = {who: self.post("Private answer for " + who, actor=who, reply_to=root,
                                  whisper=True, addressees=["agent-a"]) for who in ("owner", "other-reader")}
        # The same roots in the same order have different visible replies.
        for actor, other in (("owner", "other-reader"), ("other-reader", "owner")):
            cold = self.traced_feed(1, actor)
            warm = self.traced_feed(0, actor)
            # Recording a first exposure can advance the commit.
            self.assertEqual(cold["items"], warm["items"])
            self.assertEqual(cold["dossiers"], warm["dossiers"])
            self.assertIn(private[actor], [r["id"] for r in warm["items"]])
            self.assertNotIn(private[other], _json(warm))
        self.assertNotIn(private["other-reader"], _json(self.traced_feed(0)))
        # Agent holds can change with time. Even after first exposure, walk again.
        self.feed(actor="agent-b")
        agent = self.traced_feed(1, "agent-b")
        for mid in private.values():
            self.assertNotIn(mid, _json(agent))
        reply = self.post("Now has a reply", reply_to=first)
        later = self.traced_feed(1)
        self.assertIn(reply, [row["id"] for row in later["items"]])
        self.assertEqual(later, self.traced_feed(0))

    def test_warm_reply_events_track_edit_placement_and_withdrawal(self):
        root = self.post("Planning")
        with patch("aim_next.conversation._now_ms", return_value=NOW - 5000):
            changed = self.post("The room is Maple.", actor="owner", reply_to=root)
        with patch("aim_next.conversation._now_ms", return_value=NOW - 3000):
            self.post("Use the stairs.", actor="owner", reply_to=root)
            last = self.post("Coffee will be ready.", actor="owner", reply_to=root)
        with patch("aim_next.conversation._now_ms", return_value=NOW - 1000):
            question = self.post("Is it ready?", actor="owner", reply_to=root, addressees=["agent-a"], intent="ask")
        before = self.traced_feed(1)
        self.assertEqual(before, self.traced_feed(0))
        self.assertNotIn(changed, [r["id"] for r in before["items"]])
        self.assertIn(question, [r["id"] for r in before["items"]])
        with patch("aim_next.delivery._now_ms", return_value=NOW):
            self.committed(self.command("message.edit", {"body": "The room is Birch."},
                                        {"message_id": changed}, {"message_revision": 1}))
        edited = self.traced_feed(1)
        self.assertEqual(edited, self.traced_feed(0))
        cards = {row["id"]: row for row in edited["items"]}
        self.assertEqual(cards[changed]["edit_placement"]["at_ms"], NOW)
        self.assertEqual(cards[changed]["edit_placement"]["position"], [cards[question]["seq"], 1])
        result = self.committed(self.command("message.withdraw", target={"message_id": question}))
        after = self.traced_feed(1)
        self.assertEqual(after, self.traced_feed(0))
        # A withdrawn Ask still has a history slot, but no longer anchors the edit.
        cards = {row["id"]: row for row in after["items"]}
        self.assertEqual(cards[question]["withdrawal"], result["withdrawal"])
        self.assertEqual(cards[changed]["edit_placement"]["position"], [cards[last]["seq"], 1])

    def test_warm_reply_events_do_not_freeze_attention(self):
        first = self.post("A question", actor="owner")
        answer = self.post("Unread", reply_to=first, addressees=["owner"], intent="tell")

        def row(page):
            return next(r for r in page["items"] if r["id"] == answer)

        feed = self.traced_feed(1)
        self.assertTrue(row(feed)["unread"])
        self.assertEqual(feed["dossiers"][0]["hands"], "yours")
        self.committed(self.command("topic.read_through", {"seq": feed["newest_seq"]},
                                    {"topic_id": "t1"}, actor="owner"))
        reread = self.traced_feed(0)
        self.assertFalse(row(reread)["unread"])
        self.assertEqual(reread["dossiers"][0]["hands"], "answered")
        self.assertEqual(self.traced_feed(0), reread)

    def test_long_reply_history_streams_all_events_past_the_cache_bound(self):
        root = self.post("Many replies", actor="owner")
        with sqlite3.connect(self.path) as db:
            for i in range(66):
                mid = "reply-%d" % i
                db.execute("INSERT INTO messages(id,topic_id,author_id,body,attachments,quotes,addressees,"
                           "operation_id,sent_ms,reply_to) VALUES (?,'t1','owner','Reply','[]','[]','[]',?,?,?)",
                           (mid, "post-" + mid, NOW - 1000 + i, root))
        for _ in range(2):
            feed = self.traced_feed(1)
            self.assertEqual(feed["dossiers"][0]["reply_total"], 66)
            self.assertEqual([r["id"] for r in feed["items"]][-2:], ["reply-64", "reply-65"])
