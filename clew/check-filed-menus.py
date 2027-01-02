"""One empty topic per shelf test, populated and filed through public commands."""
from __future__ import annotations

import json
import os
from pathlib import Path
import sys


def prepare(board, topic, done):
    target = {"opening_id": topic}
    board.command("opening.save", {"workspace_id": "w", "topic_id": topic, "title": "Field notes",
                  "participants": ["reader"], "body": "", "attachments": []}, target, {"opening_revision": 0})
    board.command("opening.publish", {}, target, {"opening_revision": 1})
    rows = []
    for title, is_done in [("Repair the garden gate", True), ("Paint the tool shed", False),
                           ("Order spring bulbs", True), ("Prune the plum trees", False)]:
        mid = board.post(topic, title)
        args = {"through": board.ledger[-1]["seq"], **({"done": True} if is_done else {})}
        board.command("stack.aside", args, {"message_id": mid}, {"aside_revision": 0}, actor="reader")
        rows.append(mid)
    mid = rows[0 if done else -1]
    # Refile the same thread on the same shelf. A tab can still have the
    # previous page, even though the label and newest post look identical.
    query = {"topic_id": topic, "fold": "done" if done else "archived", "limit": 10}
    earlier = board.view("dossier_archive", query)
    old = next(row for row in earlier["items"] if row["message_id"] == mid)
    board.command("stack.aside", {"through": None}, {"message_id": mid},
                  {"aside_revision": old["aside_revision"]}, actor="reader")
    current = board.command("stack.aside", {"through": old["latest"], **({"done": True} if done else {})},
                            {"message_id": mid}, {"aside_revision": 2}, actor="reader")
    # One known pin also tells the browser that the opening summary arrived.
    board.command("topic_pin.set", {"kind": "dossier", "pinned": True},
                  {"topic_id": topic, "message_id": rows[0]}, actor="reader")
    return dict(topic=topic, id=mid, rows=rows, earlier=earlier, revision=current["aside_revision"])


def main():
    fixture, checkout, scratch = [Path(arg).resolve(strict=True) for arg in sys.argv[1:]]
    if fixture.name != "clew_fixture.py" or not scratch.is_dir():
        raise ValueError("Expected clew_fixture.py, checkout and scratch directory")
    sys.path[:0] = [str(checkout), str(fixture.parent), str(fixture.parents[1] / "tests")]
    from clew_fixture import running
    os.umask(0o077)
    with running(checkout, scratch, []) as (server, board):
        print(json.dumps(dict(origin=server.origin, instance=board.instance)), flush=True)
        for line in sys.stdin:
            action = line.strip()
            if action == "stop":
                return
            if action in ("Done", "Archived"):
                case = prepare(board, "garden-" + str(board.serial), action == "Done")
                result = case
            elif action == "filed":
                result = [row["message_id"] for fold in ("done", "archived")
                          for row in board.view("dossier_archive", {"topic_id": case["topic"], "fold": fold})["items"]]
            else:
                raise ValueError("Unexpected fixture command")
            print(json.dumps(result), flush=True)


if __name__ == "__main__":
    main()
