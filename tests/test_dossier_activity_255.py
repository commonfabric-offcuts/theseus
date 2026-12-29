from __future__ import annotations

from unittest.mock import patch

from reader_fixture import ReaderCase


class DossierActivityCase(ReaderCase):
    def post(self, body, actor="owner", topic="t1", **args):
        return self.committed(self.command("message.post", dict(body=body, **args), {"topic_id": topic},
                                           actor=actor))["message_id"]

    def view(self, view, actor="owner", *, topic="t1", **args):
        return self.store.view(actor, view, dict(topic_id=topic, **args))

    def test_open_pages_date_the_same_latest_visible_member_that_supplies_the_sequence(self):
        self.participation("other-reader", True)
        with patch("aim_next.conversation._now_ms", return_value=1_765_000_000_000):
            earlier = self.post("Earlier opening")
        with patch("aim_next.conversation._now_ms", return_value=1_765_100_000_000):
            newer = self.post("Newer opening without replies")
        with patch("aim_next.conversation._now_ms", return_value=1_765_200_000_000):
            visible = self.post("Latest public update", reply_to=earlier)
        with patch("aim_next.conversation._now_ms", return_value=1_765_300_000_000):
            private = self.post("Private update", actor="other-reader", reply_to=earlier,
                                whisper=True, addressees=["agent-a"])

        expected = {
            root: self.sql("SELECT seq,sent_ms FROM messages WHERE id=?", (message,))[0]
            for root, message in ((earlier, visible), (newer, newer))
        }
        view = "topic_open_dossiers"
        page = self.view(view, limit=1)
        rows = {}
        while True:
            self.assertNotIn("error", page, page)
            for row in page["items"]:
                if row["root_id"] in expected:
                    rows[row["root_id"]] = (row["placement"]["observed_through"], row["activity_ms"])
            if page["next_cursor"] is None:
                break
            page = self.view(view, limit=1, cursor=page["next_cursor"])
        self.assertEqual(rows, expected)

        page = self.view("topic_open_dossiers", actor="agent-a", limit=10)
        row = next(row for row in page["items"] if row["root_id"] == earlier)
        self.assertEqual((row["placement"]["observed_through"], row["activity_ms"]),
                         self.sql("SELECT seq,sent_ms FROM messages WHERE id=?", (private,))[0])

    def test_open_pages_keep_legacy_rows_without_activity_dates(self):
        undated = self.post("Legacy opening")
        updated = self.post("Dated opening with an undated update")
        last = self.post("Legacy reply", reply_to=updated)
        dated = self.post("Dated opening without replies")

        # Model records from before messages stored their send times.
        self.sql("DROP TRIGGER immutable_messages_update")
        self.sql("UPDATE messages SET sent_ms=NULL WHERE id IN (?, ?)", (undated, last))
        sequence = self.sql("SELECT seq FROM messages WHERE id=?", (last,))[0][0]
        stamp = self.sql("SELECT sent_ms FROM messages WHERE id=?", (dated,))[0][0]

        view = "topic_open_dossiers"
        page = self.view(view, limit=10)
        self.assertNotIn("error", page, page)
        rows = {row["root_id"]: row for row in page["items"]}
        self.assertNotIn("activity_ms", rows[undated])
        self.assertNotIn("activity_ms", rows[updated])
        self.assertEqual(rows[updated]["placement"]["observed_through"], sequence)
        self.assertEqual(rows[dated]["activity_ms"], stamp)
