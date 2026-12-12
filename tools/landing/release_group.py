from __future__ import annotations

"""Check and pack exact 2-to-8-source ordinary carries before Core can propose a group."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory, mkdtemp
import time

KIT = Path(__file__).resolve().parent
sys.path[:0] = [str(KIT), str(KIT.parent)]
import config  # noqa: E402
import decisions  # noqa: E402
import github_commands  # noqa: E402
import migrate_record  # noqa: E402
import startup_archive_carry  # noqa: E402
from compare_ordinary import _head, _result  # noqa: E402
from landing_path_reading import Recorder, Refused, _atomic_write, _json_bytes, _keep  # noqa: E402
from lane_lock import inside_admission, landing_lock  # noqa: E402

MAX_GROUP_SIZE = 8
SHA_RE = re.compile(r"^[0-9a-f]{40}$")


class FoldConflict(Refused):
    def __init__(self, conflicts, message=None):
        self.conflicts = list(conflicts)
        super().__init__(message or ("Group fold conflicted on: " + ", ".join(self.conflicts)))


def _source_item(source):
    value = source["number"] if source.get("number") is not None else source.get("item")
    if value is not None and not (type(value) is int or isinstance(value, str)):
        raise Refused("Source item identifier must be an integer or string")
    return value


def _is_ancestor(repository, ancestor, descendant):
    completed = subprocess.run(
        ["git", "-C", str(repository), "merge-base", "--is-ancestor", ancestor, descendant],
        capture_output=True,
        text=True,
    )
    return completed.returncode == 0


def git(repository, *arguments, env=None):
    completed = subprocess.run(["git", "-C", str(repository), *arguments], capture_output=True, text=True, env=env)
    if completed.returncode:
        raise Refused("Git could not verify the ordinary group: " + completed.stderr.strip()[:400])
    return completed.stdout.strip()


def _merge_tree_step(repository, base, left, right, *, env):
    completed = subprocess.run(
        [
            "git", "-C", str(repository),
            "merge-tree", "--write-tree", "--name-only", "--no-messages", "-z",
            "--merge-base", base, left, right,
        ],
        capture_output=True,
        env=env,
    )
    if completed.returncode not in (0, 1):
        raise Refused("Git could not fold the ordinary group: " + completed.stderr.decode("utf-8", errors="replace").strip()[:400])
    parts = completed.stdout.split(b"\0")
    tree = parts[0].decode("ascii", errors="replace")
    if not SHA_RE.fullmatch(tree):
        raise Refused("Git merge-tree did not return a valid tree OID")
    if completed.returncode == 0:
        return tree, []
    conflicts = [os.fsdecode(p) for p in parts[1:] if p]
    if not conflicts:
        conflicts = ["<unnamed conflict>"]
    return tree, conflicts


def _replace_archive_blob(repository, tree, base_archive_blob, env):
    with TemporaryDirectory(prefix="group-fold-idx-") as scratch:
        idx_env = dict(env, GIT_INDEX_FILE=str(Path(scratch) / "index"))
        git(repository, "read-tree", tree, env=idx_env)
        git(repository, "update-index", "--cacheinfo", f"100644,{base_archive_blob},{startup_archive_carry.ARCHIVE}", env=idx_env)
        return git(repository, "write-tree", env=idx_env)


@contextmanager
def _fold_in_store(repository, base, carries, *, write_to_repo=False):
    """Fold 2..MAX_GROUP_SIZE carries on `base` with automatic startup-archive conflict deferral.

    Yields `(expected_tree, archive_regenerated, env)`. When `write_to_repo=False`, all intermediate
    objects live inside a disposable `GIT_OBJECT_DIRECTORY` so conflicts never pollute `repository`.
    """
    if not (2 <= len(carries) <= MAX_GROUP_SIZE) or len(set(carries)) != len(carries):
        raise Refused(f"An ordinary group needs 2 to {MAX_GROUP_SIZE} distinct carries")
    if not isinstance(base, str) or not SHA_RE.fullmatch(base) or any(not isinstance(c, str) or not SHA_RE.fullmatch(c) for c in carries):
        raise Refused("Group folding requires full 40-character commit hashes")
    for carry in carries:
        git(repository, "merge-base", "--is-ancestor", base, carry)

    objects = git(repository, "rev-parse", "--path-format=absolute", "--git-path", "objects")

    def _run(env):
        acc = carries[0]
        archive_regenerated = False
        base_archive_blob = None
        for carry in carries[1:]:
            merged_tree, conflicts = _merge_tree_step(repository, base, acc, carry, env=env)
            if not conflicts:
                if archive_regenerated:
                    # Keep ARCHIVE pinned to base_archive_blob throughout the fold so later carries
                    # never observe a stale single-carry archive or produce spurious archive conflicts.
                    current_blob = subprocess.run(
                        ["git", "-C", str(repository), "rev-parse", f"{merged_tree}:{startup_archive_carry.ARCHIVE}"],
                        capture_output=True,
                        text=True,
                        env=env,
                    )
                    if current_blob.returncode != 0 or current_blob.stdout.strip() != base_archive_blob:
                        merged_tree = _replace_archive_blob(repository, merged_tree, base_archive_blob, env)
                acc = merged_tree
                continue
            if conflicts != [startup_archive_carry.ARCHIVE]:
                raise FoldConflict(conflicts)
            if base_archive_blob is None:
                for commit in (base, *carries):
                    entry = subprocess.run(
                        ["git", "-C", str(repository), "ls-tree", commit, "--", startup_archive_carry.ARCHIVE],
                        capture_output=True,
                        env=env,
                    ).stdout
                    if not entry.startswith(b"100644 blob "):
                        raise FoldConflict(conflicts)
                base_archive_blob = git(repository, "rev-parse", f"{base}:{startup_archive_carry.ARCHIVE}", env=env)
            archive_regenerated = True
            # Reset ARCHIVE to base's blob in the intermediate tree so later carries merge cleanly
            # against base without cascading binary archive conflicts; bundle.mjs runs once at the end.
            acc = _replace_archive_blob(repository, merged_tree, base_archive_blob, env)
        if archive_regenerated:
            base_bundler = subprocess.run(
                ["git", "-C", str(repository), "rev-parse", f"{base}:{startup_archive_carry.BUNDLER}"],
                capture_output=True, text=True, env=env,
            )
            acc_bundler = subprocess.run(
                ["git", "-C", str(repository), "rev-parse", f"{acc}:{startup_archive_carry.BUNDLER}"],
                capture_output=True, text=True, env=env,
            )
            if (base_bundler.returncode != 0 or acc_bundler.returncode != 0
                    or base_bundler.stdout.strip() != acc_bundler.stdout.strip()):
                raise FoldConflict(
                    [startup_archive_carry.BUNDLER],
                    "The carry changes the bundler pinned by the live base",
                )
            listing = subprocess.run(
                ["git", "-C", str(repository), "ls-tree", "-r", "-z", acc, "--", "web", startup_archive_carry.BUNDLER],
                capture_output=True, env=env,
            )
            if listing.returncode != 0:
                raise FoldConflict(["web"], "Git could not inspect the bundle inputs")
            for row in listing.stdout.split(b"\0"):
                if not row:
                    continue
                entry, raw_path = row.split(b"\t", 1)
                mode, kind, _ = entry.split()
                if mode not in (b"100644", b"100755") or kind != b"blob":
                    bad_path = os.fsdecode(raw_path)
                    raise FoldConflict([bad_path], f"The bundle inputs need regular files ({bad_path})")
        return acc, archive_regenerated

    if write_to_repo:
        env = dict(os.environ)
        tree, regenerated = _run(env)
        yield tree, regenerated, env
        return

    with TemporaryDirectory(prefix="group-fold-objects-") as scratch:
        env = dict(os.environ, GIT_OBJECT_DIRECTORY=scratch, GIT_ALTERNATE_OBJECT_DIRECTORIES=objects)
        tree, regenerated = _run(env)
        yield tree, regenerated, env


def fold_carries(repository, base, carries, *, build_archive=False, write_to_repo=False):
    """Fold 2..8 carries on `base`, optionally regenerating `web/startup-modules.json.gz` once."""
    with _fold_in_store(repository, base, carries, write_to_repo=write_to_repo) as (tree, regenerated, env):
        proof = None
        if regenerated and build_archive:
            try:
                data, identity = startup_archive_carry.bundle(repository, tree, base, env, build=True)
                tree = startup_archive_carry.write_tree_with_archive(repository, tree, data, env)
                proof = dict(identity, base=base)
            except startup_archive_carry.Refused as error:
                raise Refused(str(error)) from error
        return {"tree": tree, "archive_regenerated": regenerated, "group_startup_archive": proof}


def pack_carries(repository, base, sources, *, max_size=MAX_GROUP_SIZE, build_archive=False):
    """Greedily pack up to `max_size` conflict-free carries starting from `sources[0]`.

    Any carry whose only conflict is `web/startup-modules.json.gz` is packed cleanly for
    single-pass archive regeneration; true source conflicts, bundler changes, or stale/non-ancestor
    carries are deferred without stalling the batch.
    """
    if not isinstance(base, str) or not SHA_RE.fullmatch(base):
        raise Refused("Pack requires a full 40-character base commit hash")
    if type(max_size) is not int or not (1 <= max_size <= MAX_GROUP_SIZE):
        raise Refused(f"Pack max_size must be an integer between 1 and {MAX_GROUP_SIZE}")
    if not isinstance(sources, list) or not sources or any(not isinstance(s, dict) for s in sources):
        raise Refused("Pack needs a non-empty list of prepared carry objects")
    head = sources[0]
    if head.get("base") != base or not isinstance(head.get("carry"), str) or not SHA_RE.fullmatch(head["carry"]):
        raise Refused("The lead carry must use this live predecessor with a full commit hash")
    if head["carry"] == base or not _is_ancestor(repository, base, head["carry"]):
        raise Refused("The lead carry must descend from this live predecessor")
    head_item = _source_item(head)
    head_piece = head.get("piece_id")
    if head_piece is not None and not isinstance(head_piece, str):
        raise Refused("Source piece_id must be a string")
    packed = [head]
    deferred = []
    seen_carries = {head["carry"]}
    seen_items = {head_item} - {None}
    seen_pieces = {head_piece} - {None}
    for source in sources[1:]:
        carry = source.get("carry")
        if not isinstance(carry, str) or not SHA_RE.fullmatch(carry):
            raise Refused("Each source carry must be a full 40-character commit hash")
        item_num = _source_item(source)
        piece_id = source.get("piece_id")
        if piece_id is not None and not isinstance(piece_id, str):
            raise Refused("Source piece_id must be a string")
        if len(packed) >= max_size:
            deferred.append({"source": source, "reason": "batch_cap", "conflicts": []})
            continue
        if source.get("base") != base:
            deferred.append({"source": source, "reason": "different_base", "conflicts": []})
            continue
        if carry == base or not _is_ancestor(repository, base, carry):
            deferred.append({"source": source, "reason": "not_based_on_live", "conflicts": []})
            continue
        if carry in seen_carries or (item_num is not None and item_num in seen_items) or (
                piece_id is not None and piece_id in seen_pieces):
            deferred.append({"source": source, "reason": "duplicate_carry", "conflicts": []})
            continue
        trial_carries = [s["carry"] for s in packed] + [carry]
        try:
            fold_carries(repository, base, trial_carries, build_archive=False, write_to_repo=False)
        except FoldConflict as conflict:
            deferred.append({"source": source, "reason": "conflict", "conflicts": conflict.conflicts})
            continue
        packed.append(source)
        seen_carries.add(carry)
        if item_num is not None:
            seen_items.add(item_num)
        if piece_id is not None:
            seen_pieces.add(piece_id)

    if len(packed) == 1:
        tree = git(repository, "rev-parse", packed[0]["carry"] + "^{tree}")
        return {"packed": packed, "deferred": deferred, "tree": tree,
                "archive_regenerated": False, "group_startup_archive": None}

    folded = fold_carries(repository, base, [s["carry"] for s in packed], build_archive=build_archive, write_to_repo=False)
    return {"packed": packed, "deferred": deferred, **folded}


def create_octopus_candidate(repository, base, sources, message):
    """Create the exact N-parent octopus candidate commit (2..8 carries) on `base`."""
    if not isinstance(sources, list) or any(not isinstance(s, dict) for s in sources):
        raise Refused("Octopus candidate creation needs a list of carry objects")
    carries = [source.get("carry") for source in sources]
    if any(source.get("base") != base for source in sources):
        raise Refused("All carries must use this live predecessor")
    # Fold and (if needed) build the startup archive in a disposable store first so conflicts or
    # bundler failures never write objects into `repository`, and bundle.mjs still runs only once.
    with _fold_in_store(repository, base, carries, write_to_repo=False) as (probe_tree, regenerated, probe_env):
        archive_bytes = None
        proof = None
        expected_tree = probe_tree
        if regenerated:
            try:
                archive_bytes, identity = startup_archive_carry.bundle(repository, probe_tree, base, probe_env, build=True)
                expected_tree = startup_archive_carry.write_tree_with_archive(repository, probe_tree, archive_bytes, probe_env)
                proof = dict(identity, base=base)
            except startup_archive_carry.Refused as error:
                raise Refused(str(error)) from error
    with _fold_in_store(repository, base, carries, write_to_repo=True) as (repo_tree, repo_regen, repo_env):
        if repo_regen != regenerated:
            raise Refused("Group fold archive state changed unexpectedly during candidate creation")
        if repo_regen:
            try:
                final_tree = startup_archive_carry.write_tree_with_archive(repository, repo_tree, archive_bytes, repo_env)
            except startup_archive_carry.Refused as error:
                raise Refused(str(error)) from error
        else:
            final_tree = repo_tree
    if final_tree != expected_tree:
        raise Refused("Group candidate tree changed between verification and commit creation")
    parent_args = [arg for carry in carries for arg in ("-p", carry)]
    candidate = git(repository, "commit-tree", final_tree, *parent_args, "-m", message)
    return {
        "candidate": candidate,
        "tree": final_tree,
        "parents": carries,
        "archive_regenerated": regenerated,
        "group_startup_archive": proof,
    }


def bisect_sources(sources, test_subset):
    """Binary-search a failing batch (`len >= 2`) to isolate culprit(s) and a verified passing subset.

    Callers must already know the full batch failed and `test_subset` must accept subsets down to size 1.
    """
    if not isinstance(sources, (list, tuple)) or any(not isinstance(s, dict) for s in sources):
        raise Refused("Bisect requires a sequence of source objects")
    items = list(sources)
    if len(items) < 2:
        raise Refused("Bisect requires at least two sources")
    probes = []
    cache = {}

    def _probe(indices):
        key = tuple(indices)
        if key in cache:
            return cache[key]
        sub = [items[i] for i in key]
        ok = bool(test_subset(sub))
        cache[key] = ok
        probes.append({"items": [_source_item(s) for s in sub], "passed": ok})
        return ok

    def _isolate(indices):
        if len(indices) == 1:
            return (list(indices), []) if _probe(indices) else ([], list(indices))
        mid = len(indices) // 2
        left, right = indices[:mid], indices[mid:]
        left_ok = _probe(left)
        right_ok = _probe(right)
        if left_ok and right_ok:
            # Cross-half interaction failure: preserve higher-priority left half as verified passing,
            # deferring right half to culprits so the partition stays exact.
            return list(left), list(right)
        passing, culprits = [], []
        if left_ok:
            passing.extend(left)
        elif len(left) == 1:
            culprits.extend(left)
        else:
            lp, lc = _isolate(left)
            passing.extend(lp)
            culprits.extend(lc)
        if right_ok:
            passing.extend(right)
        elif len(right) == 1:
            culprits.extend(right)
        else:
            rp, rc = _isolate(right)
            passing.extend(rp)
            culprits.extend(rc)
        if passing and not _probe(passing):
            # Both halves produced verified survivors that conflict when combined; `left_surv` is
            # already cached as passing, so retain the higher-priority left survivors and defer right.
            left_set = set(left)
            left_surv = [i for i in passing if i in left_set]
            right_surv = [i for i in passing if i not in left_set]
            passing = left_surv
            culprits = sorted(set(culprits) | set(right_surv))
        return passing, culprits

    passing_idx, culprit_idx = _isolate(list(range(len(items))))
    passing_idx = sorted(passing_idx)
    culprit_idx = sorted(culprit_idx)
    return {
        "passing": [items[i] for i in passing_idx],
        "culprits": [items[i] for i in culprit_idx],
        "probes": probes,
    }


def verify_carry(repository, candidate, base, sources, *, group_startup_archive=None):
    if not isinstance(candidate, str) or not SHA_RE.fullmatch(candidate) or not isinstance(base, str) or not SHA_RE.fullmatch(base):
        raise Refused("Verifying a group carry requires full 40-character candidate and base hashes")
    carries = [source["carry"] for source in sources]
    if (not (2 <= len(carries) <= MAX_GROUP_SIZE) or len(set(carries)) != len(carries)
            or any(source["base"] != base for source in sources)):
        raise Refused(f"The 2 to {MAX_GROUP_SIZE} carries must be distinct and use this live predecessor")
    if git(repository, "rev-parse", candidate + "^@").splitlines() != carries:
        raise Refused("The group candidate must have all exact approved carries as its parents, in order")
    candidate_tree = git(repository, "rev-parse", candidate + "^{tree}")
    with _fold_in_store(repository, base, carries, write_to_repo=False) as (expected_tree, regenerated, env):
        if regenerated:
            if not isinstance(group_startup_archive, dict):
                raise Refused("The group candidate regenerated the startup archive without a group_startup_archive receipt")
            try:
                startup_archive_carry.verify_tree_archive(
                    repository, expected_tree, candidate_tree, base, group_startup_archive, env
                )
            except startup_archive_carry.Refused as error:
                raise Refused(str(error)) from error
        else:
            if group_startup_archive is not None:
                raise Refused("A clean group fold must not carry a regenerated group_startup_archive receipt")
            if expected_tree != candidate_tree:
                raise Refused("The group candidate changes the tree of the clean merge")
    return candidate_tree


def current_options(recorder):
    page = recorder.view("pipeline", {"workspace_id": recorder.settings["workspace"], "section": "now", "limit": 1})
    options = (page.get("facts") or {}).get("release_options")
    if not options:
        raise Refused("The board has no release option ready to check")
    return options


def group_folder(work, spec):
    piece_ids = spec["source_piece_ids"]
    items = spec["items"]
    if (spec["kind"] != "ordinary" or not isinstance(piece_ids, list)
            or not (2 <= len(piece_ids) <= MAX_GROUP_SIZE)
            or any(not isinstance(piece, str) for piece in piece_ids) or len(set(piece_ids)) != len(piece_ids)
            or not isinstance(items, list) or len(items) != len(piece_ids)
            or any(type(item) is not int or item < 1 for item in items) or len(set(items)) != len(items)):
        raise Refused(f"A group specification names 2 to {MAX_GROUP_SIZE} independent ordinary pieces and their ordered items")
    return Path(work).resolve() / ("-".join(map(str, items)) + "-land")


def checked_group(folder, spec, options, *, require_message):
    selected = options.get("selected") or {}
    offer = options.get("selected_offer") or {}
    group = selected.get("group") or {}
    if (selected.get("option") != "group" or selected.get("status") not in {"ready", "merge_admitted"}
            or offer.get("status") != "ready" or offer.get("plan_revision") != options["revision"]
            or (require_message and not offer.get("message_id"))
            or (offer.get("items"), offer.get("source_piece_ids"), offer.get("base"), offer.get("head"))
            != (spec["items"], spec["source_piece_ids"], spec["base"], spec["source"])):
        raise Refused("The board no longer offers this exact group, carry, and live predecessor")
    digest = group.get("comparison_sha256")
    if not isinstance(digest, str) or len(digest) != 64 or any(char not in "0123456789abcdef" for char in digest):
        raise Refused("The chosen group has no combined comparison digest")
    evidence = (folder / f"GROUP-COMPARISON-{digest}.json").read_bytes()
    if hashlib.sha256(evidence).hexdigest() != digest:
        raise Refused("The saved combined comparison differs from the chosen group")
    comparison = json.loads(evidence)
    if (comparison.get("status"), comparison.get("base_commit"), comparison.get("candidate_commit"),
            comparison.get("tree"), comparison.get("sources")) != (
            "passed", spec["base"], spec["source"], spec["tree"], group["sources"]):
        raise Refused("The combined comparison needs both exact sources and the selected candidate tree")
    if "group_startup_archive" in spec and spec["group_startup_archive"] != comparison.get("group_startup_archive"):
        raise Refused("The group specification startup archive differs from the saved comparison")
    kwargs = {"group_startup_archive": comparison["group_startup_archive"]} if "group_startup_archive" in comparison else {}
    verify_carry(Path(spec["wt"]), spec["source"], spec["base"], group["sources"], **kwargs)
    return dict(offer, comparison_sha256=digest), comparison


def premerge_packet(folder, spec):
    return verify_premerge_packet(json.loads((folder / "GROUP-PREMERGE.json").read_text()), spec)


def verify_premerge_packet(saved, spec):
    offer, comparison = saved["offer"], saved["comparison"]
    if (hashlib.sha256(_json_bytes(comparison)).hexdigest() != offer["comparison_sha256"]
            or (comparison["status"], comparison["base_commit"], comparison["candidate_commit"], comparison["tree"])
            != ("passed", spec["base"], spec["source"], spec["tree"])):
        raise Refused("The saved group comparison no longer matches this landing")
    return offer, comparison


def clear_unmerged_gate(folder, spec, recorder, pr, branch, read_remote, *, identity):
    """Release an interrupted reservation only while GitHub still has the predecessor."""
    options = current_options(recorder)
    gate = options.get("merge_gate")
    if not gate:
        return
    offer, _ = premerge_packet(folder, spec)
    if (gate["message_id"], gate["base"], options["revision"]) != (
            offer["message_id"], spec["base"], offer["plan_revision"]):
        raise Refused("The pending group merge belongs to another offer")
    if (pr.get("number"), pr.get("baseRefName"), pr.get("headRefOid")) != (spec["pr"], branch, spec["source"]):
        raise Refused("The pending group merge names a different pull request")
    if pr["state"] == "MERGED":
        return
    if (pr["state"] not in {"OPEN", "CLOSED"} or (pr.get("mergeCommit") or {}).get("oid")
            or pr.get("baseRefOid") != spec["base"] or read_remote() != spec["base"]):
        raise Refused("The release branch must still name the predecessor before clearing the group merge")
    recorder.group("pipeline.release_group_merge_gate",
                   {"action": "clear", "message_id": gate["message_id"], "at_ms": gate["at_ms"]},
                   options["revision"], identity=identity)


def clear_restored_gate(folder, spec, recorder, archive_ref):
    """Release the admitted reservation of a preserved merge stopped before Combine."""
    settings = recorder.settings
    if folder != group_folder(settings["work"], spec):
        raise Refused("Use the landing folder named by both ordered items")
    if any((folder / name).exists() for name in ("COMBINE.json", "COMBINE-RECOVERED.json", "COMBINE-READBACK.json",
                                                  "CHECKS-STAGE.json", "DEPLOY-START.json", "DEPLOY-END.json")):
        raise Refused("This group reached Combine or deploy. Read the existing receipts before recovery.")
    repo, remote, branch = settings["clone"], settings["remote"], settings["release_branch"]
    release_ref = "refs/heads/" + branch
    if not archive_ref.startswith("refs/heads/") or archive_ref == release_ref:
        raise Refused("Name the full remote archive branch ref")
    git(repo, "check-ref-format", archive_ref)
    pr = json.loads(github_commands.read_command([
        "gh", "pr", "view", str(spec["pr"]), "--repo", settings["repo"], "--json",
        "number,state,headRefOid,baseRefName,mergeCommit",
    ]))

    def read_merge(oid):
        git(repo, "-c", "core.hooksPath=/dev/null", "fetch", "--no-tags", "--no-write-fetch-head",
            "--no-recurse-submodules", "--refmap=", remote, archive_ref)
        return git(repo, "show", "-s", "--format=%P", oid).split(), git(repo, "rev-parse", oid + "^{tree}")

    try:
        merge = github_commands.verified_merge(pr, number=spec["pr"], branch=branch, base=spec["base"],
                                               head=spec["source"], tree=spec["tree"], read_merge=read_merge)
    except RuntimeError as error:
        raise Refused(str(error)) from error
    recorded = folder / "MERGED.json"
    if recorded.exists():
        saved = json.loads(recorded.read_text())
        if any(saved.get(key) != pr[key] for key in pr):
            raise Refused("The saved merge receipt disagrees with GitHub")
    offer, comparison = premerge_packet(folder, spec)
    if ((offer["items"], offer["source_piece_ids"], offer["base"], offer["head"])
            != (spec["items"], spec["source_piece_ids"], spec["base"], spec["source"])
            or [(source["number"], source["piece_id"]) for source in comparison["sources"]]
            != list(zip(spec["items"], spec["source_piece_ids"]))):
        raise Refused("The saved admission does not name these two ordered sources")
    workspace = recorder.settings["workspace"]
    for number, piece_id in zip(spec["items"], spec["source_piece_ids"]):
        item = recorder.view("pipeline_item", {"workspace_id": workspace, "number": number})["item"]
        if ((item.get("piece") or {}).get("id") != piece_id
                or (item.get("stage") or {}).get("stage_id") != "wait"):
            raise Refused(f"Item {number} no longer has its source piece in Wait")
    latest = recorder.view("releases", {"limit": 1})["items"]
    if (not latest or (latest[0]["release"], latest[0]["commit"]) != (spec["release"] - 1, spec["base"])
            or _head(Path(settings["live"])) != spec["base"]):
        raise Refused("Live and its bound release record must still name the predecessor")
    refs = git(repo, "ls-remote", "--refs", remote, archive_ref, release_ref).splitlines()
    if sorted(row.split() for row in refs) != sorted([[merge, archive_ref], [spec["base"], release_ref]]):
        raise Refused("The remote archive must name the merge and the release branch must name the predecessor")
    options = current_options(recorder)
    gate = options.get("merge_gate")
    proof = folder / f"GROUP-RESTORED-{merge}.json"
    seen = {"merge": merge, "parents": [spec["base"], spec["source"]], "tree": spec["tree"], "pr": pr,
            "refs": {archive_ref: merge, release_ref: spec["base"]}, "live": latest[0]["commit"], "items": spec["items"]}
    if not gate and not proof.exists():
        return {"merge": merge, "changed": False}
    saved = json.loads(proof.read_text()) if not gate else None
    if saved is not None and any(saved[key] != value for key, value in seen.items()):
        raise Refused("The saved restored merge proof differs from the current evidence")
    reservation, revision = (saved["gate"], saved["plan_revision"]) if saved is not None else (gate, options["revision"])
    if (reservation["message_id"], reservation["base"], reservation["by"], revision) != (
            offer["message_id"], spec["base"], settings["seat"], offer["plan_revision"]):
        raise Refused("The pending group merge belongs to another offer or landing seat")
    command = "pipeline.release_group_merge_gate"
    args = {"action": "clear", "message_id": reservation["message_id"], "at_ms": reservation["at_ms"]}
    identity = f"restored-group:{merge}"
    if not gate:
        recorder.reconcile_group(command, args, revision, identity=identity)
        return {"merge": merge, "changed": False}
    _keep(proof, _json_bytes(dict(seen, gate=gate, plan_revision=revision)))
    result = recorder.group(command, args, revision, identity=identity)
    return {"merge": merge, "changed": result["changed"]}


def resumed_group(folder, spec, recorder, merge):
    offer, comparison = premerge_packet(folder, spec)
    observed = recorder.view("pipeline_item", {"workspace_id": recorder.settings["workspace"], "number": spec["items"][0]})["item"]
    piece = observed.get("piece") or {}
    if piece.get("kind") == "release":
        refusal = decisions.ordinary_group_transfer_refusal(observed, spec, merge, offer)
        if refusal:
            raise Refused(refusal)
        if (observed.get("stage") or {}).get("stage_id") not in {"combine", "checks"}:
            raise Refused("The verified group is no longer in Combine or Checks")
        if [source["piece_id"] for source in comparison["sources"]] != spec["source_piece_ids"]:
            raise Refused("The saved group no longer names its exact transferred sources")
        if "group_startup_archive" in spec and spec["group_startup_archive"] != comparison.get("group_startup_archive"):
            raise Refused("The group specification startup archive differs from the saved comparison")
        kwargs = {"group_startup_archive": comparison["group_startup_archive"]} if "group_startup_archive" in comparison else {}
        verify_carry(Path(spec["wt"]), spec["source"], spec["base"], comparison["sources"], **kwargs)
    else:
        options = current_options(recorder)
        if ((options.get("merge_gate") or {}).get("message_id") != offer["message_id"]
                or checked_group(folder, spec, options, require_message=True) != (offer, comparison)):
            raise Refused("The verified merge lacks its exact admitted group offer")
    return offer, comparison


def run_suite(folder, receipts, carry, live):
    started_ms = time.time_ns() // 1_000_000
    output = subprocess.run(("/bin/bash", str(KIT / "node_suite_check.sh"), str(carry), str(live),
                             str(receipts), str(folder / "SPEC.json")), stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    finished_ms = time.time_ns() // 1_000_000
    words = output.stdout.decode("utf-8", errors="replace")
    print(words, end="", flush=True)
    receipts.mkdir(parents=True, exist_ok=True)
    _atomic_write(receipts / "comparison.out", output.stdout)
    return dict(_result(output.returncode, words), started_ms=started_ms, finished_ms=finished_ms), hashlib.sha256(
        output.stdout).hexdigest()


def _format_items(items):
    parts = [str(item) for item in items]
    if len(parts) == 2:
        return f"{parts[0]} and {parts[1]}"
    return ", ".join(parts[:-1]) + f", and {parts[-1]}"


def require_combined_pass(result, items, receipt):
    if result["status"] != "passed":
        joined = _format_items(items)
        tail = "after both passed separately" if len(items) == 2 else "on the combined candidate"
        raise Refused(f"The combined Node comparison failed for items {joined} {tail}. See {receipt}.")


def source_archives(work, repository, base, sources):
    """Carry an individual archive receipt into the group's sealed comparison."""
    archives = {}
    for source in sources:
        number, carry = source["number"], source["carry"]
        path = work / f"{number}-land" / "SPEC.json"
        try:
            spec = json.loads(path.read_text())
        except FileNotFoundError:
            continue
        if spec.get("source") == carry and "startup_archive" in spec:
            archives[str(number)] = startup_archive_carry.verify(
                repository, source["frozen_head"], base, carry, spec["startup_archive"])
    return archives


