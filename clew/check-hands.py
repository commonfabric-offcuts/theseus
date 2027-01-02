"""Only the disposable loopback fixture. Use real commands to cross each handoff."""
import json
from pathlib import Path
import sys
import time
from unittest.mock import patch


def pickup(board, mid):
    board.command("message.thumb", {"thumbed": True}, {"message_id": mid}, {"thumb_revision": 0}, actor="worker")


def answer(board, topic, mid, body):
    return board.post(topic, body, mid, actor="worker", addressees=["reader"],
                      reply_without_quote="Answers the entire request.", no_exchange="No labels in this topic.")


def prepare(board, topic):
    other = board.topic(topic)

    if topic.endswith(("-labels", "-calendar")):
        target = board.post(topic, "Check the garden fence")
        named = board.post(topic, "New seedlings")
        long = board.post(topic, "Choose a day this week to pick up the extra garden tools and take them to the shed")
        sent = board.post(topic, "Book the garden room", addressees=["worker"], actor="reader")
        active = board.post(topic, "Seed swap")
        board.command("topic.read_through", {"seq": board.ledger[-1]["seq"]}, {"topic_id": topic}, actor="reader")
        return dict(topic=topic, target=target, named=named, long=long, active=active, sent=sent)

    def send(text):
        return board.post(topic, text, addressees=["worker"], actor="reader")

    if topic.endswith(("-steady", "-refusal", "-delayed", "-banner")):
        if topic.endswith(("-delayed", "-banner")):
            older = send("Check the irrigation timer")
            pickup(board, older)
        else:
            older = board.post(topic, "Check the irrigation timer")
        for index in range(9):
            board.post(topic, "Garden plot " + str(index))
    done = send("Paint for the gate")
    answer(board, topic, done, "The paint will arrive tomorrow.")
    board.command("topic.read_through", {"seq": board.ledger[-1]["seq"]}, {"topic_id": topic}, actor="reader")
    if topic.endswith("-banner"):
        return dict(topic=topic, done=done, older=older)
    if topic.endswith("-steady"):
        return dict(topic=topic, done=done, other=board.post(topic, "Choose a paint color"), older=older)
    if topic.endswith("-untouched"):
        named = send("Seed swap flyer")
        pickup(board, named)
        return dict(topic=topic, named=named)
    if topic.endswith("-empty"):
        return dict(topic=topic, done=done)
    with patch("aim_next.conversation._now_ms", return_value=int(time.time() * 1000) - 21 * 60 * 1000):
        quiet = send("Frame the harbor print")
    sent = send("Porch light timer")
    if topic.endswith("-return"):
        return dict(topic=topic, sent=sent)
    named = send("Seed swap flyer")
    pickup(board, named)
    if topic.endswith("-flat"):
        return dict(topic=topic, named=named, done=done, sent=sent)
    if topic.endswith(("-refusal", "-delayed")):
        return dict(topic=topic, named=named, done=done, older=older)
    fresh = send("Kiln firing on Friday")
    answer(board, topic, fresh, "The kiln is booked for Friday.")
    return dict(topic=topic, other=other, named=named, quiet=quiet, done=done, sent=sent, fresh=fresh)


def main():
    fixture, checkout, scratch = [Path(arg).resolve(strict=True) for arg in sys.argv[1:]]
    if fixture.name != "clew_fixture.py" or not scratch.is_dir():
        raise ValueError("Expected clew_fixture.py, checkout and scratch directory")
    sys.path[:0] = [str(checkout), str(fixture.parent), str(fixture.parents[1] / "tests")]
    from clew_fixture import running
    with running(checkout, scratch, []) as (server, board):
        print(json.dumps(dict(origin=server.origin, instance=board.instance)), flush=True)
        for line in sys.stdin:
            action = line.strip()
            if action == "stop":
                return
            if action.startswith("studio-"):
                data = prepare(board, action)
                result = data
            elif action == "reply":
                result = board.post(data["topic"], "I have more seeds.", data["active"])
            elif action == "wrap":
                result = board.post(data["topic"], "I have the trays.", data["named"], addressees=["reader"])
            elif action == "ask":
                board.command("message.post", {"body": "Can you collect them?", "reply_to": data["long"],
                              "addressees": ["reader"], "intent": "ask"}, {"topic_id": data["topic"]})
                result = True
            elif action == "arrival":
                result = board.post(data["topic"], "Book the garden room")
            elif action == "file":
                board.command("stack.aside", {"through": board.ledger[-1]["seq"], "done": True},
                              {"message_id": data["older"]}, {"aside_revision": 0}, actor="reader")
                result = True
            elif action == "refill":
                # A self-reply changes the state but preserves the saved
                # position outside the initial eight rows.
                result = board.post(data["topic"], "Check it on Tuesday.", data["older"], actor="reader")
            elif action == "move":
                mid = data["other"]
                board.post(data["topic"], "Which paints are available?", mid, actor="reader", addressees=["worker"])
                result = answer(board, data["topic"], mid, "Green and blue.")
            elif action == "ack":
                pending = board.store.view("worker", "deliveries", {"limit": 100})["items"]
                delivery = next(row for row in pending if row["message_id"] == data["sent"])
                board.command("delivery.ack", {}, {"delivery_id": delivery["id"]}, actor="worker")
                result = True
            elif action == "read":
                board.command("topic.read_through", {"seq": board.ledger[-1]["seq"]},
                              {"topic_id": data["topic"]}, actor="reader")
                result = True
            elif action == "pickup":
                pickup(board, data["sent"])
                result = True
            elif action == "answer":
                result = answer(board, data["topic"], data["named"], "The flyer is ready to print.")
            else:
                raise ValueError("Unknown action")
            print(json.dumps(result), flush=True)


if __name__ == "__main__":
    main()
