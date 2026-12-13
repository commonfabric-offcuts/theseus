from __future__ import annotations

import unittest

from aim_next.release_options import MAX_GROUP_PIECES, group_source_matches, release_options


def piece(number, *, waiting_on=None, approved=True, judged=False):
    return {"id": f"p-{number}", "items": [number], "titles": {str(number): f"Fix {number}"},
            "forecast": {"path": "judged" if judged else "ordinary", "waiting_on": waiting_on},
            "held": False, "approval": {"seq": number} if approved else None, "freeze": {"judged": judged}}


def snap(number, *, comparison_sha="c" * 64, expires_ms=500000):
    return {"piece_id": f"p-{number}", "number": number, "entry": number,
            "observation": {"piece_revision": 1, "freeze_revision": 1, "approval": {"seq": number}, "release_count": 1},
            "frozen_head": f"{number:040x}", "carry": f"{number:040x}", "base": "a" * 40,
            "audit": {"message_id": f"m-{number}", "revision": 1},
            "comparison_expires_ms": expires_ms, "node_comparison_sha256": comparison_sha}


class ReleaseOptions(unittest.TestCase):
    def test_a_building_companion_does_not_delay_the_ready_fix(self):
        single = piece(7)
        building = piece(8, waiting_on="build", approved=False)
        rows = [{"release": {"ms": 60000}}, {"release": {"ms": 120000}}]
        options = release_options([single, building], None, rows, 1000)
        self.assertEqual(options["single"], {
            "items": [{"number": 7, "title": "Fix 7"}],
            "estimated_live_ms": 181000, "deploys_saved": 0, "blocker": None, "sources": [],
        })
        self.assertEqual(options["group"]["blocker"], "companion_approval")
        self.assertEqual(options["group"]["approval_pending_items"], [8])
        self.assertEqual([item["number"] for item in options["group"]["items"]], [7, 8])

    def test_a_second_approval_still_requires_combined_evidence(self):
        options = release_options([piece(7), piece(8, waiting_on="landing_slot")], None, [], 1000)
        self.assertEqual(options["group"]["blocker"], "combined_evidence")
        self.assertEqual(options["group"]["approval_pending_items"], [])
        self.assertEqual(options["group"]["deploys_saved"], 1)
        self.assertIsNone(options["group"]["estimated_live_ms"])
        self.assertIsNone(options["single"]["estimated_live_ms"])

    def test_a_judged_piece_does_not_join_an_ordinary_group(self):
        options = release_options([piece(7), piece(8, waiting_on="hosted_evidence", judged=True)], None, [], 1000)
        self.assertIsNone(options["group"])

    def test_no_offer_for_a_busy_slot_or_an_unready_first_piece(self):
        self.assertIsNone(release_options([piece(7)], {"id": "p-release"}, [], 1000))
        self.assertIsNone(release_options([piece(7, waiting_on="auditor", approved=False)], None, [], 1000))

    def test_a_verified_group_stays_shipped_when_another_release_takes_the_slot(self):
        record = {"revision": 3, "group": None, "selected": {"option": "group", "items": [7, 8]},
                  "transfer": {"piece_id": "p-shipped"}}
        options = release_options([], {"id": "p-next"}, [], 1000, record=record, shipped=True)
        self.assertEqual(options["selected"], {"option": "group", "items": [7, 8], "status": "shipped"})

    def test_up_to_eight_ordinary_pieces_batch_together_with_deploys_saved(self):
        work = [piece(1)] + [piece(n, waiting_on="local_comparison") for n in range(2, 11)]
        options = release_options(work, None, [], 1000)
        self.assertEqual(len(options["group"]["items"]), MAX_GROUP_PIECES)
        self.assertEqual([item["number"] for item in options["group"]["items"]], list(range(1, 9)))
        self.assertEqual(options["group"]["deploys_saved"], MAX_GROUP_PIECES - 1)
        self.assertEqual(options["group"]["blocker"], "combined_evidence")

    def test_optimistic_batch_surfaces_without_any_individual_node_comparison(self):
        work = [piece(n, waiting_on="local_comparison") for n in (10, 11, 12, 13)]
        options = release_options(work, None, [], 1000)
        self.assertIsNone(options["single"])
        self.assertEqual([item["number"] for item in options["group"]["items"]], [10, 11, 12, 13])
        self.assertEqual(options["group"]["deploys_saved"], 3)
        self.assertEqual(options["group"]["blocker"], "combined_evidence")
        self.assertEqual(options["group"]["approval_pending_items"], [])

    def test_optimistic_recorded_group_stays_ready_when_member_adds_individual_comparison_and_supports_bisect_subset(self):
        work = [piece(1), piece(2, waiting_on="local_comparison"), piece(3, waiting_on="local_comparison"),
                piece(4, waiting_on="local_comparison")]
        recorded_sources = [snap(n, comparison_sha=None, expires_ms=None) for n in (2, 3, 4)]
        # Later item 2 also gets an individual comparison with the exact same carry/audit/observation.
        current_group_sources = {
            "p-1": snap(1),
            "p-2": snap(2, comparison_sha="d" * 64, expires_ms=600000),
            "p-3": snap(3, comparison_sha=None, expires_ms=None),
            "p-4": snap(4, comparison_sha=None, expires_ms=None),
        }
        group = {"piece_ids": ["p-2", "p-3", "p-4"], "sources": recorded_sources,
                 "base_commit": "a" * 40, "candidate_commit": "f" * 40,
                 "comparison_sha256": "e" * 64, "fallback_at_ms": 500000}
        record = {"revision": 1, "group": group, "selected": None}
        options = release_options(work, None, [{"release": {"ms": 60000}}], 1000, record=record,
                                  sources={"p-1": snap(1)}, group_sources=current_group_sources, live_base="a" * 40)
        self.assertEqual(options["group_status"], "ready")
        self.assertEqual([item["number"] for item in options["group"]["items"]], [2, 3, 4])
        self.assertEqual(options["group"]["deploys_saved"], 2)
        self.assertIsNotNone(options["group"].get("token"))
        self.assertTrue(group_source_matches(recorded_sources[0], current_group_sources["p-2"]))
        # Any carry/audit change still invalidates immediately.
        mutated = dict(current_group_sources, **{"p-3": dict(current_group_sources["p-3"], carry="9" * 40)})
        stale = release_options(work, None, [], 1000, record=record, sources={"p-1": snap(1)},
                                group_sources=mutated, live_base="a" * 40)
        self.assertEqual(stale["group_status"], "source_changed")
        self.assertIsNone(stale["group"].get("token"))

    def test_building_piece_does_not_hijack_ready_ordinary_companions(self):
        work = [piece(1), piece(2, waiting_on="local_comparison"), piece(3, waiting_on="build", approved=False)]
        options = release_options(work, None, [], 1000)
        self.assertEqual([item["number"] for item in options["group"]["items"]], [1, 2])
        self.assertEqual(options["group"]["blocker"], "combined_evidence")
        self.assertEqual(options["group"]["approval_pending_items"], [])

    def test_audit_held_or_unverified_pieces_never_propose_an_optimistic_batch(self):
        held1 = dict(piece(1, waiting_on="auditor"), landing_offer={"status": "held", "reason": "an Audit hold"})
        held2 = dict(piece(2, waiting_on="auditor"), landing_offer={"status": "held", "reason": "an Audit hold"})
        self.assertIsNone(release_options([held1, held2], None, [], 1000))
        # When live Core supplies group_sources={}, pieces without verified carry/ship cannot propose a batch.
        uncarried = [piece(3, waiting_on="local_comparison"), piece(4, waiting_on="local_comparison")]
        self.assertIsNone(release_options(uncarried, None, [], 1000, group_sources={}))
