from __future__ import annotations

from reader_fixture import ReaderCase


class TeamAgentCardWaitsCase(ReaderCase):
    def post(self, body, actor="agent-a", **args):
        return self.committed(self.command("message.post", {"body": body, **args},
                                           target={"topic_id": "t1"}, actor=actor))["message_id"]

    def ask(self, text, *, actor="agent-a", recipient="owner", go_ahead=False):
        options = [] if go_ahead else ["Tonight", "Tomorrow"]
        return self.post(text, actor=actor, intent="ask", addressees=[recipient], go_ahead=go_ahead,
                         ask_wait={"root_id": None, "cover_revision": 0, "questions": [
                             {"actor_id": recipient, "text": text, "options": options,
                              "default": options[0] if options else None,
                              "reason": None if options else "This is a go-ahead."},
                         ]})

    def team(self, actor="owner", **args):
        reply = self.store.view(actor, "workspace_team", {"workspace_id": "w1", **args})
        self.assertNotIn("error", reply, reply)
        return reply

    def test_topic_grid_reads_one_wait_per_agent_and_advances_after_real_answers(self):
        self.participation("other-reader", True)
        first = self.ask("Which evening?")
        other = self.ask("Check the release?", actor="agent-b")
        second = self.ask("Go ahead with the release?", go_ahead=True)
        self.ask("Question for somebody else", recipient="other-reader")
        preview = self.post("A preview", divergence_reason="The preview is a separate dossier.")
        cover = self.store.view("agent-a", "dossier_cover", {"message_id": preview})
        self.committed(self.command("stack.cover",
                                    {"payload": {"text": "Review this preview", "kind": "preview", "message_id": preview}},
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
