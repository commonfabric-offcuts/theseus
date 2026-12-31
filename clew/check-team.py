"""Team list on a new synthetic board served only on loopback."""
import json
from pathlib import Path
import sys


def prepare(board):
    target = {"topic_id": "orchard"}
    version = board.view("topic", target)["topic"]["version"]
    board.command("participation.set", {"actor_id": "worker", "present": True}, target,
                  {"topic_revision": version})
    board.post("orchard", "I marked the two trees beside the gate.", actor="reader")
    mid = board.command("message.post", {
        "body": "**The pear trees are planted.** We still have room by the wall.",
        "divergence_reason": "Synthetic team list check",
    }, target, actor="worker")["message_id"]
    board.command("message.post", {"body": "Can we use the south wall for the apricots?",
                                    "intent": "ask", "addressees": ["reader"]}, target)
    board.post("trail", "This line belongs to a different topic.")
    return mid


def main():
    fixture, checkout, scratch = [Path(arg).resolve(strict=True) for arg in sys.argv[1:]]
    if fixture.name != "clew_fixture.py" or not scratch.is_dir():
        raise ValueError("Expected clew_fixture.py, checkout and scratch directory")
    sys.path[:0] = [str(checkout), str(fixture.parent), str(fixture.parents[1] / "tests")]
    from clew_fixture import placeholders, running
    with running(checkout, scratch, list(placeholders())) as (server, board):
        mid = prepare(board)
        print(json.dumps(dict(origin=server.origin, instance=board.instance, mid=mid)), flush=True)
        for line in sys.stdin:
            if line.strip() == "stop":
                return
            if line.startswith("sent "):
                page = board.view("topic_messages", {"topic_id": "orchard", "message_ids": [line.split()[1]]})
                item, = page["items"]
                print(json.dumps({key: item[key] for key in ("body", "addressees", "intent", "whisper", "reply_to")}),
                      flush=True)
            elif line.strip() == "members":
                data = board.view("topic", {"topic_id": "orchard"})
                print(json.dumps([person["actor_id"] for person in data["participants"]]), flush=True)
            else:
                raise ValueError("Unknown command")


if __name__ == "__main__":
    main()
