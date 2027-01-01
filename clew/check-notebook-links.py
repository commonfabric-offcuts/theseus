"""Serve two revisions and real links on a disposable loopback board."""
from __future__ import annotations

from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import sys


def populate(board, checkout):
    wiki = board.command("wiki.create", {
        "name": "Orchard work", "purpose": "keeps", "keeps": "Field notes",
        "keeper_id": "worker", "cadence": "nightly", "approve_first": False,
    }, {"topic_id": "orchard"})
    image = (checkout / "tests/fixtures/media/one.png").read_bytes()
    media = {"media_id": "orchard-image"}
    board.command("media.begin", {"name": "Orchard.png", "content_type": "image/png", "size_bytes": len(image),
                  "sha256": sha256(image).hexdigest(), "publish_operation_id": "publish-orchard"}, media, {"media_revision": 0})
    published = board.store.publish_media("owner", {
        "v": 1, "instance_id": board.instance, "kind": "media.publish", "operation_id": "publish-orchard",
        "target": media, "args": {}, "expected": {"media_revision": 1,
        "authority": {key: board.binding[key] for key in ("authority_id", "authority_epoch")}}}, BytesIO(image))
    assert published["status"] == "committed", published
    picture = board.post("trail", "The orchard", attachments=[{"id": media["media_id"]}])
    image_url = f"?image=orchard-image&message={picture}"
    wiki_url = f"?topic=orchard&wiki={wiki['wiki_id']}"
    note = {"title": "Orchard plan", "attachments": [], "references": []}
    target = {"item_id": "n-orchard", "owner_scope": {"kind": "topic", "id": "orchard"}}
    board.command("memory.create", dict(note, body="Plant pears by the gate."), target, {"item_revision": 0})
    board.command("memory.revise", dict(note, body="Plant plums by the shed."),
                  {"item_id": target["item_id"]}, {"item_revision": 1})
    board.command("memory.create", dict(note, title="Harvest", body="Pick the fruit."),
                  {"item_id": "n-harvest", "owner_scope": {"kind": "workspace", "id": "w"}}, {"item_revision": 0})
    page = "?topic=orchard&page=n-orchard"
    message = board.post("orchard", f"[Original plan]({page}&revision=1), [today’s plan](/{page}), "
                         f"[wiki]({wiki_url}), [photo]({image_url}). "
                         f"Compare [the trail](?topic=trail) and [its report](?topic=trail&message={board.roots['trail']}).")
    board.command("stack.cover", {"nature": "Tracking", "stands": f"Read the [orchard plan]({page}&revision=1).",
                                  "sections": {"what": f"Open the [updated plan]({page}) and [harvest](?workspace=w&page=n-harvest)."},
                                  "waiting": [], "payload": None}, {"message_id": message}, {"cover_revision": 0})
    board.command("topic_pin.set", {"kind": "message", "pinned": True},
                  {"topic_id": "orchard", "message_id": message}, actor="reader")
    body = f"Visit on Friday\n\nRead the [earlier plan]({page}&revision=1).\n\nTake the red basket."
    edited = board.post("orchard", body, actor="worker", addressees=["reader"], divergence_reason="Edited pin")
    board.command("topic_pin.set", {"kind": "message", "pinned": True},
                  {"topic_id": "orchard", "message_id": edited}, actor="reader")
    board.command("topic.read_through", {"seq": board.ledger[-1]["seq"]}, {"topic_id": "orchard"}, actor="reader")
    board.command("message.edit", {"body": body.replace("red basket", "green basket")},
                  {"message_id": edited}, {"message_revision": 1}, actor="worker")
    return {"message": message, "image": image_url, "wiki": wiki_url, "edited": edited}


def main():
    fixture, checkout, scratch = [Path(arg).resolve(strict=True) for arg in sys.argv[1:]]
    if fixture.name != "clew_fixture.py" or not scratch.is_dir():
        raise ValueError("Expected clew_fixture.py, checkout and scratch directory")
    sys.path[:0] = [str(checkout), str(fixture.parent), str(fixture.parents[1] / "tests")]
    from clew_fixture import placeholders, running

    os.umask(0o077)
    with running(checkout, scratch, list(placeholders())) as (server, board):
        print(json.dumps({"origin": server.origin, "instance": board.instance,
                          **populate(board, checkout), "trail": board.roots["trail"]}), flush=True)
        sys.stdin.readline()


if __name__ == "__main__":
    main()
