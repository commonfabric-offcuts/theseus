from __future__ import annotations

"""Freeze authenticated early Checks and rebuild their candidate at Dev's current ref."""

import ast
import base64
from datetime import datetime
import hashlib
import io
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
import zipfile


DEV = "release/first-01"
EARLY = "release/first-01-lookahead"
APPROVAL_AUDIENCE = "theseus-dev-approvals"
SHA = re.compile(r"[0-9a-f]{40}")
CHECK_INPUTS = (".github/workflows/checks.yml", ".github/check-baseline.json",
                ".github/check-weights.json")
PROTECTED_INPUTS = (".github/workflows/verdict.yml", ".github/workflows/dev-lookahead-verdict.yml",
                    ".github/scripts/dev_lookahead_record.py", "tools/authenticate_forward.py", "tools/ci_known_reds.py")


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def protected_inputs():
    checkout = Path(__file__).resolve().parents[2]
    return {path: hashlib.sha256((checkout / path).read_bytes()).hexdigest() for path in PROTECTED_INPUTS}


def oid(value):
    require(isinstance(value, str) and SHA.fullmatch(value), "Missing exact Git object")
    return value


def git(repo, *args):
    return subprocess.check_output(["git", "-C", str(repo), *args], stderr=subprocess.PIPE)


def lookup(repo, expression):
    return oid(git(repo, "rev-parse", "--verify", expression).decode("ascii").strip())


def schema(repo, commit):
    syntax = ast.parse(git(repo, "show", commit + ":aim_next/store.py").decode("utf-8"))
    values = [node.value.value for node in syntax.body if isinstance(node, ast.Assign) and
              isinstance(node.value, ast.Constant) and
              any(isinstance(target, ast.Name) and target.id == "SCHEMA_VERSION" for target in node.targets)]
    require(len(values) == 1 and isinstance(values[0], str) and values[0].isdigit(),
            "The Dev predecessor has no literal schema")
    return values[0]


def pipeline_items(values):
    numbers = [] if not values.strip() else [part.strip() for part in values.split(",")]
    require(all(re.fullmatch(r"[1-9][0-9]*", number) for number in numbers),
            "Malformed Pipeline trailer")
    return set(map(int, numbers))


def proposed_merge(repo, proposal, predecessor, head, tree):
    require(isinstance(proposal, dict) and set(proposal) == {"commit", "object"} and
            isinstance(proposal["object"], str) and 0 < len(proposal["object"]) <= 21848,
            "Missing bounded proposed merge")
    raw = base64.b64decode(proposal["object"], validate=True)
    require(0 < len(raw) <= 16384, "Missing bounded proposed merge")
    commit = oid(proposal["commit"])
    actual = subprocess.check_output(
        ["git", "-C", str(repo), "hash-object", "-t", "commit", "-w", "--stdin"], input=raw)
    require(actual.decode("ascii").strip() == commit, "The proposed merge object does not match its Git ID")
    parents = git(repo, "rev-list", "--parents", "-n", "1", commit).decode("ascii").split()
    require(parents == [commit, predecessor, head] and lookup(repo, commit + "^{tree}") == tree,
            "The proposed merge does not bind the tested predecessor, source and tree")
    return commit


def source_items(repo, current, head, proposal, sources, merge_items, started_ms):
    require(isinstance(sources, list) and 0 < len(sources) <= 64, "Missing source approval references")
    pieces, items = set(), set()
    for entry in sources:
        require(set(entry) == {"piece_id", "items", "freeze", "approval"} and
                isinstance(entry["piece_id"], str) and entry["piece_id"] not in pieces,
                "Invalid or repeated source piece")
        pieces.add(entry["piece_id"])
        numbers, freeze, approval = entry["items"], entry["freeze"], entry["approval"]
        require(isinstance(numbers, list) and numbers and all(type(n) is int and n > 0 for n in numbers)
                and len(numbers) == len(set(numbers)) and not items.intersection(numbers),
                "Invalid or repeated source items")
        items.update(numbers)
        frozen_head, frozen_base = oid(freeze["head_commit"]), oid(freeze["base_commit"])
        require(freeze["judged"] is True and type(freeze["at_ms"]) is int and
                type(approval["seq"]) is int and approval["seq"] > 0 and
                type(approval["at_ms"]) is int and 0 < freeze["at_ms"] <= approval["at_ms"] <= started_ms,
                "A source was not approved after freeze and before the run began")
        git(repo, "merge-base", "--is-ancestor", frozen_head, head)
        git(repo, "merge-base", "--is-ancestor", frozen_base, current)
        git(repo, "merge-base", "--is-ancestor", frozen_base, frozen_head)
        paths = git(repo, "diff", "--name-only", "--no-renames", "-z", frozen_base, frozen_head)
        require(sorted(freeze["files"]) == sorted(paths.decode("utf-8").strip("\0").split("\0")),
                "A frozen source names different changed paths")
    format_arg = "--format=%(trailers:key=Pipeline,valueonly,separator=%x2c)"
    proposal_items = pipeline_items(git(repo, "show", "-s", format_arg, proposal).decode("utf-8"))
    require(type(merge_items) is list and all(type(n) is int for n in merge_items)
            and merge_items == sorted(proposal_items), "The proposed merge names different Pipeline items")
    trailers = git(repo, "log", format_arg, current + ".." + proposal)
    named = set()
    for line in trailers.decode("utf-8").splitlines():
        named.update(pipeline_items(line))
    require(items == named, "The Git source range names different Pipeline items")


