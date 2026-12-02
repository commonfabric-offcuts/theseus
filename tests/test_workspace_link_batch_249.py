from __future__ import annotations

import unittest
from unittest.mock import patch

from aim_next.contract import LIMITS
import test_outcome_links_1021 as links


class WorkspaceLinkBatchCase(unittest.TestCase):
    setUp = links.OutcomeLinksCase.setUp
    command = links.OutcomeLinksCase.command
    sql = links.OutcomeLinksCase.sql
    workspace = links.OutcomeLinksCase.workspace
    saved = links.OutcomeLinksCase.saved
    read = links.OutcomeLinksCase.read

    def remove_links(self, *targets, op=None):
        return self.command("workspace.link_batch_remove", {"targets": [
            {"url": url, "revision": rev} for url, rev in targets
        ]}, {"workspace_id": "w1"}, op=op)

    def undo_links(self, operation_id):
        return self.command("workspace.link_batch_undo", {}, {"workspace_id": "w1", "operation_id": operation_id})

    def test_selected_links_deduplicate_and_undo_only_their_changes(self):
        self.workspace()
        kept, preview = "https://kept.example/", "https://preview.example/"
        self.assertEqual(self.saved(url=kept, title="Saved title")["status"], "committed")
        self.assertEqual(self.saved(url="https://old.example/", removed=True)["status"], "committed")
        receipt = self.remove_links((kept, 1), (preview, 0), ("HTTPS://Preview.EXAMPLE:443", 0),
                                    ("https://old.example/", 1), op="selected-links")
        self.assertEqual(receipt["status"], "committed", receipt)
        changes = receipt["result"]["changes"]
        self.assertEqual([(row["url"], row["revision"], row["created"]) for row in changes],
                         [(kept, 2, False), (preview, 1, True)])
        self.assertEqual(receipt["result"]["unchanged"], ["https://old.example/"])
        self.assertTrue(all(row["removed"] for row in self.read("agent-b")["items"]))
        self.assertEqual(self.undo_links("selected-links")["status"], "committed")
        rows = {row["url"]: row for row in self.read("agent-b")["items"]}
        self.assertNotIn(preview, rows)
        self.assertEqual((rows[kept]["title"], rows[kept]["removed"], rows[kept]["revision"]), ("Saved title", False, 3))
        self.assertTrue(rows["https://old.example/"]["removed"])
        self.assertEqual(self.undo_links("selected-links")["error"]["code"], "REVISION_CONFLICT")

    def test_selected_links_capacity_and_stale_revisions_refuse_whole_set(self):
        self.workspace()
        kept, first, second = "https://saved.example/", "https://one.example/", "https://two.example/"
        self.assertEqual(self.saved(url=kept)["status"], "committed")
        self.assertEqual(self.saved(url="https://old.example/", removed=True)["status"], "committed")
        with patch.dict(LIMITS, workspace_links=3):
            before = self.sql("SELECT * FROM workspace_links ORDER BY seq")
            refused = self.remove_links((kept, 1), (first, 0), (second, 0))
            self.assertEqual(refused["status"], "rejected", refused)
            self.assertEqual(refused["error"]["code"], "TOO_MANY_LINKS")
            self.assertEqual(self.sql("SELECT * FROM workspace_links ORDER BY seq"), before)
            self.assertEqual(self.remove_links((first, 0), (kept, 0))["error"]["code"], "REVISION_CONFLICT")
            self.assertEqual(self.sql("SELECT * FROM workspace_links ORDER BY seq"), before)
            self.assertEqual(self.remove_links((kept, 1), (first, 0), op="stale-links-undo")["status"], "committed")
        self.assertEqual(self.saved(url=kept, title="Revived elsewhere", revision=2)["status"], "committed")
        before = self.sql("SELECT * FROM workspace_links ORDER BY seq")
        self.assertEqual(self.undo_links("stale-links-undo")["error"]["code"], "REVISION_CONFLICT")
        self.assertEqual(self.sql("SELECT * FROM workspace_links ORDER BY seq"), before)

    def test_selected_links_refuse_in_a_closed_outcome(self):
        self.workspace()
        url = "https://preview.example/"
        self.assertEqual(self.remove_links((url, 0), op="before-outcome-closed")["status"], "committed")
        current = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        ended = self.command("outcome.end_set", {"state": "archived"}, {"workspace_id": "w1"}, {"workspace_revision": current})
        self.assertEqual(ended["status"], "committed", ended)
        self.assertEqual(self.remove_links(("https://later.example/", 0))["error"]["code"], "OUTCOME_ARCHIVED")
        self.assertEqual(self.undo_links("before-outcome-closed")["error"]["code"], "OUTCOME_ARCHIVED")
        self.assertEqual([row["url"] for row in self.read()["items"]], [url])

    def test_selected_links_limit_is_checked_before_writing(self):
        self.workspace()
        limit = LIMITS["dossier_batch_targets"]
        links = [(f"https://example.test/page/{number}", 0) for number in range(limit + 1)]
        self.assertEqual(self.remove_links(*links)["error"]["code"], "INVALID_ARGUMENT")
        self.assertEqual(self.read()["items"], [])
        receipt = self.remove_links(*links[:limit])
        self.assertEqual(receipt["status"], "committed", receipt)
        self.assertEqual(len(receipt["result"]["changes"]), limit)
