from __future__ import annotations

import io
import json
from pathlib import Path
import sqlite3
import struct
from unittest import mock

from aim_next import admin
from aim_next.contract import LIMITS, Refusal
from aim_next.profile import write_profile
from reader_fixture import ReaderCase
import test_media
import test_image_structure
import test_wiki_photos_1116

MEDIA = Path(__file__).parent / "fixtures" / "media"


def rotated(orientation, endian="<", offset=8):
    jpeg = (MEDIA / "progressive.jpg").read_bytes()
    exif = b"Exif\0\0" + (b"II" if endian == "<" else b"MM")
    exif += struct.pack(endian + "HIHHHIH2xI", 42, offset, 1, 0x112, 3, 1, orientation, 0)
    return jpeg[:2] + b"\xff\xe1" + struct.pack(">H", len(exif) + 2) + exif + jpeg[2:]


class ImageDimensionsCase(ReaderCase):
    media = test_media.MediaCase
    begin, ready, publish = media.begin, media.ready, media.publish
    open, status, blob_with_bytes = media.open, media.status, media.blob_with_bytes
    create = test_wiki_photos_1116.WikiPhotosCase.create
    photos = test_wiki_photos_1116.WikiPhotosCase.photos

    def size(self, descriptor, expected):
        self.assertEqual((descriptor.get("width"), descriptor.get("height")), expected, descriptor)
        if expected != (None, None):
            self.assertTrue(all(type(descriptor[key]) is int for key in ("width", "height")))

    def test_real_upload_receipt_view_and_verified_stream(self):
        for name in ("one.gif", "one.webp", "screen.png", "animated.png", "sixteen.png",
                     "palette.png", "progressive.jpg", "multipicture.jpg", "extended.webp", "animated.webp"):
            with self.subTest(name=name):
                kind = "image/" + name.split(".")[1].replace("jpg", "jpeg")
                data = (MEDIA / name).read_bytes()
                envelope, receipt = self.ready(name, data, content_type=kind)
                expected = (1, 1) if name.startswith("one.") else (48, 32)
                self.size(receipt["result"], expected)
                self.size(self.status(name), expected)
                self.size(self.publish(envelope, None)["result"], expected)
                with self.open({"media_id": name}) as resource:
                    self.size(resource.descriptor, expected)

    def test_exif_primary_ifd_both_endian_orders_including_mirrors(self):
        for orientation in range(1, 9):
            with self.subTest(orientation=orientation):
                data = rotated(orientation, "<" if orientation % 2 else ">")
                self.ready("photo-%d" % orientation, data, content_type="image/jpeg")
                self.size(self.status("photo-%d" % orientation), (32, 48) if orientation >= 5 else (48, 32))

    def test_exif_in_png_and_webp_and_lossless_bit_packing(self):
        tiff = rotated(6)[12:38]
        png = (MEDIA / "screen.png").read_bytes()
        png = png[:33] + test_image_structure.png_chunk(b"eXIf", tiff) + png[33:]
        self.ready("png-rotated", png, content_type="image/png")
        self.size(self.status("png-rotated"), (32, 48))
        webp = (MEDIA / "extended.webp").read_bytes()
        pos = webp.index(b"VP8L")
        size = int.from_bytes(webp[pos + 4:pos + 8], "little")
        lossless = webp[pos:pos + 8 + size + size % 2]
        self.ready("lossless", test_image_structure.riff_webp([lossless]), content_type="image/webp")
        self.size(self.status("lossless"), (48, 32))
        chunks = [webp[12:30], webp[30:pos], lossless, test_image_structure.webp_chunk(b"EXIF", tiff)]
        self.ready("webp-rotated", test_image_structure.riff_webp(chunks), content_type="image/webp")
        self.size(self.status("webp-rotated"), (32, 48))

    def test_unknown_size_does_not_change_inline_policy_or_non_images(self):
        for name, data, kind, inline in (
            ("file", rotated(6), "application/octet-stream", False),
            ("bad-gif", b"GIF89a\x10\0\x20\0\0\0\0;", "image/gif", True),
            ("bad-offset", rotated(6, offset=0xffffffff), "image/jpeg", True),
            ("bad-tag", rotated(9), "image/jpeg", True),
        ):
            self.ready(name, data, content_type=kind)
            result = self.status(name)
            self.assertIs(result["inline"], inline)
            self.size(result, (None, None))
        data = (MEDIA / "screen.png").read_bytes()[:-3]
        envelope = self.begin("cut", data, content_type="image/png")
        self.rejected(self.publish(envelope, io.BytesIO(data)), "MEDIA_INVALID")
        self.size(self.status("cut"), (None, None))

    def test_conflicting_jpeg_frames_and_orientation_tags_stay_unknown(self):
        jpeg = (MEDIA / "progressive.jpg").read_bytes()
        pos = jpeg.index(b"\xff\xc2")
        end = pos + 2 + int.from_bytes(jpeg[pos + 2:pos + 4], "big")
        duplicate = jpeg[pos:pos + 7] + b"\0\1" + jpeg[pos + 9:end]
        self.ready("frames", jpeg[:pos] + duplicate + jpeg[pos:], content_type="image/jpeg")
        self.size(self.status("frames"), (None, None))
        first, other = rotated(1), rotated(6)
        conflict = first[:4] + struct.pack(">H", 46) + first[6:20] + b"\2\0" + first[22:34] + other[22:]
        self.ready("tags", conflict, content_type="image/jpeg")
        self.size(self.status("tags"), (None, None))

    def test_frame_outside_canvas_keeps_inline_decision_without_claiming_size(self):
        for name in ("one.gif", "extended.webp", "animated.webp"):
            with self.subTest(name=name):
                data = bytearray((MEDIA / name).read_bytes())
                if name.endswith(".gif"):
                    data[data.index(b",") + 1] = 1  # Move the only frame off screen.
                else:
                    data[24:27] = bytes(3)  # One-pixel canvas with a wider image.
                self.ready(name, bytes(data), content_type="image/" + name.split(".")[1])
                self.assertTrue(self.status(name)["inline"])
                self.size(self.status(name), (None, None))

    def test_messages_openings_and_pages_project_without_rereading_or_rewriting(self):
        self.ready("photo", rotated(6), content_type="image/jpeg")
        sent = self.send("Phone photo", attachments=[{"id": "photo"}])
        mid = sent["id"]
        self.committed(self.memory(actor="owner", attachments=[{"id": "photo"}]))
        self.wiki = self.committed(self.command("wiki.create", {"name": "Port", "purpose": "keeps"},
                                                {"topic_id": "t1"}))["wiki_id"]
        self.page = self.create("Pier", "photo")
        with mock.patch.object(self.store, "_capture_media", side_effect=AssertionError("blob read")):
            topic = {"topic_id": "t1"}
            for page in (self.store.view("owner", "topic_opening", topic)["feed"],
                         self.store.view("owner", "topic_messages", topic)):
                item = next(item for item in page["items"] if item["id"] == mid)
                self.size(item["attachments"][0], (32, 48))
            self.size(self.source(self.memory_ref())["attachments"][0], (32, 48))
            self.size(self.photos()["hero"]["attachment"], (32, 48))
            image = self.store.view("owner", "topic_images", topic)["items"][0]["attachment"]
            self.size(image, (32, 48))
        stored = json.loads(self.sql("SELECT attachments FROM messages WHERE id=?", (mid,))[0][0])[0]
        self.assertEqual(image, dict(stored, width=32, height=48))
        saved = self.store.view("owner", "submission", {"submission_id": sent["submission"]})
        self.assertEqual(saved["attachments"], [stored], "Upload cleanup checks the exact snapshot")
        self.committed(self.memory("copy", actor="owner", attachments=[image]))
        self.committed(self.memory("legacy", actor="owner", attachments=[stored]))
        for fake in (dict(image, width=88), dict(image, height=48.0), dict(stored, width=32)):
            self.rejected(self.memory("wrong", actor="owner", attachments=[fake]), "INVALID_ARGUMENT")

    def test_file_pages_charge_pixels_before_trimming_and_resume_at_the_right_image(self):
        for media_id in ("first", "second"):
            self.ready(media_id, rotated(6), content_type="image/jpeg")
        mid = self.send("Two pictures", attachments=[{"id": "first"}, {"id": "second"}])["id"]
        for media_id in ("first", "second"):
            self.committed(self.command("image.star", {"starred": True},
                                        {"topic_id": "t1", "message_id": mid, "attachment_id": media_id},
                                        {"star_revision": 0}))
        for view in ("topic_files", "image_stars", "topic_images"):
            with self.subTest(view=view):
                args = {"topic_id": "t1"}
                if view == "topic_images":
                    args["include_files"] = True
                full = self.store.view("owner", view, args)
                self.assertEqual(len(full["items"]), 2)
                self.size(full["items"][0]["attachment"], (32, 48))
                budget = self.json_size(full) - 1
                with mock.patch.dict(LIMITS, summary_utf8_bytes=budget):
                    page = self.store.view("owner", view, args)
                    self.assertLessEqual(self.json_size(page), budget)
                    self.assertEqual(page["items"], full["items"][:1])
                    if view != "topic_images":
                        rest = self.store.view("owner", view, dict(args, cursor=page["next_cursor"]))
                        self.assertEqual(rest["items"], full["items"][1:])

    @mock.patch("aim_next.file_tags.TOPIC_FILE_WINDOW", 2)
    def test_file_window_continuation_is_included_in_the_measured_budget(self):
        self.send("Older history")
        for media_id in ("first", "second"):
            self.ready(media_id, rotated(6), content_type="image/jpeg")
            self.send("Phone photo", attachments=[{"id": media_id}])
        args = {"topic_id": "t1"}
        full = self.store.view("owner", "topic_files", args)
        self.assertEqual(len(full["items"]), 2)
        self.assertIsNone(full["next_cursor"][1])
        budget = self.json_size(full) - 1
        with mock.patch.dict(LIMITS, summary_utf8_bytes=budget):
            page = self.store.view("owner", "topic_files", args)
            self.assertLessEqual(self.json_size(page), budget)
            self.assertEqual(page["items"], full["items"][:1])
            rest = self.store.view("owner", "topic_files", dict(args, cursor=page["next_cursor"]))
            self.assertEqual(rest["items"], full["items"][1:])

    def test_message_budget_includes_both_dimensions_and_removal(self):
        self.ready("photo", rotated(6), content_type="image/jpeg")
        self.ready("notes")
        self.send("Pictures", attachments=[{"id": "photo"}, {"id": "notes"}])
        self.send("Additional message")
        self.sql("INSERT INTO attachment_removals VALUES ('notes','owner',1234,'removed-notes')")
        args = {"topic_id": "t1"}
        full = self.store.view("owner", "topic_messages", args)
        files = [a for item in full["items"] for a in item["attachments"]]
        self.size(files[0], (32, 48))
        self.assertEqual(files[1]["removal"]["at_ms"], 1234)
        budget = self.json_size(full) - 1
        with mock.patch.dict(LIMITS, summary_utf8_bytes=budget):
            page = self.store.view("owner", "topic_messages", args)
            self.assertLessEqual(self.json_size(page), budget)
            self.assertEqual(page["items"], full["items"][:-1])

    def test_wiki_photos_also_budget_the_measured_fields(self):
        self.wiki = self.committed(self.command("wiki.create", {"name": "Port", "purpose": "keeps"},
                                                {"topic_id": "t1"}))["wiki_id"]
        self.page = self.create("Pier")
        for name in ("one", "two"):
            self.ready(name, rotated(6), content_type="image/jpeg")
        self.committed(self.memory(self.page["notes_page_id"], actor="owner", revision=1,
                                   attachments=[{"id": "one"}, {"id": "two"}]))
        full = self.photos()
        self.assertEqual(len(full["items"]), 2)
        self.size(full["items"][0]["attachment"], (32, 48))
        with mock.patch.dict(LIMITS, summary_utf8_bytes=self.json_size(full) - 1):
            first = self.photos()
            self.assertEqual(first["items"], full["items"][:1])
            self.assertEqual(self.photos(cursor=first["next_cursor"])["items"], full["items"][1:])

    def forget_sizes(self):
        with sqlite3.connect(str(self.path)) as db:
            db.execute("DELETE FROM metadata WHERE key GLOB 'image_dimensions.v1:*'")

    def test_operator_backfill_pages_over_missing_damaged_and_preexisting_media(self):
        self.ready("a", (MEDIA / "one.png").read_bytes(), content_type="image/png")
        self.ready("b", (MEDIA / "screen.png").read_bytes(), content_type="image/png")
        self.ready("c", rotated(8), content_type="image/jpeg")
        self.ready("d")
        self.begin("e")
        mid = self.send("Already saved", attachments=[{"id": "c"}])["id"]
        self.forget_sizes()
        self.blob_with_bytes((MEDIA / "one.png").read_bytes()).unlink()
        broken = self.blob_with_bytes((MEDIA / "screen.png").read_bytes())
        broken.write_bytes(b"x" * broken.stat().st_size)
        self.size(self.status("c"), (None, None))
        original = self.status("c")
        before = self.public_state()
        profile = Path(self.temp.name).resolve() / "local-owner.json"
        write_profile(profile, str(self.path), "test-instance", "owner", binding=self.binding)

        def batch(*args):
            out, err = io.StringIO(), io.StringIO()
            code = admin.main(["backfill-image-dimensions", "--profile", str(profile), "--limit", "2", *args],
                              stdout=out, stderr=err)
            self.assertEqual(code, 0, err.getvalue() + out.getvalue())
            return json.loads(out.getvalue())

        first = batch()
        self.assertEqual((first["scanned"], first["unavailable"], first["written"], first["next_after"]),
                         (2, 2, 0, "b"))
        second = batch("--after", first["next_after"])
        self.assertEqual((second["scanned"], second["written"], second["next_after"]), (2, 1, "d"))
        last = batch("--after", second["next_after"])
        self.assertEqual((last["scanned"], last["written"], last["next_after"]), (1, 0, None))
        self.size(self.source({"kind": "message", "id": mid})["attachments"][0], (32, 48))
        self.assertEqual(self.status("c"), original, "A saved upload still reconciles after backfill")
        with self.open({"media_id": "c"}) as resource:
            self.size(resource.descriptor, (32, 48))
        self.size(self.status("a"), (None, None))
        self.size(self.status("b"), (None, None))
        self.assertEqual(self.public_state(), before)
        records = self.records()
        self.assertEqual(batch("--after", "b")["written"], 0)
        self.assertEqual(self.records(), records)

    def test_byte_limit_resumes_without_skipping_the_first_deferred_file(self):
        data = rotated(8)
        for name in ("a", "b"):
            self.ready(name, data, content_type="image/jpeg")
        self.forget_sizes()
        capture = self.store._capture_media

        def observe(fd, row):
            with sqlite3.connect(str(self.path), timeout=0) as db:
                db.execute("BEGIN EXCLUSIVE")
            return capture(fd, row)

        with mock.patch.dict(LIMITS, media_file_bytes=len(data)), \
                mock.patch.object(self.store, "_capture_media", side_effect=observe) as opened:
            first = self.store.backfill_image_dimensions()
            self.assertEqual((first["written"], first["next_after"]), (1, "a"))
            second = self.store.backfill_image_dimensions(after=first["next_after"])
            self.assertEqual((second["written"], second["next_after"]), (1, None))
            self.assertEqual(opened.call_count, 2)

    def test_backfill_bounds_and_no_work_on_already_measured_files(self):
        self.ready("photo", rotated(5), content_type="image/jpeg")
        with mock.patch.object(self.store, "_capture_media", side_effect=AssertionError("already sized")):
            self.assertEqual(self.store.backfill_image_dimensions()["written"], 0)
        for invalid in (0, True, 65):
            with self.assertRaises(Refusal):
                self.store.backfill_image_dimensions(limit=invalid)
