from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import json
from pathlib import Path
import platform
import re
import shutil
from statistics import median
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
if __package__ in (None, ""):
    sys.path.insert(0, str(ROOT))

from aim_next import speed_checks
from tools import agent_cards_speed, release_check, release_speed

CARD_TARGET_MS = 20


def exact_commit(repo, revision):
    if not re.fullmatch(r"[0-9a-f]{40}", revision):
        raise ValueError("Name the full commit ID for each measured tree or fixture.")
    result = subprocess.run(["git", "-C", str(repo), "rev-parse", "--verify", revision + "^{commit}"],
                            capture_output=True, text=True)
    if result.returncode or result.stdout.strip() != revision:
        raise ValueError(f"{revision} is not an available commit in {repo}.")
    return revision


def statistics(samples, unit, target=None):
    least, middle, most = min(samples), median(samples), max(samples)
    values = dict(unit=unit, count=len(samples), min=least, median=middle, max=most, spread=round(most - least, 3))
    if target is not None:
        values.update(target=target, median_margin=round(target - middle, 3), high_margin=round(target - most, 3))
    return values


def collect_release(report, readings):
    for side in (report["base"], report):
        step, = side["steps"]
        if step["name"] != speed_checks.STEP or not step.get("passed"):
            raise ValueError("A release speed comparison did not finish.")
        for source, samples in readings.items():
            batch = step["series"].get(source)
            if source == speed_checks.UNREAD_WINDOW and batch is None and speed_checks.complete_runs(
                    step.get("unread_window_reference"), speed_checks.REPEATS):
                continue
            if not speed_checks.complete_runs(batch, speed_checks.REPEATS) or len(batch) != speed_checks.REPEATS:
                raise ValueError(f"The release speed comparison missed samples for {source}.")
            samples.extend(batch)


def collect_cards(report, readings, accounting):
    for side in ("base", "candidate"):
        timed = set()
        for read in report[side]["reads"]:
            view = read["name"]
            if view != "workspace_team" and not view.startswith("workspace_team_card"):
                continue
            status = read.get("status")
            if status != 200:
                accounting[view]["unfinished" if status is None else "http_errors"] += 1
                continue
            value = read.get("store_ms")
            if not speed_checks.complete_runs([value], 1):
                raise ValueError(f"The agent-card comparison missed a Core store time for {view}.")
            accounting[view]["success"] += 1
            readings[view].append(value)
            timed.add(view)
        if not {"workspace_team", "workspace_team_cards"} <= timed:
            raise ValueError(f"The {side} agent-card run did not time both the roster and the card data.")


def evidence_identity(release, cards, commit, fixture_revision):
    if (release["base"]["commit"] != commit or release["commit"] != commit
            or release["archives"]["live"] != release["archives"]["candidate"]
            or cards["base"] != commit or cards["candidate"] != commit
            or cards["archives"]["base"] != cards["archives"]["candidate"]
            or cards["fixture_revision"] != fixture_revision or cards["quick"] is not False):
        raise ValueError("The speed receipts do not identify the requested production-size comparisons.")
    return {
        "release": {key: release[key] for key in ("tools", "archives")},
        "agent_cards": {key: cards[key] for key in ("fixture", "fixture_archive", "harness", "archives",
                                                  "chrome", "node", "playwright")},
    }


def measure(args):
    repo = args.repo.resolve()
    commit = exact_commit(repo, args.commit)
    fixture_revision = exact_commit(repo, args.fixture_revision or commit)
    if args.rounds < 1:
        raise ValueError("Run at least one round.")
    chrome = release_check.chrome_path(args.chrome)
    playwright = release_check.playwright_path(args.playwright)
    node = shutil.which(args.node or "node")
    if not node:
        raise ValueError("The measurement needs Node. Set --node or put Node on PATH.")

    evidence = args.out.resolve()
    evidence.mkdir(parents=True)
    started = release_check.now()
    release_readings = {source: [] for source in speed_checks.SOURCES}
    store_readings = defaultdict(list)
    store_accounting = defaultdict(Counter)
    expected_identity = None
    for number in range(1, args.rounds + 1):
        directory = evidence / f"round-{number:02d}"
        release_path = directory / "release"
        release = release_speed.measure(repo, commit, commit, release_path, chrome=chrome, playwright=playwright, node=node)
        write_json(release_path / "summary.json", release)
        cards_path = directory / "agent-cards"
        comparison = agent_cards_speed.compare(argparse.Namespace(repo=repo, base=commit, candidate=commit,
            fixture_revision=fixture_revision, out=cards_path, chrome=chrome, playwright=playwright, node=node, quick=False))
        cards = json.loads(comparison.read_text())
        identity = evidence_identity(release, cards, commit, fixture_revision)
        if expected_identity is not None and identity != expected_identity:
            raise ValueError("The archived source, fixture or tools changed between rounds.")
        expected_identity = identity
        collect_release(release, release_readings)
        collect_cards(json.loads((cards_path / "concurrent.json").read_text()), store_readings, store_accounting)

    report = {
        "commit": commit,
        "fixture_revision": fixture_revision,
        "rounds": args.rounds,
        "started_at": started,
        "finished_at": release_check.now(),
        "machine": dict(system=platform.system(), release=platform.release(), architecture=platform.machine()),
        "evidence": expected_identity,
        "release_speed": {
            check["source"]: dict(name=check["name"], **statistics(
                release_readings[check["source"]], check["unit"], check["target_value"]))
            for check in speed_checks.definitions()
            if release_readings[check["source"]]
        },
        "agent_card_store": {
            "roster": statistics(store_readings.pop("workspace_team"), "ms"),
            "views": {view: statistics(samples, "ms", CARD_TARGET_MS) for view, samples in sorted(store_readings.items())},
            "read_accounting": {
                view: {result: counts[result] for result in ("success", "http_errors", "unfinished")}
                for view, counts in sorted(store_accounting.items())
            },
        },
    }
    result = evidence / "machine-speed.json"
    temporary = result.with_suffix(".json.part")
    write_json(temporary, report)
    temporary.rename(result)
    return result


def write_json(path, value):
    path.write_text(json.dumps(value, indent=2, allow_nan=False) + "\n")


def main(argv=None):
    parser = argparse.ArgumentParser(description="Measure release and agent-card speed margins on the current machine.")
    parser.add_argument("--repo", type=Path, default=ROOT)
    parser.add_argument("--commit", required=True, help="Full verified commit to measure on both sides")
    parser.add_argument("--fixture-revision", help="Full eight-agent fixture commit, defaulting to --commit")
    parser.add_argument("--out", type=Path, required=True, help="New directory for traces and machine-speed.json")
    parser.add_argument("--rounds", type=int, default=4, help="Full measurement pairs of each harness (default: 4)")
    parser.add_argument("--chrome")
    parser.add_argument("--playwright")
    parser.add_argument("--node")
    options = parser.parse_args(argv)
    try:
        print(measure(options))
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError, release_check.Refused) as error:
        parser.exit(1, f"Machine speed measurement failed: {error}\n")


if __name__ == "__main__":
    main()