def record(repo, authenticated, freeze_input, history_bytes, validation_bytes):
    producer, merge = authenticated["producer"], authenticated["merge"]
    comparison = authenticated["base_comparison"]
    at_run, current = comparison["at_run"], comparison["current"]
    pr = producer["pull_request"]
    head, tested, live = oid(producer["head_sha"]), oid(merge["first_parent"]), oid(current["sha"])
    require(producer["event"] == "pull_request" and pr["base_ref"] == current["ref"] == EARLY and
            pr["head_sha"] == current["head_sha"] == merge["second_parent"] == head and
            pr["number"] == current["number"] and at_run["sha"] == tested,
            "Dev evidence does not bind the same producer, pull request and tested base")
    git(repo, "merge-base", "--is-ancestor", tested, live)
    base_tree = lookup(repo, live + "^{tree}")
    require(base_tree == lookup(repo, tested + "^{tree}") == at_run["tree"] == current["tree"],
            "The Dev predecessor tree changed")
    tree = oid(git(repo, "merge-tree", "--write-tree", live, head).decode("ascii").strip())
    require(tree == merge["tree"] == merge["rebuilt"] == lookup(repo, oid(merge["fetched"]) + "^{tree}")
            == lookup(repo, head + "^{tree}"), "The tested candidate tree changed")
    frozen = freeze_input["facts"]
    proposal = proposed_merge(repo, freeze_input["proposal"], tested, head, tree)
    sources = frozen["sources"]
    started = datetime.fromisoformat(producer["started_at"].replace("Z", "+00:00"))
    require(started.utcoffset() is not None, "The authenticated producer has no exact start time")
    merge_items = frozen["merge_items"]
    source_items(repo, tested, head, proposal, sources, merge_items, int(started.timestamp() * 1000))
    change = git(repo, "diff", "--raw", "--no-renames", "--no-abbrev",
                 "--no-ext-diff", "--no-textconv", "-z", live, head)
    facts = {"version": 2, "branch": DEV, "candidate_tree": tree, "source_head": head,
             "predecessor": {"tree": base_tree, "schema": schema(repo, live)},
             "sources": sources, "merge_items": merge_items, "changes_sha256": hashlib.sha256(change).hexdigest(),
             "check_inputs": {label: {path: lookup(repo, sha + ":" + path) for path in CHECK_INPUTS}
                              for label, sha in (("predecessor", live), ("candidate", head))}}
    require(facts == frozen, "The Dev predecessor, candidate, approval references or check inputs changed")
    controls, decision = json.loads(history_bytes), json.loads(validation_bytes)
    require(controls["base_ref"] == EARLY and decision["passed"] is True,
            "The authenticated producer comparison did not pass for Dev")
    return {"current_base": live, "source_head": head, "tested_base": tested, "facts": facts,
            "proposal_commit": proposal,
            "comparison": {"known_runs_sha256": hashlib.sha256(history_bytes).hexdigest(),
                           "validation_sha256": hashlib.sha256(validation_bytes).hexdigest()}}


