"""Loopback coverage for Outcome Summary using Core commands and projections."""
from __future__ import annotations

import json
import os
from pathlib import Path
import sys
from unittest.mock import patch


def main():
    fixture, checkout, scratch = [Path(path).resolve(strict=True) for path in sys.argv[1:]]
    if fixture.name != "clew_fixture.py" or not scratch.is_dir():
        raise ValueError("Expected clew_fixture.py, checkout and scratch directory")
    sys.path[:0] = [str(checkout), str(fixture.parent), str(fixture.parents[1] / "tests")]
    from clew_fixture import running
    from fixtures.scale_1250 import Seed

    os.umask(0o077)
    sample = {
        "harbor": ("Supply boat", "The boat will meet us at the west dock."),
        "orchard": ("Apple harvest", "The apples are ready for picking on Saturday."),
        "trail": ("Woodland path", "The new bridge is open to walkers."),
        "flowers": ("Wildflowers", "Twelve more seed trays will fit on the shelves."),
        "tools": ("Tools for the shed", "The two spades are back in the shed."),
    }
    original = Seed.command

    def named(self, kind, args, *rest, **kwargs):
        if kind == "workspace.create" and args["id"] == "w":
            args = dict(args, title="Island garden")
        if kind == "draft.save" and args.get("topic_id") in sample and "opening" in args:
            args = dict(args, opening=dict(args["opening"], title=sample[args["topic_id"]][0]))
        return original(self, kind, args, *rest, **kwargs)

    topics = [(key, ["", "From the garden", sentence]) for key, (_, sentence) in sample.items()]
    with patch.object(Seed, "command", named), running(checkout, scratch, topics) as (server, board):
        w = {"workspace_id": "w"}
        conversation = board.view("workspace", w)["workspace"]["conversation_id"]
        walks = board.command("folder.create", {"name": "Walks", "topic_ids": ["trail"]}, w)["folder"]["id"]
        board.command("message.post", {"body": "The garden will open an hour earlier on Sunday.",
                                       "intent": "tell", "addressees": ["reader"]}, {"topic_id": conversation})
        ask = board.command("message.post", {"body": "Can we use the west dock on Friday?", "intent": "ask",
                                             "addressees": ["reader"]}, {"topic_id": "harbor"})["message_id"]
        latest = board.post("trail", "The steps by the river are dry again.", board.roots["trail"], ["reader"])
        print(json.dumps(dict(origin=server.origin, instance=board.instance, conversation=conversation,
                              ask=ask, latest=latest)), flush=True)
        for line in sys.stdin:
            action = line.strip()
            if action == "stop":
                return
            if action == "folders":
                pier = board.command("folder.create", {"name": "West dock", "topic_ids": ["harbor"]}, w)["folder"]["id"]
                empty = board.command("folder.create", {"name": "Supplies"}, w)["folder"]["id"]
                child = board.command("folder.create", {"name": "Bridges", "parent_id": walks}, w)["folder"]["id"]
                board.command("folder.place", {"mode": "alias", "dest": child, "topic_ids": ["trail"]}, w)
                east = board.command("workspace.create", {"id": "east", "title": "East pier", "team": ["reader"]})
                result = dict(walks=walks, pier=pier, empty=empty, child=child)
            elif action == "east":
                board.command("message.post", {"body": "Can the launch use the east pier?", "intent": "ask",
                                               "addressees": ["reader"]}, {"topic_id": east["conversation_id"]})
                counts = board.view("workspace_counts", {"workspace_ids": ["east"]})["items"][0]
                result = counts["wait_counts"]["questions"]
            elif action == "trail":
                result = board.post("trail", "Work on the bridge is finished.", board.roots["trail"], ["reader"])
            elif action == "arrival":
                result = board.post("tools", "A new rake arrived this morning.", board.roots["tools"], ["reader"])
            elif action == "counts":
                rows = board.view("workspace_topics", w)["items"]
                rows.append(board.view("workspace_topics", dict(w, build=False))["conversation_topic"])
                result = {row["id"]: row["unread"] for row in rows}
            else:
                raise ValueError("Unknown fixture command")
            print(json.dumps(result), flush=True)


if __name__ == "__main__":
    main()
