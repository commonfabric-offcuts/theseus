from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import datetime
import io
import json
import sqlite3
from pathlib import Path
from threading import Barrier
from unittest import mock

from aim_next import builder_wake, hosted_notice, queue_wake, wake_adapter
from aim_next.cli import main
from aim_next.profile import write_profile
import test_codex_host as native
from test_queue_wake import BUILDER, QueueWakeFixture


OTHER_LANE = "auditor"


class ShipWakeCase(QueueWakeFixture):
    def setUp(self):
        super().setUp()
        clock = mock.patch("aim_next.store._now_ms", side_effect=lambda: self.now)
        clock.start()
        self.addCleanup(clock.stop)
        self.assign(BUILDER, ["build"])
        self.assign(OTHER_LANE, ["build"])
        pipeline = self.store.view("owner", "pipeline", self.workspace)["pipeline"]
        self.committed(self.command("pipeline.configure", {"enabled": True, "ships_in_releases": True},
                                    self.workspace, {"pipeline_revision": pipeline["version"]}))
        pipeline = self.store.view("owner", "pipeline", self.workspace)["pipeline"]
        self.committed(self.command("pipeline.stages_set", {"stages": [
            {"stage_id": "build", "name": "Build"},
            {"stage_id": "review", "name": "Review"},
            {"stage_id": "checks", "name": "Release checks", "scope": "release"},
        ]}, self.workspace, {"pipeline_revision": pipeline["version"]}))
        self.move_item(self.next, section="now")
        self.original = self.committed(self.start(self.next, BUILDER, "first-build"))["piece_id"]

    def topic(self, topic, actor):
        opening = {"opening_id": "open-" + topic}
        self.committed(self.command("opening.save", dict(self.workspace, topic_id=topic, title="Builder work",
                    participants=list(dict.fromkeys([BUILDER, OTHER_LANE, actor])),
                    body="Begin the piece.", attachments=[]),
                                    opening, {"opening_revision": 0}, actor=actor))
        root = self.committed(self.command("opening.publish", {}, opening, {"opening_revision": 1}, actor=actor))
        # A pending topic can outlive the test clock's jump to renewal.
        # Keep a Wheelhouse request from turning a ship-only wake into a mixed wake.
        self.committed(self.command("topic.pulse_cadence", {"cadence": "hand"}, {"topic_id": topic},
                                    {"cadence_revision": 0}, actor=BUILDER))
        return {"kind": "message", "id": root["message_id"], "revision": 1}

    def start(self, item, lane, topic, *, actor="owner", source=None, take=False):
        return self.command("pipeline.piece_start", {
            "numbers": [item], "topic_id": topic, "stage_id": "build", "size": "small", "take_next": take,
            "clock": {"lane": lane, "work_class": "core",
                      "source": source or self.topic(topic, lane), "forecasts": []},
        }, self.workspace, actor=actor)

    def review(self, piece):
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "review", "left_outcome": "passed"},
                                    {"piece_id": piece}))

    def freeze(self, piece):
        target = {"piece_id": piece}
        revision = self.store.view(BUILDER, "pipeline_freeze", target)["piece_revision"]
        with mock.patch("aim_next.piece_freeze._now_ms", return_value=self.now):
            self.committed(self.command("pipeline.freeze", {
                "base_commit": "b" * 40, "head_commit": "c" * 40, "files": ["docs/pipeline.md"],
            }, target, {"piece_revision": revision}, actor=BUILDER))

    def add_item(self, title, *, section="next", needs=()):
        return self.committed(self.command("pipeline.item_add", {
            "title": title, "section": section, "needs": list(needs), "sources": [{"note": "Test"}],
        }, self.workspace))["number"]

    def record(self, *items, source="deploy", release=1):
        deployed_at = datetime.datetime.fromtimestamp(self.now / 1000, datetime.timezone.utc).isoformat()
        sha = "a" * 40 if release == 1 else f"{release:040x}"
        return self.store.record_release({"release": release, "commit": sha, "deployed_at": deployed_at,
                                          "source": source, "items": list(items)})

    def clear(self, *actors):
        for actor in actors:
            for item in self.store.view(actor, "deliveries", {})["items"]:
                self.committed(self.command("delivery.ack", target={"delivery_id": item["id"]}, actor=actor))

    def ship_claim(self, *, routed=None, release=1):
        claim, = self.claims(routed=routed)
        wake_adapter._claim(claim)
        self.assertEqual({key: value for key, value in claim["builder_wake"].items() if key != "next_item"}, {
            "kind": "ship", "item": None, "topic": None, "workspace": self.workspace["workspace_id"],
            "release": release, "with_deliveries": False,
        })
        return claim

    def test_three_lanes_claim_one_item_and_publish_only_one_build_topic(self):
        self.freeze(self.original)
        self.assign("designer", ["build"])
        item = self.add_next("Atomic claim fixture")
        actors = (BUILDER, OTHER_LANE, "designer")
        root = Path(self.temp.name)
        workspace = self.workspace["workspace_id"]
        before = set(self.sql("SELECT id FROM topics"))
        barrier = Barrier(len(actors), timeout=5)
        commands = {}
        for actor in actors:
            profile = root / f"{actor}.json"
            write_profile(profile, str(self.path.resolve()), "test-instance", actor, binding=self.binding)
            clock = root / f"{actor}-claim.json"
            clock.write_text(json.dumps({"lane": actor, "work_class": "core", "source": None, "forecasts": []}))
            commands[actor] = ["--profile", str(profile), "piece", workspace, str(item), "--stage", "build",
                               "--size", "small", "--take-next", "--clock", str(clock),
                               "--operation", f"atomic-claim-{actor}"]

        def call(actor, concurrent=False):
            out, err = io.StringIO(), io.StringIO()
            if concurrent:
                barrier.wait()
            status = main(commands[actor], stdin=io.BytesIO(), stdout=out, stderr=err)
            return status, out.getvalue(), err.getvalue()

        with ThreadPoolExecutor(max_workers=len(actors)) as pool:
            outcomes = dict(zip(actors, pool.map(lambda actor: call(actor, concurrent=True), actors)))
        self.assertEqual(sorted(outcome[0] for outcome in outcomes.values()), [0, 2, 2], outcomes)
        winner, = [actor for actor, outcome in outcomes.items() if outcome[0] == 0]
        for actor in set(actors) - {winner}:
            self.assertIn(f"ITEM_TAKEN: Item {item} was taken by {winner}", outcomes[actor][2])
        row = self.store.view("owner", "pipeline_item", dict(self.workspace, number=item))["item"]
        piece = row["piece"]
        topic_id = piece["topic"]["id"]
        self.assertEqual(set(self.sql("SELECT id FROM topics")) - before, {(topic_id,)})
        self.assertEqual(self.sql("SELECT creator_id, title FROM topics WHERE id=?", (topic_id,)),
                         [(winner, f"{item} · Atomic claim fixture")])
        opening, = self.sql("SELECT id, author_id FROM messages WHERE topic_id=?", (topic_id,))
        self.assertEqual(opening[1], winner)
        clock = self.store.view("owner", "pipeline_clock", {"piece_id": piece["id"]})["record"]
        self.assertEqual(clock["lanes"][0]["source"], {"kind": "message", "id": opening[0], "revision": 1})
        self.assertIn(topic_id, outcomes[winner][1])
        self.assertIn(opening[0], outcomes[winner][1])
        self.assertEqual(call(winner), outcomes[winner])
        self.assertEqual(set(self.sql("SELECT id FROM topics")) - before, {(topic_id,)})

    def test_automatic_topic_and_lane_move_roll_back_when_the_clock_source_is_stale(self):
        item = self.add_next("Bad source fixture")
        source = self.topic("other-clock-source", OTHER_LANE)
        before = self.sql("SELECT id FROM topics ORDER BY id")
        messages = self.sql("SELECT id FROM messages ORDER BY id")
        with mock.patch.object(self.store, "_publish", wraps=self.store._publish) as publish:
            result = self.command("pipeline.piece_start", {
                "numbers": [item], "stage_id": "build", "size": "small", "take_next": True,
                "clock": {"lane": OTHER_LANE, "work_class": "core",
                          "source": dict(source, revision=100), "forecasts": []},
            }, self.workspace, actor=OTHER_LANE)
        publish.assert_called_once()
        self.assertEqual(result["error"]["code"], "INVALID_CLOCK_SOURCE", result)
        self.assertEqual(self.sql("SELECT id FROM topics ORDER BY id"), before)
        self.assertEqual(self.sql("SELECT id FROM messages ORDER BY id"), messages)
        row = self.store.view("owner", "pipeline_item", dict(self.workspace, number=item))["item"]
        self.assertEqual((row["section"], row["piece"]), ("next", None))

    def test_person_can_bind_to_existing_agent_topic_and_gets_help_for_automatic_opening(self):
        item = self.add_next("Owner binding fixture")
        before = self.sql("SELECT id FROM topics ORDER BY id")
        result = self.command("pipeline.piece_start", {
            "numbers": [item], "stage_id": "build", "size": "small", "take_next": True,
            "clock": {"lane": OTHER_LANE, "work_class": "core", "source": None, "forecasts": []},
        }, self.workspace)
        self.assertEqual(result["error"]["code"], "PERSON_TOPIC", result)
        self.assertIn("--topic", result["error"]["message"])
        self.assertEqual(self.sql("SELECT id FROM topics ORDER BY id"), before)
        started = self.committed(self.start(item, OTHER_LANE, "owner-agent-topic", take=True))
        self.assertEqual(started["clock"]["lane"], OTHER_LANE)

    def test_freeze_frees_the_lane_and_wakes_for_the_next_item(self):
        workspace_version = self.store.view("owner", "workspace", self.workspace)["workspace"]["version"]
        self.committed(self.command("workspace.coordinator_set", {"actor_id": "designer"},
                                    self.workspace, {"workspace_revision": workspace_version}))
        self.assertFalse(self.store.view(BUILDER, "pipeline", self.workspace)["pipeline"]["you_steer"])

        prerequisite = self.add_item("Unshipped prerequisite", section="later")
        blocked = self.add_item("Owner's first item is blocked", needs=[prerequisite])
        ready = self.add_next("First independent item")
        following = self.add_next("Second independent item")
        source = self.topic("handoff-next", BUILDER)
        self.clear(BUILDER)
        busy = self.start(ready, BUILDER, "handoff-next", actor=BUILDER, source=source, take=True)
        self.assertEqual(busy["error"]["code"], "LANE_BUSY")

        target = {"piece_id": self.original}
        self.freeze(self.original)
        self.assertEqual(self.store.runner_schedule([BUILDER], queue_hint=True)["next_due_ms"], self.now)
        claim, = self.claims()
        wake_adapter._claim(claim)
        self.assertEqual(claim["builder_wake"]["kind"], "handoff")
        notice = hosted_notice.builder_notice(claim["builder_wake"], claim["captured_seq"], lane=BUILDER)
        workspace = self.workspace["workspace_id"]
        start_command = f"aim-next piece {workspace} ITEM --stage build --take-next --clock FILE"
        self.assertIn(f"recorded the freeze handoff. Lane {BUILDER} is free.", notice["input"][0]["text"])
        self.assertIn(start_command, notice["input"][0]["text"])
        observed = self.store.begin_hosted_observation(self.guard, self.token, BUILDER, self.destination,
                                                       claim["claim_token"], False)
        self.assertEqual(observed["status"], "observed")
        self.hand(claim, "freeze-handoff")

        path = Path(self.temp.name)
        profile = path / "builder.json"
        write_profile(profile, str(self.path.resolve()), "test-instance", BUILDER, binding=self.binding)
        clock = path / "handoff-clock.json"
        clock.write_text(json.dumps({"lane": BUILDER, "work_class": "core", "source": source, "forecasts": []}))
        out, err = io.StringIO(), io.StringIO()
        status = main(["--profile", str(profile), "piece", workspace, str(ready), "--topic", "handoff-next",
                       "--stage", "build", "--size", "small", "--take-next", "--clock", str(clock)],
                      stdin=io.BytesIO(), stdout=out, stderr=err)
        self.assertEqual((status, err.getvalue()), (0, ""), out.getvalue())
        taken = self.store.view(BUILDER, "pipeline_item", dict(self.workspace, number=ready))["item"]
        next_piece = taken["piece"]
        self.assertEqual(next_piece["items"], [ready])
        clock_record = self.store.view(BUILDER, "pipeline_clock", {"piece_id": next_piece["id"]})["record"]
        self.assertEqual(clock_record["lane"], BUILDER)
        self.assertEqual(taken["events"][-1]["payload"]["lane_advance"], {"lane": BUILDER, "passed": [
            {"number": blocked, "unfinished_needs": [prerequisite]},
        ]})
        next_rows = self.store.view(BUILDER, "pipeline", dict(self.workspace, section="next"))["items"]
        self.assertEqual([row["number"] for row in next_rows], [blocked, following])

        self.review(self.original)
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "build", "left_outcome": "sent back"},
                                    target))
        self.now += 1
        with mock.patch("aim_next.piece_clock._now_ms", return_value=self.now):
            self.committed(self.command("pipeline.clock_record", {
                "kind": "lane", "lane": BUILDER, "work_class": "page", "source": source,
            }, {"piece_id": next_piece["id"]}, {"clock_revision": clock_record["revision"]}))
        busy = self.start(following, BUILDER, "handoff-next", actor=BUILDER, source=source, take=True)
        self.assertEqual(busy["error"]["code"], "LANE_BUSY")
        self.assertIn(self.original, busy["error"]["message"])
        self.clear(BUILDER)
        original = self.store.view("owner", "pipeline_item", dict(self.workspace, number=self.next))["item"]
        self.assertIn("takes priority", original["stage"]["note"])
        self.end("freeze-handoff")
        returned, = self.claims(offset=240_000)
        self.assertEqual(returned["builder_wake"]["item"], self.next)
        self.assertEqual(returned["builder_wake"]["topic"], "first-build")

    def test_bound_builder_can_freeze_without_landing_evidence_permission(self):
        item = self.add_item("A piece opened by the coordinator", section="now")
        topic = "coordinator-build"
        source = self.topic(topic, BUILDER)
        piece = self.committed(self.start(item, OTHER_LANE, topic, source=source))["piece_id"]
        target = {"piece_id": piece}
        version = self.store.view(OTHER_LANE, "pipeline_freeze", target)["piece_revision"]
        frozen = self.committed(self.command("pipeline.freeze", {
            "base_commit": "b" * 40, "head_commit": "c" * 40, "files": ["docs/pipeline.md"],
        }, target, {"piece_revision": version}, actor=OTHER_LANE))
        self.assertEqual(frozen["freeze"]["by"], OTHER_LANE)
        observation = self.store.view(OTHER_LANE, "pipeline_landing_path", target)["observation"]
        comparison = self.command("pipeline.landing_path_compare", {
            "base_commit": "b" * 40, "carry_commit": "c" * 40, "candidate_commit": "d" * 40,
            "observation": observation, "status": "passed", "reason": None,
        }, target, {"piece_revision": observation["piece_revision"]}, actor=OTHER_LANE)
        self.assertEqual(comparison["status"], "rejected")
        self.assertEqual(comparison["error"]["code"], "FORBIDDEN")

    def test_verified_ship_wakes_lane_and_atomic_take_skips_blocked_head(self):
        dependency = self.add_item("Later prerequisite", section="later")
        blocked = self.add_item("Waiting at the front", needs=[dependency])
        ready = self.add_next("First eligible item")
        following = self.add_next("Another eligible item")
        source = self.topic("next-build", BUILDER)
        self.clear(BUILDER)
        self.record(self.next)
        self.assertEqual(self.store.runner_schedule([BUILDER], queue_hint=True)["next_due_ms"], self.now)
        claim = self.ship_claim()
        self.assertEqual(claim["recipient_id"], BUILDER)
        notice = hosted_notice.builder_notice(claim["builder_wake"], claim["captured_seq"], lane=BUILDER)
        prompt = notice["input"][0]["text"]
        self.assertIn(f"verified Release 1. Lane {BUILDER} is free.", prompt)
        self.assertIn("aim-next piece first-steps ITEM --stage build --take-next --clock FILE", prompt)
        self.assertEqual(self.store.begin_hosted_observation(self.guard, self.token, BUILDER, self.destination,
                                                           claim["claim_token"], False)["status"], "observed")
        self.hand(claim, "ship-turn")
        started = self.committed(self.start(ready, BUILDER, "next-build", actor=BUILDER, source=source, take=True))
        self.assertEqual(started["lane_advance"], {"lane": BUILDER, "passed": [
            {"number": blocked, "unfinished_needs": [dependency]},
        ]})
        busy = self.start(following, BUILDER, "next-build", actor=BUILDER, source=source, take=True)
        self.assertEqual(busy["error"]["code"], "LANE_BUSY")
        self.assertFalse(self.record(self.next)["recorded"])
        self.end("ship-turn")
        self.assertEqual(self.claims(), [])

    def test_free_lane_is_offered_the_next_item_after_another_lane_takes_the_first(self):
        first = self.add_next("First eligible item")
        second = self.add_next("Second eligible item")
        source = self.topic("other-builder-next", OTHER_LANE)
        self.clear(BUILDER, OTHER_LANE)
        self.record(self.next)
        claim, = self.claims()
        self.hand(claim, "first-offer")
        self.end("first-offer")
        self.assertEqual(self.claims(), [])

        self.committed(self.start(first, OTHER_LANE, "other-builder-next",
                                  actor=OTHER_LANE, source=source, take=True))
        changed = self.claims()
        self.assertEqual(len(changed), 1)
        self.assertEqual(changed[0]["builder_wake"]["next_item"],
                         {"number": second, "title": "Second eligible item"})

    def test_free_lane_is_offered_a_previously_blocked_item_when_its_dependency_ships(self):
        dependency = self.add_item("Other lane's prerequisite", section="later")
        blocked = self.add_item("First in Next, waiting on its prerequisite", needs=[dependency])
        ready = self.add_next("First eligible item")
        self.clear(BUILDER)
        self.record(self.next)
        claim, = self.claims()
        self.assertEqual(claim["builder_wake"]["next_item"]["number"], ready)
        self.hand(claim, "first-offer")
        self.end("first-offer")
        self.assertEqual(self.claims(), [])

        self.record(dependency, release=2)
        changed, = self.claims()
        self.assertEqual(changed["builder_wake"]["next_item"]["number"], blocked)

    def test_freeze_offer_survives_one_turn_and_an_empty_next(self):
        ready = self.add_next("First offered item")
        self.clear(BUILDER)
        self.freeze(self.original)
        claim, = self.claims()
        self.assertEqual(claim["builder_wake"]["next_item"]["number"], ready)
        self.hand(claim, "first-offer")
        self.end("first-offer")
        self.assertEqual(self.claims(), [])
        self.move_item(ready, section="later")
        self.assertEqual(self.claims(), [])

        new_item = self.add_next("Newly filed item")
        changed, = self.claims()
        self.assertEqual(changed["builder_wake"]["next_item"]["number"], new_item)

    def test_freeze_offer_accepts_a_title_at_the_pipeline_limit(self):
        title = "é" * 240 + "x" * 20
        ready = self.add_next(title)
        self.clear(BUILDER)
        self.freeze(self.original)
        claim, = self.claims()
        wake_adapter._claim(claim)
        self.assertEqual(claim["builder_wake"]["next_item"], {"number": ready, "title": title})

    def test_finishing_the_source_piece_leaves_the_free_lane_offer_open(self):
        ready = self.add_next("First offered item")
        self.clear(BUILDER)
        self.freeze(self.original)
        claim, = self.claims()
        self.hand(claim, "first-offer")
        self.end("first-offer")
        target = {"piece_id": self.original}
        revision = self.store.view("owner", "pipeline_freeze", target)["piece_revision"]
        self.committed(self.command("pipeline.piece_finish", {}, target, {"piece_revision": revision}))
        self.move_item(ready, section="later")
        next_item = self.add_next("Offered after the piece finished")
        changed = self.claims()
        self.assertEqual(len(changed), 1)
        self.assertEqual(changed[0]["builder_wake"]["next_item"]["number"], next_item)

    def test_older_delivered_offer_can_wake_a_lane_for_a_changed_next(self):
        ready = self.add_next("Offered by the old runner")
        source = self.topic("legacy-offer-next", BUILDER)
        self.clear(BUILDER)
        self.record(self.next)
        claim, = self.claims()
        self.hand(claim, "old-offer")
        self.end("old-offer")
        with sqlite3.connect(self.path) as db:
            # The old runner saved the accepted claim but removed its offer.
            key = builder_wake.CLAIM + BUILDER
            saved = queue_wake._record(db, key)
            saved["source"] = "ship-1"
            saved["notice"].pop("next_item")
            queue_wake._save(db, key, saved)
            queue_wake._save(db, builder_wake.SHIP_HANDED + BUILDER, 1)
            db.execute("DELETE FROM metadata WHERE key IN (?,?)",
                       (builder_wake.SHIP + BUILDER, builder_wake.NEXT_HANDED + BUILDER))
        self.move_item(ready, section="later")
        next_item = self.add_next("Eligible after upgrade")
        changed, = self.claims()
        self.assertEqual(changed["builder_wake"]["next_item"]["number"], next_item)
        self.hand(changed, "restored-offer")
        self.end("restored-offer")
        self.assertEqual(self.claims(), [])
        self.committed(self.start(next_item, BUILDER, "legacy-offer-next",
                                  actor=BUILDER, source=source, take=True))
        self.add_next("Wait while the lane builds")
        self.assertEqual(self.claims(), [])

    def test_open_turn_defers_ship_wake_across_restart_and_rechecks_next(self):
        self.clear(BUILDER)
        self.committed(self.command("message.post", {
            "body": "Keep this turn open.", "intent": "tell", "addressees": [BUILDER],
        }, {"topic_id": "first-build"}))
        ordinary, = self.claims()
        self.hand(ordinary, "original-turn")
        self.clear(BUILDER)
        stale = self.add_next("Take this only while eligible")
        self.record(self.next)
        self.assertEqual(self.claims(), [])
        self.now += 31_000
        self.start_runner()
        self.assertEqual(self.claims(), [])
        self.move_item(stale, section="later")
        self.end("original-turn")
        self.assertEqual(self.claims(), [])
        ready = self.add_next("Eligible after restart")
        source = self.topic("resumed-build", BUILDER)
        self.clear(BUILDER)
        claim = self.ship_claim()
        self.hand(claim, "new-turn")
        refused = self.start(stale, BUILDER, "resumed-build", actor=BUILDER, source=source, take=True)
        self.assertEqual(refused["error"]["code"], "NEXT_ITEM_REQUIRED")
        self.committed(self.start(ready, BUILDER, "resumed-build", actor=BUILDER, source=source, take=True))

    def test_empty_or_ineligible_next_has_no_ship_offer(self):
        self.clear(BUILDER)
        self.record(self.next)
        self.assertEqual(self.claims(), [])
        dependency = self.add_item("Prerequisite", section="later")
        self.add_item("Ineligible Next item", needs=[dependency])
        self.assertEqual(self.claims(119_000), [])

    def test_backfill_never_wakes_a_lane(self):
        self.add_next("Eligible Next item")
        self.clear(BUILDER)
        self.record(self.next, source="backfill")
        self.assertEqual(self.claims(119_000), [])

    def test_no_ship_offer_if_the_outcome_has_no_build_stage(self):
        self.add_next("Needs a stage to be taken")
        self.clear(BUILDER)
        self.record(self.next)
        pipeline = self.store.view("owner", "pipeline", self.workspace)["pipeline"]
        self.committed(self.command("pipeline.stages_set", {
            "stages": [{"stage_id": "review", "name": "Review"}],
        }, self.workspace, {"pipeline_revision": pipeline["version"]}))
        self.assertEqual(self.claims(), [])

    def test_native_start_rechecks_eligibility_when_a_claim_is_stale(self):
        queued = self.add_next("Only eligible item")
        self.clear(BUILDER)
        self.record(self.next)
        claim = self.ship_claim()
        self.move_item(queued, section="later")
        status = self.store.begin_hosted_observation(self.guard, self.token, BUILDER, self.destination,
                                                    claim["claim_token"], False)
        self.assertEqual(status["status"], "stale")

    def test_new_inbox_delivery_does_not_delay_a_valid_ship_start(self):
        self.add_next("Still eligible after an inbox delivery")
        self.clear(BUILDER)
        self.record(self.next)
        claim = self.ship_claim()
        self.committed(self.command("message.post", {
            "body": "An unrelated message arrived during startup.", "intent": "tell", "addressees": [BUILDER],
        }, {"topic_id": "first-build"}))
        status = self.store.begin_hosted_observation(self.guard, self.token, BUILDER, self.destination,
                                                    claim["claim_token"], False)
        self.assertEqual(status["status"], "observed")
        self.hand(claim, "ship-turn")
        self.assertEqual(len(self.store.view(BUILDER, "deliveries", {})["items"]), 1)

    def test_one_combined_ship_wakes_both_lanes_and_each_takes_a_distinct_item(self):
        second = self.add_item("Other piece shipping in the same release", section="now")
        other_piece = self.committed(self.start(second, OTHER_LANE, "second-build"))["piece_id"]
        for piece in (self.original, other_piece):
            self.review(piece)
            version = self.store.view("owner", "pipeline_freeze", {"piece_id": piece})["piece_revision"]
            self.committed(self.command("pipeline.freeze", {
                "base_commit": "b" * 40, "head_commit": "c" * 40, "files": ["docs/pipeline.md"],
            }, {"piece_id": piece}, {"piece_revision": version}))
        self.committed(self.command("pipeline.combine", {
            "piece_ids": [self.original, other_piece], "commit_sha": "a" * 40, "topic_id": "first-build",
        }, self.workspace))
        ready = self.add_next("First free item")
        following = self.add_next("Second free item")
        seats = {
            BUILDER: ("builder-next", self.topic("builder-next", BUILDER)),
            OTHER_LANE: ("other-next", self.topic("other-next", OTHER_LANE)),
        }
        other_dest = dict(self.destination, thread_id="a0ff6768-c1f0-43dd-ab8a-7ceb70a936e8")
        self.add_hosted_route(OTHER_LANE, other_dest)
        self.clear(BUILDER, OTHER_LANE)
        self.record(self.next, second)
        # Read both claims before either seat takes an item.
        routed = list(seats)
        claims = {claim["recipient_id"]: claim for claim in (self.ship_claim(routed=routed), self.ship_claim(routed=routed))}
        self.assertEqual(set(claims), set(seats))
        self.hand(claims[BUILDER], "builder-ship")
        claim = claims[OTHER_LANE]
        hand = self.store.finish_wake(self.guard, self.token, claim["claim_token"], "handed", turn={
            "thread_id": other_dest["thread_id"], "turn_id": "other-ship", "mode": "start",
            "client_id": "theseus:" + claim["attempt_id"], "announced_seq": claim["captured_seq"],
        })
        self.assertEqual(hand["status"], "settled", hand)

        def take(actor, item, lane=None):
            topic, source = seats[actor]
            return self.start(item, lane or actor, topic, actor=actor, source=source, take=True)

        wrong_lane = take(OTHER_LANE, ready, BUILDER)
        self.assertEqual(wrong_lane["error"]["code"], "FORBIDDEN")
        with ThreadPoolExecutor(max_workers=2) as pool:
            attempts = dict(zip(seats, pool.map(lambda actor: take(actor, ready), seats)))
        winner, = [actor for actor, receipt in attempts.items() if receipt["status"] == "committed"]
        loser, = set(seats) - {winner}
        self.assertEqual(attempts[loser]["error"]["code"], "NEXT_ITEM_REQUIRED")
        first = self.committed(attempts[winner])
        next_piece = self.committed(take(loser, following))
        self.assertEqual((first["clock"]["lane"], first["numbers"]), (winner, [ready]))
        self.assertEqual((next_piece["clock"]["lane"], next_piece["numbers"]), (loser, [following]))

    def test_handed_ship_is_not_reoffered_after_another_turn_or_runner(self):
        self.add_next("Next still needs a builder")
        self.clear(BUILDER)
        self.record(self.next)
        claim = self.ship_claim()
        self.hand(claim, "ship-turn")
        self.end("ship-turn")
        self.now += 31_000
        self.start_runner()
        self.assertEqual(self.claims(), [])
        self.assertEqual(self.claims(31_000), [])

    def test_a_lost_ship_start_answer_recovers_the_exact_native_hand(self):
        self.add_next("Eligible when the native start is recovered")
        self.clear(BUILDER)
        self.record(self.next)
        original = self.ship_claim()
        thread = self.destination["thread_id"]
        child = self.store.record_hosted_child(self.guard, self.token, self.destination["codex_home"],
                                               24123, "fixture-ship-start")["child_id"]

        def prompt(claim, observation=None):
            return self.store.hosted_prompt_for_start(self.guard, self.token, BUILDER, thread,
                                                      claim["claim_token"], child, observation)

        self.assertEqual(prompt(original, {"turn_id": None, "active": False,
                                          "clients": [], "settled_client": None})["status"], "reserved")
        self.now += 21_000
        retry = self.ship_claim()
        client = "theseus:" + original["attempt_id"]
        self.assertEqual(prompt(retry)["pending_start"]["client_id"], client)
        adopted = prompt(retry, {"turn_id": "actual-ship-turn", "active": False, "clients": [client],
                                 "settled_client": None, "turn_status": "completed"})
        self.assertEqual(adopted["status"], "wake_recorded")
        self.assertEqual(self.store.finish_wake(self.guard, self.token, retry["claim_token"], "queued",
                                                reason="builder_wake_delivered")["status"], "settled")
        self.assertEqual(self.claims(61_000), [])

    def test_manual_clock_binding_consumes_the_pending_offer_in_the_same_lane(self):
        next_item = self.add_next("Still waiting after a manual binding")
        manual = self.add_item("Another manually started piece", section="now")
        source = self.topic("manual-clock", BUILDER)
        self.clear(BUILDER)
        self.record(self.next)
        piece = self.committed(self.command("pipeline.piece_start", {
            "numbers": [manual], "topic_id": "manual-clock", "stage_id": "build", "size": "small",
        }, self.workspace))["piece_id"]
        self.committed(self.command("pipeline.clock_record", {
            "kind": "lane", "lane": BUILDER, "work_class": "core", "source": source,
        }, {"piece_id": piece}, {"clock_revision": 0}))
        self.review(piece)
        self.assertEqual(self.claims(), [])
        row = self.store.view("owner", "pipeline_item", dict(self.workspace, number=next_item))["item"]
        self.assertEqual(row["section"], "next")

    def test_clock_update_in_the_same_lane_keeps_an_earlier_pieces_ship_pending(self):
        self.review(self.original)
        self.add_next("Eligible when the occupied lane frees")
        manual = self.add_item("The lane is already building this", section="now")
        source = self.topic("existing-build", BUILDER)
        started = self.committed(self.start(manual, BUILDER, "existing-build", source=source))
        self.clear(BUILDER)
        self.record(self.next)
        self.assertEqual(self.claims(), [])
        self.committed(self.command("pipeline.clock_record", {
            "kind": "lane", "lane": BUILDER, "work_class": "page", "source": source,
        }, {"piece_id": started["piece_id"]}, {"clock_revision": started["clock"]["revision"]}))
        self.review(started["piece_id"])
        self.ship_claim()

    def test_two_verified_records_are_retained_even_out_of_release_number_order(self):
        self.review(self.original)
        second = self.add_item("Second earlier piece", section="now")
        self.committed(self.start(second, BUILDER, "another-build"))
        self.add_next("Eligible throughout both releases")
        self.clear(BUILDER)
        self.record(self.next, release=2)
        self.now += 1
        self.record(second)
        first = self.ship_claim(release=2)
        self.hand(first, "first-ship-turn")
        self.end("first-ship-turn")
        second = self.ship_claim()
        self.hand(second, "second-ship-turn")
        self.end("second-ship-turn")
        self.assertEqual(self.claims(), [])

    def test_a_legacy_binding_can_take_but_explicit_role_removal_prevents_take(self):
        legacy = "designer"
        first = self.add_item("Previously bound legacy lane", section="now")
        initial_piece = self.committed(self.start(first, legacy, "legacy-build"))["piece_id"]
        self.review(initial_piece)
        manual = self.add_next("Legacy lane can take its own item")
        piece = self.committed(self.start(manual, legacy, "legacy-next", actor=legacy, take=True))["piece_id"]
        self.review(piece)
        self.assign(legacy, ["build"])
        self.assign(legacy, ["preview"], 1)
        following = self.add_next("Former builder cannot take")
        refused = self.start(following, legacy, "legacy-off", actor=legacy, take=True)
        self.assertEqual(refused["error"]["code"], "FORBIDDEN")

    def test_own_manual_take_works_while_earlier_work_is_in_review_and_landing(self):
        self.review(self.original)
        manual = self.add_next("Manual during Review")
        piece = self.committed(self.start(manual, BUILDER, "review-next", actor=BUILDER, take=True))["piece_id"]
        self.review(piece)
        self.committed(self.command("pipeline.combine", {
            "piece_ids": [self.original], "topic_id": "first-build",
        }, self.workspace))
        following = self.add_next("Manual during landing")
        self.committed(self.start(following, BUILDER, "landing-next", actor=BUILDER, take=True))


