from __future__ import annotations

"""Boot one disposable, synthetic board on a new loopback origin."""

import argparse
from contextlib import contextmanager
import copy
import hashlib
import shutil
import json
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import threading
import time
from urllib.parse import unquote, urlsplit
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


def seed_board(root, topics, *, paired=False):
    from aim_next import Store, initialize
    from clew_shapes import populate
    from fixtures.scale_1250 import Seed, construction_batch

    class Board(Seed):
        actors = Seed.actors + ({"id": "visitor", "kind": "human"}, {"id": "mate", "kind": "agent"})

        # Reuse the scale fixture's public commands, never an existing seed.
        def __init__(self):
            self.root = root
            self.instance = "synthetic-" + uuid4().hex
            self.path = root / ("instance.sqlite3" if paired else "board.sqlite3")
            initial = initialize(self.path, self.instance, list(self.actors),
                                 authority_path=root / "control" / "authority.json")
            self.binding = initial["binding"]
            self.store = Store(self.path, self.instance, expected_binding=self.binding, tools=root / "empty-tools")
            self.serial, self.ledger = 0, []
            self.roots = {}
            with construction_batch(self.path):
                self.command("workspace.create", {"id": "w", "title": "Made-up field notes · stars every 40, default folds and covers", "team": ["reader", "worker", "visitor", "mate"]})
                end_ms = int(time.time()) * 1000 - 60000
                for topic, rows in topics:
                    if isinstance(rows[0], str):
                        parent = self.topic(topic)
                        for i, body in enumerate(rows[1:], 1):
                            if i % 9 == 0:
                                parent = self.post(topic, body)
                            else:
                                self.post(topic, body, parent)
                    else:
                        parent = populate(self, topic, rows, end_ms)
                    self.roots[topic] = parent
                    self.command("topic.read_through", {"seq": self.ledger[-min(4, len(rows))]["seq"]},
                                 {"topic_id": topic}, actor="reader")

    return Board()


def fresh_board(seed, target):
    """Only the internal, never-served, just-generated board can be a seed."""
    from aim_next import Store
    from fixtures.scale_1250 import copy_seed

    board = copy.copy(seed)
    board.ledger = []
    board.root = target
    board.path, metadata = copy_seed(seed.root, target)
    media = Path(str(seed.path) + ".media")
    if media.exists():
        shutil.copytree(media, str(board.path) + ".media")
    board.binding = metadata["binding"]
    board.store = Store(board.path, board.instance, expected_binding=board.binding, tools=target / "empty-tools")
    return board


@contextmanager
def running(checkout, scratch, topics, seed=None, *, configure=None):
    from aim_next.profile import Profile
    from aim_next.server import ProfileStores, create_server

    with TemporaryDirectory(prefix="clew-", dir=scratch) as private:
        board = fresh_board(seed, Path(private) / "run") if seed else seed_board(Path(private), topics)
        profile = Profile(board.instance, "reader", board.path, **board.binding)
        server = create_server(ProfileStores(profile), board.instance, "reader", checkout / "web",
                               live=(board.path, (Path(board.binding["authority_path"]),)))
        with server:
            # Never serve on the phone relay's reserved port by accident.
            if server.server_port == 61616 or server.live_feed is None:
                raise RuntimeError("Need a private port and a working commit feed")
            server.measured_assets = []
            server.asset_lock = threading.Lock()

            class MeasuredHandler(server.RequestHandlerClass):
                # Count served scripts and styles independently of the browser's
                # bounded Resource Timing buffer. Never retain a query or headers.
                def _send(self, status, body, content_type, **options):
                    if options.get("static") and status == 200:
                        parsed = urlsplit(self.path)
                        path = unquote(parsed.path)
                        if path.endswith((".js", ".mjs", ".css")):
                            build = server.build
                            if hasattr(self, "_public_build"):
                                build, _ = self._public_build(path)
                            raw = build.asset(path, parsed.query)
                            with server.asset_lock:
                                server.measured_assets.append({"path": path, "bytes": len(raw),
                                                               "encoded": len(body), "stamp": build.stamp})
                    return super()._send(status, body, content_type, **options)

                def _send_media(self, resource, **options):
                    if resource.descriptor["name"].startswith("late-sample-"):
                        time.sleep(1)
                    return super()._send_media(resource, **options)

            server.RequestHandlerClass = MeasuredHandler
            if configure is not None:
                configure(server, board)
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
    parser.add_argument("--shapes", type=Path, help="Directory containing largest, long-tables and ordinary JSON")
    parser.add_argument("--sample-only", action="store_true", help="Skip largest-topic repetition for quick checks")
    parser.add_argument("--paired", action="store_true", help="Enable fresh cases from one private synthetic seed")
    args = parser.parse_args()
    os.umask(0o077)
    checkout = args.checkout.resolve(strict=True)
    scratch = args.scratch.resolve(strict=True)
    if not scratch.is_dir() or not (checkout / "aim_next/server.py").is_file() or not (checkout / "web/index.html").is_file():
        parser.error("Expected an existing scratch parent and a source checkout")
    sys.path[:0] = [str(checkout), str(ROOT / "tests"), str(ROOT / "tools")]
    from clew_shapes import samples
    topics = dict(samples(args.shapes, args.sample_only) if args.shapes else placeholders())
    shape = hashlib.sha256(json.dumps(topics, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    with TemporaryDirectory(prefix="source-", dir=scratch) as source:
        seed = None
        if args.paired:
            from fixtures.scale_1250 import save_ledger
            seed = seed_board(Path(source), topics.items(), paired=True)
            save_ledger(seed.root, {"instance_id": seed.instance, "binding": seed.binding})
        while True:
            with running(checkout, scratch, topics.items(), seed) as (server, board):
                def send(record):
                    print(json.dumps(dict(record, nextBody=f"New field note {board.serial + 1}")), flush=True)
                builds = {"today": server.build.stamp}
                if getattr(server, "clew_build", None):
                    builds["clew"] = server.clew_build.stamp
                send({"shape": shape, "builds": builds, "origin": server.origin, "actor": "reader", "instance": board.instance,
                      "topics": {k: len(v) for k, v in topics.items()}, "build": server.build.stamp})
                for line in sys.stdin:
                    command = line.strip()
                    if command == "stop":
                        return
                    if command == "fresh" and seed:
                        break
                    if command == "assets":
                        with server.asset_lock:
                            send({"resources": list(server.measured_assets)})
                        continue
                    if command not in topics:
                        raise ValueError("Expected a topic key, fresh (in paired mode) or stop")
                    body = f"New field note {board.serial + 1}"
                    message = board.post(command, body, board.roots[command])
                    send({"id": message, "body": body, "topic": command})
                else:
                    return


if __name__ == "__main__":
    main()
