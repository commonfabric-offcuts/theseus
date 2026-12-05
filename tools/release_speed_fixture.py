from __future__ import annotations

"""Serve a disposable production-shaped speed fixture with one checkout's Core and web."""

import argparse
import json
from pathlib import Path
import sys
import threading

HARNESS = Path(__file__).resolve().parents[1]
STARS = (890, 2752)
MEDIUM_TOPIC = "t-00000000000000000000000000000280"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("checkout", type=Path)
    parser.add_argument("fixture", type=Path)
    parser.add_argument("--quick", action="store_true", help="Exercise the fixture without recording a release reading")
    parser.add_argument("--seed-only", action="store_true")
    args = parser.parse_args()
    checkout = args.checkout.resolve(strict=True)
    root = args.fixture.resolve()
    sys.path[:0] = [str(checkout), str(HARNESS / "tests")]
    from aim_next import Store
    from aim_next.server import create_server
    from fixtures.scale_1250 import open_seed
    from fixtures.scale_history import History, Shape

    shape = (Shape(messages=318, notebooks=50, topics=12, target_messages=93) if args.quick
             else Shape(messages=29998, target_messages=6233))
    stars, pages = (25, 30) if args.quick else STARS

    class SpeedHistory(History):
        target_topic = "t-00000000000000000000000000000281"
        target_last = True

        def populate(self):
            super().populate()
            self.history(MEDIUM_TOPIC, 81 if args.quick else 1457)
            self.medium = self.post(MEDIUM_TOPIC, "Speed fixture comparison destination")
            self.resident = self.post(self.target_topic, "Speed fixture resident dossier")
            self.link = self.post(self.target_topic, f"[Open the comparison topic](?topic={MEDIUM_TOPIC})")
            roots = [r["id"] for r in self.ledger if r["reply_to"] is None and r["id"] != self.resident]
            # Spread the stars over the whole outline, including the busy topic's latest root.
            for n in range(stars - 1):
                self.command("message.star", {"starred": True},
                             {"message_id": roots[n * len(roots) // (stars - 1)]}, {"star_revision": 0}, actor="reader")
            self.command("message.star", {"starred": True}, {"message_id": self.resident},
                         {"star_revision": 0}, actor="reader")
            for n in range(pages):
                self.command("memory.star", {"starred": True}, {"item_id": "scale-page-%d" % n},
                             {"star_revision": 0}, actor="reader")
            self.dossiers = sum(r["reply_to"] is None for r in self.ledger)

        def save(self):
            # The extra destination and probes are explicit extensions of the history recipe.
            from fixtures.scale_1250 import Seed
            Seed.save(self, speed={"resident": self.resident, "link": self.link, "medium": self.medium, "medium_topic": MEDIUM_TOPIC, "target_topic": self.target_topic,
                                   "dossiers": self.dossiers,
                                   "messages": len(self.ledger), "notebooks": shape.notebooks,
                                   "topics": shape.topics + 1, "stars": stars, "notebook_stars": pages,
                                   "large_messages": sum(row["topic_id"] == self.target_topic for row in self.ledger),
                                   "medium_messages": sum(row["topic_id"] == MEDIUM_TOPIC for row in self.ledger)},
                      quick=args.quick)

    if not root.exists():
        SpeedHistory(root, shape)
    store, ledger = open_seed(root)
    fixture = ledger["speed"]
    if ledger.get("quick") != args.quick or (not args.quick and
            (fixture["messages"] < 30000 or fixture["dossiers"] < 7085 or fixture["notebooks"] < 14800)):
        raise ValueError("The speed fixture does not match the requested history")
    if args.seed_only:
        print(json.dumps(fixture), flush=True)
        return

    instance, binding = ledger["instance_id"], ledger["binding"]
    factory = lambda: Store(store.path, instance, expected_binding=binding, tools=root / "empty-tools")
    server = create_server(factory, instance, "reader", checkout / "web", token="isolated-release-speed")
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        print(json.dumps({"origin": server.origin, "actor": "reader", "instance": instance, **fixture}), flush=True)
        sys.stdin.buffer.read()
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)
        if thread.is_alive():
            raise RuntimeError("The speed fixture server did not close")


if __name__ == "__main__":
    main()
