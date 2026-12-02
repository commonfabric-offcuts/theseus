from __future__ import annotations

from pathlib import Path
import unittest
from unittest import mock

from aim_next import hosted_notice, queue_wake
import test_store as fixtures


BUILDER = "workshop-builder"


class QueueWakeFixture(unittest.TestCase):
    builder = BUILDER
    command = fixtures.StoreCase.command
    save_draft = fixtures.StoreCase.save_draft
    prepare = fixtures.StoreCase.prepare
    sql = fixtures.StoreCase.sql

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
        self.store.register_actor("tony", "human", "Reserved owner")
        self.store.register_actor(self.builder, "agent", "Workshop builder")
        self.store.register_actor("auditor", "agent", "Auditor")
        self.store.register_actor("designer", "agent", "Designer")
        self.workspace = {"workspace_id": queue_wake.WORKSPACE}
        self.committed(self.command("workspace.create", {
            "id": queue_wake.WORKSPACE, "title": "Isolated queue", "team": [self.builder, "auditor", "designer"],
        }))
        revision = self.store.view("owner", "workspace", self.workspace)["workspace"]["version"]
        self.committed(self.command("workspace.coordinator_set", {"actor_id": self.builder},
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
        self.hosted_routes = {self.builder}
        self.assertEqual(self.store.provision_route_pin(self.guard, self.builder, self.destination)["status"],
                         "provisioned")
        self.start_runner()

    def assign(self, actor, roles, revision=0):
        return self.committed(self.command("agent_roles.set", {"roles": roles}, {"actor_id": actor},
                                           {"role_revision": revision}, actor="tony"))

    def add_next(self, title):
        return self.committed(self.command("pipeline.item_add", {
            "title": title, "section": "next", "sources": [{"note": "Test"}],
        }, self.workspace))["number"]

    def move_item(self, number, **placement):
        target = dict(self.workspace, number=number)
        revision = self.store.view("owner", "pipeline_item", target)["item"]["version"]
        self.committed(self.command("pipeline.item_move", placement, target, {"item_revision": revision}))

    def start_runner(self):
        result = self.store.acquire_runner(self.guard, lease_ms=30000)
        self.assertEqual(result["status"], "acquired", result)
        self.token = result["runner_token"]
        self.publish_routes()

    def publish_routes(self):
        result = self.store.publish_queue_hosted_routes(self.guard, self.token, self.hosted_routes)
        self.assertEqual(result["status"], "ok", result)

    def add_hosted_route(self, actor, destination):
        result = self.store.provision_route_pin(self.guard, actor, destination)
        self.assertEqual(result["status"], "provisioned", result)
        self.hosted_routes.add(actor)
        self.publish_routes()

    def claims(self, offset=0, *, routed=None, enabled=True):
        self.now += offset
        renewed = self.store.renew_runner(self.guard, self.token, lease_ms=30000)
        if renewed["status"] == "lost":
            self.start_runner()
        result = self.store.claim_wakes(self.guard, self.token, (self.builder,) if routed is None else routed, queue_hint=enabled)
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
                                                    participants=[self.builder, "auditor", "designer"])))
        self.committed(self.prepare("queue-draft", "t-queue", submission="open-queue", send_op="post-queue"))
        self.committed(self.command("topic.create_and_send", {"submission_id": "open-queue"},
                                    {"topic_id": "t-queue"}, op="post-queue"))

    def clear_deliveries(self):
        for item in self.store.view(self.builder, "deliveries", {})["items"]:
            self.committed(self.command("delivery.ack", target={"delivery_id": item["id"]}, actor=self.builder))