def compare_selected(settings, folder, receipts, spec):
    if folder != group_folder(settings["work"], spec):
        raise Refused("Use the landing folder named by both ordered items")
    recorder = Recorder(settings)
    merged = folder / "MERGED.json"

    def authority():
        if merged.exists():
            commit = json.loads(merged.read_text())["mergeCommit"]["oid"]
            return resumed_group(folder, spec, recorder, commit)
        return checked_group(folder, spec, current_options(recorder), require_message=True)

    before = authority()
    live, carry = Path(settings["live"]), Path(spec["wt"])
    if (_head(live), _head(carry)) != (spec["base"], spec["source"]):
        raise Refused("The selected carry or live predecessor changed")
    result, digest = run_suite(folder, receipts, carry, live)
    _atomic_write(receipts / "comparison.json", _json_bytes(
        dict(result, items=spec["items"], base_commit=spec["base"], candidate_commit=spec["source"],
             node_output_sha256=digest)))
    if (_head(live), _head(carry)) != (spec["base"], spec["source"]):
        raise Refused("The combined Node comparison must pass on the same candidate and live predecessor")
    require_combined_pass(result, spec["items"], receipts / "comparison.json")
    if authority() != before:
        raise Refused("The selected group changed during the landing comparison")
    return 0


def lane_command(label, tool, *args):
    return [sys.executable, "-I", str(KIT.parent / "lane_lock.py"), "run", "--label", label, "--",
            sys.executable, "-I", str(KIT / tool), *map(str, args)]


