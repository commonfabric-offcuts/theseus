"""Seed the For you check with real asks, preview cover, and addressed delivery."""
import argparse
import importlib.util
import json
import sys
from pathlib import Path


def post(board, topic, body, actor="worker", **fields):
    return board.command("message.post", {"body": body, "divergence_reason": "Independent synthetic check", **fields},
                         {"topic_id": topic}, actor=actor)["message_id"]


def seed(board):
    ask = post(board, "orchard", "**Start with the trees on the south wall?**\n\nThe east wall may need another day.",
               intent="ask", addressees=["reader"],
               ask_wait={"root_id": None, "cover_revision": 0, "questions": [
                   {"actor_id": "reader", "text": "Which wall first?", "options": ["South wall", "East wall"],
                    "default": "South wall", "reason": None}]})
    second = post(board, "orchard", "**Can we wait until the next seed delivery?**\n\nThe new crates will arrive tomorrow.",
                  actor="owner", intent="ask", addressees=["reader"])
    board.command("workspace.create", {"id": "w-elsewhere", "title": "Elsewhere", "team": ["worker"]}, actor="reader")
    conversation = board.view("workspace", {"workspace_id": "w-elsewhere"})["workspace"]["conversation_id"]
    root = post(board, conversation, "Please review the seed packet labels.", actor="reader",
                intent="ask", addressees=["worker"])
    preview = post(board, conversation, "Preview of the new packet labels.", intent="tell", addressees=["reader"],
                   reply_to=root, reply_without_quote="The whole dossier is ready for review.")
    current = board.store.view("worker", "dossier_cover", {"message_id": root})["cover_revision"]
    board.command("stack.cover", {"stands": "The labels are ready to review.", "nature": "Check", "payload": {
        "kind": "preview", "message_id": preview, "text": "The **new seed packet labels** are ready."}},
        {"message_id": root}, {"cover_revision": current}, actor="worker")
    arrival = post(board, "harbor",
                   "> Earlier ferry schedule\n\n**The evening ferry will be ten minutes late.**\n"
                   "The last boat still calls at the island.\nWait at the east dock.\nBeyond the preview.",
                   intent="tell", addressees=["reader"])
    elsewhere = post(board, conversation, "Your table is ready.", intent="tell", addressees=["reader"])
    waiting = board.view("for_you", {"window": True})["items"]
    assert {row["wait"]["message_id"] for row in waiting} == {ask, preview, second}, waiting
    assert board.view("attention", {})["waiting_on_me"] == 1
    assert board.view("for_you", {})["count"] == 3
    return dict(ask=ask, second=second, preview=preview, arrival=arrival, elsewhere=elsewhere)


def grouped(board):
    result = seed(board)
    # Three real waiting threads per outcome, deliberately interleaved.
    extra = {}
    for name in ("Reef", "Summit"):
        workspace = "w-" + name.lower()
        board.command("workspace.create", {"id": workspace, "title": name, "team": ["worker"]}, actor="reader")
        extra[name] = board.view("workspace", {"workspace_id": workspace})["workspace"]["conversation_id"]
    harbor = board.view("workspace", {"workspace_id": "w-elsewhere"})["workspace"]["conversation_id"]
    for topic, words in [
        (extra["Reef"], "Two divers or three?"), (extra["Summit"], "Which trail for the climb?"),
        (harbor, "Is the early ferry the right one?"), ("orchard", "Can the gate stay open on Friday?"),
        (extra["Summit"], "Lunch at the lookout?"), (harbor, "Paint the boat blue or green?"),
        (extra["Reef"], "Where should we moor?"), (extra["Summit"], "Who will bring the map?"),
        (extra["Reef"], "Shall we start at low tide?"),
    ]:
        message = post(board, topic, words, intent="ask", addressees=["reader"],
             ask_wait={"root_id": None, "cover_revision": 0, "questions": [
                 {"actor_id": "reader", "text": words, "options": ["Yes", "No"],
                  "default": "Yes", "reason": None}]})
        if topic == "orchard":
            result["gate"] = message
    # Two distinct Asks share a single waiting thread. Core presents the
    # newer one until the reader answers it.
    root = result["second"]
    revision = board.store.view("worker", "dossier_cover", {"message_id": root})["cover_revision"]
    result["followup"] = post(board, "orchard", "Can we use the other crates first?", reply_to=root,
                              reply_without_quote="A second question in this thread.", intent="ask", addressees=["reader"],
                              ask_wait={"root_id": root, "cover_revision": revision, "questions": [
                                  {"actor_id": "reader", "text": "Use the other crates?", "options": ["Yes", "No"],
                                   "default": "Yes", "reason": None}]})
    waiting = board.view("for_you", {"window": True})
    assert waiting["count"] == 12 and len(waiting["items"]) == 6 and waiting["next_cursor"] is not None, waiting
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fixture", type=Path)
    parser.add_argument("scratch", type=Path)
    parser.add_argument("--checkout", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--grouped", action="store_true")
    args = parser.parse_args()
    checkout = args.checkout.resolve(strict=True)
    sys.path[:0] = [str(checkout), str(checkout / "tests"), str(args.fixture.parent)]
    spec = importlib.util.spec_from_file_location("check_fixture", args.fixture)
    fixture = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(fixture)
    while True:
        with fixture.running(checkout, args.scratch, fixture.placeholders()) as (server, board):
            print(json.dumps(dict(origin=server.origin, instance=board.instance, **(grouped if args.grouped else seed)(board))), flush=True)
            for line in sys.stdin:
                if line.strip() == "fresh":
                    break
                if line.strip() == "tell":
                    arrival = post(board, "harbor", "New arrival while the panel is open.",
                                   intent="tell", addressees=["reader"])
                    print(json.dumps(dict(arrival=arrival)), flush=True)
            else:
                break


if __name__ == "__main__":
    main()
