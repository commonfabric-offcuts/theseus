#!/usr/bin/python3 -I
from __future__ import annotations

"""Local host bridge for one opted-in Messages account, agent and schedule owner."""

import argparse
import json
import os
from pathlib import Path
import socketserver
import stat
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from aim_next import action_standing
from aim_next.contract import Refusal, StoreError
from aim_next.profile import load_profile
from tools.imessage_spool import Refused, peer_uid, require


class Endpoint(socketserver.StreamRequestHandler):
    timeout = 3

    def handle(self):
        # The peer selects neither the actor nor a command, database or profile.
        try:
            require(peer_uid(self.request) == self.server.sender_uid)
            raw = self.rfile.readline(65537)
            require(len(raw) <= 65536 and raw.endswith(b'\n'))
            allowed = self.server.decide(json.loads(raw))
        except (OSError, Refused, Refusal, StoreError, ValueError, RecursionError):
            allowed = False
        self.wfile.write(b'Y' if allowed else b'N')


class Authority(socketserver.UnixStreamServer):
    def __init__(self, spool, profile, person):
        self.store, self.agent, self.person = profile.store(), profile.actor_id, person
        require(self.store.view(self.agent, "capabilities", {}).get("actor_kind") == "agent")
        self.sender_uid = (spool / "receipts").lstat().st_uid
        folder = spool / "authority"
        info = folder.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid() and not info.st_mode & 0o022)
        address = folder / "core.sock"
        super().__init__(str(address), Endpoint)
        address.chmod(0o660)

    def handle_error(self, request, client_address):
        print("Scheduled send unavailable", file=sys.stderr)

    def decide(self, data):
        require(isinstance(data, dict))
        if data.keys() == {"routes"}:
            action_standing.publish_routes(self.store, self.agent, self.person, data["routes"])
            return True
        require(data.keys() == {"run_id", "destination", "expires", "routes"}
                and type(data["expires"]) in (int, float) and isinstance(data["routes"], list))
        query = dict(run_id=data["run_id"], destination=data["destination"])
        result = self.store.view(self.agent, "action_run_authority", query)
        return (result.get("authorized") is True and action_standing.claim(
            self.store, self.agent, self.person, data["run_id"], data["destination"],
            registered=data["routes"], expires=data["expires"]))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", required=True, type=Path)
    parser.add_argument("--spool", required=True, type=Path)
    parser.add_argument("--person", required=True)
    args = parser.parse_args()
    require(args.profile.is_absolute() and args.spool.is_absolute())
    os.umask(0o077)
    with Authority(args.spool, load_profile(args.profile), args.person) as server:
        try:
            server.serve_forever()
        finally:
            Path(server.server_address).unlink(missing_ok=True)


if __name__ == "__main__":
    main()
