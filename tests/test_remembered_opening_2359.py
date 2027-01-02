from __future__ import annotations

from unittest.mock import patch

from aim_next.contract import LIMITS, _json
from aim_next.dossier_positions import FORMAT
from test_pipeline_steering import PipelineCase


class RememberedOpening(PipelineCase):
    def open_topic(self, actor="owner", **options):
        answer = self.store.view(actor, "topic_opening", dict(topic_id="t1", **options))
        self.assertNotIn("error", answer, answer.get("error"))
        self.assertLessEqual(len(_json(answer).encode()), LIMITS["summary_utf8_bytes"])
        return answer

    def bury(self):
        for i in range(10):
            newest = self.post("Later %d" % i)
        return newest

    def test_named_page_in_the_opening_snapshot_keeps_both_roots_and_feed_unchanged(self):
        first = self.post("Earlier")
        a = self.post("A", actor="owner", reply_to=first)
        second = self.post("Also earlier")
        b = self.post("B", actor="owner", reply_to=second)
        newest = self.bury()
        plain = self.open_topic(position_format=FORMAT)
        self.assertNotIn("remembered", plain)
        with patch.object(self.store, "_view_topic", wraps=self.store._view_topic) as header, \
                patch.object(self.store, "_view_topic_messages", wraps=self.store._view_topic_messages) as messages:
            result = self.open_topic(remembered_message_ids=[a, b, newest, a], position_format=FORMAT)
            named = [call for call in messages.call_args_list if "message_ids" in call.args[2]]
            self.assertEqual(len(named), 1)
            self.assertIs(header.call_args.args[0], named[0].args[0])
        extra = result.pop("remembered")
        self.assertEqual(result, plain)
        expected = self.store.view("owner", "topic_messages", {
            "topic_id": "t1", "message_ids": [first, a, second, b]})
        self.assertEqual(extra, expected)

    def test_unauthorized_and_missing_hints_disappear_without_refusing_the_others(self):
        self.build_topic("elsewhere")
        elsewhere = self.post("Different topic", topic="elsewhere")
        self.participation("other-reader", True)
        root = self.post("Public")
        hidden = self.post("Secret", actor="owner", whisper=True, addressees=["agent-a"], reply_to=root)
        older = self.post("Public reply", actor="owner", reply_to=root)
        self.bury()
        self.open_topic("other-reader", remembered_message_ids=[older])  # Record first exposure.
        known = self.open_topic("other-reader", remembered_message_ids=[older])
        self.assertEqual([row["id"] for row in known["remembered"]["items"]], [root, older])
        self.assertEqual(self.open_topic("other-reader", remembered_message_ids=[hidden, "missing", older]), known)
        self.assertEqual(self.open_topic("other-reader", remembered_message_ids=[hidden]), self.open_topic("other-reader"))
        allowed = self.open_topic(remembered_message_ids=[hidden, elsewhere])
        self.assertEqual([row["id"] for row in allowed["remembered"]["items"]], [root, hidden])
        denied = self.store.view("other-reader", "topic_opening", {
            "topic_id": "t1", "message_id": hidden, "remembered_message_ids": [older]})
        self.assertEqual(denied["error"]["code"], "FORBIDDEN")

    def test_newest_and_its_opener_can_both_be_outside_the_feed(self):
        saved = self.post("An older place")
        self.bury()
        root = self.post("Recent thread")
        newest = self.post("Last reply", actor="owner", reply_to=root)
        seq = self.sql("SELECT seq FROM messages WHERE id=?", (newest,))[0][0]
        self.committed(self.command("stack.aside", {"through": seq}, {"message_id": root},
                                    {"aside_revision": 0}))
        result = self.open_topic(remembered_message_ids=[saved])
        self.assertEqual(result["feed"]["newest_seq"], seq)
        self.assertEqual([item["id"] for item in result["remembered"]["items"]], [saved, root, newest])

    def test_hints_are_bounded_and_optional(self):
        ids = [self.post("Earlier %d" % n) for n in range(8)]
        self.bury()
        self.assertEqual(self.open_topic(remembered_message_ids=[]), self.open_topic())
        result = self.open_topic(remembered_message_ids=ids)
        self.assertEqual([item["id"] for item in result["remembered"]["items"]], ids)
        for invalid in (None, ids[0], ids + ids[:1], [False], [""]):
            with self.subTest(invalid=invalid):
                answer = self.store.view("owner", "topic_opening", {"topic_id": "t1", "remembered_message_ids": invalid})
                self.assertEqual(answer["error"]["code"], "INVALID_ARGUMENT")

    def test_extras_drop_before_the_editor_or_feed_at_the_exact_byte_boundary(self):
        saved = self.post("Café")
        self.bury()
        self.committed(self.save_draft("draft", {"kind": "topic", "id": "t1"}, "t1", "É" * 45000))
        full = self.open_topic(remembered_message_ids=[saved])
        self.assertIn("remembered", full)
        size = len(_json(full).encode())
        with patch.dict(LIMITS, summary_utf8_bytes=size):
            self.assertIn("remembered", self.open_topic(remembered_message_ids=[saved]))
        with patch.dict(LIMITS, summary_utf8_bytes=size - 1):
            self.assertEqual(self.open_topic(remembered_message_ids=[saved]), self.open_topic())

    def test_only_handed_extras_count_as_exposure_and_an_unsend_is_final(self):
        saved, removed = [self.post(body, actor="owner") for body in ("Keep me", "Unsend me")]
        self.bury()
        plain = self.open_topic("agent-a")
        with patch.dict(LIMITS, summary_utf8_bytes=len(_json(plain).encode()) + 100):
            small = self.open_topic("agent-a", remembered_message_ids=[saved, removed])
        self.assertNotIn("remembered", small)
        self.assertFalse(self.sql("SELECT 1 FROM message_first_exposures WHERE message_id IN (?,?)", (saved, removed)))
        self.committed(self.command("message.unsend", target={"message_id": removed}))
        full = self.open_topic("agent-a", remembered_message_ids=[saved, removed])
        self.assertEqual([row["id"] for row in full["remembered"]["items"]], [saved])
        self.assertTrue(self.sql("SELECT 1 FROM message_exposures WHERE actor_id='agent-a' AND message_id=?", (saved,)))
