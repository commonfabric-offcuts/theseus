from __future__ import annotations

from reader_fixture import ReaderCase


class NotebookBatchTest(ReaderCase):
    def batch(self, act, value, pairs, *, actor="owner", op=None):
        targets = [{"item_id": item, "revision": revision} for item, revision in pairs]
        return self.command("memory.batch", {"act": act, "value": value, "targets": targets},
                            target={"topic_id": "t1"}, actor=actor, op=op)

    def undo(self, forward, *, actor="owner", op=None):
        return self.command("memory.batch_undo", {},
                            target={"topic_id": "t1", "operation_id": forward["operation_id"]},
                            actor=actor, op=op)

    def status(self, item, actor="owner"):
        return self.store.view(actor, "memory_status", {"item_id": item})

    def assert_batch_refusal(self, result, item, code):
        self.rejected(result, "BATCH_REFUSED")
        self.assertEqual([(each["item_id"], each["code"]) for each in result["error"]["details"]["refusals"]],
                         [(item, code)])

    def test_delete_checks_writer_and_owner_and_refuses_the_whole_ineligible_set(self):
        self.committed(self.memory("own"))
        self.committed(self.memory("other", actor="owner"))
        read = self.store.view("agent-a", "memory_selection",
                               {"topic_id": "t1", "item_ids": ["own", "other", "missing"]})
        self.assertEqual(read["unavailable"], ["missing"])
        self.assertEqual([(each["item_id"], each["reader_may_delete"]) for each in read["items"]],
                         [("own", True), ("other", False)])
        self.assert_batch_refusal(self.batch("memory.delete", True, [("own", 1), ("other", 1)], actor="agent-a"),
                                  "other", "FORBIDDEN")
        self.assertFalse(self.status("own")["deleted"])
        self.assert_batch_refusal(self.batch("memory.delete", True, [("own", 1)], actor="agent-b"),
                                  "own", "FORBIDDEN")
        forward = self.batch("memory.delete", True, [("own", 1), ("other", 1)], op="delete-set")
        self.assertEqual(self.committed(forward)["changed"], 2)
        self.assertEqual(forward, self.batch("memory.delete", True, [("own", 1), ("other", 1)], op="delete-set"))
        self.assertTrue(self.status("own")["deleted"])
        self.assertTrue(self.status("other")["deleted"])
        self.rejected(self.undo(forward, actor="agent-a"), "FORBIDDEN")
        self.assertEqual(self.committed(self.undo(forward))["changed"], 2)
        self.assertEqual(self.source(self.memory_ref("own", 3))["body"], "Original Notebook words")
        self.assertEqual(self.source(self.memory_ref("other", 3))["body"], "Original Notebook words")
        repeated = self.undo(forward)
        self.rejected(repeated, "BATCH_REFUSED")
        self.assertEqual([each["code"] for each in repeated["error"]["details"]["refusals"]],
                         ["REVISION_CONFLICT", "REVISION_CONFLICT"])

    def test_already_deleted_is_unchanged_after_permission_check_and_undo_ignores_it(self):
        self.committed(self.memory("already"))
        self.committed(self.memory("live"))
        self.committed(self.batch("memory.delete", True, [("already", 1)]))
        self.assert_batch_refusal(self.batch("memory.delete", True, [("already", 1)], actor="agent-b"),
                                  "already", "FORBIDDEN")
        forward = self.batch("memory.delete", True, [("already", 1), ("live", 1)])
        self.assertEqual(self.committed(forward)["unchanged"], ["already"])
        self.assert_batch_refusal(self.batch("memory.star", True, [("already", 0)]), "already", "PAGE_DELETED")
        self.committed(self.undo(forward))
        self.assertTrue(self.status("already")["deleted"])
        self.assertFalse(self.status("live")["deleted"])

    def test_new_revision_and_closed_outcome_prevent_any_delete(self):
        self.committed(self.memory("one"))
        self.committed(self.memory("two"))
        self.committed(self.memory("two", revision=1, body="Edited"))
        self.assert_batch_refusal(self.batch("memory.delete", True, [("one", 1), ("two", 1)]),
                                  "two", "REVISION_CONFLICT")
        self.assertFalse(self.status("one")["deleted"])
        workspace = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]
        self.committed(self.command("outcome.end_set", {"state": "completed"}, {"workspace_id": "w1"},
                                    {"workspace_revision": workspace["version"]}))
        self.assert_batch_refusal(self.batch("memory.delete", True, [("one", 1)]), "one", "FORBIDDEN")

    def test_star_is_private_and_undo_fences_the_reader_revision(self):
        self.committed(self.memory("one"))
        self.committed(self.memory("two"))
        first = self.batch("memory.star", True, [("one", 0), ("two", 0)], actor="agent-a")
        self.assertEqual(self.committed(first)["changed"], 2)
        self.assertFalse(self.status("one")["starred"])
        own = self.status("one", "agent-a")
        self.assertTrue(own["starred"])
        second = self.batch("memory.star", False, [("one", own["star_revision"])], actor="agent-a")
        self.committed(second)
        self.assert_batch_refusal(self.undo(first, actor="agent-a"), "one", "REVISION_CONFLICT")
        self.assertTrue(self.status("two", "agent-a")["starred"])
        self.committed(self.undo(second, actor="agent-a"))
        self.assertTrue(self.status("one", "agent-a")["starred"])

    def test_view_and_command_limit_distinct_targets_to_one_hundred(self):
        pages = ["page-%d" % i for i in range(101)]
        for item in pages:
            self.committed(self.memory(item))
        view = lambda items: self.store.view("owner", "memory_selection", {"topic_id": "t1", "item_ids": items})
        self.rejected(view(pages), "INVALID_ARGUMENT")
        self.rejected(view([pages[0], pages[0]]), "INVALID_ARGUMENT")
        self.assertEqual(len(view(pages[:100])["items"]), 100)
        self.rejected(self.batch("memory.star", True, [(item, 0) for item in pages]), "INVALID_ARGUMENT")
        self.assertEqual(self.committed(self.batch("memory.star", True, [(item, 0) for item in pages[:100]]))["changed"], 100)
