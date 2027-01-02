from __future__ import annotations

"""The real cover CLI prints typed and retained legacy refresh records (885)."""

import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import time
import uuid

from aim_next.cover_refresh import QUIET_MS
from aim_next.profile import write_profile
from aim_next.cover_values import COVER_SECTIONS
from reader_fixture import ReaderCase


MISSING = "TLDR_MISSING: add --stands: one sentence the reader needs first\n"


class CoverCLI885Case(ReaderCase):
    def setUp(self):
        super().setUp()
        self.root = self.opening["id"]
        self.participation("agent-b", True)
        self.cover("Original cover", 0)
        self.profile = Path(self.temp.name) / "reader.json"
        write_profile(self.profile, str(self.path.resolve()), "test-instance", "agent-a",
                      binding=self.binding)

    def cover(self, words, revision):
        return self.committed(self.command("stack.cover", {"nature": "Tracking", "stands": words},
            target={"message_id": self.root}, expected={"cover_revision": revision}, actor="agent-b"))

    def refresh(self):
        return self.store.view("agent-a", "dossier_cover", {"message_id": self.root})["refresh"]

    def cli(self, *options, warning="", source=None):
        argv = [sys.executable, "-I", "-X",
                "pycache_prefix=" + str(Path(self.temp.name) / ("cache-" + uuid.uuid4().hex)),
                str(Path(__file__).resolve().parents[1] / "bin/aim-next"),
                "--profile", str(self.profile), "cover", source or self.root, *options]
        result = subprocess.run(argv, text=True, capture_output=True, timeout=15)
        print(json.dumps({"case": self._testMethodName, "argv": argv, "exit": result.returncode,
                          "stdout": result.stdout, "stderr": result.stderr}), flush=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stderr, warning)
        return result.stdout

    def test_reads_typed_pending_and_completed_refresh(self):
        record = self.committed(self.command("stack.cover_refresh", target={"message_id": self.root},
            expected={"cover_revision": 1}, actor="agent-a"))["refresh"]
        self.assertNotIn("request_message_id", record)
        request = record["request_id"]
        self.assertIn("cover refresh pending: agent-b (request %s, observed revision 1)" % request, self.cli())
        self.cover("Updated cover", 1)
        completed = self.refresh()
        self.assertEqual((completed["state"], completed["request_id"]), ("completed", request))
        output = self.cli()
        self.assertIn("cover refresh completed: agent-b (request %s, observed revision 1)" % request, output)
        self.assertIn("stands: Updated cover", output)

    def test_reads_legacy_refresh_and_prints_coalesced_refresh(self):
        # Retained pre829 shape from actual153 cover_refresh.py. Seed the
        # historical act in this disposable store; no migration is claimed here.
        request = self.committed(self.command("message.post", {"body": "Legacy refresh request"},
            target={"topic_id": "t1"}))["message_id"]
        # A quiet request would be replaced. Keep this one inside the coalescing window.
        asked_ms = time.time_ns() // 1_000_000
        legacy = {"state": "pending", "operation_id": "legacy-refresh", "by": "owner",
                  "observed_revision": 1, "recipient": "agent-b", "request_message_id": request,
                  "at_ms": asked_ms, "completed_revision": None}
        with sqlite3.connect(str(self.path)) as db:
            db.execute("INSERT INTO message_acts(kind,message_id,topic_id,seq,owner,actor_id,value,at_ms,revision) "
                       "SELECT 'cover_refresh',id,topic_id,seq,'','owner',?,?,1 FROM messages WHERE id=?",
                       (json.dumps(legacy), asked_ms, self.root))
        expected = dict(legacy, phase="asked", quiet_at_ms=asked_ms + QUIET_MS)
        self.assertEqual(self.refresh(), expected)
        self.assertIn("cover refresh pending: agent-b (request %s, observed revision 1)" % request, self.cli())
        self.assertIn("awaiting a new cover from agent-b (request %s, observed revision 1)" % request,
                      self.cli("--refresh", "--operation", "coalesce-legacy"))
        self.assertEqual(self.refresh(), expected)
        self.assertEqual(self.sql("SELECT count(*) FROM refresh_requests"), [(0,)])

    def test_refresh_prints_committed_request_and_retry_keeps_it(self):
        output = self.cli("--refresh", "--operation", "refresh-cli-885")
        record = self.refresh()
        request = record["request_id"]
        self.assertNotIn("request_message_id", record)
        self.assertEqual(output, "awaiting a new cover from agent-b (request %s, observed revision 1)\n" % request)
        receipt = self.store.view("agent-a", "operation", {"operation_id": "refresh-cli-885"})
        self.assertEqual(receipt["result"]["refresh"], record)
        self.assertEqual(self.cli("--refresh", "--operation", "refresh-cli-885"), output)
        self.assertEqual(self.store.view("agent-a", "operation", {"operation_id": "refresh-cli-885"}), receipt)
        self.assertEqual(self.sql("SELECT id FROM refresh_requests"), [(request,)])
        self.assertEqual(self.sql("SELECT count(*) FROM deliveries WHERE request_id=?", (request,)), [(1,)])

    def test_refresh_missing_lead_warns_but_records_the_request(self):
        target = {"message_id": self.root}
        self.committed(self.command("stack.cover", {"stands": "", "sections": {"what": "Review is ready."}},
                                    target=target, expected={"cover_revision": 1}, actor="agent-b"))
        output = self.cli("--refresh", "--operation", "refresh-missing-908", warning=MISSING)
        self.assertIn("awaiting a new cover", output)
        self.assertEqual(self.refresh()["state"], "pending")

    def test_echoes_shared_cover_shape_fixtures(self):
        source = self.committed(self.command("message.post", {
            "body": "Choose a review time.", "reply_to": self.root,
            "reply_without_quote": "The review is for the whole dossier.",
        }, target={"topic_id": "t1"}, actor="agent-a"))["message_id"]
        fixtures = Path(__file__).with_name("cover_shapes")
        revision = 1
        for shape in ("checks", "track", "strip", "bars"):
            data = json.loads((fixtures / (shape + ".json")).read_text(encoding="utf-8"))
            for example in data["cases"]:
                with self.subTest(shape=shape, example=example["name"]):
                    field = example["field"]
                    markdown = "\n".join(example["markdown"])
                    options = ["--stands", markdown if field == "stands" else ""]
                    for section in COVER_SECTIONS:
                        options.extend(["--" + section, markdown if field == section else ""])
                    wait = example.get("open_wait")
                    if wait:
                        options.extend(["--waits", wait["text"], "--default", wait["default"]])
                    else:
                        options.append("--no-waits")
                    output = self.cli("--expected", str(revision), *options, source=source if wait else None,
                                      warning="" if field in {"stands", "settled"} else MISSING)
                    revision += 1

                    if field == "stands":
                        self.assertIn("  stands: " + markdown + "\n", output)
                    else:
                        self.assertIn("  " + field.title() + ": " + markdown.splitlines()[0] + "\n", output)
                    if wait:
                        self.assertIn(wait["text"], output)
                        self.assertNotIn("warning: no next step", output)

                    expected = example["shape"]
                    summaries = [line for line in output.splitlines() if line.startswith("  ") and
                                 (": checks," in line or ": track," in line)]
                    if expected and shape == "checks":
                        self.assertEqual(summaries, [f"  {expected['heading']}: checks, {expected['progress']}"])
                    elif expected and shape == "track":
                        steps = sum(line.startswith("|") for line in example["markdown"]) - 2
                        self.assertEqual(summaries, [f"  {expected['heading']}: track, {steps} steps, at {expected['current']}"])
                        self.assertNotIn("warning: no next step", output)
                    else:
                        self.assertEqual(summaries, [])
                    if "warnings" in example:
                        warnings = [line.strip() for line in output.splitlines() if line.startswith("  warning:")]
                        self.assertEqual(warnings, example["warnings"])

    def test_echoes_shared_row_choice_fixtures_for_the_reader_who_has_an_ask(self):
        from aim_next.cover_echo import cover_echo

        fixture = Path(__file__).with_name("cover_shapes") / "row-choices.json"
        cases = json.loads(fixture.read_text(encoding="utf-8"))["cases"]
        waiting = {"actor_id": "agent-a", "ask_id": "ask", "revision": 1}
        for example in cases:
            with self.subTest(example=example["name"]):
                count = len(example["rows"])
                expected = [f"  what: row choices, {count} {'row' if count == 1 else 'rows'}"] if count else []
                cover = {"stands": "", "payload": None, "waiting": [waiting],
                         "sections": [{"key": "what", "text": "\n".join(example["markdown"])}]}
                echoes = lambda snapshot, reader: [
                    line for line in cover_echo(snapshot, reader) if ": row choices," in line
                ]
                self.assertEqual(echoes(cover, "agent-a"), expected)
                self.assertEqual(echoes(cover, "agent-b"), [])
                self.assertEqual(echoes(dict(cover, waiting=[]), "agent-a"), [])
