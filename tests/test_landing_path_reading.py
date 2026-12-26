from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import hashlib
import io
import json
from pathlib import Path
import subprocess
import tempfile
from threading import Barrier, Event
import unittest
from unittest.mock import Mock, call, patch

from tools.landing import landing_path_reading as tool
from tools.landing import cleanup_released_work as cleanup
from tools.landing import compare_ordinary, release_group


BASE = "a" * 40
CANDIDATE = "b" * 40
OBSERVATION = {"piece_revision": 4, "freeze_revision": 2, "approval": None, "release_count": 12}


def _answer(value, exit_code=0):
    return subprocess.CompletedProcess([], exit_code, json.dumps(value).encode(), b"")


class BindingReadCase(unittest.TestCase):
    def setUp(self):
        self.binding = {"actor_id": "builder", "instance_id": "i"}
        self.success = _answer({"v": 1, "binding": self.binding})
        self.busy = _answer({"error": {"code": "DATABASE_BUSY", "message": "Read is temporarily unavailable"}}, 75)
        self.plain = subprocess.CompletedProcess([], 75, b"", b"DATABASE_BUSY: Try this read again\n")

    def check_lookup(self, replies, refusal=None):
        settings = {"seat": "builder", "coordinator": "/fixture", "work": "/fixture"}
        cli = ["bound-cli", "--profile", "selected"]
        with patch.object(tool.config, "cli", return_value=cli) as selected, \
                patch.object(tool, "_run", side_effect=replies) as run, patch("time.sleep") as sleep:
            if refusal is None:
                self.assertEqual(tool.Recorder(settings).binding, self.binding)
            else:
                with self.assertRaises(tool.Refused) as caught:
                    tool.Recorder(settings)
                self.assertEqual(str(caught.exception), refusal)
        selected.assert_called_once_with(settings)
        self.assertEqual(run.call_args_list, [call([*cli, "binding"])] * len(replies))
        self.assertEqual(sleep.call_args_list, [call(0.5), call(1.0)][:len(replies) - 1])

    def test_busy_read_retries_only_the_same_binding_and_recovers(self):
        self.check_lookup([self.success])
        self.check_lookup([self.busy, self.success])
        self.check_lookup([self.plain, self.busy, self.success])

    def test_persistent_busy_reports_the_last_refusal_without_another_sleep(self):
        self.check_lookup([self.busy, self.plain, self.busy], "DATABASE_BUSY: Read is temporarily unavailable")
        self.check_lookup([self.plain] * 3, "DATABASE_BUSY: Try this read again")

    def test_a_real_refusal_or_failed_exit_cannot_supply_a_binding(self):
        for code, status in (("BINDING_MISMATCH", 2), ("OTHER_TEMPORARY_ERROR", 75), ("FORBIDDEN", 0)):
            with self.subTest(code=code):
                response = _answer({"v": 1, "binding": self.binding,
                                    "error": {"code": code, "message": "Keep this refusal"}}, status)
                self.check_lookup([response], code + ": Keep this refusal")
        self.check_lookup([_answer({"v": 1, "binding": self.binding}, 75)], "The tool refused")

    def test_invalid_success_still_refuses_the_configured_seat(self):
        reason = "The reading needs the configured landing seat binding"
        for wrapper in ({"binding": self.binding}, {"v": 2, "binding": self.binding},
                        {"v": True, "binding": self.binding}, {"v": 1.0, "binding": self.binding}, {"v": 1},
                        {"v": 1, "binding": []}, {"v": 1, "binding": {"actor_id": "other"}}):
            with self.subTest(wrapper=wrapper):
                self.check_lookup([_answer(wrapper)], reason)
                self.check_lookup([self.busy, _answer(wrapper)], reason)

    def test_an_unrelated_diagnostic_or_bad_json_does_not_retry(self):
        other = subprocess.CompletedProcess([], 75, b"", b"OTHER: unrelated to DATABASE_BUSY")
        self.check_lookup([other], "The tool returned no complete JSON (exit 75)")
        self.check_lookup([_answer([])], "The tool returned no JSON object")
        for error in ("DATABASE_BUSY", {"code": "DATABASE_BUSY", "message": []}):
            self.check_lookup([_answer({"error": error}, 75)], "The tool returned an invalid binding error")
        self.check_lookup([subprocess.CompletedProcess([], 0, b"{", b"DATABASE_BUSY")],
                          "The tool returned no complete JSON (exit 0)")


