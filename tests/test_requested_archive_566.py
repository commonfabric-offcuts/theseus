from __future__ import annotations

import io
import json
from unittest.mock import patch

from aim_next import cli
from test_agent_cli import AgentCLIBase
from test_stacks import StackCase


class RequestedArchive(StackCase):
    def archive(self, root, request, *, reader="owner", agent="agent-a", revision=1, op=None, **args):
        return self.command(
            "stack.archive_for", {"request_id": request, **args},
            target={"message_id": root, "reader_id": reader},
            expected={"request_revision": revision}, actor=agent, op=op,
        )

    def request(self, body, *, reader="owner", agent="agent-a"):
        return self.post(body, actor=reader, addressees=[agent], intent="tell")

    def shelf(self, reader):
        answer = self.store.view(reader, "dossier_archive", {"topic_id": "t1"})
        self.assertNotIn("error", answer, answer)
        return {row["message_id"]: row for row in answer["items"]}

    def open_ids(self, reader):
        answer = self.store.view(reader, "topic_open_dossiers", {"topic_id": "t1"})
        self.assertNotIn("error", answer, answer)
        return {row["root_id"] for row in answer["items"]}

    def mark_done(self):
        options = ["Looks right · Mark done", "Keep open"]
        ask = self.post("Is the work ready?", addressees=["owner"], intent="ask", ask_wait={
            "root_id": None, "cover_revision": 0, "questions": [{
                "actor_id": "owner", "text": "Is the work ready?", "options": options,
                "default": options[0], "reason": None, "closes": 0,
            }],
        })
        chosen = self.committed(self.command("message.choose", {"ordinal": 0}, {"message_id": ask},
                                             {"message_revision": 1}))
        self.assertIn(ask, self.shelf("owner"))
        return ask, chosen["choice"]["reply_id"]

    def assert_done_record(self, root, identity, timestamp):
        (raw, at), = self.sql("SELECT value,at_ms FROM message_acts WHERE message_id=? "
                              "AND kind='aside' AND owner='owner' AND revision=1", (root,))
        value = json.loads(raw)
        self.assertEqual(value["done"], identity)
        self.assertEqual(value.get("done_ms"), timestamp)
        self.assertEqual(at, timestamp)

    def test_askers_tell_to_mark_done_choice_stays_archived_and_reads_only_its_delivery(self):
        self.participation("other-reader", True)
        with patch("aim_next.stacks._now_ms", return_value=1000):
            ask, choice = self.mark_done()
        old = self.shelf("owner")[ask]
        self.assertEqual(old.get("aside_done_ms"), 1000)
        self.assertEqual(old["aside_done"], {"ask_id": ask, "reply_id": choice})
        self.assert_done_record(ask, old["aside_done"], 1000)
        outside = self.post("A different dossier stays unread", addressees=["owner"], intent="tell")
        for words in ("Settled.", "Recorded in our notes."):
            tell = self.post(words, reply_to=choice, addressees=["owner", "other-reader"], intent="tell")
            shelf = self.shelf("owner")
            self.assertIn(ask, shelf, "an acknowledgement of the choice must leave the dossier on the shelf")
            archived = shelf[ask]
            self.assertEqual(archived.get("aside_done_ms"), 1000)
            self.assertEqual(archived["through"], self.source({"kind": "message", "id": tell})["seq"])
            self.assertEqual(archived["aside_revision"], old["aside_revision"] + 1)
            self.assertEqual(archived["order_key"], old["order_key"])
            self.assertEqual(archived["unread"], 0)
            self.assertEqual(self.sql("SELECT recipient_id,state FROM deliveries WHERE message_id=? "
                                      "ORDER BY recipient_id", (tell,)),
                             [("other-reader", "pending"), ("owner", "acknowledged")])
            old = archived
        self.assertNotIn(ask, self.open_ids("owner"))
        self.assertEqual(self.store.view("owner", "topic_unread", {"topic_id": "t1"})["oldest_unread"]["id"], outside)

    def test_mark_done_returns_for_a_new_ask_and_later_acknowledgement_leaves_it_open(self):
        ask, choice = self.mark_done()
        for delivery, in self.sql("SELECT id FROM deliveries WHERE message_id=? AND recipient_id='agent-a' "
                                  "AND state='pending'", (choice,)):
            self.committed(self.command("delivery.ack", {}, {"delivery_id": delivery}, actor="agent-a"))
        again = self.post("Can you check the follow-up?", reply_to=choice, addressees=["owner"], intent="ask")
        self.assertIn(ask, self.open_ids("owner"))
        self.assertNotIn(ask, self.shelf("owner"))
        self.post("The earlier choice is recorded.", reply_to=choice, addressees=["owner"], intent="tell")
        self.assertIn(ask, self.open_ids("owner"))
        self.assertEqual(self.store.view("owner", "topic_unread", {"topic_id": "t1"})["oldest_unread"]["id"], again)

    def test_mark_done_returns_for_another_writer_or_a_reply_to_the_ask(self):
        self.participation("other-reader", True)
        for writer, replies_to_choice in (("other-reader", True), ("agent-a", False)):
            with self.subTest(writer=writer):
                ask, choice = self.mark_done()
                self.post("New words for you.", actor=writer, reply_to=choice if replies_to_choice else ask,
                          addressees=["owner"], intent="tell")
                self.assertIn(ask, self.open_ids("owner"))
                self.assertNotIn(ask, self.shelf("owner"))

    def assert_placement(self, root, *, by=None, done=None):
        args = {"topic_id": "t1"}
        acts = self.store.view("owner", "message_acts", args)["items"]
        position = self.store.view("owner", "stack_positions", dict(args, message_ids=[root]))["items"][0]
        rows = {"acts": next(row["acts"] for row in acts if row["message_id"] == root),
                "position": position["stack_position"], "page": self.shelf("owner")[root]}
        for name, row in rows.items():
            with self.subTest(projection=name, by=by, done=done):
                if done is None:
                    self.assertNotIn("aside_done", row)
                else:
                    self.assertEqual(row["aside_done"], {"manual": True, "operation_id": done})
                if by:
                    self.assertEqual(row["archived_by"], by)
                else:
                    self.assertNotIn("archived_by", row)
                self.assertNotIn("done_undo_request", row)
                self.assertNotIn("request", row)

    def test_manual_mark_done_and_undo_keep_the_requested_archive_attribution(self):
        root = self.post("Dossier to mark done later.")
        request = self.request("Archive %s" % root)
        before = self.committed(self.archive(root, request))
        self.assert_placement(root, by="agent-a")
        target = {"message_id": root}
        for turn in range(2):
            op = "mark-requested-done-%s" % turn
            marked = self.committed(self.command("stack.aside", {"through": before["through"], "done": True},
                                                 target, {"aside_revision": before["aside_revision"]}, op=op))
            self.assert_placement(root, done=op)
            # The reader owns Done. The stored agent proof still belongs to the archive Undo will restore.
            raw = self.sql("SELECT value FROM message_acts WHERE kind='aside' ORDER BY id DESC LIMIT 1")
            saved = json.loads(raw[0][0])
            self.assertEqual(saved["request"]["agent_id"], "agent-a")
            self.assertEqual(saved["done_undo_request"]["request"], saved["request"])
            before = self.committed(self.command("stack.aside", {"through": before["through"], "undo_done": op},
                                                 target, {"aside_revision": marked["aside_revision"]}))
            self.assert_placement(root, by="agent-a")

    def test_personal_archive_replaces_agent_done_attribution(self):
        root = self.post("Filed")
        request = self.request("Mark done")
        with patch("aim_next.stacks._now_ms", return_value=2000):
            before = self.committed(self.archive(root, request, done=True, op="agent-done"))
        self.assert_placement(root, by="agent-a", done="agent-done")
        self.assert_done_record(root, {"manual": True, "operation_id": "agent-done"}, 2000)
        self.assertEqual(self.shelf("owner")[root].get("aside_done_ms"), 2000)
        self.assertEqual(self.acts(root).get("aside_done_ms"), 2000)
        self.committed(self.command("stack.aside", {"through": before["through"]}, {"message_id": root},
                                    {"aside_revision": before["aside_revision"]}))
        self.assert_placement(root)
        self.assertNotIn("aside_done_ms", self.shelf("owner")[root])

    def test_manual_mark_done_after_a_return_keeps_the_new_archive_personal(self):
        root = self.post("Dossier with a delegated archive.")
        request = self.request("Archive %s" % root)
        before = self.committed(self.archive(root, request))
        follow_up = self.post("New work to read.", reply_to=root, addressees=["owner"], intent="tell")
        self.assertNotIn(root, self.shelf("owner"))
        through = self.source({"kind": "message", "id": follow_up})["seq"]
        target = {"message_id": root}
        done = self.committed(self.command("stack.aside", {"through": through, "done": True}, target,
                                           {"aside_revision": before["aside_revision"]}, op="mark-returned-done"))
        self.assertNotIn("archived_by", self.shelf("owner")[root])
        self.committed(self.command("stack.aside", {"through": before["through"], "undo_done": "mark-returned-done"},
                                    target, {"aside_revision": done["aside_revision"]}))
        self.assertIn(root, self.open_ids("owner"))
        restored = self.store.view("owner", "stack_positions", {"topic_id": "t1", "message_ids": [root]})["items"][0]["stack_position"]
        self.assertEqual(restored["through"], before["through"])
        self.assertEqual(restored["archived_by"], "agent-a")

    def test_requested_archive_clears_and_reports_only_the_requesters_unread(self):
        self.participation("other-reader", True)
        root = self.post("An addressed dossier", addressees=["owner", "other-reader"], intent="tell")
        reply = self.post("An unread reply", reply_to=root)
        outside = self.post("A separate dossier", addressees=["owner"], intent="tell")

        def mark(reader, revision=0):
            self.committed(self.command("message.mark", {"marked": True}, target={"message_id": root},
                                        expected={"mark_revision": revision}, actor=reader))

        def counts(viewer):
            stats = self.store.view(viewer, "attention", {})
            return stats["unread"], stats["addressed"]

        def marked_ids(viewer):
            return {row["message_id"] for row in self.store.view(viewer, "marks", {"topic_id": "t1"})["items"]}

        mark("owner")
        mark("other-reader")
        request = self.request("Archive %s" % root)
        before = counts("owner")
        other_before = counts("other-reader")
        self.assertEqual(before, (3, 2))
        self.assertGreater(other_before[0], 0)
        operation = "archive-request-clears-unread"
        result = self.committed(self.archive(root, request, op=operation))
        through = self.source({"kind": "message", "id": reply})["seq"]
        self.assertEqual(counts("owner"), (1, 1))
        self.assertEqual(result.get("cleared_new"), {"through": through, "deliveries": 2, "marks": 1})
        self.assertEqual((result["through"], self.shelf("owner")[root]["through"]), (through, through))
        self.assertEqual(counts("other-reader"), other_before)
        self.assertEqual(marked_ids("owner"), set())
        self.assertEqual(marked_ids("other-reader"), {root})
        topic_rows = self.store.view("owner", "workspace_topics", {"workspace_id": "w1"})["items"]
        topic = next(row for row in topic_rows if row["id"] == "t1")
        rail = self.store.view("owner", "workspace_counts", {"workspace_ids": ["w1"]})["items"][0]
        self.assertEqual([(row["unread"], row["addressed"]) for row in (topic, rail)], [(1, 1), (1, 1)])
        self.assertEqual(self.store.view("owner", "topic_unread", {"topic_id": "t1"})["oldest_unread"]["id"], outside)
        mark("owner", revision=2)
        self.assertEqual(self.committed(self.archive(root, request, op=operation)), result)
        self.assertEqual(marked_ids("owner"), {root}, "replaying the receipt leaves a renewed mark unread")
        self.rejected(self.archive(root, request), "ARCHIVE_REQUEST_USED")
        self.assertEqual(marked_ids("owner"), {root})

    def test_requested_archive_receipt_hides_cleared_private_activity_from_the_agent(self):
        root = self.post("A public dossier", addressees=["owner"], intent="tell")
        whisper = self.post("A private question", actor="owner", reply_to=root, addressees=["agent-b"], whisper=True)
        private = self.post("A private answer", actor="agent-b", reply_to=whisper, addressees=["owner"], whisper=True)
        joined = self.post("A public message joined under the private answer", addressees=["owner"], intent="tell")
        self.committed(self.join(joined, private, actor="owner"))
        public = self.post("Later public context", reply_to=root)
        self.committed(self.command("message.mark", {"marked": True}, target={"message_id": private}, expected={"mark_revision": 0}))
        request = self.request("Archive %s" % root)
        private_source = self.store.view("agent-a", "source", {"source_ref": {"kind": "message", "id": private}})
        self.assertEqual(private_source["error"]["code"], "FORBIDDEN")
        self.assertIn(joined, self.open_ids("agent-a"), "the joined message is a separate dossier for the agent")
        self.assertNotIn(joined, self.open_ids("owner"), "the requester reads the joined message inside the archive target")
        self.assertEqual(self.store.view("owner", "attention", {})["unread"], 3)
        result = self.committed(self.archive(root, request))
        self.assertEqual(self.store.view("owner", "attention", {})["unread"], 0)
        self.assertEqual(self.store.view("owner", "marks", {"topic_id": "t1"})["items"], [])
        through = self.source({"kind": "message", "id": public})["seq"]
        self.assertEqual(result["cleared_new"], {"through": through, "deliveries": 1, "marks": 0})

    def test_one_request_archives_three_dossiers_in_only_its_readers_feed(self):
        self.participation("other-reader", True)
        roots = [self.post("A settled dossier %s" % number) for number in range(3)]
        settled = self.post("Settled", reply_to=roots[0])
        body = "Please archive dossiers `%s`, %s and [third and last](?topic=t1&message=%s&land=dossier)." % tuple(roots)
        request = self.request(body)
        before = self.sql("SELECT max(seq) FROM changes")[0][0]
        for root in roots:
            receipt = self.committed(self.archive(root, request))
            self.assertEqual(receipt["archived_by"], "agent-a")
        saved = self.shelf("owner")
        self.assertEqual(set(saved), set(roots))
        self.assertEqual(saved[roots[0]]["through"], self.source({"kind": "message", "id": settled})["seq"])
        self.assertEqual(saved[roots[0]]["archived_by"], "agent-a")
        self.assertTrue(set(roots).isdisjoint(self.open_ids("owner")))
        self.assertTrue(set(roots) <= self.open_ids("other-reader"))
        self.assertEqual(self.shelf("other-reader"), {})
        self.assertEqual(self.shelf("agent-a"), {})
        self.assertEqual(self.told(after=before), [("actor", "owner")])
        raw = self.sql("SELECT owner,actor_id,value FROM message_acts WHERE kind='aside' ORDER BY id")
        self.assertEqual([(owner, agent) for owner, agent, _ in raw], [("owner", "agent-a")] * 3)
        self.assertEqual(json.loads(raw[0][2])["request"], {"id": request, "revision": 1, "authorized_revision": 1, "quote": body, "agent_id": "agent-a"})

        self.post("New answer for the reader", reply_to=settled, addressees=["owner"], intent="tell")
        self.assertNotIn(roots[0], self.shelf("owner"))
        self.committed(self.command("stack.aside", {"through": None}, target={"message_id": roots[1]},
                                    expected={"aside_revision": 1}))
        self.assertNotIn(roots[1], self.shelf("owner"))
        self.assertIn(roots[1], self.open_ids("owner"))
        self.rejected(self.archive(roots[1], request), "ARCHIVE_REQUEST_USED")

    def other_topic(self):
        source = {"kind": "new_topic", "id": "opening-two", "workspace_id": "w1"}
        self.committed(self.save_draft("two", source, "t2", "Second topic",
                                       opening={"workspace_id": "w1", "title": "Two", "participants": ["agent-a"]}))
        self.committed(self.prepare("two", "t2", submission="two", send_op="open-two"))
        return self.committed(self.command("topic.create_and_send", {"submission_id": "two"},
                                           target={"topic_id": "t2"}, op="open-two"))["message_id"]

    def test_refuses_other_readers_agents_unlisted_roots_and_quoted_examples(self):
        self.participation("other-reader", True)
        # Only explicit directives can authorize dossiers outside the request's topic.
        root = self.other_topic()
        other = self.post("Another dossier", topic="t2")
        request = self.request("Please archive %s" % root)
        quote = self.request("> Please archive %s" % root)
        negation = self.request("Do not use this example.\n\nArchive %s" % root)
        wrong_author = self.request("Archive %s" % root, reader="other-reader")
        wrong_agent = self.request("Archive %s" % root, agent="agent-b")
        other_spelling = self.request("Archıve %s" % root)
        # Older stored requests may still have an incorrect topic in their link.
        words = "Archive [A dossier](/?topic=elsewhere&message=%s)" % root
        with patch("aim_next.Store._checked_message_words", return_value=words, create=True):
            wrong_link = self.request(words)
        for target, message, reader in ((other, request, "owner"), (root, quote, "owner"),
                                         (root, negation, "owner"), (root, wrong_author, "owner"),
                                         (root, wrong_agent, "owner"), (root, wrong_link, "owner"),
                                         (root, other_spelling, "owner"),
                                         (root, request, "other-reader")):
            with self.subTest(message=message, reader=reader, root=target):
                self.rejected(self.archive(target, message, reader=reader), "ARCHIVE_REQUEST_REQUIRED")
        missing = self.command("stack.archive_for", {}, target={"message_id": root, "reader_id": "owner"},
                               expected={"request_revision": 1}, actor="agent-a")
        self.rejected(missing, "INVALID_ARGUMENT")
        self.assertEqual(self.shelf("owner"), {})
        self.assertEqual(self.shelf("other-reader"), {})
        self.assertEqual(self.rows("aside"), [])

    def test_topic_request_stops_at_send_even_after_edit(self):
        root = self.post("Old work")
        before = self.post("Ready", reply_to=root)
        request = self.request("Please finish the old work here")
        newer = self.post("New dossier")
        later = self.post("Another question", reply_to=root, addressees=["owner"], intent="tell")
        self.rejected(self.archive(newer, request), "ARCHIVE_REQUEST_REQUIRED")
        self.rejected(self.archive(request, request), "ARCHIVE_REQUEST_REQUIRED")
        words = "Please finish everything in this topic"
        self.committed(self.command("message.edit", {"body": words}, {"message_id": request}, {"message_revision": 1}))
        self.rejected(self.archive(root, request, done=True), "REVISION_CONFLICT")
        self.rejected(self.archive(newer, request, revision=2, done=True), "ARCHIVE_REQUEST_REQUIRED")
        with patch("aim_next.stacks._now_ms", return_value=3000):
            result = self.committed(self.archive(root, request, revision=2, done=True, op="done-before-edit"))
        self.assertEqual(result["through"], self.source({"kind": "message", "id": before})["seq"])
        recorded = json.loads(self.rows("aside")[0][3])
        self.assertIn("order_after", recorded)  # Positional Undo records the resulting rank separately.
        self.assertEqual({key: value for key, value in recorded.items() if key != "order_after"}, {
            "through": result["through"], "done": {"manual": True, "operation_id": "done-before-edit"}, "done_ms": 3000,
            "request": {"id": request, "revision": 2, "authorized_revision": 1, "quote": words, "agent_id": "agent-a"},
        })
        self.assertIn(root, self.open_ids("owner"))
        self.assertEqual(self.store.view("owner", "topic_unread", {"topic_id": "t1"})["oldest_unread"]["id"], newer)
        self.assertEqual(self.sql("SELECT state FROM deliveries WHERE message_id=? AND recipient_id='owner'", (later,)),
                         [("pending",)])

    def test_other_topic_requires_an_explicit_target_for_either_action(self):
        root = self.other_topic()
        other = self.post("Another dossier", topic="t2")
        request = self.request("Clean up the finished work in this topic")
        for args in ({}, {"done": True}):
            self.rejected(self.archive(root, request, **args), "ARCHIVE_REQUEST_REQUIRED")
        linked = self.request("Archive [the first](/?topic=t2&message=%s) and %s" % (root, other))
        self.assertEqual(self.committed(self.archive(root, linked, done=True))["topic_id"], "t2")
        self.assertEqual(self.committed(self.archive(other, linked))["topic_id"], "t2")

    def test_topic_request_keeps_the_readers_newer_decision_and_trash(self):
        root, second = self.post("Completed"), self.post("Discarded")
        request = self.request("Please mark the finished work done")
        through = self.source({"kind": "message", "id": root})["seq"]
        self.committed(self.command("stack.aside", {"through": through, "done": True}, {"message_id": root},
                                    {"aside_revision": 0}))
        self.committed(self.command("stack.aside", {"through": None}, {"message_id": root}, {"aside_revision": 1}))
        self.committed(self.command("stack.trash", {"trashed": True}, {"message_id": second}, {"trash_revision": 0}))
        self.committed(self.command("message.edit", {"body": "Mark the old ones done"}, {"message_id": request},
                                    {"message_revision": 1}))
        for args in ({}, {"done": True}):
            self.rejected(self.archive(root, request, revision=2, **args), "ARCHIVE_REQUEST_STALE")
            self.rejected(self.archive(second, request, revision=2, **args), "ARCHIVE_UNAVAILABLE")
        self.assertIn(root, self.open_ids("owner"))

    def test_topic_request_requires_the_named_agent_and_strict_done(self):
        root = self.post("A dossier")
        wrong = self.request("Please tidy up", agent="agent-b")
        self.rejected(self.archive(root, wrong, done=True), "ARCHIVE_REQUEST_REQUIRED")
        request = self.request("Please mark these done")
        for invalid in (False, 0, 1, None, "true", [], {}):
            with self.subTest(done=invalid):
                self.rejected(self.archive(root, request, done=invalid), "INVALID_ARGUMENT")
        self.rejected(self.archive(root, request, done=True, extra=True), "INVALID_ARGUMENT")
        self.assertEqual(self.rows("aside"), [])

    def test_topic_request_must_still_be_the_readers_own_current_words(self):
        root = self.post("Ready to file")
        question = self.post("Can you archive the finished work?", actor="owner", addressees=["agent-a"], intent="ask")
        self.committed(self.command("message.withdraw", target={"message_id": question}))
        self.rejected(self.archive(root, question, done=True), "ARCHIVE_REQUEST_REQUIRED")
        self.participation("other-reader", True)
        request = self.request("Please file these")
        self.rejected(self.archive(root, request, reader="other-reader"), "ARCHIVE_REQUEST_REQUIRED")
        with patch("aim_next.conversation.is_held", return_value=True):
            self.rejected(self.archive(root, request), "ARCHIVE_REQUEST_REQUIRED")
        self.assertEqual(self.rows("aside"), [])

    def test_agent_done_can_only_be_undone_by_matching_operation(self):
        root = self.post("Filed")
        request = self.request("Mark done")
        self.committed(self.archive(root, request, done=True, op="done-by-agent"))
        target = {"message_id": root}
        self.rejected(self.command("stack.aside", {"through": None, "undo_done": "different"},
                                   target, {"aside_revision": 1}), "REVISION_CONFLICT")
        self.committed(self.command("stack.aside", {"through": None, "undo_done": "done-by-agent"},
                                    target, {"aside_revision": 1}))
        self.assertNotIn(root, self.shelf("owner"))
        self.assertIn(root, self.open_ids("owner"))
        self.rejected(self.archive(root, request), "ARCHIVE_REQUEST_USED")

    def test_later_arrival_stays_visible_and_stale_requests_are_refused(self):
        root = self.post("First dossier")
        before = self.post("Before the request", reply_to=root)
        request = self.request("Archive %s" % root)
        later = self.post("For the reader after the request", reply_to=before, addressees=["owner"], intent="tell")
        self.committed(self.command("message.mark", {"marked": True}, target={"message_id": later}, expected={"mark_revision": 0}))

        def unread():
            return self.store.view("owner", "topic_unread", {"topic_id": "t1"})["oldest_unread"]["id"]

        self.assertEqual(unread(), root)
        self.rejected(self.archive(root, request, revision=2), "REVISION_CONFLICT")
        self.assertEqual(unread(), root, "stale requests read nothing")
        result = self.committed(self.archive(root, request))
        through = self.source({"kind": "message", "id": before})["seq"]
        self.assertEqual(result["through"], through)
        self.assertEqual(unread(), later)
        self.assertEqual(result.get("cleared_new"), {"through": through, "deliveries": 2, "marks": 0})
        self.assertEqual([row["message_id"] for row in self.store.view("owner", "marks", {"topic_id": "t1"})["items"]], [later])
        self.assertIn(root, self.open_ids("owner"))

    def test_edit_grants_new_dossiers_through_that_revision_and_keeps_later_replies(self):
        initially_named = self.post("Named in the original request")
        older = self.post("An existing dossier")
        request = self.request("Archive %s" % initially_named)
        self.committed(self.archive(initially_named, request))
        self.committed(self.command("stack.aside", {"through": None}, target={"message_id": initially_named},
                                    expected={"aside_revision": 1}))

        newer = self.post("Created after the original request")
        before_edit = self.post("Reply before the edit", reply_to=older, addressees=["owner"], intent="tell")
        words = "Archive %s, %s and %s" % (initially_named, older, newer)
        self.committed(self.command("message.edit", {"body": words}, target={"message_id": request},
                                    expected={"message_revision": 1}))
        self.rejected(self.archive(older, request), "REVISION_CONFLICT")
        self.rejected(self.archive(initially_named, request, revision=2), "ARCHIVE_REQUEST_USED")

        earlier = self.committed(self.archive(older, request, revision=2))
        self.assertEqual(earlier["through"], self.source({"kind": "message", "id": before_edit})["seq"])
        self.assertIn(older, self.shelf("owner"))
        self.committed(self.archive(newer, request, revision=2))
        self.assertIn(newer, self.shelf("owner"))
        self.post("A new reply after the edit", reply_to=newer, addressees=["owner"], intent="tell")
        self.assertIn(newer, self.open_ids("owner"))

    def test_later_edit_does_not_move_a_retained_dossiers_boundary(self):
        first = self.post("Named in revision one")
        second = self.post("Added in revision two")
        request = self.request("Archive %s" % first)
        with patch("aim_next.delivery._now_ms", return_value=2000), patch("aim_next.conversation._now_ms", return_value=2000):
            self.committed(self.command("message.edit", {"body": "Archive %s and %s" % (first, second)},
                                        target={"message_id": request}, expected={"message_revision": 1}))
            self.post("A reply after the grant in the same millisecond", reply_to=second, addressees=["owner"], intent="tell")
        self.committed(self.command("message.edit", {"body": "Please archive dossiers `%s` and `%s`." % (first, second)},
                                    target={"message_id": request}, expected={"message_revision": 2}))
        result = self.committed(self.archive(second, request, revision=3))
        self.assertEqual(result["through"], self.source({"kind": "message", "id": second})["seq"])
        self.assertIn(second, self.open_ids("owner"))

    def test_old_edit_without_a_sequence_uses_its_timestamp_conservatively(self):
        first = self.post("Initially named")
        request = self.request("Archive %s" % first)
        with patch("aim_next.conversation._now_ms", return_value=1000):
            second = self.post("Created before the edit")
            before = self.post("Earlier reply", reply_to=second)
        with patch("aim_next.delivery._now_ms", return_value=2000), patch("aim_next.stacks.record_archive_request_edit"):
            self.committed(self.command("message.edit", {"body": "Archive %s and %s" % (first, second)},
                                        target={"message_id": request}, expected={"message_revision": 1}))
        with patch("aim_next.conversation._now_ms", return_value=2000):
            self.post("An ambiguous same-millisecond reply", reply_to=second, addressees=["owner"], intent="tell")
        result = self.committed(self.archive(second, request, revision=2))
        self.assertEqual(result["through"], self.source({"kind": "message", "id": before})["seq"])
        self.assertIn(second, self.open_ids("owner"))

    def test_personal_placement_at_request_time_takes_precedence(self):
        root = self.post("First dossier")
        request = self.request("Archive %s" % root)
        request_time = self.sql("SELECT sent_ms FROM messages WHERE id=?", (request,))[0][0]
        through = self.source({"kind": "message", "id": root})["seq"]
        with patch("aim_next.stacks._now_ms", return_value=request_time):
            self.committed(self.command("stack.aside", {"through": through}, target={"message_id": root},
                                        expected={"aside_revision": 0}))
            self.committed(self.command("stack.aside", {"through": None}, target={"message_id": root},
                                        expected={"aside_revision": 1}))
        self.rejected(self.archive(root, request), "ARCHIVE_REQUEST_STALE")
        self.assertIn(root, self.open_ids("owner"))

    def test_batch_undo_preserves_original_agent_in_both_read_paths(self):
        root = self.post("First dossier")
        request = self.request("Archive %s" % root)
        committed = self.committed(self.archive(root, request))
        side_note = self.post("For the other agent", reply_to=root, addressees=["agent-b"], intent="tell")
        through = self.source({"kind": "message", "id": side_note})["seq"]
        self.committed(self.command(
            "stack.batch", {"act": "stack.aside", "targets": [
                {"message_id": root, "revision": committed["aside_revision"], "through": through}]},
            target={"topic_id": "t1"}, op="requested-archive-batch",
        ))
        self.assertNotIn("archived_by", self.shelf("owner")[root])
        self.committed(self.command("stack.batch_undo", {}, target={
            "topic_id": "t1", "operation_id": "requested-archive-batch",
        }))
        self.assertEqual(self.shelf("owner")[root]["archived_by"], "agent-a")
        position = self.store.view("owner", "stack_positions", {"topic_id": "t1", "message_ids": [root]})
        self.assertEqual(position["items"][0]["stack_position"]["archived_by"], "agent-a")

    def test_dossier_must_be_the_same_root_for_the_agent_and_reader(self):
        root = self.post("First dossier")
        joined = self.post("Other dossier")
        obsolete = self.request("Archive %s" % joined)
        self.committed(self.join(joined, root))
        self.rejected(self.archive(joined, obsolete), "STACK_CHANGED")
        self.assertEqual(self.shelf("owner"), {})


