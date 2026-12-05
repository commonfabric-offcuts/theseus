from __future__ import annotations

from unittest.mock import patch

from aim_next import media_removal, store as core
from aim_next.contract import LIMITS
from reader_fixture import ReaderCase
import test_topic_images


FILES = "topic_files_by_tag"
PAGES = "topic_pages_by_tag"
LINKS = "topic_links_by_tag"


class TaggedResourcesCase(ReaderCase):
    ready = test_topic_images.TopicImagesCase.ready

    def tagged(self, name, *, actor="owner", topic="t1", **args):
        return self.store.view(actor, name, dict(topic_id=topic, name=" KEEP ", **args))

    def tag(self, target, revision=0, actor="owner"):
        return self.committed(self.command("stack.tag", {"name": "Keep", "applied": True},
                                           target, {"tag_revision": revision}, actor=actor))

    def send_files(self, media_ids, topic="t1"):
        return self.committed(self.command("message.post", {
            "body": "Files for the rail", "attachments": [{"id": media} for media in media_ids],
        }, {"topic_id": topic}))["message_id"]

    def save_link(self, url, revision=0, removed=False):
        return self.committed(self.command("workspace.link_set", {"url": url, "title": "Saved", "removed": removed},
                                         {"workspace_id": "w1"}, {"link_revision": revision}))["link"]["seq"]

    def test_files_page_beyond_the_ordinary_inventory_and_deduplicate_carriers(self):
        ids = ["image-%02d" % i for i in range(27)]
        for media in ids:
            self.ready(media, "one.png")
        for i in range(0, len(ids), 3):
            self.send_files(ids[i:i + 3])
        for media in ids:
            self.tag({"media_id": media, "topic_id": "t1"})
        newest = self.send_files([ids[0]])
        ordinary = self.store.view("owner", "topic_images", {"topic_id": "t1", "include_pdfs": True})
        ordinary_ids = {item["attachment"]["id"] for item in ordinary["items"]}
        self.assertEqual(len(ordinary_ids), 24)
        first = self.tagged(FILES)
        self.assertEqual(first["total"], 27)
        self.assertEqual(len(first["items"]), 24)
        self.assertEqual(first["items"][0]["source_ref"]["id"], newest)
        second = self.tagged(FILES, cursor=first["next_cursor"])
        self.assertIsNone(second["next_cursor"])
        self.assertEqual([item["attachment"]["id"] for item in second["items"]], ids[1:4][::-1])
        self.assertEqual({item["attachment"]["id"] for item in first["items"] + second["items"]}, set(ids))
        self.assertTrue(any(item["attachment"]["id"] not in ordinary_ids for item in second["items"]))

    def test_files_follow_the_last_eligible_carrier_and_use_normal_types(self):
        self.ready("plan", "plan.pdf", content_type="application/pdf", data=b"%PDF-1.4\n%%EOF\n")
        self.ready("notes", "notes.txt", content_type="text/plain", data=b"fixture notes")
        older = self.send_files(["plan"])
        latest = self.send_files(["plan", "notes"])
        for media in ("plan", "notes"):
            self.tag({"media_id": media, "topic_id": "t1"})
        initial = self.tagged(FILES)
        self.assertEqual({r["attachment"]["id"]: r["download"] for r in initial["items"]},
                         {"notes": True, "plan": False})
        self.committed(self.command("message.edit_open", {"holder": "fixture"}, {"message_id": latest}))
        held = self.tagged(FILES)
        self.assertEqual(held["total"], 1)
        self.assertEqual(held["items"][0]["source_ref"]["id"], older)
        self.committed(self.command("message.edit_close", {"holder": "fixture"}, {"message_id": latest}))
        approved = media_removal.plan(self.store, "owner", {"media_ids": ["notes"]})
        media_removal.remove(self.store, "owner", dict(approved, operation_id="remove-notes"))
        self.assertEqual([row["attachment"]["id"] for row in self.tagged(FILES)["items"]], ["plan"])

    def test_pages_use_notebook_rows_and_settle_delete_restore_move_and_undo(self):
        for index in range(6):
            self.committed(self.memory("page-%d" % index, title="Page %d" % index))
        wanted = ["page-0", "page-2", "page-5"]
        for page in wanted:
            self.tag({"page_id": page, "topic_id": "t1"})

        def matching():
            return [row["id"] for row in self.tagged(PAGES)["items"]]

        first = self.tagged(PAGES, limit=2)
        self.assertEqual(first["total"], 3)
        second = self.tagged(PAGES, limit=2, cursor=first["next_cursor"])
        self.assertIsNone(second["next_cursor"])
        normal = self.store.view("owner", "memory_items", {"owner_scope": {"kind": "topic", "id": "t1"}})
        self.assertEqual(first["items"] + second["items"], [row for row in normal["items"] if row["id"] in wanted])
        self.committed(self.command("memory.delete", {"deleted": True}, {"item_id": "page-2"}, {"item_revision": 1}))
        self.assertEqual(matching(), ["page-0", "page-5"])
        self.committed(self.command("memory.delete", {"deleted": False}, {"item_id": "page-2"}, {"item_revision": 2}))
        self.assertEqual(matching(), wanted)
        self.committed(self.command("memory.move", {"owner_scope": {"kind": "workspace", "id": "w1"}},
                                    {"item_id": "page-2"}, {"item_revision": 3}, op="move-to-outcome"))
        self.assertEqual(matching(), ["page-0", "page-5"])
        self.committed(self.command("memory.transfer.undo", target={"transfer_id": "move-to-outcome"},
                                    expected={"item_revision": 4}))
        self.assertEqual(matching(), wanted)

    def test_links_use_winning_rows_outcome_wide_and_page_like_saved_links(self):
        first = self.save_link("https://example.test/guide")
        other = self.save_link("https://example.test/other")
        self.tag({"workspace_id": "w1", "link_seq": first})
        self.tag({"workspace_id": "w1", "link_seq": other})
        page = self.tagged(LINKS, limit=1)
        follow = self.tagged(LINKS, limit=1, cursor=page["next_cursor"])
        self.assertEqual(page["total"], 2)
        self.assertEqual([r["seq"] for r in page["items"] + follow["items"]], [other, first])
        conv = self.sql("SELECT id FROM topics WHERE workspace_id='w1' AND kind='conversation'")[0][0]
        self.assertEqual([r["seq"] for r in self.tagged(LINKS, topic=conv)["items"]], [other, first])
        alias = self.save_link("https://example.test/x/../guide", removed=True)
        self.assertEqual([r["seq"] for r in self.tagged(LINKS, topic=conv)["items"]], [other])
        self.save_link("https://example.test/x/../guide", revision=1)
        self.tag({"workspace_id": "w1", "link_seq": alias})
        self.assertEqual([r["seq"] for r in self.tagged(LINKS)["items"]], [alias, other])

    def test_reads_check_the_person_and_each_resource_scope(self):
        self.ready("notes", "notes.txt", content_type="text/plain", data=b"fixture notes")
        self.send_files(["notes"])
        self.tag({"media_id": "notes", "topic_id": "t1"})
        self.committed(self.memory("page"))
        self.tag({"page_id": "page", "topic_id": "t1"})
        seq = self.save_link("https://example.test/")
        self.tag({"workspace_id": "w1", "link_seq": seq})
        for view in (FILES, PAGES, LINKS):
            self.rejected(self.tagged(view, actor="agent-a"), "FORBIDDEN")
            self.rejected(self.tagged(view, actor="other-reader"), "FORBIDDEN")
        self.participation("other-reader", True)
        for view in (FILES, PAGES):
            self.assertEqual(self.tagged(view, actor="other-reader")["total"], 0)
        self.rejected(self.tagged(LINKS, actor="other-reader"), "FORBIDDEN")
        workspace = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]
        self.committed(self.command("workspace.member_set", {"actor_id": "other-reader", "present": True},
                                    {"workspace_id": "w1"}, {"workspace_revision": workspace["version"]}))
        self.assertEqual(self.tagged(LINKS, actor="other-reader")["total"], 0)
        self.tag({"workspace_id": "w1", "link_seq": seq}, actor="other-reader")
        self.assertEqual(self.tagged(LINKS, actor="other-reader")["total"], 1)
        self.assertEqual(self.tagged(LINKS)["total"], 1)
        self.rejected(self.tagged(FILES, cursor=[1]), "INVALID_ARGUMENT")
        self.rejected(self.tagged(PAGES, cursor=[1, "page"]), "INVALID_ARGUMENT")
        self.rejected(self.tagged(LINKS, cursor=True), "INVALID_ARGUMENT")

    def test_notebook_hydrates_at_most_one_page_of_matching_rows(self):
        for index in range(8):
            page = "page-%d" % index
            self.committed(self.memory(page))
            self.tag({"page_id": page, "topic_id": "t1"})
        visited = []
        connect = core._connect

        def tracked(*args, **kwargs):
            db, runtime = connect(*args, **kwargs)
            db.create_function("observe_page_marks", 1, lambda page: visited.append(page) or "[]")
            return db, runtime

        with patch.object(core, "_connect", side_effect=tracked), patch(
            "aim_next.memory.PAGE_MARKS", ",observe_page_marks(i.id) AS tag_marks",
        ):
            answer = self.tagged(PAGES, limit=2)
        self.assertEqual((len(answer["items"]), answer["total"]), (2, 8))
        self.assertLessEqual(len(visited), 3)

    def test_saved_links_bound_includes_the_tag_and_topic_fields(self):
        for index in range(3):
            seq = self.save_link("https://example.test/%d/" % index + "a" * 800)
            self.tag({"workspace_id": "w1", "link_seq": seq})
        full = self.tagged(LINKS, limit=3)
        cap = self.json_size(full) - 1
        with patch.dict(LIMITS, summary_utf8_bytes=cap):
            answer = self.tagged(LINKS, limit=3)
        self.assertEqual(answer["total"], 3)
        self.assertLessEqual(self.json_size(answer), cap)
        self.assertEqual(len(answer["items"]), 2)
        self.assertIsNotNone(answer["next_cursor"])
