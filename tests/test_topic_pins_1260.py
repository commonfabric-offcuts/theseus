from __future__ import annotations

import reader_fixture
from unittest.mock import patch

from aim_next import store as store_module
from fixtures.scale_1250 import construction_batch


class TopicPinsCase(reader_fixture.ReaderCase):
    def post(self, body, actor="owner", **args):
        if actor in ("agent-a", "agent-b") and args.get("reply_to"):
            args["reply_without_quote"] = "Fixture branch reply"
        return self.committed(self.command("message.post", dict(body=body, **args),
                                           target={"topic_id": "t1"}, actor=actor))["message_id"]

    def set_pin(self, message, kind="dossier", pinned=True, *, actor="owner", topic="t1"):
        return self.command("topic_pin.set", {"kind": kind, "pinned": pinned},
                            target={"topic_id": topic, "message_id": message}, actor=actor)

    def pins(self, actor="owner", topic="t1"):
        answer = self.store.view(actor, "topic_pins", {"topic_id": topic})
        self.assertNotIn("error", answer, answer)
        return answer["pins"]

    def test_pins_are_private_ordered_and_idempotent(self):
        self.participation("other-reader", True)
        first, second = self.post("First"), self.post("Second")
        before = self.public_state()
        self.assertTrue(self.committed(self.set_pin(second))["changed"])
        self.committed(self.set_pin(first, "cover"))
        self.assertFalse(self.committed(self.set_pin(second))["changed"])
        self.assertEqual(self.public_state(), before)
        self.assertEqual([(p["kind"], p["id"], p["title"]) for p in self.pins()],
                         [("dossier", second, "Second"), ("cover", first, "First")])
        self.assertEqual(self.pins("other-reader"), [])
        self.committed(self.set_pin(second, pinned=False, actor="other-reader"))
        self.assertEqual([p["id"] for p in self.pins()], [second, first])
        self.rejected(self.set_pin(first, actor="agent-a"), "FORBIDDEN")

    def test_pin_changes_reach_only_the_acting_readers_topic_window(self):
        reader = "other-reader"
        self.participation(reader, True)
        mid = self.post("Only the reader's other tabs should refresh")
        before = self.public_state()

        def checkpoint(actor):
            scope = {"kind": "actor", "id": actor}
            return self.store.view(actor, "changes", {"scope": scope})["checkpoint"]

        def window(cursor):
            query = {"scope": cursor["scope"], "cursor": cursor, "pin_topic": "t1", "include_wakes": True}
            page = self.store.view(cursor["actor_id"], "changes", {"windows": [query]})["windows"][0]
            self.assertNotIn("wakes", page)
            return page["items"]

        other = checkpoint("owner")
        for pinned, changed in ((True, True), (True, False), (False, True), (False, False)):
            with self.subTest(pinned=pinned, changed=changed):
                cursor = checkpoint(reader)
                result = self.committed(self.set_pin(mid, pinned=pinned, actor=reader))
                self.assertEqual(result["changed"], changed)
                self.assertEqual(window(other), [])
                self.assertEqual([(i["resource_kind"], i["resource_id"], i["pin_hit"]) for i in window(cursor)],
                                 [("topic_pins", "t1", True)] if changed else [])
                query = {"scope": cursor["scope"], "cursor": cursor, "pin_topic": "t2"}
                self.assertEqual([i["pin_hit"] for i in self.store.view(reader, "changes", query)["items"]],
                                 [False] if changed else [])
        # No additional signals in a public scope or another reader's queue.
        self.assertEqual(self.sql("SELECT scope_kind,scope_id FROM changes WHERE seq>?", (other["after_seq"],)),
                         [("actor", reader), ("actor", reader)])
        self.assertEqual(self.public_state(), before)

    def test_opening_card_cover_and_dossier_keep_independent_identities(self):
        root = self.post("Meet near the trailhead", actor="agent-a")
        self.committed(self.command("stack.name", {"name": "Saturday hike"}, target={"message_id": root},
                                    expected={"name_revision": 0}))
        for kind in ("dossier", "cover", "message"):
            self.assertTrue(self.committed(self.set_pin(root, kind))["changed"])
        self.assertFalse(self.committed(self.set_pin(root, "message"))["changed"])
        self.assertEqual([(p["id"], p["kind"], p["title"]) for p in self.pins()], [
            (root, "dossier", "Saturday hike"), (root, "cover", "Saturday hike"),
            (root, "message", "Meet near the trailhead")])
        message = self.pins()[-1]
        name = self.sql("SELECT name FROM actors WHERE id=?", ("agent-a",))[0][0]
        self.assertEqual((message["author_id"], message["author_name"], message["root_id"]),
                         ("agent-a", name, root))
        self.assertEqual((message["replies"], message["unread"]), (0, 0))
        for remove, remaining in (("dossier", ["cover", "message"]), ("message", ["cover", "dossier"]),
                                  ("cover", ["dossier", "message"])):
            self.committed(self.set_pin(root, remove, pinned=False))
            self.assertEqual([p["kind"] for p in self.pins()], remaining)
            self.committed(self.set_pin(root, remove))

    def test_message_pin_times_follow_the_message_and_leave_the_pin_order_alone(self):
        mid = self.post("Original words")
        self.committed(self.set_pin(mid, "cover"))
        self.committed(self.set_pin(mid, "message"))
        sent = self.sql("SELECT sent_ms FROM messages WHERE id=?", (mid,))[0][0]
        cover, message = self.pins()
        self.assertNotIn("sent_ms", cover)
        self.assertNotIn("edited_ms", cover)
        self.assertEqual(message["sent_ms"], sent)
        self.assertIsNone(message["edited_ms"])
        for revision in (1, 2):
            self.committed(self.command("message.edit", {"body": "New words " + str(revision)},
                                        {"message_id": mid}, {"message_revision": revision}))
            edited = self.sql("SELECT edited_ms FROM message_revisions WHERE message_id=? AND revision=?",
                              (mid, revision + 1))[0][0]
            changed = self.pins()[1]
            self.assertEqual((changed["sent_ms"], changed["edited_ms"], changed["pinned_ms"]),
                             (sent, edited, message["pinned_ms"]))

    def test_pins_use_the_first_readable_line_before_a_table(self):
        root = self.post("> Old words\n\n![Picture](https://example.invalid/tide.png)\n"
                         "**Check the harbor schedule.**\n\n| Tide | Time |\n| --- | --- |\n| High | Nine |")
        for kind in ("message", "dossier", "cover"):
            self.committed(self.set_pin(root, kind))
        for _ in range(2):
            self.assertEqual([(pin["kind"], pin["title"]) for pin in self.pins()],
                             [(kind, "Check the harbor schedule.") for kind in ("message", "dossier", "cover")])

    def test_table_first_pins_use_plain_cells_and_named_dossiers_keep_their_name(self):
        root = self.post("| **Tide** | [Time](https://example.invalid/tide) |\n"
                         "| :--- | ---: |\n| High | Nine |")
        for kind in ("message", "dossier", "cover"):
            self.committed(self.set_pin(root, kind))
        self.assertEqual([pin["title"] for pin in self.pins()], ["Tide Time"] * 3)
        self.committed(self.command("stack.name", {"name": "Harbor plan"}, target={"message_id": root},
                                    expected={"name_revision": 0}))
        self.assertEqual([pin["title"] for pin in self.pins()], ["Tide Time", "Harbor plan", "Harbor plan"])

    def test_nonprose_pin_titles_use_the_existing_fallbacks(self):
        root = self.post("> Quoted words\n\n![Picture](https://example.invalid/tide.png)")
        for kind in ("message", "dossier", "cover"):
            self.committed(self.set_pin(root, kind))
        self.assertEqual([pin["title"] for pin in self.pins()], ["Message", "Untitled dossier", "Untitled dossier"])

    def test_table_without_a_dash_row_supplies_pin_titles(self):
        root = self.post("Tide | Time | Place\n\nHigh | Nine | Pier")
        for kind in ("message", "dossier", "cover"):
            self.committed(self.set_pin(root, kind))
        for _ in range(2):
            self.assertEqual([pin["title"] for pin in self.pins()], ["Tide Time Place"] * 3)

    def test_opening_card_reply_counts_preserve_aside_and_reopening(self):
        root = self.post("Departure time")
        self.committed(self.set_pin(root, "message"))
        self.committed(self.set_pin(root))
        reply = self.post("Nine", reply_to=root)
        seq = self.sql("SELECT seq FROM messages WHERE id=?", (reply,))[0][0]
        self.committed(self.command("stack.aside", {"through": seq, "done": True}, target={"message_id": root},
                                    expected={"aside_revision": 0}))
        card, dossier = self.pins()
        self.assertEqual((card["replies"], card["unread"], card["dimmed"], dossier["dimmed"]), (1, 0, True, True))
        self.post("Nine works for me", actor="agent-a", reply_to=reply, addressees=["owner"], intent="tell")
        card, dossier = self.pins()
        self.assertEqual((card["replies"], card["unread"], dossier["unread"]), (2, 1, 1))
        self.assertFalse(card["dimmed"])
        self.assertFalse(dossier["dimmed"])

    def test_reply_pin_uses_the_feed_unread_and_tracks_changes(self):
        root = self.post("Dossier")
        reply = self.post("A reply", reply_to=root)
        self.rejected(self.set_pin(reply, "cover"), "INVALID_ARGUMENT")
        self.rejected(self.set_pin(reply), "INVALID_ARGUMENT")
        self.committed(self.set_pin(root))
        self.committed(self.set_pin(reply, "message"))
        first = self.post("New reply on the same branch", actor="agent-a", reply_to=reply)
        self.post("New reply elsewhere", actor="agent-a", reply_to=root)
        dossier, message = self.pins()
        self.assertEqual((dossier["unread"], message["unread"], message["replies"]), (2, 1, 1))
        seq = self.sql("SELECT seq FROM messages WHERE id=?", (first,))[0][0]
        sighting = {"from_seq": seq, "seq": seq, "seen_revisions": {first: 1}}
        self.post("Another reply on the branch", actor="agent-a", reply_to=reply)
        seen = self.committed(self.command("topic.read_through", sighting, target={"topic_id": "t1"}))
        self.assertEqual(seen["seen_revisions"], {first: 1})
        dossier, message = self.pins()
        self.assertEqual((dossier["unread"], message["unread"], message["replies"]), (2, 1, 2))

    def test_trash_and_restore_keep_the_pin(self):
        root = self.post("Keep this")
        self.committed(self.set_pin(root))
        self.committed(self.command("stack.trash", {"trashed": True}, target={"message_id": root},
                                    expected={"trash_revision": 0}))
        self.assertEqual(self.pins(), [])
        self.committed(self.command("stack.trash", {"trashed": False}, target={"message_id": root},
                                    expected={"trash_revision": 1}))
        self.assertEqual(self.pins()[0]["id"], root)

    def test_cap_keeps_existing_rows_and_allows_unpin(self):
        for index in range(50):
            self.committed(self.set_pin(self.post(f"Pin {index}")))
        originals = self.pins()
        overflow = self.post("Overflow")
        self.rejected(self.set_pin(overflow), "PIN_LIMIT")
        self.assertEqual(self.pins(), originals)
        self.committed(self.set_pin(originals[0]["id"], pinned=False))
        self.committed(self.set_pin(overflow))
        self.assertEqual([p["id"] for p in self.pins()], [p["id"] for p in originals[1:]] + [overflow])

    def test_moved_pins_keep_the_source_scope_and_only_show_readable_destinations(self):
        self.participation("other-reader", True)
        root = self.post("Words owned by the moved dossier")
        self.committed(self.set_pin(root))
        self.committed(self.set_pin(root, "cover", actor="other-reader"))
        self.committed(self.command("opening.save", {
            "workspace_id": "w1", "topic_id": "t2", "title": "Private destination",
            "participants": [], "body": "", "attachments": [],
        }, target={"opening_id": "destination"}, expected={"opening_revision": 0}))
        self.committed(self.command("opening.publish", target={"opening_id": "destination"},
                                    expected={"opening_revision": 1}))
        self.committed(self.command("stack.move", {"topic_id": "t2"}, target={"message_id": root},
                                    expected={"source_topic_id": "t1", "move_revision": 0}))
        self.assertEqual(self.pins()[0]["destination"]["title"], "Private destination")
        self.assertEqual(self.pins(topic="t2"), [])
        hidden = self.pins("other-reader")[0]
        self.assertEqual(set(hidden), {"id", "kind", "pinned_ms", "moved", "destination"})
        self.assertIsNone(hidden["destination"])
        self.committed(self.set_pin(root, "cover", pinned=False, actor="other-reader"))
        self.assertEqual(self.pins("other-reader"), [])

    def test_named_cover_follows_its_dossier_and_archival(self):
        root = self.post("First words", actor="agent-a")
        name = "A" * 60
        self.committed(self.command("stack.name", {"name": name}, target={"message_id": root},
                                    expected={"name_revision": 0}))
        self.committed(self.set_pin(root, "cover"))
        self.assertEqual(self.pins()[0]["title"], name)
        position = self.store.view("owner", "stack_positions", {"topic_id": "t1", "message_ids": [root]})
        first_revision = position["items"][0]["stack_position"]["cover_revision"]
        for revision, text in enumerate(["First cover", "Revised cover"], first_revision):
            args = {"stands": text}
            self.committed(self.command("stack.cover", args, target={"message_id": root},
                                        expected={"cover_revision": revision}, actor="agent-a"))
            pin = self.pins()[0]
            self.assertEqual(pin["root_id"], root)
            self.assertNotIn(text, str(pin))
            page = self.store.view("owner", "topic_messages", {"topic_id": "t1", "message_ids": [pin["root_id"]]})
            self.assertEqual(page["items"][0]["acts"]["cover"]["stands"], text)
        pos = self.sql("SELECT seq FROM messages WHERE id=?", (root,))[0][0]
        self.committed(self.command("stack.aside", {"through": pos, "done": True}, target={"message_id": root},
                                    expected={"aside_revision": 0}))
        self.assertTrue(self.pins()[0]["dimmed"])
        self.post("A new reply to you", actor="agent-a", reply_to=root, addressees=["owner"], intent="tell")
        self.assertFalse(self.pins()[0]["dimmed"])

    def test_retracted_reply_keeps_order_without_disclosing_words(self):
        root = self.post("Root")
        reply = self.post("Words about to be retracted", reply_to=root)
        self.committed(self.set_pin(reply, "message"))
        self.assertEqual(self.pins()[0]["title"], "Words about to be retracted")
        self.committed(self.command("message.retract", target={"message_id": reply}))
        row = self.pins()[0]
        self.assertEqual((row["id"], row["title"]), (reply, "Retracted message"))
        self.assertNotIn("about to be retracted", str(row))

    def test_an_unreadable_whisper_never_enters_the_pin_store(self):
        self.participation("other-reader", True)
        hidden = self.post("Private words", whisper=True, addressees=["agent-a"])
        self.rejected(self.set_pin(hidden, actor="other-reader"), "FORBIDDEN")
        self.assertEqual(self.pins("other-reader"), [])

    def test_withdrawn_ask_pin_keeps_only_the_public_placeholder(self):
        root = self.post("The first message")
        ask = self.post("The sensitive ask body", reply_to=root, addressees=["agent-a"], intent="ask")
        self.committed(self.set_pin(ask, "message"))
        self.assertEqual(self.pins()[0]["title"], "The sensitive ask body")
        self.committed(self.command("message.withdraw", target={"message_id": ask}))
        withdrawn = self.pins()[0]
        self.assertEqual(withdrawn["title"], "Withdrawn message")
        self.assertNotIn("sent_ms", withdrawn)
        self.assertNotIn("edited_ms", withdrawn)

    def test_an_unsent_pin_does_not_take_the_last_space(self):
        stale = self.post("Unopened source")
        self.committed(self.set_pin(stale))
        for n in range(49):
            self.committed(self.set_pin(self.post(f"Visible pin {n}")))
        self.committed(self.command("message.unsend", target={"message_id": stale}))
        self.assertEqual(len(self.pins()), 49)
        self.committed(self.set_pin(self.post("Last available slot")))
        self.assertEqual(len(self.pins()), 50)

    def test_reply_pin_counts_only_visible_replies(self):
        self.participation("other-reader", True)
        root = self.post("Opening words")
        self.committed(self.set_pin(root))
        branch = self.post("Actual pin branch", reply_to=root)
        self.committed(self.set_pin(branch, "message"))
        self.post("A private reply", actor="other-reader", reply_to=branch,
                  whisper=True, addressees=["agent-b"])
        self.post("A visible reply", actor="agent-a", reply_to=branch, addressees=["owner"], intent="tell")
        message = self.pins()[1]
        self.assertEqual((message["unread"], message["replies"]), (1, 1))

    def test_summary_reads_batch_pin_targets_in_a_large_topic(self):
        roots = [self.post(f"Pinned dossier {n}") for n in range(7)]
        with construction_batch(self.path):
            for n in range(600):
                self.post(f"Unrelated dossier {n}")
        self.committed(self.set_pin(roots[0]))
        original = store_module._connect
        statements = []

        def traced(*args, **kwargs):
            db, runtime = original(*args, **kwargs)
            db.set_trace_callback(statements.append)
            return db, runtime

        with patch.object(store_module, "_connect", traced):
            self.assertEqual(len(self.pins()), 1)
        one = len(statements)
        for root in roots[1:]:
            self.committed(self.set_pin(root))
        statements.clear()
        with patch.object(store_module, "_connect", traced):
            self.assertEqual([pin["id"] for pin in self.pins()], roots)
        self.assertEqual(len(statements), one, "six added roots need no extra store round trips")
        self.assertTrue(any("json_each" in sql for sql in statements))
