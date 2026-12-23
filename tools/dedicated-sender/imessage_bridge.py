from __future__ import annotations

"""Child of Theseus Messages. The existing helper still owns all queue policy.

This file lives next to imessage_helper.py, outside the signed app. Only the
parent can issue Apple Events. No message is put in process arguments or logs.
"""
import json
import os
from pathlib import Path
import pwd
import select
import stat
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import imessage_helper as helper

SPOOL = Path("/Users/Shared/TheseusMessages")
MAX_FRAME = 512 * 1024


class Parent:
    def __init__(self, incoming, outgoing):
        self.incoming = incoming
        self.outgoing = outgoing
        self.healthy = True

    def __call__(self, command, *, input, check, timeout, stdout, stderr):
        # Intercept precisely the existing helper's single-recipient runner.
        # Never pass its command to a shell or start osascript.
        if (not self.healthy or command[:2] != ["/usr/bin/osascript", "-"]
                or not 4 <= len(command) <= 7 or not check
                or input != helper.SCRIPT.encode("utf-8")):
            raise OSError("Unexpected delivery contract")
        data = json.dumps(command[2:], ensure_ascii=False, separators=(",", ":")).encode()
        if len(data) > MAX_FRAME:
            raise OSError("Oversized delivery")
        self.healthy = False
        self.outgoing.write(len(data).to_bytes(4, "big") + data)
        self.outgoing.flush()
        if not select.select([self.incoming], [], [], min(60, timeout))[0]:
            # A late acknowledgment must never count toward another request.
            raise OSError("Sender timeout")
        result = self.incoming.read(1)
        self.healthy = result in (b"Y", b"N")
        if result != b"Y":
            raise OSError("Delivery unconfirmed")


def serve(spool, state, incoming, outgoing):
    parent = Parent(incoming, outgoing)
    while parent.healthy:
        # EOF detects parent shutdown even while idle. Unsolicited input
        # cannot be an acknowledgement. Do not consume another request.
        if select.select([incoming], [], [], 0)[0]:
            return 1
        helper.drain(spool, state, runner=parent)
        if not parent.healthy or select.select([incoming], [], [], 1)[0]:
            return 1
    return 1


def main():
    uid = os.getuid()
    if (not uid or uid != os.geteuid() or len(sys.argv) != 1
            or not sys.flags.isolated or not sys.flags.no_site
            or HERE != Path("/Library/TheseusMessages")
            or not all(stat.S_ISFIFO(os.fstat(fd).st_mode) for fd in (0, 1))
            or (SPOOL / "receipts").lstat().st_uid != uid):
        return 1
    state = Path(pwd.getpwuid(uid).pw_dir) / ".theseus-messages"
    return serve(SPOOL, state, sys.stdin.buffer, sys.stdout.buffer)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        sys.exit("Theseus Messages stopped. Check the queue and sender setup.")
