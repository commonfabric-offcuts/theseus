from __future__ import annotations

import hashlib
import json
import uuid
from unittest.mock import patch

from aim_next import imessage_reply as reply
from aim_next.contract import Refusal
from aim_next.delivery import _now_ms
from test_imessage_intake import ADDRESS, GROUP_ALIAS, GUEST_MEMBER, GUID, OTHER, RELAY, IntakeFixture
from tools.imessage_replies import scan
from tools.imessage_reply_spool import Spool


def identifier():
    return str(uuid.uuid4()).upper()


WORDS = "Repeated synthetic reply 🧭"
DIGEST = hashlib.sha256(WORDS.encode()).hexdigest()


class FeedbackCase(IntakeFixture):
    def setUp(self):
        super().setUp()
        reply.configure(self.store, person="owner", alias="synthetic", recipient=ADDRESS)
        self.start = _now_ms() - 7_200_000

    def inbound(self, guid, group=False):
        event = self.group_event(guid) if group else dict(self.data, guid=guid)
        self.put(self.replies / (guid + ".json"), dict(event, sent_ms=self.start - 1 if not group else self.data["sent_ms"]))
        self.receiver.receive(guid)
        return self.assistant.read(guid)

    def reserve(self, guid, offset):
        self.inbound(guid)
        with patch.object(reply, "_now_ms", return_value=self.start + offset):
            reply.reply(self.assistant, guid, WORDS, [], lambda *a, **kw: "sent")

    def reaction(self, target, at, **fields):
        event = dict(v=3, kind="tapback", guid=identifier(), alias="synthetic", generation=5,
                     sent_ms=_now_ms() - 1, target_sent_ms=self.start + at, target_guid=target,
                     target_from_me=True, target_digest=DIGEST, reaction="love", removed=False,
                     emoji=None, **{"from": None})
        return dict(event, **fields)

    def receipt_event(self, at, **fields):
        return dict(dict(v=4, kind="read", guid=identifier(), alias="synthetic", generation=5,
                         sent_ms=self.start + at, read_ms=_now_ms() - 1, digest=DIGEST), **fields)

    def enqueue(self, event, order):
        name = f"{event['guid']}.{order}.quiet"
        self.put(self.replies / name, event)
        return name

    def status_for(self, guid):
        return reply.status(self.assistant, guid, lambda *a, **kw: "sent")

    def test_delayed_tapback_and_read_on_first_repeated_text(self):
        self.reserve(GUID, 0)
        self.reserve(OTHER, 240_000)
        event = self.receipt_event(1000)
        reaction = self.reaction(event["guid"], 1000)
        self.enqueue(reaction, 52)
        self.enqueue(event, 0)
        before = self.sql("SELECT id FROM messages")
        with patch.object(Spool, "payload", side_effect=AssertionError("relay opened text")):
            for _ in range(2):
                with self.spool.directory("replies") as directory:
                    scan(self.intake(RELAY), directory)
        self.assertEqual(self.sql("SELECT id FROM messages"), before)
        for item in (event, reaction):
            self.assertEqual((self.acks / item["guid"]).read_text(), item["guid"])
            self.read_tool(item["guid"])
        self.assertEqual(len(self.sql("SELECT id FROM operations WHERE kind='imessage.feedback'")), 2)
        first = self.status_for(GUID)["messages"][0]
        self.assertEqual(first["reactions"][0]["reaction"], "love")
        self.assertIn("Read at ", first["read"])
        self.assertNotIn("read", self.status_for(OTHER)["messages"][0])
        self.assertNotIn("reactions", self.status_for(OTHER)["messages"][0])
        context = self.inbound(identifier())["reply_context"]
        self.assertEqual(context["reactions"][0]["reply_to"], GUID)
        self.assertIn("Read at ", context["read"])
        self.assertNotIn(WORDS, str(self.sql("SELECT * FROM metadata")))
        self.assertNotIn(WORDS, str(self.sql("SELECT * FROM operations")))

    def test_duplicate_window_is_conservative(self):
        self.reserve(GUID, 0)
        self.reserve(OTHER, 30_000)
        for at, order in [(1000, 7), (31_000, 8)]:
            self.receiver.receive(self.enqueue(self.reaction(identifier(), at), order))
        self.receiver.receive(self.enqueue(self.receipt_event(31_000), 0))
        first = self.status_for(GUID)
        self.assertEqual(len(first["messages"][0]["reactions"]), 1)
        self.assertIn("Read at ", first["messages"][0]["read"])
        self.assertEqual(first["unassigned"][0]["target"], "Unidentified target")
        second = self.status_for(OTHER)["messages"][0]
        self.assertNotIn("reactions", second)
        self.assertNotIn("read", second)

    def test_window_end_and_legacy_without_digest(self):
        self.reserve(GUID, 0)
        for at, order in [(-1, 12), (120_000, 13), (120_001, 14)]:
            self.receiver.receive(self.enqueue(self.reaction(identifier(), at), order))
        status = self.status_for(GUID)
        self.assertEqual(len(status["unassigned"]), 2)
        self.assertEqual(len(status["messages"][0]["reactions"]), 1)
        slot = reply.SEND + GUID + ":1"
        raw = json.loads(self.sql("SELECT value FROM metadata WHERE key=?", (slot,))[0][0])
        self.assertEqual(raw.pop("text_digest"), DIGEST)
        self.sql("UPDATE metadata SET value=? WHERE key=?", (json.dumps(raw), slot))
        self.receiver.receive(self.enqueue(self.reaction(identifier(), 500), 15))
        self.receiver.receive(self.enqueue(self.receipt_event(500), 0))
        status = self.status_for(GUID)
        self.assertEqual(len(status["unassigned"]), 3)
        self.assertNotIn("read", status["messages"][0])

    def test_group_member_order_removal_and_replay_after_lost_ack(self):
        self.bind_group()
        self.inbound(GUID, group=True)
        self.inbound(OTHER)
        event = self.reaction(GUID, 10, alias=GROUP_ALIAS, target_from_me=False, target_digest=None,
                              target_sent_ms=self.data["sent_ms"], **{"from": GUEST_MEMBER})
        name = self.enqueue(event, 10)
        with patch.object(Spool, "acknowledge", side_effect=OSError), self.assertRaises(OSError):
            self.receiver.receive(name)
        self.intake(RELAY).receive(name)
        self.assertEqual((self.acks / event["guid"]).read_text(), event["guid"])
        for order, kind, removed in [(12, "like", False), (11, "laugh", False), (13, "love", True)]:
            update = dict(event, guid=identifier(), reaction=kind, removed=removed)
            self.receiver.receive(self.enqueue(update, order))
        self.assertEqual(self.status_for(GUID)["reactions"][0]["reaction"], "like")
        self.assertNotIn("reactions", self.status_for(OTHER))
        change = dict(event, guid=identifier(), reaction="like", removed=True)
        self.receiver.receive(self.enqueue(change, 14))
        self.assertNotIn("reactions", self.status_for(GUID))
        self.receiver.receive(name)
        self.assertNotIn("reactions", self.status_for(GUID))
        self.put(self.replies / name, dict(event, reaction="question"))
        with self.assertRaises(Refusal):
            self.receiver.receive(name)

    def test_invalid_feedback_does_not_wake_or_acknowledge(self):
        self.file.unlink()
        for fields in ({"generation": 4}, {"text": "sentinel"}, {"alias": "other"}, {"removed": 1},
                       {"target_digest": None}, {"from": GUEST_MEMBER}, {"emoji": "bad"},
                       {"reaction": "emoji", "emoji": "two"}, {"reaction": "unknown"}):
            event = self.reaction(GUID, 0, **fields)
            with self.subTest(fields=fields), self.assertRaises(Refusal):
                self.receiver.receive(self.enqueue(event, 1))
        self.assertFalse(list(self.acks.iterdir()))
        self.assertFalse(self.sql("SELECT id FROM messages WHERE author_id=?", (RELAY,)))
