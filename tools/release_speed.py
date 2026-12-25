from __future__ import annotations

"""Measure exact release trees with a paired Chrome for Testing fixture (455)."""

import argparse
from functools import partial
from hashlib import sha256
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
from tempfile import TemporaryDirectory, mkdtemp
from time import monotonic, sleep

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from aim_next import host_work, speed_checks
from tools import checks as outcome_checks, release_check, release_speed_seed

HARNESS = Path(__file__).resolve().parents[1]
NATIVE = HARNESS / "tools/release_speed_native.mjs"
FIXTURE = HARNESS / "tools/release_speed_fixture.py"
RUNTIME_TREES = ("aim_next", "web", "tools")
HARNESS_FILES = (NATIVE, HARNESS / "tools/release_speed_probe.mjs", FIXTURE,
                 HARNESS / "tests/fixtures/scale_history.py", HARNESS / "tests/fixtures/scale_1250.py")
RECIPE_FILES = (*HARNESS_FILES, Path(__file__), Path(release_speed_seed.__file__), Path(speed_checks.__file__))
DEFAULT_LOAD_CEILING = 15
DEFAULT_LOAD_WAIT_SECONDS = 20 * 60
LOAD_POLL_SECONDS = 5


class SeedUnavailable(ValueError):
    """An optional seed could not serve this comparison."""


def elapsed_ms(started):
    return round((monotonic() - started) * 1000)


def host_load():
    try:
        loads = list(os.getloadavg())
    except (AttributeError, NotImplementedError, OSError, TypeError, ValueError):
        return None
    if len(loads) != 3 or any(type(value) not in (int, float) or not 0 <= value < math.inf for value in loads):
        return None
    return loads


def wait_for_calm_load(load, ceiling, wait_seconds):
    started = monotonic()
    waited = 0
    status = "unavailable"
    if load is not None:
        while load[0] > ceiling and waited < wait_seconds:
            sleep(min(LOAD_POLL_SECONDS, wait_seconds - waited))
            sample = host_load()
            waited = monotonic() - started
            # A missed poll cannot clear a known hot load or end its wait early.
            if sample is not None:
                load = sample
        status = "settled" if load[0] <= ceiling and waited <= wait_seconds else "timed-out"
    return {"status": status, "ceiling": ceiling, "budget_seconds": wait_seconds,
            "waited_ms": round(waited * 1000), "last_load": load}


def seed_fixture(checkout, board, source=None, *, env=None, lease=()):
    command = ["/usr/bin/python3", "-B", str(FIXTURE), str(checkout), str(board), "--seed-only", "--routine"]
    if source is not None:
        command.extend(["--copy-from", str(source)])
    result = subprocess.run(command, capture_output=True, text=True, timeout=600, env=env, pass_fds=lease)
    if result.returncode:
        raise ValueError("The speed fixture could not be prepared: %s" % result.stderr.strip()[-1200:])


def prepare_seeds(seeds, browser, live, next_, archives, *, base, candidate, recipe,
                  reuse, qualify=False, retain=True, seed_board=None):
    seed_board = seed_fixture if seed_board is None else seed_board
    browser.mkdir()
    keys = {"base": {"commit": base, "archive": archives["live"], "recipe": recipe},
            "candidate": {"commit": candidate, "archive": archives["candidate"], "recipe": recipe}}
    actions = {}
    for side, checkout in (("base", live), ("candidate", next_)):
        board = browser / (side + "-fixture")
        started = monotonic()
        bundle = (seeds.latest if reuse and side == "base" else
                  seeds.candidate if qualify and side == "candidate" else None)
        miss = None
        if bundle is not None:
            try:
                with TemporaryDirectory(prefix="read-", dir=browser) as directory:
                    seeded = seeds.unpack(bundle, Path(directory), keys[side])
                    seed_board(checkout, board, Path(directory))
                copied = elapsed_ms(started)
                actions[side] = {"action": "copied", "ms": copied, "original_seed_ms": seeded}
                continue
            except (OSError, ValueError, KeyError, TypeError, tarfile.TarError, subprocess.SubprocessError) as error:
                if qualify:
                    raise SeedUnavailable(str(error)) from error
                miss = str(error)
                if board.exists():
                    shutil.rmtree(board)
        started = monotonic()
        seed_board(checkout, board)
        actions[side] = {"action": "seeded", "ms": elapsed_ms(started)}
        if miss is not None:
            actions[side]["cache_miss"] = miss
        if side == "candidate" and retain:
            capture = monotonic()
            try:
                seeds.save(board, keys[side], actions[side]["ms"])
                actions[side]["capture_ms"] = elapsed_ms(capture)
            except (OSError, ValueError, tarfile.TarError) as error:
                actions[side]["capture_error"] = str(error)
    return {"boards": actions, "candidate_key": keys["candidate"]}


