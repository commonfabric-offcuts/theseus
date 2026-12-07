from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import sys
from threading import Thread
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT), str(ROOT / "tests"), str(Path(__file__).resolve().parent)]

from team_page import TeamPreview
from aim_next.profile import write_profile
from aim_next.serve import server_for_profile


def seed(case):
    now = datetime.now(timezone.utc)
    previous = now.date() - timedelta(days=1)
    previous_ms = int(datetime.combine(previous, datetime.min.time(), timezone.utc).timestamp() * 1000)
    post_day = previous - timedelta(days=2)
    empty_day = previous - timedelta(days=1)
    post_ms = previous_ms - 2 * 24 * 60 * 60 * 1000
    case.create_topic()
    with (patch("aim_next.delivery._now_ms", return_value=post_ms),
          patch("aim_next.conversation._now_ms", return_value=post_ms)):
        case.committed(case.command("message.post", {"body": "A post without outputs"},
                                    {"topic_id": "t1"}, actor="agent-a"))
    case.sql("UPDATE actors SET name='Builder' WHERE id='agent-a'")
    extra = [f"agent-extra-{index}" for index in range(5)]
    for index, actor_id in enumerate(extra):
        case.member(actor_id, f"Fixture agent {index + 1}")
    with patch("aim_next.delivery._now_ms", return_value=previous_ms):
        case.committed(case.command("memory.create", {
            "title": "Notes without posts", "body": "A synthetic Notebook page.",
            "attachments": [], "references": [],
        }, {"item_id": "notes-only", "owner_scope": {"kind": "workspace", "id": "w1"}},
            {"item_revision": 0}, actor="agent-a"))

    case.committed(case.on(ships_in_releases=True))
    case.stages({"stage_id": "build", "name": "Build"},
                {"stage_id": "combine", "name": "Combine", "scope": "release"})
    with patch("aim_next.delivery._now_ms", return_value=post_ms - 1):
        case.topic("card-details-build", "Synthetic build")
        case.topic("card-details-combine", "Synthetic release")
    number = case.add("Synthetic output", section="now", size="small")
    built = case.committed(case.command("pipeline.piece_start", {
        "numbers": [number], "topic_id": "card-details-build", "stage_id": "build",
    }, {"workspace_id": "w1"}, actor="agent-a"))
    combined = case.committed(case.command("pipeline.combine", {
        "piece_ids": [built["piece_id"]], "topic_id": "card-details-combine", "commit_sha": "a" * 40,
    }, {"workspace_id": "w1"}))
    release = combined["release_number"]
    receipt = case.store.record_release({
        "release": release, "commit": "a" * 40, "items": [number], "source": "deploy",
        "deployed_at": now.isoformat(timespec="milliseconds"),
    })
    assert receipt["recorded"], receipt
    return {"page_date": previous.isoformat(), "release_date": now.date().isoformat(),
            "post_date": post_day.isoformat(), "empty_date": empty_day.isoformat(),
            "release": release, "actors": ["agent-a", "agent-b", *extra]}


def main():
    case = TeamPreview("runTest")
    case.setUp()
    try:
        details = seed(case)
        profile = case.path.parent / "team-owner.json"
        write_profile(profile, case.path, case.store.instance_id, "owner", binding=case.binding)
        server = server_for_profile(profile, 0, ROOT / "web")
        listener = Thread(target=server.serve_forever)
        listener.start()
        try:
            for line in sys.stdin:
                request = json.loads(line)
                assert request["method"] == "ready", request
                print(json.dumps({"id": request["id"], "answer": {"origin": server.origin, **details}}), flush=True)
        finally:
            server.shutdown()
            server.server_close()
            listener.join()
    finally:
        case.doCleanups()


if __name__ == "__main__":
    main()
