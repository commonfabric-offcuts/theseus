from __future__ import annotations

from hashlib import sha256
import json
from pathlib import Path
import tempfile
import unittest

from tools.landing import node_worker_receipts as receipts


class WorkerEvidence(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.binding = {"head": "b" * 40, "tree": "a" * 40, "job": "first", "host": "worker"}
        self.tap = (b"TAP version 13\nok 1 - repeat\nnot ok 2 - repeat\n  ---\n  error: broken\n  ...\n"
                    b"1..2\n# tests 2\n# suites 0\n# pass 1\n# fail 1\n# cancelled 0\n# skipped 0\n# todo 0\n")
        self.events = (b'{"file":"tests/a.test.mjs","names":"repeat","occurrence":1,"status":"pass"}\n'
                       b'{"file":"tests/a.test.mjs","names":"repeat","occurrence":2,"status":"fail"}\n')
        self.write()

    def write(self, tap=None, events=None, exit_code=b"1\n"):
        (self.root / "tap").write_bytes(self.tap if tap is None else tap)
        (self.root / "events.jsonl").write_bytes(self.events if events is None else events)
        (self.root / "exit").write_bytes(exit_code)

    def test_independent_case_and_cause_digests(self):
        result = receipts.summarize(self.root)
        cases = b'[["tests/a.test.mjs","repeat",1,"pass"],["tests/a.test.mjs","repeat",2,"fail"]]'
        self.assertEqual(result["cases_sha256"], sha256(cases).hexdigest())
        self.assertEqual(result["causes_sha256"], sha256(b'[["repeat","| | | broken"]]').hexdigest())
        envelope = dict(binding=self.binding, **result)
        self.assertEqual(receipts.verify(self.root, self.binding, envelope), envelope)
        for key in self.binding:
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, "mismatch"):
                receipts.verify(self.root, dict(self.binding, **{key: "other"}), envelope)
        for key in ("cases_sha256", "causes_sha256", "sha256", "counts"):
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, "mismatch"):
                receipts.verify(self.root, self.binding, dict(envelope, **{key: "wrong"}))
        self.write(tap=self.tap.replace(b"broken", b"other fault"))
        with self.assertRaisesRegex(ValueError, "mismatch"):
            receipts.verify(self.root, self.binding, envelope)

    def test_no_partial_or_internally_inconsistent_capture(self):
        for tap in (self.tap + b"# fail 1\n", self.tap.replace(b"1..2", b"1..3"),
                    self.tap.replace(b"not ok", b"ok"), self.tap.replace(b"# cancelled 0", b"# cancelled 1"),
                    self.tap.replace(b"# tests 2", b"# tests 0")):
            with self.subTest(tap=tap), self.assertRaises(ValueError):
                self.write(tap=tap)
                receipts.summarize(self.root)
        for events in (b"", self.events.splitlines()[0], self.events.replace(b":2,", b":1,"),
                       self.events.replace(b":1,", b":true,"), self.events.replace(b'"pass"', b'"skip"'),
                       self.events.replace(b'"file":', b'"file":"x","file":')):
            with self.subTest(events=events), self.assertRaises(ValueError):
                self.write(events=events)
                receipts.summarize(self.root)
        self.write(exit_code=b"0\n")
        with self.assertRaisesRegex(ValueError, "exit"):
            receipts.summarize(self.root)

    def test_shadow_evidence_needs_multiple_releases_and_both_digests(self):
        def pair(release):
            binding = dict(self.binding, node_sha256="e" * 64, node_version="v22.test", suite=receipts.RELEASE_ARGS,
                           paths=["tests/a.test.mjs"], head=str(release + 2) * 40, tree=str(release) * 40)
            result = receipts.summarize(self.root)
            result["counts"] = dict(result["counts"], tests=1000, **{"pass": 999})
            return release, dict(result, binding=dict(binding, host="build")), dict(result, binding=binding)
        first, second = pair(1), pair(2)
        receipts.compare_shadows([first, second])
        with self.assertRaisesRegex(ValueError, "multiple releases"):
            receipts.compare_shadows([first, first])
        wrong_command = pair(2)
        wrong_command[1]["binding"]["suite"] = ["--test"]
        with self.assertRaisesRegex(ValueError, "full release command"):
            receipts.compare_shadows([first, wrong_command])
        for key in ("causes_sha256", "cases_sha256"):
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, "shadow mismatch"):
                bad = pair(2)
                bad[2][key] = "0" * 64
                receipts.compare_shadows([first, bad])
        second[2]["binding"]["tree"] = first[2]["binding"]["tree"]
        with self.assertRaisesRegex(ValueError, "different shadow tree"):
            receipts.compare_shadows([first, second])

    def test_only_a_bound_explicit_refusal_falls_back(self):
        from io import BytesIO
        for reason in receipts.REFUSALS:
            response = receipts.canonical({"unavailable": reason, "job": "first"}) + b"\n"
            with self.subTest(reason=reason), self.assertRaises(receipts.Unavailable):
                receipts.receive(BytesIO(response), self.root, self.binding)
            for invalid in (response + b"tap", response.replace(b"first", b"other")):
                with self.assertRaises(ValueError):
                    receipts.receive(BytesIO(invalid), self.root, self.binding)

    def test_wire_round_trip_and_malformed_evidence(self):
        from io import BytesIO
        payload = receipts.reply(self.root, self.binding)
        out = self.root / "verified"
        out.mkdir()
        result = receipts.receive(BytesIO(payload), out, self.binding)
        self.assertEqual(result["binding"], self.binding)
        for name in receipts.FILES:
            self.assertEqual((out / name).read_bytes(), (self.root / name).read_bytes())
        for bad in (payload[:-1], payload + b"extra", payload.replace(b"broken", b"stolen"),
                    payload.replace(b"first", b"other"), b"{}\n", b"\n", b'{"unavailable":"other","job":"first"}\n'):
            with self.assertRaises(ValueError):
                receipts.receive(BytesIO(bad), out, self.binding)


