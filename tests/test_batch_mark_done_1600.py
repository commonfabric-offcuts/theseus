from __future__ import annotations

from unittest.mock import patch

from test_stacks import StackCase


class BatchDoneCase(StackCase):
    def targets(self, *roots):
        selection = self.store.view("owner", "dossier_selection", {"topic_id": "t1", "message_ids": list(roots)})
        return [dict(message_id=item["message_id"], through=item["through"], revision=item["aside_revision"])
                for item in selection["items"]]

    def mark(self, targets, op=None, **args):
        return self.command("stack.batch", {"act": "stack.aside", "done": True, "clear_new": True,
                                             "targets": targets, **args}, {"topic_id": "t1"}, op=op)

    def undo(self, batch, op=None):
        return self.command("stack.batch_undo", {}, {"topic_id": "t1", "operation_id": batch["operation_id"]}, op=op)

    def aside(self, root, **args):
        target, = self.targets(root)
        return self.committed(self.command("stack.aside", {"through": target["through"], **args},
                                           {"message_id": root}, {"aside_revision": target["revision"]}))

    def test_mixed_set_done_replay_and_one_undo(self):
        fresh, kept, archived, done = roots = [self.post() for _ in range(4)]
        self.committed(self.star(kept))
        self.aside(kept, keep=True)
        self.aside(archived)
        with patch("aim_next.stacks._now_ms", return_value=1000):
            original = self.aside(done, done=True)["done"]
        targets = self.targets(*roots)
        with patch("aim_next.stacks._now_ms", return_value=2000):
            batch = self.mark(targets, op="done-set")
        result = self.committed(batch)
        self.assertEqual(self.mark(targets, op="done-set"), batch)
        self.assertEqual(result["unchanged"], [done])
        self.assertEqual([change["message_id"] for change in result["changes"]], roots[:-1])
        self.assertEqual([row["through"] for row in result["cleared_new"]], [t["through"] for t in targets])
        self.assertEqual(len(batch["affected"]), 1)
        for root in roots[:-1]:
            self.assertEqual(self.acts(root)["aside_done"], {"manual": True, "operation_id": "done-set"})
            self.assertEqual(self.acts(root).get("aside_done_ms"), 2000)
            self.assertNotIn("aside_done", self.acts(root, actor="agent-a"))
        self.assertNotIn("aside_keep", self.acts(kept))
        self.assertEqual(self.acts(done)["aside_done"], original)
        again = self.committed(self.mark(self.targets(*roots)))
        self.assertEqual(again["unchanged"], roots)
        self.assertFalse(again["changed"])
        self.assertEqual(self.acts(done).get("aside_done_ms"), 1000)
        self.assertEqual(self.sql("SELECT json_extract(value,'$.done_ms'),at_ms FROM message_acts "
                                  "WHERE kind='aside' AND json_extract(value,'$.done.operation_id')='done-set'"),
                         [(2000, 2000)] * 3)
        undo = self.undo(batch, op="restore-set")
        self.assertEqual(self.committed(undo)["undo_of"], "done-set")
        self.assertEqual(self.undo(batch, op="restore-set"), undo)
        self.assertEqual(self.mark(targets, op="done-set"), batch)
        self.assertIsNone(self.acts(fresh)["aside"])
        self.assertTrue(self.acts(kept)["aside_keep"])
        self.assertTrue(self.acts(kept)["starred"])
        self.assertEqual(self.acts(archived)["aside"], targets[2]["through"])
        for root in roots[:-1]:
            self.assertNotIn("aside_done", self.acts(root))
        self.assertEqual(self.acts(done)["aside_done"], original)

    def test_undo_restores_delegated_archive_after_new_activity(self):
        root, other = self.post(), self.post()
        request = self.post("Archive " + root, actor="owner", addressees=["agent-a"], intent="tell")
        before = self.committed(self.command("stack.archive_for", {"request_id": request},
                                              {"message_id": root, "reader_id": "owner"},
                                              {"request_revision": 1}, actor="agent-a"))

        def position():
            row, = self.store.view("owner", "stack_positions", {"topic_id": "t1", "message_ids": [root]})["items"]
            return row["stack_position"]

        self.assertEqual(position()["archived_by"], "agent-a")
        same = self.mark(self.targets(root, other))
        self.committed(same)
        personal = position()
        self.assertEqual(personal["aside_done"]["operation_id"], same["operation_id"])
        self.assertNotIn("archived_by", personal)
        self.committed(self.undo(same))
        self.assertEqual(position()["archived_by"], "agent-a")
        self.assertNotIn("aside_done", position())
        self.post("New activity", reply_to=root, addressees=["owner"], intent="tell")
        later = self.mark(self.targets(root, other))
        self.committed(later)
        self.assertNotIn("archived_by", position())
        self.committed(self.undo(later))
        restored = position()
        self.assertEqual(restored["through"], before["through"])
        self.assertEqual(restored["archived_by"], "agent-a")
        self.assertNotIn("aside_done", restored)

    def test_requires_positive_boundary_and_literal_true_only_for_aside(self):
        root = self.post()
        targets = self.targets(root)
        for invalid in (False, 0, 1, "true", None, [], {}):
            with self.subTest(invalid=invalid):
                self.rejected(self.mark(targets, done=invalid), "INVALID_ARGUMENT")
        for through in (None, 0, True, "1"):
            self.rejected(self.mark([dict(targets[0], through=through)]), "INVALID_ARGUMENT")
        self.rejected(self.mark([dict(message_id=root, revision=0)]), "INVALID_ARGUMENT")
        self.rejected(self.command("stack.batch", {"act": "stack.trash", "done": True, "trashed": True,
                                                    "targets": targets}, {"topic_id": "t1"}), "INVALID_ARGUMENT")
        self.assertEqual(self.rows("aside"), [])
        self.committed(self.mark(targets, clear_new=False))

    def test_bad_boundary_stale_revision_and_trash_refuse_every_target_before_clearing_new(self):
        first, other = self.post(), self.post()
        targets = self.targets(first, other)

        def refused(second, reason):
            receipt = self.mark([targets[0], second])
            self.rejected(receipt, "BATCH_REFUSED")
            self.assertEqual([(r["message_id"], r["code"]) for r in receipt["error"]["details"]["refusals"]],
                             [(other, reason)])
            self.assertEqual(self.acts(first)["aside_revision"], 0)
            self.assertEqual(self.sql("SELECT state FROM deliveries WHERE recipient_id='owner' AND message_id=?",
                                      (first,)), [("pending",)])

        refused(dict(targets[1], through=targets[0]["through"]), "INVALID_ARGUMENT")
        refused(dict(targets[1], through=9999999), "INVALID_ARGUMENT")
        refused(dict(targets[1], revision=1), "REVISION_CONFLICT")
        self.committed(self.command("stack.trash", {"trashed": True}, {"message_id": other}, {"trash_revision": 0}))
        refused(targets[1], "REVISION_CONFLICT")

    def test_later_replies_remain_new_and_stale_undo_changes_nothing(self):
        first, other = self.post(), self.post()
        targets = self.targets(first, other)
        reply = self.post("Later", reply_to=first, addressees=["owner"], intent="tell")
        batch = self.mark(targets)
        self.committed(batch)
        self.assertEqual(self.acts(first)["aside"], targets[0]["through"])
        self.assertEqual(self.sql("SELECT state FROM deliveries WHERE recipient_id='owner' AND message_id=?",
                                  (reply,)), [("pending",)])
        self.committed(self.command("stack.aside", {"through": None}, {"message_id": other}, {"aside_revision": 1}))
        self.rejected(self.undo(batch), "BATCH_REFUSED")
        self.assertEqual(self.acts(first)["aside_done"]["operation_id"], batch["operation_id"])
        self.assertIsNone(self.acts(other)["aside"])
