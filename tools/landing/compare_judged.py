#!/usr/bin/python3 -I
"""Compare a judged GitHub Checks run against Live, reusing a completed first-attempt control.

Standalone advisory helper (item 873). Not imported by deploy.py or listed in DEPLOY_TOOL.
Authenticated GitHub Checks and terminal protected Verdict receipts remain authoritative.

Key capabilities:
- Finds the latest completed first-attempt `release/first-01` push run on Live's exact Git tree
  and reuses it as the control instead of re-running one.
- Streams only allowlisted JSON receipts/reports and step logs from GitHub artifact ZIPs
  (skipping screenshots, videos, traces, and bytecode caches) with strict size/path checks.
- Polls candidate shards incrementally as each finishes (`--poll`), compares completed shards against
  the control immediately, and optionally replays candidate-only / changed-cause failures locally
  via `lane_lock.py` while remaining shards are still running (`--replay`).
- Supports offline/directory replay (`--candidate-dir` and `--control-dir`) for deterministic audits.
- Normalizes dynamic tokens (build stamps, random temp roots, localhost ports, generated IDs,
  message sequence numbers, wall-clock times, CDP ephemeral fields, unordered Python set diffs)
  and writes a structured `comparison-receipt.json`.

Exit codes:
  0: complete comparison with no unexplained regressions (`clean` or `explained_by_replay`)
  1: comparison returned differences (`needs_replay`, `regression`, or `in_progress`)
  2: refusal, missing reusable control, shard integrity error, or unreadable input
"""
from __future__ import annotations

import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
import datetime
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time
import urllib.parse
import zipfile
import zlib

KIT = Path(__file__).resolve().parent
REPO_ROOT = KIT.parents[1]
for _p in (str(REPO_ROOT), str(KIT)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from tools import browser_parts, known_reds, release_check  # noqa: E402
from tools.landing import cause_compare, github_commands  # noqa: E402

ADVISORY_NOTE = (
    "Advisory comparison only; authenticated GitHub Checks and terminal protected "
    "Verdict receipts remain authoritative."
)
DEFAULT_RELEASE_BRANCH = "release/first-01"
DEFAULT_WORKFLOW = "checks.yml"
REPO_SLUG_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
SHA_RE = re.compile(r"^[0-9a-f]{40}$")
SHARD_NAME_RE = re.compile(r"^check-(\d+)$")
MAX_ZIP_MEMBER_BYTES = 512 * 1024 * 1024
MAX_ZIP_TOTAL_BYTES = 1024 * 1024 * 1024
MAX_ZIP_MEMBERS = 50000
MAX_EXTRACTED_MEMBERS = 512
MAX_ARTIFACT_DOWNLOAD_BYTES = 1024 * 1024 * 1024
JS_REGEX_META = re.compile(r"([.*+?^${}()|\[\]\\/])")
PYTHON_FAIL_BLOCK_RE = re.compile(
    r"^={70}\n(FAIL|ERROR): ([^\n]+)(?:\n(?!-{70}\n)[^\n]*)?\n-{70}\n(.*?)(?=\n={70}\n|\n-{70}\nRan \d+ tests?|\Z)",
    re.MULTILINE | re.DOTALL,
)
PYTHON_TARGET_RE = re.compile(r"^([A-Za-z_][A-Za-z0-9_]*)\s+\(([A-Za-z_][A-Za-z0-9_.]*)\)")
MUTATING_READER_MODES = frozenset(("--mutations", "--finished", "--review-gaps", "--anchor-control"))


class Refused(RuntimeError):
    """Comparison cannot proceed safely with the supplied inputs or evidence."""


def _now_iso() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z")


def _is_int(value) -> bool:
    return type(value) is int


def _parse_iso(value: str | None) -> datetime.datetime | None:
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=datetime.timezone.utc)
    return parsed.astimezone(datetime.timezone.utc)


def _atomic_write(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=path.name + ".", dir=str(path.parent))
    tmp = Path(tmp_name)
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, path)
    except BaseException:
        try:
            tmp.unlink()
        except OSError:
            pass
        raise


def _read_json(path: Path) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise Refused(f"unreadable JSON at {path}: {error}") from error
    if not isinstance(data, dict):
        raise Refused(f"expected JSON object at {path}")
    return data


def _parse_json_bytes(raw: bytes, label: str) -> dict:
    try:
        data = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as error:
        raise Refused(f"unreadable JSON in {label}: {error}") from error
    if not isinstance(data, dict):
        raise Refused(f"expected JSON object in {label}")
    return data


def _git_output(repo_dir: Path, *args: str) -> str | None:
    try:
        proc = subprocess.run(
            ["git", "--no-optional-locks", "-C", str(repo_dir), *args],
            capture_output=True,
            text=True,
        )
    except OSError:
        return None
    if proc.returncode != 0:
        return None
    return proc.stdout.strip()


def detect_repo_slug(repo_dir: Path) -> str | None:
    url = _git_output(repo_dir, "remote", "get-url", "origin") or ""
    match = re.search(r"github\.com[:/]([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+?)(?:\.git)?$", url.strip())
    return match.group(1) if match else None


def want_zip_member(member: str) -> bool:
    """Allow only safe, comparison-relevant JSON and log files from a Checks artifact ZIP."""
    if not member or "\x00" in member or "\\" in member or member.startswith("/") or member.endswith("/"):
        return False
    parts = Path(member).parts
    if any(part in ("", ".", "..") for part in parts):
        return False
    if len(parts) == 1:
        name = parts[0]
        return name in ("run.json", "summary.json", "provenance.json") or name.endswith(".log")
    if len(parts) == 3 and parts[0] == "native" and parts[2] in ("native.json", "results.json"):
        return True
    if len(parts) == 3 and parts[0] == "replay" and parts[2].endswith(".json"):
        return True
    return False


def extract_artifact_zip(
    raw_zip: bytes,
    dest_dir: Path,
    *,
    max_member_bytes: int = MAX_ZIP_MEMBER_BYTES,
    max_total_bytes: int = MAX_ZIP_TOTAL_BYTES,
) -> list[str]:
    """Stream allowlisted comparison files from raw_zip safely into dest_dir via atomic swap."""
    dest_dir.parent.mkdir(parents=True, exist_ok=True)
    extracted: list[str] = []
    seen_members: set[str] = set()
    total_bytes = 0

    try:
        archive = zipfile.ZipFile(io.BytesIO(raw_zip))
    except zipfile.BadZipFile as error:
        raise Refused(f"corrupt artifact ZIP for {dest_dir.name}: {error}") from error

    staging = Path(tempfile.mkdtemp(prefix=f".{dest_dir.name}.staging-", dir=str(dest_dir.parent)))
    try:
        staging_root = staging.resolve()
        with archive:
            infos = archive.infolist()
            if len(infos) > MAX_ZIP_MEMBERS:
                raise Refused(f"artifact ZIP for {dest_dir.name} has {len(infos)} members (limit {MAX_ZIP_MEMBERS})")
            for info in infos:
                if info.is_dir():
                    continue
                if info.filename in seen_members:
                    raise Refused(f"duplicate member in artifact ZIP: {info.filename}")
                seen_members.add(info.filename)
                if not want_zip_member(info.filename):
                    continue
                if len(extracted) >= MAX_EXTRACTED_MEMBERS:
                    raise Refused(
                        f"artifact ZIP for {dest_dir.name} exceeds extracted file limit ({MAX_EXTRACTED_MEMBERS})"
                    )
                if info.flag_bits & 0x1:
                    raise Refused(f"encrypted member in artifact ZIP: {info.filename}")
                mode = info.external_attr >> 16
                if stat.S_ISLNK(mode):
                    raise Refused(f"symlink member in artifact ZIP: {info.filename}")
                if info.file_size > max_member_bytes:
                    raise Refused(f"artifact member {info.filename} exceeds {max_member_bytes} bytes")
                target = (staging / info.filename).resolve()
                if staging_root != target and staging_root not in target.parents:
                    raise Refused(f"unsafe path in artifact ZIP: {info.filename}")
                target.parent.mkdir(parents=True, exist_ok=True)
                member_bytes = 0
                try:
                    with archive.open(info, "r") as src, open(target, "wb") as dst:
                        while True:
                            chunk = src.read(1024 * 1024)
                            if not chunk:
                                break
                            member_bytes += len(chunk)
                            total_bytes += len(chunk)
                            if member_bytes > max_member_bytes:
                                raise Refused(
                                    f"artifact member {info.filename} exceeded {max_member_bytes} bytes while streaming"
                                )
                            if total_bytes > max_total_bytes:
                                raise Refused(
                                    f"artifact ZIP for {dest_dir.name} exceeded total byte cap {max_total_bytes}"
                                )
                            dst.write(chunk)
                except (zipfile.BadZipFile, zlib.error, RuntimeError) as error:
                    raise Refused(f"corrupt or unreadable ZIP member {info.filename}: {error}") from error
                extracted.append(info.filename)

        # Atomically replace dest_dir with staged contents (removing any stale files).
        backup = None
        if dest_dir.exists():
            backup = Path(tempfile.mkdtemp(prefix=f".{dest_dir.name}.old-", dir=str(dest_dir.parent)))
            backup.rmdir()
            os.replace(dest_dir, backup)
        try:
            os.replace(staging, dest_dir)
        except BaseException:
            if backup is not None and backup.exists() and not dest_dir.exists():
                os.replace(backup, dest_dir)
            raise
        if backup is not None and backup.exists():
            shutil.rmtree(backup, ignore_errors=True)
    except BaseException:
        if staging.exists():
            shutil.rmtree(staging, ignore_errors=True)
        raise

    return sorted(extracted)


def _gh_bytes(argv: list[str]) -> bytes:
    def _once() -> bytes:
        proc = subprocess.run(argv, capture_output=True)
        if proc.returncode != 0:
            err_result = subprocess.CompletedProcess(
                argv,
                proc.returncode,
                proc.stdout.decode("utf-8", errors="replace"),
                proc.stderr.decode("utf-8", errors="replace"),
            )
            raise github_commands.CommandFailed(argv, err_result)
        return proc.stdout

    return github_commands.retry_read(_once, github_commands.CommandFailed)


class GitHubClient:
    """Thin read-only GitHub Actions API client built on `gh api` with transient retry."""

    def __init__(self, repo: str, git_dir: Path | None = None):
        if not isinstance(repo, str) or not REPO_SLUG_RE.fullmatch(repo):
            raise Refused(f"invalid GitHub repository slug: {repo!r}")
        self.repo = repo
        self.git_dir = git_dir
        self._tree_cache: dict[str, str | None] = {}

    def get_json(self, endpoint: str) -> dict:
        raw = github_commands.read_command(["gh", "api", endpoint])
        try:
            data = json.loads(raw)
        except ValueError as error:
            raise Refused(f"GitHub API {endpoint} returned invalid JSON: {error}") from error
        if not isinstance(data, dict):
            raise Refused(f"GitHub API {endpoint} did not return a JSON object")
        return data

    def list_push_runs(self, *, workflow: str, branch: str, max_pages: int = 2) -> list[dict]:
        wf_q = urllib.parse.quote(workflow, safe="")
        br_q = urllib.parse.quote(branch, safe="")
        runs: list[dict] = []
        for page in range(1, max_pages + 1):
            endpoint = (
                f"repos/{self.repo}/actions/workflows/{wf_q}/runs"
                f"?branch={br_q}&event=push&per_page=100&page={page}"
            )
            payload = self.get_json(endpoint)
            page_runs = payload.get("workflow_runs") or []
            if not isinstance(page_runs, list):
                break
            runs.extend(r for r in page_runs if isinstance(r, dict))
            if len(page_runs) < 100:
                break
        return runs

    def get_run(self, run_id: int) -> dict:
        return self.get_json(f"repos/{self.repo}/actions/runs/{int(run_id)}")

    def list_artifacts(self, run_id: int) -> list[dict]:
        artifacts: list[dict] = []
        for page in range(1, 10):
            endpoint = f"repos/{self.repo}/actions/runs/{int(run_id)}/artifacts?per_page=100&page={page}"
            payload = self.get_json(endpoint)
            rows = payload.get("artifacts") or []
            if not isinstance(rows, list):
                break
            artifacts.extend(r for r in rows if isinstance(r, dict))
            if len(rows) < 100:
                break
        return artifacts

    def download_artifact_zip(self, artifact_id: int) -> bytes:
        return _gh_bytes(["gh", "api", f"repos/{self.repo}/actions/artifacts/{int(artifact_id)}/zip"])

    def branch_head_sha(self, branch: str) -> str:
        br_q = urllib.parse.quote(branch, safe="/")
        payload = self.get_json(f"repos/{self.repo}/git/ref/heads/{br_q}")
        if payload.get("ref") != f"refs/heads/{branch}":
            raise Refused(f"GitHub ref heads/{branch} returned unexpected ref {payload.get('ref')!r}")
        obj = payload.get("object") or {}
        sha = obj.get("sha")
        if obj.get("type") not in (None, "commit") or not isinstance(sha, str) or not SHA_RE.fullmatch(sha):
            raise Refused(f"GitHub ref heads/{branch} returned no valid commit SHA")
        return sha

    def tree_for_commit(self, sha: str | None) -> str | None:
        if not isinstance(sha, str) or not SHA_RE.fullmatch(sha):
            return None
        if sha in self._tree_cache:
            return self._tree_cache[sha]
        tree: str | None = None
        if self.git_dir is not None:
            local = _git_output(self.git_dir, "rev-parse", "--verify", f"{sha}^{{tree}}")
            if local and SHA_RE.fullmatch(local):
                tree = local
        if tree is None:
            try:
                commit = self.get_json(f"repos/{self.repo}/git/commits/{sha}")
                cand = (commit.get("tree") or {}).get("sha")
                if isinstance(cand, str) and SHA_RE.fullmatch(cand):
                    tree = cand
            except (Refused, github_commands.CommandFailed):
                tree = None
        self._tree_cache[sha] = tree
        return tree


def _validate_control_run_meta(run: dict, *, release_branch: str, workflow: str | None = None) -> str | None:
    """Return a refusal reason string if `run` is not a completed first-attempt release push run, else None."""
    if run.get("event") != "push":
        return f"event={run.get('event')}"
    if run.get("head_branch") != release_branch:
        return f"branch={run.get('head_branch')}"
    if workflow and run.get("path") and not str(run.get("path")).endswith("/" + workflow):
        return f"workflow={run.get('path')}"
    if run.get("status") != "completed":
        return f"status={run.get('status')}"
    if run.get("conclusion") not in ("success", "failure"):
        return f"conclusion={run.get('conclusion')}"
    attempt = run.get("run_attempt")
    if not _is_int(attempt) or attempt != 1:
        return f"run_attempt={attempt}"
    return None


