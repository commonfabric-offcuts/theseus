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

    def send(text):
        return board.post(topic, text, addressees=["worker"], actor="reader")

    done = send("Paint for the gate")
    answer(board, topic, done, "The paint will arrive tomorrow.")
    board.command("topic.read_through", {"seq": board.ledger[-1]["seq"]}, {"topic_id": topic}, actor="reader")
    if topic.endswith("-empty"):
        return dict(topic=topic, done=done)
    with patch("aim_next.conversation._now_ms", return_value=int(time.time() * 1000) - 21 * 60 * 1000):
        quiet = send("Frame the harbor print")
    sent = send("Porch light timer")
    named = send("Seed swap flyer")
    pickup(board, named)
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