class WorkerProtocol(unittest.TestCase):
    """Two local Git histories and a fake isolation supervisor. Never connect to a host."""

    def setUp(self):
        import contextlib
        import subprocess
        from types import SimpleNamespace
        from unittest.mock import patch
        from tools.landing import node_worker, node_worker_host

        self.client, self.host = node_worker, node_worker_host
        stack = contextlib.ExitStack()
        self.addCleanup(stack.close)
        self.stack = stack
        self.root = Path(stack.enter_context(tempfile.TemporaryDirectory())).resolve()
        self.source = self.root / "original"
        self.source.mkdir()
        self.out = self.root / "out"
        self.out.mkdir()

        def git(*args):
            return subprocess.check_output(["git", "-c", "user.name=Test", "-c", "user.email=test@example.com",
                                            *args], cwd=self.source).decode().strip()
        self.git = git
        git("init", "-q", "--template=")
        (self.source / "fixture").write_text("historical fixture")
        git("add", ".")
        git("commit", "-qm", "history fixture")
        stack.enter_context(patch.object(node_worker, "HISTORICAL", git("rev-parse", "HEAD")))
        stack.enter_context(patch.object(node_worker, "HISTORICAL_TREE", git("rev-parse", "HEAD^{tree}")))
        (self.source / "fixture").write_text("intermediate commit not sent")
        git("commit", "-qam", "intermediate")
        self.intermediate = git("rev-parse", "HEAD")
        (self.source / "fixture").write_text("final fixture")
        (self.source / "tests").mkdir()
        (self.source / "tests/a.test.mjs").write_text("// test fixture")
        git("add", ".")
        git("commit", "-qm", "current")
        self.head = git("rev-parse", "HEAD")
        self.tree = git("rev-parse", "HEAD^{tree}")
        self.slot = self.root / "slot"
        self.slot.touch()
        self.node = self.root / "pinned-node"
        self.node.write_text("stand-in")
        self.profile = SimpleNamespace(protocol=node_worker.PROTOCOL, node=self.node,
                                       node_sha256=node_worker.digest(self.node),
                                       version="v22.test", policy_sha256="a" * 64, root=self.root,
                                       slot=self.slot, tool_pins={}, isolate=self.isolate)
        self.guards = stack.enter_context(patch.object(node_worker_host, "guard"))
        self.transport = stack.enter_context(patch.object(node_worker, "exchange", self.exchange))
        self.starts = []
        self.drained = True
        self.safe = True
        self.closed = False

    def isolate(self, job, source, scratch, protected, deadline):
        import contextlib
        from types import SimpleNamespace

        def start(argv, *, cwd, env, stdin, stdout, stderr):
            self.starts.append(argv)
            self.assertEqual(cwd, source)
            self.assertEqual(env["HOME"], str(scratch))
            self.assertNotIn("NODE_OPTIONS", env)
            self.assertNotIn("SSH_AUTH_SOCK", env)
            self.assertEqual(argv, ["/usr/bin/nice", "-n", "15", str(self.node), *self.client.FLAGS[:-1],
                                    "--test-reporter-destination=" + str(protected / "events.jsonl"),
                                    "tests/a.test.mjs"])
            self.assertEqual((source / "fixture").read_text(), "final fixture")
            self.assertEqual(self.client.git(source, deadline, "show", self.client.HISTORICAL + ":fixture"),
                             b"historical fixture")
            self.assertNotIn(self.intermediate.encode(), self.client.git(
                source, deadline, "cat-file", "--batch-all-objects", "--batch-check=%(objectname)"))
            self.assertEqual(self.client.git(source, deadline, "remote"), b"")
            stdout.write(b"ok 1 - success\n1..1\n# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n")
            (protected / "events.jsonl").write_bytes(
                b'{"file":"tests/a.test.mjs","names":"success","occurrence":1,"status":"pass"}\n')
            return SimpleNamespace(poll=lambda: 0, returncode=0)

        @contextlib.contextmanager
        def supervisor():
            try:
                yield SimpleNamespace(start=start, drained=lambda: self.drained,
                                      limits=lambda: {key: self.safe for key in self.host.LIMITS})
            finally:
                self.closed = True
        return supervisor()

    def exchange(self, profile, request, output, deadline):
        from io import BytesIO
        self.request = request
        self.assertNotIn(str(self.source).encode(), request)
        output.write_bytes(self.host.serve(BytesIO(request), profile))

    def run_side(self):
        self.client.compare_side(self.source, self.out, "carry", self.head, self.tree, self.node,
                                 self.profile.version, self.client.RELEASE_ARGS, self.profile)

    def test_success_has_the_complete_source_exact_command_and_protected_receipt(self):
        self.run_side()
        self.assertEqual(len(self.starts), 1)
        self.assertTrue(self.closed)
        result = json.loads((self.out / "carry.worker.json").read_bytes())
        self.assertEqual(result["binding"]["tree"], self.tree)
        self.assertEqual(result["binding"]["host"], "worker")
        self.assertEqual((self.out / "carry.exit").read_text(), "0\n")
        self.assertGreaterEqual(self.guards.call_count, 4)
        from io import BytesIO
        for bad in (self.request[:-1], self.request + b"junk",
                    self.request.replace(b'"suite":[', b'"suite":[1,')):
            with self.assertRaises(ValueError):
                self.host.request(BytesIO(bad))

    def test_incompatible_profile_falls_back_before_packing(self):
        from unittest.mock import patch
        with patch.object(self.client, "pack_source") as pack, patch.object(self.client, "exchange") as send:
            self.profile.protocol = "different"
            with self.assertRaisesRegex(receipts.Unavailable, "tools"):
                self.run_side()
            del self.profile.protocol
            with self.assertRaisesRegex(receipts.Unavailable, "tools"):
                self.run_side()
            pack.assert_not_called()
            send.assert_not_called()

    def test_unsupported_clean_tree_or_large_pack_never_leaves_the_build_mac(self):
        from unittest.mock import patch
        with patch.object(self.client, "exchange") as send:
            with patch.object(self.client, "MAX_PACK", 1):
                with self.assertRaisesRegex(receipts.Unavailable, "size"):
                    self.run_side()
            (self.source / "link").symlink_to("fixture")
            self.git("add", "link")
            self.git("commit", "-qm", "add a symlink")
            self.head, self.tree = self.git("rev-parse", "HEAD"), self.git("rev-parse", "HEAD^{tree}")
            with self.assertRaisesRegex(receipts.Unavailable, "symlink"):
                self.run_side()
            send.assert_not_called()

    def test_unknown_request_extension_or_version_refuses_the_bound_job_before_launch(self):
        from unittest.mock import patch

        def different_kit(profile, request, output, deadline):
            line, pack = request.split(b"\n", 1)
            header = json.loads(line)
            header.update(change)
            self.exchange(profile, receipts.canonical(header) + b"\n" + pack, output, deadline)

        with patch.object(self.client, "exchange", different_kit):
            for change in ({"new_field": "extension"}, {"protocol": "next-version"}):
                with self.subTest(change=change), self.assertRaisesRegex(receipts.Unavailable, "tools"):
                    self.run_side()
        self.guards.assert_not_called()
        self.assertFalse(self.starts)

    def test_changed_command_is_refused_before_start_and_bound_to_the_same_job(self):
        from unittest.mock import patch

        def older_kit(profile, request, output, deadline):
            changed = request.replace(b"--test-reporter=tap", b"--test-reporter=dot")
            self.exchange(profile, changed, output, deadline)

        with patch.object(self.client, "exchange", older_kit):
            with self.assertRaisesRegex(receipts.Unavailable, "tools"):
                self.run_side()
        self.assertFalse(self.starts)

    def test_missing_tool_or_git_timeout_before_start_allows_local_execution(self):
        from unittest.mock import patch
        import subprocess
        timeout = subprocess.TimeoutExpired(["git"], 1)
        with patch.object(self.client, "exchange") as send:
            with patch.object(self.client, "git", side_effect=timeout):
                with self.assertRaisesRegex(receipts.Unavailable, "deadline"):
                    self.run_side()
            with patch.object(self.client, "digest", side_effect=FileNotFoundError()):
                with self.assertRaisesRegex(receipts.Unavailable, "preflight"):
                    self.run_side()
            send.assert_not_called()
        with patch.object(self.host, "prepare", side_effect=timeout):
            with self.assertRaisesRegex(receipts.Unavailable, "deadline"):
                self.run_side()
        self.profile.tool_pins = {self.root / "removed-tool": "e" * 64}
        with self.assertRaisesRegex(receipts.Unavailable, "preflight"):
            self.run_side()
        self.assertFalse(self.starts)
        self.assertFalse((self.out / "carry.exit").exists())

    def test_no_operational_fallback_on_fault_after_start(self):
        from unittest.mock import patch
        import subprocess
        with patch.object(self.host.evidence, "reply", side_effect=subprocess.TimeoutExpired(["git"], 1)):
            with self.assertRaises(subprocess.TimeoutExpired):
                self.run_side()
        self.assertEqual(len(self.starts), 1)
        self.assertTrue(self.closed)
        self.assertFalse((self.out / "carry.exit").exists())

    def test_dirty_source_must_stop_before_exchange(self):
        from unittest.mock import patch
        (self.source / "fixture").write_text("changed")
        with patch.object(self.client, "exchange") as send:
            with self.assertRaisesRegex(ValueError, "dirty"):
                self.run_side()
            send.assert_not_called()

    def test_source_change_is_a_hard_refusal(self):
        self.tree = "0" * 40
        with self.assertRaisesRegex(ValueError, "source changed"):
            self.run_side()
        self.assertFalse(self.starts)

    def test_missing_isolation_is_unavailability_but_surviving_children_are_not(self):
        self.safe = False
        with self.assertRaisesRegex(receipts.Unavailable, "isolation"):
            self.run_side()
        self.assertFalse(self.starts)
        self.safe, self.drained = True, False
        with self.assertRaisesRegex(ValueError, "descendants"):
            self.run_side()
        self.assertTrue(self.closed)
        self.assertFalse((self.out / "carry.exit").exists())

    def test_unavailable_owner_or_busy_has_no_usable_result(self):
        import fcntl
        with self.slot.open("rb") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            with self.assertRaisesRegex(receipts.Unavailable, "busy"):
                self.run_side()
        self.guards.side_effect = [None, None, None, receipts.Unavailable("active")]
        with self.assertRaisesRegex(receipts.Unavailable, "active"):
            self.run_side()
        self.assertTrue(self.closed)
        self.assertEqual(len(self.starts), 1)
        self.assertFalse((self.out / "carry.exit").exists())

    def test_unapproved_or_different_tools_cannot_send_source(self):
        from unittest.mock import patch
        with patch.object(self.client, "exchange") as send:
            self.assertIsNone(self.client.APPROVED_WORKER)
            self.assertIsNone(self.host.APPROVED_HOST)
            self.assertEqual(self.client.main([str(self.source), str(self.out), "live", self.head, self.tree,
                                               str(self.node), self.profile.version, *self.client.RELEASE_ARGS]), 75)
            self.profile.node_sha256 = "b" * 64
            with self.assertRaisesRegex(receipts.Unavailable, "tools"):
                self.run_side()
            send.assert_not_called()