class RequestedArchiveCLI(AgentCLIBase):
    post = StackCase.post

    def call_archive(self, root, *flags):
        stdout, stderr = io.StringIO(), io.StringIO()
        code = cli.main(["--profile", str(self.profiles["agent-a"]), "archive-dossier", root,
                         "--for", "owner", *flags], stdout=stdout, stderr=stderr)
        return code, stdout.getvalue(), stderr.getvalue()

    def test_one_written_request_marks_three_done_and_archives_one(self):
        roots = [self.post("Dossier %d" % i) for i in range(4)]
        request = self.post("Mark the first three done and archive the fourth", actor="owner",
                            addressees=["agent-a"], intent="tell")
        for i, root in enumerate(roots):
            op = "agent-action-%s" % i
            flags = ("--request", request, "--operation", op)
            done = i < 3
            mode, other_mode = (("--done",), ()) if done else ((), ("--done",))
            for _ in range(2):
                code, out, error = self.call_archive(root, *flags, *mode)
                self.assertEqual(code, 0, error)
                self.assertIn("Marked done" if done else "Archived", out)
            self.assertIn("OPERATION_PAYLOAD_MISMATCH", self.call_archive(root, *flags, *other_mode)[2])
            self.assertIn("ARCHIVE_REQUEST_USED", self.call_archive(root, "--request", request, *other_mode)[2])
        rows = self.store.view("owner", "dossier_archive", {"topic_id": "t1"})["items"]
        self.assertEqual({row["message_id"] for row in rows}, set(roots))
        for row in rows:
            root = row["message_id"]
            self.assertEqual(row["archived_by"], "agent-a")
            self.assertEqual(row["aside_revision"], 1)
            if root == roots[-1]:
                self.assertNotIn("aside_done", row)
            else:
                self.assertEqual(row["aside_done"], {"manual": True, "operation_id": "agent-action-%s" % roots.index(root)})
            self.committed(self.command("stack.aside", {"through": None}, {"message_id": root}, {"aside_revision": 1}))
        self.assertEqual(self.store.view("owner", "dossier_archive", {"topic_id": "t1"})["items"], [])
        opened = self.store.view("owner", "topic_open_dossiers", {"topic_id": "t1"})["items"]
        self.assertTrue(set(roots).issubset(row["root_id"] for row in opened))

    def test_cli_reads_current_request_and_retries_saved_commit(self):
        root = self.post("A dossier")
        request = self.post("Archive %s" % root, actor="owner", addressees=["agent-a"], intent="tell")
        self.assertNotEqual(self.call_archive(root)[0], 0)
        argv = ("--request", request, "--operation", "archive-566")
        code, output, error = self.call_archive(root, *argv)
        self.assertEqual(code, 0, error)
        self.assertIn("for owner by agent-a", output)
        code, _, error = self.call_archive(root, *argv)
        self.assertEqual(code, 0, error)
        self.assertEqual(len(self.sql("SELECT id FROM message_acts WHERE kind='aside'")), 1)
