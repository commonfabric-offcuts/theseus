from __future__ import annotations

import json
from contextlib import closing
from unittest.mock import patch

from aim_next import delivery
from aim_next.health import HEALTH_ACTOR
from aim_next.store import _connect
from reader_fixture import ReaderCase


TOPIC = {"topic_id": "t1"}
IDLE = {"pending": False, "requested_ms": None}


class WheelhouseUpdateCase(ReaderCase):
    def request(self, actor="owner", op=None, revision=None):
        expected = {} if revision is None else {"pulse_revision": revision}
        return self.command("topic.pulse_refresh", {}, TOPIC, expected, actor, op)

    def write(self, headline="Trail open.", revision=0, writer="agent-b"):
        return self.committed(self.command("topic.pulse", {"headline": headline}, TOPIC,
                                           {"pulse_revision": revision}, writer))

    def view(self, name="topic_pulse", args=TOPIC, actor="owner"):
        result = self.store.view(actor, name, args)
        self.assertNotIn("error", result, result)
        return result

    def mark(self):
        rows = self.sql("SELECT value FROM metadata WHERE key='pulse_request:t1'")
        return json.loads(rows[0][0]) if rows else None

    def test_one_private_wake_per_revision_across_people_and_replays(self):
        self.participation("other-reader", True)
        self.write()
        self.assertEqual(self.view()["refresh"], IDLE)
        first = self.request(op="update", revision=1)
        receipt = self.committed(first)
        mark = self.mark()
        self.assertEqual(set(mark), {"observed_revision", "message_id", "requester_id", "requested_ms"})
        self.assertEqual((mark["observed_revision"], mark["requester_id"]), (1, "owner"))
        pending = {"pending": True, "requested_ms": mark["requested_ms"]}
        self.assertGreater(pending["requested_ms"], 0)
        self.assertEqual(receipt, dict(topic_id="t1", revision=1, requested=True, refresh=pending))
        self.assertEqual(self.committed(self.request("other-reader")), dict(receipt, requested=False))
        self.assertEqual(self.committed(self.request()), dict(receipt, requested=False))
        self.assertEqual(self.mark(), mark)
        self.assertEqual(self.view(actor="other-reader")["refresh"], pending)
        self.assertFalse(self.write(revision=1, writer="agent-a")["changed"])
        self.assertEqual(self.view()["refresh"], pending)
        self.assertEqual(self.sql("SELECT operation_id FROM messages WHERE author_id=?", (HEALTH_ACTOR,)),
                         [("pulse-refresh:t1:1",)])
        self.assertTrue(self.write("Trail closed.", 1)["changed"])
        self.assertEqual(self.view()["refresh"], IDLE)
        self.assertEqual(self.request(op="update", revision=1), first)
        self.rejected(self.request(revision=1), "REVISION_CONFLICT")
        self.assertEqual(self.view()["refresh"], IDLE)
        self.assertTrue(self.committed(self.request("other-reader", revision=2))["requested"])
        self.assertEqual(self.mark()["requester_id"], "other-reader")
        self.assertNotEqual(self.mark()["message_id"], mark["message_id"])
        self.assertEqual(self.sql("SELECT version FROM changes WHERE resource_kind='topic_pulse_refresh' ORDER BY seq"),
                         [(2,), (3,)])

    def test_only_the_writer_receives_the_notice_and_the_reader_views_stay_unchanged(self):
        self.write()
        self.committed(self.command("message.post", {"body": "The bridge is open.", "whisper": True,
                                                       "addressees": ["agent-a"]}, TOPIC))

        def reader_state():
            feed = self.view("topic_messages")["items"]
            unread = self.view("topic_unread", dict(TOPIC, agent_attention=True))
            attention = self.view("attention", {})
            # These are global commit counters, independent of visible activity.
            del unread["commit_seq"], attention["commit_seq"]
            wheelhouse = self.view()
            return {
                "feed": feed, "whispers": [row["id"] for row in feed if row.get("whisper")],
                "unread": unread, "attention": attention, "for_you": self.view("for_you", {"window": True}),
                "deliveries": self.view("deliveries", {}), "other_deliveries": self.view("deliveries", {}, "agent-a"),
                "other_feed": self.view("topic_messages", TOPIC, "agent-a")["items"],
                "activity": wheelhouse["activity"], "course_missing": wheelhouse["course_missing"],
            }

        # Reading the opening as another agent changes the author's removal
        # option from Unsend to Retract. Do that before measuring either view.
        self.view("topic_messages", TOPIC, "agent-a")
        now = delivery._now_ms()
        with patch("aim_next.delivery._now_ms", return_value=now), patch("aim_next.conversation._now_ms", return_value=now):
            before = reader_state()
            self.assertEqual(len(before["whispers"]), 1)
            self.assertGreater(sum(before["activity"]["buckets"]), 0)
            scope = {"kind": "topic", "id": "t1"}
            cursor = self.view("changes", {"scope": scope})["checkpoint"]
            self.committed(self.request())
            changes = self.view("changes", {"scope": scope, "cursor": cursor})["items"]
            self.assertEqual(len(changes), 1)
            self.assertEqual(changes[0], {"seq": changes[0]["seq"], "resource_kind": "topic_pulse_refresh",
                                          "resource_id": "t1", "version": 2})
            self.assertEqual(reader_state(), before)
        message = self.mark()["message_id"]
        self.assertEqual(self.sql("SELECT recipient_id,state FROM deliveries WHERE message_id=?", (message,)),
                         [("agent-b", "pending")])
        self.assertIn(message, [item["message_id"] for item in self.view("deliveries", {}, "agent-b")["items"]])
        notice = next(m for m in self.view("topic_messages", TOPIC, "agent-b")["items"] if m["id"] == message)
        self.assertEqual((notice["author_id"], notice["private_to"]), (HEALTH_ACTOR, "agent-b"))
        self.assertIn("owner", notice["body"])
        self.assertIn("aim-next pulse t1", notice["body"])
        self.assertIn("--expected 1", notice["body"])
        self.assertIn("Wheelhouse", notice["body"])
        self.assertIn("Leave counts of open questions and waits out of the headline.", notice["body"])

    def test_system_and_reader_requests_share_the_same_pending_notice(self):
        connection, _ = _connect(self.path, write=True)
        with closing(connection) as db, db:
            db.execute("BEGIN IMMEDIATE")
            topic = self.store._topic(db, "owner", "t1")
            first, _ = self.store._request_pulse_refresh(db, HEALTH_ACTOR, topic)
        self.assertTrue(first["requested"])
        self.assertEqual(self.mark()["requester_id"], HEALTH_ACTOR)
        self.assertEqual(self.committed(self.request()), dict(first, requested=False))
        self.assertEqual(self.sql("SELECT private_to FROM messages WHERE author_id=?", (HEALTH_ACTOR,)),
                         [("agent-a",)])
        notice = self.sql("SELECT body FROM messages WHERE id=?", (self.mark()["message_id"],))[0][0]
        self.assertIn("Theseus asked for a Wheelhouse update", notice)
        self.assertIn("--expected 0", notice)

    def test_empty_card_and_ineligible_writers_use_the_coordinator(self):
        for reason in ("empty", "disabled", "removed"):
            with self.subTest(reason=reason):
                if reason == "disabled":
                    self.write()
                    self.sql("UPDATE actors SET enabled=0 WHERE id='agent-b'")
                elif reason == "removed":
                    self.sql("UPDATE actors SET enabled=1 WHERE id='agent-b'")
                    self.write("Another step.", 1)
                    self.sql("DELETE FROM workspace_members WHERE workspace_id='w1' AND actor_id='agent-b'")
                self.assertTrue(self.committed(self.request())["requested"])
                self.assertEqual(self.sql("SELECT private_to FROM messages WHERE id=?", (self.mark()["message_id"],)),
                                 [("agent-a",)])

    def test_refusal_leaves_no_pending_mark_or_notice(self):
        self.rejected(self.request("outsider"), "FORBIDDEN")
        self.rejected(self.command("topic.pulse_refresh", {"recipient": "agent-b"}, TOPIC), "INVALID_ARGUMENT")
        self.rejected(self.command("topic.pulse_refresh", target=dict(TOPIC, other="x")), "INVALID_ARGUMENT")
        self.sql("UPDATE actors SET enabled=0 WHERE id='agent-a'")
        self.rejected(self.request(), "PULSE_NO_RECIPIENT")
        self.sql("UPDATE topics SET archived=1 WHERE id='t1'")
        self.rejected(self.request(), "PULSE_TOPIC_UNAVAILABLE")
        self.assertIsNone(self.mark())
        self.assertEqual(self.view()["refresh"], IDLE)
        self.assertFalse(self.sql("SELECT id FROM messages WHERE author_id=?", (HEALTH_ACTOR,)))

    def test_an_existing_member_cannot_be_used_as_the_notice_author(self):
        self.sql("INSERT INTO actors(id,kind,name) VALUES (?,'human','Another member')", (HEALTH_ACTOR,))
        self.rejected(self.request(), "PULSE_NOTICE_UNAVAILABLE")
        self.assertIsNone(self.mark())
        self.assertFalse(self.sql("SELECT id FROM messages WHERE author_id=?", (HEALTH_ACTOR,)))
