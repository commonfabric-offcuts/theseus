from __future__ import annotations

import json
from pathlib import Path
import subprocess
import sys
from unittest import mock

import test_dossier_covers
import test_topic_images
from aim_next.profile import load_profile, write_profile
from aim_next.visual_parts import visual_parts
from tools import cover_review


METRICS = "Feed took 210 ms, Reader 180 ms and Search 320 ms."
ROWS = "Feed: ready\nReader: testing\nSearch: on hold"
TABLE = "| Work | State |\n| --- | --- |\n| Feed | Ready |"


class CoverQualityCase(test_dossier_covers.CoverCase):
    ready_picture = test_topic_images.TopicImagesCase.ready

    def test_html_in_stands_does_not_hide_metrics_in_a_structured_section(self):
        root = self.post()
        stands = METRICS + "\n~~~html\n<p>Literal</p>\n~~~"
        self.assertNotIn("warnings", self.committed(self.cover(root, {"stands": stands})))
        updated = self.committed(self.cover(root, {"sections": {"what": METRICS}}, revision=1))
        self.assertIn("Chart", updated["warnings"][0]["message"])

    def test_calendar_dates_are_not_comparisons(self):
        for dates in ("Dec 3, Dec 10 and Dec 17", "3 December, 10 December and 17 December",
                      "Dec. 3rd, Dec. 10th and Dec. 17th", "May 5, 2026, June 2, 2026 and July 4, 2026"):
            with self.subTest(dates=dates):
                self.assertNotIn("warnings", self.committed(self.cover(self.post(), {
                    "stands": "Schedule the visits for " + dates + "."})))

    def test_duration_threshold_groups_inflections_but_keeps_distinct_units(self):
        for unit in ("millisecond", "second", "minute", "hour", "day", "week", "month", "year"):
            with self.subTest(unit=unit):
                words = f"Feed took 1 {unit}, Reader 3 {unit}s and Search 7 {unit}s."
                result = self.committed(self.cover(self.post(), {"stands": words}))
                self.assertEqual(result["cover"]["stands"], words)
                self.assertEqual([w["message"] for w in result.get("warnings", [])],
                                 ["Try Chart for this comparison. See aim-next cover --parts."])
        for words in ("Feed took 1 second and Reader 3 seconds.",
                      "Feed took 1 second, Reader 3 seconds and Search 7 minutes."):
            self.assertNotIn("warnings", self.committed(self.cover(self.post(), {"stands": words})))

    def test_slash_scores_count_once_each_and_dates_stay_quiet(self):
        for words in ("The score rose from 2/5 to 3/5.", "The score rose from 2 / 5 to 3 / 5.",
                      "On 1/5, the score rose from 2/5 to 3/5.",
                      "On 12/18 and 12/19, we checked the feed.",
                      "Visits on 1/12, 2/12 and 3/12.", "Meet on 18/12, 19/12 and 20/12.",
                      "Visits on 1 / 12, 2 / 12 and 3 / 12.",
                      "Visits on 12/18/2026, 12/19/2026 and 12/20/2026.",
                      "On 12/18 and 12/19 we ran 3 checks.", "Two readings, 3 and 5, on 12/18."):
            with self.subTest(words=words):
                result = self.committed(self.cover(self.post(), {"stands": words}))
                self.assertEqual(result["cover"]["stands"], words)
                self.assertNotIn("warnings", result)
        for words in ("Scores were 2/5, 3/5 and 4/5.", "Feed 80/100, Reader 90/100, Search 75/100.",
                      "On 12/18, Feed took 1 second, Reader 3 seconds and Search 7 seconds."):
            with self.subTest(words=words):
                result = self.committed(self.cover(self.post(), {"stands": words}))
                self.assertIn("Chart", result["warnings"][0]["message"])

    def test_score_cues_apply_to_their_section_and_exclude_date_lists(self):
        readings = "Feed 2/5\nReader 3/5\nSearch 4/5"
        for intro in ("## Scores\n\n", "Here are the scores.\n", "## Ratings\n\nChecked on 18/12, 19/12 and 20/12.\n",
                      "Ratings were checked on:\n- 1/5\n- 2/5\n- 3/5\nScores:\n"):
            with self.subTest(intro=intro):
                result = self.committed(self.cover(self.post(), {"stands": intro + readings}))
                self.assertIn("Chart", result["warnings"][0]["message"])
        for words in ("Ratings were checked on 18/12, 19/12, 20/12 and 21/12.",
                      "Ratings were checked on 1/5, 2/5,\n3/5, and 4/5.",
                      "## Ratings\n\nCheck dates: 1/5, 2/5, 3/5.",
                      "## Scores\n\nFeed 2/5\nReader 3/5\n\n## Visits\n\n1/5, 2/5 and 3/5.",
                      "Scores were 2/5 and 3/5 on 1/5, 2/5 and 3/5."):
            with self.subTest(words=words):
                self.assertNotIn("warnings", self.committed(self.cover(self.post(), {"stands": words})))

    def test_calendar_and_score_lists_keep_their_meaning_with_markdown_markers(self):
        for markers in (("- ",) * 3, ("* ",) * 3, ("+ ",) * 3, ("1. ", "2. ", "3. "), ("",) * 3):
            for lead, values, chart in (
                ("Ratings were checked on:", ("18/12", "19/12", "20/12"), False),
                ("## Rating dates", ("1/5", "2/5", "3/5"), False),
                ("Scores:", ("1/5", "2/5", "3/5"), True),
                ("## Scores", ("Feed 2/5", "Reader 3/5", "Search 4/5"), True),
            ):
                words = lead + "\n\n" + "\n".join(marker + value for marker, value in zip(markers, values))
                with self.subTest(words=words):
                    result = self.committed(self.cover(self.post(), {"stands": words}))
                    self.assertEqual(result["cover"]["stands"], words)
                    self.assertEqual([w["message"] for w in result.get("warnings", [])],
                                     ["Try Chart for this comparison. See aim-next cover --parts."] if chart else [])

    def test_plain_comparisons_and_label_variations(self):
        for words, part in (("Reader 94%, Feed 82%, Search 95%.", "Chart"),
                            ("Feed 210, Reader 180, Search 320 ms.", "Chart"),
                            ("Results were 1, 2 and 3.", "Chart"),
                            ("- **Feed:** ready\n- **Reader:** checking\n- **Search:** pending", "Status table"),
                            ("Feed: ready; Reader: running; Search: queued", "Status table")):
            with self.subTest(words=words):
                result = self.committed(self.cover(self.post(), {"stands": words}))
                self.assertIn(part, result["warnings"][0]["message"])

    def test_suggests_the_registered_part_once_on_commit_not_on_read_or_noop(self):
        root = self.post()
        code, out, err = self.run_cli("--json", "cover", root, "--nature", "Build", "--stands", METRICS)
        self.assertEqual(code, 0, (out, err))
        self.assertEqual(err.count("aim-next cover --parts"), 1)
        self.assertIn("Chart", err)
        self.assertEqual(len(err.splitlines()), 1)
        self.assertNotIn("210", err)
        self.assertEqual(json.loads(out.splitlines()[-1])["result"]["cover"]["stands"], METRICS)
        self.assertEqual(self.shown(root)["stands"], METRICS)
        for args in [(), ("--stands", METRICS), ("--note", "Reviewed."), ("--why", "Checking.")]:
            code, _, err = self.run_cli("cover", root, *args)
            self.assertEqual((code, err), (0, ""))
        code, _, err = self.run_cli("cover", root, "--what", ROWS)
        self.assertEqual(code, 0)
        self.assertIn("Status table", err)
        self.assertEqual(err.count("aim-next cover --parts"), 1)
        code, _, err = self.run_cli("cover", root, "--expected", "0", "--what", METRICS)
        self.assertNotEqual(code, 0)
        self.assertNotIn("--parts", err)
        self.assertIn("REVISION_CONFLICT", err)

    def test_existing_parts_suppress_the_hint_and_do_not_count_a_suggestion_as_use(self):
        root = self.post()
        code, _, err = self.run_cli("cover", root, "--nature", "Build", "--what", TABLE, "--stands", METRICS)
        self.assertEqual((code, err), (0, ""))
        self.assertEqual(self.run_cli("cover", root, "--stands", ROWS)[2], "")
        self.assertEqual(self.run_cli("cover", root, "--what", "", "--now", "Test", "--stands", METRICS)[2], "")
        counts = self.store.view("agent-a", "visual_parts", {"workspace_id": "w1"})["usage"]["counts"]
        self.assertEqual(counts["status-table"], 1)
        self.assertEqual(counts["now-next"], 1)
        self.assertEqual(counts["chart"], 0)

    def test_retained_picture_and_non_table_parts_suppress_guidance(self):
        self.ready_picture("hero-picture", "one.png")
        root = self.post()
        image = self.post("Illustration", reply_to=root, attachments=[{"id": "hero-picture"}])
        self.committed(self.cover(root, {"hero_from": image}))
        self.assertNotIn("warnings", self.committed(self.cover(root, {"stands": METRICS}, revision=1)))
        for fields in ({"stands": "~~~theseus-chart\n{}\n~~~\n" + METRICS},
                       {"stands": ROWS, "sections": {"why": "- [x] Checked\n- [ ] Report"}}):
            self.assertNotIn("warnings", self.committed(self.cover(self.post(), fields)))

    def test_rough_cover_and_checked_reply_use_the_same_advice(self):
        root = self.post()
        reply = self.post("I will compare.", actor="agent-a", reply_to=root)
        code, out, err = self.run_cli("birth", reply, "--root", root, "--expected-name", "0",
                                      "--expected-cover", "0", "--nature", "Build", "--stands", METRICS)
        self.assertEqual(code, 0, (out, err))
        self.assertIn("Chart", err)
        self.committed(self.command("cover_trial.set", {"enabled": True},
                                    target={"workspace_id": "w1", "actor_id": "agent-a"}))
        code, out, err = self.run_cli("reply", root, "--without-quote", "Report the three states.",
                                      "--cover-root", root, "--cover-revision", "1", "--stands", ROWS, "Done.")
        self.assertEqual(code, 0, (out, err))
        self.assertIn("Status table", err)
        self.assertEqual(self.shown(root)["stands"], ROWS)

    def test_humans_and_short_or_unrelated_numbers_stay_quiet(self):
        root = self.post()
        result = self.committed(self.cover(root, {"stands": METRICS}, actor="owner"))
        self.assertNotIn("warnings", result)
        for words in ("One took 3 ms, two took 5 ms.", "Reader: ready\nSearch: pending",
                      "2 files, 3 people and 4 weeks.", "On 2026-12-18 at 10:30, check #123 and v2.3.4.",
                      "Use 3 ms, 5 KB and 6%.", "Visit https://example.org/1/2/3 and open `1, 2, 3`",
                      "> " + METRICS, "~~~text\n" + METRICS + "\n~~~"):
            with self.subTest(words=words):
                code, _, err = self.run_cli("cover", root, "--stands", words)
                self.assertEqual((code, err), (0, ""))

    def test_registry_title_and_unavailable_advice_never_gate_the_write(self):
        root = self.post()
        parts = visual_parts()
        next(part for part in parts if part["id"] == "chart")["title"] = "Comparison bars"
        with mock.patch("aim_next.visual_parts.visual_parts", return_value=parts):
            code, _, err = self.run_cli("cover", root, "--nature", "Build", "--stands", METRICS)
            self.assertEqual(code, 0)
            self.assertIn("Comparison bars", err)
        with mock.patch("aim_next.visual_parts.visual_parts", side_effect=RuntimeError("no advisory")):
            code, _, err = self.run_cli("cover", root, "--stands", ROWS)
        self.assertEqual((code, err), (0, ""))
        self.assertEqual(self.shown(root)["stands"], ROWS)


