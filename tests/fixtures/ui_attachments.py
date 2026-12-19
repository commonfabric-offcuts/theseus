"""Publish message attachments for the isolated HTTP browser fixture."""

import hashlib
import io
from pathlib import Path
import zlib


def drawn_png(width, height):
    # A gradient, row by row, each row with PNG's filter byte 0, so its size is the one asked for.
    def chunk(kind, data):
        return len(data).to_bytes(4, "big") + kind + data + (zlib.crc32(kind + data) & 0xFFFFFFFF).to_bytes(4, "big")
    rows = b"".join(b"\0" + bytes(value for x in range(width) for value in (x * 255 // width, y * 255 // height, 160)) for y in range(height))
    head = width.to_bytes(4, "big") + height.to_bytes(4, "big") + bytes((8, 2, 0, 0, 0))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", head) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


def publish_attachments(operation, items, sender, *, command, store, instance, binding):
    # Attachments, each published by sender as an agent's CLI publishes one: {"name", "text"}, {"name", "pdf"},
    # {"name", "image"}, an image from tests/fixtures/media by its file name, or {"name", "png": [width,
    # height]}, a PNG of that size drawn here. Each is OPERATION-media-N.
    attached = []
    for number, item in enumerate(items):
        media_id = "%s-media-%d" % (operation, number)
        if "png" in item:
            data, kind = drawn_png(*item["png"]), "image/png"
        elif "image" in item:
            data = (Path(__file__).parent / "media" / item["image"]).read_bytes()
            kind = {".png": "image/png", ".jpg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp"}[Path(item["image"]).suffix]
        elif "pdf" in item:
            data, kind = item["pdf"].encode("ascii"), "application/pdf"
        else:
            data, kind = item["text"].encode(), "text/plain"
        command("media.begin", "%s-media-begin-%d" % (operation, number), {
            "name": item["name"], "content_type": kind, "size_bytes": len(data),
            "sha256": hashlib.sha256(data).hexdigest(), "publish_operation_id": "%s-publish-%d" % (operation, number),
        }, {"media_id": media_id}, {"media_revision": 0}, sender=sender)
        envelope = {"v": 1, "instance_id": instance, "kind": "media.publish", "operation_id": "%s-publish-%d" % (operation, number),
                    "target": {"media_id": media_id}, "args": {}, "expected": {"media_revision": 1,
                    "authority": {key: binding[key] for key in ("authority_id", "authority_epoch")}}}
        assert store().publish_media(sender, envelope, io.BytesIO(data))["status"] == "committed"
        attached.append({"id": media_id})
    return attached
