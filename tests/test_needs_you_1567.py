from __future__ import annotations

from contextlib import closing
from unittest.mock import patch

from aim_next import store as storage
from aim_next.delivery import _now_ms
from reader_fixture import ReaderCase
import test_for_you_721 as fixtures
import test_workspace_topic_folders_916 as folders


class NeedsYouCase(ReaderCase):
    cover = fixtures.ForYouCase.cover
    preview = fixtures.ForYouCase.preview
    ask = fixtures.ForYouCase.ask
    post = fixtures.ForYouCase.post
    check_ask = fixtures.ForYouCase.check_ask
    conversation = fixtures.ForYouCase.conversation
    update = folders.WorkspaceTopicFoldersCase.update

    def view(self, name, **args):
        answer = self.store.view("owner", name, args)
        self.assertNotIn("error", answer, answer)
        return answer

    def read(self, message, topic="t1"):
        seq = self.sql("SELECT seq FROM messages WHERE id=?", (message,))[0][0]
        self.committed(self.command("topic.read_through", {"from_seq": seq, "seq": seq}, {"topic_id": topic}))

    def assert_rail(self, needs, addressed, questions):
        topic = self.view("workspace_topics", workspace_id="w1")["items"][0]
        outcome = self.view("workspaces")["items"][0]
        refreshed = self.view("workspace_counts", workspace_ids=["w1"])["items"][0]
        for row in (topic, outcome, refreshed):
            self.assertEqual((row["needs_you"], row["addressed"], row["wait_counts"]),
                             (needs, addressed, {"questions": questions, "to_accept": 0}))

    def assert_rail_badges(self, asks, replies, oldest=None):
        topic = next(row for row in self.view("workspace_topics", workspace_id="w1")["items"] if row["id"] == "t1")
        outcome = next(row for row in self.view("workspaces")["items"] if row["id"] == "w1")
        refreshed = self.view("workspace_counts", workspace_ids=["w1"])["items"][0]
        self.assertIsInstance(topic["asks"], list)
        expected = {"asks": asks, "replies": replies, "oldest_reply_id": oldest,
                    "oldest_reply_topic_id": "t1" if oldest else None}
        for row in (topic, outcome, refreshed):
            self.assertEqual(row["rail_badges"], expected)
        return topic

    def test_rail_badges_distinguish_asks_replies_and_other_unread(self):
        own = self.post("A message I wrote", actor="owner")
        self.post("An unread Tell", addressees=["owner"], intent="tell")
        self.post("A reply I wrote to myself", actor="owner", reply_to=own)
        tell_only = self.assert_rail_badges(0, 0)
        self.assertGreater(tell_only["unread"], 0)
        self.assertGreater(tell_only["needs_you"], 0)

        oldest = self.post("Oldest direct reply", reply_to=own)
        newer = self.post("A newer direct reply", reply_to=own, addressees=["owner"], intent="tell")
        self.assert_rail_badges(0, 2, oldest)
        ask = self.ask("An Ask is not also a gray reply", root=own)
        self.assert_rail_badges(1, 2, oldest)
        self.read(oldest)
        self.assert_rail_badges(1, 1, newer)
        self.read(newer)
        self.assert_rail_badges(1, 0)
        self.read(ask)
        self.assert_rail_badges(1, 0)
        self.committed(self.command("message.thumb", {"thumbed": True}, {"message_id": ask}, {"thumb_revision": 0}))
        self.assert_rail_badges(0, 0)

    def test_reply_at_archive_boundary_keeps_unread_without_a_gray_badge(self):
        own = self.post("My archived dossier", actor="owner")
        first = self.post("Reply before archive", reply_to=own, addressees=["owner"], intent="tell")
        self.assert_rail_badges(0, 1, first)
        seq = self.sql("SELECT seq FROM messages WHERE id=?", (first,))[0][0]
        self.committed(self.command("stack.aside", {"through": seq}, {"message_id": own}, {"aside_revision": 0}))
        self.assertGreater(self.assert_rail_badges(0, 0)["unread"], 0)
        second = self.post("Reply arrives after archive", reply_to=own, addressees=["owner"], intent="tell")
        self.assert_rail_badges(0, 1, second)
        self.committed(self.command("stack.aside", {"through": None}, {"message_id": own}, {"aside_revision": 1}))
        self.assert_rail_badges(0, 2, first)

    def test_snoozed_ask_in_a_dossier_with_newer_unread_does_not_turn_gray(self):
        own = self.post("My opening", actor="owner")
        ask = self.ask("Can you check this?", root=own)
        self.post("Newer context without a question", reply_to=ask)
        self.assert_rail_badges(1, 0)
        self.committed(self.command("ask.snooze", {"until_ms": _now_ms() + 60_000}, {"message_id": ask}))
        pending = self.sql("SELECT id FROM deliveries WHERE message_id=? AND recipient_id='owner' AND state='pending'", (ask,))
        self.assertTrue(pending)
        self.assertGreater(self.assert_rail_badges(0, 0)["unread"], 0)

    def test_snoozed_dossier_hides_earlier_replies_until_it_returns(self):
        own = self.post("My opening", actor="owner")
        reply = self.post("A separate reply before the Ask", reply_to=own)
        ask = self.ask("Can you check this?", root=own)
        self.assert_rail_badges(1, 1, reply)
        self.committed(self.command("ask.snooze", {"until_ms": _now_ms() + 60_000}, {"message_id": ask}))
        pending = self.sql("SELECT id FROM deliveries WHERE message_id=? AND recipient_id='owner' AND state='pending'", (reply,))
        self.assertTrue(pending)
        self.assertGreater(self.assert_rail_badges(0, 0)["unread"], 0)
        self.committed(self.command("ask.unsnooze", target={"message_id": ask}))
        self.assert_rail_badges(1, 1, reply)

    def test_reply_scan_reads_pending_groups_and_resolves_only_candidate_roots(self):
        own = self.post("My question", actor="owner")
        reply = self.post("A direct reply", reply_to=own)
        tell = self.post("A distinction without a reply", intent="tell", addressees=["owner"])
        ask = self.ask("A counted Ask in the same dossier", root=own)
        queries = []
        connect = storage._connect

        def trace(*args, **kwargs):
            db, facts = connect(*args, **kwargs)
            db.set_trace_callback(queries.append)
            return db, facts

        with patch.object(storage, "_connect", side_effect=trace):
            view = self.view("workspace_counts", workspace_ids=["w1"], folder_counts=True)
        self.assertEqual(view["items"][0]["rail_badges"]["oldest_reply_id"], reply)
        scans = [query for query in queries if "parent.author_id=" in query and "WITH groups AS" in query]
        self.assertEqual(len(scans), 1, scans)
        with closing(storage._connect(self.path)[0]) as db:
            plan = [row[3] for row in db.execute("EXPLAIN QUERY PLAN " + scans[0])]
        # SQLite can satisfy either branch directly from its index.
        for index in ("pending_group_topic_deliveries", "pending_directed_group_deliveries"):
            self.assertRegex("\n".join(plan), rf"SEARCH d USING (?:COVERING )?INDEX {index} \(group_id=\?")
        self.assertFalse(any("SCAN d" in row or "SCAN m" in row or "SCAN parent" in row for row in plan), plan)
        archive = [query for query in queries if "FROM json_each(" in query and "SELECT roots.value" in query]
        self.assertEqual(len(archive), 1, archive)
        self.assertIn(own, archive[0])
        self.assertNotIn(tell, archive[0])
        self.assertNotIn(ask, archive[0])

    def test_read_and_answer_are_independent(self):
        ask = self.ask("Ready?")
        self.assert_rail(1, 1, 1)
        self.read(ask)
        self.assert_rail(1, 0, 1)
        tell = self.post("Updated", intent="tell", addressees=["owner"])
        self.assert_rail(2, 1, 1)
        self.read(tell)
        self.assert_rail(1, 0, 1)
        self.committed(self.command("message.thumb", {"thumbed": True}, {"message_id": ask}, {"thumb_revision": 0}))
        self.assert_rail(0, 0, 0)

    def test_withdrawing_a_read_ask_removes_the_wait(self):
        ask = self.ask("Ready?")
        self.read(ask)
        self.assert_rail(1, 0, 1)
        self.committed(self.command("message.withdraw", target={"message_id": ask}, actor="agent-a"))
        self.assert_rail(0, 0, 0)

    def test_answer_before_read_leaves_the_named_delivery(self):
        # An agent can answer before acknowledging its delivery.
        ask = self.post("Ready?", actor="owner", intent="ask", addressees=["agent-a"])
        self.post("Yes", reply_to=ask, intent="tell", addressees=["owner"])
        delivery = self.sql("SELECT id FROM deliveries WHERE message_id=? AND recipient_id='agent-a'", (ask,))[0][0]

        def counts():
            row = self.store.view("agent-a", "workspace_counts", {"workspace_ids": ["w1"]})["items"][0]
            return row["needs_you"], row["addressed"], row["wait_counts"]["questions"]

        self.assertEqual(counts(), (1, 1, 0))
        self.committed(self.command("delivery.ack", target={"delivery_id": delivery}, actor="agent-a"))
        self.assertEqual(counts(), (0, 0, 0))

    def check_without_reading(self, ask):
        # A person's generated check normally reads its parent. Keep that
        # one delivery pending to exercise the independent Checking state.
        with patch.object(self.store, "_acknowledge") as ack:
            self.committed(self.check_ask(ask))
        self.assertEqual(ack.call_args.args[2]["message_id"], ask)

    def test_checking_does_not_discount_a_pending_ask(self):
        ask = self.ask("Still needed?")
        self.check_without_reading(ask)
        self.assert_rail(1, 1, 0)
        self.read(ask)
        self.assert_rail(0, 0, 0)

    def test_all_asks_of_one_counted_dossier_are_discounted(self):
        first = self.ask("Which day?")
        self.ask("What time?", root=first, author="agent-b")
        self.assert_rail(1, 2, 1)
        self.check_without_reading(first)
        self.assert_rail(2, 2, 1)

    def test_visibility_and_archive_follow_the_existing_counts(self):
        self.ask("Will this work?")
        private = self.post("Private", actor="owner", addressees=["agent-a"], whisper=True)
        self.post("Private reply", addressees=["owner"], whisper=True, reply_to=private)
        self.assert_rail(2, 2, 1)
        for name, args in (("workspace_topics", {"workspace_id": "w1"}), ("workspaces", {}),
                           ("workspace_counts", {"workspace_ids": ["w1"]})):
            other = self.store.view("agent-b", name, args)["items"][0]
            self.assertEqual((other["needs_you"], other["addressed"]), (0, 0))
        self.update("t1", archived=True)
        for row in (self.view("workspace_counts", workspace_ids=["w1"]), self.view("workspaces")):
            self.assertEqual(row["items"][0]["needs_you"], 0)
        archived = self.view("workspace_topics", workspace_id="w1", archived=True)["items"][0]
        self.assertEqual(archived["needs_you"], archived["addressed"])
        self.update("t1", archived=False)
        self.assert_rail(2, 2, 1)

    def test_conversation_and_workspace_batch_keep_distinct_totals(self):
        conversation = self.conversation("second")
        self.ask("Review?", topic=conversation)
        self.post("Sent", topic=conversation, intent="tell", addressees=["owner"])
        self.ask("Another question?")
        self.assertEqual(self.view("workspace_topics", workspace_id="second", build=False)["conversation_topic"]["needs_you"], 2)
        self.assertEqual(self.view("conversation", workspace_id="second")["conversation"]["needs_you"], 2)
        for view in (self.view("workspaces"), self.view("workspace_counts", workspace_ids=["second", "w1"])):
            self.assertEqual({row["id"]: row["needs_you"] for row in view["items"]}, {"w1": 1, "second": 2})

    def test_direct_conversation_skips_settled_asks(self):
        topic = self.conversation("second")
        for index in range(8):
            closed = self.ask("Discard %d" % index, topic=topic)
            self.read(closed, topic)
            self.committed(self.command("message.withdraw", target={"message_id": closed}, actor="agent-a"))
        current = self.ask("Current?", topic=topic)
        with patch.object(self.store, "_ask_waits", wraps=self.store._ask_waits) as checks:
            result = self.view("conversation", workspace_id="second")
        self.assertEqual(result["conversation"]["needs_you"], 1)
        self.assertEqual({call.args[2]["id"] for call in checks.call_args_list}, {current})

    def add_payload_history(self, root, count):
        with closing(storage._connect(self.path, write=True)[0]) as db, db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("UPDATE message_acts SET revision=revision+? WHERE kind='cover' AND message_id=?", (count, root))
            db.execute("UPDATE cover_writers SET revision=revision+? WHERE message_id=?", (count, root))
            db.execute(
                "WITH RECURSIVE history(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM history WHERE n<?), "
                "latest AS (SELECT * FROM message_acts WHERE message_id=? AND kind='cover' "
                "AND owner='' ORDER BY revision DESC LIMIT 1) "
                "INSERT INTO message_acts(message_id,topic_id,seq,kind,owner,actor_id,revision,value,at_ms) "
                "SELECT message_id,topic_id,seq,kind,owner,actor_id,history.n,value,at_ms FROM latest CROSS JOIN history",
                (count, root))

    def test_sparse_payload_lookup_skips_other_readers_stars(self):
        self.check_star_cost(extra_revisions=0)

    def test_scoped_payload_lookup_skips_other_readers_stars_after_index_limit(self):
        # One selected and 32 outside payload revisions cross the index probe limit.
        self.check_star_cost(extra_revisions=31)

    def test_personal_stars_cannot_enqueue_interleaved_openings(self):
        self.check_star_cost(extra_revisions=31, interleave=True)

    def test_interleaved_stars_with_many_distinct_cover_keys(self):
        # Force the per-topic intersection as well as the small writer lookup.
        for index in range(31):
            outside = self.post("Elsewhere %d" % index)
            self.cover(outside, stands="In progress")
        self.check_star_cost(extra_revisions=31, interleave=True)

    def payload_ticks(self, topic, root):
        ticks = []
        with closing(storage._connect(self.path)[0]) as db:
            db.set_progress_handler(lambda: ticks.append(1) or 0, 100)
            rows = self.store._pending_payload_covers(db, "owner", None, [topic])
            self.assertEqual([row["message_id"] for row in rows], [root])
        return len(ticks)

    def check_star_cost(self, extra_revisions, *, interleave=False):
        topic = self.conversation("second")
        outside, _ = self.preview("Outside", "Other preview")
        root, _ = self.preview("Inside", "This preview", topic=topic)
        messages = []
        for index in range(24):
            messages.append(self.post("Comment %d" % index, topic=topic, reply_to=root, exchange="Comments"))
            if interleave:
                self.post("Separate opening %d" % index, topic=topic, actor="owner")

        if extra_revisions:
            self.add_payload_history(outside, extra_revisions)
        before = self.payload_ticks(topic, root)
        with closing(storage._connect(self.path, write=True)[0]) as db, db:
            db.executemany(
                "INSERT INTO message_acts(message_id,topic_id,seq,kind,owner,actor_id,revision,value,at_ms) "
                "SELECT id,topic_id,seq,'star','agent-a','agent-a',1,'true',1 FROM messages WHERE id=?",
                [(message,) for message in messages])
        self.assertLessEqual(self.payload_ticks(topic, root), before + 3)
        self.assertEqual(self.view("conversation", workspace_id="second")["conversation"]["needs_you"], 2)
        self.cover(root, payload=None)
        self.assertEqual(self.view("conversation", workspace_id="second")["conversation"]["needs_you"], 1)

    def test_scoped_payload_lookup_skips_unacted_openings(self):
        topic = self.conversation("second")
        outside, _ = self.preview("Outside", "Other preview")
        self.add_payload_history(outside, 31)
        root, _ = self.preview("Inside", "This preview", topic=topic)

        before = self.payload_ticks(topic, root)
        for index in range(24):
            self.post("Unrelated %d" % index, topic=topic, actor="owner")
        self.assertLessEqual(self.payload_ticks(topic, root), before + 3)

    def test_writer_keys_follow_automatic_settlement_and_undo(self):
        topic = self.conversation("second")
        outside, _ = self.preview("Outside", "Other preview")
        self.add_payload_history(outside, 31)
        root, delivery = self.preview("Inside", "This preview", topic=topic)
        # Automatic settlement writes a new cover act, but retains the writer.
        for revision, thumbed in enumerate((True, False)):
            self.committed(self.command("message.thumb", {"thumbed": thumbed}, {"message_id": delivery},
                                        {"thumb_revision": revision}))
            with closing(storage._connect(self.path)[0]) as db:
                for limit in (32, 1):
                    with patch("aim_next.covers._TOPIC_PAYLOAD_LIMIT", limit):
                        rows = self.store._pending_payload_covers(db, "owner", None, [topic])
                        self.assertEqual([row["message_id"] for row in rows], [] if thumbed else [root])

    def test_scoped_payload_lookup_includes_a_reply_split_after_a_move(self):
        folders.WorkspaceTopicFoldersCase.open_topic(self, "t2")
        outside, _ = self.preview("Outside", "Other preview", topic="t2")
        self.add_payload_history(outside, 31)
        parent = self.post("Original parent", actor="owner")
        reply = self.post("Reply", reply_to=parent)
        other = self.post("Another dossier")
        self.committed(self.command("stack.join", {"into": other}, {"message_id": reply}, {"join_revision": 0}))
        self.committed(self.command("stack.move", {"topic_id": "t2"}, {"message_id": parent},
                                    {"source_topic_id": "t1", "move_revision": 0}))
        self.committed(self.command("stack.join", {"into": None}, {"message_id": reply}, {"join_revision": 1}))
        # Its original parent is now in t2, so this reply heads its own dossier.
        source = self.post("Delivery", reply_to=reply, intent="tell", addressees=["owner"])
        self.cover(reply, nature="Build", payload={"kind": "preview", "message_id": source, "text": "Delivery"})
        with closing(storage._connect(self.path)[0]) as db:
            for limit in (32, 1):
                with patch("aim_next.covers._TOPIC_PAYLOAD_LIMIT", limit):
                    rows = self.store._pending_payload_covers(db, "owner", None, ["t1"])
                    self.assertEqual([row["message_id"] for row in rows], [reply])
            # Both the rail and For You must reach the split reply by its join
            # history when the shared lookup exceeds the global payload limit.
            with patch("aim_next.covers._TOPIC_PAYLOAD_LIMIT", 0), patch("aim_next.covers._GLOBAL_PAYLOAD_LIMIT", 1):
                for workspace in ("w1", None):
                    rows = self.store._pending_payload_covers(db, "owner", workspace, None)
                    self.assertCountEqual([row["message_id"] for row in rows], [outside, reply])

    def test_topic_scoped_counts_skip_old_act_revisions(self):
        topic = self.conversation("second")
        root, _ = self.preview("Review this", "Preview", topic=topic)
        connect = storage._connect

        def measure():
            ticks = []

            def trace(*args, **kwargs):
                db, facts = connect(*args, **kwargs)
                db.set_progress_handler(lambda: ticks.append(1) or 0, 100)
                return db, facts

            with patch.object(storage, "_connect", side_effect=trace):
                result = self.view("conversation", workspace_id="second")
            return result["conversation"]["needs_you"], len(ticks)

        before, small = measure()
        self.assertEqual(before, 2)
        # Populate old revisions on a single message, keeping the same
        # current preview and number of acted-on messages.
        self.add_payload_history(root, 3000)
        after, large = measure()
        self.assertEqual(after, before)
        self.assertLessEqual(large, small + 10, (small, large))

    def test_counted_asks_share_the_bounded_named_delivery_query(self):
        self.conversation("unrelated")
        for index in range(5):
            self.ask("Question %d" % index)
        sql = []
        connect = storage._connect

        def trace(*args, **kwargs):
            db, facts = connect(*args, **kwargs)
            db.set_trace_callback(sql.append)
            return db, facts

        with patch.object(storage, "_connect", side_effect=trace), \
                patch.object(self.store, "_reader_wait_counts", wraps=self.store._reader_wait_counts) as waits:
            view = self.view("workspace_counts", workspace_ids=["w1"], folder_counts=True)
        self.assertEqual(waits.call_count, 1)
        self.assertEqual(waits.call_args.kwargs["workspace_id"], "w1")
        direct = [query for query in sql if "pending_group_deliveries" in query and "COUNT(*) AS pending" in query]
        self.assertEqual(len(direct), 1, direct)
        self.assertIn("t.workspace_id IN ('w1')", direct[0])
        self.assertEqual(view["items"][0]["needs_you"], 5)