class NativeShipWakeCase(native.HostCase):
    def test_runner_hands_the_verified_ship_to_the_pinned_native_thread(self):
        workspace = {"workspace_id": "first-steps"}
        self.act("workspace.create", {"id": "first-steps", "title": "Hosted ship fixture", "team": [native.AGENT]}, {})
        self.act("pipeline.configure", {"enabled": True, "ships_in_releases": True},
                 workspace, {"pipeline_revision": 0})
        pipeline = self.store.view("lead", "pipeline", workspace)["pipeline"]
        self.act("pipeline.stages_set", {"stages": [{"stage_id": "build", "name": "Build"}]},
                 workspace, {"pipeline_revision": pipeline["version"]})
        opening = {"opening_id": "ship-native-open"}
        save = dict(workspace, topic_id="ship-native-build", title="Work for the pinned builder",
                    participants=[native.AGENT], body="Begin the test piece.", attachments=[])
        for revision, verb, args in ((0, "save", save), (1, "publish", {})):
            receipt = self.store.command(native.AGENT, {
                "v": 1, "instance_id": native.INSTANCE, "operation_id": "ship-opening-" + verb,
                "kind": "opening." + verb, "target": opening, "args": args,
                "expected": {"authority": dict(self.pin), "opening_revision": revision},
            })
            self.assertEqual(receipt["status"], "committed", receipt)
        source = {"kind": "message", "id": receipt["result"]["message_id"], "revision": 1}
        item = self.act("pipeline.item_add", {
            "title": "About to ship", "section": "now", "sources": [{"note": "Native ship fixture"}],
        }, workspace)["number"]
        self.act("pipeline.piece_start", {
            "numbers": [item], "topic_id": save["topic_id"], "stage_id": "build", "size": "small",
            "clock": {"lane": native.AGENT, "work_class": "core", "forecasts": [], "source": source},
        }, workspace)
        next_item = self.act("pipeline.item_add", {
            "title": "Work after the ship", "section": "next", "sources": [{"note": "Native ship fixture"}],
        }, workspace)["number"]
        runner = self.runner()
        released = self.store.record_release({
            "release": 1, "commit": "a" * 40, "source": "deploy", "items": [item],
            "deployed_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        })
        runner.event("host_dispatch", outcome="handed", mode="start", actor_id=native.AGENT)
        handed, = self.turns_rows()
        self.assertEqual(handed["thread_id"], self.thread)
        self.assertLess(handed["handed_ms"] - released["release"]["recorded_ms"], 120_000)
        start, = [entry["in"]["params"] for entry in self.wire() if entry.get("in", {}).get("method") == "turn/start"]
        self.assertIn("verified Release 1", start["input"][0]["text"])
        self.assertIn(f"Lane {native.AGENT} is free.", start["input"][0]["text"])
        self.assertIn(f"Item {next_item} (Work after the ship)", start["input"][0]["text"])
        self.assertIn("The take-next command decides which lane gets it.", start["input"][0]["text"])
        self.stopped_cleanly(runner)
