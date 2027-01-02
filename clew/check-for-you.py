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


def seed_cards(board):
    topic = {"topic_id": "orchard"}
    board.command("participation.set", {"actor_id": "worker", "present": True}, topic,
                  {"topic_revision": board.view("topic", topic)["topic"]["version"]})
    cards = []
    for count, edited in ((3, False), (4, False), (4, True)):
        options = ["Hold the two halves", "Later", "Wait for confirmation",
                   "Ask the volunteers before changing the time of the afternoon talk"][:count]
        prompt = "Which [seed swap](https://example.com/swap) plan should I hold?"
        # One card has the question after the facts, split across lines.
        # The four-option Ask starts with its question stored separately.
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
        item, = board.view("topic_messages", dict(topic, message_ids=[message]))["items"]
        sent = item["sent_ms"]
        if edited:
            # For you takes its edited prompt from the body. Use the same
            # question on all surfaces after the author removes the details.
            revised = question
            board.command("message.edit", {"body": revised}, {"message_id": message}, {"message_revision": 1},
                          actor="worker")
            item, = board.view("topic_messages", dict(topic, message_ids=[message]))["items"]
            assert item["sent_ms"] == sent and item["edited_ms"] > sent
        cards.append({"message": message, "options": options, "sent": sent, "revision": item["revision"]})
        # Give the reader enough room to scroll past the title and open
        # the same Ask from the held cover, including at desktop widths.
        for n in range(1, 9):
            board.post("orchard", f"Table {n} needs two chairs and a label.\n\nPlease leave the aisle clear.", message)
    return {"cards": cards}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fixture", type=Path)
    parser.add_argument("scratch", type=Path)
    parser.add_argument("--checkout", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--cards", action="store_true")
    args = parser.parse_args()
    checkout = args.checkout.resolve(strict=True)
    sys.path[:0] = [str(checkout), str(checkout / "tests"), str(args.fixture.parent)]
    spec = importlib.util.spec_from_file_location("check_fixture", args.fixture)
    fixture = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(fixture)
    while True:
        with fixture.running(checkout, args.scratch, fixture.placeholders()) as (server, board):
            print(json.dumps(dict(origin=server.origin, instance=board.instance, harbor=board.roots["harbor"], **(seed_cards if args.cards else seed)(board))), flush=True)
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
                if line.strip() == "tell":
                    arrival = post(board, "harbor", "New arrival while the panel is open.",
                                   intent="tell", addressees=["reader"])
                    print(json.dumps(dict(arrival=arrival)), flush=True)
            else:
                break


if __name__ == "__main__":
    main()
