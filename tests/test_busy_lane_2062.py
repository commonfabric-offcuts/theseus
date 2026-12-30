from __future__ import annotations

from unittest import mock

from aim_next import Store
import test_pipeline_steering as steering


class BusyLaneCase(steering.PipelineCase):
    def setUp(self):
        super().setUp()
        self.committed(self.on(ships_in_releases=True))
        self.stages({"stage_id": "build", "name": "Build"}, {"stage_id": "review", "name": "Review"})
        self.source = {"kind": "message", "id": self.post("Assign a piece"), "revision": 1}
        self.first = self.committed(self.assign("agent-b", "first"))

    def assign(self, lane, topic, *, forecasts=None):
        self.build_topic(topic)
        number = self.add(topic, section="now", size="small")
        return self.command("pipeline.piece_start", {
            "stage_id": "build", "topic_id": topic, "numbers": [number],
            "clock": {"lane": lane, "work_class": "core", "source": self.source, "forecasts": forecasts or []},
        }, {"workspace_id": "w1"})

    def take(self, op, lane="agent-b", number=99, workspace="w1"):
        return self.envelope("pipeline.piece_start", {"workspace_id": workspace}, {
            "stage_id": "build", "numbers": [number], "take_next": True,
            "clock": {"lane": lane, "work_class": "core", "source": None, "forecasts": []},
        }, op=op)

    def signals(self, reader="owner"):
        health = self.store.view(reader, "health", {})
        self.assertNotIn("error", health, health)
        return {a["actor_id"]: a["lane_busy"] for a in health["agents"] if "lane_busy" in a}

    def test_only_new_own_refusals_replace_the_signal_even_with_empty_next(self):
        self.assertEqual(self.section("next"), [])
        original = self.take("first-busy")
        self.rejected(self.store.command("agent-a", original), "LANE_BUSY")
        self.assertEqual(self.signals(), {})
        topics = self.sql("SELECT id FROM topics")
        with mock.patch.object(self.store, "_next_startable", side_effect=AssertionError("read Next")):
            first = self.store.command("agent-b", original)
        self.rejected(first, "LANE_BUSY")
        self.assertTrue(first["recorded"])
        self.assertEqual(self.sql("SELECT id FROM topics"), topics)
        self.assertEqual(self.signals("outsider"), {})
        for operation in ("first-busy", "second-busy"):
            if operation == "second-busy":
                self.rejected(self.store.command("agent-b", self.take(operation)), "LANE_BUSY")
            ((when,),) = self.sql("SELECT recorded_ms FROM operations WHERE actor_id='agent-b' AND id=?", (operation,))
            expected = {"agent-b": {"workspace_id": "w1", "lane": "agent-b",
                                    "operation_id": operation, "recorded_ms": when}}
            self.assertEqual(self.signals("agent-a"), expected)
            self.store = Store(self.path, "test-instance", expected_binding=self.binding)
            self.assertEqual(self.store.command("agent-b", original), first)
            self.assertEqual(self.signals("agent-b"), expected)
        self.assertEqual(self.sql("SELECT count(*) FROM metadata WHERE key GLOB 'lane_busy.v1:*'"), [(1,)])

    def test_independent_lanes_clear_on_take_and_direct_assignment_only_after_commit(self):
        self.committed(self.assign("agent-a", "second"))
        for lane in ("agent-a", "agent-b"):
            self.rejected(self.store.command(lane, self.take("same-op", lane)), "LANE_BUSY")
        before = self.signals()
        self.assertEqual(set(before), {"agent-a", "agent-b"})
        self.rejected(self.assign("agent-a", "rollback", forecasts=[{}]), "INVALID_ARGUMENT")
        self.assertEqual(self.signals(), before)
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "review", "left_outcome": "passed"},
                                    {"piece_id": self.first["piece_id"]}))
        number = self.add("Next item", size="small")
        self.committed(self.store.command("agent-b", self.take("new-take", number=number)))
        self.assertEqual(self.signals(), {"agent-a": before["agent-a"]})
        self.rejected(self.store.command("agent-b", self.take("same-op")), "LANE_BUSY")
        self.assertEqual(self.signals(), {"agent-a": before["agent-a"]})
        self.committed(self.assign("agent-a", "direct"))
        self.assertEqual(self.signals(), {})

    def test_clock_binding_clears_an_existing_refusal(self):
        self.rejected(self.store.command("agent-b", self.take("blocked")), "LANE_BUSY")
        before = self.signals()
        self.assertIn("agent-b", before)
        # Changing the class of work on the existing piece is not a new assignment.
        self.committed(self.command("pipeline.clock_record", {
            "kind": "lane", "lane": "agent-b", "work_class": "page", "source": self.source,
        }, {"piece_id": self.first["piece_id"]}, {"clock_revision": self.first["clock_revision"]}))
        self.assertEqual(self.signals(), before)
        other = self.committed(self.assign("agent-a", "transfer"))
        self.committed(self.command("pipeline.clock_record", {
            "kind": "lane", "lane": "agent-b", "work_class": "core", "source": self.source,
        }, {"piece_id": other["piece_id"]}, {"clock_revision": other["clock_revision"]}))
        self.assertEqual(self.signals(), {})

    def test_another_outcome_cannot_clear_or_replace_the_release_signal(self):
        self.rejected(self.store.command("agent-b", self.take("release-busy")), "LANE_BUSY")
        before = self.signals()
        self.assertIn("agent-b", before)
        other = {"workspace_id": "w2"}
        self.committed(self.command("workspace.create", {
            "id": "w2", "title": "Separate work", "team": ["agent-b"], "coordinator": "agent-b",
        }))
        self.committed(self.command("pipeline.configure", {"enabled": True}, other, {"pipeline_revision": 0}))
        version = self.store.view("owner", "pipeline", other)["pipeline"]["version"]
        self.committed(self.command("pipeline.stages_set", {"stages": [{"stage_id": "build", "name": "Build"}]},
                                    other, {"pipeline_revision": version}))
        item = self.committed(self.command("pipeline.item_add", {
            "title": "Separate item", "size": "small", "section": "next", "sources": [{"note": "Test"}],
        }, other))
        self.committed(self.store.command("agent-b", self.take("other-take", number=item["number"], workspace="w2")))
        self.assertEqual(self.signals(), before)
        self.rejected(self.store.command("agent-b", self.take("other-busy", workspace="w2")), "LANE_BUSY")
        self.assertEqual(self.signals(), before)
