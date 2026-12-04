from __future__ import annotations

from reader_fixture import ReaderCase


class PageTagMovesTest(ReaderCase):
    def topic(self, topic_id, workspace_id="w1"):
        opening = "open-" + topic_id
        self.committed(self.command("opening.save", {"workspace_id": workspace_id, "topic_id": topic_id,
            "title": topic_id, "participants": [], "body": "", "attachments": []},
            {"opening_id": opening}, {"opening_revision": 0}))
        self.committed(self.command("opening.publish", target={"opening_id": opening}, expected={"opening_revision": 1}))
        return {"kind": "topic", "id": topic_id}

    def move(self, scope, revision, operation):
        return self.committed(self.command("memory.move", {"owner_scope": scope}, {"item_id": "page"},
                                           {"item_revision": revision}, op=operation))

    def undo(self, operation, revision):
        return self.committed(self.command("memory.transfer.undo", target={"transfer_id": operation},
                                           expected={"item_revision": revision}))

    def tag(self, topic="t1", actor="owner", revision=0, name="Keep"):
        return self.command("stack.tag", {"name": name, "applied": True}, {"page_id": "page", "topic_id": topic},
                            {"tag_revision": revision}, actor=actor)

    def assignments(self):
        return self.sql("SELECT actor_id,workspace_id,topic_id,state,revision FROM resource_tags ORDER BY actor_id,workspace_id")

    def counts(self):
        return self.sql("SELECT actor_id,workspace_id,shown_count,holding_count FROM tag_names ORDER BY actor_id,workspace_id")

    def marks(self, topic, actor="owner"):
        answer = self.store.view(actor, "memory_items", {"owner_scope": {"kind": "topic", "id": topic}})
        self.assertNotIn("error", answer, answer)
        return {row["id"]: [tag["name"] for tag in row["tags"]] for row in answer["items"]}

    def test_move_and_undo_retarget_without_duplicating_the_outcome_count(self):
        destination = self.topic("second")
        self.committed(self.memory("page"))
        self.committed(self.tag())
        self.move(destination, 1, "move-second")
        self.assertEqual(self.assignments(), [("owner", "w1", "second", "applied", 2)])
        self.assertEqual(self.marks("t1"), {})
        self.assertEqual(self.marks("second"), {"page": ["Keep"]})
        self.assertEqual(self.counts(), [("owner", "w1", 1, 1)])
        self.rejected(self.tag(revision=1), "FORBIDDEN")
        self.rejected(self.tag("second", revision=1), "REVISION_CONFLICT")
        for topic, count in (("t1", 0), ("second", 1)):
            panel = self.store.view("owner", "dossier_topic_tags", {"topic_id": topic})
            self.assertEqual(panel["total"], count)
        self.undo("move-second", 2)
        self.assertEqual(self.assignments(), [("owner", "w1", "t1", "applied", 3)])
        self.assertEqual(self.marks("second"), {})
        self.assertEqual(self.marks("t1"), {"page": ["Keep"]})
        self.assertEqual(self.counts(), [("owner", "w1", 1, 1)])

    def test_cross_outcome_move_rests_original_and_return_wakes_only_that_outcome(self):
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Other", "team": []}))
        destination = self.topic("other-topic", "w2")
        return_topic = self.topic("another-topic")
        self.committed(self.memory("page"))
        self.committed(self.tag())
        self.move(destination, 1, "move-across")
        self.assertEqual(self.assignments(), [("owner", "w1", "t1", "resting", 2)])
        self.assertEqual(self.marks("other-topic"), {"page": []})
        self.assertEqual(self.counts(), [("owner", "w1", 0, 1)])
        self.undo("move-across", 2)
        self.assertEqual(self.marks("t1"), {"page": ["Keep"]})

        self.move(destination, 3, "move-across-again")
        self.committed(self.tag("other-topic", name="Other"))
        self.move(return_topic, 4, "return-to-new-topic")
        self.assertEqual(self.assignments(), [("owner", "w1", "another-topic", "applied", 5),
                                             ("owner", "w2", "other-topic", "resting", 2)])
        self.assertEqual(self.marks("another-topic"), {"page": ["Keep"]})
        self.assertEqual(self.counts(), [("owner", "w1", 1, 1), ("owner", "w2", 0, 1)])
        self.undo("return-to-new-topic", 5)
        self.assertEqual(self.assignments(), [("owner", "w1", "another-topic", "resting", 6),
                                             ("owner", "w2", "other-topic", "applied", 3)])
        self.assertEqual(self.marks("other-topic"), {"page": ["Other"]})

    def test_same_outcome_hidden_destination_wakes_on_access_without_revealing_the_move(self):
        destination = self.topic("private-topic")
        self.committed(self.memory("page"))
        self.participation("other-reader", True)
        self.committed(self.tag(actor="other-reader"))
        self.committed(self.tag(name="Owner tag"))
        self.move(destination, 1, "move-private")
        self.assertEqual(self.assignments(), [("other-reader", "w1", "private-topic", "resting", 2),
                                             ("owner", "w1", "private-topic", "applied", 2)])
        self.assertEqual(self.counts(), [("other-reader", "w1", 0, 1), ("owner", "w1", 1, 1)])
        self.assertEqual(self.sql("SELECT resource_id FROM changes WHERE resource_kind='memory_tags' "
                                  "AND scope_id='other-reader' ORDER BY seq"), [("t1",), ("t1",)])
        self.rejected(self.tag("private-topic", "other-reader", revision=2), "FORBIDDEN")
        for present, state, revision in ((True, "applied", 3), (False, "resting", 4), (True, "applied", 5)):
            self.committed(self.command("participation.set", {"actor_id": "other-reader", "present": present},
                                       {"topic_id": "private-topic"}))
            self.assertEqual(self.assignments()[0], ("other-reader", "w1", "private-topic", state, revision))
            if present:
                self.assertEqual(self.marks("private-topic", "other-reader"), {"page": ["Keep"]})
        self.assertEqual(self.marks("private-topic"), {"page": ["Owner tag"]})

    def test_return_from_outcome_notebook_wakes_in_a_different_topic(self):
        destination = self.topic("return-topic")
        self.committed(self.memory("page"))
        self.committed(self.tag())
        self.move({"kind": "workspace", "id": "w1"}, 1, "to-outcome-notebook")
        self.assertEqual(self.counts(), [("owner", "w1", 0, 1)])
        self.move(destination, 2, "back-to-topic")
        self.assertEqual(self.assignments(), [("owner", "w1", "return-topic", "applied", 3)])
        self.assertEqual(self.marks("return-topic"), {"page": ["Keep"]})