def sample_values(sample):
    cold, switch, jump, reader, link = (sample[k] for k in ("cold", "switchedOpen", "jump", "reader", "link"))
    opening = next((r["started"] for r in link["reads"]
                    if r["name"] == "topic_opening" and r["args"].get("topic_id") == link["topic"]), None)
    if opening is None:
        raise ValueError("The authored link did not take the canonical topic opening path")
    values = (
        cold["first_card_ms"] - cold["burst_ms"], switch["first_card_ms"] - switch["burst_ms"],
        max(0, cold["ready_ms"] - cold["first_card_ms"]), sample["coldStars"], sample["switchStars"],
        jump["ms"], sum(r["name"] == "topic_messages" and r["args"].get("dossier_id") is not None for r in jump["reads"]),
        reader["ms"], max(0, sample["delayed"]["ms"] - reader["ms"]), link["ms"],
        sum(r["name"] == "topic" and r["args"].get("topic_id") == link["topic"] and r["started"] < opening for r in link["reads"]),
    )
    if len(values) != len(speed_checks.METRICS) or any(not math.isfinite(value) or value < 0 for value in values):
        raise ValueError("The speed run did not produce every measure")
    return tuple(round(value) for value in values)


def _finite_mark(value):
    return type(value) in (int, float) and math.isfinite(value) and value >= 0


def window_speed_values(sample):
    window = sample["windowSpeed"]
    control, opened, outcome = window["noWindows"], window["withWindows"], window["outcome"]
    if type(opened.get("commit")) is not int or opened["commit"] < 2 or not isinstance(opened.get("views"), list):
        raise ValueError("The window speed run did not observe a live commit")
    control_times = [control["opening"].get(name) for name in ("firstCard", "ready")]
    if not all(_finite_mark(value) for value in control_times):
        raise ValueError("The window speed run did not measure the zero-window control")
    opening = opened["opening"]
    endpoints = [opening.get("firstCard"), opening.get("ready")]
    reads = opening.get("windowReads")
    if (not isinstance(reads, list)
            or not all(_finite_mark(value) for value in [*endpoints, opening.get("burst"), opening.get("restoreStart")])
            or any(not isinstance(read, dict) or not _finite_mark(read.get("started"))
                   or (read.get("finished") is not None
                       and (not _finite_mark(read.get("finished")) or read["finished"] < read["started"]))
                   for read in reads)):
        raise ValueError("The window speed run did not complete its opening trace")
    read_ends = [read["finished"] for read in reads if read.get("finished") is not None]
    outcome_marks = [outcome.get(name) for name in (
        "titlePainted", "cardsAttached", "navigationShown", "firstCard", "ready", "burst", "afterReads")]
    outcome_reads = outcome.get("reads")
    if (not all(_finite_mark(value) for value in outcome_marks)
            or not isinstance(outcome_reads, list) or not outcome_reads
            or any(not isinstance(read, dict) or not _finite_mark(read.get("started"))
                   or not _finite_mark(read.get("finished")) or read["finished"] < read["started"]
                   for read in outcome_reads)):
        raise ValueError("The window speed run did not complete its cold-outcome trace")

    # Use the page work after the opening reads, as the cold-card check does.
    # Reads that finish after an endpoint cannot contribute to it.
    page_work = []
    for endpoint in endpoints:
        window_end = max((end for end in read_ends if end <= endpoint), default=0)
        page_work.append(max(0, endpoint - max(opening["burst"], window_end)))
    values = (
        *page_work,
        outcome["firstCard"],
        len(opened["views"]),
    )
    if not all(_finite_mark(value) for value in values):
        raise ValueError("The speed run did not produce every window measure")
    return tuple(round(value) for value in values)


