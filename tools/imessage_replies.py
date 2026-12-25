from __future__ import annotations

"""Explicit local entry points. The operator fixes the profile and mode."""

from contextlib import closing
from pathlib import Path
import select
import sys
import time

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from aim_next.contract import Refusal, StoreError, _json
from aim_next.imessage_intake import Intake, require
from aim_next.profile import ProfileError, read_binding
from tools.imessage_reply_spool import Spool

UNAVAILABLE = (Refusal, StoreError, ProfileError, OSError, ValueError, KeyError, RecursionError)


def scan(intake, directory):
    intake.check_relay()
    for guid in intake.spool.queued(directory):
        try:
            intake.receive(guid)
        except UNAVAILABLE:
            # One conflicting record cannot starve its neighbors. No file
            # names, payloads or exception strings go to the service log.
            print("Private reply held", file=sys.stderr)
    intake.spool.cleanup()


def watch_once(intake, timeout=60):
    # Register before enumerating, including on startup and after replacement.
    with intake.spool.directory("replies") as directory, closing(select.kqueue()) as queue:
        watch = select.kevent(directory, filter=select.KQ_FILTER_VNODE, flags=select.KQ_EV_ADD | select.KQ_EV_CLEAR,
                              fflags=select.KQ_NOTE_WRITE | select.KQ_NOTE_DELETE | select.KQ_NOTE_RENAME)
        queue.control([watch], 0, 0)
        scan(intake, directory)
        return queue.control(None, 1, timeout)


def watch(profile):
    while True:
        try:
            watch_once(Intake(profile, Spool.hosted()))
        except UNAVAILABLE:
            print("Private reply intake unavailable", file=sys.stderr)
            time.sleep(60)


def main(argv):
    try:
        require(len(argv) in (3, 4) and argv[0] == "--profile")
        profile = read_binding(argv[1])
        if argv[2:] == ["watch"]:
            watch(profile)
        else:
            require(len(argv) == 4 and argv[2] == "read")
            event = Intake(profile, Spool.hosted()).fetch(argv[3])
            print(_json(event))
        return 0
    except UNAVAILABLE as error:
        print("OPERATION_PAYLOAD_MISMATCH" if getattr(error, "code", None) == "OPERATION_PAYLOAD_MISMATCH"
              else "Private reply unavailable", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
