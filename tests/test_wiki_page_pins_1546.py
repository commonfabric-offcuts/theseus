from __future__ import annotations

import json
from unittest.mock import patch

from aim_next import store as store_module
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

    def test_pages_from_two_wikis_and_notebook_notes_on_both_feed_types(self):
        self.member(True)
        self.ready("photo", "one.png")
        pages = []
        for name, photo in (("Harbor", "photo"), ("Island", None)):
            wiki = self.committed(self.command("wiki.create", {"name": name, "purpose": "keeps"},
                                               {"topic_id": "t1"}))["wiki_id"]
            pages.append(self.committed(self.command("knowledge.wiki_page_create", {
                "name": name, "kind": "Place", "instructions": "", "allow_duplicate": False,
                "attachments": [{"id": photo}] if photo else [], "photo_ref": photo,
            }, {"wiki_id": wiki})))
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
                                               page_kind="Place", photo_ref=page["photo_ref"], page_topic_id="t1"))
            self.assertEqual((rows[2]["kind"], rows[2]["id"], rows[2]["revision"]), ("page", notes, 1))
            self.assertEqual(self.pins("other-reader", topic), [])
            for changed in (True, False):
                self.assertIs(self.committed(self.wiki_pin(pages[0]["page_id"], False, topic=topic))["changed"], changed)
                self.assertEqual(self.pins(topic=topic), rows[1:])
        self.assertEqual(self.public_state(), before)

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

        def traced():
            original, calls = store_module._connect, []

            def trace(*args, **kwargs):
                db, runtime = original(*args, **kwargs)
                db.set_trace_callback(calls.append)
                return db, runtime

            with patch.object(store_module, "_connect", trace):
                rows = self.pins(actor)
            self.assertEqual(sum("FROM knowledge_pages" in sql or "JOIN knowledge_pages" in sql
                                 for sql in calls), 1)
            return len(calls), rows

        notebook("note")
        pages = [self.page(str(i)) for i in range(50)]
        for i, page in enumerate(pages[:-1]):
            self.committed(self.wiki_pin(page, actor=actor))
            if i == 0:
                small, _ = traced()
        full, rows = traced()
        self.assertEqual(small, full)
        self.assertEqual(len(rows), 50)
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