def select_control_runs(
    runs: list[dict],
    *,
    live_sha: str | None,
    live_tree: str | None,
    release_branch: str = DEFAULT_RELEASE_BRANCH,
    workflow: str | None = None,
    tree_of=None,
    before: str | None = None,
) -> tuple[list[dict], list[dict]]:
    """Return all eligible completed first-attempt push controls on Live's exact tree, newest first."""
    if live_sha and not SHA_RE.fullmatch(live_sha):
        raise Refused(f"invalid live commit SHA: {live_sha!r}")
    if live_tree and not SHA_RE.fullmatch(live_tree):
        raise Refused(f"invalid live tree SHA: {live_tree!r}")
    if not live_sha and not live_tree:
        raise Refused("control selection requires live_sha or live_tree")

    before_dt = _parse_iso(before) if before else None
    if before and before_dt is None:
        raise Refused(f"invalid --before timestamp: {before!r}")

    def _sort_key(run: dict):
        updated = _parse_iso(run.get("updated_at")) or _parse_iso(run.get("created_at"))
        created = _parse_iso(run.get("created_at"))
        epoch = datetime.datetime(1970, 1, 1, tzinfo=datetime.timezone.utc)
        return (updated or epoch, created or epoch, int(run.get("id") or 0))

    eligible: list[dict] = []
    skipped: list[dict] = []
    for run in sorted(runs, key=_sort_key, reverse=True):
        run_id = run.get("id")
        head_sha = run.get("head_sha")
        updated_at = run.get("updated_at") or run.get("created_at")

        reason = _validate_control_run_meta(run, release_branch=release_branch, workflow=workflow)
        if reason is None and before_dt is not None:
            done_dt = _parse_iso(updated_at)
            if done_dt is None or done_dt > before_dt:
                reason = f"finished_after_cutoff({updated_at})"

        if reason is not None:
            skipped.append({"id": run_id, "head_sha": head_sha, "reason": reason})
            continue

        matched = False
        run_tree = None
        head_commit_tree = (run.get("head_commit") or {}).get("tree_id")
        valid_hc_tree = isinstance(head_commit_tree, str) and SHA_RE.fullmatch(head_commit_tree) is not None

        if live_tree:
            if valid_hc_tree and head_commit_tree != live_tree:
                run_tree = head_commit_tree
                matched = False
            elif tree_of is not None:
                run_tree = tree_of(head_sha)
                matched = run_tree == live_tree
            elif valid_hc_tree:
                run_tree = head_commit_tree
                matched = run_tree == live_tree
            else:
                matched = False
        elif live_sha and head_sha == live_sha:
            run_tree = tree_of(head_sha) if tree_of is not None else (head_commit_tree if valid_hc_tree else None)
            matched = True

        if matched:
            chosen = dict(run)
            if run_tree:
                chosen["resolved_tree"] = run_tree
            elif live_tree:
                chosen["resolved_tree"] = live_tree
            eligible.append(chosen)
        else:
            skipped.append({"id": run_id, "head_sha": head_sha, "reason": f"different_tree({run_tree or 'unknown'})"})

    return eligible, skipped


def select_control_run(
    runs: list[dict],
    *,
    live_sha: str | None,
    live_tree: str | None,
    release_branch: str = DEFAULT_RELEASE_BRANCH,
    workflow: str | None = None,
    tree_of=None,
    before: str | None = None,
) -> tuple[dict | None, list[dict]]:
    """Select the latest completed first-attempt release-branch push run on Live's exact tree."""
    eligible, skipped = select_control_runs(
        runs,
        live_sha=live_sha,
        live_tree=live_tree,
        release_branch=release_branch,
        workflow=workflow,
        tree_of=tree_of,
        before=before,
    )
    return (eligible[0] if eligible else None), skipped


# --- Dynamic-token normalizers ---


