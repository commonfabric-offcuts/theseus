from __future__ import annotations

from unittest.mock import patch

from aim_next import store as storage
from aim_next.contract import LIMITS
from reader_fixture import ReaderCase


class ForYouCase(ReaderCase):
    def for_you(self, reader="owner", **args):
        result = self.store.view(reader, "for_you", args)
        self.assertNotIn("error", result, result)
        return result

    def measured_read(self, reader="owner"):
        ticks = []
        connect = storage._connect

        def measure(*args, **kwargs):
            db, facts = connect(*args, **kwargs)
            db.set_progress_handler(lambda: ticks.append(1) or 0, 10)
            return db, facts

        with patch.object(storage, "_connect", side_effect=measure):
            page = self.for_you(reader)
        return page, len(ticks)

    def conversation(self, workspace, owner="owner"):
        self.committed(self.command("workspace.create", {
            "id": workspace, "title": workspace, "purpose": "An isolated wait",
            "team": ["agent-a", "agent-b"], "coordinator": "agent-a",
        }, actor=owner))
        return self.store.view(owner, "conversation", {"workspace_id": workspace})["conversation"]["topic_id"]

    def post(self, body, topic="t1", actor="agent-a", **args):
        if args.get("reply_to"):
            args["reply_without_quote"] = "The fixture concerns the whole dossier."
        result = self.committed(self.command("message.post", {"body": body, **args},
                                             target={"topic_id": topic}, actor=actor))
        return result["message_id"]

    def cover(self, root, **args):
        revision = self.store.view("agent-a", "dossier_cover", {"message_id": root})["cover_revision"]
        return self.committed(self.command("stack.cover", args, target={"message_id": root},
                                           expected={"cover_revision": revision}, actor="agent-a"))

    def preview(self, subject, text, *, topic="t1", recipient="owner", waiting=False):
        root = self.post(subject, topic)
        delivery = self.post(text, topic, reply_to=root, intent="tell", addressees=[recipient])
        fields = {"payload": {"kind": "preview", "message_id": delivery, "text": text}}
        if waiting:
            fields["waiting"] = [{"text": text, "default": "Wait for review", "message_id": delivery}]
        self.cover(root, **fields)
        return root, delivery

    def ask(self, text, *, topic="t1", author="agent-a", recipient="owner", root=None, go_ahead=False):
        revision = self.store.view(author, "dossier_cover", {"message_id": root})["cover_revision"] if root else 0
        opts = [] if go_ahead else ["Now", "Later"]
        return self.post("Context for " + text, topic, author, reply_to=root, intent="ask",
                         addressees=[recipient], go_ahead=go_ahead,
                         ask_wait={"root_id": root, "cover_revision": revision, "questions": [
                             {"actor_id": recipient, "text": text, "options": opts,
                              "default": opts[0] if opts else None, "reason": None if opts else "Go ahead."}
                         ]})

    def test_three_waits_across_outcomes_share_question_cards_and_clear_when_settled(self):
        second_topic = self.conversation("w2")
        question = self.ask("Decide the order?")
        preview, delivery = self.preview("A preview on the second outcome", "Review this preview", topic=second_topic)
        go_ahead = self.ask("Go ahead?", topic=second_topic, author="agent-b", go_ahead=True)
        self.post("A plain Tell", intent="tell", addressees=["owner"])

        page = self.for_you()
        self.assertEqual(page["count"], 3)
        self.assertIsNone(page["next_cursor"])
        self.assertEqual([item["root_id"] for item in page["items"]], [go_ahead, preview, question])
        self.assertEqual([item["topic_id"] for item in page["items"]], [second_topic, second_topic, "t1"])
        self.assertEqual([item["wait"]["kind"] for item in page["items"]], ["go-ahead", "preview", "ask"])
        self.assertEqual(page["items"][1]["wait"]["text"], "Review this preview")
        card = page["items"][2]
        self.assertEqual(card["wait"]["options"], ["Now", "Later"])
        self.assertEqual(card["wait"]["ask_context"]["body"], "Context for Decide the order?")
        day = self.store.view("owner", "workspace_team_agent_dossiers", {
            "workspace_id": "w1", "topic_id": "t1", "actor_id": "agent-a", "wait_cards": True,
        })
        self.assertEqual(day["waiting"]["items"], [card])

        self.committed(self.command("message.answer", {"answer": "yes"}, target={"message_id": go_ahead},
                                    expected={"answer_revision": 0, "message_revision": 1}))
        self.committed(self.command("message.thumb", {"thumbed": True}, target={"message_id": delivery},
                                    expected={"thumb_revision": 0}))
        self.assertEqual(self.for_you()["items"], [card])

    def test_window_excludes_the_current_dossier_and_hides_a_dismissed_cover_until_it_changes(self):
        current = self.ask("Which route?")
        preview, source = self.preview("Sketch for your review", "Accept the sketch")
        plain = self.post("A plain Tell", intent="tell", addressees=["owner"])
        page = self.for_you(window=True, exclude_root=current)
        self.assertEqual(page["count"], 1)
        row, = page["items"]
        self.assertEqual((row["root_id"], row["topic_title"], row["workspace_id"]), (preview, "Topic", "w1"))
        self.assertEqual((row["wait"]["message_id"], row["wait"]["author_id"]), (source, "agent-a"))
        self.assertIsInstance(row["wait"]["sent_ms"], int)
        self.assertNotEqual(preview, plain)
        dismissed = {preview: row["cover_revision"]}
        hidden = self.for_you(window=True, exclude_root=current, dismissed=dismissed)
        self.assertEqual((hidden["count"], hidden["items"]), (0, []))
        self.assertEqual(self.for_you()["count"], 2)
        self.cover(preview, stands="Updated context for review")
        returned = self.for_you(window=True, exclude_root=current, dismissed=dismissed)
        self.assertEqual(returned["count"], 1)
        self.assertGreater(returned["items"][0]["cover_revision"], row["cover_revision"])

    def test_archived_topics_and_inaccessible_waits_stay_out(self):
        hidden_topic = self.conversation("w2", owner="other-reader")
        hidden, _ = self.preview("A preview only the other outcome owner can accept",
                                 "Other reader's preview", topic=hidden_topic, recipient="other-reader")
        visible = self.ask("This will be archived")
        self.participation("other-reader", True)
        participant_wait = self.ask("A question for the topic participant", recipient="other-reader")
        self.assertEqual([item["root_id"] for item in self.for_you()["items"]], [visible])
        self.assertEqual([item["root_id"] for item in self.for_you("other-reader")["items"]], [participant_wait, hidden])
        self.assertEqual(self.for_you("outsider")["count"], 0)
        override = self.store.view("outsider", "for_you", {"actor_id": "owner"})
        self.assertEqual(override["error"]["code"], "INVALID_ARGUMENT")

        revision = self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]["version"]
        self.committed(self.command("topic.update", {"archived": True}, {"topic_id": "t1"},
                                    {"topic_revision": revision}))
        self.assertEqual(self.for_you()["count"], 0)
        self.assertEqual([item["root_id"] for item in self.for_you("other-reader")["items"]], [hidden])

    def test_newer_wait_in_old_dossier_orders_once_and_pages_by_source(self):
        first = self.ask("Oldest original")
        other = [self.ask("Independent choice %d" % n) for n in range(7)]
        newer = self.ask("Newest in the old dossier", root=first, author="agent-b")
        page = self.for_you()
        self.assertEqual(page["count"], 8)
        self.assertEqual(len(page["items"]), 6)
        self.assertEqual(page["items"][0]["root_id"], first)
        self.assertEqual(page["items"][0]["wait"]["ask_id"], newer)
        self.assertEqual(self.for_you(), page)
        later = self.for_you(cursor=page["next_cursor"])
        self.assertEqual(later["count"], 8)
        self.assertIsNone(later["next_cursor"])
        self.assertEqual([row["root_id"] for row in page["items"] + later["items"]], [first] + other[::-1])
        self.assertLessEqual(self.json_size(page), LIMITS["summary_utf8_bytes"])

        self.committed(self.command("message.withdraw", target={"message_id": newer}, actor="agent-b"))
        last_page = self.for_you(cursor=page["next_cursor"])
        self.assertEqual(last_page["items"][-1]["wait"]["ask_id"], first)

    def test_global_waits_do_not_run_during_topic_opening(self):
        expected = self.ask("Keep the opening independent")
        waiting = self.store._waiting_dossiers
        with patch.object(self.store, "_waiting_dossiers", wraps=waiting) as calls:
            opened = self.store.view("owner", "topic_opening", {"topic_id": "t1"})
            self.assertNotIn("error", opened, opened)
            self.assertTrue(calls.call_args_list)
            self.assertTrue(all(call.kwargs.get("topic_id") == "t1" for call in calls.call_args_list))
        self.assertEqual(self.for_you()["items"][0]["root_id"], expected)

    def test_explicit_go_ahead_wins_when_a_manual_wait_uses_the_same_message(self):
        root = self.ask("Go ahead?", go_ahead=True)
        revision = self.store.view("agent-b", "dossier_cover", {"message_id": root})["cover_revision"]
        self.committed(self.command("stack.cover", {"waiting": [{"text": "Review this", "default": "Wait"}]},
                                    target={"message_id": root}, expected={"cover_revision": revision},
                                    actor="agent-b"))

        page = self.for_you()
        self.assertEqual(page["count"], 1)
        self.assertEqual(page["items"][0]["wait"]["kind"], "go-ahead")
        self.assertEqual(page["items"][0]["wait"]["ask_id"], root)

    def test_closed_ask_history_does_not_reenter_per_question_checks(self):
        for topic in ("t1", self.conversation("w2")):
            for index in range(8):
                closed = self.ask("A settled question %d" % index, topic=topic)
                self.committed(self.command("message.withdraw", target={"message_id": closed}, actor="agent-a"))
        question = self.ask("The active question")
        conversation = self.store.view("owner", "conversation", {"workspace_id": "w2"})["conversation"]["topic_id"]
        conversation_question = self.ask("A current conversation question", topic=conversation)

        with patch.object(self.store, "_ask_waits", wraps=self.store._ask_waits) as checks:
            page = self.for_you()
        active = {question, conversation_question}
        self.assertEqual({row["root_id"] for row in page["items"]}, active)
        self.assertEqual({call.args[2]["id"] for call in checks.call_args_list}, active)

    def test_for_you_seeks_current_records_without_walking_cover_history(self):
        preview, _ = self.preview("One active payload", "Current preview")
        before, small = self.measured_read()
        # Seed historical revisions in the fixture. Preserve the current act
        # and its writer so the number of current covers stays constant.
        db, _ = storage._connect(self.path, write=True)
        with db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("UPDATE message_acts SET revision=revision+3000 WHERE kind='cover' AND message_id=?", (preview,))
            db.execute("UPDATE cover_writers SET revision=revision+3000 WHERE message_id=?", (preview,))
            db.execute(
                "WITH RECURSIVE history(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM history WHERE n<3000), "
                "latest AS (SELECT * FROM message_acts WHERE message_id=? AND kind='cover' "
                "AND owner='' ORDER BY revision DESC LIMIT 1) "
                "INSERT INTO message_acts(message_id,topic_id,seq,kind,owner,actor_id,revision,value,at_ms) "
                "SELECT message_id,topic_id,seq,kind,owner,actor_id,history.n,value,at_ms "
                "FROM latest CROSS JOIN history",
                (preview,))
        db.close()
        after, large = self.measured_read()
        self.assertEqual(after, before)
        self.assertLessEqual(large, small + 30, (small, large))

    def test_for_you_does_not_visit_covers_from_unrelated_outcomes(self):
        elsewhere = self.conversation("w2", owner="other-reader")
        self.preview("A preview in the owned outcome", "Review this")
        readers = ("outsider", "owner")
        self.sql("ANALYZE")
        initial = {reader: self.measured_read(reader) for reader in readers}
        self.assertEqual(initial["outsider"][0]["count"], 0)
        self.assertEqual(initial["owner"][0]["count"], 1)

        for number in range(48):
            self.preview("Another reader's preview %d" % number, "Review elsewhere",
                         topic=elsewhere, recipient="other-reader", waiting=bool(number % 2))
        self.sql("ANALYZE")
        for reader in readers:
            with self.subTest(reader=reader):
                before, small = initial[reader]
                after, large = self.measured_read(reader)
                self.assertEqual(after, before)
                self.assertLessEqual(large, small + 8, (small, large))
