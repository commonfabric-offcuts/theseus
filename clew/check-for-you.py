"""Seed the For you check with real asks, preview cover, and addressed delivery."""
from __future__ import annotations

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


def seed_cards(board):
    topic = {"topic_id": "orchard"}
    board.command("participation.set", {"actor_id": "worker", "present": True}, topic,
                  {"topic_revision": board.view("topic", topic)["topic"]["version"]})
    cards = []
    for count in (3, 4):
        options = ["Hold the two halves", "Hold the one day", "Wait for confirmation",
                   "Ask the volunteers before changing the time of the afternoon talk"][:count]
        prompt = "Which [seed swap](https://example.com/swap) plan should I hold?"
        # One card has the question after the facts, split across lines.
        # The other stores the question separately from the current body.
        if count == 3:
            question = "Which seed swap plan should I hold?"
            body = "@reader The hall is free on both days.\n\n**" + prompt.replace("plan ", "plan\n") + "**"
        else:
            question = "@reader @worker is free. " + prompt
            body = "@reader The hall has new opening hours."
        body += ("\n\n- **Two halves** with a break for lunch.\n- **One day** with a later start."
                 "\n\nBoth are at [Mill Lane Hall](https://example.com/hall). I won’t book it.")
        message = post(board, "orchard", body, intent="ask", addressees=["reader"],
                       ask_wait={"root_id": None, "cover_revision": 0, "questions": [
                           {"actor_id": "reader", "text": question, "options": options,
                            "default": options[2], "reason": None}]})
        cards.append({"message": message, "options": options})
    return {"cards": cards}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fixture", type=Path)
    parser.add_argument("scratch", type=Path)
    parser.add_argument("--checkout", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--cards", action="store_true")
    parser.add_argument("--grouped", action="store_true")
    args = parser.parse_args()
    checkout = args.checkout.resolve(strict=True)
    sys.path[:0] = [str(checkout), str(checkout / "tests"), str(args.fixture.parent)]
    spec = importlib.util.spec_from_file_location("check_fixture", args.fixture)
    fixture = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(fixture)
    while True:
        with fixture.running(checkout, args.scratch, fixture.placeholders()) as (server, board):
            seeded = (seed_cards if args.cards else grouped if args.grouped else seed)(board)
            print(json.dumps(dict(origin=server.origin, instance=board.instance, harbor=board.roots["harbor"], **seeded)), flush=True)
            root = board.roots["harbor"]
            for line in sys.stdin:
                if line.strip() == "fresh":
                    break
                if line.strip() == "history":
                    for index in range(48):
                        board.post("harbor", f"Earlier sailing {index}", root)
                    board.command("topic.read_through", {"seq": board.ledger[-1]["seq"]},
                                  {"topic_id": "harbor"}, actor="reader")
                    print(json.dumps(dict(root=root)), flush=True)
                if line.strip() == "arrive":
                    arrival = board.post("harbor", f"New sailing {board.serial}", root)
                    print(json.dumps(dict(arrival=arrival)), flush=True)
                if line.strip() == "ask-again" and args.grouped:
                    thread = seeded["ask"]
                    # A second author keeps the original question open.
                    arrival = post(board, "orchard", "Should we bring a ladder?", actor="owner", reply_to=thread,
                                   reply_without_quote="A second question about the trees.", intent="ask",
                                   addressees=["reader"])
                    original = board.view("source", {"source_ref": {"kind": "message", "id": thread}})
                    assert original["question"]["can_answer_by_reply"]
                    print(json.dumps(dict(arrival=arrival)), flush=True)
                if line.strip() == "tell":
                    arrival = post(board, "harbor", "New arrival while the panel is open.",
                                   intent="tell", addressees=["reader"])
                    print(json.dumps(dict(arrival=arrival)), flush=True)
            else:
                break


if __name__ == "__main__":
    main()
