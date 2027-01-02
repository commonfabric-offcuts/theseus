"""Synthetic loopback fixture for the two Clew navigation columns."""
from datetime import datetime, timedelta
import json
import os
from pathlib import Path
import sys
from unittest.mock import patch


def prepare(board):
    from aim_next import conversation

    target = {"workspace_id": "w"}
    board.topic("seedlings")
    board.topic("notes")
    garden = board.command("folder.create", {"name": "Garden", "topic_ids": ["trail"]}, target)["folder"]["id"]
    next_id = board.command("folder.create", {"name": "Next"}, target)["folder"]["id"]
    deep = [next_id]
    for level in range(2, 9):
        args = {"name": f"Bed {level}", "parent_id": deep[-1]}
        if level == 8:
            args["topic_ids"] = ["seedlings"]
        deep.append(board.command("folder.create", args, target)["folder"]["id"])
    nested = board.command("folder.create", {"name": "Field notes", "parent_id": garden,
                                              "topic_ids": ["notes"]}, target)["folder"]["id"]
    order = [{"kind": kind, "id": key} for kind, key in [
        ("topic", "harbor"), ("folder", garden), ("topic", "orchard"), ("folder", next_id)]]
    root = dict(target, scope="root")
    revision = board.view("workspace_topics", dict(root, order_scope="level"))["order"]["revision"]
    board.command("outline.order_set", {"entries": order}, root, {"order_revision": revision}, actor="reader")
    other = board.command("workspace.create", {"id": "east", "title": "East pier", "team": ["reader"]})
    board.command("message.post", {"body": "When can we land?", "intent": "ask",
                                   "addressees": ["reader"]}, {"topic_id": other["conversation_id"]})
    board.command("outline.order_set", {"ids": ["w", "east"]}, {},
                  {"order_revision": board.view("workspaces", {})["order"]["revision"]}, actor="reader")
    retired = {}
    for group in ["Done", "Archived", "Trash"]:
        mid = board.post("orchard", group + " thread")
        retired[group] = mid
        if group == "Trash":
            board.command("stack.trash", {"trashed": True}, {"message_id": mid}, {"trash_revision": 0}, actor="reader")
        else:
            args = {"through": board.ledger[-1]["seq"]}
            if group == "Done":
                args["done"] = True
            board.command("stack.aside", args, {"message_id": mid}, {"aside_revision": 0}, actor="reader")
    now = datetime.now()
    for days, title in [(7, "West lawn"), (7, "Order bulbs"), (2, "Bench repair"),
                        (1, "Trim the hedge"), (1, "Apricot trees")]:
        stamp = int((now - timedelta(days=days)).timestamp() * 1000)
        with patch.object(conversation, "_now_ms", return_value=stamp):
            board.post("orchard", title)
    first = board.post("orchard", "Water the oak", addressees=["reader"])
    board.post("orchard", "The soil is drying out.", first, ["reader"])
    lemon = board.post("orchard", "Where will we plant the lemon tree before the opening of the new garden?")
    return dict(conversation=board.view("workspace", target)["workspace"]["conversation_id"],
                garden=garden, next=next_id, nested=nested, deep=deep, retired=retired,
                water=first, lemon=lemon, east=other["conversation_id"])


def main():
    fixture, checkout, scratch = [Path(arg).resolve(strict=True) for arg in sys.argv[1:]]
    if fixture.name != "clew_fixture.py" or not scratch.is_dir():
        raise ValueError("Expected clew_fixture.py, checkout and scratch directory")
    sys.path[:0] = [str(checkout), str(fixture.parent), str(fixture.parents[1] / "tests")]
    from clew_fixture import placeholders, running
    os.umask(0o077)
    with running(checkout, scratch, list(placeholders())) as (server, board):
        data = prepare(board)
        print(json.dumps(dict(data, origin=server.origin, instance=board.instance)), flush=True)
        for line in sys.stdin:
            action = line.strip()
            if action == "stop":
                return
            if action == "folder-keys":
                target = {"workspace_id": "w"}
                board.topic("pond")
                board.topic("grove")
                board.topic("oak")
                board.topic("elm")
                empty = board.command("folder.create", {"name": "Empty"}, target)
                trees = board.command("folder.create", {"name": "Trees", "topic_ids": ["oak", "elm"]}, target)
                result = {"empty": empty["folder"]["id"], "trees": trees["folder"]["id"]}
            elif action == "ask":
                board.command("message.post", {"body": "Is there space for another boat?", "intent": "ask",
                                               "addressees": ["reader"]}, {"topic_id": data["east"]})
                counts = board.view("workspace_counts", {"workspace_ids": ["east"]})["items"][0]
                result = counts["wait_counts"]["questions"]
            elif action == "water":
                result = board.post("orchard", "Please check the soil again.", data["water"], ["reader"])
            elif action == "thread":
                board.post("orchard", "New planting advice.", data["lemon"])
                result = True
            elif action == "arrive":
                board.post("trail", "Fresh news from the trail.", board.roots["trail"], ["reader"])
                rows = board.view("workspace_topics", {"workspace_id": "w", "folder_id": data["garden"]})["items"]
                result = next(row["unread"] for row in rows if row["id"] == "trail")
            else:
                raise ValueError("Unexpected fixture command")
            print(json.dumps(result), flush=True)


if __name__ == "__main__":
    main()
