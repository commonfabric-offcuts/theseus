"""Opt-in dossier trials, separate from release speed evidence. See README.md beside this file."""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re
import select
import shutil
import subprocess
import sys
from time import monotonic

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
if __package__ in (None, ""):
    sys.path[:0] = [str(REPO), str(HERE.parent)]

from aim_next import host_work
from tools import release_check, release_speed
from dossier_speed_1908.fixture import HISTORY, OPEN_DOSSIERS, STRESS, TOGGLE_DOSSIERS, TOPICS
from dossier_speed_1908.stats import ROUTES, assess, check_reads, measure, spread
from dossier_speed_1908.support import HOST, digest, identity, require

PROBE = HERE / "probe.js"
FIXTURE = HERE / "fixture.py"
CHROME = HERE / "chrome.mjs"
FUNCTIONAL = (("reading", 390), ("boundary", 1280), ("middle", 390), ("middle", 1280),
              ("typing", 390), ("typing", 1280))


def header(stream, opening_count):
    deadline = monotonic() + 180
    data = bytearray()
    while b"\n" not in data:
        require(select.select([stream], [], [], max(0, deadline - monotonic()))[0], "fixture startup timed out")
        chunk = os.read(stream.fileno(), 8192)
        require(chunk and len(data) + len(chunk) <= 256 * 1024, "missing or oversized fixture header")
        data.extend(chunk)
    board = json.loads(data)
    require(re.fullmatch(r"http://127\.0\.0\.1:[1-9]\d{0,4}", board["origin"])
            and re.fullmatch("[0-9a-f]{20}", board["build"]) and list(board["boards"]) == TOPICS
            and all(len(b["roots"]) == len(set(b["roots"])) == opening_count for b in board["boards"].values())
            and board["stress"]["topic"] == STRESS and len(board["stress"]["roots"]) == TOGGLE_DOSSIERS,
            "wrong fixture origin, build, topics or scale")
    return board


def write(path, data):
    with path.open("x") as output:
        json.dump(data, output, indent=2, allow_nan=False)
        output.write("\n")


def check_toggles(states, paired, seed):
    roots, replies = seed["roots"], seed["replies"]
    expected = set(roots) | set(replies.values())
    require(len(roots) == TOGGLE_DOSSIERS and set(roots) == set(replies)
            and len(expected) == 2 * TOGGLE_DOSSIERS, "invalid mode-switch seed")
    require(len(states) == (3 if paired else 1)
            and [r["view"] for r in states[1:]] == (["chat", "cards"] if paired else [])
            and all(r["rendered"] == r["view"] and 0 <= r["drift_px"] <= 1 for r in states[1:]),
            "missing, mispainted or unstable switch")
    for row in states:
        # Sparse dossier pages retain separate runs even without eviction.
        # Only exact membership proves that the full short topic is present.
        require(row["pressure"] is None and 1 <= row["runs"] <= len(expected)
                and row["gaps"] == row["runs"] - 1, "invalid mode-switch window")
        require(row["seeded"] == row["loaded"] == row["painted"] == TOGGLE_DOSSIERS
                and len(row["loaded_ids"]) == len(expected) and set(row["loaded_ids"]) == expected,
                "partial mode-switch working set")
        drawn = row["drawn"]
        require(len(drawn) == len(roots) and {d["root"] for d in drawn} == set(roots)
                and all(d["heads"] == [d["root"]] and d["replies"] == [replies[d["root"]]] for d in drawn),
                "partial or misplaced mode-switch cards")