def refresh(repo, early, current, head):
    current, head = oid(current), oid(head)
    facts = early["facts"]
    require(facts["branch"] == DEV and early["source_head"] == facts["source_head"] == head,
            "The Dev pull request source changed")
    require(facts["predecessor"] == {"tree": lookup(repo, current + "^{tree}"), "schema": schema(repo, current)},
            "The Dev predecessor tree or schema changed")
    rebuilt = oid(git(repo, "merge-tree", "--write-tree", current, head).decode("ascii").strip())
    require(rebuilt == facts["candidate_tree"] == lookup(repo, head + "^{tree}"),
            "The Dev candidate tree changed")
    change = git(repo, "diff", "--raw", "--no-renames", "--no-abbrev",
                 "--no-ext-diff", "--no-textconv", "-z", current, head)
    require(hashlib.sha256(change).hexdigest() == facts["changes_sha256"], "The effective change set changed")
    for label, sha in (("predecessor", current), ("candidate", head)):
        require({path: lookup(repo, sha + ":" + path) for path in CHECK_INPUTS} == facts["check_inputs"][label],
                "The Dev check inputs changed")
    return dict(early, current_base=current)


def api(path):
    repository = os.environ["GITHUB_REPOSITORY"]
    return subprocess.check_output(["gh", "api", "repos/" + repository + path], stderr=subprocess.PIPE)


def read_document(path):
    return json.loads(api(path))


def number(value):
    require(isinstance(value, str) and re.fullmatch(r"[1-9][0-9]*", value), "Expected a numeric GitHub ID")
    return int(value)


class RefuseRedirect(HTTPRedirectHandler):
    def redirect_request(self, request, response, code, message, headers, new_url):
        return None


def read_https_json(url, token, payload=None):
    target = urlsplit(url)
    require(target.scheme == "https" and target.hostname and not target.username
            and not target.password and not target.fragment, "The approval read requires a configured HTTPS endpoint")
    headers = {"Authorization": "Bearer " + token, "Accept": "application/json", "Cache-Control": "no-store"}
    data = None
    if payload is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(payload).encode("utf-8")
    with build_opener(RefuseRedirect()).open(Request(url, data=data, headers=headers), timeout=10) as response:
        content = response.read(262145)
    require(len(content) <= 262144, "The approval authority returned an oversized answer")
    return json.loads(content)


def verify_current_approvals(proof):
    authority = os.environ.get("THESEUS_DEV_APPROVAL_URL")
    instance = os.environ.get("THESEUS_DEV_APPROVAL_INSTANCE")
    require(authority and instance, "The protected Dev approval authority is not configured")
    frozen = proof["dev_lookahead"]
    sources = frozen["facts"]["sources"]
    query = {"instance_id": instance, "workspace_id": "first-steps", "landing_pr": frozen["landing_pr"],
             "run_id": proof["controller"]["run_id"], "run_attempt": proof["controller"]["run_attempt"],
             "nonce": secrets.token_hex(16),
             "piece_ids": [source["piece_id"] for source in sources]}
    token_url = os.environ["ACTIONS_ID_TOKEN_REQUEST_URL"]
    separator = "&" if "?" in token_url else "?"
    token = read_https_json(token_url + separator + urlencode({"audience": APPROVAL_AUDIENCE}),
                            os.environ["ACTIONS_ID_TOKEN_REQUEST_TOKEN"])["value"]
    require(isinstance(token, str) and token, "GitHub returned no approval-read identity")
    answer = read_https_json(authority, token, query)
    require(isinstance(answer, dict) and answer.get("binding") == query and
            type(answer.get("pipeline_revision")) is int and answer["pipeline_revision"] > 0,
            "The current approval answer does not bind this Dev publication")
    require(answer.get("sources") == sources, "The current Dev source approvals differ from the protected freeze")
    return answer["pipeline_revision"]


