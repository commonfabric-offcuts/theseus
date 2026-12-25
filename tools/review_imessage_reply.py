from __future__ import annotations

"""Operator-pinned assistant tool. Its sole input is a private wake ID."""

from pathlib import Path
import sys

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from aim_next.imessage_intake import Intake, require
from aim_next.profile import read_binding
from aim_next.reminder_proposals import review
from tools.imessage_replies import UNAVAILABLE
from tools.imessage_reply_spool import Spool


def main(argv):
    try:
        require(len(argv) == 3 and argv[0] == "--profile")
        result = review(Intake(read_binding(argv[1]), Spool.hosted()), argv[2])
        print(result["proposal_id"])
        return 0
    except UNAVAILABLE:
        print("Private reminder review unavailable", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
