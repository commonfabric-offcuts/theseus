"""Synthetic topics only. Inspect paging, read state and a real oversized root through Core."""
import json
from pathlib import Path
import sys


def prepare(board, topic):
    board.topic(topic)
    unseen = board.post(topic, "Unseen garden news", addressees=["reader"])
    for n in range(10):
        board.post(topic, f"Other plot {n}")
    root = board.post(topic, "Vegetable garden")
    question = board.command("message.post", {
        "body": "Is the private gate open?", "whisper": True, "reply_to": root, "addressees": ["mate"],
    }, {"topic_id": topic}, actor="reader")["message_id"]
    replies = [board.post(topic, f"Report {n}", root, addressees=["reader"]) for n in range(14)]
    args = {"topic_id": topic}
    feed = board.view("topic_dossiers", args)
    row = next(d for d in feed["dossiers"] if d["root_id"] == root)
    assert feed["next_cursor"] and row["message_cursor"]
    assert unseen not in [m["id"] for m in feed["items"]]
    return dict(topic=topic, root=root, question=question, unseen=unseen, last=replies[-1], older=replies[6],
                cursor=feed["next_cursor"], history=row["message_cursor"])


def oversized(board):
    root = board.topic("large")
    target = {"message_id": root}
    revision = board.view("dossier_cover", target)["cover_revision"]
    board.command("stack.cover", {"nature": "Question", "stands": "s" * 32000,
                                  "sections": {"what": "w" * 28000 + "é" * 4000}}, target, {"cover_revision": revision})
    args = {"topic_id": "large"}
    for name in ("topic_opening", "topic_dossiers", "topic_messages"):
        answer = board.store.view("reader", name, args)
        assert answer.get("error", {}).get("code") == "VIEW_TOO_LARGE", name
    packed = board.view("topic_messages", dict(args, position_format="root-table-v1"))
    assert packed["items"][0]["stack_position_ref"] == root
    assert packed["positions"][root]["cover"]["stands"] == "s" * 32000
    return root


def main():
    fixture, checkout, scratch = [Path(arg).resolve(strict=True) for arg in sys.argv[1:]]
    if fixture.name != "clew_fixture.py" or not scratch.is_dir():
        raise ValueError("Expected clew_fixture.py, checkout and scratch directory")
    sys.path[:0] = [str(checkout), str(fixture.parent), str(fixture.parents[1] / "tests")]
    from clew_fixture import placeholders, running

    with running(checkout, scratch, list(placeholders())) as (server, board):
        print(json.dumps(dict(origin=server.origin, instance=board.instance, large=oversized(board))), flush=True)
        for line in sys.stdin:
            action = line.strip()
            if action == "stop":
                return
            if action == "whisper":
                target = {"topic_id": data["topic"]}
                version = board.view("topic", target)["topic"]["version"]
                result = board.command("message.post", {
                    "body": "The private gate is open.", "whisper": True, "addressees": ["reader"],
                    "reply_to": data["question"], "reply_without_quote": "Answers the whole question.",
                }, target, actor="mate")["message_id"]
                assert board.view("topic", target)["topic"]["version"] == version
            elif action == "unseen":
                page = board.view("topic_messages", {"topic_id": data["topic"], "message_ids": [data["unseen"]]})
                result = page["items"][0]["unread"]
            elif action.startswith("garden-"):
                data = prepare(board, action)
                result = data
            else:
                raise ValueError("Unknown fixture action")
            print(json.dumps(result), flush=True)


if __name__ == "__main__":
    main()
