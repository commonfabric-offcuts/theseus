"""Make one short visit for writing and a longer one with read history."""
import json
from pathlib import Path
import sys

fixture, checkout, scratch = [Path(arg).resolve(strict=True) for arg in sys.argv[1:]]
if fixture.name != "clew_fixture.py" or not scratch.is_dir():
    raise ValueError("Expected clew_fixture.py, checkout and scratch directory")
sys.path[:0] = [str(checkout), str(fixture.parent), str(fixture.parents[1] / "tests")]
from clew_fixture import running

with running(checkout, scratch, [("orchard", ["Orchard"]), ("garden", ["Garden"])]) as (server, board):
    root = board.post("garden", "The garden in June")
    for day in range(1, 19):
        board.post("garden", f"June {day}. Rain fell before dawn.\n\nThe roses are starting to bloom.\n\nThe gate is open.", root)
    board.command("topic.read_through", {"seq": board.ledger[-1]["seq"]}, {"topic_id": "garden"}, actor="reader")
    board.post("orchard", "Where should the apple trees go?", addressees=["reader"])
    board.post("orchard", "Can the pear trees stay by the wall?")
    print(json.dumps(dict(origin=server.origin, instance=board.instance)), flush=True)
    for line in sys.stdin:
        if line.strip() == "stop":
            break
        if line.strip() != "arrive":
            raise ValueError("Unexpected fixture command")
        print(json.dumps(board.post("garden", "A new flower opened today.", root, ["reader"])), flush=True)
