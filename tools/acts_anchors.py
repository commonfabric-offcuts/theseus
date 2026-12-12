#!/usr/bin/python3 -I
from __future__ import annotations

"""Name act-ledger quotes lost between CONTROL and CANDIDATE.

Usage: tools/acts_anchors.py REPO CONTROL_REV CANDIDATE_REV

Reads both trees and changes nothing. Exit 1 for any loss without a reviewed replacement.
"""

import json
import subprocess
import sys


AUTHOR_TITLE = (127, "web/reply-stacks.mjs", " who.title = who.textContent;")
AUTHOR_TEXT = (127, "web/reply-stacks.mjs",
               "else detailText(who, original ? nameOf(stack.head.author_id) : 'First message not shown');")
# Item 939's reviewed browser harness at d108635b. Match the exact test for
# the first carry, including how its full-name and no-title assertions run.
AUTHOR_CHECK_PATH = "tests/card_marks_native.mjs"
AUTHOR_CHECK_BLOB = "6f45436a2de3ed7f2ed53406cf70480e66a6fd40"


def show(repo, rev, path):
    return subprocess.run(["git", "-C", repo, "show", f"{rev}:{path}"], capture_output=True, text=True).stdout


def quotes(repo, rev):
    ledger = subprocess.check_output(
        ["git", "-C", repo, "show", f"{rev}:tests/acts.json"], text=True
    )
    acts = json.loads(ledger)["acts"]
    anchors = {}
    for act in acts:
        for evidence in (act, act.get("supersedes", {})):
            for path, old, *_ in evidence.get("break", []):
                anchors.setdefault((evidence.get("item"), path, old), evidence)
    return anchors


def missing(repo, rev, anchors):
    paths = dict.fromkeys(path for _, path, _ in anchors)
    sources = {path: show(repo, rev, path) for path in paths}
    return {(item, path, old) for item, path, old in anchors if old not in sources[path]}


def author_title_replaced(repo, candidate, control_quotes, candidate_quotes, head_missing):
    """The judged control already carries item 127's replacement before item 939 removes the tooltip."""
    replacement = control_quotes.get(AUTHOR_TEXT)
    if replacement is None or replacement != candidate_quotes.get(AUTHOR_TEXT) or AUTHOR_TEXT in head_missing:
        return False
    historical = replacement.get("supersedes")
    if not historical or historical != control_quotes.get(AUTHOR_TITLE) or historical != candidate_quotes.get(AUTHOR_TITLE):
        return False
    native = subprocess.run(["git", "-C", repo, "rev-parse", "--verify", f"{candidate}:{AUTHOR_CHECK_PATH}"],
                            capture_output=True, text=True)
    return native.returncode == 0 and native.stdout.strip() == AUTHOR_CHECK_BLOB


def main():
    repo, control, candidate = sys.argv[1:4]
    # A ledger edit must never hide a source quote that disappeared.
    candidate_quotes = quotes(repo, candidate)
    control_quotes = quotes(repo, control)
    anchors = candidate_quotes | control_quotes
    base = missing(repo, control, anchors)
    head = missing(repo, candidate, anchors)
    lost = head - base
    print(f"control {control}: {len(base)} of {len(anchors)} quoted lines not found; candidate {candidate}: {len(head)}")
    if AUTHOR_TITLE in lost and author_title_replaced(repo, candidate, control_quotes, candidate_quotes, head):
        lost.remove(AUTHOR_TITLE)
        print("REPLACED item 127 author tooltip with the full author text and the no-title browser check")
    for key, act in anchors.items():
        if key not in lost:
            continue
        item, path, old = key
        print(f"LOST item {item} in {path}: {act.get('act', '')}\n     check {act.get('check')}\n     line {old.strip()[:120]!r}")
    return 1 if lost else 0


if __name__ == "__main__":
    sys.exit(main())
