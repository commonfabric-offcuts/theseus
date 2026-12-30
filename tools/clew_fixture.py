from __future__ import annotations

"""Boot one disposable, synthetic board on a new loopback origin."""

import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import threading
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[1]
TOPICS = ("harbor", "orchard", "trail")


def placeholders():
    for topic, count, words in zip(TOPICS, (72, 24, 18), (4, 24, 2)):
        rows = []
        for number in range(count):
            body = f"Field report {number + 1}\n\n" + "A blue boat passed the marker. " * words
            if topic == "orchard" and number % 3 == 1:
                body += "\n\n| Pier | Boats |\n| --- | --- |\n| East | 8 |\n| West | 12 |"
            rows.append(body.strip())
        yield topic, rows


def seed_board(root, topics):
    from aim_next import Store, initialize
    from fixtures.scale_1250 import Seed, construction_batch

    class Board(Seed):
        # Reuse the scale fixture's public commands, never an existing seed.
        def __init__(self):
            self.root = root
            self.instance = "synthetic-" + uuid4().hex
            self.path = root / "board.sqlite3"
            initial = initialize(self.path, self.instance, list(self.actors),
                                 authority_path=root / "control" / "authority.json")
            self.binding = initial["binding"]
            self.store = Store(self.path, self.instance, expected_binding=self.binding, tools=root / "empty-tools")
            self.serial, self.ledger = 0, []
            self.roots = {}
            with construction_batch(self.path):
                self.command("workspace.create", {"id": "w", "title": "Field notes", "team": ["reader", "worker"]})
                for topic, rows in topics:
                    parent = self.topic(topic)
                    for i, body in enumerate(rows[1:], 1):
                        if i % 9 == 0:
                            parent = self.post(topic, body)
                        else:
                            self.post(topic, body, parent)
                    self.roots[topic] = parent
                    self.command("topic.read_through", {"seq": self.ledger[-4]["seq"]},
                                 {"topic_id": topic}, actor="reader")

    return Board()


@contextmanager
def running(checkout, scratch, topics):
    from aim_next.profile import Profile
    from aim_next.server import ProfileStores, create_server

    with TemporaryDirectory(prefix="clew-", dir=scratch) as private:
        board = seed_board(Path(private), topics)
        profile = Profile(board.instance, "reader", board.path, **board.binding)
        server = create_server(ProfileStores(profile), board.instance, "reader", checkout / "web",
                               live=(board.path, (Path(board.binding["authority_path"]),)))
        with server:
            # Never serve on the phone relay's reserved port by accident.
            if server.server_port == 61616 or server.live_feed is None:
                raise RuntimeError("Need a private port and a working commit feed")
            thread = threading.Thread(target=server.serve_forever, args=(0.05,), daemon=True)
            thread.start()
            try:
                yield server, board
            finally:
                server.shutdown()
                thread.join()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scratch", type=Path, required=True, help="Existing parent for a fresh private directory")
    parser.add_argument("--checkout", type=Path, default=ROOT, help="Core and both pages come from this checkout")
    args = parser.parse_args()
    os.umask(0o077)
    checkout = args.checkout.resolve(strict=True)
    scratch = args.scratch.resolve(strict=True)
    if not scratch.is_dir() or not (checkout / "aim_next/server.py").is_file() or not (checkout / "web/index.html").is_file():
        parser.error("Expected an existing scratch parent and a source checkout")
    sys.path[:0] = [str(checkout), str(ROOT / "tests")]
    topics = dict(placeholders())
    with running(checkout, scratch, topics.items()) as (server, board):
        def send(record):
            print(json.dumps(record), flush=True)
        send({"origin": server.origin, "actor": "reader", "instance": board.instance,
              "topics": {k: len(v) for k, v in topics.items()}, "build": server.build.stamp})
        for line in sys.stdin:
            command = line.strip()
            if command == "stop":
                break
            if command not in topics:
                raise ValueError("Expected a topic key or stop")
            body = f"New field note {board.serial + 1}"
            message = board.post(command, body, board.roots[command])
            send({"id": message, "body": body, "topic": command})


if __name__ == "__main__":
    main()