def compare_with_sources(settings, folder, receipts, spec, fallback_at_ms):
    """Admit each prepared source separately, then admit the combined check."""
    if inside_admission():
        raise Refused("Run group compare --with-sources directly so each check can take its own lane slot")
    if folder != group_folder(settings["work"], spec):
        raise Refused("Use the landing folder named by both ordered items")
    base, candidate = spec["base"], spec["source"]
    live, carry = Path(settings["live"]), Path(spec["wt"])
    if (_head(live), _head(carry)) != (base, candidate):
        raise Refused("The candidate and live checkouts must match the group specification")

    sources = []
    for item, piece in zip(spec["items"], spec["source_piece_ids"]):
        single = Path(settings["work"]).resolve() / f"{item}-land"
        source = json.loads((single / "SPEC.json").read_text())
        if ((source["items"], source["piece"], source["kind"], source["base"]) != ([item], piece, "ordinary", base)
                or _head(Path(source["wt"])) != source["source"]):
            raise Refused(f"Prepare the exact ordinary carry for item {item} against this predecessor")
        sources.append({"item": item, "piece_id": piece, "folder": single, "base": base, "carry": source["source"]})
    kwargs = {"group_startup_archive": spec["group_startup_archive"]} if "group_startup_archive" in spec else {}
    if verify_carry(carry, candidate, base, sources, **kwargs) != spec["tree"]:
        raise Refused("The group specification names a different tree")

    receipts.mkdir(parents=True, exist_ok=True)
    attempt = Path(mkdtemp(prefix="group-", dir=receipts))
    print(f"Grouped comparison receipts at {attempt}", flush=True)
    env = dict(os.environ, THESEUS_LANE_SEAT=settings["seat"])

    def compare_source(source):
        item = source["item"]
        out = attempt / f"item-{item}"
        out.mkdir()
        command = lane_command(f"Group source {item} Node comparison", "compare_ordinary.py", source["folder"], out,
                               "--early")
        _keep(out / "comparison-command.json", _json_bytes(command))
        report = {"item": item, "piece_id": source["piece_id"], "carry_commit": source["carry"], "status": "failed"}
        try:
            with (out / "comparison.out").open("wb") as log:
                report["exit"] = subprocess.run(command, env=env, stdout=log, stderr=subprocess.STDOUT).returncode
            receipt = json.loads((out / "comparison.json").read_bytes())
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            return dict(report, reason=str(error))
        started_ms, finished_ms = receipt.get("started_ms"), receipt.get("finished_ms")
        binding = (receipt.get("status"), receipt.get("piece_id"), receipt.get("base_commit"), receipt.get("carry_commit"))
        passed = (report["exit"] == 0 and binding == ("passed", source["piece_id"], base, source["carry"])
                  and type(started_ms) is int and type(finished_ms) is int and 0 < started_ms <= finished_ms)
        return dict(report, status="passed" if passed else "failed", started_ms=started_ms, finished_ms=finished_ms,
                    reason=receipt.get("reason"))

    with ThreadPoolExecutor(max_workers=len(sources)) as pool:
        comparisons = list(pool.map(compare_source, sources))
    combined = attempt / "combined"
    combined.mkdir()
    _keep(combined / "source-comparisons.json", _json_bytes(
        {"base_commit": base, "candidate_commit": candidate, "comparisons": comparisons}))
    failed = ", ".join(f"item {row['item']}" for row in comparisons if row["status"] != "passed")
    if failed:
        raise Refused(f"Grouped landing stopped at the individual Node comparison for {failed}. See {attempt}.")
    command = lane_command(f"Group {_format_items(spec['items'])} Node comparison", "release_group.py", "compare",
                           folder, combined, "--fallback-at-ms", fallback_at_ms)
    _keep(combined / "comparison-command.json", _json_bytes(command))
    return subprocess.run(command, env=env).returncode


