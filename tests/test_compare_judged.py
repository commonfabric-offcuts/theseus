from __future__ import annotations

import hashlib
import inspect
import io
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import unittest
import zipfile

from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from aim_next import judgment
from tools import browser_parts, ci_input_reads, known_reds
from tools.landing import compare_judged


def _sha(char: str) -> str:
    return char * 40


def _make_zip(entries: dict[str, bytes | str], *, symlink_names: set[str] | None = None, dup_name: str | None = None) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for name, content in entries.items():
            raw = content.encode("utf-8") if isinstance(content, str) else content
            info = zipfile.ZipInfo(name)
            if symlink_names and name in symlink_names:
                info.external_attr = (stat.S_IFLNK | 0o777) << 16
            zf.writestr(info, raw)
            if dup_name and name == dup_name:
                zf.writestr(name, raw)
    return buf.getvalue()


def _zip_folder(folder: Path) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for path in sorted(folder.rglob("*")):
            if path.is_file():
                zf.write(path, arcname=str(path.relative_to(folder)))
    return buf.getvalue()


def _write_shard(
    run_dir: Path,
    shard_name: str,
    *,
    run_id: str,
    attempt: str = "1",
    event: str = "pull_request",
    merge_sha: str,
    merge_tree: str,
    merge_first_parent: str | None = None,
    head_sha: str | None = None,
    base_sha: str | None = None,
    steps: list[dict],
    required: list[str] | None = None,
    python_shard: dict | None = None,
    extra_files: dict[str, str | bytes] | None = None,
    tamper_digest: bool = False,
) -> Path:
    shard_dir = run_dir / shard_name
    shard_dir.mkdir(parents=True, exist_ok=True)
    summary = {
        "tool": "theseus-release-check",
        "commit": merge_sha,
        "tree_unchanged": True,
        "required": required if required is not None else [s["name"] for s in steps],
        "steps": steps,
        "passed": all(s.get("passed") is True for s in steps),
    }
    if python_shard is not None:
        summary["python_shard"] = python_shard
    summary_bytes = json.dumps(summary, indent=1).encode("utf-8")
    (shard_dir / "summary.json").write_bytes(summary_bytes)
    digest = hashlib.sha256(summary_bytes).hexdigest()
    if tamper_digest:
        digest = "0" * 64
    merge_obj = {"sha": merge_sha, "tree": merge_tree}
    if merge_first_parent:
        merge_obj["first_parent"] = merge_first_parent
    receipt = {
        "run": {"id": run_id, "attempt": attempt, "workflow": "Checks", "event": event},
        "shard": {"name": shard_name, "steps": [s["name"] for s in steps]},
        "base": {"ref": "release/first-01" if base_sha else None, "sha": base_sha},
        "head": {"ref": "test", "sha": head_sha or merge_sha},
        "merge": merge_obj,
        "summary_sha256": digest,
    }
    (shard_dir / "run.json").write_text(json.dumps(receipt, indent=1), encoding="utf-8")
    for rel, content in (extra_files or {}).items():
        path = shard_dir / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        if isinstance(content, bytes):
            path.write_bytes(content)
        else:
            path.write_text(content, encoding="utf-8")
    return shard_dir


class CompareJudgedClassificationTest(unittest.TestCase):
    def test_tool_and_tests_are_ordinary_and_have_no_undeclared_reads(self):
        self.assertEqual(
            judgment.guarded(["tools/landing/compare_judged.py", "tests/test_compare_judged.py"]),
            [],
        )
        source = inspect.getsource(sys.modules[__name__])
        calls, _ = ci_input_reads.read_calls("tests/test_compare_judged.py", source)
        self.assertEqual(calls, {})


class ControlSelectionTest(unittest.TestCase):
    def test_selects_latest_completed_first_attempt_on_exact_tree(self):
        live_sha = _sha("a")
        live_tree = _sha("1")
        other_sha = _sha("b")
        other_tree = _sha("2")
        same_tree_sha = _sha("c")
        runs = [
            {
                "id": 500,
                "event": "push",
                "head_branch": "release/first-01",
                "status": "in_progress",
                "conclusion": None,
                "run_attempt": 1,
                "head_sha": live_sha,
                "updated_at": "2026-12-11T18:40:00Z",
                "head_commit": {"tree_id": live_tree},
            },
            {
                "id": 499,
                "event": "push",
                "head_branch": "release/first-01",
                "status": "completed",
                "conclusion": "failure",
                "run_attempt": 2,
                "head_sha": live_sha,
                "updated_at": "2026-12-11T18:35:00Z",
                "head_commit": {"tree_id": live_tree},
            },
            {
                "id": 498,
                "event": "push",
                "head_branch": "release/first-01",
                "status": "completed",
                "conclusion": "cancelled",
                "run_attempt": 1,
                "head_sha": live_sha,
                "updated_at": "2026-12-11T18:32:00Z",
                "head_commit": {"tree_id": live_tree},
            },
            {
                "id": 497,
                "event": "push",
                "head_branch": "release/first-01",
                "status": "completed",
                "conclusion": "failure",
                "run_attempt": 1,
                "head_sha": live_sha,
                "updated_at": "2026-12-11T19:07:33Z",
                "head_commit": {"tree_id": live_tree},
            },
            {
                "id": 496,
                "event": "push",
                "head_branch": "release/first-01",
                "status": "completed",
                "conclusion": "failure",
                "run_attempt": 1,
                "head_sha": other_sha,
                "updated_at": "2026-12-11T18:00:00Z",
                "head_commit": {"tree_id": other_tree},
            },
            {
                "id": 495,
                "event": "push",
                "head_branch": "release/first-01",
                "status": "completed",
                "conclusion": "failure",
                "run_attempt": 1,
                "head_sha": same_tree_sha,
                "updated_at": "2026-12-11T17:24:41Z",
                "head_commit": {"tree_id": live_tree},
            },
        ]
        trees = {live_sha: live_tree, other_sha: other_tree, same_tree_sha: live_tree}
        chosen, skipped = compare_judged.select_control_run(
            runs,
            live_sha=live_sha,
            live_tree=live_tree,
            tree_of=trees.get,
            before="2026-12-11T18:31:05Z",
        )
        self.assertIsNotNone(chosen)
        self.assertEqual(chosen["id"], 495)
        self.assertEqual(chosen["resolved_tree"], live_tree)
        reasons = {row["id"]: row["reason"] for row in skipped}
        self.assertEqual(reasons[500], "status=in_progress")
        self.assertEqual(reasons[499], "run_attempt=2")
        self.assertEqual(reasons[498], "conclusion=cancelled")
        self.assertTrue(reasons[497].startswith("finished_after_cutoff"))
        self.assertTrue(reasons[496].startswith("different_tree"))

    def test_rejects_boolean_attempt_wrong_branch_wrong_event_and_mismatched_tree(self):
        live_sha = _sha("d")
        live_tree = _sha("3")
        wrong_tree = _sha("4")
        runs = [
            {
                "id": 10,
                "event": "pull_request",
                "head_branch": "release/first-01",
                "status": "completed",
                "conclusion": "success",
                "run_attempt": 1,
                "head_sha": live_sha,
                "updated_at": "2026-12-11T17:00:00Z",
            },
            {
                "id": 11,
                "event": "push",
                "head_branch": "codex/aim-next",
                "status": "completed",
                "conclusion": "success",
                "run_attempt": 1,
                "head_sha": live_sha,
                "updated_at": "2026-12-11T17:00:00Z",
            },
            {
                "id": 12,
                "event": "push",
                "head_branch": "release/first-01",
                "status": "completed",
                "conclusion": "success",
                "run_attempt": True,
                "head_sha": live_sha,
                "updated_at": "2026-12-11T17:00:00Z",
            },
            {
                "id": 13,
                "event": "push",
                "head_branch": "release/first-01",
                "status": "completed",
                "conclusion": "success",
                "run_attempt": 1,
                "head_sha": live_sha,
                "updated_at": "2026-12-11T17:00:00Z",
                "head_commit": {"tree_id": wrong_tree},
            },
        ]
        chosen, skipped = compare_judged.select_control_run(
            runs,
            live_sha=live_sha,
            live_tree=live_tree,
            tree_of=None,
        )
        self.assertIsNone(chosen)
        reasons = {s["id"]: s["reason"] for s in skipped}
        self.assertEqual(reasons[10], "event=pull_request")
        self.assertEqual(reasons[11], "branch=codex/aim-next")
        self.assertEqual(reasons[12], "run_attempt=True")
        self.assertTrue(reasons[13].startswith("different_tree"))


