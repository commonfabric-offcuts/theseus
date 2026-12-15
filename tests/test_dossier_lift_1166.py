from __future__ import annotations

import unittest
from unittest.mock import patch

from aim_next import dossier_move
from fixtures.scale_1250 import construction_batch
from reader_fixture import ReaderCase
import test_topic_images
from tests.historical_fixture import post_fields


class DossierLiftCase(ReaderCase):
    ready = test_topic_images.TopicImagesCase.ready

    def post(self, body, *, actor="owner", topic="t1", **fields):
        return self.committed(self.command(
            "message.post", post_fields(self, actor, dict(fields, body=body)),
            target={"topic_id": topic}, actor=actor,
        ))["message_id"]

    def move(self, root, args, *, source="t1", revision=0, actor="owner", op=None):
        return self.command("stack.move", args, target={"message_id": root},
                            expected={"source_topic_id": source, "move_revision": revision},
                            actor=actor, op=op)

    def offer(self, message, actor="owner"):
        result = self.store.view(actor, "dossier_move_targets", {"message_id": message})
        self.assertNotIn("error", result, result)
        return result.get("new_topic")

    def lift(self, root, followers=None, *, actor="owner", op=None):
        if followers is None:
            offer = self.offer(root, actor)
            followers = [entry["actor_id"] for entry in offer["followers"]
                         if entry["reason"] or offer["everyone"]]
        return self.committed(self.move(root, {"new_topic": {"title": "Trip", "followers": followers}},
                                        actor=actor, op=op))

    def reasons(self, root, actor="owner"):
        return {entry["actor_id"]: entry["reason"] for entry in self.offer(root, actor)["followers"]}

    def followers(self, topic):
        return [row[0] for row in self.sql(
            "SELECT actor_id FROM topic_participants WHERE topic_id=? AND active=1 ORDER BY actor_id", (topic,),
        )]

    def settle(self, *actors):
        for actor in actors:
            for delivery in self.store.view(actor, "deliveries", {})["items"]:
                self.committed(self.command("delivery.ack", target={"delivery_id": delivery["id"]}, actor=actor))

    def invite(self, name):
        workspace = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]
        result = self.committed(self.command("workspace.agent_invite", {"name": name, "harness": "codex"},
                                            {"workspace_id": "w1"}, {"workspace_revision": workspace["version"]}))
        return result["agent"]["id"]

    def crowd(self):
        scout, keeper = self.invite("Scout"), self.invite("Keeper")
        for actor in ("agent-b", scout, keeper):
            self.participation(actor, True)
        return scout, keeper

    def dossier(self):
        root = self.post("Plan the trip", addressees=["agent-b"], intent="ask")
        answer = self.post("Two routes", actor="agent-b", reply_to=root)
        reply = self.post("Second route", reply_to=answer, addressees=["agent-b"], intent="tell")
        return root, answer, reply

    def assert_counts(self):
        self.assertEqual(self.sql(
            "SELECT g.id FROM delivery_groups g WHERE g.active=1 AND g.pending_count <> "
            "(SELECT count(*) FROM deliveries d WHERE d.group_id=g.id AND d.state='pending')",
        ), [])
        self.assertEqual(self.sql(
            "SELECT s.topic_id FROM topic_summaries s WHERE s.message_count <> "
            "(SELECT count(*) FROM messages m WHERE m.topic_id=s.topic_id AND m.private_to IS NULL)",
        ), [])

    def test_whole_dossier_keeps_identity_and_old_links(self):
        scout, keeper = self.crowd()
        root, answer, reply = self.dossier()
        unrelated = self.post("Something else")
        self.settle("agent-a", "agent-b", scout, keeper)
        self.committed(self.command("stack.name", {"name": "Weekend trip"}, target={"message_id": root},
                                    expected={"name_revision": 0}))
        self.assertEqual(self.offer(reply)["title"], "Weekend trip")
        columns = "id,seq,author_id,body,reply_to"
        before = self.sql(f"SELECT {columns} FROM messages WHERE id IN (?,?,?) ORDER BY seq", (root, answer, reply))
        result = self.lift(root)
        topic = result["topic_id"]

        self.assertTrue(result["opened"])
        self.assertEqual(result["move_revision"], 1)
        self.assertEqual(self.sql(f"SELECT {columns} FROM messages WHERE topic_id=? ORDER BY seq", (topic,)), before)
        self.assertEqual(self.sql("SELECT workspace_id,title,creator_id FROM topics WHERE id=?", (topic,)),
                         [("w1", "Trip", "owner")])
        self.assertEqual(self.followers(topic), ["agent-b", "owner"])
        self.assertEqual(self.sql("SELECT topic_id FROM messages WHERE id=?", (unrelated,)), [("t1",)])
        pointers = self.store.view("owner", "dossier_moves", {"topic_id": "t1"})["items"]
        self.assertEqual([(pointer["root_id"], pointer["topic_id"]) for pointer in pointers], [(root, topic)])
        self.assertEqual(self.source({"kind": "message", "id": answer})["topic_id"], topic)
        self.post("Booked", actor="agent-b", topic=topic, reply_to=reply)
        self.assert_counts()

    def test_everyone_stays_selected_when_agents_are_only_readers(self):
        scout, keeper = self.crowd()
        root = self.post("Anyone have an idea?")
        self.settle("agent-a", scout, keeper)
        self.assertTrue(self.offer(root)["everyone"])
        self.assertEqual(self.reasons(root)["agent-b"], "unread")
        self.settle("agent-b")
        self.assertTrue(self.offer(root)["everyone"])
        self.assertEqual(set(self.reasons(root)), {"agent-a", "agent-b", scout, keeper})
        self.post("I can help", actor="agent-b", reply_to=root)
        self.settle("agent-a", scout, keeper)
        self.assertFalse(self.offer(root)["everyone"])
        self.assertEqual(self.reasons(root)["agent-b"], "wrote")
        self.participation("agent-b", False)
        self.assertTrue(self.offer(root)["everyone"])
        self.assertNotIn("agent-b", self.reasons(root))

    def test_reasons_count_only_readable_current_messages_and_files(self):
        scout, keeper = self.crowd()
        self.ready("route", "one.png", actor="agent-a")
        self.ready("removed", "one.png", actor="agent-a")
        root = self.post("Plan", actor="agent-a", attachments=[{"id": "route"}, {"id": "removed"}])
        self.sql("INSERT INTO attachment_removals VALUES (?,'owner',1,'remove-fixture-file')", ("removed",))
        self.post("Can you?", addressees=["agent-b"], intent="ask", reply_to=root)
        self.post("FYI", addressees=[scout], intent="tell", reply_to=root)
        unsent = self.post("Draft thought", reply_to=root)
        self.committed(self.command("message.unsend", target={"message_id": unsent}))
        self.assertEqual(self.reasons(root), {
            "agent-a": "wrote", "agent-b": "asked", scout: "told", keeper: "unread",
        })
        offer = self.offer(root)
        self.assertEqual((offer["title"], offer["messages"], offer["files"]), (None, 3, 1))
        self.settle(keeper)
        self.assertIsNone(self.reasons(root)[keeper])
        self.assertEqual(self.reasons(root, "agent-a")["owner"], "person")
        denied = self.store.view("agent-b", "dossier_move_targets", {"message_id": root})
        self.assertEqual(denied["error"]["code"], "FORBIDDEN")
        topic = self.lift(root)["topic_id"]
        self.assertEqual(self.sql("SELECT topic_id FROM messages WHERE id=?", (unsent,)), [(topic,)])

    def test_edit_added_ask_selects_the_follower_after_ack(self):
        self.crowd()
        root = self.post("Plan the trip with @agent-a in mind")
        self.settle("agent-a", "agent-b")
        self.assertTrue(self.offer(root)["everyone"])
        self.assertIsNone(self.reasons(root)["agent-a"])

        self.committed(self.command(
            "message.edit", {"body": "Plan the trip with @agent-a in mind. @agent-b can you check?", "asks": ["agent-b"]},
            target={"message_id": root}, expected={"message_revision": 1},
        ))
        self.assertEqual(self.reasons(root)["agent-b"], "asked")
        self.settle("agent-a", "agent-b")
        self.assertFalse(self.offer(root)["everyone"])
        self.assertEqual(self.reasons(root)["agent-b"], "asked")
        self.assertIsNone(self.reasons(root)["agent-a"])
        topic = self.lift(root, ["agent-b"])["topic_id"]
        self.assertEqual(self.followers(topic), ["agent-b", "owner"])
        added = self.source({"kind": "message", "id": root}, "agent-b")
        self.assertEqual(added["added_edit_asks"], ["agent-b"])

    def test_held_file_is_excluded_from_an_agents_lift_preview(self):
        self.ready("held-file", "one.png")
        self.ready("visible-file", "one.jpg", content_type="image/jpeg")
        root = self.post("Plan", actor="agent-a")
        held = self.post("Map under edit", reply_to=root, attachments=[{"id": "held-file"}])
        self.post("Current map", reply_to=root, attachments=[{"id": "visible-file"}])
        self.assertEqual(self.offer(root, "agent-a")["files"], 2)

        self.committed(self.command("message.edit_open", {"holder": "fixture"}, target={"message_id": held}))
        self.assertTrue(self.source({"kind": "message", "id": held}, "agent-a")["withheld"])
        preview = self.offer(root, "agent-a")
        self.assertEqual((preview["messages"], preview["files"]), (3, 1))
        self.committed(self.command("message.edit_close", {"holder": "fixture"}, target={"message_id": held}))
        self.assertEqual(self.offer(root, "agent-a")["files"], 2)

    def test_private_reply_does_not_choose_followers_or_change_hidden_counts(self):
        scout, keeper = self.crowd()
        root = self.post("Plan", actor="agent-a")
        self.settle("agent-b", scout, keeper)
        before = self.offer(root, "agent-a")
        whisper = self.post("Private note", addressees=[scout], whisper=True, reply_to=root)

        self.assertEqual(self.offer(root, "agent-a"), before)
        self.assertEqual(self.offer(root)["messages"], before["messages"] + 1)
        self.assertIsNone(self.reasons(root)[scout])
        topic = self.lift(root, [], actor="agent-a")["topic_id"]
        self.assertEqual(self.followers(topic), ["agent-a", "owner"])
        self.assertEqual(self.sql("SELECT topic_id,recipient_id,state FROM deliveries WHERE message_id=?", (whisper,)),
                         [(topic, scout, "pending")])

    def test_retry_makes_one_topic_and_stale_moves_are_refused(self):
        self.crowd()
        root, answer, _ = self.dossier()
        topics = self.sql("SELECT count(*) FROM topics")[0][0]
        args = {"new_topic": {"title": "Trip", "followers": ["agent-b"]}}
        self.rejected(self.move(answer, args), "STACK_CHANGED")
        first = self.move(root, args, op="lift")
        topic = self.committed(first)["topic_id"]
        self.assertEqual(self.move(root, args, op="lift"), first)
        self.rejected(self.move(root, args), "STACK_CHANGED")
        self.rejected(self.move(root, args, source=topic), "REVISION_CONFLICT")
        self.assertEqual(self.sql("SELECT count(*) FROM topics"), [(topics + 1,)])

    def test_undo_moves_new_replies_back_and_archives_empty_topic(self):
        scout, keeper = self.crowd()
        root, _, reply = self.dossier()
        self.settle("agent-a", "agent-b", scout, keeper)
        topic = self.lift(root, op="lift")["topic_id"]
        newest = self.post("Booked", actor="agent-b", topic=topic, reply_to=reply)
        self.rejected(self.move(root, {"undo": "unknown"}, source=topic, revision=1), "FORBIDDEN")
        undone = self.committed(self.move(root, {"undo": "lift"}, source=topic, revision=1))
        self.assertEqual((undone["topic_id"], undone["emptied"], undone["move_revision"]), ("t1", True, 2))
        self.assertEqual(self.sql("SELECT topic_id FROM messages WHERE id=?", (newest,)), [("t1",)])
        self.assertEqual(self.sql("SELECT archived FROM topics WHERE id=?", (topic,)), [(1,)])
        self.rejected(self.move(root, {"undo": "lift"}, revision=2), "FORBIDDEN")
        self.assert_counts()

    def test_undo_leaves_a_topic_with_other_work_unarchived(self):
        self.crowd()
        root, _, _ = self.dossier()
        topic = self.lift(root, op="lift")["topic_id"]
        unrelated = self.post("Separate question", topic=topic)
        undone = self.committed(self.move(root, {"undo": "lift"}, source=topic, revision=1))
        self.assertNotIn("emptied", undone)
        self.assertEqual(self.sql("SELECT archived FROM topics WHERE id=?", (topic,)), [(0,)])
        self.assertEqual(self.sql("SELECT topic_id FROM messages WHERE id=?", (unrelated,)), [(topic,)])
        self.assert_counts()

    def test_retired_agent_does_not_block_a_lift(self):
        scout, _ = self.crowd()
        root = self.post("Plan", addressees=[scout], intent="tell")
        reply = self.post("Done", actor=scout, reply_to=root)
        self.committed(self.command("agent.retire", target={"actor_id": scout}))
        self.assertNotIn(scout, self.reasons(root))
        self.assertTrue(self.offer(root)["everyone"])
        topic = self.lift(root)["topic_id"]
        self.assertEqual(self.sql("SELECT topic_id FROM messages WHERE id=?", (reply,)), [(topic,)])
        self.assert_counts()

    def test_retired_agent_does_not_block_existing_move_to_topic(self):
        old = self.invite("Old hand")
        self.committed(self.command("opening.save", {
            "workspace_id": "w1", "topic_id": "destination", "title": "Destination",
            "participants": [], "body": "", "attachments": [],
        }, target={"opening_id": "opening-destination"}, expected={"opening_revision": 0}))
        self.committed(self.command("opening.publish", target={"opening_id": "opening-destination"},
                                    expected={"opening_revision": 1}))
        root = self.post("Plan", addressees=[old], intent="tell")
        reply = self.post("Done", actor=old, reply_to=root)
        self.committed(self.move(root, {"topic_id": "destination"}))
        self.committed(self.move(root, {"topic_id": "t1"}, source="destination", revision=1))
        self.committed(self.command("agent.retire", target={"actor_id": old}))
        receipt = self.move(root, {"topic_id": "destination"}, revision=2)
        self.assertEqual(self.committed(receipt)["topic_id"], "destination")
        self.assertEqual(self.source({"kind": "message", "id": reply})["topic_id"], "destination")

    def test_unavailable_or_invalid_lifts_leave_no_new_topic(self):
        topics = self.sql("SELECT id FROM topics ORDER BY id")
        whisper = self.post("Private plan", addressees=["agent-a"], whisper=True)
        args = {"new_topic": {"title": "Trip", "followers": []}}
        self.assertIsNone(self.offer(whisper))
        self.rejected(self.move(whisper, args), "MOVE_TOPIC_UNAVAILABLE")
        root = self.post("Plan")
        self.rejected(self.move(root, args, actor="agent-b"), "FORBIDDEN")
        self.rejected(self.move(root, {"new_topic": {"title": "  ", "followers": []}}), "INVALID_ARGUMENT")
        self.rejected(self.move(root, {"new_topic": {"title": "Trip", "followers": ["outsider"]}}), "INVALID_ARGUMENT")
        self.rejected(self.move(root, dict(args, topic_id="t1")), "INVALID_ARGUMENT")
        self.assertEqual(self.sql("SELECT id FROM topics ORDER BY id"), topics)

    def test_waits_move_and_omitted_followers_lose_unread_copies(self):
        scout, _ = self.crowd()
        root = self.post("Pick one?", addressees=["owner"], actor="agent-a", intent="ask")
        tell = self.post("For when you need it", actor="agent-a", addressees=[scout], intent="tell", reply_to=root)
        self.assertEqual(self.sql("SELECT topic_id,actor_id FROM topic_waiting"), [("t1", "owner")])
        self.assertTrue(self.sql(
            "SELECT id FROM deliveries WHERE message_id=? AND recipient_id=? AND state='pending'", (tell, scout),
        ))
        topic = self.lift(root, ["agent-a"])["topic_id"]

        self.assertEqual(self.sql("SELECT topic_id,actor_id FROM topic_waiting"), [(topic, "owner")])
        self.assertEqual(self.sql(
            "SELECT id FROM deliveries WHERE message_id IN (?,?) AND recipient_id=? AND state IN ('pending','held')",
            (root, tell, scout),
        ), [])
        self.assert_counts()

    def test_omitted_ask_is_settled_without_leaving_a_wait(self):
        scout, _ = self.crowd()
        root = self.post("Which route?", addressees=[scout, "agent-b"], intent="ask")
        elsewhere = self.post("Which day?", addressees=[scout], intent="ask")
        self.assertEqual(self.reasons(root)[scout], "asked")
        self.assertEqual(self.sql(
            "SELECT ask_message_id FROM topic_waiting WHERE topic_id='t1' AND actor_id=?", (scout,),
        ), [(root,)])
        topic = self.lift(root, ["agent-b"], op="lift")["topic_id"]

        waits = self.sql("SELECT topic_id,actor_id,ask_message_id FROM topic_waiting")
        self.assertCountEqual(waits, [(topic, "agent-b", root), ("t1", scout, elsewhere)])
        pending = "SELECT topic_id FROM deliveries WHERE message_id=? AND recipient_id=? AND state='pending'"
        self.assertEqual(self.sql(pending, (root, scout)), [])
        self.assertEqual(self.sql(pending, (root, "agent-b")), [(topic,)])
        self.assertEqual(self.sql(pending, (elsewhere, scout)), [("t1",)])
        self.assert_counts()

    def test_lift_follower_lookup_does_not_scan_unrelated_deliveries(self):
        root = self.post("Move this dossier")
        lookup = dossier_move.lift_people

        def measure():
            steps = []

            def measured(db, *args):
                db.set_progress_handler(lambda: steps.append(1) or 0, 100)
                try:
                    return lookup(db, *args)
                finally:
                    db.set_progress_handler(None, 0)

            with patch.object(dossier_move, "lift_people", measured):
                self.assertEqual(self.reasons(root)["agent-a"], "unread")
            return len(steps)

        before = measure()
        with construction_batch(self.path):
            for index in range(150):
                self.post(f"Unrelated dossier {index}")
        self.assertLessEqual(measure(), before + 2)

    def test_person_who_only_follows_keeps_access_to_moved_dossier(self):
        self.sql("INSERT INTO topic_participants(topic_id,actor_id,active,epoch) VALUES ('t1','other-reader',1,1)")
        root = self.post("Plan")
        self.assertEqual(self.reasons(root)["other-reader"], "follows")
        topic = self.lift(root, [], op="lift")["topic_id"]
        self.assertEqual(self.followers(topic), ["other-reader", "owner"])
        self.assertEqual(self.source({"kind": "message", "id": root}, "other-reader")["topic_id"], topic)
        self.committed(self.move(root, {"undo": "lift"}, source=topic, revision=1))

    def test_new_topic_inherits_the_sources_home_folder(self):
        root = self.post("Plan")
        self.sql("INSERT INTO topic_folders VALUES ('f1','w1',NULL,'Trips',0,1,'owner',1)")
        self.sql("INSERT INTO topic_folders VALUES ('f2','w1',NULL,'Alias',1,1,'owner',1)")
        self.sql("INSERT INTO folder_entries VALUES ('f1','t1',0)")
        self.sql("INSERT INTO folder_entries VALUES ('f2','t1',1)")
        topic = self.lift(root)["topic_id"]
        self.assertEqual(self.sql("SELECT folder_id,alias FROM folder_entries WHERE topic_id=?", (topic,)),
                         [("f1", 0)])

    def test_fact_subject_stays_with_the_message(self):
        fact = self.committed(self.command("knowledge.add", {"subject": "Kestrel", "words": "Blue", "sources": []},
                                           {"topic_id": "t1"}))["fact_id"]
        root = self.post("Is it blue?")
        self.sql("INSERT INTO message_data_subjects VALUES (?,'w1','fact',?)", (root, fact))
        topic = self.lift(root)["topic_id"]
        subject = self.sql("SELECT * FROM message_data_subjects WHERE message_id=?", (root,))
        self.assertEqual(subject, [(root, "w1", "fact", fact)])
        self.assertEqual(self.source({"kind": "message", "id": root})["topic_id"], topic)


if __name__ == "__main__":
    unittest.main()
