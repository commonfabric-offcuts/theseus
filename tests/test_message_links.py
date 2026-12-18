from __future__ import annotations

from pathlib import Path
import unittest
from unittest.mock import patch

from aim_next import store as store_module
from aim_next.message_links import backfill_message_links, backfill_message_links_v2, message_links
from aim_next.migrations import STEPS, migrate
from reader_fixture import ReaderCase
import test_topic_images
from tests.migration_fixtures import everything, schema
from tools.ci_known_reds import read_json


ARTIFACT = "https://claude.ai/artifact/sketch"
PREVIEW = "https://fixture.test/preview/one"
WEB = "https://example.test/garden?sort=new#spring"
BEFORE_LINKS = next(step[0] for step in STEPS if backfill_message_links in step[2])
BEFORE_WEB = next(step[0] for step in STEPS if backfill_message_links_v2 in step[2])


class ParserCase(unittest.TestCase):
    def test_web_links_keep_the_url_limits_after_encoding(self):
        self.assertEqual(message_links("https://example.test/" + "a" * 4096), [])
        self.assertEqual(message_links("https://example.test/" + "é" * 700), [])

    def test_core_matches_browser_fixture(self):
        for case in read_json(Path(__file__).parent / "./fixtures/shared_message_links.json"):
            with self.subTest(name=case["name"]):
                found = [dict(url=url, title=title, kind=kind, position=index)
                         for url, title, kind, index in message_links(case["body"])]
                self.assertEqual(found, case["items"])


