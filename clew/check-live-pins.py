"""Remote actions for the live Pinned check. Only disposable loopback boards."""
import json
from pathlib import Path
import sys


def report(number):
    return f"Water for row {number}\n\n| Bed | Gallons |\n| --- | --- |\n| South | {number * 10} |\n| North | 15 |"


def more_pieces(board):
    """Exercise kinds that do not carry a message edit time."""
    topic = {"topic_id": "trail"}
    root = board.post("trail", "Trail repairs")

    def pin(kind, **fields):
        board.command("topic_pin.set", {"kind": kind, "pinned": True}, dict(topic, **fields), actor="reader")

    def cover(words):
        revision = board.view("dossier_cover", {"message_id": root})["cover_revision"]
        board.command("stack.cover", {"nature": "Tracking", "stands": words},
                      {"message_id": root}, {"cover_revision": revision})

    def notebook(scope, body, revision=0):
        target = {"item_id": "n-" + scope}
        if not revision:
            target["owner_scope"] = {"kind": scope, "id": "trail" if scope == "topic" else "w"}
        board.command("memory.revise" if revision else "memory.create",
                      {"title": scope.title() + " map", "body": body, "attachments": [], "references": []},
                      target, {"item_revision": revision})

    cover("Waiting for materials")
    pin("cover", message_id=root)
    pin("dossier", message_id=root)
    for scope in ("topic", "workspace"):
        notebook(scope, "Original " + scope + " route")
        pin("page", item_id="n-" + scope)
    wiki = board.command("wiki.create", {
        "name": "Trail work", "purpose": "keeps", "keeps": "Plans", "keeper_id": "worker",
        "cadence": "nightly", "approve_first": False,
    }, topic)
    page = board.command("knowledge.wiki_page_create", {
        "name": "Spring work", "kind": "Project", "allow_duplicate": False,
        "instructions": "", "attachments": [], "photo_ref": None,
    }, {"wiki_id": wiki["wiki_id"]})
    pin("wiki_page", page_id=page["page_id"])
    lone = board.post("trail", "Original sign")
    pin("dossier", message_id=lone)

    def field():
        board.command("knowledge.field_add", {
            "section": "About", "subject": "Trail repairs", "field": "Next step", "words": "Send the map",
            "sources": [{"kind": "message", "ref": root}],
        }, {"page_id": page["page_id"]})

    return {"cover": lambda: cover("Materials have arrived"),
            "reply": lambda: board.post("trail", "We have a new bridge", root, ["reader"]),
            "topic": lambda: notebook("topic", "Revised topic route", 1),
            "workspace": lambda: notebook("workspace", "Revised workspace route", 1),
            "wiki": field,
            "retire": lambda: board.command("message.retract", {}, {"message_id": lone}),
            "delete": lambda: board.command("memory.delete", {"deleted": True}, {"item_id": "n-topic"}, {"item_revision": 2}),
            "restore": lambda: board.command("memory.delete", {"deleted": False}, {"item_id": "n-topic"}, {"item_revision": 3})}


def main():
    fixture, checkout, scratch = [Path(arg).resolve(strict=True) for arg in sys.argv[1:]]
    sys.path[:0] = [str(checkout), str(fixture.parent), str(fixture.parents[1] / "tests")]
    from clew_fixture import placeholders, running
    with running(checkout, scratch, list(placeholders())) as (server, board):
        target = {"topic_id": "orchard"}
        board.command("participation.set", {"actor_id": "worker", "present": True}, target,
                      {"topic_revision": board.view("topic", target)["topic"]["version"]})
        mid = board.command("message.post", {"body": report(1), "divergence_reason": "Irrigation check"},
                            target, actor="worker")["message_id"]
        for name in ("Harvest dates", "Seed orders", None, "Tool repairs", "Fence supplies"):
            body = "Check with the orchard team on Thursday."
            if name == "Fence supplies":
                body += "\n\nMore fence supplies." * 28
            message = board.post("orchard", name + "\n\n" + body) if name else mid
            if name == "Seed orders":
                retractable = message
            board.command("topic_pin.set", {"kind": "message", "pinned": True},
                          dict(target, message_id=message), actor="reader")
        for n in range(24):
            board.post("orchard", f"Picking schedule for block {n + 1}")
        board.command("topic.read_through", {"seq": board.ledger[-1]["seq"]}, target, actor="reader")
        print(json.dumps(dict(origin=server.origin, instance=board.instance, mid=mid)), flush=True)
        others = {}
        version = 1
        for line in sys.stdin:
            action = line.strip()
            if action == "stop":
                return
            if action == "retract":
                board.command("message.retract", {}, {"message_id": retractable})
                print("true", flush=True)
                continue
            if action == "prepare":
                others = more_pieces(board)
                print("true", flush=True)
                continue
            if action in others:
                others[action]()
                print("true", flush=True)
                continue
            if action == "arrival":
                board.post("orchard", "Checking the route.")
                print("true", flush=True)
                continue
            if action == "reload":
                board.post("orchard", "The truck has arrived.")
            if action not in ("edit", "reload", "burst", "grow"):
                raise ValueError(action)
            for _ in range(3 if action == "burst" else 1):
                words = report(version + 1)
                if action == "grow":
                    words += "\n| Terrace | 40 |" * 5
                board.command("message.edit", {"body": words}, {"message_id": mid},
                              {"message_revision": version}, actor="worker")
                version += 1
            print(json.dumps(version), flush=True)


if __name__ == "__main__":
    main()
