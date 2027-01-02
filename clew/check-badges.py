"""Reader with both delegated and uncovered Asks on a disposable loopback board."""
import json
from pathlib import Path
import sys
import time


def prepare(board):
    def ask(topic, words, parent=None):
        args = dict(body=words, intent="ask", addressees=["reader"], divergence_reason="Synthetic badge check")
        if parent:
            args.update(reply_to=parent)
        return board.command("message.post", args, {"topic_id": topic})["message_id"]

    target = {"workspace_id": "w"}
    workspace = board.view("workspace", target)["workspace"]
    board.command("workspace.coordinator_set", {"actor_id": "worker"}, target,
                  {"workspace_revision": workspace["version"]})
    root = ask("orchard", "Can we plant the orchard on Saturday?")
    ask("orchard", "Should we bring the seedlings too?", root)
    quiet = ask("trail", "When should the trail reopen?")
    board.command("ask.snooze", {"until_ms": int(time.time() * 1000) + 3600000},
                  {"message_id": quiet}, actor="reader")
    bay = board.command("workspace.create", {"id": "bay", "title": "Harbor", "team": ["reader"]})
    checking = ask(bay["conversation_id"], "Is the pier open?")
    board.command("for_you.check", {}, {"ask_id": checking}, actor="reader")
    east = board.command("workspace.create", {"id": "east", "title": "East pier", "team": ["reader"]})
    ask(east["conversation_id"], "Can we unload on the east side?")
    board.command("outcome.unfollow_set", {"unfollowed": True}, target, {"unfollow_revision": 0}, actor="reader")
    board.command("outcome.unfollow_set", {"unfollowed": True}, {"workspace_id": "east"},
                  {"unfollow_revision": 1}, actor="reader")
    rows = {row["id"]: row for row in board.view("workspaces", {})["items"]}
    waiting = board.view("for_you", {"window": True})
    assert rows["bay"]["wait_counts"]["questions"] == 0
    assert rows["w"]["wait_counts"]["questions"] == 1 and rows["w"]["uncovered_waiting"] == 0
    assert rows["east"]["uncovered_waiting"] == 1
    assert waiting["count"] == 1 and waiting["checking_count"] == 1


def main():
    fixture, checkout, scratch = [Path(arg).resolve(strict=True) for arg in sys.argv[1:]]
    sys.path[:0] = [str(checkout), str(fixture.parent), str(fixture.parents[1] / "tests")]
    from clew_fixture import placeholders, running
    with running(checkout, scratch, list(placeholders())) as (server, board):
        prepare(board)
        print(json.dumps(dict(origin=server.origin, instance=board.instance)), flush=True)
        sys.stdin.readline()


if __name__ == "__main__":
    main()