def steps(report):
    if report.get("repetitions") != speed_checks.REPEATS or not report.get("version"):
        raise ValueError("The speed report did not complete its fixed comparison")
    fixture = report["fixture"]
    if "agent_activity" in fixture or "set_aside_dossiers" in fixture:
        raise ValueError("The landing speed report used the dedicated agent fixture")
    required = dict(messages=30000, dossiers=7085, notebooks=14800, topics=181, stars=890, notebook_stars=2752)
    if (any(fixture.get(key, 0) < expected for key, expected in required.items())
            or (fixture.get("large_messages"), fixture.get("medium_messages")) != (6235, 1458)):
        raise ValueError("The speed report used an undersized fixture")
    measured = {}
    for side in ("base", "candidate"):
        values = [sample_values(sample) + window_speed_values(sample) for sample in report[side]]
        if len(values) != speed_checks.REPEATS:
            raise ValueError("The %s speed samples are incomplete" % side)
        measured[side] = {"name": speed_checks.STEP, "passed": True,
                          "series": {source: list(samples) for source, samples in zip(speed_checks.SOURCES, zip(*values))}}
    return measured


def archive(repo, commit, destination, tarball):
    if not re.fullmatch("[0-9a-f]{40}", commit):
        raise ValueError("Speed compares two full commit ids")
    destination.mkdir()
    with tarball.open("wb") as out:
        subprocess.run(["git", "-C", str(repo), "archive", commit, *RUNTIME_TREES], stdout=out, check=True)
    fingerprint = sha256()
    # Git's tar headers carry commit-specific times and the commit ID. The
    # comparison uses the paths, modes, link targets and bytes the fixture reads.
    with tarfile.open(tarball, "r") as snapshot:
        for member in snapshot:
            fingerprint.update(json.dumps([member.name, member.type.decode("ascii"), member.mode,
                                           member.linkname, member.size]).encode("ascii") + b"\0")
            if member.isfile():
                with snapshot.extractfile(member) as source:
                    for block in iter(lambda: source.read(64 * 1024), b""):
                        fingerprint.update(block)
    subprocess.run(["/usr/bin/tar", "-xf", str(tarball), "-C", str(destination)], check=True)
    return fingerprint.hexdigest()