def compare(folder, receipts, fallback_at_ms, *, with_sources=False):
    settings = config.load()
    spec = json.loads((folder / "SPEC.json").read_text())
    if with_sources:
        return compare_with_sources(settings, folder, receipts, spec, fallback_at_ms)
    recorder = Recorder(settings)
    piece_ids = spec["source_piece_ids"]
    items = spec["items"]
    if folder != group_folder(settings["work"], spec):
        raise Refused("Use the landing folder named by both ordered items")
    current = current_options(recorder)
    live, carry = Path(settings["live"]), Path(spec["wt"])
    base, candidate = spec["base"], spec["source"]
    if (_head(live), _head(carry)) != (base, candidate):
        raise Refused("The candidate and live checkouts must match the group specification")
    sources = [recorder.path_state(piece_id).get("release_group_source") for piece_id in piece_ids]
    if any(source is None for source in sources) or [source["number"] for source in sources] != items:
        raise Refused("All group sources need their exact current Audit and ordinary landing evidence")
    kwargs = {"group_startup_archive": spec["group_startup_archive"]} if "group_startup_archive" in spec else {}
    tree = verify_carry(carry, candidate, base, sources, **kwargs)
    if spec["tree"] != tree:
        raise Refused("The group specification names a different tree")
    source_evidence = receipts / "source-comparisons.json"
    timings = None
    if source_evidence.exists():
        evidence = json.loads(source_evidence.read_bytes())
        timings = evidence["comparisons"]
        if ((evidence["base_commit"], evidence["candidate_commit"]) != (base, candidate)
                or [(row["item"], row["piece_id"], row["carry_commit"], row["status"]) for row in timings]
                   != [(source["number"], source["piece_id"], source["carry"], "passed") for source in sources]):
            raise Refused("The individual Node comparison receipts belong to a different group")
    archives = source_archives(folder.parent, carry, base, sources)
    comparison, node_digest = run_suite(folder, receipts, carry, live)
    if (_head(live), _head(carry)) != (base, candidate):
        raise Refused("The combined Node comparison must pass on the same candidate and live predecessor")
    # Replaying the same checked group must leave its existing selection
    # intact. Wall-clock measurements belong to the attempt, not its identity.
    receipt = {"base_commit": base, "candidate_commit": candidate, "tree": tree, "sources": sources,
               "node_output_sha256": node_digest, "status": comparison["status"], "reason": comparison["reason"]}
    if archives:
        receipt["startup_archives"] = archives
    if spec.get("group_startup_archive") is not None:
        receipt["group_startup_archive"] = spec["group_startup_archive"]
    evidence = _json_bytes(receipt)
    digest = hashlib.sha256(evidence).hexdigest()
    timed = _json_bytes(dict(receipt, started_ms=comparison["started_ms"], finished_ms=comparison["finished_ms"],
                             comparison_sha256=digest, source_comparisons=timings or []))
    _atomic_write(receipts / "comparison.json", timed)
    if timings is not None:
        timing_digest = hashlib.sha256(timed).hexdigest()
        _keep(folder / f"GROUP-TIMING-{timing_digest}.json", timed)
    require_combined_pass(comparison, items, receipts / "comparison.json")
    _keep(folder / f"GROUP-COMPARISON-{digest}.json", evidence)
    args = {"piece_ids": piece_ids, "sources": sources, "base_commit": base, "candidate_commit": candidate,
            "comparison_sha256": digest, "fallback_at_ms": fallback_at_ms}
    return recorder.group("pipeline.release_group_record", args, current["revision"])


