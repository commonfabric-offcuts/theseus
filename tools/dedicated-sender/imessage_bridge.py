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


def image_outbox():
    # _CS_DARWIN_USER_TEMP_DIR from <unistd.h>. Python on macOS omits
    # this name from os.confstr_names. Do not honor TMPDIR or use /tmp.
    directory = os.confstr(65537)
    if not directory or not os.path.isabs(directory):
        raise OSError("Missing user temporary directory")
    root = Path(directory).resolve(strict=True)
    if root.name != "T" or not root.is_relative_to("/private/var/folders"):
        raise OSError("Unexpected user temporary directory")
    helper.check_outbox(root)
    return root / "local.theseus.imessage.outbox"


class TransportLost(RuntimeError):
    """Abort the locked drain. The helper treats OSError as a single failed ID."""


class Parent:
    def __init__(self, incoming, outgoing):
        self.incoming = incoming
        self.outgoing = outgoing
        self.healthy = True

    def __call__(self, command, *, input, check, timeout, stdout, stderr):
        # Intercept precisely the existing helper's single-recipient runner.
        # Never pass its command to a shell or start osascript.
        if not self.healthy:
            raise TransportLost("Sender unavailable")
        if (command[:2] != ["/usr/bin/osascript", "-"]
                or not 4 <= len(command) <= 7 or not check
                or input != helper.SCRIPT.encode("utf-8")):
            raise OSError("Unexpected delivery contract")
        self._dispatch(command[2:], timeout)

    def send_group(self, recipients, text, paths):
        if not self.healthy:
            raise TransportLost("Sender unavailable")
        if len(recipients) != 2 or len(paths) > 3:
            raise OSError("Invalid group frame")
        self._dispatch(["#group-v1", *recipients, text, *paths], 60)

    def _dispatch(self, payload, timeout):
        data = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode()
        if len(data) > MAX_FRAME:
            raise OSError("Oversized delivery")
        self.healthy = False
        try:
            frame = len(data).to_bytes(4, "big") + data
            if self.outgoing.write(frame) != len(frame):
                raise TransportLost("Incomplete sender frame")
            self.outgoing.flush()
            if not select.select([self.incoming], [], [], min(60, timeout))[0]:
                raise TransportLost("Sender timeout")
            result = self.incoming.read(1)
        except (OSError, ValueError) as error:
            raise TransportLost("Sender pipe unavailable") from error
        if result not in (b"Y", b"N"):
            raise TransportLost("Missing or invalid acknowledgment")
        self.healthy = True
        if result == b"N":
            raise OSError("Delivery unconfirmed")


def serve(spool, state, incoming, outgoing, *, outbox):
    parent = Parent(incoming, outgoing)
    while True:
        # EOF detects parent shutdown even while idle. Unsolicited input
        # cannot be an acknowledgement. Do not consume another request.
        if select.select([incoming], [], [], 0)[0]:
            return 1
        try:
            helper.drain(spool, state, runner=parent, outbox=outbox)
        except TransportLost:
            # The interrupted ID already has a private failed receipt. A fresh
            # worker will publish it without dispatching that ID again.
            return 1
        if select.select([incoming], [], [], 1)[0]:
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
    return serve(SPOOL, state, sys.stdin.buffer, sys.stdout.buffer, outbox=image_outbox())


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        sys.exit("Theseus Messages stopped. Check the queue and sender setup.")
