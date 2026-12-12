"""Wait for the hosted turns that a restarting landing needs to preserve."""
from __future__ import annotations

import json
import select
import time
from contextlib import ExitStack


def open_turns(watched, landing_seat):
    watched.seek(0)
    turns = {}
    closed = set()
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
        identity = (thread_id, turn_id)
        identified = all(isinstance(value, str) and value for value in identity)
        thread = thread_id or thread
        kind, mode = event.get("event"), event.get("mode")
        if kind == "host_dispatch" and event.get("outcome") == "handed" and mode in ("start", "steer"):
            actor = event.get("actor_id")
            if not identified or not isinstance(actor, str) or not actor:
                # Older runner logs have no seat or turn on dispatch.
                if mode == "start":
                    legacy += 1
                continue
            # A recovered turn may first appear as a steer. A late answer
            # naming a turn already closed cannot replace the current turn.
            already_closed = identity in closed
            if mode == "steer" and already_closed:
                continue
            previous = turns.get(thread_id)
            if previous is not None and previous[0] != turn_id:
                # Core ends the previous turn as lost when it hands a new one.
                closed.add((thread_id, previous[0]))
            if already_closed:
                # An end can arrive before its start was acknowledged. The
                # newer start still supersedes its predecessor on the thread.
                turns.pop(thread_id, None)
            else:
                turns[thread_id] = (turn_id, actor)
        elif kind == "host_turn_end":
            if identified:
                closed.add(identity)
            current = turns.get(thread_id) if identified else None
            if current is not None and current[0] == turn_id:
                del turns[thread_id]
            elif legacy:
                legacy -= 1
    return legacy + sum(actor != landing_seat for _, actor in turns.values()), thread


def boundary_log(instance):
    runs = (path for path in instance.glob("run-runner-*") if path.name.rsplit("-", 1)[1].isdigit())
    latest = max(runs, key=lambda path: int(path.name.rsplit("-", 1)[1]), default=None)
    if latest is None:
        raise FileNotFoundError("No hosted runner log for the landing boundary.")
    return latest / "stdout.log"


def check_boundary_log(instance):
    # Deploy needs this same log to verify a clean stop. Check its readability
    # while a group can still refuse before merge.
    with boundary_log(instance).open() as watched:
        for _ in watched:
            pass


def wait_boundary(instance, landing_seat, limit=15.0):
    deadline = time.monotonic() + limit
    with boundary_log(instance).open() as watched, ExitStack() as resources:
        try:
            queue = select.kqueue()
            resources.callback(queue.close)
            queue.control([select.kevent(watched, filter=select.KQ_FILTER_VNODE,
                                         flags=select.KQ_EV_ADD | select.KQ_EV_CLEAR,
                                         fflags=select.KQ_NOTE_WRITE)], 0)
        except OSError as error:
            print("BOUNDARY watch unavailable, polling:", error, flush=True)
            queue = None
        while True:
            turns, detail = open_turns(watched, landing_seat)
            print("BOUNDARY", turns, detail, flush=True)
            if turns == 0:
                return
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                print("NO BOUNDARY within", limit, "s:", turns,
                      "turns open; the deploy stops the runner mid-turn and those turns are redone", flush=True)
                return
            if queue is None:
                time.sleep(min(5, remaining))
            else:
                try:
                    queue.control(None, 1, min(5, remaining))
                except OSError as error:
                    print("BOUNDARY watch lost, polling:", error, flush=True)
                    queue = None
