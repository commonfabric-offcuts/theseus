from __future__ import annotations

"""Switch a disposable listener's Clew snapshot while its browser stays open."""

import json
from pathlib import Path
import shutil
import sys
from tempfile import TemporaryDirectory


def configure(server, board):
    server.drop = None

    class WithMiss(server.RequestHandlerClass):
        def _public_file(self, name, **kw):
            if server.drop and name.endswith("/" + server.drop):
                name = "/b/unavailable/absent.mjs"
            return super()._public_file(name, **kw)

    server.RequestHandlerClass = WithMiss


def main():
    fixture, checkout, scratch = [Path(arg).resolve(strict=True) for arg in sys.argv[1:]]
    if fixture.name != "clew_fixture.py" or not scratch.is_dir():
        raise ValueError("Expected clew_fixture.py, checkout and scratch directory")
    sys.path[:0] = [str(checkout), str(fixture.parent), str(fixture.parents[1] / "tests")]
    from clew_fixture import placeholders, running
    from aim_next.web_build import load
    from clew_shapes import attachments

    with TemporaryDirectory(dir=scratch) as directory, running(
            checkout, scratch, list(placeholders()), configure=configure) as (server, board):
        before = server.clew_build
        public = shutil.copytree(checkout / "clew" / "public", Path(directory) / "public")
        with (public / "clew.css").open("a") as file:
            file.write("\n/* second release */\n")
        after = load(public, content_urls=False)
        assert after.stamp != before.stamp
        board.command("workspace.create", {"id": "east", "title": "East pier", "team": ["reader"]})
        opening = {"opening_id": "east-opening"}
        board.command("opening.save", {"workspace_id": "east", "topic_id": "dock", "title": "East dock",
                      "participants": ["reader"], "body": "", "attachments": []}, opening, {"opening_revision": 0})
        board.command("opening.publish", {}, opening, {"opening_revision": 1})
        root = board.roots["orchard"]
        files = attachments(board, {"attachments": 1, "pictures": 1, "attachment_bytes": 8192}, "owner")
        board.post("orchard", "Orchard map\n\n![Map](attachment:" + files[0]["id"] + ")", root, attachments=files)
        own = board.post("orchard", "Orchard plan for tomorrow", root, actor="reader")
        print(json.dumps(dict(origin=server.origin, instance=board.instance, thread=root, own=own,
                              before=before.stamp, after=after.stamp, original=server.build.stamp)), flush=True)
        for command in sys.stdin:
            mode, _, drop = command.strip().partition(" ")
            if mode == "stop":
                return
            server.drop = drop or None
            server.clew_build = {"before": before, "after": after}[mode]
            print(json.dumps([server.clew_build.stamp, server.build.stamp]), flush=True)


if __name__ == "__main__":
    main()
