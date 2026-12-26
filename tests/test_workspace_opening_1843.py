from __future__ import annotations

from unittest.mock import patch

from aim_next.contract import LIMITS
from reader_fixture import ReaderCase


class WorkspaceOpening(ReaderCase):
    def opening_view(self, actor="owner", **args):
        return self.store.view(actor, "workspace_opening", {"workspace_id": "w1", **args})

    def rename(self, title):
        revision = self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]["version"]
        self.committed(self.command("topic.update", {"title": title}, {"topic_id": "t1"}, {"topic_revision": revision}))

    def test_one_transaction_with_both_baselines_before_the_rows(self):
        calls = []
        for name in ("changes", "workspace", "workspace_topics"):
            method = "_view_" + name
            original = getattr(self.store, method)

            def observe(db, actor, args, name=name, original=original):
                self.assertTrue(db.in_transaction)
                calls.append((name, db, args))
                return original(db, actor, args)

            self.enter_patch(method, observe)
        answer = self.opening_view()
        self.assertNotIn("error", answer)
        self.assertEqual([row[0] for row in calls], ["changes", "changes", "workspace", "workspace_topics"])
        self.assertEqual(len({row[1] for row in calls}), 1)
        self.assertEqual(answer["header"], self.store.view("owner", "workspace", {"workspace_id": "w1"}))
        self.assertEqual(answer["topics"], self.store.view("owner", "workspace_topics", {
            "workspace_id": "w1", "build": False, "scope": "root", "order_scope": "level", "limit": 20}))
        for kind, identity in (("workspace", "w1"), ("actor", "owner")):
            self.assertEqual(answer[kind + "_changes"], self.store.view("owner", "changes", {
                "scope": {"kind": kind, "id": identity}}))

    def enter_patch(self, method, callback):
        replacement = patch.object(self.store, method, callback)
        replacement.start()
        self.addCleanup(replacement.stop)

    def test_renames_on_both_sides_and_actor_preferences_survive_the_opening(self):
        self.rename("Before the read")
        first = self.opening_view()
        self.assertEqual(first["topics"]["items"][0]["title"], "Before the read")
        self.rename("After the read")
        self.committed(self.command("outcome.color_set", {"color": "indigo"}, {"workspace_id": "w1"},
                                    {"color_revision": 0}))
        for kind, signal in (("workspace", "topic"), ("actor", "outcome_color")):
            cursor = first[kind + "_changes"]["checkpoint"]
            page = self.store.view("owner", "changes", {"scope": cursor["scope"], "cursor": cursor})
            self.assertIn(signal, [item["resource_kind"] for item in page["items"]])
        self.assertEqual(self.opening_view()["topics"]["items"][0]["title"], "After the read")

    def test_no_partial_rows_on_refusal_or_overflow(self):
        with patch.object(self.store, "_view_workspace_topics", side_effect=AssertionError("read forbidden rows")):
            refused = self.opening_view("outsider")
            self.assertEqual(refused["error"]["code"], "FORBIDDEN")
            self.assertEqual(set(refused), {"instance_id", "error"})
        for args in ({"actor_id": "owner"}, {"limit": 1}, {"cursor": "x"}, {"scope": "root"}):
            self.assertEqual(self.opening_view(**args)["error"]["code"], "INVALID_ARGUMENT")
        with patch.dict(LIMITS, summary_utf8_bytes=64):
            large = self.opening_view()
            self.assertEqual(large["error"]["code"], "VIEW_TOO_LARGE")
            self.assertEqual(set(large), {"instance_id", "error"})
