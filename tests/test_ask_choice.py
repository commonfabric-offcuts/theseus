from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import json
from unittest import mock

from aim_next.cli import _ask_wait_text

import reader_fixture as fixtures
from tests.historical_fixture import legacy_open_ask


class AskChoiceCase(fixtures.ReaderCase):
    def test_default_wait_keeps_wrapped_questions_and_questions_followed_by_prose(self):
        for body, expected in (
            ("Which of the two routes should we choose\nfor Friday's trip?",
             "Which of the two routes should we choose for Friday's trip?"),
            ("@owner\n> Can we delay?\n\nThe schedule changed.\n\nWhich route should open? Please answer by noon.",
             "Which route should open? Please answer by noon."),
            ("The schedule changed.\n\n**[Which route should open?](https://example.test/routes)** Please answer by noon.",
             "**[Which route should open?](https://example.test/routes)** Please answer by noon."),
            ("Could we leave later? " + "The following note is long. " * 100,
             ("Could we leave later? " + "The following note is long. " * 100)[:1999] + "…"),
        ):
            with self.subTest(expected=expected[:80]):
                self.assertEqual(_ask_wait_text(body), expected)

    def ask(self, *, topic="t1", people=("owner",), options=("First", "Second"), go_ahead=False, parent=None, sender="agent-a",
            default=None, body="Which option?", closes=None, exchange=None):
        cover = self.store.view(sender, "dossier_cover", {"message_id": parent}) if parent else None
        args = {
            "body": body, "addressees": list(people), "intent": "ask", "go_ahead": go_ahead,
            "ask_wait": {
                "root_id": cover["root_id"] if cover else None,
                "cover_revision": cover["cover_revision"] if cover else 0,
                "questions": [
                    {"actor_id": person, "text": "Which option?", "options": list(options),
                     "default": options[0] if options else default, "reason": None if options else "An open question",
                     **({"closes": closes} if closes is not None else {})}
                    for person in people
                ],
            },
        }
        if exchange is not None:
            args["exchange"] = exchange
        if parent:
            args.update(reply_to=parent, reply_without_quote="The question concerns this whole fixture.")
        return self.committed(self.command("message.post", args, target={"topic_id": topic}, actor=sender))["message_id"]

    def choose(self, ask, ordinal=1, revision=1, actor="owner", op=None):
        return self.command("message.choose", {"ordinal": ordinal}, target={"message_id": ask},
                            expected={"message_revision": revision}, actor=actor, op=op)

    def link(self, ask, actor="owner"):
        active, value = self.sql("SELECT active,value FROM ask_cover_links WHERE ask_id=? AND actor_id=?", (ask, actor))[0]
        return active, json.loads(value)

    def waiting(self, ask):
        cover = self.store.view("owner", "dossier_cover", {"message_id": ask})["cover"]
        return {(row["ask_id"], row["actor_id"]) for row in cover["waiting"]} if cover else set()

    def close_stale(self, ask, *, actor="owner", revision=1, generation=0, op=None):
        return self.command("message.close_stale", {"generation": generation}, target={"message_id": ask},
                            expected={"message_revision": revision}, actor=actor, op=op)

    def reopen_stale(self, ask, reply, *, actor="owner", op=None):
        return self.command("message.reopen_stale", {"reply_id": reply}, target={"message_id": ask},
                            actor=actor, op=op)

    def archive_roots(self, actor="owner"):
        page = self.store.view(actor, "dossier_archive", {"topic_id": "t1"})
        self.assertNotIn("error", page, page)
        return [row["message_id"] for row in page["items"]]

    def position(self, root):
        page = self.store.view("owner", "stack_positions", {"topic_id": "t1", "message_ids": [root]})
        return page["items"][0]["stack_position"]

    def test_mark_done_archives_only_for_the_chooser_and_can_be_undone(self):
        version = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": "other-reader", "present": True},
                                    {"workspace_id": "w1"}, {"workspace_revision": version}))
        self.participation("other-reader", True)
        root = self.ask(people=("other-reader",))
        ask = self.ask(parent=root, options=("Looks right · Mark done", "Something's off"), closes=0)
        self.committed(self.command("message.mark", {"marked": True}, {"message_id": root}, {"mark_revision": 0}))
        old_state = self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]["state"]
        self.committed(self.command("stack.place", {"key": 42.25}, {"message_id": root}, {"place_revision": 0}))
        order_key = self.position(root)["order_key"]
        self.assertEqual(order_key, 42.25)
        answered = self.choose(ask, 0, op="choose-and-close")
        receipt = self.committed(answered)
        reply = receipt["choice"]["reply_id"]
        through = self.sql("SELECT seq FROM messages WHERE id=?", (reply,))[0][0]
        archived = receipt["archived"]
        self.assertEqual(archived, {"root_id": root, "through": through, "aside_revision": 1,
                                    "before": {"below": False, "order_key": order_key}})
        self.assertIs(archived["before"]["below"], False)
        self.assertEqual(answered, self.choose(ask, 0, op="choose-and-close"))
        self.assertEqual(self.archive_roots(), [root])
        self.assertEqual(self.archive_roots("other-reader"), [])
        done = {"ask_id": ask, "reply_id": reply}
        archive = self.store.view("owner", "dossier_archive", {"topic_id": "t1"})
        self.assertEqual(archive["items"][0]["aside_done"], done)
        for actor, expected in (("owner", done), ("other-reader", None)):
            positions = self.store.view(actor, "stack_positions", {"topic_id": "t1", "message_ids": [root]})
            self.assertEqual(positions["items"][0]["stack_position"].get("aside_done"), expected)
        feed = self.store.view("owner", "topic_dossiers", {"topic_id": "t1"})
        self.assertNotIn(root, [item["root_id"] for item in feed["dossiers"]])
        self.assertFalse(self.sql("SELECT 1 FROM deliveries WHERE message_id=? "
                                  "AND recipient_id='owner' AND state='pending'", (ask,)))
        self.assertEqual(self.store.view("owner", "marks", {"topic_id": "t1"})["items"], [])
        self.assertTrue(self.sql("SELECT 1 FROM deliveries WHERE message_id=? "
                                 "AND recipient_id='other-reader' AND state='pending'", (root,)))
        (raw,), = self.sql("SELECT value FROM message_acts WHERE message_id=? AND kind='aside' AND owner='owner'", (root,))
        self.assertEqual(json.loads(raw)["done"], {"ask_id": ask, "reply_id": reply})
        self.assertEqual(self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]["state"], old_state)
        self.assertEqual(self.store.view("owner", "for_you", {})["count"], 0)
        self.assertEqual(self.store.view("other-reader", "for_you", {})["count"], 1)

        self.rejected(self.command("stack.aside", {"through": None}, {"message_id": root},
                                   {"aside_revision": 0}), "REVISION_CONFLICT")
        self.committed(self.command("stack.aside", {"through": None, "key": archived["before"]["order_key"]},
                                    {"message_id": archived["root_id"]}, {"aside_revision": archived["aside_revision"]}))
        self.assertEqual(self.archive_roots(), [])
        restored = self.position(root)
        self.assertNotIn("aside_done", restored)
        self.assertFalse(restored["below"])
        self.assertEqual(restored["order_key"], order_key)
        active, link = self.link(ask)
        self.assertEqual((active, link["choice"]), (0, receipt["choice"]))

    def test_closing_an_archived_ask_preserves_its_prior_position_on_replay(self):
        ask = self.ask(options=("Looks right · Mark done", "Keep open"), closes=0)
        target = {"message_id": ask}
        through = self.sql("SELECT seq FROM messages WHERE id=?", (ask,))[0][0]
        self.committed(self.command("stack.aside", {"through": through}, target, {"aside_revision": 0}))
        before = self.position(ask)
        self.assertTrue(before["below"])
        answered = self.choose(ask, 0, op="already-archived")
        archived = self.committed(answered)["archived"]
        self.assertIs(archived["before"]["below"], True)
        self.assertEqual(archived["before"]["order_key"], before["order_key"])
        self.assertEqual(archived["aside_revision"], 2)
        self.assertEqual(self.archive_roots(), [ask])
        self.committed(self.command("stack.aside", {"through": None}, target, {"aside_revision": 2}))
        self.assertNotEqual(self.position(ask)["order_key"], before["order_key"])
        self.assertEqual(self.choose(ask, 0, op="already-archived"), answered)
        self.assertEqual(self.archive_roots(), [])

    def test_closing_a_returned_dossier_uses_the_live_position_despite_the_old_aside(self):
        root = self.ask()
        through = self.sql("SELECT seq FROM messages WHERE id=?", (root,))[0][0]
        self.committed(self.command("stack.aside", {"through": through}, {"message_id": root}, {"aside_revision": 0}))
        ask = self.ask(parent=root, options=("Looks right · Mark done", "Keep open"), closes=0)
        before = self.position(root)
        self.assertEqual(before["through"], through)
        self.assertFalse(before["below"])
        archived = self.committed(self.choose(ask, 0))["archived"]
        self.assertEqual(archived["before"], {"below": False, "order_key": before["order_key"]})
        self.assertEqual(self.archive_roots(), [root])

    def test_direct_mark_done_preserves_the_question_and_other_readers(self):
        version = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": "other-reader", "present": True},
                                    {"workspace_id": "w1"}, {"workspace_revision": version}))
        ask = self.ask(people=("owner", "other-reader"))
        views = {"topic_id": "t1"}
        target = {"message_id": ask}
        other_before = self.store.view("other-reader", "topic_dossiers", views)["counts"]
        through = self.sql("SELECT seq FROM messages WHERE id=?", (ask,))[0][0]
        receipt = self.command("stack.aside", {"through": through, "done": True, "clear_new": True}, target,
                               {"aside_revision": 0}, op="mark-done-from-menu")
        self.assertEqual(self.committed(receipt)["done"], {"manual": True, "operation_id": "mark-done-from-menu"})
        self.assertEqual(self.command("stack.aside", {"through": through, "done": True, "clear_new": True}, target,
                                      {"aside_revision": 0}, op="mark-done-from-menu"), receipt)
        self.assertEqual(self.archive_roots(), [ask])
        self.assertEqual(self.waiting(ask), {(ask, "owner"), (ask, "other-reader")})
        self.assertEqual(self.archive_roots("other-reader"), [])
        self.assertEqual(self.store.view("other-reader", "topic_dossiers", views)["counts"], other_before)
        self.assertEqual(self.store.view("owner", "for_you", {})["count"], 0)
        self.assertEqual(self.store.view("other-reader", "for_you", {})["count"], 1)
        self.committed(self.command("message.thumb", {"thumbed": True}, target, {"thumb_revision": 0}, actor="agent-b"))
        self.assertEqual(self.archive_roots(), [ask])
        self.committed(self.command("message.post", {"body": "A real follow-up.", "reply_to": ask, "intent": "tell",
                                     "addressees": ["owner"], "reply_without_quote": "Follow up on the fixture."},
                                    {"topic_id": "t1"}, actor="agent-a"))
        self.assertEqual(self.archive_roots(), [])

    def test_manual_done_uses_the_existing_choice_acknowledgement_rule(self):
        self.check_done_across_midnight(legacy=False)

    def test_first_acknowledgement_of_an_undated_done_keeps_it_undated(self):
        self.check_done_across_midnight(legacy=True)

    def check_done_across_midnight(self, *, legacy):
        midnight = 1_798_848_000_000  # 2027-01-02 UTC
        ask = self.ask()
        chosen = self.committed(self.choose(ask, 0))
        self.assertNotIn("archived", chosen)
        reply = chosen["choice"]["reply_id"]
        through = self.sql("SELECT seq FROM messages WHERE id=?", (reply,))[0][0]
        target = {"message_id": ask}
        done = {"manual": True, "operation_id": "manual-after-choice"}

        def mark(boundary, revision, op):
            return self.command("stack.aside", {"through": boundary, "done": True}, target,
                                {"aside_revision": revision}, op=op)

        with mock.patch("aim_next.stacks._now_ms", return_value=midnight - 1):
            first = mark(through, 0, done["operation_id"])
        self.assertEqual(self.committed(first)["done"], done)
        if legacy:
            # Reconstruct a pre-upgrade aside before the first acknowledgement.
            self.sql("UPDATE message_acts SET value=json_remove(value,'$.done_ms') "
                     "WHERE message_id=? AND kind='aside' AND owner='owner'", (ask,))
        else:
            self.assertEqual(first["result"].get("done_ms"), midnight - 1)
        with mock.patch("aim_next.stacks._now_ms", return_value=midnight + 1):
            self.committed(self.command("message.post", {"body": "Thank you for checking.", "reply_to": reply,
                                         "intent": "tell", "addressees": ["owner"],
                                         "reply_without_quote": "A short acknowledgement."}, {"topic_id": "t1"}, actor="agent-a"))
        archived = self.store.view("owner", "dossier_archive", {"topic_id": "t1", "fold": "done"})["items"][0]
        self.assertEqual(archived["message_id"], ask)
        self.assertEqual(archived["aside_revision"], 2)
        rows = self.sql("SELECT value,at_ms FROM message_acts WHERE message_id=? AND kind='aside' "
                        "AND owner='owner' ORDER BY revision", (ask,))
        self.assertEqual([at for _, at in rows], [midnight - 1, midnight + 1])
        with mock.patch("aim_next.stacks._now_ms", return_value=midnight + 2):
            again = self.committed(mark(archived["through"], 2, "repeat"))
        self.assertFalse(again["changed"])
        for value in [json.loads(raw) for raw, _ in rows] + [again]:
            self.assertEqual(value["done"], done)
            if legacy:
                self.assertNotIn("done_ms", value)
            else:
                self.assertEqual(value.get("done_ms"), midnight - 1)
        for view in (archived, self.position(ask)):
            self.assertEqual(view["aside_done"], done)
            if legacy:
                self.assertNotIn("aside_done_ms", view)
            else:
                self.assertEqual(view.get("aside_done_ms"), midnight - 1)
        self.committed(self.command("stack.aside", {"through": None}, target, {"aside_revision": 2}))
        self.assertNotIn("aside_done_ms", self.position(ask))
        with mock.patch("aim_next.stacks._now_ms", return_value=midnight + 3):
            fresh = self.committed(mark(archived["through"], 3, "done-again"))
        self.assertEqual(fresh["done"], {"manual": True, "operation_id": "done-again"})
        self.assertEqual(fresh.get("done_ms"), midnight + 3)
        self.assertEqual(self.position(ask).get("aside_done_ms"), midnight + 3)
        self.assertEqual(mark(through, 0, done["operation_id"]), first)

    def test_manual_done_undo_keeps_the_reset_position_and_fences_trash(self):
        root = self.ask()
        target = {"message_id": root}
        args = {"topic_id": "t1", "message_ids": [root]}
        position = lambda: self.store.view("owner", "stack_positions", args)["items"][0]["stack_position"]
        original = position()
        self.committed(self.command("stack.place", {"key": 42}, target, {"place_revision": 0}))
        before = position()
        self.assertNotEqual(before["order_key"], before["order_entry_key"])
        through = self.sql("SELECT seq FROM messages WHERE id=?", (root,))[0][0]
        self.committed(self.command("stack.aside", {"through": through, "done": True}, target, {"aside_revision": 0},
                                    op="menu-mark"))
        undo = {"through": None, "undo_done": "menu-mark"}
        self.committed(self.command("stack.trash", {"trashed": True}, target, {"trash_revision": 0}))
        self.rejected(self.command("stack.aside", undo, target, {"aside_revision": 1}), "REVISION_CONFLICT")
        self.committed(self.command("stack.trash", {"trashed": False}, target, {"trash_revision": 1}))
        self.rejected(self.command("stack.aside", {**undo, "undo_done": "another-mark"}, target,
                                   {"aside_revision": 1}), "REVISION_CONFLICT")
        self.committed(self.command("stack.aside", undo, target, {"aside_revision": 1}))
        restored = position()
        for key in ("order_key", "order_entry_key", "order_tie"):
            self.assertEqual(restored[key], before[key])
        self.committed(self.command("stack.place", {"key": None}, target, {"place_revision": 1}))
        self.assertEqual(position()["order_key"], original["order_key"])

    def test_direct_mark_done_keeps_a_starred_dossier_in_the_dock(self):
        root = self.ask()
        target = {"message_id": root}
        through = self.sql("SELECT seq FROM messages WHERE id=?", (root,))[0][0]
        self.committed(self.command("message.star", {"starred": True}, target, {"star_revision": 0}))
        self.committed(self.command("stack.aside", {"through": through, "done": True, "clear_new": True}, target,
                                    {"aside_revision": 0}))
        self.assertEqual(self.archive_roots(), [])
        view = self.store.view("owner", "topic_open_dossiers", {"topic_id": "t1"})
        row = next(row for row in view["items"] if row["root_id"] == root)
        self.assertTrue(row["kept"])
        self.assertTrue(row["done"])
        self.committed(self.command("message.star", {"starred": False}, target, {"star_revision": 1}))
        page = self.store.view("owner", "dossier_archive", {"topic_id": "t1"})
        self.assertTrue(page["items"][0]["aside_done"]["manual"])
        self.committed(self.command("stack.aside", {"through": None}, target, {"aside_revision": 1}))
        self.assertEqual(self.archive_roots(), [])
        view = self.store.view("owner", "topic_open_dossiers", {"topic_id": "t1"})
        row = next(row for row in view["items"] if row["root_id"] == root)
        self.assertNotIn("done", row)

    def test_plain_stale_and_trash_choices_do_not_archive(self):
        options = ("Looks right · Mark done", "Something's off", "Looks right")
        for ordinal in (1, 2):
            ask = self.ask(options=options, closes=0)
            self.assertNotIn("archived", self.committed(self.choose(ask, ordinal)))
        stale = self.ask(options=options, closes=0)
        self.assertNotIn("archived", self.committed(self.close_stale(stale)))
        trashed = self.ask(options=options, closes=0)
        self.committed(self.command("stack.trash", {"trashed": True}, {"message_id": trashed}, {"trash_revision": 0}))
        self.assertNotIn("archived", self.committed(self.choose(trashed, 0)))
        self.assertEqual(self.archive_roots(), [])
        self.assertEqual(self.sql("SELECT message_id FROM message_acts WHERE kind='aside'"), [])

    def test_mark_done_cannot_archive_a_different_dossier_after_a_join(self):
        closing = self.ask(options=("Looks right · Mark done", "Keep open"), closes=0)
        unrelated = self.ask(sender="agent-b")
        self.committed(self.command("stack.join", {"into": unrelated}, {"message_id": closing}, {"join_revision": 0}))
        receipt = self.committed(self.choose(closing, 0))
        self.assertNotIn("archived", receipt)
        self.assertEqual(self.archive_roots(), [])
        self.assertTrue(self.sql("SELECT 1 FROM deliveries WHERE message_id=? "
                                 "AND recipient_id='owner' AND state='pending'", (unrelated,)))
        self.assertEqual(self.link(closing)[0], 0)
        self.assertEqual(self.link(unrelated)[0], 1)

    def test_mark_done_shelves_a_starred_dossier(self):
        ask = self.ask(options=("Looks right · Mark done", "Keep open"), closes=0)
        self.committed(self.command("message.star", {"starred": True}, {"message_id": ask}, {"star_revision": 0}))
        receipt = self.committed(self.choose(ask, 0))
        self.assertEqual(receipt.get("archived", {}).get("root_id"), ask)
        self.assertEqual(self.archive_roots(), [ask])
        dock = self.store.view("owner", "topic_open_dossiers", {"topic_id": "t1"})
        self.assertNotIn(ask, [item["root_id"] for item in dock["items"]])
        archive = self.store.view("owner", "dossier_archive", {"topic_id": "t1"})
        self.assertTrue(archive["items"][0]["starred"])
        self.assertEqual(archive["items"][0]["aside_done"]["ask_id"], ask)
        feed = self.store.view("owner", "topic_opening", {"topic_id": "t1"})["feed"]
        self.assertEqual(feed["done_recent"], [
            {"message_id": ask, "done_ms": archive["items"][0]["aside_done_ms"]}])
        self.assertEqual((dock["counts"]["archived"], dock["counts"]["done"]), (1, 1))
        for fold, expected in (("done", [ask]), ("archived", [])):
            page = self.store.view("owner", "dossier_archive", {"topic_id": "t1", "fold": fold})
            self.assertEqual([item["message_id"] for item in page["items"]], expected)
        feed = self.store.view("owner", "topic_dossiers", {"topic_id": "t1"})
        self.assertNotIn(ask, [item["root_id"] for item in feed["dossiers"]])

    def test_written_default_reply_settles_the_ask_without_starting_another(self):
        other = self.ask(sender="agent-b")
        ask = self.ask(parent=other)
        self.assertTrue(self.source({"kind": "message", "id": ask})["question"]["can_answer_by_reply"])
        sent = self.send("i'm going to hold on this decision for now, ask me again tomorrow morning",
                         addressees=["agent-a"], intent="reply_default")
        self.assertEqual(self.sql("SELECT intent, reply_to FROM messages WHERE id=?", (sent["id"],)), [("tell", ask)])
        answer = self.source({"kind": "message", "id": sent["id"]})
        self.assertEqual(sent["receipt"]["result"]["answered_ask"], {"id": ask, "at_ms": answer["sent_ms"]})
        self.assertEqual(self.source({"kind": "message", "id": ask})["question"]["state"], "answered")
        self.assertEqual(self.source({"kind": "message", "id": other})["question"]["waiting_on"], ["owner"])
        self.assertEqual(self.waiting(ask), {(other, "owner")})
        self.assertEqual(self.sql("SELECT actor_id FROM topic_waiting WHERE topic_id='t1'"), [("owner",)])

    def test_question_back_keeps_the_original_choices_and_cover_wait(self):
        ask = self.ask()
        back = self.send("Which dates do the options cover?", addressees=["agent-a"], intent="reply_default")["id"]

        def state(message, actor="owner"):
            return self.source({"kind": "message", "id": message}, actor)["question"]

        original = state(ask)
        self.assertEqual(original["waiting_on"], ["owner"])
        self.assertTrue(original["choice_rows"][0]["can_choose"])
        self.assertEqual(self.waiting(ask), {(ask, "owner")})
        self.assertEqual(state(back, "agent-a")["waiting_on"], ["agent-a"])

        self.committed(self.command("message.post", {
            "body": "Both options cover Friday.",
            "reply_to": back,
            "reply_without_quote": "The dates answer the whole clarification.",
            "addressees": ["owner"],
            "intent": "tell",
        }, target={"topic_id": "t1"}, actor="agent-a"))
        self.assertEqual(state(back, "agent-a")["state"], "answered")
        self.assertEqual(state(ask)["waiting_on"], ["owner"])
        self.assertEqual(self.waiting(ask), {(ask, "owner")})

        chosen = self.committed(self.choose(ask))["choice"]
        self.assertEqual(state(ask)["state"], "answered")
        self.assertEqual(self.waiting(ask), set())

        self.committed(self.command("message.retract", {}, target={"message_id": chosen["reply_id"]}))
        self.assertEqual(state(ask)["waiting_on"], ["owner"])
        self.assertEqual(self.waiting(ask), {(ask, "owner")})
        self.committed(self.choose(ask))
        self.assertEqual(state(ask)["state"], "answered")

    def test_only_an_ask_to_the_original_asker_keeps_the_cover_wait(self):
        self.participation("agent-b", True)
        for intent, recipient, body in (
            ("ask", "agent-b", "Can you book the room?"),
            ("tell", "agent-a", "The first date works."),
        ):
            with self.subTest(intent=intent, recipient=recipient):
                ask = self.ask()
                self.send(body, addressees=[recipient], intent=intent)
                self.assertEqual(self.source({"kind": "message", "id": ask})["question"]["state"], "answered")
                self.assertEqual(self.waiting(ask), set())

    def test_stale_reply_settles_only_its_wait_and_either_party_can_reopen_it(self):
        self.participation("other-reader", True)
        ask = self.ask(people=("owner", "other-reader"))
        another = self.ask(parent=ask)
        self.rejected(self.close_stale(ask, actor="agent-a"), "NOT_ASKED")
        self.rejected(self.close_stale(ask, revision=0), "REVISION_CONFLICT")
        first = self.close_stale(ask, op="close-for-testing")
        choice = self.committed(first)["choice"]
        reply = choice["reply_id"]
        self.assertEqual(self.close_stale(ask, op="close-for-testing"), first)
        self.assertEqual((choice["kind"], choice["ordinal"]), ("stale", None))
        delivery = next(item for item in self.store.view("agent-a", "deliveries", {})["items"] if item["message_id"] == reply)
        self.assertIn("thinks these choices are stale", delivery["message"]["body"])
        self.assertEqual(delivery["message"]["ask_choice"]["kind"], "stale")
        self.assertEqual(self.waiting(ask), {(ask, "other-reader"), (another, "owner")})
        read = lambda actor: self.source({"kind": "message", "id": ask}, actor)["question"]
        for actor in ("owner", "agent-a"):
            row = next(row for row in read(actor)["choice_rows"] if row["actor_id"] == "owner")
            self.assertTrue(row["can_reopen_stale"])
            self.assertFalse(row["can_choose"])
        self.rejected(self.reopen_stale(ask, reply, actor="other-reader"), "FORBIDDEN")
        reopened = self.reopen_stale(ask, reply, actor="agent-a", op="reopen-for-testing")
        self.assertEqual(self.committed(reopened)["removal"]["by"], "agent-a")
        self.assertEqual(self.reopen_stale(ask, reply, actor="agent-a", op="reopen-for-testing"), reopened)
        self.assertEqual(self.waiting(ask), {(ask, "owner"), (ask, "other-reader"), (another, "owner")})
        row = next(row for row in read("owner")["choice_rows"] if row["actor_id"] == "owner")
        self.assertTrue(row["can_choose"])
        self.assertTrue(row["can_close_stale"])
        self.assertIsNone(row["answer"])
        self.assertEqual(self.sql("SELECT ask_message_id FROM topic_waiting WHERE topic_id='t1' AND actor_id='owner'"), [(ask,)])

        self.rejected(self.close_stale(ask, op="delayed-other-device"), "REVISION_CONFLICT")
        self.assertEqual(row["stale_generation"], 1)
        next_reply = self.committed(self.close_stale(ask, generation=1))["choice"]["reply_id"]
        self.rejected(self.reopen_stale(ask, reply), "STALE_ANSWER_CHANGED")
        self.committed(self.reopen_stale(ask, next_reply))
        normal = self.committed(self.choose(ask))["choice"]["reply_id"]
        self.rejected(self.reopen_stale(ask, normal, actor="agent-a"), "STALE_ANSWER_CHANGED")

    def test_stale_go_ahead_default_restores_the_wait_and_ordinary_answer(self):
        formal = self.ask(options=(), go_ahead=True, default="Go ahead")
        plain = self.ask(options=(), go_ahead=True)
        self.rejected(self.close_stale(plain), "INVALID_ARGUMENT")
        row = self.source({"kind": "message", "id": formal})["question"]["choice_rows"][0]
        self.assertTrue(row["can_close_stale"])
        self.assertFalse(row["can_choose"])
        reply = self.committed(self.close_stale(formal))["choice"]["reply_id"]
        answer = lambda: self.command("message.answer", {"answer": "yes"}, target={"message_id": formal},
                                      expected={"answer_revision": 0})
        self.rejected(answer(), "QUESTION_NOT_WAITING")
        self.committed(self.reopen_stale(formal, reply))
        self.assertIn((formal, "owner"), self.waiting(formal))
        self.committed(answer())

    def test_an_edited_stale_reply_cannot_be_withdrawn_by_the_asker(self):
        ask = self.ask()
        reply = self.committed(self.close_stale(ask))["choice"]["reply_id"]
        self.committed(self.command("message.edit", {"body": "I now prefer the first option."},
                                    target={"message_id": reply}, expected={"message_revision": 1}))
        self.rejected(self.reopen_stale(ask, reply, actor="agent-a"), "STALE_ANSWER_CHANGED")
        question = self.source({"kind": "message", "id": ask}, "agent-a")["question"]
        self.assertFalse(question["choice_rows"][0].get("can_reopen_stale", False))
        self.assertEqual(self.waiting(ask), set())

    def test_reopen_keeps_an_open_reply_draft_and_a_later_written_answer(self):
        ask = self.ask()
        reply = self.committed(self.close_stale(ask))["choice"]["reply_id"]
        self.committed(self.command("message.edit_open", {"holder": "open-draft"}, target={"message_id": reply}))
        held = self.reopen_stale(ask, reply, actor="agent-a")
        self.rejected(held, "MESSAGE_HELD")
        self.assertFalse(held["recorded"])
        self.assertEqual(self.sql("SELECT state FROM message_edit_sessions WHERE message_id=?", (reply,)), [("open",)])
        self.committed(self.command("message.edit_close", {"holder": "open-draft"}, target={"message_id": reply}))
        self.committed(self.command("message.post", {
            "body": "The second option will work.", "reply_to": ask, "addressees": ["agent-a"], "intent": "tell",
        }, {"topic_id": "t1"}))
        self.rejected(self.reopen_stale(ask, reply, actor="agent-a"), "STALE_ANSWER_CHANGED")
        self.assertEqual(self.waiting(ask), set())
        self.assertIsNone(self.source({"kind": "message", "id": reply}).get("removal"))
        answer_row = self.source({"kind": "message", "id": ask}, "agent-a")["question"]["choice_rows"][0]
        self.assertFalse(answer_row.get("can_reopen_stale", False))

    def test_two_visible_covers_keep_separate_answer_limits_and_order(self):
        roots = [self.ask(), self.ask()]
        children = [self.ask(parent=roots[0], exchange="Topic %s" % i) for i in range(8)]
        for i, ask in enumerate(roots + children):
            self.committed(self.choose(ask, ordinal=i % 2))
        for reader in ("owner", "agent-a"):
            def acts_for(ids):
                result = self.store.view(reader, "message_acts", {"topic_id": "t1", "message_ids": ids})
                return [item["acts"] for item in result["items"]]

            separate = [acts_for([mid])[0] for mid in roots]
            self.assertEqual([len(acts["answered_choices"]) for acts in separate], [8, 1])
            self.assertEqual(acts_for(roots), separate)

    def test_literal_choice_exact_wait_and_retry(self):
        self.participation("other-reader", True)
        literal = "  @other-reader – **café**  "
        ask = self.ask(people=("owner", "other-reader"), options=(literal, literal))
        other_ask = self.ask(parent=ask)
        before = self.link(ask)[1]
        receipt = self.choose(ask, op="choose-once")
        result = self.committed(receipt)
        reply = result["choice"]["reply_id"]
        choice = {"reply_id": reply, "option": literal, "ordinal": 1}
        self.assertEqual(result, {"message_id": ask, "topic_id": "t1", "choice": choice})
        self.assertEqual(self.link(ask), (0, dict(before, choice=choice)))
        self.assertEqual(self.waiting(ask), {(ask, "other-reader"), (other_ask, "owner")})
        self.assertEqual(self.sql("SELECT ask_message_id FROM topic_waiting WHERE topic_id='t1' AND actor_id='owner'"),
                         [(other_ask,)])
        self.assertEqual(self.sql("SELECT author_id,body,reply_to,addressees,intent,private_to FROM messages WHERE id=?", (reply,)),
                         [("owner", literal, ask, '["agent-a"]', "tell", None)])
        self.assertEqual(self.source({"kind": "message", "id": reply}, actor="agent-a")["body"], literal)
        self.assertEqual(self.choose(ask, op="choose-once"), receipt)
        self.rejected(self.choose(ask, ordinal=0, op="choose-once"), "OPERATION_PAYLOAD_MISMATCH")
        self.rejected(self.choose(ask), "QUESTION_NOT_WAITING")
        self.assertEqual(self.sql("SELECT id FROM messages WHERE reply_to=? AND author_id='owner'", (ask,)), [(reply,)])

    def test_linked_choice_notifies_readers_of_exact_ask_through_resolution_and_reopen(self):
        root = self.opening['id']
        ask = self.ask(parent=root)

        def changes(actor):
            return self.sql("SELECT resource_id,version FROM changes "
                            "WHERE scope_kind='actor' AND scope_id=? AND resource_kind='question' ORDER BY seq",
                            (actor,))

        self.assertEqual(changes('owner'), [])
        reply = self.committed(self.choose(ask))['choice']['reply_id']
        value = self.source({'kind': 'message', 'id': ask})['question']['choice_rows'][0]
        self.assertEqual(value['answer']['reply_id'], reply)
        self.assertEqual(changes('owner'), changes('agent-a'))
        self.assertEqual([key for key, _ in changes('owner')], [ask])
        self.assertEqual(changes('outsider'), [])
        self.committed(self.command('message.unsend', target={'message_id': reply}))
        value = self.source({'kind': 'message', 'id': ask})['question']['choice_rows'][0]
        self.assertTrue(value['can_choose'])
        self.assertIsNone(value['answer'])
        self.assertEqual([key for key, _ in changes('owner')], [ask, ask])
        target = {'message_id': ask}
        self.committed(self.command('message.thumb', {'thumbed': True}, target=target,
                                    expected={'thumb_revision': 0}))
        self.assertNotIn('choice_rows', self.source({'kind': 'message', 'id': ask})['question'])
        self.committed(self.command('message.thumb', {'thumbed': False}, target=target,
                                    expected={'thumb_revision': 1}))
        self.assertTrue(self.source({'kind': 'message', 'id': ask})['question']['choice_rows'][0]['can_choose'])
        events = changes('owner')
        self.assertEqual([key for key, _ in events], [ask] * 4)
        versions = [version for _, version in events]
        self.assertEqual(versions, sorted(set(versions)))

    def test_invalid_actor_revision_and_position_leave_wait_unchanged(self):
        self.participation("other-reader", True)
        ask = self.ask()
        before = self.public_state()
        link = self.link(ask)
        for actor in ("agent-a", "agent-b", "other-reader"):
            self.rejected(self.choose(ask, actor=actor), "NOT_ASKED")
        self.rejected(self.choose(ask, actor="outsider"), "FORBIDDEN")
        for ordinal in (True, -1, 2, "1", None):
            self.rejected(self.choose(ask, ordinal=ordinal), "INVALID_ARGUMENT")
        self.rejected(self.choose(ask, revision=0), "REVISION_CONFLICT")
        self.rejected(self.command("message.choose", {"ordinal": 0}, target={"message_id": ask}), "INVALID_ARGUMENT")
        self.assertEqual(self.public_state(), before)
        self.assertEqual(self.link(ask), link)

    def test_active_choice_revision_advances_with_a_wording_edit(self):
        self.participation("other-reader", True)
        ask = self.ask(people=("owner", "other-reader"))
        other = self.ask(parent=ask)
        before = {actor: self.link(ask, actor)[1] for actor in ("owner", "other-reader")}
        cover = self.store.view("owner", "dossier_cover", {"message_id": ask})
        self.committed(self.command("message.edit", {"body": "Revised question?"}, target={"message_id": ask},
                                    expected={"message_revision": 1}, actor="agent-a"))
        self.rejected(self.choose(ask), "REVISION_CONFLICT")
        after = self.store.view("owner", "dossier_cover", {"message_id": ask})
        self.assertEqual(after["cover_revision"], cover["cover_revision"] + 1)
        waiting = {(row["ask_id"], row["actor_id"]): row for row in after["cover"]["waiting"]}
        self.assertEqual(waiting[(other, "owner")]["revision"], 1)
        for actor, question in before.items():
            self.assertEqual(self.link(ask, actor), (1, dict(question, revision=2)))
            self.assertEqual(waiting[(ask, actor)]["revision"], 2)
            self.assertEqual(waiting[(ask, actor)]["options"], question["options"])
        answer = self.committed(self.choose(ask, revision=2))
        self.assertEqual(answer["choice"]["option"], "Second")
        self.assertEqual(self.waiting(ask), {(ask, "other-reader"), (other, "owner")})

    def test_edit_preserves_settled_choice_and_reopened_wait_gets_current_revision(self):
        ask = self.ask()
        reply = self.committed(self.choose(ask))["choice"]["reply_id"]
        settled = self.link(ask)
        self.committed(self.command("message.edit", {"body": "Revised question?"}, target={"message_id": ask},
                                    expected={"message_revision": 1}, actor="agent-a"))
        self.assertEqual(self.link(ask), settled)
        self.committed(self.command("message.unsend", target={"message_id": reply}))
        active, question = self.link(ask)
        self.assertEqual((active, question["revision"]), (1, 2))
        self.assertNotIn("choice", question)
        self.committed(self.choose(ask, revision=2))

    def test_ineligible_questions_and_already_written_answer(self):
        with legacy_open_ask(self.store):
            no_choices = self.ask(options=())
        self.rejected(self.choose(no_choices, ordinal=0), "INVALID_ARGUMENT")
        formal = self.ask(go_ahead=True)
        self.rejected(self.choose(formal), "QUESTION_NOT_WAITING")
        ask = self.ask()
        self.committed(self.command("message.post", {"body": "My own words", "reply_to": ask}, target={"topic_id": "t1"}))
        self.rejected(self.choose(ask), "QUESTION_NOT_WAITING")
        self.assertNotIn("choice", self.link(ask)[1])
        withdrawn = self.ask()
        self.committed(self.command("message.withdraw", target={"message_id": withdrawn}, actor="agent-a"))
        self.rejected(self.choose(withdrawn), "QUESTION_NOT_WAITING")
        self.assertEqual(self.sql("SELECT count(*) FROM messages WHERE reply_to IN (?,?,?)", (no_choices, formal, withdrawn)), [(0,)])

    def test_two_concurrent_presses_publish_one_reply(self):
        ask = self.ask()
        with ThreadPoolExecutor(max_workers=2) as pool:
            presses = [pool.submit(self.choose, ask, ordinal, op="press-%s" % ordinal) for ordinal in (0, 1)]
            receipts = [press.result() for press in presses]
        self.assertCountEqual([receipt["status"] for receipt in receipts], ["committed", "rejected"])
        for ordinal, receipt in enumerate(receipts):
            if receipt["status"] == "committed":
                choice = receipt["result"]["choice"]
                self.assertEqual(choice["ordinal"], ordinal)
                self.assertEqual(self.link(ask)[1]["choice"], choice)
                self.assertEqual(self.sql("SELECT id FROM messages WHERE reply_to=?", (ask,)), [(choice["reply_id"],)])
            else:
                self.rejected(receipt, "QUESTION_NOT_WAITING")

    def test_conversation_and_thumb_undo_and_reply_removal(self):
        topic = self.store.view("owner", "conversation", {"workspace_id": "w1"})["conversation"]["topic_id"]
        ask = self.ask(topic=topic)
        target = {"message_id": ask}
        self.assertTrue(self.committed(self.command("message.thumb", {"thumbed": True}, target=target,
                                                     expected={"thumb_revision": 0}))["answered"])
        self.rejected(self.choose(ask), "QUESTION_NOT_WAITING")
        self.committed(self.command("message.thumb", {"thumbed": False}, target=target, expected={"thumb_revision": 1}))
        receipt = self.choose(ask, op="conversation-choice")
        reply = self.committed(receipt)["choice"]["reply_id"]
        self.assertEqual(self.waiting(ask), set())
        self.assertEqual(self.sql("SELECT * FROM conversation_waits WHERE ask_id=?", (ask,)), [])
        self.committed(self.command("message.unsend", target={"message_id": reply}))
        self.assertEqual(self.waiting(ask), {(ask, "owner")})
        self.assertEqual(self.sql("SELECT actor_id FROM conversation_waits WHERE ask_id=?", (ask,)), [("owner",)])
        self.assertNotIn("choice", self.link(ask)[1])
        self.assertEqual(self.choose(ask, op="conversation-choice"), receipt)
        self.assertEqual(self.committed(self.choose(ask, ordinal=0))["choice"]["option"], "First")

    def test_reopened_wait_keeps_its_original_ask_sequence_for_the_reader(self):
        self.participation("agent-b", True)
        root = self.opening["id"]
        older = self.ask(parent=root, sender="agent-a")
        newer = self.ask(parent=root, sender="agent-b")
        for thumbed, revision in ((True, 0), (False, 1)):
            self.committed(self.command("message.thumb", {"thumbed": thumbed}, target={"message_id": older},
                                        expected={"thumb_revision": revision}))
        cover = self.store.view("owner", "dossier_cover", {"message_id": root})["cover"]
        waits = {row["ask_id"]: row for row in cover["waiting"]}
        self.assertEqual(list(waits), [newer, older])
        self.assertLess(waits[older]["ask_seq"], waits[newer]["ask_seq"])
        self.assertEqual([row["ask_seq"] for row in cover["waiting"]],
                         [self.source({"kind": "message", "id": ask})["seq"] for ask in (newer, older)])
        other = self.store.view("agent-b", "dossier_cover", {"message_id": root})["cover"]
        self.assertTrue(all("ask_seq" not in row for row in other["waiting"]))

    def test_cover_projects_current_body_for_the_asked_reader_only(self):
        self.participation("other-reader", True)
        root = self.opening["id"]
        body = "Which option?\n\n**The second route is shorter.**"
        ask = self.ask(parent=root, body=body)

        def wait(actor="owner"):
            cover = self.store.view(actor, "dossier_cover", {"message_id": root})["cover"]
            return next(row for row in cover["waiting"] if row.get("ask_id") == ask)

        self.assertEqual(wait()["ask_context"], {"body": body, "revision": 1, "truncated": False})
        self.assertNotIn("ask_context", wait("other-reader"))
        self.assertNotIn("ask_context", wait("agent-a"))
        with mock.patch("aim_next.cover_values.withheld", side_effect=lambda source: source == ask):
            self.assertNotIn("ask_context", wait())
        raw = self.source({"kind": "message", "id": ask})["body"]
        self.committed(self.command("message.edit", {"body": raw + "\n\n" + "x" * 9000},
                                    target={"message_id": ask}, expected={"message_revision": 1},
                                    actor="agent-a"))
        context = wait()["ask_context"]
        self.assertEqual(context["revision"], 2)
        self.assertTrue(context["body"].startswith(body))
        self.assertLess(len(context["body"]), 9000)
        self.assertTrue(context["truncated"])
        self.committed(self.command("message.withdraw", target={"message_id": ask}, actor="agent-a"))
        cover = self.store.view("owner", "dossier_cover", {"message_id": root})["cover"]
        self.assertFalse(cover and any("ask_context" in row for row in cover["waiting"]))

    def test_failure_after_link_update_rolls_back_reply_wait_archive_and_receipt(self):
        ask = self.ask(options=("Keep open", "Looks right · Mark done"), closes=1)
        before = self.records()
        publish = self.store._command_message_choose

        def fail_after_choice(*args):
            publish(*args)
            raise RuntimeError("injected before the Core receipt")

        with mock.patch.object(self.store, "_command_message_choose", side_effect=fail_after_choice):
            with self.assertRaisesRegex(RuntimeError, "injected before the Core receipt"):
                self.choose(ask, op="interrupted-choice")
        self.assertEqual(self.records(), before)
        result = self.committed(self.choose(ask, op="interrupted-choice"))
        self.assertEqual(result["archived"]["root_id"], ask)
