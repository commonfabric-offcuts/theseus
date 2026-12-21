from __future__ import annotations

"""Cover write descriptions use the original CLI request and Core receipt."""

import json
import shlex
from pathlib import Path
from unittest import mock

from aim_next import Store
from test_agent_verbs import AgentVerbCase
from test_source_item_covers import Fixture as SourceCoverFixture


MISSING = "TLDR_MISSING: add --stands: one sentence the reader needs first\n"
LONG = "TLDR_LONG: keep the first sentence of --stands to 160 characters\n"


class CoverEcho428Case(SourceCoverFixture, AgentVerbCase):
    def write(self, root, *options, warning=None):
        code, output, error = self.run_cli("cover", root, "--nature", "Tracking", *options)
        if warning is None:
            stands = options[options.index("--stands") + 1] if "--stands" in options else None
            warning = "" if stands else MISSING
        self.assertEqual((code, error), (0, warning), (output, error))
        return output

    def test_named_fields_and_committed_item_stages_use_the_existing_round_trip(self):
        root = self.post("Two tasks with different stages")
        drafting = self.file("Prepare the draft", root)
        reviewing = self.file("Review the draft", root)
        self.start(drafting)
        self.start(reviewing, stage="review")

        track = ("| Step | State |\n| --- | --- |\n| Draft | done |\n| Tests | done |\n"
                 "| Ready to merge | now |\n| Release | next |")
        lookups = []
        original_view = Store.view

        def counted_view(store, actor, name, args):
            lookups.append((name, args))
            return original_view(store, actor, name, args)

        with mock.patch.object(Store, "view", counted_view):
            output = self.write(root, "--what", "- [x] Draft\n- [X] Tests\n- [x] Review", "--when", track)
        self.assertEqual(lookups, [("capabilities", {}), ("dossier_cover", {"message_id": root})])
        self.assertIn("  what: checks, 3 of 3\n", output)
        self.assertIn("  when: track, 4 steps, at Ready to merge\n", output)
        self.assertIn(f"  item {drafting} · Prepare the draft · Build\n", output)
        self.assertIn(f"  item {reviewing} · Review the draft · Review\n", output)
        self.assertNotIn("warning: no next step", output)

        repeat = self.write(root, "--when", track)
        self.assertIn("revision 2", repeat)
        self.assertIn("  when: track, 4 steps, at Ready to merge\n", repeat)
        code, readback, error = self.run_cli("cover", root)
        self.assertEqual((code, error), (0, ""))
        self.assertIn("  When: | Step | State |\n", readback)
        self.assertNotIn(": track,", readback)

    def test_malformed_rows_have_source_line_numbers_and_escaped_pipes_stay_in_cells(self):
        root = self.post("Review the cover table")
        table = ("Notes first\n\n| Name | Detail |\n| --- | --- |\n"
                 "| One |\n| Two | Left \\| right |\n| Three | brief | extra |")
        output = self.write(root, "--what", table)
        warnings = [line.strip() for line in output.splitlines() if line.startswith("  warning:")]
        self.assertEqual(warnings, [
            "warning: what line 5 has 1 cell, header has 2",
            "warning: what line 7 has 3 cells, header has 2",
            "warning: no next step (no wait, payload or now)",
        ])

    def test_literal_examples_and_now_in_prose_do_not_count_as_a_next_step(self):
        root = self.post("Check the written examples")
        text = ("Now is a good time to revisit this.\n\n"
                "```md\nShow ```inner span```\n## Test table\n| Step | State |\n| --- | --- |\n"
                "| Example | now |\n| Too few |\n```\n\n"
                "~~~md\n## Test tasks\n- [x] Example only\n~~~")
        output = self.write(root, "--stands", text)
        self.assertIn("  warning: no next step (no wait, payload or now)\n", output)
        self.assertNotIn(": track,", output)
        self.assertNotIn(": checks,", output)
        self.assertNotIn("header has", output)

        source = self.post("Review time", actor="agent-a", reply_to=root)
        waiting = self.write(source, "--waits", "Choose a time?", "--default", "Tomorrow", warning="")
        self.assertNotIn("warning: no next step", waiting)
        payload = self.write(root, "--no-waits", "--payload", "Draft review", "--from", root, warning="")
        self.assertNotIn("warning: no next step", payload)

    def test_loose_tracks_and_box_boundaries_match_the_page_blocks(self):
        root = self.post("Review the authored sections")
        text = ("## Draft\t{folded}\n\n- [x] Draft done\n\n"
                "## Printout\n\n- [x] Sample\n  ┌───┐\n  │ B │\n  └───┘\n\n"
                "## Rollout\n\n- [x] Draft | state | note |\n"
                "  Step | State | Notes |\n  Release | now | ready |")
        output = self.write(root, "--stands", text)
        self.assertIn("  Draft: checks, 1 of 1\n", output)
        self.assertNotIn("  Printout: checks,", output)
        self.assertIn("  Rollout: track, 1 step, at Release\n", output)
        self.assertNotIn("warning: no next step", output)

    def test_table_owns_rows_that_look_like_headings(self):
        root = self.post("Review a table with optional outer pipes")
        text = "## Rollout\n\nStep | State\n--- | ---\n## Release | now"
        output = self.write(root, "--stands", text)
        self.assertIn("  Rollout: track, 1 step, at ## Release\n", output)
        self.assertNotIn("warning: no next step", output)

    def test_task_list_owns_items_that_look_like_table_headers(self):
        root = self.post("Review a list with pipe characters")
        text = ("- [x] Prep\n- [x] Draft | Step | State\n"
                "  --- | --- | ---\n  Detail | Publish | now")
        output = self.write(root, "--what", text)
        self.assertIn("  what: checks, 2 of 2\n", output)
        self.assertNotIn(": track,", output)
        self.assertIn("warning: no next step", output)

    def test_strip_and_bars_echo_use_the_renderer_fixtures(self):
        for shape in ("strip", "bars"):
            path = Path(__file__).parent / "cover_shapes" / (shape + ".json")
            for example in json.loads(path.read_text(encoding="utf-8"))["cases"]:
                with self.subTest(shape=shape, case=example["name"]):
                    root = self.post("Read the authored cover shape")
                    text = "\n".join(example["markdown"])
                    field = example["field"]
                    options = ["--" + field, text]
                    source = root
                    if "open_wait" in example:
                        wait = example["open_wait"]
                        options.extend(("--waits", wait["text"], "--default", wait["default"]))
                        source = self.post(wait["text"], actor="agent-a", reply_to=root)
                    output = self.write(source, *options)
                    echoes = [line.strip() for line in output.splitlines()
                              if ": strip" in line or ": bars" in line]
                    expected = example["shape"]
                    self.assertEqual(echoes, [expected["echo"]] if expected else [])
                    cover = self.store.view("owner", "dossier_cover", {"message_id": root})["cover"]
                    stored = cover["stands"] if field == "stands" else next(
                        section["text"] for section in cover["sections"] if section["key"] == field
                    )
                    self.assertEqual(stored, text)

    def test_reply_suggests_stands_only_for_covers_without_a_summary(self):
        root = self.post("Plan a route")
        self.file("Check the trails", root)
        steps = ["--now", "Current step", "--next", "Next step"]
        summary = ["--stands", "One plain-English sentence on where this stands"]

        def suggestion(revision, flags):
            code, output, error = self.run_cli("reply", root, "--without-quote", "Checking the cover hint.",
                                               "Progress update. The trail survey is underway.")
            self.assertEqual(code, 0, (output, error))
            command, = [line.split("update the cover with ", 1)[1] for line in output.splitlines()
                        if "update the cover with " in line]
            words = shlex.split(command)
            self.assertEqual(words, ["aim-next", "cover", root, "--expected", str(revision), *flags])
            return words[1:]

        # A linked item projects a cover even before anyone writes it.
        first = suggestion(0, steps + summary + ["--nature", "Tracking"])
        code, output, error = self.run_cli(*first)
        self.assertEqual((code, error), (0, ""), output)
        self.assertIn("stands: " + summary[1], output)
        suggestion(1, steps)
        self.write(root, "--stands", "")
        suggestion(2, steps + summary)

    def test_cover_tip_follows_the_saved_summary_on_step_updates(self):
        root = self.post("Choose a route")
        tip = "--stands 'One plain-English sentence for people'"
        output = self.write(root, "--now", "Survey", "--next", "Choose a route")
        self.assertIn(tip, output)
        code, output, error = self.run_cli("cover", root, "--next", "Review")
        self.assertEqual((code, error), (0, MISSING), output)
        self.assertIn(tip, output)
        code, output, error = self.run_cli("cover", root)
        self.assertEqual((code, error), (0, ""), output)
        self.assertNotIn(tip, output)
        self.write(root, "--stands", "Two trails are open.")
        code, output, error = self.run_cli("cover", root, "--now", "Compare", "--next", "Decide")
        self.assertEqual((code, error), (0, ""), output)
        self.assertIn("stands: Two trails are open.", output)
        self.assertNotIn(tip, output)
        self.assertIn(tip, self.write(root, "--stands", ""))

    def test_json_prints_the_same_read_and_write_receipts(self):
        root = self.post("Read the exact cover receipt")
        text = "- [x] Done"
        code, output, error = self.run_cli("--json", "cover", root, "--nature", "Tracking", "--what", text)
        self.assertEqual((code, error), (0, MISSING))
        read, written = map(json.loads, output.splitlines())
        self.assertIsNone(read["cover"])
        self.assertTrue(written["result"]["changed"])
        cover = written["result"]["cover"]
        self.assertEqual(cover["sections"], [{"key": "what", "text": text, "at_ms": cover["at_ms"]}])

    def test_heading_warnings_describe_the_saved_stands_without_changing_it(self):
        root = self.post("Check the cover heading")
        at_limit = "The cover is " + "é" * 146 + "."
        for stands, warning in (
            ("The route is ready.", ""),
            (at_limit, ""),
            (at_limit[:-1] + "é.", LONG),
            ("> " + at_limit, ""),
            ("> " + at_limit[:-1] + "é.", LONG),
            ("**The route is ready.**\n" + "More details " * 20 + "follow.", ""),
            ("The report says “The route is ready.” The map still needs review.", ""),
            ("Read [the finished map](https://example.test/a.long.path).", ""),
            ("Nearly ready.", ""),
        ):
            with self.subTest(stands=stands):
                self.write(root, "--stands", stands, "--now", "Review the words", warning=warning)
                cover = self.store.view("owner", "dossier_cover", {"message_id": root})["cover"]
                self.assertEqual(cover["stands"], stands)

    def test_missing_summary_warns_on_partial_writes_and_reads_silently(self):
        root = self.post("Check an unwritten heading")
        output = self.write(root, "--now", "Review the words", warning=MISSING)
        self.assertIn("wrote the cover", output)
        self.assertEqual(self.run_cli("cover", root)[2], "")
        self.write(root, "--settled", "The route is ready.", warning="")
        self.write(root, "--next", "Print the map", warning="")
        self.write(root, "--settled", "", warning=MISSING)

    def test_clearing_the_only_heading_warns_when_the_cover_disappears(self):
        root = self.post("Check a cover with only a heading")
        self.write(root, "--stands", "The route is ready.")
        output = self.write(root, "--stands", "", warning=MISSING)
        self.assertIn("wrote the cover", output)
        self.assertIn("no cover on the dossier", output)
        saved = self.store.view("owner", "dossier_cover", {"message_id": root})
        self.assertIsNone(saved["cover"])
        self.assertEqual(saved["nature"], "Tracking")

    def test_legacy_cover_without_a_kind_still_reads_and_warns(self):
        root = self.post("Old release notes")
        self.write(root, "--stands", "Check the proof.")
        self.sql("UPDATE message_acts SET value=json_remove(value,'$.birth') "
                 "WHERE kind='cover' AND message_id=?", (root,))
        code, output, error = self.run_cli("cover", root)
        self.assertEqual((code, error), (0, ""))
        self.assertIn("stands: Check the proof.", output)
        self.assertIn("warning: the card has no kind", output)
