from __future__ import annotations

import json

from reader_fixture import ReaderCase


class DossierRailView(ReaderCase):
    def value(self, actor="owner"):
        return self.store.view(actor, "capabilities", {})["dossier_rail_view"]

    def save(self, view, revision, **kwargs):
        return self.command("dossier_rail_view.set", {"view": view},
                            expected={"rail_view_revision": revision}, **kwargs)

    def test_automatic_needs_no_row_and_choices_are_private(self):
        empty = {"view": "automatic", "revision": 0}
        self.assertEqual(self.value(), empty)
        self.assertNotIn("dossier_rail_view", self.store.view("agent-a", "capabilities", {}))
        self.assertEqual(self.committed(self.save("automatic", 0)), dict(empty, changed=False))
        sql = "SELECT value FROM metadata WHERE key='dossier-rail-view:owner'"
        self.assertEqual(self.sql(sql), [])
        for revision, view in enumerate(("calendar", "list", "automatic"), 1):
            saved = {"view": view, "revision": revision}
            self.assertEqual(self.committed(self.save(view, revision - 1)), dict(saved, changed=True))
            self.assertEqual(self.value(), saved)
            self.assertEqual(json.loads(self.sql(sql)[0][0]), saved)
            self.assertEqual(self.value("other-reader"), empty)

    def test_lost_receipt_replays_without_replacing_newer_choice(self):
        first = self.save("calendar", 0, op="first-rail-view")
        self.committed(first)
        self.assertFalse(self.committed(self.save("calendar", 1))["changed"])
        self.rejected(self.save("calendar", 0), "REVISION_CONFLICT")
        self.committed(self.save("list", 1))
        self.assertEqual(self.save("calendar", 0, op="first-rail-view"), first)
        self.assertEqual(self.value(), {"view": "list", "revision": 2})

    def test_only_the_reader_can_set_a_known_view_with_a_revision(self):
        self.rejected(self.save("list", 0, actor="agent-a"), "FORBIDDEN")
        self.rejected(self.save("list", 0, target={"topic_id": "t1"}), "INVALID_ARGUMENT")
        self.rejected(self.command("dossier_rail_view.set", {"view": "list"}), "INVALID_ARGUMENT")
        self.rejected(self.save("calendar", False), "INVALID_ARGUMENT")
        for args in ({}, {"view": "Calendar"}, {"view": ["list"]}, {"view": "list", "actor": "other-reader"}):
            self.rejected(self.command("dossier_rail_view.set", args, expected={"rail_view_revision": 0}),
                          "INVALID_ARGUMENT")
        self.assertEqual(self.value(), {"view": "automatic", "revision": 0})
