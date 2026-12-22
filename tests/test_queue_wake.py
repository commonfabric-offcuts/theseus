from __future__ import annotations

import json
from pathlib import Path
import unittest
from unittest import mock

from aim_next import health as health_report, hosted_notice, queue_wake, wake_adapter
import test_store as fixtures


WORKSPACE = "workshop-releases"
BUILDER = "workshop-builder"


class QueueWakeFixture(unittest.TestCase):
    builder = BUILDER
    workspace_id = "first-steps"
    reviewer = "auditor"
    previewer = "designer"
    ships_in_releases = False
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
        self.store.register_actor(self.reviewer, "agent", "Audit fixture")
        self.store.register_actor(self.previewer, "agent", "Preview fixture")
        self.workspace = {"workspace_id": self.workspace_id}
        self.committed(self.command("workspace.create", {
            "id": self.workspace_id, "title": "Isolated queue", "team": [self.builder, self.reviewer, self.previewer],
        }))
        revision = self.store.view("owner", "workspace", self.workspace)["workspace"]["version"]
        self.committed(self.command("workspace.coordinator_set", {"actor_id": self.builder},
                                    self.workspace, {"workspace_revision": revision}))
        self.committed(self.command("pipeline.configure", {"enabled": True, "ships_in_releases": self.ships_in_releases},
                                    self.workspace, {"pipeline_revision": 0}))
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
                                                    participants=[self.builder, self.reviewer, self.previewer])))
        self.committed(self.prepare("queue-draft", "t-queue", submission="open-queue", send_op="post-queue"))
        self.committed(self.command("topic.create_and_send", {"submission_id": "open-queue"},
                                    {"topic_id": "t-queue"}, op="post-queue"))

    def clear_deliveries(self):
        for item in self.store.view(self.builder, "deliveries", {})["items"]:
            self.committed(self.command("delivery.ack", target={"delivery_id": item["id"]}, actor=self.builder))


class RecordedQueueFixture(QueueWakeFixture):
    workspace_id = WORKSPACE
    reviewer = "quality-reader"
    previewer = "layout-reviewer"
    ships_in_releases = True


class MissingBuildRoleCase(RecordedQueueFixture):
    def test_health_warns_for_missing_review_roles_and_shows_shared_audit(self):
        def health():
            return self.store.view("owner", "health", {})
        missing = [
            "Isolated queue has no eligible Audit agent. Give one agent the Audit role in Team.",
            "Isolated queue has no eligible Design agent. Give one agent the Design role in Team.",
        ]
        answer = health()
        self.assertEqual(answer["queue_review_warnings"], missing)
        lines = health_report.report_lines(answer, str)
        for warning in [answer["queue_build_warning"], *missing]:
            self.assertIn("  - " + warning, lines)
        self.assign(self.reviewer, ["audit"])
        self.assign(self.previewer, ["preview"])
        self.assertNotIn("queue_review_warnings", health())
        self.assign(self.builder, ["audit"])
        answer = health()
        self.assertNotIn("queue_review_warnings", answer)
        self.assertEqual(answer["queue_audit"], "Audit fixture (primary), Workshop builder")
        self.assertIn("Audit: Audit fixture (primary), Workshop builder", health_report.report_lines(answer, str))

    def test_retained_pin_without_an_active_hosted_route_leaves_queue_unassigned(self):
        self.assign("quality-reader", ["build"])
        destination = dict(self.destination, thread_id="a0ff6768-c1f0-43dd-ab8a-7ceb70a936e8")
        self.assertEqual(self.store.provision_route_pin(self.guard, "quality-reader", destination)["status"],
                         "provisioned")

        health = self.store.view("owner", "health", {})
        self.assertIn("no eligible Build agent", health["queue_build_warning"])
        self.assertIsNone(self.store.runner_schedule([self.builder], queue_hint=True)["next_due_ms"])
        for _ in range(15):
            self.assertEqual(self.claims(20000), [])
        self.hosted_routes.add("quality-reader")
        self.publish_routes()
        self.assertNotIn("queue_build_warning", self.store.view("owner", "health", {}))
        claim, = self.claims(routed=("quality-reader",))
        self.assertEqual((claim["recipient_id"], claim["queue_item"]), ("quality-reader", self.next))

    def test_recorded_review_roles_hold_explicit_waits(self):
        self.assign(self.builder, ["build"])
        self.assign("quality-reader", ["audit"])
        self.assign("layout-reviewer", ["preview"])
        self.open_topic()
        self.clear_deliveries()
        self.sql("UPDATE topics SET creator_id=? WHERE id='t-queue'", (self.builder,))
        topic = {"topic_id": "t-queue"}
        for reviewer in ("quality-reader", "layout-reviewer"):
            with self.subTest(reviewer=reviewer):
                version = self.store.view(self.builder, "topic", topic)["topic"]["version"]
                self.committed(self.command("topic.update", {"state": "waiting", "waiting_on": [reviewer]},
                                            topic, {"topic_revision": version}, actor=self.builder))
                self.assertIsNone(self.store.runner_schedule([self.builder], queue_hint=True)["next_due_ms"])

    def test_replacing_the_recorded_build_holder_invalidates_the_old_claim(self):
        self.assign(self.builder, ["build"])
        self.assign("quality-reader", ["build"])
        for _ in range(14):
            self.assertEqual(self.claims(20000), [])
        claim, = self.claims(20000)
        destination = dict(self.destination, thread_id="a0ff6768-c1f0-43dd-ab8a-7ceb70a936e8")
        self.add_hosted_route("quality-reader", destination)
        self.assign(self.builder, [], 1)
        result = self.store.begin_hosted_observation(self.guard, self.token, self.builder,
                                                    self.destination, claim["claim_token"], False)
        self.assertEqual(result["status"], "stale")
        self.assertNotIn("queue_build_warning", self.store.view("owner", "health", {}))


