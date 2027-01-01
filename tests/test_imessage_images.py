from __future__ import annotations

"""Invented private messages, opt-ins and reader output only."""

import base64
import hashlib
import json
import sqlite3
import uuid
from unittest.mock import patch

from aim_next import imessage_chats as chats, imessage_reply
from aim_next.contract import Refusal
from aim_next.imessage_intake import Intake, _wake
from aim_next.profile import read_binding
from test_imessage_intake import (ADDRESS, ASSISTANT, GROUP_ALIAS, GROUP_DIGEST,
                                  GUID, OTHER, RELAY, TEXT, IntakeFixture)

PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")


class ImageCase(IntakeFixture):
    def setUp(self):
        super().setUp()
        from aim_next.imessage_images import ImageInbox, Grant
        imessage_reply.configure(self.store, person="owner", alias="synthetic", recipient=ADDRESS)
        self.bind_group()
        self.now = self.data["sent_ms"] + 500
        directory = self.root / "candidates"
        directory.mkdir()
        directory.chmod(0o2750)
        self.candidate = directory / (GROUP_DIGEST + ".json")
        self.observed = dict(v=1, digest=GROUP_DIGEST, display_name="Fixture Chat", first_seen_ms=self.now - 3000,
                             guid="iMessage;+;fixture", identifier="fixture", members=["+15555550012", ADDRESS])
        self.put(self.candidate, self.observed)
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
                    sha256=[hashlib.sha256(PNG).hexdigest()], images=[base64.b64encode(PNG).decode()])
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
            self.assertFalse(self.box.stage(packet))
            self.assertEqual(self.box.queued_bytes, 0)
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
                       dict(images=[]), dict(images=packet["images"] * 5), dict(images=["!"]), dict(sha256=["0"*64]),
                       dict(images=["YWJj"]), dict(v=True), dict(path="private")]:
            self.assertFalse(self.box.stage(dict(packet, **change)), change)
        self.relay.receive(GUID)
        self.assertTrue(self.box.stage(packet))
        self.relay.receive(GUID)
        self.assertNotIn("images", self.reader.read(GUID))
        self.assertNotIn("images", self.reader._read("assistant", lambda db, b: _wake(db, b, GUID)))

    def test_refuse_corrupt_png_even_with_matching_digest_on_both_routes(self):
        broken = PNG[:-1]
        for event in [self.data, self.group_event(OTHER)]:
            packet = self.bundle(event, images=[base64.b64encode(broken).decode()],
                                 sha256=[hashlib.sha256(broken).hexdigest()])
            self.assertFalse(self.box.stage(packet))
            self.assertEqual(self.box.queued_bytes, 0)
            self.relay.receive(event["guid"])
            result = self.reader.read(event["guid"])
            self.assertEqual(result["event"], event)
            self.assertNotIn("images", result)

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
        self.assertFalse(self.box.stage(dict(packet, images=packet["images"] * 2, sha256=packet["sha256"] * 2)))
        self.assertNotIn("images", self.reader.read(GUID))
        self.assertFalse(self.box.stage(packet))
        self.assertTrue(self.box.stage(self.bundle(self.group_event(OTHER))))
        self.relay.receive(OTHER)
        self.now = self.data["sent_ms"] + 86_400_000
        self.assertNotIn("images", self.reader.read(OTHER))
        self.assertEqual(self.box.queued_bytes, 0)

    def test_membership_loss_or_rediscovery_invalidates_outstanding_images(self):
        for key in (GUID, OTHER):
            self.assertTrue(self.box.stage(self.bundle(self.group_event(key))))
            self.relay.receive(key)
        self.candidate.unlink()
        self.assertNotIn("images", self.reader.read(GUID))
        self.put(self.candidate, dict(self.observed, first_seen_ms=self.now))
        self.assertNotIn("images", self.reader.read(OTHER))
        self.assertEqual(self.box.queued_bytes, 0)

    def test_wrong_file_or_fingerprint_cannot_supply_an_image(self):
        for event, change in [(self.data, dict(inode=1)), (self.group_event(OTHER), dict(event_sha256="0"*64))]:
            self.assertTrue(self.box.stage(self.bundle(event, **change)))
            self.relay.receive(event["guid"])
            self.assertNotIn("images", self.reader.read(event["guid"]))

    def test_stale_lease_during_checkout_discards_the_set(self):
        original = self.box.open

        def lapse(*args):
            result = original(*args)
            self.put(self.status, dict(self.lease, enabled=False))
            return result

        for event in [self.data, self.group_event(OTHER)]:
            self.put(self.status, self.lease)
            self.assertTrue(self.box.stage(self.bundle(event)))
            self.relay.receive(event["guid"])
            with patch.object(self.box, "open", lapse), self.assertRaises(Refusal):
                self.reader.read(event["guid"])
            self.assertEqual(self.box.queued_bytes, 0)

    def test_rollback_and_queue_limits(self):
        packet = self.bundle(self.data)
        with patch("aim_next.imessage_images.MIB", 20):
            # 68-byte image, an 80-byte single limit and 160-byte total.
            self.assertTrue(self.box.stage(packet))
            many = dict(packet, images=packet["images"] * 3, sha256=packet["sha256"] * 3)
            self.assertFalse(self.box.stage(dict(many, guid=OTHER)))
            for _ in range(17):
                self.assertTrue(self.box.stage(dict(packet, guid=str(uuid.uuid4()).upper())))
            self.assertFalse(self.box.stage(dict(packet, guid=OTHER)))
            self.assertEqual(self.box.queued_bytes, 18 * len(PNG))
        self.relay.receive(GUID)
        self.box.authorize([])
        self.assertEqual(self.box.queued_bytes, 0)
        self.assertFalse(self.box.stage(packet))
        self.assertNotIn("images", self.reader.read(GUID))
        self.assertEqual(self.reader.fetch(GUID), self.data)
        self.box.authorize([self.direct])
        self.assertFalse(self.box.stage(packet))
        self.assertNotIn("images", self.reader.read(GUID))
        self.assertEqual(self.box.queued_bytes, 0)

    def test_twin_before_relay_scan_or_during_read_suppresses_images(self):
        twin = dict(self.observed, guid="iMessage;+;second", identifier="second")
        twin["digest"] = hashlib.sha256("\n".join([twin["guid"], *twin["members"]]).encode()).hexdigest()
        path = self.candidate.with_name(twin["digest"] + ".json")
        for key in (GUID, OTHER):
            self.assertTrue(self.box.stage(self.bundle(self.group_event(key))))
            self.relay.receive(key)
        self.put(path, twin)
        with patch.object(self.box, "open", side_effect=AssertionError("access before approval")):
            self.assertNotIn("images", self.reader.read(GUID))
        path.unlink()
        original = self.box.open

        def change(*args):
            images = original(*args)
            self.put(path, twin)
            return images

        with patch.object(self.box, "open", change):
            self.assertNotIn("images", self.reader.read(OTHER))
        self.assertEqual(self.box.queued_bytes, 0)

    def test_replacement_inbox_cannot_upgrade_an_existing_wake(self):
        from aim_next.imessage_images import ImageInbox
        packet = self.bundle(self.data)
        self.assertTrue(self.box.stage(packet))
        self.relay.receive(GUID)
        self.assertIn("images", self.reader.read(GUID))
        fresh = ImageInbox(ASSISTANT, clock=lambda: self.now)
        fresh.authorize([self.direct])
        self.assertTrue(fresh.stage(packet))
        self.reader.images = fresh
        self.assertNotIn("images", self.reader.read(GUID))
        self.assertEqual(fresh.queued_bytes, 0)