def prepare_current(root):
    repository = os.environ["GITHUB_REPOSITORY"]
    default = read_document("")["default_branch"]
    default_ref = "refs/heads/" + default
    require(os.environ["GITHUB_REF"] == default_ref, "Dev Verdict runs only on the default branch")
    freeze_run = number(os.environ["FREEZE_RUN"])
    artifact_id = number(os.environ["FREEZE_ARTIFACT"])
    pull_number = number(os.environ["DEV_PULL"])
    controller = read_document("/actions/runs/%d" % freeze_run)
    require(controller["id"] == freeze_run and controller["head_branch"] == default and
            controller["repository"]["full_name"] == repository and controller["name"] == "Verdict" and
            controller["path"] == ".github/workflows/verdict.yml" and controller["event"] == "workflow_dispatch" and
            controller["status"] == "completed" and controller["conclusion"] == "success",
            "The early evidence needs a successful protected freeze run")
    artifact = read_document("/actions/artifacts/%d" % artifact_id)
    require(artifact["id"] == artifact_id and artifact["expired"] is False and
            artifact["workflow_run"]["id"] == freeze_run and
            artifact["workflow_run"]["head_sha"] == controller["head_sha"] and
            type(artifact["size_in_bytes"]) is int and 0 < artifact["size_in_bytes"] <= 8 * 1024 * 1024,
            "The selected artifact does not belong to the protected freeze")
    data = api("/actions/artifacts/%d/zip" % artifact_id)
    require(artifact["digest"] == "sha256:" + hashlib.sha256(data).hexdigest(),
            "The protected freeze archive digest changed")
    names = ("producer.json", "check-run.json", "history/known-runs.json", "validation.json")
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        for name in names:
            require(archive.namelist().count(name) == 1 and archive.getinfo(name).file_size <= 8 * 1024 * 1024,
                    "The protected freeze archive lacks bounded unique evidence")
        proof, check, history, validation = (archive.read(name) for name in names)
    saved, old_check = json.loads(proof), json.loads(check)
    frozen, producer, signature = saved["dev_lookahead"], saved["producer"], saved["controller"]
    run = number(producer["run_id"])
    attempt = number(producer["run_attempt"])
    require(signature["run_id"] == str(freeze_run) and signature["run_attempt"] == str(controller["run_attempt"]) and
            signature["workflow_sha"] == controller["head_sha"] and signature["repository"] == repository and
            signature["workflow_ref"] == repository + "/.github/workflows/verdict.yml@" + default_ref and
            artifact["name"] == "verdict-%d-%d-c%d" % (run, attempt, controller["run_attempt"]) and
            old_check["name"] == "Verdict for " + EARLY and old_check["conclusion"] == "success" and
            old_check["head_sha"] == frozen["source_head"] == producer["head_sha"] and
            old_check["external_id"] == "%d-%d" % (run, attempt) and producer["pull_request"]["base_ref"] == EARLY,
            "The freeze and successful producer decision do not bind")
    require(frozen["comparison"] == {"known_runs_sha256": hashlib.sha256(history).hexdigest(),
                                     "validation_sha256": hashlib.sha256(validation).hexdigest()},
            "The protected comparison inputs changed")
    require(frozen["controller_inputs"] == protected_inputs(),
            "The protected controller inputs changed since the early comparison")
    pr = read_document("/pulls/%d" % pull_number)
    live = oid(read_document("/git/ref/heads/" + DEV)["object"]["sha"])
    require(pr["number"] == pull_number and pr["state"] == "open" and pr["base"]["ref"] == DEV and
            pr["base"]["sha"] == live and pr["base"]["repo"]["full_name"] == repository and
            pr["head"]["repo"]["full_name"] == repository and pr["head"]["sha"] == frozen["source_head"],
            "The landing PR is no longer bound to this Dev predecessor and source")
    head = oid(pr["head"]["sha"])
    checkout = root / "candidate"
    checkout.mkdir()
    git(checkout, "init", "-q")
    git(checkout, "remote", "add", "origin", os.environ["GITHUB_SERVER_URL"] + "/" + repository)
    git(checkout, "fetch", "-q", "--no-tags", "origin", "refs/heads/" + DEV)
    require(lookup(checkout, "FETCH_HEAD") == live, "The Dev branch moved during refresh")
    git(checkout, "fetch", "-q", "--no-tags", "origin", "refs/pull/%d/head" % pull_number)
    require(lookup(checkout, "FETCH_HEAD") == head, "The landing source moved during refresh")
    saved["dev_lookahead"] = refresh(checkout, frozen, live, head)
    saved["dev_lookahead"]["freeze"] = {"run": freeze_run, "attempt": controller["run_attempt"],
                                        "artifact": artifact_id, "sha256": hashlib.sha256(data).hexdigest()}
    saved["dev_lookahead"]["landing_pr"] = {"number": pull_number, "head": head, "base": live, "ref": DEV}
    saved["freeze_controller"] = signature
    controller_url = os.environ["GITHUB_SERVER_URL"] + "/" + repository + "/actions/runs/" + os.environ["GITHUB_RUN_ID"]
    saved["controller"] = {"run_id": os.environ["GITHUB_RUN_ID"], "run_attempt": os.environ["GITHUB_RUN_ATTEMPT"],
                           "workflow_sha": os.environ["GITHUB_WORKFLOW_SHA"], "workflow_ref": os.environ["GITHUB_WORKFLOW_REF"],
                           "repository": repository, "url": controller_url}
    summary = ("Dev PR #%d, actual predecessor %s, tested predecessor %s.\n"
               "Source %s, rebuilt tree %s. Early Checks run %d attempt %d, protected freeze %d.\n"
               "The protected freeze retains the original comparison inputs.") % (
                   pull_number, live, frozen["tested_base"], head, frozen["facts"]["candidate_tree"], run, attempt, freeze_run)
    current_check = dict(old_check, name="Verdict for " + DEV, details_url=controller_url,
                         output={"title": "Dev tree matches protected early evidence", "summary": summary})
    output = root / "proof"
    (output / "history").mkdir(parents=True)
    (output / "producer.json").write_text(json.dumps(saved))
    (output / "check-run.json").write_text(json.dumps(current_check))
    (output / "history/known-runs.json").write_bytes(history)
    (output / "validation.json").write_bytes(validation)
    with open(os.environ["GITHUB_OUTPUT"], "a") as target:
        target.write("producer=%d-%d\n" % (run, attempt))


