from __future__ import annotations

import json
from unittest.mock import patch

from aim_next import image_dimensions, store as store_module
from aim_next.topic_pins import _key
from reader_fixture import ReaderCase
import test_topic_images as images
import test_topic_pins_1260 as originals


class WikiPagePinsCase(ReaderCase):
    pins = originals.TopicPinsCase.pins
    ready = images.TopicImagesCase.ready

    def wiki_pin(self, page, pinned=True, *, actor="owner", topic="t1"):
        return self.command("topic_pin.set", {"kind": "wiki_page", "pinned": pinned},
                            {"topic_id": topic, "page_id": page}, actor=actor)

    def page(self, name="Ferry", topic="t1"):
        return self.committed(self.command("knowledge.page_create", {"name": name, "kind": "Boat"},
                                           {"topic_id": topic}))["page_id"]

    def member(self, present):
        version = self.sql("SELECT version FROM workspaces WHERE id='w1'")[0][0]
        self.committed(self.command("workspace.member_set", {"actor_id": "other-reader", "present": present},
                                    {"workspace_id": "w1"}, {"workspace_revision": version}))

    def wiki_page(self, name, photo=None):
        wiki = self.committed(self.command("wiki.create", {"name": name, "purpose": "keeps"},
                                           {"topic_id": "t1"}))["wiki_id"]
        return self.committed(self.command("knowledge.wiki_page_create", {
            "name": name, "kind": "Place", "instructions": "", "allow_duplicate": False,
            "attachments": [{"id": photo}] if photo else [], "photo_ref": photo,
        }, {"wiki_id": wiki}))

    def test_pin_window_recovers_a_retired_wiki_page_without_a_visible_tile(self):
        page = self.page()
        self.committed(self.wiki_pin(page))
        scope = {"kind": "actor", "id": "owner"}
        cursor = self.store.view("owner", "changes", {"scope": scope})["checkpoint"]
        retired = self.committed(self.command("knowledge.page_retire", {}, {"page_id": page}, op="retire-pin"))
        self.assertEqual(self.pins(), [])
        self.committed(self.command("knowledge.page_restore", {}, {"page_id": page, "operation_id": "retire-pin"},
                                    {"page_revision": retired["page_revision"]}))
        self.assertEqual([row["id"] for row in self.pins()], [page])
        answer = self.store.view("owner", "changes", {"windows": [
            {"scope": scope, "cursor": cursor, "pin_topic": "t1", "delivery_topics": True}]})
        keys = answer["windows"][0]["items"]
        self.assertEqual([i["resource_id"] for i in keys if i["resource_kind"] == "pin_workspace"], ["t1", "t1"])

    def test_pages_from_two_wikis_and_notebook_notes_on_both_feed_types(self):
        self.member(True)
        self.ready("photo", "one.png")
        pages = [self.wiki_page("Harbor", "photo"), self.wiki_page("Island")]
        hero = self.store.view("owner", "knowledge_page_photos", {
            "wiki_id": pages[0]["wiki_id"], "page_id": pages[0]["page_id"],
        })["hero"]
        hero.pop("caption")
        conversation = self.sql("SELECT id FROM topics WHERE workspace_id='w1' AND kind='conversation'")[0][0]
        before = self.public_state()
        for topic in (conversation, "t1"):
            self.assertEqual(self.pins(topic=topic), [])
            for page in pages:
                for changed in (True, False):
                    result = self.committed(self.wiki_pin(page["page_id"], topic=topic))
                    self.assertEqual(result, dict(topic_id=topic, kind="wiki_page", page_id=page["page_id"],
                                                  pinned=True, changed=changed))
            notes = pages[0]["notes_page_id"]
            self.committed(self.command("topic_pin.set", {"kind": "page", "pinned": True},
                                        {"topic_id": topic, "item_id": notes}))
            saved = json.loads(self.sql("SELECT value FROM metadata WHERE key=?", (_key("owner", topic),))[0][0])
            rows = self.pins(topic=topic)
            self.assertEqual(len(rows), 3)
            for i, page in enumerate(pages):
                self.assertEqual(saved[i], dict(kind="wiki_page", id=page["page_id"], pinned_ms=rows[i]["pinned_ms"]))
                self.assertEqual(rows[i], dict(saved[i], title=page["name"], title_cut=False,
                                               page_kind="Place", photo=hero if i == 0 else None, page_topic_id="t1"))
            self.assertEqual((rows[2]["kind"], rows[2]["id"], rows[2]["revision"]), ("page", notes, 1))
            self.assertEqual(self.pins("other-reader", topic), [])
            for changed in (True, False):
                self.assertIs(self.committed(self.wiki_pin(pages[0]["page_id"], False, topic=topic))["changed"], changed)
                self.assertEqual(self.pins(topic=topic), rows[1:])
        self.assertEqual(self.public_state(), before)

    def test_photo_tracks_the_readable_current_notes_revision(self):
        actor = "other-reader"
        self.member(True)
        self.ready("hero-image", "one.png")
        page = self.wiki_page("Harbor", "hero-image")
        note = page["notes_page_id"]
        self.committed(self.wiki_pin(page["page_id"], actor=actor))

        def photo():
            row, = self.pins(actor)
            self.assertNotIn("photo_ref", row)
            return row["photo"]

        live = photo()
        self.assertEqual(live["source_ref"], self.memory_ref(note))
        with self.store.open_media(actor, {"media_id": live["attachment"]["id"],
                                           "source_ref": live["source_ref"]}) as resource:
            self.assertEqual(resource.descriptor["media_id"], "hero-image")
        self.committed(self.memory(note, actor="owner", revision=1, title="Harbor"))
        self.assertIsNone(photo())
        self.committed(self.memory(note, actor="owner", revision=2, title="Harbor", draft=True,
                                   attachments=[{"id": "hero-image"}]))
        self.assertEqual(photo(), dict(live, source_ref=self.memory_ref(note, 3)))
        self.assertIsNone(self.store.view("agent-a", "knowledge_page_photos", {
            "wiki_id": page["wiki_id"], "page_id": page["page_id"],
        })["hero"])
        self.rejected(self.store.view("agent-a", "topic_pins", {"topic_id": "t1"}), "FORBIDDEN")
        self.committed(self.command("memory.delete", {"deleted": True}, {"item_id": note}, {"item_revision": 3}))
        self.assertIsNone(photo())
        self.assertFalse(self.committed(self.wiki_pin(page["page_id"], actor=actor))["changed"])

    def test_out_of_scope_notes_and_removed_media_hide_only_the_photo(self):
        self.member(True)
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Private", "team": []}))
        for image in ("pier", "ferry"):
            self.ready(image, "one.png")
            page = self.wiki_page(image, image)
            self.committed(self.wiki_pin(page["page_id"], actor="other-reader"))
        before = self.pins("other-reader")
        self.assertEqual([row["photo"]["attachment"]["id"] for row in before], ["pier", "ferry"])
        note = page["notes_page_id"]
        self.rejected(self.command("memory.move", {"owner_scope": {"kind": "workspace", "id": "w2"}},
                                   {"item_id": note}, {"item_revision": 1}), "INVALID_ARGUMENT")
        # Normal moves are refused. Also check a stale, out-of-scope link in storage.
        self.committed(self.memory("private-note", actor="owner", scope={"kind": "workspace", "id": "w2"},
                                   attachments=[{"id": "ferry"}]))
        self.sql("UPDATE knowledge_pages SET notes_page_id='private-note' WHERE id=?", (page["page_id"],))
        self.sql("INSERT INTO attachment_removals VALUES ('pier','owner',1,'remove-pier')")
        self.assertEqual(self.pins("other-reader"), [dict(row, photo=None) for row in before])

    def test_topic_guest_loses_wiki_visibility_but_can_remove_pin(self):
        self.participation("other-reader", True)
        page = self.page()
        self.committed(self.memory(item=page, actor="owner"))
        self.committed(self.command("topic_pin.set", {"kind": "page", "pinned": True},
                                    {"topic_id": "t1", "item_id": page}, actor="other-reader"))
        self.rejected(self.wiki_pin(page, actor="other-reader"), "FORBIDDEN")
        self.member(True)
        self.committed(self.wiki_pin(page, actor="other-reader"))
        self.assertEqual([p["kind"] for p in self.pins("other-reader")], ["page", "wiki_page"])
        self.member(False)
        self.assertEqual([p["kind"] for p in self.pins("other-reader")], ["page"])
        self.rejected(self.wiki_pin(page, actor="other-reader"), "FORBIDDEN")
        self.assertTrue(self.committed(self.wiki_pin(page, False, actor="other-reader"))["changed"])
        self.member(True)
        self.assertEqual([p["kind"] for p in self.pins("other-reader")], ["page"])

    def test_cross_outcome_and_invalid_targets_are_refused(self):
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Other", "team": ["agent-a"]}))
        other = self.sql("SELECT id FROM topics WHERE workspace_id='w2' AND kind='conversation'")[0][0]
        page = self.page()
        self.rejected(self.wiki_pin(page, topic=other), "FORBIDDEN")
        self.rejected(self.wiki_pin("kp-missing"), "FORBIDDEN")
        self.rejected(self.wiki_pin(page, actor="agent-a"), "FORBIDDEN")
        self.rejected(self.wiki_pin(page, False, actor="other-reader"), "FORBIDDEN")
        for target in ({"item_id": page}, {"message_id": page}, {"page_id": ""},
                       {"page_id": page, "message_id": page}):
            self.rejected(self.command("topic_pin.set", {"kind": "wiki_page", "pinned": True},
                                       dict(target, topic_id="t1")), "INVALID_ARGUMENT")

    def test_current_summary_is_bounded_and_missing_page_can_be_unpinned(self):
        page = self.page()
        self.committed(self.wiki_pin(page))
        self.committed(self.command("knowledge.page_rename", {"name": "Water taxi"}, {"page_id": page}))
        self.assertEqual(self.pins()[0]["title"], "Water taxi")
        # The creation command limits names to 500 characters. Exercise
        # the independent summary bound on stored names that exceed it.
        for size in (512, 513):
            self.sql("UPDATE knowledge_pages SET name=? WHERE id=?", ("船" * size, page))
            row, = self.pins()
            self.assertEqual((row["title"], row["title_cut"]), ("船" * 512, size > 512))
        self.sql("DELETE FROM knowledge_pages WHERE id=?", (page,))
        self.assertEqual(self.pins(), [])
        self.rejected(self.wiki_pin(page), "FORBIDDEN")
        self.assertTrue(self.committed(self.wiki_pin(page, False))["changed"])

    def test_single_batch_and_shared_limit_reclaim_retired_and_unreadable_pages(self):
        actor = "other-reader"
        self.participation(actor, True)
        self.member(True)

        def notebook(item):
            self.committed(self.memory(item=item, actor="owner"))
            self.committed(self.command("topic_pin.set", {"kind": "page", "pinned": True},
                                        {"topic_id": "t1", "item_id": item}, actor=actor))

        def traced(*pictures):
            original, calls = store_module._connect, []

            def trace(*args, **kwargs):
                db, runtime = original(*args, **kwargs)
                db.set_trace_callback(calls.append)
                return db, runtime

            with patch.object(store_module, "_connect", trace):
                rows = self.pins(actor)
            self.assertEqual(sum("FROM knowledge_pages" in sql or "JOIN knowledge_pages" in sql
                                 for sql in calls), 1)
            # The plain page needs no dimensions. Each batch of pictures
            # must read all of its dimension keys in one indexed lookup.
            lookups = [sql for sql in calls if image_dimensions.PREFIX in sql]
            self.assertEqual(len(lookups), int(bool(pictures)), lookups)
            for picture in pictures:
                self.assertIn(":" + picture + '"', lookups[0])
            return len(calls), rows

        notebook("note")
        pages = [self.page("First")]
        for image in ("pier", "ferry"):
            self.ready(image, "one.png")
            pages.append(self.wiki_page(image, image)["page_id"])
        pages.extend(self.page(str(i)) for i in range(47))
        for i, page in enumerate(pages[:-1]):
            self.committed(self.wiki_pin(page, actor=actor))
            if i == 0:
                plain, _ = traced()
            if i == 1:
                small, _ = traced("pier")
        full, rows = traced("pier", "ferry")
        self.assertEqual(plain + 1, small)
        self.assertEqual(small, full)
        self.assertEqual(len(rows), 50)
        self.assertEqual([row["photo"]["attachment"]["id"] for row in rows[2:4]], ["pier", "ferry"])
        self.rejected(self.wiki_pin(pages[-1], actor=actor), "PIN_LIMIT")
        self.committed(self.command("knowledge.page_retire", {}, {"page_id": pages[0]}))
        self.assertEqual(self.pins(actor), rows[:1] + rows[2:])
        self.rejected(self.wiki_pin(pages[0], actor=actor), "FORBIDDEN")
        self.committed(self.wiki_pin(pages[-1], actor=actor))
        after = self.pins(actor)
        self.assertEqual(after[:-1], rows[:1] + rows[2:])
        self.assertEqual(after[-1]["id"], pages[-1])
        self.assertFalse(self.committed(self.wiki_pin(pages[0], False, actor=actor))["changed"])

        self.member(False)
        self.assertEqual(self.pins(actor), rows[:1])
        notebook("second")
        self.member(True)
        self.assertEqual([p["id"] for p in self.pins(actor)], ["note", "second"])
