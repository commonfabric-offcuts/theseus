from __future__ import annotations

import io
import json
from pathlib import Path
from unittest.mock import patch

from aim_next import store
from aim_next.cli import main
from aim_next.profile import write_profile
import test_audit_handoff_544 as audit
import test_lane_step_aside_review_advance_887 as fixture
from test_queue_wake import BUILDER
from test_wake_contract import own_cases


@own_cases
class PipelineLanes(fixture.BlockedLaneStepAsideCase):
    def assert_lanes(self, expected, **options):
        for _ in range(2):
            page = self.store.view(BUILDER, "pipeline", dict(self.workspace, **options))
            self.assertEqual({p["id"]: (p["lane"], p["occupies_lane"]) for p in page["pieces"]}, expected)
            for item in page["items"]:
                piece = item["piece"]
                if piece is not None:
                    self.assertEqual((piece["lane"], piece["occupies_lane"]), expected[piece["id"]])
                    self.assertIs(type(piece["occupies_lane"]), bool)
        return page

    def test_cli_unbound_and_reassigned_clock(self):
        number = self.add_item("No assignment", section="now")
        self.topic("unbound", BUILDER)
        unbound = self.committed(self.command("pipeline.piece_start", {
            "numbers": [number], "topic_id": "unbound", "stage_id": "build", "size": "small",
        }, self.workspace))["piece_id"]
        self.assert_lanes({self.original: (BUILDER, True), unbound: (None, False)})
        profile = Path(self.temp.name).resolve() / "pipeline.json"
        write_profile(profile, str(self.path.resolve()), "test-instance", BUILDER, binding=self.binding)
        self.committed(self.command("pipeline.clock_record", {
            "kind": "lane", "lane": fixture.OTHER_LANE, "work_class": "core",
            "source": self.topic("transfer", fixture.OTHER_LANE),
        }, {"piece_id": self.original}, {"clock_revision": 1}))
        expected = {self.original: (fixture.OTHER_LANE, True), unbound: (None, False)}
        self.assert_lanes(expected)
        for _ in range(2):
            out, err = io.StringIO(), io.StringIO()
            result = main(["--profile", str(profile), "--json", "pipeline", self.workspace_id, "--section", "now"],
                          stdin=io.BytesIO(), stdout=out, stderr=err)
            self.assertEqual((result, err.getvalue()), (0, ""))
            page = json.loads(out.getvalue())
            for pieces in (page["pieces"], [item["piece"] for item in page["items"]]):
                self.assertEqual({p["id"]: (p["lane"], p["occupies_lane"]) for p in pieces}, expected)

    def test_builder_ask_refuses_take_then_external_wait_releases_lane(self):
        ready = self.add_next("Independent work")
        source = self.topic("independent", BUILDER)
        self.holding_ask(self.original, to=(BUILDER,), actor="owner", body="Check on this lane?")
        self.assert_lanes({self.original: (BUILDER, True)})
        busy = self.start(ready, BUILDER, "independent", actor=BUILDER, source=source, take=True)
        self.assertEqual(busy["error"]["code"], "LANE_BUSY")
        self.holding_ask(self.original)
        self.assert_lanes({self.original: (BUILDER, False)})
        new = self.committed(self.start(ready, BUILDER, "independent", actor=BUILDER, source=source, take=True))
        self.assert_lanes({self.original: (BUILDER, False), new["piece_id"]: (BUILDER, True)})

    def test_unmet_then_completed_need_and_frozen_build(self):
        dep = self.add_item("Prerequisite", section="later")
        self.edit_needs(self.next, [dep])
        self.assert_lanes({self.original: (BUILDER, False)})
        self.record(dep)
        self.assert_lanes({self.original: (BUILDER, True)})
        self.freeze(self.original)
        page = self.assert_lanes({self.original: (BUILDER, False)})
        self.assertEqual(page["pieces"][0]["stage"]["stage_id"], "build")
        self.review(self.original)
        self.assert_lanes({self.original: (BUILDER, False)})

    def test_closed_topic_keeps_its_assignment(self):
        for change, occupies in (({"archived": True}, False), ({"archived": False}, True),
                                 ({"state": "done"}, False), ({"state": "active"}, True)):
            self._update_topic("first-build", change)
            self.assert_lanes({self.original: (BUILDER, occupies)})

    def test_combined_release_does_not_inherit_source_lane(self):
        self.review(self.original)
        self.committed(self.command("pipeline.combine", {
            "piece_ids": [self.original], "topic_id": "first-build",
        }, self.workspace))
        for _ in range(2):
            page = self.store.view(BUILDER, "pipeline", self.workspace)
            self.assertEqual(page["pieces"], [])
            for piece in (page["release_piece"], page["items"][0]["piece"]):
                self.assertEqual((piece["kind"], piece["lane"], piece["occupies_lane"]), ("release", None, False))

    def test_newest_eligible_entry_wins_even_on_a_different_page(self):
        number = self.add_item("Same lane", section="now")
        later = self.committed(self.start(number, BUILDER, "also-building"))["piece_id"]
        expected = {self.original: (BUILDER, False), later: (BUILDER, True)}
        first = self.assert_lanes(expected, limit=1)
        second = self.assert_lanes(expected, limit=1, cursor=first["next_cursor"])
        self.assertNotEqual(first["items"][0]["number"], second["items"][0]["number"])
        busy = self.start(self.add_next("First in line"), BUILDER, "try-taking", actor=BUILDER, take=True)
        self.assertEqual(busy["error"]["code"], "LANE_BUSY")
        self.assertIn(later, busy["error"]["message"])
        self.freeze(later)
        self.assert_lanes({self.original: (BUILDER, True), later: (BUILDER, False)})

    def test_now_page_batches_clock_reads_and_reuses_member_needs(self):
        first = self.add_item("First", section="now")
        second = self.add_item("Second", section="now", needs=[first])
        pair = self.committed(self.command("pipeline.piece_start", {
            "numbers": [first, second], "topic_id": "pair", "stage_id": "build", "size": "small",
            "clock": {"lane": fixture.OTHER_LANE, "work_class": "core",
                      "source": self.topic("pair", fixture.OTHER_LANE), "forecasts": []},
        }, self.workspace))["piece_id"]
        statements = []
        connect = store._connect

        def trace(*args, **kwargs):
            db, settings = connect(*args, **kwargs)
            db.set_trace_callback(statements.append)
            return db, settings

        with patch.object(store, "_connect", side_effect=trace):
            self.assert_lanes({self.original: (BUILDER, True), pair: (fixture.OTHER_LANE, True)}, limit=1)
        clocks = [q for q in statements if "piece_clock.v1:" in q]
        self.assertEqual(len(clocks), 2, clocks)
        self.assertFalse(any("SELECT needs FROM pipeline_items" in q for q in statements))
        self.assertFalse(any(q.startswith(("INSERT ", "UPDATE ", "DELETE ")) for q in statements))

    def test_shared_external_prerequisite_checked_once_per_page(self):
        dep = self.add_item("Shared prerequisite", section="later")
        self.edit_needs(self.next, [dep])
        other = self.add_item("Other lane", section="now")
        second = self.committed(self.start(other, fixture.OTHER_LANE, "other"))["piece_id"]
        self.edit_needs(other, [dep])
        for shipped in (False, True):
            if shipped:
                self.record(dep)
            with patch.object(self.store, "_prerequisite_finished",
                              wraps=self.store._prerequisite_finished) as finished:
                self.assert_lanes({self.original: (BUILDER, shipped), second: (fixture.OTHER_LANE, shipped)}, limit=1)
            # Two independent page reads, with two lanes needing the same number each time.
            self.assertEqual([call.args[2] for call in finished.call_args_list], [dep, dep])


