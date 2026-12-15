from __future__ import annotations

import test_topic_images
from reader_fixture import ReaderCase


class WikiPhotosCase(ReaderCase):
    ready = test_topic_images.TopicImagesCase.ready
    post = test_topic_images.TopicImagesCase.post

    def setUp(self):
        super().setUp()
        self.wiki = self.committed(self.command("wiki.create", {
            "name": "Harbor photos", "purpose": "keeps",
        }, {"topic_id": "t1"}))["wiki_id"]
        self.page = self.create("West pier")

    def create(self, name, photo=None):
        return self.committed(self.command("knowledge.wiki_page_create", {
            "name": name, "kind": "Place", "allow_duplicate": False, "instructions": "Field notes",
            "attachments": [{"id": photo}] if photo else [], "photo_ref": photo,
        }, {"wiki_id": self.wiki}))

    def cite(self, *sources):
        fact = self.committed(self.command("knowledge.add", {
            "subject": "Pier survey", "words": "A west pier survey", "sources": list(sources),
        }, {"topic_id": "t1"}))
        return self.committed(self.command("knowledge.place", {
            "page_id": self.page["page_id"], "field": "About", "section": "About",
        }, {"fact_id": fact["fact_id"]}, {"fact_revision": fact["fact_revision"]}))

    def photos(self, actor="owner", **args):
        return self.store.view(actor, "knowledge_page_photos", {
            "wiki_id": self.wiki, "page_id": self.page["page_id"], **args,
        })

    def test_paginates_deduplicated_images_with_usable_source_refs(self):
        self.ready("image-a", "one.png")
        self.ready("image-b", "one.png")
        self.ready("image-c", "one.png", actor="agent-a")
        self.ready("ordinary-file", "notes.txt", content_type="text/plain", data=b"Pier notes")
        message = self.post("The camera roll", attachments=[{"id": "image-a"}, {"id": "image-b"},
                                                             {"id": "ordinary-file"}])
        self.committed(self.memory(actor="agent-a", attachments=[{"id": "image-c"}]))
        self.cite({"kind": "message", "ref": message},
                  {"kind": "file", "ref": "image-a", "label": "The pier in April"},
                  {"kind": "page", "ref": "memory-one"})
        self.cite({"kind": "message", "ref": message})
        self.committed(self.memory(actor="agent-a", revision=1, attachments=[{"id": "image-c"}]))

        for actor in ("owner", "agent-b"):
            with self.subTest(actor=actor):
                self.assertTrue(self.photos(actor, overview=True)["has_photos"])
                first = self.photos(actor, limit=1)
                self.assertNotIn("error", first, first)
                self.assertEqual(first["next_cursor"], "image-a")
                self.assertIsNone(first["hero"])
                rest = self.photos(actor, cursor=first["next_cursor"])
                self.assertIsNone(rest["next_cursor"])
                photos = first["items"] + rest["items"]
                self.assertEqual([item["attachment"]["id"] for item in photos], ["image-a", "image-b", "image-c"])
                self.assertEqual(photos[0]["caption"], "The pier in April")
                self.assertEqual(photos[1]["source_ref"], {"kind": "message", "id": message})
                self.assertEqual(photos[2]["source_ref"], self.memory_ref(revision=2))
                for item in photos:
                    fact = self.store.view(actor, "knowledge_fact", {"fact_id": item["fact_id"]})
                    self.assertEqual(fact["fact"]["subject"], "Pier survey")
                    args = {"media_id": item["attachment"]["id"]}
                    if "source_ref" in item:
                        args["source_ref"] = item["source_ref"]
                    with self.store.open_media(actor, args) as image:
                        self.assertEqual(image.descriptor["sha256"], item["attachment"]["sha256"])

    def test_photo_in_private_message_never_appears_to_other_page_readers(self):
        self.ready("private-image", "one.png")
        message = self.post("Private roll", attachments=[{"id": "private-image"}],
                            addressees=["agent-a"], whisper=True)
        self.cite({"kind": "message", "ref": message}, {"kind": "file", "ref": "private-image"})
        self.assertEqual(len(self.photos("agent-a")["items"]), 1)
        self.assertEqual(self.photos("agent-b")["items"], [])
        self.assertFalse(self.photos("agent-b", overview=True)["has_photos"])
        self.rejected(self.photos("outsider"), "FORBIDDEN")
        other = self.committed(self.command("wiki.create", {
            "name": "Another Wiki", "purpose": "keeps",
        }, {"topic_id": "t1"}))["wiki_id"]
        self.rejected(self.photos(wiki_id=other), "FORBIDDEN")
        self.rejected(self.photos(cursor={"media_id": "private-image"}), "INVALID_ARGUMENT")

    def test_moving_a_cited_notebook_photo_refreshes_its_wiki_and_rechecks_reach(self):
        self.ready("survey-image", "one.png")
        self.committed(self.memory(actor="owner", attachments=[{"id": "survey-image"}]))
        self.cite({"kind": "page", "ref": "memory-one"})
        self.assertTrue(self.photos("agent-b", overview=True)["has_photos"])
        self.committed(self.command("workspace.create", {"id": "private-survey", "title": "Private survey", "team": []}))
        changes = "SELECT count(*) FROM changes WHERE scope_kind='actor' AND scope_id=? AND resource_kind='linked_knowledge'"
        previous = self.sql(changes, ("agent-b",))[0][0]
        self.committed(self.command("memory.move", {"owner_scope": {"kind": "workspace", "id": "private-survey"}},
                                    {"item_id": "memory-one"}, {"item_revision": 1}))
        self.assertGreater(self.sql(changes, ("agent-b",))[0][0], previous)
        self.assertFalse(self.photos("agent-b", overview=True)["has_photos"])
        self.assertTrue(self.photos("owner", overview=True)["has_photos"])

    def test_banner_reacts_to_current_notes_without_erasing_the_photo_slot(self):
        self.ready("hero-image", "one.png")
        self.page = self.create("West quay", "hero-image")
        note = self.page["notes_page_id"]
        photo = self.photos("agent-b")["hero"]
        self.assertEqual(photo["attachment"]["id"], "hero-image")
        self.assertEqual(photo["source_ref"], self.memory_ref(note))
        self.assertEqual(self.photos("agent-b")["items"], [])

        self.committed(self.memory(note, actor="owner", revision=1, title="West quay"))
        self.assertIsNone(self.photos("agent-b")["hero"])
        frame = self.store.view("agent-b", "knowledge_wiki_sections", {
            "wiki_id": self.wiki, "page_id": self.page["page_id"],
        })
        self.assertEqual(frame["page"]["photo_ref"], "hero-image")
        self.committed(self.memory(note, actor="owner", revision=2, title="West quay",
                                   attachments=[{"id": "hero-image"}]))
        self.assertEqual(self.photos("agent-b")["hero"]["source_ref"], self.memory_ref(note, 3))