def offer(folder):
    settings = config.load()
    recorder = Recorder(settings)
    spec = json.loads((folder / "SPEC.json").read_text())
    if folder != group_folder(settings["work"], spec):
        raise Refused("Use the landing folder named by both ordered items")
    options = current_options(recorder)
    checked_group(folder, spec, options, require_message=False)
    if (_head(Path(settings["live"])), _head(Path(spec["wt"]))) != (spec["base"], spec["source"]):
        raise Refused("The selected carry or live predecessor changed")
    command = ["/usr/bin/python3", "-I", str(KIT / "land_detached.py"), str(folder)]
    return recorder.group("pipeline.release_group_offer", {"topic_id": spec["topic"], "argv": command},
                          options["revision"])


def verified_release(folder, settings, spec):
    """Recover only the verification this group already recorded in Core."""
    if folder != group_folder(settings["work"], spec):
        raise Refused("Use the landing folder named by both ordered items")
    records = Recorder(settings).view("releases", {"limit": 1})["items"]
    start = folder / "DEPLOY-START.json"
    deployed = records[0] if records else {}
    if deployed.get("release") != spec["release"]:
        if start.exists():
            raise Refused("A group deploy started without this verified release record. Read the deploy receipts before retrying.")
        return None
    merge = json.loads((folder / "ORDINARY-GROUP.json").read_text())["merge_commit"]
    evidence = folder / "deploy"
    expected = {"release": spec["release"], "items": spec["items"], "commit": merge,
                "previous": spec["base"], "source": "deploy", "evidence": str(evidence)}
    if any(deployed.get(key) != value for key, value in expected.items()):
        raise Refused("The bound release record differs from this group deployment")
    started = json.loads(start.read_text())
    if (started["release"], started["merge"], started["base"], started["source"], started["tree"]) != (
            spec["release"], merge, spec["base"], spec["source"], spec["tree"]):
        raise Refused("The saved deploy start belongs to a different group")
    live = Path(settings["live"])
    if (_head(live) != merge or git(live, "rev-parse", merge + "^@").splitlines() != [spec["base"], spec["source"]]
            or git(live, "rev-parse", merge + "^{tree}") != spec["tree"]):
        raise Refused("Live no longer has the verified merge of this group")
    refs = git(live, "ls-remote", "--refs", settings["remote"], "refs/heads/" + settings["release_branch"])
    if refs.split() != [merge, "refs/heads/" + settings["release_branch"]]:
        raise Refused("The release branch does not name the verified group merge")
    verification = json.loads((evidence / "10-verify.json").read_text())
    if (verification.get("root_status"), verification.get("cli_exit"), verification.get("server_alive"),
            verification.get("runner_alive"), verification.get("deployed_at")) != (
            200, 0, True, True, deployed["deployed_at"]):
        raise Refused("The original deploy has no matching service verification")
    migration = migrate_record.schema_versions(json.loads((evidence / "06-migrate.json").read_text()))
    if migration is None or migration[0] != migration[1]:
        raise Refused("The original group deploy has no verified ordinary migration result")
    attempt = Path(started["attempt"]).resolve()
    if attempt.parent != folder / "attempts" or (attempt / "node-suite.exit").read_text().strip() != "0":
        raise Refused("The original group attempt has no successful Node comparison")
    return {"merge": merge, "schema": migration, "attempt": attempt}


