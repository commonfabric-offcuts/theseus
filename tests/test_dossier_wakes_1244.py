from __future__ import annotations

import sqlite3
from unittest.mock import patch

from aim_next import Store
from test_agent_verbs import AgentVerbCase


class DossierWakesTest(AgentVerbCase):
    def setUp(self):
        super().setUp()
        self.root = self.opening["id"]
        self.participation("agent-a", True)
        self.team("other-reader", True)
        self.participation("other-reader", True)
        self.committed(self.command("workspace.coordinator_set", {"actor_id": "agent-b"},
                                    {"workspace_id": "w1"}, {"workspace_revision": self.workspace_revision()}))

    def workspace_revision(self):
        return self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]

    def setting(self, enabled=True, *, actor="owner"):
        return self.command("dossier_wake.set", {"enabled": enabled}, {"workspace_id": "w1"}, actor=actor)

    def team(self, member, present):
        return self.committed(self.command("workspace.member_set", {"actor_id": member, "present": present},
                                           {"workspace_id": "w1"}, {"workspace_revision": self.workspace_revision()}))

    def post(self, body, parent=None, *, by="owner", topic="t1", **extra):
        args = dict(body=body, **extra)
        if parent:
            args.update(reply_to=parent, **({"reply_without_quote": "Fixture reply."} if by.startswith("agent-") else {}))
        return self.command("message.post", args, {"topic_id": topic}, actor=by)

    def delivery_reasons(self, result):
        return self.sql("SELECT d.recipient_id,r.reason FROM deliveries d JOIN delivery_reasons r ON r.delivery_id=d.id "
                        "WHERE d.message_id=? AND d.revision=1 AND d.answer_id IS NULL ORDER BY 1,2",
                        (result["message_id"],))

    def preview(self, parent=None, actor="owner", topic="t1"):
        return self.store.view(actor, "dossier_wake_audience", {"topic_id": topic, **({"reply_to": parent} if parent else {})})

    def test_flag_permissions_and_immediate_restore(self):
        self.assertFalse(self.preview(self.root)["enabled"])
        self.rejected(self.setting(actor="agent-a"), "FORBIDDEN")
        baseline = [("agent-a", "subscription"), ("other-reader", "subscription")]
        self.assertEqual(self.delivery_reasons(self.committed(self.post("Off.", self.root))), baseline)
        started = self.committed(self.setting(actor="agent-b"))
        self.assertTrue(started["enabled"])
        self.assertIsInstance(started["at_ms"], int)
        self.assertEqual(self.delivery_reasons(self.committed(self.post("On.", self.root))),
                         [("agent-b", "dossier"), ("other-reader", "subscription")])
        self.committed(self.setting(False))
        self.assertEqual(self.delivery_reasons(self.committed(self.post("Off again.", self.root))), baseline)

    def test_visit_writes_and_names_stay_in_their_dossier(self):
        self.committed(self.setting())
        first = self.committed(self.post("To the visiting agent.", self.root, addressees=["agent-b"], intent="tell"))
        self.assertIn(("agent-b", "addressed"), self.delivery_reasons(first))
        own = self.committed(self.post("I wrote in this dossier too.", self.root, by="agent-a"))
        self.assertIn(("agent-b", "dossier"), self.delivery_reasons(own))
        self.assertEqual(self.preview(self.root)["agents"], ["agent-a", "agent-b"])
        for _ in range(2):
            next_reply = self.committed(self.post("Going on.", self.root))
            self.assertEqual(self.delivery_reasons(next_reply),
                             [("agent-a", "subscription"), ("agent-b", "dossier"), ("other-reader", "subscription")])
        inbox = self.store.view("agent-b", "deliveries", {})
        item = next(item for item in inbox["items"] if item["message"]["id"] == next_reply["message_id"])
        self.assertEqual(item["reasons"], ["dossier"])
        topic = self.store.view("agent-b", "topic_messages", {"topic_id": "t1"})
        read = next(item for item in topic["items"] if item["id"] == next_reply["message_id"])
        self.assertTrue(read["unread"])
        self.committed(self.command("topic.read_through", {"seq": next_reply["seq"]}, {"topic_id": "t1"}, actor="agent-b"))
        self.assertNotIn(next_reply["message_id"], {row["message"]["id"]
                                                  for row in self.store.view("agent-b", "deliveries", {})["items"]})
        self.assertEqual(self.preview()["agents"], [])

    def test_remove_cancels_pending_dossier_wakes_and_preserves_a_later_tell(self):
        self.committed(self.setting())
        self.committed(self.post("Bring in the visiting agent.", self.root, intent="tell", addressees=["agent-b"]))
        pending = self.committed(self.post("The spare delivery.", self.root))
        self.participation("agent-b", False)
        self.assertNotIn(pending["message_id"], {row["message"]["id"]
                                               for row in self.store.view("agent-b", "deliveries", {})["items"]})
        self.assertEqual(self.preview(self.root)["agents"], [])
        self.assertIsNone(self.preview(self.root)["coordinator"])
        self.assertEqual(self.delivery_reasons(self.committed(self.post("Removed.", self.root))),
                         [("other-reader", "subscription")])
        tell = self.committed(self.post("I am naming you explicitly.", self.root, intent="tell", addressees=["agent-b"]))
        self.assertIn(("agent-b", "addressed"), self.delivery_reasons(tell))

    def test_human_named_and_whisper_do_not_wake_uninvolved_agents(self):
        self.committed(self.setting())
        whisper = self.committed(self.post("Private @everyone.", self.root, whisper=True, addressees=["agent-a"]))
        self.assertEqual(self.delivery_reasons(whisper), [("agent-a", "addressed")])
        self.assertEqual(self.preview(self.root)["agents"], [])
        self.assertEqual(self.preview(self.root)["coordinator"], "agent-b")
        self.assertEqual(self.preview(whisper["message_id"], "other-reader")["error"]["code"], "FORBIDDEN")
        reply = self.committed(self.post("Only the other person.", self.root, addressees=["other-reader"], intent="tell"))
        self.assertEqual(self.delivery_reasons(reply), [("other-reader", "addressed"), ("other-reader", "subscription")])
        fallback = self.committed(self.post("Nobody named.", self.root))
        self.assertEqual(self.delivery_reasons(fallback), [("agent-b", "dossier"), ("other-reader", "subscription")])

    def test_broadcasts_are_one_message_and_literal_in_markdown(self):
        self.committed(self.setting())
        for token in ("@everyone", "@all", "@here", "@EVERYONE"):
            result = self.committed(self.post(f"{token}: Look at this.", self.root))
            self.assertEqual(self.delivery_reasons(result), [("agent-a", "subscription"), ("other-reader", "subscription")])
            self.assertEqual(self.sql("SELECT addressees FROM messages WHERE id=?", (result["message_id"],)), [("[]",)])
        literal = "> @everyone\n\nThe literal `@all` and an email x@here.\n\n~~~\n@here\n~~~"
        self.assertEqual(self.delivery_reasons(self.committed(self.post(literal, self.root))),
                         [("agent-b", "dossier"), ("other-reader", "subscription")])
        self.rejected(self.post("@everyone Can you answer?", self.root, intent="ask"), "INVALID_ARGUMENT")
        ask = self.committed(self.post("@everyone, a specific question.", self.root, intent="ask", addressees=["agent-b"]))
        self.assertIn(("agent-b", "addressed"), self.delivery_reasons(ask))

    def test_agent_cli_posts_a_prose_broadcast(self):
        self.committed(self.setting())
        self.participation("agent-b", True)
        code, output, error = self.run_cli("reply", self.root, "--without-quote", "Fixture reply.",
                                           "This once, @everyone.", actor="agent-a")
        self.assertEqual((code, error), (0, ""), (output, error))
        self.assertEqual(self.delivery_reasons({"message_id": self.latest()[0]}),
                         [("agent-b", "subscription"), ("other-reader", "subscription"), ("owner", "subscription")])

    def test_public_edit_can_name_an_agent_in_the_dossier(self):
        self.committed(self.setting())
        self.committed(self.post("Warm this dossier's audience.", self.root))
        topic_args = {"topic_id": "t1"}
        prior = self.store.view("owner", "topic", topic_args)["topic"]["version"]
        self.committed(self.command("message.edit", {"body": "Opening. @agent-a can you check?", "asks": ["agent-a"]},
                                    {"message_id": self.root}, {"message_revision": 1}))
        self.assertGreater(self.store.view("owner", "topic", topic_args)["topic"]["version"], prior,
                           "a draft watching the topic must update even when the edited card is outside its loaded window")
        self.assertEqual(self.preview(self.root)["agents"], ["agent-a"])
        self.assertEqual(self.delivery_reasons(self.committed(self.post("Next step.", self.root))),
                         [("agent-a", "subscription"), ("other-reader", "subscription")])

    def test_turning_back_on_includes_public_replies_written_while_off(self):
        self.committed(self.setting())
        self.committed(self.post("Nobody named.", self.root))
        self.committed(self.setting(False))
        self.committed(self.post("While off.", self.root, by="agent-a"))
        self.committed(self.setting())
        self.assertEqual(self.preview(self.root)["agents"], ["agent-a"])
        self.committed(self.post("Now on.", self.root))
        self.assertEqual(self.preview(self.root)["agents"], ["agent-a"])

    def test_opening_preview_invalidates_when_an_unsubscribed_coordinator_is_removed(self):
        self.committed(self.setting())
        before = self.store.view("owner", "topic", {"topic_id": "t1"})
        self.assertEqual(before["topic"]["dossier_wake_coordinator"], "agent-b")
        self.participation("agent-b", False)
        after = self.store.view("owner", "topic", {"topic_id": "t1"})
        self.assertEqual(before["participants"], after["participants"])
        self.assertIsNone(after["topic"]["dossier_wake_coordinator"])
        self.assertIsNone(self.preview()["coordinator"])

    def test_team_changes_invalidate_reply_previews_even_without_a_topic_change(self):
        self.committed(self.setting())
        before = self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]
        self.team("outsider", True)
        after = self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]
        self.assertEqual(before["version"], after["version"])
        self.assertNotEqual(before["dossier_wake_team"], after["dossier_wake_team"])

    def test_topic_only_reader_does_not_get_the_team_fingerprint(self):
        self.committed(self.setting())
        self.team("other-reader", False)
        topic = self.store.view("other-reader", "topic", {"topic_id": "t1"})["topic"]
        self.assertTrue(topic["dossier_wake"])
        self.assertNotIn("dossier_wake_team", topic)

    def test_join_split_and_move_update_the_public_audience(self):
        self.committed(self.setting())
        self.committed(self.post("Warm the first dossier.", self.root))
        branch = self.committed(self.post("Separate dossier.", by="agent-a"))["message_id"]
        self.assertEqual(self.preview(branch)["agents"], ["agent-a"])
        previous = self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]["version"]
        self.committed(self.command("stack.join", {"into": self.root},
                                    {"message_id": branch}, {"join_revision": 0}))
        self.assertGreater(self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]["version"], previous)
        self.committed(self.post("For our second agent too.", branch, intent="tell", addressees=["agent-b"]))
        self.assertEqual(self.preview(self.root)["agents"], ["agent-a", "agent-b"])
        self.committed(self.command("stack.join", {"into": None},
                                    {"message_id": branch}, {"join_revision": 1}))
        self.assertEqual(self.preview(self.root)["agents"], [])
        self.assertEqual(self.preview(branch)["agents"], ["agent-a", "agent-b"])

        self.committed(self.command("opening.save", {
            "workspace_id": "w1", "topic_id": "destination", "title": "Destination",
            "participants": [], "body": "", "attachments": [],
        }, {"opening_id": "move-opening"}, {"opening_revision": 0}))
        self.committed(self.command("opening.publish", target={"opening_id": "move-opening"},
                                    expected={"opening_revision": 1}))
        self.committed(self.command("stack.move", {"topic_id": "destination"},
                                    {"message_id": branch}, {"source_topic_id": "t1", "move_revision": 0}))
        self.assertEqual(self.preview(branch, topic="destination")["agents"], ["agent-a", "agent-b"])
        move_reply = self.committed(self.post("After the move.", branch, topic="destination"))
        self.assertEqual(self.delivery_reasons(move_reply), [("agent-a", "dossier"), ("agent-b", "dossier")])

    def test_index_does_not_prevent_repairing_a_legacy_join_cycle(self):
        def join(message, into, revision):
            return self.committed(self.command("stack.join", {"into": into},
                                               {"message_id": message}, {"join_revision": revision}))

        first = self.committed(self.post("First."))["message_id"]
        reply = self.committed(self.post("Reply.", first, by="agent-a"))["message_id"]
        other = self.committed(self.post("Other."))["message_id"]
        join(reply, other, 0)
        join(first, reply, 0)
        join(reply, None, 1)
        self.committed(self.setting())
        join(first, None, 1)
        self.assertEqual(self.preview(first)["agents"], ["agent-a"])

    def test_unsend_takes_a_sole_public_name_out_of_the_audience(self):
        self.committed(self.setting())
        self.committed(self.post("Warm without a name.", self.root))
        name = self.committed(self.post("For the agent.", self.root, intent="tell", addressees=["agent-a"]))
        self.assertEqual(self.preview(self.root)["agents"], ["agent-a"])
        self.committed(self.command("message.unsend", target={"message_id": name["message_id"]}))
        self.assertEqual(self.preview(self.root)["agents"], [])

    def test_repeated_send_does_not_walk_the_dossier_history(self):
        self.committed(self.setting())
        original_publish = Store._publish
        steps = 0

        def count_step():
            nonlocal steps
            steps += 1
            return 0

        def count_publish(store, db, *args, **kwargs):
            db.set_progress_handler(count_step, 1)
            try:
                return original_publish(store, db, *args, **kwargs)
            finally:
                db.set_progress_handler(None, 0)

        def send_steps():
            nonlocal steps
            steps = 0
            with patch.object(Store, "_publish", count_publish):
                self.committed(self.post("Measured public reply.", self.root))
            return steps

        self.committed(self.post("Public author.", self.root, by="agent-a"))
        small = min(send_steps(), send_steps())
        with sqlite3.connect(str(self.path)) as db:
            db.executemany(
                "INSERT INTO messages(id,topic_id,author_id,body,attachments,quotes,addressees,reply_to,operation_id) "
                "VALUES (?,'t1','agent-a','Earlier reply.','[]','[]','[]',?,?)",
                [(f"history-{i}", self.root, f"history-op-{i}") for i in range(1000)],
            )
        large = min(send_steps(), send_steps())
        self.assertLess(large, small + 5_000, (small, large))

    def test_prepared_broadcast_does_not_resolve_to_an_actor_with_an_alias_name(self):
        self.committed(self.setting())
        with sqlite3.connect(str(self.path)) as db:
            db.execute("UPDATE actors SET name='Everyone' WHERE id='agent-b'")
        result = self.send("@everyone is a one-message broadcast.")["receipt"]["result"]
        self.assertEqual(self.delivery_reasons(result), [("agent-a", "subscription"), ("other-reader", "subscription")])
        result = self.send("Still going here.")["receipt"]["result"]
        self.assertEqual(self.delivery_reasons(result), [("agent-b", "dossier"), ("other-reader", "subscription")])

    def test_outside_and_disabled_agents_are_fenced(self):
        self.committed(self.setting())
        version = self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]["version"]
        visitor = self.committed(self.command("outside_agent.invite", {"name": "Morgan agent", "owner_label": "Morgan"},
                                              {"topic_id": "t1"}, {"topic_revision": version}))["agent"]["id"]
        addressed = self.committed(self.post("To the outside agent.", self.root, intent="tell", addressees=[visitor]))
        self.assertIn((visitor, "addressed"), self.delivery_reasons(addressed))
        in_topic = self.committed(self.post("@everyone, a topic broadcast.", self.root))
        self.assertNotIn(visitor, {recipient for recipient, _ in self.delivery_reasons(in_topic)})
        from_outside = self.committed(self.post("@everyone is literal for this writer.", self.root, by=visitor,
                                               reply_without_quote="Outside fixture reply."))
        self.assertEqual(self.delivery_reasons(from_outside),
                         [("agent-b", "dossier"), ("other-reader", "subscription"), ("owner", "subscription")])
        conversation = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["conversation_id"]
        broadcast = self.committed(self.post("@all, a different topic.", topic=conversation))
        self.assertNotIn(visitor, {recipient for recipient, _ in self.delivery_reasons(broadcast)})
        self.committed(self.command("outside_agent.revoke", target={"agent_id": visitor}))
        with sqlite3.connect(str(self.path)) as db:
            db.execute("UPDATE actors SET enabled=0 WHERE id='agent-b'")
        self.assertEqual(self.preview(self.root)["agents"], [])
        self.assertIsNone(self.preview(self.root)["coordinator"])
