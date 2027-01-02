"""Verify a complete Node comparison side independently at both ends of the job."""
from __future__ import annotations

from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import re

if __package__:
    from . import cause_compare
else:
    import cause_compare


FILES = ("tap", "events.jsonl", "exit")
MAX_CAPTURE = 64 * 1024 * 1024
FLAGS = ["--test", "--test-reporter=tap", "--test-reporter-destination=stdout",
         "--test-reporter=./tools/landing/node_reporter.mjs", "--test-reporter-destination=$EVENTS"]
RELEASE_ARGS = FLAGS + ["tests/*.test.mjs"]


def require(condition, message):
    if not condition:
        raise ValueError(message)


def _unique(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, "duplicate JSON key")
        result[key] = value
    return result


def parse(data):
    return json.loads(data, object_pairs_hook=_unique)


def canonical(value):
    return json.dumps(value, ensure_ascii=True, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()


def _digest(rows):
    return sha256(canonical(sorted(rows))).hexdigest()


def _cases(lines):
    rows = []
    seen = Counter()
    for line in lines.splitlines():
        case = parse(line)
        require(isinstance(case, dict) and set(case) == {"file", "names", "occurrence", "status"},
                "invalid Node event")
        path, names, occurrence, status = (case[key] for key in ("file", "names", "occurrence", "status"))
        require(isinstance(path, str) and path and isinstance(names, str) and names, "missing Node case identity")
        seen[path, names] += 1
        require(type(occurrence) is int and occurrence == seen[path, names], "invalid Node case occurrence")
        require(status in ("pass", "fail", "skip", "todo"), "incomplete Node case")
        rows.append([path, names, occurrence, status])
    return rows


def summarize(directory: Path):
    """Use the trusted kit's cause normalizer and the same two digests as the shadow comparisons."""
    contents = {}
    for name in FILES:
        path = directory / name
        require(not path.is_symlink() and path.is_file() and 0 < path.stat().st_size <= MAX_CAPTURE,
                "invalid or oversized Node receipt")
        contents[name] = path.read_bytes()
    tap = contents["tap"].decode()
    counts = {}
    for key in ("tests", "pass", "fail", "cancelled", "skipped", "todo"):
        values = re.findall(r"^# " + key + r" ([0-9]+)$", tap, re.M)
        require(len(values) == 1, "missing or repeated Node summary for " + key)
        counts[key] = int(values[0])
    total = counts["tests"]
    require(total > 0 and not counts["cancelled"] and sum(counts.values()) == 2 * total,
            "incomplete Node summary")
    require(contents["exit"] == (b"1\n" if counts["fail"] else b"0\n"), "Node exit disagrees with TAP")
    results = re.findall(r"^([ \t]*)((?:not )?ok) [0-9]+ - ", tap, re.M)
    require(len(results) == total and sum(kind == "not ok" for _, kind in results) == counts["fail"],
            "TAP result counts disagree")
    top = sum(not indent for indent, _ in results)
    require(top and re.findall(r"^1\.\.([0-9]+)$", tap, re.M) == [str(top)], "invalid TAP plan")
    cases = _cases(contents["events.jsonl"].decode())
    statuses = Counter(row[3] for row in cases)
    expected = {"pass": counts["pass"], "fail": counts["fail"], "skip": counts["skipped"], "todo": counts["todo"]}
    require(len(cases) == total and all(statuses[k] == n for k, n in expected.items()),
            "case events disagree with TAP")
    causes = [[name, cause_compare.cause(body)] for name, blocks in cause_compare.blocks(directory / "tap").items()
              for body in blocks]
    require(len(causes) == counts["fail"], "incomplete failure diagnostics")
    return {"counts": counts, "cases_sha256": _digest(cases), "causes_sha256": _digest(causes),
            "sha256": {name: sha256(data).hexdigest() for name, data in contents.items()}}


def verify(directory, binding, receipt):
    """No field from the returned receipt supplies an expected value."""
    expected = {"binding": binding, **summarize(directory)}
    require(canonical(receipt) == canonical(expected), "Node worker binding or result digest mismatch")
    return expected


def compare_shadows(pairs):
    """Offline proof only. Never import these runs into the local result cache."""
    releases, trees, heads = set(), set(), set()
    for release, local, remote in pairs:
        require(type(release) is int and release > 0, "missing release number")
        require(local["binding"]["host"] == "build" and remote["binding"]["host"] == "worker",
                "expected different execution hosts")
        require(local["binding"]["suite"] == RELEASE_ARGS and local["counts"]["tests"] >= 1000,
                "shadow needs the full release command")
        for key in ("tree", "head", "node_sha256", "node_version", "suite", "paths"):
            require(local["binding"][key] == remote["binding"][key], "different shadow " + key)
        for key in ("cases_sha256", "causes_sha256", "counts"):
            require(local[key] == remote[key], "shadow mismatch in " + key)
        releases.add(release)
        trees.add(local["binding"]["tree"])
        heads.add(local["binding"]["head"])
    require(len(releases) >= 2 and len(trees) >= 2 and len(heads) >= 2, "need shadow comparisons across multiple releases")


# A single line specifies the exact lengths of three binary captures. Never
# extract a remote archive or accept a filename chosen by a worker.
MAX_HEADER = 256 * 1024
REFUSALS = frozenset(("busy", "held", "active", "idle-unknown", "disk", "tools", "isolation", "deadline", "preflight"))


class Unavailable(Exception):
    """Only this explicit outcome allows the local alternative."""


def reply(directory, binding):
    receipt = {"binding": binding, **summarize(directory)}
    files = [(directory / name).read_bytes() for name in FILES]
    return canonical({"receipt": receipt, "sizes": list(map(len, files))}) + b"\n" + b"".join(files)


def receive(stream, directory, binding):
    header = stream.readline(MAX_HEADER + 1)
    require(header.endswith(b"\n") and len(header) <= MAX_HEADER, "invalid worker header")
    message = parse(header)
    require(isinstance(message, dict), "invalid worker reply")
    if set(message) == {"unavailable", "job"}:
        require(message["job"] == binding["job"] and message["unavailable"] in REFUSALS
                and not stream.read(1), "invalid worker refusal")
        raise Unavailable(message["unavailable"])
    require(set(message) == {"receipt", "sizes"}, "invalid worker reply")
    sizes = message["sizes"]
    require(isinstance(sizes, list) and len(sizes) == len(FILES), "missing capture size")
    for name, size in zip(FILES, sizes):
        require(type(size) is int and 0 < size <= MAX_CAPTURE, "invalid capture size")
        data = stream.read(size)
        require(len(data) == size, "short worker capture")
        (directory / name).write_bytes(data)
    require(not stream.read(1), "unexpected worker output")
    return verify(directory, binding, message["receipt"])
