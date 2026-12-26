"""Rank action costs and compare identical sets of walkthrough moves."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from tools.walkthrough import FRAMES, MOVES, TIMES, numeric
from tools.walkthrough_fixture import require
from tools.walkthrough_metrics import KINDS, ranked


def summary(report):
    """Copy only explicitly public fields, even if the input has extra keys."""
    result = []
    rows = report["moves"]
    names = list(MOVES)
    if len(rows) != len(names):
        count = len(rows) - len(names) - 1
        require(count in (1, 8))
        names = ["switch_" + str(i) for i in range(count)] + ["return_from_switches"] + names
    require([row["move"] for row in rows] == names)
    for row in rows:
        name = row["move"]
        require(row["frame"] in FRAMES)
        public = dict(move=name, frame=row["frame"], **{k: numeric(row[k]) for k in TIMES})
        if name.startswith("switch_"):
            for k in ("messages", "linked_count", "visible_count"):
                public[k] = numeric(row[k])
            for k in ("cover_count", "cover_first_count", "departed_count"):
                public[k] = numeric(row.get(k, 0))
        requests = []
        for item in report["requests"]:
            if item["move"] != name:
                continue
            kind, op = item["kind"], item["name"]
            require(kind in KINDS and op in KINDS[kind])
            requests.append(dict(kind=kind, name=op, aborted_count=numeric(item.get("aborted_count", 0)),
                                 database_busy_count=numeric(item.get("database_busy_count", 0)),
                                 server_busy_count=numeric(item.get("server_busy_count", 0)),
                                 **{k: numeric(item[k]) for k in (
                "elapsed_ms", "sql_count", "response_bytes", "admission_ms", "sqlite_ms",
                "sqlite_cpu_ms", "python_cpu_ms", "failed_count")}))
        public["request_count"] = len(requests)
        for k in ("sql_count", "response_bytes", "admission_ms", "sqlite_ms", "sqlite_cpu_ms",
                  "python_cpu_ms", "elapsed_ms", "failed_count", "aborted_count", "database_busy_count", "server_busy_count"):
            public[k] = round(sum(item[k] for item in requests), 3)
        public["ranked"] = ranked(requests)
        result.append(public)
    return result


def comparison(before, after=None):
    left = summary(before)
    if after is None:
        return dict(before_cpu_ms=numeric(before["server_cpu_ms"]),
                    ranked_moves=[dict(before=a) for a in sorted(left, key=lambda row: -row["elapsed_ms"])])
    right = summary(after)
    require(len(left) == len(right))
    for a, b in zip(left, right):
        require(all(a.get(key) == b.get(key) for key in ("move", "messages", "visible_count", "linked_count", "cover_count", "departed_count")))
    rows = sorted(zip(left, right), key=lambda pair: -pair[1]["elapsed_ms"])
    return dict(before_cpu_ms=numeric(before["server_cpu_ms"]), after_cpu_ms=numeric(after["server_cpu_ms"]),
                ranked_moves=[dict(before=a, after=b, delta_ms=round(b["first_card_ms"] - a["first_card_ms"], 3))
                              for a, b in rows])


def markdown(data):
    paired = "after_cpu_ms" in data
    cpu = f"{data['before_cpu_ms']:.0f}"
    if paired:
        cpu += f" → {data['after_cpu_ms']:.0f}"
    lines = ["# Isolated browser walkthrough", "",
             ("Each pair shows before → after in milliseconds. " if paired else "Baseline timings are in milliseconds. ")
             + "The frame column reports the first animation frame. The 120 ms sample records the visible target, "
             "old content or a blank view. Action rows show the first visible result. "
             "Typing includes 12 seconds of input.", "",
             "Rows rank by summed request time on the " + ("second run." if paired else "baseline.")
             + " Overlapping requests count separately. The last column ranks operations by mean elapsed time × count "
             "within each move.", "", f"Server CPU was {cpu} ms.", "",
             "| Move | Linked / visible messages + covers | First frame | First result | Settled | At 120 ms | Requests | Failed | Total ms | Costliest operations |",
             "|---|---:|---:|---:|---:|---|---:|---:|---:|---|"]
    for row in data["ranked_moves"]:
        a, b = row["before"], row.get("after", row["before"])
        name, counts = b["move"].replace("_", " "), "—"
        if "messages" in b:
            name += f" ({b['messages']} messages)"
            counts = f"{b['linked_count']} / {b['visible_count']} + {b['cover_count']}"
            left = "cover" if a["cover_first_count"] else "message"
            right = "cover" if b["cover_first_count"] else "message"
            counts += f" ({left} → {right})" if paired else f" ({left} first)"
            if b["departed_count"]:
                counts += " (first draw only, out of view at settle)"
        def pair(key):
            return f"{a[key]:.0f} → {b[key]:.0f}" if paired else f"{a[key]:.0f}"
        top = ", ".join(f"{op['name']} ×{op['count']} ({op['total_ms']:.0f} ms)" for op in b["ranked"][:3])
        cells = [name, counts, pair("first_frame_ms"), pair("first_card_ms"), pair("settled_ms"),
                 a["frame"] + " → " + b["frame"] if paired else a["frame"], pair("request_count"), pair("failed_count"), pair("elapsed_ms"), top or "—"]
        lines.append("| " + " | ".join(cells) + " |")
    return "\n".join(lines) + "\n"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("before", type=Path)
    parser.add_argument("after", type=Path, nargs="?")
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--max-regression-ms", type=float, help="fail if any first result slows by more than this amount")
    args = parser.parse_args()
    if args.max_regression_ms is not None and args.after is None:
        parser.error("a regression budget needs two runs")
    data = comparison(json.loads(args.before.read_bytes()), json.loads(args.after.read_bytes()) if args.after else None)
    print(json.dumps(data, indent=2, allow_nan=False) if args.json else markdown(data))
    if args.max_regression_ms is not None:
        limit = numeric(args.max_regression_ms)
        if any(r["delta_ms"] > limit for r in data["ranked_moves"]):
            raise SystemExit(1)
