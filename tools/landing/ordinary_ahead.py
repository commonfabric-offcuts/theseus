"""Prepare one ordinary carry after the preceding deployment's timed checks."""
from __future__ import annotations

from contextlib import ExitStack, contextmanager
from datetime import datetime
import inspect
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import time

KIT = Path(__file__).resolve().parent
sys.path[:0] = [str(KIT), str(KIT.parent), str(KIT.parent.parent)]
import config  # noqa: E402
import startup_archive_carry as archive  # noqa: E402
from aim_next import host_work  # noqa: E402
from landing_path_reading import BindingMismatch, Recorder, Refused, _atomic_write, _json_bytes  # noqa: E402
from lane_lock import inherited_lock  # noqa: E402


def read(path):
    return json.loads(path.read_bytes())


def write(path, value):
    _atomic_write(path, _json_bytes(value))


def storage(settings):
    return Path(settings["scratch"]) / "ordinary-ahead"


def landing_fds():
    """Keep the exclusive landing admission inherited until preparation ends."""
    pending = inherited_lock("landing-pending")
    running = inherited_lock("landing-running")
    return (pending, running) if pending is not None and running is not None else ()


def git(repo, *args, fds=(), exits=(0,)):
    result = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True,
                            pass_fds=fds, timeout=60)
    if result.returncode not in exits:
        raise Refused(result.stderr.strip() or "Git refused ordinary preparation")
    return result.stdout.strip(), result.returncode


def waiting_ordinary(piece):
    freeze = piece.get("freeze") or {}
    return (piece.get("kind") == "piece" and (piece.get("stage") or {}).get("stage_id") == "wait"
            and piece.get("approval") and not piece.get("held") and freeze.get("judged") is False
            and (piece.get("landing_offer") or {}).get("status") != "held")


def queued_item(page):
    for piece in page["pieces"]:
        if waiting_ordinary(piece):
            return piece if len(piece["items"]) == 1 else None
    return None


@contextmanager
def checkout(clone, folder, commit, fds):
    git(clone, "-c", "core.hooksPath=/dev/null", "worktree", "add", "-q", "--detach", str(folder), commit, fds=fds)
    try:
        yield folder
    finally:
        # This function created the disposable worktree, which may contain an
        # interrupted merge or test outputs.
        git(clone, "worktree", "remove", "--force", str(folder), fds=fds)


def make_carry(carry, base, head, seat, fds):
    _, merged = git(carry, "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false",
                    "-c", f"user.name={seat}", "-c", f"user.email={seat}@theseus.local",
                    "merge", "--no-edit", "-m", "Carry onto the next release", base, fds=fds, exits=(0, 1))
    prepared = None
    if merged:
        try:
            prepared = archive.prepare(carry, head, base)
            git(carry, "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false",
                "-c", f"user.name={seat}", "-c", f"user.email={seat}@theseus.local",
                "commit", "-m", "Carry onto the next release", fds=fds)
        except (OSError, ValueError, subprocess.SubprocessError):
            git(carry, "merge", "--abort", fds=fds)
            raise
    source = git(carry, "rev-parse", "HEAD", fds=fds)[0]
    parents = git(carry, "rev-parse", source + "^@", fds=fds)[0].split()
    if source == head:
        git(carry, "merge-base", "--is-ancestor", base, source, fds=fds)
    elif parents != [head, base]:
        raise Refused("The prepared carry does not have the exact source and predecessor as parents")
    return source, dict(prepared, carry=source) if prepared else None


def checked_candidate(page, release_piece, release, base):
    active = page.get("release_piece") or {}
    return ((active.get("id"), active.get("release_number"), active.get("commit")) == (release_piece, release, base)
            and (active.get("stage") or {}).get("stage_id") in ("checks", "deploy")
            and not active.get("held"))


