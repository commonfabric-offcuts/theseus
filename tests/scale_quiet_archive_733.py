from __future__ import annotations

"""Time actual Core commands against a disposable topic with 443 archives."""

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import sys
from time import perf_counter, sleep
from unittest.mock import patch


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--checkout", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--unrelated", type=int, default=700)
    args = parser.parse_args()
    checkout = args.checkout.resolve()
    sys.path[:0] = [str(checkout), str(checkout / "tests")]
    from aim_next.database_contention import WriteHold
    from aim_next import source_item_covers
    from aim_next.reply_passages import prefix
    from fixtures.scale_1250 import Seed

    target = {"topic_id": "target"}
    archive_count = 443
    edit_reason = "Synthetic archive scale fixture."
    edited_body = prefix({"reason": edit_reason, "reason_format": 2}) + "Updated fixture words"

    class ArchiveSeed(Seed):
        def populate(self):
            self.command("workspace.create", {"id": "w", "title": "Quiet archive check", "team": ["reader", "worker"]})
            self.first = self.topic("target")
            self.topic("surrounding")
            if hasattr(self.store, "start_archive_returns"):
                self.store.start_archive_returns()
            self.command("pipeline.configure", {"enabled": True, "ships_in_releases": True},
                         {"workspace_id": "w"}, {"pipeline_revision": 0})
            self.command("participation.set", {"actor_id": "worker", "present": True}, target,
                         {"topic_revision": self.view("topic", target)["topic"]["version"]})
            self.archives = [
                self.post("target", f"Archived dossier {number}")
                for number in range(archive_count)
            ]
            self.edits = [self.post("target", "Words to correct", root, addressees=["reader"], actor="worker",
                                    reply_without_quote=edit_reason)
                          for root in self.archives[10:12]]
            self.unarchived = [self.post("target", f"Open dossier {number}") for number in range(2)]
            self.items = [self.source(self.post("target", "Item source", root))
                          for root in self.archives[:2]]
            self.through = self.ledger[-1]["seq"]
            self.command("topic.read_through", {"seq": self.through}, target, actor="reader")
            for root in self.archives:
                self.aside(root, 0)
            for number in range(args.unrelated):
                self.source(self.post("surrounding", f"Unrelated item source {number}"))

        def source(self, member):
            return self.command("pipeline.item_add",
                                {"title": "Synthetic source", "section": "now", "size": "small",
                                 "sources": [{"message_id": member}]}, {"workspace_id": "w"})["number"]

        def aside(self, root, revision, *, rearchive=False):
            fields = {"through": self.through, "clear_new": True}
            if rearchive and hasattr(self.store, "start_archive_returns"):
                fields["rearchive"] = True
            return self.command("stack.aside", fields,
                                {"message_id": root}, {"aside_revision": revision}, actor="reader")

    seed = ArchiveSeed(args.output, count=0, dossiers=0)
    counts = seed.view("topic_dossier_counts", target)["counts"]
    assert counts["archived"] == archive_count, counts
    print(json.dumps({"archived_dossiers": archive_count, "unrelated_sources": args.unrelated}), flush=True)
    sleep(0.01)
    release = {"release": 1, "items": seed.items, "commit": "1" * 40, "source": "deploy",
               "deployed_at": datetime.now(timezone.utc).isoformat()}
    assert seed.store.record_release(release)["recorded"]
    holds = []
    source_reads_under_write = []
    begin, publish = WriteHold.begin, WriteHold.publish
    read_sources = source_item_covers._source_rows
    active = None

    def track(hold, db):
        nonlocal active
        begin(hold, db)
        active = hold

    def record(hold, path, category):
        if path == seed.path and category == "command" and hold.hold_ms is not None:
            holds.append(hold.hold_ms)
        publish(hold, path, category)

    def count_sources(*args, **kwargs):
        if active is not None and active.hold_ms is None:
            source_reads_under_write.append(1)
        return read_sources(*args, **kwargs)

    def sample(action, call, repeat, *, write=False):
        holds.clear()
        source_reads_under_write.clear()
        before = perf_counter()
        result = call()
        elapsed = (perf_counter() - before) * 1000
        assert len(holds) == int(write), (action, holds)
        receipt = {"action": action, "repeat": repeat, "elapsed_ms": round(elapsed, 3),
                   "source_reads_under_write": len(source_reads_under_write)}
        if write:
            receipt["write_hold_ms"] = holds[0]
            if "changed" in result:
                receipt["changed"] = result["changed"]
        print(json.dumps(receipt), flush=True)
        if hasattr(seed.store, "start_archive_returns"):
            assert not source_reads_under_write, receipt
            assert holds[0] < 100 if write else elapsed < 300, receipt
        return result

    with patch.object(WriteHold, "begin", track), patch.object(WriteHold, "publish", record), \
            patch.object(source_item_covers, "_source_rows", count_sources):
        for repeat in range(2):
            sample("open", lambda: seed.view("topic_opening", target), repeat)
            sample("archive", lambda: seed.aside(seed.unarchived[repeat], 0), repeat, write=True)
            observed = seed.view("stack_positions", {**target, "message_ids": [seed.archives[repeat]]})
            opened = not observed["items"][0]["stack_position"]["below"]
            renewed = sample("re-archive", lambda: seed.aside(seed.archives[repeat], 1, rearchive=opened),
                             repeat, write=True)
            assert renewed["changed"] == opened, renewed
            sample("edit", lambda: seed.command("message.edit", {"body": edited_body},
                   {"message_id": seed.edits[repeat]}, {"message_revision": 1},
                   actor="worker"), repeat, write=True)
            sample("thumb", lambda: seed.command("message.thumb", {"thumbed": True},
                   {"message_id": seed.archives[20 + repeat]}, {"thumb_revision": 0},
                   actor="reader"), repeat, write=True)


if __name__ == "__main__":
    main()