@own_cases
class ApprovedPrerequisite(audit.AuditHandoffCase):
    def test_stacked_lane_follows_approval_of_the_exact_source(self):
        self.freeze()
        self.handoff()
        self.tick(audit.HANDOFF_MS)
        self.post(f"(codex) ship item {self.number}, round 1 at {audit.HEAD}", topic=self.topic, actor="agent-b")
        self.build_topic("on-approved")
        source = self.post("Use this approved base.", topic="on-approved")
        child = self.add("Dependent work", needs=[self.number])
        claim = self.committed(self.command("pipeline.piece_start", {
            "numbers": [child], "topic_id": "on-approved", "stage_id": "build", "take_next": True,
            "clock": {"lane": "agent-a", "work_class": "core", "forecasts": [],
                      "source": {"kind": "message", "id": source, "revision": 1}},
        }, audit.WORKSPACE, actor="agent-a"))

        def check(occupies):
            for _ in range(2):
                page = self.store.view("owner", "pipeline", audit.WORKSPACE)
                piece = next(p for p in page["pieces"] if p["id"] == claim["piece_id"])
                self.assertEqual(piece["build_base"]["waiting_for_live"], [self.number])
                self.assertIs(piece["occupies_lane"], occupies)

        check(True)
        self.committed(self.command("pipeline.stage_enter", {
            "stage_id": "review", "round": 2, "left_outcome": "sent back",
        }, {"piece_id": self.piece}, actor="agent-a"))
        check(False)
        self.post(f"(codex) ship item {self.number}, round 2 at {audit.HEAD}", topic=self.topic, actor="agent-b")
        check(True)
