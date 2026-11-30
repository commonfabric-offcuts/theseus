from __future__ import annotations

"""Verified scale seeds, warm page views and search under writes."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import contextlib
import json
import math
from pathlib import Path
from statistics import median
import subprocess
import sys
import tempfile
import threading
import time
from urllib.request import Request, urlopen
from unittest import mock

REPO = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(REPO), str(REPO / "tests")]
from fixtures.scale_1250 import Seed, construction_batch, copy_seed, open_seed, verify, verify_unread
from fixtures.scale_history import History, Shape, verify_history
from aim_next import Store
from aim_next import store as core
from aim_next.server import create_server

ARGS = {"topic_id": "target", "direction": "before", "limit": 30}
VIEW_ARGS = {"topic_messages": ARGS, "topic_unread": {"topic_id": "target"}}
SEARCH_COUNT = 6235
SEARCH_SAMPLES = 60
SEARCH_QUERIES = {"selective": '"Visible release 29"', "broad": "release"}


def diagnostic(root, view="topic_messages", args=None):
    args = VIEW_ARGS[view] if args is None else args
    store, ledger = open_seed(root)
    original, steps, statements = core._connect, [0], []
    def connect(*args, **kwargs):
        db, runtime = original(*args, **kwargs)
        db.set_progress_handler(lambda: steps.__setitem__(0, steps[0] + 1) or 0, 1)
        db.set_trace_callback(lambda sql: statements.append({"sql": sql, "at_step": steps[0]}))
        return db, runtime
    with mock.patch.object(core, "_connect", connect):
        answer = store.view("reader", view, args)
    assert "error" not in answer, answer
    for n, statement in enumerate(statements):
        statement["vm_steps"] = (statements[n + 1]["at_step"] if n + 1 < len(statements) else steps[0]) - statement["at_step"]
    return {"view": view, "args": args, "target_count": ledger["count"], "vm_steps": steps[0],
            "statements": statements, "scope": "Instrumented diagnostic; not uninstrumented request latency"}


def check_tags(root):
    root = Path(root).resolve()
    root.mkdir(parents=True, exist_ok=False)
    control = Seed(root / "control", SEARCH_COUNT)
    tagged_root = root / "tagged"
    path, ledger = copy_seed(control.root, tagged_root, keep_ledger=True)
    tagged, _ = open_seed(tagged_root)
    hold = {key: ledger["binding"][key] for key in ("authority_id", "authority_epoch")}
    roots = [row["id"] for row in ledger["messages"] if row["topic_id"] == "surrounding"][-80:]
    expected = {}
    with construction_batch(path):
        for index, identity in enumerate(roots):
            names = ["Tag %04d" % (number % 1000) for number in range(index * 15, (index + 1) * 15)]
            expected[identity] = set(names)
            for ordinal, name in enumerate(names):
                receipt = tagged.command("reader", {"v": 1, "instance_id": ledger["instance_id"],
                    "operation_id": "tags-check-%d-%d" % (index, ordinal), "kind": "stack.tag",
                    "target": {"message_id": identity}, "args": {"name": name, "applied": True},
                    "expected": {"authority": hold, "tag_revision": 0}})
                assert receipt["status"] == "committed", receipt
    args = {"topic_id": "surrounding", "direction": "before", "limit": 30}
    control_page = control.store.view("reader", "topic_messages", args)
    tagged_page = tagged.view("reader", "topic_messages", args)
    assert [item["id"] for item in control_page["items"]] == [item["id"] for item in tagged_page["items"]]
    assert len(tagged_page["items"]) == 30
    for empty, item in zip(control_page["items"], tagged_page["items"]):
        assert not empty["acts"].get("tags")
        assert {tag["name"] for tag in item["acts"]["tags"]} == expected[item["id"]]
    prefix = tagged.view("reader", "dossier_tag_names", {"workspace_id": "w", "prefix": "Tag 0", "limit": 10})
    assert [item["name"] for item in prefix["items"]] == ["Tag %04d" % number for number in range(10)]
    assert all(item["dossier_count"] == 2 for item in prefix["items"])
    report = {"history_messages": ledger["count"], "tagged_dossiers": len(roots), "tag_rows": 1200,
              "names_in_use": 1000, "feed_dossiers": 30, "prefix_names": len(prefix["items"])}
    search_cases = (("tagged", 'tag:"Tag 0000" surrounding'), ("untagged", "surrounding"))
    report["search"] = {}
    for label, query in search_cases:
        samples = []
        for _ in range(20):
            started = time.perf_counter_ns()
            answer = tagged.view("reader", "search", {"workspace_id": "w", "query": query, "kinds": ["dossier"]})
            elapsed = (time.perf_counter_ns() - started) / 1_000_000
            assert "error" not in answer, answer
            group = answer["groups"][0]
            if label == "tagged":
                assert not answer["partial"] and group["total"] == 2, answer
                assert {row["id"] for row in group["results"]} == {
                    identity for identity, names in expected.items() if "Tag 0000" in names}
            samples.append({"ms": elapsed, "partial": answer["partial"]})
        report["search"][label] = timings(samples)
    for name, path in (("control", control.root), ("tagged", tagged_root)):
        case = diagnostic(path, args=args)
        tag_query = [statement for statement in case["statements"] if "SELECT g.target_id,g.name_key" in statement["sql"]]
        assert len(tag_query) == 1, "one bulk tags query per feed page"
        report[name] = {"feed_vm_steps": case["vm_steps"], "tag_read_vm_steps": tag_query[0]["vm_steps"]}
    (root / "tags.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report))
    return 0


@contextlib.contextmanager
def served(root):
    store, ledger = open_seed(root)
    # The full ledger was verified before measurement. Request construction
    # uses the same fixed descriptor as the normal server, never the ledger.
    path, instance, binding = store.path, ledger["instance_id"], dict(ledger["binding"])
    factory = lambda: Store(path, instance, expected_binding=binding, tools=Path(root) / "empty-tools")
    server = create_server(factory, instance, "reader", REPO / "web", token="isolated-scale-1250")
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield {"origin": server.origin, "token": server.session_token, "instance_id": ledger["instance_id"]}
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)
        assert not thread.is_alive(), "Owned fixture server did not finish"


def run(root, node, view="topic_messages"):
    root = Path(root).resolve()
    root.mkdir(parents=True, exist_ok=False)
    started = time.monotonic()
    small, large = Seed(root / "small", 100), Seed(root / "large", 30000)
    correctness = {name: verify(root / name) for name in ("small", "large")}
    unread = {name: verify_unread(root / name) for name in ("small", "large")} if view == "topic_unread" else None
    setup_seconds = time.monotonic() - started
    diagnostics = {name: diagnostic(root / name, view=view) for name in ("small", "large")}
    (root / "diagnostics.json").write_text(json.dumps(diagnostics, indent=2))
    with served(small.root) as a, served(large.root) as b:
        if unread is not None:
            a["expected_unread"], b["expected_unread"] = unread["small"], unread["large"]
        config = {"small": a, "large": b, "view": view, "args": VIEW_ARGS[view], "stratum": "warm",
                  "scope": "topic_messages/before30 only" if view == "topic_messages" else "topic_unread/fixed-frontier only"}
        (root / "requests.json").write_text(json.dumps(config, indent=2))
        result = subprocess.run([node, str(REPO / "tools/scale_1250.mjs"), str(root / "requests.json"), str(root / "timing.json")])
    report = {"view": view, "setup_seconds": setup_seconds, "correctness": correctness, "unread_expected": unread, "timing_exit": result.returncode,
              "scope": "One declared warm-view stratum. Other views, cold/clone strata, whole actions and native retention are separate successors."}
    (root / "report.json").write_text(json.dumps(report, indent=2))
    return result.returncode


def request_json(server, endpoint, value, started=None):
    request = Request(
        server["origin"] + endpoint,
        data=json.dumps(value).encode(),
        headers={"Authorization": "Bearer " + server["token"],
                 "Origin": server["origin"], "Content-Type": "application/json"},
    )
    begin = time.perf_counter_ns()
    if started is not None:
        started.set()
    with urlopen(request, timeout=10) as response:
        answer = json.load(response)
    end = time.perf_counter_ns()
    if answer.get("instance_id") != server["instance_id"] or "error" in answer:
        raise ValueError(f"{endpoint} returned a different instance or an error: {answer}")
    return answer, begin, end


def search_sample(server, kind, newest, started=None):
    query = SEARCH_QUERIES[kind]
    args = {"query": query, "topic_id": "target", "kinds": ["dossier"], "limit": 5}
    answer, begin, end = request_json(server, "/api/view", {"name": "search", "args": args}, started)
    groups = answer["groups"]
    if (answer["query"] != query or answer["scope"] != {"topic": "target"}
            or type(answer["partial"]) is not bool or len(groups) != 1
            or groups[0]["kind"] != "dossier" or len(groups[0]["results"]) > args["limit"]):
        raise ValueError(f"Unexpected search result: {answer}")
    group = groups[0]
    if answer["partial"] and (group["total"] is not None or group["more"] is not None):
        raise ValueError("A partial search returned a complete count or cursor")
    if kind == "selective" and not answer["partial"]:
        matches = [row["match"].get("message_id") for row in group["results"]]
        if group["total"] != 1 or matches != [newest]:
            raise ValueError(f"Selective search missed the known fixture reply: {group}")
    return {"ms": (end - begin) / 1_000_000, "partial": answer["partial"],
            "rows": len(group["results"])}, begin, end


def measured_post(server, ledger, number, condition):
    authority = {key: ledger["binding"][key] for key in ("authority_id", "authority_epoch")}
    body = "The field team recorded the latest instrument readings and left a note for the next shift."
    envelope = {"v": 1, "instance_id": server["instance_id"], "operation_id": f"scale-search-{number}-{condition}",
                "kind": "message.post", "target": {"topic_id": "target"}, "expected": {"authority": authority},
                "args": {"body": body, "reply_to": ledger["first"]}}
    receipt, begin, end = request_json(server, "/api/command", envelope)
    if receipt.get("status") != "committed" or not receipt["result"].get("message_id"):
        raise ValueError(f"Fixture post did not commit: {receipt}")
    return {"ms": (end - begin) / 1_000_000, "message_id": receipt["result"]["message_id"]}, begin, end


def timings(rows):
    values = sorted(row["ms"] for row in rows)
    return {"samples": len(values), "median_ms": median(values),
            "p95_ms": values[math.ceil(.95 * len(values)) - 1]}


def run_search(root, fixture=None):
    root = Path(root).resolve()
    root.mkdir(parents=True, exist_ok=False)
    if fixture is None:
        copied = root / "search"
        Seed(copied, SEARCH_COUNT)
        proof = verify(copied)
        _, ledger = open_seed(copied)
        return measure_search(root, copied, proof, ledger)
    proof = verify_history(fixture)
    with tempfile.TemporaryDirectory(dir=root, prefix="copy-") as disposable:
        copied = Path(disposable) / "search"
        _, ledger = copy_seed(fixture, copied, keep_ledger=True)
        return measure_search(root, copied, proof, ledger)


def measure_search(root, copied, proof, ledger):
    newest = proof["frontier"][-1]
    queries = {kind: {"query": query, "records": []} for kind, query in SEARCH_QUERIES.items()}
    post_pairs = []
    with served(copied) as server, ThreadPoolExecutor(max_workers=1) as worker:
        for kind in queries:
            for _ in range(2):
                search_sample(server, kind, newest)
        for number in range(SEARCH_SAMPLES):
            order = tuple(queries) if number % 2 == 0 else tuple(reversed(queries))
            for kind in order:
                sample, _, _ = search_sample(server, kind, newest)
                queries[kind]["records"].append(sample)
        measured_post(server, ledger, -1, "warmup")
        for number in range(SEARCH_SAMPLES):
            order = ("idle", "concurrent") if number % 2 == 0 else ("concurrent", "idle")
            pair = {"number": number, "order": order}
            for condition in order:
                if condition == "idle":
                    pair[condition], _, _ = measured_post(server, ledger, number, condition)
                    continue
                started = threading.Event()
                read = worker.submit(search_sample, server, "broad", newest, started)
                if not started.wait(timeout=10):
                    raise TimeoutError("Concurrent search did not start")
                # Give the search a short lead before sending the write.
                time.sleep(.005)
                pair[condition], post_begin, post_end = measured_post(server, ledger, number, condition)
                pair["search"], search_begin, search_end = read.result()
                overlap = max(0, min(search_end, post_end) - max(search_begin, post_begin))
                pair["overlap_ms"] = overlap / 1_000_000
            post_pairs.append(pair)
    ids = {pair[condition]["message_id"] for pair in post_pairs for condition in ("idle", "concurrent")}
    if len(ids) != 2 * SEARCH_SAMPLES:
        raise ValueError("Duplicate fixture post receipts")

    for query in queries.values():
        rows = query["records"]
        partial = sum(row["partial"] for row in rows)
        query.update(timings(rows), partial_count=partial, partial_rate=partial / len(rows))
    overlaps = [pair for pair in post_pairs if pair["overlap_ms"] > 0]
    posts = {"attempted_pairs": len(post_pairs), "overlapping_pairs": len(overlaps), "records": post_pairs}
    if overlaps:
        idle = timings([pair["idle"] for pair in overlaps])
        concurrent = timings([pair["concurrent"] for pair in overlaps])
        posts.update(idle=idle, concurrent=concurrent,
                     median_delta_ms=concurrent["median_ms"] - idle["median_ms"],
                     p95_delta_ms=concurrent["p95_ms"] - idle["p95_ms"])
    report = {"stratum": "warm", "seed": proof, "queries": queries, "posts": posts,
              "scope": "Local fixture HTTP latency through JSON parsing. Overlap is timed at the client."}
    (root / "search.json").write_text(json.dumps(report, indent=2) + "\n")
    print(f"Search timing report: {root / 'search.json'} ({len(overlaps)}/{len(post_pairs)} post pairs overlapped)")
    return 0 if overlaps else 1


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["seed", "verify", "diagnose", "run", "search", "tags", "production", "verify-production"])
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--count", type=int, default=30000)
    parser.add_argument("--notebooks", type=int, default=Shape.notebooks)
    parser.add_argument("--topics", type=int, default=Shape.topics)
    parser.add_argument("--target-messages", type=int, default=Shape.target_messages)
    parser.add_argument("--random-seed", type=int, default=Shape.random_seed)
    parser.add_argument("--fixture", type=Path, help="A production-shaped seed to copy for the search timing run")
    parser.add_argument("--node", default="/opt/homebrew/bin/node")
    parser.add_argument("--view", choices=sorted(VIEW_ARGS), default="topic_messages")
    args = parser.parse_args()
    if args.fixture and args.mode != "search":
        parser.error("--fixture applies to search")
    if args.mode in ("production", "verify-production"):
        if args.mode == "production":
            if args.out.resolve().is_relative_to(REPO):
                parser.error("Keep the generated database outside the repository")
            History(args.out, Shape(args.count, args.notebooks, args.topics, args.target_messages, args.random_seed))
        print(json.dumps(verify_history(args.out), indent=2))
        return 0
    if args.mode == "search":
        if args.fixture and args.out.resolve().is_relative_to(REPO):
            parser.error("Keep the generated database outside the repository")
        return run_search(args.out, fixture=args.fixture)
    if args.mode == "tags":
        if args.out.resolve().is_relative_to(REPO):
            parser.error("Keep the generated database outside the repository")
        return check_tags(args.out)
    if args.mode == "run":
        return run(args.out, args.node, view=args.view)
    if args.mode == "seed":
        Seed(args.out, args.count)
    answer = diagnostic(args.out, view=args.view) if args.mode == "diagnose" else (
        verify_unread(args.out) if args.view == "topic_unread" else verify(args.out))
    print(json.dumps(answer, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
