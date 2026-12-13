from __future__ import annotations

from test_pipeline_steering import PipelineCase


class PipelineSlicesCase(PipelineCase):
    def setUp(self):
        super().setUp()
        self.committed(self.on(ships_in_releases=True))
        self.stages({"stage_id": "build", "name": "Build"})

    def record(self, number, *items):
        self.store.record_release({"release": number, "commit": f"{number:040x}", "items": list(items),
                                   "source": "backfill", "deployed_at": "2026-11-06T05:28:35-08:00"})

    def slices(self, parent, mode, *children):
        return self.edit(parent, slices={"mode": mode, "children": list(children)})

    def take(self, number):
        topic = "slice-build"
        self.build_topic(topic)
        message = self.post("Build the next eligible item.", topic=topic)
        return self.command("pipeline.piece_start", {
            "numbers": [number], "stage_id": "build", "topic_id": topic, "take_next": True,
            "clock": {"lane": "agent-a", "work_class": "core", "forecasts": [],
                      "source": {"kind": "message", "id": message, "revision": 1}},
        }, {"workspace_id": "w1"}, actor="owner")

    def test_umbrella_ships_and_unblocks_a_child_prerequisite(self):
        umbrella = self.add("Umbrella", section="later")
        child = self.add("Child slice", section="later")
        waiting = self.add("Wait for the slice", needs=[child], size="small")
        independent = self.add("Independent item", size="small")
        self.committed(self.slices(umbrella, "bundle", child))
        self.assertEqual(self.item(waiting)["needs"], [{"number": child, "shipped": False}])
        self.record(1, umbrella)
        self.assertEqual(self.item(waiting)["needs"], [{"number": child, "shipped": True}])
        self.assertIsNone(self.item(child)["shipped"])
        self.committed(self.take(waiting))
        self.assertEqual(self.section("next"), [independent])
        self.assertIsNone(self.item(independent)["shipped"])

    def test_tracking_item_closes_on_last_child_without_a_release_claim(self):
        tracker = self.add("Tracking parent", section="later")
        first = self.add("First slice", section="later")
        last = self.add("Last slice", section="later")
        bundle = self.add("Bundle covering the last slice", section="later")
        unrelated = self.add("Unrelated", section="later")
        self.committed(self.slices(tracker, "tracking", first, last))
        self.record(1, first)
        self.assertIn(tracker, self.section("later"))
        self.committed(self.slices(bundle, "bundle", last))
        self.record(2, bundle)
        self.assertNotIn(tracker, self.section("later"))
        self.assertEqual(self.item(tracker)["shipped"], {
            "note": "All tracked slices are complete", "settled_by_release": 2})
        self.assertEqual(self.section("later"), [last, unrelated])
        groups = self.store.view("owner", "pipeline", {"workspace_id": "w1", "section": "shipped"})["groups"]
        self.assertEqual([(group["record"], [item["number"] for item in group["items"]]) for group in groups],
                         [(2, [bundle]), (1, [first]), (None, [tracker])])

    def test_recording_existing_slices_works_and_rejects_cycles(self):
        parent = self.add("Shipped bundle", section="later")
        child = self.add("Slice", section="later")
        waiting = self.add("Later work", needs=[child])
        self.record(1, parent)
        self.committed(self.slices(parent, "bundle", child))
        self.rejected(self.slices(child, "tracking", parent), "INVALID_ARGUMENT")
        self.assertNotIn("slices", self.item(child))
        self.assertTrue(self.item(waiting)["needs"][0]["shipped"])
