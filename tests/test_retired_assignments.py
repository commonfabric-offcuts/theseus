from __future__ import annotations

import json

import legacy_assignments
from reader_fixture import ReaderCase


class RetiredAssignments(ReaderCase):
    def snapshot(self):
        return [self.sql("SELECT * FROM " + table) for table in (
            "metadata", "operations", "changes", "sqlite_sequence", "target_tags", "tag_names", "resource_tags")]

    def test_old_tab_writes_are_final_and_leave_no_receipt(self):
        root = self.opening["id"]
        options = {"applied": True, "name": "Private label"}
        envelopes = [self.envelope("stack.tag", target, options, {"tag_revision": 0}) for target in (
            {"message_id": root}, {"topic_id": "t1", "page_id": "page"}, {"topic_id": "t1", "media_id": "file"},
            {"workspace_id": "w1", "link_seq": 1})]
        batch = self.envelope("stack.batch", {"topic_id": "t1"},
                              dict(options, act="stack.tag", targets=[{"message_id": root, "revision": 0}]))
        old = dict(batch, operation_id="old-batch")
        saved = legacy_assignments.receipt(self.path, old, dict(topic_id="t1", act="stack.tag", changes=[], changed=0))
        undo = self.envelope("stack.batch_undo", {"topic_id": "t1", "operation_id": "old-batch"}, {})
        before = self.snapshot()
        for _ in range(2):
            self.assertEqual(self.store.command("owner", old), saved)
            for envelope in [*envelopes, batch, undo]:
                response = self.store.command("owner", envelope)
                self.rejected(response, "UNKNOWN_COMMAND")
                self.assertFalse(response["recorded"])
                self.assertFalse(response["error"]["retryable"])
            self.assertEqual(self.snapshot(), before)

    def test_only_the_original_writer_and_payload_can_recover_the_receipt(self):
        root = self.opening["id"]
        name = "Private label"
        version = legacy_assignments.dossier(self.path, root, name)
        envelope = self.envelope("stack.tag", {"message_id": root}, {"applied": True, "name": name},
                                 {"tag_revision": 0})
        original = legacy_assignments.receipt(self.path, envelope, dict(message_id=root, name=name,
                                                                        acts_version=version, tag_revision=1))
        before = self.snapshot()
        self.assertEqual(self.store.command("owner", envelope), original)
        self.rejected(self.store.command("owner", dict(envelope, args=dict(envelope["args"], name="Other"))),
                      "OPERATION_PAYLOAD_MISMATCH")
        self.rejected(self.store.command("other-reader", envelope), "UNKNOWN_COMMAND")
        self.assertEqual(self.snapshot(), before)

    def test_personal_views_and_stale_selection_are_unavailable(self):
        for view in ("dossier_tag_names", "dossier_topic_tags", "dossier_tagged", "topic_open_dossiers_by_tag",
                     "dossier_archive_by_tag", "topic_files_by_tag", "topic_pages_by_tag", "topic_links_by_tag"):
            self.rejected(self.store.view("owner", view, {}), "UNKNOWN_VIEW")
        args = {"topic_id": "t1", "message_ids": [self.opening["id"]]}
        self.rejected(self.store.view("owner", "dossier_selection", dict(args, tag_name="Private")), "INVALID_ARGUMENT")
        selection = self.store.view("owner", "dossier_selection", args)
        self.assertEqual(selection["items"][0]["message_id"], self.opening["id"])
        self.assertNotIn("tag", json.dumps(selection))

    def test_last_legacy_act_still_advances_the_clock_without_exposing_names_or_rows(self):
        root = self.opening["id"]
        clock = legacy_assignments.dossier(self.path, root, "Private label")
        for args in ({}, {"message_ids": [root]}):
            result = self.store.view("owner", "message_acts", dict(args, topic_id="t1"))
            self.assertEqual(result["version"], clock)
            self.assertEqual(len(result["items"]), int(bool(args)))
            self.assertNotIn("Private label", json.dumps(result))
            self.assertNotIn('"tags"', json.dumps(result))
        for revision, trashed in enumerate((True, False)):
            self.committed(self.command("stack.trash", {"trashed": trashed}, {"message_id": root},
                                        {"trash_revision": revision}))
            trash = self.store.view("owner", "dossier_trash", {"topic_id": "t1"})
            self.assertEqual([r["message_id"] for r in trash["items"]], [root] if trashed else [])
            self.assertNotIn("Private label", json.dumps(trash))
            next_clock = self.store.view("owner", "message_acts", {"topic_id": "t1"})["version"]
            self.assertGreater(next_clock, clock)
            clock = next_clock