class LegacyQueueWakeCase(QueueWakeFixture):
    builder = queue_wake.LEGACY_BUILD_ACTOR

    def test_retained_pin_without_an_active_hosted_route_keeps_legacy_target(self):
        self.sql("UPDATE pipelines SET ships_in_releases=1 WHERE workspace_id=?", (queue_wake.WORKSPACE,))
        self.assign("auditor", ["build"])
        destination = dict(self.destination, thread_id="a0ff6768-c1f0-43dd-ab8a-7ceb70a936e8")
        self.assertEqual(self.store.provision_route_pin(self.guard, "auditor", destination)["status"], "provisioned")

        health = self.store.view("owner", "health", {})
        self.assertIn("The queue still uses build-master", health.get("queue_build_warning", ""))
        self.assertEqual(self.store.runner_schedule([self.builder], queue_hint=True)["next_due_ms"],
                         self.now + queue_wake.QUIET_MS)
        for _ in range(14):
            self.assertEqual(self.claims(20000), [])
        claims = self.claims(20000)
        self.assertEqual([(claim["recipient_id"], claim["queue_item"]) for claim in claims], [(self.builder, self.next)])
        observed = self.store.begin_hosted_observation(self.guard, self.token, self.builder,
                                                       self.destination, claims[0]["claim_token"], False)
        self.assertEqual(observed["status"], "observed")

    def test_empty_role_history_preserves_explicit_legacy_review_waits(self):
        self.open_topic()
        self.clear_deliveries()
        self.sql("UPDATE topics SET creator_id=? WHERE id='t-queue'", (self.builder,))
        self.assertEqual(self.sql("SELECT count(*) FROM agent_role_versions"), [(0,)])
        topic = {"topic_id": "t-queue"}
        for reviewer in ("auditor", "designer"):
            with self.subTest(reviewer=reviewer):
                version = self.store.view(self.builder, "topic", topic)["topic"]["version"]
                self.committed(self.command("topic.update", {"state": "waiting", "waiting_on": [reviewer]},
                                            topic, {"topic_revision": version}, actor=self.builder))
                self.assertIsNone(self.store.runner_schedule([self.builder], queue_hint=True)["next_due_ms"])

    def test_unrouted_sole_holder_keeps_the_legacy_target_and_host_rechecks(self):
        self.sql("UPDATE pipelines SET ships_in_releases=1 WHERE workspace_id=?", (queue_wake.WORKSPACE,))
        self.assign("auditor", ["build"])
        self.hosted_routes.add("auditor")
        self.publish_routes()
        health = self.store.view("owner", "health", {})
        self.assertIn("no eligible Build agent", health.get("queue_build_warning", ""))
        for _ in range(14):
            self.assertEqual(self.claims(20000), [])
        claims = self.claims(20000)
        self.assertEqual([(claim["recipient_id"], claim["queue_item"]) for claim in claims], [(self.builder, self.next)])
        destination = dict(self.destination, thread_id="a0ff6768-c1f0-43dd-ab8a-7ceb70a936e8")
        self.add_hosted_route("auditor", destination)
        result = self.store.begin_hosted_observation(self.guard, self.token, self.builder,
                                                    self.destination, claims[0]["claim_token"], False)
        self.assertEqual(result["status"], "stale")
        self.assertNotIn("queue_build_warning", self.store.view("owner", "health", {}))


