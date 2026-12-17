from __future__ import annotations

import sqlite3
from unittest.mock import patch

from aim_next import media_removal
from aim_next.file_tags import FILE_TAG_UP
from aim_next.migrations import MigrationError, STEPS, migrate
from aim_next.store import SCHEMA_VERSION
from reader_fixture import ReaderCase
import test_media
from test_topic_images import TopicImagesCase


BEFORE, AFTER = next(step[:2] for step in STEPS if step[2] is FILE_TAG_UP)


class FileTagsCase(ReaderCase):
    begin = test_media.MediaCase.begin
    publish = test_media.MediaCase.publish
    ready = test_media.MediaCase.ready
    ready_image = TopicImagesCase.ready

    def carrier(self, topic="t1", media="media-one", **args):
        return self.committed(self.command("message.post", dict(body="File carrier",
            attachments=[{"id": media}], **args), target={"topic_id": topic}))["message_id"]

    def other_topic(self):
        self.committed(self.command("opening.save", {
            "workspace_id": "w1", "topic_id": "second", "title": "Another", "participants": [],
            "body": "", "attachments": [],
        }, target={"opening_id": "open-second"}, expected={"opening_revision": 0}))
        self.committed(self.command("opening.publish", target={"opening_id": "open-second"},
                                    expected={"opening_revision": 1}))

    def tag(self, topic="t1", revision=0, actor="owner", *, applied=True, name="Keep", media="media-one"):
        return self.command("stack.tag", {"name": name, "applied": applied}, {"media_id": media, "topic_id": topic},
                            {"tag_revision": revision}, actor=actor)

    def assignments(self):
        return self.sql("SELECT actor_id,file_topic_id,state,revision FROM resource_tags ORDER BY actor_id,file_topic_id")

    def panel_count(self, topic="t1", actor="owner"):
        panel = self.store.view(actor, "dossier_topic_tags", {"topic_id": topic})
        self.assertNotIn("error", panel, panel)
        return {row["key"]: row["count"] for row in panel["items"]}

    def picker(self, topic="t1", actor="owner", *, media="media-one", prefix="keep"):
        return self.store.view(actor, "dossier_tag_names",
                               dict(workspace_id="w1", topic_id=topic, media_id=media, prefix=prefix))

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

    def test_picker_includes_all_applied_marks_for_one_reader_and_file(self):
        self.ready_image("media-one", "one.png")
        self.carrier()
        self.committed(self.tag(name="Keep"))
        self.committed(self.tag(name="North shore"))
        self.committed(self.tag(name="Temporary"))
        self.committed(self.tag(name="Temporary", revision=1, applied=False))
        args = dict(workspace_id="w1", topic_id="t1", media_id="media-one", include_applied=True)
        exact = self.store.view("owner", "dossier_tag_names", args)
        self.assertEqual(exact["workspace_id"], "w1")
        self.assertEqual(exact["applied_tags"], [
            dict(key="keep", name="Keep", tag_revision=1),
            dict(key="north shore", name="North shore", tag_revision=1),
        ])
        self.participation("other-reader", True)
        self.assertEqual(self.store.view("other-reader", "dossier_tag_names", args)["applied_tags"], [])
        self.assertEqual(self.store.view("agent-a", "dossier_tag_names", args)["error"]["code"], "FORBIDDEN")
        for invalid in (dict(args, media_id="other-media"), dict(args, workspace_id="wrong"),
                        dict(args, prefix="keep"), dict(args, include_applied=1)):
            self.assertIn("error", self.store.view("owner", "dossier_tag_names", invalid))

    def test_two_carriers_share_one_tag_and_tile_even_in_trash(self):
        self.ready_image("media-one", "one.png")
        first, second = self.carrier(), self.carrier()
        self.committed(self.tag())
        self.assertFalse(self.committed(self.tag(revision=1))["changed"])
        images = self.store.view("owner", "topic_images", {"topic_id": "t1"})
        self.assertEqual([item["source_ref"]["id"] for item in images["items"]], [second])
        self.committed(self.command("message.unsend", target={"message_id": first}))
        self.committed(self.command("stack.trash", {"trashed": True}, {"message_id": second}, {"trash_revision": 0}))
        self.assertEqual(self.assignments(), [("owner", "t1", "applied", 1)])
        self.assertEqual(self.panel_count(), {"keep": 1})
        self.assertEqual(self.picker()["exact"]["shown_count"], 1)
        suggested = self.store.view("owner", "search", {"topic_id": "t1", "query": "keep"})
        self.assertNotIn("error", suggested, suggested)
        self.assertNotIn("tag_suggestion", suggested)
        images = self.store.view("owner", "topic_images", {"topic_id": "t1"})
        self.assertEqual([item["source_ref"]["id"] for item in images["items"]], [second])
        self.committed(self.command("message.unsend", target={"message_id": second}))
        self.assertEqual(self.assignments(), [("owner", "t1", "resting", 2)])
        self.assertEqual(self.panel_count(), {})
        self.carrier()
        self.assertEqual(self.picker()["exact"]["tag_revision"], 3)
        self.rejected(self.tag(revision=2, applied=False), "REVISION_CONFLICT")
        self.committed(self.tag(revision=3, applied=False))
        self.assertEqual(self.picker()["exact"]["tag_revision"], 4)

    def test_operator_removal_settles_each_topic(self):
        self.ready()
        self.other_topic()
        self.carrier()
        self.carrier("second")
        self.committed(self.tag())
        self.committed(self.tag("second"))
        self.assertEqual(self.picker()["exact"]["shown_count"], 2)
        self.assertEqual(self.panel_count("second"), {"keep": 1})
        approved = media_removal.plan(self.store, "owner", {"media_ids": ["media-one"]})
        result = media_removal.remove(self.store, "owner", dict(approved, operation_id="remove-fixture"))
        self.assertEqual(result["media_ids"], ["media-one"])
        self.assertEqual(self.assignments(), [("owner", "second", "resting", 2), ("owner", "t1", "resting", 2)])
        self.assertEqual(self.panel_count(), {})
        self.assertEqual(self.panel_count("second"), {})
        self.rejected(self.tag(revision=2), "FORBIDDEN")

    def test_moving_a_reply_carrier_rests_only_its_original_topic(self):
        self.ready()
        self.other_topic()
        root = self.committed(self.command("message.post", {"body": "Dossier to move"}, {"topic_id": "t1"}))["message_id"]
        self.carrier(reply_to=root)
        self.committed(self.tag())
        self.committed(self.command("stack.move", {"topic_id": "second"}, {"message_id": root},
                                    {"source_topic_id": "t1", "move_revision": 0}))
        self.assertEqual(self.assignments(), [("owner", "t1", "resting", 2)])
        self.assertEqual(self.panel_count("second"), {})
        self.committed(self.tag("second"))
        self.carrier("second")
        self.assertEqual(self.assignments(), [("owner", "second", "applied", 1), ("owner", "t1", "resting", 2)])
        self.carrier()
        self.assertEqual(self.assignments(), [("owner", "second", "applied", 1), ("owner", "t1", "applied", 3)])
        self.assertEqual(self.picker()["exact"]["shown_count"], 2)

    def test_edit_hold_and_retraction_settle_without_hiding_original_message(self):
        self.ready()
        target = {"message_id": self.carrier()}
        self.committed(self.tag())
        self.committed(self.command("message.edit_open", {"holder": "fixture"}, target))
        self.assertEqual(self.assignments(), [("owner", "t1", "resting", 2)])
        self.assertEqual(len(self.source(dict(kind="message", id=target["message_id"]))["attachments"]), 1)
        self.committed(self.command("message.edit_close", {"holder": "fixture"}, target))
        self.assertEqual(self.assignments(), [("owner", "t1", "applied", 3)])
        self.committed(self.command("message.edit_open", {"holder": "fixture"}, target))
        self.committed(self.command("message.retract", target=target))
        self.assertEqual(self.assignments(), [("owner", "t1", "applied", 5)])

    def test_file_writer_fences_older_code_even_after_the_last_tag_is_cleared(self):
        self.ready()
        self.carrier()
        down = migrate(self.path, "test-instance", self.binding, BEFORE)
        self.assertEqual(down["schema_version"], BEFORE)
        self.rejected(self.tag(), "SCHEMA_MISMATCH")
        up = migrate(self.path, "test-instance", self.binding, AFTER)
        self.assertEqual(up["schema_version"], AFTER)
        self.assertEqual(self.sql("SELECT topic_id FROM message_file_carriers"), [("t1",)])
        self.assertEqual(migrate(self.path, "test-instance", self.binding, SCHEMA_VERSION)["schema_version"], SCHEMA_VERSION)
        self.committed(self.tag())
        self.committed(self.tag(revision=1, applied=False))
        with self.assertRaises(MigrationError) as blocked:
            migrate(self.path, "test-instance", self.binding, BEFORE)
        self.assertEqual(blocked.exception.code, "RECORDS_WOULD_BE_LOST")
        self.assertEqual(self.picker()["exact"]["tag_revision"], 2)

    def test_per_reader_access_and_private_changes(self):
        self.ready()
        self.ready("private-file")
        self.participation("other-reader", True)
        self.carrier()
        self.carrier(media="private-file", whisper=True, addressees=["agent-a"])
        self.committed(self.tag())
        self.committed(self.tag(actor="other-reader", name="Reader's own"))
        self.rejected(self.tag(actor="other-reader", media="private-file"), "FORBIDDEN")
        self.rejected(self.tag(actor="agent-a", media="private-file"), "FORBIDDEN")
        self.assertEqual(self.picker(actor="agent-a")["error"]["code"], "FORBIDDEN")
        self.assertEqual(self.panel_count(), {"keep": 1})
        self.assertEqual(self.panel_count(actor="other-reader"), {"reader's own": 1})
        picker = self.picker(actor="other-reader", prefix="reader")
        self.assertEqual([row["name"] for row in picker["items"]], ["Reader's own"])
        self.assertEqual(self.picker(actor="other-reader", media="private-file")["error"]["code"], "FORBIDDEN")
        self.participation("other-reader", False)
        self.assertEqual(self.assignments(), [("other-reader", "t1", "resting", 2), ("owner", "t1", "applied", 1)])
        self.participation("other-reader", True)
        self.assertEqual(self.assignments()[0], ("other-reader", "t1", "applied", 3))
        self.assertEqual(self.sql("SELECT scope_kind,scope_id FROM changes WHERE resource_kind='file_tags' ORDER BY seq"),
                         [("actor", "owner"), ("actor", "other-reader"), ("actor", "other-reader"),
                          ("actor", "other-reader")])
