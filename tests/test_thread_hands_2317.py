from __future__ import annotations

"""A thread changes hands independently of the rest of its topic."""

from unittest.mock import patch

from aim_next import Store
import test_conversation
import test_hosted_schedule
import test_stacks


QUIET = 20 * 60 * 1000


class Hands:
    def state(self, root, kind, reason, message, *, topic="t1", **also):
        expected = dict(hands=kind, reason=reason, message_id=message, **also)
        for view in ("topic_open_dossiers", "topic_dossiers", "topic_opening"):
            answer = self.store.view("owner", view, {"topic_id": topic})
            self.assertNotIn("error", answer, answer)
            rows = answer["items"] if view == "topic_open_dossiers" else answer.get("feed", answer)["dossiers"]
            item = next(row for row in rows if row["root_id"] == root)
            self.assertEqual({k: item[k] for k in expected}, expected, view)


class ThreadHands(Hands, test_stacks.StackCase):
    def through(self, message):
        seq, = self.sql("SELECT seq FROM messages WHERE id=?", (message,))[0]
        self.committed(self.command("topic.read_through", {"seq": seq}, target={"topic_id": "t1"}))

    def test_answer_is_public_in_this_thread_and_reading_is_enough(self):
        mine = self.post(actor="owner")
        other = self.post("Something else", addressees=["owner"], intent="tell")
        self.state(other, "none", None, None)
        self.state(mine, "theirs", None, mine, sign="received", who=None, agent_count=0)
        self.participation("other-reader", True)
        self.post("Between us", actor="other-reader", reply_to=mine, addressees=["agent-a"], whisper=True)
        self.state(mine, "theirs", None, mine)
        self.post("Progress", reply_to=mine)
        last = self.post("Done", reply_to=mine)
        self.state(mine, "yours", "unread_answer", last)
        other_device = Store(self.path, "test-instance", expected_binding=self.binding)
        self.through(last)
        self.store = other_device
        self.state(mine, "answered", None, last)
        again = self.post("One more", actor="owner", reply_to=mine)
        self.post("Another topic update", reply_to=other, addressees=["owner"], intent="tell")
        self.state(mine, "theirs", None, again)

    def test_unread_answer_outranks_quiet_on_a_later_followup(self):
        mine = self.post(actor="owner")
        answer = self.post("The first part", reply_to=mine)
        followup = self.post("Another point", actor="owner", reply_to=mine)
        with patch("aim_next.delivery._now_ms", return_value=4000000000000):
            self.state(mine, "yours", "unread_answer", answer)
            self.through(answer)
            self.state(mine, "yours", "no_answer", followup)

    def test_private_agent_reply_cannot_settle_a_public_wait(self):
        mine = self.post(actor="owner")
        private = self.post("Between us", actor="owner", reply_to=mine, addressees=["agent-a"], whisper=True)
        self.post("Privately", reply_to=private, addressees=["owner"], whisper=True)
        self.state(mine, "theirs", None, private, sign="received")

    def test_the_unread_answer_can_be_older_than_the_preview(self):
        mine = self.post(actor="owner")
        answer = self.post("Earlier answer", reply_to=mine)
        for n in range(9):
            latest = self.post(f"Follow-up {n}", actor="owner", reply_to=mine)
        self.state(mine, "yours", "unread_answer", answer)
        self.through(answer)
        self.state(mine, "theirs", None, latest, sign="received")

    def test_an_ack_on_the_previous_message_does_not_claim_a_followup(self):
        mine = self.post(actor="owner")
        latest = self.post("Further question", actor="owner", reply_to=mine)
        did, = self.sql("SELECT id FROM deliveries WHERE message_id=? AND recipient_id='agent-a'", (mine,))[0]
        self.committed(self.command("delivery.ack", target={"delivery_id": did}, actor="agent-a"))
        self.state(mine, "theirs", None, latest, sign="received", who=None, agent_count=0)

    def test_a_withdrawn_ask_is_not_an_answer(self):
        mine = self.post(actor="owner")
        answer = self.post("Withdraw this?", reply_to=mine, addressees=["owner"], intent="ask")
        self.committed(self.command("message.withdraw", target={"message_id": answer}, actor="agent-a"))
        self.state(mine, "theirs", None, mine)

    def test_agent_only_ask_has_no_human_author_in_this_thread(self):
        ask = self.post("Can we ship?", addressees=["owner"], intent="ask")
        sent, = self.sql("SELECT sent_ms FROM messages WHERE id=?", (ask,))[0]
        self.state(ask, "yours", "ask", ask, who="agent-a", agent_count=1, since=sent, sign=None)
        self.through(ask)
        self.state(ask, "yours", "ask", ask)
        reply = self.post("Yes, ship it.", actor="owner", reply_to=ask)
        self.state(ask, "theirs", None, reply)

    def test_only_an_open_ask_for_me_changes_a_thread_i_never_wrote_in(self):
        self.participation("other-reader", True)
        root = self.post("A report", addressees=["owner"], intent="tell")
        self.state(root, "none", None, None)
        self.through(root)
        self.state(root, "none", None, None)
        self.post("Ready?", reply_to=root, addressees=["other-reader"], intent="ask")
        self.state(root, "none", None, None)
        ask = self.post("Can you check?", reply_to=root, addressees=["owner"], intent="ask")
        self.state(root, "yours", "ask", ask)
        self.committed(self.command("message.withdraw", target={"message_id": ask}, actor="agent-a"))
        self.state(root, "none", None, None)

    def test_joined_asks_keep_the_oldest_open_question_for_a_new_reader(self):
        self.participation("other-reader", True)
        first = self.post("Which date?", actor="other-reader", addressees=["owner"], intent="ask")
        second = self.post("Which time?", addressees=["owner"], intent="ask")
        self.committed(self.join(first, second))
        self.state(second, "yours", "ask", first, who=None, agent_count=0)
        self.committed(self.command("message.withdraw", target={"message_id": first}, actor="other-reader"))
        self.state(second, "yours", "ask", second, who="agent-a", agent_count=1)

    def test_open_ask_beats_an_unread_answer_and_a_quiet_thread(self):
        mine = self.post(actor="owner")
        first = self.post("One?", reply_to=mine, addressees=["owner"], intent="ask")
        self.state(mine, "yours", "ask", first)
        ask = self.post("Two?", reply_to=mine, addressees=["owner"], intent="ask")
        self.assertEqual(self.sql("SELECT active FROM ask_cover_links WHERE ask_id=?", (first,)), [(0,)])
        self.post("An update", reply_to=mine)
        with patch("aim_next.delivery._now_ms", return_value=4000000000000):
            self.state(mine, "yours", "ask", ask)

    def test_delivery_has_no_agent_and_only_this_message_can_reset_the_timer(self):
        mine = self.post(actor="owner")
        sent, = self.sql("SELECT sent_ms FROM messages WHERE id=?", (mine,))[0]
        with patch("aim_next.delivery._now_ms", return_value=sent + QUIET - 1):
            self.state(mine, "theirs", None, mine, sign="received", since=sent, who=None)
        with patch("aim_next.delivery._now_ms", return_value=sent + QUIET):
            self.state(mine, "yours", "no_answer", mine, sign="no_answer_yet")

    def test_a_public_reply_to_another_reader_stays_in_its_own_thread(self):
        mine = self.post(actor="owner")
        other = self.post("A different thread")
        answer = self.post("Separate answer", reply_to=other, addressees=["owner"], intent="tell")
        self.state(mine, "theirs", None, mine, sign="received")
        self.committed(self.join(other, mine))
        self.state(mine, "yours", "unread_answer", answer)
        self.committed(self.join(other, None, revision=1))
        self.state(mine, "theirs", None, mine)

    def test_no_agent_received_the_message(self):
        self.participation("agent-a", False)
        mine = self.post(actor="owner")
        self.state(mine, "yours", "no_answer", mine, sign="no_answer_yet", who=None)

    def test_a_cancelled_subscription_does_not_claim_the_message(self):
        mine = self.post(actor="owner")
        self.participation("agent-a", False)
        self.state(mine, "yours", "no_answer", mine, who=None)

    def test_reading_the_topic_is_not_an_explicit_ack(self):
        mine = self.post(actor="owner")
        seq, = self.sql("SELECT seq FROM messages WHERE id=?", (mine,))[0]
        self.committed(self.command("topic.read_through", {"seq": seq}, target={"topic_id": "t1"}, actor="agent-a"))
        self.state(mine, "theirs", None, mine, sign="received", who=None)

    def test_ack_alone_is_a_pickup_and_a_repeat_does_not_restart_the_clock(self):
        mine = self.post(actor="owner")
        delivery, = self.sql("SELECT id FROM deliveries WHERE message_id=? AND recipient_id='agent-a'", (mine,))[0]
        self.committed(self.command("delivery.ack", target={"delivery_id": delivery}, actor="agent-a", op="pickup"))
        at, = self.sql("SELECT recorded_ms FROM operations WHERE actor_id='agent-a' AND id='pickup'")[0]
        self.committed(self.command("delivery.ack", target={"delivery_id": delivery}, actor="agent-a"))
        self.state(mine, "theirs", None, mine, sign="ack", since=at, who="agent-a", agent_count=1)
        with patch("aim_next.delivery._now_ms", return_value=at + QUIET):
            self.state(mine, "yours", "no_answer", mine)

    def test_thumb_and_explicit_ack_name_distinct_agents_in_pickup_order(self):
        self.participation("agent-b", True)
        mine = self.post(actor="owner")
        self.committed(self.command("message.thumb", {"thumbed": True}, target={"message_id": mine},
                                    expected={"thumb_revision": 0}, actor="agent-b"))
        self.state(mine, "theirs", None, mine, sign="thumb", who="agent-b", agent_count=1)
        delivery, = self.sql("SELECT id FROM deliveries WHERE message_id=? AND recipient_id='agent-a'", (mine,))[0]
        self.committed(self.command("delivery.ack", target={"delivery_id": delivery}, actor="agent-a"))
        self.state(mine, "theirs", None, mine, who="agent-b", agent_count=2)


