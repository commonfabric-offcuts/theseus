from __future__ import annotations

import io
import json
from unittest.mock import patch

from aim_next import cli
from test_agent_cli import AgentCLIBase
from test_stacks import StackCase


class RequestedArchive(StackCase):
    def archive(self, root, request, *, reader="owner", agent="agent-a", revision=1, op=None):
        return self.command(
            "stack.archive_for", {"request_id": request},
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

    def test_askers_tell_to_mark_done_choice_stays_archived_and_reads_only_its_delivery(self):
        self.participation("other-reader", True)
        ask, choice = self.mark_done()
        old = self.shelf("owner")[ask]
        outside = self.post("A different dossier stays unread", addressees=["owner"], intent="tell")
        for words in ("Settled.", "Recorded in our notes."):
            tell = self.post(words, reply_to=choice, addressees=["owner", "other-reader"], intent="tell")
            shelf = self.shelf("owner")
            self.assertIn(ask, shelf, "an acknowledgement of the choice must leave the dossier on the shelf")
            archived = shelf[ask]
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

    def test_manual_mark_done_and_undo_keep_the_requested_archive_attribution(self):
        root = self.post("Dossier to mark done later.")
        request = self.request("Archive %s" % root)
        before = self.committed(self.archive(root, request))
        target = {"message_id": root}
        self.committed(self.command("stack.aside", {"through": before["through"], "done": True}, target,
                                    {"aside_revision": before["aside_revision"]}, op="mark-requested-done"))
        archived = self.shelf("owner")[root]
        self.assertTrue(archived["aside_done"]["manual"])
        self.assertEqual(archived["archived_by"], "agent-a")
        self.committed(self.command("stack.aside", {"through": before["through"], "undo_done": "mark-requested-done"},
                                    target, {"aside_revision": archived["aside_revision"]}))
        restored = self.shelf("owner")[root]
        self.assertEqual(restored["archived_by"], "agent-a")
        self.assertNotIn("aside_done", restored)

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

    def test_refuses_other_readers_agents_unlisted_roots_and_quoted_examples(self):
        self.participation("other-reader", True)
        root = self.post("A dossier")
        other = self.post("Another dossier")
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