def run_arm(args, scratch, options, command, engine, history, mode, delays, stress, name, report, seen,
            exercise=None, width=1280):
    folder = args.out / name
    folder.mkdir()
    adapter = "real" if args.paired else "model"
    seed = "seed-" + exercise if exercise in ("middle", "boundary") else "seed"
    fixture = ["/usr/bin/python3", "-I", "-B", str(FIXTURE), str(scratch / "source"), str(scratch / seed),
               str(scratch / name), str(args.open_dossiers), str(history), str(args.limit), mode, adapter,
               exercise or "timed"]
    with subprocess.Popen(fixture, stdin=subprocess.PIPE, stdout=subprocess.PIPE, **options) as server:
        try:
            board = header(server.stdout, args.open_dossiers)
            config = dict(origin=board["origin"], boards=board["boards"], mode=mode, count=args.limit,
                          width=width, exercise=exercise,
                          paired=args.paired, delays=delays, stress=board["stress"] if stress else None)
            write(folder / "board.json", board)
            write(folder / "config.json", config)
            script = PROBE.read_text().strip() + "(" + json.dumps(config) + ");"
            url = board["origin"] + "/?topic=" + TOPICS[0]
            report["sessions_started"] += 1
            with (folder / "browser.json").open("xb") as out:
                viewport = [str(width)] if engine == "chromium" else []
                subprocess.run([*command, *viewport, url], input=script.encode(), stdout=out,
                               timeout=120, check=True, **options)
        finally:
            server.stdin.close()
            try:
                code = server.wait(timeout=10)
            except subprocess.TimeoutExpired:
                server.kill()
                server.wait()
                raise
        require(code == 0, "fixture did not shut down cleanly")
    raw = json.loads((folder / "browser.json").read_text())
    result = raw["report"]
    env = {key: result[key] for key in ("agent", "scale", "focused", "reduced")}
    env["build"] = board["build"]
    if engine == "webkit":
        locks = raw["locked"]
        require(len(locks) == result["clicks"] + 2 and all(type(v) is bool and v == locks[0] for v in locks)
                and raw["macos"] and raw["webkit"] and "AppleWebKit/" in env["agent"], "WebKit environment changed")
        env.update(locked=locks[0], macos=raw["macos"], webkit=raw["webkit"])
    else:
        require(raw["chrome"] and "Chrome/" in env["agent"], "missing Chrome version")
        env.update(chrome=raw["chrome"])
    require(report["environments"].setdefault(engine, env) == env, "engine changed between pairs")
    require(len(result["rows"]) == (1 if exercise else 2), "missing cold opening or trusted switch")
    measured = {}
    for route, topic, row in zip(ROUTES, TOPICS, result["rows"]):
        # Keep the worst observed displacement in the summary even when the
        # first threshold failure stops qualification. Raw traces stay on disk.
        if row["queued"]:
            peaks = report["peak_shift_px"].setdefault(str(width), {}).setdefault(topic, {})
            for q in row["queued"]:
                root = q["root"]
                peaks[root] = max(peaks.get(root, 0), q["peak"])
        measured[route] = measure(row, board, route, engine, result["timeOrigin"], mode, args.limit,
                                  args.paired, delays.get(topic, 0), seen, exercise, width)
        if not exercise:
            report["validated_openings"] += 1
    if stress:
        states = result["stress"]
        check_toggles(states, args.paired, board["stress"])
        report["stress"][name] = states
    write(folder / "measured.json", measured)
    return measured


def record_pair(report, data, group, phase, route, pair, budget):
    a, b = pair["a"][route], pair["b"][route]
    rounds = data[route]
    try:
        check_reads(a, b, budget)
    except ValueError as error:
        if budget is not None:
            raise
        # Two valid pre-Chat sessions can disagree. Fail qualification
        # but preserve both observations in the unchanged range.
        report["findings"].append([group, phase, route, len(rounds), str(error)])
    rounds.append(dict(a=a, b=b, order=list(pair)))


