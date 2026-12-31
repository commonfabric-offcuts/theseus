"""A disposable Clew thread with 18 read messages and one new reply."""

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

    def populate(self):
        self.command("workspace.create", {"id": "w", "title": "Garden", "team": ["reader"]})
        self.first = self.topic("garden")
        for number in range(2, 20):
            self.post("garden", f"Bee {number}", self.first)
        self.command("topic.read_through", {"seq": 18}, {"topic_id": "garden"}, actor="reader")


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
            send({"origin": server.origin, "instance": board.instance, "middle": board.ledger[9]["id"]})
            for line in sys.stdin:
                if line.strip() != "arrival":
                    raise ValueError("Unknown fixture command")
                send(board.post("garden", "See you at sunrise.", board.first))
        finally:
            server.shutdown()
            thread.join()
