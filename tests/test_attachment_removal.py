from __future__ import annotations

from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
from unittest import mock

from aim_next.backup import backup, inspect
from aim_next import media_removal
from aim_next.authority import AuthorityError
from aim_next.contract import Refusal
from aim_next.migrations import MigrationError, STEPS, migrate
from aim_next.profile import write_profile
from reader_fixture import ReaderCase
from tests.historical_fixture import untimed_operation_fixture


class AttachmentRemovalCase(ReaderCase):
    def begin_file(self, media_id, name, content_type, data):
        publish_id = "publish-" + media_id
        self.committed(self.command("media.begin", {
            "name": name, "content_type": content_type, "size_bytes": len(data),
            "sha256": sha256(data).hexdigest(), "publish_operation_id": publish_id,
        }, target={"media_id": media_id}, expected={"media_revision": 0}, actor="agent-a"))
        return self.envelope("media.publish", {"media_id": media_id}, {},
                             {"media_revision": 1}, op=publish_id)

    def ready_file(self, media_id="review-file", name="review.txt", content_type="text/plain", data=b"review notes"):
        publish = self.begin_file(media_id, name, content_type, data)
        self.committed(self.store.publish_media("agent-a", publish, BytesIO(data)))
        return self.committed(self.command("message.post", {
            "body": "Synthetic attachment", "attachments": [{"id": media_id}],
        }, target={"topic_id": "t1"}, actor="agent-a"))["message_id"]

    def removal_step(self):
        return next(step[:2] for step in STEPS if step[2] is media_removal.REMOVAL_UP)

    def migrate_to(self, schema):
        return migrate(self.path, "test-instance", self.binding, schema)

    def blob(self, media_id="review-file"):
        key = self.sql("SELECT blob_key FROM media_intents WHERE id=?", (media_id,))[0][0]
        return Path(str(self.path) + ".media") / key

    def mark_removed(self):
        with sqlite3.connect(str(self.path)) as db:
            db.execute("INSERT INTO attachment_removals VALUES (?, ?, ?, ?)",
                       ("review-file", "owner", 1234, "remove-review-file"))

    def plan(self, ids, actor="owner"):
        return media_removal.plan(self.store, actor, {"media_ids": ids})

    def apply_removal(self, approved, actor="owner"):
        return media_removal.remove(self.store, actor, approved)

    def test_operator_removes_exact_list_and_replays_without_touching_other_files(self):
        message = self.ready_file()
        self.ready_file("other-file")
        approved = dict(self.plan(["review-file"]), operation_id="remove-review-file")
        self.assertEqual(approved["affected_outcomes"], ["w1"])
        self.assertTrue(self.blob().exists())
        removed = self.apply_removal(approved)
        self.assertEqual(removed["media_ids"], ["review-file"])
        self.assertEqual(self.apply_removal(approved), removed)
        self.assertFalse(self.blob().exists())
        self.assertTrue(self.blob("other-file").exists())
        self.assertEqual(self.source({"kind": "message", "id": message})["attachments"][0]
                         ["removal"]["by"], "owner")
        with self.assertRaises(Refusal) as reused:
            self.apply_removal(dict(approved, media_ids=["other-file"]))
        self.assertEqual(reused.exception.code, "OPERATION_PAYLOAD_MISMATCH")
        self.assertTrue(self.blob("other-file").exists())

    def test_delayed_upload_retry_cannot_recreate_a_removed_blob(self):
        data = b"review notes"
        publish = self.begin_file("review-file", "review.txt", "text/plain", data)
        original = self.store._stage_media_bytes

        def publish_and_remove_while_retry_is_paused(row, stream):
            with mock.patch.object(self.store, "_stage_media_bytes", original):
                receipt = self.store.publish_media("agent-a", publish, BytesIO(data))
            self.committed(receipt)
            self.committed(self.command("message.post", {
                "body": "Synthetic attachment", "attachments": [{"id": "review-file"}],
            }, target={"topic_id": "t1"}, actor="agent-a"))
            approved = dict(self.plan(["review-file"]), operation_id="remove-review-file")
            self.apply_removal(approved)
            self.assertFalse(self.blob().exists())
            return original(row, stream)

        with mock.patch.object(self.store, "_stage_media_bytes", side_effect=publish_and_remove_while_retry_is_paused):
            replay = self.store.publish_media("agent-a", publish, BytesIO(data))
        self.committed(replay)
        self.assertEqual(replay, self.store.view("agent-a", "operation", {"operation_id": publish["operation_id"]}))
        self.assertEqual(list(self.blob().parent.iterdir()), [])

    def test_upload_retries_its_original_operation_when_removal_holds_the_blob_lock(self):
        data = b"review notes"
        publish = self.begin_file("review-file", "review.txt", "text/plain", data)
        with media_removal.blob_lock(self.store._authority, exclusive=True):
            busy = self.store.publish_media("agent-a", publish, BytesIO(data))
        self.assertEqual(busy["status"], "retryable")
        self.assertEqual(busy["error"]["code"], "MEDIA_BUSY")
        self.assertFalse(busy["recorded"])
        self.assertFalse(self.blob().exists())
        self.committed(self.store.publish_media("agent-a", publish, BytesIO(data)))
        self.assertEqual(self.blob().read_bytes(), data)

    def test_unlisted_outcome_and_excluded_file_refuse_without_marking_the_batch(self):
        self.ready_file()
        self.ready_file("protected-file", name="review.txt", content_type="application/pdf")
        approved = dict(self.plan(["review-file"]), operation_id="remove-review-file")
        with self.assertRaises(Refusal) as scope:
            self.apply_removal(dict(approved, affected_outcomes=["w9"]))
        self.assertEqual(scope.exception.code, "ATTACHMENT_SCOPE_CHANGED")
        with self.assertRaises(Refusal) as protected:
            self.apply_removal(dict(approved, media_ids=["review-file", "protected-file"]))
        self.assertEqual(protected.exception.code, "ATTACHMENT_INELIGIBLE")
        self.assertEqual(self.sql("SELECT media_id FROM attachment_removals"), [])
        self.assertTrue(self.blob().exists())
        self.assertTrue(self.blob("protected-file").exists())

    def test_retry_finishes_an_interrupted_batch_from_its_recorded_ids(self):
        self.ready_file()
        self.ready_file("second-file")
        self.ready_file("untouched-file")
        approved = dict(self.plan(["review-file", "second-file"]), operation_id="remove-review-files")
        unlink = media_removal._unlink

        def stop_after_first(root_fd, rows):
            unlink(root_fd, rows[:1])
            raise OSError("fixture interrupted cleanup")

        with mock.patch.object(media_removal, "_unlink", side_effect=stop_after_first):
            with self.assertRaises(AuthorityError) as pending:
                self.apply_removal(approved)
        self.assertEqual(pending.exception.code, "MEDIA_CLEANUP_PENDING")
        self.assertTrue(pending.exception.retryable)
        self.assertEqual(self.sql("SELECT count(*) FROM attachment_removals"), [(2,)])
        self.assertFalse(self.blob().exists())
        self.assertTrue(self.blob("second-file").exists())
        replay = self.apply_removal(approved)
        self.assertEqual(replay["media_ids"], approved["media_ids"])
        self.assertFalse(self.blob("second-file").exists())
        self.assertTrue(self.blob("untouched-file").exists())
        operation = self.store.view("owner", "operation", {"operation_id": approved["operation_id"]})
        self.assertEqual(operation["result"], replay)

    def test_file_with_an_ineligible_header_cannot_be_removed_as_text(self):
        self.ready_file(data=b"\n%PDF-1.7\nexample content\n")
        approved = dict(self.plan(["review-file"]), operation_id="remove-review-file")
        with self.assertRaises(Refusal) as protected:
            self.apply_removal(approved)
        self.assertEqual(protected.exception.code, "ATTACHMENT_INELIGIBLE")
        self.assertTrue(self.blob().exists())
        self.assertEqual(self.sql("SELECT media_id FROM attachment_removals"), [])

    def test_adding_an_attachment_to_another_outcome_invalidates_the_approval(self):
        self.ready_file()
        approved = dict(self.plan(["review-file"]), operation_id="remove-review-file")
        self.committed(self.command("workspace.create", {
            "id": "w2", "title": "Second outcome", "team": ["agent-a"],
        }))
        self.committed(self.memory(scope={"kind": "workspace", "id": "w2"},
                                  attachments=[{"id": "review-file"}]))
        with self.assertRaises(Refusal) as stale:
            self.apply_removal(approved)
        self.assertEqual(stale.exception.code, "ATTACHMENT_SCOPE_CHANGED")
        self.assertEqual(self.plan(["review-file"])["affected_outcomes"], ["w1", "w2"])
        self.assertTrue(self.blob().exists())

    def test_backup_lock_and_authority_refuse_before_any_file_or_record_changes(self):
        self.ready_file()
        approved = dict(self.plan(["review-file"]), operation_id="remove-review-file")
        with self.assertRaises(AuthorityError) as wrong:
            self.apply_removal(dict(approved, instance_id="other-instance"))
        self.assertEqual(wrong.exception.code, "BINDING_MISMATCH")
        with media_removal.blob_lock(self.store._authority):
            with self.assertRaises(AuthorityError) as busy:
                self.apply_removal(approved)
            self.assertTrue(busy.exception.retryable)
        self.assertEqual(self.sql("SELECT media_id FROM attachment_removals"), [])
        self.assertTrue(self.blob().exists())

    def test_local_operator_cli_plans_then_applies_and_blocks_reattaching(self):
        self.ready_file()
        path = self.path.resolve()
        profile = path.parent / "owner.json"
        write_profile(profile, str(path), "test-instance", "owner", binding=self.binding)
        record = path.parent / "selected.json"
        record.write_text(json.dumps({"media_ids": ["review-file"]}))
        executable = Path(__file__).resolve().parents[1] / "bin" / "aim-next-admin"
        command = [sys.executable, "-I", "-B", str(executable), "remove-attachments",
                   "--profile", str(profile), "--record", str(record)]
        planned = subprocess.run(command + ["--plan"], capture_output=True, text=True, check=True)
        self.assertTrue(self.blob().is_file())
        record.write_text(json.dumps(dict(json.loads(planned.stdout)["approval_record"],
                                          operation_id="operator-removal")))
        applied = subprocess.run(command, capture_output=True, text=True, check=True)
        self.assertEqual(json.loads(applied.stdout)["media_ids"], ["review-file"])
        self.assertFalse(self.blob().exists())
        refused = self.command("message.post", {"body": "Reattach", "attachments": [{"id": "review-file"}]},
                               target={"topic_id": "t1"}, actor="agent-a")
        self.rejected(refused, "MEDIA_REMOVED")

    def test_reversible_upgrade_preserves_message_and_attachment_records(self):
        message = self.ready_file()
        original_messages = self.sql("SELECT id,attachments FROM messages ORDER BY seq")
        original_columns = ("id,actor_id,revision,state,publish_operation_id,authority_id,authority_epoch,"
                            "name,content_type,size_bytes,sha256,blob_key,inline")
        media_rows = f"SELECT {original_columns} FROM media_intents"
        original_media = self.sql(media_rows)
        untimed_operation_fixture(self.path)
        before, after = self.removal_step()
        self.migrate_to(after)
        down = self.migrate_to(before)
        self.assertEqual((down["from_version"], down["schema_version"]), (after, before))
        up = self.migrate_to(after)
        self.assertEqual((up["from_version"], up["schema_version"]), (before, after))
        self.assertEqual(self.sql("SELECT id,attachments FROM messages ORDER BY seq"), original_messages)
        self.assertEqual(self.sql(media_rows), original_media)
        self.assertEqual(self.sql("PRAGMA foreign_key_check"), [])
        self.assertEqual(self.sql("SELECT * FROM attachment_removals"), [])
        self.assertEqual(self.sql("SELECT * FROM attachment_sources"), [("review-file", "message", message)])
        self.assertIn((message,), self.sql("SELECT id FROM messages"))

    def test_a_removed_attachment_keeps_its_description_without_access_to_bytes(self):
        message = self.ready_file()
        page = self.committed(self.memory(attachments=[{"id": "review-file"}]))["item_id"]
        self.mark_removed()
        expected = {"by": "owner", "at_ms": 1234}
        for ref in ({"kind": "message", "id": message},
                    {"kind": "memory", "id": page, "revision": 1}):
            with self.subTest(ref=ref):
                attachment, = self.source(ref)["attachments"]
                self.assertEqual(attachment["removal"], expected)
                self.assertEqual(attachment["name"], "review.txt")
                self.assertEqual(attachment["content_type"], "text/plain")
                self.assertEqual(attachment["size_bytes"], len(b"review notes"))
                with self.assertRaises(Refusal) as removed:
                    self.store.open_media("owner", {"media_id": "review-file", "source_ref": ref})
                self.assertEqual(removed.exception.code, "MEDIA_REMOVED")
        # Reads are refused even before the physical cleanup finishes.
        self.assertTrue(self.blob().is_file())

    def test_verified_backup_uses_the_snapshot_removal_records(self):
        self.ready_file()
        path = self.path.resolve()
        before = path.parent / "before-removal"
        old = backup(path, "test-instance", expected_binding=self.binding, bundle_path=str(before))
        self.assertEqual(len(inspect(str(before), expected_digest=old["bundle_digest"])["media"]), 1)
        self.mark_removed()
        self.blob().unlink()
        after = path.parent / "after-removal"
        result = backup(path, "test-instance", expected_binding=self.binding, bundle_path=str(after))
        self.assertEqual(inspect(str(after), expected_digest=result["bundle_digest"])["media"], [])
        with sqlite3.connect(str(after / "data.sqlite3")) as db:
            self.assertEqual(db.execute("SELECT media_id FROM attachment_removals").fetchall(), [("review-file",)])
        untimed_operation_fixture(self.path)
        with self.assertRaises(MigrationError) as occupied:
            self.migrate_to(self.removal_step()[0])
        self.assertEqual(occupied.exception.code, "RECORDS_WOULD_BE_LOST")

    def test_one_blob_can_be_attached_in_outcomes_owned_by_different_people(self):
        message = self.ready_file()
        self.committed(self.command("workspace.create", {
            "id": "w2", "title": "Other owner's outcome", "team": ["agent-a"],
        }, actor="other-reader"))
        page = self.committed(self.memory(scope={"kind": "workspace", "id": "w2"},
                                          attachments=[{"id": "review-file"}]))["item_id"]
        page_ref = {"kind": "memory", "id": page, "revision": 1}
        inaccessible = self.store.view("owner", "source", {"source_ref": page_ref})
        self.assertEqual(inaccessible["error"]["code"], "FORBIDDEN")
        self.assertEqual(self.source(page_ref, "other-reader")["attachments"][0]["id"], "review-file")
        with self.assertRaises(Refusal) as not_owned:
            self.plan(["review-file"])
        self.assertEqual(not_owned.exception.code, "FORBIDDEN")
        self.mark_removed()
        self.assertIn("removal", self.source({"kind": "message", "id": message})["attachments"][0])
        self.assertIn("removal", self.source(page_ref, "other-reader")["attachments"][0])
