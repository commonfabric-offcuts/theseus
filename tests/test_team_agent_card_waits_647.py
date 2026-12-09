from __future__ import annotations

from reader_fixture import ReaderCase


class TeamAgentCardWaitsCase(ReaderCase):
    def post(self, body, actor="agent-a", topic="t1", **args):
        return self.committed(self.command("message.post", {"body": body, **args},
                                           target={"topic_id": topic}, actor=actor))["message_id"]

    def ask(self, text, *, actor="agent-a", recipient="owner", go_ahead=False, topic="t1"):
        options = [] if go_ahead else ["Tonight", "Tomorrow"]
        return self.post(text, actor=actor, topic=topic, intent="ask", addressees=[recipient], go_ahead=go_ahead,
                         ask_wait={"root_id": None, "cover_revision": 0, "questions": [
                             {"actor_id": recipient, "text": text, "options": options,
                              "default": options[0] if options else None,
                              "reason": None if options else "This is a go-ahead."},
                         ]})

    def team(self, actor="owner", **args):
        reply = self.store.view(actor, "workspace_team", {"workspace_id": "w1", **args})
        self.assertNotIn("error", reply, reply)
        return reply

    def test_outcome_counts_dossiers_and_can_open_the_oldest_wait_from_conversation(self):
        conversation = self.store.view("owner", "conversation", {"workspace_id": "w1"})["conversation"]["topic_id"]
        first = self.ask("Oldest outcome wait")
        cover = self.store.view("agent-a", "dossier_cover", {"message_id": first})
        self.post("A second ask in the same dossier", reply_to=first, intent="ask", addressees=["owner"],
                  reply_without_quote="The whole dossier is relevant.",
                  ask_wait={"root_id": first, "cover_revision": cover["cover_revision"], "questions": [
                      {"actor_id": "owner", "text": "Check this too?", "options": ["Tonight", "Tomorrow"],
                       "default": "Tonight", "reason": None},
                  ]})
        local = [self.ask(f"Conversation wait {index}", topic=conversation) for index in range(7)]
        waits = self.team(workspace_waits=True)["waiting_on_you"]["agent-a"]
        self.assertEqual(waits["count"], 8)
        self.assertEqual(waits["first"]["root_id"], first)
        self.assertEqual(self.team(topic_id="t1")["waiting_on_you"]["agent-a"]["count"], 1)

        args = {"workspace_id": "w1", "topic_id": conversation, "actor_id": "agent-a"}
        ordinary = self.store.view("owner", "workspace_team_agent_dossiers", args)["waiting"]
        self.assertEqual([row["root_id"] for row in ordinary["items"]], local[:6])
        focused = self.store.view("owner", "workspace_team_agent_dossiers", {**args, "focus_wait": first})["waiting"]
        self.assertEqual(focused["items"][0]["root_id"], first)
        self.assertEqual(focused["count"], 8)

        version = self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]["version"]
        self.committed(self.command("topic.update", {"archived": True}, {"topic_id": "t1"},
                                    {"topic_revision": version}))
        active = self.team(workspace_waits=True)["waiting_on_you"]["agent-a"]
        self.assertEqual(active["count"], 7)
        self.assertEqual(active["first"]["root_id"], local[0])

    def test_topic_grid_reads_one_wait_per_agent_and_advances_after_real_answers(self):
        self.participation("other-reader", True)
        first = self.ask("Which evening?")
        other = self.ask("Check the release?", actor="agent-b")
        second = self.ask("Go ahead with the release?", go_ahead=True)
        self.ask("Question for somebody else", recipient="other-reader")
        preview = self.post("A preview", divergence_reason="The preview is a separate dossier.")
        cover = self.store.view("agent-a", "dossier_cover", {"message_id": preview})
        self.committed(self.command("stack.cover",
                                    {"payload": {"text": "Review this preview", "kind": "preview", "message_id": preview},
                                     "waiting": [{"text": "Review this preview", "default": "Wait for feedback", "message_id": preview}]},
                                    target={"message_id": cover["root_id"]},
                                    expected={"cover_revision": cover["cover_revision"]}, actor="agent-a"))
        self.assertNotIn("waiting_on_you", self.team())

        def waits():
            return self.team(topic_id="t1")["waiting_on_you"]

        before = waits()
        self.assertEqual(before["agent-a"]["count"], 3)
        self.assertEqual(before["agent-a"]["first"]["ask_id"], first)
        self.assertEqual(before["agent-a"]["first"]["options"], ["Tonight", "Tomorrow"])
        self.assertTrue(before["agent-a"]["first"]["can_choose"])
        self.assertEqual(before["agent-b"]["first"]["ask_id"], other)
        self.assertLess(before["agent-a"]["first"]["order"], before["agent-b"]["first"]["order"])

        self.committed(self.command("message.choose", {"ordinal": 0}, target={"message_id": first},
                                    expected={"message_revision": 1}))
        actual = waits()["agent-a"]
        self.assertEqual(actual["count"], 2)
        self.assertEqual(actual["first"]["ask_id"], second)
        self.assertTrue(actual["first"]["go_ahead"])
        self.assertEqual(actual["first"]["actor_id"], "owner")
        self.assertEqual(actual["first"]["answer_revision"], 0)

        self.committed(self.command("message.answer", {"answer": "yes"}, target={"message_id": second},
                                    expected={"answer_revision": 0, "message_revision": 1}))
        actual = waits()["agent-a"]
        self.assertEqual(actual["count"], 1)
        self.assertEqual(actual["first"]["kind"], "preview")
        self.assertEqual(actual["first"]["message_id"], preview)
        self.committed(self.command("message.thumb", {"thumbed": True}, target={"message_id": preview},
                                    expected={"thumb_revision": 0}))
        self.assertNotIn("agent-a", waits())
        self.assertEqual(waits()["agent-b"]["first"]["ask_id"], other)

    def test_payload_only_preview_counts_on_both_surfaces_and_clears_on_accept(self):
        preview = self.post("A preview without a separate wait", divergence_reason="A separate preview.")
        cover = self.store.view("agent-a", "dossier_cover", {"message_id": preview})
        self.committed(self.command("stack.cover",
                                    {"payload": {"text": "Review the preview", "kind": "preview", "message_id": preview}},
                                    target={"message_id": cover["root_id"]},
                                    expected={"cover_revision": cover["cover_revision"]}, actor="agent-a"))

        def counts():
            return self.store.view("owner", "topic_dossier_counts", {"topic_id": "t1"})["counts"]["waiting_by_author"]

        before = self.team(topic_id="t1")["waiting_on_you"]["agent-a"]
        self.assertEqual(counts()["agent-a"], {"count": 1, "first": preview, "first_message_id": preview, "first_is_question": False})
        self.assertEqual((before["count"], before["first"]["kind"], before["first"]["message_id"]), (1, "preview", preview))
        day = self.store.view("owner", "workspace_team_agent_dossiers",
                              {"workspace_id": "w1", "topic_id": "t1", "actor_id": "agent-a"})
        self.assertEqual([row["reply_to"] for row in day["waiting"]["items"]], [preview])

        self.committed(self.command("message.thumb", {"thumbed": True}, target={"message_id": preview},
                                    expected={"thumb_revision": 0}))
        self.assertNotIn("agent-a", counts())
        self.assertNotIn("agent-a", self.team(topic_id="t1")["waiting_on_you"])

    def test_grid_and_pills_share_waiting_dossiers_with_plain_messages_and_linked_questions(self):
        first = self.post("First piece of written feedback", intent="tell", addressees=["owner"],
                          divergence_reason="A separate dossier")
        second = self.post("Second piece of written feedback", intent="tell", addressees=["owner"],
                           divergence_reason="A separate dossier")
        for source in (first, second):
            cover = self.store.view("agent-a", "dossier_cover", {"message_id": source})
            self.committed(self.command("stack.cover",
                {"waiting": [{"text": "Read this", "default": "Wait for acknowledgement", "message_id": source}]},
                target={"message_id": cover["root_id"]}, expected={"cover_revision": cover["cover_revision"]},
                actor="agent-a"))
        root = self.post("The wording discussion", actor="owner")
        for author, question in (("agent-b", "Which wording fits?"), ("agent-a", "Which line goes first?")):
            cover = self.store.view(author, "dossier_cover", {"message_id": root})
            self.post(question, actor=author, reply_to=root, intent="ask", addressees=["owner"],
                      reply_without_quote="A question in the wording discussion.",
                      ask_wait={"root_id": root, "cover_revision": cover["cover_revision"], "questions": [
                          {"actor_id": "owner", "text": question, "options": ["First", "Second"],
                           "default": "First", "reason": None},
                      ]})

        def matching_waits():
            args = {"topic_id": "t1"}
            counts = self.store.view("owner", "topic_dossier_counts", args)["counts"]["waiting_by_author"]
            rows = self.team(**args)["waiting_on_you"]
            self.assertEqual(counts, {agent: {"count": row["count"], "first": row["first"]["root_id"],
                                                     "first_message_id": row["first"]["message_id"],
                                                     "first_is_question": bool(row["first"].get("ask_id"))}
                                      for agent, row in rows.items()})
            return rows

        rows = matching_waits()
        self.assertEqual(rows["agent-a"]["count"], 3)
        self.assertEqual(rows["agent-a"]["first"]["text"], "First piece of written feedback")
        self.assertEqual(rows["agent-a"]["first"]["kind"], "message")
        self.assertEqual(rows["agent-b"]["count"], 1)
        self.assertEqual(rows["agent-b"]["first"]["more_here"], 1)
        self.committed(self.command("message.thumb", {"thumbed": True}, target={"message_id": first},
                                    expected={"thumb_revision": 0}))
        self.assertEqual(matching_waits()["agent-a"]["first"]["message_id"], second)
        self.post("Read and understood", actor="owner", reply_to=second)
        remaining = matching_waits()["agent-a"]
        self.assertEqual((remaining["count"], remaining["first"]["kind"]), (1, "ask"))
