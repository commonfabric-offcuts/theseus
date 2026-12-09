from __future__ import annotations

"""Compare two exact trees while Team and a topic are visible under commit traffic."""

import argparse
import hashlib
import json
import math
from pathlib import Path
import re
import shutil
from statistics import median
import subprocess
import sys
from tempfile import TemporaryDirectory

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from aim_next import speed_checks
from tools import release_check, release_speed


ROOT = Path(__file__).resolve().parents[1]
SEED_FILES = ("tools/release_speed_fixture.py", "tests/fixtures")
HARNESS_FILES = ("tools/agent_cards_speed.py", "tools/agent_cards_speed_fixture.py",
                 "tools/agent_cards_speed_native.mjs", "tools/release_speed_probe.mjs",
                 "tools/release_speed.py", "tests/fixture_control.mjs")


def summary(side, quick):
    phases, samples, commits = (side[key] for key in ("phases", "samples", "commits"))
    expected = (4, 4, 6) if quick else (24, 24, 55)
    duration = 15000 if quick else 60000
    if len(phases) != 3 or len(samples) != 3 or len(commits) != sum(expected):
        raise ValueError("The report did not complete the traffic and topic probes")
    readings = {}
    for index, (phase, sample, count) in enumerate(zip(phases, samples, expected)):
        name = phase["name"]
        start, end = index * duration, (index + 1) * duration
        if (name != ("steady-1", "steady-2", "burst")[index]
                or (phase["start_ms"], phase["end_ms"], phase["count"]) != (start, end, count)
                or sample["phase"] != name or not start <= sample["started_ms"] < sample["finished_ms"] < end):
            raise ValueError("The topic probes did not complete inside the scheduled phase")
        writes = [row for row in commits if row["phase"] == name]
        if len(writes) != count or not all(
                start <= write["started_ms"] <= write["finished_ms"] <= end for write in writes):
            raise ValueError("The committed traffic fell outside its scheduled phase")
        if not any(sample["started_ms"] <= write["finished_ms"] <= sample["finished_ms"] for write in writes):
            raise ValueError("No traffic commit completed while the topic probes ran")
        team = [read for read in side["reads"] if start <= read["at_ms"] < end]
        counts, store_ms = {}, {}
        for read in team:
            view = read["name"]
            counts[view] = counts.get(view, 0) + 1
            if "store_ms" in read:
                store_ms.setdefault(view, []).append(read["store_ms"])
        readings[name] = dict(
            topic=dict(zip(speed_checks.TOPIC_SOURCES, release_speed.sample_values(sample))),
            team_reads_per_minute=len(team) * 60000 / duration,
            roster_reads_per_minute=counts.get("workspace_team", 0) * 60000 / duration,
            team_http_errors=sum(read.get("status", 0) >= 400 for read in team),
            team_view_counts=counts, team_store_median_ms={view: median(values) for view, values in store_ms.items()})
    posts = [row["duration_ms"] for row in commits if row["kind"] == "message.post"]
    if len(posts) != (7 if quick else 50) or not all(math.isfinite(ms) and ms >= 0 for ms in posts):
        raise ValueError("The report did not collect the required post receipts")
    return dict(phases=readings, median_post_ms=median(posts), post_count=len(posts),
                contention=side["contention"])


def seed_recipe(repo, revision, destination):
    if not re.fullmatch("[0-9a-f]{40}", revision):
        raise ValueError("Name the full commit of the eight-agent seed recipe")
    data = subprocess.check_output(["git", "-C", str(repo), "archive", revision, *SEED_FILES])
    destination.mkdir()
    subprocess.run(["/usr/bin/tar", "-xf", "-", "-C", str(destination)], input=data, check=True)
    return hashlib.sha256(data).hexdigest()


def compare(options):
    out = options.out.resolve()
    out.mkdir(parents=True, exist_ok=True)
    if any((out / name).exists() for name in ("concurrent.json", "comparison.json", "browser.log")):
        raise ValueError("Choose a fresh evidence directory for this comparison")
    chrome = release_check.chrome_path(options.chrome)
    playwright = release_check.playwright_path(options.playwright)
    node = options.node or shutil.which("node")
    if not node:
        raise ValueError("The comparison needs Node")
    started = release_check.now()
    quick = ["--quick"] if options.quick else []
    with TemporaryDirectory(prefix="agent-card-speed-", dir=out) as folder:
        scratch = Path(folder)
        recipe = scratch / "recipe"
        recipe_hash = seed_recipe(options.repo, options.fixture_revision, recipe)
        archives = {}
        with (out / "browser.log").open("w") as log:
            for name, commit in (("base", options.base), ("candidate", options.candidate)):
                checkout = scratch / name
                archives[name] = release_speed.archive(options.repo, commit, checkout, scratch / (name + ".tar"))
                subprocess.run(["/usr/bin/python3", "-IB", str(recipe / SEED_FILES[0]), str(checkout),
                                str(scratch / (name + "-seed")), "--seed-only", *quick],
                               stdout=log, stderr=subprocess.STDOUT, check=True)
            subprocess.run([node, str(ROOT / "tools/agent_cards_speed_native.mjs"), chrome, playwright, str(recipe),
                            str(scratch), str(out / "concurrent.json"), *quick],
                           stdout=log, stderr=subprocess.STDOUT, check=True)
    raw = json.loads((out / "concurrent.json").read_text())
    if raw["quick"] != options.quick or raw["base"]["fixture"] != raw["candidate"]["fixture"]:
        raise ValueError("The two runs used different fixture shapes")
    result = dict(base=options.base, candidate=options.candidate, started_at=started, finished_at=release_check.now(),
                  archives=archives, fixture_revision=options.fixture_revision, fixture_archive=recipe_hash,
                  fixture=raw["base"]["fixture"], quick=options.quick,
                  chrome=raw["chrome"], playwright=json.loads((Path(playwright) / "package.json").read_text())["version"],
                  node=subprocess.check_output([node, "--version"], text=True).strip(),
                  harness={name: hashlib.sha256((ROOT / name).read_bytes()).hexdigest() for name in HARNESS_FILES},
                  before=summary(raw["base"], options.quick), after=summary(raw["candidate"], options.quick))
    (out / "comparison.json").write_text(json.dumps(result, indent=2) + "\n")
    return out / "comparison.json"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=ROOT)
    parser.add_argument("--base", required=True)
    parser.add_argument("--candidate", required=True)
    parser.add_argument("--fixture-revision", required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--chrome")
    parser.add_argument("--playwright")
    parser.add_argument("--node")
    parser.add_argument("--quick", action="store_true", help="Short fixture smoke test, not performance evidence")
    options = parser.parse_args()
    try:
        print(compare(options))
    except (OSError, ValueError, KeyError, TypeError, subprocess.CalledProcessError, release_check.Refused) as error:
        parser.exit(1, "Concurrent comparison failed: %s. See browser.log in the output directory.\n" % error)