def series(args, scratch, commands, options, report, control):
    seen = set()
    if args.paired:
        for exercise, width in FUNCTIONAL:
            name = "functional-%s-%d" % (exercise, width)
            began = monotonic()
            report["functional"][name] = run_arm(
                args, scratch, options, commands["chromium"], "chromium", HISTORY, "chat", {}, False,
                name, report, seen, exercise, width)
            report["functional"][name]["minutes"] = (monotonic() - began) / 60
    for engine, command in commands.items():
        for history in (0, HISTORY):
            group = engine + "-" + str(history)
            block = report["groups"][group] = {"rounds": {}, "spread": {}, "checks": {}}

            def pairs(phase, modes, delays=None, stress=False):
                data = block["rounds"][phase] = {key: [] for key in ROUTES}
                for index in range(args.rounds):
                    pair = {}
                    for side in ("ab" if index % 2 == 0 else "ba"):
                        name = "%s-%s-%02d-%s" % (group, phase, index, side)
                        pair[side] = run_arm(args, scratch, options, command, engine, history, modes[side == "b"],
                                             delays if side == "b" and delays else {}, stress and side == "a",
                                             name, report, seen)
                    for route in ROUTES:
                        budget = control["groups"][group]["rounds"]["cards-control"][route] if args.paired else None
                        record_pair(report, data, group, phase, route, pair, budget)
                return data

            modes = ("cards", "chat") if args.paired else ("cards",)
            for mode in modes:
                controls = pairs(mode + "-control", (mode, mode), stress=not args.paired)
                block["spread"][mode] = {key: spread(controls[key]) for key in ROUTES}
            compare = pairs("compare", modes, stress=True) if args.paired else None
            for mode in modes:
                noise = block["spread"][mode]
                delays = {topic: 2.5 * max(noise[route].values()) for route, topic in zip(ROUTES, TOPICS)}
                block["checks"][mode] = {"requested_ms": delays}
                if not all(0 < delay <= 2500 for delay in delays.values()):
                    report["findings"].append([group, mode, "uncalibrated control"])
                    continue
                plants = pairs(mode + "-plant", (mode, mode), delays)
                for route in ROUTES:
                    result = assess(noise[route], plants[route], compare[route] if compare else None)
                    block["checks"][mode][route] = result
                    if not all(row["resolved"] for row in result.values()):
                        report["findings"].append([group, mode, route])


