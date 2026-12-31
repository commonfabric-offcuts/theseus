from __future__ import annotations

import sqlite3
from unittest.mock import patch

from aim_next import media_removal
from aim_next.file_tags import FILE_TAG_UP
from aim_next.migrations import MigrationError, STEPS, migrate
from aim_next.store import SCHEMA_VERSION
from reader_fixture import ReaderCase
from resource_fixture import FileCarriers
from legacy_assignments import resource


BEFORE, AFTER = next(step[:2] for step in STEPS if step[2] is FILE_TAG_UP)


class FileCarriersCase(FileCarriers, ReaderCase):
    def media_in(self, topic):
        page = self.store.view("owner", "topic_files", {"topic_id": topic})
        self.assertNotIn("error", page, page)
        ids = {item["attachment"]["id"] for item in page["items"]}
        self.assertEqual(page["total"], len(ids))
        return ids

    def files(self, actor="owner", **args):
        return self.store.view(actor, "topic_files", dict(topic_id="t1", **args))

    def test_untagged_files_page_through_old_messages_and_partial_carriers(self):
        ids = [f"file-{number:02d}" for number in range(28)]
        for media_id in ids:
            self.ready_image(media_id, "one.png")
        for start in range(0, len(ids), 4):
            self.committed(self.command("message.post", {
                "body": "Files", "attachments": [{"id": media_id} for media_id in ids[start:start + 4]],
            }, {"topic_id": "t1"}))
        with sqlite3.connect(self.path) as db:
            db.executemany(
                "INSERT INTO messages(id,topic_id,author_id,body,attachments,quotes,addressees,operation_id)"
                " VALUES (?,'t1','owner','Later words','[]','[]','[]',?)",
                [(f"filler-{number}", f"filler-op-{number}") for number in range(220)],
            )
        newest = self.carrier(media=ids[0])
        first = self.files(limit=5)
        self.assertEqual(first["total"], 28)
        self.assertEqual(first["items"][0]["source_ref"]["id"], newest)
        with self.store.open_media("owner", {
            "media_id": ids[0], "source_ref": first["items"][0]["source_ref"],
        }) as opened:
            self.assertEqual(opened.descriptor["name"], "one.png")
        found, cursor = first["items"], first["next_cursor"]
        self.assertEqual(cursor, found[-1]["cursor"])
        for _ in range(5):
            self.assertIsNotNone(cursor)
            page = self.files(limit=5, cursor=cursor)
            self.assertNotIn("total", page)
            found += page["items"]
            cursor = page["next_cursor"]
        self.assertIsNone(cursor)
        self.assertEqual([row["attachment"]["id"] for row in found], ids[:1] + ids[::-1])
        positions = [tuple(row["cursor"]) for row in found]
        self.assertEqual(positions, sorted(positions, reverse=True))
        self.assertEqual([position[1] for position in positions], [row["attachment"]["id"] for row in found])

    def test_untagged_files_use_empty_continuations_and_return_reposts_across_windows(self):
        self.ready_image("newest", "one.png")
        self.ready_image("older", "one.png")
        self.committed(self.command("message.post", {
            "body": "Earlier copies", "attachments": [{"id": "newest"}, {"id": "older"}],
        }, {"topic_id": "t1"}))
        for _ in range(3):
            self.committed(self.command("message.post", {"body": "No files"}, {"topic_id": "t1"}))
        self.carrier(media="newest")
        with patch("aim_next.file_tags.TOPIC_FILE_WINDOW", 2):
            first = self.files()
            self.assertNotIn("total", first)
            self.assertEqual(first["total_at_least"], 1)
            self.assertEqual([row["attachment"]["id"] for row in first["items"]], ["newest"])
            empty = self.files(cursor=first["next_cursor"])
            self.assertEqual(empty["items"], [])
            self.assertLess(empty["next_cursor"][0], first["next_cursor"][0])
            self.assertIsNone(empty["next_cursor"][1])
            last = self.files(cursor=empty["next_cursor"])
        self.assertEqual([row["attachment"]["id"] for row in last["items"]], ["older", "newest"])
        self.assertIsNone(last["next_cursor"])

    def test_untagged_file_counts_respect_whispers_holds_removals_and_topic_access(self):
        for media_id in ("public", "private", "held", "unsent"):
            self.ready_image(media_id, "one.png")
        self.ready("removed")
        public = self.carrier(media="public")
        self.carrier(media="private", whisper=True, addressees=["agent-a"])
        self.carrier(media="public", whisper=True, addressees=["agent-a"])
        held = self.carrier(media="held")
        self.committed(self.command("message.edit_open", {"holder": "fixture"}, {"message_id": held}))
        self.carrier(media="removed")
        approved = media_removal.plan(self.store, "owner", {"media_ids": ["removed"]})
        media_removal.remove(self.store, "owner", dict(approved, operation_id="remove-untagged"))
        unsent = self.carrier(media="unsent")
        self.committed(self.command("message.unsend", target={"message_id": unsent}))
        self.participation("other-reader", True)
        owner = self.files()
        self.assertEqual(owner["total"], 2)
        self.assertEqual({row["attachment"]["id"] for row in owner["items"]}, {"public", "private"})
        reader = self.files("other-reader")
        self.assertEqual(reader["total"], 1)
        self.assertEqual(reader["items"][0]["source_ref"]["id"], public)
        self.assertEqual(self.files("outsider")["error"]["code"], "FORBIDDEN")

    def test_an_unreadable_whisper_leaves_the_files_count_and_cursor_unchanged(self):
        self.participation("other-reader", True)
        self.ready_image("public", "one.png")
        self.ready_image("private", "one.png")
        self.carrier(media="public")

        def files_with_budget(budget):
            with patch("aim_next.file_tags.TOPIC_FILE_WINDOW", budget):
                return self.files("other-reader")

        before = {budget: files_with_budget(budget) for budget in (1, 2)}
        self.carrier(media="private", whisper=True, addressees=["agent-a"])
        self.assertEqual(before[2].get("total"), 1)
        self.assertIsNone(before[2]["next_cursor"])
        self.assertEqual(before[1].get("total_at_least"), 1)
        self.assertIsNotNone(before[1]["next_cursor"])
        for budget in before:
            with self.subTest(budget=budget):
                self.assertEqual(before[budget], files_with_budget(budget))

    def test_two_carriers_share_one_tile_even_in_trash(self):
        self.ready_image("media-one", "one.png")
        first, second = self.carrier(), self.carrier()
        resource(self.path, "file", "media-one")
        images = self.store.view("owner", "topic_images", {"topic_id": "t1"})
        self.assertEqual([item["source_ref"]["id"] for item in images["items"]], [second])
        self.committed(self.command("message.unsend", target={"message_id": first}))
        self.committed(self.command("stack.trash", {"trashed": True}, {"message_id": second}, {"trash_revision": 0}))
        self.assertEqual(self.media_in("t1"), {"media-one"})
        suggested = self.store.view("owner", "search", {"topic_id": "t1", "query": "keep"})
        self.assertNotIn("error", suggested, suggested)
        self.assertNotIn("tag_suggestion", suggested)
        images = self.store.view("owner", "topic_images", {"topic_id": "t1"})
        self.assertEqual([item["source_ref"]["id"] for item in images["items"]], [second])
        self.committed(self.command("message.unsend", target={"message_id": second}))
        self.assertEqual(self.media_in("t1"), set())
        self.carrier()
        self.assertEqual(self.media_in("t1"), {"media-one"})

    def test_operator_removal_settles_each_topic(self):
        self.ready()
        self.other_topic()
        self.carrier()
        self.carrier("second")
        resource(self.path, "file", "media-one")
        resource(self.path, "file", "media-one", topic="second")
        approved = media_removal.plan(self.store, "owner", {"media_ids": ["media-one"]})
        result = media_removal.remove(self.store, "owner", dict(approved, operation_id="remove-fixture"))
        self.assertEqual(result["media_ids"], ["media-one"])
        self.assertEqual(self.media_in("t1"), set())
        self.assertEqual(self.media_in("second"), set())

    def test_moving_a_reply_carrier_changes_which_topic_lists_the_file(self):
        self.ready()
        self.other_topic()
        root = self.committed(self.command("message.post", {"body": "Dossier to move"}, {"topic_id": "t1"}))["message_id"]
        self.carrier(reply_to=root)
        resource(self.path, "file", "media-one")
        self.committed(self.command("stack.move", {"topic_id": "second"}, {"message_id": root},
                                    {"source_topic_id": "t1", "move_revision": 0}))
        self.assertEqual(self.media_in("t1"), set())
        self.assertEqual(self.media_in("second"), {"media-one"})
        resource(self.path, "file", "media-one", topic="second")
        self.carrier("second")
        self.assertEqual(self.media_in("second"), {"media-one"})
        self.assertEqual(self.media_in("t1"), set())
        self.carrier()
        self.assertEqual(self.media_in("second"), {"media-one"})
        self.assertEqual(self.media_in("t1"), {"media-one"})

    def test_edit_hold_and_retraction_settle_without_hiding_original_message(self):
        self.ready()
        target = {"message_id": self.carrier()}
        resource(self.path, "file", "media-one")
        self.committed(self.command("message.edit_open", {"holder": "fixture"}, target))
        self.assertEqual(self.media_in("t1"), set())
        self.assertEqual(len(self.source(dict(kind="message", id=target["message_id"]))["attachments"]), 1)
        self.committed(self.command("message.edit_close", {"holder": "fixture"}, target))
        self.assertEqual(self.media_in("t1"), {"media-one"})
        self.committed(self.command("message.edit_open", {"holder": "fixture"}, target))
        self.committed(self.command("message.retract", target=target))
        self.assertEqual(self.media_in("t1"), {"media-one"})

    def test_file_writer_fences_older_code_even_after_the_last_tag_is_cleared(self):
        self.ready()
        self.carrier()
        down = migrate(self.path, "test-instance", self.binding, BEFORE)
        self.assertEqual(down["schema_version"], BEFORE)
        self.rejected(self.files(), "SCHEMA_MISMATCH")
        up = migrate(self.path, "test-instance", self.binding, AFTER)
        self.assertEqual(up["schema_version"], AFTER)
        self.assertEqual(self.sql("SELECT topic_id FROM message_file_carriers"), [("t1",)])
        self.assertEqual(migrate(self.path, "test-instance", self.binding, SCHEMA_VERSION)["schema_version"], SCHEMA_VERSION)
        resource(self.path, "file", "media-one", cleared=True)
        with self.assertRaises(MigrationError) as blocked:
            migrate(self.path, "test-instance", self.binding, BEFORE)
        self.assertEqual(blocked.exception.code, "RECORDS_WOULD_BE_LOST")
        self.assertEqual(self.sql("SELECT state,revision FROM resource_tags"), [("cleared", 2)])
        self.assertEqual(self.media_in("t1"), {"media-one"})

    def test_per_reader_access_and_private_changes(self):
        self.ready()
        self.ready("private-file")
        self.participation("other-reader", True)
        self.carrier()
        self.carrier(media="private-file", whisper=True, addressees=["agent-a"])
        resource(self.path, "file", "media-one")
        resource(self.path, "file", "media-one", actor="other-reader", name="Reader's own")
        other = self.files(actor="other-reader")
        self.assertEqual([row["attachment"]["id"] for row in other["items"]], ["media-one"])
        self.assertNotIn("tags", other["items"][0])
        self.participation("other-reader", False)
        self.rejected(self.files(actor="other-reader"), "FORBIDDEN")
        self.assertEqual(self.media_in("t1"), {"media-one", "private-file"})
        self.participation("other-reader", True)
        again = self.files(actor="other-reader")
        self.assertEqual([row["attachment"]["id"] for row in again["items"]], ["media-one"])
        self.assertEqual(self.sql("SELECT scope_kind,scope_id FROM changes WHERE resource_kind='file_tags' ORDER BY seq"),
                         [("actor", "other-reader"), ("actor", "other-reader")])
