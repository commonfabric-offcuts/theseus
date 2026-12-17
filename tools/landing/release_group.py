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
import shutil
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
import lane_lock  # noqa: E402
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
                if startup_archive_carry.ARCHIVE in conflicts:
                    raise FoldConflict(
                        conflicts,
                        "The startup archive is not the sole conflict in the approved merge: "
                        + ", ".join(conflicts),
                    )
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
                proof = dict(identity, carries=list(carries), base_commit=base, tree=tree)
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
        identity = None
        expected_tree = probe_tree
        if regenerated:
            try:
                archive_bytes, identity = startup_archive_carry.bundle(repository, probe_tree, base, probe_env, build=True)
                expected_tree = startup_archive_carry.write_tree_with_archive(repository, probe_tree, archive_bytes, probe_env)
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
    proof = (
        dict(identity, carries=list(carries), base_commit=base, candidate_commit=candidate, tree=final_tree)
        if identity is not None
        else None
    )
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


def verify_group_tree(repository, candidate, base, carries):
    if (not all(isinstance(value, str) and SHA_RE.fullmatch(value) for value in (candidate, base, *carries))
            or not (2 <= len(carries) <= MAX_GROUP_SIZE) or len(set(carries)) != len(carries)):
        raise Refused(f"The group needs 2 to {MAX_GROUP_SIZE} distinct exact carries and an exact live predecessor")
    if git(repository, "rev-parse", candidate + "^@").splitlines() != list(carries):
        raise Refused("The group candidate must have all exact approved carries as its parents, in order")
    candidate_tree = git(repository, "rev-parse", candidate + "^{tree}")
    archive = startup_archive_carry
    with _fold_in_store(repository, base, carries, write_to_repo=False) as (expected_tree, regenerated, env):
        if not regenerated:
            if candidate_tree != expected_tree:
                raise Refused("The group candidate changes the tree of the clean merge")
            return candidate_tree, None
        try:
            archive.same_sources(repository, expected_tree, (candidate_tree,), env)
            archive.require_archive_blob(repository, candidate_tree, env)
            _, identity = archive.bundle(repository, candidate_tree, base, env, build=False)
        except archive.Refused as error:
            raise Refused(str(error)) from error
    proof = dict(identity, carries=list(carries), base_commit=base, candidate_commit=candidate, tree=candidate_tree)
    return candidate_tree, proof


def verify_carry(repository, candidate, base, sources):
    if any(source["base"] != base for source in sources):
        raise Refused("All carries must use this live predecessor")
    return verify_group_tree(repository, candidate, base, [source["carry"] for source in sources])


def require_group_archive(comparison, proof):
    if ("group_startup_archive" in comparison) != (proof is not None) or comparison.get("group_startup_archive") != proof:
        raise Refused("The sealed group comparison does not bind the checked startup archive")


def verify_compared_carry(spec, comparison):
    tree, proof = verify_carry(Path(spec["wt"]), spec["source"], spec["base"], comparison["sources"])
    if tree != spec["tree"]:
        raise Refused("The group specification names a different tree")
    require_group_archive(comparison, proof)
    if "group_startup_archive" in spec and spec["group_startup_archive"] != proof:
        raise Refused("The group specification startup archive differs from the saved comparison")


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
    verify_compared_carry(spec, comparison)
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


def _recovery_receipt(path, *fields, first=False):
    """A worker still writing its evidence must leave recovery closed."""
    if not path.is_file():
        raise Refused(f"Missing recovery evidence at {path}")
    try:
        text = path.read_text()
        value = json.JSONDecoder().raw_decode(text)[0] if first else json.loads(text)
    except (OSError, ValueError) as error:
        raise Refused(f"Cannot read recovery evidence at {path}") from error
    if path.suffix == ".exit":
        if type(value) is not int or not 0 <= value <= 255:
            raise Refused(f"Invalid worker exit at {path}")
    elif not isinstance(value, dict) or any(key not in value for key in fields):
        raise Refused(f"Incomplete recovery evidence at {path}")
    return value


