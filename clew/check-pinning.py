"""Seed pin targets on a fresh disposable Clew board."""
from __future__ import annotations

from base64 import b64decode
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import sys


def seed(board, checkout):
    file = b64decode((checkout / "tests/fixtures/rail-preview.pdf.b64").read_bytes())
    picture = b64decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
    )
    attachments = []
    for ident, title, mime, content in [
        ("pin-file", "Route map.pdf", "application/pdf", file),
        ("pin-picture", "Train.png", "image/png", picture),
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
        "body": "Saturday train", "attachments": attachments, "divergence_reason": "Synthetic pin menu check",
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
