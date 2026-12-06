from __future__ import annotations

"""Local receipts for the work copies a hosted builder hands off."""

import json
import os
from pathlib import Path
import subprocess
import tempfile

RECORDS_DIR = ".piece-copies"


def seat_work(instance, path):
    seats = Path(instance).resolve() / "hosted-runner" / "seats"
    path = Path(path).resolve()
    if seats not in path.parents:
        return None
    parts = path.relative_to(seats).parts
    if len(parts) > 2 and parts[1] == "work" and parts[0].startswith("seat-"):
        return seats / parts[0] / "work"
    return None


def git(path, *args):
    return subprocess.check_output(["git", "-C", str(path), *args], text=True).strip()


def local_copy(work, value):
    path = Path(value).absolute()
    if not path.is_dir() or path != path.resolve() or work not in path.parents:
        raise ValueError("Work copies and evidence must be real directories inside the same hosted seat")
    info = path.stat()
    return path, {"path": str(path.relative_to(work)), "identity": [info.st_dev, info.st_ino]}


def record_source(instance, binding, workspace, piece, repo, head, extra, evidence, *, profile):
    work = seat_work(instance, repo)
    if work is None or profile is None or Path(profile).resolve().parent != work.parent:
        if extra or evidence:
            raise ValueError("Declare work copies from the source checkout in your hosted seat")
        return
    source, copy = local_copy(work, repo)
    if git(source, "rev-parse", "--show-toplevel") != str(source) or git(source, "rev-parse", "HEAD") != head:
        if extra or evidence:
            raise ValueError("Declare work copies from the checkout at the exact frozen head")
        return
    common = git(source, "rev-parse", "--path-format=absolute", "--git-common-dir")
    copies = [dict(copy, head=head)]
    keep = []
    for value in extra:
        path, copy = local_copy(work, value)
        if (git(path, "rev-parse", "--show-toplevel") != str(path)
                or git(path, "rev-parse", "--path-format=absolute", "--git-common-dir") != common):
            raise ValueError("Each control checkout must be a worktree of the source repository")
        copies.append(dict(copy, head=git(path, "rev-parse", "HEAD")))
    for value in evidence:
        _, copy = local_copy(work, value)
        keep.append(copy)
    paths = sorted(Path(copy["path"]) for copy in copies + keep)
    if any(left == right or left in right.parents for left, right in zip(paths, paths[1:])):
        raise ValueError("Work copies and evidence directories must be separate")
    records = work / RECORDS_DIR
    if records.is_symlink():
        raise ValueError("The hosted work-copy directory must not be a symlink")
    records.mkdir(mode=0o700, exist_ok=True)
    name = f"{piece}-{head}.json"
    # Keep explicit declarations when the same source is frozen again without flags.
    if (records / name).exists() and not extra and not evidence:
        return
    receipt = {"instance_id": binding["instance_id"], "actor_id": binding["actor_id"],
               "workspace_id": workspace, "piece_id": piece, "head": head, "worktrees": copies, "evidence": keep}
    with tempfile.NamedTemporaryFile(dir=records, mode="w", encoding="utf-8", delete=False) as file:
        draft = Path(file.name)
        try:
            file.write(json.dumps(receipt, sort_keys=True) + "\n")
            file.flush()
            os.fsync(file.fileno())
            draft.replace(records / name)
        finally:
            draft.unlink(missing_ok=True)
