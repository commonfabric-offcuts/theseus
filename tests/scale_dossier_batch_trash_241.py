from __future__ import annotations

"""Measure the WriteHold of moving 100 dossiers to Trash on an isolated seed."""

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
    parser.add_argument("--history", type=int, default=30000)
    args = parser.parse_args()
    seed = Seed(args.out, count=args.history)
    with construction_batch(seed.path):
        roots = [seed.first] + [seed.post("target", "Selected root %d" % n) for n in range(99)]
        for root in roots:
            seed.post("target", "Earlier reply", root)
            marked = seed.post("target", "Marked reply", root)
            seed.command("message.mark", {"marked": True}, {"message_id": marked}, {"mark_revision": 0}, actor="reader")
            seed.command("stack.tag", {"name": "Trash batch", "applied": True}, {"message_id": root}, {"tag_revision": 0},
                         actor="reader")
        through = seed.ledger[-1]["seq"]
        for root in roots:
            seed.post("target", "Newer reply outside the boundary", root)

    measured = []
    original = WriteHold.publish

    def publish(hold, path, category):
        assert path == seed.path and category == "command"
        measured.append(hold.hold_ms)
        original(hold, path, category)

    targets = [{"message_id": root, "revision": 0, "through": through} for root in roots]
    with patch.object(WriteHold, "publish", publish):
        result = seed.command("stack.batch", {"act": "stack.trash", "trashed": True, "targets": targets},
                              {"topic_id": "target"}, actor="reader")
    assert len(result["changes"]) == len(roots) and len(measured) == 1 and measured[0] is not None
    cleared = result["cleared_new"]
    deliveries = sum(each["deliveries"] for each in cleared)
    marks = sum(each["marks"] for each in cleared)
    assert deliveries >= 299 and marks == 100, (deliveries, marks)
    names = seed.view("dossier_tag_names", {"workspace_id": "w"})
    assert not names["items"]
    unread = seed.view("dossier_trash", {"topic_id": "target", "message_ids": roots[:24]})
    assert len(unread["items"]) == 24 and all(each["unread"] == 1 for each in unread["items"])
    print(json.dumps({"action": "move to Trash", "targets": len(roots), "write_hold_ms": measured[0],
                      "topic_messages": args.history + 399, "deliveries_cleared": deliveries, "marks_cleared": marks,
                      "sampled_dossiers_with_one_later_unread": len(unread["items"])}), flush=True)
    assert measured[0] < 250, measured[0]


if __name__ == "__main__":
    main()
