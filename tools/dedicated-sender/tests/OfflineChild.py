from __future__ import annotations

"""One pre-seeded temporary request, using the same child I/O as production."""
from pathlib import Path
import os
import stat
import sys

assert sys.flags.no_site and sys.flags.isolated and sys.dont_write_bytecode
assert all(stat.S_ISFIFO(os.fstat(fd).st_mode) for fd in (0, 1))
root = Path(sys.argv[1]).resolve(strict=True)
assert root.name.startswith("sender-fixture-")
assert (root / "offline-only").read_bytes() == b"offline"
sys.path[:0] = [str(Path(__file__).resolve().parents[1]), sys.argv[2]]
import imessage_bridge as bridge

# The real long-lived loop must stop on parent EOF after one round.
bridge.serve(root, root / "private", sys.stdin.buffer, sys.stdout.buffer,
             outbox=root / "local.theseus.imessage.outbox")