@host_work.comparison()
def measure(repo, base, candidate, evidence, *, chrome=None, playwright=None, node=None, instance=None, prepare=None):
    """Keep readings and traces. An optional plan stages pristine seeds before Chrome opens them."""
    chrome = release_check.chrome_path(chrome)
    playwright = release_check.playwright_path(playwright)
    node = node or shutil.which("node")
    if not node:
        raise ValueError("The speed check needs the release check's Node executable")
    evidence.mkdir(parents=True, exist_ok=True)
    started = release_check.now()
    started_clock = monotonic()
    with host_work.test_environment(instance=instance) as (test_env, lease):
        scratch = Path(mkdtemp(prefix="release-speed-", dir=test_env["TMPDIR"]))
        test_env["AIM_SPEED_TEMP_LEASE"] = str(lease[0])
        cleanup = True
        try:
            (scratch / host_work.SPEED_SCRATCH).touch(mode=0o600, exist_ok=False)
            live, next_ = scratch / "live", scratch / "candidate"
            archives = {"live": archive(repo, base, live, scratch / "live.tar"),
                        "candidate": archive(repo, candidate, next_, scratch / "candidate.tar")}
            harness = sha256(b"".join(path.read_bytes() for path in HARNESS_FILES)).hexdigest()
            browser_evidence = scratch / "browser"
            receipt = browser_evidence / "speed.json"
            # Preparation and the browser hold the same owned-temp lease.
            seed_board = partial(seed_fixture, env=test_env, lease=lease)
            seeded = prepare(browser_evidence, live, next_, archives, seed_board=seed_board) if prepare is not None else None
            try:
                with (evidence / "browser.log").open("w") as log:
                    cleanup = False
                    run = subprocess.run([node, str(NATIVE), chrome, playwright, str(browser_evidence), str(live), str(next_)],
                                         stdout=log, stderr=subprocess.STDOUT, timeout=600, env=test_env, pass_fds=lease)
            except (FileNotFoundError, PermissionError):
                # There is no native runner when opening its log or starting
                # its executable fails.
                cleanup = True
                raise
            finally:
                # An interrupted runner can leave a fixture seeding. Its
                # inherited lease defers removal until a later temp sweep.
                cleanup = cleanup or (browser_evidence / "closed").is_file()
                if receipt.is_file():
                    shutil.copyfile(receipt, evidence / "speed.json")
            if run.returncode:
                raise ValueError("The speed browser check failed. Read %s." % (evidence / "browser.log"))
            report = json.loads(receipt.read_text())
        finally:
            if cleanup:
                host_work.remove_owned_scratch(scratch)
    measured = steps(report)
    tools = {"release-speed": harness, "speed-chrome": report["version"],
             "speed-node": subprocess.check_output([node, "--version"], text=True).strip(),
             "speed-playwright": json.loads((Path(playwright) / "package.json").read_text())["version"]}
    if seeded is not None:
        seeded["pair_ms"] = elapsed_ms(started_clock)
    return {"commit": candidate, "started_at": started, "finished_at": release_check.now(),
            "tools": tools, "archives": archives, "steps": [measured["candidate"]],
            "base": {"commit": base, "tools": tools, "steps": [measured["base"]]},
            **({"speed_seed": seeded, "fixture": report["fixture"]} if seeded is not None else {})}


def runtime_trees(repo, commit):
    if not re.fullmatch(r"[0-9a-f]{40}", commit):
        raise ValueError("Speed compares two full commit ids")
    output = subprocess.check_output(["git", "-C", str(repo), "ls-tree", "-z", commit, "--", *RUNTIME_TREES])
    trees = {}
    for row in output.decode("ascii").split("\0"):
        if row:
            value, name = row.split("\t")
            mode, kind, oid = value.split(" ")
            if mode != "040000" or kind != "tree" or not re.fullmatch(r"[0-9a-f]{40}", oid):
                raise ValueError("The speed comparison needs the application, web and tools trees")
            trees[name] = oid
    if set(trees) != set(RUNTIME_TREES):
        raise ValueError("The speed comparison needs the application, web and tools trees")
    return trees


def measure_with_load(repo, base, candidate, evidence, load_samples, **options):
    if "before" not in load_samples:
        load_samples["before"] = host_load()
    try:
        return measure(repo, base, candidate, evidence, **options)
    finally:
        load_samples["after"] = host_load()


def _paired_series(pair, base, candidate, checks):
    live = pair["base"]
    if (pair["commit"] != candidate or live["commit"] != base or not pair["tools"]
            or live["tools"] != pair["tools"]):
        raise ValueError("The speed pair does not name the exact commits and tools")
    archives = pair["archives"]
    if set(archives) != {"live", "candidate"} or not all(
            isinstance(digest, str) and re.fullmatch(r"[0-9a-f]{64}", digest) for digest in archives.values()):
        raise ValueError("The speed pair does not identify the two measured archives")
    current, = pair["steps"]
    baseline, = live["steps"]
    if any(step["name"] != speed_checks.STEP or not step.get("passed") for step in (current, baseline)):
        raise ValueError("The speed pair did not finish both comparisons")
    current, baseline = current["series"], baseline["series"]
    for check in checks:
        source, repeats = check["source"], check.get("repeats") or 1
        if not all(speed_checks.complete_runs(side.get(source), repeats) for side in (baseline, current)):
            raise ValueError("The speed pair did not finish %s" % check["name"])
    return baseline, current


