from __future__ import annotations

from datetime import datetime, timezone
import io
import json
from pathlib import Path
import subprocess
from unittest.mock import patch

from aim_next import cli
from aim_next.profile import write_profile
from aim_next.store import Store
from test_pipeline_steering import PipelineCase
from tools.landing.landing_path_reading import Recorder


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

    def deploy(self, number, minutes=0):
        self.store.record_release({
            "release": number, "commit": f"{number:040x}", "items": [], "source": "deploy",
            "deployed_at": datetime.fromtimestamp((DEPLOYED_MS + minutes * MINUTE_MS) / 1000, timezone.utc).isoformat(),
        })

    def refresh(self, number, actor="agent-a"):
        return self.command("pipeline.day_cover_refresh", {"release": number, "commit": f"{number:040x}"},
                            WORKSPACE, actor=actor)

    def cover(self):
        return self.store.view("owner", "dossier_cover", {"message_id": self.root})

    def write_cover(self, **args):
        return self.committed(self.command("stack.cover", args, {"message_id": self.root},
                                           {"cover_revision": self.cover()["cover_revision"]}))

    def restart(self):
        self.store = Store(self.path, "test-instance", expected_binding=self.binding)

    def tick(self, minutes, offset=0):
        time = DEPLOYED_MS + minutes * MINUTE_MS + offset
        with patch("aim_next.delivery._now_ms", return_value=time), patch("aim_next.stacks._now_ms", return_value=time):
            with self.store.runner_guard("test-runner") as guard:
                token = self.store.acquire_runner(guard)["runner_token"]
                self.assertEqual(self.store.renew_runner(guard, token)["status"], "renewed")
                self.store.stop_runner(guard, token)

    def profile(self, actor):
        path = Path(self.temp.name).resolve() / (actor + ".json")
        write_profile(path, str(self.path.resolve()), "test-instance", actor, binding=self.binding)
        return path

    def test_landing_refreshes_a_cross_outcome_cover_once_and_keeps_reader_words(self):
        self.committed(self.command("workspace.create", {"id": "today", "title": "The day", "team": []}))
        source = {"kind": "new_topic", "id": "day-draft", "workspace_id": "today"}
        self.committed(self.save_draft("day-draft", source, "day", "Today's notes",
                                      opening={"workspace_id": "today", "title": "Day", "participants": []}))
        self.committed(self.prepare("day-draft", "day", submission="open-day", send_op="send-day"))
        self.root = self.committed(self.command("topic.create_and_send", {"submission_id": "open-day"},
                                               {"topic_id": "day"}, op="send-day"))["message_id"]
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

        recorder = object.__new__(Recorder)
        recorder.cli = ["/usr/bin/python3", "-I", str(Path(__file__).resolve().parents[1] / "bin" / "aim-next"),
                        "--profile", str(self.profile("agent-a"))]
        recorder.binding = json.loads(subprocess.check_output([*recorder.cli, "binding"], text=True))["binding"]
        recorder.settings = {"workspace": "w1"}
        recorder.work = Path(self.temp.name) / "landing"
        self.assertTrue(recorder.refresh_chart(release=True))
        result = self.cover()["cover"]
        self.assertEqual(result["by"], "theseus")
        self.assertEqual(result["stands"], STANDS.replace("Next: A forecast.\n", "Next: A forecast.\nRelease status: Release 1 is Live.\n"))
        sections = {row["key"]: row["text"] for row in result["sections"]}
        self.assertIn(f"| Now | #{build} Build \\| the first piece · Build", sections["how"])
        self.assertIn(f"| Next | #{eligible} Can start now |", sections["how"])
        self.assertTrue(sections["how"].startswith("Daily notes"))
        self.assertEqual(sections["why"], "Keep the reason")
        self.assertEqual(result["waiting"][0]["text"], "Keep the question")

        self.assertTrue(recorder.refresh_chart(release=True))
        self.assertEqual(self.committed(self.refresh(1)), {"status": "already refreshed"})
        self.assertEqual(result, self.cover()["cover"])
        self.deploy(2, minutes=10)
        self.assertEqual(self.committed(self.refresh(2)), {"status": "refreshed"})
        self.assertEqual(self.committed(self.refresh(1)), {"status": "superseded"})
        self.assertIn("Release 2 is Live.", self.cover()["cover"]["stands"])

    def test_runner_uses_health_gap_cadence_and_recent_human_edit_across_restarts(self):
        self.committed(self.bind(self.root))
        self.deploy(1)
        item = self.add("A build in progress", section="now")
        self.build_topic("building")
        self.committed(self.command("pipeline.piece_start", {"numbers": [item], "topic_id": "building", "stage_id": "build"},
                                    WORKSPACE))
        self.write_cover(nature="Tracking", stands="Original", sections={"how": HOW})
        self.tick(40)
        self.assertEqual(self.cover()["cover"]["stands"], "Original")
        self.tick(40, offset=1)
        first = self.cover()
        self.assertIn(f"No release in 40 min; 0 approved items waiting. #{item} A build in progress · Build",
                      first["cover"]["stands"])
        self.assertEqual(first["cover"]["sections"], [{"key": "how", "text": HOW}])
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
