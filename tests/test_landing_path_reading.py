from __future__ import annotations

import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from tools.landing import landing_path_reading as tool


BASE = "a" * 40
CANDIDATE = "b" * 40
OBSERVATION = {"piece_revision": 4, "freeze_revision": 2, "approval": None, "release_count": 12}


def _answer(value, exit_code=0):
    return subprocess.CompletedProcess([], exit_code, json.dumps(value).encode(), b"")


class LandingPathReadingCase(unittest.TestCase):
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
        record.assert_called_once_with("p1", CANDIDATE, "/exact/clone", [1, 2])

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