def _gate_step(summary, gate, replay=None):
    step, = summary["steps"]
    decision = {"speed_gate": gate}
    if replay is not None:
        step_replayed, = replay["steps"]
        decision["replay"] = step_replayed["series"]
    return dict(summary, steps=[dict(step, **decision)])


def seed_equivalence(fresh, copied):
    if any(fresh[key] != copied[key] for key in ("tools", "archives", "fixture")):
        raise SeedUnavailable("The copied comparison used different tools, archived trees or fixture shape")
    checks = speed_checks.definitions()
    original = _paired_series(fresh, fresh["base"]["commit"], fresh["commit"], checks)
    repeated = _paired_series(copied, fresh["base"]["commit"], fresh["commit"], checks)
    outside_floor = {}
    for side, fresh_series, copied_series in zip(("base", "candidate"), original, repeated):
        for check in checks:
            source = check["source"]
            if check["unit"] != "ms":
                continue
            baseline, reading = fresh_series[source], copied_series[source]
            if (speed_checks.timing_trips(check, baseline, reading)
                    or speed_checks.timing_trips(dict(check, better="higher"), baseline, reading)):
                outside_floor[side + "/" + source] = {"fresh": baseline, "copied": reading}
    return outside_floor


def confirm(repo, base, candidate, evidence, checks, *, instance=None, seeds=None,
            load_ceiling=DEFAULT_LOAD_CEILING, load_wait_seconds=DEFAULT_LOAD_WAIT_SECONDS, host_load_evidence=None):
    """Compare once, and replay the exact pair at most once for timing confirmation."""
    started = monotonic()
    options = {}
    if seeds is not None:
        recipe = sha256(b"".join(sha256(path.read_bytes()).digest() for path in RECIPE_FILES)).hexdigest()
        proof = {"recipe": recipe}
        qualified = seeds.proof() == proof
        prepare = partial(prepare_seeds, seeds, base=base, candidate=candidate, recipe=recipe)
        options = {"prepare": partial(prepare, reuse=qualified)}
    trees = {"live": runtime_trees(repo, base), "candidate": runtime_trees(repo, candidate)}
    loads = host_load_evidence if host_load_evidence is not None else {}
    before = host_load()
    if before is not None and before[0] > load_ceiling:
        wait = wait_for_calm_load(before, load_ceiling, load_wait_seconds)
        loads["initial_wait"] = {**wait, "starting_load": before}
        if wait["status"] != "settled":
            raise ValueError("the host did not settle before the initial timing measurement")
        before = wait["last_load"]
    loads["initial"] = {"before": before}
    first = measure_with_load(repo, base, candidate, evidence, loads["initial"], instance=instance, **options)
    baseline, current = _paired_series(first, base, candidate, checks)
    archives = first["archives"]
    matching = trees["live"] == trees["candidate"] and archives["live"] == archives["candidate"]
    replay = None
    relative_tripped = not matching and any(check["source"] in speed_checks.TIMINGS
        and speed_checks.timing_trips(check, baseline[check["source"]], current[check["source"]]) for check in checks)
    hard_trips = [check for check in checks if speed_checks.hard_timing_trips(check, current[check["source"]])]
    needs_confirmation = relative_tripped or bool(hard_trips)
    can_confirm = True
    after = loads["initial"]["after"]
    finished_hot = after is not None and after[0] > load_ceiling
    live_hard_trip = any(speed_checks.hard_timing_trips(check, baseline[check["source"]]) for check in hard_trips)
    confirmation_load = {}
    if needs_confirmation and (finished_hot or live_hard_trip):
        before = host_load()
        # If a known busy host stops reporting load, keep waiting for a calm sample.
        wait = wait_for_calm_load(after if before is None and finished_hot else before,
                                  load_ceiling, load_wait_seconds)
        loads["wait"] = wait
        can_confirm = wait["status"] == "settled" or wait["last_load"] is None
        confirmation_load["before"] = wait["last_load"]
    if can_confirm and needs_confirmation:
        if seeds is not None:
            options["prepare"] = partial(prepare, reuse=qualified, retain=False)
        loads["confirmation"] = confirmation_load
        replay = measure_with_load(repo, base, candidate, evidence / "confirmation", loads["confirmation"],
                                   instance=instance, **options)
        _paired_series(replay, base, candidate, checks)
        if replay["tools"] != first["tools"]:
            raise ValueError("The speed confirmation used different tools from the first pair")
        if replay["archives"] != archives:
            raise ValueError("The speed confirmation used different archived content from the first pair")
    gate = speed_checks.MATCHING_TREES if matching else speed_checks.CONFIRM_TIMINGS
    result = _gate_step(first, gate, replay)
    result["base"] = _gate_step(first["base"], gate, replay["base"] if replay is not None else None)
    if replay is not None:
        result["finished_at"] = replay["finished_at"]
    result["speed_gate"] = {"rule": gate, "trees": trees, "archives": archives,
                            "replayed": replay is not None, "host_load": loads}
    if seeds is not None:
        detail = first["speed_seed"]
        detail["qualification"] = {"status": "previously-qualified" if qualified else "awaiting-comparison"}
        detail["saved_ms"] = sum(
            pair["speed_seed"]["boards"]["base"].get("original_seed_ms", 0)
            - pair["speed_seed"]["boards"]["base"]["ms"]
            for pair in (first, replay) if pair is not None
            and pair["speed_seed"]["boards"]["base"]["action"] == "copied")
        if replay is not None:
            detail["confirmation"] = {key: replay["speed_seed"][key] for key in ("boards", "pair_ms")}
        if can_confirm and not qualified and seeds.latest.is_file() and "capture_ms" in detail["boards"]["candidate"]:
            try:
                loads["seed_qualification"] = {}
                copied = measure_with_load(repo, base, candidate, evidence / "seed-qualification", loads["seed_qualification"],
                                           instance=instance,
                                           prepare=partial(prepare, reuse=True, qualify=True))
                differences = seed_equivalence(first, copied)
                detail["qualification"] = {"status": "outside-floor" if differences else "passed",
                                           "differences": differences,
                                           **{key: copied["speed_seed"][key] for key in ("boards", "pair_ms")}}
                if not differences:
                    detail["qualification_proof"] = proof
            except SeedUnavailable as error:
                detail["qualification"] = {"status": "unavailable", "reason": str(error)}
        detail["elapsed_ms"] = elapsed_ms(started)
    return result


