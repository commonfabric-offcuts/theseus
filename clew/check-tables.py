"""Real messages and pins on a disposable loopback board."""
import json
from pathlib import Path
import sys


TWO = """| Orchard | ETA |
| --- | --- |
| North slope | ~1–2 h |
| Upper terrace | ~2–3 h |
| Meadow | Tomorrow |"""
FOUR = """| Message | Orchard | Next visit | ETA |
| --- | --- | --- | --- |
| Inspect the irrigation line by the gate | North embankment | Tomorrow morning | ~1–2 h |
| Replace the cracked connector | Greenhouse terrace | Friday afternoon | ~2–3 h |
| Walk the footpath to the east gate | Riverside allotment | Saturday morning | ~1–2 h |"""


def main():
    fixture, checkout, scratch = [Path(arg).resolve(strict=True) for arg in sys.argv[1:]]
    if fixture.name != "clew_fixture.py" or not scratch.is_dir():
        raise ValueError("Expected clew_fixture.py, checkout and scratch directory")
    sys.path[:0] = [str(checkout), str(fixture.parent), str(fixture.parents[1] / "tests")]
    from clew_fixture import placeholders, running

    with running(checkout, scratch, list(placeholders())) as (server, board):
        def pin(body):
            mid = board.post("orchard", body)
            board.command("topic_pin.set", {"kind": "message", "pinned": True},
                          {"topic_id": "orchard", "message_id": mid}, actor="reader")
            return mid

        title = ("Orchard maintenance and irrigation plan for the north slope and the greenhouse terrace "
                 "before the next harvest, including next week’s repair visits and the work scheduled "
                 "for the lower field")
        saved = pin(f"> What work is due this week?\n\n**{title}**\n\n{FOUR}\n\n> Please close the gate.")
        thread = board.post("orchard", "Orchard visits")
        plain = board.post("orchard", "We have three visits planned before the harvest. "
                           "Please leave the gate clear so we can bring in the new irrigation pipe.", thread)
        two = board.post("orchard", "**Travel times**\n\n" + TWO, thread)
        four = board.post("orchard", "**This week’s visits**\n\n" + FOUR, thread)
        prose = board.post("orchard", "Please leave the gate clear for the maintenance team. " * 5
                           + "\n\n" + TWO, thread, actor="reader")
        fence = board.post("orchard", "```\n" + "order " * 40 + "\n```\n\n" + TWO, thread, actor="reader")
        intro = board.post("orchard", "This week’s plan\n\nCheck the orchard.\n\n" + FOUR, thread)
        wide = board.post("orchard", "Parts inventory\n\n| Part | Quantity |\n| --- | --- |\n| "
                          + "A" * 112 + " | 12 |", thread, actor="reader")
        print(json.dumps(dict(origin=server.origin, instance=board.instance, thread=thread, title=title,
                              saved=saved, plain=plain, two=two, four=four, wide=wide, prose=prose,
                              fence=fence, intro=intro)), flush=True)
        for line in sys.stdin:
            if line.strip() == "stop":
                return
            if line.strip() != "add":
                raise ValueError("Unknown command")
            pin("Spare keys\n\nThe shed key is in the office.")
            pin("Gate repair\n\nMeet at the gate at nine.")
            print("added", flush=True)


if __name__ == "__main__":
    main()
