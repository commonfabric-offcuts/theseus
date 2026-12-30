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

    def test_custom_emoji_newer_than_system_python_and_joined_letters(self):
        self.reserve(GUID, 0)
        target = identifier()
        for order, symbol in enumerate(("🫨", "👨‍🚀", "🇳🇿", "👍🏽"), 1):
            event = self.reaction(target, 1, reaction="emoji", emoji=symbol)
            self.receiver.receive(self.enqueue(event, order))
            self.assertEqual(self.status_for(GUID)["messages"][0]["reactions"][0]["emoji"], symbol)
        malformed = self.reaction(target, 1, reaction="emoji", emoji="a\u200db")
        with self.assertRaises(Refusal):
            self.receiver.receive(self.enqueue(malformed, 5))
        self.assertFalse((self.acks / malformed["guid"]).exists())

    def test_cross_route_and_stopped_group_do_not_leak(self):
        self.bind_group()
        self.reserve(GUID, 0)
        self.inbound(OTHER, group=True)
        stamp = self.data["sent_ms"]
        with patch.object(reply, "_now_ms", return_value=stamp):
            reply.reply(self.assistant, OTHER, WORDS, [], lambda *a, **kw: "sent")
        change = self.reaction(identifier(), 0, alias=GROUP_ALIAS, target_sent_ms=stamp + 1,
                               **{"from": GUEST_MEMBER})
        self.receiver.receive(self.enqueue(change, 16))
        self.assertIn("reactions", self.status_for(OTHER)["messages"][0])
        self.assertNotIn("reactions", self.status_for(GUID)["messages"][0])
        self.assertNotIn("reactions", self.inbound(identifier())["reply_context"])
        self.assertEqual(self.inbound(identifier(), group=True)["reply_context"]["reactions"][0]["reply_to"], OTHER)
        with self.assertRaises(Refusal):
            self.receiver.receive(self.enqueue(self.receipt_event(0, alias=GROUP_ALIAS), 0))
        with self.assertRaises(Refusal):
            self.receiver.receive(self.enqueue(dict(change, guid=identifier(), **{"from": "m-000000000000"}), 17))
        self.bind_group()  # New epoch. Names and membership can be identical.
        self.assertNotIn("reactions", self.inbound(identifier(), group=True)["reply_context"])
        with self.assertRaises(Refusal):
            self.status_for(OTHER)

    def test_quiet_commit_rechecks_lease_and_replays_exact_identity(self):
        event = self.reaction(identifier(), 10)
        name = self.enqueue(event, 1)
        original = type(self.store)._operator_write

        def changed(store, *args):
            self.put(self.status, dict(self.lease, enabled=False))
            return original(store, *args)

        with patch.object(type(self.store), "_operator_write", changed), self.assertRaises(Refusal):
            self.receiver.receive(name)
        self.assertFalse(self.sql("SELECT id FROM operations WHERE kind='imessage.feedback'"))
        self.assertFalse(list(self.acks.iterdir()))
        self.put(self.status, self.lease)
        self.receiver.receive(name)
        ack = self.acks / event["guid"]
        ack.unlink()
        self.receiver.receive(name)
        self.assertEqual(ack.read_text(), event["guid"])
        ack.unlink()
        (self.replies / name).unlink()
        self.enqueue(event, 1)
        with self.assertRaises(Refusal):
            self.receiver.receive(name)
        self.assertFalse(ack.exists())
        self.assertEqual(len(self.sql("SELECT id FROM operations WHERE kind='imessage.feedback'")), 1)

    def test_inbound_before_pin_and_quiet_reaction_never_becomes_a_request(self):
        self.receiver.receive(GUID)
        reaction = self.reaction(GUID, 0, target_from_me=False, target_digest=None,
                                 target_sent_ms=self.data["sent_ms"], reaction="emoji", emoji="👍🏽")
        self.receiver.receive(self.enqueue(reaction, 1))
        self.assertEqual(self.assistant.fetch(GUID), self.data)
        self.assertEqual(self.assistant.read(GUID)["reply_context"]["reactions"][0]["emoji"], "👍🏽")
        self.assertEqual(self.status_for(GUID)["reactions"][0]["target_guid"], GUID)
        with self.assertRaises(Refusal):
            self.assistant.process(reaction["guid"])
        with self.assertRaises(Refusal):
            reply.reply(self.assistant, reaction["guid"], WORDS, [], self.fail)
        self.assertEqual(len(self.sql("SELECT id FROM messages WHERE author_id=?", (RELAY,))), 1)

    def test_cumulative_read_marks_only_through_the_newest_confirmed_target(self):
        self.reserve(GUID, 0)
        self.reserve(OTHER, 180_000)
        last = identifier()
        self.reserve(last, 360_000)
        when = _now_ms() - 1000
        for anchor, read in [(181_000, when), (1000, when - 1), (361_000, when - 2)]:
            self.receiver.receive(self.enqueue(self.receipt_event(anchor, read_ms=read), 0))
        for key in (GUID, OTHER):
            self.assertIn("read", self.status_for(key)["messages"][0])
        self.assertNotIn("read", self.status_for(last)["messages"][0])
        self.receiver.receive(self.enqueue(self.receipt_event(361_000, read_ms=when + 1), 0))
        self.assertIn("read", self.status_for(last)["messages"][0])

    def test_released_reservation_does_not_leave_a_false_match(self):
        self.inbound(GUID)

        def canceled(*args, **kwargs):
            self.put(self.status, dict(self.lease, enabled=False))
            kwargs["before_publish"]()

        with patch.object(reply, "_now_ms", return_value=self.start), self.assertRaises(Refusal):
            reply.reply(self.assistant, GUID, WORDS, [], canceled)
        self.assertFalse(self.sql("SELECT key FROM metadata WHERE key GLOB 'imsg-match:*'"))
        self.put(self.status, self.lease)
        self.reserve(OTHER, 100)
        self.receiver.receive(self.enqueue(self.reaction(identifier(), 200), 1))
        self.assertEqual(self.status_for(OTHER)["messages"][0]["reactions"][0]["reply_to"], OTHER)

    def test_review_removals_only_clear_their_own_reaction_in_any_order(self):
        from itertools import permutations
        self.reserve(GUID, 0)
        for n, order in enumerate(permutations(range(3))):
            target = identifier()
            events = [self.reaction(target, 1), self.reaction(target, 1, reaction="like"),
                      self.reaction(target, 1, removed=True)]
            for i in order:
                self.receiver.receive(self.enqueue(events[i], 10 + n * 3 + i))
            visible = self.status_for(GUID)["messages"][0].get("reactions", [])
            self.assertEqual([r["reaction"] for r in visible if r["target_guid"] == target], ["like"], order)

    def test_review_read_ties_and_repeated_updates(self):
        self.reserve(GUID, 0)
        when = _now_ms() - 1000
        earlier = self.receipt_event(1, read_ms=when)
        self.receiver.receive(self.enqueue(earlier, 0))
        self.inbound(OTHER)
        with patch.object(reply, "_now_ms", return_value=self.start):
            reply.reply(self.assistant, OTHER, "second", [], lambda *a, **k: "sent")
        later = self.receipt_event(2, read_ms=when, digest=hashlib.sha256(b"second").hexdigest())
        self.receiver.receive(self.enqueue(later, 0))
        self.assertIn("read", self.status_for(OTHER)["messages"][0])
        self.assertIn("read", self.status_for(GUID)["messages"][0])
        (self.replies / (later["guid"] + ".0.quiet")).unlink()
        self.receiver.receive(self.enqueue(dict(later, read_ms=when + 1), 0))
        marker = json.loads(self.sql("SELECT value FROM metadata WHERE key='imsg-read:synthetic'")[0][0])
        self.assertEqual(marker["read_ms"], when + 1)

    def test_review_status_does_not_mark_a_reconciled_refusal_as_read(self):
        self.inbound(GUID)
        with patch.object(reply, "_now_ms", return_value=self.start):
            reply.reply(self.assistant, GUID, "first", [], lambda *a, **k: "no receipt")
        self.reserve(OTHER, 30_000)
        self.receiver.receive(self.enqueue(self.receipt_event(31_000), 0))
        result = reply.status(self.assistant, GUID, lambda *a, **k: "refused")
        self.assertNotIn("read", result["messages"][0])

    def test_review_receive_only_enrollment_releases_quiet_files_without_granting_access(self):
        self.sql("DELETE FROM metadata WHERE key=?", (reply.intake.REPLIES,))
        event = self.reaction(identifier(), 1)
        name = self.enqueue(event, 1)
        self.receiver.receive(name)
        self.assertTrue((self.acks / event["guid"]).exists())
        reply.configure(self.store, person="owner", alias="synthetic", recipient=ADDRESS)
        self.receiver.receive(name)
        self.assertNotIn("reply_context", self.inbound(GUID))
        self.assertFalse(self.sql("SELECT key FROM metadata WHERE key GLOB 'imsg-reaction:*'"))

    def test_review_recheck_consent_after_feedback_context(self):
        from aim_next import imessage_feedback
        self.inbound(GUID)
        original = imessage_feedback.context

        def expired(*args):
            result = original(*args)
            self.put(self.status, dict(self.lease, enabled=False))
            return result

        with patch.object(imessage_feedback, "context", expired), self.assertRaises(Refusal):
            self.assistant.read(GUID)
