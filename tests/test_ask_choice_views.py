from __future__ import annotations

import unittest
from unittest.mock import patch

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
        self.assertEqual(answered, [dict({key: value for key, value in active.items()
                                        if key not in ("can_close_stale", "stale_generation")},
                                        answer=selected, can_choose=False)])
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

    def test_answer_only_cover_keeps_the_timestamp_of_the_final_linked_wait(self):
        root = self.opening["id"]
        self.participation("other-reader", True)
        older = self.ask(parent=root)
        recent = self.ask(parent=root, people=("other-reader",))
        first = self.choose_reply(older)
        delivered = next(item for item in self.store.view("agent-a", "deliveries", {})["items"]
                         if item["message_id"] == first)
        self.committed(self.command("delivery.ack", target={"delivery_id": delivered["id"]}, actor="agent-a"))
        at_ms = self.item("owner", first)["sent_ms"] + 600_000
        with patch("aim_next.stacks._now_ms", return_value=at_ms), patch("aim_next.conversation._now_ms", return_value=at_ms):
            final = self.committed(self.choose(recent, actor="other-reader"))["choice"]["reply_id"]

        dossier = self.cover(root)
        root_acts = self.item("owner", root)["acts"]
        reply_position = self.item("owner", final)["stack_position"]
        for projection in (dossier, root_acts, reply_position):
            self.assertIsNone(projection["cover"])
            self.assertEqual(projection["answered_choices_at_ms"], at_ms)
            self.assertEqual([row["answer"]["reply_id"] for row in projection["answered_choices"]],
                             [final, first])

        revision = dossier["cover_revision"]
        excerpt = "Which option? → Second"
        quote = {"source": {"kind": "cover", "id": root, "revision": revision, "part": "decision." + final},
                 "start": 0, "end": len(excerpt), "excerpt": excerpt, "section": "Decided"}
        follow_up = self.committed(self.command("message.post", {
            "body": "What happens next?", "reply_to": root, "quotes": [quote],
        }, {"topic_id": "t1"}))
        self.assertEqual(self.source({"kind": "message", "id": follow_up["message_id"]}, "owner")["quotes"], [quote])

        delivered = next(item for item in self.store.view("agent-a", "deliveries", {})["items"]
                         if item["message_id"] == final)
        self.committed(self.command("delivery.ack", target={"delivery_id": delivered["id"]}, actor="agent-a"))
        with patch("aim_next.stacks._now_ms", return_value=at_ms), patch("aim_next.conversation._now_ms", return_value=at_ms):
            later = self.ask(parent=root, exchange="Later decisions")
            latest = self.choose_reply(later)
        self.assertEqual(self.item("owner", latest)["sent_ms"], at_ms)
        wrong_revision = dict(quote, source=dict(quote["source"], part="decision." + latest))
        self.rejected(self.command("message.post", {
            "body": "What about the newer decision?", "reply_to": root, "quotes": [wrong_revision],
        }, {"topic_id": "t1"}), "INVALID_QUOTE")
        still_quotable = dict(quote, source=dict(quote["source"], revision=self.cover(root)["cover_revision"]))
        self.committed(self.command("message.post", {
            "body": "The earlier decision still matters.", "reply_to": root, "quotes": [still_quotable],
        }, {"topic_id": "t1"}))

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
        # Recreate an edit saved before Core advanced choice revisions.
        with patch.object(type(self.store), "_revise_linked_ask", return_value=[]):
            self.committed(self.command("message.edit", {"body": "Edited question?"}, target={"message_id": edited},
                                        expected={"message_revision": 1}, actor="agent-a"))
        for ask in (edited, formal):
            row = self.item("owner", ask)["question"]["choice_rows"][0]
            self.assertEqual(row["options"], ["First", "Second"])
            self.assertFalse(row["can_choose"])
            wait = self.cover(ask)["cover"]["waiting"][0]
            self.assertFalse(wait["can_choose"])
            self.assertIs(row.get("can_reply_after_edit", False), ask == edited)
            self.assertIs(wait.get("can_reply_after_edit", False), ask == edited)

    def test_summary_is_bounded_and_scoped_to_its_dossier(self):
        self.participation("other-reader", True)
        root = self.ask()
        later_answer = self.ask(parent=root, people=("other-reader",))
        selected = [(root, self.choose_reply(root))]
        for i in range(10):
            reply = self.source({"kind": "message", "id": selected[-1][1]}, "agent-a")
            delivery = next(x for x in self.store.view("agent-a", "deliveries", {})["items"]
                            if x["message_id"] == reply["source_ref"]["id"])
            self.committed(self.command("delivery.ack", target={"delivery_id": delivery["id"]}, actor="agent-a"))
            ask = self.ask(parent=root, exchange="Follow-up decisions")
            selected.append((ask, self.choose_reply(ask)))
        other = self.ask()
        other_reply = self.choose_reply(other)
        delayed = self.committed(self.choose(later_answer, actor="other-reader"))["choice"]["reply_id"]
        self.assertEqual([row["answer"]["reply_id"] for row in self.cover(root)["answered_choices"]],
                         [delayed] + [reply for _, reply in reversed(selected[-7:])])
        self.assertEqual([row["answer"]["reply_id"] for row in self.cover(other)["answered_choices"]], [other_reply])

    def test_decision_quote_keeps_the_recorded_choice_at_its_cover_revision(self):
        root = self.opening["id"]
        ask = self.ask(parent=root, options=("First", "🌱 Keep the café"))
        reply = self.choose_reply(ask)
        answer_time = self.item("owner", reply)["sent_ms"]
        words = "Which option? → 🌱 Keep the café"

        def write(at_ms, text):
            with patch("aim_next.stacks._now_ms", return_value=at_ms):
                return self.committed(self.command("stack.cover", {"stands": text}, {"message_id": root},
                                                   {"cover_revision": self.cover(root)["cover_revision"]}, actor="agent-a"))

        def send(revision, part, excerpt, actor="owner"):
            return self.command("message.post", {
                "body": "Follow up on the recorded choice.", "reply_to": root,
                **({"reply_without_quote": "The selected words come from Decided."} if actor == "agent-a" else {}),
                "quotes": [{"source": {"kind": "cover", "id": root, "revision": revision, "part": part},
                            "start": words.index("🌱"), "end": len(words), "excerpt": excerpt, "section": "Decided"}],
            }, {"topic_id": "t1"}, actor=actor)

        part = "decision." + reply
        recent = write(answer_time + 599_999, "The recent answer stays visible.")["cover_revision"]
        self.rejected(send(recent, part, "🌱 Keep the café"), "INVALID_QUOTE")
        settled = write(answer_time + 600_000, "The decision can now fold.")["cover_revision"]
        newer = write(answer_time + 601_000, "The status changed.")["cover_revision"]
        sent = self.committed(send(settled, part, "🌱 Keep the café"))
        quote, = self.source({"kind": "message", "id": sent["message_id"]}, "owner")["quotes"]
        self.assertEqual(quote["source"]["revision"], settled)
        self.assertEqual(quote["excerpt"], "🌱 Keep the café")
        self.rejected(send(newer, part, "🌱 Change the café"), "INVALID_QUOTE")
        self.committed(self.command("message.edit_open", {"holder": "fixture-decision"},
                                    target={"message_id": reply}))
        self.rejected(send(settled, part, "🌱 Keep the café", actor="agent-a"), "MESSAGE_HELD")
        elsewhere = self.choose_reply(self.ask(options=("First", "🌱 Keep the café")))
        self.rejected(send(newer, "decision." + elsewhere, "🌱 Keep the café"), "INVALID_QUOTE")
        self.committed(self.command("message.retract", target={"message_id": reply}))
        self.rejected(send(settled, part, "🌱 Keep the café"), "INVALID_QUOTE")


if __name__ == "__main__":
    unittest.main()
