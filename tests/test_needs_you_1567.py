from __future__ import annotations

from contextlib import closing
from unittest.mock import patch

from aim_next import addressing, message_edit, store as storage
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

    def test_read_and_answer_are_independent(self):
        ask = self.ask("Ready?")
        self.assert_rail(1, 1, 1)
        self.read(ask)
        self.assert_rail(1, 0, 1)
        tell = self.post("Updated", intent="tell", addressees=["owner"])
        self.assert_rail(1, 1, 1)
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

    def test_checking_does_not_discount_a_pending_mention(self):
        ask = self.ask("@owner, still needed?")
        self.assert_rail(1, 1, 1)
        self.check_without_reading(ask)
        self.assert_rail(1, 1, 0)
        self.read(ask)
        self.assert_rail(0, 0, 0)

    def test_all_asks_of_one_counted_dossier_are_discounted(self):
        first = self.ask("@owner, which day?")
        self.ask("@owner, what time?", root=first, author="agent-b")
        self.assert_rail(1, 2, 1)
        self.check_without_reading(first)
        self.assert_rail(2, 2, 1)

    def test_direct_rows_use_current_prose_mentions(self):
        # The resolver can match an ASCII token to a name with a non-ASCII
        # uppercase letter.
        with closing(storage._connect(self.path, write=True)[0]) as db:
            db.execute("UPDATE actors SET name='Kate' WHERE id='owner'")
        mention = self.post("For @KATE and @kate.", addressees=["owner"], intent="tell")
        self.post("> Quote for @owner\n\n`@owner`\n\n~~~\n@owner\n~~~", addressees=["owner"], intent="tell")
        self.post("Email someone@owner or try @owner-extra.", addressees=["owner"], intent="tell")
        self.post("Sent directly", addressees=["owner"], intent="tell")
        self.post("For @owner without a direct delivery")
        with patch.object(addressing, "prose_names", wraps=addressing.prose_names) as resolve:
            topic = self.view("workspace_topics", workspace_id="w1")["items"][0]
        self.assertEqual(resolve.call_count, 3)
        self.assertEqual((topic["addressed"], topic["needs_you"]), (4, 1))
        self.assertGreaterEqual(topic["unread"], 4)
        self.read(mention)
        self.assert_rail(0, 3, 0)

    def test_a_pending_tell_uses_its_latest_revision(self):
        tell = self.post("Hello", intent="tell", addressees=["owner"])
        self.assert_rail(0, 1, 0)
        for revision, body, needs in [(1, "Hello @owner.", 1), (2, "> Hello @owner.", 0)]:
            self.committed(self.command("message.edit", {"body": body},
                                        target={"message_id": tell}, expected={"message_revision": revision},
                                        actor="agent-a"))
            self.assert_rail(needs, 1, 0)

    def test_plain_word_probe_keeps_mention_and_quote_boundaries(self):
        mention = self.post("For @owner", intent="tell", addressees=["owner"])
        with patch.object(message_edit, "PLAIN_PROBE", True):
            self.assert_rail(1, 1, 0)
        quote = self.post("> For @owner, please read this.", intent="tell", addressees=["owner"])
        with patch.object(message_edit, "PLAIN_PROBE", True), \
                patch.object(message_edit, "marked_words", wraps=message_edit.marked_words) as words:
            result = self.view("workspace_counts", workspace_ids=["w1"])["items"][0]
        self.assertEqual((result["needs_you"], result["addressed"]), (1, 2))
        for message in (mention, quote):
            self.assertEqual(sum(call.args[0] == message for call in words.call_args_list), 1)

    def test_visibility_and_archive_follow_the_existing_counts(self):
        self.ask("Will this work?")
        private = self.post("Private", actor="owner", addressees=["agent-a"], whisper=True)
        self.post("Private reply", addressees=["owner"], whisper=True, reply_to=private)
        self.assert_rail(1, 2, 1)
        for name, args in (("workspace_topics", {"workspace_id": "w1"}), ("workspaces", {}),
                           ("workspace_counts", {"workspace_ids": ["w1"]})):
            other = self.store.view("agent-b", name, args)["items"][0]
            self.assertEqual((other["needs_you"], other["addressed"]), (0, 0))
        self.update("t1", archived=True)
        for row in (self.view("workspace_counts", workspace_ids=["w1"]), self.view("workspaces")):
            self.assertEqual(row["items"][0]["needs_you"], 0)
        archived = self.view("workspace_topics", workspace_id="w1", archived=True)["items"][0]
        self.assertEqual((archived["needs_you"], archived["addressed"]), (0, 2))
        self.update("t1", archived=False)
        self.assert_rail(1, 2, 1)

    def test_conversation_and_workspace_batch_keep_distinct_totals(self):
        conversation = self.conversation("second")
        self.ask("Review?", topic=conversation)
        self.post("Sent", topic=conversation, intent="tell", addressees=["owner"])
        self.ask("Another question?")
        self.assertEqual(self.view("workspace_topics", workspace_id="second", build=False)["conversation_topic"]["needs_you"], 1)
        self.assertEqual(self.view("conversation", workspace_id="second")["conversation"]["needs_you"], 1)
        for view in (self.view("workspaces"), self.view("workspace_counts", workspace_ids=["second", "w1"])):
            self.assertEqual({row["id"]: row["needs_you"] for row in view["items"]}, {"w1": 1, "second": 1})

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
            messages.append(self.post("Comment %d" % index, topic=topic, reply_to=root))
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
        self.assertEqual(self.view("conversation", workspace_id="second")["conversation"]["needs_you"], 1)
        self.cover(root, payload=None)
        self.assertEqual(self.view("conversation", workspace_id="second")["conversation"]["needs_you"], 0)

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
        self.assertEqual(before, 1)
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
