"""Public commands on the disposable board shared by Clew browser checks."""
import json
from pathlib import Path
import sys


def main():
    fixture, checkout, scratch = [Path(arg).resolve(strict=True) for arg in sys.argv[1:]]
    if fixture.name != "clew_fixture.py" or not scratch.is_dir():
        raise ValueError("Expected clew_fixture.py, checkout and scratch directory")
    sys.path[:0] = [str(checkout), str(fixture.parent), str(fixture.parents[1] / "tests")]
    from clew_fixture import placeholders, running
    with running(checkout, scratch, list(placeholders())) as (server, board):
        target = {"topic_id": "orchard"}

        def pin(mid, kind="message", pinned=True):
            board.command("topic_pin.set", {"kind": kind, "pinned": pinned},
                          dict(target, message_id=mid), actor="reader")

        def filed(words, done):
            mid = board.post("orchard", words)
            pin(mid)
            args = {"through": board.ledger[-1]["seq"], "clear_new": True}
            if done:
                args["done"] = True
            board.command("stack.aside", args, {"message_id": mid}, {"aside_revision": 0}, actor="reader")
            return mid

        done = filed("Path cleared", True)
        archived = filed("Last year's orders", False)
        plain = board.post("orchard", "Gate repairs")
        two = board.post("orchard", "Harvest calendar")
        pin(two, "dossier")
        revision = board.view("dossier_cover", {"message_id": two})["cover_revision"]
        board.command("stack.cover", {"nature": "Tracking", "stands": "Pick pears on Friday."},
                      {"message_id": two}, {"cover_revision": revision})
        pin(two, "cover")
        one = board.post("orchard", "Watering schedule")
        reply = board.post("orchard", "Use the east line.", one)
        pin(reply)
        board.command("topic.read_through", {"seq": board.ledger[-1]["seq"]}, target, actor="reader")
        unread = board.post("orchard", "Tools for Friday", addressees=["reader"])
        pin(unread)
        def question(body):
            return board.command("message.post", {"body": body, "intent": "ask",
                                                  "addressees": ["reader"]}, target)["message_id"]

        plain_ask = question("Who has the keys?")
        ask = question("Can we open the south gate?")
        pin(ask)
        print(json.dumps(dict(origin=server.origin, instance=board.instance, one=one, two=two, reply=reply,
                              plain=plain, unread=unread, ask=ask, plainAsk=plain_ask, done=done, archived=archived)), flush=True)
        for line in sys.stdin:
            action = line.strip()
            if action == "stop":
                return
            if action not in ("pin", "unpin", "clear", "restore", "hide-news", "show-news"):
                raise ValueError("Unknown command")
            if action in ("pin", "unpin"):
                pin(one, pinned=action == "pin")
            elif action in ("hide-news", "show-news"):
                pin(unread, pinned=action == "show-news")
            else:
                pin(reply, pinned=action == "restore")
            print(json.dumps(action), flush=True)


if __name__ == "__main__":
    main()
