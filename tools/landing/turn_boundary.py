"""Wait for the hosted turns that a restarting landing needs to preserve."""
from __future__ import annotations

import json
import select
import time


def open_turns(watched, landing_seat):
    watched.seek(0)
    turns = {}
    legacy = 0
    thread = ""
    for line in watched:
        try:
            event = json.loads(line) if line.startswith("{") else None
        except ValueError:
            continue
        if not isinstance(event, dict):
            continue
        thread_id, turn_id = event.get("thread"), event.get("turn")
        identified = all(isinstance(value, str) and value for value in (thread_id, turn_id))
        thread = thread_id or thread
        if event.get("event") == "host_dispatch" and event.get("mode") == "start" and event.get("outcome") == "handed":
            actor = event.get("actor_id")
            if identified and isinstance(actor, str) and actor:
                # Core considers the previous turn on this thread lost when
                # it hands a new start, even if the old end never arrived.
                turns[thread_id] = (turn_id, actor)
            else:
                # Older runner logs have no seat or turn on dispatch.
                legacy += 1
        elif event.get("event") == "host_turn_end":
            current = turns.get(thread_id) if identified else None
            if current is not None and current[0] == turn_id:
                del turns[thread_id]
            elif legacy:
                legacy -= 1
    return legacy + sum(actor != landing_seat for _, actor in turns.values()), thread


def wait_boundary(instance, landing_seat, limit=120.0):
    runs = (path for path in instance.glob("run-runner-*") if path.name.rsplit("-", 1)[1].isdigit())
    latest = max(runs, key=lambda path: int(path.name.rsplit("-", 1)[1]), default=None)
    if latest is None:
        raise RuntimeError("No hosted runner log for the landing boundary.")
    started = time.monotonic()
    with (latest / "stdout.log").open() as watched:
        queue = select.kqueue()
        try:
            queue.control([select.kevent(watched, filter=select.KQ_FILTER_VNODE,
                                         flags=select.KQ_EV_ADD | select.KQ_EV_CLEAR,
                                         fflags=select.KQ_NOTE_WRITE)], 0)
            while True:
                turns, detail = open_turns(watched, landing_seat)
                print("BOUNDARY", turns, detail, flush=True)
                if turns == 0:
                    return
                remaining = limit - (time.monotonic() - started)
                if remaining <= 0:
                    print("NO BOUNDARY within", limit, "s:", turns,
                          "turns open; the deploy stops the runner mid-turn and those turns are redone", flush=True)
                    return
                queue.control(None, 1, min(10, remaining))
        finally:
            queue.close()