def publish_recorded(folder):
    settings = config.load()
    spec = json.loads((folder / "SPEC.json").read_text())
    result = verified_release(folder, settings, spec)
    if result is None:
        return 3
    complete = any(path.is_file() and not path.parent.is_symlink() and not path.is_symlink()
                   and path.read_text().strip() == str(spec["release"])
                   for path in folder.glob("publish-*/postpublication-complete"))
    if complete:
        print(f"Release {spec['release']} is already live and published.")
        return 0
    print(f"Release {spec['release']} is already verified live. Resuming publication from {result['attempt']}.", flush=True)
    status = subprocess.run(("/bin/bash", str(KIT / "publish.sh"), str(spec["items"][0]), str(result["attempt"]),
                             "--verified-group"), check=False).returncode
    # Exit 3 is reserved for a group without a verified release to resume.
    return 6 if status else 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    verbs = parser.add_subparsers(dest="verb", required=True)
    compare_args = verbs.add_parser("compare")
    compare_args.add_argument("folder", type=Path)
    compare_args.add_argument("receipts", type=Path)
    compare_args.add_argument("--fallback-at-ms", required=True, type=int)
    compare_args.add_argument("--with-sources", action="store_true",
                              help="Admit both prepared source comparisons, then the combined comparison")
    offer_args = verbs.add_parser("offer")
    offer_args.add_argument("folder", type=Path)
    resume_args = verbs.add_parser("publish-recorded")
    resume_args.add_argument("folder", type=Path)
    verify_args = verbs.add_parser("verify-publication")
    verify_args.add_argument("folder", type=Path)
    verify_args.add_argument("attempt", type=Path)
    recover_args = verbs.add_parser("recover-restored")
    recover_args.add_argument("folder", type=Path)
    recover_args.add_argument("--archive-ref", required=True)
    pack_args = verbs.add_parser("pack")
    pack_args.add_argument("--repo", type=Path, required=True)
    pack_args.add_argument("--base", required=True)
    pack_args.add_argument("--sources", type=Path, required=True)
    pack_args.add_argument("--max-size", type=int, default=MAX_GROUP_SIZE)
    pack_args.add_argument("--build-archive", action="store_true")
    args = parser.parse_args()
    try:
        if args.verb == "pack":
            sources = json.loads(args.sources.read_text())
            result = pack_carries(args.repo.resolve(), args.base, sources,
                                  max_size=args.max_size, build_archive=args.build_archive)
            print(json.dumps(result, sort_keys=True))
            return 0
        folder = args.folder.resolve()
        if args.verb == "recover-restored":
            settings = config.load()
            spec = json.loads((folder / "SPEC.json").read_text())
            with landing_lock(f"recover group release {spec['release']}"):
                result = clear_restored_gate(folder, spec, Recorder(settings), args.archive_ref)
            print(json.dumps(result))
            return 0
        if args.verb == "publish-recorded":
            return publish_recorded(folder)
        if args.verb == "verify-publication":
            spec = json.loads((folder / "SPEC.json").read_text())
            result = verified_release(folder, config.load(), spec)
            if not result or result["attempt"] != args.attempt.resolve():
                raise Refused("The requested attempt is not the verified group deployment")
            print(f"Recorded group release {spec['release']} verified.")
            return 0
        result = (compare(folder, args.receipts.resolve(), args.fallback_at_ms, with_sources=args.with_sources)
                  if args.verb == "compare"
                  else offer(folder))
        if args.verb == "compare" and args.with_sources:
            return result
        print(json.dumps(result))
    except (Refused, OSError, KeyError, TypeError, ValueError, subprocess.SubprocessError, github_commands.CommandFailed) as error:
        print(str(error), file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
