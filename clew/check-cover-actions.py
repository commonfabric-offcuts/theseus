from __future__ import annotations

"""Give each browser visit a fresh cover and inspect real Core run receipts."""

import importlib.util
import json
import sys
import time
from pathlib import Path
from unittest.mock import patch


def seed(board):
    topic = {"topic_id": "orchard"}
    board.command("participation.set", {"actor_id": "worker", "present": True}, topic,
                  {"topic_revision": board.view("topic", topic)["topic"]["version"]})
    root = board.roots["orchard"]
    target = {"message_id": root}

    def revision():
        return {"cover_revision": board.view("dossier_cover", target)["cover_revision"]}

    actions = [
        dict(id="count", text="Count the new trees", owner="worker"),
        dict(id="check", text="Check the watering plan", owner="worker"),
        dict(id="list", text="List missing supplies", owner="worker"),
        dict(id="send", text="Send the field report", owner="worker", risky="This emails the whole team."),
    ]
    board.command("stack.cover", {"nature": "Tracking", "stands": "The orchard is ready for planting.", "actions": actions},
                  target, revision())

    def run(key):
        return board.command("action.run", {"action_id": key}, target, revision(), actor="reader")["run_message_id"]

    def finish(key, words, outcome):
        started = run(key)
        reply = board.command("message.post", {"body": words, "reply_to": started, "intent": "tell", "exchange": "Results",
                              "addressees": ["reader"], "reply_without_quote": "The whole run is covered."},
                              topic, actor="worker")["message_id"]
        board.command("action.result", {"action_id": key, "run_message_id": started,
                      "reply_message_id": reply, "outcome": outcome}, target, actor="worker")
        return reply

    done = finish("count", "We planted eighteen new trees.", "done")
    failed = finish("check", "The pump needs a replacement valve.", "failed")
    with patch("aim_next.cover_runs._now_ms", return_value=int(time.time() * 1000) - 3700000):
        run("list")
    return dict(root=root, done=done, failed=failed, **revision())


def main():
    kit, scratch, checkout = (Path(arg).resolve(strict=True) for arg in sys.argv[1:])
    sys.path[:0] = [str(checkout), str(checkout / "tests"), str(kit.parent)]
    spec = importlib.util.spec_from_file_location("check_fixture", kit)
    fixture = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(fixture)
    with fixture.running(checkout, scratch, fixture.placeholders()) as (server, board):
        data = seed(board)
        print(json.dumps(dict(origin=server.origin, instance=board.instance, **data)), flush=True)
        for line in sys.stdin:
            if line.strip() == "update":
                board.post("orchard", "A new field note.", data["root"])
                print(json.dumps(dict(updated=True)), flush=True)
                continue
            assert line.strip() == "cover"
            view = board.view("dossier_cover", {"message_id": data["root"]})
            print(json.dumps(dict(view["cover"], revision=view["cover_revision"])), flush=True)


if __name__ == "__main__":
    main()
