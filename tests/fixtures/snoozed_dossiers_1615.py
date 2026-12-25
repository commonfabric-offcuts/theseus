from __future__ import annotations

"""Serve the checkout under test with one reader's real, isolated Ask timers."""

import json
from pathlib import Path
import sys
from threading import Thread
import time

sys.path.insert(0, str(Path.cwd() / "tests" / "fixtures"))
from for_you_done_1508 import seed
from team_page import TeamPreview, server_for_profile, write_profile


def prepare(case, times):
    ids = seed(case)
    # Only the target should be exposed as read when a neighbor is opened.
    case.committed(case.command("dossier_order.set", {"enabled": True}, expected={"order_revision": 0}))
    roots = {"covered": ids["plain"], "bare": ids["short"], "mixed": ids["options"], "closed": ids["go"]}
    for kind, root in roots.items():
        if kind != "bare":
            cover = case.store.view("agent-a", "dossier_cover", {"message_id": root})
            case.committed(case.command("stack.cover", {"nature": "Question"}, {"message_id": root},
                                        {"cover_revision": cover["cover_revision"]}, actor="agent-a"))
        # This fixture exercises the in-feed Snoozed stage. A later
        # unread delivery keeps it in the open list when the Ask sleeps.
        if kind != "mixed":
            seq = case.sql("SELECT seq FROM messages WHERE id=?", (root,))[0][0]
            case.committed(case.command("topic.read_through", {"from_seq": seq, "seq": seq}, {"topic_id": "t1"}))
            case.post("One more detail from the gallery.", ms=int(time.time() * 1000), actor="artist", reply_to=root,
                      intent="tell", addressees=["owner"])
        case.committed(case.command("ask.snooze", {"until_ms": times[kind]}, {"message_id": root}))
    mixed = roots["mixed"]
    cover = case.store.view("agent-b", "dossier_cover", {"message_id": mixed})
    text = "Can we print the posters on Friday?"
    case.post(text, ms=int(time.time() * 1000), actor="agent-b", reply_to=mixed, intent="ask",
              addressees=["owner"], reply_without_quote="A follow-up on the whole poster selection.",
              ask_wait={"root_id": mixed, "cover_revision": cover["cover_revision"], "questions": [
                  {"actor_id": "owner", "text": text, "options": ["Yes", "No"], "default": "Yes", "reason": None}]})
    closed = roots["closed"]
    seq = case.sql("SELECT max(seq) FROM messages WHERE reply_to=?", (closed,))[0][0]
    case.committed(case.command("message.star", {"starred": True}, {"message_id": closed}, {"star_revision": 0}))
    case.committed(case.command("stack.aside", {"through": seq}, {"message_id": closed}, {"aside_revision": 0}))
    return roots


def main():
    case = TeamPreview("runTest")
    case.setUp()
    try:
        request = json.loads(sys.stdin.readline())
        roots = prepare(case, request["times"])
        profile = case.path.parent / "reader.json"
        write_profile(profile, case.path, case.store.instance_id, "owner", binding=case.binding)
        with server_for_profile(profile, 0, Path.cwd() / "web") as server:
            listener = Thread(target=server.serve_forever)
            listener.start()
            try:
                while request:
                    rows = case.store.view("owner", "topic_open_dossiers", {"topic_id": "t1", "one_dossier": True})
                    answer = {"roots": roots, "origin": server.origin, "rows": rows["items"]}
                    print(json.dumps({"id": request["id"], "answer": answer}), flush=True)
                    request = json.loads(sys.stdin.readline() or "null")
            finally:
                server.shutdown()
                listener.join()
    finally:
        case.doCleanups()


if __name__ == "__main__":
    main()
