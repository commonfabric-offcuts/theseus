from __future__ import annotations

"""Measure exact release trees with a paired Chrome for Testing fixture (455)."""

import argparse
from hashlib import sha256
import json
import math
from pathlib import Path
import re
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from aim_next import speed_checks
from tools import checks as outcome_checks, release_check

HARNESS = Path(__file__).resolve().parents[1]
NATIVE = HARNESS / "tools/release_speed_native.mjs"
HARNESS_FILES = (NATIVE, HARNESS / "tools/release_speed_fixture.py",
                 HARNESS / "tests/fixtures/scale_history.py", HARNESS / "tests/fixtures/scale_1250.py")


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
    if len(values) != len(speed_checks.SOURCES) or any(not math.isfinite(value) or value < 0 for value in values):
        raise ValueError("The speed run did not produce every measure")
    return tuple(round(value) for value in values)


def steps(report):
    if report.get("repetitions") != speed_checks.REPEATS or not report.get("version"):
        raise ValueError("The speed report did not complete its fixed comparison")
    fixture = report["fixture"]
    required = dict(messages=30000, dossiers=7085, notebooks=14800, topics=181, stars=890, notebook_stars=2752)
    if (any(fixture.get(key, 0) < expected for key, expected in required.items())
            or (fixture.get("large_messages"), fixture.get("medium_messages")) != (6235, 1458)):
        raise ValueError("The speed report used an undersized fixture")
    measured = {}
    for side in ("base", "candidate"):
        values = [sample_values(sample) for sample in report[side]]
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
        subprocess.run(["git", "-C", str(repo), "archive", commit, "aim_next", "web", "tools"], stdout=out, check=True)
    subprocess.run(["/usr/bin/tar", "-xf", str(tarball), "-C", str(destination)], check=True)


def measure(repo, base, candidate, evidence, *, chrome=None, playwright=None, node=None):
    """Keep only readings and request traces. No fixture databases survive a release check."""
    chrome = release_check.chrome_path(chrome)
    playwright = release_check.playwright_path(playwright)
    node = node or shutil.which("node")
    if not node:
        raise ValueError("The speed check needs the release check's Node executable")
    evidence.mkdir(parents=True, exist_ok=True)
    started = release_check.now()
    with TemporaryDirectory(prefix="release-speed-", dir=evidence) as directory:
        scratch = Path(directory)
        live, next_ = scratch / "live", scratch / "candidate"
        archive(repo, base, live, scratch / "live.tar")
        archive(repo, candidate, next_, scratch / "candidate.tar")
        harness = sha256(b"".join(path.read_bytes() for path in HARNESS_FILES)).hexdigest()
        with (evidence / "browser.log").open("w") as log:
            run = subprocess.run([node, str(NATIVE), chrome, playwright, str(scratch / "browser"), str(live), str(next_)],
                                 stdout=log, stderr=subprocess.STDOUT, timeout=600)
        receipt = scratch / "browser/speed.json"
        if receipt.is_file():
            shutil.copyfile(receipt, evidence / "speed.json")
        if run.returncode:
            raise ValueError("The speed browser check failed. Read %s." % (evidence / "browser.log"))
        report = json.loads(receipt.read_text())
    measured = steps(report)
    tools = {"release-speed": harness, "speed-chrome": report["version"],
             "speed-node": subprocess.check_output([node, "--version"], text=True).strip(),
             "speed-playwright": json.loads((Path(playwright) / "package.json").read_text())["version"]}
    return {"commit": candidate, "started_at": started, "finished_at": release_check.now(),
            "tools": tools, "steps": [measured["candidate"]],
            "base": {"commit": base, "tools": tools, "steps": [measured["base"]]}}


def append(summary, speed):
    """Add the independently replayed step to a release summary without changing its verdict."""
    base = summary.get("base") or {}
    if summary["commit"] != speed["commit"] or base.get("commit", speed["base"]["commit"]) != speed["base"]["commit"]:
        raise ValueError("The speed reading and release summary name different commits")
    tools = outcome_checks.tools_of(summary)
    return dict(summary, tools={**tools, **speed["tools"]}, steps=summary["steps"] + speed["steps"],
                base=dict(speed["base"], tools={**base.get("tools", tools), **speed["base"]["tools"]},
                          steps=base.get("steps", []) + speed["base"]["steps"]))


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
    summary = measure(args.repo, args.base, args.candidate, args.out.resolve(), chrome=args.chrome,
                      playwright=args.playwright, node=args.node)
    (args.out / "summary.json").write_text(json.dumps(summary, indent=2) + "\n")


if __name__ == "__main__":
    main()
