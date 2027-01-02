from __future__ import annotations

from contextlib import redirect_stderr
from datetime import datetime, timezone
import io
import json
import sqlite3
from pathlib import Path
import subprocess
import time
from unittest.mock import patch

from aim_next import cli, day_cover_history, machine_health
from aim_next.day_cover import update_stands
from aim_next.profile import write_profile
from aim_next.cover_values import STANDS_CHARS, stored_value
from aim_next.database_contention import publish_read_refusals
from aim_next.release_chart import _parts, _previous_chart, snapshot
from aim_next.store import Store
from test_pipeline_steering import PipelineCase
from tools.landing.landing_path_reading import Recorder, Refused


MINUTE_MS = 60_000
DEPLOYED_MS = 1_800_000_000_000
WORKSPACE = {"workspace_id": "w1"}
STANDS = "Next: A forecast.\n\nKeep these notes.\n\n```theseus-chart\n{}\n```"
HOW = "Daily notes\n\n| Slot | Work |\n| --- | --- |\n| Now | Old |\n| Next | Old |"


class DayCoverCase(PipelineCase):
    def setUp(self):
        super().setUp()
        self.committed(self.on(ships_in_releases=True, sized=False))
        self.stages({"stage_id": "build", "name": "Build"}, {"stage_id": "review", "name": "Review"})
        self.root = self.opening["id"]

    def bind(self, root, revision=0, actor="owner"):
        return self.command("pipeline.day_cover_set", {"message_id": root}, WORKSPACE,
                            {"day_cover_revision": revision}, actor=actor)

    def deploy(self, number, minutes=0, *, items=(), epoch=DEPLOYED_MS):
        self.store.record_release({
            "release": number, "commit": f"{number:040x}", "items": list(items), "source": "deploy",
            "deployed_at": datetime.fromtimestamp((epoch + minutes * MINUTE_MS) / 1000, timezone.utc).isoformat(),
        })

    def refresh(self, number, actor="agent-a", revision=1, **args):
        return self.command("pipeline.day_cover_refresh", {"release": number, "commit": f"{number:040x}", **args},
                            WORKSPACE, {"day_cover_revision": revision}, actor=actor)

    def cover(self):
        return self.store.view("owner", "dossier_cover", {"message_id": self.root})

    def write_cover(self, **args):
        return self.committed(self.command("stack.cover", args, {"message_id": self.root},
                                           {"cover_revision": self.cover()["cover_revision"]}))

    def restart(self):
        self.store = Store(self.path, "test-instance", expected_binding=self.binding)

    def tick(self, minutes, offset=0, *, machine=None, live_revision=None):
        time = DEPLOYED_MS + minutes * MINUTE_MS + offset
        with patch("aim_next.delivery._now_ms", return_value=time), patch("aim_next.stacks._now_ms", return_value=time):
            with self.store.runner_guard("test-runner") as guard:
                token = self.store.acquire_runner(guard)["runner_token"]
                if live_revision is not None:
                    self.assertEqual(self.store.publish_queue_hosted_routes(guard, token, [], live_revision)["status"], "ok")
                if machine is not None:
                    self.assertEqual(self.store.record_machine_health(guard, token, machine)["status"], "recorded")
                self.assertEqual(self.store.renew_runner(guard, token)["status"], "renewed")
                self.store.stop_runner(guard, token)

    def profile(self, actor):
        path = Path(self.temp.name).resolve() / (actor + ".json")
        write_profile(path, str(self.path.resolve()), "test-instance", actor, binding=self.binding)
        return path

    def recorder(self, actor, **settings):
        recorder = object.__new__(Recorder)
        executable = Path(__file__).resolve().parents[1] / "bin" / "aim-next"
        recorder.cli = ["/usr/bin/python3", "-I", str(executable), "--profile", str(self.profile(actor))]
        recorder.binding = json.loads(subprocess.check_output([*recorder.cli, "binding"], text=True))["binding"]
        recorder.settings = {"workspace": "w1", **settings}
        recorder.work = Path(self.temp.name) / "landing"
        return recorder

    def open_private_day_cover(self):
        self.committed(self.command("workspace.create", {"id": "today", "title": "The day", "team": []}))
        source = {"kind": "new_topic", "id": "day-draft", "workspace_id": "today"}
        self.committed(self.save_draft("day-draft", source, "day", "Today's notes",
                                      opening={"workspace_id": "today", "title": "Day", "participants": []}))
        self.committed(self.prepare("day-draft", "day", submission="open-day", send_op="send-day"))
        self.root = self.committed(self.command("topic.create_and_send", {"submission_id": "open-day"},
                                               {"topic_id": "day"}, op="send-day"))["message_id"]

    def test_landing_refreshes_a_cross_outcome_cover_once_and_keeps_reader_words(self):
        self.open_private_day_cover()
        self.rejected(self.bind(self.root, actor="agent-a"), "FORBIDDEN")
        self.write_cover(nature="Tracking", stands=STANDS, sections={"how": HOW, "why": "Keep the reason"},
                         waiting=[{"text": "Keep the question", "default": "Keep the default"}])
        self.committed(self.bind(self.root))
        selection = self.store.view("agent-a", "pipeline_day_cover", WORKSPACE)
        self.assertIsNone(selection["message_id"])
        self.assertEqual(selection["revision"], 1)
        self.assertIn("error", self.store.view("agent-a", "dossier_cover", {"message_id": self.root}))
        self.deploy(1)
        build = self.add("Build | the first piece", section="now")
        stalled = self.add("Later, with prerequisite", needs=[build])
        eligible = self.add("Can start now")
        self.build_topic("building")
        self.committed(self.command("pipeline.piece_start", {"numbers": [build], "topic_id": "building", "stage_id": "build"},
                                    WORKSPACE))
        self.assertEqual(self.section("next"), [stalled, eligible])

        recorder = self.recorder("agent-a")
        send = recorder._send

        def lose_answer(*args):
            self.assertEqual(send(*args)["status"], "committed")
            raise Refused("Simulate losing the committed answer")

        with patch.object(recorder, "_send", side_effect=lose_answer), redirect_stderr(io.StringIO()):
            self.assertFalse(recorder.refresh_chart(release=True))
        result = self.cover()["cover"]
        self.assertEqual(result["by"], "theseus")
        self.assertEqual(result["stands"].splitlines()[:2],
                         [f"Next: 1 item can start · No finish estimate yet · 1 waits on {build}",
                          "Release status: Release 1 is Live."])
        self.assertIn("Keep these notes.", result["stands"])
        self.assertEqual(_previous_chart(_parts(result["stands"])[1])["releases"][0]["release"], 1)
        sections = {row["key"]: row["text"] for row in result["sections"]}
        self.assertIn(f"| Now | #{build} Build \\| the first piece · Build", sections["how"])
        self.assertIn(f"| Next | #{eligible} Can start now |", sections["how"])
        self.assertTrue(sections["how"].startswith("Daily notes"))
        self.assertEqual(sections["why"], "Keep the reason")
        self.assertEqual(result["waiting"][0]["text"], "Keep the question")

        with patch.object(recorder, "_send", side_effect=AssertionError("The committed answer should be recovered")):
            self.assertTrue(recorder.refresh_chart(release=True))
        self.assertEqual(len(self.sql("SELECT id FROM operations WHERE kind='pipeline.day_cover_refresh'")), 1)
        self.assertEqual(self.committed(self.refresh(1)), {"status": "already refreshed"})
        self.assertEqual(result, self.cover()["cover"])
        self.deploy(2, minutes=10)
        self.assertEqual(self.committed(self.refresh(2)), {"status": "refreshed"})
        self.assertEqual(self.committed(self.refresh(1)), {"status": "superseded"})
        self.assertIn("Release 2 is Live.", self.cover()["cover"]["stands"])

    def test_day_cover_keeps_all_ready_promises_and_grades_them_when_they_ship(self):
        prerequisite = self.add("Prerequisite", section="now")
        previous = self.add("Previous deployment pace", section="now")
        blocked = self.add("Agent cards 1: Core read", needs=[prerequisite])
        ready = [self.add(f"Ready {index}") for index in range(5)]
        self.committed(self.bind(self.root))
        self.deploy(1, items=[previous])

        def chart(release, minute):
            stamp = DEPLOYED_MS + minute * MINUTE_MS
            with patch("aim_next.release_chart._now_ms", return_value=stamp), \
                    patch("aim_next.prediction_miss._now_ms", return_value=stamp):
                self.committed(self.refresh(release, chart=True))
            return _previous_chart(_parts(self.cover()["cover"]["stands"])[1])

        first = chart(1, 10)
        self.assertEqual(first["day"]["items_left"], len(ready))
        self.assertEqual(first["day"]["blocked_next"],
                         [{"numbers": [blocked], "needs": [prerequisite], "title": "Agent cards 1: Core read"}])
        self.assertEqual(len(first["day"]["up_next"]), 4)
        promises = {number: stamp for stamp, numbers in first["day_promises"] for number in numbers}
        self.assertEqual(set(promises), set(ready))
        self.assertEqual(promises[ready[-1]], first["day"]["expected_ms"])

        # A cover change and a restart must not require reconstructing its chart history.
        self.write_cover(stands="Day notes")
        self.restart()
        latest_promise = promises[ready[-1]]
        actual = latest_promise + 4 * MINUTE_MS
        self.deploy(2, items=[prerequisite, ready[-1]], epoch=actual)
        grade = {"number": ready[-1], "promised_ms": latest_promise, "miss_minutes": 4}
        readings = self.store.view("owner", "check_readings", dict(WORKSPACE, check_id="prediction-miss"))
        self.assertIn("prediction-miss", readings)
        self.assertEqual(readings["prediction-miss"]["readings"],
                         [{"release": 2, "deployed_ms": actual, "items": [grade]}])
        refreshed = chart(2, (actual - DEPLOYED_MS) // MINUTE_MS + 1)
        self.assertNotIn("blocked_next", refreshed["day"])
        self.assertEqual(refreshed["day"]["up_next"][0]["number"], blocked)
        self.assertEqual(refreshed["releases"][-1]["items"][-1]["prediction_miss"], grade)
        self.assertIn(f"#{ready[-1]} promise: 4 min late", self.cover()["cover"]["stands"])

    def test_an_item_without_a_cover_promise_is_graded_at_its_build_time(self):
        item = self.add("Build without a published estimate", section="now")
        topic = "build-without-promise"
        self.build_topic(topic)
        with patch("aim_next.pipeline._now_ms", return_value=DEPLOYED_MS):
            self.committed(self.command("pipeline.piece_start",
                                        {"numbers": [item], "topic_id": topic, "stage_id": "build"}, WORKSPACE))
        self.deploy(1, minutes=42, items=[item])
        grade = self.item(item)["prediction_miss"]
        self.assertEqual(grade, {"number": item, "promised_ms": DEPLOYED_MS + 45 * MINUTE_MS, "miss_minutes": -3})
        page = self.store.view("owner", "check_readings", WORKSPACE)
        self.assertEqual(page["prediction-miss"]["readings"][0]["items"], [grade])

    def test_runner_uses_health_gap_cadence_and_recent_human_edit_across_restarts(self):
        self.committed(self.bind(self.root))
        self.deploy(1)
        item = self.add("A build in progress", section="now")
        self.build_topic("building")
        self.committed(self.command("pipeline.piece_start", {"numbers": [item], "topic_id": "building", "stage_id": "build"},
                                    WORKSPACE))
        written = self.write_cover(nature="Tracking", stands="Original", sections={"how": HOW})["cover"]
        self.tick(40)
        self.assertEqual(self.cover()["cover"]["stands"], "Original")
        self.tick(40, offset=1)
        first = self.cover()
        self.assertIn(f"No release in 40 min; 0 approved items waiting. #{item} A build in progress · Build",
                      first["cover"]["stands"])
        self.assertEqual(first["cover"]["sections"], written["sections"])
        self.restart()
        self.tick(60)
        self.assertEqual(self.cover()["cover_revision"], first["cover_revision"])
        with patch("aim_next.stacks._now_ms", return_value=DEPLOYED_MS + 58 * MINUTE_MS):
            self.write_cover(stands="Owner's update")
        manual = self.cover()["cover_revision"]
        self.tick(60, offset=1)
        self.restart()
        self.tick(72)
        self.assertEqual(self.cover()["cover_revision"], manual)
        self.tick(73)
        second = self.cover()
        self.assertEqual(second["cover_revision"], manual + 1)
        self.assertIn("No release in 73 min", second["cover"]["stands"])
        self.assertTrue(second["cover"]["stands"].endswith("\nOwner's update"))
        self.tick(73)
        self.assertEqual(self.cover()["cover_revision"], second["cover_revision"])

    def test_health_warnings_follow_disk_and_refusals_across_agent_edits(self):
        self.committed(self.bind(self.root))
        self.deploy(1)
        written = self.write_cover(nature="Tracking", stands=STANDS, sections={"how": HOW})["cover"]
        topic_id = "t-" + "a" * 32
        directory = Path(self.path).parent
        (directory / "machine-health.json").write_text(json.dumps({"disk_cleanup_topic": topic_id}))
        machine = dict(machine_health.sample(directory), disk_free_bytes=49_400_000_000, disk_deferred=False)
        disk = f"The Mac has 49.4 GB free, under its 50 GB floor ([test-file cleanup](?topic={topic_id}))."
        busy = "The database was busy in the past minute, so some pages may not have loaded."
        self.assertTrue(publish_read_refusals(self.path, {int(time.monotonic()): 7}))
        self.tick(1, machine=machine)
        first = self.cover()["cover"]
        self.assertIn(f"Health warning: {disk} {busy}", first["stands"])
        self.assertIn("Keep these notes.", first["stands"])
        self.assertEqual(first["sections"], written["sections"])

        revision = self.cover()["cover_revision"]
        with patch("aim_next.stacks._now_ms", return_value=DEPLOYED_MS + MINUTE_MS):
            self.committed(self.command("stack.cover", {"stands": "Agent's words."},
                                       {"message_id": self.root}, {"cover_revision": revision}, actor="agent-a"))
        self.assertTrue(publish_read_refusals(self.path, {int(time.monotonic()) - 60: 7}))
        self.tick(2)
        self.assertEqual(self.cover()["cover"]["stands"], f"Health warning: {disk}\nAgent's words.")
        self.tick(3, machine=dict(machine, disk_free_bytes=51_000_000_000))
        self.assertEqual(self.cover()["cover"]["stands"], "Agent's words.")
        cleared_revision = self.cover()["cover_revision"]
        self.tick(4)
        self.assertEqual(self.cover()["cover_revision"], cleared_revision)

    def test_busy_day_cover_changes_once_on_and_once_off_over_five_minutes(self):
        self.committed(self.bind(self.root))
        self.deploy(1)
        self.write_cover(nature="Tracking", stands="A note to keep.")
        before = self.cover()["cover_revision"]
        for index, offset in enumerate(range(0, 5 * MINUTE_MS, 9000)):
            with patch("aim_next.runner.read_refusals", return_value=index + 1):
                self.tick(1, offset)
        busy = self.cover()
        self.assertEqual(busy["cover_revision"], before + 1)
        self.assertIn("The database was busy in the past minute", busy["cover"]["stands"])

        with patch("aim_next.runner.read_refusals", return_value=0):
            self.tick(6)
            self.tick(6, 9000)
        clear = self.cover()
        self.assertEqual(clear["cover_revision"], before + 2)
        self.assertEqual(clear["cover"]["stands"], "A note to keep.")
        self.assertEqual(len(self.sql("SELECT revision FROM message_acts WHERE message_id=? AND kind='cover'",
                                      (self.root,))), before + 2)

    def test_live_day_cover_advances_when_a_release_keeps_the_runner(self):
        self.committed(self.bind(self.root))
        self.deploy(1)
        self.write_cover(nature="Tracking", stands="A note to keep.")
        clock = DEPLOYED_MS + MINUTE_MS

        def now():
            return clock

        with patch("aim_next.delivery._now_ms", side_effect=now), patch("aim_next.stacks._now_ms", side_effect=now):
            with self.store.runner_guard("test-runner") as guard:
                token = self.store.acquire_runner(guard, lease_ms=120_000)["runner_token"]
                self.assertEqual(self.store.publish_queue_hosted_routes(guard, token, [], f"{1:040x}")["status"], "ok")
                self.assertEqual(self.store.renew_runner(guard, token, lease_ms=120_000)["status"], "renewed")
                initial = self.cover()
                self.assertIn("Release 1 is Live.", initial["cover"]["stands"])

                self.deploy(2, minutes=2)
                clock = DEPLOYED_MS + 2 * MINUTE_MS + 1
                self.assertEqual(self.store.renew_runner(guard, token, lease_ms=120_000)["status"], "renewed")
                advanced = self.cover()
                self.assertEqual(advanced["cover"]["stands"], "Release status: Release 2 is Live.\nA note to keep.")
                self.assertEqual(advanced["cover_revision"], initial["cover_revision"] + 1)
                self.committed(self.refresh(2, chart=False))
                self.assertIn("Release 2 is Live.", self.cover()["cover"]["stands"])
                self.store.stop_runner(guard, token)

    def test_live_day_cover_follows_a_code_only_rollback_and_return(self):
        self.committed(self.bind(self.root))
        self.deploy(1)
        self.write_cover(nature="Tracking", stands="A note to keep.")
        self.tick(2, live_revision=f"{1:040x}")
        self.deploy(2, minutes=5)
        self.committed(self.refresh(2))
        self.assertIn("Release 2 is Live.", self.cover()["cover"]["stands"])

        self.tick(6, live_revision=f"{1:040x}")
        restored = self.cover()
        self.assertEqual(restored["cover"]["stands"], "Release status: Release 1 is Live.\nA note to keep.")
        self.tick(6, 9000, live_revision=f"{1:040x}")
        self.assertEqual(self.cover()["cover_revision"], restored["cover_revision"])

        self.tick(7, live_revision=f"{2:040x}")
        self.assertIn("Release 2 is Live.", self.cover()["cover"]["stands"])
        self.assertEqual(self.cover()["cover_revision"], restored["cover_revision"] + 1)

    def test_gap_warning_clears_when_there_is_no_startable_work(self):
        self.committed(self.bind(self.root))
        self.deploy(1)
        item = self.add("A queued item")
        self.write_cover(nature="Tracking", stands="A note to keep.")
        self.tick(41)
        self.assertIn("No release in 41 min; 0 approved items waiting", self.cover()["cover"]["stands"])
        self.committed(self.move(item, section="later"))
        self.tick(42)
        self.assertEqual(self.cover()["cover"]["stands"], "Release status: Release 1 is Live.\nA note to keep.")

    def test_first_forecast_keeps_an_existing_health_warning_clearable(self):
        self.committed(self.bind(self.root))
        self.add("Queued work")
        note = "Next: Call the reviewer after lunch."
        self.write_cover(nature="Tracking", stands=note + "\n\nKeep the day's notes.")
        low = dict(disk_free_bytes=49_400_000_000, disk_floor_bytes=50_000_000_000,
                   disk_deferred=False, power_source="ac", battery_percent=60, charging=True,
                   disk_cleanup_topic="t-" + "a" * 32)
        self.tick(1, machine=low)
        self.assertEqual(self.cover()["cover"]["stands"].count("Health warning:"), 1)
        self.deploy(1, minutes=2)
        recorder = self.recorder("owner", release_chart_cover=self.root)
        self.assertTrue(recorder.refresh_chart(release=True))
        self.tick(3, machine=low)
        stands = self.cover()["cover"]["stands"]
        warning = "Health warning: The Mac has 49.4 GB free"
        self.assertEqual(stands.count(warning), 1)
        self.assertEqual(stands.count(note), 1)
        self.assertLess(stands.index("Release status:"), stands.index(warning))
        self.assertLess(stands.index(warning), stands.index(note))
        self.tick(4, machine=dict(low, disk_free_bytes=51_000_000_000))
        stands = self.cover()["cover"]["stands"]
        self.assertNotIn("Health warning:", stands)
        self.assertEqual(stands.count(note), 1)

    def test_day_cover_expires_deferred_disk_reads_while_power_stays_fresh(self):
        self.committed(self.bind(self.root))
        self.deploy(1)
        self.write_cover(nature="Tracking", stands=STANDS)
        low = dict(disk_free_bytes=49_400_000_000, disk_floor_bytes=50_000_000_000,
                   disk_deferred=False, power_source="ac", battery_percent=60, charging=True)
        deferred = dict(low, disk_free_bytes=None, disk_deferred=True)
        warning = "The Mac has 49.4 GB free, under its 50 GB floor."
        self.tick(1, machine=low)
        self.assertIn(warning, self.cover()["cover"]["stands"])
        for minute in (2, 3, 4):
            self.tick(minute, machine=deferred)
            self.assertIn(warning, self.cover()["cover"]["stands"])
        for minute in (5, 6):
            self.tick(minute, machine=deferred)
            self.assertEqual(self.cover()["cover"]["stands"], STANDS)
        self.tick(7, machine=low)
        self.assertIn(warning, self.cover()["cover"]["stands"])
        self.tick(8, machine=dict(low, disk_free_bytes=51_000_000_000))
        self.assertEqual(self.cover()["cover"]["stands"], STANDS)

    def test_registered_chart_and_existing_what_strip_follow_two_releases(self):
        self.open_private_day_cover()
        self.write_cover(nature="Tracking", stands="Keep the day's notes.",
                         sections={"what": HOW, "why": "Keep the reason"})
        self.committed(self.bind(self.root))
        self.assertIsNone(self.store.view("agent-a", "pipeline_day_cover", WORKSPACE)["message_id"])
        first = self.add("First release", section="now")
        second = self.add("Second release", section="now")
        pending = self.add("Next work", needs=[first])
        self.add("Following work")
        now = int(datetime.now(timezone.utc).timestamp() * 1000) - 30 * MINUTE_MS
        recorder = self.recorder("agent-a")
        self.deploy(1, items=[700], epoch=now)

        for number, items, now_words in ((2, [first], f"#{second} Second release"),
                                         (3, [second], "No work is active")):
            self.deploy(number, minutes=number, items=items, epoch=now)
            self.assertTrue(recorder.refresh_chart(release=True))
            cover = self.cover()["cover"]
            forecast, status = [line for line in cover["stands"].splitlines() if line][:2]
            self.assertRegex(forecast, r"^Next: 2 items left, done about .* at .* items an hour")
            self.assertEqual(status, f"Release status: Release {number} is Live.")
            self.assertIn("Keep the day's notes.", cover["stands"])
            releases = _previous_chart(_parts(cover["stands"])[1])["releases"]
            self.assertEqual([release["release"] for release in releases], list(range(1, number + 1)))
            self.assertEqual(releases[0]["items"][0]["title"], "Title unavailable")
            sections = {row["key"]: row["text"] for row in cover["sections"]}
            self.assertIn(f"| Now | {now_words}", sections["what"])
            self.assertIn(f"| Next | #{pending} Next work |", sections["what"])
            self.assertNotIn("how", sections)
            self.assertEqual(sections["why"], "Keep the reason")
            self.assertTrue(recorder.refresh_chart(release=True))
            self.assertEqual(cover, self.cover()["cover"])

    def test_registered_day_chart_refreshes_when_another_chart_is_configured(self):
        configured = self.root
        self.open_private_day_cover()
        self.committed(self.bind(self.root))
        first = self.add("First deployment")
        second = self.add("Second deployment")
        third = self.add("Third deployment")
        day = datetime(2026, 11, 24, 12, tzinfo=timezone.utc)
        epoch = int(day.timestamp() * 1000)
        self.deploy(1, items=[first], epoch=epoch)
        with patch("aim_next.release_chart._day_zone", return_value=timezone.utc):
            opening = snapshot(lambda name, args: self.store.view("owner", name, args), "w1",
                               version=6, release_day=day.date().isoformat())
        self.write_cover(nature="Tracking", stands=update_stands("Keep the day's notes.", opening),
                         sections={"what": HOW, "why": "Keep the reason"})
        fixtures = self.recorder("owner", release_chart_cover=configured)

        for release, shipped in ((2, second), (3, third)):
            self.deploy(release, minutes=release, items=[shipped], epoch=epoch)
            self.assertTrue(fixtures.refresh_chart(release=True))
            registered = self.cover()["cover"]
            separate = self.store.view("owner", "dossier_cover", {"message_id": configured})["cover"]
            chart = _previous_chart(_parts(registered["stands"])[1])
            separate_chart = _previous_chart(_parts(separate["stands"])[1])
            self.assertEqual([row["release"] for row in chart["releases"]], list(range(1, release + 1)))
            self.assertEqual(separate_chart["releases"][-1]["release"], release)
            self.assertEqual(chart["range"], opening["range"])
            self.assertIn("Keep the day's notes.", registered["stands"])
            self.assertIn(f"Release status: Release {release} is Live.", registered["stands"])
            self.assertIn("Keep the reason", [section["text"] for section in registered["sections"]
                                              if section["key"] == "why"])

    def test_day_chart_keeps_an_authored_next_note_below_the_forecast_and_status(self):
        configured = self.root
        self.open_private_day_cover()
        self.committed(self.bind(self.root))
        self.add("Queued work")
        note = "Next: Call the reviewer after lunch"
        self.write_cover(nature="Tracking", stands=note + "\n\nKeep the day's notes.")
        recorder = self.recorder("owner", release_chart_cover=configured)

        for release in (1, 2):
            self.deploy(release, minutes=release)
            self.assertTrue(recorder.refresh_chart(release=True))
            stands = self.cover()["cover"]["stands"]
            lines = [line for line in stands.splitlines() if line]
            self.assertTrue(lines[0].startswith("Next: 1 item left"))
            self.assertEqual(lines[1:4], [f"Release status: Release {release} is Live.", note, "Keep the day's notes."])
            self.assertEqual(stands.count(note), 1)

    def test_shared_day_chart_keeps_one_authored_next_note_across_releases(self):
        self.committed(self.bind(self.root))
        self.add("Queued work")
        note = "Next: Call the reviewer after lunch."
        self.write_cover(nature="Tracking", stands=note + "\n\nKeep the day's notes.")
        recorder = self.recorder("owner", release_chart_cover=self.root)

        for release in (1, 2):
            self.deploy(release, minutes=release)
            self.assertTrue(recorder.refresh_chart(release=True))
            cover = self.cover()["cover"]
            stands = cover["stands"]
            lines = [line for line in stands.splitlines() if line]
            self.assertTrue(lines[0].startswith("Next: 1 item left"))
            self.assertEqual(lines[1:4], [f"Release status: Release {release} is Live.", note, "Keep the day's notes."])
            self.assertEqual(stands.count(note), 1)
            chart = _previous_chart(_parts(stands)[1])
            self.assertEqual([row["release"] for row in chart["releases"]], list(range(1, release + 1)))
            self.assertTrue(recorder.refresh_chart(release=True))
            self.assertEqual(self.cover()["cover"], cover)

    def test_now_lists_active_pipeline_members_and_next_skips_a_blocked_item(self):
        self.stages({"stage_id": "build", "name": "Build"}, {"stage_id": "review", "name": "Review"},
                    {"stage_id": "wait", "name": "Wait to combine"})
        authored = self.write_cover(nature="Tracking", stands=STANDS, sections={"what": HOW})["cover"]
        self.committed(self.bind(self.root))

        def start(topic, titles):
            numbers = [self.add(title, section="now") for title in titles]
            self.build_topic(topic)
            piece = self.committed(self.command(
                "pipeline.piece_start", {"numbers": numbers, "topic_id": topic, "stage_id": "build"}, WORKSPACE))
            return numbers, {"piece_id": piece["piece_id"]}

        (waiting,), waiting_piece = start("waiting", ["Earlier waiting work"])
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "review", "left_outcome": "passed"}, waiting_piece))
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "wait", "left_outcome": "approved"}, waiting_piece))
        (reviewing,), review_piece = start("reviewing", ["Work in Review"])
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "review", "left_outcome": "passed"}, review_piece))
        (building, shipped), _ = start("building", ["Work in Build", "Work already shipped"])
        self.add("Blocked Next work", needs=[building])
        next_item = self.add("Startable Next work")
        self.deploy(1, items=[shipped])
        self.assertEqual(self.committed(self.refresh(1)), {"status": "refreshed"})

        cover = self.cover()["cover"]
        what = next(row for row in cover["sections"] if row["key"] == "what")
        self.assertEqual(what["at_ms"], authored["at_ms"])
        self.assertNotEqual(what["text"], authored["sections"][0]["text"])
        rows = what["text"].splitlines()
        now = next(row for row in rows if row.startswith("| Now |"))
        expected = (f"#{waiting} Earlier waiting work", f"#{reviewing} Work in Review", f"#{building} Work in Build")
        for words in expected:
            self.assertIn(words, now)
        offsets = [now.index(words) for words in expected]
        self.assertEqual(offsets, sorted(offsets))
        self.assertNotIn(f"#{shipped} ", now)
        self.assertIn(f"| Next | #{next_item} Startable Next work |", rows)
        self.assertTrue(cover["stands"].startswith("Next: A forecast.\nRelease status: Release 1 is Live."))

    def test_prepared_chart_cannot_overwrite_a_concurrent_cover_edit(self):
        self.committed(self.bind(self.root))
        self.deploy(1)
        self.write_cover(nature="Tracking", stands="The original note")

        def edit_after_read(*args, **kwargs):
            self.write_cover(stands="The owner's new note")
            return update_stands(*args, **kwargs)

        with patch("aim_next.day_cover.update_stands", side_effect=edit_after_read):
            self.rejected(self.refresh(1, chart=True), "REVISION_CONFLICT")
        self.assertEqual(self.cover()["cover"]["stands"], "The owner's new note")
        self.assertEqual(self.committed(self.refresh(1, chart=True)), {"status": "refreshed"})
        self.assertIn("The owner's new note", self.cover()["cover"]["stands"])

    def test_prepared_chart_cannot_save_an_older_queue(self):
        self.committed(self.bind(self.root))
        self.deploy(1)
        self.add("First up")

        def change_queue_after_read(*args, **kwargs):
            self.add("Another item")
            return update_stands(*args, **kwargs)

        with patch("aim_next.day_cover.update_stands", side_effect=change_queue_after_read):
            self.rejected(self.refresh(1, chart=True), "REVISION_CONFLICT")
        self.assertEqual(self.cover()["cover_revision"], 0)
        self.assertEqual(self.committed(self.refresh(1, chart=True)), {"status": "refreshed"})
        self.assertTrue(self.cover()["cover"]["stands"].startswith("Next: 2 items left"))

    def test_cli_chart_resnapshots_when_a_lane_takes_next_before_publication(self):
        previous = self.add("Previous deployment", section="now")
        taken = self.add("Taken before the forecast can publish")
        remaining = self.add("Still ready to start")
        topic = "forecast-race-build"
        self.build_topic(topic)
        self.committed(self.bind(self.root))
        self.deploy(1, items=[previous])
        stamp = DEPLOYED_MS + 10 * MINUTE_MS
        profile = self.profile("owner")

        def write_chart():
            out, err = io.StringIO(), io.StringIO()
            code = cli.main(["--profile", str(profile), "cover", self.root, "--release-chart", "w1"],
                            stdout=out, stderr=err)
            return code, out.getvalue() + err.getvalue()

        def take_after_snapshot(*args, **kwargs):
            chart = snapshot(*args, **kwargs)
            self.committed(self.command("pipeline.piece_start", {
                "numbers": [taken], "topic_id": topic, "stage_id": "build", "take_next": True,
                "clock": {"lane": "agent-a", "work_class": "core", "forecasts": [],
                          "source": {"kind": "message", "id": self.root, "revision": 1}},
            }, WORKSPACE, actor="agent-a"))
            return chart

        with patch("aim_next.release_chart._now_ms", return_value=stamp), \
                patch("aim_next.prediction_miss._now_ms", return_value=stamp), \
                patch("aim_next.pipeline._now_ms", return_value=stamp):
            with patch("aim_next.cli_covers.snapshot", side_effect=take_after_snapshot):
                code, words = write_chart()
            self.assertEqual(code, 2, words)
            self.assertIn("REVISION_CONFLICT", words)
            self.assertEqual(self.cover()["cover_revision"], 0)
            code, words = write_chart()
            self.assertEqual(code, 0, words)

        chart = _previous_chart(_parts(self.cover()["cover"]["stands"])[1])
        self.assertEqual(chart["day"]["up_next"][0]["number"], remaining)
        promises = {number: at for at, numbers in chart["day_promises"] for number in numbers}
        self.assertEqual(set(promises), {remaining})
        self.deploy(2, items=[taken, remaining], epoch=promises[remaining])
        self.assertEqual(self.item(taken)["prediction_miss"]["promised_ms"], stamp + 45 * MINUTE_MS)
        self.assertEqual(self.item(remaining)["prediction_miss"],
                         {"number": remaining, "promised_ms": promises[remaining], "miss_minutes": 0})

    def test_chart_budget_includes_the_new_status_line(self):
        self.committed(self.bind(self.root))
        self.deploy(1)
        self.deploy(2, minutes=10)
        with patch("aim_next.release_chart._now_ms", return_value=DEPLOYED_MS + 20 * MINUTE_MS):
            chart = snapshot(lambda name, args: self.store.view("owner", name, args), "w1", version=6)
            note = "x" * (STANDS_CHARS - len(update_stands("x", chart)) + 1)
            self.write_cover(nature="Tracking", stands=note)
            self.assertEqual(self.committed(self.refresh(2, chart=True)), {"status": "refreshed"})
        stands = self.cover()["cover"]["stands"]
        self.assertIn("Release status: Release 2 is Live.", stands)
        self.assertIn(note, stands)
        self.assertLessEqual(len(stands), STANDS_CHARS)
        releases = _previous_chart(_parts(stands)[1])["releases"]
        self.assertEqual([release["release"] for release in releases], [2])

    def test_a_settled_error_can_be_retried_and_the_chart_keeps_refreshing(self):
        self.add("Next work")
        self.committed(self.bind(self.root))
        self.write_cover(nature="Tracking", sections={"how": HOW + "\n\n" + HOW})
        self.deploy(1)
        recorder = self.recorder("owner", release_chart_cover=self.root)
        with redirect_stderr(io.StringIO()) as stderr:
            self.assertFalse(recorder.refresh_chart(release=True))
        self.assertIn("more than one Now/Next strip", stderr.getvalue())
        self.assertIn("```theseus-chart", self.cover()["cover"]["stands"])
        self.write_cover(sections={"how": HOW})
        self.assertTrue(recorder.refresh_chart(release=True))
        self.assertIn("Release status: Release 1 is Live.", self.cover()["cover"]["stands"])

    def test_a_lost_refusal_from_one_release_cannot_delay_the_next_release(self):
        self.committed(self.bind(self.root))
        self.write_cover(nature="Tracking", sections={"how": HOW + "\n\n" + HOW})
        self.deploy(1)
        recorder = self.recorder("owner")
        send = recorder._send

        def lose_refusal(*args):
            receipt = send(*args)
            self.assertEqual(receipt["error"]["code"], "DAY_COVER_BLOCKED")
            self.assertTrue(receipt["recorded"])
            raise Refused("Simulate losing a recorded refusal")

        with patch.object(recorder, "_send", side_effect=lose_refusal), redirect_stderr(io.StringIO()):
            self.assertFalse(recorder.refresh_chart(release=True))
        self.write_cover(sections={"how": HOW})
        self.deploy(2, minutes=12)
        self.assertTrue(recorder.refresh_chart(release=True))
        self.assertIn("Release status: Release 2 is Live.", self.cover()["cover"]["stands"])

    def test_legacy_chart_header_and_empty_cover_keep_one_status_line(self):
        self.add("Next work")
        self.committed(self.bind(self.root))
        self.deploy(1)
        recorder = self.recorder("owner", release_chart_cover=self.root)
        self.assertTrue(recorder.refresh_chart(release=True))
        first = self.cover()["cover"]
        self.assertEqual(first["birth"]["nature"], "Tracking")
        self.assertTrue(first["stands"].startswith("Next:"))
        self.assertIn("\n\nRelease status: Release 1 is Live.", first["stands"])
        self.deploy(2, minutes=12)
        self.assertTrue(recorder.refresh_chart(release=True))
        lines = self.cover()["cover"]["stands"].splitlines()
        self.assertEqual([line for line in lines if line.startswith("Release status: ")],
                         ["Release status: Release 2 is Live."])

    def test_a_pending_refresh_cannot_write_to_a_new_selection(self):
        original = self.root
        self.committed(self.bind(original))
        self.deploy(1)
        self.root = self.post("The next day", actor="owner")
        self.committed(self.bind(self.root, revision=1))
        self.rejected(self.refresh(1, revision=1), "REVISION_CONFLICT")
        self.assertEqual(self.cover()["cover_revision"], 0)
        self.assertEqual(self.committed(self.refresh(1, revision=2)), {"status": "refreshed"})
        self.assertEqual(self.store.view("owner", "dossier_cover", {"message_id": original})["cover_revision"], 0)

    def test_runner_names_unstarted_now_and_delayed_landing_keeps_the_gap(self):
        self.committed(self.bind(self.root))
        self.deploy(1)
        item = self.add("Approved to start", section="now")
        self.add("Later item")
        self.tick(41)
        old = self.cover()["cover"]
        self.assertIn(f"#{item} Approved to start · Waiting to start", old["stands"])
        self.assertEqual(self.committed(self.refresh(1)), {"status": "refreshed"})
        refreshed = self.cover()["cover"]
        self.assertEqual(refreshed["stands"], old["stands"])
        self.assertIn(f"| Now | #{item} Approved to start · Waiting to start |",
                      next(row["text"] for row in refreshed["sections"] if row["key"] == "how"))

    def test_a_stage_with_multiple_lines_is_one_cover_step(self):
        self.stages({"stage_id": "build", "name": "Building\nin progress"})
        self.committed(self.bind(self.root))
        self.deploy(1)
        item = self.add("Active work", section="now")
        self.build_topic("building")
        self.committed(self.command("pipeline.piece_start", {"numbers": [item], "topic_id": "building", "stage_id": "build"},
                                    WORKSPACE))
        self.assertEqual(self.committed(self.refresh(1)), {"status": "refreshed"})
        self.assertIn("Building in progress", self.cover()["cover"]["sections"][0]["text"])
        self.tick(41)
        self.tick(61)
        stands = self.cover()["cover"]["stands"]
        self.assertEqual(stands.count("Building in progress"), 1)
        self.assertEqual(len(stands.splitlines()), 1)

    def test_runner_stops_writing_when_registrant_no_longer_manages_the_day(self):
        self.committed(self.bind(self.root, actor="agent-a"))
        self.deploy(1)
        self.add("Next work")
        revision = self.sql("SELECT version FROM workspaces WHERE id='w1'")[0][0]
        self.committed(self.command("workspace.coordinator_set", {"actor_id": "agent-b"},
                                    WORKSPACE, {"workspace_revision": revision}))
        self.tick(41)
        self.assertEqual(self.cover()["cover_revision"], 0)
        self.assertEqual(self.committed(self.refresh(1, actor="agent-b")), {"status": "unavailable"})
        self.assertIsNone(self.store.view("agent-b", "pipeline_day_cover", WORKSPACE)["refresh_due"])

    def seed_automatic_history(self, first, last, *, size=0, root=None):
        root = root or self.root
        with sqlite3.connect(str(self.path)) as db:
            seq, topic = db.execute("SELECT seq,topic_id FROM messages WHERE id=?", (root,)).fetchone()
            db.execute("INSERT OR IGNORE INTO actors(id,kind,name,enabled) VALUES ('theseus','agent','Theseus',0)")
            prior = db.execute("SELECT value FROM message_acts WHERE message_id=? AND kind='cover' "
                               "ORDER BY revision DESC LIMIT 1", (root,)).fetchone()
            value = stored_value(prior[0] if prior else None)
            db.executemany("INSERT INTO message_acts(kind,message_id,topic_id,seq,owner,actor_id,value,at_ms,revision) "
                           "VALUES ('cover',?,?,?,'','theseus',?,?,?)",
                           ((root, topic, seq, json.dumps(dict(value, stands=f"Revision {revision}." + "x" * size,
                                                              sections={"how": "y" * (size // 6)} if size else {},
                                                              revision_entry={"changed_fields": ["stands"]})),
                             DEPLOYED_MS + revision, revision) for revision in range(first, last + 1)))

    def cover_history(self, root=None):
        return self.sql("SELECT revision,length(CAST(value AS BLOB)) FROM message_acts "
                        "WHERE message_id=? AND kind='cover' ORDER BY revision", (root or self.root,))

    def cover_quote(self, revision):
        words = f"Revision {revision}."
        return {"source": {"kind": "cover", "id": self.root, "revision": revision, "part": "stands"},
                "section": "Where it stands", "start": 0, "end": len(words), "excerpt": words}

    def save_cover_quote(self, key, source, quote):
        return self.committed(self.command("draft.save", {
            "source_ref": source, "topic_id": "t1", "reply_to": self.root, "body": f"Reply {key}",
            "quotes": [quote], "generation": "gA",
        }, {"draft_id": key}, {"draft_revision": 0}))

    def renew_batch(self, count, *, check_sizes=False):
        with self.store.runner_guard("test-runner") as guard:
            token = self.store.acquire_runner(guard)["runner_token"]
            for _ in range(count):
                before = len(self.cover_history()) if check_sizes else 0
                self.assertEqual(self.store.renew_runner(guard, token)["status"], "renewed")
                if check_sizes:
                    self.assertLessEqual(before - len(self.cover_history()), day_cover_history.PRUNE_BATCH)
            self.store.stop_runner(guard, token)

    def test_large_day_cover_history_prunes_in_restartable_batches_and_keeps_sources(self):
        self.committed(self.bind(self.root))
        self.write_cover(nature="Tracking", stands="Owner's first revision.", waiting=[{"text": "Existing question", "default": "Wait"}])
        self.seed_automatic_history(2, 20)
        published_quote, saved_quote, prepared_quote = (self.cover_quote(revision) for revision in (6, 9, 13))
        published = self.committed(self.command("message.post", {
            "body": "Published evidence", "reply_to": self.root, "quotes": [published_quote],
        }, {"topic_id": "t1"}))["message_id"]
        self.save_cover_quote("saved-quote", self.opening, saved_quote)
        prepared_source = {"kind": "message", "id": published}
        self.save_cover_quote("prepared-quote", prepared_source, prepared_quote)
        self.committed(self.prepare("prepared-quote", "t1", submission="prepare-old", send_op="send-old"))
        self.assertEqual(self.sql("SELECT json_array_length(payload,'$.quotes') FROM drafts "
                                  "WHERE id='prepared-quote'"), [(0,)])
        through = self.sql("SELECT seq FROM messages WHERE id=?", (published,))[0][0]
        self.committed(self.command("stack.aside", {"through": through}, {"message_id": self.root}, {"aside_revision": 0}))
        self.seed_automatic_history(21, 21)
        fence = self.sql("SELECT max(id) FROM message_acts")[0][0]
        with sqlite3.connect(str(self.path)) as db:
            db.execute("INSERT OR REPLACE INTO metadata(key,value) VALUES ('quiet_archive_start_ms.733',?)",
                       (json.dumps([DEPLOYED_MS + 22, fence]),))

        self.seed_automatic_history(22, 2370, size=30_000)
        unrelated = self.committed(self.command("message.post", {"body": "Another dossier"},
                                                {"topic_id": "t1"}))["message_id"]
        self.seed_automatic_history(1, 60, root=unrelated)
        untouched = self.cover_history(unrelated)

        before = self.cover_history()
        self.renew_batch(75, check_sizes=True)
        middle = self.cover_history()
        self.assertLess(len(middle), len(before))
        self.assertGreater(len(middle), 60)
        self.restart()
        self.renew_batch(90, check_sizes=True)
        after = self.cover_history()
        revisions = [revision for revision, _ in after]
        self.assertEqual(revisions, [1, 5, 6, 8, 9, 12, 13, 19, 20, 21, *range(2320, 2371)])
        self.assertLess(sum(size for _, size in after), 2_000_000)
        self.assertEqual(self.cover_history(unrelated), untouched)
        self.assertEqual(self.cover()["cover_revision"], 2370)
        self.assertEqual(self.source({"kind": "message", "id": published})["quotes"], [published_quote])
        detail = self.store.view("owner", "dossier_cover_revision", {"message_id": self.root, "revision": 6})
        self.assertEqual(detail["fields"], [{"field": "stands", "before": "Revision 5.", "after": "Revision 6."}])
        edge = self.store.view("owner", "dossier_cover_revision", {"message_id": self.root, "revision": 5})
        self.assertFalse(edge["before_available"])

        self.committed(self.prepare("saved-quote", "t1", submission="prepare-saved", send_op="send-saved"))
        for key, op, quote in (("prepare-old", "send-old", prepared_quote), ("prepare-saved", "send-saved", saved_quote)):
            sent = self.committed(self.command("message.send", {"submission_id": key}, {"topic_id": "t1"}, op=op))
            self.assertEqual(self.source({"kind": "message", "id": sent["message_id"]})["quotes"], [quote])
        print(f"Day-cover history: {len(before)} revisions and {sum(size for _, size in before)} bytes → "
              f"{len(after)} revisions and {sum(size for _, size in after)} bytes.")

    def test_moved_day_cover_keeps_quotes_from_its_original_topic(self):
        self.build_topic("destination")
        self.build_topic("third-topic")
        elsewhere = self.build_topic("unrelated-topic")
        self.committed(self.save_draft("unrelated-writing", elsewhere, "unrelated-topic", "Another dossier's draft"))
        with sqlite3.connect(str(self.path)) as db:
            db.execute("UPDATE drafts SET payload=json_set(payload,'$.quotes','x') WHERE id='unrelated-writing'")
        self.committed(self.bind(self.root))
        self.seed_automatic_history(1, 85)
        saved_quote, prepared_quote = self.cover_quote(5), self.cover_quote(9)
        reply = self.committed(self.command("message.post", {
            "body": "Another reply editor", "reply_to": self.root,
        }, {"topic_id": "t1"}))["message_id"]
        self.save_cover_quote("saved-before-move", self.opening, saved_quote)
        self.save_cover_quote("prepared-before-move", {"kind": "message", "id": reply}, prepared_quote)
        self.committed(self.prepare("prepared-before-move", "t1", submission="prepared-move", send_op="send-prepared-move"))

        def move(previous, destination, revision):
            self.committed(self.command("stack.move", {"topic_id": destination}, {"message_id": self.root},
                                        {"source_topic_id": previous, "move_revision": revision}))
            self.committed(self.bind(self.root, revision=revision + 1))

        move("t1", "destination", 0)
        move("destination", "third-topic", 1)
        before = self.cover_history()
        self.renew_batch(5, check_sizes=True)
        self.assertLess(len(self.cover_history()), len(before))
        self.assertNotIn(2, [revision for revision, _ in self.cover_history()])
        move("third-topic", "t1", 2)

        # Each of the three moves advances the saved draft's revision.
        self.assertEqual(self.sql("SELECT revision FROM drafts WHERE id='saved-before-move'"), [(4,)])
        self.committed(self.prepare("saved-before-move", "t1", revision=4, submission="saved-move", send_op="send-saved-move"))
        for key, quote in (("prepared-move", prepared_quote), ("saved-move", saved_quote)):
            with self.subTest(submission=key):
                sent = self.committed(self.command("message.send", {"submission_id": key},
                                                   {"topic_id": "t1"}, op="send-" + key))
                self.assertEqual(self.source({"kind": "message", "id": sent["message_id"]})["quotes"], [quote])

    def test_intervening_commit_keeps_a_newly_quoted_revision(self):
        self.committed(self.bind(self.root))
        self.seed_automatic_history(1, 85)
        self.renew_batch(1)
        before = self.cover_history()
        plan_in_read = day_cover_history.prepare

        def quote_between_snapshot_and_delete(store, guard, runner_token):
            plan = plan_in_read(store, guard, runner_token)
            self.assertIsNotNone(plan)
            self.save_cover_quote("racing-quote", self.opening, self.cover_quote(1))
            return plan

        with patch.object(day_cover_history, "prepare", side_effect=quote_between_snapshot_and_delete):
            self.renew_batch(1)
        self.assertEqual(self.cover_history(), before)
        self.renew_batch(1)
        after = [revision for revision, _ in self.cover_history()]
        self.assertIn(1, after)
        self.assertEqual(len(after), len(before) - day_cover_history.PRUNE_BATCH)

    def test_unreadable_prune_snapshot_keeps_history_and_renews_the_runner(self):
        self.committed(self.bind(self.root))
        self.seed_automatic_history(1, 85)
        self.save_cover_quote("legacy-draft", self.opening, self.cover_quote(2))
        self.renew_batch(1)
        before = self.cover_history()

        with self.assertLogs("aim_next.day_cover_history", level="WARNING") as log:
            for invalid_quotes in ("x", "[]"):
                with self.subTest(quotes=invalid_quotes):
                    with sqlite3.connect(str(self.path)) as db:
                        db.execute("UPDATE drafts SET payload=json_set(payload,'$.quotes',?) WHERE id='legacy-draft'",
                                   (invalid_quotes,))
                    self.renew_batch(2)
                    self.assertEqual(self.cover_history(), before)
        self.assertEqual([record.getMessage() for record in log.records],
                         ["Skipped day-cover cleanup because its reference snapshot could not be verified."])

        with sqlite3.connect(str(self.path)) as db:
            db.execute("UPDATE drafts SET payload=json_set(payload,'$.quotes',json(?)) WHERE id='legacy-draft'",
                       (json.dumps([self.cover_quote(2)]),))
        self.renew_batch(1)
        self.assertIn(2, [revision for revision, _ in self.cover_history()])
        self.assertEqual(len(self.cover_history()), len(before) - day_cover_history.PRUNE_BATCH)

    def test_cli_selection_survives_restart_and_clear_retains_its_revision(self):
        profile = self.profile("owner")

        def run(*args):
            out, err = io.StringIO(), io.StringIO()
            code = cli.main(["--profile", str(profile), "day-cover", "w1", *args], stdout=out, stderr=err)
            self.assertEqual(code, 0, out.getvalue() + err.getvalue())
            return out.getvalue().strip()

        self.assertEqual(run(self.root), f"{self.root} (revision 1)")
        self.restart()
        self.assertEqual(run(), f"{self.root} (revision 1)")
        self.assertEqual(run("--clear"), "no visible day dossier (revision 2)")
        self.rejected(self.bind(self.root, revision=1), "REVISION_CONFLICT")
        self.assertEqual(run(self.root, "--expected", "2"), f"{self.root} (revision 3)")