def publish(root):
    repo = os.environ["GITHUB_REPOSITORY"]
    proof = json.loads((root / "producer.json").read_bytes())
    controller = proof["controller"]
    binding = proof["dev_lookahead"]["landing_pr"]
    check = json.loads((root / "check-run.json").read_bytes())
    if (controller["run_id"] != os.environ["GITHUB_RUN_ID"]
            or controller["run_attempt"] != os.environ["GITHUB_RUN_ATTEMPT"]
            or controller["workflow_sha"] != os.environ["GITHUB_WORKFLOW_SHA"]
            or check["details_url"] != controller["url"]):
        raise SystemExit("Refresh the Dev proof in this workflow attempt before publishing")
    if binding["ref"] != DEV or check["name"] != "Verdict for " + DEV:
        raise SystemExit("The prepared check is outside Dev")
    pr = read_document("/pulls/%d" % binding["number"])
    tip = read_document("/git/ref/heads/" + DEV)["object"]["sha"]
    if (pr["state"] != "open" or pr["head"]["repo"]["full_name"] != repo
            or pr["base"]["repo"]["full_name"] != repo or pr["base"]["ref"] != binding["ref"]
            or pr["base"]["sha"] != tip or tip != binding["base"]
            or pr["head"]["sha"] != binding["head"] or check["head_sha"] != binding["head"]):
        raise SystemExit("The exact Dev source or predecessor moved during publication")
    query = urlencode({"check_name": check["name"], "filter": "all", "per_page": 100})
    existing = read_document("/commits/%s/check-runs?%s" % (binding["head"], query))["check_runs"]
    own = [row for row in existing if row["details_url"] == controller["url"]
           and row["external_id"] == check["external_id"] and row["name"] == check["name"]
           and row["head_sha"] == binding["head"] and row["app"]["id"] == 5763648
           and row["app"]["slug"] == "theseus-verdict"]
    endpoint = "/check-runs"
    method = "POST"
    if own:
        endpoint += "/%d" % max(row["id"] for row in own)
        method = "PATCH"
        check.pop("head_sha")
    revision = verify_current_approvals(proof)
    check["output"]["summary"] += "\nCurrent Dev approval revision: %d." % revision
    token_env = dict(os.environ, GH_TOKEN=os.environ["VERDICT_TOKEN"])
    subprocess.run(["gh", "api", "-X", method, "repos/" + repo + endpoint, "--input", "-"],
                   input=json.dumps(check), text=True, env=token_env, check=True)


def main():
    root = Path(sys.argv[1])
    if len(sys.argv) == 3 and sys.argv[2] == "--publish":
        publish(root)
        return 0
    if len(sys.argv) == 3 and sys.argv[2] == "--refresh":
        prepare_current(root)
        return 0
    try:
        path = root / "producer.json"
        authenticated = json.loads(path.read_bytes())
        frozen = json.loads(os.environ["LOOKAHEAD_FREEZE"])
        authenticated["dev_lookahead"] = record(
            root / "candidate", authenticated, frozen,
            (root / "history/known-runs.json").read_bytes(), (root / "validation.json").read_bytes())
        authenticated["dev_lookahead"]["controller_inputs"] = protected_inputs()
        path.write_text(json.dumps(authenticated, indent=1))
    except (OSError, ValueError, TypeError, KeyError, SyntaxError, subprocess.CalledProcessError) as error:
        with (root / "refusals").open("a") as output:
            output.write("Dev lookahead evidence refused (" + type(error).__name__ + ")\n")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
