from __future__ import annotations

"""The speculative reply belongs to one reader, one public message and one snapshot."""

from unittest.mock import patch

from aim_next.contract import LIMITS, _json
from test_pipeline_steering import PipelineCase


class ReplyOpening(PipelineCase):
    def opened(self, actor="owner", **options):
        result = self.store.view(actor, "topic_opening", dict(topic_id="t1", **options))
        self.assertNotIn("error", result, result)
        self.assertLessEqual(len(_json(result).encode()), LIMITS["summary_utf8_bytes"])
        return result

    def assert_editor(self, message, actor="owner", **options):
        state = self.store.view(actor, "editor_state", {
            "topic_id": "t1", "source_ref": {"kind": "message", "id": message}, "limit": 1, "unsent": True,
        })
        self.assertNotIn("error", state)
        self.assertEqual(self.opened(actor, **options).get("reply_editor"), state)
        return state

    def test_newest_activity_and_explicit_landing_share_the_exact_private_editor(self):
        first = self.post("Older thread")
        second = self.post("New thread")
        reply = self.post("Newest reply", actor="owner", reply_to=first)
        ref = {"kind": "message", "id": reply}
        self.committed(self.save_draft("reply", ref, "t1", "Saved words"))
        self.assertEqual(self.assert_editor(reply)["draft"]["body"], "Saved words")
        self.assertIsNone(self.assert_editor(reply, "agent-a")["draft"])
        self.assert_editor(second, message_id=second)
        self.committed(self.prepare("reply", "t1"))
        self.assertEqual(len(self.assert_editor(reply)["submissions"]["items"]), 1)
        for i in range(10):
            self.post("Newer thread %d" % i)
        self.assertNotIn(reply, [item["id"] for item in self.opened()["feed"]["items"]])
        self.assert_editor(reply, message_id=reply)

    def test_whisper_and_withdrawn_landing_keep_their_position_but_never_supply_a_reply(self):
        root = self.post("Reply here")
        secret = self.post("Whisper", actor="owner", whisper=True, addressees=["agent-a"], reply_to=root)
        self.committed(self.save_draft("private", {"kind": "message", "id": secret}, "t1", "Private draft"))
        for args in ({}, {"message_id": secret}):
            self.assert_editor(root, **args)
        self.assertEqual(self.opened(message_id=secret)["landing"]["source_ref"]["id"], secret)
        ask = self.post("Proceed?", actor="owner", intent="ask", addressees=["agent-a"], go_ahead=False)
        self.committed(self.command("message.withdraw", target={"message_id": ask}))
        opened = self.opened(message_id=ask)
        self.assertEqual(opened["landing"]["source_ref"]["id"], ask)
        self.assertNotEqual(opened.get("reply_editor", {}).get("source_ref", {}).get("id"), ask)

    def test_exact_byte_limit_drops_the_whole_reply_before_other_opening_data(self):
        mid = self.post("Budget")
        self.committed(self.save_draft("reply", {"kind": "message", "id": mid}, "t1", "é" * 50000))
        full = self.opened()
        self.assertIn("reply_editor", full)
        size = len(_json(full).encode())
        # Recent Done marks yield before the reply editor. Preserve the
        # old editor boundary as well as the new optional list boundary.
        original_feed = dict(full["feed"])
        self.assertEqual(original_feed.pop("done_recent"), [])
        with_reply = len(_json(dict(full, feed=original_feed)).encode())
        for limit in (size, size - 1, with_reply, with_reply - 1):
            with patch.dict(LIMITS, summary_utf8_bytes=limit):
                expected = dict(full)
                if limit < with_reply:
                    del expected["reply_editor"]
                elif limit < size:
                    expected["feed"] = original_feed
                for field in ("editor", "reply_editor"):
                    if field in expected:
                        expected[field] = dict(expected[field], limits=dict(LIMITS))
                self.assertEqual(self.opened(), expected)
