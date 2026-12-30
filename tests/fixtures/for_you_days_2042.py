from __future__ import annotations

"""Serve the current checkout with four real waits spanning local midnight."""
import json
from pathlib import Path
import sys
from threading import Thread
import time

sys.path.insert(0, str(Path.cwd() / "tests" / "fixtures"))
from team_page import TeamPreview, server_for_profile, write_profile


def main():
    case = TeamPreview("runTest")
    case.setUp()
    try:
        case.create_topic()
        case.store.register_actor("artist", "human", "Cynthia")
        version = case.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        case.committed(case.command("workspace.member_set", {"actor_id": "artist", "present": True},
                                    {"workspace_id": "w1"}, {"workspace_revision": version}))
        case.committed(case.command("participation.set", {"actor_id": "artist", "present": True}, {"topic_id": "t1"}))
        case.sql("UPDATE workspaces SET title='Gallery' WHERE id='w1'")
        case.sql("UPDATE topics SET title='Spring exhibition' WHERE id='t1'")
        # The browser fixture uses UTC. Include rows on both sides of the exact boundary.
        midnight = int(time.time() // 86400) * 86400000
        ids = []
        for offset, text in [(-3600000, "Can you check the lighting in the east room?"),
                             (-1, "Are the invitation proofs ready?"),
                             (0, "Can you confirm the gallery hours?"),
                             (1, "Which poster should we print?")]:
            ids.append(case.post(text, ms=midnight + offset, actor="artist", intent="ask",
                                 addressees=["owner"], divergence_reason=text))
        ids.reverse()
        profile = case.path.parent / "reader.json"
        write_profile(profile, case.path, case.store.instance_id, "owner", binding=case.binding)
        with server_for_profile(profile, 0, Path.cwd() / "web") as server:
            listener = Thread(target=server.serve_forever)
            listener.start()
            try:
                for line in sys.stdin:
                    request = json.loads(line)
                    if request["method"] == "thumb":
                        case.committed(case.command("message.thumb", {"thumbed": request["on"]},
                                                    {"message_id": ids[1]}, {"thumb_revision": request["revision"]}))
                    else:
                        assert request["method"] == "ready"
                    rows = case.store.view("owner", "for_you", {"window": True, "releases": True})["items"]
                    answer = {"origin": server.origin, "ids": ids, "midnight": midnight,
                              "waits": [[row["root_id"], row["wait"]["sent_ms"]] for row in rows]}
                    print(json.dumps({"id": request["id"], "answer": answer}), flush=True)
            finally:
                server.shutdown()
                listener.join()
    finally:
        case.doCleanups()


if __name__ == "__main__":
    main()
