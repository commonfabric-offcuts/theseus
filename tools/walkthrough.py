"""Run a single walkthrough from the root of the release under test."""
from __future__ import annotations

import argparse
from contextlib import redirect_stderr
import json
import math
import os
from pathlib import Path
import re
import secrets
import signal
import subprocess
import sys
from threading import Thread
import time
import traceback

if __name__ == "__main__":
    # Use the release's Core and web files with the same probe on both sides.
    sys.path.insert(0, str(Path.cwd()))
    import tools
    tools.__path__.insert(0, str(Path(__file__).resolve().parent))

from aim_next.server import create_server
from aim_next.live import LiveFeed
from tools.walkthrough_fixture import SCRATCH, Incomplete, fixture, require
from tools.walkthrough_metrics import capture, ms, ranked
from tools.walkthrough_load import traffic

MOVES = ("open_folder", "reopen_folder", "star", "star_here", "thumb", "reply", "typing", "send", "fold",
         "for_you", "answer", "star_elsewhere", "agents", "knowledge")
FRAMES = ("blank", "stale_old_view", "immediate_draw")
TIMES = ("first_frame_ms", "first_card_ms", "sample_ms", "settled_ms")


def numeric(value):
    require(type(value) in (float, int) and 0 <= value < 1e7 and math.isfinite(value))
    return round(value, 3)


def combine(browser, server, topics, digest):
    """Export measurements from an allowlist. No caller-supplied strings."""
    switches = ["switch_" + str(i) for i in range(len(topics))]
    names = (switches + ["return_from_switches"] if topics else []) + list(MOVES)
    require([m["name"] for m in browser["moves"]] == names)
    moves = []
    for index, (raw, name) in enumerate(zip(browser["moves"], names)):
        require(raw["frame"] in FRAMES and raw["first_card_ms"] <= raw["settled_ms"])
        row = dict(move=name, frame=raw["frame"], **{k: numeric(raw[k]) for k in TIMES})
        if index < len(topics):
            sample = topics[index]
            slots, covers = raw["slots"], raw["covers"]
            require((slots or covers) and all(type(i) is int and 0 <= i < sample["count"] for i in slots + covers))
            departed = numeric(raw["departed_count"])
            digest.update(json.dumps([sorted(slots), sorted(covers), departed]).encode())
            row.update(messages=sample["count"], visible_count=len(slots), cover_count=len(covers),
                       cover_first_count=numeric(raw["cover_first_count"]), departed_count=departed,
                       linked_count=sum(sample["cards"][i] in sample["linked"] for i in slots))
        if name == "typing":
            row["typing_ms"] = numeric(raw["typing_ms"])
            require(row["typing_ms"] >= 12000)
        moves.append(row)
    if len(topics) > 1:
        if not any(r.get("linked_count", 0) for r in moves):
            raise Incomplete("missing_linked", [r["visible_count"] for r in moves[:len(topics)]])
        require(any(r.get("visible_count") and not topics[i]["linked"] for i, r in enumerate(moves)))
    reads = []
    for seq, request in enumerate(browser["requests"], 1):
        require(request["seq"] == seq)
        start, end = numeric(request["start"]), numeric(request["end"])
        move = next((name for name, m in zip(names, browser["moves"]) if m["start"] <= start <= m["stop"]), "setup")
        record = server.get(seq)
        if record is None and not request["status"]:
            continue  # Aborted locally before reaching Core.
        if record is None:
            raise Incomplete("unmatched_request", [seq, request["status"]])
        reads.append(dict(move=move, **record, start_ms=start, finish_ms=end, elapsed_ms=numeric(end - start),
                          failed_count=int(request["status"] not in (0, 200) or bool(request.get("bodyFailed"))
                                           or bool(record.get("refused_count"))),
                          aborted_count=int(not request["status"])))
    require(sum(r["move"] == "typing" and r["name"] == "draft.save" and not r["failed_count"]
                and not r["aborted_count"] for r in reads) >= 2)
    require(any(r["sql_count"] > 0 for r in reads))
    return dict(moves=moves, requests=reads, ranked=ranked(reads), aborted_count=sum(not r["status"] for r in browser["requests"]))


