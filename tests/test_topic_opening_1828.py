from __future__ import annotations

"""Optional first-draw data keeps each standalone read's scope and byte budget."""

from unittest.mock import patch

from aim_next.contract import LIMITS, _json
from test_pipeline_steering import PipelineCase


class OpeningReads(PipelineCase):
    def snapshot(self, actor="owner"):
        answer = self.store.view(actor, "topic_opening", {"topic_id": "t1"})
        self.assertNotIn("error", answer, answer)
        self.assertLessEqual(len(_json(answer).encode()), LIMITS["summary_utf8_bytes"])
        return answer

    def mark(self, message):
        self.committed(self.command("message.mark", {"marked": True}, {"message_id": message}, {"mark_revision": 0}))

    def assert_fits(self, expected, limit=None):
        if limit is None:
            limit = len(_json(expected).encode())
        with patch.dict(LIMITS, summary_utf8_bytes=limit):
            # Both editors echo the server's advertised limits.
            expected = dict(expected)
            for name in ("editor", "reply_editor"):
                if name in expected:
                    expected[name] = dict(expected[name], limits=dict(LIMITS))
            self.assertEqual(self.snapshot(), expected)

    def test_reader_specific_views_share_the_opening_transaction(self):
        self.assertIsNone(self.snapshot()["pipeline_row"]["pipeline"])
        self.committed(self.on(title="Équipe"))
        message = self.post("Read again")
        self.mark(message)
        self.participation("other-reader", True)
        for actor in ("owner", "agent-a", "other-reader"):
            with self.subTest(actor=actor), \
                    patch.object(self.store, "_view_topic", wraps=self.store._view_topic) as header, \
                    patch.object(self.store, "_view_marks", wraps=self.store._view_marks) as marks, \
                    patch.object(self.store, "_view_pipeline_row", wraps=self.store._view_pipeline_row) as pipeline:
                opening = self.snapshot(actor)
                self.assertIs(header.call_args.args[0], marks.call_args.args[0])
                self.assertIs(header.call_args.args[0], pipeline.call_args.args[0])
                self.assertEqual(opening["marks"], self.store.view(actor, "marks", {"topic_id": "t1", "limit": 50}))
                self.assertEqual([item["message_id"] for item in opening["marks"]["items"]],
                                 [message] if actor == "owner" else [])
                row = self.store.view(actor, "pipeline_row", {"workspace_id": "w1"})
                if actor == "other-reader":
                    self.assertEqual(row["error"]["code"], "FORBIDDEN")
                    self.assertNotIn("pipeline_row", opening)
                else:
                    self.assertEqual(opening["pipeline_row"], row)
                    self.assertEqual(row["pipeline"]["title"], "Équipe")
        self.assertEqual(self.store.view("outsider", "topic_opening", {"topic_id": "t1"})["error"]["code"], "FORBIDDEN")

    def test_exact_byte_bound_preserves_the_feed_editor_and_waiting_roots(self):
        self.committed(self.on(title="Équipe 🗂"))
        self.mark(self.post("A reminder"))
        # Keep the limit in the editor's own limits record six digits long.
        # The draft also fills the feed's existing 4 KiB preview reserve.
        self.committed(self.save_draft("draft", {"kind": "topic", "id": "t1"}, "t1", "Écrire " * 12000))
        full = self.snapshot()
        self.assertIsNotNone(full["editor"])
        self.assertIn("waiting_roots", full["feed"]["counts"])
        self.assertIn("reply_editor", full)
        previous = {k: v for k, v in full.items() if k != "reply_editor"}
        required = {k: v for k, v in previous.items() if k not in ("marks", "pipeline_row")}
        for expected in (required, dict(required, marks=full["marks"]), previous, full):
            with self.subTest(fields=list(expected)):
                self.assert_fits(expected)
        # The empty recent list yields before any existing field. Check
        # each old byte boundary separately with the list removed.
        feed = dict(full["feed"])
        self.assertEqual(feed.pop("done_recent"), [])
        self.assert_fits(dict(full, feed=feed), len(_json(full).encode()) - 1)
        self.assert_fits(previous, len(_json(dict(full, feed=feed)).encode()) - 1)
        self.assert_fits(dict(required, marks=full["marks"]), len(_json(dict(previous, feed=feed)).encode()) - 1)

    def test_marks_continue_after_the_first_page_and_can_be_omitted_alone(self):
        self.committed(self.save_draft("draft", {"kind": "topic", "id": "t1"}, "t1", "x" * 96000))
        for i in range(51):
            self.mark(self.post("Reminder %d" % i))
        full = self.snapshot()
        page = full["marks"]
        self.assertEqual(page, self.store.view("owner", "marks", {"topic_id": "t1", "limit": 50}))
        self.assertEqual(len(page["items"]), 50)
        following = self.store.view("owner", "marks", {"topic_id": "t1", "cursor": page["next_cursor"]})
        self.assertEqual(len(following["items"]), 1)
        self.assertGreater(following["items"][0]["seq"], page["next_cursor"])
        del full["reply_editor"]
        del full["marks"]
        self.assert_fits(full)
