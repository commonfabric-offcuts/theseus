"""An active outcome with links, two ended outcomes and one pre-Conversation outcome."""
import json
from pathlib import Path
import sys
from threading import Thread
import time

sys.path.insert(0, str(Path.cwd() / "tests" / "fixtures"))
from team_page import TeamPreview, server_for_profile, write_profile


def seed(case):
    case.create_topic()
    case.sql("UPDATE workspaces SET title='Harbor restoration' WHERE id='w1'")
    case.sql("UPDATE topics SET title='West pier' WHERE id='t1'")
    case.sql("UPDATE actors SET name='Harbor desk' WHERE id='agent-a'")
    case.committed(case.on())
    case.committed(case.command("memory.create",
        {"title": "Repair notes", "body": "The launch ramp reopens in May.", "attachments": [], "references": []},
        {"item_id": "repair-notes", "owner_scope": {"kind": "workspace", "id": "w1"}},
        {"item_revision": 0}))
    now = int(time.time() * 1000)
    conversation = case.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["conversation_id"]
    question = "Should we open the east pier first?"
    case.post(question, topic=conversation, ms=now - 4000, actor="agent-a", intent="ask", addressees=["owner"],
              divergence_reason="The harbor office needs a reopening date.",
              ask_wait={"root_id": None, "cover_revision": 0, "questions": [
                  {"actor_id": "owner", "text": question, "options": ["Yes", "Wait"], "default": "Wait", "reason": None}]})
    case.post("See the [harbor plan](?workspace=w1) for the full discussion.", ms=now - 3000)
    case.sql("INSERT INTO workspaces VALUES ('w-old','owner','Original harbor','',NULL,1)")
    case.sql("INSERT INTO workspace_members VALUES ('w-old','owner')")
    for state, title in (("archived", "Harbor survey"), ("completed", "Breakwater repairs")):
        case.committed(case.command("workspace.create", {"id": state, "title": title, "team": ["agent-a"]}))
        workspace = case.store.view("owner", "workspace", {"workspace_id": state})["workspace"]
        assert workspace["conversation_id"]
        case.committed(case.command("outcome.end_set", {"state": state}, {"workspace_id": state},
                                    {"workspace_revision": workspace["version"]}))
    return conversation


def main():
    case = TeamPreview("runTest")
    case.setUp()
    try:
        conversation = seed(case)
        profile = case.path.parent / "reader.json"
        write_profile(profile, case.path, case.store.instance_id, "owner", binding=case.binding)
        with server_for_profile(profile, 0, Path.cwd() / "web") as server:
            listener = Thread(target=server.serve_forever)
            listener.start()
            try:
                for line in sys.stdin:
                    request = json.loads(line)
                    assert request["method"] == "ready"
                    print(json.dumps({"id": request["id"], "answer": {
                        "origin": server.origin, "conversation": conversation}}), flush=True)
            finally:
                server.shutdown()
                listener.join()
    finally:
        case.doCleanups()


if __name__ == "__main__":
    main()
