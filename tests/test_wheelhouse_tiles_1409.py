from __future__ import annotations

from unittest.mock import patch

import test_source_item_covers
from aim_next import topic_pins
from test_topic_pulse_1318 import steps, waiting


class WheelhouseTilesCase(test_source_item_covers.Fixture):
    def tiles(self, actor="owner"):
        result = self.store.view(actor, "topic_pulse", {"topic_id": "t1"})
        self.assertNotIn("error", result, result)
        return result["tiles"]

    def rail(self, actor="owner"):
        return self.store.view(actor, "topic_open_dossiers",
                               {"topic_id": "t1", "include_notices": True, "one_dossier": True, "limit": 40})

    def at(self, ms, body, **args):
        with patch("aim_next.conversation._now_ms", return_value=ms):
            return self.post(body, **args)

    def test_latest_visible_reply_time_and_count_follow_the_reader_and_joined_branches(self):
        start = 2_000_000_000_000
        root = self.at(start, "Public root")
        reply = self.at(start + 100, "Public reply", reply_to=root)
        joined = self.at(start + 200, "Another report")
        self.committed(self.command("stack.join", {"into": root}, {"message_id": joined}, {"join_revision": 0}))
        self.at(start + 300, "Private follow-up", reply_to=reply, whisper=True, addressees=["agent-a"])
        removed = self.at(start + 400, "Sent by mistake", reply_to=root)
        self.committed(self.command("message.unsend", target={"message_id": removed}))
        for reader, replies, elapsed in (("owner", 3, 300), ("agent-a", 3, 300), ("agent-b", 2, 200)):
            tile = next(row for row in self.tiles(reader) if row["root_id"] == root)
            self.assertEqual(tile, dict(root_id=root, replies=replies, last_ms=start + elapsed, now=None))

    def test_now_is_the_cover_row_even_with_a_wait_and_next_and_never_discloses_held_words(self):
        root = self.post("Crew report")
        self.cover(root, sections=steps("Checking the bridge", "Open the trail"), waiting=waiting("Ready?"))
        self.assertEqual(self.tiles()[0]["now"], "Checking the bridge")
        self.cover(root, sections=steps(next_step="Open the trail"))
        self.assertIsNone(self.tiles()[0]["now"])
        self.cover(root, sections=steps("Draft plan"))
        self.committed(self.command("message.edit_open", {"holder": "desk"}, {"message_id": root}))
        self.assertNotIn(root, [item["root_id"] for item in self.tiles("agent-b")])

    def test_reader_order_kept_rows_and_a_single_batch_of_nine_without_rail_counts(self):
        roots = [self.post(f"Report {i}") for i in range(42)]
        last = roots[-1]
        through = self.sql("SELECT seq FROM messages WHERE id=?", (last,))[0][0]
        self.committed(self.command("message.star", {"starred": True}, {"message_id": last}, {"star_revision": 0}))
        self.committed(self.command("stack.aside", {"through": through}, {"message_id": last}, {"aside_revision": 0}))
        self.committed(self.command("stack.place", {"key": through + 100}, {"message_id": roots[0]},
                                    {"place_revision": 0}))
        with patch("aim_next.topic_pulse._reply_counts", create=True, wraps=topic_pins._reply_counts) as count:
            page = self.rail()
            self.assertEqual(len(page["items"]), 40)
            self.assertTrue(any(row.get("kept") and row["root_id"] == last for row in page["items"]))
            count.assert_not_called()
            selected = [row["root_id"] for row in page["items"] if not row.get("kept")][:9]
            self.assertEqual(selected[0], roots[0])
            self.assertEqual([row["root_id"] for row in self.tiles()], selected)
            count.assert_called_once()
            self.assertEqual([row["id"] for row in count.call_args.args[2]], selected)
            self.assertEqual(self.rail(), page)
            count.assert_called_once()
        self.assertEqual(self.tiles("agent-b")[0]["root_id"], last)

    def test_lone_notice_counts_until_a_second_on_another_page_then_both_yield_to_open_rows(self):
        older = self.post("First notice", actor="agent-a", divergence_reason="New trail notice.")
        roots = [self.post(f"Open report {i}") for i in range(43)]
        newer = self.post("Later notice", actor="agent-a", divergence_reason="Separate trail notice.")
        self.assertEqual(self.rail()["items"][0]["root_id"], newer)
        self.assertEqual([tile["root_id"] for tile in self.tiles()], roots[:-10:-1])
        # The reply is visible to the owner and agent-a only. For the other
        # reader both notices still group, including the one after page one.
        self.post("Please check", reply_to=older, whisper=True, addressees=["agent-a"])
        self.assertIn(newer, [tile["root_id"] for tile in self.tiles()])
        self.assertNotIn(newer, [tile["root_id"] for tile in self.tiles("agent-b")])
