from __future__ import annotations

import unittest

from aim_next.release_options import release_options


def piece(number, *, waiting_on=None, approved=True, judged=False):
    return {"id": f"p-{number}", "items": [number], "titles": {str(number): f"Fix {number}"},
            "forecast": {"path": "judged" if judged else "ordinary", "waiting_on": waiting_on},
            "held": False, "approval": {"seq": number} if approved else None, "freeze": {"judged": judged}}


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
