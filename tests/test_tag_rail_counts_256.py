from __future__ import annotations

from aim_next import media_removal
from reader_fixture import ReaderCase
import test_topic_images


class TagRailCountsCase(ReaderCase):
    ready = test_topic_images.TopicImagesCase.ready

    def post(self, body, topic="t1", actor="owner", **args):
        return self.committed(self.command("message.post", dict(body=body, **args),
                                           {"topic_id": topic}, actor=actor))["message_id"]

    def tag(self, target, name="Keep"):
        self.committed(self.command("stack.tag", {"name": name, "applied": True}, target, {"tag_revision": 0}))

    def aside(self, message):
        through = self.sql("SELECT seq FROM messages WHERE id=?", (message,))[0][0]
        self.committed(self.command("stack.aside", {"through": through}, {"message_id": message}, {"aside_revision": 0}))

    def views(self, topic, name, actor="owner"):
        count = 0
        for view in ("topic_open_dossiers_by_tag", "dossier_archive_by_tag", "topic_files_by_tag",
                     "topic_pages_by_tag", "topic_links_by_tag"):
            cursor = None
            while True:
                page = self.store.view(actor, view, dict(topic_id=topic, name=name, limit=1,
                                      **({"cursor": cursor} if cursor is not None else {})))
                if view == "topic_links_by_tag" and page.get("error", {}).get("code") == "FORBIDDEN":
                    break
                self.assertNotIn("error", page, page)
                count += len(page["items"])
                cursor = page["next_cursor"]
                if cursor is None:
                    break
        return count

    def parity(self, topic="t1", name="Keep", expected=None):
        params = {"topic_id": topic}
        actual = self.views(topic, name)
        if expected is not None:
            self.assertEqual(actual, expected)
        key = name.casefold()
        panel = self.store.view("owner", "dossier_archive", params)["tag_folds"]
        tag_rows = {entry["key"]: entry for entry in panel["items"]}
        self.assertEqual(key in tag_rows, actual > 0)
        if actual:
            self.assertEqual(tag_rows[key]["count"], min(actual, 100))
            self.assertEqual(tag_rows[key]["count_more"], actual > 100)
        bar = self.store.view("owner", "dossier_archive_by_tag", dict(params, name=name))["tag_folds"]
        self.assertEqual(bar["selected_count"], {"key": key, "count": min(actual, 100), "count_more": actual > 100})
        self.assertEqual(bar["items"], panel["items"])
        self.assertEqual(bar["total"], panel["total"])

    def test_aggregate_tracks_every_narrowed_resource_when_writers_change_it(self):
        opened, archived = self.post("Open dossier"), self.post("Archived dossier")
        self.tag({"message_id": opened})
        self.tag({"message_id": archived})
        self.aside(archived)
        self.ready("notes", "notes.txt", content_type="text/plain", data=b"kept notes")
        carrier = self.post("File carrier", attachments=[{"id": "notes"}])
        self.tag({"media_id": "notes", "topic_id": "t1"})
        self.committed(self.memory("page"))
        self.tag({"page_id": "page", "topic_id": "t1"})
        link = self.committed(self.command("workspace.link_set", {"url": "https://example.test/", "title": "Saved", "removed": False},
                              {"workspace_id": "w1"}, {"link_revision": 0}))["link"]["seq"]
        self.tag({"link_seq": link, "workspace_id": "w1"})
        self.parity(expected=5)

        self.committed(self.command("stack.trash", {"trashed": True}, {"message_id": opened}, {"trash_revision": 0}))
        self.parity(expected=4)
        self.committed(self.command("message.edit_open", {"holder": "fixture"}, {"message_id": carrier}))
        self.parity(expected=3)
        self.committed(self.command("message.edit_close", {"holder": "fixture"}, {"message_id": carrier}))
        self.parity(expected=4)
        removal = media_removal.plan(self.store, "owner", {"media_ids": ["notes"]})
        media_removal.remove(self.store, "owner", dict(removal, operation_id="remove-notes"))
        self.parity(expected=3)
        self.committed(self.command("memory.move", {"owner_scope": {"kind": "workspace", "id": "w1"}},
                                    {"item_id": "page"}, {"item_revision": 1}, op="move-page"))
        self.parity(expected=2)
        self.committed(self.command("memory.transfer.undo", target={"transfer_id": "move-page"},
                                    expected={"item_revision": 2}))
        self.parity(expected=3)
        self.committed(self.command("workspace.link_batch_remove", {"targets": [{"url": "https://example.test/", "revision": 1}]},
                                    {"workspace_id": "w1"}, op="remove-link"))
        self.parity(expected=2)
        self.committed(self.command("workspace.link_batch_undo", target={"workspace_id": "w1", "operation_id": "remove-link"}))
        self.parity(expected=3)

    def test_conversation_counts_open_and_archived_dossiers_and_outcome_links(self):
        topic = self.sql("SELECT id FROM topics WHERE workspace_id='w1' AND kind='conversation'")[0][0]
        opened = self.post("Conversation item", topic=topic)
        archived = self.post("Archived Conversation item", topic=topic)
        for root in (opened, archived):
            self.tag({"message_id": root})
        self.tag({"message_id": opened}, "Conversation only")
        self.aside(archived)
        self.parity(topic, expected=2)
        self.parity(topic, name="Conversation only", expected=1)
        topic_panel = self.store.view("owner", "dossier_topic_tags", {"topic_id": topic})
        self.assertEqual(topic_panel["total"], 2)
        link = self.committed(self.command("workspace.link_set", {"url": "https://example.test/", "title": "Saved", "removed": False},
                              {"workspace_id": "w1"}, {"link_revision": 0}))["link"]["seq"]
        self.tag({"link_seq": link, "workspace_id": "w1"})
        self.parity(topic, expected=3)
        self.parity(expected=1)
        self.assertEqual(self.store.view("agent-b", "dossier_archive_by_tag", {"topic_id": topic, "name": "Keep"})["error"]["code"],
                         "FORBIDDEN")
        workspace = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]
        self.committed(self.command("workspace.member_set", {"actor_id": "other-reader", "present": True},
                                    {"workspace_id": "w1"}, {"workspace_revision": workspace["version"]}))
        self.post("Another reader reopens the dossier", topic=topic, actor="other-reader", reply_to=archived)
        self.parity(topic, expected=3)

    def test_first_panel_and_bar_count_files_past_the_first_page_and_off_panel_tags(self):
        media_ids = [f"file-{index}" for index in range(25)]
        for media in media_ids:
            self.ready(media, "notes.txt", content_type="text/plain", data=b"tagged notes")
        for index in range(0, len(media_ids), 3):
            self.post("File carrier", attachments=[{"id": media} for media in media_ids[index:index + 3]])
        for media in media_ids:
            self.tag({"media_id": media, "topic_id": "t1"})
        for index in range(7):
            self.tag({"message_id": self.post(f"Dossier {index}")}, f"Extra {index}")

        args = {"topic_id": "t1", "name": "Keep"}
        first = self.store.view("owner", "topic_files_by_tag", args)
        second = self.store.view("owner", "topic_files_by_tag", dict(args, cursor=first["next_cursor"]))
        self.assertEqual((first["total"], len(first["items"]), len(second["items"])), (25, 24, 1))
        panel = self.store.view("owner", "dossier_archive_by_tag", args)["tag_folds"]
        self.assertEqual(panel["total"], 8)
        self.assertNotIn("keep", {row["key"] for row in panel["items"]})
        self.assertEqual(panel["selected_count"], {"key": "keep", "count": 25, "count_more": False})
        next_panel = self.store.view("owner", "dossier_topic_tags",
                                     {"topic_id": "t1", "cursor": panel["next_cursor"]})
        keep = next(row for row in next_panel["items"] if row["key"] == "keep")
        self.assertEqual((keep["count"], keep["count_more"]), (25, False))
