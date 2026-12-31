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

        def quoted(term, answer, lines=10):
            passage = ("The old route crosses the ridge above the bay before turning inland. "
                       f"Look for {term} beside the lighthouse. " + "Stay above the high tide mark. " * 6 +
                       "\n" + "Follow the path through the dunes.\n" * lines).strip()
            original = post("trail", passage, "reader", "worker")
            reply = board.command("message.post", {
                "body": answer, "intent": "tell", "addressees": ["reader"], "reply_to": original,
                "no_exchange": "Synthetic search reply", "long_reason": "Check a match beyond the preview",
                "reply_passage": {"source": {"kind": "message", "id": original, "revision": 1},
                                  "start": 0, "end": len(passage)},
            }, {"topic_id": "trail"}, actor="worker")["message_id"]
            return {"original": original, "reply": reply}

        quotes = {
            "visible": quoted("driftwood", "The morning tide left **driftwood** on the sand."),
            "only": quoted("sandpipers", "We got there too late."),
            "late": quoted("seafoam", "Bring the binoculars. " * 60 + "Look for seafoam at dawn."),
            "cut": quoted("starfish", "I found starfish on the rocks.", 34),
        }
        board.command("message.star", {"starred": True}, {"message_id": quotes["only"]["reply"]},
                      {"star_revision": 0}, actor="reader")
        post("trail", "Paint the boards near the gate while the garden bed waits for spring.", "reader", "mate")
        post("orchard", "The shelf holds six pans, with room for the blue pots.", "reader", "worker")
        post("harbor", "The last boat still calls at the island. Wait at the east dock.", "mate", "reader")
        peer = post("trail", "The oak shelf holds six pans. " * 48 + " Needleburrow. Bring the rest of the blue pots to the Oak shelves beside the door.", "worker", "reader")
        # Core also prefixes an agent's reply_without_quote reason with ">".
        # Keep that case, plus a genuinely unquoted deep link in the same thread.
        cider = "The  cider press rolls down the hill. " * 41 + "[Needleburrow](https://example.test/hidden-label). The wheels need oil before the next pressing."
        reason = board.command("message.post", {
            "body": cider,
            "intent": "tell", "addressees": ["reader"], "reply_to": peer,
            "no_exchange": "Check two matches in one thread",
            "reply_without_quote": "Synthetic search fixture",
            "long_reason": "Exercise a second late match in the same thread",
        }, {"topic_id": "trail"}, actor="worker")["message_id"]
        later = board.command("message.post", {
            "body": cider,
            "intent": "tell", "addressees": ["worker"], "reply_to": peer,
        }, {"topic_id": "trail"}, actor="reader")["message_id"]
        own = post("orchard", "Two more boards, then sand and paint them near the old gate.", "reader", "worker")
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
            "other": other, "instance": board.instance, "quotes": quotes, "reason": reason,
        }), flush=True)
        sys.stdin.read()


if __name__ == "__main__":
    main()
