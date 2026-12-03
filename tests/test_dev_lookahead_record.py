from __future__ import annotations

import base64
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import zipfile

SCRIPT = Path(__file__).resolve().parents[1] / ".github/scripts/dev_lookahead_record.py"
MODULE = importlib.util.spec_from_file_location("dev_lookahead_record", SCRIPT)
lookahead = importlib.util.module_from_spec(MODULE)
MODULE.loader.exec_module(lookahead)


class DevLookaheadRecordCase(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.repo = Path(directory.name)
        self.git("init", "-q")
        self.git("config", "user.name", "Fixture")
        self.git("config", "user.email", "fixture@example.test")
        self.write("aim_next/store.py", 'SCHEMA_VERSION = "84"\n')
        for path in lookahead.CHECK_INPUTS:
            self.write(path, "check input\n")
        self.base = self.commit("Predecessor")
        self.base_tree = self.git("rev-parse", self.base + "^{tree}")
        self.write("aim_next/migrations.py", "# Approved step\n")
        self.head = self.commit("Candidate")
        self.tree = self.git("rev-parse", self.head + "^{tree}")
        self.merge = self.git("commit-tree", self.tree, "-p", self.base, "-p", self.head, "-m", "Tested merge")
        self.proposal = self.git("commit-tree", self.tree, "-p", self.base, "-p", self.head, "-m",
                                 "Proposed landing\n\nPipeline: 17")
        pr = {"number": 19, "base_ref": lookahead.EARLY, "head_sha": self.head}
        self.authenticated = {
            "producer": {"event": "pull_request", "pull_request": pr, "head_sha": self.head,
                         "started_at": "2026-12-02T19:00:00Z"},
            "merge": {"first_parent": self.base, "second_parent": self.head, "tree": self.tree,
                      "rebuilt": self.tree, "fetched": self.merge},
            "base_comparison": {"at_run": {"sha": self.base, "tree": self.base_tree},
                                "current": {"sha": self.base, "tree": self.base_tree, "ref": lookahead.EARLY,
                                            "head_sha": self.head, "number": 19}},
        }
        change = lookahead.git(self.repo, "diff", "--raw", "--no-renames", "--no-abbrev",
                              "--no-ext-diff", "--no-textconv", "-z", self.base, self.head)
        self.frozen = {
            "version": 2, "branch": lookahead.DEV, "candidate_tree": self.tree, "source_head": self.head,
            "merge_items": [17],
            "predecessor": {"tree": self.base_tree, "schema": "84"},
            "sources": [{"piece_id": "p-fixture", "items": [17],
                         "freeze": {"at_ms": 12, "judged": True, "head_commit": self.head,
                                    "base_commit": self.base, "files": ["aim_next/migrations.py"]},
                         "approval": {"seq": 104, "at_ms": 13}}],
            "changes_sha256": hashlib.sha256(change).hexdigest(),
            "check_inputs": {label: {path: self.git("rev-parse", sha + ":" + path)
                                     for path in lookahead.CHECK_INPUTS}
                             for label, sha in (("predecessor", self.base), ("candidate", self.head))},
        }
        self.history = json.dumps({"base_ref": lookahead.EARLY, "runs": [{"id": 110}]}).encode()

    def git(self, *arguments):
        return lookahead.git(self.repo, *arguments).decode("ascii").strip()

    def write(self, path, words):
        file = self.repo / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(words)

    def commit(self, message):
        self.git("add", ".")
        self.git("commit", "-qm", message)
        return self.git("rev-parse", "HEAD")

    def record(self):
        raw = lookahead.git(self.repo, "cat-file", "commit", self.proposal)
        freeze_input = {"facts": self.frozen, "proposal": {
            "commit": self.proposal, "object": base64.b64encode(raw).decode("ascii")}}
        return lookahead.record(self.repo, self.authenticated, freeze_input, self.history, b'{"passed":true}')

    def test_requires_the_same_proposed_merge_items_as_the_local_freeze(self):
        self.assertEqual(self.record()["proposal_commit"], self.proposal)
        self.frozen["merge_items"] = [18]
        with self.assertRaisesRegex(ValueError, "proposed merge names different Pipeline items"):
            self.record()

    def test_the_same_tree_allows_a_new_predecessor_commit_at_refresh(self):
        new_base = self.git("commit-tree", self.base_tree, "-p", self.base, "-m", "Identical tree")
        proof = lookahead.refresh(self.repo, self.record(), new_base, self.head)
        self.assertEqual(proof["tested_base"], self.base)
        self.assertEqual(proof["current_base"], new_base)
        self.assertEqual(proof["facts"], self.frozen)
        self.assertEqual(proof["comparison"]["known_runs_sha256"], hashlib.sha256(self.history).hexdigest())

    def test_a_changed_predecessor_tree_refuses(self):
        early = self.record()
        self.git("checkout", "--quiet", self.base)
        self.write("aim_next/migrations.py", "# Approved step\n")
        changed = self.commit("Changed predecessor")
        self.assertEqual(self.git("merge-tree", "--write-tree", changed, self.head), self.tree)
        with self.assertRaisesRegex(ValueError, "predecessor tree or schema changed"):
            lookahead.refresh(self.repo, early, changed, self.head)

    def test_changed_item_and_comparison_inputs_refuse(self):
        self.frozen["sources"][0]["items"] = [18]
        with self.assertRaisesRegex(ValueError, "different Pipeline items"):
            self.record()
        self.frozen["sources"][0]["items"] = [17]
        self.frozen["check_inputs"]["candidate"][lookahead.CHECK_INPUTS[0]] = "0" * 40
        with self.assertRaisesRegex(ValueError, "check inputs changed"):
            self.record()

    def test_production_refuses_even_if_the_trees_are_identical(self):
        self.authenticated["producer"]["pull_request"]["base_ref"] = "release/live73"
        self.authenticated["base_comparison"]["current"]["ref"] = "release/live73"
        with self.assertRaisesRegex(ValueError, "Dev evidence does not bind"):
            self.record()

    def test_an_approval_after_the_producer_started_refuses(self):
        self.frozen["sources"][0]["approval"]["at_ms"] = 2_000_000_000_000
        with self.assertRaisesRegex(ValueError, "before the run began"):
            self.record()

    def test_refresh_prepares_a_dev_check_from_the_authenticated_early_archive(self):
        repository = "owner/project"
        default = "codex/default"
        early_workflow = repository + "/.github/workflows/verdict.yml@refs/heads/" + default
        validation = b'{"passed":true}'
        proof = dict(self.authenticated, dev_lookahead=self.record(),
                     controller={"run_id": "200", "run_attempt": "1", "workflow_sha": self.base,
                                 "workflow_ref": early_workflow, "repository": repository})
        proof["dev_lookahead"]["controller_inputs"] = lookahead.protected_inputs()
        proof["producer"].update(run_id="101", run_attempt="1")
        check = {"name": "Verdict for " + lookahead.EARLY, "head_sha": self.head,
                 "conclusion": "success", "status": "completed", "external_id": "101-1"}
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w") as archive:
            archive.writestr("producer.json", json.dumps(proof))
            archive.writestr("check-run.json", json.dumps(check))
            archive.writestr("history/known-runs.json", self.history)
            archive.writestr("validation.json", validation)
        original_bytes = buffer.getvalue()
        current = self.git("commit-tree", self.base_tree, "-p", self.base, "-m", "Deployed predecessor")
        self.git("update-ref", "refs/heads/" + lookahead.DEV, current)
        self.git("update-ref", "refs/pull/33/head", self.head)
        paths = {
            "": {"default_branch": default},
            "/actions/runs/200": {"id": 200, "head_branch": default, "repository": {"full_name": repository},
                                 "head_sha": self.base, "name": "Verdict", "path": ".github/workflows/verdict.yml",
                                 "event": "workflow_dispatch", "status": "completed",
                                 "conclusion": "success", "run_attempt": 1},
            "/actions/artifacts/201": {"id": 201, "expired": False, "workflow_run": {"id": 200, "head_sha": self.base},
                                       "size_in_bytes": len(original_bytes), "name": "verdict-101-1-c1",
                                       "digest": "sha256:" + hashlib.sha256(original_bytes).hexdigest()},
            "/git/ref/heads/" + lookahead.DEV: {"object": {"sha": current}},
            "/pulls/33": {"number": 33, "state": "open",
                          "head": {"sha": self.head, "repo": {"full_name": repository}},
                          "base": {"sha": current, "ref": lookahead.DEV, "repo": {"full_name": repository}}},
        }
        def api(path):
            return original_bytes if path == "/actions/artifacts/201/zip" else json.dumps(paths[path]).encode()

        git = lookahead.git
        def local_git(repo, *args):
            if args[:3] == ("remote", "add", "origin"):
                args = (*args[:3], str(self.repo))
            return git(repo, *args)

        run = self.repo / "refresh"
        run.mkdir()
        with patch.object(lookahead, "api", api), patch.object(lookahead, "git", local_git), patch.dict(
                os.environ, {"GITHUB_REPOSITORY": repository, "GITHUB_REF": "refs/heads/" + default,
                             "FREEZE_RUN": "200", "FREEZE_ARTIFACT": "201", "DEV_PULL": "33",
                             "GITHUB_SERVER_URL": "https://github.com", "GITHUB_RUN_ID": "210",
                             "GITHUB_RUN_ATTEMPT": "1", "GITHUB_WORKFLOW_SHA": self.base,
                             "GITHUB_WORKFLOW_REF": repository + "/.github/workflows/dev-lookahead-verdict.yml@refs/heads/" + default,
                             "GITHUB_OUTPUT": str(run / "output")}):
            with patch.object(lookahead, "protected_inputs", return_value={}):
                with self.assertRaisesRegex(ValueError, "controller inputs changed"):
                    lookahead.prepare_current(run)
            lookahead.prepare_current(run)
        current_check = json.loads((run / "proof/check-run.json").read_bytes())
        self.assertEqual(current_check["name"], "Verdict for " + lookahead.DEV)
        self.assertEqual(current_check["external_id"], "101-1")
        signed = json.loads((run / "proof/producer.json").read_bytes())
        self.assertEqual(signed["controller"]["run_id"], "210")
        self.assertEqual(signed["dev_lookahead"]["current_base"], current)
        self.assertEqual(signed["dev_lookahead"]["landing_pr"]["number"], 33)

    def test_publisher_refuses_stale_proof_and_updates_only_its_own_check(self):
        repository = "owner/project"
        url = "https://github.com/owner/project/actions/runs/210"
        environment = {"GITHUB_REPOSITORY": repository, "GITHUB_RUN_ID": "210", "GITHUB_RUN_ATTEMPT": "2",
                       "GITHUB_WORKFLOW_SHA": self.base, "VERDICT_TOKEN": "fixture token",
                       "THESEUS_DEV_APPROVAL_URL": "https://authority.example.test/current",
                       "THESEUS_DEV_APPROVAL_INSTANCE": "dev-fixture",
                       "ACTIONS_ID_TOKEN_REQUEST_URL": "https://github.example.test/token",
                       "ACTIONS_ID_TOKEN_REQUEST_TOKEN": "fixture request token"}
        controller = {"run_id": "210", "run_attempt": "1", "workflow_sha": self.base, "url": url}
        binding = {"number": 33, "head": self.head, "base": self.base, "ref": lookahead.DEV}
        proof = {"controller": controller, "dev_lookahead": {"landing_pr": binding, "facts": self.frozen}}
        check = {"name": "Verdict for " + lookahead.DEV, "head_sha": self.head, "conclusion": "success",
                 "details_url": url, "external_id": "101-1", "output": {"summary": "Prepared evidence"}}
        identity = {"full_name": repository}
        pr = {"state": "open", "base": {"sha": self.base, "ref": lookahead.DEV, "repo": identity},
              "head": {"sha": self.head, "repo": identity}}
        own = dict(check, id=71, app={"id": 5763648, "slug": "theseus-verdict"})
        foreign = dict(check, id=72, app={"id": 8, "slug": "another-app"})

        def file_bytes(path):
            return json.dumps(proof if path.name == "producer.json" else check).encode()

        def read(route):
            if "/pulls/" in route:
                return pr
            if "/git/ref/" in route:
                return {"object": {"sha": self.base}}
            return {"check_runs": [foreign, own]}

        source = self.frozen["sources"][0]
        replaced = dict(source, approval={"seq": 105, "at_ms": 14})
        observed = [replaced]

        def authority(url, token, query=None):
            if query is None:
                self.assertEqual(url, "https://github.example.test/token?audience=theseus-dev-approvals")
                self.assertEqual(token, "fixture request token")
                return {"value": "fixture OIDC identity"}
            self.assertEqual(url, environment["THESEUS_DEV_APPROVAL_URL"])
            self.assertEqual(token, "fixture OIDC identity")
            self.assertRegex(query["nonce"], r"^[0-9a-f]{32}$")
            self.assertEqual({key: value for key, value in query.items() if key != "nonce"},
                             {"instance_id": "dev-fixture", "workspace_id": "first-steps",
                              "landing_pr": binding, "run_id": "210", "run_attempt": "2",
                              "piece_ids": ["p-fixture"]})
            return {"binding": query, "pipeline_revision": 71, "sources": observed}

        with patch.dict(os.environ, environment), patch.object(Path, "read_bytes", file_bytes), patch.object(
                lookahead, "read_document", side_effect=read), patch.object(
                lookahead, "read_https_json", side_effect=authority), patch.object(subprocess, "run") as write:
            with self.assertRaisesRegex(SystemExit, "workflow attempt before publishing"):
                lookahead.publish(self.repo)
            write.assert_not_called()
            controller["run_attempt"] = "2"
            with self.assertRaisesRegex(ValueError, "approvals differ"):
                lookahead.publish(self.repo)
            write.assert_not_called()
            with patch.dict(os.environ, {"THESEUS_DEV_APPROVAL_URL": ""}):
                with self.assertRaisesRegex(ValueError, "authority is not configured"):
                    lookahead.publish(self.repo)
            write.assert_not_called()
            observed[:] = [source]
            lookahead.publish(self.repo)
        write.assert_called_once()
        self.assertEqual(write.call_args.args[0][2:5], ["-X", "PATCH", "repos/owner/project/check-runs/71"])
        sent = json.loads(write.call_args.kwargs["input"])
        self.assertNotIn("head_sha", sent)
        self.assertIn("Current Dev approval revision: 71.", sent["output"]["summary"])
