from __future__ import annotations

import sqlite3
from unittest.mock import patch

from aim_next import dossier_batch
from aim_next.contract import Refusal
from test_stacks import StackCase


class DossierBatchTrashTest(StackCase):
    def trash(self, targets, op=None):
        return self.command("stack.batch", {"act": "stack.trash", "trashed": True, "targets": targets},
                            {"topic_id": "t1"}, op=op)

    def target(self, root, through=None, revision=0):
        if through is None:
            through = self.sql("SELECT seq FROM messages WHERE id=?", (root,))[0][0]
        return {"message_id": root, "through": through, "revision": revision}

    def position(self, root):
        return self.store.view("owner", "stack_positions", {"topic_id": "t1", "message_ids": [root]})["items"][0]["stack_position"]

    def mark(self, message, revision=0):
        return self.committed(self.command("message.mark", {"marked": True}, {"message_id": message},
                                           {"mark_revision": revision}))

    def pending(self, message):
        return self.sql("SELECT id FROM deliveries WHERE recipient_id='owner' AND message_id=? AND state='pending'", (message,))

    def reading_state(self):
        names = ("delivery_groups", "deliveries", "recipient_schedule", "message_marks", "message_acts", "target_tags")
        return [sorted(self.sql("SELECT * FROM " + name), key=repr) for name in names]

    def test_trash_uses_one_read_boundary_per_root_and_undo_restores_prior_placement(self):
        first = self.post()
        second = self.post(addressees=["owner"], intent="tell")
        untouched = self.post(addressees=["owner"], intent="tell")
        reply_first = self.post(reply_to=first)
        late = self.post(reply_to=first)
        reply_second = self.post(reply_to=second)
        through_first, through_second = [self.target(mid)["through"] for mid in (reply_first, reply_second)]
        self.mark(reply_first)
        self.mark(late)
        self.committed(self.command("stack.aside", {"through": through_second}, {"message_id": second}, {"aside_revision": 0}))
        self.committed(self.act("stack.place", first, {"key": 42}))
        placements = [self.position(root) for root in (first, second)]
        for root in (first, second):
            self.committed(self.command("stack.tag", {"name": "Work", "applied": True},
                                        {"message_id": root}, {"tag_revision": 0}))
        # A correction on an otherwise eligible message is a separate notice.
        with sqlite3.connect(self.path) as db:
            db.row_factory = sqlite3.Row
            correction = self.store._queue_delivery(db, reply_first, "owner", "t1", {"correction": 1}, revision=2)
        before = self.sql("SELECT max(seq) FROM changes")[0][0]
        cuts = [self.target(first, through_first), self.target(second, through_second)]

        groups_check = patch.object(dossier_batch, "unread_groups", wraps=dossier_batch.unread_groups)
        seen_check = patch.object(dossier_batch, "_seen_seq", wraps=dossier_batch._seen_seq)
        settle_check = patch.object(self.store, "_acknowledge_many", wraps=self.store._acknowledge_many)
        with groups_check as groups, seen_check as seen, settle_check as settle:
            forward = self.trash(cuts, op="trash-once")
            groups.assert_called_once()
            seen.assert_called_once()
            settle.assert_called_once()
            self.assertEqual(len(settle.call_args.args[2]), 4)
        result = self.committed(forward)
        self.assertLess(result["acts_before"], result["acts_version"])
        for change, prior in zip(result["changes"], placements):
            saved = change["acts"][0]["previous_placement"]
            self.assertEqual(saved, {
                "aside": {"through": prior["through"]},
                "aside_revision": prior["aside_revision"],
                "order": {"key": prior["order_key"], "tie": prior["order_tie"], "entry_key": prior["order_entry_key"]},
            })
        self.assertEqual(result["cleared_new"], [
            {"message_id": first, "through": through_first, "deliveries": 2, "marks": 1},
            {"message_id": second, "through": through_second, "deliveries": 2, "marks": 0},
        ])
        self.assertEqual(self.trash(cuts, op="trash-once"), forward)
        self.assertEqual(self.pending(reply_first), [(correction,)])
        self.assertEqual(self.pending(reply_second), [])
        self.assertTrue(self.pending(late))
        self.assertTrue(self.pending(untouched))
        self.assertLess(self.target(late)["through"], through_second)
        self.assertEqual(self.sql("SELECT dossier_count,holding_count FROM tag_names"), [(0, 2)])
        self.assertEqual(self.sql("SELECT revision FROM message_marks WHERE message_id IN (?,?) ORDER BY seq",
                                  (reply_first, late)), [(2,), (1,)])
        self.assertEqual(self.sql("SELECT version FROM changes WHERE resource_kind='acts' AND seq>?", (before,)),
                         [(result["acts_version"],)])
        for count, head, actual_count, actual_head in self.sql(
                "SELECT g.pending_count,g.first_pending_seq,count(d.seq),min(d.seq) FROM delivery_groups g "
                "LEFT JOIN deliveries d ON d.group_id=g.id AND d.state='pending' WHERE g.recipient_id='owner' GROUP BY g.id"):
            self.assertEqual((count, head), (actual_count, actual_head))
        self.assertEqual(self.sql("SELECT pending_count FROM recipient_schedule WHERE recipient_id='owner'"),
                         self.sql("SELECT sum(pending_count) FROM delivery_groups WHERE recipient_id='owner' AND active=1"))
        self.assertTrue(all(self.position(root)["trashed"] for root in (first, second)))

        undo = self.committed(self.command("stack.batch_undo", {}, {"topic_id": "t1", "operation_id": forward["operation_id"]}))
        self.assertEqual([change["acts"][0]["revision"] for change in undo["changes"]], [2, 2])
        fields = ("below", "through", "aside_revision", "order_key", "order_entry_key", "order_tie")
        for root, old_position in zip((first, second), placements):
            after = self.position(root)
            self.assertFalse(after["trashed"])
            self.assertEqual([after[field] for field in fields], [old_position[field] for field in fields])
        self.assertEqual(self.pending(reply_first), [(correction,)])
        self.assertEqual(self.pending(reply_second), [])
        self.assertTrue(self.pending(late))
        self.assertEqual(self.sql("SELECT dossier_count,holding_count FROM tag_names"), [(2, 2)])

    def test_trash_refusals_leave_all_state_and_counts_untouched(self):
        valid, stale, joined, future = [self.post() for _ in range(4)]
        self.mark(valid)
        self.committed(self.join(joined, valid))
        before = self.reading_state()
        targets = [self.target(valid), self.target(stale, revision=1), self.target(joined),
                   self.target(future, through=1000000), self.target("m-missing", through=1)]
        receipt = self.trash(targets)
        self.rejected(receipt, "BATCH_REFUSED")
        self.assertEqual([(row["message_id"], row["code"]) for row in receipt["error"]["details"]["refusals"]], [
            (stale, "REVISION_CONFLICT"), (joined, "STACK_CHANGED"), (future, "INVALID_ARGUMENT"), ("m-missing", "FORBIDDEN"),
        ])
        self.assertEqual(self.reading_state(), before)

    def test_trash_no_op_keeps_revision_but_clears_new(self):
        root = self.post()
        self.committed(self.command("stack.trash", {"trashed": True}, {"message_id": root}, {"trash_revision": 0}))
        self.assertTrue(self.pending(root))
        result = self.committed(self.trash([self.target(root, revision=1)]))
        self.assertFalse(result["changed"])
        self.assertEqual(result["unchanged"], [root])
        self.assertEqual(result["cleared_new"][0]["deliveries"], 1)
        self.assertEqual(self.pending(root), [])
        self.assertEqual(self.position(root)["trash_revision"], 1)
        self.assertNotIn("acts_version", result)

    def test_reply_that_changes_an_archived_place_in_trash_refuses_all_undo(self):
        other, archived = self.post(), self.post()
        self.committed(self.act("stack.place", archived, {"key": 100}))
        through = self.target(archived)["through"]
        self.committed(self.command("stack.aside", {"through": through}, {"message_id": archived},
                                    {"aside_revision": 0}))
        prior = self.position(archived)
        self.assertEqual((prior["below"], prior["order_key"]), (True, 100))
        forward = self.trash([self.target(other, through), self.target(archived, through)])
        self.committed(forward)
        later = self.post(reply_to=archived)
        moved = self.position(archived)
        self.assertTrue(moved["trashed"])
        self.assertNotEqual(moved["order_key"], prior["order_key"])
        self.assertTrue(self.pending(later))
        before = self.reading_state()

        receipt = self.command("stack.batch_undo", {}, {"topic_id": "t1", "operation_id": forward["operation_id"]})
        self.rejected(receipt, "BATCH_REFUSED")
        self.assertEqual([(each["message_id"], each["code"]) for each in receipt["error"]["details"]["refusals"]],
                         [(archived, "REVISION_CONFLICT")])
        self.assertEqual(self.reading_state(), before)
        self.assertTrue(self.pending(later))
        self.assertTrue(self.position(other)["trashed"])
        self.assertEqual(self.position(archived)["order_key"], moved["order_key"])

    def test_undo_trash_checks_the_aside_revision_even_when_rank_is_unchanged(self):
        root = self.post()
        target = self.target(root)
        forward = self.trash([target])
        self.committed(forward)
        prior = self.position(root)
        self.committed(self.command("stack.aside", {"through": target["through"]}, {"message_id": root},
                                    {"aside_revision": 0}))
        self.assertEqual(self.position(root)["order_key"], prior["order_key"])
        receipt = self.command("stack.batch_undo", {}, {"topic_id": "t1", "operation_id": forward["operation_id"]})
        self.rejected(receipt, "BATCH_REFUSED")
        self.assertEqual(receipt["error"]["details"]["refusals"][0]["code"], "REVISION_CONFLICT")
        self.assertTrue(self.position(root)["trashed"])

    def test_failure_after_settlement_rolls_back_deliveries_marks_and_places(self):
        first, second = self.post(), self.post()
        self.mark(first)
        before = self.reading_state()
        delegate = self.store._record_act

        def fail_second(db, kind, message, *args, **kwargs):
            if message["id"] == second and kind == "trash":
                self.assertEqual(db.execute("SELECT state FROM deliveries WHERE message_id=? AND recipient_id='owner'",
                                            (first,)).fetchone()[0], "acknowledged")
                raise Refusal("TEST_STOP", "The isolated fixture refused after settlement")
            return delegate(db, kind, message, *args, **kwargs)

        with patch.object(self.store, "_record_act", side_effect=fail_second):
            receipt = self.trash([self.target(first), self.target(second)])
        self.rejected(receipt, "TEST_STOP")
        self.assertEqual(self.reading_state(), before)
