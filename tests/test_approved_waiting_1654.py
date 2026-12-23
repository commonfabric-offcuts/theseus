from __future__ import annotations

"""Release admission reads all Wait pieces, even on a partial Now page."""
import unittest

import test_gauntlet_987 as gauntlet


class ApprovedWaitingCase(gauntlet.Freeze987):
    def approve(self, numbers, *, judged=False):
        piece = self.piece(numbers, topic=f"waiting-{numbers[0]}")
        files = ["tools/deploy.py"] if judged else ["aim_next/pipeline.py"]
        self.committed(self.freeze(piece, files))
        self.wait(piece)
        return piece

    def page(self):
        answer = self.store.view("owner", "pipeline", {"workspace_id": "w1", "limit": 1})
        self.assertNotIn("error", answer, answer)
        return answer

    def ship(self, number):
        self.store.record_release({"release": number, "commit": f"{number:040x}", "items": [number],
                                   "source": "backfill", "deployed_at": f"2026-11-06T05:28:{number:02d}-08:00"})

    def test_external_need_holds_the_whole_piece_until_release(self):
        self.committed(self.edit(3, needs=[1, 2]))
        fourth = self.add("Independent member", section="now", size="small")
        piece = self.approve([fourth, 3])
        for _ in range(2):
            page = self.page()
            self.assertEqual(page["facts"]["approved_waiting"], [])
            self.assertEqual(page["pieces"][0]["id"], piece)
            self.assertEqual(page["pieces"][0]["stage"]["stage_id"], "wait")
        self.ship(1)
        self.assertEqual(self.page()["facts"]["approved_waiting"], [])
        self.ship(2)
        self.assertEqual(self.page()["facts"]["approved_waiting"], [fourth, 3])

    def test_judged_source_stays_visible_while_ordinary_source_waits(self):
        for number in (2, 3):
            self.committed(self.edit(number, needs=[1]))
        # The judged window prevents later ordinary entries into Wait.
        self.approve([3])
        self.approve([2], judged=True)
        self.assertEqual(self.page()["facts"]["approved_waiting"], [2])

    def test_same_piece_need_does_not_hide_either_member(self):
        self.committed(self.edit(2, needs=[1]))
        self.approve([1, 2])
        self.assertEqual(self.page()["facts"]["approved_waiting"], [1, 2])

    def test_legacy_wait_piece_is_not_a_judged_source(self):
        self.committed(self.edit(2, needs=[1]))
        self.wait(self.piece([2]))
        self.assertEqual(self.page()["facts"]["approved_waiting"], [])
        self.ship(1)
        self.assertEqual(self.page()["facts"]["approved_waiting"], [2])


def load_tests(loader, tests, pattern):
    return unittest.TestSuite(ApprovedWaitingCase(name) for name in loader.getTestCaseNames(ApprovedWaitingCase)
                              if not name.startswith("test_987_"))
