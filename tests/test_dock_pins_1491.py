from __future__ import annotations

from unittest.mock import patch

import test_topic_images as images
import test_topic_pins_1260 as originals
import test_topic_pins_1444 as pictures
from aim_next.topic_pins import _key, _saved
from reader_fixture import ReaderCase


class DockPinsCase(ReaderCase):
    post = originals.TopicPinsCase.post
    set_pin = originals.TopicPinsCase.set_pin
    ready = images.TopicImagesCase.ready
    picture = pictures.PicturePagePinsCase.picture
    page = pictures.PicturePagePinsCase.page

    def dock(self, actor="owner", tag=None, **args):
        name = "topic_open_dossiers_by_tag" if tag else "topic_open_dossiers"
        if tag:
            args["name"] = tag
        result = self.store.view(actor, name, dict(topic_id="t1", **args))
        self.assertNotIn("error", result, result)
        return {row["root_id"]: row for row in result["items"]}

    def test_private_pin_on_whole_and_cover_in_both_lists_including_kept(self):
        self.participation("other-reader", True)
        first, last = self.post("Ferry"), self.post("Market")
        for root in (first, last):
            self.committed(self.command("stack.tag", {"name": "Trip", "applied": True},
                                        {"message_id": root}, {"tag_revision": 0}))
        self.committed(self.set_pin(first))
        self.committed(self.set_pin(last, "cover"))
        through = self.dock()[first]["placement"]["observed_through"]
        self.committed(self.command("stack.aside", {"through": through, "keep": True},
                                    {"message_id": first}, {"aside_revision": 0}))
        for tag in (None, "Trip"):
            with patch("aim_next.topic_pins._saved", wraps=_saved) as saved:
                rows = self.dock(tag=tag, one_dossier=True)
            self.assertEqual(saved.call_count, 1)
            self.assertTrue(rows[first]["kept"])
            self.assertEqual({root for root, row in rows.items() if row.get("pinned")}, {first, last})
        self.assertFalse(any(row.get("pinned") for row in self.dock("other-reader").values()))
        self.committed(self.set_pin(first, "cover"))
        self.committed(self.set_pin(first, pinned=False))
        self.assertTrue(self.dock()[first]["pinned"])
        self.committed(self.set_pin(first, "cover", False))
        self.assertNotIn("pinned", self.dock()[first])
        self.committed(self.set_pin(first, "cover"))
        self.assertTrue(self.dock()[first]["pinned"])

    def test_replies_pictures_and_same_id_pages_leave_the_folder(self):
        self.ready("photo", "one.png")
        root = self.post("Map", attachments=[{"id": "photo"}])
        self.committed(self.picture(root))
        self.committed(self.memory(item=root, title="Notebook map"))
        self.committed(self.page(root))
        self.committed(self.set_pin(self.post("A reply", reply_to=root), "message"))
        self.assertNotIn("pinned", self.dock()[root])
        self.committed(self.set_pin(root))
        self.assertTrue(self.dock()[root]["pinned"])
        self.committed(self.set_pin(root, pinned=False))
        self.assertNotIn("pinned", self.dock()[root])

    def test_bad_personal_preference_does_not_block_the_dock(self):
        root = self.post("Still readable")
        self.sql("INSERT INTO metadata VALUES (?,?)", (_key("owner", "t1"), "["))
        self.assertNotIn("pinned", self.dock()[root])
        self.rejected(self.set_pin(root), "PIN_STORE_INVALID")

    def test_restoring_a_dossier_returns_its_pin_after_an_older_empty_snapshot(self):
        root = self.post("Park map")
        self.committed(self.set_pin(root))
        self.committed(self.command("stack.trash", {"trashed": True}, {"message_id": root}, {"trash_revision": 0}))
        hidden = self.store.view("owner", "topic_pins", {"topic_id": "t1"})
        self.assertEqual(hidden["pins"], [])
        self.assertNotIn(root, self.dock())
        self.committed(self.command("stack.trash", {"trashed": False}, {"message_id": root}, {"trash_revision": 1}))
        page = self.store.view("owner", "topic_open_dossiers", {"topic_id": "t1"})
        self.assertGreater(page["commit_seq"], hidden["commit_seq"])
        self.assertTrue(self.dock()[root]["pinned"])
        self.assertEqual(self.store.view("owner", "topic_pins", {"topic_id": "t1"})["commit_seq"], page["commit_seq"])