def run_browser(path, plan):
    env = {k: os.environ[k] for k in ("PATH", "AIM_CHROME", "AIM_PLAYWRIGHT_CORE")}
    env.update({k: str(path.parent) for k in ("HOME", "TMPDIR", "TMP", "TEMP")})
    chrome = Path(env["AIM_CHROME"])
    require(chrome.is_absolute())
    chrome = chrome.resolve(strict=True)
    require(str(chrome).endswith("/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing")
            and chrome.is_file() and os.access(chrome, os.X_OK))
    env["AIM_CHROME"] = str(chrome)
    plan = dict(plan, topics=[{"topic": t["topic"], "cards": t["cards"]} for t in plan["topics"]])
    # A lane interruption must not signal Chrome or remove the browser's
    # profile while it is still running. Let the driver's finally close it.
    with subprocess.Popen(["node", Path(__file__).with_name("walkthrough_browser.mjs")],
                          env=env, text=True, start_new_session=True, stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as proc:
        try:
            output, _ = proc.communicate(json.dumps(plan))
        except KeyboardInterrupt:
            proc.communicate()
            raise
    result = json.loads(output)
    if proc.returncode:
        phase = result.get("failed", "")
        flags = result.get("diagnostics") or []
        if re.fullmatch("[a-z_0-9]{1,40}", phase) and all(type(x) in (bool, int) for x in flags):
            raise Incomplete(phase, flags)
        raise ValueError("Incomplete browser run")
    return result


def run(real=False, *, writes=False, pruned=False):
    require(not (writes and pruned))
    receipt = {}
    with fixture(real, pruned=pruned, receipt=receipt) as (path, factory, plan, digest):
        http = create_server(factory, plan["instance"], plan["actor"], Path.cwd() / "web",
                             token=secrets.token_urlsafe(32))
        plan["origin"] = http.origin
        with http, capture(http, path) as rows:
            http.live_feed = LiveFeed(path, actor=plan["actor"])
            worker = Thread(target=http.serve_forever, daemon=True)
            worker.start()
            clock = time.process_time_ns()
            try:
                with traffic(factory, writes) as load:
                    browser = run_browser(path, plan)
            finally:
                http.shutdown()
                worker.join()
            cpu = ms(time.process_time_ns() - clock)
        report = combine(browser, rows, plan["topics"], digest)
        report.update(load, server_cpu_ms=round(cpu - load.get("writer_cpu_ms", 0), 3))
        if pruned:
            report["pruned_count"] = plan["pruned_count"]
        if real:
            report["fixture"] = {key: numeric(receipt[key]) for key in
                                 ("clone_ms", "uncached_hash_ms", "media_clone_ms")}
            # Only the local comparator sees this digest. Never put it in a report.
            baseline = SCRATCH.parent / "walkthrough.signature"
            if not baseline.exists():
                require(not writes and not pruned)
                with baseline.open("xb") as stream:
                    stream.write(digest.digest())
            require(baseline.is_file() and not baseline.is_symlink() and baseline.read_bytes() == digest.digest())
    require(not path.parent.exists())
    return report


def interrupt(*_):
    raise KeyboardInterrupt


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rehearsal", action="store_true", help="use the fixed, closed SSD seed under lane admission")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--pruned", action="store_true", help="rebuild a disposable copy without closed topics")
    mode.add_argument("--writes", action="store_true", help="run two synthetic draft writers against this copy")
    args = parser.parse_args()
    if args.pruned and not args.rehearsal:
        parser.error("--pruned requires --rehearsal")
    os.umask(0o077)
    os.nice(10)
    signal.signal(signal.SIGTERM, interrupt)
    signal.signal(signal.SIGHUP, interrupt)
    if args.rehearsal:
        try:
            with open(os.devnull, "w") as discard, redirect_stderr(discard):
                report = run(True, writes=args.writes, pruned=args.pruned)
        except Incomplete as exc:
            print("Incomplete", *exc.args, file=sys.stderr)
            raise SystemExit(1) from None
        except Exception as exc:
            lines = [frame.lineno for frame in traceback.extract_tb(exc.__traceback__)
                     if Path(frame.filename).name.startswith("walkthrough")]
            print("Walkthrough failed", type(exc).__name__, lines, file=sys.stderr)
            raise SystemExit(1) from None
    else:
        report = run(writes=args.writes)
    print(json.dumps(report, indent=2, allow_nan=False))