class QueueWakeCase(QueueWakeFixture):
    def setUp(self):
        super().setUp()
        self.assign(BUILDER, ["build"])
        self.assign("auditor", ["audit"])
        self.assign("designer", ["preview"])

    def test_five_quiet_minutes_and_one_wake_with_the_first_next_item(self):
        self.add_next("Later queued test item")
        self.assertIsNone(self.store.runner_schedule([BUILDER])["next_due_ms"])
        self.assertEqual(self.store.runner_schedule([BUILDER], queue_hint=True)["next_due_ms"],
                         self.now + queue_wake.QUIET_MS)
        # Hold the fixture lease without a restart so the existing quiet period elapses.
        for _ in range(14):
            self.assertEqual(self.claims(20000), [])
        self.assertEqual(self.claims(19999), [])
        self.assertEqual(self.claims(1, routed=("auditor",)), [])
        claim, = self.claims()
        self.assertEqual(claim["queue_item"], self.next)
        observed = self.store.begin_hosted_observation(self.guard, self.token, BUILDER,
                                                       self.destination, claim["claim_token"], False)
        self.assertEqual(observed["status"], "observed")
        notice = hosted_notice.queue_notice(claim["queue_item"], claim["captured_seq"])
        self.assertIn("Next is item %d." % self.next, notice["input"][0]["text"])
        self.assertEqual(self.store.view(BUILDER, "deliveries", {})["items"], [])
        self.assertEqual(self.claims(), [])
        self.hand(claim, "queue-turn")
        self.assertEqual(self.claims(), [])
        self.end("queue-turn")
        self.assertIsNone(self.store.runner_schedule([BUILDER], queue_hint=True)["next_due_ms"])

    def test_regular_deliveries_and_waiting_asks_take_priority(self):
        self.open_topic()
        claim, = self.claims()
        self.assertNotIn("queue_item", claim)
        self.hand(claim, "ordinary-turn")
        self.clear_deliveries()
        for _ in range(15):
            self.assertEqual(self.claims(20000), [])
        self.end("ordinary-turn")
        self.assertEqual(self.store.runner_schedule([BUILDER], queue_hint=True)["next_due_ms"],
                         self.now + queue_wake.QUIET_MS)
        self.committed(self.command("message.post", {
            "body": "Please review this fixture", "intent": "ask", "addressees": ["auditor"],
        }, {"topic_id": "t-queue"}, actor=BUILDER))
        self.assertIsNone(self.store.runner_schedule([BUILDER], queue_hint=True)["next_due_ms"])

    def test_queue_reordering_invalidates_the_claim_at_host_start(self):
        for _ in range(14):
            self.claims(20000)
        claim, = self.claims(20000)
        self.add_next("Replacement first item")
        self.move_item(self.next, section="later")
        result = self.store.begin_hosted_observation(self.guard, self.token, BUILDER,
                                                     self.destination, claim["claim_token"], False)
        self.assertEqual(result["status"], "stale")

    def test_the_coordinator_takes_precedence_among_build_holders(self):
        self.assign(BUILDER, [], 1)
        for _ in range(15):
            self.assertEqual(self.claims(20000), [])
        self.assertIsNone(self.store.runner_schedule([BUILDER], queue_hint=True)["next_due_ms"])
        self.assign(BUILDER, ["build"], 2)
        self.assign("auditor", ["audit", "build"], 1)
        destination = dict(self.destination, thread_id="a0ff6768-c1f0-43dd-ab8a-7ceb70a936e8")
        self.add_hosted_route("auditor", destination)
        claims = self.claims()
        self.assertEqual([(claim["recipient_id"], claim["queue_item"]) for claim in claims], [(BUILDER, self.next)])

    def test_new_role_assignment_invalidates_an_already_claimed_queue_wake(self):
        for _ in range(14):
            self.claims(20000)
        claim, = self.claims(20000)
        self.assign(BUILDER, [], 1)
        self.assign("auditor", ["audit", "build"], 1)
        result = self.store.begin_hosted_observation(self.guard, self.token, BUILDER,
                                                     self.destination, claim["claim_token"], False)
        self.assertEqual(result["status"], "stale")

    def test_turn_end_keeps_the_quiet_period_while_the_build_role_changes(self):
        self.open_topic()
        ordinary, = self.claims()
        self.hand(ordinary, "ordinary-turn")
        self.clear_deliveries()
        for _ in range(15):
            self.assertEqual(self.claims(20000), [])
        self.assign("auditor", ["audit", "build"], 1)
        self.end("ordinary-turn")
        self.assign("auditor", ["audit"], 2)
        self.assertEqual(self.store.runner_schedule([BUILDER], queue_hint=True)["next_due_ms"],
                         self.now + queue_wake.QUIET_MS)
        self.assertEqual(self.claims(), [])

    def test_turn_end_keeps_the_previous_coordinators_quiet_period(self):
        def select(coordinator):
            version = self.store.view("owner", "workspace", self.workspace)["workspace"]["version"]
            self.committed(self.command("workspace.coordinator_set", {"actor_id": coordinator},
                                        self.workspace, {"workspace_revision": version}))

        self.open_topic()
        ordinary, = self.claims()
        self.hand(ordinary, "ordinary-turn")
        self.clear_deliveries()
        for _ in range(15):
            self.assertEqual(self.claims(20000), [])
        select("auditor")
        self.end("ordinary-turn")
        select(BUILDER)
        self.assertEqual(self.store.runner_schedule([BUILDER], queue_hint=True)["next_due_ms"],
                         self.now + queue_wake.QUIET_MS)
        self.assertEqual(self.claims(), [])

    def test_newer_build_ask_in_an_ordinary_topic_still_holds_the_queue(self):
        self.open_topic()
        self.clear_deliveries()
        for actor, words in (("owner", "An older review request"), (BUILDER, "Please verify this build")):
            self.committed(self.command("message.post", {"body": words, "intent": "ask", "addressees": ["auditor"]},
                                        {"topic_id": "t-queue"}, actor=actor))
        self.clear_deliveries()
        for _ in range(15):
            self.assertEqual(self.claims(20000), [])
        self.assertIsNone(self.store.runner_schedule([BUILDER], queue_hint=True)["next_due_ms"])

    def test_explicit_role_wait_survives_the_same_rows_older_ask(self):
        self.open_topic()
        target = {"topic_id": "t-queue"}
        self.sql("UPDATE topics SET creator_id=? WHERE id='t-queue'", (BUILDER,))
        self.committed(self.command("message.post", {"body": "An older review request", "intent": "ask",
                                                    "addressees": ["auditor"]}, target))
        self.clear_deliveries()
        self.assertEqual(self.store.runner_schedule([BUILDER], queue_hint=True)["next_due_ms"],
                         self.now + queue_wake.QUIET_MS)
        version = self.store.view(BUILDER, "topic", target)["topic"]["version"]
        self.committed(self.command("topic.update", {"state": "waiting", "waiting_on": ["auditor"]},
                                    target, {"topic_revision": version}, actor=BUILDER))
        self.assertIsNone(self.store.runner_schedule([BUILDER], queue_hint=True)["next_due_ms"])

    def test_a_unique_build_holder_can_take_the_wake_with_a_route(self):
        self.assign(BUILDER, [], 1)
        self.assign("auditor", ["audit", "build"], 1)
        self.assertIsNone(self.store.runner_schedule(["auditor"], queue_hint=True)["next_due_ms"])
        destination = dict(self.destination, thread_id="a0ff6768-c1f0-43dd-ab8a-7ceb70a936e8")
        self.add_hosted_route("auditor", destination)
        for _ in range(15):
            self.assertEqual(self.claims(20000), [])
        claim, = self.claims(routed=("auditor",))
        self.assertEqual((claim["recipient_id"], claim["queue_item"]), ("auditor", self.next))

    def test_unassigned_and_ambiguous_build_keep_legacy_target_and_warn(self):
        legacy = queue_wake.LEGACY_BUILD_ACTOR
        self.store.register_actor(legacy, "agent", "Legacy builder")
        self.sql("INSERT INTO workspace_members VALUES (?,?)", (queue_wake.WORKSPACE, legacy))
        revision = self.store.view("owner", "workspace", self.workspace)["workspace"]["version"]
        self.committed(self.command("workspace.coordinator_set", {"actor_id": legacy}, self.workspace,
                                    {"workspace_revision": revision}))
        self.sql("UPDATE pipelines SET ships_in_releases=1 WHERE workspace_id=?", (queue_wake.WORKSPACE,))
        self.assign(BUILDER, [], 1)
        health = self.store.view("owner", "health", {})
        self.assertIn("no eligible Build agent", health["queue_build_warning"])
        self.assign("auditor", ["audit", "build"], 1)
        destination = dict(self.destination, thread_id="a0ff6768-c1f0-43dd-ab8a-7ceb70a936e8")
        self.add_hosted_route("auditor", destination)
        self.assertNotIn("queue_build_warning", self.store.view("owner", "health", {}))
        self.assign(BUILDER, ["build"], 2)
        health = self.store.view("owner", "health", {})
        self.assertIn("several Build agents", health["queue_build_warning"])
        self.assertNotIn("queue_build_warning", self.store.view("tony", "health", {}))
        destination = dict(self.destination, thread_id="a0ff6768-c1f0-43dd-ab8a-7ceb70a936e9")
        self.add_hosted_route(legacy, destination)
        for _ in range(15):
            self.assertEqual(self.claims(20000), [])
        claim, = self.claims(routed=(legacy,))
        self.assertEqual((claim["recipient_id"], claim["queue_item"]), (legacy, self.next))

    def test_a_newer_build_ask_blocks_a_wake_even_when_an_older_ask_is_displayed(self):
        conversation = self.store.view("owner", "conversation", self.workspace)["conversation"]["topic_id"]

        def ask_owner(actor, body):
            return self.committed(self.command("message.post", {
                "body": body, "intent": "ask", "addressees": ["owner"],
                "ask_wait": {
                    "root_id": None, "cover_revision": 0,
                    "questions": [{"actor_id": "owner", "text": body, "options": [], "default": None,
                                   "reason": "This fixture requests a factual answer."}],
                },
            }, {"topic_id": conversation}, actor=actor))["message_id"]

        older = ask_owner("designer", "Which layout should we use?")
        self.clear_deliveries()
        for _ in range(14):
            self.claims(20000)
        claim, = self.claims(20000)
        newer = ask_owner(BUILDER, "Which build should we use?")
        self.clear_deliveries()
        waits = self.store.view("owner", "conversation", self.workspace)["conversation"]["waits"]
        self.assertEqual([wait["ask_message_id"] for wait in waits], [older, newer])
        result = self.store.begin_hosted_observation(self.guard, self.token, BUILDER,
                                                     self.destination, claim["claim_token"], False)
        with self.subTest("host start"):
            self.assertEqual(result["status"], "stale")
        with self.subTest("runner schedule"):
            self.assertIsNone(self.store.runner_schedule([BUILDER], queue_hint=True)["next_due_ms"])

    def test_a_completed_placement_stays_deduplicated_after_another_item_wakes(self):
        for _ in range(14):
            self.claims(20000)
        first, = self.claims(20000)
        self.assertEqual(first["queue_item"], self.next)
        self.hand(first, "first-queue-turn")
        self.end("first-queue-turn")

        second = self.add_next("Temporary first item")
        self.move_item(second, above=self.next)
        for _ in range(14):
            self.claims(20000)
        next_claim, = self.claims(20000)
        self.assertEqual(next_claim["queue_item"], second)
        self.hand(next_claim, "second-queue-turn")
        self.end("second-queue-turn")

        self.move_item(second, section="later")
        self.assertIsNone(self.store.runner_schedule([BUILDER], queue_hint=True)["next_due_ms"])
