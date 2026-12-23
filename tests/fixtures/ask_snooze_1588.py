from __future__ import annotations

"""A reader and asker, with their own local origins and an isolated Core."""
from contextlib import closing, ExitStack
import json
from pathlib import Path
import sys
from threading import Thread
import time

sys.path.insert(0, str(Path.cwd() / "tests" / "fixtures"))
from for_you_done_1508 import seed
from team_page import TeamPreview, server_for_profile, write_profile
from aim_next import snoozes, store as storage


def main():
    case = TeamPreview("runTest")
    case.setUp()
    with ExitStack() as stack:
        stack.callback(case.doCleanups)
        ids = seed(case)
        case.sql("UPDATE actors SET name='Dana' WHERE id='owner'")
        if "--single-dossier" in sys.argv:
            case.committed(case.command("dossier_order.set", {"enabled": True}, {}, {"order_revision": 0}))
            case.topic("t2", "Other work")
        origins = {}
        for actor in ("owner", "artist"):
            profile = case.path.parent / (actor + ".json")
            write_profile(profile, case.path, case.store.instance_id, actor, binding=case.binding)
            server = stack.enter_context(server_for_profile(profile, 0, Path.cwd() / "web"))
            listener = Thread(target=server.serve_forever)
            listener.start()
            stack.callback(listener.join)
            stack.callback(server.shutdown)
            origins[actor] = server.origin
        for line in sys.stdin:
            request = json.loads(line)
            method = request["method"]
            if method == "ready":
                answer = {"ids": ids, **origins}
            elif method == "view":
                answer = case.store.view("owner", "for_you", {"window": True, "releases": True})
            elif method == "prepare_rail":
                # Three waiting dossiers. One has two unread messages, two are already read.
                until = int(time.time() * 1000) + 2 * 3600_000
                for key in ("go", "short"):
                    case.committed(case.command("ask.snooze", {"until_ms": until}, {"message_id": ids[key]}))
                reply = case.post("Both designs fit.", ms=int(time.time() * 1000), actor="artist",
                                  reply_to=ids["options"], addressees=["owner"], intent="tell")
                for message in (ids["long"], ids["plain"], ids["options"], reply):
                    for delivery, in case.sql("SELECT id FROM deliveries WHERE recipient_id='owner' "
                                              "AND state='pending' AND message_id=?", (message,)):
                        case.committed(case.command("delivery.ack", {}, {"delivery_id": delivery}))
                # Use deliberate marks so opening the Feed cannot clear the two unread signals.
                for message in (ids["options"], reply):
                    case.committed(case.command("message.mark", {"marked": True}, {"message_id": message},
                                                {"mark_revision": 0}))
                answer = {"ids": ids, **origins}
            elif method == "rail":
                answer = case.store.view("owner", "topic_open_dossiers", {"topic_id": "t1", "include_notices": True})
            elif method in ("rest", "only-options"):
                current = case.store.view("owner", "for_you", {"window": True})
                until = int(time.time() * 1000) + 2 * 3600_000
                for row in current["items"]:
                    if method == "only-options":
                        root = row["root_id"]
                        if root == ids["options"]:
                            continue
                        case.committed(case.command("stack.clear_new", {"through_message_id": root},
                                                    {"message_id": root}))
                    case.committed(case.command("ask.snooze", {"until_ms": until},
                                                {"message_id": row["wait"]["ask_id"]}))
                answer = case.store.view("owner", "for_you", {"window": True})["snoozed"]["count"]
            elif method == "later":
                root = ids["options"]
                cover = case.store.view("agent-b", "dossier_cover", {"message_id": root})
                text = "Can we open this Friday?"
                answer = case.post(text, ms=int(time.time() * 1000), actor="agent-b", reply_to=root,
                    addressees=["owner"], intent="ask", reply_without_quote="About the whole exhibition.",
                    ask_wait={"root_id": root, "cover_revision": cover["cover_revision"], "questions": [{
                        "actor_id": "owner", "text": text, "options": ["Yes", "No"], "default": "Yes", "reason": None,
                    }]})
            elif method == "fill_preview":
                now = int(time.time() * 1000)
                count = case.store.view("owner", "for_you", {"window": True})["snoozed"]["count"]
                for n in range(50 - count):
                    mid = case.post(f"Check label {n}?", ms=now + n, actor="artist", intent="ask",
                                    addressees=["owner"], divergence_reason=f"Label {n}")
                    case.committed(case.command("ask.snooze", {"until_ms": now + 3600_000 + n}, {"message_id": mid}))
                answer = case.store.view("owner", "for_you", {"window": True})["snoozed"]
            elif method == "wake":
                answer = case.committed(case.command("ask.unsnooze", {"if_until_ms": request["until"]},
                                                      {"message_id": ids[request["card"]]}))
            elif method == "snooze":
                answer = int(time.time() * 1000) + request["hours"] * 3600_000
                case.committed(case.command("ask.snooze", {"until_ms": answer},
                                            {"message_id": ids[request["card"]]}))
            elif method == "due":
                # Replace a long preset by a short real deadline. Run the same
                # worker as Health after it passes, without changing the host clock.
                until = int(time.time() * 1000) + 500
                case.committed(case.command("ask.snooze", {"until_ms": until}, {"message_id": ids["options"]}))
                time.sleep(0.6)
                with closing(storage._connect(case.path)[0]) as db, db:
                    snoozes.settle_due(case.store, db, int(time.time() * 1000))
                answer = until
            else:
                raise ValueError(method)
            print(json.dumps({"id": request["id"], "answer": answer}), flush=True)


if __name__ == "__main__":
    main()
