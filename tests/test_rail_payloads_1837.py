from __future__ import annotations

from contextlib import closing
from unittest.mock import patch

from aim_next import store as storage
from reader_fixture import ReaderCase
import test_needs_you_1567 as fixtures
import test_workspace_topic_folders_916 as folders


class RailPayloadCase(ReaderCase):
    post = fixtures.NeedsYouCase.post
    preview = fixtures.NeedsYouCase.preview
    cover = fixtures.NeedsYouCase.cover
    conversation = fixtures.NeedsYouCase.conversation
    view = fixtures.NeedsYouCase.view
    add_payload_history = fixtures.NeedsYouCase.add_payload_history

    def traced(self, name, **args):
        sql = []
        connect = storage._connect

        def trace(*a, **kw):
            db, facts = connect(*a, **kw)
            db.set_trace_callback(sql.append)
            return db, facts

        with patch.object(storage, "_connect", side_effect=trace):
            page = self.view(name, **args)
        reads = [q for q in sql if "AS cover_by" in q and "$.payload.done" in q]
        self.assertEqual(len(reads), 1, reads)
        with closing(connect(self.path)[0]) as db:
            plan = [row[3] for row in db.execute("EXPLAIN QUERY PLAN " + reads[0])]
        return page, plan

    def test_one_payload_read_per_page_including_outcomes_with_no_payloads(self):
        second = self.conversation("second")
        self.conversation("empty")
        self.preview("First", "One")
        self.preview("Second", "Two", topic=second)
        self.preview("Another", "Three", topic=second)
        for name, args, expected in (
                ("workspaces", {}, {"w1": 1, "second": 2, "empty": 0}),
                ("workspace_counts", {"workspace_ids": ["second", "empty"]}, {"second": 2, "empty": 0})):
            page, plan = self.traced(name, **args)
            self.assertEqual({r["id"]: r["wait_counts"]["to_accept"] for r in page["items"]}, expected)
            self.assertTrue(any("SEARCH a USING INDEX cover_payloads" in p for p in plan), plan)
            for row in page["items"]:
                alone = self.view("workspace_counts", workspace_ids=[row["id"]])["items"][0]
                self.assertEqual({k: row[k] for k in alone}, alone)

    def test_rail_and_for_you_seek_current_payloads_after_the_old_ceiling_and_on_overflow(self):
        root, _ = self.preview("First", "Preview")
        self.add_payload_history(root, 1135)
        # Exercise both sides of the global probe without changing the data.
        with patch("aim_next.covers._TOPIC_PAYLOAD_LIMIT", 0):
            for name, args in (("workspace_counts", {"workspace_ids": ["w1"]}), ("for_you", {"window": True})):
                page, plan = self.traced(name, **args)
                self.assertTrue(any("SEARCH a USING INDEX cover_payloads" in p for p in plan), plan)
                with patch("aim_next.covers._GLOBAL_PAYLOAD_LIMIT", 1135):
                    overflow, plan = self.traced(name, **args)
                self.assertEqual(overflow, page)
                for index in ("stack_replies", "topic_join_acts", "sqlite_autoindex_cover_writers"):
                    self.assertTrue(any("SEARCH" in p and index in p for p in plan), plan)
                self.assertFalse(any("topic_acts" in p or "SCAN cover_writers" in p for p in plan), plan)

    def test_only_current_public_owned_roots_survive_move_settlement_and_overflow(self):
        folders.WorkspaceTopicFoldersCase.open_topic(self, "t2")
        other = self.conversation("other", owner="other-reader")
        self.preview("Other owner", "For them", topic=other, recipient="other-reader")
        moved, _ = self.preview("Moved", "Follows the dossier")
        self.committed(self.command("stack.move", {"topic_id": "t2"}, {"message_id": moved},
                                    {"source_topic_id": "t1", "move_revision": 0}))
        _, delivery = self.preview("Settled", "Accepted")
        self.committed(self.command("message.thumb", {"thumbed": True}, {"message_id": delivery},
                                    {"thumb_revision": 0}))
        self.preview("Release", "Shipped", kind="release")
        hidden, _ = self.preview("Editing", "Held")
        private = self.post("Private", actor="owner", whisper=True, addressees=["agent-a"])
        answer = self.post("Aside", reply_to=private, whisper=True, addressees=["owner"])
        self.cover(private, nature="Question", payload={"message_id": answer, "text": "Aside"})
        with closing(storage._connect(self.path)[0]) as db, patch("aim_next.covers.withheld", lambda mid: mid == hidden):
            for limit in (8192, 0):
                with patch("aim_next.covers._GLOBAL_PAYLOAD_LIMIT", limit), patch("aim_next.covers._TOPIC_PAYLOAD_LIMIT", 0):
                    for workspace, topics, expected in (
                            (None, None, [(moved, "t2")]), ("w1", None, [(moved, "t2")]),
                            ("w1", ["t1"], []), ("other", None, [])):
                        rows = self.store._pending_payload_covers(db, "owner", workspace, topics)
                        self.assertEqual([(r["message_id"], r["topic_id"]) for r in rows], expected)
