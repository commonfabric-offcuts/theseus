from __future__ import annotations

from datetime import datetime, timezone
import json
import os
from pathlib import Path
import sys
from threading import Thread
from unittest.mock import patch
import time

ROOT = Path.cwd()
sys.path[:0] = [str(ROOT), str(ROOT / "tests"), str(ROOT / "tests" / "fixtures")]

from aim_next.profile import write_profile
from aim_next.serve import server_for_profile
from team_page import TeamPreview

HOUR = 3_600_000


def seed(case, size, surface):
    case.create_topic()
    team = {"workspace_id": "w1"}
    topic = {"topic_id": "t1"}
    case.sql("UPDATE workspaces SET title='Workshop' WHERE id='w1'")
    case.sql("UPDATE actors SET name='Tony' WHERE id='owner'")
    case.sql("UPDATE actors SET name='Builder' WHERE id='agent-a'")
    case.sql("UPDATE actors SET name='Reviewer' WHERE id='agent-b'")
    ids = ["agent-a"]
    if size == 1:
        version = case.store.view("owner", "workspace", team)["workspace"]["version"]
        case.committed(case.command("workspace.member_set", {"actor_id": "agent-b", "present": False},
                                    team, {"workspace_revision": version}))
    else:
        ids.append("agent-b")
    labels = ["Relay", "Watcher", "Scribe", "Long name " * 30]
    additions = size - len(ids)
    for index in range(additions):
        actor = f"workshop-{index:02d}"
        name = labels[index] if index < len(labels) else f"Contributor {index + 1}"
        if os.environ.get("AIM_WHEELHOUSE_FAILURES") == "1" and index == additions - 1:
            name = "Workshop producer"
        case.member(actor, name)
        ids.append(actor)
    colors = ["violet", "olive", "blue", "cyan", "rose", "green", "indigo", "peach"]
    for index, actor in enumerate(ids):
        case.committed(case.command("color.set", {"color": colors[index % len(colors)]},
                                    {"actor_id": actor}, {"color_revision": 0}))
        if actor != ids[0]:
            case.committed(case.command("participation.set", {"actor_id": actor, "present": True}, topic))
    case.sql("INSERT INTO actors(id,kind,name) VALUES ('outside-workshop','agent','Visiting agent')")
    case.committed(case.command("participation.set", {"actor_id": "outside-workshop", "present": True}, topic))

    # The browser reads real Core operations, with distinct times and authored output.
    now = int(time.time() * 1000)
    hour = now // HOUR * HOUR
    if size > 1:
        for offset in range(12):
            for occurrence in range(1 + offset % 5):
                stamp = min(hour + (offset - 11) * HOUR + 1000 + occurrence, now - 20_000 - occurrence)
                case.post(f"Workshop update {offset + 1}.{occurrence + 1}.", ms=stamp, actor=ids[0])
        case.post("Please check the workshop plan.", ms=now - 150_000, actor=ids[1], intent="ask",
                  addressees=["owner"], ask_wait={"root_id": None, "cover_revision": 0, "questions": [
                      {"actor_id": "owner", "text": "Keep the plan?", "options": ["Keep", "Change"],
                       "default": "Keep", "reason": None}]})
        files = case.for_you_files("wheelhouse", filename="Workshop permit.txt", pictures=1)
        case.post("Two workshop files.", ms=now - 120_000, actor=ids[0], attachments=files)
        root = case.post("The workshop needs a plan.", ms=now - 145_000)
        payload = case.post("Workshop plan.", ms=now - 140_000, actor=ids[1], reply_to=root,
                            reply_without_quote="The plan answers the full request.")
        cover = case.store.view(ids[1], "dossier_cover", {"message_id": root})
        case.committed(case.command("stack.cover", {
            "nature": "Decision",
            "payload": {"kind": "decision", "message_id": payload, "text": "Workshop plan"},
        }, {"message_id": root}, {"cover_revision": cover["cover_revision"]}, actor=ids[1]))
        newest = ids[-1] if size == 12 else ids[2]
        for index in range(7 if size == 12 else 3):
            stamp = now - 80_000 + 1000 * index
            with patch("aim_next.delivery._now_ms", return_value=stamp):
                case.committed(case.command("memory.create", {
                    "title": f"Workshop notes {index + 1}", "body": "Checks for the next shift.",
                    "attachments": [], "references": [],
                }, {"item_id": f"wheelhouse-note-{index + 1}", "owner_scope": {"kind": "workspace", "id": "w1"}},
                    {"item_revision": 0}, actor=newest))
    else:
        newest = None
    conversation = case.store.view("owner", "conversation", team)["conversation"]["topic_id"]
    if surface == "team":
        # The standalone route remains in use for outcomes that predate Conversations.
        case.sql("UPDATE topics SET kind='topic' WHERE id=?", (conversation,))
    return {"agents": ids, "newest": newest, "topic": "t1", "conversation": conversation,
            "today": datetime.now(timezone.utc).date().isoformat()}


def main():
    case = TeamPreview("runTest")
    case.setUp()
    try:
        details = seed(case, int(sys.argv[1]), sys.argv[2])
        profile = case.path.parent / "wheelhouse-owner.json"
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
