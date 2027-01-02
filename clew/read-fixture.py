"""Interleaved threads and sparse history in a disposable board. Inspect through Core views."""

from __future__ import annotations

import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import threading

checkout = Path(sys.argv[1]).resolve(strict=True)
sys.path[:0] = [str(checkout), str(checkout / "tests")]
from aim_next.profile import Profile
from aim_next.server import ProfileStores, create_server
from fixtures.scale_1250 import Seed


class Board(Seed):
    def post(self, topic, body, parent=None):
        return super().post(topic, body, parent, ["reader"])

    def ask_bed(self, text, *, exchange=None):
        version = self.view("dossier_cover", {"message_id": self.nursery})["cover_revision"]
        return self.command("message.post", {
            "body": text, "reply_to": self.nursery, "reply_without_quote": "The planting plan.",
            "intent": "ask", "addressees": ["reader"],
            **({"exchange": exchange} if exchange else {"no_exchange": "One thread."}),
            "ask_wait": {"root_id": self.nursery, "cover_revision": version, "questions": [
                {"actor_id": "reader", "text": text, "options": ["East", "West"],
                 "default": "East", "reason": None}]}
        }, {"topic_id": "nursery"}, actor="worker")["message_id"]

    def populate(self):
        self.command("workspace.create", {"id": "w", "title": "Garden", "team": ["reader"]})
        self.first = self.topic("garden")
        self.command("topic.read_through", {"seq": 1}, {"topic_id": "garden"}, actor="reader")
        self.post("garden", "The first trees are in bloom.", self.first)
        other = self.post("garden", "Where should we plant the herbs?")
        self.post("garden", "The peach tree has pink flowers.", self.first)
        self.post("garden", "The pear tree has white flowers.", self.first)
        self.post("garden", "Bees visit in the morning.", self.first)
        self.post("garden", "The blue hive was busiest today.", self.first)
        self.post("garden", "Near the kitchen.", other)
        self.post("garden", "Shall we check the plum trees tomorrow?", self.first)


def send(value):
    print(json.dumps(value), flush=True)


with TemporaryDirectory(dir=sys.argv[2]) as directory:
    board = Board(Path(directory) / "board")
    profile = Profile(board.instance, "reader", board.path, **board.binding)
    with create_server(ProfileStores(profile), board.instance, "reader", checkout / "web",
                       live=(board.path, (Path(board.binding["authority_path"]),))) as server:
        if server.server_port == 61616:
            raise RuntimeError("Reserved port")
        thread = threading.Thread(target=server.serve_forever, args=(0.05,), daemon=True)
        thread.start()
        try:
            send({"origin": server.origin, "messages": board.ledger})
            for line in sys.stdin:
                if line.strip() == "unread":
                    rows = board.view("topic_messages", {"topic_id": "garden"})["items"]
                    send([row["seq"] for row in rows if row["unread"]])
                elif line.strip() == "arrival":
                    send(board.post("garden", "See you at sunrise.", board.first))
                elif line.strip() == "linked-place":
                    link = board.topic("orchard")
                    gone = Seed.post(board, "orchard", "A note about the gate.", link, actor="reader")
                    for n in range(5):
                        board.post("orchard", f"Planting row {n + 1}. " + "Peaches and pears. " * 24, link)
                    other = board.post("orchard", "A newer thread about plums.")
                    send({"link": link, "gone": gone, "other": other})
                elif line.strip() == "unsend-place":
                    result = board.command("message.unsend", {}, {"message_id": gone}, actor="reader")
                    send(result["removal"]["kind"])
                elif line.strip() == "drafts":
                    board.nursery = board.topic("nursery")
                    target = {"topic_id": "nursery"}
                    board.command("participation.set", {"actor_id": "worker", "present": True}, target,
                                  {"topic_revision": board.view("topic", target)["topic"]["version"]})
                    for n in range(14):
                        board.post("nursery", f"Bed {n + 1} has new seedlings.", board.nursery)
                    board.command("topic.read_through", {"seq": board.ledger[-1]["seq"]}, target, actor="reader")
                    send(board.ask_bed("Which bed for the beans?"))
                elif line.strip() in ("next-ask", "parallel-ask"):
                    for item in board.store.view("worker", "deliveries", {})["items"]:
                        board.command("delivery.ack", {}, {"delivery_id": item["id"]}, actor="worker")
                    # A separate exchange keeps both answer buttons live.
                    exchange = "Peas" if line.strip() == "parallel-ask" else None
                    send(board.ask_bed("Which bed for the peas?", exchange=exchange))
                elif line.strip() == "gap":
                    brook = board.topic("brook")
                    root = board.topic("meadow")
                    board.command("topic.read_through", {"seq": board.ledger[-1]["seq"]},
                                  {"topic_id": "meadow"}, actor="reader")
                    for i in range(14):
                        if i in (2, 5, 8, 11, 13):
                            board.post("brook", f"Water mark {i}", brook)
                        board.post("meadow", f"Wildflower {i + 1}", root)
                    send([row for row in board.ledger if row["topic_id"] == "meadow"])
                elif line.strip() == "preview":
                    board.post("meadow", "White daisies. " * 78 + "The final flower.", root)
                    send(board.ledger[-1])
                elif line.strip() in ("burst 36", "burst 120"):
                    for i in range(int(line.split()[1])):
                        board.post("meadow", f"Field note {i + 1}", root)
                    send([row["id"] for row in board.ledger if row["topic_id"] == "meadow"])
                elif line.strip() == "remaining":
                    rows = board.view("topic_messages", {"topic_id": "meadow"})["items"]
                    send([row["seq"] for row in rows if row["unread"]])
                else:
                    raise ValueError("Unknown fixture command")
        finally:
            server.shutdown()
            thread.join()
