from __future__ import annotations

import unittest

from aim_next.ask_choice_views import CHOICE_INDEX_UP, COVER_ANSWERS
from aim_next.migrations import STEPS, migrate
import reader_fixture as fixtures
import test_ask_choice as choice_fixtures


class AskChoiceViewsCase(fixtures.ReaderCase):
    ask = choice_fixtures.AskChoiceCase.ask
    choose = choice_fixtures.AskChoiceCase.choose

    def item(self, who, message):
        return self.store.view(who, "topic_messages", {"topic_id": "t1", "message_ids": [message]})["items"][0]

    def cover(self, ask):
        return self.store.view("owner", "dossier_cover", {"message_id": ask})

    def choose_reply(self, ask):
        return self.committed(self.choose(ask))["choice"]["reply_id"]

    def test_choice_in_reply_read_delivery_and_both_question_views(self):
        ask = self.ask(parent=self.opening["id"])
        waiting = self.cover(ask)["cover"]["waiting"][0]
        active = self.item("owner", ask)["question"]["choice_rows"][0]
        self.assertTrue(waiting["can_choose"])
        self.assertTrue(active["can_choose"])
        self.assertEqual(active["options"], ["First", "Second"])
        self.assertFalse(self.item("agent-a", ask)["question"]["choice_rows"][0]["can_choose"])
        reply = self.choose_reply(ask)
        delivery = next(x for x in self.store.view("agent-a", "deliveries", {})["items"] if x["message_id"] == reply)
        selected = delivery["message"]["ask_choice"]
        self.assertEqual(selected, {
            "kind": "choice", "ask_id": ask, "question_revision": 1, "actor_id": "owner", "reply_id": reply,
            "option": "Second", "ordinal": 1, "at_ms": self.item("agent-a", reply)["sent_ms"],
        })
        self.assertEqual(self.item("agent-a", reply)["ask_choice"], selected)
        self.assertEqual(self.source({"kind": "message", "id": reply}, "agent-a")["ask_choice"], selected)
        answered = self.item("owner", ask)["question"]["choice_rows"]
        self.assertEqual(answered, [dict(active, answer=selected, can_choose=False)])
        self.assertIsNone(self.cover(ask)["cover"])
        self.assertEqual(self.cover(ask)["answered_choices"], answered)
        self.assertEqual(self.item("owner", reply)["stack_position"]["answered_choices"], answered)

    def test_ordinary_words_thumb_and_whisper_have_no_choice_provenance(self):
        plain, thumb, private = self.ask(), self.ask(), self.ask()
        for question, extra in ((plain, {}), (private, {"whisper": True, "addressees": ["agent-a"]})):
            reply = self.committed(self.command("message.post", dict(body="Second", reply_to=question, **extra),
                                                target={"topic_id": "t1"}))["message_id"]
            self.assertNotIn("ask_choice", self.source({"kind": "message", "id": reply}, "agent-a"))
            self.assertNotIn("answered_choices", self.cover(question))
        self.committed(self.command("message.thumb", {"thumbed": True}, target={"message_id": thumb},
                                    expected={"thumb_revision": 0}))
        self.assertNotIn("answered_choices", self.cover(thumb))
        self.assertNotIn("choice_rows", self.item("owner", thumb)["question"])
        self.committed(self.command("message.thumb", {"thumbed": False}, target={"message_id": thumb},
                                    expected={"thumb_revision": 1}))
        self.assertTrue(self.item("owner", thumb)["question"]["choice_rows"][0]["can_choose"])

    def test_held_and_retracted_choice_cannot_be_read_by_agent(self):
        ask = self.ask()
        reply = self.choose_reply(ask)
        self.committed(self.command("message.edit_open", {"holder": "fixture-device"},
                                    target={"message_id": reply}))
        ref = {"kind": "message", "id": reply}
        self.assertTrue(self.source(ref, "agent-a")["withheld"])
        self.assertNotIn("ask_choice", self.source(ref, "agent-a"))
        self.assertNotIn("choice_rows", self.item("agent-a", ask)["question"])
        self.assertNotIn("answered_choices", self.store.view("agent-a", "dossier_cover", {"message_id": ask}))
        self.assertIn("ask_choice", self.source(ref, "owner"))
        self.committed(self.command("message.retract", target={"message_id": reply}))
        self.assertNotIn("ask_choice", self.source(ref, "agent-a"))
        self.assertNotIn("answered_choices", self.cover(ask))
        self.assertTrue(self.item("owner", ask)["question"]["choice_rows"][0]["can_choose"])

    def test_delivered_reply_alone_does_not_expose_its_ask_choice(self):
        ask = self.ask()
        reply = self.choose_reply(ask)
        self.participation("agent-a", False)
        version = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": "agent-a", "present": False},
                                    target={"workspace_id": "w1"}, expected={"workspace_revision": version}))
        source = self.store.view("agent-a", "source", {"kind": "message", "id": ask})
        self.assertEqual(source["error"]["code"], "FORBIDDEN", source)
        self.assertNotIn("ask_choice", self.source({"kind": "message", "id": reply}, "agent-a"))
        delivery = next(x for x in self.store.view("agent-a", "deliveries", {})["items"] if x["message_id"] == reply)
        self.assertNotIn("ask_choice", delivery["message"])

    def test_active_projection_keeps_readable_options_but_disables_stale_or_formal_asks(self):
        edited, formal = self.ask(), self.ask(go_ahead=True)
        self.committed(self.command("message.edit", {"body": "Edited question?"}, target={"message_id": edited},
                                    expected={"message_revision": 1}, actor="agent-a"))
        for ask in (edited, formal):
            row = self.item("owner", ask)["question"]["choice_rows"][0]
            self.assertEqual(row["options"], ["First", "Second"])
            self.assertFalse(row["can_choose"])
            self.assertFalse(self.cover(ask)["cover"]["waiting"][0]["can_choose"])

    def test_summary_bound_and_index_roundtrip_preserve_saved_choices(self):
        root = self.ask()
        selected = [(root, self.choose_reply(root))]
        for i in range(10):
            reply = self.source({"kind": "message", "id": selected[-1][1]}, "agent-a")
            delivery = next(x for x in self.store.view("agent-a", "deliveries", {})["items"]
                            if x["message_id"] == reply["source_ref"]["id"])
            self.committed(self.command("delivery.ack", target={"delivery_id": delivery["id"]}, actor="agent-a"))
            ask = self.ask(parent=root)
            selected.append((ask, self.choose_reply(ask)))
        before = self.sql("SELECT * FROM ask_cover_links ORDER BY ask_seq,actor_id")
        changes = self.sql("SELECT id,reply_to,author_id,body FROM messages ORDER BY seq")
        plan = self.sql("EXPLAIN QUERY PLAN " + COVER_ANSWERS, (root,))
        self.assertTrue(any("cover_choice_answers" in str(row) for row in plan), plan)
        self.assertFalse(any("TEMP B-TREE" in str(row) for row in plan), plan)
        self.assertEqual([row["answer"]["reply_id"] for row in self.cover(root)["answered_choices"]],
                         [reply for _, reply in reversed(selected[-8:])])
        before_index = next(step[0] for step in STEPS if step[2] is CHOICE_INDEX_UP)
        migrate(self.path, "test-instance", self.binding, target=before_index)
        self.assertEqual(self.sql("SELECT name FROM sqlite_master WHERE name='cover_choice_answers'"), [])
        self.assertEqual(self.sql("SELECT * FROM ask_cover_links ORDER BY ask_seq,actor_id"), before)
        self.assertEqual(self.sql("SELECT id,reply_to,author_id,body FROM messages ORDER BY seq"), changes)
        migrate(self.path, "test-instance", self.binding)
        self.assertEqual(self.sql("SELECT * FROM ask_cover_links ORDER BY ask_seq,actor_id"), before)
        self.assertEqual(self.sql("SELECT id,reply_to,author_id,body FROM messages ORDER BY seq"), changes)
        self.assertEqual([row["answer"]["reply_id"] for row in self.cover(root)["answered_choices"]],
                         [reply for _, reply in reversed(selected[-8:])])


if __name__ == "__main__":
    unittest.main()