class QueueWakeCase(RecordedQueueFixture):
    def setUp(self):
        super().setUp()
        self.assign(BUILDER, ["build"])
        self.assign("quality-reader", ["audit"])
        self.assign("layout-reviewer", ["preview"])

    def test_switching_release_outcomes_invalidates_a_claim_when_the_new_builder_is_claimed(self):
        second = {"workspace_id": "other-release-team"}
        self.committed(self.command("workspace.create", {
            "id": second["workspace_id"], "title": "Another pipeline",
            "coordinator": self.reviewer, "team": [self.reviewer],
        }))
        self.assign(self.reviewer, ["build", "audit"], 1)
        self.add_hosted_route(self.reviewer, dict(self.destination, thread_id="a0ff6768-c1f0-43dd-ab8a-7ceb70a936e8"))
        self.committed(self.command("pipeline.configure", {"enabled": True}, second, {"pipeline_revision": 0}))
        queued = self.committed(self.command("pipeline.item_add", {
            "title": "Next in the other pipeline", "section": "next", "sources": [{"note": "Fixture"}],
        }, second))["number"]
        for _ in range(14):
            self.assertEqual(self.claims(20000), [])
        original, = self.claims(20000)
        version = self.store.view("owner", "pipeline", self.workspace)["pipeline"]["version"]
        self.committed(self.command("pipeline.configure", {"enabled": True, "ships_in_releases": False},
                                    self.workspace, {"pipeline_revision": version}))
        version = self.store.view("owner", "pipeline", second)["pipeline"]["version"]
        self.committed(self.command("pipeline.configure", {"enabled": True, "ships_in_releases": True},
                                    second, {"pipeline_revision": version}))
        replacement, = self.claims(routed=(self.reviewer,))
        self.assertEqual((replacement["recipient_id"], replacement["queue_item"]), (self.reviewer, queued))
        result = self.store.begin_hosted_observation(self.guard, self.token, self.builder,
                                                    self.destination, original["claim_token"], False)
        self.assertEqual(result["status"], "stale")

    def test_pre_upgrade_queue_claim_passes_adapter_validation_and_is_reoffered(self):
        for _ in range(14):
            self.assertEqual(self.claims(20000), [])
        claim, = self.claims(20000)
        wake_adapter._claim(claim)
        current_key = queue_wake.CLAIM_KEY + ":" + self.builder
        (value,), = self.sql("SELECT value FROM metadata WHERE key=?", (current_key,))
        legacy = json.loads(value)
        del legacy["workspace"]
        legacy["actor_id"] = self.builder
        self.sql("UPDATE metadata SET key=?,value=? WHERE key=?",
                 (queue_wake.CLAIM_KEY, json.dumps(legacy), current_key))

        result = self.store.begin_hosted_observation(self.guard, self.token, self.builder,
                                                     self.destination, claim["claim_token"], False)
        self.assertEqual(result["status"], "stale")

    def test_five_quiet_minutes_and_one_wake_with_the_first_next_item(self):
        self.add_next("Later queued test item")
        self.assertIsNone(self.store.runner_schedule([BUILDER])["next_due_ms"])
        self.assertEqual(self.store.runner_schedule([BUILDER], queue_hint=True)["next_due_ms"],
                         self.now + queue_wake.QUIET_MS)
        # Hold the fixture lease without a restart so the existing quiet period elapses.
        for _ in range(14):
            self.assertEqual(self.claims(20000), [])
        self.assertEqual(self.claims(19999), [])
        self.assertEqual(self.claims(1, routed=("quality-reader",)), [])
        claim, = self.claims()
        self.assertEqual(claim["queue_item"], self.next)
        # Keep the Release 509 wire shape for brokers across a restart.
        self.assertEqual(set(claim) - wake_adapter.CLAIM_FIELDS, {"queue_item", "handed_seq"})
        wake_adapter._claim(claim)
        observed = self.store.begin_hosted_observation(self.guard, self.token, BUILDER,
                                                       self.destination, claim["claim_token"], False)
        self.assertEqual(observed["status"], "observed")
        notice = hosted_notice.queue_notice(claim["queue_item"], claim["captured_seq"])
        self.assertIn(f"Next is item {self.next}.", notice["input"][0]["text"])
        self.assertIn("work_pipeline_id", notice["input"][0]["text"])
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
            "body": "Please review this fixture", "intent": "ask", "addressees": ["quality-reader"],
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
        self.assign("quality-reader", ["audit", "build"], 1)
        destination = dict(self.destination, thread_id="a0ff6768-c1f0-43dd-ab8a-7ceb70a936e8")
        self.add_hosted_route("quality-reader", destination)
        claims = self.claims()
        self.assertEqual([(claim["recipient_id"], claim["queue_item"]) for claim in claims], [(BUILDER, self.next)])

    def test_new_role_assignment_invalidates_an_already_claimed_queue_wake(self):
        for _ in range(14):
            self.claims(20000)
        claim, = self.claims(20000)
        self.assign(BUILDER, [], 1)
        self.assign("quality-reader", ["audit", "build"], 1)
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
        self.assign("quality-reader", ["audit", "build"], 1)
        self.end("ordinary-turn")
        self.assign("quality-reader", ["audit"], 2)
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
        select("quality-reader")
        self.end("ordinary-turn")
        select(BUILDER)
        self.assertEqual(self.store.runner_schedule([BUILDER], queue_hint=True)["next_due_ms"],
                         self.now + queue_wake.QUIET_MS)
        self.assertEqual(self.claims(), [])

    def test_newer_build_ask_in_an_ordinary_topic_still_holds_the_queue(self):
        self.open_topic()
        # Isolate queue hints from the coordinator's separate summary delivery.
        self.committed(self.command("topic.pulse_cadence", {"cadence": "hand"},
                                    {"topic_id": "t-queue"}, {"cadence_revision": 0}))
        self.clear_deliveries()
        for actor, words in (("owner", "An older review request"), (BUILDER, "Please verify this build")):
            self.committed(self.command("message.post", {"body": words, "intent": "ask", "addressees": ["quality-reader"]},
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
                                                    "addressees": ["quality-reader"]}, target))
        self.clear_deliveries()
        self.assertEqual(self.store.runner_schedule([BUILDER], queue_hint=True)["next_due_ms"],
                         self.now + queue_wake.QUIET_MS)
        version = self.store.view(BUILDER, "topic", target)["topic"]["version"]
        self.committed(self.command("topic.update", {"state": "waiting", "waiting_on": ["quality-reader"]},
                                    target, {"topic_revision": version}, actor=BUILDER))
        self.assertIsNone(self.store.runner_schedule([BUILDER], queue_hint=True)["next_due_ms"])

    def test_a_unique_build_holder_can_take_the_wake_with_a_route(self):
        self.assign(BUILDER, [], 1)
        self.assign("quality-reader", ["audit", "build"], 1)
        self.assertIsNone(self.store.runner_schedule(["quality-reader"], queue_hint=True)["next_due_ms"])
        destination = dict(self.destination, thread_id="a0ff6768-c1f0-43dd-ab8a-7ceb70a936e8")
        self.add_hosted_route("quality-reader", destination)
        for _ in range(15):
            self.assertEqual(self.claims(20000), [])
        claim, = self.claims(routed=("quality-reader",))
        self.assertEqual((claim["recipient_id"], claim["queue_item"]), ("quality-reader", self.next))

    def test_unassigned_and_ambiguous_build_never_use_an_unrecorded_coordinator(self):
        legacy = "build-master"
        self.store.register_actor(legacy, "agent", "Legacy builder")
        self.sql("INSERT INTO workspace_members VALUES (?,?)", (WORKSPACE, legacy))
        revision = self.store.view("owner", "workspace", self.workspace)["workspace"]["version"]
        self.committed(self.command("workspace.coordinator_set", {"actor_id": legacy}, self.workspace,
                                    {"workspace_revision": revision}))
        self.assign(BUILDER, [], 1)
        health = self.store.view("owner", "health", {})
        self.assertIn("no eligible Build agent", health["queue_build_warning"])
        self.assign("quality-reader", ["audit", "build"], 1)
        destination = dict(self.destination, thread_id="a0ff6768-c1f0-43dd-ab8a-7ceb70a936e8")
        self.add_hosted_route("quality-reader", destination)
        self.assertNotIn("queue_build_warning", self.store.view("owner", "health", {}))
        self.assign(BUILDER, ["build"], 2)
        health = self.store.view("owner", "health", {})
        self.assertIn("several Build agents", health["queue_build_warning"])
        self.assertNotIn("queue_build_warning", self.store.view("tony", "health", {}))
        destination = dict(self.destination, thread_id="a0ff6768-c1f0-43dd-ab8a-7ceb70a936e9")
        self.add_hosted_route(legacy, destination)
        for _ in range(15):
            self.assertEqual(self.claims(20000), [])
        self.assertEqual(self.claims(routed=(legacy, "quality-reader", BUILDER)), [])

    def test_a_newer_build_ask_blocks_a_wake_even_when_an_older_ask_is_displayed(self):
        conversation = self.store.view("owner", "conversation", self.workspace)["conversation"]["topic_id"]
        # A summary claim would be independent work even when the queue is held.
        self.committed(self.command("topic.pulse_cadence", {"cadence": "hand"},
                                    {"topic_id": conversation}, {"cadence_revision": 0}))

        def ask_owner(actor, body):
            return self.committed(self.command("message.post", {
                "body": body, "intent": "ask", "addressees": ["owner"],
                "ask_wait": {
                    "root_id": None, "cover_revision": 0,
                    "questions": [{"actor_id": "owner", "text": body, "options": [], "default": None,
                                   "reason": "This fixture requests a factual answer."}],
                },
            }, {"topic_id": conversation}, actor=actor))["message_id"]

        older = ask_owner("layout-reviewer", "Which layout should we use?")
        self.clear_deliveries()
        for _ in range(14):
            self.claims(20000)
        claim, = self.claims(20000)
        self.assertEqual(claim["queue_item"], self.next)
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
