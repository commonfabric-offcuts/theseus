"""Compare the whole Node suite for the exact carry in an ordinary landing."""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import time

KIT = Path(__file__).resolve().parent
sys.path.insert(0, str(KIT))
import config  # noqa: E402
from landing_path_reading import Recorder, Refused, _atomic_write, _json_bytes  # noqa: E402


def _head(repo):
    status = subprocess.check_output(("git", "--no-optional-locks", "-C", str(repo), "status", "--porcelain",
                                      "--untracked-files=normal"), text=True)
    if status:
        raise Refused(f"The Node comparison needs a clean checkout at {repo}")
    return subprocess.check_output(("git", "-C", str(repo), "rev-parse", "HEAD"), text=True).strip()


def _node_invocation(receipts):
    # The two checkout lines and the date vary across sources. The Node path,
    # version and normalized suite command must match across the entire group.
    lines = (receipts / "binding.txt").read_bytes().splitlines()
    if len(lines) != 5 or not lines[2].startswith(b"node ") or not lines[3].startswith(b"suite "):
        raise Refused("Missing Node invocation in comparison binding")
    return hashlib.sha256(b"\n".join(lines[2:4])).hexdigest()


def _recorded_invocation(folder, piece, comparison):
    # Core's ordinary comparison includes its author, time and expiry, but
    # does not include the command. Only reuse proof for that exact record.
    if not comparison or comparison.get("status") != "passed":
        return None
    try:
        proof = json.loads((folder / "NODE-INVOCATION.json").read_bytes())
    except (FileNotFoundError, ValueError):
        return None
    if isinstance(proof, dict) and proof.get("piece_id") == piece and proof.get("comparison") == comparison:
        return proof.get("node_invocation_sha256")


def _save_invocation(folder, piece, reading, invocation):
    proof = dict(piece_id=piece, comparison=reading["node_comparison"], node_invocation_sha256=invocation)
    _atomic_write(folder / "NODE-INVOCATION.json", _json_bytes(proof))


def _result(code, output):
    lines = output.splitlines()
    if code == 0 and any(line.startswith("no new node failure") for line in lines):
        return {"status": "passed", "reason": None}
    reasons = [line for line in lines if not line.startswith(("carry: tests ", "live: tests ", "same cause for all "))]
    reason = "\n".join(reasons).strip() or "The whole Node comparison did not return a complete result."
    if len(reason.encode("utf-8")) > 4096:
        reason = reason.encode("utf-8")[:4000].decode("utf-8", errors="ignore") + "\nSee the complete Node comparison receipt."
    return {"status": "failed", "reason": reason}


def compare(folder, receipts, early):
    settings = config.load()
    spec_path = folder / "SPEC.json"
    spec = json.loads(spec_path.read_text())
    carry, live = Path(spec["wt"]), Path(settings["live"])
    if "source_piece_ids" in spec:
        from release_group import compare_selected
        return compare_selected(settings, folder, receipts, spec)
    if spec["kind"] != "ordinary" or spec["approved_head"] != spec["review_head"]:
        raise Refused("The Node comparison needs the reviewed ordinary carry")
    if (_head(carry), _head(live)) != (spec["source"], spec["base"]):
        raise Refused("The carry or live changed before the Node comparison")
    preflight = json.JSONDecoder().raw_decode((folder / "ITEM-PRELAND.json").read_text())[0]["item"]
    combined = (preflight.get("piece") or {}).get("kind") == "release"
    recorder = None if combined else Recorder(settings)
    state = recorder.path_state(spec["piece"]) if recorder else None
    reading = (state or {}).get("landing_path") or {}
    observation = state["observation"] if state else None
    approved = observation is not None and observation["approval"] is not None
    if early and not combined and not approved:
        print("Node comparison waits for exact-head approval.")
        return 0
    proposal = json.loads((folder / "PRE-MERGE.json").read_text())
    if approved and ((state["freeze"] or {}).get("head_commit") not in (spec["approved_head"], spec["source"])
                     or reading.get("needs_checking_again") is not False or reading.get("path") != "ordinary"
                     or (reading.get("base_commit"), reading.get("carry_commit"), reading.get("candidate_commit"))
                     != (spec["base"], spec["source"], proposal["candidate"])):
        raise Refused("Read the current ordinary landing path for the approved carry before comparing Node")

    started_ms = time.time_ns() // 1_000_000
    output = subprocess.run(("/bin/bash", str(KIT / "node_suite_check.sh"), str(carry), str(live),
                             str(receipts), str(spec_path)), stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    finished_ms = time.time_ns() // 1_000_000
    text = output.stdout.decode("utf-8", errors="replace")
    print(text, end="", flush=True)
    result = _result(output.returncode, text)
    if (_head(carry), _head(live)) != (spec["source"], spec["base"]):
        raise Refused("The carry or live changed during the Node comparison")
    receipts.mkdir(parents=True, exist_ok=True)
    receipt = receipts / "comparison.json"
    evidence = {"base_commit": spec["base"], "carry_commit": spec["source"], "candidate_commit": proposal["candidate"],
                "piece_id": spec["piece"], "observation": observation, "exit": output.returncode,
                "started_ms": started_ms, "finished_ms": finished_ms, **result}
    if result["status"] == "passed":
        evidence["node_invocation_sha256"] = _node_invocation(receipts)
    _atomic_write(receipt, _json_bytes(evidence))
    saved = reading.get("node_comparison") or {}
    same_result = all(saved.get(key) == evidence[key] for key in ("base_commit", "carry_commit", "status", "reason"))
    if approved and (not same_result or result["status"] == "failed" or saved["expires_ms"] <= int(time.time() * 1000)
                     or _recorded_invocation(folder, spec["piece"], saved) != evidence["node_invocation_sha256"]):
        recorded = recorder.compare(spec["piece"], state, result, receipt)
        if result["status"] == "passed":
            _save_invocation(folder, spec["piece"], recorded, evidence["node_invocation_sha256"])
    if approved and result["status"] == "passed":
        argv = ["/usr/bin/python3", "-I", str(KIT / "land_detached.py"), str(folder)]
        offer = recorder.offer(spec["piece"], spec["base"], spec["source"], argv)
        if offer and offer["changed"]:
            print(f"Ready to land. Offer sent in {offer['message_id']}.")
    return output.returncode or (2 if result["status"] == "failed" else 0)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("receipts", type=Path)
    parser.add_argument("--early", action="store_true")
    args = parser.parse_args()
    try:
        return compare(args.folder.resolve(), args.receipts.resolve(), args.early)
    except (Refused, OSError, ValueError, subprocess.SubprocessError) as error:
        print(str(error), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
