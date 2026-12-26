from __future__ import annotations

from contextlib import closing
import json
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from aim_next import dossier_feed, owner_wait_notices
from aim_next.outcome_asks import record_ask_ids
from aim_next import stale_asks
from aim_next import store as storage
from aim_next import workspace_waits
from aim_next.contract import LIMITS, _json
from reader_fixture import ReaderCase
from test_pipeline_steering import PipelineCase


class ForYouCase(ReaderCase):
    on = PipelineCase.on
    add = PipelineCase.add
    item = PipelineCase.item
    move = PipelineCase.move
    stages = PipelineCase.stages
    build_topic = PipelineCase.build_topic

    def for_you(self, reader="owner", **args):
        result = self.store.view(reader, "for_you", args)
        self.assertNotIn("error", result, result)
        return result

    def measured_read(self, reader="owner", **args):
        ticks = []
        connect = storage._connect

        def measure(*args, **kwargs):
            db, facts = connect(*args, **kwargs)
            db.set_progress_handler(lambda: ticks.append(1) or 0, 10)
            return db, facts

        with patch.object(storage, "_connect", side_effect=measure):
            page = self.for_you(reader, **args)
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

    def preview(self, subject, text, *, topic="t1", recipient="owner", waiting=False, kind="preview"):
        root = self.post(subject, topic)
        delivery = self.post(text, topic, reply_to=root, intent="tell", addressees=[recipient])
        fields = {"payload": {"kind": kind, "message_id": delivery, "text": text}}
        if waiting:
            fields["waiting"] = [{"text": text, "default": "Wait for review", "message_id": delivery}]
        self.cover(root, **fields)
        return root, delivery

    def ask(self, text, *, topic="t1", author="agent-a", recipient="owner", root=None, go_ahead=False, **extra):
        revision = self.store.view(author, "dossier_cover", {"message_id": root})["cover_revision"] if root else 0
        opts = [] if go_ahead else ["Now", "Later"]
        return self.post("Context for " + text, topic, author, reply_to=root, intent="ask",
                         addressees=[recipient], go_ahead=go_ahead, **extra,
                         ask_wait={"root_id": root, "cover_revision": revision, "questions": [
                             {"actor_id": recipient, "text": text, "options": opts,
                              "default": opts[0] if opts else None, "reason": None if opts else "Go ahead."}
                         ]})

    def check_ask(self, ask, **kwargs):
        return self.command("for_you.check", target={"ask_id": ask}, **kwargs)

    def test_topic_attention_includes_waiting_roots_beyond_the_open_dossier_page(self):
        args = {"topic_id": "t1"}
        oldest = self.ask("Review the oldest question")
        first_revision = self.store.view("owner", "dossier_cover", {"message_id": oldest})["cover_revision"]
        self.cover(oldest, stands="The oldest question still needs an answer")
        current_revision = self.store.view("owner", "dossier_cover", {"message_id": oldest})["cover_revision"]
        self.assertGreater(current_revision, first_revision)
        others = {self.ask("Question %d" % index) for index in range(42)}
        self.participation("other-reader", True)
        other_reader_wait = self.ask("For a different reader", recipient="other-reader")

        first_page = self.store.view("owner", "topic_open_dossiers", args)
        self.assertNotIn(oldest, {row["root_id"] for row in first_page["items"]})
        self.assertIsNotNone(first_page["next_cursor"])
        second_page = self.store.view("owner", "topic_open_dossiers",
                                      {**args, "cursor": first_page["next_cursor"]})
        self.assertIn(oldest, {row["root_id"] for row in second_page["items"]})

        opening = self.store.view("owner", "topic_opening", args)
        self.assertTrue(opening["feed"]["items"])
        current = opening["feed"]["counts"]
        refreshed = self.store.view("owner", "topic_unread", {**args, "agent_attention": True})["agent_attention"]
        counted = self.store.view("owner", "topic_dossier_counts", args)["counts"]
        for attention in (current, refreshed, counted):
            roots = attention["waiting_roots"]
            self.assertEqual(len(roots), 43)
            self.assertEqual({row["root_id"] for row in roots}, others | {oldest})
            self.assertIn({"root_id": oldest, "cover_revision": current_revision,
                           "answers": {"asks": [[oldest, 1]], "acceptance": False}}, roots)
            self.assertEqual(attention["wait_counts"], {"questions": 43, "to_accept": 0})
        self.assertEqual(current["waiting_roots"], refreshed["waiting_roots"])
        other_reader = self.store.view("other-reader", "topic_dossier_counts", args)["counts"]
        self.assertEqual([row["root_id"] for row in other_reader["waiting_roots"]], [other_reader_wait])

    def test_waiting_root_revisions_use_one_query_for_all_counted_roots(self):
        def projection():
            statements = []
            with closing(storage._connect(self.path)[0]) as db:
                db.set_trace_callback(statements.append)
                result = self.store._topic_agent_attention(db, "owner", "t1")
            cover_reads = [sql for sql in statements if "SELECT max(revision) FROM message_acts" in sql]
            return result["waiting_roots"], cover_reads

        self.assertEqual(projection(), ([], []))
        self.participation("other-reader", True)
        bare = self.post("A question without a cover", actor="other-reader", intent="ask", addressees=["owner"])
        self.assertEqual(projection()[0], [{"root_id": bare, "cover_revision": 0,
                                            "answers": {"asks": [[bare, 1]], "acceptance": False}}])
        newer = [self.ask("Review question %d" % index) for index in range(6)]
        roots, reads = projection()
        self.assertEqual({entry["root_id"] for entry in roots}, {bare, *newer})
        self.assertEqual(len(reads), 1, reads)
        self.assertTrue(all(root in reads[0] for root in (bare, *newer)))

    def test_oversized_waiting_roots_leave_the_first_cards_and_draft_in_the_opening(self):
        args = {"topic_id": "t1"}
        for number in range(12):
            self.post("Existing dossier %d. " % number + "Details " * 140)
        opening = self.store.view("owner", "topic_opening", args)
        original_page = self.store.view("owner", "topic_dossiers", args)
        draft = self.command("draft.save", {**args, "source_ref": {"kind": "topic", "id": "t1"},
                             "generation": "large-wait-topic", "body": "Keep my topic draft",
                             "attachments": [], "quotes": [], "addressees": []},
                             target={"draft_id": "topic-draft"}, expected={"draft_revision": 0})
        self.committed(draft)
        roots = ["m-%032x" % number for number in range(1850)]
        counted = [({"message_id": root}, {}, "questions") for root in roots]
        with patch.object(self.store, "_counted_waiting_dossiers", return_value=counted):
            populated = self.store.view("owner", "topic_opening", args)
            page = self.store.view("owner", "topic_dossiers", args)
            refreshed = self.store.view("owner", "topic_unread", {**args, "agent_attention": True})
            counts = self.store.view("owner", "topic_dossier_counts", args)["counts"]

        self.assertNotIn("error", populated, populated.get("error"))
        self.assertEqual(populated["editor"]["draft"]["body"], "Keep my topic draft")
        for answer in (populated, page):
            self.assertLessEqual(len(_json(answer).encode("utf-8")), LIMITS["summary_utf8_bytes"])
        for feed, previous in ((populated["feed"], opening["feed"]), (page, original_page)):
            self.assertEqual(feed["dossiers"], previous["dossiers"])
            self.assertEqual(feed["next_cursor"], previous["next_cursor"])
            self.assertEqual([item["id"] for item in feed["items"]],
                             [item["id"] for item in previous["items"]])
            self.assertNotIn("waiting_roots", feed["counts"])
            self.assertEqual(feed["counts"]["wait_counts"], {"questions": 1850, "to_accept": 0})
        for attention in (refreshed["agent_attention"], counts):
            self.assertEqual([row["root_id"] for row in attention["waiting_roots"]], roots)
            self.assertEqual(attention["wait_counts"], {"questions": 1850, "to_accept": 0})

    def test_unconfirmed_ask_leaves_the_wait_counts_and_confirmed_ask_returns(self):
        ask = self.ask("Choose the review date")
        self.committed(self.command("stack.tag", {"name": "Reviews", "applied": True},
                                    {"message_id": ask}, {"tag_revision": 0}))

        def view(kind, **args):
            result = self.store.view("owner", kind, args)
            self.assertNotIn("error", result, result)
            return result

        def assert_counts(active):
            expected = {"questions": int(active), "to_accept": 0}
            counts = view("topic_dossier_counts", topic_id="t1")["counts"]
            with self.subTest(surface="header", active=active):
                self.assertEqual(counts["wait_counts"], expected)
                self.assertEqual(set(counts["waiting_by_author"]), {"agent-a"} if active else set())
                cover = view("dossier_cover", message_id=ask)
                self.assertEqual(counts["waiting_roots"],
                                 [{"root_id": ask, "cover_revision": cover["cover_revision"],
                                   "answers": {"asks": [[ask, 1]], "acceptance": False}}] if active else [])
            topics = view("workspace_topics", workspace_id="w1")["items"]
            outcome_counts = view("workspace_counts", workspace_ids=["w1"])["items"]
            with self.subTest(surface="outline", active=active):
                topic = next(row for row in topics if row["id"] == "t1")
                self.assertEqual(topic["wait_counts"], expected)
                self.assertEqual(outcome_counts[0]["wait_counts"], expected)
            for topic in (topic, view("topic", topic_id="t1")["topic"]):
                raw = next(entry for entry in topic["asks"] if entry["message_id"] == ask)
                self.assertEqual(raw.get("checking", False), not active)
            for name, args in (("topic_open_dossiers", {}),
                               ("topic_open_dossiers_by_tag", {"name": "Reviews"}),
                               ("dossier_tagged", {"name": "Reviews"})):
                with self.subTest(surface=name, active=active):
                    row = next(row for row in view(name, topic_id="t1", **args)["items"]
                               if row["root_id"] == ask)
                    self.assertEqual((row["waits"], row["stage"]),
                                     (active, "Waiting on you" if active else "Checking"))
                    self.assertEqual(row.get("wait_counts"), expected if active else None)
            oldest = view("outcome_light", workspace_id="w1", oldest_wait=True)["oldest_wait"]
            with self.subTest(surface="oldest wait", active=active):
                self.assertEqual(oldest and oldest["message_id"], ask if active else None)
            with closing(storage._connect(self.path)[0]) as db:
                sent_ms, = db.execute("SELECT sent_ms FROM messages WHERE id=?", (ask,)).fetchone()
                older = list(owner_wait_notices._old_waits(self.store, db, "owner", "w1", sent_ms + 1))
            with self.subTest(surface="owner notice", active=active):
                self.assertEqual([message for _, _, message, _ in older], [ask] if active else [])
            for scope in ({"topic_id": "t1"}, {"workspace_waits": True}):
                team = view("workspace_team", workspace_id="w1", **scope)["waiting_on_you"]
                with self.subTest(surface="Team", scope=scope, active=active):
                    self.assertEqual(set(team), {"agent-a"} if active else set())
                    if active:
                        self.assertEqual(team["agent-a"]["count"], 1)
            for wait_cards in (False, True):
                waiting = view("workspace_team_agent_dossiers", workspace_id="w1", topic_id="t1",
                               actor_id="agent-a", wait_cards=wait_cards)["waiting"]
                with self.subTest(surface="Team agent", wait_cards=wait_cards, active=active):
                    self.assertEqual(waiting["count"], int(active))

        assert_counts(True)
        checked = self.committed(self.check_ask(ask))
        assert_counts(False)
        other = self.store.view("agent-a", "topic", {"topic_id": "t1"})["topic"]
        raw = next(entry for entry in other["asks"] if entry["message_id"] == ask)
        self.assertNotIn("checking", raw)
        page = self.for_you()
        self.assertEqual(page["count"], 0)
        self.assertEqual([row["ask_id"] for row in page["checking"]], [ask])
        self.assertEqual(self.committed(self.check_ask(ask)), dict(checked, changed=False))
        question = self.store.view("owner", "source", {"kind": "message", "id": ask})["question"]
        self.assertEqual(question["waiting_on"], ["owner"])
        self.post("Yes, please answer", reply_to=checked["question_id"], intent="tell", addressees=["owner"])
        assert_counts(True)

        second = self.ask("Review the revised draft")
        self.committed(self.check_ask(second))
        self.assertEqual(view("topic_dossier_counts", topic_id="t1")["counts"]["wait_counts"]["questions"], 1)
        self.committed(self.command("for_you.uncheck", target={"ask_id": second}))
        self.assertEqual(view("topic_dossier_counts", topic_id="t1")["counts"]["wait_counts"]["questions"], 2)

    def test_checked_ask_does_not_hide_the_other_authors_preview_in_its_dossier(self):
        root, preview = self.preview("Design review", "Preview for review")
        ask = self.ask("Choose the review date", root=root, author="agent-b")

        def counts():
            return self.store.view("owner", "topic_dossier_counts", {"topic_id": "t1"})["counts"]

        self.assertEqual(counts()["wait_counts"], {"questions": 1, "to_accept": 0})
        checked = self.committed(self.check_ask(ask))
        current = counts()
        self.assertEqual(current["wait_counts"], {"questions": 0, "to_accept": 1})
        cover = self.store.view("owner", "dossier_cover", {"message_id": root})
        self.assertEqual(current["waiting_roots"], [{"root_id": root, "cover_revision": cover["cover_revision"],
                                                     "answers": None}])
        self.assertEqual(set(current["waiting_by_author"]), {"agent-a"})
        self.assertEqual(current["waiting_by_author"]["agent-a"]["first_message_id"], preview)
        rows = self.store.view("owner", "topic_open_dossiers", {"topic_id": "t1"})["items"]
        row = next(row for row in rows if row["root_id"] == root)
        self.assertEqual((row["stage"], row["waits"], row["wait_counts"]),
                         ("Waiting on you", True, {"questions": 0, "to_accept": 1}))
        self.assertEqual([item["root_id"] for item in self.for_you()["items"]], [root])
        self.post("Yes, please answer", actor="agent-b", reply_to=checked["question_id"],
                  intent="tell", addressees=["owner"])
        current = counts()
        self.assertEqual(current["wait_counts"], {"questions": 1, "to_accept": 0})
        self.assertEqual(set(current["waiting_by_author"]), {"agent-a", "agent-b"})

    def test_pull_back_invalidates_count_projections_for_the_reader(self):
        ask = self.ask("Choose the review date")
        checked = self.committed(self.check_ask(ask))
        reader = {"kind": "actor", "id": "owner"}
        recipient = {"kind": "actor", "id": "agent-a"}
        topic = {"kind": "topic", "id": "t1"}

        def changes(scope, actor="owner", **args):
            return self.store.view(actor, "changes", {"scope": scope, **args})

        personal = changes(reader)["checkpoint"]
        agent = changes(recipient, actor="agent-a")["checkpoint"]
        shared = changes(topic)["checkpoint"]
        target = {"ask_id": ask}
        check = checked["question_id"]
        expected = {"checking_question_id": check}
        self.committed(self.command("for_you.uncheck", target=target, expected=expected))
        after = changes(reader, cursor=personal)
        for page in (after, changes(recipient, actor="agent-a", cursor=agent)):
            self.assertEqual([(row["resource_kind"], row["resource_id"]) for row in page["items"]],
                             [("question", ask), ("question", check), ("waiting", "t1")])
        self.assertEqual([(row["resource_kind"], row["resource_id"])
                          for row in changes(topic, cursor=shared)["items"]], [("topic", "t1")])
        self.committed(self.command("for_you.uncheck", target=target, expected=expected))
        self.assertEqual(changes(reader, cursor=after["checkpoint"])["items"], [])

    def check_card_wait(self, check, topic="t1"):
        page = self.store.view("owner", "topic_messages", {"topic_id": topic, "message_ids": [check]})
        card, = page["items"]
        return card["awaiting_reply"], card["awaiting_ask_reply"]

    def test_check_posts_once_and_pull_back_restores_the_open_ask(self):
        ask = self.ask("Choose the review date")
        self.assertEqual(self.for_you()["count"], 1)
        receipt = self.check_ask(ask, op="first-check")
        checked = self.committed(receipt)
        self.assertTrue(checked["changed"])
        self.assertEqual(self.check_ask(ask, op="first-check"), receipt)
        replay = self.committed(self.check_ask(ask))
        self.assertEqual(replay, dict(checked, changed=False))
        question = checked["question_id"]
        source = self.store.view("agent-a", "source", {"kind": "message", "id": question})
        self.assertEqual((source["reply_to"], source["author"], source["intent"], source["addressees"]),
                         (ask, "owner", "ask", ["agent-a"]))
        self.assertEqual(source["body"], "Is this still needed?\n\n> Context for Choose the review date")
        guidance = source["question"]["check_guidance"]
        self.assertIn("less than an hour ago", guidance[0])
        self.assertIn("aim-next reply " + question, guidance[2])
        self.assertIn("aim-next withdraw " + ask, guidance[3])
        own_card = self.source({"kind": "message", "id": question})
        self.assertEqual(own_card["body"], source["body"])
        self.assertNotIn("check_guidance", own_card["question"])
        self.assertEqual(source["question"]["waiting_on"], ["agent-a"])
        self.assertEqual(self.check_card_wait(question), (True, True))
        self.assertEqual(self.store.view("owner", "source", {"kind": "message", "id": ask})
                         ["question"]["waiting_on"], ["owner"])
        self.assertEqual(self.sql("SELECT id FROM messages WHERE reply_to=?", (ask,)), [(question,)])
        page = self.for_you(window=True, exclude_root=ask)
        self.assertEqual((page["count"], page["checking_count"]), (0, 1))
        row, = page["checking"]
        sent_ms, = self.sql("SELECT sent_ms FROM messages WHERE id=?", (ask,))[0]
        self.assertEqual(row, {"ask_id": ask, "question_id": question, "root_id": ask, "topic_id": "t1",
                               "title": "Context for Choose the review date", "text": "Choose the review date",
                               "checked_ms": checked["checked_ms"], "sent_ms": sent_ms})
        self.assertIsNone(page["checking_next_cursor"])
        undone = self.committed(self.command("for_you.uncheck", target={"ask_id": ask}))
        self.assertEqual(undone, {"ask_id": ask, "changed": True})
        self.assertEqual(self.check_card_wait(question), (False, False))
        repeated = self.committed(self.command("for_you.uncheck", target={"ask_id": ask}))
        self.assertEqual(repeated, {"ask_id": ask, "changed": False})
        page = self.for_you()
        self.assertEqual((page["count"], page["checking_count"], page["checking"]), (1, 0, []))
        self.assertEqual(page["items"][0]["wait"]["ask_id"], ask)
        self.assertEqual(self.check_ask(ask, op="first-check"), receipt)
        self.assertEqual(self.for_you()["checking"], [])

    def test_askers_answer_confirms_the_original_ask_in_both_orderings(self):
        ask = self.ask("Older review")
        checked = self.committed(self.check_ask(ask))
        newer = self.ask("Newer question", author="agent-b")
        page = self.for_you()
        self.assertEqual([item["root_id"] for item in page["items"]], [newer])
        self.assertEqual([row["ask_id"] for row in page["checking"]], [ask])
        self.post("Unrelated news", intent="tell", addressees=["owner"])
        question = checked["question_id"]
        edited = self.committed(self.command("message.edit", {"body": "Review the revised draft"},
                                            target={"message_id": ask}, expected={"message_revision": 1},
                                            actor="agent-a"))
        reply = self.post("Yes, please review it", reply_to=question, intent="tell", addressees=["owner"])
        confirmed_ms, = self.sql("SELECT sent_ms FROM messages WHERE id=?", (reply,))[0]
        sent_ms, = self.sql("SELECT sent_ms FROM messages WHERE id=?", (ask,))[0]

        for args in ({}, {"window": True, "releases": True}, {"window": True, "exclude_root": ask}):
            page = self.for_you(**args)
            self.assertEqual(page["checking_count"], 0)
            self.assertEqual([item["root_id"] for item in page["items"]], [ask, newer])
            wait = page["items"][0]["wait"]
            self.assertEqual((wait["ask_id"], wait["text"]), (ask, "Review the revised draft"))
            self.assertEqual((wait["sent_ms"], wait["edited_ms"], wait["confirmed_ms"]),
                             (sent_ms, edited["edited_ms"], confirmed_ms))

        selected = self.for_you(workspace_ids=["w1"], exclude_root=ask)
        self.assertEqual((selected["count"], selected["counts"]), (2, {"w1": 2}))
        self.post("A follow-up detail", reply_to=question, intent="tell", addressees=["owner"])
        self.assertEqual(self.for_you()["items"][0]["wait"]["confirmed_ms"], confirmed_ms)
        self.committed(self.command("message.withdraw", target={"message_id": ask}, actor="agent-a"))
        self.assertEqual([item["root_id"] for item in self.for_you()["items"]], [newer])
        self.assertEqual(self.for_you()["checking_count"], 0)

    def test_a_confirmed_ask_can_be_checked_again_without_replaying_old_operations(self):
        ask = self.ask("Verify the date")
        first_receipt = self.check_ask(ask, op="check-first")
        first = self.committed(first_receipt)["question_id"]
        self.post("Yes, verify it", reply_to=first, intent="tell", addressees=["owner"])
        self.assertEqual(self.for_you()["items"][0]["wait"]["ask_id"], ask)

        second_receipt = self.check_ask(ask, op="check-second")
        second = self.committed(second_receipt)
        self.assertTrue(second["changed"])
        self.assertNotEqual(second["question_id"], first)
        self.assertEqual(self.check_ask(ask, op="check-first"), first_receipt)
        self.assertEqual(self.check_ask(ask, op="check-second"), second_receipt)
        self.assertEqual(self.committed(self.check_ask(ask)), dict(second, changed=False))
        self.assertEqual(self.sql("SELECT id FROM messages WHERE reply_to=? ORDER BY seq", (ask,)),
                         [(first,), (second["question_id"],)])
        page = self.for_you()
        self.assertEqual(page["items"], [])
        self.assertEqual([row["question_id"] for row in page["checking"]], [second["question_id"]])

    def test_a_late_answer_to_a_pulled_back_check_keeps_the_current_check_pending(self):
        ask = self.ask("Is the draft ready?")
        first = self.committed(self.check_ask(ask))["question_id"]
        self.committed(self.command("for_you.uncheck", target={"ask_id": ask}))
        current = self.committed(self.check_ask(ask))["question_id"]
        self.assertNotEqual(first, current)
        self.post("Yes, it is", reply_to=first, intent="tell", addressees=["owner"])
        page = self.for_you()
        self.assertEqual(page["items"], [])
        self.assertEqual([row["question_id"] for row in page["checking"]], [current])

        reply = self.post("Still needed", reply_to=current, intent="tell", addressees=["owner"])
        confirmed_ms, = self.sql("SELECT sent_ms FROM messages WHERE id=?", (reply,))[0]
        page = self.for_you()
        self.assertEqual(page["checking"], [])
        self.assertEqual(page["items"][0]["wait"]["confirmed_ms"], confirmed_ms)

    def test_pull_back_leaves_a_replacement_check_or_a_confirmation_alone(self):
        ask = self.ask("Choose the review time")

        def pull_back(question):
            return self.committed(self.command("for_you.uncheck", target={"ask_id": ask},
                                               expected={"checking_question_id": question}))

        first = self.committed(self.check_ask(ask))["question_id"]
        self.assertTrue(pull_back(first)["changed"])
        second = self.committed(self.check_ask(ask))["question_id"]
        self.assertFalse(pull_back(first)["changed"])
        self.assertEqual([row["question_id"] for row in self.for_you()["checking"]], [second])

        self.post("Still needed", reply_to=second, intent="tell", addressees=["owner"])
        self.assertFalse(pull_back(second)["changed"])
        self.assertIn("confirmed_ms", self.for_you()["items"][0]["wait"])

    def test_edited_age_is_available_for_an_ask_that_was_never_checked(self):
        ask = self.ask("Choose a time")
        before = self.for_you()["items"][0]["wait"]
        self.assertNotIn("edited_ms", before)
        edited = self.committed(self.command("message.edit", {"body": "Choose an afternoon time"},
                                            target={"message_id": ask}, expected={"message_revision": 1},
                                            actor="agent-a"))
        wait = self.for_you()["items"][0]["wait"]
        self.assertEqual((wait["sent_ms"], wait["edited_ms"], wait["text"]),
                         (before["sent_ms"], edited["edited_ms"], "Choose an afternoon time"))
        self.assertNotIn("confirmed_ms", wait)

    def test_check_rolls_back_the_question_if_the_marker_cannot_be_written(self):
        ask = self.ask("Which draft?")
        page = self.for_you()
        deliveries = self.sql("SELECT count(*) FROM deliveries")
        self.sql("CREATE TRIGGER refuse_check_marker BEFORE INSERT ON metadata "
                 "WHEN NEW.key LIKE 'for_you.checking.v1:%' "
                 "BEGIN SELECT RAISE(ABORT, 'Fixture refuses the Checking marker'); END")
        failed = self.check_ask(ask, op="retry-check")
        self.assertEqual((failed["status"], failed["recorded"]), ("rejected", False))
        self.assertEqual(self.sql("SELECT id FROM messages WHERE reply_to=?", (ask,)), [])
        self.assertEqual(self.sql("SELECT count(*) FROM deliveries"), deliveries)
        self.assertEqual(self.for_you(), page)
        self.sql("DROP TRIGGER refuse_check_marker")
        self.assertTrue(self.committed(self.check_ask(ask, op="retry-check"))["changed"])

    def test_typed_question_back_does_not_check_and_withdrawal_removes_a_checked_ask(self):
        ask = self.ask("Should I send this?")
        clarification = self.post("What will you send?", actor="owner", reply_to=ask, intent="ask",
                                  addressees=["agent-a"])
        self.assertEqual((self.for_you()["count"], self.for_you()["checking_count"]), (1, 0))
        question = self.committed(self.check_ask(ask))["question_id"]

        def question_state(message):
            return self.store.view("agent-a", "source", {"kind": "message", "id": message})["question"]

        self.assertEqual(question_state(clarification)["waiting_on"], ["agent-a"])
        later = self.post("What format?", actor="owner", reply_to=ask, intent="ask", addressees=["agent-a"])
        self.assertEqual(question_state(clarification)["superseded_by"], later)
        self.assertEqual(question_state(question)["waiting_on"], ["agent-a"])
        self.committed(self.command("message.withdraw", target={"message_id": ask}, actor="agent-a"))
        self.assertEqual((self.for_you()["count"], self.for_you()["checking_count"]), (0, 0))
        self.rejected(self.check_ask(ask), "ASK_NOT_WAITING")

    def test_check_is_reader_scoped_and_reaches_older_waits_in_a_dossier(self):
        self.participation("other-reader", True)
        ask = self.post("Will you review this?", intent="ask", addressees=["owner", "other-reader"],
                        ask_wait={"root_id": None, "cover_revision": 0, "questions": [
                            {"actor_id": reader, "text": "Will you review this?", "options": ["Now", "Later"],
                             "default": "Now", "reason": None} for reader in ["owner", "other-reader"]]})
        self.rejected(self.check_ask(ask, actor="outsider"), "FORBIDDEN")
        self.rejected(self.check_ask(ask, actor="agent-a"), "FORBIDDEN")
        newer = self.ask("One more question", root=ask, author="agent-b")
        args = {"topic_id": "t1"}
        ordinary = self.store.view("owner", "topic_open_dossiers", args)["items"]
        single = self.store.view("owner", "topic_open_dossiers", dict(args, one_dossier=True))["items"]
        self.assertEqual(next(row["wait_counts"]["questions"] for row in ordinary if row["root_id"] == ask), 1)
        self.assertEqual(next(row["wait_counts"]["questions"] for row in single if row["root_id"] == ask), 2)
        older = self.committed(self.check_ask(ask))
        self.assertEqual(self.for_you()["items"][0]["wait"]["ask_id"], newer)
        repeated = self.committed(self.check_ask(ask))
        self.assertEqual(repeated["question_id"], older["question_id"])
        self.assertFalse(repeated["changed"])
        self.committed(self.check_ask(newer))
        self.assertEqual(self.for_you()["items"], [])
        self.assertEqual([row["ask_id"] for row in self.for_you()["checking"]], [newer, ask])
        self.assertEqual(self.for_you("other-reader")["checking"], [])
        self.assertEqual(self.for_you("other-reader")["items"][0]["wait"]["ask_id"], ask)

    def settle_check(self, marker, *, now=None):
        due = marker["checked_ms"] + stale_asks.HOUR_MS
        now = due if now is None else now
        with patch("time.time", return_value=(now + 0.25) / 1000), stale_asks.serving_clock(0):
            return self.store.settle_health_due(due)

    def ask_two_people(self, topic="t1"):
        readers = ["owner", "other-reader"]
        return self.post("Which gate?", topic, intent="ask", addressees=readers,
                         ask_wait={"root_id": None, "cover_revision": 0, "questions": [
                             {"actor_id": reader, "text": "Which gate?", "options": ["East", "West"],
                              "default": "Wait", "reason": None} for reader in readers]})

    def test_silent_check_closes_the_ask_and_the_check_without_an_answer(self):
        ask = self.ask("Which gate?", go_ahead=True)
        marker = self.committed(self.check_ask(ask))
        check = marker["question_id"]
        before = self.sql("SELECT * FROM message_reactions")
        self.assertEqual(self.check_card_wait(check), (True, True))
        self.assertEqual(self.settle_check(marker, now=marker["checked_ms"] + stale_asks.HOUR_MS - 1)["status"], "early")
        self.assertEqual(self.settle_check(marker)["status"], "settled")
        for message in (ask, check):
            question = self.source({"kind": "message", "id": message})["question"]
            self.assertEqual((question["state"], question["by"], question["waiting_on"]), ("resolved", "theseus", []))
        self.assertEqual(self.check_card_wait(check), (False, False))
        self.assertEqual(self.for_you()["items"], [])
        self.assertEqual(self.for_you()["checking"], [])
        self.assertEqual(self.sql("SELECT * FROM message_reactions"), before)
        card = self.store.view("owner", "dossier_cover", {"message_id": ask})["cover"]["closed_asks"]
        self.assertEqual(card[0]["ask"]["id"], ask)
        self.assertEqual(card[0]["check"]["options"], ["Go ahead", "Don't"])
        self.participation("other-reader", True)
        observed = self.store.view("other-reader", "dossier_cover", {"message_id": ask})["cover"]["closed_asks"]
        self.assertNotIn("can_reply", observed[0]["check"])
        notice = self.sql("SELECT body,addressees,private_to,id FROM messages WHERE operation_id=?", ("stale-ask:" + check,))
        self.assertEqual(len(notice), 1)
        self.assertIn("nothing was decided", notice[0][0])
        self.assertEqual(notice[0][1:3], ('["agent-a"]', "agent-a"))
        ref = {"source_ref": {"kind": "message", "id": notice[0][3]}}
        self.assertEqual(self.store.view("owner", "source", ref)["error"]["code"], "FORBIDDEN")
        self.assertEqual(self.store.view("agent-a", "source", ref)["body"], notice[0][0])
        self.settle_check(marker)
        self.assertEqual(self.sql("SELECT count(*) FROM messages WHERE operation_id=?", ("stale-ask:" + check,)), [(1,)])

    def test_silent_close_only_ends_one_readers_wait_even_for_an_old_ask(self):
        self.participation("other-reader", True)
        ask = self.ask_two_people()
        self.ask("Another Ask to owner")
        marker = self.committed(self.check_ask(ask))
        self.sql("DELETE FROM ask_cover_links WHERE ask_id=? AND actor_id='owner'", (ask,))
        self.settle_check(marker)
        question = self.source({"kind": "message", "id": ask})["question"]
        self.assertEqual(question["waiting_on"], ["other-reader"])
        self.assertEqual(self.for_you("other-reader")["items"][0]["wait"]["ask_id"], ask)
        self.committed(self.command("message.choose", {"ordinal": 1}, target={"message_id": ask},
                                    expected={"message_revision": 1}, actor="other-reader"))
        reply = self.post("East anyway", actor="owner", reply_to=ask, intent="tell", addressees=["agent-a"])
        self.assertEqual(self.source({"kind": "message", "id": reply})["reply_to"], ask)
        final = self.source({"kind": "message", "id": ask})["question"]
        self.assertEqual((final["state"], final["waiting_on"]), ("answered", []))

    def test_removing_answer_anyway_preserves_silent_closure_in_topic_and_conversation(self):
        self.participation("other-reader", True)
        conversation = self.store.view("owner", "conversation", {"workspace_id": "w1"})["conversation"]["topic_id"]
        version = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": "other-reader", "present": True},
                                    target={"workspace_id": "w1"}, expected={"workspace_revision": version}))
        for topic in ("t1", conversation):
            with self.subTest(topic=topic):
                ask = self.ask_two_people(topic)
                self.settle_check(self.committed(self.check_ask(ask)))
                for kind in ("message.unsend", "message.retract"):
                    reply = self.post("East anyway", topic, actor="owner", reply_to=ask, intent="tell", addressees=["agent-a"])
                    self.committed(self.command(kind, target={"message_id": reply}))
                    self.assertEqual(self.sql("SELECT actor_id FROM topic_waiting WHERE ask_message_id=?", (ask,)),
                                     [("other-reader",)])
                    self.assertEqual(self.sql("SELECT actor_id FROM conversation_waits WHERE ask_id=? AND actor_id='owner'",
                                              (ask,)), [])
                self.assertEqual(self.source({"kind": "message", "id": ask})["question"]["waiting_on"], ["other-reader"])

    def test_silence_for_all_recipients_closes_the_ask_without_recording_answers(self):
        self.participation("other-reader", True)
        ask = self.ask_two_people()
        first = self.committed(self.check_ask(ask))
        second = self.committed(self.check_ask(ask, actor="other-reader"))
        self.settle_check(first)
        self.settle_check(second)
        final = self.source({"kind": "message", "id": ask})["question"]
        self.assertEqual((final["state"], final["by"], final["waiting_on"]), ("resolved", "theseus", []))
        self.assertEqual({row["reader_id"] for row in final["checks"]}, {"owner", "other-reader"})
        self.assertEqual(self.sql("SELECT * FROM answer_receipts WHERE message_id=?", (ask,)), [])

    def test_lifting_a_dossier_carries_only_the_recipient_still_waiting(self):
        self.participation("other-reader", True)
        earlier = self.ask("Keep the earlier schedule open?")
        ask = self.ask_two_people()
        self.settle_check(self.committed(self.check_ask(ask)))
        self.assertEqual(self.sql("SELECT ask_message_id FROM topic_waiting WHERE topic_id='t1' AND actor_id='owner'"),
                         [(earlier,)])
        offer = self.store.view("owner", "dossier_move_targets", {"message_id": ask})["new_topic"]
        followers = [item["actor_id"] for item in offer["followers"] if item["reason"] or offer["everyone"]]
        moved = self.committed(self.command("stack.move", {"new_topic": {"title": "Gate decision", "followers": followers}},
                                            target={"message_id": ask},
                                            expected={"source_topic_id": "t1", "move_revision": 0}))
        topic = moved["topic_id"]
        self.assertEqual(self.sql("SELECT actor_id FROM topic_waiting WHERE topic_id=? AND ask_message_id=?", (topic, ask)),
                         [("other-reader",)])
        self.assertEqual(self.source({"kind": "message", "id": ask})["question"]["waiting_on"], ["other-reader"])
        cover = self.store.view("owner", "dossier_cover", {"message_id": ask})["cover"]
        self.assertEqual(cover["closed_asks"][0]["check"]["reader_id"], "owner")

    def test_a_removed_reply_before_the_deadline_does_not_stop_silent_closure(self):
        for removal in ("unsent", "retracted"):
            with self.subTest(removal=removal):
                ask = self.ask("Still needed after " + removal + "?")
                marker = self.committed(self.check_ask(ask))
                reply = self.post("Please keep it.", reply_to=marker["question_id"], intent="tell", addressees=["owner"])
                # Seed a removal record for an agent reply. People already have
                # retraction verbs, while agents currently edit or withdraw.
                self.sql("INSERT INTO message_removals VALUES (?,?,?,?,?)",
                         (reply, removal, "agent-a", marker["checked_ms"] + 1, "fixture-remove-" + removal))
                self.settle_check(marker)
                self.assertEqual(self.source({"kind": "message", "id": ask})["question"]["state"], "resolved")

    def test_closed_cover_asks_follow_withdrawal_and_read_only_topic_state(self):
        self.participation("other-reader", True)
        ask = self.ask_two_people()
        self.settle_check(self.committed(self.check_ask(ask)))
        self.committed(self.command("message.withdraw", target={"message_id": ask}, actor="agent-a"))
        cover = self.store.view("owner", "dossier_cover", {"message_id": ask})["cover"] or {}
        self.assertNotIn("closed_asks", cover)

        ask = self.ask("Should we choose a gate?")
        self.settle_check(self.committed(self.check_ask(ask)))

        def actionable():
            cover = self.store.view("owner", "dossier_cover", {"message_id": ask})["cover"]
            return cover["closed_asks"][0]["check"].get("can_reply", False)

        replacement = self.store.view("owner", "conversation", {"workspace_id": "w1"})["conversation"]["topic_id"]
        self.assertTrue(actionable())
        self.sql("UPDATE topics SET replaced_by=? WHERE id='t1'", (replacement,))
        self.assertFalse(actionable())
        self.sql("UPDATE topics SET replaced_by=NULL WHERE id='t1'")
        self.assertTrue(actionable())
        self.sql("INSERT INTO outcome_reached VALUES ('w1','Reached','[]','owner',1)")
        self.assertFalse(actionable())

    def test_a_partial_reply_stops_the_clock_and_allows_a_fresh_check(self):
        topic = self.conversation("w2")
        ask = self.ask("Can we use the earlier gate?", topic=topic)
        marker = self.committed(self.check_ask(ask))
        self.post("I'm checking the schedule.", topic, reply_to=marker["question_id"],
                  intent="tell", addressees=["owner"], part=True)
        self.settle_check(marker)
        checked = self.source({"kind": "message", "id": ask})["question"]["checks"][0]
        self.assertTrue(checked["can_check"])
        self.assertNotIn("confirmed_ms", checked)
        second = self.committed(self.check_ask(ask))
        self.assertNotEqual(second["question_id"], marker["question_id"])
        self.assertEqual(self.source({"kind": "message", "id": marker["question_id"]})["question"]["state"], "resolved")
        self.settle_check(second)
        self.assertEqual(self.source({"kind": "message", "id": ask})["question"]["state"], "resolved")

    def test_question_back_pullback_and_answer_at_minute_59_each_stop_the_clock(self):
        for keeps in ("question back", "pull back", "answer"):
            with self.subTest(keeps=keeps):
                ask = self.ask(f"Which gate for {keeps}?")
                marker = self.committed(self.check_ask(ask))
                with patch("time.time", return_value=(marker["checked_ms"] + 59 * 60 * 1000 + 0.25) / 1000):
                    if keeps == "question back":
                        revision = self.store.view("agent-a", "dossier_cover", {"message_id": ask})["cover_revision"]
                        self.post("Which pier?", reply_to=marker["question_id"], intent="ask", addressees=["owner"],
                                  ask_wait={"root_id": ask, "cover_revision": revision, "questions": [
                                      {"actor_id": "owner", "text": "Which pier?", "options": ["East", "West"],
                                       "default": "Wait", "reason": None}]})
                    elif keeps == "pull back":
                        self.committed(self.command("for_you.uncheck", target={"ask_id": ask},
                                                    expected={"checking_question_id": marker["question_id"]}))
                    else:
                        self.committed(self.command("message.choose", {"ordinal": 0}, target={"message_id": ask},
                                                    expected={"message_revision": 1}))
                self.settle_check(marker)
                with closing(storage._connect(self.path)[0]) as db:
                    self.assertIsNone(stale_asks.silence_closed(db, ask, "owner"))
                state = self.source({"kind": "message", "id": ask})["question"]["state"]
                self.assertEqual(state, "answered" if keeps == "answer" else "waiting")
                if keeps == "question back":
                    checked = self.source({"kind": "message", "id": ask})["question"]["checks"][0]
                    self.assertTrue(checked["can_check"])
                    self.assertNotIn("confirmed_ms", checked)
                    with patch("time.time", return_value=(marker["checked_ms"] + stale_asks.HOUR_MS + 1) / 1000):
                        renewed = self.committed(self.check_ask(ask))
                    self.assertTrue(renewed["changed"])
                    self.assertNotEqual(renewed["question_id"], marker["question_id"])
                    self.settle_check(renewed)
                    self.assertEqual(self.source({"kind": "message", "id": ask})["question"]["state"], "resolved")

    def test_ask_deadline_crossed_during_restart_or_sleep_gets_a_fresh_hour(self):
        from aim_next import delivery
        from aim_next.server import health_due

        def serving_clock(store_factory):
            started_ms = delivery._now_ms()
            return health_due(store_factory, lambda event: None, lambda: started_ms)

        for interruption in ("restart", "sleep"):
            with self.subTest(interruption=interruption):
                ask = self.ask(f"Gate check after {interruption}")
                marker = self.committed(self.check_ask(ask))
                deadline = marker["checked_ms"] + stale_asks.HOUR_MS
                resumed = deadline + 60_000

                def reopen():
                    return storage.Store(self.path, "test-instance", expected_binding=self.binding)

                clock = serving_clock(reopen)
                with patch("time.time", return_value=(resumed + 0.25) / 1000):
                    if interruption == "restart":
                        clock = serving_clock(reopen)
                    with patch("aim_next.stale_asks._host_wake_ms",
                               return_value=resumed if interruption == "sleep" else 0, create=True):
                        self.assertEqual(clock(deadline), "settled")

                reference = {"kind": "message", "id": ask}
                self.assertEqual(self.source(reference)["question"]["state"], "waiting")
                with closing(storage._connect(self.path)[0]) as db:
                    self.assertEqual(stale_asks.next_due(db), resumed + stale_asks.HOUR_MS)
                with patch("time.time", return_value=(resumed + stale_asks.HOUR_MS + 0.25) / 1000):
                    self.assertEqual(clock(resumed + stale_asks.HOUR_MS), "settled")
                self.assertEqual(self.source(reference)["question"]["state"], "resolved")

    def test_ordinary_write_cannot_expire_check_before_the_serving_clock_runs(self):
        ask = self.ask("Can we use the earlier gate?")
        marker = self.committed(self.check_ask(ask))
        deadline = marker["checked_ms"] + stale_asks.HOUR_MS
        with patch("time.time", return_value=(deadline + 60_000.25) / 1000):
            self.cover(ask, stands="We are still waiting for a gate.")
        reference = {"kind": "message", "id": ask}
        self.assertEqual(self.source(reference)["question"]["state"], "waiting")
        with closing(storage._connect(self.path)[0]) as db:
            self.assertEqual(stale_asks.next_due(db), deadline)

    def test_http_write_settles_a_check_without_a_native_watch(self):
        from http.client import HTTPConnection
        from pathlib import Path
        from threading import Thread

        from aim_next.effects_watch import WatchError
        from aim_next.server import create_server

        def reopen():
            return storage.Store(self.path, "test-instance", expected_binding=self.binding)

        def request(server, path, envelope=None):
            headers = {"Origin": server.origin, "Authorization": "Bearer ask-review"}
            if envelope is not None:
                headers["Content-Type"] = "application/json"
            with closing(HTTPConnection("127.0.0.1", server.server_port, timeout=5)) as client:
                client.request("POST" if envelope is not None else "GET", path,
                               body=None if envelope is None else _json(envelope), headers=headers)
                response = client.getresponse()
                self.assertEqual(response.status, 200)
                return json.loads(response.read())

        web_root = Path(__file__).resolve().parents[1] / "web"
        for startup_crosses_deadline in (False, True):
            with self.subTest(startup_crosses_deadline=startup_crosses_deadline):
                ask = self.ask(f"Gate check with delayed startup {startup_crosses_deadline}")
                marker = self.committed(self.check_ask(ask))
                deadline = marker["checked_ms"] + stale_asks.HOUR_MS
                resumed = deadline + 60_000
                with patch("aim_next.live.NativeWatch", side_effect=WatchError("no watch")):
                    server = create_server(reopen, "test-instance", "owner", web_root, token="ask-review",
                                           live=(self.path, ()))
                self.assertIsNone(server.live_feed)
                thread = Thread(target=server.serve_forever, daemon=True)
                envelope = self.envelope("message.star", {"message_id": ask}, {"starred": True},
                                         expected={"star_revision": 0})
                try:
                    if not startup_crosses_deadline:
                        thread.start()
                        request(server, "/api/bootstrap")
                    with patch("time.time", return_value=(resumed + 0.25) / 1000):
                        if startup_crosses_deadline:
                            thread.start()
                        self.committed(request(server, "/api/command", envelope))
                finally:
                    if thread.ident is not None:
                        server.shutdown()
                        thread.join(5)
                    server.server_close()
                reference = {"kind": "message", "id": ask}
                expected = "waiting" if startup_crosses_deadline else "resolved"
                self.assertEqual(self.source(reference)["question"]["state"], expected)
                if startup_crosses_deadline:
                    with closing(storage._connect(self.path)[0]) as db:
                        self.assertEqual(stale_asks.next_due(db), resumed + stale_asks.HOUR_MS)

    def test_late_clock_grants_a_new_hour_and_legacy_markers_keep_waiting(self):
        legacy = self.ask("An older check")
        self.committed(self.check_ask(legacy))
        self.sql("DELETE FROM metadata WHERE key>=? AND key<?", (stale_asks.DUE, stale_asks.DUE_END))
        ask = self.ask("A current check")
        marker = self.committed(self.check_ask(ask))
        resumed = marker["checked_ms"] + stale_asks.HOUR_MS + stale_asks.WAKE_GRACE_MS + 1
        self.settle_check(marker, now=resumed)
        with closing(storage._connect(self.path)[0]) as db:
            self.assertEqual(stale_asks.next_due(db), resumed + stale_asks.HOUR_MS)
        self.assertEqual(self.source({"kind": "message", "id": ask})["question"]["state"], "waiting")
        self.settle_check(marker, now=resumed + stale_asks.HOUR_MS)
        self.assertEqual(self.source({"kind": "message", "id": ask})["question"]["state"], "resolved")
        self.assertEqual(self.source({"kind": "message", "id": legacy})["question"]["state"], "waiting")

    def test_checking_pages_independently_within_the_selected_outcome(self):
        outside = self.conversation("w2")
        other = self.ask("Outside question", topic=outside)
        local = [self.ask("Local question %d" % index) for index in range(7)]
        for ask in [other] + local:
            self.committed(self.check_ask(ask))
        first = self.for_you(workspace_id="w1", window=True, releases=True)
        self.assertEqual((first["count"], first["elsewhere"], first["checking_count"]), (0, 0, 7))
        self.assertEqual([row["ask_id"] for row in first["checking"]], list(reversed(local[1:])))
        second = self.for_you(workspace_id="w1", window=True, releases=True,
                              checking_cursor=first["checking_next_cursor"])
        self.assertEqual([row["ask_id"] for row in second["checking"]], local[:1])
        self.assertIsNone(second["checking_next_cursor"])
        everywhere = self.for_you(exclude_workspace_id="w1")
        self.assertEqual([row["ask_id"] for row in everywhere["checking"]], [other])

        both = self.for_you(workspace_ids=["w1", "w2"], checking_cursor=first["checking_next_cursor"])
        self.assertEqual((both["checking_count"], both["counts"]), (8, {"w1": 0, "w2": 0}))
        self.assertEqual([row["ask_id"] for row in both["checking"]], [local[0], other])
        self.assertEqual(self.for_you(workspace_ids=["w2"])["checking"], everywhere["checking"])

    def test_checking_read_cost_follows_open_asks_and_not_inactive_marker_history(self):
        ask = self.ask("A current question")
        self.committed(self.check_ask(ask))
        before, ticks = self.measured_read()
        self.sql(
            "WITH RECURSIVE old(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM old WHERE n<2000) "
            "INSERT INTO metadata(key,value) SELECT ?||n,? FROM old",
            ('for_you.checking.v1:"owner":retired-', '{"question_id":"former","checked_ms":1}'))
        after, after_ticks = self.measured_read()
        self.assertEqual(after, before)
        self.assertLessEqual(after_ticks, ticks + 30, (ticks, after_ticks))

    def test_oldest_wait_fallback_includes_covers_and_stays_in_the_outcome(self):
        outside = self.conversation("w2")
        outside_ask = self.ask("Older question in another outcome", topic=outside)
        preview, delivery = self.preview("First local wait", "Review this preview")
        self.ask("A newer question in the same dossier", root=preview)
        self.ask("A newer local question")

        def oldest(workspace):
            return self.store.view("owner", "outcome_light", {
                "workspace_id": workspace, "oldest_wait": True,
            })["oldest_wait"]

        self.assertEqual(oldest("w1"), {
            "topic_id": "t1", "title": "Topic", "message_id": delivery,
        })
        self.assertEqual(oldest("w2")["message_id"], outside_ask)
        self.assertNotIn("oldest_wait", self.store.view("owner", "outcome_light", {"workspace_id": "w1"}))

    def test_an_owner_answer_settles_the_writers_preview_on_read(self):
        for mode, kind in (("first", "preview"), ("second", "page"), ("reply", "preview"),
                           ("stale", "preview"), ("go-ahead", "preview")):
            with self.subTest(mode=mode):
                prior_count = self.for_you()["count"]
                root, _ = self.preview(mode, "Look at this proposal", waiting=True, kind=kind)
                ask = self.ask("Choose what to do", root=root, go_ahead=mode == "go-ahead")
                before = self.store.view("owner", "dossier_cover", {"message_id": root})
                self.assertIsNone(before["cover"]["payload"]["done"])
                self.assertEqual(self.for_you()["count"], prior_count + 1)
                if mode in ("first", "second"):
                    result = self.committed(self.command("message.choose", {"ordinal": int(mode == "second")},
                        target={"message_id": ask}, expected={"message_revision": 1}, actor="owner"))
                    answer = result["choice"]["reply_id"]
                elif mode == "stale":
                    result = self.committed(self.command("message.close_stale", {"generation": 0},
                        target={"message_id": ask}, expected={"message_revision": 1}, actor="owner"))
                    answer = result["choice"]["reply_id"]
                elif mode == "go-ahead":
                    result = self.committed(self.command("message.answer", {"answer": "no"},
                        target={"message_id": ask}, expected={"answer_revision": 0}, actor="owner"))
                    answer = result["reply_id"]
                else:
                    answer = self.post("Let's use the new plan.", actor="owner", reply_to=ask,
                                       intent="tell", addressees=["agent-a"])
                after = self.store.view("owner", "dossier_cover", {"message_id": root})
                done = after["cover"]["payload"]["done"]
                self.assertIsNotNone(done, "the answered Ask also settles the preview")
                self.assertEqual((done["how"], done["message_id"]), ("answer", answer))
                self.assertEqual(after["cover"]["waiting"], [])
                topic = next(row for row in self.store.view("owner", "workspace_topics", {"workspace_id": "w1"})["items"]
                             if row["id"] == "t1")
                self.assertEqual((self.for_you()["count"], topic["cover_waiting"], topic["wait_counts"]),
                                 (0, 0, {"questions": 0, "to_accept": 0}))
                saved = self.sql("SELECT json_extract(value,'$.payload.done') FROM message_acts "
                                 "WHERE message_id=? AND kind='cover' ORDER BY revision DESC LIMIT 1", (root,))
                self.assertEqual(saved[0][0], None)

    def test_a_thumb_answer_settles_the_preview_until_taken_back(self):
        root, _ = self.preview("Review the layout", "A layout to review", waiting=True)
        ask = self.ask("Is this the right layout?", root=root)

        def thumb(value, revision):
            return self.committed(self.command("message.thumb", {"thumbed": value}, target={"message_id": ask},
                                               expected={"thumb_revision": revision}, actor="owner"))

        self.assertTrue(thumb(True, 0)["answered"])
        cover = self.store.view("owner", "dossier_cover", {"message_id": root})["cover"]
        done = cover["payload"]["done"]
        self.assertEqual((done["how"], done["ask_id"], done["thumb"]), ("answer", ask, True))
        self.assertNotIn("message_id", done)
        self.assertEqual(self.for_you()["count"], 0)
        thumb(False, 1)
        cover = self.store.view("owner", "dossier_cover", {"message_id": root})["cover"]
        self.assertIsNone(cover["payload"]["done"])
        self.assertEqual([row["root_id"] for row in self.for_you()["items"]], [root])

    def test_a_changed_go_ahead_answer_can_settle_a_new_preview(self):
        root = self.post("Prepare the handout")
        ask = self.ask("May I prepare it?", root=root, go_ahead=True)

        def answer(value, revision, at):
            with patch("aim_next.conversation._now_ms", return_value=at), patch("aim_next.reactions._now_ms", return_value=at):
                return self.committed(self.command("message.answer", {"answer": value}, target={"message_id": ask},
                                                   expected={"answer_revision": revision}, actor="owner"))["reply_id"]

        answer("yes", 0, 1000)
        with patch("aim_next.conversation._now_ms", return_value=2000):
            preview = self.post("The revised handout", reply_to=root)
        self.cover(root, payload={"kind": "preview", "message_id": preview, "text": "The revised handout"})
        self.assertEqual(self.for_you()["count"], 1)
        new_answer = answer("no", 1, 3000)
        done = self.store.view("owner", "dossier_cover", {"message_id": root})["cover"]["payload"]["done"]
        self.assertIsNotNone(done)
        self.assertEqual((done["message_id"], done["at_ms"]), (new_answer, 3000))
        self.assertEqual(self.for_you()["count"], 0)

    def test_a_private_answer_has_no_link_for_a_reader_outside_the_whisper(self):
        root, _ = self.preview("A shared preview", "The preview can be shared")
        ask = self.ask("Should we try this?", root=root)
        answer = self.post("Yes. Let's try it privately.", actor="owner", reply_to=ask,
                           whisper=True, addressees=["agent-a"])

        def done(actor):
            return self.store.view(actor, "dossier_cover", {"message_id": root})["cover"]["payload"]["done"]
        self.assertEqual(done("owner")["message_id"], answer)
        self.assertEqual(done("agent-a")["message_id"], answer)
        self.assertEqual(done("agent-b"), {key: value for key, value in done("owner").items()
                                          if key not in ("message_id", "seq")})

    def test_a_preview_waits_after_another_writers_ask_a_withdrawal_or_an_earlier_answer(self):
        for mode in ("other-writer", "other-dossier", "withdrawn", "older"):
            with self.subTest(mode=mode):
                if mode == "older":
                    with patch("aim_next.conversation._now_ms", return_value=1000):
                        root = self.post("Older plan")
                        ask = self.ask("What should we do?", root=root)
                        self.post("Go with the old plan.", actor="owner", reply_to=ask,
                                  intent="tell", addressees=["agent-a"])
                    with patch("aim_next.conversation._now_ms", return_value=2000):
                        delivery = self.post("A newer preview", reply_to=root)
                    self.cover(root, payload={"kind": "preview", "message_id": delivery, "text": "New preview"})
                    self.post("Following up on the old plan.", actor="owner", reply_to=ask,
                              intent="tell", addressees=["agent-a"])
                else:
                    root, _ = self.preview(mode, "This still waits")
                    author = "agent-b" if mode == "other-writer" else "agent-a"
                    ask = self.ask("What should we do?", root=None if mode == "other-dossier" else root, author=author)
                    if mode == "withdrawn":
                        self.committed(self.command("message.withdraw", target={"message_id": ask}, actor=author))
                    else:
                        self.post("Use option two.", actor="owner", reply_to=ask, intent="tell", addressees=[author])
                cover = self.store.view("owner", "dossier_cover", {"message_id": root})["cover"]
                self.assertIsNone(cover["payload"]["done"])
                self.assertIn(root, [row["root_id"] for row in self.for_you()["items"]])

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

    def test_window_carries_the_selected_payload_link_and_message(self):
        root, source = self.preview("Review a sketch", "A different caption")
        link = "?topic=t1&message=" + root
        self.cover(root, payload={"kind": "preview", "message_id": source, "text": "Review", "link": link})
        row, = self.for_you(window=True)["items"]
        self.assertEqual((row["wait"]["message_id"], row["wait"]["link"]), (source, link))
        self.assertEqual(row["wait"]["message_revision"], 1)
        self.assertNotIn("link", self.for_you()["items"][0]["wait"])
        ask = self.ask("Choose a date", root=root)
        row, = self.for_you(window=True)["items"]
        self.assertEqual(row["wait"]["message_id"], ask)
        self.assertNotIn("link", row["wait"])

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

    def test_workspace_set_counts_visible_waits_before_paging_and_after_narrowing(self):
        second = self.conversation("w2")
        third = self.conversation("w3")
        self.conversation("empty")
        here = [self.ask("Here %d?" % i) for i in range(4)]
        there = [self.ask("There %d?" % i, topic=second) for i in range(5)]
        self.ask("Elsewhere?", topic=third)
        args = dict(workspace_ids=["w1", "w2", "empty"], window=True, releases=True)
        first = self.for_you(**args)
        self.assertEqual(len(first["items"]), 6)
        tail = self.for_you(**args, cursor=first["next_cursor"])
        for page in (first, tail):
            self.assertEqual((page["count"], page["elsewhere"]), (9, 1))
            self.assertEqual(page["counts"], {"w1": 4, "w2": 5, "empty": 0})
        self.assertIsNone(tail["next_cursor"])
        self.assertEqual([r["root_id"] for r in first["items"] + tail["items"]], (here + there)[::-1])
        narrowed = self.for_you(workspace_ids=["w1"], window=True, releases=True)
        self.assertEqual((narrowed["count"], narrowed["elsewhere"]), (4, 6))
        self.assertEqual(narrowed.pop("counts"), {"w1": 4})
        self.assertEqual(_json(narrowed), _json(self.for_you(workspace_id="w1", window=True, releases=True)))
        revision = self.store.view("owner", "dossier_cover", {"message_id": there[0]})["cover_revision"]
        filtered = self.for_you(**args, exclude_root=here[0], dismissed={there[0]: revision})
        self.assertEqual((filtered["count"], filtered["counts"]), (7, {"w1": 3, "w2": 4, "empty": 0}))
        self.assertEqual(self.for_you("outsider", **args)["counts"], {"w1": 0, "w2": 0, "empty": 0})

    def test_long_workspace_counts_fit_with_waits_checks_and_releases_without_losing_rows(self):
        ids = ["🌿" * 198 + f"{index:02}" for index in range(64)]
        topic = self.conversation(ids[0])

        def ask(index):
            return self.ask(str(index) + "🌿" * 1999, topic=topic, long_reason="Exercise the response byte limit.")

        checked = [ask(i) for i in range(8)]
        for root in checked:
            self.committed(self.check_ask(root))
        waits = [ask(i) for i in range(7)]
        self.committed(self.on(ships_in_releases=True))
        source = self.post("Release request", actor="owner")
        self.ship(42, self.file("Ready", source))

        def walk(args, section, cursor, next_cursor):
            counts = dict.fromkeys(args["workspace_ids"], 0)
            counts[ids[0]] = len(waits)
            found = []
            more = {}
            for _ in range(10):
                page = self.for_you(**args, **more)
                self.assertLessEqual(self.json_size(page), LIMITS["summary_utf8_bytes"])
                self.assertEqual((page["count"], page["counts"], page["checking_count"]), (7, counts, 8))
                self.assertTrue(page[section])
                found.extend(row["root_id"] for row in page[section])
                if page[next_cursor] is None:
                    return found
                more = {cursor: page[next_cursor]}
            self.fail("The cursor did not finish the section")

        for releases in (False, True):
            selected = ids[:-1] + ["w1"] if releases else ids
            args = dict(window=True, releases=releases, workspace_ids=selected)
            expected = ([source] if releases else []) + waits[::-1]
            self.assertEqual(walk(args, "items", "cursor", "next_cursor"), expected)
            self.assertEqual(walk(args, "checking", "checking_cursor", "checking_next_cursor"), checked[::-1])
        only = self.release_rows(workspace_ids=selected, release_only=True)
        self.assertLessEqual(self.json_size(only), LIMITS["summary_utf8_bytes"])
        self.assertEqual(only["counts"], dict.fromkeys(selected, 0))
        self.assertEqual([row["root_id"] for row in only["items"]], [source])

    def test_full_answer_and_notice_sections_leave_usable_wait_and_answer_cursors(self):
        ids = ["w1"] + ["🌿" * 198 + f"{index:02}" for index in range(63)]
        waits = [self.ask(str(i) + "🌿" * 1999, long_reason="Exercise the response byte limit.") for i in range(2)]
        # Fill the independent sections without needing twenty scheduled runs and Wiki discussions.
        answers = [{"seq": i, "excerpt": "🌿" * 480} for i in range(20, 0, -1)]
        notices = [{"workspace_id": ids[1], "topic_id": ids[2], "text": "🌿" * 80} for _ in range(20)]
        for releases in (False, True):
            args = dict(window=True, releases=releases, workspace_ids=ids)
            with patch("aim_next.team.action_notices.pending", return_value=notices[:]), patch(
                    "aim_next.team.discussion_answers", return_value=dict(answers=answers[:], answer_count=20,
                                                                          next_answer_cursor=None)):
                page = self.for_you(**args)
            self.assertLessEqual(self.json_size(page), LIMITS["summary_utf8_bytes"])
            self.assertEqual((page["count"], page["answer_count"]), (2, 20))
            self.assertEqual(page["next_answer_cursor"], page["answers"][-1]["seq"])
            self.assertEqual([r["root_id"] for r in page["items"]], waits[1:])
            self.assertIsNotNone(page["next_cursor"])
            tail = self.for_you(**args, cursor=page["next_cursor"])
            self.assertEqual([r["root_id"] for r in tail["items"]], waits[:1])
            self.assertIsNone(tail["next_cursor"])

    def test_workspace_set_reuses_one_wait_read_at_the_limit(self):
        self.ask("Here?")
        self.ask("There?", topic=self.conversation("w2"))
        with patch.object(self.store, "_waiting_dossiers", wraps=self.store._waiting_dossiers) as read:
            page = self.for_you(workspace_ids=["w%d" % i for i in range(64)])
        read.assert_called_once()
        self.assertEqual((page["count"], page["counts"]["w1"], page["counts"]["w2"]), (2, 1, 1))

    def test_workspace_set_validates_bounds_ids_and_exclusive_filters(self):
        ids = ["w%d" % i for i in range(64)]
        self.assertEqual(self.for_you(workspace_ids=ids)["counts"], dict.fromkeys(ids, 0))
        for invalid in ([], ids + ["extra"], ["w1", "w1"], "w1", {"w1": True}, None,
                        [None], [1], [[]], [{}], [""], ["w\n"], ["w" * 201]):
            with self.subTest(invalid=invalid):
                result = self.store.view("owner", "for_you", {"workspace_ids": invalid})
                self.assertEqual(result["error"]["code"], "INVALID_ARGUMENT")
        for key in ("workspace_id", "exclude_workspace_id"):
            result = self.store.view("owner", "for_you", {"workspace_ids": ["w1"], key: "w2"})
            self.assertEqual(result["error"]["code"], "INVALID_ARGUMENT")
        for args in ({}, {"workspace_id": "w1"}, {"exclude_workspace_id": "w1"}):
            self.assertNotIn("counts", self.for_you(**args))

    def test_outcome_scopes_counts_and_keeps_everywhere_page_positions(self):
        second_topic = self.conversation("w2")
        here, there = [], []
        for index in range(78):
            if index % 20 == 0:
                here.append(self.ask("Local question %d" % index))
            there.append(self.ask("Other outcome question %d" % index, topic=second_topic))

        all_rows = []
        page = self.for_you()
        while True:
            self.assertEqual(page["count"], 82)
            self.assertNotIn("elsewhere", page)
            all_rows.extend(row["root_id"] for row in page["items"])
            cursor = page["next_cursor"]
            if cursor is None:
                break
            page = self.for_you(cursor=cursor)
        self.assertEqual(set(all_rows), set(here + there))
        self.assertEqual(len(all_rows), 82)

        local = self.for_you(workspace_id="w1")
        self.assertEqual((local["count"], local["elsewhere"], local["next_cursor"]), (4, 78, None))
        self.assertEqual([row["root_id"] for row in local["items"]], here[::-1])
        outside = self.for_you(exclude_workspace_id="w2")
        self.assertEqual((outside["count"], outside["items"], outside["next_cursor"]), (4, local["items"], None))
        self.assertNotIn("elsewhere", outside)
        bad_exclusion = self.store.view("owner", "for_you", {"workspace_id": "w1", "exclude_workspace_id": "w2"})
        self.assertEqual(bad_exclusion["error"]["code"], "INVALID_ARGUMENT")
        other = self.for_you(workspace_id="w2")
        self.assertEqual((other["count"], other["elsewhere"]), (78, 4))
        cursor = other["next_cursor"]
        self.assertIsInstance(cursor, int)
        tail = self.for_you(workspace_id="w2", cursor=cursor)
        global_tail = self.for_you(cursor=cursor)
        self.assertEqual([row["root_id"] for row in other["items"] + tail["items"]], there[-12:][::-1])
        self.assertEqual(global_tail["items"][0]["root_id"], tail["items"][0]["root_id"])
        self.assertEqual((tail["count"], tail["elsewhere"]), (78, 4))

        cover_revision = self.store.view("owner", "dossier_cover", {"message_id": there[0]})["cover_revision"]
        excluded = self.for_you(workspace_id="w1", exclude_root=here[0], dismissed={there[0]: cover_revision})
        self.assertEqual((excluded["count"], excluded["elsewhere"]), (3, 77))
        invisible = self.for_you("outsider", workspace_id="w1")
        self.assertEqual((invisible["count"], invisible["elsewhere"], invisible["items"]), (0, 0, []))
        invalid = self.store.view("owner", "for_you", {"workspace_id": []})
        self.assertEqual(invalid["error"]["code"], "INVALID_ARGUMENT")

        # Asks to agents have no cover wait and use the topic's Ask index.
        local_ask = self.post("Please check this topic", actor="owner", intent="ask", addressees=["agent-a"])
        self.post("Please check the other outcome", topic=second_topic, actor="owner",
                  intent="ask", addressees=["agent-a"])
        agent_page = self.for_you("agent-a", workspace_id="w1")
        self.assertEqual((agent_page["count"], agent_page["elsewhere"]), (1, 1))
        self.assertEqual([row["root_id"] for row in agent_page["items"]], [local_ask])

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

        with patch.object(workspace_waits, "waiting_timer_asks", wraps=workspace_waits.waiting_timer_asks) as checks, \
                patch.object(self.store, "_ask_waits", wraps=self.store._ask_waits) as scalar:
            page = self.for_you()
        active = {question, conversation_question}
        self.assertEqual({row["root_id"] for row in page["items"]}, active)
        self.assertEqual([set(call.args[2]) for call in checks.call_args_list], [active])
        scalar.assert_not_called()

    def test_for_you_batches_current_questions_and_payloads_before_paging(self):
        def count_reads():
            connect = storage._connect
            queries = []

            def trace(*args, **kwargs):
                db, facts = connect(*args, **kwargs)
                db.set_trace_callback(queries.append)
                return db, facts

            with patch.object(storage, "_connect", side_effect=trace):
                page = self.for_you(window=True)
            return page, len(queries)

        for i in range(24):
            self.ask("Waiting %d" % i)
            self.preview("Review %d" % i, "Preview", waiting=bool(i % 2))
        before, small = count_reads()
        cursor = before["next_cursor"]
        self.assertIsNotNone(cursor)
        next_page = self.for_you(window=True, cursor=cursor)
        for i in range(24):
            self.ask("More waiting %d" % i)
            self.preview("More to review %d" % i, "More", waiting=bool(i % 2))
        after, large = count_reads()
        self.assertEqual((before["count"], after["count"]), (48, 96))
        self.assertNotEqual(before["items"], after["items"])
        self.assertEqual(self.for_you(window=True, cursor=cursor)["items"], next_page["items"])
        self.assertLessEqual(large, small + 10, (small, large))

    def test_mixed_outcome_asks_walk_each_stage_history_once_and_match_the_exact_pair(self):
        self.committed(self.on())
        self.stages({"stage_id": "build", "name": "Build", "rounds": "split"},
                    {"stage_id": "review", "name": "Review", "rounds": "together"})
        topic = self.conversation("second")
        first, moved = self.ask("An old decision"), self.ask("Now in another outcome")
        other = self.ask("Another decision", topic=topic)
        ordinary = [self.ask("Waiting %d" % n) for n in range(16)]
        with closing(storage._connect(self.path, write=True)[0]) as db, db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("INSERT INTO pipeline_pieces VALUES ('p-past','w1','piece','t1',NULL,NULL,1)")
            db.execute(
                "WITH RECURSIVE h(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM h WHERE n<1000) "
                "INSERT INTO pipeline_stage_entries(piece_id,workspace_id,stage_id,round,size,entered_ms,entered_by,"
                "left_ms,left_outcome,ask_message_id) "
                "SELECT 'p-past','w1','build',n,'large',1000,'owner',1000+n,'approved',"
                "CASE n WHEN 1 THEN ? WHEN 2 THEN ? END FROM h", (first, moved))

            def reads(ids):
                ticks = []
                db.set_progress_handler(lambda: ticks.append(1) or 0, 100)
                values = record_ask_ids(db, {first: "w1", moved: "second", other: "second",
                                             **dict.fromkeys(ids, "w1")})
                db.set_progress_handler(None, 0)
                self.assertEqual(values, {first})
                return len(ticks)

            small, large = reads(ordinary[:1]), reads(ordinary)
            self.assertLessEqual(large, small + 15, (small, large))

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

        # Even when the same topic has many distinct acted-on messages,
        # the latest authored cover can be found without walking each star.
        def stars(start, end):
            with closing(storage._connect(self.path, write=True)[0]) as db, db:
                db.execute("BEGIN IMMEDIATE")
                db.execute(
                    "WITH RECURSIVE h(n) AS (VALUES(?) UNION ALL SELECT n+1 FROM h WHERE n<?) "
                    "INSERT INTO messages(id,topic_id,author_id,body,attachments,quotes,addressees,operation_id) "
                    "SELECT 'old-'||n,'t1','agent-a','Old','[]','[]','[]','old-op-'||n FROM h", (start, end))
                db.execute(
                    "INSERT INTO message_acts(message_id,topic_id,seq,kind,owner,actor_id,revision,value,at_ms) "
                    "SELECT id,topic_id,seq,'star','agent-b','agent-b',1,?,1234 FROM messages "
                    "WHERE id LIKE 'old-%' AND CAST(substr(id,5) AS INTEGER)>=?", (_json({"starred": True}), start))

        stars(1, 40)
        few, low = self.measured_read()
        stars(41, 3000)
        many, high = self.measured_read()
        self.assertEqual(few, before)
        self.assertEqual(many, before)
        self.assertLessEqual(high, low + 30, (low, high))

    def test_wait_prefetch_batches_only_roots_unresolved_by_the_recent_window(self):
        def put_aside(body):
            root = self.ask(body)
            through = self.sql("SELECT seq FROM messages WHERE id=?", (root,))[0][0]
            self.committed(self.command("stack.aside", {"through": through}, target={"message_id": root},
                                        expected={"aside_revision": 0}))
            return root, through

        returned, first = put_aside("Old return")
        self.post("Please reopen", reply_to=returned, intent="tell", addressees=["owner"], exchange="Update")
        hidden, second = put_aside("Still put aside")
        self.post("Private note", actor="owner", reply_to=hidden, addressees=["agent-b"], whisper=True)
        with closing(storage._connect(self.path, write=True)[0]) as db, db:
            db.execute("BEGIN IMMEDIATE")
            db.execute(
                "WITH RECURSIVE h(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM h WHERE n<64) "
                "INSERT INTO messages(id,topic_id,author_id,body,attachments,quotes,addressees,operation_id) "
                "SELECT 'other-'||n,'t1','agent-b','Note','[]','[]','[]','other-op-'||n FROM h")
        recent, _ = put_aside("Recent question")
        roots = [returned, hidden, recent]
        with closing(storage._connect(self.path)[0]) as db:
            waits = dossier_feed.VisibleWaitDossiers(db, "owner")
            with patch.object(dossier_feed, "_returned_roots", wraps=dossier_feed._returned_roots) as walk:
                waits.prefetch(roots)
                walk.assert_called_once()
                self.assertEqual(walk.call_args.args[2], {returned: first, hidden: second})
            self.assertEqual([waits.includes_root("t1", root) for root in roots], [True, False, False])

    def test_an_aside_through_the_last_reply_skips_the_whole_old_thread(self):
        root = self.ask("Still hidden?")
        with closing(storage._connect(self.path, write=True)[0]) as db, db:
            db.execute("BEGIN IMMEDIATE")
            db.execute(
                "WITH RECURSIVE h(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM h WHERE n<1500) "
                "INSERT INTO messages(id,topic_id,author_id,body,attachments,quotes,addressees,operation_id,reply_to) "
                "SELECT 'old-'||n,'t1','agent-b','Note','[]','[]','[]','old-op-'||n,? FROM h", (root,))
            last = db.execute("SELECT max(seq) FROM messages WHERE topic_id='t1'").fetchone()[0]
        self.committed(self.command("stack.aside", {"through": last}, target={"message_id": root},
                                    expected={"aside_revision": 0}))
        self.post("Unrelated update in this topic")
        hidden, steps = self.measured_read()
        self.assertEqual(hidden["count"], 0)
        self.assertLess(steps, 3000)
        self.post("Please look again", reply_to=root, intent="tell", addressees=["owner"], exchange="Follow up")
        self.assertEqual(self.for_you()["count"], 1)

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

    def ship(self, release, *items, source="deploy", deployed_at=None):
        record = {"release": release, "commit": "%040x" % release, "items": list(items),
                  "deployed_at": (deployed_at or datetime.now(timezone.utc) + timedelta(seconds=10)).isoformat(),
                  "source": source}
        result = self.store.record_release(record)
        self.assertTrue(result["recorded"])
        return result["release"]

    def file(self, title, *sources, actor="owner"):
        return self.add(title, size="small", sources=[{"message_id": source} for source in sources], actor=actor)

    def release_rows(self, reader="owner", **args):
        return self.for_you(reader, window=True, releases=True, **args)

    def acknowledge(self, item, release, group=None, **args):
        target = {"item": item, "release": release}
        if group is not None:
            target["group"] = group
        return self.command("for_you.release_ack", {}, target=target, **args)

    def assert_grouped_release(self, row, item, release, items):
        details = dict(row["release"])
        group = details.pop("group")
        self.assertRegex(group, r"^[0-9a-f]{64}$")
        self.assertEqual(details, {"item": item, "number": release, "items": items})
        return group

    def test_split_release_waits_for_the_last_active_part_and_one_ok_settles_all(self):
        self.committed(self.on(ships_in_releases=True))
        root = self.post("Three parts of one request", actor="owner")
        last, first, second = [self.file(title, root) for title in ("Last", "First", "Second")]
        self.committed(self.move(second, section="now"))

        self.ship(40, first)
        self.assertEqual(self.release_rows()["items"], [])
        self.rejected(self.acknowledge(first, 40), "FOR_YOU_RELEASE_STALE")
        self.ship(41, second)
        self.assertEqual(self.release_rows()["items"], [])
        self.ship(42, last)

        notice, = self.release_rows()["items"]
        group = self.assert_grouped_release(notice, last, 42, [last, first, second])
        self.assertEqual(notice["root_id"], root)
        self.assertEqual(notice["wait"]["text"], "Live: Last + 2 more (%d–%d)" % (last, second))
        self.assertTrue(self.committed(self.acknowledge(last, 42, group))["changed"])
        self.assertEqual(self.release_rows()["items"], [])
        for item, release in ((first, 40), (second, 41), (last, 42)):
            self.assertFalse(self.committed(self.acknowledge(item, release))["changed"])

    def test_parked_dropped_and_finished_siblings_do_not_hold_a_notice(self):
        self.committed(self.on(ships_in_releases=True))
        root = self.post("Ship one part of a request", actor="owner")
        shipped = self.file("Ships now", root)
        parked = self.file("Park this part", root)
        dropped = self.file("Drop this part", root)
        closed = self.file("Finish without a release", root)
        self.committed(self.move(parked, section="later"))
        self.committed(self.move(dropped, section="dropped"))
        self.committed(self.move(closed, section="now"))
        build_topic = "split-closed"
        self.build_topic(build_topic)
        self.stages({"stage_id": "build", "name": "Build"})
        piece = self.committed(self.command("pipeline.piece_start",
            {"numbers": [closed], "topic_id": build_topic, "stage_id": "build"},
            {"workspace_id": "w1"}))["piece_id"]
        self.ship(42, shipped)
        self.assertEqual(self.release_rows()["items"], [])
        self.committed(self.command("pipeline.piece_finish", {}, {"piece_id": piece}))
        notice, = self.release_rows()["items"]
        self.assertEqual(notice["release"], {"item": shipped, "number": 42, "title": "Ships now"})

    def test_split_groups_on_a_visible_shared_source_even_with_a_different_notice_link(self):
        self.committed(self.on(ships_in_releases=True))
        root = self.post("My request", actor="owner")
        shared = self.post("The split is specified here", reply_to=root)
        first = self.file("First repair", root, shared)
        last = self.file("Last repair", shared)

        self.ship(40, first)
        self.assertEqual(self.release_rows()["items"], [])
        self.ship(41, last)
        notice, = self.release_rows()["items"]
        self.assert_grouped_release(notice, last, 41, [first, last])
        self.assertEqual(notice["wait"]["message_id"], shared)

    def test_an_old_ok_cannot_dismiss_newly_grouped_parts(self):
        self.committed(self.on(ships_in_releases=True))
        root = self.post("Earlier request", actor="owner")
        second_source = self.post("Independent request", actor="owner")
        third_source = self.post("Another independent request", actor="owner")
        older = self.file("Older item", third_source)
        first = self.file("First item", root)
        latest = self.file("Latest item", second_source)
        self.ship(39, older)
        self.ship(40, first)
        self.ship(41, latest)
        self.assertEqual([row["release"]["item"] for row in self.release_rows()["items"]], [latest, first, older])

        def link(source):
            self.committed(self.command("pipeline.source_add", {"sources": [{"message_id": source}]},
                                        {"workspace_id": "w1", "number": latest},
                                        {"item_revision": self.item(latest)["version"]}))

        link(root)
        group, standalone = self.release_rows()["items"]
        first_group = self.assert_grouped_release(group, latest, 41, [first, latest])
        self.rejected(self.acknowledge(latest, 41), "FOR_YOU_RELEASE_STALE")
        self.assertEqual(self.release_rows()["items"], [group, standalone])

        link(third_source)
        expanded, = self.release_rows()["items"]
        latest_group = self.assert_grouped_release(expanded, latest, 41, [older, first, latest])
        self.rejected(self.acknowledge(latest, 41, first_group), "FOR_YOU_RELEASE_STALE")
        self.assertEqual(self.release_rows()["items"], [expanded])
        self.assertTrue(self.committed(self.acknowledge(latest, 41, latest_group))["changed"])
        self.assertEqual(self.release_rows()["items"], [])

    def test_unreadable_common_source_does_not_group_visible_notices(self):
        self.committed(self.on(ships_in_releases=True))
        self.participation("other-reader", True)
        root = self.post("My report", actor="owner")
        private = self.post("Private advice", actor="other-reader", whisper=True, addressees=["agent-a"])
        second_source = self.post("An unrelated follow-up", actor="owner", reply_to=root)
        first = self.file("First repair", root, private, actor="agent-a")
        second = self.file("Separate repair", second_source, private, actor="agent-a")

        self.ship(40, first)
        notice, = self.release_rows()["items"]
        self.assertEqual(notice["release"], {"item": first, "number": 40, "title": "First repair"})
        self.ship(41, second)
        self.assertEqual([row["release"]["item"] for row in self.release_rows()["items"]], [second, first])
        self.committed(self.acknowledge(second, 41))
        self.assertEqual(self.release_rows()["items"], [notice])

    def test_verified_releases_are_named_once_and_acknowledged_per_reader_and_item(self):
        self.committed(self.on(ships_in_releases=True))
        root = self.post("My initial idea", actor="owner")
        ask = self.ask("One more question about the idea", root=root)
        draft = self.post("Draft the approach", reply_to=root)
        delivered = self.post("Implement the idea", reply_to=root)
        first = self.file("Implement it", draft, root)
        second = self.file("Follow through", delivered)
        deployment = self.ship(42, first, second)

        page = self.release_rows()
        self.assertEqual(page["count"], 1)
        released = {row["release"]["item"]: row for row in page["items"] if "release" in row}
        self.assertEqual(set(released), {first, second})
        first_row = released[first]
        self.assertEqual(first_row["release"], {"item": first, "number": 42, "title": "Implement it"})
        self.assertEqual(first_row["root_id"], root)
        self.assertEqual(first_row["wait"]["message_id"], root)
        self.assertEqual(first_row["wait"]["text"], "%d is live in Release 42" % first)
        self.assertEqual(released[second]["wait"]["message_id"], delivered)
        wait, = [row for row in page["items"] if "release" not in row]
        self.assertEqual(wait["wait"]["message_id"], ask)
        self.assertEqual(self.for_you(window=True)["items"], [wait])
        self.assertEqual(self.release_rows(exclude_root=root)["items"], [])
        self.assertEqual(self.release_rows("other-reader")["items"], [])

        self.rejected(self.acknowledge(first, 43), "FOR_YOU_RELEASE_STALE")
        self.rejected(self.acknowledge(first, 42, actor="other-reader"), "FOR_YOU_RELEASE_STALE")
        self.assertTrue(self.committed(self.acknowledge(first, 42))["changed"])
        self.assertFalse(self.committed(self.acknowledge(first, 42))["changed"])
        # The current operator refuses a second deployment of the same
        # item. Exercise a repeated item at the notice boundary in this DB.
        from aim_next.for_you_releases import queue_notices

        def replay(db):
            db.execute(
                "INSERT INTO releases(number,commit_sha,previous_sha,deployed_at,deployed_ms,items,"
                " measurements,source,evidence,recorded_ms) "
                "SELECT 43,?,commit_sha,deployed_at,deployed_ms,json_array(?),"
                " measurements,source,evidence,recorded_ms+1 FROM releases WHERE number=42",
                ("%040x" % 43, first))
            queue_notices(db, dict(deployment, release=43, items=[first]))
            return True

        self.store._operator_write(replay, "recorded", "fixture release notification replay")
        self.assertFalse(self.committed(self.acknowledge(first, 43))["changed"])
        self.assertEqual(self.release_rows()["items"], [released[second], wait])

    def test_release_notices_start_with_verified_deploy_and_require_an_existing_visible_source(self):
        self.committed(self.on(ships_in_releases=True))
        foreign_topic = self.conversation("personal", owner="other-reader")
        self.participation("other-reader", True)
        foreign = self.post("Written outside the release workspace", topic=foreign_topic, actor="other-reader")
        foreign_team = self.post("A shared report outside the release workspace", topic=foreign_topic, actor="other-reader")
        foreign_member = self.post("A member's external report", topic=foreign_topic, actor="other-reader")
        own = self.post("My idea", actor="owner")
        coauthored = self.post("My other idea", actor="owner")
        private = self.post("Private source", actor="other-reader", whisper=True, addressees=["agent-a"])
        before = self.file("Before rollout", own)
        backfilled = self.file("Backfill only", own)
        late = self.add("Filed after deployment", size="small")
        unrelated = self.add("Another outcome’s dossier", size="small", sources=[{"message_id": foreign}], actor="agent-a")
        # An indexed source from the filing agent's private message.
        hidden = self.add("Privately filed", size="small", sources=[{"message_id": private}], actor="agent-a")
        included = self.file("Verified", own)
        sequence = self.sql("SELECT seq FROM messages WHERE id=?", (own,))[0][0]
        self.committed(self.command("stack.aside", {"through": sequence}, target={"message_id": own},
                                    expected={"aside_revision": 0}))
        historical = datetime.now(timezone.utc) - timedelta(days=1)

        with patch("aim_next.for_you_releases.queue_notices"):
            self.ship(40, before)
        self.ship(41, backfilled, source="backfill")
        self.ship(42, late, deployed_at=historical)
        current = self.item(late)["version"]
        self.committed(self.command("pipeline.source_add", {"sources": [{"message_id": own}]},
                                    target={"workspace_id": "w1", "number": late},
                                    expected={"item_revision": current}))
        agent_root = self.post("Started and written by an agent")
        agent_only = self.file("No human source or opener", agent_root)
        agent_reply = self.post("A follow-up", reply_to=own)
        member_reply = self.post("A separate follow-up", reply_to=own)
        together = self.file("From both contributors", agent_reply, coauthored, foreign_team, actor="agent-a")
        from_member = self.file("A member contributes to another person's dossier", member_reply, foreign_member, actor="agent-a")
        self.ship(43, unrelated, hidden, included, agent_only, together, from_member)
        mine = {row["release"]["item"]: row for row in self.release_rows()["items"]}
        self.assertEqual(set(mine), {included, together})
        self.assertEqual(mine[together]["wait"]["message_id"], coauthored)
        other = self.release_rows("other-reader")
        self.assertEqual({row["release"]["item"] for row in other["items"]}, {unrelated, hidden, together, from_member})
        self.rejected(self.acknowledge(unrelated, 43), "FOR_YOU_RELEASE_STALE")
        self.assertEqual(self.store.view("other-reader", "pipeline",
                                         {"workspace_id": "w1"})["error"]["code"], "FORBIDDEN")
        outside = next(row for row in other["items"] if row["release"]["item"] == unrelated)
        self.assertEqual((outside["workspace_id"], outside["topic_id"], outside["root_id"]),
                         ("personal", foreign_topic, foreign))
        self.assertEqual(outside["release"], {"item": unrelated, "number": 43})
        self.assertNotIn("w1", str(outside))
        self.assertNotIn("Another outcome’s dossier", str(outside))
        personal = self.release_rows("other-reader", workspace_id="personal")
        self.assertEqual({row["release"]["item"] for row in personal["items"]}, {unrelated, together, from_member})
        self.assertEqual((personal["count"], personal["elsewhere"]), (0, 0))
        self.assertEqual(personal["elsewhere_releases"], 1)
        # The reader can still scope to a participated topic in the shipping
        # outcome, even without membership in the outcome itself.
        shipping = self.release_rows("other-reader", workspace_id="w1")
        self.assertEqual([row["release"]["item"] for row in shipping["items"]], [hidden])
        self.committed(self.acknowledge(unrelated, 43, actor="other-reader"))
        self.assertEqual({row["release"]["item"] for row in self.release_rows("other-reader")["items"]},
                         {hidden, together, from_member})
        self.assertIn(together, {row["release"]["item"] for row in self.release_rows()["items"]})
        self.participation("other-reader", False)
        self.assertEqual({row["release"]["item"] for row in self.release_rows("other-reader")["items"]},
                         {together, from_member})
        self.rejected(self.acknowledge(hidden, 43, actor="other-reader"), "FOR_YOU_RELEASE_STALE")

    def test_release_cursor_pages_through_rows_sharing_a_dossier_and_deploy_time(self):
        self.committed(self.on(ships_in_releases=True))
        root = self.post("Items with a common dossier", actor="owner")
        sources = [self.post("Distinct source %d" % i, actor="owner", reply_to=root) for i in range(7)]
        items = [self.file("Follow-up %d" % i, source) for i, source in enumerate(sources)]
        self.ship(42, *items)
        page = self.release_rows()
        self.assertEqual(page["count"], 0)
        tail = self.release_rows(cursor=page["next_cursor"])
        self.assertIsNone(tail["next_cursor"])
        self.assertEqual([row["release"]["item"] for row in page["items"] + tail["items"]], items[::-1])
        scoped = self.release_rows(workspace_id="w1")
        self.assertEqual(scoped["next_cursor"], page["next_cursor"])
        tail_scoped = self.release_rows(workspace_id="w1", cursor=scoped["next_cursor"])
        self.assertEqual((scoped["count"], scoped["elsewhere"]), (0, 0))
        self.assertEqual(tail_scoped["items"], tail["items"])

        another_topic = self.conversation("w2")
        outside = self.post("A source elsewhere", topic=another_topic, actor="owner")
        shared = self.file("Sources in both outcomes", outside, root)
        self.ship(43, shared)
        local = self.release_rows(workspace_id="w1")
        notice = local["items"][0]
        self.assertEqual(notice["release"], {"item": shared, "number": 43, "title": "Sources in both outcomes"})
        self.assertEqual((notice["workspace_id"], notice["topic_id"], notice["root_id"]), ("w2", another_topic, outside))
        outside_scope = self.release_rows(workspace_id="w2")
        self.assertEqual((outside_scope["items"], outside_scope["elsewhere_releases"]), ([], 8))

        # The caller can still offer Everywhere when the only newer activity
        # is a release notice filed in another outcome.
        self.conversation("empty-outcome")
        empty = self.release_rows(workspace_id="empty-outcome")
        self.assertEqual((empty["count"], empty["elsewhere"], empty["items"]), (0, 0, []))
        self.assertEqual(empty["elsewhere_releases"], 8)
        for index in range(6):
            self.ask("A newer outside question %d" % index, topic=another_topic)
        release_only = self.release_rows(exclude_workspace_id="w1", release_only=True)
        self.assertEqual((release_only["count"], release_only["items"], release_only["next_cursor"]),
                         (0, [], None))
        outside_source = self.release_rows(exclude_workspace_id="w2", release_only=True)
        self.assertEqual(outside_source["items"][0], notice)
        invalid = self.store.view("owner", "for_you", {"release_only": True})
        self.assertEqual(invalid["error"]["code"], "INVALID_ARGUMENT")
        without_outside = self.release_rows(workspace_id="empty-outcome", exclude_root=outside)
        self.assertEqual(without_outside["elsewhere_releases"], 7)
        self.assertNotIn("elsewhere_releases", self.for_you(workspace_id="empty-outcome"))
        self.assertNotIn("elsewhere_releases", self.release_rows())
        self.assertTrue(self.committed(self.acknowledge(shared, 43))["changed"])
        self.assertEqual(self.release_rows(workspace_id="empty-outcome")["elsewhere_releases"], 7)

    def test_release_notice_read_cost_does_not_follow_acknowledged_history(self):
        self.committed(self.on(ships_in_releases=True))
        root = self.post("Follow-ups to my report", actor="owner")
        active = self.file("Leave this release visible", root)
        self.ship(40, active)
        before, small = self.measured_read(window=True, releases=True)
        for release in range(41, 77):
            source = self.post("A separate completed follow-up", actor="owner", reply_to=root)
            item = self.file("Another completed follow-up", source)
            self.ship(release, item)
            self.committed(self.acknowledge(item, release))
        after, large = self.measured_read(window=True, releases=True)
        self.assertEqual(after, before)
        self.assertLessEqual(large, small + 20, (small, large))

    def test_release_notices_keep_the_shipping_scope_and_read_old_pending_keys(self):
        from aim_next.for_you_releases import _prefix

        self.committed(self.on(ships_in_releases=True))
        topic = self.conversation("source-outcome")
        root = self.post("A note from a different outcome", topic=topic, actor="owner")
        distinct = self.post("A separate request in the same outcome", topic=topic, actor="owner")
        current = self.file("Current notice", root)
        legacy = self.file("Earlier notice", distinct)
        self.ship(42, current, legacy)
        self.sql("UPDATE metadata SET value=json_remove(value,'$[3]') WHERE key=?", (_prefix("owner") + str(legacy),))
        scoped = self.release_rows(workspace_id="w1")
        self.assertEqual([row["release"]["title"] for row in scoped["items"]], ["Earlier notice", "Current notice"])

        included = self.release_rows(workspace_ids=["other", "w1"])
        self.assertEqual(included["items"], scoped["items"])
        self.assertEqual((included["count"], included["counts"]), (0, {"other": 0, "w1": 0}))
        outside = self.release_rows(workspace_ids=["source-outcome"], release_only=True)
        self.assertEqual((outside["items"], outside["elsewhere_releases"], outside["counts"]),
                         ([], 2, {"source-outcome": 0}))

        self.committed(self.on(ships_in_releases=False))
        recorded, = self.release_rows(workspace_id="w1")["items"]
        self.assertEqual(recorded["release"], {"item": current, "number": 42, "title": "Current notice"})
        inherited, = self.release_rows(workspace_id="source-outcome")["items"]
        self.assertEqual(inherited["release"], {"item": legacy, "number": 42})
        self.assertTrue(self.committed(self.acknowledge(legacy, 42))["changed"])

    def test_grouped_notices_use_the_shipping_scope_with_legacy_pending_keys(self):
        from aim_next.for_you_releases import _prefix

        self.committed(self.on(ships_in_releases=True))
        topic = self.conversation("split-source")
        root = self.post("A request in another outcome", topic=topic, actor="owner")
        first = self.file("First repair", root)
        last = self.file("Last repair", root)
        self.ship(41, first)
        self.sql("UPDATE metadata SET value=json_remove(value,'$[3]') WHERE key=?",
                 (_prefix("owner") + str(first),))
        self.assertEqual(self.release_rows(workspace_id="w1")["items"], [])
        self.ship(42, last)

        notice, = self.release_rows(workspace_id="w1")["items"]
        group = self.assert_grouped_release(notice, last, 42, [first, last])
        self.assertEqual((notice["topic_id"], notice["workspace_id"], notice["root_id"]),
                         (topic, "split-source", root))
        source = self.release_rows(workspace_id="split-source")
        self.assertEqual((source["items"], source["elsewhere_releases"]), ([], 1))
        self.assertEqual(self.release_rows(exclude_workspace_id="split-source")["items"], [notice])
        self.assertTrue(self.committed(self.acknowledge(last, 42, group))["changed"])
        self.assertFalse(self.committed(self.acknowledge(first, 41))["changed"])
        self.assertEqual(self.release_rows(workspace_id="split-source")["elsewhere_releases"], 0)

    def test_grouped_notices_do_not_show_titles_to_a_source_only_reader(self):
        self.committed(self.on(ships_in_releases=True))
        topic = self.conversation("split-source", owner="other-reader")
        root = self.post("My report from another outcome", topic=topic, actor="other-reader")
        first = self.file("Private pipeline title", root, actor="agent-a")
        last = self.file("Another private title", root, actor="agent-a")
        self.ship(41, first)
        self.assertEqual(self.release_rows("other-reader", workspace_id="split-source")["items"], [])
        self.ship(42, last)

        notice, = self.release_rows("other-reader", workspace_id="split-source")["items"]
        self.assertEqual(notice["wait"]["text"], "Live: items %d–%d" % (first, last))
        self.assert_grouped_release(notice, last, 42, [first, last])
        self.assertNotIn("Private pipeline title", str(notice))
        self.assertEqual(self.release_rows("other-reader", workspace_id="w1")["items"], [])
