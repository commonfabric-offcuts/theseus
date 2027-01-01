"""A disposable board. Use the same Keep act as the full page and real archive folds."""
import json
import os
from pathlib import Path
import sys


def prepare(board, suffix):
    def empty(label, title):
        topic = label + suffix
        target = {"opening_id": topic}
        board.command("opening.save", {"workspace_id": "w", "topic_id": topic, "title": title,
                      "participants": ["reader", "worker"] if suffix.startswith("finish") else ["reader"],
                      "body": "", "attachments": []}, target, {"opening_revision": 0})
        board.command("opening.publish", {}, target, {"opening_revision": 1})
        return topic

    def file(root, **options):
        board.command("stack.aside", {"through": board.ledger[-1]["seq"], **options},
                      {"message_id": root}, {"aside_revision": 0}, actor="reader")

    active = empty("active", "Garden plans")
    if suffix.startswith("finish"):
        if suffix != "finish1440":
            for label in ["Fill the water tank", "Check the drip lines"]:
                file(board.post(active, label), done=True)
        other = board.post(active, "Where should we plant the new fruit trees?")
        root = board.post(active, "Can we use the greenhouse before the first frost?", actor="worker",
                          divergence_reason="Separate greenhouse repair")
        result = board.post(active, "I fitted a new pane and checked the windows.", root)
        return dict(topic=active, root=root, result=result, other=other)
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
            if action in ("390", "1280", "1440", "finish390", "finish1280", "finish1440"):
                data = prepare(board, action)
                result = data
            elif action == "other-post":
                result = board.post(data["topic"], "The orchard has room for one more tree.", data["other"], ["reader"])
            elif action == "arrival":
                result = board.post(data["active"], "The seedlings are ready.", data["prior"], ["reader"])
            else:
                raise ValueError("Unexpected fixture command")
            print(json.dumps(result), flush=True)


if __name__ == "__main__":
    main()
