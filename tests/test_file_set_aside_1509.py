from __future__ import annotations

from aim_next.file_tags import FILE_SET_ASIDE_UP
from aim_next.migrations import MigrationError, STEPS, migrate
from reader_fixture import ReaderCase
import test_file_tags_253
import test_topic_images


BEFORE, AFTER = next(step[:2] for step in STEPS if step[2] is FILE_SET_ASIDE_UP)


class FileSetAsideCase(ReaderCase):
    ready = test_topic_images.TopicImagesCase.ready
    carrier = test_file_tags_253.FileTagsCase.carrier
    other_topic = test_file_tags_253.FileTagsCase.other_topic
    tag = test_file_tags_253.FileTagsCase.tag

    def target(self, message, media="one", topic="t1"):
        return {"topic_id": topic, "media_id": media, "message_id": message}

    def set_aside(self, target, actor="owner", op=None):
        return self.command("file.set_aside", target=target, actor=actor, op=op)

    def restore(self, target, mark, actor="owner"):
        return self.command("file.restore", {
            "set_aside_actor_id": mark["actor_id"], "set_aside_operation_id": mark["operation_id"],
        }, target=target, actor=actor)

    def files(self, topic="t1", actor="owner", **args):
        return self.store.view(actor, "topic_files", dict(topic_id=topic, **args))

    def images(self, topic="t1", actor="owner", **args):
        return self.store.view(actor, "topic_images", dict(topic_id=topic, **args))

    def sources(self, answer):
        self.assertNotIn("error", answer, answer)
        return {item["attachment"]["id"]: item["source_ref"]["id"] for item in answer["items"]}

    def test_set_aside_hides_shelf_tiles_and_counts_and_undo_keeps_the_original_files(self):
        self.ready("one", "one.png")
        self.ready("plan", "plan.pdf", content_type="application/pdf", data=b"%PDF-1.4\n%%EOF\n")
        message = self.committed(self.command("message.post", {
            "body": "The sources", "attachments": [{"id": "one"}, {"id": "plan"}],
        }, target={"topic_id": "t1"}))["message_id"]
        ref = {"kind": "message", "id": message}
        attachments = self.source(ref)["attachments"]
        self.committed(self.command("stack.tag", {"name": "Keep", "applied": True},
                                    {"media_id": "one", "topic_id": "t1"}, {"tag_revision": 0}))
        self.participation("other-reader", True)
        before = self.sql("SELECT max(seq) FROM changes")[0][0]
        self.assertEqual(self.files()["total"], 2)
        self.assertEqual(self.sources(self.images(include_files=True)), {"one": message, "plan": message})
        mark = self.committed(self.set_aside(self.target(message), actor="agent-a"))["set_aside"]
        self.assertEqual(self.sql("SELECT scope_id,resource_kind FROM changes WHERE seq>? AND resource_id='t1'"
                                  " AND resource_kind IN ('file_tags','file_carriers') ORDER BY scope_id,seq", (before,)),
                         [("other-reader", "file_carriers"), ("owner", "file_tags"), ("owner", "file_carriers")])
        pdf = self.committed(self.set_aside(self.target(message, "plan")))["set_aside"]
        self.assertEqual(self.files()["total"], 0)
        self.assertEqual(self.sources(self.files()), {})
        self.assertEqual(self.sources(self.images(include_files=True)), {})
        tagged = self.store.view("owner", "topic_files_by_tag", {"topic_id": "t1", "name": "Keep"})
        self.assertEqual((tagged["total"], tagged["items"]), (0, []))
        self.assertEqual(self.store.view("owner", "dossier_topic_tags", {"topic_id": "t1"})["items"], [])
        self.assertEqual(self.sources(self.images(include_pdfs=True)), {"one": message, "plan": message})
        self.assertEqual(self.source(ref)["attachments"], attachments)
        with self.store.open_media("agent-b", {"media_id": "one", "source_ref": ref}) as resource:
            self.assertEqual(resource.descriptor["name"], "one.png")
        self.assertTrue(self.committed(self.restore(self.target(message), mark, actor="agent-b"))["changed"])
        self.assertTrue(self.committed(self.restore(self.target(message, "plan"), pdf))["changed"])
        self.assertEqual(self.files()["total"], 2)
        self.assertEqual(self.sources(self.images(include_files=True)), {"one": message, "plan": message})
        tagged = self.store.view("owner", "topic_files_by_tag", {"topic_id": "t1", "name": "Keep"})
        self.assertEqual((tagged["total"], self.sources(tagged)), (1, {"one": message}))
        tags = self.store.view("owner", "dossier_topic_tags", {"topic_id": "t1"})["items"]
        self.assertEqual([(tag["name"], tag["count"]) for tag in tags], [("Keep", 1)])

    def test_selecting_a_carrier_leaves_other_carriers_and_follows_the_message_on_move(self):
        self.ready("one", "one.png")
        self.other_topic()
        elsewhere = self.carrier("second", "one")
        old = self.carrier(media="one")
        newest = self.carrier(media="one")
        mark = self.committed(self.set_aside(self.target(newest)))["set_aside"]
        self.assertEqual(self.files()["total"], 1)
        self.assertEqual(self.sources(self.files()), {"one": old})
        self.assertEqual(self.sources(self.files("second")), {"one": elsewhere})
        self.assertEqual(self.sources(self.images(include_files=True)), {"one": old})
        self.committed(self.command("stack.move", {"topic_id": "second"},
                                    target={"message_id": newest},
                                    expected={"source_topic_id": "t1", "move_revision": 0}))
        self.assertEqual(self.sources(self.files("second")), {"one": elsewhere})
        self.rejected(self.restore(self.target(newest), mark), "FORBIDDEN")
        self.committed(self.restore(self.target(newest, topic="second"), mark))
        self.assertEqual(self.sources(self.files("second")), {"one": newest})

    def tagged_messages(self, **scope):
        answer = self.store.view("owner", "search", dict(query="tag:Keep", kinds=["file"], **scope))
        self.assertNotIn("error", answer, answer)
        return [result["match"]["message_id"] for group in answer["groups"] for result in group["results"]]

    def test_file_tags_follow_eligible_carriers_and_restore_their_original_assignment(self):
        self.ready("one", "one.png")
        older = self.carrier(media="one")
        newer = self.carrier(media="one")
        self.committed(self.tag(media="one"))
        self.assertEqual(self.tagged_messages(topic_id="t1"), [newer])
        new_mark = self.committed(self.set_aside(self.target(newer)))["set_aside"]
        self.assertEqual(self.tagged_messages(topic_id="t1"), [older])
        old_mark = self.committed(self.set_aside(self.target(older)))["set_aside"]
        self.rejected(self.tag(media="one", name="New tag"), "FORBIDDEN")
        for scope in ({"topic_id": "t1"}, {"workspace_id": "w1"}, {"everywhere": True}):
            self.assertEqual(self.tagged_messages(**scope), [])
            suggestion = self.store.view("owner", "search", dict(query="keep", **scope))
            self.assertNotIn("tag_suggestion", suggestion)
        choices = self.store.view("owner", "search", {"query": "tag:", "topic_id": "t1"})["tag_suggestions"]
        self.assertNotIn("Keep", [item["name"] for item in choices])
        self.assertEqual(self.sql("SELECT state,revision FROM resource_tags"), [("resting", 2)])

        self.committed(self.restore(self.target(older), old_mark))
        self.assertEqual(self.tagged_messages(topic_id="t1"), [older])
        suggestion = self.store.view("owner", "search", {"query": "keep", "workspace_id": "w1"})
        self.assertEqual(suggestion["tag_suggestion"], {"name": "Keep", "count": 1})
        self.assertEqual(self.sql("SELECT state,revision FROM resource_tags"), [("applied", 3)])
        self.committed(self.restore(self.target(newer), new_mark))
        self.assertEqual(self.tagged_messages(topic_id="t1"), [newer])
        self.assertEqual(self.sql("SELECT state,revision FROM resource_tags"), [("applied", 3)])

    def test_moving_a_set_aside_carrier_keeps_the_destination_tag_resting_until_undo(self):
        self.ready("one", "one.png")
        self.other_topic()
        previous = self.carrier("second", "one")
        self.committed(self.tag("second", media="one"))
        self.committed(self.command("message.unsend", target={"message_id": previous}))
        message = self.carrier(media="one")
        mark = self.committed(self.set_aside(self.target(message)))["set_aside"]
        self.committed(self.command("stack.move", {"topic_id": "second"}, {"message_id": message},
                                    {"source_topic_id": "t1", "move_revision": 0}))
        self.assertEqual(self.sql("SELECT state,revision FROM resource_tags"), [("resting", 2)])
        self.assertEqual(self.tagged_messages(topic_id="second"), [])
        self.committed(self.restore(self.target(message, topic="second"), mark))
        self.assertEqual(self.sql("SELECT state,revision FROM resource_tags"), [("applied", 3)])
        self.assertEqual(self.tagged_messages(topic_id="second"), [message])

    def test_undo_is_fenced_to_the_mark_and_replays_return_the_original_receipts(self):
        self.ready("one", "one.png")
        target = self.target(self.carrier(media="one"))
        saved = self.set_aside(target, op="same-operation")
        mark = self.committed(saved)["set_aside"]
        self.assertEqual(mark["actor_id"], "owner")
        self.assertEqual(mark["operation_id"], "same-operation")
        self.assertGreater(mark["set_aside_at_ms"], 0)
        self.assertEqual(self.set_aside(target, op="same-operation"), saved)
        unchanged = self.committed(self.set_aside(target, actor="agent-a"))
        self.assertFalse(unchanged["changed"])
        self.assertEqual(unchanged["set_aside"], mark)
        self.committed(self.restore(target, mark))
        self.assertFalse(self.committed(self.restore(target, mark))["changed"])
        current = self.committed(self.set_aside(target, actor="agent-a", op="same-operation"))["set_aside"]
        self.rejected(self.restore(target, mark), "REVISION_CONFLICT")
        self.assertEqual(self.set_aside(target, op="same-operation"), saved)
        self.assertEqual(self.files()["total"], 0)
        self.committed(self.restore(target, current))
        self.assertEqual(self.files()["total"], 1)

    def test_a_write_requires_topic_access_and_a_readable_carrier(self):
        self.ready("one", "one.png")
        self.other_topic()
        self.participation("other-reader", True)
        message = self.carrier(media="one", addressees=["agent-a"], whisper=True)
        target = self.target(message)
        before = self.sql("SELECT max(seq) FROM changes")[0][0]
        self.rejected(self.set_aside(target, actor="outsider"), "FORBIDDEN")
        self.rejected(self.set_aside(target, actor="agent-b"), "FORBIDDEN")
        self.rejected(self.set_aside(self.target(message, topic="second")), "FORBIDDEN")
        mark = self.committed(self.set_aside(target, actor="agent-a"))["set_aside"]
        self.rejected(self.restore(target, mark, actor="agent-b"), "FORBIDDEN")
        self.committed(self.restore(target, mark))
        self.assertEqual(self.sql("SELECT scope_kind,scope_id FROM changes WHERE seq>? AND resource_kind='file_carriers'"
                                  " ORDER BY seq", (before,)), [("actor", "owner"), ("actor", "owner")])
        self.assertEqual(self.sources(self.files(actor="agent-a")), {"one": message})
        self.assertEqual(self.sources(self.files(actor="agent-b")), {})
        self.committed(self.command("outcome.end_set", {"state": "archived"}, {"workspace_id": "w1"}))
        self.rejected(self.set_aside(target), "OUTCOME_ARCHIVED")

    def test_fixture_round_trip_preserves_existing_records_and_protects_live_marks(self):
        self.ready("one", "one.png")
        target = self.target(self.carrier(media="one"))
        schema = "SELECT type,name,sql FROM sqlite_schema ORDER BY name"
        fresh = self.sql(schema)
        self.assertEqual(migrate(self.path, "test-instance", self.binding, BEFORE)["schema_version"], BEFORE)
        self.assertEqual(self.sql(schema), [entry for entry in fresh if entry[1] != "file_set_asides"])
        messages = self.sql("SELECT * FROM messages ORDER BY seq")
        carriers = self.sql("SELECT * FROM message_file_carriers")
        self.assertEqual(migrate(self.path, "test-instance", self.binding, AFTER)["schema_version"], AFTER)
        self.assertEqual(self.sql(schema), fresh)
        self.assertEqual(self.sql("SELECT * FROM messages ORDER BY seq"), messages)
        self.assertEqual(self.sql("SELECT * FROM message_file_carriers"), carriers)
        self.assertEqual(self.sql("SELECT * FROM file_set_asides"), [])
        self.assertEqual(self.files()["total"], 1)
        mark = self.committed(self.set_aside(target))["set_aside"]
        with self.assertRaises(MigrationError) as blocked:
            migrate(self.path, "test-instance", self.binding, BEFORE)
        self.assertEqual(blocked.exception.code, "RECORDS_WOULD_BE_LOST")
        self.assertEqual(self.files()["total"], 0)
        self.committed(self.restore(target, mark))
        self.assertEqual(migrate(self.path, "test-instance", self.binding, BEFORE)["schema_version"], BEFORE)
        self.assertEqual(self.sql("SELECT * FROM messages ORDER BY seq"), messages)
        self.assertEqual(self.sql("SELECT * FROM message_file_carriers"), carriers)
