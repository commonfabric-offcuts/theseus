from __future__ import annotations

import sqlite3
from unittest.mock import patch

from test_stacks import StackCase


class BatchRefreshTest(StackCase):
    def setUp(self):
        super().setUp()
        self.participation("agent-b", True)
        self.first = self.post(actor="owner")
        self.second = self.post(actor="owner")

    def select(self, ids, actor="owner"):
        rows = self.store.view(actor, "dossier_selection", {"topic_id": "t1", "message_ids": ids})
        self.assertNotIn("error", rows)
        return rows["items"]

    def targets(self, ids):
        return [{"message_id": mid, "cover_revision": 0} for mid in ids]

    def batch(self, targets, actor="owner", op=None, **options):
        return self.command("stack.batch", dict(options, act="stack.cover_refresh", targets=targets),
                            {"topic_id": "t1"}, actor=actor, op=op)

    def refusals(self, receipt, *expected):
        self.rejected(receipt, "BATCH_REFUSED")
        self.assertEqual([(r["message_id"], r["code"]) for r in receipt["error"]["details"]["refusals"]],
                         list(expected))

    def write(self, root, revision=0):
        self.committed(self.command("stack.cover", {"nature": "Tracking", "stands": "Update %s" % revision},
                                    {"message_id": root}, {"cover_revision": revision}, actor="agent-b"))

    def requests(self):
        return self.sql("SELECT r.message_id,r.recipient_id,r.observed_revision,r.id,d.id FROM refresh_requests r "
                        "JOIN deliveries d ON d.request_id=r.id ORDER BY r.act_id")

    def test_first_and_written_covers_share_single_request_routing_and_publication(self):
        self.post(actor="agent-b", reply_to=self.first)
        self.write(self.second)
        self.post(actor="agent-a", reply_to=self.second)
        ids = [self.first, self.second]
        rows = self.select(ids)
        self.assertEqual([r["cover_revision"] for r in rows], [0, 1])
        self.assertTrue(all(r["cover_refresh_eligible"] and not r["cover_refresh_pending"] for r in rows))
        self.assertFalse(any(r["cover_refresh_eligible"] for r in self.select(ids, "agent-b")))
        targets = [{k: r[k] for k in ("message_id", "cover_revision")} for r in rows]
        before = self.sql("SELECT max(seq) FROM changes")[0][0]

        def pending_count():
            return self.sql("SELECT pending_count FROM recipient_schedule WHERE recipient_id='agent-b'")[0][0]

        previous = pending_count()
        receipt = self.batch(targets, op="both")
        result = self.committed(receipt)
        self.assertEqual(self.batch(targets, op="both"), receipt)
        requests = self.requests()
        self.assertEqual([r[:3] for r in requests], [(self.first, "agent-b", 0), (self.second, "agent-b", 1)])
        self.assertEqual(result["changes"], [{"message_id": r[0], "request_id": r[3], "refresh_revision": 1}
                                             for r in requests])
        self.assertTrue(result["changed"])
        self.assertEqual(result["unchanged"], [])
        self.assertEqual([a["id"] for a in receipt["affected"] if a["kind"] == "delivery"], [r[4] for r in requests])
        self.assertEqual(self.sql("SELECT scope_id,resource_id FROM changes WHERE seq>? AND resource_kind='delivery' "
                                  "ORDER BY seq", (before,)), [("agent-b", r[4]) for r in requests])
        versions = [a["version"] for a in receipt["affected"] if a["kind"] == "acts"]
        self.assertEqual(len(versions), 2)
        self.assertEqual(result["acts_version"], versions[-1])
        self.assertEqual(self.sql("SELECT version FROM changes WHERE seq>? AND scope_id='owner' "
                                  "AND resource_kind='acts' ORDER BY seq", (before,)), [(v,) for v in versions])
        self.assertEqual(pending_count(), previous + 2)
        self.rejected(self.batch(targets[:1], op="both"), "OPERATION_PAYLOAD_MISMATCH")
        self.assertTrue(all(r["cover_refresh_pending"] and not r["cover_refresh_eligible"] for r in self.select(ids)))
        self.rejected(self.command("stack.batch_undo", {}, {"topic_id": "t1", "operation_id": "both"}), "FORBIDDEN")
        self.write(self.second, 1)
        self.assertTrue(self.select([self.second])[0]["cover_refresh_eligible"])
        self.refusals(self.batch(targets), (self.second, "REVISION_CONFLICT"))
        self.assertEqual(self.requests(), requests)

    def test_pending_before_revision_is_unchanged_across_single_and_batch(self):
        self.write(self.first)
        self.committed(self.command("stack.cover_refresh", {}, {"message_id": self.first}, {"cover_revision": 1}))
        targets = self.targets([self.first, self.second])
        mixed = self.committed(self.batch(targets))
        self.assertEqual(mixed["unchanged"], [self.first])
        self.assertEqual([r["message_id"] for r in mixed["changes"]], [self.second])
        no_op = self.batch(targets, actor="agent-b")
        self.assertEqual(self.committed(no_op)["unchanged"], [self.first, self.second])
        self.assertFalse(no_op["result"]["changed"])
        self.assertEqual(no_op["affected"], [])
        self.assertNotIn("acts_version", no_op["result"])
        self.assertTrue(self.committed(self.command("stack.cover_refresh", {}, {"message_id": self.second},
                                                    {"cover_revision": 0}))["coalesced"])
        self.assertEqual(len(self.requests()), 2)

    def test_mixed_refusals_precede_any_send(self):
        self.write(self.second)
        reply = self.post(reply_to=self.first)
        self.participation("other-reader", True)
        hidden = self.post(actor="other-reader", addressees=["agent-b"], whisper=True)
        with patch.object(self.store, "_queue_delivery", wraps=self.store._queue_delivery) as queue:
            receipt = self.batch(self.targets([self.first, self.second, reply, hidden, "m-unknown"]))
            self.refusals(receipt, (self.second, "REVISION_CONFLICT"), (reply, "STACK_CHANGED"),
                          (hidden, "FORBIDDEN"), ("m-unknown", "FORBIDDEN"))
            self.assertEqual(receipt["error"]["details"]["refusals"][0]["current_versions"], {"cover_revision": 1})
            queue.assert_not_called()
        self.assertEqual(self.requests(), [])
        self.assertEqual(self.select([hidden]), [])
        targets = self.targets([self.first, self.second])
        targets[1]["cover_revision"] = 1
        self.refusals(self.batch(targets, actor="agent-b"), (self.second, "COVER_WRITER_IS_YOU"))
        self.assertEqual(self.requests(), [])

    def test_private_root_requires_a_writer_with_reach_and_only_notifies_its_readers(self):
        private = self.post(actor="owner", addressees=["agent-b"], whisper=True)
        self.assertFalse(self.select([private])[0]["cover_refresh_eligible"])
        self.refusals(self.batch(self.targets([self.first, private])), (private, "COVER_WRITER_UNAVAILABLE"))
        self.assertEqual(self.requests(), [])
        self.write(private)
        self.assertTrue(self.select([private])[0]["cover_refresh_eligible"])
        before = self.sql("SELECT max(seq) FROM changes")[0][0]
        self.committed(self.batch([{"message_id": private, "cover_revision": 1}]))
        self.assertEqual([r[:3] for r in self.requests()], [(private, "agent-b", 1)])
        self.assertEqual(self.select([private], "agent-a"), [])
        self.assertEqual(self.sql("SELECT DISTINCT scope_id FROM changes WHERE seq>? AND resource_kind IN "
                                  "('delivery','acts') ORDER BY scope_id", (before,)), [("agent-b",), ("owner",)])

    def test_unavailable_and_closed_do_not_offer_or_send(self):
        self.sql("UPDATE actors SET enabled=0 WHERE id='agent-a'")
        self.assertFalse(self.select([self.first])[0]["cover_refresh_eligible"])
        self.refusals(self.batch(self.targets([self.first])), (self.first, "COVER_WRITER_UNAVAILABLE"))
        self.sql("UPDATE actors SET enabled=1 WHERE id='agent-a'")
        self.committed(self.batch(self.targets([self.first])))
        version = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        self.committed(self.command("outcome.end_set", {"state": "archived"}, {"workspace_id": "w1"},
                                    {"workspace_revision": version}))
        ids = [self.first, self.second]
        rows = self.select(ids)
        self.assertFalse(any(r["cover_refresh_eligible"] for r in rows))
        self.assertEqual([r["cover_refresh_pending"] for r in rows], [True, False])
        self.refusals(self.batch(self.targets(ids)), *[(mid, "OUTCOME_ARCHIVED") for mid in ids])
        self.assertEqual(len(self.requests()), 1)

    def test_second_delivery_failure_rolls_back_then_exact_retry_sends_both(self):
        targets = self.targets([self.first, self.second])
        schedules = self.sql("SELECT * FROM recipient_schedule ORDER BY recipient_id")
        with sqlite3.connect(str(self.path)) as db:
            db.execute("CREATE TRIGGER fail_second BEFORE INSERT ON deliveries WHEN NEW.request_id IS NOT NULL "
                       "AND (SELECT count(*) FROM refresh_requests)=2 BEGIN SELECT RAISE(ABORT,'fixture rollback'); END")
        failed = self.batch(targets, op="rollback-both")
        self.rejected(failed, "INTERNAL_ERROR")
        self.assertFalse(failed["recorded"])
        self.assertEqual(self.requests(), [])
        self.assertEqual(self.sql("SELECT id FROM refresh_requests"), [])
        self.assertEqual(self.sql("SELECT id FROM message_acts WHERE kind='cover_refresh'"), [])
        self.assertEqual(self.sql("SELECT * FROM recipient_schedule ORDER BY recipient_id"), schedules)
        with sqlite3.connect(str(self.path)) as db:
            db.execute("DROP TRIGGER fail_second")
        self.committed(self.batch(targets, op="rollback-both"))
        self.assertEqual(len(self.requests()), 2)

    def test_bound_and_exact_target_shape(self):
        ids = [self.first, self.second] + [self.post(actor="owner") for _ in range(98)]
        targets = self.targets(ids)
        for invalid in ([], targets + self.targets(["extra"]), [targets[0]] * 2,
                        [{"message_id": self.first, "revision": 0}], [dict(targets[0], revision=0)],
                        [dict(targets[0], cover_revision=True)], [dict(targets[0], cover_revision=-1)]):
            self.rejected(self.batch(invalid), "INVALID_ARGUMENT")
        self.rejected(self.batch(targets, force=True), "INVALID_ARGUMENT")
        self.assertTrue(all(r["cover_refresh_eligible"] for r in self.select(ids)))
        self.assertEqual(len(self.committed(self.batch(targets))["changes"]), 100)
        self.assertEqual(len(self.requests()), 100)
