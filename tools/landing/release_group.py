from __future__ import annotations

"""Check an exact two-source ordinary carry before Core can propose it."""

import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys

KIT = Path(__file__).resolve().parent
sys.path.insert(0, str(KIT))
import config  # noqa: E402
import decisions  # noqa: E402
import github_commands  # noqa: E402
import migrate_record  # noqa: E402
import startup_archive_carry  # noqa: E402
from compare_ordinary import _head, _result  # noqa: E402
from landing_path_reading import Recorder, Refused, _json_bytes, _keep  # noqa: E402


def git(repository, *arguments):
    completed = subprocess.run(["git", "-C", str(repository), *arguments], capture_output=True, text=True)
    if completed.returncode:
        raise Refused("Git could not verify the ordinary group: " + completed.stderr.strip()[:400])
    return completed.stdout.strip()


def verify_carry(repository, candidate, base, sources):
    carries = [source["carry"] for source in sources]
    if len(carries) != 2 or carries[0] == carries[1] or any(source["base"] != base for source in sources):
        raise Refused("The two carries must be distinct and use this live predecessor")
    if git(repository, "rev-parse", candidate + "^@").splitlines() != carries:
        raise Refused("The group candidate must have both exact approved carries as its parents, in order")
    for carry in carries:
        git(repository, "merge-base", "--is-ancestor", base, carry)
    tree = git(repository, "merge-tree", "--write-tree", *carries)
    if tree != git(repository, "rev-parse", candidate + "^{tree}"):
        raise Refused("The group candidate changes the tree of the clean merge")
    return tree


def current_options(recorder):
    page = recorder.view("pipeline", {"workspace_id": recorder.settings["workspace"], "section": "now", "limit": 1})
    options = (page.get("facts") or {}).get("release_options")
    if not options:
        raise Refused("The board has no release option ready to check")
    return options


def group_folder(work, spec):
    piece_ids = spec["source_piece_ids"]
    items = spec["items"]
    if (spec["kind"] != "ordinary" or not isinstance(piece_ids, list) or len(piece_ids) != 2
            or any(not isinstance(piece, str) for piece in piece_ids) or piece_ids[0] == piece_ids[1]
            or not isinstance(items, list) or len(items) != 2
            or any(type(item) is not int or item < 1 for item in items) or items[0] == items[1]):
        raise Refused("A group specification names two independent ordinary pieces and their two ordered items")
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
    verify_carry(Path(spec["wt"]), spec["source"], spec["base"], group["sources"])
    return dict(offer, comparison_sha256=digest), comparison


def premerge_packet(folder, spec):
    saved = json.loads((folder / "GROUP-PREMERGE.json").read_text())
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
        verify_carry(Path(spec["wt"]), spec["source"], spec["base"], comparison["sources"])
    else:
        options = current_options(recorder)
        if ((options.get("merge_gate") or {}).get("message_id") != offer["message_id"]
                or checked_group(folder, spec, options, require_message=True) != (offer, comparison)):
            raise Refused("The verified merge lacks its exact admitted group offer")
    return offer, comparison


def run_suite(folder, receipts, carry, live):
    output = subprocess.run(("/bin/bash", str(KIT / "node_suite_check.sh"), str(carry), str(live),
                             str(receipts), str(folder / "SPEC.json")), stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    words = output.stdout.decode("utf-8", errors="replace")
    print(words, end="", flush=True)
    return _result(output.returncode, words), hashlib.sha256(output.stdout).hexdigest()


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
    result, _ = run_suite(folder, receipts, carry, live)
    if result["status"] != "passed" or (_head(live), _head(carry)) != (spec["base"], spec["source"]):
        raise Refused("The combined Node comparison must pass on the same candidate and live predecessor")
    if authority() != before:
        raise Refused("The selected group changed during the landing comparison")
    return 0


def compare(folder, receipts, fallback_at_ms):
    settings = config.load()
    recorder = Recorder(settings)
    spec = json.loads((folder / "SPEC.json").read_text())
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
        raise Refused("Both sources need their exact current Audit and ordinary comparison evidence")
    tree = verify_carry(carry, candidate, base, sources)
    if spec["tree"] != tree:
        raise Refused("The group specification names a different tree")
    archives = source_archives(folder.parent, carry, base, sources)
    comparison, node_digest = run_suite(folder, receipts, carry, live)
    if comparison["status"] != "passed" or (_head(live), _head(carry)) != (base, candidate):
        raise Refused("The combined Node comparison must pass on the same candidate and live predecessor")
    receipt = {"base_commit": base, "candidate_commit": candidate, "tree": tree, "sources": sources,
               "node_output_sha256": node_digest, **comparison}
    if archives:
        receipt["startup_archives"] = archives
    evidence = _json_bytes(receipt)
    digest = hashlib.sha256(evidence).hexdigest()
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
    args = parser.parse_args()
    try:
        folder = args.folder.resolve()
        if args.verb == "recover-restored":
            sys.path.insert(0, str(KIT.parent))
            from lane_lock import landing_lock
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
        result = (compare(folder, args.receipts.resolve(), args.fallback_at_ms) if args.verb == "compare"
                  else offer(folder))
        print(json.dumps(result))
    except (Refused, OSError, KeyError, ValueError, subprocess.SubprocessError, github_commands.CommandFailed) as error:
        print(str(error), file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