def arguments(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=REPO)
    parser.add_argument("--commit", required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--open-dossiers", type=int, default=OPEN_DOSSIERS, help="roots per opening topic only")
    parser.add_argument("--rounds", type=int, default=5)
    parser.add_argument("--limit", type=int, choices=(5, 7, 15, 30), default=7)
    parser.add_argument("--paired", action="store_true", help="require real Chat, its queue hook and both view modes")
    parser.add_argument("--control", type=Path, help="approved pre-Chat dossier-speed.json for the same scale")
    parser.add_argument("--scale-source", choices=("provisional", "proxy", "measured"))
    parser.add_argument("--sample-time")
    parser.add_argument("--inaccessible", type=int)
    args = parser.parse_args(argv)
    if args.scale_source is None:
        if args.sample_time is not None or args.inaccessible is not None:
            parser.error("Specify --scale-source for a new sample")
        if args.open_dossiers == OPEN_DOSSIERS:
            args.scale_source, args.sample_time, args.inaccessible = "proxy", "2026-12-27T20:01-08:00", 0
        else:
            args.scale_source = "provisional"
    if args.paired != bool(args.control):
        parser.error("Use --paired and --control together")
    if args.rounds < 5 or args.open_dossiers < 9 or not args.out.is_absolute():
        parser.error("Use at least five rounds, nine roots and a fresh absolute output directory")
    if args.sample_time and not re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?(Z|[+-]\d\d:\d\d)", args.sample_time):
        parser.error("Use a timestamp with a time zone")
    if args.scale_source != "provisional" and (not args.sample_time or args.inaccessible is None or args.inaccessible < 0):
        parser.error("Supply the sample time and number of inaccessible topics")
    return args


def main():
    args = arguments()
    started = monotonic()
    args.out.mkdir(mode=0o700, exist_ok=False)
    report = dict(commit=args.commit, count=args.limit, scale=args.open_dossiers, toggle_dossiers=TOGGLE_DOSSIERS,
                  source=args.scale_source,
                  sample_time=args.sample_time, inaccessible=args.inaccessible,
                  method="synthetic" if args.scale_source == "provisional" else "topic_dossier_counts counts.open",
                  adapter="real" if args.paired else "model", rounds=args.rounds, environments={}, groups={},
                  stress={}, findings=[], sessions_started=0, validated_openings=0, iphone="separate physical pair required",
                  scope="one-time qualification", functional={}, peak_shift_px={},
                  planned_functional=len(FUNCTIONAL) if args.paired else 0,
                  planned_timed_sessions=4 * args.rounds * (10 if args.paired else 4), planned_stress=4 * args.rounds,
                  planned_toggles=8 * args.rounds if args.paired else 0, result="incomplete")
    report["planned_sessions"] = report["planned_timed_sessions"] + report["planned_functional"]
    try:
        control = None
        if args.paired:
            control = json.loads(args.control.read_text())
            require(control["result"] == "modeled controls only" and control["adapter"] == "model"
                    and control["scale"] == args.open_dossiers and control.get("toggle_dossiers") == TOGGLE_DOSSIERS
                    and control["findings"] == [] and control["rounds"] >= 5
                    and control["validated_openings"] == 32 * control["rounds"], "incomplete or mismatched control")
            report["control"] = dict(commit=control["commit"], sha256=digest(args.control))
        files = [HOST, PROBE, FIXTURE, CHROME, Path(__file__), HERE / "stats.py",
                 HERE / "support.py", Path(release_speed.__file__), HERE.parent / "fixtures/scale_1250.py"]
        report["harness"] = {p.name: digest(p) for p in files}
        if control is not None:
            require(control["harness"] == report["harness"], "control measured with a different harness")
        chrome = [shutil.which("node"), str(CHROME), release_check.chrome_path(), release_check.playwright_path()]
        require(chrome[0], "missing node")
        with host_work.comparison(), host_work.test_environment() as (env, lease):
            with host_work.owned_scratch_directory(prefix="release-speed-", dir=args.out) as directory:
                scratch = Path(directory)
                env = dict(env, TMPDIR=directory, TMP=directory, TEMP=directory)
                (scratch / host_work.SPEED_SCRATCH).touch(mode=0o600, exist_ok=False)
                checkout = scratch / "source"
                report["archive"] = release_speed.archive(args.repo, args.commit, checkout, scratch / "source.tar")
                release_speed.stage_sqlite(scratch, checkout, checkout)
                report["assets"] = identity(checkout)
                host = scratch / "wkhost"
                with (args.out / "host.log").open("xb") as log:
                    options = dict(stderr=log, env=env, pass_fds=lease)
                    subprocess.run(["/usr/bin/xcrun", "swiftc", "-swift-version", "5", "-module-cache-path",
                                    str(scratch / "swift-cache"), str(HOST), "-o", str(host)],
                                   stdout=log, check=True, timeout=180, **options)
                    series(args, scratch, {"chromium": chrome, "webkit": [str(host)]}, options, report, control)
                require(report["assets"] == identity(checkout), "startup archive changed")
        report["scratch_removed"] = not scratch.exists()
        require(report["scratch_removed"], "incomplete scratch teardown")
        require(report["harness"] == {p.name: digest(p) for p in files}, "harness changed")
        require(report["validated_openings"] == report["planned_timed_sessions"] * 2
                and len(report["functional"]) == report["planned_functional"]
                and report["sessions_started"] == report["planned_sessions"]
                and len(report["stress"]) == report["planned_stress"], "missing measurements")
        report["result"] = "finding" if report["findings"] else (
            "desktop comparison only" if args.paired else "modeled controls only")
        return int(bool(report["findings"]))
    finally:
        report["minutes"] = (monotonic() - started) / 60
        write(args.out / "dossier-speed.json", report)
        print("%s, %d sessions started, %d timed openings, %d functional cases, %.3f minutes" %
              (report["result"], report["sessions_started"], report["validated_openings"],
               len(report["functional"]), report["minutes"]))


if __name__ == "__main__":
    raise SystemExit(main())
