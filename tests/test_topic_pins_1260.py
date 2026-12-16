from __future__ import annotations

import reader_fixture


class TopicPinsCase(reader_fixture.ReaderCase):
    def post(self, body, actor="owner", **args):
        if actor != "owner" and args.get("reply_to"):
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

    def test_reply_pin_uses_the_feed_unread_and_tracks_changes(self):
        root = self.post("Dossier")
        reply = self.post("A reply", reply_to=root)
        self.rejected(self.set_pin(root, "message"), "INVALID_ARGUMENT")
        self.rejected(self.set_pin(reply), "INVALID_ARGUMENT")
        self.committed(self.set_pin(root))
        self.committed(self.set_pin(reply, "message"))
        self.post("New reply on the same branch", actor="agent-a", reply_to=reply)
        self.post("New reply elsewhere", actor="agent-a", reply_to=root)
        dossier, message = self.pins()
        self.assertEqual((dossier["unread"], message["unread"], message["replies"]), (2, 1, 1))
        self.post("Another reply on the branch", actor="agent-a", reply_to=reply)
        self.assertEqual(self.pins()[1]["replies"], 2)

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