class BoardReadCase(unittest.TestCase):
    def setUp(self):
        self.binding = {"actor_id": "builder", "instance_id": "i"}
        self.cli = ["bound-cli", "--profile", "selected"]
        self.busy = _answer({"recorded": False, "error": {"code": "DATABASE_BUSY", "retryable": True,
                                                         "message": "Temporarily unavailable"}}, 75)
        with patch.object(tool.config, "cli", return_value=self.cli), \
                patch.object(tool, "_run", return_value=_answer({"v": 1, "binding": self.binding})):
            self.recorder = tool.Recorder({"seat": "builder", "coordinator": "/fixture", "work": "/fixture",
                                           "workspace": "first"})

    def test_cleanup_retries_just_the_busy_page_with_identical_input(self):
        first = _answer({"instance_id": "i", "items": [{"release": 9}], "next_cursor": "next"})
        last = _answer({"instance_id": "i", "items": [{"release": 8}], "next_cursor": None})
        with patch.object(tool, "_run", side_effect=[first, self.busy, last]) as run, patch("time.sleep") as sleep:
            self.assertEqual(cleanup.releases({}, {8}, recorder=self.recorder), [{"release": 9}, {"release": 8}])
        sleep.assert_called_once()
        self.assertEqual(run.call_count, 3)
        self.assertEqual(run.call_args_list[1], run.call_args_list[2])
        argv, data = run.call_args.args
        self.assertEqual(argv, [*self.cli, "view", "-"])
        self.assertEqual(json.loads(data), {"v": 1, "binding": self.binding,
                         "view": {"name": "releases", "args": {"limit": 50, "order": "deployment", "cursor": "next"}}})

    def test_cleanup_runs_once_after_busy_and_never_on_persistent_contention(self):
        latest = _answer({"instance_id": "i", "items": [{"release": 8, "items": [71], "source": "deploy"}]})
        busy = subprocess.CompletedProcess([], 75, b"", b"DATABASE_BUSY: unavailable")
        with tempfile.TemporaryDirectory() as work, patch.object(cleanup, "Recorder", return_value=self.recorder), \
                patch.object(cleanup, "clean") as clean, patch("time.sleep") as sleep:
            settings = {"work": work}
            with patch.object(tool, "_run", side_effect=[busy, latest]):
                cleanup.prune_before_backup(settings)
            clean.assert_called_once_with(settings, 71, 8, recorder=self.recorder)
            clean.reset_mock()
            sleep.reset_mock()
            with patch.object(tool, "_run", return_value=busy) as run:
                with self.assertRaisesRegex(tool.Refused, "DATABASE_BUSY: unavailable"):
                    cleanup.prune_before_backup(settings)
                self.assertEqual(run.call_count, 6)
                self.assertEqual(sleep.call_count, 5)
                clean.assert_not_called()

    def test_busy_requires_consistent_unrecorded_refusal_and_exit_75(self):
        error = {"code": "DATABASE_BUSY", "message": "busy"}
        for result in (_answer({"error": error}, 1), _answer({"error": error}, 0),
                       _answer({"error": dict(error, retryable=False)}, 75),
                       _answer({"error": error, "recorded": True}, 75),
                       _answer({"error": error, "instance_id": "other"}, 75),
                       _answer({"error": error, "binding": self.binding}, 75),
                       _answer({"error": {"code": "BINDING_MISMATCH"}}, 75),
                       _answer({"error": {"code": "AUTHORITY_BUSY", "message": "DATABASE_BUSY"}}, 75),
                       subprocess.CompletedProcess([], 75, b"partial", b"DATABASE_BUSY: busy"),
                       subprocess.CompletedProcess([], 75, b"", b"DATABASE_BUSY: busy\nFORBIDDEN: stop")):
            with self.subTest(result=result), patch.object(tool, "_run", return_value=result) as run, \
                    patch("time.sleep") as sleep:
                with self.assertRaises(tool.Refused):
                    self.recorder.view("operation", {})
                run.assert_called_once()
                sleep.assert_not_called()

    def test_only_a_matching_topic_header_can_precede_the_busy_refusal(self):
        header = {"instance_id": "i", "topic": {"id": "t", "title": "a\u2028b\u2029c"}}
        busy = {"instance_id": "i", "error": {"code": "DATABASE_BUSY", "retryable": True}}
        page = {"instance_id": "i", "items": []}
        cli = self.cli + ["--json"]
        args = ["read", "t", "--after", "6", "--limit", "1"]

        def response(code, *rows):
            raw = "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows)
            return subprocess.CompletedProcess([], code, raw, "")

        ok = response(0, header, page)
        with patch("subprocess.run", side_effect=[response(75, header, busy), ok]) as run, patch("time.sleep") as sleep:
            self.assertEqual(tool.board_reads.read_json(cli, args, "i"), (ok.stdout, [header, page]))
            self.assertEqual(run.call_args_list[0], run.call_args_list[1])
            sleep.assert_called_once()

        foreign = response(0, dict(header, topic={"id": "other"}), page)
        with patch("subprocess.run", return_value=foreign) as run:
            with self.assertRaisesRegex(ValueError, "requested topic"):
                tool.board_reads.read_json(cli, args, "i")
            run.assert_called_once()

        for command, prefix, refusal in (
                (args, [dict(header, topic={"id": "other"})], busy),
                (args, [dict(header, instance_id="other")], busy),
                (args, [{"topic": header["topic"]}], busy),
                (args, [dict(header, items=[])], busy),
                (args, [dict(header, error={})], busy),
                (args, [header, page], busy),
                (args, [header], dict(busy, instance_id="other")),
                (args, [header], {"error": busy["error"]}),
                (args, [header], dict(busy, recorded=True)),
                (args, [header], dict(busy, error={"code": "AUTHORITY_BUSY"})),
                (["item", "first", "8"], [header], busy)):
            result = response(75, *prefix, refusal)
            with self.subTest(command=command, result=result), patch("subprocess.run", return_value=result) as run, \
                    patch("time.sleep") as sleep:
                with self.assertRaisesRegex(ValueError, "exited 75"):
                    tool.board_reads.read_json(cli, command, "i")
                run.assert_called_once()
                sleep.assert_not_called()

    def test_busy_item_keeps_unicode_separators_inside_the_json_record(self):
        cli = self.cli + ["--json"]
        args = ["item", "first", "8"]
        busy = subprocess.CompletedProcess([], 75, "", "DATABASE_BUSY: unavailable")
        for separator in ("\u2028", "\u2029", "\u0085"):
            item = {"instance_id": "i", "item": {"number": 8, "description": "before" + separator + "after"}}
            context = {"work_context": {"instance_id": "i"}}
            raw = "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in (item, context))
            success = subprocess.CompletedProcess([], 0, raw, "")
            with self.subTest(separator=separator), patch("subprocess.run", side_effect=[busy, success]) as run, \
                    patch("time.sleep") as sleep:
                self.assertEqual(tool.board_reads.read_json(cli, args, "i"), (raw, [item]))
                sleep.assert_called_once()
                self.assertEqual(run.call_count, 2)
                self.assertEqual(run.call_args_list[0], run.call_args_list[1])

    def test_direct_read_requires_each_view_and_its_optional_context_to_confirm_identity(self):
        item = {"instance_id": "i", "item": {"number": 8}}
        context = {"work_context": {"instance_id": "i"}}
        for rows, valid in (([item], True), ([item, context], True), ([{"item": {}}, context], False),
                            ([item, {"items": []}], False), ([item, {"work_context": {"instance_id": "other"}}], False)):
            raw = "".join(json.dumps(row) + "\n" for row in rows)
            response = subprocess.CompletedProcess([], 0, raw, "")
            with self.subTest(rows=rows), patch("subprocess.run", return_value=response) as run:
                args = (self.cli + ["--json"], ["item", "first", "8"], "i")
                if valid:
                    self.assertEqual(tool.board_reads.read_json(*args), (raw, [item]))
                else:
                    with self.assertRaisesRegex(ValueError, "confirm the selected instance"):
                        tool.board_reads.read_json(*args)
                run.assert_called_once()

    def test_budget_expires_during_read_or_sleep(self):
        for ticks, sleeps in (((0, 60), 0), ((0, 0, 60), 1)):
            with self.subTest(ticks=ticks), patch("time.monotonic", side_effect=ticks), \
                    patch.object(tool, "_run", return_value=self.busy) as run, patch("time.sleep") as sleep:
                with self.assertRaisesRegex(tool.Refused, "DATABASE_BUSY"):
                    cleanup.releases({}, {8}, recorder=self.recorder)
                run.assert_called_once()
                self.assertEqual(sleep.call_count, sleeps)

    def test_chart_write_preserves_the_code_and_both_streams_without_replay(self):
        self.busy.stderr = b"separate diagnostic"
        with tempfile.TemporaryDirectory() as root, patch.object(tool, "_run", return_value=self.busy) as run, \
                patch("sys.stderr", new_callable=io.StringIO) as diagnostics:
            pending = Path(root) / "event.pending"
            pending.touch()
            with self.assertRaisesRegex(tool.Refused, "DATABASE_BUSY: Temporarily unavailable"):
                self.recorder._refresh_chart_event("m-chart", pending)
            self.assertTrue(pending.exists())
            run.assert_called_once()
            self.assertIn(self.busy.stdout.decode(), diagnostics.getvalue())
            self.assertIn(self.busy.stderr.decode(), diagnostics.getvalue())