class ZipFilteringTest(unittest.TestCase):
    def test_extracts_only_json_and_logs_and_blocks_traversal(self):
        raw = _make_zip(
            {
                "run.json": '{"ok": true}',
                "summary.json": '{"steps": []}',
                "python-units.log": "Ran 1 test in 0.01s\n\nOK\n",
                "native/reading/native.json": '{"browserClosed": true, "results": []}',
                "native/reading/screenshot.png": b"\x89PNG\r\n\x1a\nfake",
                "native/reading/trace.webm": b"video",
                "pyc/foo.pyc": b"bytecode",
                "replay/candidate-1/replay.json": '{"agents": {}}',
                "../escape.json": "bad",
                "/abs/escape.json": "bad",
            }
        )
        with tempfile.TemporaryDirectory() as tmp:
            dest = Path(tmp) / "check-0"
            extracted = compare_judged.extract_artifact_zip(raw, dest)
            self.assertEqual(
                extracted,
                [
                    "native/reading/native.json",
                    "python-units.log",
                    "replay/candidate-1/replay.json",
                    "run.json",
                    "summary.json",
                ],
            )
            self.assertFalse((dest / "native/reading/screenshot.png").exists())
            self.assertFalse((dest / "pyc/foo.pyc").exists())
            self.assertFalse((Path(tmp) / "escape.json").exists())

    def test_rejects_symlinks_duplicates_and_oversized_members(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            sym_zip = _make_zip({"run.json": "target"}, symlink_names={"run.json"})
            with self.assertRaises(compare_judged.Refused):
                compare_judged.extract_artifact_zip(sym_zip, base / "sym")

            dup_zip = _make_zip({"run.json": "{}"}, dup_name="run.json")
            with self.assertRaises(compare_judged.Refused):
                compare_judged.extract_artifact_zip(dup_zip, base / "dup")

            big_zip = _make_zip({"run.json": "x" * 2048})
            with self.assertRaises(compare_judged.Refused):
                compare_judged.extract_artifact_zip(big_zip, base / "big", max_member_bytes=512)

            with self.assertRaises(compare_judged.Refused):
                compare_judged.extract_artifact_zip(b"not a zip", base / "bad")


class NormalizationTest(unittest.TestCase):
    def test_browser_normalization_handles_dynamic_tokens_without_hiding_real_diffs(self):
        err_a = (
            "AssertionError: http://127.0.0.1:51234/b/abcdef0123456789abcd/app.mjs:12:4 "
            "Message 1907 (m-0123456789abcdef0123456789abcdef) 'seq': 44 "
            'until 6:57 PM Worked on at 4:5 {"scriptId":"19","timestamp":17654.12,"exceptionId":4,"path":"/tmp/x","status":500}\n'
            "    at file:///Users/runner/work/theseus/theseus/tests/topic_reading_native.mjs:88:5\n"
            "then, Error: cleanup failed"
        )
        err_b = (
            "AssertionError: http://127.0.0.1:61999/b/99999999999999abcdef/app.mjs:99:1 "
            "Message 1917 (m-fedcba9876543210fedcba9876543210) 'seq': 51 "
            'until 5:17 PM Worked on at 6: {"scriptId":"42","timestamp":99999.88,"exceptionId":9,"path":"/tmp/y","status":500}\n'
            "    at file:///Users/runner/work/theseus/theseus/tests/topic_reading_native.mjs:104:9\n"
            "then, Error: cleanup failed"
        )
        na = compare_judged.normalize_browser_error(err_a)
        nb = compare_judged.normalize_browser_error(err_b)
        self.assertEqual(na, nb)
        # Non-greedy path replacement preserves trailing JSON fields & cleanup errors
        self.assertIn('"status":500', na)
        self.assertIn("then, Error: cleanup failed", na)

        # Distinct real assertion values (including integer seconds) must NOT collapse
        self.assertNotEqual(
            compare_judged.normalize_browser_error("AssertionError: opened plainly: the page's modules are listed (3)"),
            compare_judged.normalize_browser_error("AssertionError: opened plainly: the page's modules are listed (4)"),
        )
        self.assertNotEqual(
            compare_judged.normalize_browser_error("AssertionError: expected timeout 5s"),
            compare_judged.normalize_browser_error("AssertionError: expected timeout 30s"),
        )
        self.assertNotEqual(
            compare_judged.normalize_browser_error('Error: {"path":"/tmp/a","status":500}'),
            compare_judged.normalize_browser_error('Error: {"path":"/tmp/a","status":200}'),
        )

    def test_python_subtest_id_set_diff_and_singular_run_parsing(self):
        id_a = (
            "test_real_trusted_parent_cli_argv_and_present_missing_role_settings "
            "(test_destination_seats.SeatCase) "
            '(root="/Users/runner/work/theseus/theseus/.1332 A [x]-yctrggj0")'
        )
        id_b = (
            "test_real_trusted_parent_cli_argv_and_present_missing_role_settings "
            "(test_destination_seats.SeatCase) "
            '(root="/Users/runner/work/theseus/theseus/.1332 A [x]-akn5occo")'
        )
        self.assertEqual(
            compare_judged.normalize_python_test_id(id_a),
            compare_judged.normalize_python_test_id(id_b),
        )
        tb_a = (
            "Traceback (most recent call last):\n"
            '  File "/Users/runner/work/theseus/theseus/tests/test_stacks.py", line 10, in test_x\n'
            "    self.assertEqual(a, b)\n"
            "AssertionError: Items in the first set but not the second:\n"
            "    'alpha'\n"
            "    'beta'\n"
        )
        tb_b = (
            "Traceback (most recent call last):\n"
            '  File "/Users/runner/work/theseus/theseus/tests/test_stacks.py", line 12, in test_x\n'
            "    self.assertEqual(a, b)\n"
            "AssertionError: Items in the first set but not the second:\n"
            "    'beta'\n"
            "    'alpha'\n"
        )
        self.assertEqual(
            compare_judged.normalize_python_cause("FAIL", tb_a),
            compare_judged.normalize_python_cause("FAIL", tb_b),
        )
        tb_float = (
            "Traceback (most recent call last):\n"
            '  File "/Users/runner/work/theseus/theseus/tests/test_kept_idle_934.py", line 55, in test_drip\n'
            "    self.assertLess(elapsed, 0.55)\n"
            "AssertionError: 0.5870659579999256 not less than 0.55\n"
        )
        norm = compare_judged.normalize_python_cause("FAIL", tb_float)
        self.assertIn("0.5870659579999256", norm)
        self.assertNotIn("<hex>", norm)

        # Singular "Ran 1 test" log AND docstring-bearing test failure both parse cleanly
        single_log = (
            "======================================================================\n"
            "FAIL: test_one (test_mod.Case)\n"
            "One-line docstring describing the test.\n"
            "----------------------------------------------------------------------\n"
            "Traceback (most recent call last):\n"
            '  File "/tmp/test_mod.py", line 5, in test_one\n'
            "    self.fail('boom')\n"
            "AssertionError: boom\n"
            "\n"
            "----------------------------------------------------------------------\n"
            "Ran 1 test in 0.010s\n\nFAILED (failures=1)\n"
            '{"slowest": []}\n'
        )
        parsed = compare_judged.parse_python_failures(single_log)
        self.assertIn("test_one (test_mod.Case)", parsed)
        self.assertNotIn("slowest", parsed["test_one (test_mod.Case)"][0][1])

        # Frozen frame without source line preserves exception header
        frozen_tb = (
            "Traceback (most recent call last):\n"
            '  File "<frozen importlib._bootstrap>", line 241, in _call_with_frames_removed\n'
            "ImportError: cannot import name 'missing'\n"
            "extra detail line\n"
        )
        self.assertIn("ImportError: cannot import name 'missing'", compare_judged.normalize_python_cause("ERROR", frozen_tb))


class MultiShardComparisonAndPollingTest(unittest.TestCase):
    def test_multi_part_browser_comparison_needs_all_consistent_parts(self):
        name = 'native-reading'
        cuts = list(browser_parts.GROUP_STARTS[name][:3])
        parts = [(f'check-{i - 1}', {'browser_part': {'index': i, 'cuts': cuts}}) for i in range(1, 5)]
        run = compare_judged.RunEvidence(label='candidate')

        def problems(entries):
            run.step_entries[name] = entries
            return compare_judged._completeness_problems(run, run.merged_steps(), 'candidate')

        self.assertEqual(problems(parts[::-1]), [])
        for bad in (parts[:-1], parts[:2], parts + parts[-1:], parts + [('whole', {})],
                    parts[:3] + [('wrong', {'browser_part': {'index': 4, 'cuts': cuts[::-1]}})]):
            self.assertTrue(any('incomplete browser_parts' in problem for problem in problems(bad)))

        run.planned_shards = [{'browser_parts': {name: step['browser_part']}} for _, step in parts]
        run.processed_shards = [shard for shard, _ in parts]
        self.assertEqual(problems(parts), [])
        run.planned_shards.reverse()
        self.assertTrue(any('differ from plan' in problem for problem in problems(parts)))

    def _build_synthetic_run(
        self,
        root: Path,
        *,
        run_id: str,
        event: str,
        merge_sha: str,
        merge_tree: str,
        merge_first_parent: str | None = None,
        base_sha: str | None = None,
        extra_py_fail: bool = False,
        changed_py_cause: bool = False,
        extra_browser_fail: bool = False,
        changed_browser_cause: bool = False,
        escaped_mutation: bool = False,
        omit_rail_part2: bool = False,
        omit_py_shard2: bool = False,
        wake_lost: int = 0,
        tamper_shard: bool = False,
    ) -> Path:
        required = ["python-units", "node-units", "deploy-refusals", "native-rail", "native-reader-mutations", "wake-replay"]
        part1_results = [
            {
                "name": "rail shared red",
                "passed": False,
                "error": "AssertionError: Message 100 at 6:01 PM"
                if not changed_browser_cause
                else "Error: Timed out: different",
            },
            {
                "name": "rail part1 green",
                "passed": not extra_browser_fail,
                **({"error": "Error: Timed out: cand flake"} if extra_browser_fail else {}),
            },
        ]
        part2_results = [{"name": "rail part2 green", "passed": True}]
        _write_shard(
            root,
            "check-0",
            run_id=run_id,
            event=event,
            merge_sha=merge_sha,
            merge_tree=merge_tree,
            merge_first_parent=merge_first_parent,
            base_sha=base_sha,
            required=required,
            steps=[{"name": "native-rail", "exit": 1, "passed": False, "browser_part": {"index": 1}}],
            extra_files={
                "native/rail/native.json": json.dumps(
                    {
                        "browserClosed": True,
                        "fixtureExitCode": 0,
                        "fixtureExitSignal": None,
                        "bodyCompleted": True,
                        "bodyError": None,
                        "results": part1_results,
                    }
                ),
                "native-rail.log": known_reds.END_LINE + "\n",
            },
            tamper_digest=tamper_shard,
        )
        if not omit_rail_part2:
            _write_shard(
                root,
                "check-1",
                run_id=run_id,
                event=event,
                merge_sha=merge_sha,
                merge_tree=merge_tree,
                merge_first_parent=merge_first_parent,
                base_sha=base_sha,
                required=required,
                steps=[{"name": "native-rail", "exit": 0, "passed": True, "browser_part": {"index": 2}}],
                extra_files={
                    "native/rail/native.json": json.dumps(
                        {
                            "browserClosed": True,
                            "fixtureExitCode": 0,
                            "fixtureExitSignal": None,
                            "bodyCompleted": True,
                            "bodyError": None,
                            "results": part2_results,
                        }
                    )
                },
            )
        py_msg = "AssertionError: different cause" if changed_py_cause else "AssertionError: same"
        py_shard1_log = (
            "======================================================================\n"
            'FAIL: test_shared (test_destination_seats.SeatCase) (root="/Users/runner/work/theseus/theseus/.1332 [x]-abcd1234")\n'
            "----------------------------------------------------------------------\n"
            "Traceback (most recent call last):\n"
            '  File "/Users/runner/work/theseus/theseus/tests/test_destination_seats.py", line 10, in test_shared\n'
            "    self.fail('same')\n"
            f"{py_msg}\n\n"
            "----------------------------------------------------------------------\n"
            "Ran 10 tests in 1.2s\n\nFAILED (failures=1)\n"
        )
        if extra_py_fail:
            py_shard2_log = (
                "======================================================================\n"
                "FAIL: test_flake (test_kept_idle_934.KeptIdleCase)\n"
                "----------------------------------------------------------------------\n"
                "Traceback (most recent call last):\n"
                '  File "/Users/runner/work/theseus/theseus/tests/test_kept_idle_934.py", line 20, in test_flake\n'
                "    self.assertLess(0.59, 0.55)\n"
                "AssertionError: 0.59 not less than 0.55\n\n"
                "----------------------------------------------------------------------\n"
                "Ran 8 tests in 0.8s\n\nFAILED (failures=1)\n"
            )
            py2_pass = False
        else:
            py_shard2_log = "----------------------------------------------------------------------\nRan 8 tests in 0.8s\n\nOK\n"
            py2_pass = True

        _write_shard(
            root,
            "check-2",
            run_id=run_id,
            event=event,
            merge_sha=merge_sha,
            merge_tree=merge_tree,
            merge_first_parent=merge_first_parent,
            base_sha=base_sha,
            required=required,
            python_shard={"index": 1, "total": 2, "files": ["tests/test_destination_seats.py"]},
            steps=[{"name": "python-units", "exit": 1, "passed": False}],
            extra_files={"python-units.log": py_shard1_log},
        )
        if not omit_py_shard2:
            _write_shard(
                root,
                "check-3",
                run_id=run_id,
                event=event,
                merge_sha=merge_sha,
                merge_tree=merge_tree,
                merge_first_parent=merge_first_parent,
                base_sha=base_sha,
                required=required,
                python_shard={"index": 2, "total": 2, "files": ["tests/test_kept_idle_934.py"]},
                steps=[{"name": "python-units", "exit": 0 if py2_pass else 1, "passed": py2_pass}],
                extra_files={"python-units.log": py_shard2_log},
            )
        node_tap = (
            "TAP version 13\n"
            "not ok 1 - shared node red\n"
            "  ---\n"
            "  failureType: 'testCodeFailure'\n"
            "  error: 'boom at /Users/runner/work/theseus/theseus/a.mjs:10:2'\n"
            "  code: 'ERR_ASSERTION'\n"
            "  ...\n"
            "# tests 2\n# pass 1\n# fail 1\n# cancelled 0\n"
        )
        mut_row = (
            {"name": "mut-1", "phase": "mutated", "expectedFailure": True, "passed": True, "mutationCaught": False, "error": None}
            if escaped_mutation
            else {"name": "mut-1", "phase": "mutated", "expectedFailure": True, "passed": False, "mutationCaught": True, "error": "caught"}
        )
        _write_shard(
            root,
            "check-4",
            run_id=run_id,
            event=event,
            merge_sha=merge_sha,
            merge_tree=merge_tree,
            merge_first_parent=merge_first_parent,
            base_sha=base_sha,
            required=required,
            steps=[
                {"name": "node-units", "exit": 1, "passed": False},
                {"name": "deploy-refusals", "exit": 0, "passed": True},
                {"name": "native-reader-mutations", "exit": 1 if escaped_mutation else 0, "passed": not escaped_mutation},
                {
                    "name": "wake-replay",
                    "exit": 1 if wake_lost else 0,
                    "passed": not wake_lost,
                    "counts": {"tests": 1, "pass": 0 if wake_lost else 1},
                    "series": {"agent": {"runs": 1, "wakes": 3, "lost": [1200] * wake_lost, "median": 1.0}},
                },
            ],
            extra_files={
                "node-units.log": node_tap,
                "deploy-refusals.log": "Ran 5 tests in 0.1s\n\nOK\n",
                "native/reader-mutations/results.json": json.dumps({"closed": True, "results": [mut_row]}),
            },
        )
        return root

    def test_merges_split_browser_parts_and_python_shards_cleanly(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            ctrl_dir = self._build_synthetic_run(
                base / "ctrl", run_id="100", event="push", merge_sha=_sha("a"), merge_tree=_sha("1")
            )
            cand_dir = self._build_synthetic_run(
                base / "cand",
                run_id="101",
                event="pull_request",
                merge_sha=_sha("b"),
                merge_tree=_sha("2"),
                merge_first_parent=_sha("a"),
                base_sha=_sha("a"),
                extra_py_fail=True,
                changed_py_cause=True,
                extra_browser_fail=True,
                changed_browser_cause=True,
            )
            ctrl = compare_judged.load_run_directory(ctrl_dir, label="control", expected_event="push")
            cand = compare_judged.load_run_directory(cand_dir, label="candidate")
            comp = compare_judged.compare_evidence(cand, ctrl, complete=True)
            self.assertEqual(comp["status"], "needs_replay")
            self.assertEqual(comp["steps"]["completed_candidate"], 6)
            self.assertEqual(comp["steps"]["completed_control"], 6)
            self.assertEqual(comp["browser"]["candidate_cases"], 4)
            self.assertEqual(comp["browser"]["candidate_only_count"], 1)
            self.assertEqual(comp["browser"]["changed_causes_count"], 1)
            self.assertEqual(comp["python_units"]["candidate_counts"]["tests"], 18)
            self.assertEqual(comp["python_units"]["candidate_only_count"], 1)
            self.assertEqual(comp["python_units"]["changed_causes_count"], 1)

            # Resolving only cand_only + browser_changed STILL leaves py_changed -> needs_replay
            partial_replays = [
                {"kind": "python", "step": "python-units", "item": comp["python_units"]["candidate_only"][0]["test_id"], "verdict": "resolved"},
                {"kind": "browser", "step": "native-rail", "item": "rail part1 green", "phase": None, "engine": None, "expected_failure": False, "verdict": "resolved"},
                {"kind": "browser_changed", "step": "native-rail", "item": "rail shared red", "phase": None, "engine": None, "expected_failure": False, "verdict": "resolved"},
            ]
            still_needs = compare_judged.compare_evidence(cand, ctrl, complete=True, replays=partial_replays)
            self.assertEqual(still_needs["status"], "needs_replay")

            # Once py_changed is also resolved -> explained_by_replay
            full_replays = partial_replays + [
                {"kind": "python_changed", "step": "python-units", "item": comp["python_units"]["changed_causes"][0]["test_id"], "verdict": "resolved"},
            ]
            explained = compare_judged.compare_evidence(cand, ctrl, complete=True, replays=full_replays)
            self.assertEqual(explained["status"], "explained_by_replay")

    def test_catches_escaped_mutation_missing_parts_missing_py_shard_wake_loss_and_stale_base(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            ctrl_dir = self._build_synthetic_run(
                base / "ctrl", run_id="100", event="push", merge_sha=_sha("a"), merge_tree=_sha("1")
            )
            ctrl = compare_judged.load_run_directory(ctrl_dir, label="control", expected_event="push")

            # 1. Escaped expectedFailure mutation must fail (NOT pass!)
            mut_dir = self._build_synthetic_run(
                base / "cand_mut", run_id="102", event="pull_request", merge_sha=_sha("b"), merge_tree=_sha("2"),
                merge_first_parent=_sha("a"), base_sha=_sha("a"), escaped_mutation=True,
            )
            mut_comp = compare_judged.compare_evidence(compare_judged.load_run_directory(mut_dir, label="candidate"), ctrl)
            self.assertEqual(mut_comp["status"], "regression")
            self.assertEqual(mut_comp["browser"]["candidate_only_count"], 1)
            self.assertEqual(mut_comp["browser"]["candidate_only"][0]["case"], "mut-1")

            # 2. Missing browser_parts half 2 must NOT be clean
            half_dir = self._build_synthetic_run(
                base / "cand_half", run_id="103", event="pull_request", merge_sha=_sha("b"), merge_tree=_sha("2"),
                merge_first_parent=_sha("a"), base_sha=_sha("a"), omit_rail_part2=True,
            )
            half_comp = compare_judged.compare_evidence(compare_judged.load_run_directory(half_dir, label="candidate"), ctrl)
            self.assertEqual(half_comp["status"], "regression")
            self.assertTrue(any("browser_parts" in p for p in half_comp["hard_problems"]))

            # 3. Missing python-units shard 2 must NOT be clean
            py_dir = self._build_synthetic_run(
                base / "cand_py", run_id="104", event="pull_request", merge_sha=_sha("b"), merge_tree=_sha("2"),
                merge_first_parent=_sha("a"), base_sha=_sha("a"), omit_py_shard2=True,
            )
            py_comp = compare_judged.compare_evidence(compare_judged.load_run_directory(py_dir, label="candidate"), ctrl)
            self.assertEqual(py_comp["status"], "regression")
            self.assertTrue(any("python-units shards incomplete" in p for p in py_comp["hard_problems"]))

            # 4. Wake-replay lost wakes read from real `series` schema
            wake_dir = self._build_synthetic_run(
                base / "cand_wake", run_id="105", event="pull_request", merge_sha=_sha("b"), merge_tree=_sha("2"),
                merge_first_parent=_sha("a"), base_sha=_sha("a"), wake_lost=2,
            )
            wake_comp = compare_judged.compare_evidence(compare_judged.load_run_directory(wake_dir, label="candidate"), ctrl)
            self.assertEqual(wake_comp["status"], "regression")
            self.assertEqual(wake_comp["wake_replay"]["candidate_lost_wakes"], 2)

            # 5. Stale PR merge.first_parent != PR base.sha flagged
            stale_dir = self._build_synthetic_run(
                base / "cand_stale", run_id="106", event="pull_request", merge_sha=_sha("b"), merge_tree=_sha("2"),
                merge_first_parent=_sha("9"), base_sha=_sha("a"),
            )
            stale_comp = compare_judged.compare_evidence(compare_judged.load_run_directory(stale_dir, label="candidate"), ctrl)
            self.assertEqual(stale_comp["status"], "regression")
            self.assertTrue(any("stale PR merge" in p for p in stale_comp["hard_problems"]))

            # 6. Stale PR cleanly merged onto older Live B1 (tree T9) vs control B2 (tree T1)
            old_base_dir = self._build_synthetic_run(
                base / "cand_old_base", run_id="107", event="pull_request", merge_sha=_sha("b"), merge_tree=_sha("2"),
                merge_first_parent=_sha("9"), base_sha=_sha("9"),
            )
            old_base_comp = compare_judged.compare_evidence(
                compare_judged.load_run_directory(old_base_dir, label="candidate"),
                ctrl,
                candidate_base_tree=_sha("9"),
            )
            self.assertEqual(old_base_comp["status"], "regression")
            self.assertTrue(any("stale PR base" in p for p in old_base_comp["hard_problems"]))

            # 7. Valid same-tree control reuse (different commit SHA, identical tree T1) is clean!
            same_tree_comp = compare_judged.compare_evidence(
                compare_judged.load_run_directory(old_base_dir, label="candidate"),
                ctrl,
                candidate_base_tree=_sha("1"),
            )
            self.assertEqual(same_tree_comp["status"], "clean")

            # 8. Control usability helper rejects incomplete/missing-part controls for fallback
            self.assertTrue(compare_judged._control_unusable_reasons(compare_judged.load_run_directory(half_dir, label="control")))
            self.assertEqual(compare_judged._control_unusable_reasons(ctrl), [])

    def test_tampered_shard_digest_triggers_integrity_error_exit_2(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            ctrl_dir = self._build_synthetic_run(
                base / "ctrl", run_id="100", event="push", merge_sha=_sha("a"), merge_tree=_sha("1")
            )
            cand_dir = self._build_synthetic_run(
                base / "cand",
                run_id="101",
                event="pull_request",
                merge_sha=_sha("b"),
                merge_tree=_sha("2"),
                merge_first_parent=_sha("a"),
                base_sha=_sha("a"),
                tamper_shard=True,
            )
            out_json = base / "receipt.json"
            rc = compare_judged.main(
                ["--candidate-dir", str(cand_dir), "--control-dir", str(ctrl_dir), "--out", str(out_json)]
            )
            self.assertEqual(rc, 2)
            receipt = compare_judged._read_json(out_json)
            self.assertEqual(receipt["status"], "integrity_error")
            self.assertTrue(any("summary_sha256 mismatch" in e for e in receipt["steps"]["integrity_errors_candidate"]))

    def test_incremental_poll_queues_replays_and_cancels_on_abort(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            ctrl_dir = self._build_synthetic_run(
                base / "ctrl", run_id="200", event="push", merge_sha=_sha("a"), merge_tree=_sha("1")
            )
            cand_src = self._build_synthetic_run(
                base / "cand_src",
                run_id="201",
                event="pull_request",
                merge_sha=_sha("b"),
                merge_tree=_sha("2"),
                merge_first_parent=_sha("a"),
                base_sha=_sha("a"),
                extra_py_fail=True,
                extra_browser_fail=True,
            )
            ctrl = compare_judged.load_run_directory(ctrl_dir, label="control", expected_event="push")
            zips = {idx + 1: _zip_folder(cand_src / f"check-{idx}") for idx in range(5)}
            poll_calls = {"n": 0}

            class FakeClient:
                def get_run(self, _run_id):
                    poll_calls["n"] += 1
                    return {"id": 201, "status": "in_progress" if poll_calls["n"] == 1 else "completed", "conclusion": "failure", "run_attempt": 1}

                def list_artifacts(self, _run_id):
                    if poll_calls["n"] == 1:
                        return [
                            {"id": 1, "name": "check-0", "expired": False},
                            {"id": 4, "name": "check-3", "expired": False},
                        ]
                    return [{"id": i + 1, "name": f"check-{i}", "expired": False} for i in range(5)]

                def download_artifact_zip(self, art_id):
                    return zips[art_id]

            class FakeReplayer:
                def replay_python(self, item, *, kind="python"):
                    return {"kind": kind, "step": "python-units", "item": item["test_id"], "verdict": "resolved"}

                def replay_browser(self, item, *, kind="browser"):
                    return {
                        "kind": kind,
                        "step": item["step"],
                        "item": item["case"],
                        "phase": item.get("phase"),
                        "engine": item.get("engine"),
                        "expected_failure": item.get("expected_failure", False),
                        "verdict": "resolved",
                    }

            cand, replays, meta = compare_judged.poll_and_compare(
                FakeClient(),
                candidate_run_id=201,
                control=ctrl,
                cache_dir=base / "cache",
                poll=True,
                poll_interval=0.01,
                poll_timeout=10.0,
                replayer=FakeReplayer(),
                progress=lambda *_a, **_kw: None,
            )
            self.assertEqual(meta["status"], "completed")
            self.assertEqual(len(cand.processed_shards), 5)
            self.assertEqual(len(replays), 2)
            comp = compare_judged.compare_evidence(cand, ctrl, complete=True, replays=replays)
            self.assertEqual(comp["status"], "explained_by_replay")
            self.assertTrue(comp["advisory"])

            # Verify poll abort raises Refused cleanly and does not swallow errors
            class HangingClient:
                def get_run(self, _run_id):
                    return {"id": 202, "status": "in_progress"}

                def list_artifacts(self, _run_id):
                    return []

            with self.assertRaises(compare_judged.Refused):
                compare_judged.poll_and_compare(
                    HangingClient(),
                    candidate_run_id=202,
                    control=ctrl,
                    cache_dir=base / "cache2",
                    poll=True,
                    poll_interval=0.01,
                    poll_timeout=0.02,
                    replayer=FakeReplayer(),
                    progress=lambda *_a, **_kw: None,
                )


class LocalReplayerSafetyTest(unittest.TestCase):
    def test_double_crash_or_missing_case_never_marks_resolved(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            replayer = compare_judged.LocalReplayer(
                candidate_repo=base,
                base_repo=base,
                lane_lock=base / "lane_lock.py",
                node_bin="/usr/bin/node",
                chrome_bin="/Chrome/Google Chrome for Testing",
                repeats=1,
            )
            # Simulate double crash (exit 1, no output / no native.json)
            replayer._run_locked = lambda *_a, **_kw: (1, "", False)
            py_res = replayer.replay_python({"test_id": "test_x (mod.Case)", "target": "mod.Case.test_x"})
            self.assertEqual(py_res["verdict"], "unresolved")
            br_res = replayer.replay_browser({"step": "native-rail", "case": "rail case"})
            self.assertEqual(br_res["verdict"], "unresolved")
            # Mutating reader mode is skipped to protect clean checkout
            mut_res = replayer.replay_browser({"step": "native-reader-mutations", "case": "mut-1", "expected_failure": True})
            self.assertEqual(mut_res["verdict"], "skipped")

    def test_python_replay_distinguishes_resolved_regression_and_matching_base_cause(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            cand_repo = base / "cand"
            base_repo = base / "base"
            cand_repo.mkdir()
            base_repo.mkdir()
            replayer = compare_judged.LocalReplayer(
                candidate_repo=cand_repo,
                base_repo=base_repo,
                lane_lock=base / "lane_lock.py",
                repeats=2,
            )
            ok_out = "Ran 1 test in 0.01s\n\nOK\n"
            fail_a = (
                "======================================================================\n"
                "FAIL: test_x (mod.Case)\n"
                "----------------------------------------------------------------------\n"
                "Traceback (most recent call last):\n"
                '  File "/tmp/a.py", line 1, in test_x\n'
                "    self.fail('same')\n"
                "AssertionError: same\n\n"
                "----------------------------------------------------------------------\n"
                "Ran 1 test in 0.01s\n\nFAILED (failures=1)\n"
            )
            fail_b = fail_a.replace("AssertionError: same", "AssertionError: different")

            # Candidate fails, base passes -> regression
            replayer._run_locked = lambda label, cwd, *_a, **_kw: (1, fail_a, False) if cwd == cand_repo else (0, ok_out, False)
            res = replayer.replay_python({"test_id": "test_x (mod.Case)", "target": "mod.Case.test_x"})
            self.assertEqual(res["verdict"], "regression")

            # Candidate and base fail with SAME normalized cause -> resolved
            replayer._run_locked = lambda label, cwd, *_a, **_kw: (1, fail_a, False)
            res2 = replayer.replay_python({"test_id": "test_x (mod.Case)", "target": "mod.Case.test_x"})
            self.assertEqual(res2["verdict"], "resolved")

            # Candidate and base fail with DIFFERENT causes -> unresolved
            replayer._run_locked = lambda label, cwd, *_a, **_kw: (1, fail_a, False) if cwd == cand_repo else (1, fail_b, False)
            res3 = replayer.replay_python({"test_id": "test_x (mod.Case)", "target": "mod.Case.test_x"})
            self.assertEqual(res3["verdict"], "unresolved")

            # Candidate produces BOTH new cause fail_a AND shared cause fail_b while base only produces fail_b -> unresolved (subset rule!)
            seq = {"n": 0}
            def _mixed(label, cwd, *_a, **_kw):
                if cwd == cand_repo:
                    seq["n"] += 1
                    return (1, fail_a if seq["n"] == 1 else fail_b, False)
                return (1, fail_b, False)
            replayer._run_locked = _mixed
            res4 = replayer.replay_python({"test_id": "test_x (mod.Case)", "target": "mod.Case.test_x"})
            self.assertEqual(res4["verdict"], "unresolved")

    def test_verify_replay_checkout_requires_exact_tree_and_clean_repo(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            repo.mkdir()
            subprocess.run(["git", "-C", str(repo), "init", "-q"], check=True)
            subprocess.run(["git", "-C", str(repo), "config", "user.name", "t"], check=True)
            subprocess.run(["git", "-C", str(repo), "config", "user.email", "t@example.invalid"], check=True)
            (repo / "a.txt").write_text("hi\n", encoding="utf-8")
            subprocess.run(["git", "-C", str(repo), "add", "a.txt"], check=True)
            subprocess.run(["git", "-C", str(repo), "commit", "-q", "-m", "init"], check=True)
            sha = subprocess.check_output(["git", "-C", str(repo), "rev-parse", "HEAD"], text=True).strip()
            tree = subprocess.check_output(["git", "-C", str(repo), "rev-parse", "HEAD^{tree}"], text=True).strip()

            compare_judged._verify_replay_checkout(repo, (sha,), tree, "candidate")
            # Wrong tree refuses even if sha matches
            with self.assertRaises(compare_judged.Refused):
                compare_judged._verify_replay_checkout(repo, (sha,), _sha("f"), "candidate")
            # No expected sha/tree refuses
            with self.assertRaises(compare_judged.Refused):
                compare_judged._verify_replay_checkout(repo, (), None, "candidate")
            # Dirty repo refuses
            (repo / "a.txt").write_text("dirty\n", encoding="utf-8")
            with self.assertRaises(compare_judged.Refused):
                compare_judged._verify_replay_checkout(repo, (sha,), tree, "candidate")


class LiveBaseVerificationTest(unittest.TestCase):
    def _make_run_zips(self, base_dir: Path, *, run_id: str, event: str, merge_sha: str, merge_tree: str,
                       merge_first_parent: str | None = None, base_sha: str | None = None) -> tuple[list[dict], dict[int, bytes]]:
        run_dir = base_dir / f"src-{run_id}"
        helper = MultiShardComparisonAndPollingTest()
        helper._build_synthetic_run(
            run_dir,
            run_id=run_id,
            event=event,
            merge_sha=merge_sha,
            merge_tree=merge_tree,
            merge_first_parent=merge_first_parent,
            base_sha=base_sha,
        )
        artifacts = []
        zips = {}
        for idx in range(5):
            art_id = int(run_id) * 10 + idx
            artifacts.append({"id": art_id, "name": f"check-{idx}", "expired": False})
            zips[art_id] = _zip_folder(run_dir / f"check-{idx}")
        return artifacts, zips

    def test_cli_requires_independently_verified_live_base_and_labels_historical_comparisons(self):
        old_sha, old_tree = _sha("a"), _sha("1")
        live_sha, live_tree = _sha("b"), _sha("2")
        cand_sha, cand_tree = _sha("c"), _sha("3")

        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            old_arts, old_zips = self._make_run_zips(base, run_id="100", event="push", merge_sha=old_sha, merge_tree=old_tree)
            live_arts, live_zips = self._make_run_zips(base, run_id="200", event="push", merge_sha=live_sha, merge_tree=live_tree)
            cand_arts, cand_zips = self._make_run_zips(
                base, run_id="300", event="pull_request", merge_sha=cand_sha, merge_tree=cand_tree,
                merge_first_parent=old_sha, base_sha=old_sha,
            )
            all_zips = {**old_zips, **live_zips, **cand_zips}
            trees = {old_sha: old_tree, live_sha: live_tree, cand_sha: cand_tree}

            class FakeGitHubClient:
                def __init__(self, repo, git_dir=None):
                    self.repo = repo

                def branch_head_sha(self, _branch):
                    return live_sha

                def tree_for_commit(self, sha):
                    return trees.get(sha)

                def list_push_runs(self, **_kw):
                    return [
                        {
                            "id": 200, "event": "push", "head_branch": "release/first-01", "path": ".github/workflows/checks.yml",
                            "status": "completed", "conclusion": "failure", "run_attempt": 1,
                            "head_sha": live_sha, "updated_at": "2026-12-11T19:00:00Z", "head_commit": {"tree_id": live_tree},
                        },
                        {
                            "id": 100, "event": "push", "head_branch": "release/first-01", "path": ".github/workflows/checks.yml",
                            "status": "completed", "conclusion": "failure", "run_attempt": 1,
                            "head_sha": old_sha, "updated_at": "2026-12-11T17:00:00Z", "head_commit": {"tree_id": old_tree},
                        },
                    ]

                def get_run(self, run_id):
                    if run_id == 300:
                        return {
                            "id": 300, "event": "pull_request", "status": "completed", "conclusion": "failure", "run_attempt": 1,
                            "head_sha": cand_sha, "pull_requests": [{"base": {"sha": old_sha}}],
                        }
                    return {"id": run_id, "event": "push", "head_branch": "release/first-01", "status": "completed", "conclusion": "failure", "run_attempt": 1, "head_sha": old_sha if run_id == 100 else live_sha}

                def list_artifacts(self, run_id):
                    return {100: old_arts, 200: live_arts, 300: cand_arts}[run_id]

                def download_artifact_zip(self, art_id):
                    return all_zips[art_id]

            with mock.patch.object(compare_judged, "GitHubClient", FakeGitHubClient):
                # 1. No --base/--base-tree/--live-repo: MUST refuse (including explicit --control & --select-control-only)
                rc_no_base = compare_judged.main(["--repo", "o/r", "--candidate", "300", "--cache-dir", str(base / "c1")])
                self.assertEqual(rc_no_base, 2)
                rc_ctrl_no_base = compare_judged.main(["--repo", "o/r", "--candidate", "300", "--control", "100", "--cache-dir", str(base / "c1b")])
                self.assertEqual(rc_ctrl_no_base, 2)

                # 2. Old --base behind release/first-01 tip WITHOUT --historical-base: MUST refuse across all modes
                rc_old_unmarked = compare_judged.main([
                    "--repo", "o/r", "--candidate", "300", "--base", old_sha, "--cache-dir", str(base / "c2"),
                ])
                self.assertEqual(rc_old_unmarked, 2)
                rc_ctrl_old = compare_judged.main([
                    "--repo", "o/r", "--candidate", "300", "--control", "100", "--base", old_sha, "--cache-dir", str(base / "c2b"),
                ])
                self.assertEqual(rc_ctrl_old, 2)
                rc_sel_old = compare_judged.main([
                    "--repo", "o/r", "--select-control-only", "--base", old_sha,
                ])
                self.assertEqual(rc_sel_old, 2)

                # 2b. Offline mode with --base-tree never claims scope "live"
                offline_out = base / "offline-receipt.json"
                rc_offline = compare_judged.main([
                    "--candidate-dir", str(base / "src-300"), "--control-dir", str(base / "src-100"),
                    "--base-tree", old_tree, "--out", str(offline_out),
                ])
                self.assertEqual(rc_offline, 0)
                offline_rec = compare_judged._read_json(offline_out)
                self.assertEqual(offline_rec["comparison_scope"], "offline_directories")
                self.assertIn("OFFLINE DIRECTORIES", compare_judged.format_summary(offline_rec))

                # 3. --before without --historical-base: MUST refuse
                rc_before_unmarked = compare_judged.main([
                    "--repo", "o/r", "--candidate", "300", "--base", live_sha,
                    "--before", "2026-12-11T19:30:00Z", "--cache-dir", str(base / "c3"),
                ])
                self.assertEqual(rc_before_unmarked, 2)

                # 4. Current Live --base: selects current Live control 200 and flags stale PR base (exit 1, regression)
                live_out = base / "live-receipt.json"
                rc_live = compare_judged.main([
                    "--repo", "o/r", "--candidate", "300", "--base", live_sha,
                    "--cache-dir", str(base / "c4"), "--out", str(live_out),
                ])
                self.assertEqual(rc_live, 1)
                live_rec = compare_judged._read_json(live_out)
                self.assertEqual(live_rec["comparison_scope"], "live")
                self.assertFalse(live_rec["historical_base"])
                self.assertEqual(live_rec["control"]["run_id"], "200")
                self.assertEqual(live_rec["status"], "regression")
                self.assertTrue(any("stale PR base" in p for p in live_rec["hard_problems"]))

                # 5. Old --base WITH explicit --historical-base: selects historical control 100 and labels receipt explicitly
                hist_out = base / "hist-receipt.json"
                rc_hist = compare_judged.main([
                    "--repo", "o/r", "--candidate", "300", "--base", old_sha, "--historical-base",
                    "--cache-dir", str(base / "c5"), "--out", str(hist_out),
                ])
                self.assertEqual(rc_hist, 0)
                hist_rec = compare_judged._read_json(hist_out)
                self.assertEqual(hist_rec["comparison_scope"], "historical_base")
                self.assertTrue(hist_rec["historical_base"])
                self.assertEqual(hist_rec["control"]["run_id"], "100")
                self.assertEqual(hist_rec["base_verification"]["current_release_branch_head"], live_sha)
                self.assertIn("HISTORICAL BASE", compare_judged.format_summary(hist_rec))

    def test_live_repo_flag_reads_verified_head_and_rejects_dirty_checkout(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "live"
            repo.mkdir()
            subprocess.run(["git", "-C", str(repo), "init", "-q"], check=True)
            subprocess.run(["git", "-C", str(repo), "config", "user.name", "t"], check=True)
            subprocess.run(["git", "-C", str(repo), "config", "user.email", "t@example.invalid"], check=True)
            (repo / "f.txt").write_text("v1\n", encoding="utf-8")
            subprocess.run(["git", "-C", str(repo), "add", "f.txt"], check=True)
            subprocess.run(["git", "-C", str(repo), "commit", "-q", "-m", "init"], check=True)
            sha = subprocess.check_output(["git", "-C", str(repo), "rev-parse", "HEAD"], text=True).strip()
            tree = subprocess.check_output(["git", "-C", str(repo), "rev-parse", "HEAD^{tree}"], text=True).strip()

            got_sha, got_tree = compare_judged._read_live_repo_identity(repo)
            self.assertEqual((got_sha, got_tree), (sha, tree))

            (repo / "f.txt").write_text("modified\n", encoding="utf-8")
            with self.assertRaises(compare_judged.Refused):
                compare_judged._read_live_repo_identity(repo)


if __name__ == "__main__":
    unittest.main()
