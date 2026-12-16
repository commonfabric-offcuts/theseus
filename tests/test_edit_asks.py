"""Sending a human's newly named edit to an agent without changing the original Ask."""

from contextlib import closing
import sqlite3
from unittest import mock

from aim_next import health_watchers, hosted_notice
from test_message_edit import EditCase


class EditAsks(EditCase):
    def ask(self, message, body, agents, revision=1, actor="owner", op=None, **extra):
        return self.command("message.edit", {"body": body, "asks": agents, **extra},
                            target={"message_id": message}, expected={"message_revision": revision},
                            actor=actor, op=op)

    def deliveries(self, agent, message):
        return [item for item in self.listed(agent) if item["message_id"] == message]

    def settle(self, agent, message):
        for item in self.deliveries(agent, message):
            self.committed(self.command("delivery.ack", {}, target={"delivery_id": item["id"]}, actor=agent))

    def check_counts(self):
        group_counts = self.sql(
            "SELECT g.pending_count,g.first_pending_seq,count(d.id),min(d.seq) FROM delivery_groups g "
            "LEFT JOIN deliveries d ON d.group_id=g.id AND d.state='pending' WHERE g.active=1 GROUP BY g.id")
        for pending, first, rows, first_row in group_counts:
            self.assertEqual((pending, first), (rows, first_row))
        for pending, total in self.sql(
                "SELECT s.pending_count,coalesce(sum(g.pending_count),0) FROM recipient_schedule s "
                "LEFT JOIN delivery_groups g ON g.recipient_id=s.recipient_id AND g.active=1 GROUP BY s.recipient_id"):
            self.assertEqual(pending, total)

    def reply(self, agent, message):
        self.saw(agent, message)
        return self.post("I checked it.", actor=agent, reply_to=message, reply_without_quote="A fixture answer.")

    def test_visiting_agent_is_woken_and_reads_the_latest_words(self):
        message = self.post("Words")
        original = self.sql("SELECT * FROM messages WHERE id=?", (message,))
        self.assertFalse(self.deliveries("agent-b", message))
        receipt = self.committed(self.ask(message, "Words @agent-b please", ["agent-b"]))
        self.assertEqual(receipt["asked"], ["agent-b"])
        wake, = self.deliveries("agent-b", message)
        self.assertFalse(wake.get("correction"))
        self.assertEqual(wake["reasons"], ["addressed"])
        self.assertIn("please", wake["message"]["body"])
        self.assertEqual(self.schedule("agent-b"), (1, 1))
        self.assertNotIn("not a new ask", hosted_notice.notice([wake], None, "agent-b", "x")["input"][0]["text"])
        self.assertEqual(self.sql("SELECT * FROM messages WHERE id=?", (message,)), original)
        self.assertEqual(self.saw("agent-b", message)["added_edit_asks"], ["agent-b"])
        self.assertEqual(self.item(message)["added_edit_asks"], ["agent-b"])
        self.assertTrue(self.item(message)["awaiting_reply"])
        self.assertFalse(self.item(message)["no_agent_notified"])
        self.check_counts()

    def test_converting_a_subscription_changes_its_identity_so_a_stale_ack_cannot_clear_it(self):
        for acknowledged in (False, True):
            with self.subTest(acknowledged=acknowledged):
                message = self.post("Words")
                old, = self.deliveries("agent-a", message)
                self.saw("agent-a", message)
                if acknowledged:
                    self.settle("agent-a", message)
                self.committed(self.ask(message, "Words @agent-a", ["agent-a"]))
                wake, = self.deliveries("agent-a", message)
                self.assertEqual(wake["seq"], old["seq"])
                self.assertNotEqual(wake["id"], old["id"])
                self.assertEqual(wake["reasons"], ["addressed"])
                self.assertFalse(wake.get("correction"))
                self.rejected(self.command("delivery.ack", {}, target={"delivery_id": old["id"]}, actor="agent-a"),
                              "FORBIDDEN")
                self.assertEqual([item["id"] for item in self.deliveries("agent-a", message)], [wake["id"]])
                self.check_counts()

    def test_pending_correction_is_replaced_but_another_reader_still_gets_one(self):
        self.participation("agent-b", True)
        message = self.post("Words")
        for agent in ("agent-a", "agent-b"):
            self.saw(agent, message)
            self.settle(agent, message)
        self.committed(self.edit(message, "Second words"))
        self.assertEqual(self.pending("agent-a", message), [2])
        self.committed(self.ask(message, "Second words @agent-a", ["agent-a"], revision=2))
        self.assertFalse(self.pending("agent-a", message))
        self.assertEqual(self.pending("agent-b", message), [3])
        self.assertEqual(len(self.deliveries("agent-a", message)), 1)
        self.saw("agent-a", message)
        self.committed(self.edit(message, "Third words @agent-a", revision=3))
        self.assertEqual(self.pending("agent-a", message), [4])
        self.check_counts()

    def test_never_send_again_after_removing_then_readding(self):
        message = self.post("Words")
        self.committed(self.ask(message, "Words @agent-b", ["agent-b"]))
        self.settle("agent-b", message)
        self.committed(self.edit(message, "Words", revision=2))
        result = self.committed(self.ask(message, "Words @agent-b", ["agent-b"], revision=3))
        self.assertNotIn("asked", result)
        self.assertTrue(all(row.get("correction") for row in self.deliveries("agent-b", message)))
        self.assertEqual(self.item(message)["added_edit_asks"], ["agent-b"])

    def test_name_in_saved_prose_must_first_be_removed_and_saved(self):
        message = self.post("Words @agent-b")
        self.rejected(self.ask(message, "More words @agent-b", ["agent-b"]), "INVALID_ARGUMENT")
        self.committed(self.edit(message, "More words"))
        self.committed(self.ask(message, "More words @agent-b", ["agent-b"], revision=2))
        self.assertEqual(len(self.deliveries("agent-b", message)), 1)

    def test_refuse_unavailable_names_people_code_quotes_and_old_prose(self):
        message = self.post("Words")
        for body, agent in (
                ("Nothing named", "agent-b"), ("Words @outsider", "outsider"),
                ("Words @other-reader", "other-reader"), ("Words `@agent-b`", "agent-b"),
                ("> Quoted @agent-b\n\nWords", "agent-b")):
            with self.subTest(body=body):
                self.rejected(self.ask(message, body, [agent]), "INVALID_ARGUMENT")
        self.assertEqual(self.item(message)["revision"], 1)
        self.committed(self.edit(message, "Words @agent-b"))
        self.assertFalse(self.deliveries("agent-b", message))

    def test_whispers_and_agents_can_only_edit_without_asks(self):
        whisper = self.post("Psst", addressees=["agent-a"], whisper=True)
        agent_message = self.post("Agent words", actor="agent-a", divergence_reason="Separate fixture subject.")
        for message, actor in ((whisper, "owner"), (agent_message, "agent-a")):
            for names in ([], ["agent-b"]):
                self.rejected(self.ask(message, "New words @agent-b", names, actor=actor), "INVALID_ARGUMENT")
            self.committed(self.edit(message, "New words @agent-b", actor=actor))
            self.assertFalse(self.deliveries("agent-b", message))

    def test_other_holder_delays_both_a_new_delivery_and_a_converted_one(self):
        message = self.post("Words")
        self.saw("agent-a", message)
        self.settle("agent-a", message)
        self.committed(self.edit(message, "Second words"))
        self.committed(self.command("message.edit_open", {"holder": "laptop"}, target={"message_id": message}))
        self.committed(self.ask(message, "Second words @agent-a @agent-b", ["agent-a", "agent-b"], revision=2))
        for agent in ("agent-a", "agent-b"):
            self.assertFalse(self.deliveries(agent, message))
        self.check_counts()
        self.committed(self.command("message.edit_close", {"holder": "laptop"}, target={"message_id": message}))
        for agent in ("agent-a", "agent-b"):
            wake, = self.deliveries(agent, message)
            self.assertEqual(wake["reasons"], ["addressed"])
            high, = self.sql("SELECT last_seq FROM recipient_schedule WHERE recipient_id=?", (agent,))[0]
            self.assertGreaterEqual(high, wake["seq"])
        self.check_counts()

    def test_exact_repeat_is_idempotent_and_read_through_settles_the_ask(self):
        message = self.post("Words")
        for _ in range(2):
            result = self.committed(self.ask(message, "New words @agent-b", ["agent-b"], op="same-edit"))
            self.assertEqual(result["asked"], ["agent-b"])
            self.assertEqual(len(self.deliveries("agent-b", message)), 1)
        source = self.saw("agent-b", message)
        result = self.committed(self.command(
            "topic.read_through", {"seq": source["seq"], "from_seq": source["seq"], "seen_revisions": {message: 2}},
            target={"topic_id": "t1"}, actor="agent-b"))
        self.assertEqual(result["acknowledged"], 1)
        self.assertFalse(self.deliveries("agent-b", message))
        self.check_counts()

    def test_watch_starts_at_the_edit_and_the_new_reply_does_not_clear_the_original_ask(self):
        message = self.post("Please check", addressees=["agent-a"], intent="ask")
        sent = self.item(message)["sent_ms"]
        edited = sent + 180_000
        with mock.patch("aim_next.delivery._now_ms", return_value=edited):
            self.committed(self.ask(message, "Please check, @agent-b too", ["agent-b"]))
        with closing(sqlite3.connect(self.path)) as db:
            db.row_factory = sqlite3.Row

            def watches():
                return {row["agent_id"]: row["deadline_ms"] for row in health_watchers.owner_asks(db, "w1")
                        if row["id"] == message}

            self.assertEqual(watches(), {"agent-a": sent + 300_000, "agent-b": edited + 300_000})
            self.assertEqual(self.item(message)["question"]["waiting_on"], ["agent-a"])
            linked_answer = self.post("An answer in a separate dossier.")
            self.committed(self.command("message.answered_in", {"answer_id": linked_answer},
                                        target={"message_id": message}, actor="agent-b"))
            self.assertEqual(watches(), {"agent-a": sent + 300_000})
            self.assertTrue(self.item(message)["awaiting_reply"])
            self.assertEqual(self.item(message)["question"]["waiting_on"], ["agent-a"])
            self.committed(self.command("message.retract", {}, target={"message_id": linked_answer}))
            self.assertEqual(watches(), {"agent-a": sent + 300_000, "agent-b": edited + 300_000})
            self.reply("agent-b", message)
            self.reply("agent-a", message)
            self.assertFalse(watches())
            self.assertFalse(self.item(message)["awaiting_reply"])

    def test_conversation_allows_the_new_agent_to_reply_without_answering_the_original_item(self):
        topic = self.store.view("owner", "conversation", {"workspace_id": "w1"})["conversation"]["topic_id"]
        message = self.post("Please check", topic=topic, addressees=["agent-a"], intent="ask")
        self.committed(self.ask(message, "Please check, @agent-b too", ["agent-b"]))
        self.saw("agent-b", message)
        reply = self.post("I checked it.", actor="agent-b", topic=topic, reply_to=message,
                          reply_without_quote="A fixture answer.")
        self.assertEqual(self.sql("SELECT settled FROM conversation_items WHERE message_id=?", (message,)), [(0,)])
        self.assertFalse(self.sql("SELECT 1 FROM conversation_items WHERE message_id=?", (reply,)))
        self.assertEqual(self.sql("SELECT actor_id FROM conversation_waits WHERE ask_id=?", (message,)), [("agent-a",)])
