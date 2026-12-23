from __future__ import annotations

"""Measure one quiet hide and its Undo across a 550-dossier topic."""

import argparse
import json
from pathlib import Path
import sys
from time import perf_counter
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from aim_next.database_contention import WriteHold
from fixtures.scale_1250 import Seed, construction_batch
from test_topic_dossiers import placement_counts


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("out", type=Path)
    args = parser.parse_args()

    total = 550
    topic = {"topic_id": "target"}
    seed = Seed(args.out, count=36, dossiers=2)
    with construction_batch(seed.path):
        for number in range(total - 1):
            root = seed.post("target", f"Quiet dossier {number + 1}")
            seed.post("target", "A reply the reader has seen", root)
        seed.command("topic.read_through", {"seq": seed.ledger[-1]["seq"]}, topic, actor="reader")

    seed.save()
    publish = WriteHold.publish
    samples = []

    def record(hold, path, category):
        if path == seed.path and category == "command":
            samples.append(hold.hold_ms)
        publish(hold, path, category)

    def elapsed(action, call):
        before = perf_counter()
        result = call()
        print(json.dumps({
            "action": action,
            "open_dossiers": total,
            "elapsed_ms": round((perf_counter() - before) * 1000, 2),
            "write_hold_ms": samples.pop() if samples else None,
        }), flush=True)
        return result

    def feed():
        return placement_counts(seed.view("topic_dossiers", topic)["counts"])

    def rail():
        return seed.view("topic_open_dossiers", topic)["counts"]

    with patch.object(WriteHold, "publish", record):
        for _ in range(2):
            assert elapsed("feed before hide", feed) == {"open": total, "archived": 0, "done": 0}
            operation = f"scale-op-{seed.serial + 1:08d}"
            result = elapsed("hide quiet", lambda: seed.command("stack.hide", {"quiet": True}, topic, actor="reader"))
            assert result["hidden"] == len(result["changes"]) == total
            hidden = {"open": 0, "archived": 0, "done": 0, "open_dossiers": total}
            assert elapsed("feed after hide", feed) == hidden
            assert elapsed("rail after hide", rail) == dict(hidden, trashed=0)
            undo = elapsed("undo", lambda: seed.command("stack.batch_undo", {},
                           {**topic, "operation_id": operation}, actor="reader"))
            assert len(undo["changes"]) == total
            assert elapsed("feed after undo", feed) == {"open": total, "archived": 0, "done": 0}


if __name__ == "__main__":
    main()
