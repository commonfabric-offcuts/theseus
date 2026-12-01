from __future__ import annotations

from test_stacks import StackCase


class DossierBatchUndoTest(StackCase):
    def forward(self, act, targets, **fields):
        return self.command("stack.batch", dict(fields, act=act, targets=targets), {"topic_id": "t1"})

    def undo(self, receipt, *, actor="owner", op=None):
        return self.command("stack.batch_undo", {}, {"topic_id": "t1", "operation_id": receipt["operation_id"]},
                            actor=actor, op=op)

    def checkpoint(self):
        return self.sql("SELECT max(seq) FROM changes")[0][0]

    def acts_since(self, checkpoint):
        return self.sql("SELECT scope_kind,scope_id,resource_id,version FROM changes WHERE seq>? AND resource_kind='acts'",
                        (checkpoint,))

    def one_publication(self, receipt, checkpoint):
        result = self.committed(receipt)
        self.assertEqual(self.acts_since(checkpoint), [("actor", "owner", "t1", result["acts_version"])])
        self.assertEqual(receipt["affected"], [{"kind": "acts", "id": "t1", "version": result["acts_version"]}])
        return result

    def assert_refusals(self, receipt, *expected):
        self.rejected(receipt, "BATCH_REFUSED")
        self.assertEqual([(row["message_id"], row["code"]) for row in receipt["error"]["details"]["refusals"]],
                         list(expected))

    def test_undo_star_restores_fold_and_ignores_already_starred_dossier(self):
        root, other = self.post(), self.post()
        self.committed(self.fold(root))
        self.committed(self.star(other))
        forward = self.forward("message.star", [
            {"message_id": root, "revision": 0, "stars": {}, "fold_revision": 1},
            {"message_id": other, "revision": 1, "stars": {other: 1}, "fold_revision": 0},
        ], starred=True)
        self.assertEqual(self.committed(forward)["unchanged"], [other])
        before = self.checkpoint()
        outcome = self.one_publication(self.undo(forward), before)
        self.assertEqual(outcome["undo_of"], forward["operation_id"])
        self.assertEqual(outcome["changes"], [{"message_id": root, "acts": [
            {"message_id": root, "kind": "message.star", "value": {"starred": False}, "revision": 2},
            {"message_id": root, "kind": "message.fold", "value": {"folded": True}, "revision": 3},
        ]}])
        self.assertEqual((self.acts(root)["starred"], self.acts(root)["folded"]), (False, True))
        self.assertEqual(self.acts(other)["star_revision"], 1)

    def unstar_fixture(self):
        root, another = self.post(), self.post()
        reply = self.post(reply_to=root)
        self.committed(self.fold(reply))
        self.committed(self.star(reply))
        self.committed(self.star(another))
        receipt = self.forward("message.star", [
            {"message_id": root, "revision": 0, "stars": {reply: 1}},
            {"message_id": another, "revision": 1, "stars": {another: 1}},
        ], starred=False)
        self.committed(receipt)
        return root, reply, another, receipt

    def test_undo_unstar_restores_a_reply_only_star_and_retains_its_exact_fold(self):
        root, reply, another, forward = self.unstar_fixture()
        before = self.checkpoint()
        receipt = self.undo(forward, op="undo-once")
        self.one_publication(receipt, before)
        self.assertEqual(self.undo(forward, op="undo-once"), receipt)
        self.assertFalse(self.acts(root)["starred"])
        self.assertEqual((self.acts(reply)["starred"], self.acts(reply)["star_revision"]), (True, 3))
        self.assertEqual((self.acts(reply)["folded"], self.acts(reply)["fold_revision"]), (True, 1))
        self.assertTrue(self.acts(another)["starred"])
        self.assert_refusals(self.undo(forward), (root, "REVISION_CONFLICT"), (another, "REVISION_CONFLICT"))
        self.assertEqual(len(self.acts_since(before)), 1)

    def test_a_newer_star_refuses_the_entire_undo(self):
        root, reply, another, forward = self.unstar_fixture()
        self.committed(self.star(another, revision=2))
        before = self.checkpoint()
        self.assert_refusals(self.undo(forward), (another, "REVISION_CONFLICT"))
        self.assertEqual(self.acts_since(before), [])
        self.assertFalse(self.acts(reply)["starred"])
        self.assertEqual(self.acts(reply)["star_revision"], 2)
        self.assertEqual(self.acts(another)["star_revision"], 3)

    def test_a_later_fold_or_join_invalidates_undo_on_its_reply(self):
        root, reply, another, forward = self.unstar_fixture()
        self.committed(self.fold(reply, on=False, revision=1))
        self.assert_refusals(self.undo(forward), (root, "REVISION_CONFLICT"))
        self.committed(self.join(reply, another))
        self.assert_refusals(self.undo(forward), (root, "STACK_CHANGED"))
        self.assertFalse(self.acts(another)["starred"])

    def tag(self, root, name, revision=0):
        return self.committed(self.command("stack.tag", {"name": name, "applied": True},
                                           {"message_id": root}, {"tag_revision": revision}))

    def test_undo_clear_tag_restores_applied_and_resting_assignments_with_counts(self):
        visible, resting = self.post(), self.post()
        self.tag(visible, "Work")
        self.tag(resting, "Work")
        self.committed(self.command("stack.trash", {"trashed": True}, {"message_id": resting}, {"trash_revision": 0}))
        forward = self.forward("stack.tag", [{"message_id": visible, "revision": 1},
                                             {"message_id": resting, "revision": 2}], name="work", applied=False)
        self.committed(forward)
        self.assertEqual(self.sql("SELECT dossier_count,holding_count FROM tag_names"), [(0, 0)])
        before = self.checkpoint()
        self.one_publication(self.undo(forward), before)
        self.assertEqual(self.sql("SELECT dossier_count,holding_count FROM tag_names"), [(1, 2)])
        self.assertEqual(self.sql("SELECT target_id,state,revision FROM target_tags ORDER BY target_seq"),
                         [(visible, "applied", 3), (resting, "resting", 4)])

    def test_undo_tag_rechecks_capacity_and_can_clear_a_forward_tag(self):
        first, second = self.post(), self.post()
        forward = self.forward("stack.tag", [{"message_id": first, "revision": 0},
                                             {"message_id": second, "revision": 0}], name="Work", applied=True)
        self.committed(forward)
        self.committed(self.undo(forward))
        self.assertEqual(self.sql("SELECT dossier_count,holding_count FROM tag_names"), [(0, 0)])
        for root in (first, second):
            self.tag(root, "Work", revision=2)
        cleared = self.forward("stack.tag", [{"message_id": first, "revision": 3},
                                             {"message_id": second, "revision": 3}], name="Work", applied=False)
        self.committed(cleared)
        for index in range(20):
            self.tag(second, "Full %d" % index)
        self.assert_refusals(self.undo(cleared), (second, "DOSSIER_TAG_LIMIT"))
        self.assertEqual(self.sql("SELECT state FROM target_tags WHERE name_key='work'"), [("cleared",), ("cleared",)])

    def test_undo_archive_restores_the_saved_rank_and_preserves_cleared_new(self):
        root = self.post()
        through = self.sql("SELECT seq FROM messages WHERE id=?", (root,))[0][0]
        self.post(reply_to=root)
        unrelated = self.post()
        def order():
            return self.sql("SELECT key,entry_key,tie FROM dossier_order WHERE actor_id='owner' AND root_id=?", (root,))
        former = order()
        forward = self.forward("stack.aside", [{"message_id": root, "revision": 0, "through": through}], clear_new=True)
        self.assertEqual(self.committed(forward)["cleared_new"][0]["deliveries"], 1)
        self.assertNotEqual(order(), former)
        self.committed(self.act("stack.place", unrelated, {"key": 23}))
        self.committed(self.undo(forward))
        self.assertEqual(order(), former)
        self.assertEqual((self.acts(root)["aside"], self.acts(root)["aside_revision"]), (None, 2))
        self.assertEqual(self.sql("SELECT state FROM deliveries WHERE recipient_id='owner' AND message_id=?", (root,)),
                         [("acknowledged",)])

    def test_later_order_change_refuses_undo_even_at_the_same_aside_revision(self):
        root = self.post()
        through = self.sql("SELECT seq FROM messages WHERE id=?", (root,))[0][0]
        forward = self.forward("stack.aside", [{"message_id": root, "revision": 0, "through": through}])
        self.committed(forward)
        self.committed(self.act("stack.place", root, {"key": 1.5}))
        self.assert_refusals(self.undo(forward), (root, "REVISION_CONFLICT"))
        self.assertEqual(self.acts(root)["aside_revision"], 1)

    def test_later_place_revision_refuses_all_undo_even_if_the_rank_returns(self):
        for place_on in ("root", "reply"):
            with self.subTest(place_on=place_on):
                other, root = self.post(), self.post()
                through = self.sql("SELECT seq FROM messages WHERE id=?", (root,))[0][0]
                reply = self.post(reply_to=root)
                target = root if place_on == "root" else reply
                self.committed(self.act("stack.place", target, {"key": 100}))
                forward = self.forward("stack.aside", [
                    {"message_id": other, "revision": 0, "through": through},
                    {"message_id": root, "revision": 0, "through": through},
                ])
                delta = self.committed(forward)["changes"][1]["acts"][0]
                prior, saved = delta["previous_order"], delta["order"]
                self.assertEqual(prior["key"], 100)
                self.assertNotEqual(prior, saved)
                self.committed(self.act("stack.place", target, {"key": 50}, revision=1))
                self.committed(self.act("stack.place", target, {"key": saved["key"]}, revision=2))
                order = self.sql("SELECT key,entry_key,tie FROM dossier_order WHERE actor_id='owner' AND root_id=?", (root,))
                self.assertEqual(order, [(saved["key"], saved["entry_key"], saved["tie"])])
                before = self.checkpoint()
                self.assert_refusals(self.undo(forward), (root, "REVISION_CONFLICT"))
                self.assertEqual(self.acts_since(before), [])
                self.assertEqual(self.acts(other)["aside_revision"], 1)
                self.assertEqual(self.acts(root)["aside_revision"], 1)
                self.assertEqual(self.acts(target)["place_revision"], 3)

    def test_undo_uses_only_the_readers_committed_receipt_and_a_no_op_stays_empty(self):
        root = self.post()
        self.committed(self.star(root))
        forward = self.forward("message.star", [
            {"message_id": root, "revision": 1, "stars": {root: 1}, "fold_revision": 0},
        ], starred=True)
        self.assertFalse(self.committed(forward)["changed"])
        self.rejected(self.undo(forward, actor="agent-a"), "FORBIDDEN")
        self.rejected(self.undo({"operation_id": "unknown-operation"}), "FORBIDDEN")
        false_forward = self.star(root, on=False, revision=1)
        self.rejected(self.undo(false_forward), "FORBIDDEN")
        before = self.checkpoint()
        result = self.committed(self.undo(forward))
        self.assertFalse(result["changed"])
        self.assertEqual(result["changes"], [])
        self.assertEqual(self.acts_since(before), [])