def _stopped_checks(folder, spec, recorder, merge, offer):
    """Identify the failed deployment and the exact release that entered it."""
    start = _recovery_receipt(folder / "DEPLOY-START.json", "attempt")
    if not isinstance(start["attempt"], str):
        raise Refused("Missing deployment attempt")
    attempt = Path(start["attempt"]).resolve()
    if (attempt.parent != folder / "attempts" or str(attempt) != start["attempt"]
            or any(start.get(k) != spec[k] for k in ("release", "base", "source", "tree"))
            or start.get("merge") != merge or _recovery_receipt(attempt / "node-suite.exit") != 0
            or _recovery_receipt(attempt / "land.exit") == 0):
        raise Refused("The failed worker did not exit on this group's deployment")
    deploy = folder / "deploy"
    before_reading = {"00-train.json", "00-release-check.json", "00-admission.json", "00-plan.json",
                      "01-live.json", "02-checkout.json", "02-admission.json", "02-speed.json", "release-speed"}
    if (not (folder / "MERGED.json").is_file() or (folder / "DEPLOY-END.json").exists()
            or not deploy.is_dir() or any(p.name not in before_reading for p in deploy.iterdir())):
        raise Refused("The saved evidence does not stop before readings and cutover")
    checkout = _recovery_receipt(deploy / "02-checkout.json", "head", "target", "tracked_changes", "fast_forward")
    speed = _recovery_receipt(deploy / "02-speed.json", "live", "candidate")
    stop = _recovery_receipt(folder / "STOP.json", "phase", "error")
    reason = speed.get("refused")
    if ((checkout["head"], checkout["target"], checkout["tracked_changes"]) != (spec["base"], merge, "")
            or checkout["fast_forward"] is not True or (speed["live"], speed["candidate"]) != (spec["base"], merge)
            or not isinstance(reason, str) or not reason or "held" in speed or "gate" in speed
            or stop["phase"] != "deploy"
            or stop["error"] != f"the release speed check could not compare the candidate: {reason}; nothing was stopped"[:4000]):
        raise Refused("Expected a speed comparison failure before cutover on this merge")
    observed = _recovery_receipt(folder / "ITEM-STAGE-PREDEPLOY.json", "item", first=True)["item"]
    proof = _recovery_receipt(folder / "ORDINARY-GROUP.json")
    if (proof != dict(offer_message_id=offer["message_id"], parents=[spec["base"], spec["source"]],
                      merge_commit=merge, plan_revision=offer["plan_revision"])
            or decisions.ordinary_group_transfer_refusal(observed, spec, merge, offer)
            or observed["piece"]["source_piece_ids"] != spec["source_piece_ids"]
            or observed["piece"]["landing_offer"]["recipient"] != recorder.settings["seat"]
            or (observed.get("stage") or {}).get("stage_id") != "checks"):
        raise Refused("The deployment must name the admitted release in Checks")
    workspace = recorder.settings["workspace"]
    readings = recorder.view("check_readings", {"workspace_id": workspace, "limit": 1})
    if readings["workspace_id"] != workspace or any(
            reading["commit"] == merge for check in readings["checks"] for reading in check["readings"]):
        raise Refused("Cannot confirm that the stopped merge has no recorded reading")
    piece = observed["piece"]
    return dict(attempt=str(attempt), release=spec["release"], piece_id=piece["id"], started_ms=piece["started"]["ms"],
                checks_ms=observed["stage"]["entered_ms"], refused=reason, placements=[])


def _restored_placement(item, number, spec, merge, stopped):
    pieces = item["pieces"]
    release = pieces[-1] if pieces else {}
    history = release.get("stages_so_far") or []
    last = history[-1] if history else {}
    if (item["number"] != number or item["section"] != "now" or item["piece"] or item["stage"] or item["shipped"]
            or release.get("id") != stopped["piece_id"] or release["kind"] != "release"
            or release["commit"] != merge or release["topic"]["id"] != spec["topic"]
            or release["source_piece_ids"] != spec["source_piece_ids"] or release["items"] != []
            or release["release_number"] is not None or release["stage"] is not None
            or (last.get("stage_id"), last.get("entered_ms"), last.get("left_outcome"))
            != ("checks", stopped["checks_ms"], "dropped")):
        raise Refused(f"Item {number} must be unbound in Now after the same release closed as dropped in Checks")
    placed = item["placed"]
    moves = [event for event in item["events"] if event["kind"] == "moved"]
    if len(moves) < 2:
        raise Refused(f"Missing Drop and Undo for item {number}")
    drop, undo = moves[-2:]
    if ((placed["from_section"], placed["section"], placed["undo_of"], placed["event"])
            != ("dropped", "now", drop["seq"], undo["seq"]) or undo["payload"].get("undo_of") != drop["seq"]
            or (drop["payload"]["before"]["section"], drop["payload"]["after"]["section"]) != ("now", "dropped")
            or not stopped["checks_ms"] <= drop["ms"] <= last["left_ms"] or undo["ms"] < drop["ms"]):
        raise Refused(f"Item {number} must still be at the Undo of its release Drop")
    return {"item": number, "drop": drop["seq"], "undo": undo["seq"]}


