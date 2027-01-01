"""Serve long messages from both authors on an isolated Clew board."""
import json
import os
from pathlib import Path
import sys


def prepare(board, topic, title, heading):
    target = {"topic_id": topic}
    version = board.view("topic", target)["topic"]["version"]
    board.command("topic.update", {"title": title}, target, {"topic_revision": version})
    root = board.post(topic, heading)
    body = "\n\n".join(
        f"Day {day}. We walked the north shore at low tide and marked the waterline. "
        "The last wooden steps were still above the waves when the boats came in."
        for day in range(1, 20))
    peer = board.post(topic, "Morning survey\n\n" + body, root, actor="visitor")
    run = board.post(topic, "We found another set of marks along the waterline just before the steps. "
                            "They disappeared with the rising tide.", root, actor="visitor")
    own = board.post(topic, "Afternoon survey\n\n" + body, root, actor="reader")
    # Leave a full screen below the second bubble, even in a preview.
    board.post(topic, "\n".join(f"Tide {i}" for i in range(45)), root)
    data = dict(topic=topic, peer=peer, run=run, own=own)
    if topic == "harbor":
        thread = board.post(topic, "High water")
        edited = board.post(topic, "Afternoon readings", thread, actor="reader")
        board.command("message.edit", {"body": "Updated readings\n\n" + body},
                      {"message_id": edited}, {"message_revision": 1}, actor="reader")
        data["edited"] = edited
        other = board.post(topic, "Early tide", thread, actor="visitor")
        board.command("message.edit", {"body": "Another reading\n\n" + body},
                      {"message_id": other}, {"message_revision": 1}, actor="visitor")
        data["other"] = other
    return data


def main():
    fixture, checkout, scratch = [Path(arg).resolve(strict=True) for arg in sys.argv[1:]]
    if fixture.name != "clew_fixture.py" or not scratch.is_dir():
        raise ValueError("Expected clew_fixture.py, checkout and scratch directory")
    sys.path[:0] = [str(checkout), str(fixture.parent), str(fixture.parents[1] / "tests")]
    from clew_fixture import placeholders, running
    os.umask(0o077)
    with running(checkout, scratch, [(topic, rows[:4]) for topic, rows in placeholders()]) as (server, board):
        short = prepare(board, "harbor", "Harbor", "Field notes")
        title = "Surveying the waterline along the old wooden steps on the north shore"
        heading = ("Observations from the last three weeks at the wooden steps and along the north shore "
                   "as the morning tides receded and the boats returned to the harbor")
        wide = prepare(board, "trail", title + " before winter", heading)
        narrow = prepare(board, "orchard", title.replace("old ", ""), heading)
        print(json.dumps(dict(origin=server.origin, instance=board.instance, short=short, wide=wide, narrow=narrow)), flush=True)
        sys.stdin.readline()


if __name__ == "__main__":
    main()
