from __future__ import annotations

"""Invented private messages, opt-ins and reader output only."""

import base64
import hashlib
import json
import os
import sqlite3
from unittest.mock import patch

from aim_next import imessage_chats as chats, imessage_reply
from aim_next.contract import Refusal
from aim_next.imessage_intake import Intake, _wake
from aim_next.profile import read_binding
from test_imessage_intake import (ADDRESS, ASSISTANT, GROUP_ALIAS, GROUP_DIGEST, GUEST_MEMBER,
                                  GUID, OTHER, RELAY, TEXT, IntakeFixture)

PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")


class ImageCase(IntakeFixture):
    def setUp(self):
        super().setUp()
        from aim_next.imessage_images import ImageInbox, Grant
        imessage_reply.configure(self.store, person="owner", alias="synthetic", recipient=ADDRESS)
        self.bind_group()
        self.now = self.data["sent_ms"] + 500
        self.box = ImageInbox(ASSISTANT, clock=lambda: self.now)
        self.direct = Grant("direct-1", "synthetic", hashlib.sha256(ADDRESS.encode()).hexdigest(),
                            5, self.now - 1000)
        self.group = Grant("group-1", GROUP_ALIAS, GROUP_DIGEST, 5, self.now - 1000)
        self.box.authorize([self.direct, self.group])
        self.relay = Intake(read_binding(self.profile(RELAY)), self.spool, image_ticket=self.box.ticket)
        self.reader = Intake(read_binding(self.profile(ASSISTANT)), self.spool, images=self.box)

    def bundle(self, event, **changes):
        path = self.replies / (event["guid"] + ".json")
        self.put(path, event)
        info = path.stat()
        grant = self.direct if event["v"] == 1 else self.group
        item = dict(v=1, grant=grant.token, assistant=ASSISTANT, scope=grant.scope,
                    generation=event["generation"], alias=event["alias"], guid=event["guid"],
                    sent_ms=event["sent_ms"], device=info.st_dev, inode=info.st_ino,
                    event_sha256=hashlib.sha256(path.read_bytes()).hexdigest(),
                    images=[base64.b64encode(PNG).decode()])
        return dict(item, **changes)

    def test_one_private_wake_and_only_checked_read_for_each_route(self):
        for event in [self.data, self.group_event(OTHER)]:
            key = event["guid"]
            packet = self.bundle(event)
            self.assertTrue(self.box.stage(packet))
            self.relay.receive(key)
            self.relay.receive(key)
            for _ in range(2):
                result = self.reader.read(key)
                self.assertEqual(result["event"], event)
                self.assertEqual([image.data for image in result["images"]], [PNG])
                self.assertNotIn("PNG", repr(result["images"]))
                with self.assertRaises(TypeError):
                    json.dumps(result)
                audience = result["reply_context"]["reply_audience"]
                self.assertEqual(audience == "Everyone in the group chat", event["v"] == 2)
            self.assertEqual(self.reader.fetch(key), event)
            self.assertNotIn("images", self.read_tool(key, ok=True))
            for actor in ("agent-b", RELAY):
                with self.assertRaises(Refusal):
                    Intake(read_binding(self.profile(actor)), self.spool, images=self.box).read(key)
            self.assertTrue(self.reader.process(key)["skipped"])
            self.assertNotIn("images", self.reader.read(key))
            self.assertFalse(self.box.ticket(key, ASSISTANT, self.spool.stamp(key)))
        with sqlite3.connect(self.path) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM messages WHERE author_id=?", (RELAY,)).fetchone()[0], 2)
            dump = "\n".join(db.iterdump())
            for private in (TEXT, base64.b64encode(PNG).decode(), "direct-1", "group-1"):
                self.assertNotIn(private, dump)

    def test_no_grant_no_upgrade_wrong_recipient_or_unverified_bytes(self):
        packet = self.bundle(self.data)
        for change in [dict(assistant="agent-b"), dict(grant="missing"), dict(generation=4),
                       dict(scope=GROUP_DIGEST), dict(sent_ms=self.direct.since_ms),
                       dict(images=[]), dict(images=packet["images"] * 5), dict(images=["!"]),
                       dict(images=["YWJj"]), dict(v=True), dict(path="private")]:
            self.assertFalse(self.box.stage(dict(packet, **change)), change)
        self.relay.receive(GUID)
        self.assertTrue(self.box.stage(packet))
        self.relay.receive(GUID)
        self.assertNotIn("images", self.reader.read(GUID))
        self.assertNotIn("images", self.reader._read("assistant", lambda db, b: _wake(db, b, GUID)))

    def test_membership_lease_or_consent_loss_during_read(self):
        packet = self.bundle(self.group_event())
        self.assertTrue(self.box.stage(packet))
        self.relay.receive(GUID)
        original = self.box.open
        def race(*args):
            images = original(*args)
            self.box.authorize([self.direct])
            return images
        with patch.object(self.box, "open", race):
            self.assertNotIn("images", self.reader.read(GUID))
        self.box.authorize([self.direct, self.group])
        self.assertNotIn("images", self.reader.read(GUID))
        with sqlite3.connect(self.path) as db:
            chat = chats._chat(db, GROUP_ALIAS)
            chats._save(db, dict(chat, state="stopped"))
        with self.assertRaises(Refusal):
            self.reader.read(GUID)

    def test_image_expiry_and_replay_conflict_keep_text(self):
        packet = self.bundle(self.data)
        self.assertTrue(self.box.stage(packet))
        self.assertTrue(self.box.stage(packet))
        self.relay.receive(GUID)
        self.assertIn("images", self.reader.read(GUID))
        self.assertFalse(self.box.stage(dict(packet, images=packet["images"] * 2)))
        self.assertNotIn("images", self.reader.read(GUID))
        self.assertFalse(self.box.stage(packet))
        self.assertTrue(self.box.stage(self.bundle(self.group_event(OTHER))))
        self.relay.receive(OTHER)
        self.now = self.data["sent_ms"] + 86_400_000
        self.assertNotIn("images", self.reader.read(OTHER))
        self.assertEqual(self.box.queued_bytes, 0)

    def test_wrong_file_or_fingerprint_cannot_supply_an_image(self):
        for event, change in [(self.data, dict(inode=1)), (self.group_event(OTHER), dict(event_sha256="0"*64))]:
            self.assertTrue(self.box.stage(self.bundle(event, **change)))
            self.relay.receive(event["guid"])
            self.assertNotIn("images", self.reader.read(event["guid"]))
