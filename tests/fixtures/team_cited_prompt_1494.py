from __future__ import annotations

"""Serve an isolated Team to its owner and change a prompt through Core."""

import json
from pathlib import Path
import sys
from threading import Thread

# Run the same fixture from the candidate checkout and the release control.
ROOT = Path.cwd()
sys.path[:0] = [str(ROOT), str(ROOT / "tests")]

from aim_next.profile import write_profile
from aim_next.serve import server_for_profile
from test_workspace_team_278 import TeamCase, THREAD


def main():
    case = TeamCase("runTest")
    case.setUp()
    servers = []
    workspace = {"workspace_id": "w1"}

    def change(kind, args):
        version = case.store.view("owner", "workspace", workspace)["workspace"]["version"]
        return case.committed(case.command(kind, args, workspace, {"workspace_revision": version}))

    try:
        case.create_topic()
        case.sql("UPDATE actors SET name='Alex' WHERE id='agent-b'")
        case.sql("UPDATE actors SET name='Morgan' WHERE id='owner'")
        case.sql("UPDATE workspaces SET title='Release notes' WHERE id='w1'")
        seat = change("workspace.hosted_seat_add", {"name": "Copy editor", "role": "Check the release notes."})["seat"]
        case.sql("UPDATE hosted_seats SET state='ready',stage='ready',thread_id='fixture-thread' WHERE id=?", (seat["id"],))
        agent = seat["agent_id"]
        case.set_pin(agent, thread=THREAD)
        case.committed(case.command("participation.set", {"actor_id": agent, "present": True}, {"topic_id": "t1"}))
        case.committed(case.command("participation.set", {"actor_id": "agent-b", "present": True}, {"topic_id": "t1"}))
        target = {"actor_id": agent}
        path = case.path.parent / "owner.json"
        write_profile(path, case.path, case.store.instance_id, "owner", binding=case.binding)
        server = server_for_profile(path, 0, ROOT / "web")
        listener = Thread(target=server.serve_forever)
        listener.start()
        servers.append((server, listener))
        ready = {"agent": agent, "owner": server.origin}
        for line in sys.stdin:
            request = json.loads(line)
            method = request["method"]
            if method == "ready":
                answer = ready
            elif method == "edit":
                word = case.committed(case.command("message.post", {
                    "body": "Please update the Copy editor prompt to check every date and link.",
                    "addressees": ["agent-b"], "intent": "tell"}, {"topic_id": "t1"}))["message_id"]
                args = {"body": "Check every date and link."}
                if not request["control"]:
                    args["because_message_id"] = word
                answer = case.committed(case.command("agent_prompt.save", args, target, {"prompt_revision": 1},
                                                     actor="owner" if request["control"] else "agent-b"))
                answer["word"] = word
            elif method == "state":
                answer = [case.store.view("owner", "agent_prompt", dict(target, version=row["version"]))["prompt"]
                          for row in case.store.view("owner", "agent_prompt_history", target)["items"]]
            else:
                raise ValueError(method)
            print(json.dumps({"id": request["id"], "answer": answer}), flush=True)
    finally:
        for server, listener in servers:
            server.shutdown()
            server.server_close()
            listener.join()
        case.doCleanups()


if __name__ == "__main__":
    main()
