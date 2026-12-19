from __future__ import annotations

import json
import sqlite3
from unittest.mock import patch

from reader_fixture import ReaderCase
import test_topic_images as pictures


class ImageStarsCase(ReaderCase):
    ready = pictures.TopicImagesCase.ready
    post = pictures.TopicImagesCase.post

    def setUp(self):
        super().setUp()
        self.participation("other-reader", True)
        self.ready("picture", "one.png")
        self.ready("another", "one.gif", content_type="image/gif")
        self.message = self.post("Two", attachments=[{"id": "picture"}, {"id": "another"}])

    def star(self, mid=None, aid="picture", starred=True, revision=0, **options):
        return self.command("image.star", {"starred": starred}, expected={"star_revision": revision},
                            target={"topic_id": "t1", "message_id": mid or self.message, "attachment_id": aid}, **options)

    def read(self, actor="owner", **options):
        return self.store.view(actor, "image_stars", dict(topic_id="t1", **options))

    def test_reader_operation_and_revision_fences(self):
        saved = self.star(op="one")
        self.assertEqual(saved, self.star(op="one"))
        revision = self.committed(saved)["star_revision"]
        self.assertEqual(self.read("other-reader")["items"], [])
        ref = {"kind": "message", "id": self.message}
        self.assertFalse(self.source(ref, "other-reader")["image_stars"][0]["starred"])
        self.assertTrue(self.source(ref)["image_stars"][0]["starred"])
        self.committed(self.star(aid="another"))
        self.rejected(self.star(starred=False), "REVISION_CONFLICT")
        undo = self.committed(self.star(starred=False, revision=revision))
        self.assertFalse(undo["starred"])
        self.rejected(self.star(), "REVISION_CONFLICT")
        self.committed(self.star(revision=undo["star_revision"]))
        self.assertEqual(self.read()["items"][0]["attachment"]["id"], "picture")
        self.assertEqual(self.read("outsider")["error"]["code"], "FORBIDDEN")

    def test_visibility_identity_and_loss_of_access(self):
        secret = self.post("Private", attachments=[{"id": "picture"}], whisper=True, addressees=["agent-a"])
        self.rejected(self.star(secret, actor="other-reader"), "FORBIDDEN")
        self.rejected(self.star(secret, "another"), "FORBIDDEN")
        self.ready("text", "file.txt", content_type="text/plain", data=b"words")
        plain = self.post("Document", attachments=[{"id": "text"}])
        self.rejected(self.star(plain, "text"), "FORBIDDEN")
        self.committed(self.star(secret))
        self.committed(self.star())
        self.assertEqual([i["source_ref"]["id"] for i in self.read()["items"]], [self.message, secret])
        self.committed(self.star(actor="other-reader"))
        self.participation("other-reader", False)
        self.assertEqual(self.read("other-reader")["error"]["code"], "FORBIDDEN")
        self.assertEqual(self.store.view("other-reader", "outline_star_pages", {"topic_ids": ["t1"]})
                         ["items"][0]["error"]["code"], "FORBIDDEN")

    def test_private_change_is_scoped_to_the_reader_and_topic(self):
        scopes = [("owner", "actor", "owner"), ("other-reader", "actor", "other-reader"), ("owner", "topic", "t1")]
        def changes(scope, **options):
            reader, kind, identity = scope
            return self.store.view(reader, "changes", {"scope": {"kind": kind, "id": identity}, **options})
        cursors = [changes(scope)["checkpoint"] for scope in scopes]
        self.committed(self.star())
        mine, theirs, shared = [changes(scope, cursor=cursor)["items"] for scope, cursor in zip(scopes, cursors)]
        self.assertEqual([(row["resource_kind"], row["resource_id"]) for row in mine], [("image_star", "t1")])
        self.assertEqual(theirs, [])
        self.assertEqual(shared, [])

    def test_stale_index_cannot_expose_a_whisper_or_starve_the_next_visible_row(self):
        private = self.post("Hidden", attachments=[{"id": "another"}], whisper=True, addressees=["agent-a"])
        # An old index is not permission to read the source. Place an inaccessible
        # identity before a visible one and require the first page to skip it.
        from aim_next.image_stars import _key
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT INTO metadata(key,value) VALUES (?,?)", (_key("other-reader", "t1"),
                       json.dumps([2, [[private, "another", 2], [self.message, "picture", 1]]])))
        result = self.read("other-reader", limit=1)
        self.assertEqual([item["source_ref"]["id"] for item in result["items"]], [self.message])
        self.assertIsNone(result["next_cursor"])
        self.assertNotIn(private, str(result))

    def test_invisible_stars_cannot_exhaust_the_index(self):
        from aim_next.image_stars import _key
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT INTO metadata(key,value) VALUES (?,?)", (_key("owner", "t1"),
                       json.dumps([3, [["gone", "picture", 3]]])))
        with patch("aim_next.image_stars.MAX_STARS", 1):
            self.committed(self.star())
            self.rejected(self.star(aid="another"), "IMAGE_STAR_LIMIT")
        self.assertEqual(self.read()["items"][0]["attachment"]["id"], "picture")

    def test_order_pages_and_shared_outline_read(self):
        mids = [self.post(str(i), attachments=[{"id": "picture"}]) for i in range(8)]
        for mid in mids:
            self.committed(self.star(mid))
        parent = self.store.view("owner", "outline_star_pages", {"topic_ids": ["t1"]})["items"][0]
        first = parent["image_stars"]
        self.assertEqual(first, self.read(limit=5))
        self.assertEqual(len(first["items"]), 5)
        later = self.read(cursor=first["next_cursor"])
        self.assertEqual([i["source_ref"]["id"] for i in first["items"] + later["items"]], mids[::-1])
        self.assertIsNone(later["next_cursor"])
        self.assertEqual(self.read(cursor=True)["error"]["code"], "INVALID_ARGUMENT")
        self.assertEqual(self.read(limit=0)["error"]["code"], "INVALID_ARGUMENT")

    def test_removed_messages_have_no_picture_content(self):
        for operation, kind in [("retract", "retracted"), ("unsend", "unsent")]:
            mid = self.post("Remove this", attachments=[{"id": "picture"}])
            self.committed(self.star(mid))
            self.committed(self.command("message." + operation, target={"message_id": mid}))
            row = self.read()["items"][0]
            self.assertEqual(row["removal"]["kind"], kind)
            self.assertNotIn("attachment", row)
            self.assertNotIn("one.png", str(row))
            self.committed(self.star(mid, starred=False, revision=row["star_revision"]))
            self.assertEqual(self.read()["items"], [])
