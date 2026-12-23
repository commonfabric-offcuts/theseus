from __future__ import annotations

import json
import sqlite3
from unittest.mock import patch

import test_blocking_asks
import test_for_you_721
import test_wiki_deadline_notices_1155 as deadlines
import test_wiki_data_subjects_1001
from aim_next import message_edit, owner_signal
from reader_fixture import ReaderCase


class UnfollowHandover(ReaderCase):
    def setUp(self):
        super().setUp()
        self.sql("INSERT INTO workspace_members VALUES ('w1','other-reader')")
        self.committed(self.command("dossier_wake.set", {"enabled": True}, {"workspace_id": "w1"}))

    def view(self, name, actor="owner", **args):
        value = self.store.view(actor, name, args)
        self.assertNotIn("error", value, value)
        return value

    def set_choice(self, revision, unfollowed=True, **args):
        return self.command("outcome.unfollow_set", dict(args, unfollowed=unfollowed),
                            {"workspace_id": "w1"}, {"unfollow_revision": revision})

    def post(self, by="other-reader", intent="ask", recipients=("owner",), **extra):
        args = dict(body="Who is checking this?", addressees=list(recipients), intent=intent, **extra)
        if args.get("whisper"):
            args.pop("intent")
        if by.startswith("agent-") and intent == "ask":
            args["ask_wait"] = {"root_id": None, "cover_revision": 0, "questions": [
                {"actor_id": actor, "text": args["body"], "options": [], "default": None,
                 "reason": "Open question."} for actor in recipients]}
        return self.committed(self.command("message.post", args, {"topic_id": "t1"}, actor=by))["message_id"]

    def pending(self, actor):
        return [r[0] for r in self.sql("SELECT d.message_id FROM deliveries d JOIN delivery_groups g ON g.id=d.group_id "
                                       "WHERE d.recipient_id=? AND d.state='pending' AND g.active=1 ORDER BY d.seq", (actor,))]

    def preview(self):
        return self.view("unfollow_preview", workspace_id="w1")

    def test_preview_fence_and_remembered_choices(self):
        preview = self.preview()
        self.assertEqual({a["id"] for a in preview["agents"]}, {"agent-a", "agent-b"})
        self.assertEqual(preview["coordinator_id"], "agent-a")
        self.assertIsNone(preview["stand_in"])
        self.assertIsNone(preview["last_stand_in"])
        self.assertEqual(preview["waiting_count"], 0)
        self.rejected(self.store.view("outsider", "unfollow_preview", {"workspace_id": "w1"}), "FORBIDDEN")
        for invalid in ("other-reader", "outsider", "missing"):
            self.rejected(self.set_choice(0, stand_in=invalid), "INVALID_RECIPIENT")
        self.committed(self.set_choice(0, stand_in="agent-b"))
        self.assertFalse(self.committed(self.set_choice(1))["changed"])
        self.assertFalse(self.committed(self.set_choice(1, stand_in="agent-b"))["changed"])
        self.rejected(self.set_choice(0, stand_in="agent-a"), "REVISION_CONFLICT")
        self.assertEqual(self.preview()["stand_in"], "agent-b")
        self.assertEqual(self.view("unfollowed_outcomes")["stand_ins"], {"w1": "agent-b"})
        self.assertEqual(self.view("unfollowed_outcomes", "other-reader")["stand_ins"], {})
        self.committed(self.set_choice(1, False))
        self.assertEqual(self.view("unfollowed_outcomes")["stand_ins"], {})
        self.assertEqual(self.preview()["last_stand_in"], "agent-b")
        self.assertIsNone(self.preview()["stand_in"])

    def test_preview_and_each_change_hand_over_only_waiting_questions(self):
        asks = [self.post(), self.post()]
        self.post(intent="tell")
        self.post(intent="tell", whisper=True)
        self.assertEqual(self.preview()["waiting_count"], 2)
        self.assertFalse(self.pending("agent-b"))
        self.committed(self.set_choice(0, stand_in="agent-b"))
        self.assertEqual(self.pending("agent-b"), asks)
        self.assertEqual(self.preview()["waiting_count"], 2)
        self.committed(self.set_choice(1, stand_in="agent-a"))
        for ask in asks:
            self.assertEqual(self.pending("agent-a").count(ask), 1)
        self.assertEqual(self.preview()["last_stand_in"], "agent-a")
        self.committed(self.command("message.post", {"body": "I will look.", "reply_to": asks[0],
            "reply_without_quote": "A fixture."}, {"topic_id": "t1"}, actor="agent-b"))
        self.assertEqual(self.preview()["waiting_count"], 2)
        self.committed(self.command("message.post", {"body": "Yes.", "reply_to": asks[0]}, {"topic_id": "t1"}))
        self.assertEqual(self.preview()["waiting_count"], 1)

    def test_send_after_dossier_filter_and_direct_reads_survive(self):
        self.committed(self.set_choice(0, stand_in="agent-b"))
        ask = self.post(by="agent-a")
        mention = self.post(intent="tell")
        whisper = self.post(intent="tell", whisper=True)
        self.assertEqual(self.pending("agent-b"), [ask, mention])
        self.assertNotIn(whisper, self.pending("agent-b"))
        attention = self.view("attention")
        for field in ("unread", "addressed", "waiting_on_me", "latest_waiting", "latest_addressed", "blocking"):
            self.assertFalse(attention[field], field)
        self.assertEqual(self.view("for_you")["count"], 0)
        outcome = self.view("workspaces")["items"][0]
        self.assertEqual(outcome["uncovered_waiting"], 0)
        self.assertGreater(outcome["unread"], 0)
        # Direct rows retain their named deliveries. The quiet rail uses
        # uncovered_waiting, and global attention above stays suppressed.
        self.assertEqual((outcome["addressed"], outcome["needs_you"]), (3, 1))
        refreshed = self.view("workspace_counts", workspace_ids=["w1"])["items"][0]
        self.assertEqual((refreshed["addressed"], refreshed["needs_you"], refreshed["uncovered_waiting"]), (3, 1, 0))
        self.assertIsNotNone(self.view("topic_unread", topic_id="t1")["oldest_unread"])
        self.assertEqual(self.preview()["waiting_count"], 1)
        self.committed(self.set_choice(1, False))
        self.assertEqual(self.view("attention")["addressed"], 3)
        self.assertEqual(self.view("attention")["waiting_on_me"], 1)
        self.assertEqual(self.view("for_you")["count"], 1)

    def test_author_disqualified_coordinator_fallback_and_one_uncovered_ask(self):
        self.committed(self.set_choice(0))
        covered = self.post()
        self.assertIn(covered, self.pending("agent-a"))
        exposed = self.post(by="agent-a")
        for _ in range(6):
            self.post(intent="tell")
        attention = self.view("attention", workspace_id="w1")
        self.assertEqual((attention["unread"], attention["addressed"]), (1, 1))
        self.assertEqual([r["message_id"] for r in attention["latest_addressed"]], [exposed])
        self.assertEqual(attention["latest_waiting"][0]["ask"]["message_id"], exposed)
        self.assertEqual(attention["waiting_outcomes"], {"count": 1, "here": True})
        self.assertEqual(self.view("for_you")["count"], 1)
        self.assertEqual(self.view("workspaces")["items"][0]["uncovered_waiting"], 1)
        self.assertEqual(self.view("workspace_counts", workspace_ids=["w1"])["items"][0]["uncovered_waiting"], 1)
        self.committed(self.set_choice(1, stand_in="agent-b"))
        self.assertIn(exposed, self.pending("agent-b"))
        self.assertEqual(self.view("attention")["waiting_on_me"], 0)
        self.assertEqual(self.view("for_you")["count"], 0)
        self.sql("UPDATE actors SET enabled=0 WHERE id='agent-b'")
        self.assertEqual(self.view("for_you")["count"], 1)
        self.assertEqual(self.view("workspace_counts", workspace_ids=["w1"])["items"][0]["uncovered_waiting"], 1)

    def member(self, agent, present):
        version = self.sql("SELECT version FROM workspaces WHERE id='w1'")[0][0]
        self.committed(self.command("workspace.member_set", {"actor_id": agent, "present": present},
                                    {"workspace_id": "w1"}, {"workspace_revision": version}))

    def test_losing_the_stand_in_restores_new_and_handed_over_questions(self):
        old = self.post()
        self.committed(self.set_choice(0, stand_in="agent-b"))
        new = self.post()
        self.assertEqual(self.pending("agent-b"), [old, new])
        self.assertFalse({old, new}.intersection(self.pending("agent-a")))
        self.assertEqual(self.view("attention")["addressed"], 0)
        self.assertEqual(self.view("for_you")["count"], 0)
        self.member("agent-b", False)
        self.assertEqual(self.pending("agent-b"), [])
        self.assertEqual(self.preview()["waiting_count"], 2)
        self.assertEqual(self.preview()["coordinator_id"], "agent-a")
        # Future Asks have a coordinator delivery. Neither earlier Ask does.
        later = self.post()
        self.assertIn(later, self.pending("agent-a"))
        for present in (False, True):
            if present:
                self.member("agent-b", True)
            with self.subTest(stand_in_back_on_team=present):
                attention = self.view("attention", workspace_id="w1")
                self.assertEqual((attention["unread"], attention["addressed"], attention["waiting_on_me"]), (2, 2, 1))
                self.assertEqual([item["message_id"] for item in attention["latest_addressed"]], [new, old])
                self.assertEqual(self.view("for_you")["count"], 2)
                self.assertEqual(self.view("workspaces")["items"][0]["uncovered_waiting"], 2)
                self.assertEqual(self.view("workspace_counts", workspace_ids=["w1"])["items"][0]["uncovered_waiting"], 2)
        self.committed(self.set_choice(1, stand_in="agent-a"))
        for ask in (old, new, later):
            self.assertEqual(self.pending("agent-a").count(ask), 1)
        self.assertEqual(self.view("attention")["addressed"], 0)
        self.assertEqual(self.view("for_you")["count"], 0)

    def test_an_acknowledged_current_delivery_still_covers_its_open_ask(self):
        self.committed(self.set_choice(0, stand_in="agent-b"))
        ask = self.post()
        delivery = self.sql("SELECT id FROM deliveries WHERE message_id=? AND recipient_id='agent-b'", (ask,))[0][0]
        self.committed(self.command("delivery.ack", target={"delivery_id": delivery}, actor="agent-b"))
        self.assertEqual(self.preview()["waiting_count"], 1)
        self.assertEqual(self.view("attention")["waiting_on_me"], 0)
        self.assertEqual(self.view("for_you")["count"], 0)
        self.assertEqual(self.view("workspaces")["items"][0]["uncovered_waiting"], 0)

    def test_moving_an_ask_out_of_an_agents_subscription_cannot_hide_it(self):
        self.committed(self.command("dossier_wake.set", {"enabled": False}, {"workspace_id": "w1"}))
        self.committed(self.set_choice(0))
        ask = self.post()
        self.assertIn(ask, self.pending("agent-a"))
        self.assertEqual(self.view("for_you")["count"], 0)
        self.committed(self.command("opening.save", {
            "workspace_id": "w1", "topic_id": "destination", "title": "Destination",
            "participants": [], "body": "", "attachments": [],
        }, {"opening_id": "move-opening"}, {"opening_revision": 0}))
        self.committed(self.command("opening.publish", target={"opening_id": "move-opening"},
                                    expected={"opening_revision": 1}))
        self.committed(self.command("stack.move", {"topic_id": "destination"},
                                    {"message_id": ask}, {"source_topic_id": "t1", "move_revision": 0}))
        self.assertNotIn(ask, self.pending("agent-a"))
        self.assertEqual(self.preview()["waiting_count"], 1)
        self.assertEqual(self.view("for_you")["count"], 1)
        self.assertEqual(self.view("attention")["latest_addressed"][0]["message_id"], ask)

        # Returning to the original subscription cannot turn the canceled
        # copy into a real acknowledgment.
        self.committed(self.command("stack.move", {"topic_id": "t1"}, {"message_id": ask},
                                    {"source_topic_id": "destination", "move_revision": 1}))
        self.assertNotIn(ask, self.pending("agent-a"))
        self.assertEqual(self.view("for_you")["count"], 1)
        self.assertEqual(self.view("attention")["latest_addressed"][0]["message_id"], ask)

    def test_omitting_the_directly_addressed_coordinator_keeps_the_readers_ask_visible(self):
        self.committed(self.set_choice(0))
        ask = self.post(recipients=("owner", "agent-a"))
        self.assertIn(ask, self.pending("agent-a"))
        self.assertEqual(self.view("for_you")["count"], 0)
        self.committed(self.command("stack.move", {"new_topic": {"title": "Trip", "followers": []}},
                                    {"message_id": ask}, {"source_topic_id": "t1", "move_revision": 0}))
        self.assertNotIn(ask, self.pending("agent-a"))
        self.assertEqual(self.preview()["waiting_count"], 1)
        self.assertEqual(self.view("for_you")["count"], 1)
        self.assertEqual(self.view("attention")["latest_addressed"][0]["message_id"], ask)

    def test_newly_eligible_coordinator_does_not_hide_an_undelivered_ask(self):
        self.sql("UPDATE actors SET enabled=0 WHERE id='agent-a'")
        self.committed(self.set_choice(0))
        ask = self.post()
        self.assertEqual(self.view("for_you")["count"], 1)
        self.sql("UPDATE actors SET enabled=1 WHERE id='agent-a'")
        self.assertNotIn(ask, self.pending("agent-a"))
        self.assertEqual(self.view("for_you")["count"], 1)
        self.assertEqual(self.view("attention")["latest_addressed"][0]["message_id"], ask)

    def test_signal_rechecks_old_notices_and_keeps_only_uncovered_asks(self):
        with patch.object(owner_signal, "_configured_senders", return_value={"owner": True}):
            old = self.post()
            self.committed(self.set_choice(0))
            self.post()
            self.post(intent="tell")
            uncovered = self.post(by="agent-a")
        ids = [json.loads(v)["id"] for v, in self.sql("SELECT value FROM metadata WHERE key LIKE 'owner_signal.notice.%'")]
        self.assertEqual(set(ids), {"ask:" + ask + ":owner" for ask in (old, uncovered)})
        with sqlite3.connect(self.path) as db:
            db.row_factory = sqlite3.Row
            message_edit.register(db)
            notices = owner_signal._visible_notices(db, ids, lambda *_: True, 0, "owner")
            self.assertEqual([row["message_id"] for row in notices], [uncovered])

    def test_an_old_ack_cannot_consume_a_fresh_handover(self):
        self.committed(self.command("dossier_wake.set", {"enabled": False}, {"workspace_id": "w1"}))
        ask = self.post()
        query = "SELECT id FROM deliveries WHERE message_id=? AND recipient_id='agent-a'"
        old = self.sql(query, (ask,))[0][0]
        self.committed(self.command("delivery.ack", target={"delivery_id": old}, actor="agent-a"))
        self.committed(self.set_choice(0))
        self.assertNotEqual(self.sql(query, (ask,))[0][0], old)
        self.rejected(self.command("delivery.ack", target={"delivery_id": old}, actor="agent-a"), "FORBIDDEN")
        self.assertEqual(self.pending("agent-a").count(ask), 1)

    def test_no_agent_hides_ordinary_activity_but_keeps_questions(self):
        self.sql("UPDATE actors SET enabled=0 WHERE kind='agent'")
        self.assertEqual(self.preview()["agents"], [])
        self.committed(self.set_choice(0))
        self.post(intent="tell")
        ask = self.post()
        self.assertEqual(self.view("for_you")["count"], 1)
        self.assertEqual(self.view("attention")["latest_addressed"][0]["message_id"], ask)
        self.assertEqual(self.view("workspaces")["items"][0]["uncovered_waiting"], 1)

    def test_a_failed_handover_rolls_back_every_delivery_and_the_preference(self):
        self.post()
        self.post()
        with patch("aim_next.unfollow.HANDOVER_LIMIT", 1, create=True):
            self.rejected(self.set_choice(0, stand_in="agent-b"), "TOO_MANY_QUESTIONS")
        self.assertEqual(self.pending("agent-b"), [])
        self.assertEqual(self.preview()["unfollow_revision"], 0)

    def test_unfollow_filters_checking_and_does_not_clear_it(self):
        ask = self.post(by="agent-a")
        self.committed(self.command("for_you.check", target={"ask_id": ask}))
        self.assertEqual(self.view("for_you")["checking_count"], 1)
        self.committed(self.set_choice(0, stand_in="agent-b"))
        self.assertEqual(self.view("for_you")["checking_count"], 0)
        self.committed(self.set_choice(1, False))
        self.assertEqual(self.view("for_you")["checking_count"], 1)

    def test_inactive_subscription_moves_once_without_stale_pending_counts(self):
        self.committed(self.command("dossier_wake.set", {"enabled": False}, {"workspace_id": "w1"}))
        ask = self.post()
        query = "SELECT group_id FROM deliveries WHERE message_id=? AND recipient_id='agent-a'"
        group = self.sql(query, (ask,))[0][0]
        self.participation("agent-a", False)
        self.assertNotIn(ask, self.pending("agent-a"))
        self.committed(self.set_choice(0))
        self.assertIn(ask, self.pending("agent-a"))
        self.assertNotEqual(self.sql(query, (ask,))[0][0], group)
        self.assertEqual(self.sql("SELECT pending_count,first_pending_seq FROM delivery_groups WHERE id=?", (group,)),
                         self.sql("SELECT count(*),min(seq) FROM deliveries WHERE group_id=? AND state='pending'", (group,)))
        self.assertEqual(self.sql("SELECT pending_count FROM recipient_schedule WHERE recipient_id='agent-a'")[0][0],
                         len(self.pending("agent-a")))

    def test_stand_in_cannot_receive_its_own_asks_before_or_after_unfollow(self):
        self.participation("agent-b", True)
        before = self.post(by="agent-b")
        self.committed(self.set_choice(0, stand_in="agent-b"))
        after = self.post(by="agent-b")
        for ask in (before, after):
            self.assertNotIn(ask, self.pending("agent-b"))
            self.assertEqual(self.pending("agent-a").count(ask), 1)
        self.assertNotIn("agent-a", {a["id"] for a in self.view("unfollow_preview", "agent-a",
                                                               workspace_id="w1")["agents"]})
        self.assertEqual(self.view("attention")["addressed"], 0)

    on = test_for_you_721.ForYouCase.on
    ship = test_for_you_721.ForYouCase.ship
    add = test_for_you_721.ForYouCase.add
    place = deadlines.WikiDeadlineNotices.place
    create_fact = deadlines.WikiDeadlineNotices.create_fact
    for_you = deadlines.WikiDeadlineNotices.for_you

    def test_release_and_deadline_notices_are_filtered_before_paging(self):
        self.committed(self.on(ships_in_releases=True))
        item = self.add("Shipped", size="small", sources=[{"message_id": self.opening["id"]}])
        self.ship(42, item)
        wiki = self.committed(self.command("wiki.create", {"name": "Reference", "purpose": "learns"},
                                           {"topic_id": "t1"}))["wiki_id"]
        self.page = self.committed(self.command("knowledge.page_create", {"name": "Harbor", "kind": "Project"},
                                                {"topic_id": "t1"}))["page_id"]
        self.sql("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,?)", (wiki, self.page, 2))
        self.place(self.create_fact(), deadlines.TODAY + 12 * deadlines.DAY_MS)
        page = self.for_you()
        self.assertEqual(page["wiki_deadline_count"], 1)
        self.assertEqual([row["release"]["item"] for row in page["items"] if "release" in row], [item])
        self.committed(self.set_choice(0))
        quiet = self.for_you()
        self.assertEqual(quiet["items"], [])
        self.assertEqual(quiet["wiki_deadline_count"], 0)
        self.assertNotIn("wiki_deadline_refresh_in_ms", quiet)
        self.assertEqual(self.for_you(release_only=True, wiki_deadlines=False)["items"], [])
        self.committed(self.set_choice(1, False))
        self.assertEqual(self.for_you()["items"], page["items"])

    def test_daily_reminder_only_lists_uncovered_asks(self):
        from contextlib import closing
        from aim_next import owner_wait_notices, store
        self.post()
        uncovered = self.post(by="agent-a")
        self.committed(self.set_choice(0))
        with closing(store._connect(self.path)[0]) as db:
            waits = owner_wait_notices._old_waits(self.store, db, "owner", "w1", 2**62)
            self.assertEqual([message for _, _, message, _ in waits], [uncovered])


