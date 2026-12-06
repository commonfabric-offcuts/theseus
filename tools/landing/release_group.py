from __future__ import annotations

"""Check an exact two-source ordinary carry before Core can propose it."""

import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys

KIT = Path(__file__).resolve().parent
sys.path.insert(0, str(KIT))
import config  # noqa: E402
from compare_ordinary import _head, _result  # noqa: E402
from landing_path_reading import Recorder, Refused, _json_bytes, _keep  # noqa: E402


def git(repository, *arguments):
    completed = subprocess.run(["git", "-C", str(repository), *arguments], capture_output=True, text=True)
    if completed.returncode:
        raise Refused("Git could not verify the ordinary group: " + completed.stderr.strip()[:400])
    return completed.stdout.strip()


def verify_carry(repository, candidate, base, sources):
    carries = [source["carry"] for source in sources]
    if len(carries) != 2 or carries[0] == carries[1] or any(source["base"] != base for source in sources):
        raise Refused("The two carries must be distinct and use this live predecessor")
    if git(repository, "rev-parse", candidate + "^@").splitlines() != carries:
        raise Refused("The group candidate must have both exact approved carries as its parents, in order")
    for carry in carries:
        git(repository, "merge-base", "--is-ancestor", base, carry)
    tree = git(repository, "merge-tree", "--write-tree", *carries)
    if tree != git(repository, "rev-parse", candidate + "^{tree}"):
        raise Refused("The group candidate changes the tree of the clean merge")
    return tree


def current_options(recorder):
    page = recorder.view("pipeline", {"workspace_id": recorder.settings["workspace"], "section": "now", "limit": 1})
    options = (page.get("facts") or {}).get("release_options")
    if not options:
        raise Refused("The board has no release option ready to check")
    return options


def compare(folder, receipts, fallback_at_ms):
    settings = config.load()
    recorder = Recorder(settings)
    spec = json.loads((folder / "SPEC.json").read_text())
    piece_ids = spec["source_piece_ids"]
    items = spec["items"]
    if (spec["kind"] != "ordinary" or not isinstance(piece_ids, list) or len(piece_ids) != 2
            or any(not isinstance(piece, str) for piece in piece_ids) or piece_ids[0] == piece_ids[1]
            or not isinstance(items, list) or len(items) != 2
            or any(type(item) is not int or item < 1 for item in items) or items[0] == items[1]):
        raise Refused("A group specification names two independent ordinary pieces and their two ordered items")
    if folder != Path(settings["work"]) / ("-".join(map(str, items)) + "-land"):
        raise Refused("Use the landing folder named by both ordered items")
    current = current_options(recorder)
    live, carry = Path(settings["live"]), Path(spec["wt"])
    base, candidate = spec["base"], spec["source"]
    if (_head(live), _head(carry)) != (base, candidate):
        raise Refused("The candidate and live checkouts must match the group specification")
    sources = [recorder.path_state(piece_id).get("release_group_source") for piece_id in piece_ids]
    if any(source is None for source in sources) or [source["number"] for source in sources] != items:
        raise Refused("Both sources need their exact current Audit and ordinary comparison evidence")
    tree = verify_carry(carry, candidate, base, sources)
    if spec["tree"] != tree:
        raise Refused("The group specification names a different tree")
    output = subprocess.run(("/bin/bash", str(KIT / "node_suite_check.sh"), str(carry), str(live),
                             str(receipts), str(folder / "SPEC.json")), stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    words = output.stdout.decode("utf-8", errors="replace")
    print(words, end="", flush=True)
    comparison = _result(output.returncode, words)
    if comparison["status"] != "passed" or (_head(live), _head(carry)) != (base, candidate):
        raise Refused("The combined Node comparison must pass on the same candidate and live predecessor")
    receipt = {"base_commit": base, "candidate_commit": candidate, "tree": tree, "sources": sources,
               "node_output_sha256": hashlib.sha256(output.stdout).hexdigest(), **comparison}
    evidence = _json_bytes(receipt)
    digest = hashlib.sha256(evidence).hexdigest()
    _keep(folder / f"GROUP-COMPARISON-{digest}.json", evidence)
    args = {"piece_ids": piece_ids, "sources": sources, "base_commit": base, "candidate_commit": candidate,
            "comparison_sha256": digest, "fallback_at_ms": fallback_at_ms}
    return recorder.group("pipeline.release_group_record", args, current["revision"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("receipts", type=Path)
    parser.add_argument("--fallback-at-ms", required=True, type=int)
    args = parser.parse_args()
    try:
        print(json.dumps(compare(args.folder.resolve(), args.receipts.resolve(), args.fallback_at_ms)))
    except (Refused, OSError, KeyError, ValueError, subprocess.SubprocessError) as error:
        print(str(error), file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
