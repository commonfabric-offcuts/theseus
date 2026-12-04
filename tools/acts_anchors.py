#!/usr/bin/python3 -I
from __future__ import annotations

"""Name every act-ledger entry whose quoted source line is found on CONTROL but not on CANDIDATE.

Usage: tools/acts_anchors.py REPO CONTROL_REV CANDIDATE_REV

Reads both trees with `git show` and changes nothing. Exit 1 when the candidate lost a quoted line.
"""

import json
import subprocess
import sys


def show(repo, rev, path):
    return subprocess.run(["git", "-C", repo, "show", f"{rev}:{path}"], capture_output=True, text=True).stdout


def quotes(repo, rev):
    ledger = subprocess.check_output(
        ["git", "-C", repo, "show", f"{rev}:tests/acts.json"], text=True
    )
    acts = json.loads(ledger)["acts"]
    anchors = {}
    for act in acts:
        for path, old, *_ in act.get("break", []):
            anchors.setdefault((act.get("item"), path, old), act)
    return anchors


def missing(repo, rev, anchors):
    paths = dict.fromkeys(path for _, path, _ in anchors)
    sources = {path: show(repo, rev, path) for path in paths}
    return {(item, path, old) for item, path, old in anchors if old not in sources[path]}


def main():
    repo, control, candidate = sys.argv[1:4]
    # A ledger edit must never hide a source quote that disappeared.
    anchors = quotes(repo, candidate) | quotes(repo, control)
    base = missing(repo, control, anchors)
    head = missing(repo, candidate, anchors)
    lost = head - base
    print(f"control {control}: {len(base)} of {len(anchors)} quoted lines not found; candidate {candidate}: {len(head)}")
    for key, act in anchors.items():
        if key not in lost:
            continue
        item, path, old = key
        print(f"LOST item {item} in {path}: {act.get('act', '')}\n     check {act.get('check')}\n     line {old.strip()[:120]!r}")
    return 1 if lost else 0


if __name__ == "__main__":
    sys.exit(main())
