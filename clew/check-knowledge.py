"""Open a fresh disposable Knowledge board for each browser case."""

import json
import os
from pathlib import Path
import sys


def populate(board):
    topic = {"topic_id": "orchard"}
    wiki = board.command("wiki.create", {
        "name": "Orchard work", "purpose": "keeps", "keeps": "Field notes",
        "keeper_id": "worker", "cadence": "nightly", "approve_first": False,
    }, topic)
    page = board.command("knowledge.wiki_page_create", {
        "name": "Spring projects", "kind": "Project", "allow_duplicate": False,
        "instructions": "", "attachments": [], "photo_ref": None,
    }, {"wiki_id": wiki["wiki_id"]})
    message = board.post("orchard", "North fence field report\n\nCheck the posts")
    for field, words in [("Progress", "40%"), ("Next step", "Check the posts")]:
        board.command("knowledge.field_add", {
            "section": "About", "subject": "North fence", "field": field, "words": words,
            "sources": [{"kind": "message", "ref": message}],
        }, {"page_id": page["page_id"]})
    board.command("memory.create", {
        "title": "Bee-friendly flowers", "body": "Plant crocuses.", "attachments": [], "references": [],
    }, {"item_id": "n-flowers", "owner_scope": {"kind": "topic", "id": "orchard"}}, {"item_revision": 0})
    board.post("orchard", "[Planting guide](https://example.org/preview/garden)")
    return message


def main():
    fixture, checkout, scratch = [Path(arg).resolve(strict=True) for arg in sys.argv[1:]]
    if fixture.name != "clew_fixture.py" or not scratch.is_dir():
        raise ValueError("Expected clew_fixture.py, checkout and scratch directory")
    sys.path[:0] = [str(checkout), str(fixture.parent), str(fixture.parents[1] / "tests")]
    from clew_fixture import placeholders, running

    os.umask(0o077)
    while True:
        with running(checkout, scratch, list(placeholders())) as (server, board):
            # Keep a real waiting count while the reader works in another topic.
            board.command("message.post", {
                "body": "Can we reopen the trail?", "intent": "ask", "addressees": ["reader"],
                "divergence_reason": "Independent trail question",
            }, {"topic_id": "trail"}, actor="owner")
            print(json.dumps({"origin": server.origin, "instance": board.instance,
                              "message": populate(board)}), flush=True)
            if sys.stdin.readline().strip() != "fresh":
                break


if __name__ == "__main__":
    main()