class MessageLinkCase(ReaderCase):
    ready = test_topic_images.TopicImagesCase.ready

    def post(self, body, actor="owner", topic="t1", **args):
        return self.committed(self.command("message.post", dict(args, body=body),
                              target={"topic_id": topic}, actor=actor))["message_id"]

    def edit(self, message, body, *, revision=1, **args):
        self.committed(self.command("message.edit", dict(args, body=body), target={"message_id": message},
                                    expected={"message_revision": revision}))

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
            self.assertEqual(migrate(self.path, "test-instance", self.binding, BEFORE_LINKS)["schema_version"], BEFORE_LINKS)
            self.assertEqual(self.sql("SELECT name FROM sqlite_master WHERE name='message_links'"), [])
            self.assertEqual(migrate(self.path, "test-instance", self.binding)["from_version"], BEFORE_LINKS)
            rows = self.links()["items"]
            self.assertEqual([(r["message_id"], r["url"]) for r in rows], [(old, ARTIFACT), (changed, PREVIEW)])
        self.assertEqual(self.source({"kind": "message", "id": changed})["revision"], 2)

    def test_ordinary_links_follow_visible_messages_and_refresh_on_edit(self):
        self.participation("other-reader", True)
        first = self.post(f"[Garden]({WEB})")
        self.post("[Private](http://private.example/)", whisper=True, addressees=["agent-a"])
        row, = self.links("other-reader")["items"]
        self.assertEqual((row["kind"], row["url"], row["title"], row["message_id"]),
                         ("WEB", WEB, "Garden", first))
        self.assertEqual([r["url"] for r in self.links()["items"]], ["http://private.example/", WEB])
        self.edit(first, "Now see http://example.test/new.")
        self.assertEqual([r["url"] for r in self.links("other-reader")["items"]], ["http://example.test/new"])

    def test_web_index_backfills_latest_words_without_replacing_the_original_table(self):
        from tools.landing import rehearsal_checks

        message = self.post("https://obsolete.example/")
        self.edit(message, f"[Garden]({WEB}) {PREVIEW} http://example.test/ {ARTIFACT}")
        layout = schema(self.path)
        current = everything(self.path)
        original = [(PREVIEW, 0), (ARTIFACT, 1)]
        expanded = [(WEB, 0), (PREVIEW, 1), ("http://example.test/", 2), (ARTIFACT, 3)]
        legacy = "SELECT url,position FROM message_links ORDER BY position"
        self.assertEqual(self.sql(legacy), original)
        migrate(self.path, "test-instance", self.binding, BEFORE_WEB)
        before = rehearsal_checks.snapshot(Path(self.path))
        self.assertEqual(self.sql(legacy), original)
        self.assertNotIn("message_links_v2", before["tables"])
        for target in (None, BEFORE_WEB):
            _, written, replaced = rehearsal_checks.migrate(
                self.path, "test-instance", self.binding, target, list(before["tables"]))
            after = rehearsal_checks.snapshot(Path(self.path), before)
            self.assertEqual(rehearsal_checks.changed_tables(
                before, after, written=written, replaced=replaced, restored=target is not None), [])
            self.assertEqual(after["integrity"], ["ok"])
            self.assertEqual(after["broken_references"], [])
            if target is None:
                self.assertEqual(set(after["tables"]) - set(before["tables"]), {"message_links_v2"})
                self.assertEqual(self.sql("SELECT url,position FROM message_links_v2 ORDER BY position"), expanded)
                self.assertEqual(schema(self.path), layout)
                self.assertEqual(everything(self.path), current)
                self.assertEqual(self.links()["items"][0]["title"], "Garden")
        migrate(self.path, "test-instance", self.binding, BEFORE_LINKS)
        migrate(self.path, "test-instance", self.binding, BEFORE_WEB)
        self.assertEqual(self.sql(legacy), original)
        migrate(self.path, "test-instance", self.binding)
        self.assertEqual(everything(self.path), current)

    def test_query_edit_after_balanced_parentheses_refreshes_the_whole_destination(self):
        self.participation("other-reader", True)
        scope = {"kind": "actor", "id": "other-reader"}
        before = "https://elsewhere.example/a(b)?x=1&y=2"
        after = before.replace("x=1", "x=2")
        mid = self.post(f"[Map]({before}) {PREVIEW}")
        self.assertEqual([row["url"] for row in self.links("other-reader")["items"]], [before, PREVIEW])
        cursor = self.store.view("other-reader", "changes", {"scope": scope})["checkpoint"]
        self.edit(mid, f"[Map]({after}) {PREVIEW}")
        items = self.store.view("other-reader", "changes", {"scope": scope, "cursor": cursor})["items"]
        self.assertEqual([r["resource_id"] for r in items if r["resource_kind"] == "topic_links"], ["t1"])
        self.assertEqual([row["url"] for row in self.links("other-reader")["items"]], [after, PREVIEW])
        migrate(self.path, "test-instance", self.binding, BEFORE_WEB)
        self.assertEqual(self.sql("SELECT url,position FROM message_links WHERE message_id=?", (mid,)), [(PREVIEW, 0)])
        migrate(self.path, "test-instance", self.binding)
        self.assertEqual([row["url"] for row in self.links("other-reader")["items"]], [after, PREVIEW])

    def test_angle_path_query_edits_notify_readers_and_survive_reindexing(self):
        self.participation("other-reader", True)
        scope = {"kind": "actor", "id": "other-reader"}

        def body(x):
            return f"[Map](<https://elsewhere.example/a path(b)?x={x}&y=2!>) {PREVIEW}"

        def check(x):
            rows = self.links("other-reader")["items"]
            self.assertEqual([r["url"] for r in rows], [f"https://elsewhere.example/a%20path(b)?x={x}&y=2!", PREVIEW])
            self.assertEqual(rows[0]["title"], "Map")

        mid = self.post(body(1))
        check(1)
        for revision in (1, 2):
            cursor = self.store.view("other-reader", "changes", {"scope": scope})["checkpoint"]
            self.edit(mid, body(revision + 1), revision=revision)
            items = self.store.view("other-reader", "changes", {"scope": scope, "cursor": cursor})["items"]
            self.assertEqual([r["resource_id"] for r in items if r["resource_kind"] == "topic_links"], ["t1"])
            check(revision + 1)
        migrate(self.path, "test-instance", self.binding, BEFORE_WEB)
        self.assertEqual(self.sql("SELECT url,position FROM message_links WHERE message_id=?", (mid,)), [(PREVIEW, 0)])
        migrate(self.path, "test-instance", self.binding)
        check(3)

    def test_editing_only_web_links_refreshes_readers_and_preserves_rollback_positions(self):
        self.participation("other-reader", True)
        scope = {"kind": "actor", "id": "other-reader"}
        for before, after, changed in ((PREVIEW, f"{WEB} {PREVIEW}", True),
                                       (f"{WEB} {PREVIEW}", PREVIEW, True),
                                       (WEB, "No links left", True),
                                       (WEB, f"Updated words {WEB}", False)):
            with self.subTest(before=before, after=after):
                mid = self.post(before)
                cursor = self.store.view("other-reader", "changes", {"scope": scope})["checkpoint"]
                self.edit(mid, after)
                items = self.store.view("other-reader", "changes", {"scope": scope, "cursor": cursor})["items"]
                self.assertEqual([r["resource_id"] for r in items if r["resource_kind"] == "topic_links"],
                                 ["t1"] if changed else [])
                self.assertEqual(self.sql("SELECT url,position FROM message_links WHERE message_id=?", (mid,)),
                                 [(PREVIEW, 0)] if PREVIEW in after else [])
                self.assertEqual(self.sql("SELECT url,position FROM message_links_v2 WHERE message_id=? ORDER BY position",
                                          (mid,)), [(url, pos) for url, _, _, pos in message_links(after)])

    def test_only_specialized_payload_links_get_a_shared_link_url(self):
        topic, item = "t-" + "a" * 32, "n-" + "b" * 32
        opening = {"opening_id": "garden"}
        self.committed(self.command("opening.save", {
            "workspace_id": "w1", "topic_id": topic, "title": "Garden", "participants": ["agent-a"],
            "body": "Garden plans", "attachments": [],
        }, opening, {"opening_revision": 0}))
        self.committed(self.command("opening.publish", {}, opening, {"opening_revision": 1}))
        self.committed(self.memory(item=item, scope={"kind": "topic", "id": topic}))
        page = f"?topic={topic}&page={item}"
        for url in (WEB, ARTIFACT, PREVIEW, page, "https://github.com/a/b/pull/3/files"):
            root = self.post(url)
            self.committed(self.command("stack.cover", {"nature": "Build", "payload": {
                "text": "Details", "kind": "answer", "message_id": root, "link": url,
            }}, target={"message_id": root}, expected={"cover_revision": 0}, actor="agent-a"))
            payload = self.store.view("owner", "dossier_cover", {"message_id": root})["cover"]["payload"]
            self.assertEqual(payload["link"], url)
            if url == WEB:
                self.assertNotIn("shared_link_url", payload)
            else:
                self.assertEqual(payload["shared_link_url"], url.removesuffix("/files"))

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

    def test_agent_whisper_links_invalidate_only_the_two_readers(self):
        self.participation("other-reader", True)
        question = self.post("Can you share the drawing?", whisper=True, addressees=["agent-a"])
        topic = {"topic_id": "t1"}
        version = self.store.view("owner", "topic", topic)["topic"]["version"]
        scopes = [
            ("owner", {"kind": "actor", "id": "owner"}),
            ("agent-a", {"kind": "actor", "id": "agent-a"}),
            ("other-reader", {"kind": "actor", "id": "other-reader"}),
            ("other-reader", {"kind": "topic", "id": "t1"}),
        ]

        for body, expected in (("Still drawing", []), (ARTIFACT, [ARTIFACT]), (PREVIEW, [PREVIEW, ARTIFACT]),
                               (WEB, [WEB, PREVIEW, ARTIFACT])):
            cursors = [self.store.view(actor, "changes", {"scope": scope})["checkpoint"]
                       for actor, scope in scopes]
            reply = self.committed(self.command(
                "message.post", {"body": body, "whisper": True, "addressees": ["owner"], "reply_to": question,
                                 "reply_without_quote": "Answer the drawing question."},
                target=topic, actor="agent-a"))
            self.assertEqual(reply["topic"]["version"], version)
            self.assertEqual(self.store.view("owner", "topic", topic)["topic"]["version"], version)
            for (actor, scope), cursor in zip(scopes, cursors):
                with self.subTest(actor=actor, scope=scope, body=body):
                    changes = self.store.view(actor, "changes", {"scope": scope, "cursor": cursor})["items"]
                    refreshes = [(item["resource_id"], item["version"]) for item in changes
                                 if item["resource_kind"] == "topic_links"]
                    participant = actor in ("owner", "agent-a")
                    self.assertEqual(refreshes, [("t1", reply["seq"])] if participant and expected else [])
                    if not participant:
                        self.assertEqual(changes, [])
                    self.assertEqual([row["url"] for row in self.links(actor)["items"]],
                                     expected if participant else [])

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

    def test_private_title_provenance_stays_distinct_from_public_latest_share(self):
        self.participation("other-reader", True)
        root = self.post("Open dossier")
        private = self.post(f"[Private wording]({PREVIEW})", reply_to=root, whisper=True, addressees=["agent-a"])
        public = self.post(PREVIEW, reply_to=root)
        owner_link, = self.links()["items"]
        self.assertEqual(owner_link["message_id"], public)
        self.assertFalse(owner_link["whisper"])
        self.assertEqual(owner_link["topic_title_source_id"], private)
        self.assertTrue(owner_link["topic_title_whisper"])
        other_link, = self.links("other-reader")["items"]
        self.assertEqual(other_link["topic_title"], "fixture.test/preview/one")
        self.assertNotIn("topic_title_whisper", other_link)

    def test_only_a_confirmed_notebook_link_gets_its_page_title_and_exact_revision(self):
        topic, page = "t-" + "a" * 32, "n-" + "b" * 32
        self.committed(self.command("opening.save", {
            "workspace_id": "w1", "topic_id": topic, "title": "Plans",
            "participants": [], "body": "Plans", "attachments": [],
        }, target={"opening_id": "656-plans"}, expected={"opening_revision": 0}))
        self.committed(self.command("opening.publish", {}, target={"opening_id": "656-plans"},
                                    expected={"opening_revision": 1}))
        self.committed(self.memory(item=page, actor="owner", scope={"kind": "topic", "id": topic},
                                   title="First plan"))
        self.committed(self.memory(item=page, actor="owner", revision=1, title="Current plan"))
        current = f"?topic={topic}&page={page}"
        older = current + "&revision=1"
        external = "https://other.test/outside" + older
        self.post(f"[Written label]({older}) [Another label]({current}) [External]({external})")
        indexed = {item["url"]: item for item in self.links()["items"]}
        self.assertEqual(indexed[older]["page_target"], older)
        self.assertEqual(indexed[older]["title"], "First plan")
        self.assertEqual(indexed[current]["title"], "Current plan")
        self.assertEqual(indexed[external]["title"], "External")
        self.assertNotIn("page_target", indexed[external])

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
        source = self.post(f"{WEB} {ARTIFACT}")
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

        rows = self.links(topic="other-topic")["items"]
        self.assertEqual([row["url"] for row in rows], [PREVIEW, WEB, ARTIFACT])
        migrate(self.path, "test-instance", self.binding, BEFORE_WEB)
        self.assertEqual(self.sql("SELECT topic_id,url,position FROM message_links ORDER BY seq DESC"),
                         [("other-topic", PREVIEW, 0), ("other-topic", ARTIFACT, 0)])

    def put_cover(self, root, payload):
        self.committed(self.command("stack.cover", {"nature": "Build", "payload": {
            "text": "The result", "kind": "answer", "message_id": payload,
        }}, target={"message_id": root}, expected={"cover_revision": 0}, actor="agent-a"))

    def test_payload_images_are_batched_and_respect_source_and_attachment_visibility(self):
        image, note = {"id": "fixture.png"}, {"id": "note.txt"}
        self.ready(image["id"], "one.png")
        self.ready(note["id"], "note.txt", content_type="text/plain", data=b"plain file")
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
        self.assertEqual(cover["payload"]["author_id"], "owner")
        self.assertEqual(cover["payload"]["sent_ms"], by_id[answer]["sent_ms"])
        self.assertTrue(cover["payload"]["has_other_attachments"])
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
