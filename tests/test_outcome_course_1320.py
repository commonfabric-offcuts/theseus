from __future__ import annotations

from unittest.mock import patch

from aim_next.contract import LIMITS
import test_build_topics
import test_source_item_covers
from test_pipeline_steering import PipelineCase
from test_topic_pulse_1318 import steps, waiting


class OutcomeCourseCase(test_source_item_covers.Fixture):
    say = test_build_topics.BuildTopicsCase.say
    ship = test_source_item_covers.ShippedPreviewCase.ship

    def course(self, actor="owner", kind="topics"):
        result = self.store.view(actor, "outcome_pulse", {"workspace_id": "w1"})
        self.assertNotIn("error", result, result)
        self.assertEqual(result["course_kind"], kind)
        return result["course"], result["course_missing"]

    def test_pipeline_fills_from_next_in_display_order_without_sources_or_finished_items(self):
        self.cover(self.opening["id"], sections=steps("Topic fallback"))
        self.assertEqual(self.course(kind="pipeline"), ([], 0))
        self.add("Parked", section="later")
        done = self.file("Finished")
        self.committed(self.command("pipeline.piece_finish", {}, {"piece_id": self.start(done)}))
        now = self.file("Underway", self.opening["id"])
        upcoming = [self.add(f"Plan {i}", description="Not needed on the card") for i in range(6)]
        self.committed(self.move(upcoming[-1], above=upcoming[0]))
        self.assertEqual(self.section("now"), [now])
        expected = [{"number": now, "title": "Underway", "section": "now"}]
        expected += [dict(number=n, title=f"Plan {upcoming.index(n)}", section="next")
                     for n in self.section("next")[:4]]
        with patch.object(self.store, "_pipeline_context", side_effect=AssertionError("full pipeline")):
            for actor in ("owner", "agent-b"):
                self.assertEqual(self.course(actor, "pipeline"), (expected, 0))
        self.committed(self.on(enabled=False))
        self.assertEqual(self.course()[0][0]["next"], "Topic fallback")

    def test_pipeline_skips_direct_and_tracked_shipments_but_keeps_bundle_children(self):
        self.committed(self.on(ships_in_releases=True))
        tracker, child, bundle, last = [self.file(title) for title in ("Tracker", "Child", "Bundle", "Last")]
        self.committed(self.edit(tracker, slices={"mode": "tracking", "children": [child, last]}))
        self.committed(self.edit(bundle, slices={"mode": "bundle", "children": [last]}))
        self.ship(1, child)
        for release in (1, 2):
            if release == 2:
                self.ship(2, bundle)
            expected = self.section("now")
            with patch.object(self.store, "_shipped_numbers", side_effect=AssertionError("whole release log")):
                lines, missing = self.course(kind="pipeline")
            self.assertEqual([line["number"] for line in lines], expected)
            self.assertEqual(missing, 0)
        self.assertEqual(expected, [last])

    def test_one_line_per_open_topic_in_flat_order_within_the_topic_cap(self):
        self.committed(self.on(enabled=False))
        self.cover(self.opening["id"], sections=steps("Too far down"))
        for i in range(6):
            root = self.topic(f"t-{i}")["id"]
            self.cover(root, sections=steps(f"Step {i}"))
        self.topic("gap")
        for topic, fields in (("done", {"state": "done"}), ("old", {"archived": True})):
            self.cover(self.topic(topic)["id"], sections=steps("Do not show"))
            self.say(topic, **fields)
        self.post("Recent activity in the oldest topic")
        lines, missing = self.course()
        self.assertEqual([line["topic_id"] for line in lines], [f"t-{i}" for i in (5, 4, 3, 2, 1)])
        self.assertEqual([line["next"] for line in lines], [f"Step {i}" for i in (5, 4, 3, 2, 1)])
        self.assertEqual(missing, 1)
        with patch.dict(LIMITS, pulse_course_topics=2):
            self.assertEqual(self.course(), (lines[:1], 1))

    def test_private_wait_and_title_exposure_are_reader_specific(self):
        self.committed(self.on(enabled=False))
        self.cover(self.opening["id"], sections=steps("Public", "Review"))
        other = self.post("Recent alternative")
        self.cover(other, sections=steps("Check"))
        private = self.post("Secret", whisper=True, addressees=["agent-a"])
        self.cover(private, waiting=waiting("Go?"))
        held = self.post("Still editing")
        self.cover(held, waiting=waiting("Publish?"))
        self.committed(self.command("message.edit_open", {"holder": "desk"}, {"message_id": held}))
        lines, missing = self.course("agent-b")
        self.assertEqual(([line["root_id"] for line in lines], missing), ([other], 0))
        self.assertEqual(self.sql("SELECT message_id FROM message_exposures WHERE actor_id='agent-b'"), [(other,)])
        for actor in ("agent-b", "agent-a"):
            expected = self.store.view(actor, "topic_pulse", {"topic_id": "t1"})
            title = self.sql("SELECT title FROM topics WHERE id='t1'")[0][0]
            line = dict(expected["course"][0], topic_id="t1", topic_title=title)
            self.assertEqual(self.course(actor), ([line], expected["course_missing"]))
        self.assertEqual((line["root_id"], line["waits_on"], line["next"]), (private, "owner", "Go?"))
        self.participation("outsider", True)
        self.assertEqual(self.store.view("outsider", "outcome_pulse", {"workspace_id": "w1"})["error"]["code"],
                         "FORBIDDEN")

    def test_topic_window_counts_visible_messages_and_skips_unreadable_replies(self):
        self.committed(self.on(enabled=False))
        self.cover(self.opening["id"], sections=steps("Old step"))
        root = self.post("One root")
        self.post("Follow-up", reply_to=root)
        self.post("Whisper", whisper=True, addressees=["agent-a"])
        with patch.dict(LIMITS, pulse_course_messages=3):
            self.assertEqual(self.course("agent-b")[0][0]["next"], "Old step")
            self.assertEqual(self.course("agent-a"), ([], 2))
        with patch.dict(LIMITS, pulse_course_messages=2):
            self.assertEqual(self.course("agent-b"), ([], 1))

    def test_course_prioritizes_wait_over_later_step_and_observes_placement(self):
        self.committed(self.on(enabled=False))
        waiting_root = self.post("A choice")
        self.cover(waiting_root, waiting=waiting("Proceed?"))
        later = self.post("Another")
        self.cover(later, sections=steps("Draft", "Post"))
        self.assertEqual(self.course()[0][0]["next"], "Proceed?")
        self.committed(self.command("stack.trash", {"trashed": True}, {"message_id": waiting_root},
                                    {"trash_revision": 0}))
        self.assertEqual(self.course()[0][0]["next"], "Post")
        self.assertEqual(self.course("agent-b")[0][0]["next"], "Proceed?")

    def test_met_item_wait_yields_to_next_and_the_topic_course_stays_unchanged(self):
        root = self.post("A new plan")
        number = self.file("Check the plan", root)
        piece = self.start(number)
        self.cover(root, waiting=waiting(f"Wait for item:{number}."), sections=steps("Draft", "Publish"))
        self.committed(self.command("pipeline.piece_finish", {}, {"piece_id": piece}))
        self.committed(self.on(enabled=False))
        answer = self.store.view("owner", "topic_pulse", {"topic_id": "t1"})
        self.assertEqual(answer["course"][0]["next"], "Publish")
        self.assertEqual(self.course()[0], [dict(answer["course"][0], topic_id="t1", topic_title="Topic")])

    def test_queries_seek_in_list_order_even_with_single_outcome_statistics(self):
        from aim_next.outcome_pulse import COURSE_ITEMS, COURSE_TOPICS
        self.file("One item")
        self.sql("ANALYZE")
        args = {"workspace": "w1", "actor": "agent-b", "limit": 5, "chars": 1000,
                "ships": 1, "section": "now", "tracked": "[]"}
        for sql, index in ((COURSE_ITEMS, "pipeline_order"), (COURSE_TOPICS, "workspace_topic_order")):
            plan = [row[3] for row in self.sql("EXPLAIN QUERY PLAN " + sql, args)]
            self.assertTrue(any(index in row for row in plan), plan)
            self.assertFalse(any("TEMP B-TREE" in row for row in plan), plan)


class NoPipelineCase(PipelineCase):
    cover = test_source_item_covers.Fixture.cover
    shown = test_source_item_covers.Fixture.shown

    def test_only_this_outcomes_open_topics_contribute(self):
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Other", "team": ["agent-a"]}))
        foreign = test_build_topics.BuildTopicsCase.topic(self, "foreign", workspace_id="w2")
        self.cover(foreign["id"], sections=steps("Other outcome"))
        conversation = self.sql("SELECT id FROM topics WHERE workspace_id='w1' AND kind='conversation'")[0][0]
        message = self.post("Chat", topic=conversation, actor="owner")
        self.cover(message, sections=steps("Conversation only"))
        self.cover(self.opening["id"], sections=steps("Our step"))
        for actor in ("owner", "agent-b"):
            view = self.store.view(actor, "outcome_pulse", {"workspace_id": "w1"})
            self.assertEqual(view["course_kind"], "topics")
            self.assertEqual([line["next"] for line in view["course"]], ["Our step"])
            self.assertEqual(view["course_missing"], 0)