def normalize_browser_error(error: str | None, *, checkout: str | None = None) -> str:
    """Normalize a browser assertion/error while preserving real failure semantics."""
    if not error:
        return ""
    raw_lines = str(error).splitlines()
    kept: list[str] = []
    in_stack = False
    for line in raw_lines:
        if re.match(r"^\s+at \S", line):
            in_stack = True
            continue
        if in_stack:
            # Preserve appended cleanup errors (e.g. reader_compose_native.mjs "\nthen, <err>")
            if line.startswith("then, "):
                in_stack = False
                kept.append(line)
            continue
        kept.append(line)
    s = "\n".join(kept).strip()
    if checkout:
        prefix = checkout.rstrip("/") + "/"
        s = s.replace("file://" + prefix, "WT/").replace(prefix, "WT/")
    # Build stamps served at /b/<hex>/
    s = re.sub(r"/b/[0-9a-f]{12,64}/", "/b/<stamp>/", s)
    # Localhost test server ports
    s = re.sub(r"(?:127\.0\.0\.1|localhost):\d+", "127.0.0.1:<port>", s)
    # Non-greedy host/runner checkout and temp paths (stops before quotes/JSON punctuation)
    s = re.sub(r'file://[^\s"\',;)\]}]+|/(?:Users|home/runner/work|private|tmp|var)/[^\s"\',;)\]}]+', "<path>", s)
    s = re.sub(r'warp-land-\d+|aim-worktrees/[^\s"\',;)\]}]+', "<tree>", s)
    # UUIDs and generated prefixed IDs
    s = re.sub(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", "<uuid>", s)
    s = re.sub(
        r"(?<![0-9A-Za-z])(m|t|p|d|w|op|media|cli|c|u|s)-[0-9a-f]{16,64}(?![0-9A-Za-z])",
        r"\1-<id>",
        s,
    )
    # Sequential message counters emitted by shared browser fixtures
    s = re.sub(r"\bMessage \d+\b", "Message <seq>", s)
    s = re.sub(r"(['\"])seq\1\s*:\s*\d+", r"\1seq\1: <seq>", s)
    # Wall-clock times (24-hour HH:MM:SS, 12-hour AM/PM, and truncated UI "Worked on at ..." labels)
    s = re.sub(r"\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:?\d\d)?", "<iso>", s)
    s = re.sub(r"\b\d{1,2}:\d{2}:\d{2}\b", "<clock>", s)
    s = re.sub(r"\b\d{1,2}:\d{2}\s*(?:AM|PM)\b", "<clock>", s)
    s = re.sub(r"\bWorked on at \d{1,2}:(?:\d{1,2}(?:\s*(?:AM|PM))?)?", "Worked on at <clock>", s)
    # Ephemeral Chrome DevTools Protocol metadata fields
    s = re.sub(r'"(scriptId|objectId)":"[^"]*"', r'"\1":"<id>"', s)
    s = re.sub(r'"(executionContextId|exceptionId|timestamp)":\d+(?:\.\d+)?', r'"\1":<n>', s)
    # File line/col markers (run after HH:MM:SS so 24-hour times aren't truncated)
    s = re.sub(r":\d+:\d+", "", s)
    s = re.sub(r"(\.(?:mjs|js|py|css|html|md|json)):\d+\b", r"\1:<line>", s)
    # Durations (match fractional s/ms and integer ms; keep integer s like "5s"/"30s" intact)
    s = re.sub(r"\b\d+\.\d+\s*(?:ms|s)\b|\b\d+\s*ms\b", "<dur>", s)
    # Long hex digests (require at least one a-f letter so decimals/floats are preserved)
    s = re.sub(r"(?<![0-9A-Za-z.])(?=[0-9a-f]*[a-f])[0-9a-f]{12,}\b", "<hex>", s)
    return re.sub(r"\s+", " ", s).strip()


def normalize_python_test_id(test_id: str) -> str:
    """Normalize ephemeral temp-dir tokens in Python unittest subTest labels."""
    s = test_id.strip()
    # e.g. test_destination_seats.SeatCase subTest root="... [x]-yctrggj0"
    s = re.sub(r"(\[x\]-)[0-9a-zA-Z_]{6,12}", r"\1<rand>", s)
    s = re.sub(r"/(?:Users|home)/[^\s\"')]+/theseus/", "<wt>/", s)
    s = re.sub(r"/(?:private/)?var/folders/[^\s\"')]+", "<tmp>", s)
    s = re.sub(r"/(?:private/)?tmp/[^\s\"')]+", "<tmp>", s)
    return s


def _sort_python_set_diff_blocks(text: str) -> str:
    header_re = re.compile(r"Items in the (?:first|second) set but not the (?:first|second):$")
    lines = text.splitlines()
    out: list[str] = []
    i = 0
    while i < len(lines):
        out.append(lines[i])
        if header_re.search(lines[i].strip()):
            i += 1
            items: list[str] = []
            while i < len(lines) and lines[i] and (lines[i][0] in (" ", "\t") or lines[i].startswith(("'", '"', "("))):
                if header_re.search(lines[i].strip()):
                    break
                items.append(lines[i])
                i += 1
            out.extend(sorted(items))
            continue
        i += 1
    return "\n".join(out)


def _extract_python_exception_summary(traceback_text: str) -> str:
    """Extract exception message lines without dropping exception headers on frozen/chained frames."""
    blocks = re.split(
        r"\n(?:During handling of the above exception, another exception occurred:|"
        r"The above exception was the direct cause of the following exception:)\n+",
        traceback_text.strip(),
    )
    summaries: list[str] = []
    for block in blocks:
        lines = block.splitlines()
        idx = 0
        if lines and lines[0].startswith("Traceback (most recent call last):"):
            idx = 1
            while idx < len(lines):
                if re.match(r'^\s+File ".*", line \d+, in ', lines[idx]):
                    idx += 1
                    # Optional indented source line (absent for <frozen ...> frames)
                    if idx < len(lines) and lines[idx].startswith("    "):
                        idx += 1
                        while idx < len(lines) and re.match(r"^\s*[~^]+\s*$", lines[idx]):
                            idx += 1
                else:
                    break
        tail = "\n".join(lines[idx:]).strip()
        if tail:
            summaries.append(tail)
    return " || ".join(summaries) if summaries else traceback_text.strip()


def normalize_python_cause(kind: str, traceback_text: str) -> str:
    """Normalize a Python unittest FAIL/ERROR traceback into a stable cause signature."""
    tail = _extract_python_exception_summary(traceback_text)
    tail = _sort_python_set_diff_blocks(tail)
    s = f"{kind}: {tail}"
    s = re.sub(r'file://[^\s"\',;)\]}]+|/(?:Users|home/runner/work|private|tmp|var)/[^\s"\',;)\]}]+', "<path>", s)
    s = re.sub(r"(?:127\.0\.0\.1|localhost):\d+", "127.0.0.1:<port>", s)
    s = re.sub(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", "<uuid>", s)
    s = re.sub(
        r"(?<![0-9A-Za-z])(m|t|p|d|w|op|media|cli|c|u|s)-[0-9a-f]{16,64}(?![0-9A-Za-z])",
        r"\1-<id>",
        s,
    )
    # unittest _common_shorten_repr around generated IDs and epoch-ms timestamps
    s = re.sub(r"'(m|t|p|d|w|op)-[0-9a-f]+\[\d+ chars\][0-9a-fA-F]+'", r"'\1-<id>'", s)
    s = re.sub(r"'(sent_ms|at_ms|created_ms|updated_ms)': \d+(?:\[\d+ chars\][0-9a-fA-F]*)?", r"'\1': <epoch_ms>", s)
    s = re.sub(r"\[\d+ chars\][0-9a-fA-F]{1,8}", "[<n> chars]<tail>", s)
    s = re.sub(r"\[\d+ chars\]", "[<n> chars]", s)
    s = re.sub(r"\b0x[0-9a-fA-F]+\b", "<addr>", s)
    s = re.sub(r"\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:?\d\d)?", "<iso>", s)
    s = re.sub(r"\b1[6-9]\d{11}\b", "<epoch_ms>", s)
    s = re.sub(r"\b\d+\.\d+\s*(?:ms|s)\b|\b\d+\s*ms\b", "<dur>", s)
    s = re.sub(r"(?<![0-9A-Za-z.])(?=[0-9a-f]*[a-f])[0-9a-f]{12,}\b", "<hex>", s)
    s = re.sub(r"\bline \d+\b", "line <n>", s)
    return re.sub(r"\s+", " ", s).strip()


def parse_python_failures(log_text: str) -> dict[str, list[tuple[str, str]]]:
    """Extract `{raw_test_id: [(FAIL|ERROR, traceback), ...]}` from unittest output."""
    out: dict[str, list[tuple[str, str]]] = {}
    for match in PYTHON_FAIL_BLOCK_RE.finditer(log_text):
        kind, raw_id, tb = match.group(1), match.group(2).strip(), match.group(3).strip()
        out.setdefault(raw_id, []).append((kind, tb))
    return out


def parse_node_tap_blocks(text: str) -> dict[str, list[list[str]]]:
    """Parse Node TAP `not ok` blocks directly from text without leaving open file handles."""
    lines = text.split("\n")
    out: dict[str, list[list[str]]] = {}
    for index, line in enumerate(lines):
        match = cause_compare.NOT_OK.match(line)
        if not match:
            continue
        indent, name, body = len(match.group(1)), match.group(2), []
        for following in lines[index + 1 :]:
            if following.strip() == "..." and len(following) - len(following.lstrip()) == indent + 2:
                break
            if cause_compare.NOT_OK.match(following) or re.match(r"^\s*ok \d+ - ", following):
                break
            body.append(following)
        out.setdefault(name, []).append(body)
    return out


def python_unittest_target(raw_test_id: str) -> str | None:
    """Convert `test_foo (module.Class) (subtest=...)` into `module.Class.test_foo`."""
    match = PYTHON_TARGET_RE.match(raw_test_id.strip())
    if not match:
        return None
    method, qual = match.group(1), match.group(2)
    return f"{qual}.{method}"


def _native_row_passed(row: dict) -> bool:
    """Match tools/release_check.py:280 exact expectedFailure/mutationCaught semantics."""
    if row.get("expectedFailure"):
        return row.get("mutationCaught") is True
    return row.get("passed") is True


# --- Evidence structures & shard verification ---


@dataclass
class RunEvidence:
    label: str
    run_id: str | None = None
    attempt: str | None = None
    event: str | None = None
    head_sha: str | None = None
    base_sha: str | None = None
    merge_sha: str | None = None
    merge_tree: str | None = None
    merge_first_parent: str | None = None
    merge_second_parent: str | None = None
    base_at_run_sha: str | None = None
    scoped: dict | None = None
    required_steps: list[str] = field(default_factory=list)
    planned_shards: list[dict] = field(default_factory=list)
    cancelled_shards: list[dict] = field(default_factory=list)
    summary_missing_steps: list[str] = field(default_factory=list)
    summary_missing_jobs: list[str] = field(default_factory=list)
    processed_shards: list[str] = field(default_factory=list)
    integrity_errors: list[str] = field(default_factory=list)
    # step_name -> list of (shard_name, step_dict)
    step_entries: dict[str, list[tuple[str, dict]]] = field(default_factory=dict)
    # (step, name, phase, engine, expectedFailure) -> {passed, error, shard, checkout}
    native_cases: dict[tuple, dict] = field(default_factory=dict)
    # normalized_test_id -> list of {raw_id, kind, tb, cause, shard}
    python_failures: dict[str, list[dict]] = field(default_factory=dict)
    python_counts: dict[str, int] = field(
        default_factory=lambda: {"tests": 0, "failures": 0, "errors": 0, "skipped": 0, "shards": 0}
    )
    python_shard_indices: list[tuple[int, int]] = field(default_factory=list)
    node_failures: dict[str, list[str]] = field(default_factory=dict)
    node_counts: dict[str, int] = field(default_factory=dict)
    deploy_refusals_failures: dict[str, list[dict]] = field(default_factory=dict)
    wake_replay_step: dict | None = None
    wake_replay_evidence_lost: int = 0
    abnormal_steps: list[dict] = field(default_factory=list)

    def merged_steps(self) -> dict[str, dict]:
        """Fold per-shard step entries (including multi-shard python-units and split browser parts)."""
        folded: dict[str, dict] = {}
        for name, entries in self.step_entries.items():
            exits = [e[1].get("exit") for e in entries]
            passed = all(e[1].get("passed") is True for e in entries)
            shards = [e[0] for e in entries]
            parts = sorted(
                e[1]["browser_part"]["index"]
                for e in entries
                if isinstance(e[1].get("browser_part"), dict) and _is_int(e[1]["browser_part"].get("index"))
            )
            folded[name] = {
                "name": name,
                "passed": passed,
                "exits": exits,
                "shards": shards,
                "browser_parts": parts,
            }
        return folded

    def ingest_release_check(self, release_check_dir: Path) -> None:
        prov_path = release_check_dir / "provenance.json"
        summ_path = release_check_dir / "summary.json"
        if prov_path.is_file():
            prov = _read_json(prov_path)
            run = prov.get("run") or {}
            if run.get("id") is not None:
                self._bind("run_id", str(run["id"]), "release-check/provenance.json")
            if run.get("attempt") is not None:
                self._bind("attempt", str(run["attempt"]), "release-check/provenance.json")
            if run.get("event"):
                self._bind("event", str(run["event"]), "release-check/provenance.json")
            head = prov.get("head") or {}
            if head.get("sha"):
                self._bind("head_sha", str(head["sha"]), "release-check/provenance.json")
            base = prov.get("base") or {}
            if base.get("sha"):
                self._bind("base_sha", str(base["sha"]), "release-check/provenance.json")
            base_at_run = prov.get("base_at_run") or {}
            if isinstance(base_at_run, dict) and base_at_run.get("sha"):
                self._bind("base_at_run_sha", str(base_at_run["sha"]), "release-check/provenance.json")
            merge = prov.get("merge") or {}
            if merge.get("sha"):
                self._bind("merge_sha", str(merge["sha"]), "release-check/provenance.json")
            if merge.get("tree"):
                self._bind("merge_tree", str(merge["tree"]), "release-check/provenance.json")
            if merge.get("first_parent"):
                self._bind("merge_first_parent", str(merge["first_parent"]), "release-check/provenance.json")
            if merge.get("second_parent"):
                self._bind("merge_second_parent", str(merge["second_parent"]), "release-check/provenance.json")
            if isinstance(prov.get("plan"), list):
                self.planned_shards = list(prov["plan"])
            if isinstance(prov.get("required"), list):
                self.required_steps = list(prov["required"])
        if summ_path.is_file():
            summ = _read_json(summ_path)
            if isinstance(summ.get("scoped"), dict):
                self.scoped = summ["scoped"]
            if isinstance(summ.get("required"), list) and not self.required_steps:
                self.required_steps = list(summ["required"])
            if isinstance(summ.get("cancelled_shards"), list):
                self.cancelled_shards = list(summ["cancelled_shards"])
            if isinstance(summ.get("missing"), list):
                self.summary_missing_steps = [str(x) for x in summ["missing"]]
            if isinstance(summ.get("missing_jobs"), list):
                self.summary_missing_jobs = [str(x) for x in summ["missing_jobs"]]
            if summ.get("tree_unchanged") is not True:
                self.integrity_errors.append("release-check/summary.json reports tree_unchanged != True")

    def _bind(self, attr: str, value: str, source: str) -> None:
        current = getattr(self, attr)
        if current is None:
            setattr(self, attr, value)
        elif current != value:
            self.integrity_errors.append(f"{source}: {attr} {value!r} disagrees with earlier {current!r}")

    def ingest_shard(
        self,
        shard_dir: Path,
        *,
        expected_run_id: str | None = None,
        expected_attempt: str = "1",
        expected_event: str | None = None,
        expected_tree: str | None = None,
    ) -> dict:
        """Verify and merge one `check-N` shard directory into this run's evidence."""
        shard_name = shard_dir.name
        if shard_name in self.processed_shards:
            return {"shard": shard_name, "already_processed": True}

        run_path = shard_dir / "run.json"
        summ_path = shard_dir / "summary.json"
        if not run_path.is_file():
            self.integrity_errors.append(f"{shard_name}: missing run.json")
            self.processed_shards.append(shard_name)
            return {"shard": shard_name, "error": "missing run.json"}
        if not summ_path.is_file():
            self.integrity_errors.append(f"{shard_name}: missing summary.json")
            self.processed_shards.append(shard_name)
            return {"shard": shard_name, "error": "missing summary.json"}

        receipt = _read_json(run_path)
        summary_bytes = summ_path.read_bytes()
        summary = _parse_json_bytes(summary_bytes, f"{shard_name}/summary.json")

        expected_digest = receipt.get("summary_sha256")
        actual_digest = hashlib.sha256(summary_bytes).hexdigest()
        if expected_digest != actual_digest:
            self.integrity_errors.append(f"{shard_name}: summary_sha256 mismatch")

        run_meta = receipt.get("run") or {}
        rid = str(run_meta.get("id")) if run_meta.get("id") is not None else None
        att = str(run_meta.get("attempt")) if run_meta.get("attempt") is not None else None
        ev = run_meta.get("event")
        merge = receipt.get("merge") or {}
        head = receipt.get("head") or {}
        base = receipt.get("base") or {}
        base_at_run = receipt.get("base_at_run") or {}

        if expected_run_id is not None and rid != str(expected_run_id):
            self.integrity_errors.append(f"{shard_name}: run.id {rid!r} != expected {expected_run_id!r}")
        if expected_attempt is not None and att != str(expected_attempt):
            self.integrity_errors.append(f"{shard_name}: run.attempt {att!r} != expected {expected_attempt!r}")
        if expected_event is not None and ev != expected_event:
            self.integrity_errors.append(f"{shard_name}: run.event {ev!r} != expected {expected_event!r}")
        if expected_tree is not None and merge.get("tree") != expected_tree:
            self.integrity_errors.append(f"{shard_name}: merge.tree {merge.get('tree')!r} != expected {expected_tree!r}")

        if rid is not None:
            self._bind("run_id", rid, shard_name)
        if att is not None:
            self._bind("attempt", att, shard_name)
        if ev:
            self._bind("event", str(ev), shard_name)
        if head.get("sha"):
            self._bind("head_sha", str(head["sha"]), shard_name)
        if base.get("sha"):
            self._bind("base_sha", str(base["sha"]), shard_name)
        if isinstance(base_at_run, dict) and base_at_run.get("sha"):
            self._bind("base_at_run_sha", str(base_at_run["sha"]), shard_name)
        if merge.get("sha"):
            self._bind("merge_sha", str(merge["sha"]), shard_name)
        if merge.get("tree"):
            self._bind("merge_tree", str(merge["tree"]), shard_name)
        if merge.get("first_parent"):
            self._bind("merge_first_parent", str(merge["first_parent"]), shard_name)
        if merge.get("second_parent"):
            self._bind("merge_second_parent", str(merge["second_parent"]), shard_name)

        if summary.get("tree_unchanged") is not True:
            self.integrity_errors.append(f"{shard_name}: summary tree_unchanged != True")
        if merge.get("sha") and summary.get("commit") and summary.get("commit") != merge.get("sha"):
            self.integrity_errors.append(
                f"{shard_name}: summary commit {summary.get('commit')} != run.json merge.sha {merge.get('sha')}"
            )
        if summary.get("refused"):
            self.integrity_errors.append(f"{shard_name}: shard refused ({summary.get('refused')})")
        if isinstance(summary.get("required"), list) and not self.required_steps:
            self.required_steps = list(summary["required"])

        py_shard_meta = summary.get("python_shard")
        if isinstance(py_shard_meta, dict):
            idx_val, tot_val = py_shard_meta.get("index"), py_shard_meta.get("total")
            if _is_int(idx_val) and _is_int(tot_val) and 1 <= idx_val <= tot_val:
                self.python_shard_indices.append((idx_val, tot_val))
            else:
                self.abnormal_steps.append(
                    {"shard": shard_name, "step": "python-units", "reason": f"invalid python_shard metadata {py_shard_meta!r}"}
                )

        checkout = summary.get("checkout") if isinstance(summary.get("checkout"), str) else None
        added_steps: list[str] = []
        added_native_keys: list[tuple] = []
        added_py_ids: list[str] = []
        added_node_names: list[str] = []

        for step in summary.get("steps") or []:
            if not isinstance(step, dict) or not step.get("name"):
                continue
            name = str(step["name"])
            added_steps.append(name)
            self.step_entries.setdefault(name, []).append((shard_name, step))
            exit_code = step.get("exit")
            if not _is_int(exit_code) or exit_code not in (0, 1):
                self.abnormal_steps.append(
                    {"shard": shard_name, "step": name, "kind": "structural", "reason": f"abnormal exit {exit_code!r}"}
                )
            if step.get("browser_part_error"):
                self.abnormal_steps.append(
                    {"shard": shard_name, "step": name, "kind": "structural", "reason": f"browser_part_error: {step.get('browser_part_error')}"}
                )

            if name in known_reds.NATIVE:
                ns = known_reds.NATIVE[name]
                rep_path = shard_dir / "native" / ns.name / ns.results
                if not rep_path.is_file():
                    self.abnormal_steps.append({"shard": shard_name, "step": name, "kind": "structural", "reason": f"missing {ns.results}"})
                    continue
                rep = _read_json(rep_path)
                if ns.results == "results.json":
                    if rep.get("closed") is not True:
                        self.abnormal_steps.append(
                            {"shard": shard_name, "step": name, "kind": "harness", "reason": "browser closed != True"}
                        )
                else:
                    if rep.get("browserClosed") is not True:
                        self.abnormal_steps.append(
                            {"shard": shard_name, "step": name, "kind": "harness", "reason": "browserClosed != True"}
                        )
                    if "fixtureExitCode" in rep and (not _is_int(rep.get("fixtureExitCode")) or rep.get("fixtureExitCode") != 0):
                        self.abnormal_steps.append(
                            {"shard": shard_name, "step": name, "kind": "harness", "reason": f"fixtureExitCode={rep.get('fixtureExitCode')!r}"}
                        )
                    if rep.get("fixtureExitSignal") is not None:
                        self.abnormal_steps.append(
                            {"shard": shard_name, "step": name, "kind": "harness", "reason": f"fixtureExitSignal={rep.get('fixtureExitSignal')!r}"}
                        )
                    if "bodyCompleted" in rep and (rep.get("bodyCompleted") is not True or rep.get("bodyError") is not None):
                        self.abnormal_steps.append(
                            {
                                "shard": shard_name,
                                "step": name,
                                "kind": "harness",
                                "reason": f"incomplete browser part (bodyCompleted={rep.get('bodyCompleted')!r}, bodyError={rep.get('bodyError')!r})",
                            }
                        )
                    if ns.harness == release_check.COMPOSE:
                        if "harnessCompleted" in rep and rep.get("harnessCompleted") is not True:
                            self.abnormal_steps.append(
                                {"shard": shard_name, "step": name, "kind": "harness", "reason": "compose harnessCompleted != True"}
                            )
                        if "plannedPhases" in rep and rep.get("plannedPhases") != rep.get("completedPhases"):
                            self.abnormal_steps.append(
                                {"shard": shard_name, "step": name, "kind": "harness", "reason": "compose plannedPhases != completedPhases"}
                            )
                        short_fx = rep.get("shortFixture")
                        if isinstance(short_fx, dict) and short_fx.get("exitCode") not in (None, 0):
                            self.abnormal_steps.append(
                                {"shard": shard_name, "step": name, "kind": "harness", "reason": f"compose shortFixture exit={short_fx.get('exitCode')!r}"}
                            )
                rows = rep.get("results")
                if not isinstance(rows, list) or not rows:
                    self.abnormal_steps.append({"shard": shard_name, "step": name, "kind": "structural", "reason": "empty native results list"})
                    continue
                if isinstance(step.get("counts"), dict):
                    recomputed, _ = release_check.native_counts(ns, shard_dir / "native" / ns.name)
                    if step["counts"] != recomputed:
                        self.abnormal_steps.append(
                            {"shard": shard_name, "step": name, "kind": "structural", "reason": "summary native counts disagree with report"}
                        )
                failed_rows_in_step = 0
                for row in rows:
                    if not isinstance(row, dict) or not row.get("name"):
                        continue
                    ck = (
                        name,
                        str(row["name"]),
                        row.get("phase"),
                        row.get("engine"),
                        bool(row.get("expectedFailure", False)),
                    )
                    if ck in self.native_cases:
                        self.integrity_errors.append(f"{shard_name}: duplicate browser case {ck[0]} :: {ck[1]}")
                    passed_row = _native_row_passed(row)
                    if not passed_row:
                        failed_rows_in_step += 1
                    self.native_cases[ck] = {
                        "passed": passed_row,
                        "error": row.get("error"),
                        "shard": shard_name,
                        "checkout": checkout,
                        "expected_failure": bool(row.get("expectedFailure", False)),
                    }
                    added_native_keys.append(ck)
                if step.get("passed") is False and failed_rows_in_step == 0:
                    self.abnormal_steps.append(
                        {"shard": shard_name, "step": name, "kind": "harness", "reason": "native step failed with 0 failed case rows"}
                    )
                if (
                    failed_rows_in_step > 0
                    and ns.results == "native.json"
                    and ns.harness != release_check.COMPOSE
                    and (shard_dir / (name + ".log")).is_file()
                ):
                    log_text = (shard_dir / (name + ".log")).read_text(encoding="utf-8", errors="replace")
                    if known_reds.END_LINE not in log_text.splitlines():
                        self.abnormal_steps.append(
                            {"shard": shard_name, "step": name, "kind": "harness", "reason": "native harness log missing end line"}
                        )

            elif name == "python-units":
                log_path = shard_dir / "python-units.log"
                if not log_path.is_file():
                    self.abnormal_steps.append({"shard": shard_name, "step": name, "kind": "structural", "reason": "missing python-units.log"})
                    continue
                text = log_path.read_text(encoding="utf-8", errors="replace")
                counts, _good = release_check.python_counts(text)
                empty_partition_ok = isinstance(py_shard_meta, dict) and counts.get("status") == "OK" and int(counts.get("tests") or 0) == 0
                if counts.get("status") not in ("OK", "FAILED") or (int(counts.get("tests") or 0) <= 0 and not empty_partition_ok):
                    self.abnormal_steps.append(
                        {"shard": shard_name, "step": name, "kind": "structural", "reason": f"incomplete/unparseable python-units.log ({counts})"}
                    )
                elif isinstance(step.get("counts"), dict) and step["counts"] != counts:
                    self.abnormal_steps.append(
                        {"shard": shard_name, "step": name, "kind": "structural", "reason": "summary python-units counts disagree with log"}
                    )
                self.python_counts["shards"] += 1
                for key in ("tests", "failures", "errors", "skipped"):
                    self.python_counts[key] += int(counts.get(key, 0))
                parsed = parse_python_failures(text)
                parsed_total = sum(len(v) for v in parsed.values())
                expected_bad = int(counts.get("failures", 0)) + int(counts.get("errors", 0))
                if step.get("passed") is False and parsed_total == 0:
                    self.abnormal_steps.append(
                        {"shard": shard_name, "step": name, "kind": "structural", "reason": "python-units failed without parseable FAIL/ERROR blocks"}
                    )
                elif expected_bad != parsed_total:
                    self.abnormal_steps.append(
                        {
                            "shard": shard_name,
                            "step": name,
                            "kind": "structural",
                            "reason": f"python-units log reports {expected_bad} failures/errors but parsed {parsed_total} blocks",
                        }
                    )
                for raw_id, items in parsed.items():
                    norm_id = normalize_python_test_id(raw_id)
                    for kind, tb in items:
                        self.python_failures.setdefault(norm_id, []).append(
                            {
                                "raw_id": raw_id,
                                "kind": kind,
                                "tb": tb,
                                "cause": normalize_python_cause(kind, tb),
                                "shard": shard_name,
                            }
                        )
                    added_py_ids.append(norm_id)

            elif name == "node-units":
                log_path = shard_dir / "node-units.log"
                if not log_path.is_file():
                    self.abnormal_steps.append({"shard": shard_name, "step": name, "kind": "structural", "reason": "missing node-units.log"})
                    continue
                text = log_path.read_text(encoding="utf-8", errors="replace")
                counts, _good = release_check.node_counts(text)
                if int(counts.get("tests") or 0) <= 0:
                    self.abnormal_steps.append(
                        {"shard": shard_name, "step": name, "kind": "structural", "reason": f"incomplete/unparseable node-units.log ({counts})"}
                    )
                elif isinstance(step.get("counts"), dict) and step["counts"] != counts:
                    self.abnormal_steps.append(
                        {"shard": shard_name, "step": name, "kind": "structural", "reason": "summary node-units counts disagree with log"}
                    )
                self.node_counts = {k: int(v) for k, v in counts.items() if _is_int(v)}
                blocks = parse_node_tap_blocks(text)
                if step.get("passed") is False and not blocks:
                    self.abnormal_steps.append(
                        {"shard": shard_name, "step": name, "kind": "structural", "reason": "node-units failed without parseable TAP not-ok blocks"}
                    )
                for test_name, bodies in blocks.items():
                    self.node_failures[test_name] = sorted(cause_compare.cause(b) for b in bodies)
                    added_node_names.append(test_name)

            elif name == "deploy-refusals":
                log_path = shard_dir / "deploy-refusals.log"
                if not log_path.is_file():
                    self.abnormal_steps.append({"shard": shard_name, "step": name, "kind": "structural", "reason": "missing deploy-refusals.log"})
                    continue
                text = log_path.read_text(encoding="utf-8", errors="replace")
                counts, _good = release_check.python_counts(text)
                if counts.get("status") not in ("OK", "FAILED") or int(counts.get("tests") or 0) <= 0:
                    self.abnormal_steps.append(
                        {"shard": shard_name, "step": name, "kind": "structural", "reason": f"incomplete/unparseable deploy-refusals.log ({counts})"}
                    )
                for raw_id, items in parse_python_failures(text).items():
                    norm_id = normalize_python_test_id(raw_id)
                    for kind, tb in items:
                        self.deploy_refusals_failures.setdefault(norm_id, []).append(
                            {
                                "raw_id": raw_id,
                                "kind": kind,
                                "tb": tb,
                                "cause": normalize_python_cause(kind, tb),
                                "shard": shard_name,
                            }
                        )

            elif name == "wake-replay":
                self.wake_replay_step = step
                replay_root = shard_dir / "replay"
                if replay_root.is_dir():
                    for rep_json in sorted(replay_root.glob("candidate-*/replay.json")):
                        rep = _read_json(rep_json)
                        agents = rep.get("agents")
                        if isinstance(agents, dict):
                            for agent in agents.values():
                                if isinstance(agent, dict):
                                    lost = agent.get("lost")
                                    if isinstance(lost, list):
                                        self.wake_replay_evidence_lost += len(lost)
                                    elif _is_int(lost):
                                        self.wake_replay_evidence_lost += lost

        self.processed_shards.append(shard_name)
        return {
            "shard": shard_name,
            "steps": added_steps,
            "native_keys": added_native_keys,
            "python_ids": sorted(set(added_py_ids)),
            "node_names": sorted(set(added_node_names)),
        }


def load_run_directory(
    run_dir: Path,
    *,
    label: str,
    expected_run_id: str | None = None,
    expected_attempt: str = "1",
    expected_event: str | None = None,
    expected_tree: str | None = None,
    only_shards: set[str] | None = None,
) -> RunEvidence:
    if not run_dir.is_dir():
        raise Refused(f"{label} run directory does not exist: {run_dir}")
    ev = RunEvidence(label=label)
    rc_dir = run_dir / "release-check"
    if rc_dir.is_dir():
        ev.ingest_release_check(rc_dir)
    shard_dirs = sorted(
        (
            p
            for p in run_dir.iterdir()
            if p.is_dir()
            and SHARD_NAME_RE.fullmatch(p.name)
            and (only_shards is None or p.name in only_shards)
        ),
        key=lambda p: int(SHARD_NAME_RE.fullmatch(p.name).group(1)),
    )
    if not shard_dirs:
        raise Refused(f"{label} run directory has no check-N shard folders: {run_dir}")
    for shard_dir in shard_dirs:
        ev.ingest_shard(
            shard_dir,
            expected_run_id=expected_run_id,
            expected_attempt=expected_attempt,
            expected_event=expected_event,
            expected_tree=expected_tree,
        )
    return ev


# --- Comparison engine ---


def _excerpt(text: str | None, limit: int = 240) -> str:
    if not text:
        return ""
    flat = re.sub(r"\s+", " ", str(text)).strip()
    return flat if len(flat) <= limit else flat[: limit - 3] + "..."


def _wake_lost_total(ev: RunEvidence) -> int:
    """Read lost wake counts from release_check's real `series` schema (plus replay.json evidence)."""
    step = ev.wake_replay_step
    total = 0
    if isinstance(step, dict):
        series = step.get("series")
        if isinstance(series, dict):
            for agent in series.values():
                if isinstance(agent, dict):
                    lost = agent.get("lost")
                    if _is_int(lost):
                        total += lost
                    elif isinstance(lost, list):
                        total += len(lost)
    return max(total, ev.wake_replay_evidence_lost)


def _completeness_problems(ev: RunEvidence, merged: dict[str, dict], side: str) -> list[str]:
    problems: list[str] = []
    if ev.summary_missing_steps:
        problems.append(f"{side} summary reports missing step(s): {', '.join(ev.summary_missing_steps[:5])}")
    if ev.summary_missing_jobs:
        problems.append(f"{side} summary reports missing job(s): {', '.join(ev.summary_missing_jobs[:5])}")
    if ev.planned_shards:
        expected_shard_names = {f"check-{i}" for i in range(len(ev.planned_shards))}
        missing_shards = sorted(expected_shard_names - set(ev.processed_shards))
        if missing_shards:
            problems.append(f"{side} missing planned shard(s): {', '.join(missing_shards[:6])}")
    for name, info in sorted(merged.items()):
        parts = info["browser_parts"]
        planned = {f"check-{i}": job["browser_parts"][name] for i, job in enumerate(ev.planned_shards)
                   if isinstance(job, dict) and isinstance(job.get("browser_parts"), dict) and name in job["browser_parts"]}
        if planned or parts or any("browser_part" in step for _, step in ev.step_entries[name]):
            try:
                entries = [(shard, browser_parts.selection_of(step["browser_part"]))
                           for shard, step in ev.step_entries[name]]
                browser_parts.complete(name, [selection for _, selection in entries])
                if ev.planned_shards and (len(entries) != len(planned) or dict(entries) != planned):
                    problems.append(f"{side} {name} browser_parts differ from plan")
            except (KeyError, TypeError, ValueError):
                problems.append(f"{side} {name} incomplete browser_parts {parts}")
    if ev.python_shard_indices:
        totals = {tot for _, tot in ev.python_shard_indices}
        if len(totals) != 1:
            problems.append(f"{side} python-units shard totals disagree: {sorted(totals)}")
        else:
            tot = next(iter(totals))
            seen = [idx for idx, _ in ev.python_shard_indices]
            if sorted(seen) != list(range(1, tot + 1)):
                problems.append(f"{side} python-units shards incomplete: got {sorted(seen)} of 1..{tot}")
    if "python-units" in merged and ev.python_counts.get("tests", 0) <= 0:
        problems.append(f"{side} python-units ran 0 total tests across all shards")
    return problems


def _browser_replay_key(kind: str, step: str, case: str, phase=None, engine=None, expected_failure: bool = False) -> tuple:
    return (kind, step, case, phase, engine, bool(expected_failure))


def compare_evidence(
    candidate: RunEvidence,
    control: RunEvidence,
    *,
    complete: bool = True,
    replays: list[dict] | None = None,
    candidate_run_problems: list[str] | None = None,
    candidate_base_tree: str | None = None,
) -> dict:
    """Compare candidate evidence against control evidence, incrementally or at completion."""
    cand_steps = candidate.merged_steps()
    ctrl_steps = control.merged_steps()

    if candidate.scoped and isinstance(candidate.scoped.get("selected"), list):
        expected_steps = set(candidate.scoped["selected"])
    elif candidate.scoped and isinstance(candidate.scoped.get("not_run"), list):
        expected_steps = set(candidate.required_steps or ctrl_steps) - set(candidate.scoped["not_run"])
    else:
        expected_steps = set(candidate.required_steps or release_check.REQUIRED)

    missing_cand = sorted(expected_steps - set(cand_steps)) if complete else []
    missing_ctrl = sorted(set(control.required_steps or release_check.REQUIRED) - set(ctrl_steps))

    shared_step_names = sorted(set(cand_steps) & set(ctrl_steps))
    new_failed_steps = [
        s for s in shared_step_names if ctrl_steps[s]["passed"] and not cand_steps[s]["passed"]
    ]
    healed_steps = [
        s for s in shared_step_names if not ctrl_steps[s]["passed"] and cand_steps[s]["passed"]
    ]

    # Browser case-level comparison
    cand_fail_nat = {k: v for k, v in candidate.native_cases.items() if not v["passed"]}
    ctrl_fail_nat = {k: v for k, v in control.native_cases.items() if not v["passed"]}

    browser_cand_only = []
    for ck in sorted(set(cand_fail_nat) - set(ctrl_fail_nat)):
        row = cand_fail_nat[ck]
        browser_cand_only.append(
            {
                "step": ck[0],
                "case": ck[1],
                "phase": ck[2],
                "engine": ck[3],
                "expected_failure": ck[4],
                "in_control_inventory": ck in control.native_cases,
                "shard": row["shard"],
                "cause_normalized": normalize_browser_error(row["error"], checkout=row.get("checkout")),
                "error_excerpt": _excerpt(row["error"]),
            }
        )

    browser_ctrl_only = []
    disappeared_browser_cases = []
    if complete:
        for ck in sorted(set(ctrl_fail_nat) - set(cand_fail_nat)):
            if ck in candidate.native_cases:
                browser_ctrl_only.append(
                    {
                        "step": ck[0],
                        "case": ck[1],
                        "phase": ck[2],
                        "engine": ck[3],
                        "expected_failure": ck[4],
                    }
                )
        for ck in sorted(set(control.native_cases) - set(candidate.native_cases)):
            if ck[0] in cand_steps:
                disappeared_browser_cases.append(
                    {
                        "step": ck[0],
                        "case": ck[1],
                        "phase": ck[2],
                        "engine": ck[3],
                        "expected_failure": ck[4],
                    }
                )

    shared_nat_keys = sorted(set(cand_fail_nat) & set(ctrl_fail_nat))
    browser_changed = []
    for ck in shared_nat_keys:
        nc = normalize_browser_error(cand_fail_nat[ck]["error"], checkout=cand_fail_nat[ck].get("checkout"))
        nb = normalize_browser_error(ctrl_fail_nat[ck]["error"], checkout=ctrl_fail_nat[ck].get("checkout"))
        if nc != nb:
            browser_changed.append(
                {
                    "step": ck[0],
                    "case": ck[1],
                    "phase": ck[2],
                    "engine": ck[3],
                    "expected_failure": ck[4],
                    "control_cause": _excerpt(nb, 400),
                    "candidate_cause": _excerpt(nc, 400),
                }
            )

    # Python case-level comparison (aggregated across all shards)
    py_cand_only = []
    for tid in sorted(set(candidate.python_failures) - set(control.python_failures)):
        entries = candidate.python_failures[tid]
        first = entries[0]
        py_cand_only.append(
            {
                "test_id": tid,
                "raw_test_id": first["raw_id"],
                "target": python_unittest_target(first["raw_id"]),
                "kind": first["kind"],
                "shard": first["shard"],
                "cause_normalized": first["cause"],
                "cause_excerpt": _excerpt(first["cause"], 300),
            }
        )

    py_ctrl_only = sorted(set(control.python_failures) - set(candidate.python_failures)) if complete else []
    py_shared = sorted(set(candidate.python_failures) & set(control.python_failures))
    py_changed = []
    for tid in py_shared:
        cc = sorted(e["cause"] for e in candidate.python_failures[tid])
        bc = sorted(e["cause"] for e in control.python_failures[tid])
        if cc != bc:
            first = candidate.python_failures[tid][0]
            py_changed.append(
                {
                    "test_id": tid,
                    "raw_test_id": first["raw_id"],
                    "target": python_unittest_target(first["raw_id"]),
                    "control_causes": [_excerpt(x, 300) for x in bc],
                    "candidate_causes": [_excerpt(x, 300) for x in cc],
                }
            )

    # Node case-level comparison
    node_cand_only = sorted(set(candidate.node_failures) - set(control.node_failures))
    node_ctrl_only = sorted(set(control.node_failures) - set(candidate.node_failures)) if complete else []
    node_shared = sorted(set(candidate.node_failures) & set(control.node_failures))
    node_changed = []
    for name in node_shared:
        if candidate.node_failures[name] != control.node_failures[name]:
            node_changed.append(
                {
                    "test": name,
                    "control_causes": [_excerpt(x, 300) for x in control.node_failures[name]],
                    "candidate_causes": [_excerpt(x, 300) for x in candidate.node_failures[name]],
                }
            )

    # Deploy refusals & wake replay
    deploy_cand = cand_steps.get("deploy-refusals")
    deploy_ctrl = ctrl_steps.get("deploy-refusals")
    deploy_cand_only = sorted(set(candidate.deploy_refusals_failures) - set(control.deploy_refusals_failures))

    wake_cand = cand_steps.get("wake-replay")
    wake_ctrl = ctrl_steps.get("wake-replay")
    wake_cand_lost = _wake_lost_total(candidate)
    wake_ctrl_lost = _wake_lost_total(control)

    # Base alignment / stale PR base checks
    base_alignment_problems: list[str] = []
    if candidate.event == "pull_request":
        if candidate.base_sha and candidate.merge_first_parent and candidate.merge_first_parent != candidate.base_sha:
            base_alignment_problems.append(
                f"stale PR merge: merge.first_parent {candidate.merge_first_parent[:12]} != PR base {candidate.base_sha[:12]}"
            )
        if candidate.base_at_run_sha and candidate.merge_first_parent and candidate.base_at_run_sha != candidate.merge_first_parent:
            base_alignment_problems.append(
                f"base_at_run {candidate.base_at_run_sha[:12]} != merge.first_parent {candidate.merge_first_parent[:12]}"
            )
        cand_tested_base = candidate.merge_first_parent or candidate.base_sha
        if candidate_base_tree and control.merge_tree:
            if candidate_base_tree != control.merge_tree:
                base_alignment_problems.append(
                    f"stale PR base: candidate base tree {candidate_base_tree[:12]} != control tree {control.merge_tree[:12]}"
                )
        elif cand_tested_base and control.merge_sha and cand_tested_base != control.merge_sha:
            base_alignment_problems.append(
                f"candidate tested base {cand_tested_base[:12]} differs from control {control.merge_sha[:12]} (base tree unresolved)"
            )

    replay_list = list(replays or [])
    replay_by_key: dict[tuple, dict] = {}
    for r in replay_list:
        kind = r.get("kind")
        if kind in ("browser", "browser_changed"):
            k = _browser_replay_key(
                kind,
                r.get("step", ""),
                r.get("item", ""),
                r.get("phase"),
                r.get("engine"),
                bool(r.get("expected_failure", False)),
            )
        else:
            k = (kind, r.get("step"), r.get("item"))
        replay_by_key[k] = r

    # Compare abnormal steps against Live control: structural errors always fail, while
    # harness-level anomalies already matching control (same step + normalized reason) are shared.
    ctrl_abnormal_sigs = {
        (row.get("step"), normalize_browser_error(row.get("reason")))
        for row in control.abnormal_steps
        if row.get("kind") != "structural"
    }
    new_abnormal_cand = []
    shared_abnormal_cand = []
    for row in candidate.abnormal_steps:
        sig = (row.get("step"), normalize_browser_error(row.get("reason")))
        if row.get("kind") == "structural" or sig not in ctrl_abnormal_sigs:
            new_abnormal_cand.append(row)
        else:
            shared_abnormal_cand.append(row)
    ctrl_structural_abnormal = [row for row in control.abnormal_steps if row.get("kind") == "structural"]

    # Hard problems & integrity checks
    hard_problems: list[str] = list(candidate_run_problems or [])
    if candidate.integrity_errors:
        hard_problems.append(f"{len(candidate.integrity_errors)} candidate shard integrity error(s)")
    if control.integrity_errors:
        hard_problems.append(f"{len(control.integrity_errors)} control shard integrity error(s)")
    if candidate.cancelled_shards:
        hard_problems.append(f"{len(candidate.cancelled_shards)} cancelled candidate shard(s)")
    if control.cancelled_shards:
        hard_problems.append(f"{len(control.cancelled_shards)} cancelled control shard(s)")
    if new_abnormal_cand:
        hard_problems.append(f"{len(new_abnormal_cand)} new/structural abnormal candidate step(s)")
    if ctrl_structural_abnormal:
        hard_problems.append(f"{len(ctrl_structural_abnormal)} structural abnormal control step(s)")
    if complete:
        hard_problems.extend(_completeness_problems(candidate, cand_steps, "candidate"))
    hard_problems.extend(_completeness_problems(control, ctrl_steps, "control"))
    hard_problems.extend(base_alignment_problems)
    if missing_cand:
        hard_problems.append(f"{len(missing_cand)} missing candidate step(s): {', '.join(missing_cand[:5])}")
    if missing_ctrl:
        hard_problems.append(f"{len(missing_ctrl)} missing control step(s): {', '.join(missing_ctrl[:5])}")
    if disappeared_browser_cases:
        hard_problems.append(f"{len(disappeared_browser_cases)} control browser case(s) disappeared from candidate")
    if deploy_cand and not deploy_cand["passed"]:
        hard_problems.append("deploy-refusals failed on candidate")
    if wake_cand and (not wake_cand["passed"] or wake_cand_lost > wake_ctrl_lost):
        hard_problems.append(f"wake-replay failed or lost wakes on candidate (lost={wake_cand_lost})")
    if new_failed_steps:
        hard_problems.append(f"new failed step(s) vs control: {', '.join(new_failed_steps)}")

    unresolved_cand_only = 0
    reproduced_regressions: list[str] = []

    for item in py_cand_only:
        rep = replay_by_key.get(("python", "python-units", item["test_id"]))
        if rep is None:
            unresolved_cand_only += 1
        elif rep.get("verdict") == "regression":
            reproduced_regressions.append(f"python-units {item['test_id']}")
        elif rep.get("verdict") != "resolved":
            unresolved_cand_only += 1

    for item in browser_cand_only:
        rep = replay_by_key.get(
            _browser_replay_key("browser", item["step"], item["case"], item["phase"], item["engine"], item["expected_failure"])
        )
        if rep is None:
            unresolved_cand_only += 1
        elif rep.get("verdict") == "regression":
            reproduced_regressions.append(f"{item['step']} {item['case']}")
        elif rep.get("verdict") != "resolved":
            unresolved_cand_only += 1

    for name in node_cand_only:
        rep = replay_by_key.get(("node", "node-units", name))
        if rep is None:
            unresolved_cand_only += 1
        elif rep.get("verdict") == "regression":
            reproduced_regressions.append(f"node-units {name}")
        elif rep.get("verdict") != "resolved":
            unresolved_cand_only += 1

    unresolved_changed = 0
    for item in browser_changed:
        rep = replay_by_key.get(
            _browser_replay_key(
                "browser_changed", item["step"], item["case"], item["phase"], item["engine"], item["expected_failure"]
            )
        )
        if rep is None:
            unresolved_changed += 1
        elif rep.get("verdict") == "regression":
            reproduced_regressions.append(f"{item['step']} (changed cause) {item['case']}")
        elif rep.get("verdict") != "resolved":
            unresolved_changed += 1

    for item in py_changed:
        rep = replay_by_key.get(("python_changed", "python-units", item["test_id"]))
        if rep is None:
            unresolved_changed += 1
        elif rep.get("verdict") == "regression":
            reproduced_regressions.append(f"python-units (changed cause) {item['test_id']}")
        elif rep.get("verdict") != "resolved":
            unresolved_changed += 1

    if node_changed:
        unresolved_changed += len(node_changed)

    if reproduced_regressions:
        hard_problems.append(f"{len(reproduced_regressions)} locally reproduced regression(s)")

    if candidate.integrity_errors or control.integrity_errors:
        status = "integrity_error"
    elif not complete:
        status = "in_progress"
    elif hard_problems:
        status = "regression"
    elif unresolved_cand_only == 0 and unresolved_changed == 0:
        has_diffs = bool(
            py_cand_only or py_changed or browser_cand_only or browser_changed or node_cand_only or node_changed
        )
        status = "explained_by_replay" if has_diffs else "clean"
    else:
        status = "needs_replay"

    return {
        "schema_version": 1,
        "advisory": True,
        "authoritative": ADVISORY_NOTE,
        "generated_at": _now_iso(),
        "complete": complete,
        "status": status,
        "hard_problems": hard_problems,
        "reproduced_regressions": reproduced_regressions,
        "steps": {
            "completed_candidate": len(cand_steps),
            "completed_control": len(ctrl_steps),
            "missing_candidate": missing_cand,
            "missing_control": missing_ctrl,
            "new_failed_steps": new_failed_steps,
            "healed_steps": healed_steps,
            "abnormal_candidate": candidate.abnormal_steps,
            "new_abnormal_candidate": new_abnormal_cand,
            "shared_abnormal_candidate": shared_abnormal_cand,
            "abnormal_control": control.abnormal_steps,
            "cancelled_candidate_shards": candidate.cancelled_shards,
            "cancelled_control_shards": control.cancelled_shards,
            "integrity_errors_candidate": candidate.integrity_errors,
            "integrity_errors_control": control.integrity_errors,
        },
        "browser": {
            "candidate_cases": len(candidate.native_cases),
            "control_cases": len(control.native_cases),
            "candidate_failed": len(cand_fail_nat),
            "control_failed": len(ctrl_fail_nat),
            "shared_failed": len(shared_nat_keys),
            "shared_same_cause": len(shared_nat_keys) - len(browser_changed),
            "candidate_only_count": len(browser_cand_only),
            "control_only_count": len(browser_ctrl_only),
            "changed_causes_count": len(browser_changed),
            "disappeared_cases_count": len(disappeared_browser_cases),
            "candidate_only": browser_cand_only,
            "control_only": browser_ctrl_only,
            "changed_causes": browser_changed,
            "disappeared_cases": disappeared_browser_cases,
        },
        "python_units": {
            "candidate_counts": dict(candidate.python_counts),
            "control_counts": dict(control.python_counts),
            "candidate_failed": len(candidate.python_failures),
            "control_failed": len(control.python_failures),
            "shared_failed": len(py_shared),
            "shared_same_cause": len(py_shared) - len(py_changed),
            "candidate_only_count": len(py_cand_only),
            "control_only_count": len(py_ctrl_only),
            "changed_causes_count": len(py_changed),
            "candidate_only": py_cand_only,
            "control_only": py_ctrl_only,
            "changed_causes": py_changed,
        },
        "node_units": {
            "candidate_counts": dict(candidate.node_counts),
            "control_counts": dict(control.node_counts),
            "candidate_failed": len(candidate.node_failures),
            "control_failed": len(control.node_failures),
            "shared_failed": len(node_shared),
            "shared_same_cause": len(node_shared) - len(node_changed),
            "candidate_only_count": len(node_cand_only),
            "control_only_count": len(node_ctrl_only),
            "changed_causes_count": len(node_changed),
            "candidate_only": node_cand_only,
            "control_only": node_ctrl_only,
            "changed_causes": node_changed,
        },
        "deploy_refusals": {
            "candidate_passed": deploy_cand["passed"] if deploy_cand else None,
            "control_passed": deploy_ctrl["passed"] if deploy_ctrl else None,
            "candidate_only": deploy_cand_only,
        },
        "wake_replay": {
            "candidate_passed": wake_cand["passed"] if wake_cand else None,
            "control_passed": wake_ctrl["passed"] if wake_ctrl else None,
            "candidate_lost_wakes": wake_cand_lost,
            "control_lost_wakes": wake_ctrl_lost,
        },
        "replays": replay_list,
    }


# --- Local replay runner (strictly serialized through lane_lock.py) ---


def _js_exact_regex(name: str) -> str:
    return "^" + JS_REGEX_META.sub(r"\\\1", name) + "$"


def _is_mutating_browser_case(step_name: str, item: dict) -> bool:
    ns = known_reds.NATIVE.get(step_name)
    if ns is None:
        return False
    if ns.harness == release_check.READER and any(f in MUTATING_READER_MODES for f in ns.flags):
        return True
    if ns.harness == release_check.COMPOSE and item.get("expected_failure"):
        return True
    return False


def _browser_replay_argv(
    repo: Path,
    step_name: str,
    case_name: str,
    *,
    node_bin: str,
    chrome_bin: str,
    evidence_dir: Path,
) -> tuple[list[str], str]:
    ns = known_reds.NATIVE[step_name]
    harness = str(repo / ns.harness)
    if ns.harness in (release_check.PERSISTENCE, release_check.WEBKIT):
        return (
            [node_bin, harness, chrome_bin, str(evidence_dir), *ns.flags, _js_exact_regex(case_name)],
            ns.results,
        )
    if ns.harness == "tests/reader_openings_native.mjs":
        return ([node_bin, harness, chrome_bin, str(evidence_dir), _js_exact_regex(case_name)], ns.results)
    if ns.harness in (release_check.COMPOSE, release_check.FENCE_COPY, release_check.CARD_MARKS):
        filt = case_name if "|" not in case_name else max(case_name.split("|"), key=len)
        return ([node_bin, harness, chrome_bin, str(evidence_dir), filt], ns.results)
    return ([node_bin, harness, chrome_bin, str(evidence_dir), *ns.flags], ns.results)


class LocalReplayer:
    """Runs targeted local replays through `tools/lane_lock.py run` on clean checkouts."""

    def __init__(
        self,
        *,
        candidate_repo: Path,
        base_repo: Path | None,
        lane_lock: Path,
        python_bin: str = "/usr/bin/python3",
        node_bin: str | None = None,
        chrome_bin: str | None = None,
        playwright_dir: str | None = None,
        repeats: int = 3,
        max_replays: int = 40,
        timeout_s: int = 300,
    ):
        self.candidate_repo = candidate_repo.resolve()
        self.base_repo = base_repo.resolve() if base_repo else None
        self.lane_lock = lane_lock.resolve()
        self.python_bin = python_bin
        self.node_bin = node_bin
        self.chrome_bin = chrome_bin
        self.playwright_dir = playwright_dir
        self.repeats = max(1, int(repeats))
        self.max_replays = max(0, int(max_replays))
        self.timeout_s = max(30, int(timeout_s))
        self.count = 0

    def _run_locked(
        self, label: str, cwd: Path, cmd: list[str], extra_env: dict[str, str] | None = None
    ) -> tuple[int | None, str, bool]:
        """Run cmd via lane_lock.py in its own process group so timeouts cleanly kill child trees."""
        env = dict(os.environ)
        if extra_env:
            env.update(extra_env)
        argv = [self.python_bin, "-I", str(self.lane_lock), "run", "--label", label, "--", *cmd]
        proc = subprocess.Popen(
            argv,
            cwd=str(cwd),
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            start_new_session=True,
        )
        try:
            out, _ = proc.communicate(timeout=self.timeout_s)
            return proc.returncode, out or "", False
        except subprocess.TimeoutExpired:
            try:
                os.killpg(proc.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            try:
                out, _ = proc.communicate(timeout=5)
                return None, out or "", True
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                try:
                    out, _ = proc.communicate(timeout=5)
                except subprocess.TimeoutExpired:
                    out = ""
                return None, out or "", True

    def replay_python(self, item: dict, *, kind: str = "python") -> dict:
        started = time.monotonic()
        target = item.get("target")
        base_rec = {
            "kind": kind,
            "step": "python-units",
            "item": item["test_id"],
            "target": target,
            "repeats": self.repeats,
        }
        if not target:
            return {**base_rec, "verdict": "skipped", "reason": "could not parse unittest target"}
        if self.count >= self.max_replays:
            return {**base_rec, "verdict": "skipped", "reason": f"max_replays ({self.max_replays}) reached"}
        self.count += 1

        def _run_on(repo: Path, side: str) -> list[dict]:
            outcomes = []
            for idx in range(1, self.repeats + 1):
                with tempfile.TemporaryDirectory(prefix="cmp-judged-pyc-") as pyc_dir:
                    env = {
                        "PYTHONPATH": f"{repo}:{repo / 'tests'}",
                        "PYTHONPYCACHEPREFIX": pyc_dir,
                    }
                    code, output, timed_out = self._run_locked(
                        f"compare-judged py {side} {target} ({idx}/{self.repeats})",
                        repo,
                        [self.python_bin, "-m", "unittest", "-v", target],
                        extra_env=env,
                    )
                if timed_out:
                    outcomes.append({"pass": False, "exit": None, "ran": False, "timeout": True, "causes": []})
                    continue
                counts, _ = release_check.python_counts(output)
                ran = counts.get("status") in ("OK", "FAILED") and int(counts.get("tests") or 0) > 0
                parsed = parse_python_failures(output)
                causes = sorted(
                    {
                        normalize_python_cause(k, tb)
                        for entries in parsed.values()
                        for k, tb in entries
                    }
                )
                passed = ran and code == 0 and counts.get("status") == "OK" and not causes
                outcomes.append(
                    {
                        "pass": passed,
                        "exit": code,
                        "ran": ran,
                        "causes": causes,
                    }
                )
            return outcomes

        cand_outcomes = _run_on(self.candidate_repo, "cand")
        base_outcomes = None
        if all(o["pass"] for o in cand_outcomes):
            verdict = "resolved"
            reason = f"passed {self.repeats}/{self.repeats} local repeats on candidate"
        elif any(not o["ran"] for o in cand_outcomes):
            verdict = "unresolved"
            reason = "candidate local replay did not complete cleanly (timeout or runner failure)"
        elif self.base_repo is not None:
            base_outcomes = _run_on(self.base_repo, "base")
            if any(not o["ran"] for o in base_outcomes):
                verdict = "unresolved"
                reason = "base local replay did not complete cleanly (timeout or runner failure)"
            elif all(o["pass"] for o in base_outcomes):
                verdict = "regression"
                reason = f"failed on candidate but passed {self.repeats}/{self.repeats} on base"
            else:
                cand_causes = {c for o in cand_outcomes for c in o.get("causes") or []}
                base_causes = {c for o in base_outcomes for c in o.get("causes") or []}
                if cand_causes and base_causes and cand_causes <= base_causes:
                    verdict = "resolved"
                    reason = "matched normalized failure cause on exact base checkout"
                else:
                    verdict = "unresolved"
                    reason = "failed on both candidate and base with non-matching or empty causes"
        else:
            verdict = "unresolved"
            reason = "failed locally on candidate; no --base-repo supplied to compare"

        return {
            **base_rec,
            "candidate_outcomes": cand_outcomes,
            "base_outcomes": base_outcomes,
            "verdict": verdict,
            "reason": reason,
            "duration_s": round(time.monotonic() - started, 2),
        }

    def replay_browser(self, item: dict, *, kind: str = "browser") -> dict:
        started = time.monotonic()
        step_name = item["step"]
        case_name = item["case"]
        phase = item.get("phase")
        engine = item.get("engine")
        expected_failure = bool(item.get("expected_failure", False))
        base_rec = {
            "kind": kind,
            "step": step_name,
            "item": case_name,
            "phase": phase,
            "engine": engine,
            "expected_failure": expected_failure,
            "repeats": self.repeats,
        }
        if _is_mutating_browser_case(step_name, item):
            return {
                **base_rec,
                "verdict": "skipped",
                "reason": "mutating browser harness skipped to protect clean checkout",
            }
        if not self.node_bin or not self.chrome_bin:
            return {**base_rec, "verdict": "skipped", "reason": "missing --node or --chrome for browser replay"}
        ns = known_reds.NATIVE.get(step_name)
        if ns is None:
            return {**base_rec, "verdict": "skipped", "reason": f"unknown native step {step_name}"}
        if ns.harness in release_check.PLAYWRIGHT_HARNESSES and not self.playwright_dir:
            return {**base_rec, "verdict": "skipped", "reason": "missing --playwright for Playwright harness"}
        if self.count >= self.max_replays:
            return {**base_rec, "verdict": "skipped", "reason": f"max_replays ({self.max_replays}) reached"}
        self.count += 1

        def _run_on(repo: Path, side: str) -> list[dict]:
            outcomes = []
            for idx in range(1, self.repeats + 1):
                with tempfile.TemporaryDirectory(prefix="cmp-judged-br-") as tmp:
                    ev_dir = Path(tmp)
                    cmd, res_file = _browser_replay_argv(
                        repo,
                        step_name,
                        case_name,
                        node_bin=self.node_bin,
                        chrome_bin=self.chrome_bin,
                        evidence_dir=ev_dir,
                    )
                    env = {}
                    if self.playwright_dir:
                        env["AIM_PLAYWRIGHT_CORE"] = self.playwright_dir
                    code, _output, timed_out = self._run_locked(
                        f"compare-judged {step_name} {side} ({idx}/{self.repeats})",
                        repo,
                        cmd,
                        extra_env=env,
                    )
                    if timed_out:
                        outcomes.append(
                            {"pass": False, "exit": None, "case_found": False, "clean_exit": False, "timeout": True, "cause": None}
                        )
                        continue
                    rep_path = ev_dir / res_file
                    case_passed = None
                    case_cause = None
                    clean_exit = False
                    if rep_path.is_file():
                        try:
                            rep = json.loads(rep_path.read_text(encoding="utf-8"))
                            if res_file == "results.json":
                                clean_exit = rep.get("closed") is True and code in (0, 1)
                            else:
                                fx_code = rep.get("fixtureExitCode")
                                fx_ok = fx_code is None or (_is_int(fx_code) and fx_code == 0)
                                clean_exit = (
                                    rep.get("browserClosed") is True
                                    and fx_ok
                                    and rep.get("fixtureExitSignal") is None
                                    and code in (0, 1)
                                )
                            for row in rep.get("results") or []:
                                if (
                                    row.get("name") == case_name
                                    and row.get("phase") == phase
                                    and row.get("engine") == engine
                                    and bool(row.get("expectedFailure", False)) == expected_failure
                                ):
                                    case_passed = _native_row_passed(row)
                                    if not case_passed:
                                        case_cause = normalize_browser_error(row.get("error"), checkout=str(repo))
                                    break
                        except ValueError:
                            pass
                    outcomes.append(
                        {
                            "pass": clean_exit and case_passed is True,
                            "exit": code,
                            "case_found": case_passed is not None,
                            "clean_exit": clean_exit,
                            "cause": _excerpt(case_cause, 240) if case_cause else None,
                        }
                    )
            return outcomes

        cand_outcomes = _run_on(self.candidate_repo, "cand")
        base_outcomes = None
        if all(o["pass"] for o in cand_outcomes):
            verdict = "resolved"
            reason = f"passed {self.repeats}/{self.repeats} local repeats on candidate"
        elif any(not o["case_found"] or not o["clean_exit"] for o in cand_outcomes):
            verdict = "unresolved"
            reason = "candidate browser replay did not execute the exact case cleanly"
        elif self.base_repo is not None:
            base_outcomes = _run_on(self.base_repo, "base")
            if any(not o["case_found"] or not o["clean_exit"] for o in base_outcomes):
                verdict = "unresolved"
                reason = "base browser replay did not execute the exact case cleanly"
            elif all(o["pass"] for o in base_outcomes):
                verdict = "regression"
                reason = f"failed on candidate but passed {self.repeats}/{self.repeats} on base"
            else:
                cand_causes = {o["cause"] for o in cand_outcomes if not o["pass"] and o.get("cause")}
                base_causes = {o["cause"] for o in base_outcomes if not o["pass"] and o.get("cause")}
                if cand_causes and base_causes and cand_causes <= base_causes:
                    verdict = "resolved"
                    reason = "matched normalized failure cause on exact base checkout"
                else:
                    verdict = "unresolved"
                    reason = "failed on both candidate and base with non-matching or empty causes"
        else:
            verdict = "unresolved"
            reason = "failed locally on candidate; no --base-repo supplied to compare"

        return {
            **base_rec,
            "candidate_outcomes": cand_outcomes,
            "base_outcomes": base_outcomes,
            "verdict": verdict,
            "reason": reason,
            "duration_s": round(time.monotonic() - started, 2),
        }


# --- Download & live polling orchestration ---


def _latest_named_artifacts(artifacts: list[dict]) -> dict[str, dict]:
    """Return `{name: artifact}` for non-expired `release-check` and `check-N` artifacts."""
    chosen: dict[str, dict] = {}
    for art in artifacts:
        if art.get("expired"):
            continue
        name = art.get("name") or ""
        if name != "release-check" and not SHARD_NAME_RE.fullmatch(name):
            continue
        prev = chosen.get(name)
        if prev is None or int(art.get("id") or 0) > int(prev.get("id") or 0):
            chosen[name] = art
    return chosen


def ensure_artifact_downloaded(client: GitHubClient, artifact: dict, target_dir: Path) -> Path:
    marker = target_dir / ".artifact-id"
    art_id = str(artifact["id"])
    if marker.is_file() and marker.read_text(encoding="utf-8").strip() == art_id:
        return target_dir
    size_bytes = artifact.get("size_in_bytes")
    if _is_int(size_bytes) and size_bytes > MAX_ARTIFACT_DOWNLOAD_BYTES:
        raise Refused(f"artifact {artifact.get('name')} ({art_id}) exceeds download cap ({size_bytes} bytes)")
    raw_zip = client.download_artifact_zip(int(artifact["id"]))
    extract_artifact_zip(raw_zip, target_dir)
    _atomic_write(marker, (art_id + "\n").encode("utf-8"))
    return target_dir


def download_completed_run(
    client: GitHubClient,
    run_id: int,
    dest_dir: Path,
    *,
    label: str,
    expected_attempt: str = "1",
    expected_event: str | None = None,
    expected_tree: str | None = None,
) -> RunEvidence:
    artifacts = _latest_named_artifacts(client.list_artifacts(run_id))
    shard_names = {n for n in artifacts if SHARD_NAME_RE.fullmatch(n)}
    if not shard_names:
        raise Refused(f"{label} run {run_id} has no downloadable Checks shard artifacts")
    for name in sorted(artifacts):
        ensure_artifact_downloaded(client, artifacts[name], dest_dir / name)
    return load_run_directory(
        dest_dir,
        label=label,
        expected_run_id=str(run_id),
        expected_attempt=expected_attempt,
        expected_event=expected_event,
        expected_tree=expected_tree,
        only_shards=shard_names,
    )


def _verify_replay_checkout(
    repo: Path,
    expected_shas: tuple[str | None, ...],
    expected_tree: str | None,
    label: str,
) -> None:
    valid_shas = {s for s in expected_shas if isinstance(s, str) and SHA_RE.fullmatch(s)}
    if not expected_tree and not valid_shas:
        raise Refused(f"cannot verify {label} replay checkout without an expected commit or tree SHA")
    status = _git_output(repo, "status", "--porcelain", "--untracked-files=normal")
    if status is None:
        raise Refused(f"{label} checkout is not a readable git repo: {repo}")
    if status:
        raise Refused(f"{label} checkout has uncommitted changes: {repo}")
    actual_sha = _git_output(repo, "rev-parse", "HEAD")
    actual_tree = _git_output(repo, "rev-parse", "HEAD^{tree}")
    if expected_tree:
        if actual_tree != expected_tree:
            raise Refused(f"{label} checkout tree {actual_tree} != expected {expected_tree}")
        return
    if actual_sha not in valid_shas:
        raise Refused(f"{label} checkout HEAD {actual_sha} not in expected {sorted(valid_shas)}")


def poll_and_compare(
    client: GitHubClient,
    *,
    candidate_run_id: int,
    control: RunEvidence,
    cache_dir: Path,
    poll: bool,
    poll_interval: float,
    poll_timeout: float,
    replayer: LocalReplayer | None = None,
    replay_changed: bool = True,
    verify_candidate_repo: bool = False,
    progress=print,
) -> tuple[RunEvidence, list[dict], dict]:
    """Fetch candidate shards (immediately or polling incrementally) and optionally replay diffs."""
    if poll_interval <= 0:
        raise Refused(f"--poll-interval must be positive, not {poll_interval!r}")
    if poll_timeout <= 0:
        raise Refused(f"--poll-timeout must be positive, not {poll_timeout!r}")

    cand_dir = cache_dir / f"run-{candidate_run_id}"
    candidate = RunEvidence(label="candidate")
    replays: list[dict] = []
    submitted_keys: set[tuple] = set()
    futures = []
    candidate_repo_verified = not verify_candidate_repo
    executor = ThreadPoolExecutor(max_workers=1) if replayer is not None else None
    started = time.monotonic()

    def _queue_new_replays(delta: dict) -> None:
        nonlocal candidate_repo_verified
        if executor is None or replayer is None:
            return
        if candidate.integrity_errors or control.integrity_errors:
            return
        if not candidate_repo_verified:
            if not candidate.merge_tree and not candidate.merge_sha:
                return
            _verify_replay_checkout(
                replayer.candidate_repo,
                (candidate.merge_sha,),
                candidate.merge_tree,
                "candidate",
            )
            candidate_repo_verified = True

        for tid in delta.get("python_ids") or []:
            first = candidate.python_failures[tid][0]
            if tid not in control.python_failures:
                key = ("python", "python-units", tid)
                if key in submitted_keys:
                    continue
                submitted_keys.add(key)
                item = {
                    "test_id": tid,
                    "raw_test_id": first["raw_id"],
                    "target": python_unittest_target(first["raw_id"]),
                }
                progress(f"[replay queued] python-units {tid}", flush=True)
                futures.append(executor.submit(replayer.replay_python, item, kind="python"))
            elif replay_changed:
                cc = sorted(e["cause"] for e in candidate.python_failures[tid])
                bc = sorted(e["cause"] for e in control.python_failures[tid])
                if cc != bc:
                    key = ("python_changed", "python-units", tid)
                    if key in submitted_keys:
                        continue
                    submitted_keys.add(key)
                    item = {
                        "test_id": tid,
                        "raw_test_id": first["raw_id"],
                        "target": python_unittest_target(first["raw_id"]),
                    }
                    progress(f"[replay queued changed-cause] python-units {tid}", flush=True)
                    futures.append(executor.submit(replayer.replay_python, item, kind="python_changed"))

        for ck in delta.get("native_keys") or []:
            row = candidate.native_cases[ck]
            if row["passed"]:
                continue
            ctrl_row = control.native_cases.get(ck)
            ctrl_failed = ctrl_row is not None and not ctrl_row["passed"]
            item = {
                "step": ck[0],
                "case": ck[1],
                "phase": ck[2],
                "engine": ck[3],
                "expected_failure": ck[4],
            }
            if not ctrl_failed:
                key = _browser_replay_key("browser", ck[0], ck[1], ck[2], ck[3], ck[4])
                if key in submitted_keys:
                    continue
                submitted_keys.add(key)
                progress(f"[replay queued] {ck[0]} :: {ck[1]}", flush=True)
                futures.append(executor.submit(replayer.replay_browser, item, kind="browser"))
            elif replay_changed:
                nc = normalize_browser_error(row["error"], checkout=row.get("checkout"))
                nb = normalize_browser_error(ctrl_row["error"], checkout=ctrl_row.get("checkout"))
                if nc != nb:
                    key = _browser_replay_key("browser_changed", ck[0], ck[1], ck[2], ck[3], ck[4])
                    if key in submitted_keys:
                        continue
                    submitted_keys.add(key)
                    progress(f"[replay queued changed-cause] {ck[0]} :: {ck[1]}", flush=True)
                    futures.append(executor.submit(replayer.replay_browser, item, kind="browser_changed"))

    aborted = False
    try:
        run_meta: dict = {}
        final_pass_done = False
        release_check_ingested = False
        while True:
            run_meta = client.get_run(candidate_run_id)
            artifacts = _latest_named_artifacts(client.list_artifacts(candidate_run_id))

            if "release-check" in artifacts and not release_check_ingested:
                ensure_artifact_downloaded(client, artifacts["release-check"], cand_dir / "release-check")
                candidate.ingest_release_check(cand_dir / "release-check")
                release_check_ingested = True

            new_shards = sorted(
                (name for name in artifacts if SHARD_NAME_RE.fullmatch(name) and name not in candidate.processed_shards),
                key=lambda n: int(SHARD_NAME_RE.fullmatch(n).group(1)),
            )
            for name in new_shards:
                ensure_artifact_downloaded(client, artifacts[name], cand_dir / name)
                delta = candidate.ingest_shard(
                    cand_dir / name,
                    expected_run_id=str(candidate_run_id),
                    expected_attempt="1",
                )
                cand_only_br = sum(
                    1
                    for ck in delta.get("native_keys") or []
                    if not candidate.native_cases[ck]["passed"]
                    and (ck not in control.native_cases or control.native_cases[ck]["passed"])
                )
                cand_only_py = sum(
                    1 for tid in delta.get("python_ids") or [] if tid not in control.python_failures
                )
                progress(
                    f"[shard {name}] steps={','.join(delta.get('steps') or [])} "
                    f"cand_only_browser={cand_only_br} cand_only_python={cand_only_py}",
                    flush=True,
                )
                _queue_new_replays(delta)

            if not poll:
                break
            if run_meta.get("status") == "completed":
                if "release-check" in artifacts or final_pass_done:
                    break
                final_pass_done = True
            if time.monotonic() - started >= poll_timeout:
                raise Refused(
                    f"timed out after {int(poll_timeout)}s polling candidate run {candidate_run_id} "
                    f"(status={run_meta.get('status')}, shards={len(candidate.processed_shards)})"
                )
            time.sleep(poll_interval)
    except BaseException:
        aborted = True
        raise
    finally:
        if executor is not None:
            if aborted:
                executor.shutdown(wait=True, cancel_futures=True)
            else:
                try:
                    for fut in futures:
                        replays.append(fut.result())
                finally:
                    executor.shutdown(wait=True, cancel_futures=True)

    return candidate, replays, run_meta


# --- Human summary & CLI ---


def format_summary(receipt: dict) -> str:
    cand = receipt.get("candidate") or {}
    ctrl = receipt.get("control") or {}
    steps = receipt["steps"]
    br = receipt["browser"]
    py = receipt["python_units"]
    nd = receipt["node_units"]
    scope = receipt.get("comparison_scope") or "live"
    if scope == "historical_base":
        scope_line = "Scope:     HISTORICAL BASE (not current Live; explicit --historical-base)"
    elif scope == "offline_directories":
        scope_line = "Scope:     OFFLINE DIRECTORIES (no live branch verification)"
    else:
        scope_line = "Scope:     LIVE (verified against release branch tip)"
    lines = [
        f"Status: {receipt['status']} (advisory; authenticated Checks + protected Verdict stay authoritative)",
        scope_line,
        f"Candidate: run={cand.get('run_id')} commit={str(cand.get('merge_sha') or '')[:12]} "
        f"tree={str(cand.get('merge_tree') or '')[:12]}",
        f"Control:   run={ctrl.get('run_id')} reused={ctrl.get('reused')} "
        f"commit={str(ctrl.get('merge_sha') or '')[:12]} tree={str(ctrl.get('merge_tree') or '')[:12]}",
        f"Steps:     candidate={steps['completed_candidate']} control={steps['completed_control']} "
        f"new_failed={len(steps['new_failed_steps'])} missing_cand={len(steps['missing_candidate'])} "
        f"new_abnormal={len(steps['new_abnormal_candidate'])} (shared_abnormal={len(steps['shared_abnormal_candidate'])})",
        f"Browser:   shared={br['shared_failed']} (same_cause={br['shared_same_cause']}, "
        f"changed={br['changed_causes_count']}), cand_only={br['candidate_only_count']}, "
        f"ctrl_only={br['control_only_count']}, disappeared={br['disappeared_cases_count']}",
        f"Python:    shards={py['candidate_counts'].get('shards', 0)}/{py['control_counts'].get('shards', 0)} "
        f"shared={py['shared_failed']} (changed={py['changed_causes_count']}), "
        f"cand_only={py['candidate_only_count']}, ctrl_only={py['control_only_count']}",
        f"Node:      tests={nd['candidate_counts'].get('tests', '?')}/{nd['control_counts'].get('tests', '?')} "
        f"shared_fail={nd['shared_failed']} (changed={nd['changed_causes_count']}), "
        f"cand_only={nd['candidate_only_count']}",
        f"Deploy refusals: cand={receipt['deploy_refusals']['candidate_passed']} "
        f"ctrl={receipt['deploy_refusals']['control_passed']} | "
        f"Wake replay: cand={receipt['wake_replay']['candidate_passed']} "
        f"(lost={receipt['wake_replay']['candidate_lost_wakes']}) "
        f"ctrl={receipt['wake_replay']['control_passed']} "
        f"(lost={receipt['wake_replay']['control_lost_wakes']})",
    ]
    if receipt["hard_problems"]:
        lines.append("Hard problems: " + "; ".join(receipt["hard_problems"]))
    if py["candidate_only"]:
        lines.append("Candidate-only Python failures:")
        for row in py["candidate_only"]:
            lines.append(f"  - {row['test_id']}: {row['cause_excerpt'][:140]}")
    if py["changed_causes"]:
        lines.append(f"Python changed causes ({len(py['changed_causes'])}):")
        for row in py["changed_causes"][:15]:
            lines.append(f"  - {row['test_id']}")
        if len(py["changed_causes"]) > 15:
            lines.append(f"  ... (+{len(py['changed_causes']) - 15} more in receipt JSON)")
    if nd["candidate_only"]:
        lines.append("Candidate-only Node failures:")
        for name in nd["candidate_only"][:15]:
            lines.append(f"  - {name}")
    if nd["changed_causes"]:
        lines.append(f"Node changed causes ({len(nd['changed_causes'])}):")
        for row in nd["changed_causes"][:15]:
            lines.append(f"  - {row['test']}")
    if receipt["deploy_refusals"]["candidate_only"]:
        lines.append("Candidate-only deploy-refusals failures:")
        for tid in receipt["deploy_refusals"]["candidate_only"][:10]:
            lines.append(f"  - {tid}")
    if br["candidate_only"]:
        lines.append("Candidate-only browser failures:")
        for row in br["candidate_only"][:25]:
            lines.append(f"  - [{row['step']}] {row['case']}")
        if len(br["candidate_only"]) > 25:
            lines.append(f"  ... (+{len(br['candidate_only']) - 25} more in receipt JSON)")
    if br["changed_causes"]:
        lines.append(f"Browser changed causes ({len(br['changed_causes'])}):")
        for row in br["changed_causes"][:15]:
            lines.append(f"  - [{row['step']}] {row['case']}")
        if len(br["changed_causes"]) > 15:
            lines.append(f"  ... (+{len(br['changed_causes']) - 15} more in receipt JSON)")
    if receipt["replays"]:
        counts = Counter(r.get("verdict") for r in receipt["replays"])
        lines.append(f"Local replays ({len(receipt['replays'])}): {dict(counts)}")
    return "\n".join(lines)


def _run_offline_replays(
    comp: dict,
    replayer: LocalReplayer,
    *,
    replay_changed: bool,
    progress=print,
) -> list[dict]:
    replays: list[dict] = []
    for item in comp["python_units"]["candidate_only"]:
        progress(f"[replay] python-units {item['test_id']}", flush=True)
        replays.append(replayer.replay_python(item, kind="python"))
    if replay_changed:
        for item in comp["python_units"]["changed_causes"]:
            progress(f"[replay changed-cause] python-units {item['test_id']}", flush=True)
            replays.append(replayer.replay_python(item, kind="python_changed"))
    for item in comp["browser"]["candidate_only"]:
        progress(f"[replay] {item['step']} :: {item['case']}", flush=True)
        replays.append(replayer.replay_browser(item, kind="browser"))
    if replay_changed:
        for item in comp["browser"]["changed_causes"]:
            progress(f"[replay changed-cause] {item['step']} :: {item['case']}", flush=True)
            replays.append(replayer.replay_browser(item, kind="browser_changed"))
    return replays


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--candidate", type=int, help="GitHub Actions Checks run ID for the candidate PR")
    parser.add_argument("--control", type=int, help="Explicit GitHub Actions Checks run ID for the Live control")
    parser.add_argument("--candidate-dir", type=Path, help="Offline directory holding candidate check-* artifacts")
    parser.add_argument("--control-dir", type=Path, help="Offline directory holding control check-* artifacts")
    parser.add_argument("--base", help="Verified Live commit SHA (40 hex), or historical base SHA with --historical-base")
    parser.add_argument("--base-tree", help="Explicit verified Live Git tree SHA (40 hex)")
    parser.add_argument("--live-repo", type=Path, help="Clean Live checkout path used to read verified Live HEAD and tree")
    parser.add_argument(
        "--historical-base",
        action="store_true",
        help="Explicitly allow comparing against a historical base behind the current release branch tip",
    )
    parser.add_argument("--before", help="Only consider control runs completed on/before this ISO-8601 timestamp (requires --historical-base)")
    parser.add_argument("--repo", help="GitHub owner/name (defaults from git remote origin)")
    parser.add_argument("--release-branch", default=DEFAULT_RELEASE_BRANCH)
    parser.add_argument("--workflow", default=DEFAULT_WORKFLOW)
    parser.add_argument("--git-dir", type=Path, default=REPO_ROOT, help="Git repo used to resolve commit trees")
    parser.add_argument("--cache-dir", type=Path, help="Directory to cache lightweight downloaded run artifacts")
    parser.add_argument("--out", type=Path, help="Output directory or JSON path for comparison-receipt.json")
    parser.add_argument("--poll", action="store_true", help="Poll candidate shards incrementally until complete")
    parser.add_argument("--poll-interval", type=float, default=15.0)
    parser.add_argument("--poll-timeout", type=float, default=7200.0)
    parser.add_argument("--select-control-only", action="store_true", help="Only select and print the reusable control run JSON")
    parser.add_argument("--replay", action="store_true", help="Replay candidate-only failures locally via lane_lock.py")
    parser.add_argument("--no-replay-changed", action="store_true", help="Skip replaying changed-cause failures")
    parser.add_argument("--candidate-repo", type=Path, help="Clean candidate checkout for --replay")
    parser.add_argument("--base-repo", type=Path, help="Clean Live/base checkout for --replay")
    parser.add_argument("--lane-lock", type=Path, default=REPO_ROOT / "tools" / "lane_lock.py")
    parser.add_argument("--python", default="/usr/bin/python3")
    parser.add_argument("--node", help="Node binary for browser replays")
    parser.add_argument("--chrome", help="Chrome for Testing executable for browser replays")
    parser.add_argument("--playwright", help="playwright-core package directory for Playwright replays")
    parser.add_argument("--replay-repeats", type=int, default=3)
    parser.add_argument("--max-replays", type=int, default=40)
    parser.add_argument("--json", action="store_true", dest="print_json", help="Print full receipt JSON to stdout")
    return parser


def _receipt_path(out: Path | None) -> Path | None:
    if out is None:
        return None
    if out.suffix == ".json":
        return out
    return out / "comparison-receipt.json"


def _control_unusable_reasons(cand_ctrl: RunEvidence) -> list[str]:
    reasons: list[str] = []
    if cand_ctrl.integrity_errors:
        reasons.append("integrity_errors")
    if cand_ctrl.cancelled_shards:
        reasons.append("cancelled_shards")
    if any(row.get("kind") == "structural" for row in cand_ctrl.abnormal_steps):
        reasons.append("structural_abnormal_steps")
    merged = cand_ctrl.merged_steps()
    missing_ctrl = sorted(set(cand_ctrl.required_steps or release_check.REQUIRED) - set(merged))
    if missing_ctrl:
        reasons.append(f"missing_steps({len(missing_ctrl)})")
    comp_probs = _completeness_problems(cand_ctrl, merged, "control")
    if comp_probs:
        reasons.append("incomplete")
    return reasons


def _resolve_candidate_base_tree(
    candidate: RunEvidence,
    *,
    client: GitHubClient | None,
    git_dir: Path | None,
) -> str | None:
    base_commit = candidate.merge_first_parent or candidate.base_sha
    if not isinstance(base_commit, str) or not SHA_RE.fullmatch(base_commit):
        return None
    if client is not None:
        return client.tree_for_commit(base_commit)
    if git_dir is not None:
        local = _git_output(git_dir, "rev-parse", "--verify", f"{base_commit}^{{tree}}")
        if local and SHA_RE.fullmatch(local):
            return local
    return None


def _read_live_repo_identity(live_repo: Path) -> tuple[str, str]:
    status = _git_output(live_repo, "status", "--porcelain", "--untracked-files=no")
    if status is None:
        raise Refused(f"--live-repo is not a readable git checkout: {live_repo}")
    if status:
        raise Refused(f"--live-repo has modified tracked files: {live_repo}")
    sha = _git_output(live_repo, "rev-parse", "--verify", "HEAD^{commit}")
    tree = _git_output(live_repo, "rev-parse", "--verify", "HEAD^{tree}")
    if not (isinstance(sha, str) and SHA_RE.fullmatch(sha) and isinstance(tree, str) and SHA_RE.fullmatch(tree)):
        raise Refused(f"cannot read HEAD commit and tree from --live-repo {live_repo}")
    return sha, tree


def _resolve_verified_base(
    *,
    client: GitHubClient | None,
    git_dir: Path | None,
    live_repo: Path | None,
    base_sha: str | None,
    base_tree: str | None,
    release_branch: str,
    historical_base: bool,
    require_explicit: bool,
) -> tuple[str | None, str | None, dict]:
    """Resolve an independently verified Live (or explicitly marked historical) commit/tree.

    Never infers Live from the candidate PR's own metadata.
    """
    if base_sha and not SHA_RE.fullmatch(base_sha):
        raise Refused(f"invalid --base SHA: {base_sha!r}")
    if base_tree and not SHA_RE.fullmatch(base_tree):
        raise Refused(f"invalid --base-tree SHA: {base_tree!r}")

    repo_sha, repo_tree = _read_live_repo_identity(live_repo) if live_repo is not None else (None, None)
    if repo_sha and base_sha and repo_sha != base_sha:
        raise Refused(f"--live-repo HEAD {repo_sha} disagrees with --base {base_sha}")
    if repo_tree and base_tree and repo_tree != base_tree:
        raise Refused(f"--live-repo tree {repo_tree} disagrees with --base-tree {base_tree}")

    eff_sha = base_sha or repo_sha
    eff_tree = base_tree or repo_tree

    if require_explicit and not eff_sha and not eff_tree:
        raise Refused(
            "pass an independently verified Live identity via --base LIVE_SHA, --base-tree LIVE_TREE, "
            "or --live-repo PATH (never inferred from the candidate PR's own metadata)"
        )

    if eff_sha:
        if repo_tree is not None and eff_sha == repo_sha:
            resolved = repo_tree
        elif client is not None:
            resolved = client.tree_for_commit(eff_sha)
        elif git_dir is not None:
            local = _git_output(git_dir, "rev-parse", "--verify", f"{eff_sha}^{{tree}}")
            resolved = local if (isinstance(local, str) and SHA_RE.fullmatch(local)) else None
        else:
            resolved = None
        if eff_tree and resolved is None:
            raise Refused(f"cannot verify tree for --base {eff_sha} against --base-tree {eff_tree}")
        if eff_tree and resolved != eff_tree:
            raise Refused(f"--base {eff_sha} has tree {resolved}, not --base-tree {eff_tree}")
        if not eff_tree:
            if resolved is None:
                raise Refused(f"cannot resolve Git tree for --base {eff_sha}")
            eff_tree = resolved

    meta: dict = {
        "historical_base": bool(historical_base),
        "live_repo": str(live_repo.resolve()) if live_repo is not None else None,
        "supplied_base_sha": eff_sha,
        "verified_base_tree": eff_tree,
        "current_release_branch_head": None,
        "current_release_branch_tree": None,
    }

    if client is not None and eff_tree is not None:
        branch_sha = client.branch_head_sha(release_branch)
        branch_tree = client.tree_for_commit(branch_sha)
        if not branch_tree:
            raise Refused(f"cannot resolve Git tree for current {release_branch} tip {branch_sha}")
        meta["current_release_branch_head"] = branch_sha
        meta["current_release_branch_tree"] = branch_tree
        if not historical_base and eff_tree != branch_tree:
            raise Refused(
                f"supplied base tree {eff_tree[:12]} does not match current {release_branch} tip "
                f"{branch_sha[:12]} (tree {branch_tree[:12]}); pass --historical-base explicitly "
                f"for a historical-base comparison"
            )

    return eff_sha, eff_tree, meta


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    try:
        if args.poll_interval <= 0:
            raise Refused(f"--poll-interval must be positive, not {args.poll_interval!r}")
        if args.poll_timeout <= 0:
            raise Refused(f"--poll-timeout must be positive, not {args.poll_timeout!r}")
        if args.before and not args.historical_base:
            raise Refused("--before is only permitted with --historical-base")

        offline_mode = bool(args.candidate_dir or args.control_dir)
        repo_slug = None if offline_mode else (args.repo or detect_repo_slug(args.git_dir))
        client = GitHubClient(repo_slug, git_dir=args.git_dir) if repo_slug else None

        # Mode 1: control selection only
        if args.select_control_only:
            if client is None:
                raise Refused("pass --repo OWNER/NAME or run inside a checkout with a GitHub origin")
            live_sha, live_tree, base_meta = _resolve_verified_base(
                client=client,
                git_dir=args.git_dir,
                live_repo=args.live_repo,
                base_sha=args.base,
                base_tree=args.base_tree,
                release_branch=args.release_branch,
                historical_base=args.historical_base,
                require_explicit=True,
            )
            runs = client.list_push_runs(workflow=args.workflow, branch=args.release_branch)
            chosen, skipped = select_control_run(
                runs,
                live_sha=live_sha,
                live_tree=live_tree,
                release_branch=args.release_branch,
                workflow=args.workflow,
                tree_of=client.tree_for_commit,
                before=args.before,
            )
            payload = {
                "reused": chosen is not None,
                "comparison_scope": "historical_base" if args.historical_base else "live",
                "historical_base": bool(args.historical_base),
                "live_sha": live_sha,
                "live_tree": live_tree,
                "base_verification": base_meta,
                "selected": chosen,
                "skipped_recent": skipped[:10],
            }
            print(json.dumps(payload, indent=2))
            return 0 if chosen is not None else 2

        replayer = None
        if args.replay:
            if not args.candidate_repo:
                raise Refused("--replay requires --candidate-repo pointing to a clean candidate checkout")
            replayer = LocalReplayer(
                candidate_repo=args.candidate_repo,
                base_repo=args.base_repo,
                lane_lock=args.lane_lock,
                python_bin=args.python,
                node_bin=args.node,
                chrome_bin=args.chrome,
                playwright_dir=args.playwright,
                repeats=args.replay_repeats,
                max_replays=args.max_replays,
            )

        control_reused = False
        control_selection_meta: dict | None = None
        base_meta: dict = {"historical_base": bool(args.historical_base)}
        comparison_scope = "historical_base" if args.historical_base else "live"
        replays: list[dict] = []
        candidate_run_problems: list[str] = []
        ephemeral_cache: tempfile.TemporaryDirectory | None = None

        try:
            # Offline directory mode
            if offline_mode:
                if not (args.candidate_dir and args.control_dir):
                    raise Refused("offline mode requires both --candidate-dir and --control-dir")
                if args.candidate or args.control or args.poll:
                    raise Refused("cannot combine --candidate-dir/--control-dir with --candidate, --control, or --poll")
                if args.candidate_dir.resolve() == args.control_dir.resolve():
                    raise Refused("--candidate-dir and --control-dir must be distinct directories")
                live_sha, live_tree, base_meta = _resolve_verified_base(
                    client=None,
                    git_dir=args.git_dir,
                    live_repo=args.live_repo,
                    base_sha=args.base,
                    base_tree=args.base_tree,
                    release_branch=args.release_branch,
                    historical_base=args.historical_base,
                    require_explicit=False,
                )
                if args.historical_base:
                    comparison_scope = "historical_base"
                else:
                    comparison_scope = "offline_directories"
                control = load_run_directory(
                    args.control_dir,
                    label="control",
                    expected_attempt="1",
                    expected_event="push",
                    expected_tree=live_tree,
                )
                candidate = load_run_directory(args.candidate_dir, label="candidate", expected_attempt="1")
                control_reused = True
                if replayer is not None and not (candidate.integrity_errors or control.integrity_errors):
                    _verify_replay_checkout(
                        args.candidate_repo, (candidate.merge_sha,), candidate.merge_tree, "candidate"
                    )
                    if args.base_repo:
                        _verify_replay_checkout(
                            args.base_repo, (control.merge_sha,), control.merge_tree, "base"
                        )
                    initial = compare_evidence(candidate, control, complete=True)
                    replays = _run_offline_replays(
                        initial,
                        replayer,
                        replay_changed=not args.no_replay_changed,
                    )
                complete = True
            else:
                if not args.candidate:
                    raise Refused("pass --candidate RUN_ID (or --candidate-dir and --control-dir)")
                if client is None:
                    raise Refused("pass --repo OWNER/NAME or run inside a checkout with a GitHub origin")

                live_sha, live_tree, base_meta = _resolve_verified_base(
                    client=client,
                    git_dir=args.git_dir,
                    live_repo=args.live_repo,
                    base_sha=args.base,
                    base_tree=args.base_tree,
                    release_branch=args.release_branch,
                    historical_base=args.historical_base,
                    require_explicit=True,
                )
                comparison_scope = "historical_base" if args.historical_base else "live"

                if args.cache_dir is not None:
                    cache_dir = args.cache_dir
                elif args.out is not None and args.out.suffix != ".json":
                    cache_dir = args.out / "artifacts"
                else:
                    ephemeral_cache = tempfile.TemporaryDirectory(prefix="compare-judged-")
                    cache_dir = Path(ephemeral_cache.name)

                # Select or validate explicit control run against the independently verified Live/historical tree
                control = None
                if args.control:
                    ctrl_meta = client.get_run(args.control)
                    bad = _validate_control_run_meta(
                        ctrl_meta, release_branch=args.release_branch, workflow=args.workflow
                    )
                    if bad is not None:
                        raise Refused(f"explicit --control {args.control} is not an eligible control run ({bad})")
                    ctrl_tree = client.tree_for_commit(ctrl_meta.get("head_sha"))
                    if ctrl_tree != live_tree:
                        raise Refused(
                            f"explicit --control {args.control} tree {ctrl_tree} != verified base tree {live_tree}"
                        )
                    control = download_completed_run(
                        client,
                        args.control,
                        cache_dir / f"run-{args.control}",
                        label="control",
                        expected_attempt="1",
                        expected_event="push",
                        expected_tree=live_tree,
                    )
                    control_reused = True
                    control_selection_meta = {
                        "mode": "explicit",
                        "run_id": args.control,
                        "head_sha": ctrl_meta.get("head_sha"),
                        "tree": live_tree,
                    }
                else:
                    runs = client.list_push_runs(workflow=args.workflow, branch=args.release_branch)
                    eligible, skipped = select_control_runs(
                        runs,
                        live_sha=live_sha,
                        live_tree=live_tree,
                        release_branch=args.release_branch,
                        workflow=args.workflow,
                        tree_of=client.tree_for_commit,
                        before=args.before,
                    )
                    tried_errors: list[str] = []
                    for chosen in eligible:
                        cid = int(chosen["id"])
                        expected_tree = chosen.get("resolved_tree") or live_tree
                        try:
                            cand_ctrl = download_completed_run(
                                client,
                                cid,
                                cache_dir / f"run-{cid}",
                                label="control",
                                expected_attempt="1",
                                expected_event="push",
                                expected_tree=expected_tree,
                            )
                        except Refused as err:
                            tried_errors.append(f"{cid}({err})")
                            continue
                        unusable = _control_unusable_reasons(cand_ctrl)
                        if unusable:
                            tried_errors.append(f"{cid}({','.join(unusable)})")
                            continue
                        control = cand_ctrl
                        control_reused = True
                        control_selection_meta = {
                            "mode": "reused_push_run",
                            "run_id": cid,
                            "head_sha": chosen.get("head_sha"),
                            "tree": expected_tree,
                            "created_at": chosen.get("created_at"),
                            "updated_at": chosen.get("updated_at"),
                            "before_cutoff": args.before,
                        }
                        break
                    if control is None:
                        reasons = "; ".join(tried_errors + [f"{s['id']}({s['reason']})" for s in skipped[:6]])
                        raise Refused(
                            f"no usable completed first-attempt {args.release_branch} push control found for "
                            f"base={live_sha} tree={live_tree}. Checked: {reasons or 'none'}"
                        )

                if control.integrity_errors:
                    raise Refused("control shard integrity error: " + "; ".join(control.integrity_errors[:5]))

                if replayer is not None and args.base_repo:
                    _verify_replay_checkout(args.base_repo, (control.merge_sha,), control.merge_tree, "base")

                candidate, replays, final_meta = poll_and_compare(
                    client,
                    candidate_run_id=args.candidate,
                    control=control,
                    cache_dir=cache_dir,
                    poll=args.poll,
                    poll_interval=args.poll_interval,
                    poll_timeout=args.poll_timeout,
                    replayer=replayer,
                    replay_changed=not args.no_replay_changed,
                    verify_candidate_repo=replayer is not None,
                )
                complete = final_meta.get("status") == "completed"
                if complete and final_meta.get("conclusion") not in ("success", "failure"):
                    candidate_run_problems.append(
                        f"candidate run conclusion is {final_meta.get('conclusion')!r}, not success/failure"
                    )
                cand_attempt = final_meta.get("run_attempt")
                if cand_attempt is not None and (not _is_int(cand_attempt) or cand_attempt != 1):
                    candidate_run_problems.append(f"candidate run_attempt is {cand_attempt!r}, not 1")
        finally:
            if ephemeral_cache is not None:
                ephemeral_cache.cleanup()

        candidate_base_tree = _resolve_candidate_base_tree(candidate, client=client, git_dir=args.git_dir)
        receipt = compare_evidence(
            candidate,
            control,
            complete=complete,
            replays=replays,
            candidate_run_problems=candidate_run_problems,
            candidate_base_tree=candidate_base_tree,
        )
        receipt["comparison_scope"] = comparison_scope
        receipt["historical_base"] = comparison_scope == "historical_base"
        receipt["base_verification"] = base_meta
        receipt["candidate"] = {
            "run_id": candidate.run_id,
            "attempt": candidate.attempt,
            "event": candidate.event,
            "head_sha": candidate.head_sha,
            "base_sha": candidate.base_sha,
            "merge_sha": candidate.merge_sha,
            "merge_tree": candidate.merge_tree,
            "merge_first_parent": candidate.merge_first_parent,
            "shards_processed": len(candidate.processed_shards),
        }
        receipt["control"] = {
            "run_id": control.run_id,
            "attempt": control.attempt,
            "event": control.event,
            "head_sha": control.head_sha,
            "merge_sha": control.merge_sha,
            "merge_tree": control.merge_tree,
            "shards_processed": len(control.processed_shards),
            "reused": control_reused,
            "selection": control_selection_meta,
        }

        out_path = _receipt_path(args.out)
        if out_path is not None:
            _atomic_write(out_path, (json.dumps(receipt, indent=2, sort_keys=True) + "\n").encode("utf-8"))

        if args.print_json:
            print(json.dumps(receipt, indent=2, sort_keys=True))
        else:
            print(format_summary(receipt))
            if out_path is not None:
                print(f"Receipt:   {out_path}")

        if receipt["status"] == "integrity_error":
            return 2
        if receipt["status"] in ("clean", "explained_by_replay"):
            return 0
        return 1
    except (Refused, OSError, ValueError, github_commands.CommandFailed, subprocess.SubprocessError) as error:
        print(f"REFUSED: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