class HostAdmission(unittest.TestCase):
    def test_hold_idle_time_and_backup_reserve_are_checked_for_each_sample(self):
        from types import SimpleNamespace
        from unittest.mock import patch
        import time
        from tools.landing import node_worker_host as host
        with tempfile.TemporaryDirectory() as tmp, patch.object(host.shutil, "disk_usage") as usage, \
                patch.object(host.subprocess, "check_output") as idle:
            path = Path(tmp)
            deadline = time.monotonic() + 10
            usage.return_value = SimpleNamespace(free=host.backup_space.MINIMUM + host.RESERVATION)
            idle.return_value = b'"HIDIdleTime" = 600000000000'
            host.guard(path, deadline)
            (path / "HOLD").touch()
            with self.assertRaisesRegex(receipts.Unavailable, "held"):
                host.guard(path, deadline)
            (path / "HOLD").unlink()
            for reading, reason in ((b'"HIDIdleTime" = 599999999999', "active"), (b"unknown", "idle-unknown")):
                idle.return_value = reading
                with self.assertRaisesRegex(receipts.Unavailable, reason):
                    host.guard(path, deadline)
            usage.return_value.free -= 1
            with self.assertRaisesRegex(receipts.Unavailable, "disk"):
                host.guard(path, deadline)
            with self.assertRaisesRegex(receipts.Unavailable, "deadline"):
                host.guard(path, 0)

    def test_no_remote_command_or_inherited_environment_and_no_retry_of_partial_evidence(self):
        from types import SimpleNamespace
        from unittest.mock import patch
        import time
        from tools.landing import node_worker as client
        profile = SimpleNamespace(known_hosts="pinned", key="dedicated", host="fixture.invalid")
        deadline = time.monotonic() + 10
        with tempfile.TemporaryDirectory() as tmp, patch.object(client.subprocess, "run") as run:
            folder = Path(tmp)
            run.return_value = SimpleNamespace(returncode=255)
            with self.assertRaisesRegex(receipts.Unavailable, "unreachable"):
                client.exchange(profile, b"job", folder / "first", deadline)
            argv = run.call_args.args[0]
            self.assertEqual(argv[-1], "commonfabric@fixture.invalid")
            self.assertIn("-oStrictHostKeyChecking=yes", argv)
            self.assertIn("-oClearAllForwardings=yes", argv)
            self.assertIn("-oServerAliveInterval=5", argv)
            self.assertIn("-oServerAliveCountMax=3", argv)
            self.assertEqual(client.TIME_LIMIT, 120)
            self.assertIn("-oUserKnownHostsFile=pinned", argv)
            self.assertEqual(run.call_args.kwargs["env"], client.BASIC)
            run.side_effect = client.subprocess.TimeoutExpired(argv, 1)
            with self.assertRaisesRegex(receipts.Unavailable, "transport"):
                client.exchange(profile, b"job", folder / "second", deadline)

            def interrupted(argv, **options):
                options["stdout"].write(b"partial")
                options["stdout"].flush()
                raise client.subprocess.TimeoutExpired(argv, 1)
            run.side_effect = interrupted
            with self.assertRaisesRegex(ValueError, "interrupted"):
                client.exchange(profile, b"job", folder / "third", deadline)
