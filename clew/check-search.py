from __future__ import annotations

"""Start one disposable Clew board with messages made for the Search check."""
import importlib.util
import json
from pathlib import Path
import sys


def main():
    fixture_path, scratch = map(Path, sys.argv[1:])
    checkout = Path(__file__).resolve().parents[1]
    sys.path[:0] = [str(checkout), str(checkout / "tests"), str(fixture_path.parent)]
    spec = importlib.util.spec_from_file_location("clew_fixture", fixture_path)
    fixture = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(fixture)

    with fixture.running(checkout, scratch, fixture.placeholders()) as (server, board):
        def post(topic, body, actor, recipient):
            return board.command(
                "message.post", {"body": body, "intent": "tell", "addressees": [recipient],
                                 "divergence_reason": "Synthetic search fixture", "long_reason": "Exercise words after the preview"},
                {"topic_id": topic}, actor=actor)["message_id"]

        post("trail", "Paint the boards near the gate while the garden bed waits for spring.", "reader", "mate")
        post("orchard", "The shelf holds six pans, with room for the blue pots.", "reader", "worker")
        own = post("orchard", "Two more boards, then sand and paint them near the old gate.", "reader", "worker")
        post("harbor", "The last boat still calls at the island. Wait at the east dock.", "mate", "reader")
        peer = post("trail", "The oak shelf holds six pans. " * 48 + " Needleburrow. Bring the rest of the blue pots to the Oak shelves beside the door.", "worker", "reader")
        later = board.command("message.post", {
            "body": "The  cider press rolls down the hill. " * 41 + "[Needleburrow](https://example.test/hidden-label). The wheels need oil before the next pressing.",
            "intent": "tell", "addressees": ["reader"], "reply_to": peer,
            "no_exchange": "Check two matches in one thread",
            "reply_without_quote": "Synthetic search fixture",
            "long_reason": "Exercise a second late match in the same thread",
        }, {"topic_id": "trail"}, actor="worker")["message_id"]
        star = post("harbor", "Keep the seabird chart for the end of the season.", "owner", "reader")
        board.command("message.star", {"starred": True}, {"message_id": star},
                      {"star_revision": 0}, actor="reader")
        board.command("stack.name", {"name": "Oak shelves"}, {"message_id": peer},
                      {"name_revision": 0}, actor="worker")
        other_topic = board.command("workspace.create", {
            "id": "other-workshop", "title": "Other workshop", "team": ["reader"],
        })["conversation_id"]
        other = board.command("message.post", {
            "body": "Quayside wagers went into the locked ledger before midnight.",
        }, {"topic_id": other_topic})["message_id"]
        print(json.dumps({
            "origin": server.origin, "own": own, "peer": peer, "star": star, "later": later,
            "other": other, "instance": board.instance,
        }), flush=True)
        sys.stdin.read()


if __name__ == "__main__":
    main()
