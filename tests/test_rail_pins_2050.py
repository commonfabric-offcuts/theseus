from __future__ import annotations

import sqlite3
from unittest.mock import patch

import reader_fixture
from tests.historical_fixture import post_fields
import test_topic_pins_1260
from aim_next.topic_pins import _key, _save_pins


class RailPinsCase(reader_fixture.ReaderCase):
    set_pin = test_topic_pins_1260.TopicPinsCase.set_pin

    def post(self, body, actor="owner", **args):
        if actor == "agent-a" and args.get("reply_to"):
            args["no_exchange"] = "Test an ordinary unlabelled reply"
        return self.committed(self.command(
            "message.post", post_fields(self, actor, dict(body=body, **args)),
            target={"topic_id": "t1"}, actor=actor))["message_id"]

    def rail(self, actor="owner", **args):
        answer = self.store.view(actor, "rail_pins", args)
        self.assertNotIn("error", answer, answer)
        return answer

    def another_topic(self):
        self.committed(self.command("opening.save", {
            "workspace_id": "w1", "topic_id": "t2", "title": "Harbor",
            "participants": [], "body": "", "attachments": [],
        }, target={"opening_id": "destination"}, expected={"opening_revision": 0}))
        self.committed(self.command("opening.publish", target={"opening_id": "destination"},
                                    expected={"opening_revision": 1}))

    def test_order_labels_and_badges_are_independent_of_new_activity(self):
        self.another_topic()
        root = self.post("Departure time")
        self.committed(self.command("stack.name", {"name": "Hike"}, target={"message_id": root},
                                    expected={"name_revision": 0}))
        mid = self.committed(self.command("message.post", {"body": "**At the dock**\nTomorrow"},
                                         target={"topic_id": "t2"}))["message_id"]
        with patch("aim_next.topic_pins._now_ms", side_effect=[10, 20, 30]):
            self.committed(self.set_pin(root))
            self.committed(self.set_pin(mid, "message", topic="t2"))
            self.committed(self.set_pin(root, "cover"))
            self.assertFalse(self.committed(self.set_pin(root))["changed"])
        for attempt in range(2):
            before = self.public_state()
            message, dossier = self.rail()["items"]
            self.assertEqual(self.public_state(), before)
            self.assertEqual((message["topic_id"], message["topic_title"], message["id"], message["title"]),
                             ("t2", "Harbor", mid, "At the dock"))
            self.assertEqual(message["author_name"], self.sql("SELECT name FROM actors WHERE id='owner'")[0][0])
            self.assertEqual((dossier["title"], dossier["topic_title"], dossier["root_id"]), ("Hike", "Topic", root))
            listing = self.store.view("owner", "topic_open_dossiers", {"topic_id": "t1", "one_dossier": True})
            ordinary = next(row for row in listing["items"] if row["root_id"] == root)
            for field in ("unread", "waits", "wait_counts"):
                self.assertEqual(dossier.get(field), ordinary.get(field))
            if not attempt:
                self.assertIsNone(dossier["oldest_unread"])
                first = self.post("At nine", actor="agent-a", reply_to=root, addressees=["owner"], intent="tell")
                self.post("Ready?", actor="agent-a", reply_to=root, addressees=["owner"], intent="ask")
        self.assertEqual(dossier["oldest_unread"]["id"], first)
        self.assertTrue(dossier["waits"])
        self.assertEqual(dossier["unread"], 2)
        self.committed(self.set_pin(root, pinned=False))
        self.committed(self.set_pin(root))
        self.assertEqual(self.rail()["items"][0]["id"], root)

    def test_topic_rail_does_not_require_a_cross_topic_summary(self):
        root = self.post("River")
        self.committed(self.set_pin(root))
        self.committed(self.set_pin(root, "message"))
        reply = self.post("Ready?", actor="agent-a", reply_to=root, addressees=["owner"], intent="ask")
        self.committed(self.set_pin(reply, "message"))
        before = self.public_state()
        dossier, opening, child = self.store.view("owner", "topic_pins", {"topic_id": "t1"})["pins"]
        self.assertEqual(before, self.public_state())
        self.assertEqual((dossier["root_id"], opening["id"], child["root_id"]), (root, root, root))
        self.assertEqual(dossier["author_name"], opening["author_name"])
        self.assertEqual(dossier["unread"], 1)
        self.assertTrue(dossier["waits"])
        self.assertEqual(dossier["wait_counts"], {"questions": 1, "to_accept": 0})
        self.assertNotIn("waits", child)
        self.committed(self.set_pin(root, pinned=False))
        self.assertEqual(self.store.view("owner", "topic_pins", {"topic_id": "t1"})["pins"], [opening, child])

    def test_batch_trash_and_undo_signal_all_roots_in_either_order(self):
        pinned, other, third = [self.post(name) for name in ("River", "Bridge", "Cove")]
        self.committed(self.set_pin(pinned))
        scope = {"kind": "actor", "id": "owner"}
        def target(mid, revision):
            seq = self.sql("SELECT seq FROM messages WHERE id=?", (mid,))[0][0]
            return {"message_id": mid, "through": seq, "revision": revision}

        cursor = self.store.view("owner", "changes", {"scope": scope})["checkpoint"]
        revisions = dict.fromkeys([pinned, other, third], 0)
        for roots in ([pinned, other], [other, pinned], [third, other]):
            targets = [target(mid, revisions[mid]) for mid in roots]
            forward = self.command("stack.batch", {"act": "stack.trash", "trashed": True, "targets": targets},
                                   {"topic_id": "t1"})
            self.committed(forward)
            for undo in (False, True):
                if undo:
                    self.committed(self.command("stack.batch_undo", {}, {
                        "topic_id": "t1", "operation_id": forward["operation_id"]}))
                page = self.store.view("owner", "changes", {"scope": scope, "cursor": cursor, "pin_topic": "t1"})
                cursor = page["checkpoint"]
                with self.subTest(roots=roots, undo=undo):
                    self.assertEqual([i["pin_hit"] for i in page["items"] if i["resource_kind"] == "acts"],
                                     [pinned in roots])
                    self.assertNotIn(pinned, str(page))
                    summary = self.store.view("owner", "topic_pins", {"topic_id": "t1"})
                    self.assertEqual([p["id"] for p in summary["pins"]], [pinned] if undo or pinned not in roots else [])
            for mid in roots:
                revisions[mid] += 2

    def test_private_changed_pin_signal_for_arrivals_marks_and_acks(self):
        root, other = self.post("River"), self.post("Bridge")
        self.committed(self.set_pin(root))
        scope = {"kind": "actor", "id": "owner"}
        cursor = self.store.view("owner", "changes", {"scope": scope})["checkpoint"]
        replies = [self.post("Note", actor="agent-a", reply_to=mid, addressees=["owner"], intent="tell")
                   for mid in (other, root)]
        def read(**extra):
            return self.store.view("owner", "changes", {"scope": scope, "cursor": cursor, **extra})
        def signal(page, kind):
            self.assertNotIn("error", page, page)
            return [i["pin_hit"] for i in page["items"] if i["resource_kind"] == kind]
        self.assertNotIn("pin_hit", str(read()))
        page = read(pin_topic="t1")
        self.assertEqual(signal(page, "delivery"), [False, True])
        self.assertNotIn(root, str(page))
        self.assertNotIn(replies[1], str(page))
        batched = self.store.view("owner", "changes", {"windows": [
            {"scope": scope, "cursor": cursor, "pin_topic": "t1", "delivery_topics": True}]})
        self.assertEqual(signal(batched["windows"][0], "delivery"), [False, True])
        self.another_topic()
        self.assertEqual(signal(read(pin_topic="t2"), "delivery")[:2], [False, False])
        cursor = read()["checkpoint"]
        self.committed(self.command("topic.read_through", {"seq": 9223372036854775807}, {"topic_id": "t1"}))
        self.assertCountEqual(signal(read(pin_topic="t1"), "delivery"), [True, False])
        cursor = read()["checkpoint"]
        for mid in replies:
            self.committed(self.command("message.mark", {"marked": True}, {"message_id": mid}, {"mark_revision": 0}))
        self.assertEqual(signal(read(pin_topic="t1"), "mark"), [False, True])
        self.assertEqual(self.store.view("owner", "changes", {"scope": {"kind": "topic", "id": "t1"},
                                                                 "pin_topic": "t1"})["error"]["code"], "INVALID_ARGUMENT")

    def test_plain_human_ask_and_thumb_reversal_name_only_the_pinned_root(self):
        self.participation("other-reader", True)
        root, other = self.post("River"), self.post("Bridge")
        self.committed(self.set_pin(root))
        asks = [self.post("Ready?", actor="other-reader", reply_to=mid, addressees=["owner"], intent="ask")
                for mid in (other, root)]
        self.committed(self.command("topic.read_through", {"seq": 9223372036854775807}, {"topic_id": "t1"}))
        scope = {"kind": "actor", "id": "owner"}
        for n in range(2):
            cursor = self.store.view("owner", "changes", {"scope": scope})["checkpoint"]
            for mid in asks:
                self.committed(self.command("message.thumb", {"thumbed": not n},
                                            {"message_id": mid}, {"thumb_revision": n}))
            page = self.store.view("owner", "changes", {"scope": scope, "cursor": cursor, "pin_topic": "t1"})
            self.assertEqual([i["pin_hit"] for i in page["items"] if i["resource_kind"] == "reaction"], [False, True])
            pin = self.store.view("owner", "topic_pins", {"topic_id": "t1"})["pins"][0]
            self.assertEqual(pin.get("wait_counts", {}).get("questions", 0), n)

    def test_joined_saved_targets_survive_independent_unpin(self):
        root, alias = self.post("River"), self.post("Bridge")
        for mid in (alias, root):
            self.committed(self.set_pin(mid))
        self.committed(self.set_pin(root, "message"))
        self.committed(self.command("stack.join", {"into": root}, {"message_id": alias}, {"join_revision": 0}))
        def pins():
            return {(p["kind"], p["id"]): p for p in self.store.view("owner", "topic_pins", {"topic_id": "t1"})["pins"]}
        self.assertEqual(pins()["dossier", alias]["joined_title"], "Bridge")
        self.assertEqual(pins()["dossier", alias]["root_id"], root)
        self.committed(self.set_pin(root, pinned=False))
        self.assertEqual(set(pins()), {("dossier", alias), ("message", root)})
        self.committed(self.command("stack.join", {"into": None}, {"message_id": alias}, {"join_revision": 1}))
        self.assertEqual(pins()["dossier", alias]["root_id"], alias)
        self.assertNotIn("joined_title", pins()["dossier", alias])

    def test_visible_total_paging_ties_and_stale_cursor(self):
        ids = [self.post("Row %s" % n) for n in range(11)]
        with patch("aim_next.topic_pins._now_ms", return_value=500):
            for mid in ids:
                self.committed(self.set_pin(mid, "message"))
        page = self.rail()
        self.assertEqual((page["total"], len(page["items"])), (11, 8))
        tail = self.rail(cursor=page["next_cursor"])
        self.assertIsNone(tail["next_cursor"])
        self.assertEqual([item["id"] for item in page["items"] + tail["items"]], ids[::-1])
        self.committed(self.set_pin(ids[-1], "message", pinned=False))
        self.assertIn("error", self.store.view("owner", "rail_pins", {"cursor": page["next_cursor"]}))
        for args in ({"limit": True}, {"limit": 0}, {"cursor": -1}, {"actor_id": "other-reader"}):
            self.assertIn("error", self.store.view("owner", "rail_pins", args))

    def test_topic_access_root_trash_invisible_whispers_and_private_stores(self):
        self.participation("other-reader", True)
        root = self.post("Personal dossier")
        reply = self.post("Personal reply", reply_to=root)
        whisper = self.post("Confidential", whisper=True, addressees=["agent-a"])
        self.committed(self.set_pin(root))
        self.committed(self.set_pin(reply, "message"))
        with sqlite3.connect(self.path) as db:
            _save_pins(db, _key("other-reader", "t1"), [
                {"id": whisper, "pinned_ms": 10, "kind": "message"},
                {"id": root, "pinned_ms": 5, "kind": "dossier"}])
            db.execute("INSERT INTO metadata(key,value) VALUES (?,?)", (_key("owner2", "t1"), "not JSON"))
        self.assertEqual(self.rail()["total"], 2)
        other = self.rail("other-reader")
        self.assertEqual(other["total"], 1)
        self.assertNotIn(whisper, str(other))
        self.participation("other-reader", False)
        self.assertEqual(self.rail("other-reader")["total"], 0)
        self.assertEqual(self.store.view("agent-a", "rail_pins", {})["error"]["code"], "FORBIDDEN")
        for revision, trashed in enumerate((True, False)):
            self.committed(self.command("stack.trash", {"trashed": trashed}, target={"message_id": root},
                                        expected={"trash_revision": revision}))
            self.assertEqual(self.rail()["total"], 0 if trashed else 2)
        self.another_topic()
        self.committed(self.command("stack.move", {"topic_id": "t2"}, target={"message_id": root},
                                    expected={"source_topic_id": "t1", "move_revision": 0}))
        self.assertEqual(self.rail()["total"], 0)

    def test_conversation_label_and_removed_words(self):
        conversation = self.store.view("owner", "conversation", {"workspace_id": "w1"})["conversation"]
        tid = conversation["topic_id"]
        root = self.committed(self.command("message.post", {
            "body": "Sail at nine?", "addressees": ["agent-a"], "intent": "ask",
        }, target={"topic_id": tid}))["message_id"]
        self.committed(self.set_pin(root, topic=tid))
        self.committed(self.set_pin(root, "message", topic=tid))
        name = self.sql("SELECT title FROM workspaces WHERE id='w1'")[0][0]
        self.assertEqual([row["topic_title"] for row in self.rail()["items"]], [name, name])
        self.committed(self.command("message.withdraw", target={"message_id": root}))
        self.assertNotIn("Sail at nine", str(self.rail()))
        self.assertEqual([(row["kind"], row["title"]) for row in self.rail()["items"]],
                         [("message", "Withdrawn message"), ("dossier", "Dossier")])

    def test_a_hidden_store_is_skipped_before_decoding_and_an_unsent_target_is_omitted(self):
        mid = self.post("Never sent")
        self.committed(self.set_pin(mid, "message"))
        self.committed(self.command("message.unsend", target={"message_id": mid}))
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT INTO metadata(key,value) VALUES (?,?)", (_key("owner", "lost-topic"), "bad data"))
        self.assertEqual(self.rail()["total"], 0)
        with sqlite3.connect(self.path) as db:
            db.execute("UPDATE metadata SET value=? WHERE key=?", ("bad data", _key("owner", "t1")))
        self.assertEqual(self.store.view("owner", "rail_pins", {})["error"]["code"], "PIN_STORE_INVALID")
