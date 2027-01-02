from __future__ import annotations

import json
from unittest.mock import patch

from aim_next import store as store_module
from aim_next.topic_pins import _key
from reader_fixture import ReaderCase
import test_topic_images as images
import test_topic_pins_1260 as originals


OUTCOME = {"kind": "workspace", "id": "w1"}


class PicturePagePinsCase(ReaderCase):
    post = images.TopicImagesCase.post
    ready = images.TopicImagesCase.ready
    set_pin = originals.TopicPinsCase.set_pin
    pins = originals.TopicPinsCase.pins

    def setUp(self):
        super().setUp()
        self.ready("photo", "one.png")
        self.root = self.post("", attachments=[{"id": "photo"}])

    def picture(self, mid, aid="photo", pinned=True, actor="owner", topic="t1"):
        return self.command("topic_pin.set", {"kind": "picture", "pinned": pinned},
                            {"topic_id": topic, "message_id": mid, "attachment_id": aid}, actor=actor)

    def file_pin(self, mid, aid, pinned=True, actor="owner", topic="t1"):
        return self.command("topic_pin.set", {"kind": "file", "pinned": pinned},
                            {"topic_id": topic, "message_id": mid, "attachment_id": aid}, actor=actor)

    def test_file_pins_keep_each_carried_attachment_separate(self):
        for aid in ("west", "east"):
            self.ready(aid, aid + ".pdf", content_type="application/pdf", data=b"%PDF-1.4\n" + aid.encode())
        self.ready("notes", "notes.txt", content_type="text/plain", data=b"two routes")
        aids = ["west", "east", "notes"]
        mid = self.post("Routes", attachments=[{"id": aid} for aid in aids + ["photo"]])
        self.committed(self.picture(mid))
        for aid in aids:
            self.assertTrue(self.committed(self.file_pin(mid, aid))["changed"])
            self.assertFalse(self.committed(self.file_pin(mid, aid))["changed"])
            self.rejected(self.picture(mid, aid), "FORBIDDEN")
        photo, west, east, notes = self.pins()
        self.assertEqual(photo["kind"], "picture")
        for pin, aid, mime in zip([west, east, notes], aids, ["application/pdf", "application/pdf", "text/plain"]):
            self.assertEqual((pin["kind"], pin["root_id"], pin["attachment_id"]), ("file", mid, aid))
            self.assertEqual(pin["source_ref"], {"kind": "message", "id": mid})
            self.assertEqual(pin["mime_type"], mime)
            self.assertEqual(pin["title"], pin["attachment"]["name"])
            self.assertEqual(pin["size_bytes"], pin["attachment"]["size_bytes"])
            with self.store.open_media("owner", {"media_id": aid, "source_ref": pin["source_ref"]}) as media:
                self.assertEqual(media.descriptor["sha256"], pin["attachment"]["sha256"])
        self.assertTrue(self.committed(self.file_pin(mid, "west", False))["changed"])
        self.assertEqual(self.pins(), [photo, east, notes])
        self.rejected(self.set_pin(mid, "file"), "INVALID_ARGUMENT")
        for bad in ("", None, 1):
            self.rejected(self.file_pin(mid, bad), "INVALID_ARGUMENT")
        self.rejected(self.file_pin(mid, "elsewhere"), "FORBIDDEN")
        self.rejected(self.file_pin(self.root, "east"), "FORBIDDEN")

    def test_file_pin_follows_visibility_trash_and_moves_without_leaking_metadata(self):
        self.other_topic()
        self.participation("other-reader", True)
        self.ready("notes", "notes.txt", content_type="text/plain", data=b"route")
        files = [{"id": "notes"}]
        hidden = self.post("Private", whisper=True, addressees=["agent-a"], attachments=files)
        self.rejected(self.file_pin(hidden, "notes", actor="other-reader"), "FORBIDDEN")
        reply = self.post("Here", attachments=files, reply_to=self.root)
        self.rejected(self.file_pin(reply, "notes", topic="t2"), "FORBIDDEN")
        for actor in ("owner", "other-reader"):
            self.committed(self.file_pin(reply, "notes", actor=actor))
        self.assertEqual(self.pins()[0]["root_id"], self.root)
        for revision, trashed in enumerate([True, False]):
            self.committed(self.command("stack.trash", {"trashed": trashed}, {"message_id": self.root},
                                        {"trash_revision": revision}))
            self.assertEqual(len(self.pins()), int(not trashed))
            if trashed:
                self.rejected(self.file_pin(reply, "notes"), "INVALID_ARGUMENT")
        self.committed(self.command("stack.move", {"topic_id": "t2"}, {"message_id": self.root},
                                    {"source_topic_id": "t1", "move_revision": 0}))
        moved, = self.pins()
        self.assertEqual(set(moved), {"kind", "id", "attachment_id", "pinned_ms", "moved", "destination"})
        self.assertEqual(moved["destination"]["id"], "t2")
        self.assertEqual(self.pins("other-reader"), [])
        self.committed(self.file_pin(reply, "notes", False, actor="other-reader"))

    def test_file_pin_survives_edit_hold_and_only_reclaims_a_lost_file_slot(self):
        self.ready("notes", "notes.txt", content_type="text/plain", data=b"notes")
        mid = self.post("Review this", attachments=[{"id": "notes"}])
        self.committed(self.file_pin(mid, "notes"))
        self.committed(self.command("message.edit_open", {"holder": "writer"}, {"message_id": mid}))
        self.assertEqual(self.pins(), [])
        self.rejected(self.file_pin(mid, "notes"), "FORBIDDEN")
        with patch("aim_next.topic_pins.MAX_PINS", 1):
            self.rejected(self.picture(self.root), "PIN_LIMIT")
            self.committed(self.command("message.edit_close", {"holder": "writer"}, {"message_id": mid}))
            self.assertEqual(self.pins()[0]["attachment_id"], "notes")
            self.sql("INSERT INTO attachment_removals VALUES ('notes','owner',1234,'remove-notes')")
            self.committed(self.picture(self.root))
        self.assertEqual([p["attachment_id"] for p in self.pins()], ["photo"])

    def test_edit_session_signal_targets_only_the_saved_carrier_even_while_held(self):
        self.committed(self.file_pin(self.root, "photo"))
        other = self.post("Notes")
        scope = {"kind": "actor", "id": "owner"}
        for action in ("open", "close"):
            cursor = self.store.view("owner", "changes", {"scope": scope})["checkpoint"]
            for mid in (other, self.root):
                self.committed(self.command("message.edit_" + action, {"holder": "writer"}, {"message_id": mid}))
            summary = self.store.view("owner", "topic_pins", {"topic_id": "t1"})
            self.assertTrue(summary["has_attachment_pins"])
            self.assertEqual(len(summary["pins"]), int(action == "close"))
            page = self.store.view("owner", "changes", {"scope": scope, "cursor": cursor, "pin_topic": "t1"})
            self.assertEqual([i["pin_hit"] for i in page["items"] if i["resource_kind"] == "edit_session"], [False, True])

    def test_file_pin_kind_is_part_of_identity_and_requires_saved_attachment_id(self):
        self.committed(self.picture(self.root))
        self.committed(self.file_pin(self.root, "photo"))
        self.assertEqual([pin["kind"] for pin in self.pins()], ["picture", "file"])
        self.committed(self.file_pin(self.root, "photo", False))
        self.assertEqual([pin["kind"] for pin in self.pins()], ["picture"])
        malformed = [{"kind": "file", "id": self.root, "pinned_ms": 1}]
        self.sql("UPDATE metadata SET value=? WHERE key=?", (json.dumps(malformed), _key("owner", "t1")))
        self.rejected(self.file_pin(self.root, "photo"), "PIN_STORE_INVALID")

    def test_file_pins_disappear_on_retraction_withdrawal_and_attachment_removal(self):
        self.ready("notes", "notes.txt", content_type="text/plain", data=b"private notes")
        for verb in ("retract", "unsend", "withdraw", "remove"):
            args = dict(intent="ask", addressees=["agent-a"]) if verb == "withdraw" else {}
            mid = self.post("Notes", attachments=[{"id": "notes"}], **args)
            self.committed(self.file_pin(mid, "notes"))
            if verb == "remove":
                self.sql("INSERT INTO attachment_removals VALUES ('notes','owner',1234,'remove-notes')")
            else:
                self.committed(self.command("message." + verb, target={"message_id": mid}))
            self.assertEqual(self.pins(), [])
            self.rejected(self.file_pin(mid, "notes"), "FORBIDDEN")
            self.committed(self.file_pin(mid, "notes", pinned=False))

    def page(self, item, pinned=True, actor="owner", topic="t1"):
        return self.command("topic_pin.set", {"kind": "page", "pinned": pinned},
                            {"topic_id": topic, "item_id": item}, actor=actor)

    def other_topic(self):
        self.committed(self.command("opening.save", {
            "workspace_id": "w1", "topic_id": "t2", "title": "Another topic",
            "participants": [], "body": "", "attachments": [],
        }, target={"opening_id": "new"}, expected={"opening_revision": 0}))
        self.committed(self.command("opening.publish", target={"opening_id": "new"}, expected={"opening_revision": 1}))

    def test_order_private_persistence_and_separate_identities(self):
        self.participation("other-reader", True)
        self.ready("second", "one.gif", content_type="image/gif")
        reply = self.post("Reply", reply_to=self.root, attachments=[{"id": "photo"}, {"id": "second"}])
        self.committed(self.memory(item=self.root, title="Same id as opening"))
        for mid, kind in [(self.root, "dossier"), (self.root, "cover"), (reply, "message")]:
            self.committed(self.set_pin(mid, kind))
        original = self.pins()
        before = self.public_state()
        for pinned, changed in [(True, True), (True, False), (False, True), (False, False), (True, True)]:
            for mid, aid in [(self.root, "photo"), (reply, "second"), (reply, "photo")]:
                receipt = self.committed(self.picture(mid, aid, pinned))
                self.assertEqual(receipt, dict(topic_id="t1", message_id=mid, kind="picture",
                                               attachment_id=aid, pinned=pinned, changed=changed))
            self.assertEqual(self.committed(self.page(self.root, pinned)),
                             dict(topic_id="t1", item_id=self.root, kind="page", pinned=pinned, changed=changed))
        self.assertEqual(self.public_state(), before)
        self.assertEqual(self.pins("other-reader"), [])
        saved = json.loads(self.sql("SELECT value FROM metadata WHERE key=?", (_key("owner", "t1"),))[0][0])
        self.assertEqual([p["kind"] for p in saved], ["dossier", "cover", "message", "picture", "picture", "picture", "page"])
        for p in saved:
            fields = {"id", "kind", "pinned_ms"}
            self.assertEqual(set(p), fields | {"attachment_id", "image_count_at_pin"} if p["kind"] == "picture" else fields)
        rows = self.pins()
        self.assertEqual(rows[:3], original)
        photo, gif, again, page = rows[3:]
        self.assertEqual([p["root_id"] for p in (photo, gif, again)], [self.root] * 3)
        self.assertEqual((gif["title"], gif["mime_type"], gif["id"]), ("one.gif", "image/gif", reply))
        self.assertEqual(gif["source_ref"], {"kind": "message", "id": reply})
        with self.store.open_media("owner", {"media_id": gif["attachment"]["id"], "source_ref": gif["source_ref"]}) as resource:
            self.assertEqual(resource.descriptor["name"], gif["title"])
        self.assertEqual(page["title"], "Same id as opening")
        self.committed(self.picture(reply, "second", False))
        self.assertEqual(self.pins(), original + [photo, again, page])

    def test_scope_human_reader_and_exact_target_shape(self):
        self.other_topic()
        self.committed(self.memory(item="p"))
        self.participation("other-reader", True)
        hidden = self.post("Private", whisper=True, addressees=["agent-a"], attachments=[{"id": "photo"}])
        self.rejected(self.picture(hidden, actor="other-reader"), "FORBIDDEN")
        self.rejected(self.picture(self.root, topic="t2"), "FORBIDDEN")
        self.rejected(self.picture(self.post("Does not carry photo")), "FORBIDDEN")
        self.ready("file", "notes.txt", content_type="text/plain", data=b"notes")
        self.rejected(self.picture(self.post("", attachments=[{"id": "file"}]), "file"), "FORBIDDEN")
        self.rejected(self.page("p", topic="t2"), "FORBIDDEN")
        conversation = self.sql("SELECT id FROM topics WHERE workspace_id='w1' AND kind='conversation'")[0][0]
        for kind, target in [("picture", dict(message_id=self.root, attachment_id="photo")), ("page", dict(item_id="p"))]:
            args = dict(kind=kind, pinned=True)
            # These targets belong to t1, outside the Conversation's pin scope.
            self.rejected(self.command("topic_pin.set", args, dict(target, topic_id=conversation)), "FORBIDDEN")
            target["topic_id"] = "t1"
            self.rejected(self.command("topic_pin.set", args, target, actor="agent-a"), "FORBIDDEN")
            self.rejected(self.command("topic_pin.set", args, dict(target, extra=True)), "INVALID_ARGUMENT")
            envelope = self.envelope("topic_pin.set", target, args)
            with patch("aim_next.delegation.ENABLED", True):
                delegated = dict(envelope, for_actor="owner", for_workspace="w1")
                self.rejected(self.store.command("agent-a", delegated), "DELEGATION_SCOPE")
        self.rejected(self.set_pin(self.root, "picture"), "INVALID_ARGUMENT")
        self.rejected(self.picture(self.root, aid=""), "INVALID_ARGUMENT")
        self.assertEqual(self.pins(), [])

    def test_reader_needs_outcome_access_and_current_page_in_scope(self):
        self.participation("other-reader", True)
        self.committed(self.memory(item="local", actor="owner", draft=True))
        self.committed(self.memory(item="shared", scope=OUTCOME, title="Private outcome"))
        self.committed(self.page("local", actor="other-reader"))
        self.assertEqual(self.pins("other-reader")[0]["scope_kind"], "topic")
        self.committed(self.page("local"))
        self.rejected(self.page("shared", actor="other-reader"), "FORBIDDEN")
        self.committed(self.page("shared"))
        self.committed(self.memory(item="shared", revision=1, title="Latest"))
        row = self.pins()[1]
        self.assertEqual((row["title"], row["scope_kind"], row["scope_id"], row["revision"]), ("Latest", "workspace", "w1", 2))
        self.committed(self.command("memory.move", {"owner_scope": OUTCOME}, {"item_id": "local"}, {"item_revision": 1}))
        self.assertEqual(self.pins("other-reader"), [])
        self.assertEqual(self.pins()[0]["scope_kind"], "workspace")
        self.committed(self.page("local", False))
        self.committed(self.page("local", False, actor="other-reader"))
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Other", "team": ["agent-a"]}))
        self.committed(self.command("memory.move", {"owner_scope": {"kind": "workspace", "id": "w2"}},
                                    {"item_id": "shared"}, {"item_revision": 2}))
        self.assertEqual(self.pins(), [])
        self.rejected(self.page("shared"), "FORBIDDEN")
        self.committed(self.page("shared", False))

    def test_archived_outcome_stays_readable_and_pins_are_private(self):
        self.committed(self.memory(item="p", scope=OUTCOME))
        version = self.sql("SELECT version FROM workspaces WHERE id='w1'")[0][0]
        self.committed(self.command("outcome.end_set", {"state": "archived"}, {"workspace_id": "w1"},
                                    {"workspace_revision": version}))
        before = self.public_state()
        self.committed(self.page("p"))
        self.committed(self.picture(self.root))
        self.assertEqual([p["id"] for p in self.pins()], ["p", self.root])
        self.assertEqual(before, self.public_state())

    def test_page_pin_projects_card_words_before_the_160_character_cut(self):
        ids = ["c-%032x" % i for i in range(8)]
        marker = "<!-- theseus-card: " + json.dumps({"id": ids[0], "aliases": ids[1:], "color": None}) + " -->"
        self.assertGreater(len(marker), 160)
        invalid = marker.replace("null", '"invalid"')
        cases = [
            ("~~~\rNotes\n" + marker + "\nPier", "~~~\rNotes\nPier"),
            ("~~~\u2028Notes\n" + marker + "\nPier", "~~~\u2028Notes\nPier"),
            ("~~~\u2029Notes\n" + marker + "\nPier", "~~~\u2029Notes\nPier"),
            ("Pier\n\n" + marker + "\r", "Pier"),
            ("~~~\r\n" + marker + "\r\n~~~", "~~~\r\n" + marker[:155]),
            ("\ufeff" + marker + "\ufeff\n\nPier", "Pier"),
            ("\x85" + marker, ("\x85" + marker)[:160]),
            (marker + "\x85", marker[:160]),
            ("x" * 155 + "\n" + " " * 8 + marker + "\nDock", "x" * 155 + "\nDock"),
            ("\t\u00a0" * 500 + marker + "\n\nPier", "Pier"),
            (" " * 170 + invalid, " " * 160),
            (marker + "\n\n" + "Z" * 16000, "Z" * 160),
            (marker + "\n\nAt the pier", "At the pier"),
            ("Meet here\n\n" + marker, "Meet here"),
            (marker, ""),
            (marker + "\r\n\r\n" + "🌊" * 200, "🌊" * 160),
            ("x" * 158 + "\n" + marker + "\nZ", "x" * 158 + "\nZ"),
            ("x" * 159 + "\r\n\r\n" + marker, "x" * 159),
            (marker + "\n\n" + marker + "\n\nHere", "\n\nHere"),
            ("~~~\n" + marker + "\n~~~", "~~~\n" + marker[:156]),
            (invalid, invalid[:160]),
            ("<!-- theseus-card: {} -->", "<!-- theseus-card: {} -->"),
        ]
        for i, (body, _) in enumerate(cases):
            item = "page-" + str(i)
            self.committed(self.memory(item=item, title="Plan", body=body))
            self.committed(self.page(item))
        pins = {p["id"]: p for p in self.pins()}
        for i, (_, expected) in enumerate(cases):
            with self.subTest(case=i):
                pin = pins["page-" + str(i)]
                self.assertEqual(pin["title"], "Plan")
                self.assertEqual(pin["excerpt"], expected)
                self.assertNotIn("body", pin)

    def test_page_tile_uses_bounded_current_words_and_their_edit_time(self):
        self.committed(self.memory(item="note", body="Yesterday"))
        self.committed(self.page("note"))
        self.committed(self.memory(item="note", revision=1, title="ø" * 300, body="First line\n" + "x" * 5000))
        pin, = self.pins()
        self.assertEqual(pin["title"], "ø" * 300)
        self.assertEqual(pin["excerpt"], "First line\n" + "x" * 149)
        self.assertNotIn("body", pin)
        edited = self.sql("SELECT o.recorded_ms FROM memory_revisions r JOIN operations o "
                          "ON o.id=r.operation_id AND o.actor_id=r.author_id WHERE r.item_id='note' AND r.revision=2")[0][0]
        self.assertGreater(edited, 0)
        self.assertEqual(pin["edited_ms"], edited)
        self.assertFalse(pin["title_cut"])
        self.committed(self.memory(item="note", revision=2, title="z" * 513))
        updated, = self.pins()
        self.assertEqual(updated["title"], "z" * 512)
        self.assertTrue(updated["title_cut"])

    def test_private_pin_cursor_tracks_only_saved_outcome_pages_including_restore(self):
        self.committed(self.set_pin(self.root))
        self.committed(self.memory(item="shared", scope=OUTCOME))
        self.committed(self.page("shared"))
        scope = {"kind": "actor", "id": "owner"}
        cursor = self.store.view("owner", "changes", {"scope": scope})["checkpoint"]
        self.committed(self.memory(item="different", scope=OUTCOME))
        self.committed(self.command("memory.delete", {"deleted": True}, {"item_id": "shared"}, {"item_revision": 1}))
        self.assertEqual([p["id"] for p in self.pins()], [self.root])
        self.committed(self.command("memory.delete", {"deleted": False}, {"item_id": "shared"}, {"item_revision": 2}))
        plain = self.store.view("owner", "changes", {"scope": scope, "cursor": cursor})
        self.assertNotIn("pin_workspace", str(plain))
        signals = []
        while cursor:
            page = self.store.view("owner", "changes", {"scope": scope, "cursor": cursor, "limit": 1, "pin_topic": "t1"})
            signals.extend(i["resource_id"] for i in page["items"] if i["resource_kind"] == "pin_workspace")
            self.assertNotIn("shared", str(page))
            cursor = page["continuation"]
        self.assertEqual(signals, ["t1", "t1"])

    def test_page_delete_restore_and_unpin_after_loss(self):
        self.committed(self.memory(item="page"))
        self.committed(self.page("page"))
        for revision, deleted in enumerate([True, False, True], start=1):
            self.committed(self.command("memory.delete", {"deleted": deleted}, {"item_id": "page"}, {"item_revision": revision}))
            self.assertEqual([p["id"] for p in self.pins()], [] if deleted else ["page"])
        self.rejected(self.page("page"), "FORBIDDEN")
        self.assertTrue(self.committed(self.page("page", False))["changed"])
        self.assertFalse(self.committed(self.page("page", False))["changed"])

    def test_file_pin_never_inherits_picture_follow_or_update_state_on_a_shared_carrier(self):
        author = "agent-a"
        for aid in ("first", "last"):
            self.ready(aid, aid + ".png", actor=author, data=(images.MEDIA / "one.png").read_bytes())
        mid = self.post("Trail", actor=author, attachments=[{"id": "first"}])
        self.committed(self.picture(mid, "first"))
        self.committed(self.file_pin(mid, "first"))
        self.committed(self.command("message.edit", {"body": "New trail", "attachments": [{"id": "first"}, {"id": "last"}]},
                                    {"message_id": mid}, {"message_revision": 1}, actor=author))
        picture, file = self.pins()
        self.assertEqual(picture["latest_attachment"]["id"], "last")
        self.assertEqual(picture["update_message"]["revision"], 2)
        self.assertEqual(file["attachment"]["id"], "first")
        self.assertEqual(file["size_bytes"], file["attachment"]["size_bytes"])
        self.assertFalse({"latest_attachment", "update_message", "image_count_at_pin"} & file.keys())
        self.committed(self.picture(mid, "first", False))
        self.assertEqual(self.pins(), [file])

    def test_file_pin_rejects_picture_count_metadata(self):
        self.committed(self.file_pin(self.root, "photo"))
        key = _key("owner", "t1")
        saved = json.loads(self.sql("SELECT value FROM metadata WHERE key=?", (key,))[0][0])
        saved[0]["image_count_at_pin"] = 1
        self.sql("UPDATE metadata SET value=? WHERE key=?", (json.dumps(saved), key))
        self.rejected(self.file_pin(self.root, "photo", False), "PIN_STORE_INVALID")

    def test_picture_pin_follows_only_verified_images_added_after_pinning(self):
        author = "agent-a"
        for aid in ("first", "second", "third", "fourth", "last"):
            self.ready(aid, aid + ".png", actor=author, data=(images.MEDIA / "one.png").read_bytes())
        self.ready("file", "notes.txt", actor=author, content_type="text/plain", data=b"notes")
        files = [{"id": aid} for aid in ("first", "file", "second", "third")]
        mid = self.post("Trail", actor=author, attachments=files)
        self.committed(self.picture(mid, "first"))
        self.committed(self.picture(mid, "second"))
        key = _key("owner", "t1")
        saved = json.loads(self.sql("SELECT value FROM metadata WHERE key=?", (key,))[0][0])
        self.assertEqual([p["image_count_at_pin"] for p in saved], [3, 3])
        # A pin saved by an older release has no baseline and stays exact.
        del saved[1]["image_count_at_pin"]
        self.sql("UPDATE metadata SET value=? WHERE key=?", (json.dumps(saved), key))
        first, legacy = self.pins()
        self.assertEqual(first["attachment"]["id"], "first")
        self.assertNotIn("latest_attachment", first)
        self.assertEqual(first["update_message"]["author_id"], author)
        self.committed(self.command("message.refresh", target={"message_id": mid}, expected={"message_revision": 1}))
        self.assertEqual(self.pins()[0]["update_message"]["acts"]["message_refresh"]["state"], "pending")
        for rev, aid in enumerate(("fourth", "last"), 1):
            files.append({"id": aid})
            self.committed(self.command("message.edit", {"body": "Trail " + aid, "attachments": files},
                                        {"message_id": mid}, {"message_revision": rev}, actor=author))
            self.assertFalse(self.committed(self.picture(mid, "first"))["changed"])
            first, legacy = self.pins()
            self.assertEqual(first["image_count_at_pin"], 3)
            self.assertEqual(first["attachment_id"], "first")
            self.assertEqual(first["latest_attachment"]["id"], aid)
            self.assertEqual((first["latest_attachment"]["width"], first["latest_attachment"]["height"]), (1, 1))
            self.assertEqual(first["update_message"]["revision"], rev + 1)
            self.assertEqual(first["update_message"]["acts"]["message_refresh"]["state"], "completed")
            self.assertNotIn("latest_attachment", legacy)
            self.assertEqual(legacy["attachment"]["id"], "second")
        self.sql("INSERT INTO attachment_removals VALUES ('last','owner',1234,'remove-last')")
        self.assertEqual(self.pins()[0]["latest_attachment"]["id"], "fourth")
        self.committed(self.picture(mid, "first", False))
        self.committed(self.picture(mid, "first"))
        self.assertEqual(self.pins()[1]["image_count_at_pin"], 4)
        self.assertNotIn("latest_attachment", self.pins()[1])

    def test_picture_follows_current_attachments_and_permanent_removal(self):
        self.ready("new", "one.png")
        self.committed(self.picture(self.root))
        # A stale index alone cannot make the picture part of this message.
        self.sql("INSERT INTO message_file_carriers VALUES ('new','t1',?)", (self.root,))
        self.rejected(self.picture(self.root, "new"), "FORBIDDEN")

        def edit(ids):
            return self.command("message.edit", {"body": "New", "attachments": [{"id": i} for i in ids]},
                                {"message_id": self.root}, {"message_revision": 1})
        self.rejected(edit(["new"]), "INVALID_ARGUMENT")  # Edits append images, never drop the original.
        self.committed(edit(["photo", "new"]))
        self.committed(self.picture(self.root, "new"))
        self.assertEqual([p["attachment_id"] for p in self.pins()], ["photo", "new"])
        # The operator command currently removes documents only. Exercise
        # the durable removal marker independently of that admission rule.
        self.sql("INSERT INTO attachment_removals VALUES ('photo','owner',1234,'remove-photo')")
        self.assertEqual([p["attachment_id"] for p in self.pins()], ["new"])
        self.rejected(self.picture(self.root), "FORBIDDEN")
        self.assertTrue(self.committed(self.picture(self.root, pinned=False))["changed"])
        self.assertFalse(self.committed(self.picture(self.root, pinned=False))["changed"])

    def test_retraction_unsend_and_withdrawal_hide_only_the_lost_pictures(self):
        for verb in ("retract", "unsend", "withdraw"):
            args = dict(intent="ask", addressees=["agent-a"]) if verb == "withdraw" else {}
            mid = self.post("Gone", attachments=[{"id": "photo"}], **args)
            self.committed(self.picture(mid))
            self.committed(self.command("message." + verb, target={"message_id": mid}))
            self.assertEqual(self.pins(), [])
            self.rejected(self.picture(mid), "FORBIDDEN")
            self.committed(self.picture(mid, pinned=False))

    def test_reply_picture_tracks_trash_and_readable_move_without_source_metadata(self):
        self.other_topic()
        self.participation("other-reader", True)
        reply = self.post("", attachments=[{"id": "photo"}], reply_to=self.root)
        for actor in ("owner", "other-reader"):
            self.committed(self.picture(reply, actor=actor))

        def trash(state, revision):
            self.committed(self.command("stack.trash", {"trashed": state}, {"message_id": self.root}, {"trash_revision": revision}))
            answer = self.store.view("owner", "topic_pins", {"topic_id": "t1"})
            self.assertEqual(answer["has_trashed_pins"], state)
            self.assertEqual(len(answer["pins"]), int(not state))
        trash(True, 0)
        self.rejected(self.picture(self.root), "INVALID_ARGUMENT")
        self.rejected(self.picture(reply), "INVALID_ARGUMENT")
        trash(False, 1)
        self.committed(self.command("stack.move", {"topic_id": "t2"}, {"message_id": self.root},
                                    {"source_topic_id": "t1", "move_revision": 0}))
        row, = self.pins()
        self.assertTrue(row["moved"])
        self.assertEqual(row["destination"], {"id": "t2", "workspace_id": "w1", "title": "Another topic"})
        self.assertNotIn("attachment", row)
        self.assertNotIn("one.png", str(row))
        self.assertEqual(self.pins("other-reader"), [])
        self.assertEqual(self.pins(topic="t2"), [])
        self.committed(self.picture(reply, pinned=False, actor="other-reader"))
        self.committed(self.picture(reply, pinned=False))

    def test_first_picture_read_records_exposure_and_an_edit_hold_keeps_the_slot(self):
        self.participation("other-reader", True)
        self.committed(self.picture(self.root, actor="other-reader"))
        self.assertEqual(self.pins("other-reader")[0]["id"], self.root)
        self.rejected(self.command("message.unsend", target={"message_id": self.root}), "MESSAGE_SEEN")
        self.committed(self.command("message.edit_open", {"holder": "writer"}, {"message_id": self.root}))
        self.assertEqual(self.pins("other-reader"), [])
        self.rejected(self.picture(self.root), "FORBIDDEN")
        with patch("aim_next.topic_pins.MAX_PINS", 1):
            self.rejected(self.set_pin(self.root, actor="other-reader"), "PIN_LIMIT")
        self.committed(self.command("message.edit_close", {"holder": "writer"}, {"message_id": self.root}))
        self.assertEqual(self.pins("other-reader")[0]["id"], self.root)

    def test_stale_store_does_not_grant_access_and_malformed_entries_fail_closed(self):
        self.participation("other-reader", True)
        hidden = self.post("Private", whisper=True, addressees=["agent-a"], attachments=[{"id": "photo"}])
        self.committed(self.memory(item="p", scope=OUTCOME))
        key = _key("other-reader", "t1")
        picture = dict(id=hidden, kind="picture", pinned_ms=1, attachment_id="photo")
        page = dict(id="p", kind="page", pinned_ms=2)
        self.sql("INSERT INTO metadata VALUES (?,?)", (key, json.dumps([picture, page])))
        self.assertEqual(self.pins("other-reader"), [])
        for malformed in [[dict(picture, image_count_at_pin=n)] for n in (0, -1, True, "3", None)] + [
                          [picture, picture], [dict(page, attachment_id="photo")], [dict(picture, attachment_id=None)],
                          [dict(id=self.root, pinned_ms=1, kind="picture")]]:
            self.sql("UPDATE metadata SET value=? WHERE key=?", (json.dumps(malformed), key))
            self.rejected(self.page("p", False, actor="other-reader"), "PIN_STORE_INVALID")

    def test_mixed_cap_reclaims_lost_targets_and_reads_in_batches(self):
        def traced():
            original, calls = store_module._connect, []

            def trace(*args, **kwargs):
                db, runtime = original(*args, **kwargs)
                db.set_trace_callback(calls.append)
                return db, runtime
            with patch.object(store_module, "_connect", trace):
                rows = self.pins()
            return len(calls), rows
        self.committed(self.set_pin(self.root))
        self.committed(self.set_pin(self.root, "cover"))
        mids = []
        for n in range(24):
            mid = self.post(str(n), attachments=[{"id": "photo"}], reply_to=self.root)
            mids.append(mid)
            self.committed(self.picture(mid))
            self.committed(self.memory(item=str(n)))
            self.committed(self.page(str(n)))
            if n == 0:
                small, _ = traced()
        full, rows = traced()
        self.assertEqual(len(rows), 50)
        self.assertEqual(small, full)
        self.rejected(self.set_pin(mids[-1], "message"), "PIN_LIMIT")
        self.committed(self.command("message.retract", target={"message_id": mids[0]}))
        self.committed(self.command("memory.delete", {"deleted": True}, {"item_id": "0"}, {"item_revision": 1}))
        self.committed(self.set_pin(mids[-1], "message"))
        self.committed(self.picture(self.root))
        self.rejected(self.set_pin(mids[1], "message"), "PIN_LIMIT")
        after = self.pins()
        self.assertEqual(after[:-2], rows[:2] + rows[4:])
        self.assertEqual([(p["kind"], p["id"]) for p in after[-2:]], [("message", mids[-1]), ("picture", self.root)])
