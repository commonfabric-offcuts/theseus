from __future__ import annotations

import test_wiki_photos_1116
from reader_fixture import ReaderCase


class WikiAttachmentsCase(ReaderCase):
    fixture = test_wiki_photos_1116.WikiPhotosCase
    create, ready, photos, cite = fixture.create, fixture.ready, fixture.photos, fixture.cite

    def setUp(self):
        super().setUp()
        self.wiki = self.committed(self.command("wiki.create", {"name": "Harbor", "purpose": "keeps"},
                                                 {"topic_id": "t1"}))["wiki_id"]
        self.page = self.create("West pier")

    def documents(self, actor="owner", **args):
        return self.store.view(actor, "knowledge_page_sources", {
            "page_id": self.page["page_id"], "documents": True, **args,
        })

    def frame(self, actor="owner"):
        return self.store.view(actor, "knowledge_wiki_sections", {
            "page_id": self.page["page_id"], "wiki_id": self.wiki,
        })["page"]

    def revise(self, revision, *ids, **args):
        return self.committed(self.memory(self.page["notes_page_id"], actor="owner", revision=revision,
                                          attachments=[{"id": key} for key in ids], **args))

    def test_add_read_undo_and_refresh_without_a_hero_or_fact(self):
        self.ready("picture", "one.png")
        self.ready("report", "notes.txt", content_type="text/plain", data=b"Field notes")
        self.assertTrue(self.frame()["can_attach"])
        self.assertFalse(self.photos(overview=True)["has_photos"])
        changes = "SELECT count(*) FROM changes WHERE scope_kind='actor' AND scope_id='agent-b' AND resource_kind='linked_knowledge'"
        previous = self.sql(changes)[0][0]
        messages = self.sql("SELECT count(*) FROM messages")
        ref = self.revise(1, "report")["source_ref"]
        self.assertGreater(self.sql(changes)[0][0], previous)
        self.assertEqual(self.documents("agent-b")["items"][0]["source_ref"], ref)
        ref = self.revise(2, "report", "picture")["source_ref"]
        self.assertTrue(self.photos("agent-b", overview=True)["has_photos"])
        picture, = self.photos()["items"]
        self.assertIsNone(picture["fact_id"])
        self.assertEqual(picture["source_ref"], ref)
        self.assertTrue(picture["from_you"])
        self.assertGreater(picture["added_ms"], 0)
        self.assertFalse(self.photos("agent-b")["items"][0]["from_you"])
        with self.store.open_media("agent-b", {"media_id": "picture", "source_ref": ref}) as opened:
            self.assertEqual(opened.descriptor["sha256"], picture["attachment"]["sha256"])
        self.assertEqual(self.store.view("owner", "knowledge_page_sources", {"page_id": self.page["page_id"]})["items"], [])
        self.revise(3, "report")
        self.assertFalse(self.photos(overview=True)["has_photos"])
        self.assertEqual(self.documents()["document_count"], 1)
        self.revise(4)
        self.assertEqual(self.documents()["items"], [])
        self.assertEqual(self.sql("SELECT count(*) FROM messages"), messages)

    def test_current_revision_privacy_and_removal(self):
        self.ready("private-image", "one.png")
        self.revise(1, "private-image", draft=True)
        self.assertFalse(self.frame("agent-b")["can_attach"])
        self.assertFalse(self.photos("agent-b", overview=True)["has_photos"])
        self.assertEqual(self.documents("agent-b")["items"], [])
        self.assertTrue(self.photos(overview=True)["has_photos"])
        self.revise(2, "private-image", draft=False)
        self.assertTrue(self.photos("agent-b", overview=True)["has_photos"])
        self.sql("INSERT INTO attachment_removals VALUES ('private-image','owner',1,'remove-one')")
        self.assertFalse(self.photos(overview=True)["has_photos"])
        self.assertEqual(self.documents()["items"], [])

    def test_notes_and_citations_page_without_duplicate_pictures_or_files(self):
        for key in ("alpha", "bravo", "charlie"):
            self.ready(key, "one.png")
        self.revise(1, "bravo", "charlie")
        self.cite({"kind": "file", "ref": "alpha"}, {"kind": "file", "ref": "bravo"})
        for view in (self.photos, self.documents):
            items, cursor = [], None
            for _ in range(4):
                result = view(limit=1, **({"cursor": cursor} if cursor else {}))
                items.extend(result["items"])
                cursor = result["next_cursor"]
                if not cursor:
                    break
            ids = [item["ref"] if "ref" in item else item["attachment"]["id"] for item in items]
            self.assertCountEqual(ids, ["alpha", "bravo", "charlie"])
            self.assertIsNone(cursor)

    def test_newest_notes_addition_keeps_its_cursor_across_edits_and_removal(self):
        for key in ("z-new", "a-old", "b-old", "cited"):
            self.ready(key, "one.png")
        self.cite({"kind": "file", "ref": "cited"})
        self.revise(1, "a-old", "b-old")
        self.revise(2, "a-old", "b-old", "z-new")
        first = self.photos(limit=1)
        self.assertEqual(first["items"][0]["attachment"]["id"], "z-new")
        self.assertEqual(first["next_cursor"], [3, "z-new"])
        self.revise(3, "a-old", "b-old", "z-new", body="No change to the photos")
        again = self.photos(limit=1)
        self.assertEqual(again["next_cursor"], first["next_cursor"])
        self.assertEqual(again["items"][0]["added_ms"], first["items"][0]["added_ms"])
        self.revise(4, "a-old", "b-old")
        rest = self.photos(cursor=first["next_cursor"])
        self.assertEqual([row["attachment"]["id"] for row in rest["items"]], ["a-old", "b-old", "cited"])
        cursor = self.photos(limit=1)["next_cursor"]
        self.revise(5, "b-old")
        rest = self.photos(cursor=cursor)
        self.assertEqual([row["attachment"]["id"] for row in rest["items"]], ["b-old", "cited"])
        self.revise(6, "b-old", "a-old")
        self.assertEqual(self.photos(limit=1)["next_cursor"], [7, "a-old"])

    def test_photos_reject_malformed_notes_cursors(self):
        for cursor in ([], [1], [1, "image", 2], [True, "image"], [0, "image"], [-2, "image"],
                       [2**63, "image"], [1, None], [2, ""]):
            with self.subTest(cursor=cursor):
                self.rejected(self.photos(cursor=cursor), "INVALID_ARGUMENT")

    def test_first_use_and_stale_undo_leave_the_writers_next_revision_intact(self):
        page = self.committed(self.command("knowledge.page_create", {"name": "Slipway", "kind": "Place"},
                                           {"topic_id": "t1"}))["page_id"]
        self.sql("INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,9)", (self.wiki, page))
        self.page = {"page_id": page}
        self.assertTrue(self.frame()["can_attach"])
        self.assertIsNone(self.frame()["notes_page_id"])
        opened = self.committed(self.command("knowledge.page_notes_open", target=self.page))
        note = self.page["notes_page_id"] = opened["item_id"]
        self.assertEqual(self.frame()["notes_page_id"], note)
        self.ready("first", "one.png")
        self.revise(1, "first")
        self.assertEqual(self.photos()["items"][0]["source_ref"], self.memory_ref(note, 2))
        self.revise(2, "first", body="Newer writing")
        self.rejected(self.memory(note, actor="owner", revision=2, body=""), "REVISION_CONFLICT")
        self.assertEqual(self.store.view("owner", "memory_current", {"item_id": note})["body"], "Newer writing")
        self.assertEqual(self.photos()["items"][0]["source_ref"], self.memory_ref(note, 3))

    def test_notes_stay_with_the_page_and_deleted_notes_are_hidden(self):
        self.ready("slip", "one.png")
        self.revise(1, "slip")
        self.committed(self.command("workspace.create", {"id": "elsewhere", "title": "Harbor office", "team": []}))
        target = {"item_id": self.page["notes_page_id"]}
        self.rejected(self.command("memory.move", {"owner_scope": {"kind": "workspace", "id": "elsewhere"}},
                                   target, {"item_revision": 2}), "INVALID_ARGUMENT")
        self.committed(self.command("memory.delete", {"deleted": True}, target, {"item_revision": 2}))
        for actor in ("owner", "agent-b"):
            self.assertFalse(self.frame(actor)["can_attach"])
            self.assertFalse(self.photos(actor, overview=True)["has_photos"])
            self.assertEqual(self.documents(actor)["items"], [])
