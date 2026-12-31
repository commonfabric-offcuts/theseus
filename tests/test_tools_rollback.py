from __future__ import annotations

from contextlib import redirect_stderr, redirect_stdout
import io
import json
import os
from pathlib import Path
import subprocess
from unittest import mock

from aim_next import admin, release_chart
from aim_next.contract import Refusal
from aim_next.profile import write_profile
from aim_next.store import SCHEMA_VERSION
from deploy_test_fixtures import FakeHost, page, release, summary
from reader_fixture import ReaderCase
from test_pipeline_steering import PipelineCase
from tools import deploy


class RollbackCase(ReaderCase):
    """The release ledger and Git repository are real, with a fixture-only runtime."""

    on, add, stages, build_topic = PipelineCase.on, PipelineCase.add, PipelineCase.stages, PipelineCase.build_topic

    def setUp(self):
        super().setUp()
        self.root = Path(self.temp.name).resolve()
        self.live = self.root / "live"
        self.live.mkdir()
        self.env = dict(os.environ, GIT_ALLOW_PROTOCOL="file", GIT_TERMINAL_PROMPT="0")
        self.git("init", "-q")
        self.git("config", "user.name", "Rollback fixture")
        self.git("config", "user.email", "rollback@example.invalid")
        (self.live / "aim_next").mkdir()
        (self.live / "aim_next" / "store.py").write_text(f'SCHEMA_VERSION = "{SCHEMA_VERSION}"\n')
        (self.live / "aim_next" / "releases.py").touch()
        (self.live / "web").mkdir()
        self.before = self.commit("Known good", "before")
        self.after = self.commit("Problem release", "after")
        remote = self.root / "remote.git"
        self.git("clone", "--bare", "-q", str(self.live), str(remote))
        self.git("push", str(remote), "HEAD:refs/heads/release/fixture")
        self.git("remote", "add", "origin", str(remote))

        self.profile = self.root / "operator.json"
        write_profile(self.profile, str(self.path.resolve()), "test-instance", "owner", binding=self.binding)
        self.settings = self.root / "deploy.json"
        self.settings.write_text(json.dumps({
            "live": str(self.live), "instance": str(self.root), "server_profile": self.profile.name, "port": 5192,
            "runner_id": "fixture", "runner_profile": self.profile.name, "routes": "routes.json",
            "release_branch": "release/fixture", "repository": "example/fixture", "pipeline_outcome": "w1",
            "pipeline_instance": "test-instance", "pipeline_profile": str(self.profile),
        }))
        self.config = deploy.load_config(self.settings)
        self.summary = self.root / "summary.json"
        self.evidence = self.root / "rollback-evidence"
        self.output = io.StringIO()
        self.host = FakeHost(self.config, spelled_as_deployed=True)
        self.started = []
        self.killed = []
        self.fail_record = False
        self.runner_states = None
        for kind, pid in [("server", 111), ("runner", 222)]:
            self.run_record(self.root / ("run-%s-01" % kind), pid, self.after)
        self.store.record_release(release(19, self.before))
        self.store.record_release(release(20, self.after, [10], previous=self.before))
        self.summary.write_text(json.dumps(summary(commit=self.before)))

    def git(self, *args):
        return subprocess.run(["git", "-C", str(self.live), *args], capture_output=True, text=True,
                              env=self.env, check=True).stdout.strip()

    def commit(self, title, words):
        (self.live / "web" / "fixture.txt").write_text(words)
        self.git("add", ".")
        self.git("commit", "-qm", title)
        return self.git("rev-parse", "HEAD")

    def rows(self):
        return self.store.view("owner", "releases", {})["items"]

    def run_record(self, folder, pid, revision):
        folder.mkdir()
        (folder / "pid.json").write_text(json.dumps({
            "pid": pid, "identity": "Thu Nov  5 15:02:31 2026     process %s" % pid,
        }))
        (folder / "launch.json").write_text(json.dumps({"revision": revision, "at": deploy.now()}))
        (folder / "stdout.log").write_text('{"status":"stopped"}\n')

    def run_host(self, argv, **kw):
        if argv[0] == "git":
            env = dict(kw.pop("env", self.env), GIT_ALLOW_PROTOCOL="file", GIT_TERMINAL_PROMPT="0")
            return subprocess.run(argv, capture_output=True, text=True, env=env, **kw)
        if "releases" in argv:
            return subprocess.CompletedProcess(argv, 0, page(*self.rows()), "")
        if "record-release" in argv:
            out, err = io.StringIO(), io.StringIO()
            code = admin.main(argv[4:], stdout=out, stderr=err)
            return subprocess.CompletedProcess(argv, code, out.getvalue(), err.getvalue())
        return self.host(argv, **kw)

    def start(self, config, revision, argv, run_dir, previous):
        pid = 400 + len(self.started)
        self.started.append(pid)
        self.run_record(run_dir, pid, revision)
        if run_dir.name.startswith("run-server"):
            self.host.servers = [pid]
        else:
            self.host.runners = []
            self.host.supervisors, self.host.children = [pid], [(pid + 100, pid)]
        return mock.Mock(pid=pid, poll=lambda: None)

    def runner_status(self):
        if self.runner_states is not None:
            return next(self.runner_states)
        pid = self.host.children[0][0] if self.host.children else self.host.runners[0]
        return {"state": "running", "version": 3, "lease_expired": False,
                "holder": {"runner_pid": pid, "runner_started_ms": 1234}}

    def invoke(self, argv):
        standby = mock.Mock(status=200, read=lambda: b'{}')
        writer = (mock.Mock(return_value=subprocess.CompletedProcess([], 1, "", "fixture write interruption"))
                  if self.fail_record else deploy.write_rollback_record)
        with mock.patch.object(deploy, "run", self.run_host), \
                mock.patch.object(type(self.store), "runner_status", side_effect=self.runner_status), \
                mock.patch.object(deploy, "write_rollback_record", writer), \
                mock.patch.object(deploy.os, "kill", lambda pid, sig: self.killed.append(pid)), \
                mock.patch.object(deploy, "wait_exit", return_value="exited"), \
                mock.patch.object(deploy, "start", self.start), \
                mock.patch.object(deploy, "wait_line", side_effect=['{"status":"ready"}', '{"event":"acquired"}']), \
                mock.patch.object(deploy.urllib.request, "urlopen", return_value=standby), \
                mock.patch.object(deploy, "runner_policy", return_value={"kind": "restart", "prepared_source": None}), \
                redirect_stdout(self.output), redirect_stderr(self.output):
            checked = [] if "--prepare" in argv else ["--release-check", str(self.summary)]
            return deploy.main([*argv, "--config", str(self.settings), *checked])

    def rollback(self, *flags):
        return self.invoke(["rollback", "20", "19", str(self.evidence), *flags])

    def test_chart_refresh_preserves_authored_rollback_history(self):
        label = "Release 21 · Rollback of Release 20 to Release 19"
        plain = {"version": 4, "projected": [], "releases": [{"release": 21, "deployed_ms": 10, "items": []}]}
        rollback = dict(plain, releases=[dict(plain["releases"][0], rollback="Rollback of Release 20 to Release 19")])
        chart = release_chart.update_stands("A note above.", plain)
        prose = f"\n\n{label}\n\nMore notes\n\n```text\n\n{label}\n\n```\n\n{label}"
        self.assertEqual(release_chart.update_stands(chart + prose, plain), chart + prose)
        marked = release_chart.update_stands(chart + prose, rollback, rollback_note=True)
        after = release_chart._parts(marked)[2]
        self.assertTrue(after.endswith(prose))
        fallback = after[:-len(prose)]
        self.assertIn(label, fallback)
        self.assertNotEqual(fallback.strip(), label)
        self.assertEqual(release_chart.update_stands(marked, rollback, rollback_note=True), marked)
        # An old writer rebuilds just the fence. A new writer must then
        # retire the generated line but keep copied and edited examples.
        copies = prose + fallback + "\n\n~~~text" + fallback + "\n~~~"
        self.assertEqual(release_chart.update_stands(chart + fallback + copies, plain), chart + copies)
        adjacent = chart + fallback + fallback + prose
        self.assertEqual(release_chart.update_stands(adjacent, rollback, rollback_note=True),
                         marked[:-len(prose)] + fallback + prose)
        cleared = release_chart.update_stands(adjacent, plain)
        self.assertEqual(cleared, chart + "\n" + fallback + prose)
        self.assertEqual(release_chart.update_stands(cleared, plain), cleared)
        edited = chart + fallback + " (confirmed)" + prose
        self.assertEqual(release_chart.update_stands(edited, plain), edited)
        self.assertEqual(release_chart.update_stands(marked, plain), chart + prose)
        self.assertEqual(release_chart.update_stands(chart + fallback + "\r\nAfter", plain), chart + "\r\nAfter")

    def test_an_emergency_restored_tree_gets_a_rollback_record_and_the_next_release(self):
        self.committed(self.on(ships_in_releases=True))
        self.git("checkout", "-q", "--detach", self.before)
        (self.root / "run-server-01" / "launch.json").write_text(json.dumps({
            "revision": self.before, "at": deploy.now(),
        }))
        self.assertEqual(self.rollback("--prepare"), 0, self.output.getvalue())
        expected = json.loads((self.evidence / "00-rollback.json").read_text())["commit"]
        self.assertEqual(self.git("rev-parse", "HEAD"), self.before)
        self.assertEqual(self.started, [])
        self.summary.write_text(json.dumps(summary(commit=expected)))
        self.assertEqual(self.rollback("--chart", self.opening["id"], str(self.profile)), 0, self.output.getvalue())
        restored, bad, old = self.rows()
        sha = restored["commit"]
        self.assertEqual(restored["release"], 21)
        self.assertEqual((bad["commit"], old["commit"]), (self.after, self.before))
        self.assertEqual(self.git("rev-parse", "HEAD"), sha)
        self.assertEqual(self.git("rev-parse", sha + "^"), self.after)
        self.assertEqual(self.git("rev-parse", sha + "^{tree}"), self.git("rev-parse", self.before + "^{tree}"))
        self.assertEqual(self.git("ls-remote", "origin", "refs/heads/release/fixture").split()[0], sha)
        self.assertEqual(restored["measurements"]["rollback"], {
            "from_release": 20, "to_release": 19, "target_commit": self.before,
        })

        words = self.store.view("owner", "dossier_cover", {"message_id": self.opening["id"]})["cover"]["stands"]
        self.assertIn("Release 21 · Rollback of Release 20 to Release 19 ·", words)
        self.assertNotIn('"rollback":', words, "existing chart readers retain their payload shape")
        # The fallback is outside the fence for the restored reader. A
        # normal refresh by a writer that knows rollback removes it.
        self.assertTrue(words.endswith("Release 21 · Rollback of Release 20 to Release 19"))
        old_writer_chart = release_chart._previous_chart(release_chart._parts(words)[1])
        self.assertFalse(release_chart.update_stands(words, old_writer_chart).endswith(
            "Release 21 · Rollback of Release 20 to Release 19"))

        started = self.started[:]
        self.assertEqual(self.rollback(), 0, self.output.getvalue())
        self.assertEqual(self.started, started)
        self.assertEqual(self.rows(), [restored, bad, old])

        next_sha = self.git("commit-tree", self.git("rev-parse", self.after + "^{tree}"), "-p", sha, "-m", "Follow-up")
        self.summary.write_text(json.dumps(summary(commit=next_sha)))
        self.assertEqual(self.invoke([next_sha, str(self.root / "next-evidence"), "--no-items"]), 0, self.output.getvalue())
        self.assertEqual((self.rows()[0]["release"], self.rows()[0]["commit"], self.rows()[0]["previous"]),
                         (22, next_sha, sha))

    def test_a_record_write_failure_reuses_the_verified_time_and_commit(self):
        self.fail_record = True
        self.assertEqual(self.rollback(), 1, self.output.getvalue())
        self.assertIn("the record of release 21 was not written", self.output.getvalue())
        self.assertEqual([row["release"] for row in self.rows()], [20, 19])
        candidate = self.git("rev-parse", "HEAD")
        verified = json.loads((self.evidence / "10-verify.json").read_text())
        started = self.started[:]
        self.fail_record = False
        later = self.git("commit-tree", self.git("rev-parse", candidate + "^{tree}"), "-p", candidate, "-m", "Later")
        self.summary.write_text(json.dumps(summary(commit=later)))
        self.assertEqual(self.invoke([later, str(self.root / "ordinary"), "--no-items", "--dry-run"]), 1, self.output.getvalue())
        self.assertIn("a forward rollback is live without its ledger entry", self.output.getvalue())
        self.assertEqual([row["release"] for row in self.rows()], [20, 19])
        self.assertEqual(self.rollback(), 0, self.output.getvalue())
        self.assertEqual((self.rows()[0]["commit"], self.rows()[0]["deployed_at"]),
                         (candidate, verified["deployed_at"]))
        self.assertEqual(self.started, started)

    def test_dry_run_cannot_resume_another_attempt(self):
        self.check_resume_owner(dry=True)

    def test_interrupted_backup_cannot_resume_another_attempt(self):
        self.check_resume_owner(dry=False)

    def check_resume_owner(self, *, dry):
        original = self.evidence
        other = self.evidence = self.root / "other"
        if dry:
            self.assertEqual(self.rollback("--dry-run"), 0, self.output.getvalue())
        else:
            with mock.patch.object(deploy, "take_backup", side_effect=OSError("backup interrupted")):
                self.assertEqual(self.rollback(), 1, self.output.getvalue())
            self.assertIn("backup interrupted", self.output.getvalue())
        self.assertTrue((other / "02-release.json").is_file())
        self.assertFalse((other / "07-server.json").exists())
        self.assertEqual(self.started, [])

        self.evidence = original
        self.fail_record = True
        self.assertEqual(self.rollback(), 1, self.output.getvalue())
        self.assertIn("the record of release 21 was not written", self.output.getvalue())
        self.fail_record = False
        verified = json.loads((original / "10-verify.json").read_text())
        started = self.started[:]
        remote = ("ls-remote", "origin", "refs/heads/release/fixture")
        self.evidence = other
        self.assertEqual(self.rollback(), 1, self.output.getvalue())
        self.assertFalse((other / "10-verify.json").exists())
        self.assertFalse((other / "release-21.json").exists())
        self.assertEqual([row["release"] for row in self.rows()], [20, 19])
        self.assertEqual(self.git(*remote).split()[0], self.after)

        self.evidence = original
        self.assertEqual(self.rollback(), 0, self.output.getvalue())
        row = self.rows()[0]
        self.assertEqual((row["release"], row["evidence"], row["deployed_at"]),
                         (21, str(original), verified["deployed_at"]))
        self.assertEqual(self.git(*remote).split()[0], row["commit"])
        self.assertEqual(self.started, started)

    def test_resume_requires_the_server_receipt_for_this_directory_run_and_pid(self):
        self.fail_record = True
        self.assertEqual(self.rollback(), 1, self.output.getvalue())
        self.fail_record = False
        path = self.evidence / "07-server.json"
        original = path.read_bytes()
        receipt = json.loads(original)
        for change in ({"run": str(self.root / "run-server-01")}, {"pid": receipt["pid"] + 1},
                       {"rollback_evidence": str(self.root / "other")}):
            with self.subTest(change=change):
                path.write_text(json.dumps(dict(receipt, **change)))
                with mock.patch.object(deploy, "verify_surfaces", side_effect=AssertionError("wrong attempt")):
                    self.assertEqual(self.rollback(), 1, self.output.getvalue())
                self.assertEqual([row["release"] for row in self.rows()], [20, 19])
        path.write_bytes(original)
        self.assertEqual(self.rollback(), 0, self.output.getvalue())

    def test_a_missing_verdict_keeps_the_existing_release(self):
        self.summary.write_text(json.dumps(summary(commit=self.before, failed=["python-units"])))
        self.assertEqual(self.rollback(), 1, self.output.getvalue())
        self.assertIn("the release check has not passed", self.output.getvalue())
        self.assertEqual(self.git("rev-parse", "HEAD"), self.after)
        self.assertEqual(self.started, [])
        self.assertEqual(self.killed, [])
        self.assertEqual([row["release"] for row in self.rows()], [20, 19])

    def test_resume_verifies_a_running_rollback_when_the_verify_receipt_is_missing(self):
        self.verify_interruption(torn=False)

    def test_resume_replaces_a_torn_verification_receipt_after_checking_the_runtime(self):
        self.verify_interruption(torn=True)

    def verify_interruption(self, *, torn):
        record = deploy.record

        def interrupted(folder, name, data):
            if name == "10-verify":
                if torn:
                    (folder / "10-verify.json").write_text('{"root_status":')
                raise OSError("fixture verification write interruption")
            record(folder, name, data)

        with mock.patch.object(deploy, "record", side_effect=interrupted):
            self.assertEqual(self.rollback(), 1, self.output.getvalue())
        verify = self.evidence / "10-verify.json"
        self.assertEqual(verify.exists(), torn)
        started = self.started[:]
        self.assertEqual(self.rollback(), 0, self.output.getvalue())
        self.assertEqual(self.started, started)
        self.assertEqual(self.rows()[0]["deployed_at"], json.loads(verify.read_text())["deployed_at"])
        self.assertEqual(self.rows()[0]["commit"], self.git("rev-parse", "HEAD"))

    def test_the_deploy_and_rollback_commands_share_the_same_instance_lock(self):
        with deploy.release_operation(self.config):
            self.assertEqual(self.rollback(), 1, self.output.getvalue())
            self.assertEqual(self.invoke([self.after, str(self.root / "restart")]), 1, self.output.getvalue())
        self.assertIn("another release operation is running", self.output.getvalue())
        self.assertEqual(self.started, [])
        self.assertEqual(self.killed, [])

    def test_ordinary_deploy_refuses_a_prepared_rollback(self):
        self.assertEqual(self.rollback("--prepare"), 0, self.output.getvalue())
        candidate = json.loads((self.evidence / "00-rollback.json").read_text())["commit"]
        self.summary.write_text(json.dumps(summary(commit=candidate)))
        self.assertEqual(self.invoke([candidate, str(self.root / "ordinary"), "--no-items"]), 1, self.output.getvalue())
        self.assertIn("deploy a prepared rollback with deploy.py rollback", self.output.getvalue())
        self.assertEqual(self.git("rev-parse", "HEAD"), self.after)
        self.assertEqual(self.started, [])
        self.assertEqual(self.killed, [])
        self.assertEqual([row["release"] for row in self.rows()], [20, 19])

    def test_an_open_pipeline_release_blocks_the_ledger_write(self):
        self.committed(self.on(ships_in_releases=True))
        self.stages({"stage_id": "build", "name": "Build"}, {"stage_id": "wait", "name": "Wait"},
                    {"stage_id": "combine", "name": "Combine", "scope": "release"})
        self.build_topic("t-work")
        item = self.add("Unrelated queued work", section="now", size="small")
        piece = self.committed(self.command("pipeline.piece_start", {"numbers": [item], "topic_id": "t-work", "stage_id": "build"},
                                            {"workspace_id": "w1"}))["piece_id"]
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "wait", "left_outcome": "approved"},
                                    {"piece_id": piece}))
        self.committed(self.command("pipeline.combine", {"release_number": 21, "piece_ids": [piece], "topic_id": "t-work"},
                                    {"workspace_id": "w1"}))
        self.assertEqual(self.rollback(), 1, self.output.getvalue())
        self.assertIn("Resolve the open release", self.output.getvalue())
        self.assertEqual(self.git("rev-parse", "HEAD"), self.after)
        self.assertEqual(self.killed, [])
        self.assertEqual(self.started, [])
        with self.assertRaises(Refusal) as stopped:
            self.store.record_release(release(21, "c" * 40, previous=self.after, source="deploy", measurements={
                "rollback": {"from_release": 20, "to_release": 19, "target_commit": self.before},
            }))
        self.assertEqual(stopped.exception.code, "RELEASE_OPEN")
        self.assertEqual([row["release"] for row in self.rows()], [20, 19])

    def test_publication_retries_the_recorded_commit_without_a_second_restart(self):
        # Lose the branch write after the local release record is durable.
        with mock.patch.object(deploy, "publish_release_branch", side_effect=deploy.Refused("fixture offline")):
            self.assertEqual(self.rollback(), 1, self.output.getvalue())
        self.assertIn("fixture offline", self.output.getvalue())
        recorded = self.rows()
        started = self.started[:]
        ref = "refs/heads/release/fixture"
        self.assertEqual(self.git("ls-remote", "origin", ref).split()[0], self.after)
        self.assertEqual(recorded[0]["release"], 21)
        self.assertEqual(recorded[0]["previous"], self.after)
        self.assertEqual(recorded[0]["commit"], self.git("rev-parse", "HEAD"))
        self.assertEqual(self.rollback(), 0, self.output.getvalue())
        self.assertEqual(self.git("ls-remote", "origin", ref).split()[0], recorded[0]["commit"])
        self.assertEqual(self.rows(), recorded)
        self.assertEqual(self.started, started)

    def test_rollback_requires_the_recorded_source_or_target_as_previous(self):
        record = release(21, "c" * 40, previous="e" * 40, source="deploy", measurements={
            "rollback": {"from_release": 20, "to_release": 19, "target_commit": self.before},
        })
        with self.assertRaises(Refusal) as stopped:
            self.store.record_release(record)
        self.assertEqual(stopped.exception.code, "RELEASE_CHANGED")
        self.assertEqual([row["release"] for row in self.rows()], [20, 19])

    def test_a_schema_change_refuses_preparation_before_any_runtime_action(self):
        (self.live / "aim_next" / "store.py").write_text(f'SCHEMA_VERSION = "{int(SCHEMA_VERSION) + 1}"\n')
        other = self.commit("Changed schema", "different")
        self.store.record_release(release(21, other, previous=self.after))
        self.assertEqual(self.invoke(["rollback", "21", "20", str(self.evidence), "--prepare"]), 1)
        self.assertIn("must keep the database schema", self.output.getvalue())
        self.assertFalse((self.evidence / "00-rollback.json").exists())
        self.assertEqual(self.git("rev-parse", "HEAD"), other)
        self.assertEqual((self.killed, self.started), ([], []))

    def test_recovery_requires_a_stable_lease_on_the_actual_runner(self):
        original = deploy.record

        def interrupt(folder, name, data):
            if name == "10-verify":
                raise OSError("lost verification")
            original(folder, name, data)

        with mock.patch.object(deploy, "record", side_effect=interrupt):
            self.assertEqual(self.rollback(), 1, self.output.getvalue())
        self.assertIn("lost verification", self.output.getvalue())
        started = self.started[:]
        active = self.runner_status()
        for states in ([{"state": "stopped"}], [dict(active, lease_expired=True)],
                       [dict(active, holder=dict(active["holder"], runner_pid=999))],
                       [active, dict(active, version=4)]):
            with self.subTest(states=states):
                self.runner_states = iter(states)
                self.assertEqual(self.rollback(), 1, self.output.getvalue())
                self.assertFalse((self.evidence / "10-verify.json").exists())
                self.assertEqual([row["release"] for row in self.rows()], [20, 19])
                self.assertEqual(self.git("ls-remote", "origin", "refs/heads/release/fixture").split()[0], self.after)
        self.runner_states = None
        self.assertEqual(self.rollback(), 0, self.output.getvalue())
        self.assertEqual(self.rows()[0]["commit"], self.git("rev-parse", "HEAD"))
        self.assertEqual(self.started, started)
