from __future__ import annotations

"""Two browser contexts share a real reader and one isolated store."""
import json
from pathlib import Path
import sys
from threading import Thread
import time

sys.path.insert(0, str(Path.cwd() / "tests" / "fixtures"))
from team_page import TeamPreview, server_for_profile, write_profile
from tests.historical_fixture import legacy_open_ask


def seed(case):
    case.create_topic()
    case.store.register_actor("artist", "human", "Cynthia")
    version = case.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
    case.committed(case.command("workspace.member_set", {"actor_id": "artist", "present": True},
                                {"workspace_id": "w1"}, {"workspace_revision": version}))
    case.committed(case.command("participation.set", {"actor_id": "artist", "present": True}, {"topic_id": "t1"}))
    case.sql("UPDATE actors SET name='Exhibition desk' WHERE id='agent-a'")
    case.sql("UPDATE workspaces SET title='Gallery' WHERE id='w1'")
    case.sql("UPDATE topics SET title='Spring exhibition' WHERE id='t1'")
    now = int(time.time() * 1000) - 10000

    def agent(words, offset, options=None, go=False):
        return case.post(words, ms=now + offset, actor="agent-a", intent="ask", addressees=["owner"],
                         go_ahead=go, divergence_reason=words, ask_wait={"root_id": None, "cover_revision": 0, "questions": [
                             {"actor_id": "owner", "text": words, "options": options or [],
                              "default": options[0] if options else None, "reason": None if options else "Please confirm."}]})

    with legacy_open_ask(case.store):
        plain = agent("Can you record the final attendance?", -5 * 3600000)
    return {
        "plain": plain,
        "options": agent("Which poster should we use?", 1, ["Oak", "Elm"]),
        "go": agent("Can I publish the opening hours?", 2, go=True),
        "short": case.post("Please collect the posters.", ms=now + 3, actor="artist", intent="ask",
                           addressees=["owner"], divergence_reason="Poster collection"),
        "long": case.post("Can you check the labels before we open? Please match the artist and title to the "
                          "catalogue, check the spelling of each lender’s name, and make sure visitors can see the "
                          "dates on the lower shelf from the entrance. The last box is by the blue door.",
                          ms=now + 4, actor="artist", intent="ask", addressees=["owner"],
                          divergence_reason="Exhibition labels"),
    }


def main():
    case = TeamPreview("runTest")
    case.setUp()
    try:
        ids = seed(case)
        profile = case.path.parent / "reader.json"
        write_profile(profile, case.path, case.store.instance_id, "owner", binding=case.binding)
        with server_for_profile(profile, 0, Path.cwd() / "web") as server:
            listener = Thread(target=server.serve_forever)
            listener.start()
            try:
                for line in sys.stdin:
                    request = json.loads(line)
                    method = request["method"]
                    message = ids[request.get("card", "long")]
                    now = int(time.time() * 1000)
                    if method == "ready":
                        answer = {"ids": ids, "origin": server.origin}
                    elif method == "state":
                        source = case.store.view("owner", "source", {"source_ref": {"kind": "message", "id": message}})
                        view = case.store.view("owner", "for_you", {"window": True})
                        answer = {"waiting": "owner" in source["question"]["waiting_on"],
                                  "listed": any(row["wait"].get("ask_id") == message for row in view["items"]),
                                  "revision": source["reactions"]["thumb_revision"]}
                    elif method == "elsewhere":
                        answer = case.post("The north entrance is open.", ms=now, divergence_reason="Visitor access")
                    elif method == "reply":
                        answer = case.post("I checked them all.", ms=now, reply_to=message, intent="tell", addressees=["artist"])
                    elif method == "finish-agents":
                        for card in ("options", "plain"):
                            case.committed(case.command("message.thumb", {"thumbed": True},
                                                        {"message_id": ids[card]}, {"thumb_revision": 0}))
                        case.committed(case.command("message.answer", {"answer": "yes"}, {"message_id": ids["go"]},
                                                    {"answer_revision": 0, "message_revision": 1}))
                        answer = case.store.view("owner", "for_you", {"window": True})["count"]
                    elif method == "thumb":
                        answer = case.committed(case.command("message.thumb", {"thumbed": request["on"]},
                                                {"message_id": message}, {"thumb_revision": request["revision"]}))
                    else:
                        raise ValueError(method)
                    print(json.dumps({"id": request["id"], "answer": answer}), flush=True)
            finally:
                server.shutdown()
                listener.join()
    finally:
        case.doCleanups()


if __name__ == "__main__":
    main()