class PartialAnswer(Hands, test_conversation.ConversationCase):
    def test_a_persons_ask_outranks_an_agent_delivery_without_claiming_agent_pickup(self):
        self.committed(self.command("workspace.member_set", {"actor_id": "other-reader", "present": True},
                                    target={"workspace_id": "w1"}, expected={"workspace_revision": self.versions()[0]}))
        mine = self.posted("Can you move the launch?")
        self.posted("I can check.", actor="other-reader", reply_to=mine)
        self.state(mine, "theirs", None, mine, topic=self.conversation, sign="received")
        ask = self.posted("@owner which launch?", actor="other-reader", reply_to=mine,
                          addressees=["owner"], intent="ask")
        self.state(mine, "yours", "ask", ask, topic=self.conversation, who=None, agent_count=0)

    def test_part_is_still_theirs(self):
        mine = self.posted("Please check date and copy")
        self.posted("The date works.", actor="agent-a", reply_to=mine, part=True)
        self.state(mine, "theirs", None, mine, topic=self.conversation)
        last = self.posted("The copy works too.", actor="agent-a", reply_to=mine)
        self.state(mine, "yours", "unread_answer", last, topic=self.conversation)


class RunningTurn(Hands, test_hosted_schedule.HostedCase):
    def setUp(self):
        self.now = 1000
        clock = patch("aim_next.conversation._now_ms", side_effect=lambda: self.now)
        clock.start()
        self.addCleanup(clock.stop)
        super().setUp()

    def test_a_running_turn_never_goes_quiet_and_completion_resets_the_clock(self):
        mine, = self.sql("SELECT id FROM messages WHERE topic_id='t1' ORDER BY seq LIMIT 1")[0]
        self.hand(self.claim_now())
        self.now += QUIET
        self.state(mine, "theirs", None, mine, sign="turn", who="agent-a")
        if self.store.renew_runner(self.hosting, self.runner)["status"] != "renewed":
            self.runner = self.token(self.hosting)
        self.assertEqual(self.end("completed")["status"], "ended")
        self.now += QUIET - 1
        self.state(mine, "theirs", None, mine, sign="turn")
        self.now += 1
        self.state(mine, "yours", "no_answer", mine, sign="no_answer_yet")

    def test_later_turn_in_this_topic_does_not_take_an_acknowledged_message_again(self):
        mine, did = self.sql("SELECT message_id,id FROM deliveries WHERE recipient_id='agent-a' ORDER BY seq LIMIT 1")[0]
        self.hand(self.claim_now())
        self.now += 10
        with patch("aim_next.store._now_ms", return_value=self.now):
            self.assertEqual(self.ack(did)["status"], "committed")
        self.now += 10
        self.assertEqual(self.end("completed")["status"], "ended")
        self.now += 10
        result = self.command("message.post", {"body": "New thread"}, target={"topic_id": "t1"})
        self.assertEqual(result["status"], "committed", result)
        other = result["result"]["message_id"]
        self.now = self.schedule()["next_due_ms"]
        if self.store.renew_runner(self.hosting, self.runner)["status"] != "renewed":
            self.runner = self.token(self.hosting)
        self.hand(self.claim_now(), turn_id="turn-2")
        self.now += QUIET
        self.state(mine, "yours", "no_answer", mine)
        self.state(other, "theirs", None, other, sign="turn")

    def test_a_turn_misses_the_message_held_until_after_the_hand(self):
        mine, = self.sql("SELECT message_id FROM deliveries WHERE recipient_id='agent-a' ORDER BY seq LIMIT 1")[0]
        target = {"message_id": mine}
        holder = {"holder": "h-laptop"}
        self.assertEqual(self.command("message.edit_open", holder, target=target)["status"], "committed")
        self.now += 10
        other = self.command("message.post", {"body": "Available"}, target={"topic_id": "t1"})["result"]["message_id"]
        self.hand(self.claim_now())
        self.now += 10
        self.assertEqual(self.command("message.edit_close", holder, target=target)["status"], "committed")
        self.state(mine, "theirs", None, mine, sign="received", who=None)
        self.now += QUIET
        self.state(mine, "yours", "no_answer", mine, who=None)
        self.state(other, "theirs", None, other, sign="turn")
        if self.store.renew_runner(self.hosting, self.runner)["status"] != "renewed":
            self.runner = self.token(self.hosting)
        self.hand(self.claim_now(), mode="steer")
        self.state(mine, "theirs", None, mine, sign="turn", who="agent-a")

    def test_a_whisper_only_hand_is_visible_to_its_author_without_public_activity(self):
        root, did = self.sql("SELECT message_id,id FROM deliveries WHERE recipient_id='agent-a' ORDER BY seq LIMIT 1")[0]
        self.assertEqual(self.ack(did)["status"], "committed")
        self.now += 10
        whisper = self.command("message.post", {"body": "Privately", "addressees": ["agent-a"],
                               "whisper": True, "reply_to": root}, target={"topic_id": "t1"})["result"]["message_id"]
        self.hand(self.claim_now())
        self.assertEqual(self.sql("SELECT * FROM hosted_turn_topics"), [])
        self.now += QUIET
        self.state(root, "theirs", None, whisper, sign="turn", who="agent-a")
        self.assertEqual(self.sql("SELECT * FROM topic_turns"), [])

    def test_a_notice_cut_short_cannot_claim_an_unlisted_message(self):
        mine, seq = self.sql("SELECT message_id,seq FROM deliveries WHERE recipient_id='agent-a' ORDER BY seq LIMIT 1")[0]
        other = self.command("message.post", {"body": "Second thread"}, target={"topic_id": "t1"})
        self.assertEqual(other["status"], "committed", other)
        claim = self.claim_now()
        result = self.store.finish_wake(self.hosting, self.runner, claim["claim_token"], "handed",
                                        turn=self.turn(claim, announced_seq=seq))
        self.assertEqual(result["wake_status"], "handed")
        self.state(mine, "theirs", None, mine, sign="turn")
        mid = other["result"]["message_id"]
        self.state(mid, "theirs", None, mid, sign="received", who=None)


# Borrow the hosted fixture without running the scheduler suite a second time.
for _name in dir(test_hosted_schedule.HostedCase):
    if _name.startswith("test_") and _name not in vars(RunningTurn):
        setattr(RunningTurn, _name, None)
