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
        def pin(body, **options):
            mid = board.post("orchard", body, **options)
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
        quoted_fence = board.post("orchard", "> ```\n> " + "order " * 40 + "\n> ```\n\n" + TWO,
                                  thread, actor="reader")
        intro = board.post("orchard", "This week’s plan\n\nCheck the orchard.\n\n" + FOUR, thread)
        wide = board.post("orchard", "Parts inventory\n\n| Part | Quantity |\n| --- | --- |\n| "
                          + "A" * 112 + " | 12 |", thread, actor="reader")
        quoted = "\n".join("> " + row for row in FOUR.splitlines())
        quote = board.post("orchard", "First part\n\n" + quoted, thread, actor="reader")
        mixed = board.post("orchard", TWO + "\n\n" + quoted, thread, actor="reader")
        print(json.dumps(dict(quote=quote, mixed=mixed, origin=server.origin, instance=board.instance, thread=thread, title=title,
                              saved=saved, plain=plain, two=two, four=four, wide=wide, prose=prose,
                              fence=fence, quotedFence=quoted_fence, intro=intro)), flush=True)
        for line in sys.stdin:
            if line.strip() == "stop":
                return
            if line.strip() == "quotes":
                only = pin("> Save the red basket.", actor="worker", divergence_reason="Independent pin edit")
                reply = pin("> Where is it?\n\nBy the red gate.", actor="worker", divergence_reason="Independent pin edit")
                board.command("topic.read_through", {"seq": board.ledger[-1]["seq"]},
                              {"topic_id": "orchard"}, actor="reader")
                for mid, words in ((only, "> Save the green basket."),
                                   (reply, "> Where is it?\n\nBy the green gate.")):
                    board.command("message.edit", {"body": words}, {"message_id": mid},
                                  {"message_revision": 1}, actor="worker")
                print(json.dumps([only, reply]), flush=True)
                continue
            if line.strip() == "titles":
                prefix = "January status " * 13
                heading = prefix + "Final visit"
                eta = "ETA ~1–2 h " + heading
                correction = prefix + "Correction after the table"
                ids = []
                for body in (f"## {heading}\n\n{FOUR}\n\n{correction}",
                             f"> Plan?\n\n## {heading}\n\n{FOUR}",
                             f"**{heading}**\nTomorrow at noon.\n\n{FOUR}",
                             f"## {eta}\n\n{FOUR}\n\n{correction}",
                             f"> {'Q' * 401}\n\n## {heading}\n\n{FOUR}\n\n{correction}",
                             f"> {'Q' * 401}\n\n{heading}\n\n{FOUR}\n\n{correction}",
                             f"> {'Q' * 507}\n\n## {heading}\n\n{FOUR}\n\n{correction}",
                             f"> {'Q' * 550}\n\n{heading}\n\n{FOUR}\n\n{correction}"):
                    mid = pin("Early draft", actor="reader")
                    board.command("message.edit", {"body": body}, {"message_id": mid},
                                  {"message_revision": 1}, actor="reader")
                    ids.append(mid)
                print(json.dumps(dict(ids=ids, heading=heading, eta=eta, correction=correction)), flush=True)
                continue
            if line.strip() != "add":
                raise ValueError("Unknown command")
            pin("Spare keys\n\nThe shed key is in the office.")
            pin("Gate repair\n\nMeet at the gate at nine.")
            print("added", flush=True)


if __name__ == "__main__":
    main()
