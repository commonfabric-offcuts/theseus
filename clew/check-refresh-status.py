"""Another reader and a synthetic hosted worker on a disposable Clew board."""
import json
from pathlib import Path
import sys
import time
from unittest.mock import patch
from uuid import uuid4


def main():
    fixture, checkout, scratch = [Path(arg).resolve(strict=True) for arg in sys.argv[1:]]
    sys.path[:0] = [str(checkout), str(fixture.parent), str(fixture.parents[1] / "tests")]
    from clew_fixture import placeholders, running
    from aim_next import hosted_notice

    with running(checkout, scratch, list(placeholders())) as (server, board):
        topic = {"topic_id": "orchard"}
        board.command("participation.set", {"actor_id": "worker", "present": True}, topic,
                      {"topic_revision": board.view("topic", topic)["topic"]["version"]})
        mid = board.command("message.post", {"body": "**Seed orders for spring**\n\nPickup is Thursday after two.",
                            "divergence_reason": "Seed orders", "intent": "tell", "addressees": ["reader"]}, topic, actor="worker")["message_id"]
        target = {"message_id": mid}

        def cover(words):
            revision = board.view("dossier_cover", target)["cover_revision"]
            board.command("stack.cover", {"nature": "Tracking", "stands": words}, target,
                          {"cover_revision": revision}, actor="worker")

        cover("**The porch light needs one more part.**\n\nIt ships Friday. Nothing for you to do.")
        for kind in ("message", "cover"):
            board.command("topic_pin.set", {"kind": kind, "pinned": True}, dict(topic, **target), actor="reader")
        board.command("topic.read_through", {"seq": board.view("source", {"kind": "message", "id": mid})["seq"]},
                      topic, actor="reader")

        def pins():
            return board.view("topic_pins", topic)["pins"]

        def report():
            print(json.dumps([{"kind": p["kind"], "unread": p["unread"], "refresh": p.get("refresh")}
                              for p in pins()]), flush=True)

        store = board.store
        home = board.root / "worker"
        home.mkdir()
        thread = str(uuid4())
        now = int(time.time() * 1000)
        with store.runner_guard("fixture-2329") as guard, \
                patch("aim_next.cover_refresh._now_ms", side_effect=lambda: now), \
                patch("aim_next.delivery._now_ms", side_effect=lambda: now):
            assert store.provision_route_pin(guard, "worker", {
                "kind": "codex-hosted-stdio", "protocol_version": 1, "thread_id": thread,
                "codex_home": str(home),
            })["status"] == "provisioned"
            token = store.acquire_runner(guard)["runner_token"]
            print(json.dumps(dict(origin=server.origin, instance=board.instance, mid=mid, now=now)), flush=True)
            for line in sys.stdin:
                action = line.strip()
                if action == "stop":
                    return
                if action == "ask":
                    board.command("message.refresh", {}, target, {"message_revision": 1})
                    board.command("stack.cover_refresh", {}, target,
                                  {"cover_revision": board.view("dossier_cover", target)["cover_revision"]})
                elif action == "start":
                    claim, = store.claim_wakes(guard, token, ["worker"])["claims"]
                    items = store.view("worker", "deliveries", {"limit": 100})["items"]
                    notice = hosted_notice.notice(items, claim["handed_seq"], "worker", claim["attempt_id"])
                    hand = store.finish_wake(guard, token, claim["claim_token"], "handed", turn={
                        "thread_id": thread, "turn_id": "refresh-example", "mode": "start",
                        "client_id": "theseus:" + claim["attempt_id"], "announced_seq": notice["announced_seq"],
                        "refresh_deliveries": notice["refresh_deliveries"],
                    })
                    assert hand["status"] == "settled", hand
                elif action == "end":
                    ended = store.end_hosted_turn(guard, token, thread, "refresh-example", "completed")
                    assert ended["status"] == "ended", ended
                elif action.startswith("advance "):
                    now += int(action.split()[1]) * 60_000
                elif action == "note":
                    # A revision note, like an owner's Done mark, advances
                    # the cover revision but leaves the refresh request intact.
                    before = board.view("dossier_cover", target)
                    board.command("stack.cover", {"note": "Review is still in progress."}, target,
                                  {"cover_revision": before["cover_revision"]}, actor="worker")
                    after = board.view("dossier_cover", target)
                    assert before["refresh"]["request_id"] == after["refresh"]["request_id"]
                    assert after["cover_revision"] == before["cover_revision"] + 1
                elif action == "check":
                    for p in pins():
                        board.command("refresh.complete", {}, {"request_id": p["refresh"]["request_id"]}, actor="worker")
                elif action == "ask-edited":
                    board.command("message.refresh", {}, target, {"message_revision": 2})
                elif action == "close":
                    workspace = {"workspace_id": "w"}
                    version = board.view("workspace", workspace)["workspace"]["version"]
                    board.command("outcome.end_set", {"state": "archived"}, workspace, {"workspace_revision": version})
                elif action == "edit":
                    cover("**The porch light is ready.**\n\nThe replacement part arrived.")
                    words = ("**Seed orders for spring**\n\nPickup moved to Friday. Please collect your seeds "
                             "from the porch between two and six. Look for the box marked with your name.\n\n"
                             "I'll keep the envelopes dry until you arrive. If you need a later pickup, "
                             "leave a note and I'll bring your order to the community garden on Saturday.")
                    board.command("message.edit", {"body": words},
                                  target, {"message_revision": 1}, actor="worker")
                elif action != "status":
                    raise ValueError(action)
                report()


if __name__ == "__main__":
    main()
