"""A disposable board. Use the same Keep act as the full page and real archive folds."""
from datetime import datetime, timedelta
import json
import os
from pathlib import Path
import sys
from unittest.mock import patch


def prepare(board, suffix):
    def empty(label, title):
        topic = label + suffix
        target = {"opening_id": topic}
        board.command("opening.save", {"workspace_id": "w", "topic_id": topic, "title": title,
                      "participants": ["reader"], "body": "", "attachments": []}, target, {"opening_revision": 0})
        board.command("opening.publish", {}, target, {"opening_revision": 1})
        return topic

    def file(root, **options):
        board.command("stack.aside", {"through": board.ledger[-1]["seq"], **options},
                      {"message_id": root}, {"aside_revision": 0}, actor="reader")

    if suffix.startswith("menus-"):
        from aim_next import conversation

        garden = empty("garden", "Community garden")
        yesterday = datetime.now().replace(hour=12) - timedelta(days=1)
        with patch.object(conversation, "_now_ms", return_value=int(yesterday.timestamp() * 1000)):
            oldest = board.post(garden, "Where should we plant the new fruit trees and build the greenhouse before spring?")
        # Keep makes the list use its inclusive projection with activity dates.
        file(board.post(garden, "Water the seedlings"), keep=True)
        newest = board.post(garden, "Schedule the next volunteer day")
        filed = empty("filed", "Field notes")
        for label in ["Arrange a seed exchange", "Replace the potting bench"]:
            file(board.post(filed, label), done=True)
        for label in ["Check the irrigation lines", "Order wildflower seeds"]:
            file(board.post(filed, label))
        return dict(garden=garden, oldest=oldest, newest=newest, filed=filed)

    active = empty("active", "Garden plans")
    prior = board.post(active, "Choose a spot for the greenhouse")
    kept = board.post(active, "Check the soil before planting")
    file(kept, keep=True)
    latest = board.post(active, "Schedule the next volunteer day")
    board.post(active, "Would Saturday morning work?", latest, ["reader"])
    former = empty("former", "Community orchard")
    only = board.post(former, "A home for the beehives")
    file(only, keep=True)
    none = empty("none", "Field notes")
    archive, done = [], []
    for label in ["Planting dates", "Irrigation schedule", "Wildflower seed order", "Spring clean-up",
                  "Bench repairs", "Arrange a seed exchange", "Clean the potting shed", "Map the garden",
                  "Trim the fruit trees", "Check the rain barrels", "New compost bins"]:
        archive.append(board.post(none, label))
        done.append(board.post(none, label + " · notes"))
    # A reply by this reader advances latest without moving the opener's
    # rank. Both replied-to roots belong beyond the ten-row boundary.
    for shelf, options in ((archive, {}), (done, {"done": True})):
        board.post(none, "I checked these dates.", shelf[0], actor="reader")
        for root in shelf:
            file(root, **options)
    last = board.post(none, "Prepare the new planting beds")
    for label in ["North", "East", "South", "West", "Center", "Southwest", "Entrance", "Fence"]:
        board.post(none, label + " bed\n\n" + "We can move the young plants after the rain. " * 8, last)
    many = empty("many", "Nursery")
    oldest = board.post(many, "Additional beds")
    board.post(many, "Latest reply to a thread outside the opening", oldest, ["reader"])
    second = board.post(many, "Storage")
    for n in range(30):
        board.post(many, "Section " + str(n + 1))
    board.post(many, "I checked the extra beds.", oldest, actor="reader")
    through = board.ledger[-1]["seq"]
    return dict(many=many, oldest=oldest, second=second, through=through, active=active, prior=prior, kept=kept, latest=latest, none=none, last=last, former=former, only=only,
                done=done[::-1], archive=archive[::-1], never=empty("never", "Summer picnic"))


def main():
    fixture, checkout, scratch = [Path(arg).resolve(strict=True) for arg in sys.argv[1:]]
    if fixture.name != "clew_fixture.py" or not scratch.is_dir():
        raise ValueError("Expected clew_fixture.py, checkout and scratch directory")
    sys.path[:0] = [str(checkout), str(fixture.parent), str(fixture.parents[1] / "tests")]
    from clew_fixture import running
    os.umask(0o077)
    with running(checkout, scratch, []) as (server, board):
        print(json.dumps(dict(origin=server.origin, instance=board.instance)), flush=True)
        for line in sys.stdin:
            action = line.strip()
            if action == "stop":
                return
            if action in ("390", "1280", "1440", "menus-390", "menus-1280"):
                data = prepare(board, action)
                result = data
            elif action == "arrival":
                result = board.post(data["active"], "The seedlings are ready.", data["prior"], ["reader"])
            else:
                raise ValueError("Unexpected fixture command")
            print(json.dumps(result), flush=True)


if __name__ == "__main__":
    main()
