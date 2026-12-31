from __future__ import annotations

"""Start one disposable Clew board with messages made for the Search check."""
import importlib.util
import json
from pathlib import Path
import sys
import time
from unittest.mock import patch


def main():
    fixture_path, scratch = map(Path, sys.argv[1:])
    checkout = Path(__file__).resolve().parents[1]
    sys.path[:0] = [str(checkout), str(checkout / "tests"), str(fixture_path.parent)]
    spec = importlib.util.spec_from_file_location("clew_fixture", fixture_path)
    fixture = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(fixture)

    from fixtures.scale_1250 import Seed
    names = ["smarter-agent", "Build-watcher", "Harbor keeper", "Wayfinding",
             "Field research", "Trip planner", "Weather desk"]
    people = tuple({"kind": "agent", "id": f"guide-{i}", "name": name} for i, name in enumerate(names))
    with patch.object(Seed, "actors", Seed.actors + people), fixture.running(
            checkout, scratch, fixture.placeholders()) as (server, board):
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

        def appended_quote(term, ending=""):
            # The reading room inserts a selection after the writer's draft.
            passage = "The old route crosses the ridge above the bay before turning inland. " + (
                f"Look for {term} beside the lighthouse. " + "Stay above the high tide mark. " * 6)
            original = post("trail", passage, "worker", "reader")
            reply = board.command("message.post", {
                "body": "We followed the trail. " * 50 + "\n\n> " + passage + "\n\n" + ending,
                "intent": "tell", "addressees": ["worker"], "reply_to": original,
                "quotes": [{"source": {"kind": "message", "id": original, "revision": 1}, "excerpt": passage}],
            }, {"topic_id": "trail"}, actor="reader")["message_id"]
            return {"original": original, "reply": reply}

        guides = board.command("workspace.create", {
            "id": "guides", "title": "Field guides", "team": ["reader", *(person["id"] for person in people)],
        })["conversation_id"]
        for person in people:
            post(guides, "Please check the route before leaving.", "reader", person["id"])

        quotes = {
            "visible": quoted("driftwood", "The morning tide left **driftwood** on the sand."),
            "only": quoted("sandpipers", "We got there too late."),
            "late": quoted("seafoam", "Bring the binoculars. " * 60 + "Look for seafoam at dawn."),
            "cut": quoted("starfish", "I found starfish on the rocks.", 34),
            "appended": appended_quote("beacon"),
            "afterQuote": appended_quote("headland", "We reached the headland at sunset."),
            "deepOnly": quoted("oystercatchers", "We arrived before the tide turned.", 34),
        }
        # Older messages have no daily preview. Only one of these is starred.
        with patch("aim_next.conversation._now_ms", return_value=int(time.time() * 1000) - 36 * 3600000):
            quotes["oldStar"] = quoted("seagrass", "The seagrass is back in the cove.", 34)
            quotes["oldThread"] = quoted("skylarks", "Two skylarks sang above the ridge.")
        for key in ("only", "oldStar"):
            board.command("message.star", {"starred": True}, {"message_id": quotes[key]["reply"]},
                          {"star_revision": 0}, actor="reader")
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
            "other": other, "instance": board.instance, "quotes": quotes,
        }), flush=True)
        sys.stdin.read()


if __name__ == "__main__":
    main()
