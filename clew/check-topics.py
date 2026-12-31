"""Drive private, addressed updates on a disposable Clew board."""

import json
import os
from pathlib import Path
import sys


def send(**result):
    print(json.dumps(result), flush=True)


def main():
    fixture, checkout, scratch = [Path(arg).resolve(strict=True) for arg in sys.argv[1:]]
    if fixture.name != 'clew_fixture.py' or not scratch.is_dir():
        raise ValueError("Expected clew_fixture.py, checkout and scratch directory")
    sys.path[:0] = [str(checkout), str(fixture.parent), str(fixture.parents[1] / "tests")]
    from clew_fixture import placeholders, running

    os.umask(0o077)
    topics = list(placeholders())
    orchard = dict(topics)["orchard"]
    orchard[18] = orchard[18].replace("Field report 19", "Which boats can reach the east pier before the afternoon tide turns?")
    with running(checkout, scratch, topics) as (server, board):
        board.topic("moorings")
        board.command("message.post", {"body": "Which pier is ready?", "intent": "ask",
                                       "addressees": ["reader"]}, {"topic_id": "moorings"})
        send(origin=server.origin, instance=board.instance)
        for line in sys.stdin:
            action = line.strip()
            if action == "stop":
                break
            if action == "hover":
                for name, title in [("orchard", "Tide tables"), ("moorings", "Meeting point"),
                                    ("trail", "Pier permits and moorings for the long weekend in September")]:
                    target = {"topic_id": name}
                    version = board.view("topic", target)["topic"]["version"]
                    board.command("topic.update", {"title": title}, target, {"topic_revision": version})
                board.post("harbor", "Arrival", board.roots["harbor"], ["reader"])
                send(ready=True)
            elif action == "read-harbor":
                newest = next(row for row in reversed(board.ledger) if row["topic_id"] == "harbor")
                board.command("topic.read_through", {"seq": newest["seq"]}, {"topic_id": "harbor"},
                              actor="reader")
                items = board.view("workspace_topics", {"workspace_id": "w"})["items"]
                send(unread=next(row["unread"] for row in items if row["id"] == "harbor"))
            elif action == "order":
                page = board.view("workspace_topics", {"workspace_id": "w"})
                order = page["order"]
                ids = list(reversed(order["ids"] or [row["id"] for row in page["items"]]))
                board.command("outline.order_set", {"ids": ids}, {"workspace_id": "w"},
                              {"order_revision": order["revision"]}, actor="reader")
                send(ids=ids)
            else:
                # An unaddressed post need not count as unread for this human.
                message = board.post(action, "New note %d" % board.serial, board.roots[action], ["reader"])
                items = board.view("workspace_topics", {"workspace_id": "w"})["items"]
                send(id=message, unread=next(row["unread"] for row in items if row["id"] == action))


if __name__ == "__main__":
    main()
