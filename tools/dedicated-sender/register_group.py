#!/usr/bin/python3 -I
from __future__ import annotations

"""One-time private configuration by the Messages operator. No Messages access."""
import json
import os
import pwd
import stat
import sys
from pathlib import Path

# Installed beside the helper. A reviewed checkout has the helper one level up.
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE if HERE == Path("/Library/TheseusMessages") else HERE.parent))
from imessage_helper import GROUP_LIMIT, REGISTRY, approved, group_pairs, pending_change, state_lock
import imessage_spool as wire
from imessage_spool import Refused, publish, read_file, require


def register(state, alias, ask, display):
    info = state.lstat()
    group_pattern = getattr(wire, 'GROUP', None)
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid()
            and stat.S_IMODE(info.st_mode) == 0o700)
    require(group_pattern is not None and group_pattern.fullmatch(alias))
    raw = read_file(state / "approved-recipients", 65536, private=True)
    choices = approved(state, [v for v in raw.decode("utf-8").splitlines() if v])
    require(len(choices) >= 2)
    display("Private list. Choose exactly the two OTHER iMessage addresses used in the new chat.")
    for i, address in enumerate(choices, 1):
        display(f"{i}. {address}")
    indices = ask("Two list numbers separated by a space: ").split()
    require(len(indices) == 2 and len(set(indices)) == 2)
    require(all(x in {str(i) for i in range(1, len(choices) + 1)} for x in indices))
    chosen = [choices[int(x)-1] for x in indices]
    display(f"Approve only this pair for {alias}: " + " and ".join(chosen))
    require(ask("Type the group alias to confirm: ") == alias)
    with state_lock(state):
        require(approved(state, chosen) == chosen)
        groups = group_pairs(state)
        blocked, _ = pending_change(state)
        require(alias not in groups and alias not in blocked)
        groups[alias] = chosen
        require(len(json.dumps(groups, separators=(",", ":"))) <= GROUP_LIMIT)
        publish(state / REGISTRY, groups, replace=True, private=True)


def main():
    try:
        require(os.geteuid() != 0 and sys.stdin.isatty() and sys.stdout.isatty() and len(sys.argv) == 2)
        home = Path(pwd.getpwuid(os.geteuid()).pw_dir)
        register(home / ".theseus-messages", sys.argv[1], input, print)
    except (EOFError, OSError, Refused, ValueError, KeyboardInterrupt):
        print("Group registration did not complete. Check the private file before trying again.", file=sys.stderr)
        return 1
    print("Saved private group approval. No message was sent.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
