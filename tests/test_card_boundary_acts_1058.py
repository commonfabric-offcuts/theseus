from __future__ import annotations

import json
from pathlib import Path
import unittest

from tools import mutant, release_check

ROOT = Path(__file__).resolve().parents[1]


class CardBoundaryActs(unittest.TestCase):
    """The two item396 protections reach current code independently of old ledger failures."""

    def setUp(self):
        acts = json.loads((ROOT / 'tests/acts.json').read_text())['acts']
        self.arrow, = [a for a in acts if a['item'] == 396 and a['act'].startswith('← at the very start')]
        self.next, = [a for a in acts if a['item'] == 396 and a['act'].startswith('⌘Return while a card')]

    def plan(self, act):
        return mutant.plan([(str(ROOT / name), old, new) for name, old, new in act['break']])

    def test_arrow_break_applies_to_current_owner(self):
        try:
            self.assertTrue(self.plan(self.arrow))
        except mutant.Refused as error:
            self.fail(str(error))

    def test_command_return_break_applies_to_current_owner(self):
        self.assertTrue(self.plan(self.next))

    def test_either_applied_break_keeps_the_other_independent(self):
        for act, other in [(self.arrow, self.next), (self.next, self.arrow)]:
            with self.subTest(act=act['act']):
                try:
                    changed = {path: after for path, _before, after in self.plan(act)}
                except mutant.Refused as error:
                    self.fail(str(error))
                for name, needle, _replacement in other['break']:
                    path = (ROOT / name).resolve()
                    self.assertEqual(changed.get(path, path.read_bytes()).decode().count(needle), 1)

    def test_each_break_names_its_own_running_node_check(self):
        running = release_check.node_units(ROOT)
        for act, path in [(self.arrow, 'tests/ui_card_boundaries_1058.test.mjs'),
                          (self.next, 'tests/ui_card_sheet_868.test.mjs')]:
            with self.subTest(act=act['act']):
                self.assertEqual(act['check'], {'node': path})
                self.assertIn(path, running)


if __name__ == '__main__':
    unittest.main()
