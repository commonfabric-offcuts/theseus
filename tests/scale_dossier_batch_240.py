from __future__ import annotations

"""Measure each 100-dossier command's WriteHold on a disposable scale seed."""

import argparse
import json
from pathlib import Path
import sys
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from aim_next.database_contention import WriteHold
from fixtures.scale_1250 import Seed, construction_batch


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("out", type=Path)
    parser.add_argument("--history", type=int, default=6235)
    args = parser.parse_args()
    seed = Seed(args.out, count=args.history)
    with construction_batch(seed.path):
        roots = [seed.first] + [seed.post("target", "Selected root %d" % n) for n in range(99)]
        replies = [seed.post("target", "Reply %d" % n, roots[n % 100]) for n in range(300)]
    through = seed.ledger[-1]["seq"]
    expected_targets = len(roots)
    original = WriteHold.publish

    def measure(label, act, targets, **options):
        measured = []

        def publish(hold, path, category):
            assert path == seed.path and category == "command"
            measured.append(hold.hold_ms)
            original(hold, path, category)

        with patch.object(WriteHold, "publish", publish):
            result = seed.command("stack.batch", dict(options, act=act, targets=targets),
                                  {"topic_id": "target"}, actor="reader")
        assert len(result["changes"]) == expected_targets and not result["unchanged"], result
        assert len(measured) == 1 and measured[0] is not None
        print(json.dumps({"action": label, "targets": len(targets), "write_hold_ms": measured[0],
                          "topic_messages": args.history + 399}), flush=True)
        assert measured[0] < 250, (label, measured[0])

    def targets(revision=0, **fields):
        return [dict(fields, message_id=root, revision=revision) for root in roots]

    # The fixture stars the head of the long dossier. Add a reply-only star
    # there so the unstar pass walks and clears all selected dossiers.
    seed.command("message.star", {"starred": False}, {"message_id": seed.first}, {"star_revision": 1}, actor="reader")
    measure("star", "message.star", [dict(row, revision=2 if row["message_id"] == seed.first else 0)
                                    for row in targets(fold_revision=0, stars={})], starred=True)
    seed.command("message.star", {"starred": False}, {"message_id": seed.first}, {"star_revision": 3}, actor="reader")
    seed.command("message.star", {"starred": True}, {"message_id": replies[0]}, {"star_revision": 0}, actor="reader")
    unstar = [dict(row, stars={row["message_id"]: 1}) for row in targets(revision=1)]
    unstar[0].update(revision=4, stars={replies[0]: 1})
    measure("unstar", "message.star", unstar, starred=False)
    measure("tag", "stack.tag", targets(), name="Batch tag", applied=True)
    measure("clear tag", "stack.tag", targets(revision=1), name="Batch tag", applied=False)
    measure("move below More", "stack.aside", targets(through=through), clear_new=True)


if __name__ == "__main__":
    main()
