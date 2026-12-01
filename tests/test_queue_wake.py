from pathlib import Path
import unittest
from unittest import mock

from aim_next import hosted_notice, queue_wake
import test_store as fixtures


class QueueWakeCase(unittest.TestCase):
    command = fixtures.StoreCase.command
    save_draft = fixtures.StoreCase.save_draft
    prepare = fixtures.StoreCase.prepare

    def committed(self, receipt):
        self.assertEqual(receipt["status"], "committed", receipt)
        return receipt["result"]

    def setUp(self):
        fixtures.StoreCase.setUp(self)
        self.now = 1800000000000
        for module in ("delivery", "pipeline"):
            clock = mock.patch("aim_next.%s._now_ms" % module, side_effect=lambda: self.now)
            clock.start()
            self.addCleanup(clock.stop)
        self.store.register_actor(queue_wake.ACTOR, "agent", "Build master")
        self.store.register_actor("auditor", "agent", "Auditor")
        self.workspace = {"workspace_id": queue_wake.WORKSPACE}
        self.committed(self.command("workspace.create", {
            "id": queue_wake.WORKSPACE, "title": "Isolated queue", "team": [queue_wake.ACTOR, "auditor"],
        }))
        revision = self.store.view("owner", "workspace", self.workspace)["workspace"]["version"]
        self.committed(self.command("workspace.coordinator_set", {"actor_id": queue_wake.ACTOR},
                                    self.workspace, {"workspace_revision": revision}))
        self.committed(self.command("pipeline.configure", {"enabled": True}, self.workspace, {"pipeline_revision": 0}))
        self.next = self.add_next("The first queued test item")
        home = Path(self.temp.name).resolve() / "host"
        home.mkdir()
        self.destination = {"kind": "codex-hosted-stdio", "protocol_version": 1,
                            "codex_home": str(home), "thread_id": "a0ff6768-c1f0-43dd-ab8a-7ceb70a936e7"}
        self.guard = self.store.runner_guard("test-queue-runner")
        self.guard.__enter__()
        self.addCleanup(self.guard.close)
        self.assertEqual(self.store.provision_route_pin(self.guard, queue_wake.ACTOR, self.destination)["status"],
                         "provisioned")
        self.start_runner()

    def add_next(self, title):
        return self.committed(self.command("pipeline.item_add", {
            "title": title, "section": "next", "sources": [{"note": "Test"}],
        }, self.workspace))["number"]

    def start_runner(self):
        result = self.store.acquire_runner(self.guard, lease_ms=30000)
        self.assertEqual(result["status"], "acquired", result)
        self.token = result["runner_token"]

    def claims(self, offset=0, *, routed=(queue_wake.ACTOR,), enabled=True):
        self.now += offset
        renewed = self.store.renew_runner(self.guard, self.token, lease_ms=30000)
        if renewed["status"] == "lost":
            self.start_runner()
        result = self.store.claim_wakes(self.guard, self.token, routed, queue_hint=enabled)
        self.assertEqual(result["status"], "ok", result)
        return result["claims"]

    def hand(self, claim, turn_id):
        result = self.store.finish_wake(self.guard, self.token, claim["claim_token"], "handed", turn={
            "thread_id": self.destination["thread_id"], "turn_id": turn_id, "mode": "start",
            "client_id": "theseus:" + claim["attempt_id"], "announced_seq": claim["captured_seq"],
        })
        self.assertEqual(result["status"], "settled", result)

    def end(self, turn_id, status="completed"):
        result = self.store.end_hosted_turn(self.guard, self.token, self.destination["thread_id"], turn_id, status)
        self.assertEqual(result["status"], "ended", result)

    def open_topic(self):
        source = {"kind": "new_topic", "id": "opening-queue", **self.workspace}
        self.committed(self.save_draft("queue-draft", source, "t-queue", "Queue fixture",
                                       opening=dict(self.workspace, title="Queue fixture",
                                                    participants=[queue_wake.ACTOR, "auditor"])))
        self.committed(self.prepare("queue-draft", "t-queue", submission="open-queue", send_op="post-queue"))
        self.committed(self.command("topic.create_and_send", {"submission_id": "open-queue"},
                                    {"topic_id": "t-queue"}, op="post-queue"))

    def clear_deliveries(self):
        for item in self.store.view(queue_wake.ACTOR, "deliveries", {})["items"]:
            self.committed(self.command("delivery.ack", target={"delivery_id": item["id"]}, actor=queue_wake.ACTOR))

    def test_five_quiet_minutes_and_one_wake_with_the_first_next_item(self):
        self.add_next("Later queued test item")
        self.assertIsNone(self.store.runner_schedule([queue_wake.ACTOR])["next_due_ms"])
        self.assertEqual(self.store.runner_schedule([queue_wake.ACTOR], queue_hint=True)["next_due_ms"],
                         self.now + queue_wake.QUIET_MS)
        # Hold the fixture lease without a restart so the existing quiet period elapses.
        for _ in range(14):
            self.assertEqual(self.claims(20000), [])
        self.assertEqual(self.claims(19999), [])
        self.assertEqual(self.claims(1, routed=("auditor",)), [])
        claim, = self.claims()
        self.assertEqual(claim["queue_item"], self.next)
        observed = self.store.begin_hosted_observation(self.guard, self.token, queue_wake.ACTOR,
                                                       self.destination, claim["claim_token"], False)
        self.assertEqual(observed["status"], "observed")
        notice = hosted_notice.queue_notice(claim["queue_item"], claim["captured_seq"])
        self.assertIn("Next is item %d." % self.next, notice["input"][0]["text"])
        self.assertEqual(self.store.view(queue_wake.ACTOR, "deliveries", {})["items"], [])
        self.assertEqual(self.claims(), [])
        self.hand(claim, "queue-turn")
        self.assertEqual(self.claims(), [])
        self.end("queue-turn")
        self.assertIsNone(self.store.runner_schedule([queue_wake.ACTOR], queue_hint=True)["next_due_ms"])

    def test_regular_deliveries_and_waiting_asks_take_priority(self):
        self.open_topic()
        claim, = self.claims()
        self.assertNotIn("queue_item", claim)
        self.hand(claim, "ordinary-turn")
        self.clear_deliveries()
        for _ in range(15):
            self.assertEqual(self.claims(20000), [])
        self.end("ordinary-turn")
        self.assertEqual(self.store.runner_schedule([queue_wake.ACTOR], queue_hint=True)["next_due_ms"],
                         self.now + queue_wake.QUIET_MS)
        self.committed(self.command("message.post", {
            "body": "Please review this fixture", "intent": "ask", "addressees": ["auditor"],
        }, {"topic_id": "t-queue"}, actor=queue_wake.ACTOR))
        self.assertIsNone(self.store.runner_schedule([queue_wake.ACTOR], queue_hint=True)["next_due_ms"])

    def test_queue_reordering_invalidates_the_claim_at_host_start(self):
        for _ in range(14):
            self.claims(20000)
        claim, = self.claims(20000)
        self.add_next("Replacement first item")
        target = dict(self.workspace, number=self.next)
        revision = self.store.view("owner", "pipeline_item", target)["item"]["version"]
        self.committed(self.command("pipeline.item_move", {"section": "later"}, target, {"item_revision": revision}))
        result = self.store.begin_hosted_observation(self.guard, self.token, queue_wake.ACTOR,
                                                     self.destination, claim["claim_token"], False)
        self.assertEqual(result["status"], "stale")
