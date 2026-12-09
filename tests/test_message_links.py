from __future__ import annotations

import hashlib
import io
import json
from pathlib import Path
import unittest
from unittest.mock import patch

from aim_next import store as store_module
from aim_next.message_links import message_links
from aim_next.migrations import migrate
from reader_fixture import ReaderCase


FIXTURES = Path(__file__).parent / "fixtures"
ARTIFACT = "https://claude.ai/artifact/sketch"
PREVIEW = "https://fixture.test/preview/one"


class ParserCase(unittest.TestCase):
    def test_core_matches_browser_fixture(self):
        for case in json.loads((FIXTURES / "shared_message_links.json").read_text()):
            with self.subTest(name=case["name"]):
                found = [dict(url=url, title=title, kind=kind, position=index)
                         for url, title, kind, index in message_links(case["body"])]
                self.assertEqual(found, case["items"])


class MessageLinkCase(ReaderCase):
    def post(self, body, actor="owner", topic="t1", **args):
        return self.committed(self.command("message.post", dict(args, body=body),
                              target={"topic_id": topic}, actor=actor))["message_id"]

    def edit(self, message, body, **args):
        self.committed(self.command("message.edit", dict(args, body=body), target={"message_id": message},
                                    expected={"message_revision": 1}))

    def links(self, actor="owner", topic="t1", **args):
        page = self.store.view(actor, "topic_links", dict(args, topic_id=topic))
        self.assertNotIn("error", page, page)
        return page

    def test_post_edit_backfill_and_repeat_schema_cycle_use_latest_words(self):
        changed = self.post(f"[Sketch]({ARTIFACT})")
        self.assertEqual(self.sql("SELECT url,title,kind FROM message_links"), [(ARTIFACT, "Sketch", "ARTIFACT")])
        self.edit(changed, f"[After edit]({PREVIEW})")
        self.assertEqual(self.sql("SELECT url,title,kind FROM message_links"), [(PREVIEW, "After edit", "PREVIEW")])
        old = self.post(ARTIFACT)
        for _ in range(2):
            self.assertEqual(migrate(self.path, "test-instance", self.binding, "95")["schema_version"], "95")
            self.assertEqual(self.sql("SELECT name FROM sqlite_master WHERE name='message_links'"), [])
            self.assertEqual(migrate(self.path, "test-instance", self.binding)["from_version"], "95")
            rows = self.links()["items"]
            self.assertEqual([(r["message_id"], r["url"]) for r in rows], [(old, ARTIFACT), (changed, PREVIEW)])
        self.assertEqual(self.source({"kind": "message", "id": changed})["revision"], 2)

    def test_visibility_and_held_edits_do_not_supply_topic_names_or_titles(self):
        self.participation("agent-b", True)
        self.participation("other-reader", True)
        public = self.post(PREVIEW)
        whisper = self.post(f"[Private title]({PREVIEW})", whisper=True, addressees=["agent-a"])
        self.rejected(self.store.view("outsider", "topic_links", {"topic_id": "t1"}), "FORBIDDEN")
        self.assertEqual([row["message_id"] for row in self.links("agent-a")["items"]], [whisper, public])
        seen = self.links("agent-b")["items"]
        self.assertEqual([(r["message_id"], r["title"], r["topic_title"]) for r in seen],
                         [(public, "fixture.test/preview/one", "fixture.test/preview/one")])
        self.assertTrue(self.links()["items"][0]["whisper"])
        hidden = self.post(ARTIFACT)
        self.committed(self.command("message.edit_open", {"holder": "desk"}, target={"message_id": hidden}))
        self.assertNotIn(ARTIFACT, [row["url"] for row in self.links("agent-a")["items"]])
        self.assertIn(ARTIFACT, [row["url"] for row in self.links("other-reader")["items"]])
        self.committed(self.command("message.retract", target={"message_id": hidden}))
        self.assertNotIn(ARTIFACT, [row["url"] for row in self.links()["items"]])
        ask = self.post(f"Which {ARTIFACT}?", intent="ask", addressees=["agent-a"])
        self.assertIn(ask, [row["message_id"] for row in self.links()["items"]])
        self.committed(self.command("message.withdraw", target={"message_id": ask}))
        self.assertNotIn(ask, [row["message_id"] for row in self.links()["items"]])

    def test_both_dedupe_scopes_keep_the_latest_source_and_earlier_title_across_pages(self):
        root = self.post(f"[First title]({ARTIFACT})")
        independent = self.post(ARTIFACT)
        newest = self.post(f"{ARTIFACT} {PREVIEW}", reply_to=root)
        page = self.links(limit=1)
        self.assertEqual(page["items"][0]["title"], "First title")
        self.assertEqual(page["items"][0]["topic_title"], "First title")
        self.assertEqual((page["items"][0]["message_id"], page["items"][0]["root_id"]), (newest, root))
        self.assertTrue(page["items"][0]["topic_first"])
        second = self.links(limit=1, cursor=page["next_cursor"])
        self.assertEqual(second["items"][0]["url"], PREVIEW)
        third = self.links(limit=1, cursor=second["next_cursor"])
        self.assertEqual(third["items"][0]["message_id"], independent)
        self.assertFalse(third["items"][0]["topic_first"])
        self.assertEqual(third["items"][0]["title"], "claude.ai/artifact/sketch")
        self.assertIsNone(third["next_cursor"])

    def test_reading_an_earlier_title_exposes_its_source_as_well_as_the_newest_share(self):
        self.participation("other-reader", True)
        named = self.post(f"[Older title]({PREVIEW})")
        bare = self.post(PREVIEW)
        link, = self.links("other-reader", limit=1)["items"]
        self.assertEqual((link["message_id"], link["topic_title_source_id"]), (bare, named))
        self.assertEqual({row[0] for row in self.sql("SELECT message_id FROM message_first_exposures WHERE by='other-reader'")},
                         {named, bare})
        for source in (named, bare):
            self.rejected(self.command("message.unsend", target={"message_id": source}), "MESSAGE_SEEN")

    def test_join_changes_root_and_move_changes_topic_for_an_existing_link(self):
        source = self.post(ARTIFACT)
        joined = self.post(PREVIEW)
        self.committed(self.command("stack.join", {"into": source}, {"message_id": joined}, {"join_revision": 0}))
        self.assertEqual({r["root_id"] for r in self.links()["items"]}, {source})
        draft = self.save_draft("other-draft", {"kind": "new_topic", "id": "other-opening", "workspace_id": "w1"},
                                "other-topic", "Destination",
                                opening={"workspace_id": "w1", "title": "Destination", "participants": ["agent-a"]})
        self.committed(draft)
        self.committed(self.prepare("other-draft", "other-topic", submission="other-s", send_op="open-other"))
        self.committed(self.command("topic.create_and_send", {"submission_id": "other-s"},
                                    {"topic_id": "other-topic"}, op="open-other"))
        self.committed(self.command("stack.move", {"topic_id": "other-topic"}, {"message_id": source},
                                    {"source_topic_id": "t1", "move_revision": 0}))
        self.assertEqual(self.links()["items"], [])
        self.assertEqual({r["message_id"] for r in self.links(topic="other-topic")["items"]}, {source, joined})

    def media(self, media_id, data, content_type):
        operation = "publish-" + media_id
        self.committed(self.command("media.begin", {
            "name": media_id, "content_type": content_type, "size_bytes": len(data),
            "sha256": hashlib.sha256(data).hexdigest(), "publish_operation_id": operation,
        }, target={"media_id": media_id}, expected={"media_revision": 0}))
        self.committed(self.store.publish_media("owner", self.envelope("media.publish", {"media_id": media_id}, {},
                                                                      {"media_revision": 1}, op=operation),
                                                io.BytesIO(data)))
        return {"id": media_id}

    def put_cover(self, root, payload):
        self.committed(self.command("stack.cover", {"nature": "Build", "payload": {
            "text": "The result", "kind": "answer", "message_id": payload,
        }}, target={"message_id": root}, expected={"cover_revision": 0}, actor="agent-a"))

    def test_payload_images_are_batched_and_respect_source_and_attachment_visibility(self):
        image = self.media("fixture.png", (FIXTURES / "media" / "one.png").read_bytes(), "image/png")
        note = self.media("note.txt", b"plain file", "text/plain")
        root = self.post("Picture dossier")
        answer = self.post("A picture", reply_to=root, attachments=[note])
        self.edit(answer, f"A picture and {PREVIEW}", attachments=[note, image])
        self.assertEqual(self.links()["items"][0]["message_id"], answer)
        text = self.post("Non-image file", attachments=[note])
        empty = self.post("No file")
        hidden = self.post("Hidden picture", whisper=True, addressees=["agent-a"], attachments=[image])
        for first, deliverable in ((root, answer), (text, text), (empty, empty), (hidden, hidden)):
            self.put_cover(first, deliverable)
        self.participation("agent-b", True)
        self.rejected(self.store.view("agent-b", "dossier_cover", {"message_id": hidden}), "FORBIDDEN")

        queries, connect = [], store_module._connect
        def tracing(*args, **kwargs):
            db, runtime = connect(*args, **kwargs)
            db.set_trace_callback(queries.append)
            return db, runtime

        with patch.object(store_module, "_connect", side_effect=tracing):
            page = self.store._view("owner", "topic_messages", {"topic_id": "t1"}, marks=False)
        self.assertEqual(sum("SELECT m.id,a.value FROM json_each" in line for line in queries), 1)
        by_id = {item["id"]: item for item in page["items"]}
        cover = by_id[root]["acts"]["cover"]
        self.assertEqual(cover["payload"]["image"], by_id[answer]["attachments"][1])
        direct = self.store.view("owner", "dossier_cover", {"message_id": root})
        self.assertEqual(direct["cover"]["payload"]["image"], by_id[answer]["attachments"][1])
        positions = self.store.view("owner", "stack_positions", {"topic_id": "t1", "message_ids": [answer]})
        self.assertEqual(positions["items"][0]["stack_position"]["cover"]["payload"]["image"],
                         by_id[answer]["attachments"][1])
        for mid in (text, empty):
            self.assertNotIn("image", by_id[mid]["acts"]["cover"]["payload"])
        self.assertIn("image", by_id[hidden]["acts"]["cover"]["payload"])
        self.committed(self.command("message.retract", target={"message_id": answer}))
        self.assertNotIn("image", self.store.view("owner", "dossier_cover", {"message_id": root})["cover"]["payload"])
        self.sql("INSERT INTO attachment_removals VALUES (?,'owner',1,'remove-fixture-image')", (image["id"],))
        self.assertNotIn("image", self.store.view("owner", "dossier_cover", {"message_id": hidden})["cover"]["payload"])
