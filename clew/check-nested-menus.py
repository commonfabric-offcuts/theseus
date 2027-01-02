"""A private two-folder topic with live arrivals from another participant."""
from __future__ import annotations

import json
import os
from pathlib import Path
import sys


def main():
    fixture, checkout, scratch = [Path(arg).resolve(strict=True) for arg in sys.argv[1:]]
    if fixture.name != "clew_fixture.py" or not scratch.is_dir():
        raise ValueError("Expected clew_fixture.py, checkout and scratch directory")
    sys.path[:0] = [str(checkout), str(fixture.parent), str(fixture.parents[1] / "tests")]
    from clew_fixture import placeholders, running
    os.umask(0o077)
    with running(checkout, scratch, list(placeholders())) as (server, board):
        target = {"workspace_id": "w"}
        garden = board.command("folder.create", {"name": "Garden", "topic_ids": ["trail"]}, target)["folder"]["id"]
        nested = board.command("folder.create", {"name": "Field notes", "parent_id": garden,
                                                  "topic_ids": ["orchard"]}, target)["folder"]["id"]
        orchard = [row for row in board.ledger if row["topic_id"] == "orchard"]
        board.command("topic.read_through", {"seq": orchard[-1]["seq"]}, {"topic_id": "orchard"}, actor="reader")
        print(json.dumps(dict(origin=server.origin, instance=board.instance, garden=garden,
                              nested=nested, message=board.roots["orchard"])), flush=True)
        for line in sys.stdin:
            if line.strip() == "stop":
                return
            if line.strip() == "more":
                for i in range(12):
                    root = board.post("orchard", "Another field note %d" % i)
                board.command("topic.read_through", {"seq": board.ledger[-1]["seq"]},
                              {"topic_id": "orchard"}, actor="reader")
                print(json.dumps(root), flush=True)
                continue
            if line.strip() != "arrive":
                raise ValueError("Unexpected fixture command")
            board.post("orchard", "New note %d" % board.serial, orchard[0]["id"], ["reader"])
            rows = board.view("workspace_topics", dict(target, folder_id=nested))["items"]
            print(json.dumps(next(row["unread"] for row in rows if row["id"] == "orchard")), flush=True)


if __name__ == "__main__":
    main()
