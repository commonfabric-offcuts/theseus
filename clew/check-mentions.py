"""Create a private topic with twelve other participants and a writable wiki."""
from __future__ import annotations

import json
import runpy
from pathlib import Path
import sys


def seed(board):
    target = {"topic_id": "orchard"}
    names = "worker mate amber briar cedar dahlia ellis fern greta iris juniper".split()
    for name in names:
        header = board.view("topic", target)
        if not any(row["actor_id"] == name for row in header["participants"]):
            board.command("participation.set", {"actor_id": name, "present": True}, target,
                          {"topic_revision": header["topic"]["version"]})
    runpy.run_path(str(Path(__file__).with_name("check-knowledge.py")))["populate"](board)
    first = board.command("message.post", {
        "body": "Planting the south wall", "intent": "tell", "addressees": ["reader"],
        "divergence_reason": "Synthetic orchard discussion",
    }, target, actor="worker")["message_id"]
    own = board.command("message.post", {
        "body": "Can we plant pears beside the gate?", "intent": "tell", "addressees": ["worker"],
        "reply_to": first,
    }, target, actor="reader")["message_id"]
    return dict(root=first, own=own)


def main():
    fixture, checkout, scratch = [Path(arg).resolve(strict=True) for arg in sys.argv[1:]]
    sys.path[:0] = [str(checkout), str(checkout / "tests"), str(fixture.parent)]
    from clew_fixture import placeholders, running
    from fixtures.scale_1250 import Seed
    Seed.actors += tuple({"id": key, "kind": "agent"} for key in "amber briar cedar dahlia ellis fern greta iris juniper".split())
    while True:
        with running(checkout, scratch, list(placeholders())) as (server, board):
            print(json.dumps(dict(origin=server.origin, instance=board.instance, **seed(board))), flush=True)
            line = sys.stdin.readline().strip()
            if line.startswith("sent "):
                messages = board.view("topic_messages", {"topic_id": "orchard", "message_ids": [line.split()[1]]})
                item, = messages["items"]
                print(json.dumps({key: item[key] for key in ("body", "addressees")}), flush=True)
                line = sys.stdin.readline().strip()
            if line != "fresh":
                break


if __name__ == "__main__":
    main()
