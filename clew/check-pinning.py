"""Seed pin targets on a fresh disposable Clew board."""
from __future__ import annotations

from base64 import b64decode
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
from struct import pack
import sys
from zlib import compress, crc32


def station_picture():
    width, height = 320, 192

    def chunk(name, data):
        return pack(">I", len(data)) + name + data + pack(">I", crc32(name + data))

    def pixel(x, y):
        if y > 126:
            lane = abs(x - width // 2) < (y - 121) * 1.24
            return (188, 163, 131) if lane else (74, 95, 75)
        if y > 74 + abs(x - 93) * 0.23:
            return (86, 116, 110)
        if 136 < x < 255 and 95 < y:
            return (165, 114, 88)
        return (164 - y // 2, 188 - y // 3, 207 - y // 5)

    scanlines = b"".join(
        b"\0" + bytes(channel for x in range(width) for channel in pixel(x, y))
        for y in range(height)
    )
    header = pack(">2I5B", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", compress(scanlines)) + chunk(b"IEND", b"")


def seed(board, checkout):
    file = b64decode((checkout / "tests/fixtures/rail-preview.pdf.b64").read_bytes())
    picture = station_picture()
    attachments = []
    for ident, title, mime, content in [
        ("pin-file", "North County Railway Platforms and Connections for Saturday Visitors.pdf", "application/pdf", file),
        ("pin-picture", "Station approach.png", "image/png", picture),
    ]:
        target = {"media_id": ident}
        operation = "upload-" + ident
        board.command("media.begin", {
            "name": title, "content_type": mime, "size_bytes": len(content),
            "sha256": sha256(content).hexdigest(), "publish_operation_id": operation,
        }, target, {"media_revision": 0}, actor="worker")
        result = board.store.publish_media("worker", {
            "v": 1, "instance_id": board.instance, "operation_id": operation, "kind": "media.publish",
            "target": target, "args": {}, "expected": {"media_revision": 1, "authority": {
                key: board.binding[key] for key in ("authority_id", "authority_epoch")
            }},
        }, BytesIO(content))
        assert result["status"] == "committed", result
        attachments.append({"id": ident})
    topic = {"topic_id": "orchard"}
    message = board.command("message.post", {
        # Keep this title on one line under both sidebar font weights.
        "body": "Rail map", "attachments": attachments, "divergence_reason": "Synthetic pin menu check",
    }, topic, actor="worker")["message_id"]
    board.command("memory.create", {
        "title": "Saturday timetable", "body": "Meet at the station.", "attachments": [], "references": [],
    }, {"item_id": "n-timetable", "owner_scope": {"kind": "topic", "id": "orchard"}}, {"item_revision": 0})
    return message


def main():
    fixture, checkout, scratch = [Path(arg).resolve(strict=True) for arg in sys.argv[1:]]
    sys.path[:0] = [str(checkout), str(checkout / "tests"), str(fixture.parent)]
    from clew_fixture import placeholders, running

    while True:
        with running(checkout, scratch, placeholders()) as (server, board):
            print(json.dumps({"origin": server.origin, "instance": board.instance,
                              "message": seed(board, checkout)}), flush=True)
            if sys.stdin.readline().strip() != "fresh":
                return


if __name__ == "__main__":
    main()