class LandingPathReadingCase(unittest.TestCase):
    def test_group_admits_the_two_source_checks_together_then_checks_the_pair(self):
        with tempfile.TemporaryDirectory() as root:
            work = Path(root).resolve()
            items, pieces, carries = [4, 7], ["p-first", "p-second"], ["c" * 40, "d" * 40]
            settings = {"work": str(work), "live": str(work / "live"), "seat": "landing-fixture"}
            spec = {"kind": "ordinary", "items": items, "source_piece_ids": pieces, "base": BASE,
                    "source": CANDIDATE, "tree": "e" * 40, "wt": str(work / "pair")}
            folder = release_group.group_folder(work, spec)
            folder.mkdir()
            (folder / "SPEC.json").write_text(json.dumps(spec))
            heads = {work / "live": BASE, work / "pair": CANDIDATE}
            for item, piece, carry in zip(items, pieces, carries):
                single = work / f"{item}-land"
                single.mkdir()
                heads[single] = carry
                (single / "SPEC.json").write_text(json.dumps(
                    {"kind": "ordinary", "items": [item], "piece": piece, "base": BASE, "source": carry,
                     "wt": str(single)}))

            snapshots = {piece: {"release_group_source": {"number": item, "piece_id": piece, "base": BASE, "carry": carry}}
                         for piece, item, carry in zip(pieces, items, carries)}

            def attempt(failed=None, combined_fails=False, pair_start=2100):
                both_running = Barrier(2, timeout=5)
                completed = set()
                combined = []
                recorder = Mock()
                recorder.path_state.side_effect = snapshots.__getitem__
                comparison = {"status": "failed" if combined_fails else "passed",
                              "reason": "Only the combination regressed" if combined_fails else None,
                              "started_ms": pair_start, "finished_ms": 3000}
                prior_attempts = set((work / "receipts").glob("group-*"))

                def run(argv, **kwargs):
                    self.assertEqual(argv[3:5], ["run", "--label"])
                    self.assertEqual(kwargs["env"]["THESEUS_LANE_SEAT"], "landing-fixture")
                    if Path(argv[9]).name == "compare_ordinary.py":
                        source, out = Path(argv[10]), Path(argv[11])
                        item = int(source.name.split("-")[0])
                        both_running.wait()
                        completed.add(item)
                        if item == failed:
                            kwargs["stdout"].write(b"Current source approval could not be read\n")
                            return subprocess.CompletedProcess(argv, 2)
                        (out / "comparison.json").write_text(json.dumps(
                            {"base_commit": BASE, "carry_commit": heads[source], "piece_id": pieces[items.index(item)],
                             "status": "passed", "started_ms": 1000 + item, "finished_ms": 2000 + item}))
                        return subprocess.CompletedProcess(argv, 0)
                    self.assertEqual(completed, set(items))
                    out = Path(argv[12])
                    combined.append(out)
                    try:
                        release_group.compare(folder, out, 5000)
                    except release_group.Refused as error:
                        self.assertIn("items 4 and 7 after both passed separately", str(error))
                        return subprocess.CompletedProcess(argv, 2)
                    return subprocess.CompletedProcess(argv, 0)

                with patch.object(release_group, "_head", side_effect=heads.__getitem__), \
                        patch.object(release_group, "inside_admission", return_value=False), \
                        patch.object(release_group, "verify_carry", return_value=(spec["tree"], None)), \
                        patch.object(release_group, "Recorder", return_value=recorder), \
                        patch.object(release_group.config, "load", return_value=settings), \
                        patch.object(release_group, "current_options", return_value={"revision": 7}), \
                        patch.object(release_group, "run_suite", return_value=(comparison, "digest")) as suite, \
                        patch.object(release_group.subprocess, "run", side_effect=run):
                    if failed:
                        with self.assertRaisesRegex(release_group.Refused, "item 7"):
                            release_group.compare_with_sources(settings, folder, work / "receipts", spec, 5000)
                        self.assertEqual(combined, [])
                        suite.assert_not_called()
                        [run_folder] = set((work / "receipts").glob("group-*")) - prior_attempts
                        evidence = json.loads((run_folder / "combined" / "source-comparisons.json").read_text())
                        self.assertEqual(evidence["comparisons"][1]["exit"], 2)
                        self.assertIn("approval could not be read", (run_folder / "item-7" / "comparison.out").read_text())
                        argv = json.loads((run_folder / "item-7" / "comparison-command.json").read_text())
                        self.assertIn("Group source 7 Node comparison", argv)
                    else:
                        rc = release_group.compare_with_sources(settings, folder, work / "receipts", spec, 5000)
                        self.assertEqual(rc, 2 if combined_fails else 0)
                        [out] = combined
                        receipt = json.loads((out / "comparison.json").read_text())
                        self.assertEqual(receipt["base_commit"], BASE)
                        self.assertEqual(receipt["candidate_commit"], CANDIDATE)
                        self.assertEqual([(row["item"], row["started_ms"], row["finished_ms"])
                                          for row in receipt["source_comparisons"]], [(4, 1004, 2004), (7, 1007, 2007)])
                        self.assertEqual((receipt["started_ms"], receipt["finished_ms"]), (pair_start, 3000))
                        self.assertEqual(receipt["status"], comparison["status"])
                        suite.assert_called_once()
                if failed or combined_fails:
                    recorder.group.assert_not_called()
                else:
                    kind, args, expected = recorder.group.call_args.args
                    self.assertEqual((kind, expected), ("pipeline.release_group_record", 7))
                    saved = folder / f"GROUP-COMPARISON-{args['comparison_sha256']}.json"
                    self.assertNotIn("started_ms", json.loads(saved.read_text()))
                    self.assertEqual(receipt["comparison_sha256"], args["comparison_sha256"])
                    self.assertIn(receipt, [json.loads(p.read_text()) for p in folder.glob("GROUP-TIMING-*.json")])
                    return args["comparison_sha256"]

            first = attempt()
            self.assertEqual(attempt(pair_start=2200), first)
            attempt(failed=7)
            attempt(combined_fails=True)

    def test_group_source_scheduler_refuses_inside_a_lane_admission(self):
        with patch.object(release_group, "inside_admission", return_value=True):
            with self.assertRaisesRegex(release_group.Refused, "directly"):
                release_group.compare_with_sources({}, None, None, {}, 0)

    def test_a_failed_final_group_recheck_names_both_items_and_keeps_timing(self):
        with tempfile.TemporaryDirectory() as root:
            work = Path(root).resolve()
            settings = {"work": str(work), "live": str(work / "live")}
            spec = {"kind": "ordinary", "items": [4, 7], "source_piece_ids": ["p-first", "p-second"],
                    "base": BASE, "source": CANDIDATE, "wt": str(work / "carry")}
            folder = release_group.group_folder(work, spec)
            folder.mkdir()
            receipt = {"status": "failed", "reason": "A case failed", "started_ms": 100, "finished_ms": 200}
            with patch.object(release_group, "Recorder"), patch.object(release_group, "current_options"), \
                    patch.object(release_group, "checked_group", return_value=({}, {})), \
                    patch.object(release_group, "_head", side_effect=[BASE, CANDIDATE] * 2), \
                    patch.object(release_group, "run_suite", return_value=(receipt, "digest")):
                with self.assertRaisesRegex(release_group.Refused, "items 4 and 7"):
                    release_group.compare_selected(settings, folder, work, spec)
            self.assertEqual(json.loads((work / "comparison.json").read_text()),
                             dict(receipt, items=[4, 7], base_commit=BASE, candidate_commit=CANDIDATE,
                                  node_output_sha256="digest"))

    def test_group_requires_both_approved_parents_and_the_unmodified_merge_tree(self):
        with tempfile.TemporaryDirectory() as folder:
            repo = Path(folder)

            def git(*arguments):
                return subprocess.check_output(["git", "-C", folder, *arguments], text=True).strip()

            git("init", "-q", "-b", "main")
            git("config", "user.name", "Release group fixture")
            git("config", "user.email", "release-group@example.invalid")
            git("commit", "-qm", "Live", "--allow-empty")
            base = git("rev-parse", "HEAD")
            sources = []
            for name in ("first", "second"):
                git("checkout", "-qb", name, base)
                (repo / name).write_text(name + "\n")
                git("add", name)
                git("commit", "-qm", name)
                sources.append({"base": base, "carry": git("rev-parse", "HEAD")})
            first, second = [source["carry"] for source in sources]
            tree = git("merge-tree", "--write-tree", first, second)
            candidate = git("commit-tree", tree, "-p", first, "-p", second, "-m", "Group")
            self.assertEqual(release_group.verify_carry(repo, candidate, base, sources), (tree, None))
            with self.assertRaisesRegex(release_group.Refused, "parents, in order"):
                release_group.verify_carry(repo, candidate, base, sources[::-1])
            altered = git("commit-tree", second + "^{tree}", "-p", first, "-p", second, "-m", "Omit first")
            with self.assertRaisesRegex(release_group.Refused, "changes the tree"):
                release_group.verify_carry(repo, altered, base, sources)

    def test_group_landing_rechecks_the_current_choice_and_exact_comparison_bytes(self):
        with tempfile.TemporaryDirectory() as root:
            folder = Path(root)
            sources = [{"piece_id": "first"}, {"piece_id": "second"}]
            spec = {"items": [4, 7], "source_piece_ids": ["first", "second"], "base": BASE,
                    "source": CANDIDATE, "tree": "c" * 40, "wt": root}
            comparison = {"status": "passed", "base_commit": BASE, "candidate_commit": CANDIDATE,
                          "tree": spec["tree"], "sources": sources}
            evidence = tool._json_bytes(comparison)
            digest = hashlib.sha256(evidence).hexdigest()
            path = folder / f"GROUP-COMPARISON-{digest}.json"
            path.write_bytes(evidence)
            offer = {"status": "ready", "plan_revision": 9, "message_id": "m-offer", "items": spec["items"],
                     "source_piece_ids": spec["source_piece_ids"], "base": BASE, "head": CANDIDATE}
            selected = {"option": "group", "status": "ready",
                        "group": {"comparison_sha256": digest, "sources": sources}}
            options = {"revision": 9, "selected": selected, "selected_offer": offer}
            with patch.object(release_group, "verify_carry", return_value=(spec["tree"], None)) as verify:
                self.assertEqual(release_group.checked_group(folder, spec, options, require_message=True),
                                 (dict(offer, comparison_sha256=digest), comparison))
                verify.assert_called_once_with(folder, CANDIDATE, BASE, sources)
            with self.assertRaisesRegex(release_group.Refused, "no longer offers"):
                release_group.checked_group(folder, spec, dict(options, revision=10), require_message=True)
            path.write_bytes(evidence + b" ")
            with self.assertRaisesRegex(release_group.Refused, "differs from"):
                release_group.checked_group(folder, spec, options, require_message=True)

    def test_group_recovery_requires_the_bound_verified_deploy_and_original_attempt(self):
        with tempfile.TemporaryDirectory() as root:
            work = Path(root).resolve()
            live = work / "live"
            live.mkdir()

            def git(*args, cwd=live):
                return subprocess.check_output(["git", "-C", str(cwd), *args], text=True, stderr=subprocess.PIPE).strip()

            git("init", "-q", "-b", "release")
            git("config", "user.name", "Release recovery fixture")
            git("config", "user.email", "recovery@example.invalid")
            git("commit", "-qm", "Live base", "--allow-empty")
            base = git("rev-parse", "HEAD")
            tree = git("rev-parse", "HEAD^{tree}")
            source = git("commit-tree", tree, "-p", base, "-m", "Chosen candidate")
            merge = git("commit-tree", tree, "-p", base, "-p", source, "-m", "Verified merge")
            git("reset", "--hard", merge)
            remote = work / "remote"
            remote.mkdir()
            git("init", "-q", "--bare", cwd=remote)
            git("push", "-q", str(remote), "HEAD:refs/heads/release")
            spec = {"kind": "ordinary", "items": [4, 7], "source_piece_ids": ["first", "second"],
                    "release": 14, "base": base, "source": source, "tree": tree}
            settings = {"work": str(work), "live": str(live), "remote": str(remote), "release_branch": "release"}
            folder = work / "4-7-land"
            attempt = folder / "attempts" / "original"
            attempt.mkdir(parents=True)
            (attempt / "node-suite.exit").write_text("0\n")
            evidence = folder / "deploy"
            evidence.mkdir()
            (folder / "ORDINARY-GROUP.json").write_bytes(tool._json_bytes({"merge_commit": merge}))
            start = folder / "DEPLOY-START.json"
            start.write_bytes(tool._json_bytes({"release": 14, "merge": merge, "base": base, "source": source,
                                                  "tree": tree, "attempt": str(attempt)}))
            (evidence / "10-verify.json").write_bytes(tool._json_bytes(
                {"root_status": 200, "cli_exit": 0, "server_alive": True, "runner_alive": True, "deployed_at": "time"}))
            (evidence / "06-migrate.json").write_bytes(tool._json_bytes(
                {"schema": "90", "skipped": True, "why": "compatible"}))
            record = {"release": 14, "commit": merge, "previous": base, "items": [4, 7],
                      "source": "deploy", "evidence": str(evidence), "deployed_at": "time"}
            with patch.object(release_group, "Recorder") as recorder:
                view = recorder.return_value.view
                view.return_value = {"items": [record]}
                expected = {"merge": merge, "schema": ("90", "90"), "attempt": attempt}
                self.assertEqual(release_group.verified_release(folder, settings, spec), expected)
                self.assertEqual(release_group.verified_release(folder, settings, spec), expected)
                self.assertEqual(view.call_count, 2)
                recorder.return_value.group.assert_not_called()
                view.return_value = {"items": [dict(record, items=[4])]}
                with self.assertRaisesRegex(release_group.Refused, "record differs"):
                    release_group.verified_release(folder, settings, spec)
                view.return_value = {"items": [{"release": 13, "commit": base}]}
                with self.assertRaisesRegex(release_group.Refused, "without this verified release record"):
                    release_group.verified_release(folder, settings, spec)
                start.unlink()
                self.assertIsNone(release_group.verified_release(folder, settings, spec))

    def test_resumed_group_uses_the_transferred_offer_and_refuses_a_new_hold(self):
        with tempfile.TemporaryDirectory() as root:
            folder = Path(root).resolve()
            merge, tree = "c" * 40, "d" * 40
            spec = {"items": [4, 7], "source_piece_ids": ["first", "second"], "base": BASE,
                    "source": CANDIDATE, "tree": tree, "wt": str(folder), "release": 14, "topic": "t-group"}
            sources = [{"piece_id": "first"}, {"piece_id": "second"}]
            comparison = {"status": "passed", "base_commit": BASE, "candidate_commit": CANDIDATE,
                          "tree": tree, "sources": sources}
            offer = {"status": "ready", "plan_revision": 9, "message_id": "m-offer", "items": spec["items"],
                     "source_piece_ids": spec["source_piece_ids"], "base": BASE, "head": CANDIDATE,
                     "comparison_sha256": hashlib.sha256(tool._json_bytes(comparison)).hexdigest()}
            (folder / "GROUP-PREMERGE.json").write_bytes(tool._json_bytes({"offer": offer, "comparison": comparison}))
            record = {"kind": "release", "release_number": 14, "commit": merge, "items": spec["items"],
                      "topic": {"id": "t-group"}, "landing_offer": dict(offer, merge_commit=merge)}
            recorder = Mock(settings={"workspace": "w"})
            recorder.view.return_value = {"item": {"piece": record, "stage": {"stage_id": "checks"}}}
            with patch.object(release_group, "verify_carry", return_value=(tree, None)) as verify:
                self.assertEqual(release_group.resumed_group(folder, spec, recorder, merge), (offer, comparison))
                verify.assert_called_once_with(folder, CANDIDATE, BASE, sources)
            recorder.view.assert_called_once_with("pipeline_item", {"workspace_id": "w", "number": 4})
            record["landing_offer"] = {"status": "held", "reason": "an Audit hold"}
            with self.assertRaisesRegex(release_group.Refused, "an Audit hold"):
                release_group.resumed_group(folder, spec, recorder, merge)

    def test_group_merge_gate_is_only_cleared_when_the_predecessor_is_still_remote(self):
        spec = {"base": BASE, "source": CANDIDATE, "pr": 12}
        offer = {"message_id": "m-offer", "plan_revision": 9}
        recorder = Mock(settings={"workspace": "w"})
        recorder.view.return_value = {"facts": {"release_options": {"revision": 9,
            "merge_gate": {"message_id": "m-offer", "base": BASE, "at_ms": 1000}}}}
        pr = {"number": 12, "baseRefName": "release", "headRefOid": CANDIDATE, "baseRefOid": BASE}
        with patch.object(release_group, "premerge_packet", return_value=(offer, {})):
            read_remote = Mock(return_value=CANDIDATE)
            release_group.clear_unmerged_gate(Path("/fixture"), spec, recorder, dict(pr, state="MERGED"),
                                              "release", read_remote, identity="restart")
            read_remote.assert_not_called()
            with self.assertRaisesRegex(release_group.Refused, "still name the predecessor"):
                release_group.clear_unmerged_gate(Path("/fixture"), spec, recorder, dict(pr, state="OPEN"),
                                                  "release", read_remote, identity="restart")
            recorder.group.assert_not_called()
            read_remote.return_value = BASE
            release_group.clear_unmerged_gate(Path("/fixture"), spec, recorder, dict(pr, state="OPEN"),
                                              "release", read_remote, identity="restart")
            recorder.group.assert_called_once_with("pipeline.release_group_merge_gate",
                {"action": "clear", "message_id": "m-offer", "at_ms": 1000}, 9, identity="restart")

    def test_recovery_before_combine_requires_the_exact_admitted_offer(self):
        spec = {"items": [4, 7]}
        offer, comparison = {"message_id": "m-offer"}, {"status": "passed"}
        recorder = Mock(settings={"workspace": "w"})
        recorder.view.return_value = {"item": {"piece": {"kind": "piece"}}}
        with patch.object(release_group, "premerge_packet", return_value=(offer, comparison)), patch.object(
            release_group, "current_options", return_value={"merge_gate": {"message_id": "m-offer"}},
        ) as options, patch.object(release_group, "checked_group", return_value=(offer, comparison)):
            self.assertEqual(release_group.resumed_group(Path("/fixture"), spec, recorder, BASE), (offer, comparison))
            options.return_value = {"merge_gate": {"message_id": "m-other"}}
            with self.assertRaisesRegex(release_group.Refused, "exact admitted group offer"):
                release_group.resumed_group(Path("/fixture"), spec, recorder, BASE)

    def test_restored_merge_clears_only_the_exact_preserved_reservation(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            repo, live, origin = root / "repo", root / "live", root / "origin.git"

            def git(directory, *args):
                return subprocess.check_output(["git", "-C", str(directory), "-c", "user.name=fixture",
                                                "-c", "user.email=fixture@example.invalid",
                                                "-c", "commit.gpgsign=false", *args], text=True).strip()

            git(root, "init", "-q", "--bare", str(origin))
            git(root, "init", "-q", str(repo))
            git(repo, "commit", "-qm", "Live", "--allow-empty")
            base, tree = git(repo, "rev-parse", "HEAD"), git(repo, "rev-parse", "HEAD^{tree}")
            head = git(repo, "commit-tree", tree, "-p", base, "-m", "Group candidate")
            merge = git(repo, "commit-tree", tree, "-p", base, "-p", head, "-m", "Group release")
            release_ref, archive_ref = "refs/heads/release", "refs/heads/archive"
            git(repo, "push", "-q", str(origin), f"{base}:{release_ref}", f"{head}:{archive_ref}")
            git(root, "clone", "-q", "--branch", "release", str(origin), str(live))
            spec = {"items": [4, 7], "source_piece_ids": ["first", "second"], "kind": "ordinary",
                    "base": base, "source": head, "tree": tree, "release": 14, "pr": 12}
            folder = release_group.group_folder(root, spec)
            folder.mkdir()
            pr = {"number": 12, "baseRefName": "release", "headRefOid": head, "state": "MERGED",
                  "mergeCommit": {"oid": merge}}
            (folder / "MERGED.json").write_text(json.dumps(pr))
            comparison = {"status": "passed", "base_commit": base, "candidate_commit": head, "tree": tree,
                          "sources": [{"number": 4, "piece_id": "first"}, {"number": 7, "piece_id": "second"}]}
            offer = {"message_id": "m-offer", "plan_revision": 9, "items": [4, 7],
                     "source_piece_ids": ["first", "second"], "base": base, "head": head,
                     "comparison_sha256": hashlib.sha256(tool._json_bytes(comparison)).hexdigest()}
            (folder / "GROUP-PREMERGE.json").write_bytes(tool._json_bytes({"offer": offer, "comparison": comparison}))
            gate = {"message_id": "m-offer", "by": "builder", "base": base, "at_ms": 1000}
            options = {"revision": 9, "merge_gate": gate}
            rows = {4: {"piece": {"id": "first"}, "stage": {"stage_id": "wait"}},
                    7: {"piece": {"id": "second"}, "stage": {"stage_id": "wait"}}}

            def view(name, args):
                if name == "pipeline_item":
                    return {"item": rows[args["number"]]}
                if name == "releases":
                    return {"items": [{"release": 13, "commit": base}]}
                return {"facts": {"release_options": options}}

            def clear(*args, **kwargs):
                del options["merge_gate"]
                return {"changed": True}

            recorder = Mock(settings={"work": root, "clone": repo, "live": live, "remote": str(origin),
                                      "repo": "example/repo", "release_branch": "release", "workspace": "w",
                                      "seat": "builder"})
            recorder.view.side_effect = view
            recorder.group.side_effect = clear
            with patch.object(release_group.github_commands, "read_command", return_value=json.dumps(pr)):
                with self.assertRaisesRegex(release_group.Refused, "archive must name the merge"):
                    release_group.clear_restored_gate(folder, spec, recorder, archive_ref)
                git(repo, "push", "-q", str(origin), f"{merge}:{archive_ref}", f"{merge}:{release_ref}")
                with self.assertRaisesRegex(release_group.Refused, "release branch must name the predecessor"):
                    release_group.clear_restored_gate(folder, spec, recorder, archive_ref)
                git(repo, "push", "-q", "--force", str(origin), f"{base}:{release_ref}")
                marker = folder / "DEPLOY-START.json"
                marker.touch()
                with self.assertRaisesRegex(release_group.Refused, "reached Combine or deploy"):
                    release_group.clear_restored_gate(folder, spec, recorder, archive_ref)
                marker.unlink()
                rows[7]["stage"]["stage_id"] = "checks"
                with self.assertRaisesRegex(release_group.Refused, "no longer has its source piece in Wait"):
                    release_group.clear_restored_gate(folder, spec, recorder, archive_ref)
                rows[7]["stage"]["stage_id"] = "wait"
                recorder.group.assert_not_called()
                self.assertEqual(release_group.clear_restored_gate(folder, spec, recorder, archive_ref),
                                 {"merge": merge, "changed": True})
                self.assertEqual(release_group.clear_restored_gate(folder, spec, recorder, archive_ref),
                                 {"merge": merge, "changed": False})
            recorder.group.assert_called_once_with("pipeline.release_group_merge_gate",
                {"action": "clear", "message_id": "m-offer", "at_ms": 1000}, 9, identity=f"restored-group:{merge}")
            recorder.reconcile_group.assert_called_once_with("pipeline.release_group_merge_gate",
                {"action": "clear", "message_id": "m-offer", "at_ms": 1000}, 9, identity=f"restored-group:{merge}")
            saved = json.loads((folder / f"GROUP-RESTORED-{merge}.json").read_text())
            self.assertEqual(saved["refs"], {archive_ref: merge, release_ref: base})
            self.assertEqual(git(live, "rev-parse", "HEAD"), base)

    def test_recorded_group_runs_only_publication_and_skips_a_completed_publication(self):
        with tempfile.TemporaryDirectory() as root:
            folder = Path(root)
            (folder / "SPEC.json").write_text('{"release":14,"items":[4,7]}')
            verified = {"attempt": folder / "attempts" / "original"}
            with patch.object(release_group.config, "load", return_value={}), patch.object(
                release_group, "verified_release", return_value=verified
            ), patch.object(release_group.subprocess, "run", return_value=subprocess.CompletedProcess([], 0)) as run:
                self.assertEqual(release_group.publish_recorded(folder), 0)
                launched, = run.call_args.args
                self.assertEqual(launched[2:], ("4", str(verified["attempt"]), "--verified-group"))
                publication = folder / "publish-original"
                publication.mkdir()
                (publication / "published-release").write_text("14\n")
                run.return_value = subprocess.CompletedProcess([], 3)
                self.assertEqual(release_group.publish_recorded(folder), 6)
                self.assertEqual(run.call_count, 2)
                (publication / "postpublication-complete").write_text("14\n")
                self.assertEqual(release_group.publish_recorded(folder), 0)
                self.assertEqual(run.call_count, 2)

    def test_a_refused_preflight_never_records_an_ordinary_path(self):
        args = tool.reading({"status": "refused", "count": "ordinary", "live_commit": BASE,
                             "refusal": "The proposed merge must use live as its first parent"},
                            BASE, CANDIDATE, OBSERVATION)
        self.assertEqual(args["path"], "uncertain")
        self.assertIn("first parent", args["refusal"])
        self.assertEqual(args["observation"], OBSERVATION)

    def test_a_judged_report_keeps_guarded_paths_and_waiting_item_numbers(self):
        report = {"status": "ready for early checks", "count": "single", "live_commit": BASE,
                  "guarded_paths": ["tools/deploy.py"], "observed_waiters": [{"items": [5, 3]}, {"items": [5]}]}
        args = tool.reading(report, BASE, CANDIDATE, OBSERVATION)
        self.assertEqual(args["path"], "judged")
        self.assertEqual(args["blocking_waiters"], [3, 5])
        self.assertEqual(args["guarded_paths"], ["tools/deploy.py"])
        self.assertIn("Protected Verdict", args["evidence_required"])
        with self.assertRaisesRegex(tool.Refused, "Live moved"):
            tool.reading(report, "c" * 40, CANDIDATE, OBSERVATION)

    def test_a_release_after_a_lost_reply_still_recovers_the_original_write_first(self):
        binding = {"instance_id": "i", "actor_id": "builder", "authority_id": "own", "authority_epoch": "epoch"}
        observe = {"instance_id": "i", "workspace_id": "w", "piece_id": "p", "observation": OBSERVATION}
        report = {"status": "ready for early checks", "count": "ordinary", "live_commit": BASE}
        got = []
        calls = []

        def cli(args, input=None):
            tail = args[-2:]
            if args[-1] == "binding":
                return _answer({"v": 1, "binding": binding})
            if tail == ["view", "-"]:
                query = json.loads(input)
                self.assertEqual(query["binding"], binding)
                if query["view"]["name"] == "operation":
                    calls.append(("recover", query["view"]["args"]["operation_id"]))
                    return _answer({"instance_id": "i", "status": "committed", "recorded": True,
                                    "result": {"landing_path": {"path": "ordinary"}}})
                calls.append(("observe", None))
                if got:
                    return _answer(dict(observe, observation=dict(OBSERVATION, release_count=13)))
                return _answer(observe)
            if args[0] == "git":
                return subprocess.CompletedProcess(args, 0, BASE.encode(), b"")
            if any(arg.endswith("admission_preflight.py") for arg in args):
                return _answer(report)
            self.assertEqual(args[-2], "command")
            got.append(Path(args[-1]).read_bytes())
            command = json.loads(got[-1])["command"]
            calls.append(("write", command["operation_id"]))
            if len(got) == 1:
                raise subprocess.TimeoutExpired(args, 120)
            return _answer({"status": "committed", "recorded": True,
                            "result": {"landing_path": {"path": "ordinary"}}})

        with tempfile.TemporaryDirectory() as folder:
            settings = {"seat": "builder", "coordinator": folder, "work": folder, "live": folder,
                        "workspace": "w", "guard": "guard.json"}
            with patch.object(tool.config, "cli", return_value=["bound-cli"]), patch.object(tool, "_run", side_effect=cli):
                recorder = tool.Recorder(settings)
                with self.assertRaisesRegex(tool.Refused, "Read operation landing-path-"):
                    recorder.record("p", CANDIDATE, folder, [9])
                self.assertEqual(recorder.record("p", CANDIDATE, folder, [9]), {"path": "ordinary"})
            first, second = [json.loads(request)["command"] for request in got]
            self.assertNotEqual(first["operation_id"], second["operation_id"])
            self.assertEqual(calls, [("observe", None), ("write", first["operation_id"]),
                                     ("recover", first["operation_id"]), ("observe", None),
                                     ("write", second["operation_id"])])
            self.assertEqual(second["args"]["observation"]["release_count"], 13)

    def test_release_refresh_rereads_only_visible_pieces_with_stale_readings(self):
        recorder = object.__new__(tool.Recorder)
        recorder.settings = {"workspace": "w", "clone": "/exact/clone"}
        page = {"workspace_id": "w", "pieces": [
            {"id": "p1", "items": [1, 2], "landing_path": {"needs_checking_again": True, "candidate_commit": CANDIDATE}},
            {"id": "p2", "landing_path": {"needs_checking_again": False}}, {"id": "p3", "landing_path": None},
        ]}
        with patch.object(recorder, "view", return_value=page), patch.object(
                recorder, "record", return_value={"path": "uncertain"}) as record:
            self.assertEqual(recorder.refresh(), 0)
        record.assert_called_once_with("p1", CANDIDATE, "/exact/clone", [1, 2], refresh_chart=False)

    def chart_recorder(self, folder):
        recorder = object.__new__(tool.Recorder)
        recorder.cli = ["bound-cli"]
        recorder.binding = {"instance_id": "i", "actor_id": "builder"}
        recorder.work = Path(folder)
        recorder.settings = {"workspace": "w", "release_chart_cover": "m-chart"}
        return recorder

    def settle_chart_trigger(self, recorder, operation, changed=True):
        folder = recorder.work / operation
        folder.mkdir(exist_ok=True)
        pending = folder / "pending.json"
        pending.touch()
        recorder._settle(pending, operation, {"status": "committed", "result": {"changed": changed}})

    def test_identical_readings_and_settled_release_replays_do_not_write_the_chart(self):
        with tempfile.TemporaryDirectory() as folder:
            recorder = self.chart_recorder(folder)
            with patch.object(tool, "_run", return_value=_answer({})) as call, patch.object(
                    recorder, "view", return_value={"items": [{"release": 12, "commit": BASE}]}):
                self.settle_chart_trigger(recorder, "unchanged", changed=False)
                self.assertTrue(recorder.refresh_chart())
                call.assert_not_called()
                self.settle_chart_trigger(recorder, "reading")
                self.assertTrue(recorder.refresh_chart())
                self.settle_chart_trigger(recorder, "reading")
                self.assertTrue(recorder.refresh_chart())
                self.assertEqual(call.call_count, 1)
                self.assertEqual(call.call_args.args[0][-5:],
                                 ["cover", "m-chart", "--release-chart", "w", "--release-chart-on-change"])
                self.assertTrue(recorder.refresh_chart(release=True))
                self.assertTrue(recorder.refresh_chart(release=True))
                self.assertEqual(call.call_count, 2)

    def test_a_lost_chart_answer_recovers_the_same_saved_request(self):
        with tempfile.TemporaryDirectory() as folder:
            recorder = self.chart_recorder(folder)
            self.settle_chart_trigger(recorder, "reading")

            def lost_answer(args):
                outbox = Path(args[args.index("--outbox") + 1])
                outbox.mkdir(parents=True)
                (outbox / "cli-original.request.json").write_text("{}")
                raise subprocess.TimeoutExpired(args, 120)

            with patch.object(tool, "_run", side_effect=lost_answer):
                self.assertFalse(recorder.refresh_chart())
            with patch.object(tool, "_run", return_value=_answer({})) as recovered:
                self.assertTrue(recorder.refresh_chart())
                self.assertTrue(recorder.refresh_chart())
                recovered.assert_called_once()
                self.assertEqual(recovered.call_args.args[0][-2:], ["retry", "cli-original"])

    def test_a_confirmed_chart_conflict_reads_a_new_snapshot(self):
        with tempfile.TemporaryDirectory() as folder:
            recorder = self.chart_recorder(folder)
            self.settle_chart_trigger(recorder, "reading")
            attempts = []

            def cover(args):
                self.assertEqual(args[-5:], ["cover", "m-chart", "--release-chart", "w", "--release-chart-on-change"])
                outbox = Path(args[args.index("--outbox") + 1])
                attempts.append(outbox)
                outbox.mkdir(parents=True)
                if len(attempts) == 1:
                    return _answer({"error": {"code": "REVISION_CONFLICT", "message": "The cover changed"}}, 2)
                return _answer({})

            with patch.object(tool, "_run", side_effect=cover):
                self.assertTrue(recorder.refresh_chart())
                self.assertTrue(recorder.refresh_chart())
            self.assertEqual([attempt.name for attempt in attempts], ["0", "1"])

    def test_two_committed_readings_serialize_chart_snapshots(self):
        with tempfile.TemporaryDirectory() as folder:
            first, second = self.chart_recorder(folder), self.chart_recorder(folder)
            captured, later_committed, finish = Event(), Event(), Event()
            live, saved = ["first waiting on Audit"], []
            self.settle_chart_trigger(first, "first")

            def cover(args):
                self.assertEqual(args[-5:], ["cover", "m-chart", "--release-chart", "w", "--release-chart-on-change"])
                snapshot = list(live)
                if len(snapshot) == 1:
                    captured.set()
                    self.assertTrue(finish.wait(5))
                saved.append(snapshot)
                return _answer({})

            def later():
                live.append("second waiting on the slot")
                later_committed.set()
                self.settle_chart_trigger(second, "second")
                return second.refresh_chart()

            with patch.object(tool, "_run", side_effect=cover), ThreadPoolExecutor(max_workers=2) as workers:
                older = workers.submit(first.refresh_chart)
                self.assertTrue(captured.wait(5))
                newer = workers.submit(later)
                self.assertTrue(later_committed.wait(5))
                finish.set()
                self.assertTrue(older.result(timeout=5))
                self.assertTrue(newer.result(timeout=5))
            self.assertEqual(saved, [["first waiting on Audit"], live])

    def test_an_interrupted_receipt_keeps_the_original_pending_request_recoverable(self):
        recorder = object.__new__(tool.Recorder)
        answer = {"status": "committed", "recorded": True, "result": {"landing_path": {"path": "ordinary"}}}
        with tempfile.TemporaryDirectory() as folder:
            pending = Path(folder) / "pending.json"
            pending.write_bytes(b'{"request":"original"}\n')
            receipt = Path(folder) / "operation.receipt.json"
            with patch.object(tool.os, "fsync", side_effect=OSError("save interrupted")):
                with self.assertRaisesRegex(OSError, "save interrupted"):
                    recorder._settle(pending, "operation", answer)
            self.assertFalse(receipt.exists())
            self.assertEqual(pending.read_bytes(), b'{"request":"original"}\n')
            recorder._settle(pending, "operation", answer)
            self.assertEqual(json.loads(receipt.read_bytes()), answer)
            self.assertFalse(pending.exists())

    def test_restored_group_retry_settles_only_the_recorded_original_clear(self):
        with tempfile.TemporaryDirectory() as folder:
            recorder = self.chart_recorder(folder)
            recorder.binding.update(authority_id="authority", authority_epoch="epoch")
            kind = "pipeline.release_group_merge_gate"
            args = {"action": "clear", "message_id": "m-offer", "at_ms": 1000}
            answer = {"status": "committed", "recorded": True, "result": {"changed": True, "merge_gate": None}}
            with patch.object(recorder, "_send", side_effect=tool.Refused("first response lost")) as send, patch.object(
                    recorder, "view", side_effect=({"status": "unknown"}, answer)) as view:
                with self.assertRaisesRegex(tool.Refused, "first response lost"):
                    recorder.group(kind, args, 9, identity="archive")
                pending, = Path(folder).glob("*/pending.json")
                operation = json.loads(pending.read_bytes())["command"]["operation_id"]
                recorder.reconcile_group(kind, args, 9, identity="other")
                view.assert_not_called()
                recorder.reconcile_group(kind, args, 9, identity="archive")
                self.assertTrue(pending.is_file())
                recorder.reconcile_group(kind, args, 9, identity="archive")
                view.assert_called_with("operation", {"operation_id": operation})
                send.assert_called_once()
            self.assertFalse(pending.exists())
            self.assertEqual(json.loads(pending.with_name(operation + ".receipt.json").read_bytes()), answer)
            self.assertEqual(len(list((Path(folder) / "chart").rglob("*.pending"))), 1)

    def test_approved_comparison_records_the_suite_outcome_for_the_carry_read_before_running(self):
        observation = dict(OBSERVATION, approval={"at_ms": 1, "seq": 2})
        carry = "c" * 40
        reading = {"path": "ordinary", "needs_checking_again": False, "base_commit": BASE, "carry_commit": carry,
                   "candidate_commit": CANDIDATE}
        state = {"observation": observation, "freeze": {"head_commit": carry}, "landing_path": reading}
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            spec = {"wt": str(folder / "carry"), "kind": "ordinary", "piece": "p",
                    "approved_head": carry, "review_head": carry, "source": carry, "base": BASE}
            (folder / "SPEC.json").write_text(json.dumps(spec))
            (folder / "PRE-MERGE.json").write_text(json.dumps({"candidate": CANDIDATE}))
            (folder / "ITEM-PRELAND.json").write_text(json.dumps({"item": {"piece": {"kind": "piece"}}}))
            receipts = folder / "results"
            output = subprocess.CompletedProcess([], 3, b"carry: tests 1000 pass 999 fail 1\n"
                                                 b"NEW FAILURES on the carry (not on live):\nExample\n")
            with patch.object(compare_ordinary.config, "load", return_value={"live": folder / "live"}), patch.object(
                    compare_ordinary, "_head", side_effect=[carry, BASE, carry, BASE]), patch.object(
                    compare_ordinary, "Recorder") as recorder, patch.object(compare_ordinary.subprocess, "run",
                                                                            return_value=output) as suite:
                recorder.return_value.path_state.return_value = state
                self.assertEqual(compare_ordinary.compare(folder, receipts, early=True), 3)
                suite.assert_called_once()
                recorder.return_value.compare.assert_called_once_with("p", state, {
                    "status": "failed", "reason": "NEW FAILURES on the carry (not on live):\nExample"}, receipts / "comparison.json")
                evidence = json.loads((receipts / "comparison.json").read_text())
                self.assertEqual((evidence["base_commit"], evidence["carry_commit"], evidence["exit"]), (BASE, carry, 3))
            with patch.object(compare_ordinary.config, "load", return_value={"live": folder / "live"}), patch.object(
                    compare_ordinary, "_head", side_effect=[carry, BASE]), patch.object(
                    compare_ordinary, "Recorder") as recorder, patch.object(compare_ordinary.subprocess, "run") as suite:
                recorder.return_value.path_state.return_value = dict(state, observation=OBSERVATION)
                self.assertEqual(compare_ordinary.compare(folder, receipts, early=True), 0)
                suite.assert_not_called()
