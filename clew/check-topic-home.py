"""Real Core sources for the topic home browser check."""
from __future__ import annotations

import json
from pathlib import Path
import sys


def seed(board):
    topic = "studio"
    board.topic(topic)
    other = board.post(topic, "Paint for the gate")
    asks = []
    for label in ("Kiln firing on Friday", "Pick up the garden tools"):
        thread = board.post(topic, label, actor="reader", addressees=["worker"])
        ask = board.command("message.post", {
            "body": "Can you decide which to use?",
            "reply_to": thread, "reply_without_quote": "Entire request.",
            "intent": "ask", "addressees": ["reader"],
            "ask_wait": {"root_id": thread, "cover_revision": 0, "questions": [{
                "actor_id": "reader", "text": "Which one?", "options": ["Small kiln", "Large kiln"],
                "default": "Small kiln", "reason": None,
            }]},
        }, {"topic_id": topic}, actor="worker")["message_id"]
        asks.append([thread, ask])
    thread = board.post(topic, "Frame the harbor print", actor="reader", addressees=["worker"])
    answer = board.post(topic, "The shop opens at nine tomorrow.", thread, actor="worker",
                        addressees=["reader"], reply_without_quote="Entire request.")

    held = board.post(topic, "Seed swap flyer", actor="reader", addressees=["worker"])
    board.command("message.thumb", {"thumbed": True}, {"message_id": held}, {"thumb_revision": 0}, actor="worker")
    board.topic("clear")
    clear = board.post("clear", "Copper label", actor="reader", addressees=["worker"])
    board.command("message.thumb", {"thumbed": True}, {"message_id": clear}, {"thumb_revision": 0}, actor="worker")
    return {"topic": topic, "other": other, "asks": asks, "thread": thread, "answer": answer, "empty": clear}


def main():
    fixture, checkout, scratch = map(Path, sys.argv[1:])
    sys.path[:0] = [str(checkout), str(checkout / "tests"), str(fixture.parent)]
    from clew_fixture import running

    def configure(server, board):
        print(json.dumps({"origin": server.origin, "instance": board.instance, **seed(board)}), flush=True)

    with running(checkout, scratch, [], configure=configure):
        for line in sys.stdin:
            if line.strip() == "stop":
                return


if __name__ == "__main__":
    main()
