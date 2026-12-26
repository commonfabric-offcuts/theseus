from __future__ import annotations

"""Explicit local entry points. The operator fixes the profile and mode."""

from contextlib import closing
from pathlib import Path
import os
import re
import select
import sys
import time

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from aim_next.contract import Refusal, StoreError, _json
from aim_next.imessage_intake import Intake, require
from aim_next import imessage_chats, imessage_reply
from aim_next.profile import ProfileError, read_binding
from tools.imessage_reply_spool import Spool

UNAVAILABLE = (Refusal, StoreError, ProfileError, OSError, ValueError, KeyError, RecursionError)


def scan(intake, directory):
    intake.check_relay()
    for guid in intake.spool.queued(directory):
        try:
            intake.receive(guid)
        except UNAVAILABLE as error:
            print("Private reply held", file=sys.stderr)
            # Retry in arrival order, but let later replies past a permanent conflict.
            if getattr(error, "retryable", False) is True:
                break
    intake.spool.cleanup()
    try:
        with intake.spool.directory("candidates") as candidates:
            generation = intake.spool.generation()
            snapshot = os.fstat(candidates)
            seen = set()
            complete = True
            with os.scandir(candidates) as entries:
                for entry in entries:
                    if not entry.name.endswith(".json"):
                        continue
                    try:
                        item, check = intake.spool.candidate(candidates, entry.name, generation)
                        imessage_chats.receive(intake, item, check)
                        seen.add("g-" + item["digest"][:12])
                    except UNAVAILABLE:
                        complete = False
                        print("Private group chat held", file=sys.stderr)

            def unchanged():
                with intake.spool.directory("candidates") as current:
                    info = os.fstat(current)
                    require(os.path.samestat(snapshot, info) and snapshot.st_mtime_ns == info.st_mtime_ns)
                require(intake.spool.generation() == generation)

            if complete:
                imessage_chats.forget_absent(intake, seen, unchanged)
    except FileNotFoundError:
        pass  # The dedicated reader may not offer groups yet.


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


def _reply(consumer, guid, options):
    from tools.imessage_send_mcp import check_receipt, send_imessage
    if options == ["--status"]:
        result = imessage_reply.status(consumer, guid, check_receipt)
    else:
        require(len(options) <= 6 and len(options) % 2 == 0 and all(x == "--attach" for x in options[::2]))
        # Permit the trailing newline from a text pipe. The sender applies
        # its UTF-8 byte limit to the actual message.
        text = sys.stdin.read(65538)
        if text.endswith("\n"):
            text = text[:-1]
        result = imessage_reply.reply(consumer, guid, text, options[1::2], send_imessage)
    print(_json(result))
    return int(any(message["status"] != "sent" for message in result["messages"]))


def _chats(consumer, args):
    if args == ["pending"]:
        return imessage_chats.pending(consumer)
    require(len(args) in (4, 5) and args[0] == "settle" and re.fullmatch("[1-9][0-9]{0,18}", args[2]))
    since = None
    if len(args) == 5:
        require(re.fullmatch("[1-9][0-9]{0,18}", args[4]))
        since = int(args[4])
    return imessage_chats.settle(consumer, args[1], int(args[2]), args[3], since)


def main(argv):
    try:
        require(3 <= len(argv) <= 10 and argv[0] == "--profile")
        profile = read_binding(argv[1])
        if argv[2:] == ["watch"]:
            watch(profile)
        elif argv[2] == "chats":
            print(_json(_chats(Intake(profile, Spool.hosted()), argv[3:])))
        elif argv[2] == "reply" and len(argv) >= 4:
            return _reply(Intake(profile, Spool.hosted()), argv[3], argv[4:])
        else:
            require(len(argv) == 4 and argv[2] == "read")
            event = Intake(profile, Spool.hosted()).read(argv[3])
            print(_json(event))
        return 0
    except UNAVAILABLE as error:
        code = getattr(error, "code", None)
        print(code if code in ("OPERATION_PAYLOAD_MISMATCH", "REPLY_ALREADY_RECORDED")
              else "Private reply unavailable", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
