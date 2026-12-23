"""Serve synthetic shared work and private writing from the checkout under test."""
from __future__ import annotations

import json
from pathlib import Path
import sys
from threading import Thread

ROOT = Path.cwd()
sys.path[:0] = [str(ROOT), str(ROOT / "tests")]

from aim_next.profile import write_profile
from aim_next.serve import server_for_profile
from test_people_1624 import PeopleCase


def main():
    case = PeopleCase()
    case.setUp()
    try:
        case.sql("UPDATE actors SET name='Maya Chen' WHERE id='other-reader'")
        case.sql("UPDATE actors SET name='Jordan Ruiz' WHERE id='third'")
        case.sql("UPDATE topics SET title='Signage' WHERE id='t1'")
        case.sql("UPDATE workspaces SET title='School garden' WHERE id='w1'")
        for actor in ("other-reader", "third"):
            case.participation(actor, True)
        case.committed(case.command("color.set", {"color": "rose"}, {"actor_id": "third"}, {"color_revision": 0}))
        dm = case.dm()

        def post(topic, body, intent="tell", actor="other-reader"):
            to = ["owner" if actor != "owner" else "other-reader"]
            return case.committed(case.command("message.post", {
                "body": body, "intent": intent, "addressees": to,
            }, {"topic_id": topic}, actor=actor))["message_id"]

        tell = post(dm, "The school gate opens late on Saturdays.")
        incoming = post(dm, "Can we move the bulb planting to 10 AM?", "ask")
        outgoing = post("t1", "Could you check the sign layout?", "ask", "owner")
        activity = post("t1", "The sign shop needs the artwork by Thursday.")
        shared = post("t1", "Can we use blue for the signs at 10 AM?", "ask")
        jordan = post("t1", "Can I order the green paint?", "ask", "third")
        if "--rail" in sys.argv:
            for topic, title in (("t2", "Paint gate"), ("t3", "Shopping list")):
                source = {"kind": "new_topic", "id": "open-" + topic, "workspace_id": "w1"}
                case.committed(case.save_draft("draft-" + topic, source, topic, "Garden supplies",
                               opening={"workspace_id": "w1", "title": title, "participants": ["agent-a"]}))
                case.committed(case.prepare("draft-" + topic, topic, submission="send-" + topic, send_op="create-" + topic))
                case.committed(case.command("topic.create_and_send", {"submission_id": "send-" + topic},
                               target={"topic_id": topic}, op="create-" + topic))
            case.committed(case.command("folder.create", {"name": "Filing"}, {"workspace_id": "w1"}))
            case.committed(case.command("message.star", {"starred": True}, {"message_id": activity}, {"star_revision": 0}))
            case.committed(case.memory(item="garden-note", actor="owner", title="Garden note"))
            case.committed(case.command("memory.star", {"starred": True}, {"item_id": "garden-note"}, {"star_revision": 0}))
            post("t1", "https://example.org/garden")
        profile = case.path.parent / "person-pages.json"
        write_profile(profile, case.path, case.store.instance_id, "owner", binding=case.binding)
        server = server_for_profile(profile, 0, ROOT / "web")
        listener = Thread(target=server.serve_forever)
        listener.start()
        try:
            for line in sys.stdin:
                request = json.loads(line)
                if request["method"] == "ready":
                    answer = dict(origin=server.origin, dm=dm, jordan=jordan, shared=shared, incoming=incoming, outgoing=outgoing,
                                  tell=tell, activity=activity, instance=case.store.instance_id)
                elif request["method"] in ("edit", "edit_again"):
                    first = request["method"] == "edit"
                    hour = 11 if first else 12
                    answer = case.committed(case.command("message.edit", {
                        "body": f"Can we use blue for the signs at {hour} AM?",
                    }, {"message_id": shared}, {"message_revision": 1 if first else 2}, actor="other-reader"))
                elif request["method"] == "reach":
                    # The only shared outcome leaves the active rail. Both private topics remain.
                    case.sql("INSERT INTO outcome_reached VALUES ('w1','Garden ready','[]','owner',1)")
                    answer = case.view("owner", "workspaces")
                elif request["method"] == "people":
                    answer = case.people()
                else:
                    raise ValueError(request)
                print(json.dumps({"id": request["id"], "answer": answer}), flush=True)
        finally:
            server.shutdown()
            server.server_close()
            listener.join()
    finally:
        case.doCleanups()


if __name__ == "__main__":
    main()