def append(summary, speed):
    """Add the independently replayed step to a release summary without changing its verdict."""
    base = summary.get("base") or {}
    if summary["commit"] != speed["commit"] or base.get("commit", speed["base"]["commit"]) != speed["base"]["commit"]:
        raise ValueError("The speed reading and release summary name different commits")
    tools = outcome_checks.tools_of(summary)
    return dict(summary, tools={**tools, **speed["tools"]}, steps=summary["steps"] + speed["steps"],
                base=dict(speed["base"], tools={**base.get("tools", tools), **speed["base"]["tools"]},
                          steps=base.get("steps", []) + speed["base"]["steps"]),
                **{key: speed[key] for key in ("speed_gate", "speed_seed") if key in speed})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--definitions", action="store_true", help="Print the checks for the coordinator to define")
    parser.add_argument("--repo", type=Path, default=HARNESS)
    parser.add_argument("--base")
    parser.add_argument("--candidate")
    parser.add_argument("--out", type=Path)
    parser.add_argument("--chrome")
    parser.add_argument("--playwright")
    parser.add_argument("--node")
    args = parser.parse_args()
    if args.definitions:
        print(json.dumps(speed_checks.definitions(), indent=2))
        return
    if not (args.base and args.candidate and args.out):
        parser.error("measure needs --base, --candidate and --out")
    loads = {}
    summary = measure_with_load(args.repo, args.base, args.candidate, args.out.resolve(), loads, chrome=args.chrome,
                                playwright=args.playwright, node=args.node)
    summary["host_load"] = loads
    (args.out / "summary.json").write_text(json.dumps(summary, indent=2) + "\n")


if __name__ == "__main__":
    main()