class ReviewCase(test_dossier_covers.CoverCase):
    def test_now_target_follows_rendered_strips_not_editable_cells(self):
        reading = "| Slot | Work |\n| --- | --- |\n| Now | 42 |"
        detail = "| Slot | Work | Detail |\n| --- | --- | --- |\n| Now | | Read map |"
        chart = "## Time {bars}\n\n" + reading
        for fields, expected in (
            ({"stands": reading + "\n\n~~~html\n<p>Literal</p>\n~~~"}, "missing"),
            ({"sections": {"how": chart}}, "missing"),
            ({"sections": {"what": chart.replace("42", "Read map")}}, "Now"),
            ({"sections": {"what": "## Load {bars goal=50}\n\n" + reading.replace("42", "42 ms")}}, "missing"),
            ({"sections": {"how": detail}}, "Now"),
            ({"stands": chart + "\n\n" + reading}, "Now"),
            ({"stands": detail.replace("Read map", "")}, "missing"),
            ({"stands": detail.replace("Now", "Next")}, "missing"),
        ):
            with self.subTest(fields=fields):
                root = self.post()
                self.committed(self.cover(root, fields))
                page = self.store.view("agent-a", "cover_review", {"topic_id": "t1"})
                row = next(c for c in page["covers"] if c["root"] == root)
                self.assertEqual(row["target"], expected)

    def test_review_projection_requires_topic_access_and_only_returns_public_metadata(self):
        root = self.post("Public message")
        self.committed(self.cover(root, {"stands": "Public cover", "steps": {"now": "Read it"}}))
        private = self.post("Private", whisper=True, addressees=["agent-a"])
        self.committed(self.cover(private, {"stands": "Private cover"}))
        args = {"topic_id": "t1"}
        self.assertEqual(self.store.view("outsider", "cover_review", args)["error"]["code"], "FORBIDDEN")
        for reader in ("owner", "agent-a", "agent-b"):
            with self.subTest(reader=reader):
                self.assertEqual(self.store.view(reader, "cover_review", args), {
                    "instance_id": "test-instance", "workspace_id": "w1", "more": False,
                    "covers": [{"root": root, "writer": "agent-a", "revision": 1, "target": "Now"}],
                })

    def test_sampling_does_not_expose_messages_or_prevent_unsend(self):
        public = self.post("Public words")
        private = self.post("Private words", whisper=True, addressees=["agent-a"])
        profile = load_profile(self.profiles["agent-a"])
        sheet = cover_review.worksheet(profile, ["t1"])
        self.assertEqual(sheet["reviews"], [])
        for message in (private, public):
            self.assertEqual(self.sql("SELECT 1 FROM message_first_exposures WHERE message_id=?", (message,)), [])
            self.assertEqual(self.sql("SELECT 1 FROM message_exposures WHERE message_id=?", (message,)), [])
            self.committed(self.command("message.unsend", target={"message_id": message}))

    def test_owner_pending_preview_takes_precedence_over_now(self):
        path = Path(self.temp.name).resolve() / "owner.json"
        write_profile(path, str(self.path.resolve()), "test-instance", "owner", binding=self.binding)
        owner = load_profile(path)
        root, answer, _ = self.dossier()
        self.committed(self.cover(root, {"payload": self.payload(answer, kind="preview")}))
        def target(profile):
            row, = cover_review.worksheet(profile, ["t1"])["reviews"]
            return row["target"]
        self.assertEqual(target(owner), "wait")
        self.assertEqual(target(load_profile(self.profiles["agent-a"])), "missing")
        self.committed(self.cover(root, {"steps": {"now": "Review"}}, revision=1))
        self.assertEqual(target(owner), "wait")
        self.committed(self.thumb(answer))
        self.assertEqual(target(owner), "Now")

    def test_sample_discloses_truncation_and_uses_the_current_feed(self):
        for _ in range(9):
            self.committed(self.cover(self.post(), {"stands": "Active"}))
        profile = load_profile(self.profiles["agent-a"])
        page = self.store.view("agent-a", "topic_dossiers", {"topic_id": "t1", "limit": 8})
        report = cover_review.worksheet(profile, ["t1"])
        self.assertEqual(report["topics_with_more"], ["t1"])
        self.assertEqual({r["root"] for r in report["reviews"]}, {d["root_id"] for d in page["dossiers"]})

    def test_weekly_sample_uses_public_roots_and_scoped_counts(self):
        private = self.post("Whisper", whisper=True, addressees=["agent-a"])
        self.committed(self.cover(private, {"stands": "Private words"}))
        self.post("No cover")
        first, second = self.post(), self.post()
        self.committed(self.cover(first, {"steps": {"now": "Reading"}}))
        self.committed(self.cover(second, {"waiting": [{"text": "Which day?", "default": "Friday"}],
                                          "sections": {"what": TABLE}}, actor="agent-b"))
        profile = load_profile(self.profiles["agent-a"])
        report = cover_review.worksheet(profile, ["t1", "t1"])
        self.assertEqual(report["viewport"], [390, 844])
        self.assertEqual({row["root"]: row["target"] for row in report["reviews"]},
                         {first: "Now", second: "wait"})
        self.assertEqual(len(report["reviews"]), 2)
        for text in (private, "Private words", "Which day?", "Reading"):
            self.assertNotIn(text, json.dumps(report))
        self.assertEqual(report["usage"]["w1"]["agent-a"]["now-next"], 1)
        self.assertEqual(report["usage"]["w1"]["agent-b"]["status-table"], 1)
        member = cover_review.worksheet(load_profile(self.profiles["agent-b"]), ["t1"])
        self.assertIsNone(member["usage"]["w1"]["agent-a"])
        self.assertEqual(member["usage"]["w1"]["agent-b"]["status-table"], 1)
        for row in report["reviews"]:
            row.update(visible=row["root"] == first, plain_english=True,
                       faster_part="none" if row["root"] == first else "timeline")
        report["usage"] = {}
        scores = Path(self.temp.name) / "scores.json"
        scores.write_text(json.dumps(report))
        tool = Path(__file__).resolve().parents[1] / "tools" / "cover_review.py"
        run = subprocess.run([sys.executable, "-I", "-B", str(tool), "--profile", str(self.profiles["agent-a"]),
                              "--topic", "t1", "--scores", str(scores)], capture_output=True, text=True)
        self.assertEqual(run.returncode, 0, run.stderr)
        scored = json.loads(run.stdout)
        self.assertEqual([(row["root"], row["score"]) for row in scored["reviews"]], [(second, 1), (first, 3)])
        self.assertEqual(scored["usage"]["w1"]["agent-a"]["now-next"], 1)

    def test_review_rejects_missing_ratings_wrong_viewport_and_stale_revisions(self):
        root = self.post()
        self.committed(self.cover(root, {"stands": "Update"}))
        profile = load_profile(self.profiles["agent-a"])
        report = cover_review.worksheet(profile, ["t1"])
        row, = report["reviews"]
        self.assertEqual((row["target"], row["visible"]), ("missing", False))
        with self.assertRaises(ValueError):
            cover_review.score(report, report)
        row.update(visible=False, plain_english=False, faster_part="chart")
        self.assertEqual(cover_review.score(report, report)["reviews"][0]["score"], 0)
        for change in ({"viewport": [800, 900]}, {"reviews": [row, row]},
                       {"reviews": [dict(row, faster_part="invented")]}, {"reviews": [dict(row, visible=True)]}):
            with self.assertRaises(ValueError):
                cover_review.score(report, dict(report, **change))
        self.committed(self.cover(root, {"stands": "Changed"}, revision=1))
        with self.assertRaisesRegex(ValueError, "changed"):
            cover_review.score(cover_review.worksheet(profile, ["t1"]), report)
