"""Exercise Pinned with real Core summaries on a disposable loopback board."""
import json
from pathlib import Path
import sys


def prepare(board):
    def pin(topic, mid, kind="message"):
        board.command("topic_pin.set", {"kind": kind, "pinned": True},
                      {"topic_id": topic, "message_id": mid}, actor="reader")

    pin("trail", board.post("trail", "Footbridge inspection"))
    edited = board.post("orchard", "Route for the irrigation line", actor="reader")
    pin("orchard", edited)
    board.command("message.edit", {"body": "**New route for the irrigation line**\n\n"
                                            "> Early proposal\n\n| Path | Feet |\n| --- | --- |\n| East | 21 |"},
                  {"message_id": edited}, {"message_revision": 1}, actor="reader")
    pin("orchard", board.post("orchard", "Which trees need water this afternoon?"))
    cover = board.post("orchard", "Harvest calendar")
    revision = board.view("dossier_cover", {"message_id": cover})["cover_revision"]
    board.command("stack.cover", {"nature": "Tracking", "stands": "Pick pears on Friday and plums next week."},
                  {"message_id": cover}, {"cover_revision": revision})
    pin("orchard", cover, "cover")
    pin("orchard", board.post("orchard", "Apricots along the south wall"))
    pin("orchard", board.post("orchard", "Tools and materials for replacing the old fence by the orchard entrance"))
    # The reader cannot post a public reply in a thread of only whispers.
    private = board.command("message.post", {"body": "Just checking the gate.", "whisper": True,
                                             "addressees": ["worker"]},
                            {"topic_id": "orchard"}, actor="reader")["message_id"]
    pins = board.view("topic_pins", {"topic_id": "orchard"})["pins"]
    return dict(edited=edited, private=private, thread=board.roots["orchard"], pins=pins)


def main():
    fixture, checkout, scratch = [Path(arg).resolve(strict=True) for arg in sys.argv[1:]]
    if fixture.name != "clew_fixture.py" or not scratch.is_dir():
        raise ValueError("Expected clew_fixture.py, checkout and scratch directory")
    sys.path[:0] = [str(checkout), str(fixture.parent), str(fixture.parents[1] / "tests")]
    from clew_fixture import placeholders, running
    with running(checkout, scratch, list(placeholders())) as (server, board):
        data = prepare(board)
        print(json.dumps(dict(origin=server.origin, instance=board.instance, **data)), flush=True)
        for line in sys.stdin:
            if line.strip() == "stop":
                return
            if line.startswith("edge "):
                for index in range(int(line.split()[1])):
                    mid = board.post("harbor", f"Dock inspection {index}")
                    board.command("topic_pin.set", {"kind": "message", "pinned": True},
                                  {"topic_id": "harbor", "message_id": mid}, actor="reader")
                print(json.dumps([pin["id"] for pin in board.view("topic_pins", {"topic_id": "harbor"})["pins"]]), flush=True)
            elif line.strip() == "reduce":
                for pin in data["pins"][1:]:
                    board.command("topic_pin.set", {"kind": pin["kind"], "pinned": False},
                                  {"topic_id": "orchard", "message_id": pin["id"]}, actor="reader")
                print(json.dumps(board.view("topic_pins", {"topic_id": "orchard"})["pins"]), flush=True)
            else:
                raise ValueError("Unknown command")


if __name__ == "__main__":
    main()