def prepare(settings, folder, release_piece, release, base):
    fds = landing_fds()
    if not fds:
        raise Refused("Ordinary preparation needs the preceding landing's running lock")
    recorder = Recorder(settings)
    query = {"workspace_id": settings["workspace"], "section": "now", "limit": 1}
    page = recorder.view("pipeline", query)
    if not checked_candidate(page, release_piece, release, base):
        return
    previous = latest_release(recorder)
    if (previous.get("release"), previous.get("source")) != (release - 1, "deploy") or previous.get("commit") == base:
        return
    next_piece = queued_item(page)
    if next_piece is None:
        return
    source = next_piece["freeze"]["head_commit"]
    if not archive.SHA.fullmatch(source) or not archive.SHA.fullmatch(base):
        raise Refused("Ordinary preparation needs exact commits")
    clone = Path(settings["clone"])
    root = storage(settings)
    root.mkdir(exist_ok=True)
    evidence = folder / "ordinary-ahead"
    evidence.mkdir()
    selected = {"release": release, "base": base, "previous": previous["commit"],
                "piece": next_piece["id"], "item": next_piece["items"][0],
                "approval": next_piece["approval"], "approved_head": source,
                "freeze_revision": next_piece["freeze"]["piece_revision"],
                "evidence": str(evidence), "started_ms": time.time_ns() // 1_000_000}
    write(evidence / "selected.json", selected)
    # The next ordinary SPEC can name execution exceptions. The normal
    # comparison checks those again on the real live base.
    with host_work.comparison() as comparison, host_work.test_environment(instance=settings["instance"]) as (env, descriptors):
        git(clone, "fetch", "--quiet", "--no-tags", "--no-write-fetch-head", settings["remote"], source, fds=fds)
        with host_work.owned_scratch_directory(prefix="ordinary-ahead-", dir=root) as scratch, ExitStack() as work:
            place = Path(scratch)
            carry = work.enter_context(checkout(clone, place / "carry", source, fds))
            predecessor = work.enter_context(checkout(clone, place / "predecessor", base, fds))
            head, startup = make_carry(carry, base, source, settings["seat"], fds)
            if not checked_candidate(recorder.view("pipeline", query), release_piece, release, base):
                if not serving_predecessor(settings, recorder, release + 1, base):
                    return
            tree = git(carry, "rev-parse", "HEAD^{tree}", fds=fds)[0]
            git(clone, "update-ref", "refs/theseus/ordinary-ahead", head, fds=fds)
            record = dict(selected, carry=head, tree=tree, startup_archive=startup)
            write(root / "current.json", record)
            env["THESEUS_COMPARISON_WRAPPED"] = "1"
            with (evidence / "node.out").open("w") as log:
                result = subprocess.run(["/bin/bash", str(KIT / "node_suite_check.sh"), str(carry), str(predecessor),
                                         str(evidence / "node"), "", "--prepare-cache", str(evidence / "cache")],
                                        env=env, stdout=log, stderr=subprocess.STDOUT,
                                        pass_fds=(*fds, comparison, *descriptors), check=False)
            write(evidence / "comparison.json", dict(record, exit=result.returncode))


def prepared(settings, spec, base, *, recorder=None):
    try:
        record = read(storage(settings) / "current.json")
    except FileNotFoundError:
        return None
    if (spec["kind"] != "ordinary" or spec["items"] != [record["item"]]
            or "source_piece_ids" in spec or cancelled(Path(record["evidence"]).parent).exists()):
        return None
    recorder = recorder or Recorder(settings)
    if record["base"] != base or record["release"] != spec["release"] - 1:
        print("Discarding ordinary preparation on a different predecessor", file=sys.stderr)
        return None
    if not serving_predecessor(settings, recorder, spec["release"], base):
        return None
    if (record["piece"], record["approved_head"]) != (spec["piece"], spec["approved_head"]):
        return None
    page = recorder.view("pipeline", {"workspace_id": settings["workspace"], "section": "now", "limit": 1})
    source = next((piece for piece in page["pieces"] if piece["id"] == spec["piece"]), None)
    if source is None or not waiting_ordinary(source) or source["items"] != spec["items"]:
        return None
    freeze = source["freeze"]
    if (source["approval"], freeze["piece_revision"], freeze["head_commit"]) != (
            record["approval"], record["freeze_revision"], record["approved_head"]):
        return None
    head, tree = record["carry"], record["tree"]
    if not archive.SHA.fullmatch(head) or git(settings["clone"], "rev-parse", head + "^{tree}")[0] != tree:
        return None
    if head == spec["approved_head"]:
        git(settings["clone"], "merge-base", "--is-ancestor", base, head)
    elif git(settings["clone"], "rev-parse", head + "^@")[0].split() != [spec["approved_head"], base]:
        return None
    return record


def latest_release(recorder):
    rows = recorder.view("releases", {"limit": 1})["items"]
    return rows[0] if rows else {}


def serving_predecessor(settings, recorder, release, base):
    latest = latest_release(recorder)
    return ((latest.get("release"), latest.get("commit"), latest.get("source")) == (release - 1, base, "deploy")
            and git(settings["live"], "rev-parse", "HEAD")[0] == base)


def cache_for(settings, spec, *, recorder=None):
    used = spec.get("ordinary_ahead")
    if used is None or (used["base"], used["carry"], used["tree"]) != (spec["base"], spec["source"], spec["tree"]):
        return None
    if used != prepared(settings, spec, spec["base"], recorder=recorder):
        return None
    evidence = Path(used["evidence"])
    try:
        receipt = read(evidence / "comparison.json")
    except FileNotFoundError:
        return None
    return evidence / "cache" if receipt == dict(used, exit=0) else None


def launch(settings, folder, piece, release, base):
    fds = landing_fds()
    if not fds:
        return
    with (folder / "ordinary-ahead.out").open("a") as log:
        return subprocess.Popen(
            [sys.executable, "-I", __file__, "prepare", str(folder), piece, str(release), base],
            stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT, pass_fds=fds, start_new_session=True)


def deploy_with_preparation(action, settings, folder, piece, release, base):
    if not piece or "after_checks" not in inspect.signature(action).parameters:
        action()
        return None
    worker = None

    def start():
        nonlocal worker
        try:
            worker = launch(settings, folder, piece, release, base)
        except OSError as error:
            print(f"Ordinary preparation unavailable: {error}", flush=True)

    try:
        action(after_checks=start)
    except BaseException:
        if worker is not None:
            cancel(worker, folder)
        raise
    return worker


def cancelled(folder):
    return folder / "ordinary-ahead.cancelled"


def cancel(worker, folder):
    """Release the failed landing's leases promptly, including any Node children."""
    try:
        os.killpg(worker.pid, signal.SIGTERM)
    except ProcessLookupError:
        pass
    try:
        worker.wait(timeout=1)
    except subprocess.TimeoutExpired:
        pass
    # The worker can exit before a child that ignored TERM.
    try:
        os.killpg(worker.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    worker.wait()
    try:
        write(cancelled(folder), {"reason": "predecessor deploy failed"})
    except OSError as error:
        print(f"Ordinary preparation cancellation could not be recorded: {error}", flush=True)


def exit_on_signal(signum, _frame):
    # A deploy can ignore TERM itself. This disposable worker should exit and
    # remove its worktrees once its subprocesses receive the same group signal.
    raise SystemExit(128 + signum)


def record_verified(settings, spec, merge):
    recorder = Recorder(settings)
    records = recorder.view("releases", {"limit": 2})["items"]
    if len(records) != 2:
        return
    current, previous = records
    if ((current["release"], current["commit"], current["previous"], current["source"])
            != (spec["release"], merge, spec["base"], "deploy")
            or (previous["release"], previous["commit"], previous["source"])
            != (spec["release"] - 1, spec["base"], "deploy")
            or not previous.get("evidence")):
        return
    # The previous release's evidence belongs to its own landing folder.
    directory = Path(previous["evidence"]).resolve().parent / "ordinary-ahead"
    try:
        selected = read(directory / "selected.json")
    except FileNotFoundError:
        return
    if (selected["release"], selected["base"]) != (previous["release"], previous["commit"]):
        return
    report = storage(settings) / "first-ten.json"
    try:
        rows = read(report)
    except FileNotFoundError:
        rows = []
    if len(rows) >= 10 or any(row["release"] == current["release"] for row in rows):
        return
    verified = datetime.fromisoformat(previous["deployed_at"])
    elapsed = (datetime.fromisoformat(current["deployed_at"]) - verified).total_seconds()
    started = datetime.fromisoformat(read(directory.parent / "DEPLOY-START.json")["at"])
    rows.append({"release": current["release"], "predecessor_release": previous["release"],
                 "predecessor_commit": previous["commit"], "prepared_item": selected["item"],
                 "items": spec["items"], "reused": bool(spec.get("ordinary_ahead")),
                 "seconds_between_verified_releases": elapsed,
                 "predecessor_deploy_seconds": (verified - started).total_seconds()})
    write(report, rows)


def main(argv):
    mode, folder, *args = argv
    folder = Path(folder).resolve()
    try:
        settings = config.load()
        if mode == "prepare":
            signal.signal(signal.SIGTERM, exit_on_signal)
            piece, release, base = args
            prepare(settings, folder, piece, int(release), base)
        elif mode == "select":
            [base] = args
            spec = read(folder / "SPEC.json")
            record = prepared(settings, spec, base)
            if record:
                print(json.dumps(record))
        return 0
    except BindingMismatch as error:
        print(str(error), file=sys.stderr)
        return 7
    except (Refused, OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
        print(f"Ordinary preparation unavailable: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
