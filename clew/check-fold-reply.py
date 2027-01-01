"""Keep a real reply open across arrivals on a disposable Clew board."""
from __future__ import annotations

import json
from pathlib import Path
import sys


def main():
    fixture, scratch, checkout = [Path(arg).resolve(strict=True) for arg in sys.argv[1:]]
    sys.path[:0] = [str(checkout), str(checkout / "tests"), str(fixture.parent)]
    from clew_fixture import placeholders, running

    while True:
        with running(checkout, scratch, placeholders()) as (server, board):
            body = ("**We can start with the trees on the south wall.**\n\n"
                    "The apricots are ready to pick.\nThe peaches could use a few more days.\n"
                    "I left a ladder by the gate.\nPlease bring two crates and a basket.")
            target = board.post("orchard", body, actor="worker", addressees=["reader"],
                                divergence_reason="Independent synthetic check")
            print(json.dumps(dict(origin=server.origin, instance=board.instance, target=target)), flush=True)
            updates = iter(["The green crates are by the gate.", "I found a spare basket.",
                            "The path is clear now.", "Meet at the orchard entrance.", "See you there."])
            for line in sys.stdin:
                command = line.strip()
                if command == "fresh":
                    break
                if command == "arrival":
                    arrival = board.post("orchard", next(updates), target)
                    print(json.dumps(dict(arrival=arrival)), flush=True)
                elif command.startswith("sent "):
                    message, = board.view("topic_messages", {"topic_id": "orchard",
                                          "message_ids": [command.split()[1]]})["items"]
                    print(json.dumps({k: message[k] for k in ("reply_to", "body", "addressees")}), flush=True)
                else:
                    raise ValueError(command)
            else:
                return


if __name__ == "__main__":
    main()