class UnfollowBlocking(test_blocking_asks.BlockingCase):
    def test_global_blockers_follow_the_same_author_exception(self):
        self.topic("t2")
        piece = self.committed(self.start(topic="t2"))["piece_id"]
        held = self.asked(topic="t2", blocks={"kind": "piece", "ref": piece},
                          ask_wait={"root_id": None, "cover_revision": 0, "questions": [{
                              "actor_id": "owner", "text": "Shall I restart it?", "options": [],
                              "default": None, "reason": "A question about this piece."}]})
        self.committed(self.command("outcome.unfollow_set", {"unfollowed": True},
                                    {"workspace_id": "w1"}, {"unfollow_revision": 0}))
        self.assertEqual([x["message_id"] for x in self.store.view("owner", "attention", {})["blocking"]], [held])
        self.committed(self.command("outcome.unfollow_set", {"unfollowed": True, "stand_in": "agent-b"},
                                    {"workspace_id": "w1"}, {"unfollow_revision": 1}))
        self.assertEqual(self.store.view("owner", "attention", {})["blocking"], [])


class UnfollowAnswers(ReaderCase):
    post = test_wiki_data_subjects_1001.DataSubjectCase.post
    attach_file = test_wiki_data_subjects_1001.DataSubjectCase.attach_file

    def test_discussion_answer_stays_in_its_topic_but_leaves_both_global_pages(self):
        self.attach_file("survey-file")
        question = self.committed(self.command("message.post", {
            "body": "What size is the file?", "subjects": [{"kind": "file", "ref": "survey-file"}],
        }, {"topic_id": "t1"}))["message_id"]
        reply = self.committed(self.post(parent=question, actor="agent-a"))["message_id"]

        def answers(**args):
            return self.store.view("owner", "for_you", {"window": True, **args})["answers"]

        self.assertEqual([a["message_id"] for a in answers()], [reply])
        self.committed(self.command("outcome.unfollow_set", {"unfollowed": True},
                                    {"workspace_id": "w1"}, {"unfollow_revision": 0}))
        self.assertEqual(answers(), [])
        self.assertEqual(answers(answer_cursor=2**62), [])
        self.assertEqual(self.store.view("owner", "topic_opening", {"topic_id": "t1"})["feed"]["counts"]["answer_count"], 1)
        self.committed(self.command("outcome.unfollow_set", {"unfollowed": False},
                                    {"workspace_id": "w1"}, {"unfollow_revision": 1}))
        self.assertEqual([a["message_id"] for a in answers()], [reply])
