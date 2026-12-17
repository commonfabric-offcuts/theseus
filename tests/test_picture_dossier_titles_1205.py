from __future__ import annotations

import hashlib
import io
import sqlite3
from unittest.mock import patch

from aim_next import store as storage
from reader_fixture import ReaderCase
import test_media


class PictureDossierTitles(ReaderCase):
    def upload(self, name, content_type, data, actor="owner"):
        media = "picture-title-media-%d" % self.serial
        publish = "publish-" + media
        self.committed(self.command("media.begin", {
            "name": name, "content_type": content_type, "size_bytes": len(data),
            "sha256": hashlib.sha256(data).hexdigest(), "publish_operation_id": publish,
        }, {"media_id": media}, {"media_revision": 0}, actor=actor))
        self.committed(self.store.publish_media(actor, self.envelope(
            "media.publish", {"media_id": media}, {}, {"media_revision": 1}, op=publish), io.BytesIO(data)))
        return {"id": media}

    def picture(self, name="map.png"):
        return self.upload(name, "image/png", test_media.MediaCase.png_fixture(self))

    def post(self, body, *attachments):
        return self.committed(self.command("message.post", {"body": body, "attachments": list(attachments)},
                                           {"topic_id": "t1"}))["message_id"]

    def dock(self):
        page = self.store.view("owner", "topic_open_dossiers", {"topic_id": "t1"})
        self.assertNotIn("error", page, page)
        return {row["root_id"]: row for row in page["items"]}

    def item(self, message):
        page = self.store.view("owner", "topic_messages", {"topic_id": "t1", "message_ids": [message]})
        self.assertNotIn("error", page, page)
        return page["items"][0]

    def test_dock_feed_star_and_reader_share_sender_and_time(self):
        self.sql("UPDATE actors SET name='Tony Fixture' WHERE id='owner'")
        self.sql("UPDATE actors SET name='tOnY Example' WHERE id='agent-a'")
        root = self.post("", *(self.picture("map-%d.png" % index) for index in range(3)))
        item = self.item(root)
        label = {"author_id": "owner", "sender": "Tony Fixture", "sent_ms": item["sent_ms"], "pictures": 3}
        self.assertEqual(item["title_from"], label)
        self.assertEqual(self.dock()[root]["title_from"], label)
        source = self.source({"kind": "message", "id": root})
        self.assertEqual(source["dossier"]["first"]["title_from"], label)
        self.committed(self.command("message.star", {"starred": True}, {"message_id": root}, {"star_revision": 0}))
        stars = self.store.view("owner", "stars", {"topic_id": "t1"})
        self.assertEqual(stars["items"][0]["dossier"]["title_from"], label)
        self.sql("UPDATE actors SET name='Different Example' WHERE id='agent-a'")
        self.assertEqual(self.dock()[root]["title_from"]["sender"], "Tony")
        self.sql("UPDATE actors SET name=? WHERE id='owner'", ("José Fixture",))
        self.sql("UPDATE actors SET name=? WHERE id='agent-a'", ("Jose\u0301 Example",))
        self.assertEqual(self.dock()[root]["title_from"]["sender"], "José Fixture")

    def test_named_and_written_openings_win_and_files_use_their_bare_name(self):
        picture = self.picture()
        file = self.upload("notes.txt", "text/plain", b"Field notes")
        named = self.post("", picture)
        self.committed(self.command("stack.name", {"name": "Harbor map"}, {"message_id": named}, {"name_revision": 0}))
        written = self.post("The map", picture)
        mixed = self.post(" \n ", picture, file)
        quote = self.post("> An earlier map", picture)
        late = self.post("\n" * 2000 + "Later words", picture)
        taken_back = self.post("", picture)
        self.committed(self.command("message.retract", {}, {"message_id": taken_back}))
        dock = self.dock()
        self.assertEqual(dock[named]["title"], "Harbor map")
        self.assertEqual(dock[written]["title"], "The map")
        self.assertEqual(dock[mixed]["title"], "notes.txt")
        self.assertEqual(self.item(mixed)["attachment_name"], "notes.txt")
        for root in (named, written, mixed, quote, late, taken_back):
            self.assertNotIn("title_from", dock[root])

    def test_agent_picture_dossier_uses_the_same_title_on_team_and_for_you(self):
        sender = "agent-a"
        self.sql("UPDATE actors SET name='Tony Fixture' WHERE id=?", (sender,))
        picture = self.upload("map.png", "image/png", test_media.MediaCase.png_fixture(self), actor=sender)
        root = self.committed(self.command("message.post", {
            "body": "", "attachments": [picture], "intent": "ask", "addressees": ["owner"],
            "ask_wait": {"root_id": None, "cover_revision": 0, "questions": [{
                "actor_id": "owner", "text": "Is the map clear?", "options": ["Yes", "No"], "default": "Yes", "reason": None,
            }]},
        }, {"topic_id": "t1"}, actor=sender))["message_id"]
        title = self.item(root)["title_from"]
        team = self.store.view("owner", "workspace_team_agent_dossiers", {
            "workspace_id": "w1", "topic_id": "t1", "actor_id": sender, "wait_cards": True,
        })
        self.assertNotIn("error", team, team)
        waited = next(row for row in team["waiting"]["items"] if row["root_id"] == root)
        self.assertEqual(waited["title_from"], title)
        for_you = self.store.view("owner", "for_you", {"workspace_id": "w1", "window": True})
        self.assertNotIn("error", for_you, for_you)
        item = next(row for row in for_you["items"] if row["root_id"] == root)
        self.assertEqual(item["title_from"], title)

    def test_a_page_reads_each_outcome_roster_and_the_attachment_removals_once(self):
        from aim_next.dossier_attachment_titles import AttachmentTitles

        groups = [[{"id": "media-%d" % number, "content_type": "image/png"}] for number in range(40)]
        with sqlite3.connect(str(self.path)) as db:
            queries = []
            db.set_trace_callback(queries.append)
            titles = AttachmentTitles(db, groups)
            for offset, group in enumerate(groups):
                self.assertEqual(titles.fields("w1", "agent-a", offset, group)["title_from"]["sent_ms"], offset)
        self.assertEqual(sum("FROM workspace_members member" in query for query in queries), 1)
        self.assertEqual(sum("JOIN attachment_removals removal" in query for query in queries), 1)

    def test_dock_titles_use_the_existing_read_and_ignore_removed_files(self):
        asset = self.picture()
        file = self.upload("legend.txt", "text/plain", b"Field notes")
        root = self.post("", asset, file)
        text = self.post("The map")
        connect = storage._connect
        traced = []

        def capture(*args, **kwargs):
            db, facts = connect(*args, **kwargs)
            db.set_trace_callback(traced.append)
            return db, facts

        with patch.object(storage, "_connect", side_effect=capture):
            self.assertEqual(self.dock()[root]["title"], "legend.txt")
        self.assertFalse(any(query.lstrip().startswith("SELECT removal.media_id") for query in traced))
        statement_count = len(traced)
        self.sql("INSERT INTO attachment_removals VALUES (?,'owner',1,'remove-legend')", (file["id"],))
        traced.clear()
        with patch.object(storage, "_connect", side_effect=capture):
            self.assertEqual(self.dock()[root]["title_from"]["pictures"], 1)
        self.assertLessEqual(len(traced), statement_count)
        self.assertFalse(any(query.lstrip().startswith("SELECT a.id,substr(CAST(a.name AS BLOB)") for query in traced))
        self.sql("INSERT INTO attachment_removals VALUES (?,'owner',2,'remove-picture')", (asset["id"],))
        traced.clear()
        with patch.object(storage, "_connect", side_effect=capture):
            items = self.dock()
        self.assertLessEqual(len(traced), statement_count)
        self.assertNotIn("title_from", items[root])
        self.assertEqual(items[text]["title"], "The map")
