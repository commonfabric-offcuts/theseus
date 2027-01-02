"""Real Core sources for the topic home browser check."""
from __future__ import annotations

import json
from pathlib import Path
import sys
import time
from unittest.mock import patch


def make_ask(board, topic, label, prompt="Which kiln should we use?", options=("Small kiln", "Large kiln"), *, thread=None):
    if thread is None:
        thread = board.post(topic, label, actor="reader", addressees=["worker"])
    ask = board.command("message.post", {
        "body": prompt, "reply_to": thread, "reply_without_quote": "Entire request.",
        "intent": "ask", "addressees": ["reader"],
        "ask_wait": {"root_id": thread, "cover_revision": 0, "questions": [{
            "actor_id": "reader", "text": prompt, "options": list(options),
            "default": options[0], "reason": None,
        }]},
    }, {"topic_id": topic}, actor="worker")["message_id"]
    return [thread, ask]


def seed(board):
    topic = "studio"
    board.topic(topic)
    other = board.post(topic, "Paint for the gate")
    kiln = ("Which kiln should we use for the Friday workshop? The two morning classes made bowls, mugs, "
            "and planters. We need space for the wide pieces along the bottom shelf and enough time for the kiln "
            "to cool before the afternoon group arrives to pick up their work.")
    asks = [make_ask(board, topic, "Kiln firing on Friday", kiln),
            make_ask(board, topic, "Pick up the garden tools", "When can you collect them?", ("Today", "Tomorrow"))]
    thread = board.post(topic, "Frame the harbor print", actor="reader", addressees=["worker"])
    answer = board.post(topic, "The shop opens at nine tomorrow.", thread, actor="worker",
                        addressees=["reader"], reply_without_quote="Entire request.")

    held = board.post(topic, "Seed swap flyer", actor="reader", addressees=["worker"])
    board.command("message.thumb", {"thumbed": True}, {"message_id": held}, {"thumb_revision": 0}, actor="worker")
    sent = board.post(topic, "Carry the paint tins", actor="reader", addressees=["worker"])
    board.topic("clear")
    clear = board.post("clear", "Copper label", actor="reader", addressees=["worker"])
    board.command("message.thumb", {"thumbed": True}, {"message_id": clear}, {"thumb_revision": 0}, actor="worker")
    board.topic("quiet")
    quiet_sent = board.post("quiet", "Order the hose fitting", actor="reader", addressees=["worker"])
    with patch("aim_next.conversation._now_ms", return_value=int(time.time() * 1000) - 21 * 60 * 1000):
        quiet = board.post("quiet", "Check the irrigation timer", actor="reader", addressees=["worker"])
    only = board.topic("settle", actor="reader")
    make_ask(board, "settle", "Confirm the workshop time", "Which day?", ("Friday", "Saturday"), thread=only)
    board.topic("schedule")
    other_table = board.post("schedule", "Review the roster")
    schedule = board.post("schedule", "Opening hours", actor="reader", addressees=["worker"])
    table = board.post("schedule", "**These are the pickup times for the next two weeks.**\n\n"
               "Use the **west entrance** for every pickup.\n\n"
               "| Day | Time | Notes |\n| --- | --- | --- |\n" +
               "\n".join(f"| Day {day} | 09:00 | Pick up at the west entrance. |" for day in range(1, 9)),
               schedule, actor="worker", addressees=["reader"], reply_without_quote="Entire request.")
    board.topic("editor")
    editor, _ = make_ask(board, "editor", "Confirm the workshop date")
    other_editor = board.post("editor", "Lock up the studio")
    return {"topic": topic, "other": other, "held": held, "sent": sent, "asks": asks,
            "thread": thread, "answer": answer, "empty": clear,
            "quiet": quiet, "only": only, "otherTable": other_table, "table": table, "quietSent": quiet_sent,
            "editor": editor, "otherEditor": other_editor}


def main():
    fixture, checkout, scratch = map(Path, sys.argv[1:])
    sys.path[:0] = [str(checkout), str(checkout / "tests"), str(fixture.parent)]
    from clew_fixture import running

    def configure(server, board):
        print(json.dumps({"origin": server.origin, "instance": board.instance, **seed(board)}), flush=True)

    with running(checkout, scratch, [], configure=configure) as (_, board):
        for line in sys.stdin:
            action = line.strip()
            if action == "stop":
                return
            if action == "arrival":
                result = make_ask(board, "studio", "Reserve the drying rack", "Do you need a shelf?",
                                  ("One shelf", "Two shelves"))
            elif action.startswith("settle "):
                board.command("message.choose", {"ordinal": 0}, {"message_id": action.split()[1]},
                              {"message_revision": 1}, actor="reader")
                result = True
            else:
                raise ValueError("Unknown control")
            print(json.dumps(result), flush=True)


if __name__ == "__main__":
    main()