def clear_restored_gate(folder, spec, recorder, archive_ref, *, after_checks=False):
    """Release the admitted reservation of a preserved merge after a verified stop."""
    settings = recorder.settings
    if folder != group_folder(settings["work"], spec):
        raise Refused("Use the landing folder named by both ordered items")
    if not after_checks and any((folder / name).exists() for name in ("COMBINE.json", "COMBINE-RECOVERED.json", "COMBINE-READBACK.json",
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
        saved = _recovery_receipt(recorded)
        if any(saved.get(key) != pr[key] for key in pr):
            raise Refused("The saved merge receipt disagrees with GitHub")
    offer, comparison = premerge_packet(folder, spec)
    if ((offer["items"], offer["source_piece_ids"], offer["base"], offer["head"])
            != (spec["items"], spec["source_piece_ids"], spec["base"], spec["source"])
            or [(source["number"], source["piece_id"]) for source in comparison["sources"]]
            != list(zip(spec["items"], spec["source_piece_ids"]))):
        raise Refused("The saved admission does not name these two ordered sources")
    workspace = recorder.settings["workspace"]
    stopped = _stopped_checks(folder, spec, recorder, merge, offer) if after_checks else None
    for number, piece_id in zip(spec["items"], spec["source_piece_ids"]):
        item = recorder.view("pipeline_item", {"workspace_id": workspace, "number": number})["item"]
        if stopped:
            stopped["placements"].append(_restored_placement(item, number, spec, merge, stopped))
        elif ((item.get("piece") or {}).get("id") != piece_id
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
    if stopped:
        seen["stopped_checks"] = stopped
    if not gate and not proof.exists():
        if stopped:
            raise Refused("No open reservation or saved proof of this recovery")
        return {"merge": merge, "changed": False}
    saved = _recovery_receipt(proof, "gate", "plan_revision") if not gate else None
    if saved is not None and (("stopped_checks" in saved) != after_checks
                              or any(saved.get(key) != value for key, value in seen.items())):
        raise Refused("The saved restored merge proof differs from the current evidence")
    reservation, revision = (saved["gate"], saved["plan_revision"]) if saved is not None else (gate, options["revision"])
    if (reservation["message_id"], reservation["base"], reservation["by"], revision) != (
            offer["message_id"], spec["base"], settings["seat"], offer["plan_revision"]):
        raise Refused("The pending group merge belongs to another offer or landing seat")
    command = "pipeline.release_group_merge_gate"
    args = {"action": "clear", "message_id": reservation["message_id"], "at_ms": reservation["at_ms"]}
    identity = f"restored-group:{merge}"
    if stopped:
        if (offer["recipient"] != settings["seat"] or type(reservation["at_ms"]) is not int
                or not 0 < reservation["at_ms"] <= stopped["started_ms"]):
            raise Refused("The reservation does not match the worker and time of the stopped release")
        if gate:
            _keep(proof, _json_bytes(dict(seen, gate=gate, plan_revision=revision)))
        answer = recorder.recover_group_clear(args, revision, identity=identity, reserved=bool(gate))
        _keep(folder / f"GROUP-RESTORED-{merge}.receipt.json", _json_bytes(answer))
        return {"merge": merge, "changed": bool(gate)}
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
        verify_compared_carry(spec, comparison)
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
    if len(parts) == 1:
        return parts[0]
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
    tree, group_archive = verify_carry(carry, candidate, base, sources)
    if tree != spec["tree"]:
        raise Refused("The group specification names a different tree")
    if "group_startup_archive" in spec and spec["group_startup_archive"] != group_archive:
        raise Refused("The group specification startup archive differs from the checked startup archive")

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


@contextmanager
def _probe_admission(label, seat=None):
    """Ensure a bisect probe runs under lane admission without nesting an active lock."""
    if inside_admission():
        yield
        return
    directory = lane_lock.lock_dir()
    directory.mkdir(parents=True, exist_ok=True)
    waits = []
    previous_seat = os.environ.get("THESEUS_LANE_SEAT")
    if seat and not previous_seat:
        os.environ["THESEUS_LANE_SEAT"] = seat
    try:
        slot, running = lane_lock.admit(directory, label, lane_lock.SLOTS, waits)
    finally:
        if seat and not previous_seat:
            os.environ.pop("THESEUS_LANE_SEAT", None)
    try:
        if seat and not previous_seat:
            os.environ["THESEUS_LANE_SEAT"] = seat
        try:
            lane_lock.record_slot_wait(directory, waits, abandoned=False)
        finally:
            if seat and not previous_seat:
                os.environ.pop("THESEUS_LANE_SEAT", None)
        yield
    finally:
        slot.release()
        running.release()


def _subset_execution_changes(work, spec, sub):
    """Collect execution_changes scoped to `sub` from per-item SPECs when all exist."""
    collected = []
    all_present = True
    for source in sub:
        single = work / f"{source['number']}-land" / "SPEC.json"
        try:
            member_spec = json.loads(single.read_text())
        except (OSError, ValueError):
            all_present = False
            break
        if (member_spec.get("items") != [source["number"]]
                or member_spec.get("piece") != source["piece_id"]
                or member_spec.get("base") != source["base"]
                or member_spec.get("source") != source["carry"]):
            all_present = False
            break
        for entry in member_spec.get("execution_changes") or []:
            if entry not in collected:
                collected.append(entry)
    if all_present:
        return collected
    return list(spec.get("execution_changes") or [])


def _create_worktree(repo, target, commit):
    """Create a fresh detached worktree at `target`; refuse if `target` already exists."""
    if target.exists() or target.is_symlink():
        raise Refused(f"Refusing to overwrite existing worktree path {target}")
    target.parent.mkdir(parents=True, exist_ok=True)
    git(repo, "worktree", "add", "--detach", "-q", str(target), commit)
    return target


def _default_survivor_wt(settings, sub_folder, sub_slug):
    if settings.get("worktrees") and settings.get("seat"):
        return Path(settings["worktrees"]).resolve() / f"{settings['seat']}-land-{sub_slug}"
    if settings.get("worktrees"):
        return Path(settings["worktrees"]).resolve() / f"group-{sub_slug}"
    return sub_folder / "worktree"


def _verified_existing_survivor(sub_folder, sub_items, sub_piece_ids, expected_topic, passing, base, sub_tree,
                                sub_group_archive):
    """Return `(sub_wt, existing_spec, existing_source, existing_proof)` only if `sub_folder` is an exact clean match."""
    spec_path = sub_folder / "SPEC.json"
    inputs_path = sub_folder / "INPUTS.json"
    body_path = sub_folder / "MERGE-BODY.txt"
    if not (spec_path.is_file() and inputs_path.is_file() and body_path.is_file()):
        raise Refused(
            f"Existing landing folder {sub_folder} collides with survivor {_format_items(sub_items)}; "
            "preserving existing folder unchanged"
        )
    try:
        existing_spec = json.loads(spec_path.read_text())
    except (OSError, ValueError) as error:
        raise Refused(
            f"Existing landing folder {sub_folder} has unreadable SPEC.json; preserving existing folder unchanged"
        ) from error
    existing_source = existing_spec.get("source")
    expected_archive_present = sub_group_archive is not None
    matches = (
        existing_spec.get("kind") == "ordinary"
        and existing_spec.get("items") == sub_items
        and existing_spec.get("source_piece_ids") == sub_piece_ids
        and existing_spec.get("piece") == sub_piece_ids[0]
        and existing_spec.get("topic") == expected_topic
        and isinstance(existing_spec.get("review"), str)
        and bool(existing_spec["review"].strip())
        and existing_spec.get("base") == base
        and isinstance(existing_source, str)
        and SHA_RE.fullmatch(existing_source) is not None
        and existing_spec.get("tree") == sub_tree
        and ("group_startup_archive" in existing_spec) == expected_archive_present
        and isinstance(existing_spec.get("wt"), str)
        and bool(existing_spec["wt"])
    )
    if not matches:
        raise Refused(
            f"Existing landing folder {sub_folder} belongs to a different landing; "
            "preserving existing folder and worktree unchanged"
        )
    existing_wt = Path(existing_spec["wt"]).resolve()
    if not existing_wt.is_dir():
        raise Refused(
            f"Existing survivor folder {sub_folder} points to missing worktree {existing_wt}; "
            "preserving existing folder unchanged"
        )
    try:
        head = _head(existing_wt)
        head_tree = git(existing_wt, "rev-parse", "HEAD^{tree}")
    except (Refused, subprocess.SubprocessError) as error:
        raise Refused(
            f"Existing survivor worktree {existing_wt} is not a clean checkout of {existing_source}; "
            "preserving existing worktree unchanged"
        ) from error
    if (head, head_tree) != (existing_source, sub_tree):
        raise Refused(
            f"Existing survivor worktree {existing_wt} is at {head}, not {existing_source}; "
            "preserving existing worktree unchanged"
        )
    checked_tree, existing_proof = verify_carry(existing_wt, existing_source, base, passing)
    if checked_tree != sub_tree or existing_spec.get("group_startup_archive") != existing_proof:
        raise Refused(
            f"Existing survivor folder {sub_folder} does not match the verified carries and tree; "
            "preserving existing folder and worktree unchanged"
        )
    checked_inputs = subprocess.run(
        [sys.executable, "-I", str(KIT / "check_inputs.py"), str(sub_folder)],
        capture_output=True, text=True,
    )
    if checked_inputs.returncode != 0:
        raise Refused(
            f"Existing survivor folder {sub_folder} failed check_inputs.py; preserving existing folder unchanged"
        )
    if _parse_pipeline_trailer(existing_wt, body_path) != sub_items:
        raise Refused(
            f"Existing survivor folder {sub_folder} MERGE-BODY.txt does not match items {_format_items(sub_items)}; "
            "preserving existing folder unchanged"
        )
    return existing_wt, existing_spec, existing_source, existing_proof


def _prepare_survivor_folder(settings, sub_items, culprit_items, *, sub_piece_ids, expected_topic, passing, base,
                             sub_candidate, sub_tree, sub_group_archive):
    """Prepare a fresh survivor folder via ordinary preparation, or safely reuse an exact clean match.

    Never overwrites or deletes an existing landing folder or worktree on collision.
    """
    work = Path(settings["work"]).resolve()
    sub_slug = "-".join(map(str, sub_items))
    sub_folder = work / f"{sub_slug}-land"
    if sub_folder.exists() or sub_folder.is_symlink():
        existing_wt, existing_spec, existing_source, existing_proof = _verified_existing_survivor(
            sub_folder, sub_items, sub_piece_ids, expected_topic, passing, base, sub_tree, sub_group_archive
        )
        return sub_folder, existing_wt, existing_spec, existing_source, existing_proof, True

    expected_wt = _default_survivor_wt(settings, sub_folder, sub_slug)
    if expected_wt.exists() or expected_wt.is_symlink():
        raise Refused(
            f"Existing worktree path {expected_wt} collides with survivor {_format_items(sub_items)}; "
            "preserving existing worktree unchanged"
        )

    template = {}
    if (os.environ.get("THESEUS_LANDING_CONFIG")
            and all(settings.get(key) for key in ("worktrees", "seat", "guard"))):
        created = subprocess.run(
            ["/bin/bash", str(KIT / "new_folder.sh"), sub_slug],
            capture_output=True, text=True,
        )
        if created.returncode != 0:
            detail = (created.stdout + created.stderr).strip()
            raise Refused(f"Ordinary folder preparation failed for {sub_slug}: {detail[:400]}")
        template = json.loads((sub_folder / "SPEC.json").read_text())
    else:
        sub_folder.mkdir(parents=True, exist_ok=False)
        recorded = subprocess.run(
            [sys.executable, "-I", str(KIT / "check_inputs.py"), "--record", str(sub_folder)],
            capture_output=True, text=True,
        )
        if recorded.returncode != 0:
            detail = (recorded.stdout + recorded.stderr).strip()
            raise Refused(f"Could not record INPUTS.json for {sub_folder.name}: {detail[:400]}")
    sub_wt = Path(template["wt"]).resolve() if template.get("wt") else expected_wt
    if sub_wt.exists() or sub_wt.is_symlink():
        raise Refused(
            f"Existing worktree path {sub_wt} collides with survivor {_format_items(sub_items)}; "
            "preserving existing worktree unchanged"
        )
    merge_body = (
        f"Combine approved ordinary items {_format_items(sub_items)} "
        f"after bisecting out {_format_items(culprit_items)}.\n\n"
        f"Pipeline: {', '.join(map(str, sub_items))}\n"
    )
    _atomic_write(sub_folder / "MERGE-BODY.txt", merge_body.encode("utf-8"))
    return sub_folder, sub_wt, template, sub_candidate, sub_group_archive, False


def _parse_pipeline_trailer(repo, merge_body_path):
    trailer = git(repo, "interpret-trailers", "--parse", str(merge_body_path))
    if not trailer.startswith("Pipeline:"):
        raise Refused("MERGE-BODY.txt must carry the Pipeline trailer for the group items")
    raw = trailer.split(":", 1)[1].strip()
    parts = [part.strip() for part in raw.split(",") if part.strip()]
    if not parts or any(not part.isdigit() or int(part) < 1 for part in parts):
        raise Refused("MERGE-BODY.txt carries an invalid Pipeline trailer")
    return [int(part) for part in parts]


def _require_group_pr(settings, spec):
    """Require an OPEN pull request on the release branch bound to the exact candidate commit."""
    pr_number = spec.get("pr")
    if type(pr_number) is not int or pr_number < 1:
        raise Refused("The group specification must name an open pull request bound to this exact commit before offering")
    repo_slug = settings.get("repo")
    branch = settings.get("release_branch")
    if not isinstance(repo_slug, str) or not repo_slug or not isinstance(branch, str) or not branch:
        raise Refused("Landing config must name repo and release_branch before sending a group offer")
    pr = json.loads(github_commands.read_command([
        "gh", "pr", "view", str(pr_number), "--repo", repo_slug, "--json",
        "number,state,headRefOid,baseRefName,baseRefOid",
    ]))
    if (pr.get("number"), pr.get("state"), pr.get("headRefOid"), pr.get("baseRefName")) != (
            pr_number, "OPEN", spec["source"], branch):
        raise Refused(
            f"Pull request #{pr_number} must be OPEN against {branch} "
            f"at exact head {spec['source']} before sending the group offer"
        )
    if pr.get("baseRefOid") and pr.get("baseRefOid") != spec["base"]:
        raise Refused(
            f"Pull request #{pr_number} targets base {pr.get('baseRefOid')}, expected {spec['base']}"
        )
    return pr


def _keep_bisect(folder, receipts, summary):
    data = _json_bytes(summary)
    digest = hashlib.sha256(data).hexdigest()
    _atomic_write(receipts / "bisect.json", data)
    _keep(folder / f"GROUP-BISECT-{digest}.json", data)
    return digest


def _bisect_failed_compare(settings, folder, receipts, spec, recorder, live, carry, base, candidate,
                           sources, archives, fallback_at_ms, initial_digest):
    """Automatically bisect a failing train on `base` and record the verified passing subset."""
    work = Path(settings["work"]).resolve()
    bisect_root = receipts / "bisect"
    bisect_root.mkdir(parents=True, exist_ok=True)
    probe_artifacts = {}
    probe_counter = 0

    def test_subset(sub):
        nonlocal probe_counter
        if (_head(live), _head(carry)) != (base, candidate):
            raise Refused("The candidate or live predecessor changed during group bisect")
        probe_counter += 1
        sub_items = [s["number"] for s in sub]
        sub_key = tuple(s["piece_id"] for s in sub)
        probe_dir = bisect_root / f"probe-{probe_counter:02d}-{'-'.join(map(str, sub_items))}"
        probe_dir.mkdir(parents=True, exist_ok=True)
        probe_wt = probe_dir / "wt"
        if len(sub) == 1:
            sub_commit = sub[0]["carry"]
            sub_tree = git(carry, "rev-parse", sub_commit + "^{tree}")
            sub_group_archive = None
        else:
            try:
                created = create_octopus_candidate(
                    carry, base, sub, f"Bisect subset {_format_items(sub_items)}"
                )
            except FoldConflict as conflict:
                probe_artifacts[sub_key] = {
                    "items": sub_items,
                    "status": "failed",
                    "reason": str(conflict),
                }
                return False
            sub_commit = created["candidate"]
            sub_tree = created["tree"]
            sub_group_archive = created["group_startup_archive"]
            checked_tree, checked_archive = verify_carry(carry, sub_commit, base, sub)
            if checked_tree != sub_tree or checked_archive != sub_group_archive:
                raise Refused("Bisect subset carry failed verification")

        probe_spec = dict(spec)
        probe_spec.update(
            items=sub_items,
            piece=sub[0]["piece_id"],
            base=base,
            source=sub_commit,
            tree=sub_tree,
            wt=str(probe_wt),
            execution_changes=_subset_execution_changes(work, spec, sub),
        )
        if len(sub) >= 2:
            probe_spec["source_piece_ids"] = [s["piece_id"] for s in sub]
            if sub_group_archive is not None:
                probe_spec["group_startup_archive"] = sub_group_archive
            else:
                probe_spec.pop("group_startup_archive", None)
        else:
            probe_spec.pop("source_piece_ids", None)
            probe_spec.pop("group_startup_archive", None)
        _atomic_write(probe_dir / "SPEC.json", _json_bytes(probe_spec))

        _create_worktree(carry, probe_wt, sub_commit)
        try:
            label = f"Group bisect {_format_items(sub_items)} Node comparison"
            with _probe_admission(label, seat=settings.get("seat")):
                probe_result, probe_node_digest = run_suite(probe_dir, probe_dir, probe_wt, live)
            if (_head(live), _head(carry)) != (base, candidate):
                raise Refused("The candidate or live predecessor changed during group bisect")
        finally:
            subprocess.run(["git", "-C", str(carry), "worktree", "remove", "--force", str(probe_wt)],
                           capture_output=True, text=True)
            if probe_wt.exists():
                shutil.rmtree(probe_wt, ignore_errors=True)

        probe_artifacts[sub_key] = {
            "sources": sub,
            "items": sub_items,
            "candidate": sub_commit,
            "tree": sub_tree,
            "group_startup_archive": sub_group_archive,
            "comparison": probe_result,
            "node_digest": probe_node_digest,
            "probe_dir": probe_dir,
            "execution_changes": probe_spec["execution_changes"],
        }
        return probe_result["status"] == "passed"

    bisected = bisect_sources(sources, test_subset)
    passing = bisected["passing"]
    culprits = bisected["culprits"]
    passing_items = [s["number"] for s in passing]
    culprit_items = [s["number"] for s in culprits]

    summary = {
        "original_items": spec["items"],
        "original_candidate": candidate,
        "original_comparison_sha256": initial_digest,
        "base_commit": base,
        "passing_items": passing_items,
        "culprit_items": culprit_items,
        "probes": bisected["probes"],
    }

    if not passing:
        _keep_bisect(folder, receipts, summary)
        raise Refused(
            f"Group bisect found no passing subset for items {_format_items(spec['items'])} "
            f"(culprits: {', '.join(map(str, culprit_items))}). See {receipts / 'bisect.json'}."
        )

    if (_head(live), _head(carry)) != (base, candidate):
        raise Refused("The candidate or live predecessor changed during group bisect")

    passing_key = tuple(s["piece_id"] for s in passing)
    artifact = probe_artifacts.get(passing_key)
    if artifact is None or artifact["comparison"]["status"] != "passed":
        raise Refused("Bisect did not retain a passing probe receipt for the selected subset")

    if len(passing) >= 2:
        sub_items = passing_items
        sub_piece_ids = [s["piece_id"] for s in passing]
        sub_candidate = artifact["candidate"]
        sub_tree = artifact["tree"]
        sub_group_archive = artifact["group_startup_archive"]
        sub_comp = artifact["comparison"]
        sub_node_digest = artifact["node_digest"]
        sub_member_set = {str(n) for n in sub_items}
        sub_archives = {k: v for k, v in archives.items() if k in sub_member_set}

        try:
            sub_folder, sub_wt, template_spec, sub_candidate, sub_group_archive, reused_existing = (
                _prepare_survivor_folder(
                    settings,
                    sub_items,
                    culprit_items,
                    sub_piece_ids=sub_piece_ids,
                    expected_topic=spec["topic"],
                    passing=passing,
                    base=base,
                    sub_candidate=sub_candidate,
                    sub_tree=sub_tree,
                    sub_group_archive=sub_group_archive,
                )
            )
        except Refused as error:
            summary.update(mode="group", collision=True, reason=str(error))
            _keep_bisect(folder, receipts, summary)
            raise
        if not reused_existing:
            _create_worktree(carry, sub_wt, sub_candidate)
            lead_source = passing[0]
            lead_review = spec.get("review")
            if not isinstance(lead_review, str) or not lead_review.strip():
                lead_review = ((lead_source.get("audit") or {}).get("message_id") or "")
            sub_spec = dict(template_spec)
            sub_spec.update(spec)
            sub_spec.update(
                items=sub_items,
                source_piece_ids=sub_piece_ids,
                piece=sub_piece_ids[0],
                topic=spec["topic"],
                title=f"Combine ordinary items {_format_items(sub_items)}",
                review=lead_review,
                review_head=lead_source.get("frozen_head") or lead_source["carry"],
                approved_head=lead_source.get("frozen_head") or lead_source["carry"],
                base=base,
                source=sub_candidate,
                tree=sub_tree,
                wt=str(sub_wt),
                guard=spec.get("guard") or template_spec.get("guard") or settings.get("guard"),
                kind="ordinary",
                files=len(git(carry, "diff", "--name-only", base, sub_candidate).splitlines()),
                pr=None,
                execution_changes=artifact["execution_changes"],
                cleanup=template_spec.get("cleanup") or {"worktrees": [], "evidence": []},
                bisected_from={"items": spec["items"], "candidate": candidate, "culprits": culprit_items},
            )
            if sub_group_archive is not None:
                sub_spec["group_startup_archive"] = sub_group_archive
            else:
                sub_spec.pop("group_startup_archive", None)
            if sub_folder != group_folder(work, sub_spec):
                raise Refused("Prepared survivor folder does not match the passing subset items")
            _atomic_write(sub_folder / "SPEC.json", _json_bytes(sub_spec))
        else:
            sub_spec = template_spec
            reused_dir = bisect_root / f"reused-{'-'.join(map(str, sub_items))}-{sub_candidate[:12]}"
            reused_dir.mkdir(parents=True, exist_ok=True)
            label = f"Group bisect reused {_format_items(sub_items)} Node comparison"
            with _probe_admission(label, seat=settings.get("seat")):
                sub_comp, sub_node_digest = run_suite(sub_folder, reused_dir, sub_wt, live)
            if (_head(live), _head(carry), _head(sub_wt)) != (base, candidate, sub_candidate):
                raise Refused("The reused survivor carry or live predecessor changed during comparison")
            if sub_comp["status"] != "passed":
                summary.update(
                    mode="group",
                    reused_existing=True,
                    subset_folder=str(sub_folder),
                    subset_candidate=sub_candidate,
                    reason=sub_comp.get("reason") or "Reused survivor comparison failed",
                )
                _keep_bisect(folder, receipts, summary)
                raise Refused(
                    f"Matched comparison failed on reused survivor commit {sub_candidate}. "
                    f"See {receipts / 'bisect.json'}."
                )

        sub_receipt = {
            "base_commit": base,
            "candidate_commit": sub_candidate,
            "tree": sub_tree,
            "sources": passing,
            "node_output_sha256": sub_node_digest,
            "status": sub_comp["status"],
            "reason": sub_comp["reason"],
        }
        if sub_archives:
            sub_receipt["startup_archives"] = sub_archives
        if sub_group_archive is not None:
            sub_receipt["group_startup_archive"] = sub_group_archive
        sub_evidence = _json_bytes(sub_receipt)
        sub_digest = hashlib.sha256(sub_evidence).hexdigest()
        sub_timed = _json_bytes(dict(
            sub_receipt,
            started_ms=sub_comp["started_ms"],
            finished_ms=sub_comp["finished_ms"],
            comparison_sha256=sub_digest,
            source_comparisons=[],
        ))
        _keep(sub_folder / f"GROUP-COMPARISON-{sub_digest}.json", sub_evidence)
        sub_timing_digest = hashlib.sha256(sub_timed).hexdigest()
        _keep(sub_folder / f"GROUP-TIMING-{sub_timing_digest}.json", sub_timed)

        if (_head(live), _head(carry), _head(sub_wt)) != (base, candidate, sub_candidate):
            raise Refused("The subset carry or live predecessor changed before recording the bisected group")
        latest_options = current_options(recorder)
        sub_args = {
            "piece_ids": sub_piece_ids,
            "sources": passing,
            "base_commit": base,
            "candidate_commit": sub_candidate,
            "comparison_sha256": sub_digest,
            "fallback_at_ms": fallback_at_ms,
        }
        recorded = recorder.group("pipeline.release_group_record", sub_args, latest_options["revision"])
        summary.update(
            mode="group",
            reused_existing=reused_existing,
            subset_folder=str(sub_folder),
            subset_wt=str(sub_wt),
            subset_candidate=sub_candidate,
            subset_tree=sub_tree,
            subset_comparison_sha256=sub_digest,
            needs_pr=not (type(sub_spec.get("pr")) is int and sub_spec["pr"] > 0),
        )
        _keep_bisect(folder, receipts, summary)
        if isinstance(recorded, dict):
            return dict(recorded, bisected=True, bisect=summary)
        return {"bisected": True, "bisect": summary, "recorded": recorded}

    solo = passing[0]
    solo_item = solo["number"]
    solo_piece = solo["piece_id"]
    solo_carry = solo["carry"]
    solo_comp = artifact["comparison"]
    solo_folder = work / f"{solo_item}-land"
    solo_receipt_path = artifact["probe_dir"] / "comparison.json"
    solo_state = recorder.path_state(solo_piece)
    solo_reading = (solo_state or {}).get("landing_path") or {}
    solo_obs = (solo_state or {}).get("observation")
    solo_evidence = {
        "base_commit": base,
        "carry_commit": solo_carry,
        "candidate_commit": solo_reading.get("candidate_commit") or solo_carry,
        "piece_id": solo_piece,
        "observation": solo_obs,
        "exit": 0,
        "started_ms": solo_comp["started_ms"],
        "finished_ms": solo_comp["finished_ms"],
        "status": "passed",
        "reason": None,
    }
    _atomic_write(solo_receipt_path, _json_bytes(solo_evidence))
    recorded_compare = None
    recorded_offer = None
    if (solo_obs is not None and solo_obs.get("approval") is not None
            and solo_reading.get("path") == "ordinary"
            and solo_reading.get("needs_checking_again") is False
            and (solo_reading.get("base_commit"), solo_reading.get("carry_commit")) == (base, solo_carry)):
        solo_spec_path = solo_folder / "SPEC.json"
        offer_ready = False
        if solo_spec_path.is_file():
            solo_spec = json.loads(solo_spec_path.read_text())
            if (solo_spec.get("items") != [solo_item] or solo_spec.get("piece") != solo_piece
                    or solo_spec.get("base") != base or solo_spec.get("source") != solo_carry):
                raise Refused(f"The single-item landing folder for item {solo_item} does not match the bisected carry")
            offer_ready = True
        recorded_compare = recorder.compare(
            solo_piece, solo_state, {"status": "passed", "reason": None}, solo_receipt_path
        )
        if offer_ready:
            argv = ["/usr/bin/python3", "-I", str(KIT / "land_detached.py"), str(solo_folder)]
            recorded_offer = recorder.offer(solo_piece, base, solo_carry, argv)
    summary.update(
        mode="single",
        solo_item=solo_item,
        solo_piece_id=solo_piece,
        solo_folder=str(solo_folder),
        solo_carry=solo_carry,
        solo_comparison=str(solo_receipt_path),
    )
    _keep_bisect(folder, receipts, summary)
    return {
        "bisected": True,
        "bisect": summary,
        "compare": recorded_compare,
        "offer": recorded_offer,
    }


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
    tree, group_archive = verify_carry(carry, candidate, base, sources)
    if "group_startup_archive" in spec and spec["group_startup_archive"] != group_archive:
        raise Refused("The group specification startup archive differs from the checked startup archive")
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
    if group_archive is not None:
        receipt["group_startup_archive"] = group_archive
    evidence = _json_bytes(receipt)
    digest = hashlib.sha256(evidence).hexdigest()
    timed = _json_bytes(dict(receipt, started_ms=comparison["started_ms"], finished_ms=comparison["finished_ms"],
                             comparison_sha256=digest, source_comparisons=timings or []))
    _atomic_write(receipts / "comparison.json", timed)
    if timings is not None:
        timing_digest = hashlib.sha256(timed).hexdigest()
        _keep(folder / f"GROUP-TIMING-{timing_digest}.json", timed)
    if comparison["status"] != "passed":
        if len(sources) == 2 and timings is not None:
            require_combined_pass(comparison, items, receipts / "comparison.json")
        return _bisect_failed_compare(
            settings, folder, receipts, spec, recorder, live, carry, base, candidate,
            sources, archives, fallback_at_ms, digest,
        )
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
    checked_inputs = subprocess.run(
        [sys.executable, "-I", str(KIT / "check_inputs.py"), str(folder)],
        capture_output=True, text=True,
    )
    if checked_inputs.returncode != 0:
        detail = (checked_inputs.stdout + checked_inputs.stderr).strip()
        raise Refused(detail or f"{folder.name}: folder inputs failed check_inputs.py")
    if _parse_pipeline_trailer(Path(spec["wt"]), folder / "MERGE-BODY.txt") != spec["items"]:
        raise Refused("MERGE-BODY.txt Pipeline trailer does not match SPEC items")
    if spec.get("piece") and (not isinstance(spec.get("review"), str) or not spec["review"].strip()):
        raise Refused('SPEC["review"] must be a non-empty string before offering')
    options = current_options(recorder)
    checked_group(folder, spec, options, require_message=False)
    if (_head(Path(settings["live"])), _head(Path(spec["wt"]))) != (spec["base"], spec["source"]):
        raise Refused("The selected carry or live predecessor changed")
    _require_group_pr(settings, spec)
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
    recover_args.add_argument("--after-checks", action="store_true",
                              help="verify a failed speed comparison and the dropped release's restored placements")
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
                result = clear_restored_gate(folder, spec, Recorder(settings), args.archive_ref, after_checks=args.after_checks)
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
