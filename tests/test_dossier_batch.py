from __future__ import annotations

import sqlite3
from unittest.mock import patch

from test_stacks import StackCase


class DossierBatchTest(StackCase):
    def batch(self, act, targets, *, topic="t1", actor="owner", op=None, **options):
        return self.command("stack.batch", dict(options, act=act, targets=targets),
                            {"topic_id": topic}, actor=actor, op=op)

    def target(self, message, revision=0, **fields):
        return dict(fields, message_id=message, revision=revision)

    def star_target(self, message, revision=0, fold_revision=0, stars=None):
        return self.target(message, revision, fold_revision=fold_revision, stars=stars or {})

    def tag(self, message, name, applied=True, revision=0):
        return self.committed(self.command("stack.tag", {"name": name, "applied": applied},
                                           {"message_id": message}, {"tag_revision": revision}))

    def changes_since(self, checkpoint):
        return self.sql("SELECT scope_kind,scope_id,resource_id,version FROM changes "
                        "WHERE seq>? AND resource_kind='acts' ORDER BY seq", (checkpoint,))

    def checkpoint(self):
        return self.sql("SELECT max(seq) FROM changes")[0][0]

    def refusals(self, result, expected):
        self.rejected(result, "BATCH_REFUSED")
        self.assertTrue(result["recorded"])
        self.assertEqual([(row["message_id"], row["code"]) for row in result["error"]["details"]["refusals"]],
                         expected)

    def test_notice_archive_refuses_a_root_promoted_after_the_dock_read(self):
        first = self.post("A notice")
        second = self.post("Another notice")
        args = {"topic_id": "t1", "include_notices": True}
        rows = self.store.view("owner", "topic_open_dossiers", args)["items"]
        targets = [self.target(row["root_id"], through=row["notice"]["seq"]) for row in rows if row.get("notice")]
        self.assertEqual({target["message_id"] for target in targets}, {first, second})
        self.post("My reply", actor="owner", reply_to=first)
        result = self.batch("stack.aside", targets, clear_new=True, notices_only=True)
        self.refusals(result, [(first, "STACK_CHANGED")])
        self.assertEqual(result["error"]["details"]["refusals"][0]["message"],
                         "A notice has changed. Open Dossiers and try again.")
        open_rows = {row["root_id"]: row for row in self.store.view("owner", "topic_open_dossiers", args)["items"]}
        self.assertNotIn("notice", open_rows[first])
        self.assertIsNone(open_rows[second]["placement"]["through"])

    def test_batch_clear_new_reads_only_the_observed_openings(self):
        root = self.post("A notice", addressees=["owner"], intent="tell")
        other = self.post("An unrelated message", addressees=["owner"], intent="tell")
        reply = self.post("A later reply", reply_to=root, addressees=["owner"], intent="tell")
        through = self.sql("SELECT seq FROM messages WHERE id=?", (root,))[0][0]
        result = self.committed(self.batch("stack.clear_new", [{"message_id": root, "through": through}]))
        self.assertEqual(result["cleared_new"], [{"message_id": root, "through": through, "deliveries": 1, "marks": 0}])
        self.assertFalse(result["changed"])
        self.assertEqual(self.sql("SELECT message_id FROM deliveries WHERE recipient_id='owner' AND state='pending' ORDER BY seq"),
                         [(other,), (reply,)])

    def test_star_unfolds_atomically_with_one_publication_and_retries_exactly(self):
        first, second = self.post(), self.post()
        self.committed(self.fold(first))
        before = self.checkpoint()
        targets = [self.star_target(first, fold_revision=1), self.star_target(second)]
        with patch.object(self.store, "_refresh_dossier_tags", wraps=self.store._refresh_dossier_tags) as refresh:
            receipt = self.batch("message.star", targets, starred=True, op="batch-retry")
            refresh.assert_called_once()
            self.assertEqual(refresh.call_args.args[1], [first, second])
        result = self.committed(receipt)
        star, fold = result["changes"][0]["acts"]
        self.assertEqual(star, {"message_id": first, "kind": "message.star", "previous": {"starred": False},
                                "before_revision": 0, "after_revision": 1})
        self.assertEqual(fold, {"message_id": first, "kind": "message.fold", "previous": {"folded": True},
                                "before_revision": 1, "after_revision": 2})
        self.assertTrue(self.acts(first)["starred"])
        self.assertFalse(self.acts(first)["folded"])
        self.assertTrue(self.acts(second)["starred"])
        self.assertEqual(self.changes_since(before), [("actor", "owner", "t1", result["acts_version"])])
        self.assertEqual(receipt["affected"], [{"kind": "acts", "id": "t1", "version": result["acts_version"]}])
        self.assertEqual(self.batch("message.star", targets, starred=True, op="batch-retry"), receipt)
        before = self.checkpoint()
        no_op = self.committed(self.batch("message.star", [self.star_target(first, 1, 2, {first: 1}),
                                          self.star_target(second, 1, stars={second: 1})], starred=True))
        self.assertEqual(no_op["unchanged"], [first, second])
        self.assertFalse(no_op["changed"])
        self.assertNotIn("acts_version", no_op)
        self.assertEqual(self.changes_since(before), [])

    def test_unstar_fences_reply_stars_and_keeps_their_exact_fold_state(self):
        root, joined, other = self.post(), self.post(), self.post()
        reply = self.post(reply_to=joined)
        other_reply = self.post(reply_to=other)
        self.committed(self.join(joined, root))
        self.committed(self.fold(reply))
        self.committed(self.star(reply))
        self.committed(self.star(other))
        self.committed(self.star(other_reply))
        no_op = self.committed(self.batch("message.star", [self.star_target(root, stars={reply: 1})], starred=True))
        self.assertEqual(no_op["unchanged"], [root])
        self.assertFalse(self.acts(root)["starred"])
        before = self.checkpoint()
        targets = [self.target(other, 1, stars={other: 1, other_reply: 1}), self.target(root, stars={})]
        self.refusals(self.batch("message.star", targets, starred=False), [(root, "REVISION_CONFLICT")])
        self.assertEqual(self.changes_since(before), [])
        self.assertTrue(self.acts(other)["starred"])

        targets[1]["stars"] = {reply: 1}
        result = self.committed(self.batch("message.star", targets, starred=False))
        self.assertEqual([row["message_id"] for row in result["changes"][0]["acts"]], [other, other_reply])
        self.assertFalse(self.acts(other)["starred"])
        self.assertFalse(self.acts(other_reply)["starred"])
        self.assertEqual(result["changes"][1]["message_id"], root)
        self.assertEqual(result["changes"][1]["acts"], [{
            "message_id": reply, "kind": "message.star", "previous": {"starred": True},
            "before_revision": 1, "after_revision": 2, "retained_fold": {"value": {"folded": True}, "revision": 1}}])
        self.assertFalse(self.acts(root)["starred"])
        self.assertFalse(self.acts(reply)["starred"])
        self.assertTrue(self.acts(reply)["folded"])
        self.assertEqual(self.changes_since(before), [("actor", "owner", "t1", result["acts_version"])])

    def test_preflight_lists_every_refusal_and_leaves_valid_roots_unchanged(self):
        valid, joined, stale = (self.post() for _ in range(3))
        unsent = self.post(actor="owner")
        private = self.post(actor="owner", addressees=["agent-b"], whisper=True)
        self.committed(self.join(joined, valid))
        self.committed(self.command("message.unsend", {}, {"message_id": unsent}))
        self.committed(self.fold(stale))
        source = {"kind": "new_topic", "id": "opening-two", "workspace_id": "w1"}
        self.committed(self.save_draft("draft-two", source, "t2", "Another topic",
                                       opening={"workspace_id": "w1", "title": "Another topic"}))
        self.committed(self.prepare("draft-two", "t2", submission="opening-two", send_op="open-two"))
        hidden = self.committed(self.command("topic.create_and_send", {"submission_id": "opening-two"},
                                             {"topic_id": "t2"}, op="open-two"))["message_id"]
        targets = [self.star_target(each) for each in (valid, joined, unsent, stale, hidden, "m-missing")]
        before = self.checkpoint()
        self.refusals(self.batch("message.star", targets, starred=True), [
            (joined, "STACK_CHANGED"), (unsent, "FORBIDDEN"), (stale, "REVISION_CONFLICT"),
            (hidden, "FORBIDDEN"), ("m-missing", "FORBIDDEN")])
        self.assertFalse(self.acts(valid)["starred"])
        self.assertEqual(self.changes_since(before), [])
        self.refusals(self.batch("message.star", [self.star_target(private), self.star_target(valid)],
                                 starred=True, actor="agent-a"), [(private, "FORBIDDEN")])

    def test_tag_counts_and_cleared_revision_commit_together(self):
        existing, cleared, fresh, trash = (self.post() for _ in range(4))
        self.tag(existing, "Work")
        self.tag(cleared, "WORK")
        self.tag(cleared, "work", False, 1)
        self.committed(self.command("stack.trash", {"trashed": True}, {"message_id": trash}, {"trash_revision": 0}))
        self.refusals(self.batch("stack.tag", [self.target(fresh), self.target(trash), self.target(cleared)],
                                 name="work", applied=True), [(trash, "DOSSIER_UNAVAILABLE"), (cleared, "REVISION_CONFLICT")])
        self.refusals(self.batch("stack.tag", [self.target(fresh)], name="work", applied=True, actor="agent-a"),
                      [(fresh, "FORBIDDEN")])
        self.assertEqual(self.sql("SELECT name,dossier_count,holding_count FROM tag_names"), [("Work", 1, 1)])
        before = self.checkpoint()
        results = self.committed(self.batch("stack.tag", [self.target(existing, 1), self.target(cleared, 2), self.target(fresh)],
                                            name="  woRK ", applied=True))
        self.assertEqual(results["unchanged"], [existing])
        self.assertEqual(self.sql("SELECT name,dossier_count,holding_count FROM tag_names"), [("Work", 3, 3)])
        self.assertEqual(results["changes"][0]["acts"][0], {
            "message_id": cleared, "kind": "stack.tag", "previous": {"state": "cleared"}, "key": "work",
            "name": "Work", "before_revision": 2, "after_revision": 3})
        self.assertEqual(self.changes_since(before), [("actor", "owner", "t1", results["acts_version"])])
        self.committed(self.batch("stack.tag", [self.target(existing, 1), self.target(fresh, 1)], name="WORK", applied=False))
        self.assertEqual(self.sql("SELECT name,dossier_count,holding_count FROM tag_names"), [("Work", 1, 1)])

    def test_both_tag_limits_refuse_in_the_same_snapshot(self):
        full, spare = self.post(), self.post()
        for index in range(20):
            self.tag(full, "Tag %02d" % index)
        names = ["tag-%03d" % index for index in range(980)]
        holders = [self.post() for _ in range(49)]
        with sqlite3.connect(self.path) as db:
            db.executemany("INSERT INTO tag_names(actor_id,workspace_id,name_key,name,dossier_count,holding_count,used_ms) "
                           "VALUES ('owner','w1',?,?,1,1,0)", [(name, name) for name in names])
            db.executemany("INSERT INTO target_tags SELECT 'owner','w1',?,'dossier',id,'t1',seq,'applied',1,0,NULL "
                           "FROM messages WHERE id=?", [(name, holders[index // 20]) for index, name in enumerate(names)])
        targets = [self.target(full), self.target(spare)]
        self.refusals(self.batch("stack.tag", targets, name="New one", applied=True),
                      [(full, "DOSSIER_TAG_LIMIT"), (spare, "OUTCOME_TAG_LIMIT")])
        self.assertEqual(self.sql("SELECT count(*) FROM target_tags")[0][0], 1000)
        result = self.committed(self.batch("stack.tag", [self.target(full, 1), self.target(spare)],
                                           name="TAG 01", applied=True))
        self.assertEqual(result["unchanged"], [full])

    def test_archive_records_exact_order_and_preserves_the_observed_boundary(self):
        first, second = self.post(), self.post()
        through = self.sql("SELECT max(seq) FROM messages WHERE topic_id='t1'")[0][0]
        self.post(reply_to=second, addressees=["owner"], intent="tell")
        read = lambda root: self.store.view("owner", "stack_positions", {"topic_id": "t1", "message_ids": [root]})[
            "items"][0]["stack_position"]
        former = read(second)
        targets = [self.target(first, through=through), self.target(second, through=through)]
        before = self.checkpoint()
        result = self.committed(self.batch("stack.aside", targets))
        self.assertTrue(read(first)["below"])
        self.assertFalse(read(second)["below"])
        self.assertEqual(read(second)["through"], through)
        act = result["changes"][1]["acts"][0]
        self.assertEqual(act["previous"], {"through": None})
        self.assertEqual(act["previous_order"]["key"], former["order_key"])
        self.assertEqual(act["order"]["key"], read(second)["order_key"])
        self.assertEqual(act["previous_order"], act["order"])
        self.assertEqual(act["after_revision"], 1)
        self.assertEqual(self.changes_since(before), [("actor", "owner", "t1", result["acts_version"])])
        self.refusals(self.batch("stack.aside", targets), [(first, "REVISION_CONFLICT"), (second, "REVISION_CONFLICT")])
        latest = self.sql("SELECT max(seq) FROM messages WHERE topic_id='t1'")[0][0]
        second_move = self.committed(self.batch("stack.aside", [self.target(first, 1, through=latest),
                                                               self.target(second, 1, through=latest)]))
        self.assertEqual(second_move["unchanged"], [first])
        self.assertTrue(read(second)["below"])

    def test_clear_new_applies_even_when_archive_placement_is_unchanged(self):
        first, second = self.post(), self.post()
        old_reply = self.post("Unread in an archived dossier", reply_to=first)
        new_reply = self.post("Unread in an open dossier", reply_to=second)
        through = self.sql("SELECT seq FROM messages WHERE id=?", (new_reply,))[0][0]
        first_through = self.sql("SELECT seq FROM messages WHERE id=?", (old_reply,))[0][0]
        self.committed(self.command("stack.aside", {"through": first_through}, {"message_id": first},
                                    {"aside_revision": 0}))
        self.committed(self.command("message.mark", {"marked": True}, {"message_id": old_reply},
                                    {"mark_revision": 0}))
        pending = lambda: {row[0] for row in self.sql("SELECT message_id FROM deliveries WHERE recipient_id='owner' "
                                                     "AND state='pending' AND message_id IN (?,?)", (old_reply, new_reply))}
        stored_order = lambda: self.sql("SELECT key,entry_key,tie FROM dossier_order WHERE actor_id='owner' "
                                        "AND root_id=?", (first,))
        previous_order = stored_order()
        self.assertEqual(pending(), {old_reply, new_reply})
        before = self.checkpoint()

        targets = [self.target(first, 1, through=first_through), self.target(second, 1, through=through)]
        self.refusals(self.batch("stack.aside", targets, clear_new=True), [(second, "REVISION_CONFLICT")])
        self.assertEqual(pending(), {old_reply, new_reply})
        self.assertEqual(self.changes_since(before), [])

        targets[1]["revision"] = 0
        result = self.committed(self.batch("stack.aside", targets, clear_new=True))
        self.assertEqual(pending(), set())
        self.assertEqual(result["unchanged"], [first])
        self.assertEqual([entry["message_id"] for entry in result["changes"]], [second])
        self.assertEqual(result["cleared_new"], [
            {"message_id": first, "through": first_through, "deliveries": 2, "marks": 1},
            {"message_id": second, "through": through, "deliveries": 2, "marks": 0},
        ])
        self.assertEqual(self.acts(first)["aside_revision"], 1)
        self.assertEqual(stored_order(), previous_order)
        self.assertEqual(self.changes_since(before), [("actor", "owner", "t1", result["acts_version"])])

        self.committed(self.command("message.mark", {"marked": True}, {"message_id": old_reply},
                                    {"mark_revision": 2}))
        before = self.checkpoint()
        reading = self.batch("stack.aside", targets[:1], clear_new=True)
        result = self.committed(reading)
        self.assertEqual(result["cleared_new"], [{"message_id": first, "through": first_through,
                                                 "deliveries": 0, "marks": 1}])
        self.assertFalse(result["changed"])
        self.assertEqual(result["unchanged"], [first])
        self.assertEqual(reading["affected"], [])
        self.assertNotIn("acts_version", result)
        self.assertEqual(self.changes_since(before), [])
        self.assertEqual(self.acts(first)["aside_revision"], 1)
        self.assertEqual(stored_order(), previous_order)

    def test_limit_shape_and_closed_outcome(self):
        roots = [self.post() for _ in range(101)]
        targets = [self.star_target(root) for root in roots]
        for invalid in (targets, [], [targets[0], targets[0]], [self.target(roots[0])]):
            self.rejected(self.batch("message.star", invalid, starred=True), "INVALID_ARGUMENT")
        self.assertEqual(self.sql("SELECT count(*) FROM message_acts WHERE kind='star'")[0][0], 0)
        self.assertEqual(self.store.view("owner", "capabilities", {})["limits"]["dossier_batch_targets"], 100)
        version = lambda: self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        end = lambda state: self.command("outcome.end_set", {"state": state}, {"workspace_id": "w1"},
                                         {"workspace_revision": version()})
        self.committed(end("archived"))
        result = self.committed(self.batch("message.star", targets[:100], starred=True))
        self.assertEqual(len(result["changes"]), 100)
        self.committed(end("completed"))
        self.committed(self.batch("stack.tag", [self.target(roots[0])], name="After the end", applied=True))
        self.committed(end("open"))
        self.committed(self.command("outcome.kind_set", {"kind": "reach"}, {"workspace_id": "w1"},
                                    {"workspace_revision": version()}))
        self.committed(self.command("outcome.reach", {"words": "Done", "unmet_confirmed": True}, {"workspace_id": "w1"},
                                    {"workspace_revision": version()}))
        seq = self.sql("SELECT seq FROM messages WHERE id=?", (roots[0],))[0][0]
        self.committed(self.batch("stack.aside", [self.target(roots[0], through=seq)]))
