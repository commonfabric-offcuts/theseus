from __future__ import annotations

from reader_fixture import ReaderCase
from legacy_assignments import resource


class PageAssignmentMovesTest(ReaderCase):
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

    def pages(self, topic, actor="owner", kind="topic"):
        answer = self.store.view(actor, "memory_items", {"owner_scope": {"kind": kind, "id": topic}})
        self.assertNotIn("error", answer, answer)
        for item in answer["items"]:
            self.assertNotIn("tags", item)
        ids = {row["id"] for row in answer["items"]}
        self.assertEqual(len(ids), len(answer["items"]))
        return ids

    def test_move_and_undo_show_one_copy_in_the_current_topic(self):
        destination = self.topic("second")
        self.committed(self.memory("page"))
        resource(self.path, "page", "page")
        self.move(destination, 1, "move-second")
        self.assertEqual(self.pages("t1"), set())
        self.assertEqual(self.pages("second"), {"page"})
        self.undo("move-second", 2)
        self.assertEqual(self.pages("second"), set())
        self.assertEqual(self.pages("t1"), {"page"})

    def test_cross_outcome_move_undo_and_return_to_a_different_topic(self):
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Other", "team": []}))
        destination = self.topic("other-topic", "w2")
        return_topic = self.topic("another-topic")
        self.committed(self.memory("page"))
        resource(self.path, "page", "page")
        self.move(destination, 1, "move-across")
        self.assertEqual(self.pages("t1"), set())
        self.assertEqual(self.pages("other-topic"), {"page"})
        self.undo("move-across", 2)
        self.assertEqual(self.pages("t1"), {"page"})
        self.assertEqual(self.pages("other-topic"), set())

        self.move(destination, 3, "move-across-again")
        resource(self.path, "page", "page", topic="other-topic", name="Other")
        self.move(return_topic, 4, "return-to-new-topic")
        self.assertEqual(self.pages("another-topic"), {"page"})
        self.assertEqual(self.pages("other-topic"), set())
        self.assertEqual(self.pages("t1"), set())
        self.undo("return-to-new-topic", 5)
        self.assertEqual(self.pages("other-topic"), {"page"})
        self.assertEqual(self.pages("another-topic"), set())

    def test_hidden_destination_is_visible_only_while_access_is_granted(self):
        destination = self.topic("private-topic")
        self.committed(self.memory("page"))
        self.participation("other-reader", True)
        resource(self.path, "page", "page", actor="other-reader")
        resource(self.path, "page", "page", name="Owner tag")
        self.assertEqual(self.pages("t1", "other-reader"), {"page"})
        self.move(destination, 1, "move-private")
        self.assertEqual(self.pages("t1", "other-reader"), set())
        self.assertEqual(self.sql("SELECT resource_id FROM changes WHERE resource_kind='memory_tags' "
                                  "AND scope_id='other-reader' ORDER BY seq"), [("t1",)])
        self.rejected(self.store.view("other-reader", "memory_items", {"owner_scope": destination}), "FORBIDDEN")
        for present in (True, False, True):
            self.committed(self.command("participation.set", {"actor_id": "other-reader", "present": present},
                                       {"topic_id": "private-topic"}))
            if present:
                self.assertEqual(self.pages("private-topic", "other-reader"), {"page"})
            else:
                read = self.store.view("other-reader", "memory_items", {"owner_scope": destination})
                self.rejected(read, "FORBIDDEN")
        self.assertEqual(self.pages("private-topic"), {"page"})

    def test_return_from_outcome_notebook_moves_the_page_to_a_different_topic(self):
        destination = self.topic("return-topic")
        self.committed(self.memory("page"))
        resource(self.path, "page", "page")
        self.move({"kind": "workspace", "id": "w1"}, 1, "to-outcome-notebook")
        self.assertEqual(self.pages("t1"), set())
        self.assertEqual(self.pages("w1", kind="workspace"), {"page"})
        self.move(destination, 2, "back-to-topic")
        self.assertEqual(self.pages("w1", kind="workspace"), set())
        self.assertEqual(self.pages("return-topic"), {"page"})
