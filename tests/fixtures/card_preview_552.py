from __future__ import annotations

"""Sparse card readers on a copy of the production-scale eight-agent seed."""

import argparse
from contextlib import closing
import json
from pathlib import Path
import sys
from time import perf_counter_ns
from unittest.mock import patch


WORKSPACE = "sparse-preview-team"
MEMBER = "scale-builder"
READERS = ("sparse-preview-zero", "sparse-preview-one", "sparse-preview-two")
TOPICS = ("scale-builder-work", "scale-builder-work-2")
MANIFEST = "sparse-preview.json"
PREVIEW_ARGS = {"workspace_id": WORKSPACE, "actor_ids": [MEMBER]}
WINDOW_MS = 14 * 24 * 60 * 60 * 1000


def seed(original, target):
    import aim_next  # Select --repo's binding before the scale fixture imports SQLite.
    import sqlite3
    from fixtures.scale_1250 import copy_seed, open_seed

    path, ledger = copy_seed(original, target, keep_ledger=True)
    assert ledger["speed"]["messages"] >= 46_916 and len(ledger["speed"]["agent_activity"]) == 8
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("PRAGMA foreign_keys=ON")
        last_ms = db.execute("SELECT max(recorded_ms) FROM operations").fetchone()[0]
        db.executemany("INSERT INTO actors(id,kind,name) VALUES (?,'human',?)",
                       ((reader, f"Sparse preview reader {count}") for count, reader in enumerate(READERS)))
        db.execute("INSERT INTO workspaces VALUES (?,'reader','Sparse preview Team','Fixture',NULL,1)", (WORKSPACE,))
        db.executemany("INSERT INTO workspace_members VALUES (?,?)",
                       ((WORKSPACE, actor) for actor in (MEMBER, *READERS)))
        db.executemany("INSERT INTO topic_participants(topic_id,actor_id,active,epoch) VALUES (?,?,1,1)",
                       ((topic, reader) for count, reader in enumerate(READERS) for topic in TOPICS[:count]))

    store, _ = open_seed(target)
    authority = {key: ledger["binding"][key] for key in ("authority_id", "authority_epoch")}
    newest = {}
    for n, topic in enumerate(TOPICS, start=1):
        at = last_ms + n
        with patch("aim_next.delivery._now_ms", return_value=at), patch("aim_next.conversation._now_ms", return_value=at):
            answer = store.command(MEMBER, {
                "v": 1, "instance_id": ledger["instance_id"], "operation_id": f"sparse-preview-fixture-{n}",
                "kind": "message.post", "target": {"topic_id": topic}, "expected": {"authority": authority},
                "args": {"body": "Newest visible opening", "divergence_reason": "Separate synthetic preview sample."},
            })
        assert answer["status"] == "committed", answer
        newest[topic] = answer["result"]["message_id"]

    now = last_ms + len(TOPICS)
    with closing(sqlite3.connect(path)) as db:
        operations = db.execute(
            "SELECT count(*) FROM operations WHERE actor_id=? AND recorded_ms BETWEEN ? AND ?",
            (MEMBER, now - WINDOW_MS, now),
        ).fetchone()[0]
        assert operations >= 16_562
        assert not db.execute("PRAGMA foreign_key_check").fetchall()
    manifest = {"now_ms": now, "agent_window_operations": operations,
                "fixture": ledger["speed"], "newest": newest}
    (target / MANIFEST).write_text(json.dumps(manifest, indent=2) + "\n")


def check_answer(answer, count, manifest):
    assert "error" not in answer, answer
    if count is None:
        assert [card["actor_id"] for card in answer["items"]] == list(manifest["fixture"]["agent_activity"])
        return
    card, = answer["items"]
    assert card["actor_id"] == MEMBER
    expected = [(topic, manifest["newest"][topic]) for topic in reversed(TOPICS[:count])]
    assert [(row["topic_id"], row["post"]["id"]) for row in card["topics"]] == expected, answer


def probe(root, count, timed):
    from aim_next.store import _connect
    from fixtures.scale_1250 import open_seed

    manifest = json.loads((root / MANIFEST).read_text())
    store, _ = open_seed(root)
    if count is None:
        reader = "reader"
        arguments = {"workspace_id": "w", "actor_ids": list(manifest["fixture"]["agent_activity"])}
        result = {"reader": reader, "cards": len(arguments["actor_ids"])}
    else:
        reader, arguments = READERS[count], PREVIEW_ARGS
        result = {"reader": reader, "readable_topics": count,
                  "agent_window_operations": manifest["agent_window_operations"]}
    with patch("aim_next.team._now_ms", return_value=manifest["now_ms"]):
        if timed:
            samples = []
            for _ in range(5):
                started = perf_counter_ns()
                answer = store.view(reader, "workspace_team_cards", arguments)
                samples.append((perf_counter_ns() - started) / 1_000_000)
                check_answer(answer, count, manifest)
            return dict(result, first_ms=samples[0], warm_ms=samples[1:],
                        returned_topics=[len(card["topics"]) for card in answer["items"]])

        check_answer(store.view(reader, "workspace_team_cards", arguments), count, manifest)
        checkpoints = 0

        def count_instructions():
            nonlocal checkpoints
            checkpoints += 1
            return 0

        connection, _ = _connect(store.path)
        with closing(connection) as db:
            db.set_progress_handler(count_instructions, 100)
            answer = store._view_workspace_team_cards(db, reader, arguments)
        check_answer(answer, count, manifest)
    return dict(result, sqlite_vm_instructions_floor=100 * checkpoints)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("--repo", type=Path, default=Path(__file__).resolve().parents[2])
    parser.add_argument("--seed", type=Path)
    case = parser.add_mutually_exclusive_group()
    case.add_argument("--readable", type=int, choices=range(len(READERS)))
    case.add_argument("--batch", action="store_true", help="Read the usual eight-agent Team batch")
    parser.add_argument("--timed", action="store_true")
    args = parser.parse_args()
    if args.timed and (args.seed or args.readable is None and not args.batch):
        parser.error("A timed process reads one already seeded case")
    repo = args.repo.resolve()
    sys.path[:0] = [str(repo), str(repo / "tests")]
    root = args.root.resolve()
    if args.seed:
        seed(args.seed, root)
    cases = range(len(READERS)) if args.readable is None and not args.batch else [args.readable]
    print(json.dumps([probe(root, count, args.timed) for count in cases], indent=2))


if __name__ == "__main__":
    main()
