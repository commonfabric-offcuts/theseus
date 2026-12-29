"""Store-backed deploy cases registered by test_tools_deploy."""
from __future__ import annotations

from contextlib import closing, redirect_stderr, redirect_stdout
import datetime
import io
import itertools
import json
from pathlib import Path
import random
import sqlite3
import subprocess
from unittest import mock

from aim_next import admin, cli, pipeline_state, speed_checks
from aim_next.contract import Refusal
from tools import deploy, release_check
from deploy_test_fixtures import CASE, HEAD, NATIVE_CHECK, SHA, UNITS_CHECK, WAKE_CHECK, ChecksHost, counted, log, page
import test_pipeline_stages
from test_pipeline_steering import PipelineCase


class Started(Exception):
    """The deploy reached its restart: everything before the stop went on."""

class DeployAgainstStoreCases:
    """7.2 steps 1 to 9 through the real agent CLI and admin verb into a real store (D15, D27, D31, D35): outcome w1 with
    owner "owner", coordinator agent-a and reporter agent-b; release 22 live at HEAD; release 23's piece combined with no
    commit, as Building Theseus's stages combine before the release commit exists, and moved on into checks."""

    on, add, stages = PipelineCase.on, PipelineCase.add, PipelineCase.stages
    freeze_source = test_pipeline_stages.StagesCase.freeze_source

    def setUp(self):
        super().setUp()
        base = Path(self.temp.name).resolve()
        for name, pid, last in (("run-server-03", 111, None), ("run-runner-02", 222, '{"status": "stopped"}')):
            (base / name).mkdir()
            (base / name / "pid.json").write_text(json.dumps({"pid": pid}))
            if last:
                (base / name / "stdout.log").write_text('{"event": "acquired"}\n' + last + "\n")
        config = {"live": str(base / "live"), "instance": str(base), "server_profile": "agent-a.json", "port": 5192,
                  "runner_profile": "runner.json", "runner_id": "runner-01", "routes": "routes.json", "outcome": "w1", "reporter_profile": "agent-b.json"}
        (base / "deploy.json").write_text(json.dumps(config))
        self.config, self.evidence, self.summary = deploy.load_config(base / "deploy.json"), base / "evidence", base / "summary.json"
        for check in (UNITS_CHECK, NATIVE_CHECK):
            self.define(check)
        self.assertTrue(self.store.record_release({"release": 22, "commit": HEAD, "deployed_at": "2026-11-06T05:28:35-08:00", "items": [],
                                                   "source": "backfill"})["recorded"])
        self.store.record_checks({"outcome": "w1", "commit": HEAD, "started_at": "2026-11-06T04:00:00-08:00", "finished_at": "2026-11-06T04:15:00-08:00",
                                  "tools": {"release-check": release_check.TOOL}, "steps": [], "note": "", "readings": [
                                      {"check_id": "units", "result": "passed", "value": 900, "words": "900"},
                                      {"check_id": "browser-checks", "result": "passed", "value": 10 * len(release_check.NATIVE_STEPS), "words": "all"}]},
                                 "agent-a")
        self.committed(self.on(ships_in_releases=True))
        self.stages({"stage_id": "build", "name": "Build"}, {"stage_id": "wait", "name": "Wait"},
                    {"stage_id": "combine", "name": "Combine", "scope": "release"},
                    {"stage_id": "checks", "name": "Browser checks", "scope": "release", "rounds": "together", "gate": {"checks": ["units", "browser-checks"]}},
                    {"stage_id": "deploy", "name": "Deploy", "scope": "release"})
        numbers = [self.add("Item %d" % n, section="now", size="small") for n in (1, 2)]
        piece = self.committed(self.command("pipeline.piece_start", {"numbers": numbers, "topic_id": "t1", "stage_id": "build"}, {"workspace_id": "w1"}))
        self.freeze_source(piece["piece_id"])
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "wait", "left_outcome": "approved"}, {"piece_id": piece["piece_id"]}))
        self.release = self.committed(self.command("pipeline.combine", {"release_number": 23, "piece_ids": [piece["piece_id"]], "topic_id": "t1"},
                                                   {"workspace_id": "w1"}))["piece_id"]
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "checks", "left_outcome": "passed"}, {"piece_id": self.release}))
        self.kills = []

    def revision(self):
        return self.store.view("owner", "outcome_checks", {"workspace_id": "w1"})["relevant_versions"]["checks"]

    def define(self, check):
        self.committed(self.command("check.define", {"check": check}, {"workspace_id": "w1"}, {"checks_revision": self.revision()}, actor="agent-a"))

    def write_summary(self, failed=(), wake=None):
        """counted(), with ten browser cases a step (one failing in each step named), and a wake replay (runs now, runs at the base) when given."""
        written = counted()
        for step in written["steps"]:
            if step["name"].startswith("native-"):
                broken = step["name"] in failed
                step.update(passed=not broken, exit=int(broken), counts={"tests": 10, "pass": 9 if broken else 10, **({"failed": [CASE]} if broken else {})})
        if wake:
            replay = lambda runs: {"name": "wake-replay", "passed": True, "series": {"aim-ux": {"runs": runs, "median": sorted(runs)[len(runs) // 2]}}}
            written["steps"].append(replay(wake[0]))
            written["base"] = {"commit": HEAD, "tools": {"release-check": release_check.TOOL}, "steps": [replay(wake[1])]}
        self.summary.write_text(json.dumps(dict(written, passed=not failed)))

    def deploy(self, *, dry=False):
        """The deploy's answer, through the real CLI (as the reporter) and admin verb; ps, git and the release records from FakeHost."""
        fallback = ChecksHost(self.config, releases=(page(22), 0), log=log(("Items one and two", ["1", "2"])))
        live_cli, admin_cli = str(self.config.live / "bin/aim-next"), str(self.config.live / "bin/aim-next-admin")

        def run(argv, **kw):
            if len(argv) > 4 and (argv[3] == live_cli and "releases" not in argv or argv[3:5] == [admin_cli, "record-checks"]):
                out, err = io.StringIO(), io.StringIO()
                if argv[3] == live_cli:
                    code = cli.main(argv[4:], stdin=io.BytesIO(b""), stdout=out, stderr=err)
                else:
                    code = admin.main(argv[4:], stdout=out, stderr=err)
                return subprocess.CompletedProcess(argv, code, out.getvalue(), err.getvalue())
            return fallback(argv, **kw)
        with mock.patch.object(deploy, "run", run), \
                mock.patch.object(deploy.os, "kill", lambda pid, sig: self.kills.append((pid, sig))), \
                mock.patch.object(deploy, "wait_exit", return_value="exited"), \
                mock.patch.object(deploy, "start", side_effect=Started), \
                redirect_stdout(io.StringIO()):
            try:
                deploy.deploy(self.config, SHA, self.evidence, self.summary, dry)
            except deploy.Refused as refusal:
                return str(refusal)
            except Started:
                return "restarting"
        self.fail("the deploy neither refused nor reached its restart")

    def speed_pair(self, *, existing=False, two=False):
        """The 1211 failure, with all fifteen checks and an optional earlier fix dossier."""
        for check in speed_checks.definitions():
            self.define(check)
        self.write_summary()
        self.speed_check = "speed-outcome-card"
        if existing:
            when = "2026-11-06T06:00:00-08:00"
            self.store.record_checks({"outcome": "w1", "commit": "e" * 40, "started_at": when, "finished_at": when,
                                      "tools": {}, "steps": [], "readings": [
                                          {"check_id": self.speed_check, "result": "measured", "value": 241,
                                           "words": "241 ms", "fix_topic_id": "t1"}]}, "agent-b")
        def step(value):
            series = {source: [0, 0, 0] for source in speed_checks.SOURCES}
            series[speed_checks.PREFIX + "outcome-card"] = [value] * 3
            if two:
                series[speed_checks.PREFIX + "window-card"] = [value] * 3
            return {"name": speed_checks.STEP, "passed": True, "series": series}

        at = "2026-11-07T06:00:00-08:00"
        tools = {"release-speed": "paired test"}
        pair = {"commit": SHA, "tools": tools, "started_at": at, "finished_at": at,
                "archives": {"live": "a" * 64, "candidate": "b" * 64}, "steps": [step(240)],
                "base": {"commit": HEAD, "tools": tools, "steps": [step(190)]}}
        trees = mock.patch.object(deploy.release_speed, "runtime_trees", side_effect=[{"web": HEAD}, {"web": SHA}])
        measure = mock.patch.object(deploy.release_speed, "measure", side_effect=[pair, pair])
        trees.start()
        self.addCleanup(trees.stop)
        self.measure = measure.start()
        self.addCleanup(measure.stop)
        return pair

    def speed_snapshot(self, expected_holds=1):
        rows = self.sql("SELECT u.id,u.commit_sha,u.base_for_commit,r.check_id,r.value,r.detail FROM check_runs u "
                        "JOIN check_readings r ON r.run_id=u.id WHERE (u.commit_sha=? OR u.base_for_commit=?) "
                        "AND r.check_id LIKE 'speed-%' ORDER BY u.id,r.check_id", (SHA, SHA))
        self.assertEqual(len(rows), 30)
        current = [row for row in rows if row[1] == SHA]
        base = [row for row in rows if row[1:3] == (HEAD, SHA)]
        self.assertEqual([len(current), len(base), len({row[0] for row in rows})], [15, 15, 2])
        for readings, value in ((current, 240), (base, 190)):
            [row] = [r for r in readings if r[3] == self.speed_check]
            self.assertEqual(row[4], value)
            self.assertEqual(json.loads(row[5])["replay_runs"], [value] * 3)
        holds = self.live_view()["speed_holds"]
        self.assertEqual(len(holds), expected_holds)
        self.assertEqual({hold["run_id"] for hold in holds}, {current[0][0]})
        self.assertEqual(self.candidate()["state"], "stopped")
        self.assertEqual(self.kills, [])
        return rows

    def speed_messages(self):
        return self.sql("SELECT topic_id,reply_to,body FROM messages WHERE author_id='agent-b' "
                        "AND body LIKE '%[Measurements]%' ORDER BY seq")

    def assert_speed_notice_history(self):
        """Retries count once for a reader of this outcome. A shared reporter grants no access."""
        [(message, when)] = self.sql("SELECT m.id,o.recorded_ms FROM messages m JOIN operations o "
                                    "ON o.actor_id=m.author_id AND o.id=m.operation_id "
                                    "WHERE m.author_id='agent-b' AND o.kind='check.notify'")
        day = datetime.datetime.fromtimestamp(when / 1000, datetime.timezone.utc).date().isoformat()
        self.committed(self.command("workspace.create", {"id": "other", "title": "Other", "team": ["agent-b"]},
                                    actor="other-reader"))
        for reader, workspace, visible in (("owner", "w1", True), ("other-reader", "other", False)):
            def items(view, **args):
                return self.store.view(reader, view, dict(args, workspace_id=workspace))["items"]

            with self.subTest(reader=reader):
                activity = next(row["last_recorded_act"] for row in items("workspace_team") if row["actor_id"] == "agent-b")
                card = items("workspace_team_cards", actor_ids=["agent-b"])[0]
                topics = items("workspace_team_card_topics", actor_id="agent-b")
                calendar = items("workspace_team_card_calendar", actor_ids=["agent-b"], start_date=day, time_zone="UTC")[0]
                expected = [message] if visible else []
                self.assertEqual([row["post"]["id"] for row in card["topics"]], expected)
                self.assertEqual([row["post"]["id"] for row in topics], expected)
                self.assertEqual(calendar["days"][0]["post_count"], len(expected))
                self.assertEqual(activity, {"recorded_ms": when, "source": {"kind": "message", "id": message}} if visible else None)

    def test_speed_new_dossier_records_first_and_recovers_lost_record_answer(self):
        self.speed_pair()
        record = admin.main

        def lost(*args, **kwargs):
            self.assertEqual(record(*args, **kwargs), 0)
            return 1

        with mock.patch.object(admin, "main", side_effect=lost):
            self.assertIn("was not written", self.deploy())
        original = self.speed_snapshot()
        self.assertEqual(self.speed_messages(), [])
        self.assertIn("pending owner acceptance", self.deploy(dry=True))
        self.assertEqual(self.speed_messages(), [])
        self.assertIn("pending owner acceptance", self.deploy())
        [(topic, parent, body)] = self.speed_messages()
        self.assertIsNone(parent)
        self.assertIn("[Measurements](http://127.0.0.1:5192/?measurements=w1)", body)
        self.assertEqual(self.live_view()["fix_topics"][self.speed_check]["topic_id"], topic)
        self.assertEqual(self.candidate()["worse"][0]["fix_topic"]["id"], topic)
        self.assertEqual(self.live_view()["speed_reports"], [])
        self.assertIn("pending owner acceptance", self.deploy())
        self.assertEqual(self.speed_snapshot(), original)
        self.assertEqual(len(self.speed_messages()), 1)
        self.assertEqual(self.measure.call_count, 2)
        self.assert_speed_notice_history()

    def test_speed_existing_dossier_retries_refusal_then_lost_reply_answer(self):
        self.speed_pair(existing=True)
        write = deploy.as_reporter
        self.config = self.config._replace(tailnet_origin="https://theseus.example", people_port=5193)
        attempted = []

        def reject(config, verb, *args):
            if verb == "check-notify":
                attempted.append(args[args.index("--operation") + 1])
                self.speed_snapshot()
                self.assertEqual(self.sql("SELECT note FROM pipeline_stage_entries WHERE piece_id=? AND left_ms IS NULL",
                                          (self.release,)), [("Held: Cold outcome open to first card got worse.",)])
                with mock.patch.object(type(self.store), "_command_message_post", side_effect=Refusal("MESSAGE_HELD", "Editing")):
                    return write(config, verb, *args)
            return write(config, verb, *args)

        with mock.patch.object(deploy, "as_reporter", side_effect=reject):
            self.assertIn("check-notify was not written", self.deploy())
        original = self.speed_snapshot()
        self.assertEqual(self.speed_messages(), [])
        self.assertEqual(self.live_view()["fix_topics"][self.speed_check]["commit"], SHA)

        # Only the new coordinator can receive the second attempt.
        for kind, args in (("workspace.member_set", {"actor_id": "outsider", "present": True}),
                           ("workspace.coordinator_set", {"actor_id": "outsider"})):
            revision = self.sql("SELECT version FROM workspaces WHERE id='w1'")[0][0]
            self.committed(self.command(kind, args, {"workspace_id": "w1"}, {"workspace_revision": revision}))
        self.sql("UPDATE actors SET enabled=0 WHERE id='agent-a'")

        def lose(config, verb, *args):
            result = write(config, verb, *args)
            if verb == "check-notify":
                attempted.append(args[args.index("--operation") + 1])
                raise deploy.Refused("lost answer")
            return result

        with mock.patch.object(deploy, "as_reporter", side_effect=lose):
            self.assertEqual(self.deploy(), "lost answer")
        self.assertEqual(attempted[1], attempted[0] + "-1")
        self.assertIn("pending owner acceptance", self.deploy())
        [(topic, parent, body)] = self.speed_messages()
        self.assertEqual((topic, parent), ("t1", self.opening["id"]))
        [(addressed,)] = self.sql("SELECT addressees FROM messages WHERE author_id='agent-b' AND operation_id=?", (attempted[1],))
        self.assertEqual(json.loads(addressed), ["outsider"])
        self.assertIn("[Measurements](https://theseus.example/?measurements=w1)", body)
        self.assertEqual(self.speed_snapshot(), original)
        self.assertEqual(self.live_view()["speed_reports"], [])
        self.assert_speed_notice_history()

    def test_speed_hold_and_skipped_native_check_each_notify_once_after_lost_answers(self):
        self.speed_pair()
        # Live had native results. The candidate has no native reading and no allowance for fewer checks.
        summary = json.loads(self.summary.read_text())
        summary["steps"] = [step for step in summary["steps"] if not step["name"].startswith("native-")]
        self.summary.write_text(json.dumps(dict(summary, passed=False)))
        record = admin.main

        def lost_record(*args, **kwargs):
            self.assertEqual(record(*args, **kwargs), 0)
            return 1

        with mock.patch.object(admin, "main", side_effect=lost_record):
            self.assertIn("was not written", self.deploy())
        original = self.speed_snapshot()
        [report] = self.live_view()["speed_reports"]
        planned = {item["check_id"]: item["operation"] for item in report["notices"]}
        self.assertEqual(set(planned), {"browser-checks", self.speed_check})
        target = {"workspace_id": "w1", "run_id": report["run_id"], "check_id": "browser-checks"}
        self.assertEqual(self.sql("SELECT check_id FROM check_readings WHERE run_id=? AND check_id='browser-checks'",
                                  (report["run_id"],)), [])
        self.rejected(self.command("check.notify", {}, target, actor="owner", op=planned["browser-checks"]), "FORBIDDEN")
        self.rejected(self.command("check.notify", {}, dict(target, check_id="units"), actor="agent-b"), "NOT_FOUND")
        write = deploy.as_reporter

        def lost_answer(config, verb, *args):
            result = write(config, verb, *args)
            if verb == "check-notify":
                raise deploy.Refused("lost " + args[2])
            return result

        with mock.patch.object(deploy, "as_reporter", side_effect=lost_answer):
            self.assertCountEqual(self.deploy().splitlines(), ["lost browser-checks", "lost " + self.speed_check])
        for _ in range(2):
            self.assertIn("pending owner acceptance", self.deploy())
            self.assertEqual(self.live_view()["speed_reports"], [])
            self.assertEqual(self.speed_snapshot(), original)
            posts = self.sql("SELECT s.ref,m.operation_id FROM messages m JOIN message_subjects s ON s.message_id=m.id "
                             "WHERE m.author_id='agent-b' AND s.kind='check'")
            self.assertCountEqual(posts, planned.items())
        self.assertEqual(self.measure.call_count, 2)

    def test_speed_outbox_saved_before_dispatch_survives_a_changed_destination(self):
        sample = json.dumps(self.speed_pair(existing=True))
        stale = self.live_view()
        dispatch = cli.Agent.dispatch
        saved = []

        def stop(agent, directory, request, send=None):
            command = request["command"]
            if command["kind"] == "check.notify":
                path = directory / (command["operation_id"] + ".request.json")
                saved.append((path, path.read_bytes(), command))
                raise cli.Failed(1)
            return dispatch(agent, directory, request, send)

        with mock.patch.object(cli.Agent, "dispatch", new=stop):
            self.assertIn("check-notify was not written", self.deploy())
        [(path, original, command)] = saved
        rows = self.speed_snapshot()
        operation = command["operation_id"]
        self.assertEqual(self.sql("SELECT id FROM operations WHERE actor_id='agent-b' AND id=?", (operation,)), [])
        self.assertEqual(self.speed_messages(), [])
        self.assertEqual(command["args"], {})
        self.assertEqual(set(command["target"]), {"workspace_id", "run_id", "check_id"})
        recorded = json.loads((self.evidence / "checks-run.json").read_text())
        self.assertEqual(recorded["expected_speed_hold"], stale["speed_hold_revision"])
        winner = command["target"]["run_id"]
        self.assertEqual(self.live_view()["speed_hold_revision"], winner)
        replay = self.store.record_checks(recorded, "agent-b")
        self.assertEqual(replay["run_id"], winner)
        self.assertFalse(replay["recorded"])

        # Two other deploys already read the old view. Neither a second hold nor a
        # passing pair can take over the retry or displace the original readings.
        for minute, value in enumerate((241, 190), 1):
            other = json.loads(sample)
            at = "2026-11-07T06:%02d:00-08:00" % minute
            other.update(started_at=at, finished_at=at)
            other["steps"][0]["series"][speed_checks.PREFIX + "outcome-card"] = [value] * 3
            with self.subTest(value=value), mock.patch.object(deploy, "live_checks", return_value=stale), \
                    mock.patch.object(deploy.release_speed, "runtime_trees", side_effect=[{"web": HEAD}, {"web": SHA}]), \
                    mock.patch.object(deploy.release_speed, "measure", return_value=other):
                self.assertIn("SPEED_HOLD_CHANGED", self.deploy())
                self.assertEqual(self.speed_snapshot(), rows)
                self.assertEqual(path.read_bytes(), original)
                self.assertEqual(self.speed_messages(), [])

        self.rejected(self.command("check.notify", {}, command["target"], actor="owner"), "FORBIDDEN")
        self.rejected(self.command("check.notify", {}, command["target"], actor="agent-b"), "REVISION_CONFLICT")
        version = self.sql("SELECT version FROM topics WHERE id='t1'")[0][0]
        self.committed(self.command("topic.update", {"archived": True}, {"topic_id": "t1"}, {"topic_revision": version}))
        self.assertIn("pending owner acceptance", self.deploy())
        self.assertIn("pending owner acceptance", self.deploy())
        self.assertEqual(path.read_bytes(), original)
        [(topic, parent, _)] = self.speed_messages()
        self.assertNotEqual(topic, "t1")
        self.assertIsNone(parent)
        self.assertEqual(self.sql("SELECT topic_id FROM messages WHERE author_id='agent-b' AND operation_id=?", (operation,)), [(topic,)])
        self.assertEqual(self.speed_snapshot(), rows)
        self.assertEqual(self.live_view()["speed_reports"], [])

    def test_speed_archived_destination_and_racing_note_use_a_new_topic_and_keep_the_human_note(self):
        self.speed_pair(existing=True)
        write = deploy.as_reporter

        def race(config, verb, *args):
            if verb == "stage-note":
                self.committed(self.command("pipeline.stage_note", {"note": "Checking manually"}, {"piece_id": self.release}))
            return write(config, verb, *args)

        with mock.patch.object(deploy, "as_reporter", side_effect=race):
            self.assertIn("stage-note was not written", self.deploy())
        original = self.speed_snapshot()
        self.assertEqual(self.speed_messages(), [])
        version = self.sql("SELECT version FROM topics WHERE id='t1'")[0][0]
        self.committed(self.command("topic.update", {"archived": True}, {"topic_id": "t1"}, {"topic_revision": version}))
        self.assertIn("pending owner acceptance", self.deploy())
        self.assertIn("pending owner acceptance", self.deploy())
        [(topic, parent, _)] = self.speed_messages()
        self.assertNotEqual(topic, "t1")
        self.assertIsNone(parent)
        self.assertEqual(self.live_view()["fix_topics"][self.speed_check]["topic_id"], topic)
        self.assertEqual(self.sql("SELECT note FROM pipeline_stage_entries WHERE piece_id=? AND left_ms IS NULL",
                                  (self.release,)), [("Checking manually",)])
        self.assertEqual(self.speed_snapshot(), original)
        self.assertEqual(self.live_view()["speed_reports"], [])

    def test_speed_lost_note_answer_and_first_notice_failure_do_not_repeat_committed_writes(self):
        self.speed_pair(two=True)
        write = deploy.as_reporter
        attempts = []

        def stop(config, verb, *args):
            attempts.append(verb)
            if verb == "check-notify" and attempts.count("check-notify") == 1:
                raise deploy.Refused("notice offline")
            result = write(config, verb, *args)
            if verb == "stage-note":
                raise deploy.Refused("lost note")
            return result

        with mock.patch.object(deploy, "as_reporter", side_effect=stop):
            self.assertEqual(self.deploy(), "lost note")
            original = self.speed_snapshot(2)
            self.committed(self.command("pipeline.stage_note", {"note": "Operator investigation"}, {"piece_id": self.release}))
            self.assertEqual(self.deploy(), "notice offline")
            self.assertEqual(len(self.speed_messages()), 1)
            self.assertIn("pending owner acceptance", self.deploy())
            self.assertIn("pending owner acceptance", self.deploy())
        self.assertEqual(attempts, ["stage-note", "check-notify", "check-notify", "check-notify"])
        self.assertEqual(self.sql("SELECT note FROM pipeline_stage_entries WHERE piece_id=? AND left_ms IS NULL",
                                  (self.release,)), [("Operator investigation",)])
        self.assertEqual(self.sql("SELECT count(*) FROM operations WHERE actor_id='agent-b' AND kind='pipeline.stage_note' "
                                  "AND id LIKE 'speed-%-note'"), [(1,)])
        self.assertEqual(self.speed_snapshot(2), original)
        self.assertEqual(len({row[0] for row in self.speed_messages()}), 2)
        self.assertEqual(self.live_view()["speed_reports"], [])

    def candidate(self):
        return self.store.view("owner", "outcome_checks", {"workspace_id": "w1"})["loop"]["candidate"]

    def stage(self):
        return self.sql("SELECT stage_id,entered_by FROM pipeline_stage_entries WHERE piece_id=? AND left_ms IS NULL", (self.release,))[0]

    def test_a_failing_browser_case_holds_the_release_with_its_fix_topic_and_its_items_can_go_back_to_building(self):
        # Mockup 14's "A check fails": a summary that did not pass is measured, told and recorded before the refusal.
        self.write_summary(failed=("native-live",))
        topics = self.sql("SELECT count(*) FROM topics")[0][0]
        self.assertEqual(self.deploy(), "Browser checks got worse: a passing check now fails")
        [(topic, title, creator)] = self.sql("SELECT id,title,creator_id FROM topics WHERE kind='topic' AND id NOT IN ('t1')")
        self.assertEqual((title, creator), ("“%s” fails at the release 23 candidate" % CASE, "agent-b"))
        self.assertEqual(self.sql("SELECT actor_id FROM topic_participants WHERE topic_id=? ORDER BY actor_id", (topic,)), [("agent-a",), ("agent-b",)])
        candidate = self.candidate()
        self.assertEqual((candidate["label"], candidate["state"], [(item["check_id"], item["fix_topic"]["id"]) for item in candidate["worse"]]),
                         ("Release 23 candidate", "stopped", [("browser-checks", topic)]))
        self.assertEqual(self.sql("SELECT note FROM pipeline_stage_entries WHERE piece_id=? AND left_ms IS NULL", (self.release,)),
                         [("Held: Browser checks got worse.",)])
        self.assertEqual(self.kills, [])
        # Run again for the same commit, it finds the same run and topic and tells nobody twice.
        messages = self.sql("SELECT count(*) FROM messages WHERE topic_id=?", (topic,))
        self.assertEqual(self.deploy(), "Browser checks got worse: a passing check now fails")
        self.assertEqual((self.sql("SELECT count(*) FROM topics")[0][0], self.sql("SELECT count(*) FROM messages WHERE topic_id=?", (topic,))),
                         (topics + 1, messages))
        self.assertEqual(self.stage(), ("checks", "owner"), "held in checks")
        # D35: the owner takes the cause's item back to building, in the fix topic.
        back = self.committed(self.command("pipeline.piece_start", {"numbers": [1], "topic_id": topic, "stage_id": "build", "from_release": True},
                                           {"workspace_id": "w1"}))
        self.assertEqual(back["numbers"], [1])
        self.assertEqual(self.sql("SELECT number,left_reason FROM pipeline_piece_members WHERE piece_id=? ORDER BY number", (self.release,)),
                         [(1, "returned"), (2, None)])
        # The candidate lists the items still in the release; the one taken back is named under "after".
        candidate = self.candidate()
        self.assertEqual((candidate["items"], [item["number"] for item in candidate["after"]["returned"]]), ([2], [1]))

    def test_the_release_checks_report_enters_the_next_round_of_checks_and_shows_its_running_steps(self):
        # 7.1 --report through the real agent CLI (D35, D36): already in checks, the piece enters round 2, held.
        reporter = release_check.Reporter(str(Path(cli.__file__).resolve().parents[1] / "bin" / "aim-next"), str(self.profiles["agent-b"]), "w1", "d" * 40)
        self.evidence.mkdir()
        with redirect_stderr(io.StringIO()) as err:
            reporter.start(2)
            reporter.note([], {"name": "python-units", "since_ms": 1}, self.evidence)
        self.assertEqual(err.getvalue(), "")
        self.assertEqual(self.sql("SELECT stage_id,round,left_outcome FROM pipeline_stage_entries WHERE piece_id=? ORDER BY entered_ms,round",
                                  (self.release,))[-2:], [("checks", 1, "held"), ("checks", 2, None)])
        candidate = self.candidate()
        self.assertEqual((candidate["state"], candidate["commit"], [(step["name"], step["state"]) for step in candidate["steps"]][:1]),
                         ("running", "d" * 40, [("python-units", "running")]))
        landed = {"name": "python-units", "tool": "unittest", "passed": True, "counts": {"tests": 600, "pass": 600},
                  "started_at": "2026-11-07T08:00:00-08:00", "finished_at": "2026-11-07T08:01:00-08:00"}
        with redirect_stderr(io.StringIO()):
            reporter.note([landed], {"name": "node-units", "since_ms": 2}, self.evidence)
        steps = [(step["name"], step["state"]) for step in self.candidate()["steps"]]
        self.assertEqual(steps[:2], [("python-units", "landed"), ("node-units", "running")])

    def test_a_replay_measured_beside_code_that_is_not_live_is_refused_before_anything_is_told_or_stopped(self):
        self.define(WAKE_CHECK)
        topics = self.sql("SELECT count(*) FROM topics")
        for base in ("e" * 40, None):
            with self.subTest(base=base):
                self.write_summary(wake=([20.0, 21.0], [13.0, 13.4]))
                written = json.loads(self.summary.read_text())
                if base is None:
                    del written["base"]
                else:
                    written["base"]["commit"] = base
                self.summary.write_text(json.dumps(written))
                self.assertEqual(self.deploy(), "the replay was measured beside %s, but release 22 (%s) is live; run the release check again; "
                                 "nothing was stopped" % (base[:12] if base else "nothing (the summary has no base)", HEAD[:12]))
                self.assertEqual((self.kills, self.sql("SELECT count(*) FROM topics"), self.sql("SELECT count(*) FROM check_runs WHERE commit_sha=?", (SHA,))),
                                 ([], topics, [(0,)]))
        # Beside the live head, the same replay is measured (and here it got worse).
        self.write_summary(wake=([20.0, 21.0], [13.0, 13.4]))
        self.assertEqual(self.deploy(), "Wake time got worse: aim-ux got worse in every run")

    def test_a_replay_that_ran_fewer_times_than_its_check_asks_is_refused_before_anything_is_told_or_stopped(self):
        # Item 166: the release check runs the replay once unless asked; a rule of two would read it as worse and tell it.
        self.define(WAKE_CHECK)
        topics = self.sql("SELECT count(*) FROM topics")
        for now, base in (([20.0], [13.0, 13.4]), ([20.0, 21.0], [13.0])):
            with self.subTest(now=now, base=base):
                self.write_summary(wake=(now, base))
                self.assertEqual(self.deploy(), "the wake replay ran 1 time and wake-time asks for 2; run the release check with --repeats 2; "
                                 "nothing was stopped")
                self.assertEqual((self.kills, self.sql("SELECT count(*) FROM topics"), self.sql("SELECT count(*) FROM check_runs WHERE commit_sha=?", (SHA,))),
                                 ([], topics, [(0,)]))

    def test_a_worse_measure_the_owner_accepts_lets_the_same_commit_go_on_into_deploy(self):
        self.define(WAKE_CHECK)
        self.write_summary(wake=([20.0, 21.0], [13.0, 13.4]))
        self.assertEqual(self.deploy(), "Wake time got worse: aim-ux got worse in every run")
        candidate = self.candidate()
        self.assertEqual((candidate["state"], candidate["you_accept"], candidate["tools_same_as_base"]), ("stopped", True, True))
        [(title,)] = self.sql("SELECT title FROM topics WHERE kind='topic' AND id NOT IN ('t1')")
        self.assertEqual(title, "Wake time got worse at the release 23 candidate")
        # D31: only on the owner's own word.
        self.committed(self.command("check.accept_worse", {"run_id": candidate["run_id"], "why": "Worth it for the faster wakes"},
                                    {"workspace_id": "w1", "check_id": "wake-time"}, {"checks_revision": self.revision()}, actor="owner"))
        self.assertEqual(self.deploy(), "restarting")
        self.assertEqual(self.candidate()["state"], "accepted")
        self.assertEqual(self.sql("SELECT count(*) FROM check_runs WHERE commit_sha=? AND base_for_commit IS NULL", (SHA,)), [(1,)], "the same run")
        self.assertEqual(self.stage(), ("deploy", "agent-b"))
        self.assertEqual(self.sql("SELECT left_outcome,left_by FROM pipeline_stage_entries WHERE piece_id=? AND stage_id='checks'", (self.release,)),
                         [("passed", "agent-b")])
        self.assertEqual([pid for pid, _ in self.kills], [222, 111], "then everything stops, as before")

    def test_without_a_run_at_its_commit_the_release_piece_cannot_leave_checks(self):
        # The gate reads the release piece's own readings (D18); the deploy's 02-run is what writes them.
        self.rejected(self.command("pipeline.stage_enter", {"stage_id": "deploy", "left_outcome": "passed"}, {"piece_id": self.release}, actor="agent-b"),
                      "STAGE_GATED")
        self.write_summary()
        self.assertEqual(self.deploy(), "restarting")
        self.assertEqual(self.stage(), ("deploy", "agent-b"))
        self.assertEqual(json.loads((self.evidence / "03-stage.json").read_text())["entered"], "deploy")

    def recorded(self, commit, units="passed", base=None, at="2026-11-07T04:00:00-08:00"):
        """A release-check run of the outcome recorded as the deploy's 02-run records one, with its base rerun when given."""
        run = {"outcome": "w1", "commit": commit, "started_at": at, "finished_at": at, "tools": {"release-check": release_check.TOOL},
               "steps": [], "note": "", "readings": [{"check_id": "units", "result": units, "value": 900, "words": "900"},
                                                      {"check_id": "browser-checks", "result": "passed", "value": 10, "words": "all"}]}
        if base:
            run["base"] = dict(run, commit=HEAD, readings=[dict(reading, result=base) for reading in run["readings"]])
        return self.store.record_checks(run, "agent-b")

    def move_on(self, actor="agent-a"):
        return self.command("pipeline.stage_enter", {"stage_id": "deploy", "left_outcome": "passed"}, {"piece_id": self.release}, actor=actor)

    def test_the_release_piece_reads_its_own_candidates_and_nothing_else(self):
        # A base rerun that passed and a run of the live release's commit are not this release's readings.
        self.recorded(SHA, units="failed", base="passed")
        self.recorded(HEAD, at="2026-11-07T04:30:00-08:00")
        self.rejected(self.move_on(), "STAGE_GATED")
        # Whatever commit the candidate is, its passing run is what the gate reads: no commit was named at combine.
        self.recorded("d" * 40, at="2026-11-07T05:00:00-08:00")
        self.committed(self.move_on())
        self.assertEqual(self.stage(), ("deploy", "agent-a"))

    def test_a_new_commit_after_a_stop_is_checked_and_shipped_as_the_release(self):
        # D35: the first candidate stopped; its cause goes back to building; the next commit is checked and goes on.
        older = "d" * 40
        self.recorded(older, units="failed")
        self.assertEqual((self.candidate()["commit"], self.candidate()["state"]), (older, "stopped"))
        self.committed(self.command("opening.save", {"workspace_id": "w1", "topic_id": "t-fix", "title": "Fix", "participants": ["owner"],
                                                     "body": "Unit checks failed", "attachments": []}, {"opening_id": "o-fix"}, {"opening_revision": 0}, actor="agent-a"))
        self.committed(self.command("opening.publish", {}, {"opening_id": "o-fix"}, {"opening_revision": 1}, actor="agent-a"))
        self.committed(self.command("pipeline.piece_start", {"numbers": [1], "topic_id": "t-fix", "stage_id": "build", "from_release": True},
                                    {"workspace_id": "w1"}, actor="agent-a"))
        self.assertEqual(self.sql("SELECT number,left_reason FROM pipeline_piece_members WHERE piece_id=? ORDER BY number", (self.release,)),
                         [(1, "returned"), (2, None)])
        self.write_summary()
        self.assertEqual(self.deploy(), "restarting")
        self.assertEqual((self.candidate()["commit"], self.candidate()["state"]), (SHA, "passed"))
        self.assertEqual(self.stage(), ("deploy", "agent-b"))
        # What shipped is the item still in it; the one taken back has not shipped, and is not what keeps the release open.
        self.assertTrue(self.store.record_release({"release": 23, "commit": SHA, "deployed_at": "2026-11-07T09:00:00-08:00", "items": [2],
                                                   "source": "deploy"})["recorded"])
        view = self.store.view("agent-b", "outcome_live", {"workspace_id": "w1", "commit": SHA})
        self.assertEqual((view["release_piece"], view["candidate_release"]), (None, 24))

    def topic_of_w1(self, topic, workspace="w1"):
        self.committed(self.command("opening.save", {"workspace_id": workspace, "topic_id": topic, "title": "Work " + topic, "participants": ["owner"],
                                                     "body": "work", "attachments": []}, {"opening_id": "o-" + topic}, {"opening_revision": 0}, actor="agent-a"))
        self.committed(self.command("opening.publish", {}, {"opening_id": "o-" + topic}, {"opening_revision": 1}, actor="agent-a"))
        return topic

    def approved(self, numbers, topic, workspace="w1", **args):
        """A piece of these items started in topic and approved, waiting to be combined."""
        piece = self.committed(self.command("pipeline.piece_start", dict({"numbers": list(numbers), "topic_id": topic, "stage_id": "build"}, **args),
                                            {"workspace_id": workspace}, actor="agent-a"))["piece_id"]
        self.freeze_source(piece)
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "wait", "left_outcome": "approved"}, {"piece_id": piece}))
        return piece

    def combine(self, pieces, workspace="w1", **args):
        return self.command("pipeline.combine", dict({"piece_ids": list(pieces), "topic_id": "t1" if workspace == "w1" else "t-w2"}, **args),
                            {"workspace_id": workspace})

    def live_view(self, workspace="w1"):
        return self.store.view("agent-b", "outcome_live", {"workspace_id": workspace, "commit": SHA})

    def open_entry(self, piece):
        return self.sql("SELECT stage_id FROM pipeline_stage_entries WHERE piece_id=? AND left_ms IS NULL", (piece,))

    def test_a_stopped_release_whose_items_all_go_back_is_put_together_again_as_the_same_release(self):
        # The emptied piece used to stay the release: the rebuilt work was refused as 23, combined as 24, and the deploy
        # moved the empty piece into deploy. Every item going back ends the release, and a number is spent only by a record.
        self.recorded("d" * 40, units="failed")
        rebuilt = self.approved((1, 2), self.topic_of_w1("t-fix"), from_release=True)
        self.assertEqual(self.sql("SELECT stage_id,left_outcome,left_note FROM pipeline_stage_entries WHERE piece_id=? ORDER BY seq", (self.release,))[-1],
                         ("checks", "held", "Every item went back to building"))
        self.assertEqual((self.live_view()["candidate_release"], self.live_view()["release_piece"]), (23, None))
        self.assertIsNone(self.store.view("owner", "pipeline", {"workspace_id": "w1"})["facts"]["next_release"])
        again = self.committed(self.combine([rebuilt], release_number=23))
        self.assertEqual((again["release_number"], self.live_view()["release_piece"]["id"]), (23, again["piece_id"]))
        # The ended release's stopped run is not the new release's candidate, so nothing holds the new release.
        self.assertIsNone(self.candidate())
        self.rejected(self.command("pipeline.piece_start", {"numbers": [1], "topic_id": "t-fix", "stage_id": "build", "from_release": True},
                                   {"workspace_id": "w1"}, actor="agent-a"), "RELEASE_NOT_HELD")
        self.assertEqual(self.store.view("owner", "pipeline", {"workspace_id": "w1"})["facts"]["next_release"]["piece_id"], again["piece_id"])
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "checks", "left_outcome": "passed"}, {"piece_id": again["piece_id"]}))
        self.write_summary()
        self.assertEqual(self.deploy(), "restarting")
        self.assertEqual(json.loads((self.evidence / "03-stage.json").read_text())["piece"]["id"], again["piece_id"])
        self.assertEqual((self.open_entry(again["piece_id"]), self.open_entry(self.release)), ([("deploy",)], []))
        self.assertEqual((self.candidate()["label"], self.candidate()["items"], self.candidate()["state"]), ("Release 23 candidate", [1, 2], "passed"))

    def test_a_release_whose_items_are_all_dropped_ends_and_never_held_its_number(self):
        for number in (1, 2):
            version = self.sql("SELECT version FROM pipeline_items WHERE workspace_id='w1' AND number=?", (number,))[0][0]
            self.committed(self.command("pipeline.item_move", {"section": "dropped", "underway_confirmed": True}, {"workspace_id": "w1", "number": number},
                                        {"item_revision": version}, actor="owner"))
        self.assertEqual((self.open_entry(self.release), self.live_view()["release_piece"]), ([], None))
        new = self.approved([self.add("Item 3", section="now", size="small")], self.topic_of_w1("t-new"))
        again = self.committed(self.combine([new], release_number=23))
        view = self.live_view()
        self.assertEqual((view["candidate_release"], view["release_piece"]["id"], view["release_piece"]["release"]), (23, again["piece_id"], 23))

    def test_the_next_release_is_combined_once_this_one_has_shipped(self):
        # One release at a time (3.4): work approved while release 23 is in checks waits, so the deploy, the Reporter
        # and the readings can only ever mean release 23's piece.
        waiting = self.approved([self.add("Item 3", section="now", size="small")], self.topic_of_w1("t-two"))
        refused = self.combine([waiting], release_number=24)
        self.rejected(refused, "RELEASE_OPEN")
        self.assertIn("Release 23 is still being put together (Browser checks)", refused["error"]["message"])
        self.assertEqual(self.open_entry(waiting), [("wait",)], "nothing was combined")
        self.rejected(self.combine([waiting]), "RELEASE_OPEN")
        self.write_summary()
        self.assertEqual(self.deploy(), "restarting")
        self.assertEqual((self.stage(), self.sql("SELECT DISTINCT piece_id FROM check_readings WHERE piece_id IS NOT NULL")),
                         (("deploy", "agent-b"), [(self.release,)]))
        self.assertTrue(self.store.record_release({"release": 23, "commit": SHA, "deployed_at": "2026-11-07T09:00:00-08:00", "items": [1, 2],
                                                   "source": "deploy"})["recorded"])
        self.assertEqual((self.live_view()["release_piece"], self.live_view()["candidate_release"]), (None, 24), "release 23 shipped")
        self.rejected(self.combine([waiting], release_number=23), "RELEASE_NUMBER")
        later = self.committed(self.combine([waiting]))
        self.assertEqual((later["release_number"], self.live_view()["release_piece"]["id"]), (24, later["piece_id"]))
        # Release 24 has no run of its own, so it cannot leave checks on release 23's readings.
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "checks", "left_outcome": "passed"}, {"piece_id": later["piece_id"]}))
        self.rejected(self.command("pipeline.stage_enter", {"stage_id": "deploy", "left_outcome": "passed"}, {"piece_id": later["piece_id"]},
                                   actor="agent-a"), "STAGE_GATED")

    def ship_naming(self, items):
        """Release 23 (items 1 and 2) passes its checks, the deploy moves it into deploy, and its record names these items."""
        self.write_summary()
        self.assertEqual(self.deploy(), "restarting")
        self.assertTrue(self.store.record_release({"release": 23, "commit": SHA, "deployed_at": "2026-11-07T09:00:00-08:00", "items": list(items),
                                                   "source": "deploy"})["recorded"])

    def assert_release_23_shipped(self):
        """Nothing reads release 23's piece as release 24, and the shipped piece moves no more."""
        view = self.live_view()
        self.assertEqual((view["release_piece"], view["candidate_release"]), (None, 24))
        self.assertIsNone(self.store.view("owner", "pipeline", {"workspace_id": "w1"})["facts"]["next_release"])
        self.assertIsNone(self.candidate())
        self.rejected(self.command("pipeline.stage_enter", {"stage_id": "checks", "left_outcome": "passed"}, {"piece_id": self.release}), "PIECE_CLOSED")
        self.rejected(self.command("pipeline.stage_note", {"note": "Release 24 starts"}, {"piece_id": self.release}), "PIECE_CLOSED")
        self.assertEqual(self.open_entry(self.release), [], "its record closed it")
        self.assertEqual(self.entries(self.release)[-1], ("deploy", "shipped", "Shipped in release 23"))

    def combined_as_24_and_gated(self, numbers):
        """The items the record left out went back to building when it was written, so they are built again, and release 24
        is checked on its own run."""
        later = self.committed(self.combine([self.approved(numbers, self.topic_of_w1("t-again"))]))
        self.assertEqual(self.sql("SELECT number,left_reason FROM pipeline_piece_members WHERE piece_id=? ORDER BY number", (self.release,)),
                         [(number, "returned" if number in numbers else None) for number in (1, 2)])
        self.assertEqual((later["release_number"], later["numbers"], self.live_view()["release_piece"]["id"]), (24, list(numbers), later["piece_id"]))
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "checks", "left_outcome": "passed"}, {"piece_id": later["piece_id"]}))
        self.rejected(self.command("pipeline.stage_enter", {"stage_id": "deploy", "left_outcome": "passed"}, {"piece_id": later["piece_id"]},
                                   actor="agent-a"), "STAGE_GATED")

    def test_a_release_whose_record_names_only_some_of_its_items_has_shipped(self):
        # A trailer that missed item 2: the deploy shipped release 23's commit, so release 23 has shipped. Its piece used to
        # stay "the release", read as release 24 with items 1 and 2, release 23's commit and readings, and could be moved
        # back into checks and on into deploy with no run of release 24.
        self.ship_naming([1])
        self.assert_release_23_shipped()
        self.combined_as_24_and_gated([2])

    def test_a_release_recorded_with_no_items_has_shipped(self):
        # deploy --no-items records release 23's commit and names no item.
        self.ship_naming([])
        self.assert_release_23_shipped()
        self.combined_as_24_and_gated([1, 2])

    def entries(self, piece):
        return self.sql("SELECT stage_id,left_outcome,left_note FROM pipeline_stage_entries WHERE piece_id=? ORDER BY seq", (piece,))

    def members(self, piece):
        return self.sql("SELECT number,left_reason FROM pipeline_piece_members WHERE piece_id=? ORDER BY number", (piece,))

    def record(self, number, commit, items, source="deploy", at="2026-11-07T09:00:00-08:00"):
        return self.store.record_release({"release": number, "commit": commit, "deployed_at": at, "items": list(items), "source": source})

    @staticmethod
    def live(number, at=None):
        """The note on a topic the pipeline holds shipped in this release (docs/pipeline.md): when it went live, in the
        page's dated form, as record() writes a release after 22 and backfill() an older one, unless at says otherwise."""
        when = datetime.datetime.fromisoformat(at or ("2026-11-07T09:00:00-08:00" if number > 22 else "2026-10-0%dT09:00:00-07:00" % number))
        return "Live in release %d since %s" % (number, when.strftime("%-I:%M %p %a %b %-d"))

    def start_of(self, numbers, topic):
        return self.command("pipeline.piece_start", {"numbers": list(numbers), "topic_id": self.topic_of_w1(topic), "stage_id": "build"},
                            {"workspace_id": "w1"}, actor="agent-a")

    def test_the_record_of_the_next_release_ships_the_release_whatever_commit_or_items_it_names(self):
        # 3.4: the release is the next release, so the record of that number ships it, from the stage it is in, even a
        # deploy of another commit naming none of its items; an item no record names has not shipped and goes back to building.
        self.recorded("d" * 40)
        self.assertTrue(self.record(23, "e" * 40, [])["recorded"])
        self.assertEqual((self.live_view()["release_piece"], self.live_view()["candidate_release"]), (None, 24))
        self.assertEqual((self.entries(self.release)[-1], self.members(self.release)),
                         (("checks", "shipped", "Shipped in release 23"), [(1, "returned"), (2, "returned")]))
        # Release 23 shares topic t1 with the piece of items 1 and 2, which went back to building, so t1 stays open.
        self.assertEqual(self.topics("t1"), [("t1", "active", "")])
        # The items it names stay in it; the rest go back.
        later = self.committed(self.combine([self.approved([1, 2], self.topic_of_w1("t-again"))], commit_sha="a" * 40))
        self.assertTrue(self.record(24, "f" * 40, [1], source="backfill")["recorded"])
        self.assertEqual((self.live_view()["release_piece"], self.entries(later["piece_id"])[-1], self.members(later["piece_id"])),
                         (None, ("combine", "shipped", "Shipped in release 24"), [(1, None), (2, "returned")]))
        # The same record written again is the record already there, and ends nothing.
        again = self.committed(self.combine([self.approved([2], self.topic_of_w1("t-four"))], commit_sha="a" * 40))
        self.assertFalse(self.record(24, "f" * 40, [1], source="backfill")["recorded"])
        self.assertEqual(self.live_view()["release_piece"], {"id": again["piece_id"], "release": 25, "stage": "combine", "round": 1})

    def test_a_record_of_an_older_release_ends_no_release_and_only_the_items_it_names_leave_it(self):
        # Release 5 recorded late (a backfill, or a deploy's kept or went-live record) names item 1: item 1 shipped in
        # release 5, so it leaves release 23, which stays open in its stage with item 2 and is still release 23.
        self.recorded("d" * 40)
        self.assertTrue(self.record(5, "e" * 40, [1], source="backfill", at="2026-10-01T09:00:00-07:00")["recorded"])
        self.assertEqual(self.live_view()["release_piece"], {"id": self.release, "release": 23, "stage": "checks", "round": 1})
        self.assertEqual((self.open_entry(self.release), self.members(self.release)), ([("checks",)], [(1, "returned"), (2, None)]))
        # Item 1's piece of work has finished, but its topic holds release 23, still under way, so it stays open.
        self.assertEqual(self.sql("SELECT state FROM topics WHERE id='t1'"), [("active",)])
        # Item 1 shipped, so the candidate does not say it went back to building.
        self.assertIsNone(self.candidate()["after"])
        self.assertEqual(self.store.view("owner", "pipeline", {"workspace_id": "w1"})["facts"]["next_release"]["items"], [2])
        # The record of release 23 then ships it with item 2.
        self.assertTrue(self.record(23, "d" * 40, [2])["recorded"])
        self.assertEqual((self.live_view()["release_piece"], self.entries(self.release)[-1], self.members(self.release)),
                         (None, ("checks", "shipped", "Shipped in release 23"), [(1, "returned"), (2, None)]))

    def test_an_item_a_record_names_is_never_built_again_whichever_record_named_it(self):
        # Within one deploy: release 23 went live without its record, so its record (items 1) is written first and ships
        # release 23, which sends item 2 back to building; the deploy's own record, release 24, then names item 2.
        self.assertTrue(self.record(23, "d" * 40, [1], source="backfill")["recorded"])
        self.assertTrue(self.record(24, SHA, [2])["recorded"])
        for number in (1, 2):
            refused = self.start_of([number], "t-again-%d" % number)
            self.rejected(refused, "ITEM_SHIPPED")
            self.assertIn("%d shipped in release %d" % (number, 22 + number), refused["error"]["message"])
        # One the records do not name is built as before.
        self.committed(self.start_of([self.add("Item 3", section="now", size="small")], "t-three"))

    # Keep the historical test ID. Shipped agent Build topics now close as Done (1081).
    def test_a_piece_whose_items_have_all_shipped_is_finished_and_its_topic_ready_for_review(self):
        # 7.2 step 11 (D1): the record of release 23 names items 1 to 4. Release 23's own topic and the piece of item 3
        # are finished, "Shipped in release 23"; the piece of items 4 and 5 still builds item 5, so it and its topic stay
        # as they are, and so does the release piece of another outcome that does not ship in releases.
        three = self.committed(self.start_of([self.add("Item 3", section="now", size="small")], "t-three"))["piece_id"]
        four, five = (self.add("Item %d" % n, section="now", size="small") for n in (4, 5))
        both = self.committed(self.start_of([four, five], "t-45"))["piece_id"]
        # A topic someone already said is done keeps their word.
        six = self.committed(self.start_of([self.add("Item 6", section="now", size="small")], "t-six"))["piece_id"]
        version = self.store.view("agent-a", "topic", {"topic_id": "t-six"})["topic"]["version"]
        self.committed(self.command("topic.update", {"state": "done", "note": "Wrapped up early"}, {"topic_id": "t-six"}, {"topic_revision": version},
                                    actor="agent-a"))
        # The outcome's conversation never ends (docs/conversation.md), even when work done there ships.
        conversation = self.store.view("owner", "conversation", {"workspace_id": "w1"})["conversation"]["topic_id"]
        number = self.add("Item 7", section="now", size="small")
        self.rejected(self.command("pipeline.piece_start", {"numbers": [number], "topic_id": conversation, "stage_id": "build"},
                                   {"workspace_id": "w1"}), "PIECE_TOPIC_REQUIRED")
        # Reproduce a retained pre-632 link in this disposable store, as in test_build_topic_lifecycle_1081.
        seven = self.committed(self.start_of([number], "t-seven"))["piece_id"]
        with closing(sqlite3.connect(str(self.path))) as db, db:
            db.execute("UPDATE pipeline_pieces SET topic_id=? WHERE id=?", (conversation, seven))
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Another", "purpose": "", "team": ["agent-a"]}))
        self.committed(self.command("pipeline.configure", {"enabled": True}, {"workspace_id": "w2"}, {"pipeline_revision": 0}))
        version = self.store.view("owner", "pipeline", {"workspace_id": "w2", "limit": 1})["pipeline"]["version"]
        self.committed(self.command("pipeline.stages_set", {"stages": [{"stage_id": "build", "name": "Build"}]}, {"workspace_id": "w2"},
                                    {"pipeline_revision": version}))
        theirs = [self.committed(self.command("pipeline.item_add", {"title": "Theirs %d" % n, "section": "now", "size": "small",
                                                                     "sources": [{"note": "a test"}]},
                                              {"workspace_id": "w2"}))["number"] for n in (1, 2, 3)]
        other = self.committed(self.command("pipeline.piece_start", {"numbers": theirs[2:], "topic_id": self.topic_of_w1("t-w2", workspace="w2"),
                                                                     "stage_id": "build"}, {"workspace_id": "w2"}, actor="agent-a"))["piece_id"]
        self.assertTrue(self.record(23, SHA, [1, 2, 3, 4, 6, 7])["recorded"])
        self.assertEqual((self.entries(seven)[-1], self.sql("SELECT state FROM topics WHERE id=?", (conversation,))),
                         (("build", "shipped", "Shipped in release 23"), [("active",)]))
        self.assertEqual((self.entries(three)[-1], self.entries(six)[-1], self.open_entry(both), self.open_entry(other)),
                         (("build", "shipped", "Shipped in release 23"), ("build", "shipped", "Shipped in release 23"), [("build",)], [("build",)]))
        self.assertEqual(self.sql("SELECT id,state,state_note,state_by FROM topics WHERE id IN ('t1','t-three','t-45','t-six','t-w2') ORDER BY id"),
                         [("t-45", "active", "", None), ("t-six", "done", "Wrapped up early", "agent-a"),
                          ("t-three", "done", self.live(23), None), ("t-w2", "active", "", None), ("t1", "done", self.live(23), None)])
        # Nothing reads an open piece as the release once it has shipped, and the other outcome builds its own item 1.
        self.assertEqual(self.live_view()["release_piece"], None)
        self.committed(self.command("pipeline.piece_start", {"numbers": theirs[:1], "topic_id": self.topic_of_w1("t-w2b", workspace="w2"),
                                                             "stage_id": "build"}, {"workspace_id": "w2"}, actor="agent-a"))

    def topics(self, *ids):
        return self.sql("SELECT id,state,state_note FROM topics WHERE id IN (%s) ORDER BY id" % ",".join("?" * len(ids)), ids)

    def release_24_from_its_own_topic(self, topic="t-24"):
        """Release 23 ships; then piece Q (items 3 and 4, in topic t-q) is approved and combined as release 24, in topic t-24
        (or in Q's own topic, as release 23 shares t1 with its piece)."""
        self.assertTrue(self.record(23, SHA, [1, 2])["recorded"])
        numbers = [self.add("Item %d" % n, section="now", size="small") for n in (3, 4)]
        self.assertEqual(numbers, [3, 4])
        piece = self.approved(numbers, self.topic_of_w1("t-q"))
        release = self.committed(self.combine([piece], release_number=24,
                                              topic_id=topic if topic == "t-q" else self.topic_of_w1(topic)))["piece_id"]
        return release

    def test_a_release_sharing_its_topic_with_a_piece_whose_item_went_back_leaves_that_topic_open(self):
        # 7.2 step 11 (D1): release 24 is put together in Q's own topic, t-q, and its record names only item 3. Release 24
        # has shipped, but item 4, combined from Q, went back to building, so Q's topic is not Done while item 4 is built there.
        release = self.release_24_from_its_own_topic("t-q")
        self.assertTrue(self.record(24, "a" * 40, [3])["recorded"])
        self.assertEqual((self.entries(release)[-1], self.members(release)), (("combine", "shipped", "Shipped in release 24"), [(3, None), (4, "returned")]))
        self.assertEqual(self.topics("t-q"), [("t-q", "active", "")])
        again = self.committed(self.command("pipeline.piece_start", {"numbers": [4], "topic_id": "t-q", "stage_id": "build"}, {"workspace_id": "w1"},
                                            actor="agent-a"))["piece_id"]
        self.assertEqual(self.topics("t-q"), [("t-q", "active", "")])
        self.assertTrue(self.record(25, "e" * 40, [4])["recorded"])
        self.assertEqual((self.entries(again)[-1], self.topics("t-q")), (("build", "shipped", "Shipped in release 25"), [("t-q", "done", self.live(25))]))

    def test_an_item_a_record_ships_from_a_piece_still_being_built_leaves_it_and_is_never_combined_again(self):
        # Item 3 is built in piece P with item 4 when the record of release 23 names it (a trailer on release 23's commit):
        # item 3 shipped in release 23, so it leaves P, which builds item 4 on, and combining P puts only item 4 in release 24.
        piece = self.committed(self.start_of([self.add("Item %d" % n, section="now", size="small") for n in (3, 4)], "t-p"))["piece_id"]
        self.ship_naming([1, 2, 3])
        self.assertEqual((self.members(piece), self.open_entry(piece), self.topics("t-p")), ([(3, "returned"), (4, None)], [("build",)], [("t-p", "active", "")]))
        self.freeze_source(piece)
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "wait", "left_outcome": "approved"}, {"piece_id": piece}))
        later = self.committed(self.combine([piece]))
        self.assertEqual((later["release_number"], later["numbers"]), (24, [4]))
        self.assertEqual(self.store.view("owner", "pipeline", {"workspace_id": "w1"})["facts"]["next_release"]["items"], [4])
        # Item 4 ships in release 24, and P with it.
        self.assertTrue(self.record(24, "a" * 40, [4])["recorded"])
        self.assertEqual(self.topics("t-p"), [("t-p", "done", self.live(24))])

    def test_a_piece_whose_combined_item_its_release_left_out_has_not_finished(self):
        # 7.2 step 11 (D1): items 3 and 4 left piece Q when it was combined, and release 24's record names only item 3, so
        # item 4 went back to building: Q has not shipped, and its topic stays open while item 4 is built there again.
        release = self.release_24_from_its_own_topic()
        self.assertTrue(self.record(24, "a" * 40, [3])["recorded"])
        self.assertEqual((self.entries(release)[-1], self.members(release)), (("combine", "shipped", "Shipped in release 24"), [(3, None), (4, "returned")]))
        self.assertEqual(self.topics("t-24", "t-q"), [("t-24", "done", self.live(24)), ("t-q", "active", "")])
        again = self.committed(self.command("pipeline.piece_start", {"numbers": [4], "topic_id": "t-q", "stage_id": "build"}, {"workspace_id": "w1"},
                                            actor="agent-a"))["piece_id"]
        self.assertEqual(self.topics("t-q"), [("t-q", "active", "")])
        # Once item 4 ships too, Q and the piece building item 4 are finished, and so is their topic.
        self.assertTrue(self.record(25, "e" * 40, [4])["recorded"])
        self.assertEqual((self.entries(again)[-1], self.topics("t-q")), (("build", "shipped", "Shipped in release 25"), [("t-q", "done", self.live(25))]))

    def test_a_piece_whose_combined_item_was_dropped_from_its_release_finishes_with_the_rest(self):
        # Item 4 was combined from Q into release 24 and dropped there, so it never ships: Q finishes when item 3 does.
        release = self.release_24_from_its_own_topic()
        version = self.sql("SELECT version FROM pipeline_items WHERE workspace_id='w1' AND number=4")[0][0]
        self.committed(self.command("pipeline.item_move", {"section": "dropped", "underway_confirmed": True}, {"workspace_id": "w1", "number": 4},
                                    {"item_revision": version}, actor="owner"))
        self.assertEqual(self.members(release), [(3, None), (4, "dropped")])
        self.assertTrue(self.record(24, "a" * 40, [3])["recorded"])
        self.assertEqual(self.topics("t-24", "t-q"), [("t-24", "done", self.live(24)), ("t-q", "done", self.live(24))])

    def test_older_records_that_take_every_item_out_of_the_release_end_it_unshipped(self):
        # An older record ends no release (3.4): one naming item 3 leaves release 24 open with item 4, and Q, whose item 4 is
        # still in release 24, has not shipped. One naming item 4 then empties release 24, which ends as an emptied release
        # ends: not shipped, its topic open, and the work combined next is still release 24.
        release = self.release_24_from_its_own_topic()
        self.assertTrue(self.record(5, "a" * 40, [3], source="backfill", at="2026-10-01T09:00:00-07:00")["recorded"])
        self.assertEqual((self.open_entry(release), self.members(release)), ([("combine",)], [(3, "returned"), (4, None)]))
        self.assertEqual(self.live_view()["release_piece"], {"id": release, "release": 24, "stage": "combine", "round": 1})
        self.assertEqual(self.topics("t-24", "t-q"), [("t-24", "active", ""), ("t-q", "active", "")])
        self.assertTrue(self.record(6, "e" * 40, [4], source="backfill", at="2026-10-02T09:00:00-07:00")["recorded"])
        self.assertEqual((self.entries(release)[-1], self.members(release)), (("combine", "held", "Its last items shipped in release 6"),
                                                                              [(3, "returned"), (4, "returned")]))
        self.assertEqual((self.live_view()["release_piece"], self.live_view()["candidate_release"]), (None, 24))
        self.assertEqual(self.topics("t-24", "t-q"), [("t-24", "active", ""), ("t-q", "done", self.live(6, "2026-10-02T09:00:00-07:00"))])
        new = self.approved([self.add("Item 5", section="now", size="small")], self.topic_of_w1("t-five"))
        self.assertEqual(self.committed(self.combine([new], topic_id="t-24"))["release_number"], 24)

    def test_an_older_record_naming_every_item_of_the_release_ends_it_unshipped(self):
        release = self.release_24_from_its_own_topic()
        self.assertTrue(self.record(5, "a" * 40, [3, 4], source="backfill", at="2026-10-01T09:00:00-07:00")["recorded"])
        self.assertEqual(self.entries(release)[-1], ("combine", "held", "Its last items shipped in release 5"))
        self.assertEqual((self.live_view()["release_piece"], self.live_view()["candidate_release"]), (None, 24))
        self.assertEqual(self.topics("t-24", "t-q"), [("t-24", "active", ""), ("t-q", "done", self.live(5, "2026-10-01T09:00:00-07:00"))])

    # ---- the end of a piece is one rule over the facts, whatever order they come in (3.4, D1, D25) -------------------

    def in_every_order(self, facts, final):
        """{final(): [orders]}: the named facts applied to this same store in every order, each order from a copy of the
        store as it is now. A fact refused in some order fails the check, so every order applies the same facts."""
        before = Path(self.temp.name) / "before-the-facts.sqlite3"
        with closing(sqlite3.connect(str(self.path))) as db, closing(sqlite3.connect(str(before))) as copy:
            db.backup(copy)
        states = {}
        for order in itertools.permutations(sorted(facts)):
            with closing(sqlite3.connect(str(before))) as copy, closing(sqlite3.connect(str(self.path))) as db:
                copy.backup(db)
            for name in order:
                facts[name]()
            states.setdefault(final(), []).append(" > ".join(order))
        return states

    def assert_one_end(self, facts, final, expected):
        states = self.in_every_order(facts, final)
        self.assertEqual(list(states), [expected], "\n".join("%d orders end %r, e.g. %s" % (len(orders), state, orders[0])
                                                             for state, orders in states.items()))

    def drop(self, number):
        version = self.sql("SELECT version FROM pipeline_items WHERE workspace_id='w1' AND number=?", (number,))[0][0]
        self.committed(self.command("pipeline.item_move", {"section": "dropped", "underway_confirmed": True}, {"workspace_id": "w1", "number": number},
                                    {"item_revision": version}, actor="owner"))

    def backfill(self, number, items):
        self.assertTrue(self.record(number, ("%x" % number) * 40, items, source="backfill", at="2026-10-0%dT09:00:00-07:00" % number)["recorded"])

    def end_of(self, piece, *topics):
        """A piece's end as the page reads it: its last stage entry, the items still in it, and its topics' states."""
        return (self.entries(piece)[-1], tuple(row[0] for row in self.sql("SELECT number FROM pipeline_piece_members WHERE piece_id=? "
                                                                          "AND left_ms IS NULL ORDER BY number", (piece,))), tuple(self.topics(*topics)))

    def test_a_piece_whose_last_item_is_dropped_after_its_other_item_shipped_has_shipped_whichever_came_first(self):
        # Reviewer's case A: piece P builds items 3 and 4 in t-p. Release 5, recorded late, names item 3, and item 4 is
        # dropped. Every item P held has shipped or left it and one shipped, so P has shipped and t-p is Done (D1), in
        # either order; the drop used to end P `dropped` by its own test and leave t-p open when it came last.
        piece = self.committed(self.start_of([self.add("Item %d" % n, section="now", size="small") for n in (3, 4)], "t-p"))["piece_id"]
        self.assert_one_end({"release 5 names 3": lambda: self.backfill(5, [3]), "drop 4": lambda: self.drop(4)},
                            lambda: self.end_of(piece, "t-p"),
                            (("build", "shipped", "Shipped in release 5"), (), (("t-p", "done", self.live(5)),)))

    def test_a_piece_whose_combined_item_is_dropped_after_its_release_shipped_finishes_whichever_came_first(self):
        # Reviewer's case B: release 24 holds items 3 and 4, combined from Q in t-q. Its record names item 3, and item 4 is
        # dropped: from the release, or after it went back to building. Either way Q's work has all shipped or left it.
        release = self.release_24_from_its_own_topic()
        self.assert_one_end({"release 24 names 3": lambda: self.assertTrue(self.record(24, "a" * 40, [3])["recorded"]),
                             "drop 4": lambda: self.drop(4)},
                            lambda: self.end_of(release, "t-24", "t-q"),
                            (("combine", "shipped", "Shipped in release 24"), (3,),
                             (("t-24", "done", self.live(24)), ("t-q", "done", self.live(24)))))

    def test_a_release_taken_apart_by_a_return_and_a_drop_ends_held_whichever_came_first(self):
        # D35 and D25 on one release: item 1 goes back to building and item 2 is dropped. The release ends held, saying
        # both, in either order (the last one used to decide it: `dropped`, or "Every item went back to building"), and
        # t1 stays open while item 1, combined from its piece there, is built again.
        self.recorded("d" * 40, units="failed")
        self.topic_of_w1("t-fix")
        back = lambda: self.committed(self.command("pipeline.piece_start", {"numbers": [1], "topic_id": "t-fix", "stage_id": "build", "from_release": True},
                                                   {"workspace_id": "w1"}))
        self.assert_one_end({"return 1": back, "drop 2": lambda: self.drop(2)}, lambda: self.end_of(self.release, "t1"),
                            (("checks", "held", "Its items went back to building or were dropped"), (), (("t1", "active", ""),)))

    def test_the_end_of_a_piece_and_its_topic_is_one_state_whatever_order_records_drops_a_return_and_a_move_come_in(self):
        # Piece P builds items 3, 4 and 6 in t-p while release 23 (items 1 and 2) is held in checks. Releases 5 and 6,
        # recorded late, name items 3 and 6; item 4 is dropped; item 1 goes back to building from the release (D35); item 1
        # is moved below item 5 in Now. In all 120 orders P has shipped, "Shipped in release 6" (the newest record naming
        # one of its items), t-p is Done with it, the release stays open with item 2 and t1 stays open.
        self.recorded("d" * 40, units="failed")
        numbers = [self.add("Item %d" % n, section="now", size="small") for n in (3, 4, 5, 6)]
        self.assertEqual(numbers, [3, 4, 5, 6])
        piece = self.committed(self.start_of([3, 4, 6], "t-p"))["piece_id"]
        self.topic_of_w1("t-fix")

        def move():
            version = self.sql("SELECT version FROM pipeline_items WHERE workspace_id='w1' AND number=1")[0][0]
            self.committed(self.command("pipeline.item_move", {"below": 5}, {"workspace_id": "w1", "number": 1}, {"item_revision": version}, actor="owner"))
        facts = {"release 5 names 3": lambda: self.backfill(5, [3]), "release 6 names 6": lambda: self.backfill(6, [6]), "drop 4": lambda: self.drop(4),
                 "return 1": lambda: self.committed(self.command("pipeline.piece_start", {"numbers": [1], "topic_id": "t-fix", "stage_id": "build",
                                                                                          "from_release": True}, {"workspace_id": "w1"})),
                 "move 1": move}
        self.assert_one_end(facts, lambda: (self.end_of(piece, "t-p"), self.end_of(self.release, "t1")),
                            ((("build", "shipped", "Shipped in release 6"), (), (("t-p", "done", self.live(6)),)),
                             (("checks", None, ""), (2,), (("t1", "active", ""),))))

    def test_turning_releases_on_decides_what_shipped_as_a_record_would_whichever_came_first(self):
        # Out of releases, a record names nothing of the outcome's (docs/pipeline.md, "Not yet"): piece P builds items 3 and
        # 4 while release 24's record names item 3. Turning releases back on makes that record the outcome's: item 3 leaves
        # P as a record's items leave a piece under way, and once item 4 is dropped P has shipped, whether the drop comes
        # before the switch or after it.
        self.ship_naming([1, 2])
        self.committed(self.on(ships_in_releases=False))
        numbers = [self.add("Item %d" % n, section="now", size="small") for n in (3, 4)]
        self.assertTrue(self.record(24, "a" * 40, [3], source="backfill")["recorded"])
        piece = self.committed(self.start_of(numbers, "t-p"))["piece_id"]
        self.assert_one_end({"releases on": lambda: self.committed(self.on(ships_in_releases=True)), "drop 4": lambda: self.drop(4)},
                            lambda: self.end_of(piece, "t-p"),
                            (("build", "shipped", "Shipped in release 24"), (), (("t-p", "done", self.live(24)),)))

    def test_combining_work_into_the_topic_of_a_shipped_piece_keeps_that_topic_open_whichever_came_first(self):
        # Reviewer's case: piece P builds item 3 in t-p; release 5, recorded late, names item 3; approved piece Q (item 4)
        # is combined as release 24 in t-p. Release 24 is being put together in t-p, so t-p is not Done, in either order;
        # the record used to close t-p "Shipped in release 5" when it came first, and the combine never opened it again.
        self.assertTrue(self.record(23, SHA, [1, 2])["recorded"])
        three, four = (self.add("Item %d" % n, section="now", size="small") for n in (3, 4))
        self.committed(self.start_of([three], "t-p"))
        waiting = self.approved([four], self.topic_of_w1("t-q"))
        self.assert_one_end({"release 5 names 3": lambda: self.backfill(5, [three]),
                             "combine Q in t-p": lambda: self.committed(self.combine([waiting], topic_id="t-p"))},
                            lambda: tuple(self.topics("t-p")), (("t-p", "active", ""),))

    def test_new_work_in_the_topic_of_a_shipped_release_keeps_that_topic_open_whichever_came_first(self):
        # Reviewer's case: release 24 holds Q's items 3 and 4 (Q in t-q); its record names both, and item 5 starts in t-q.
        # Item 5 is being built in t-q, so t-q is not Done, in either order; the record used to close t-q when it came
        # first, and the start never opened it again.
        self.release_24_from_its_own_topic()
        five = self.add("Item 5", section="now", size="small")
        self.assert_one_end({"release 24 names 3 and 4": lambda: self.assertTrue(self.record(24, "a" * 40, [3, 4])["recorded"]),
                             "start 5 in t-q": lambda: self.committed(self.command("pipeline.piece_start", {"numbers": [five], "topic_id": "t-q",
                                                                                                             "stage_id": "build"},
                                                                                     {"workspace_id": "w1"}, actor="agent-a"))},
                            lambda: tuple(self.topics("t-q")), (("t-q", "active", ""),))

    def test_a_record_naming_an_item_dropped_before_its_piece_was_combined_ships_it_in_that_release_whichever_came_first(self):
        # Reviewer's case: Q (items 3 and 4, in t-q) is approved; item 3 is dropped and Q is combined as release 24 in
        # t-24, in either order; then release 24's record names items 3 and 4. The record names item 3, so its drop counts
        # for nothing, and nor does the combine it kept item 3 out of: release 24 shipped holding both, Q's items were
        # both combined into it, in either order. Dropped first, release 24 used to ship holding item 4 alone.
        self.assertTrue(self.record(23, SHA, [1, 2])["recorded"])
        numbers = [self.add("Item %d" % n, section="now", size="small") for n in (3, 4)]
        waiting = self.approved(numbers, self.topic_of_w1("t-q"))
        self.topic_of_w1("t-24")
        made = {}

        def combine():
            made["release"] = self.committed(self.combine([waiting], topic_id="t-24"))["piece_id"]

        def recorded_then_the_end():
            self.assertTrue(self.record(24, "a" * 40, numbers)["recorded"])
            return self.end_of(made["release"], "t-24", "t-q"), tuple(self.members(waiting)), tuple(self.members(made["release"]))
        self.assert_one_end({"drop 3": lambda: self.drop(3), "combine Q": combine}, recorded_then_the_end,
                            ((("combine", "shipped", "Shipped in release 24"), (3, 4),
                              (("t-24", "done", self.live(24)), ("t-q", "done", self.live(24)))),
                             ((3, "combined"), (4, "combined")), ((3, None), (4, None))))

    def test_an_older_record_naming_an_item_dropped_before_its_piece_was_combined_ships_it_from_that_release_whichever_came_first(self):
        # The same, with release 5 recorded late naming item 3: it ships no release, so item 3 shipped from release 24,
        # which holds item 4 and keeps t-24 and t-q open, and Q's part in item 3 went on into release 24, in either order.
        self.assertTrue(self.record(23, SHA, [1, 2])["recorded"])
        numbers = [self.add("Item %d" % n, section="now", size="small") for n in (3, 4)]
        waiting = self.approved(numbers, self.topic_of_w1("t-q"))
        self.topic_of_w1("t-24")
        made = {}

        def combine():
            made["release"] = self.committed(self.combine([waiting], topic_id="t-24"))["piece_id"]

        def recorded_then_the_end():
            self.backfill(5, [3])
            return self.end_of(made["release"], "t-24", "t-q"), tuple(self.members(waiting)), tuple(self.members(made["release"]))
        self.assert_one_end({"drop 3": lambda: self.drop(3), "combine Q": combine}, recorded_then_the_end,
                            ((("combine", None, ""), (4,), (("t-24", "active", ""), ("t-q", "active", ""))),
                             ((3, "combined"), (4, "combined")), ((3, "returned"), (4, None))))

    def test_the_state_is_one_whatever_order_starts_combines_a_record_a_drop_and_a_move_come_in(self):
        # Release 23 has shipped. Piece P builds item 6 in t-p, and Q (items 3 and 4, in t-q) is approved. Q is combined as
        # release 24 in t-24; item 5 starts in t-5; release 5, recorded late, names item 6; item 3 is dropped (from Q, or
        # from release 24); item 5 is moved below item 6. In all 120 orders P has shipped in release 5 and t-p is Done with
        # it, release 24 holds item 4 and keeps t-24 open, t-q stays open while item 4 is in release 24, and t-5 is open
        # with item 5's work.
        self.assertTrue(self.record(23, SHA, [1, 2])["recorded"])
        numbers = [self.add("Item %d" % n, section="now", size="small") for n in (3, 4, 5, 6)]
        self.assertEqual(numbers, [3, 4, 5, 6])
        piece = self.committed(self.start_of([6], "t-p"))["piece_id"]
        waiting = self.approved([3, 4], self.topic_of_w1("t-q"))
        self.topic_of_w1("t-24")
        self.topic_of_w1("t-5")
        made = {}

        def combine():
            made["release"] = self.committed(self.combine([waiting], topic_id="t-24"))["piece_id"]

        def move():
            version = self.sql("SELECT version FROM pipeline_items WHERE workspace_id='w1' AND number=5")[0][0]
            self.committed(self.command("pipeline.item_move", {"below": 6}, {"workspace_id": "w1", "number": 5}, {"item_revision": version}, actor="owner"))
        facts = {"combine Q": combine, "release 5 names 6": lambda: self.backfill(5, [6]), "drop 3": lambda: self.drop(3), "move 5": move,
                 "start 5 in t-5": lambda: self.committed(self.command("pipeline.piece_start", {"numbers": [5], "topic_id": "t-5", "stage_id": "build"},
                                                                       {"workspace_id": "w1"}, actor="agent-a"))}
        self.assert_one_end(facts, lambda: (self.end_of(piece, "t-p"), self.end_of(made["release"], "t-24", "t-q"), tuple(self.topics("t-5"))),
                            ((("build", "shipped", "Shipped in release 5"), (), (("t-p", "done", self.live(5)),)),
                             (("combine", None, ""), (4,), (("t-24", "active", ""), ("t-q", "active", ""))), (("t-5", "active", ""),)))

    def test_an_item_dropped_and_put_back_before_its_piece_was_combined_is_still_that_pieces_work(self):
        # Item 3 was dropped and put back before Q built it with item 4; Q is combined as release 24 in t-24. Release 5,
        # recorded late, ships item 4, but item 3 is still in release 24, so Q's topic stays open: only a drop since Q
        # handed an item on ends Q's part in it.
        self.ship_naming([1, 2])
        three, four = (self.add("Item %d" % n, section="now", size="small") for n in (3, 4))
        self.drop(three)
        version = self.sql("SELECT version FROM pipeline_items WHERE workspace_id='w1' AND number=?", (three,))[0][0]
        self.committed(self.command("pipeline.item_move", {"section": "now"}, {"workspace_id": "w1", "number": three}, {"item_revision": version},
                                    actor="owner"))
        release = self.committed(self.combine([self.approved([three, four], self.topic_of_w1("t-q"))], topic_id=self.topic_of_w1("t-24")))["piece_id"]
        self.backfill(5, [four])
        self.assertEqual(self.end_of(release, "t-24", "t-q"), (("combine", None, ""), (three,), (("t-24", "active", ""), ("t-q", "active", ""))))

    def test_a_release_recorded_with_none_of_its_items_in_a_topic_of_its_own_closes_that_topic(self):
        # Release 24, put together in t-24 from Q's items 3 and 4, is recorded with no items: it has shipped, so t-24, where
        # nothing else is built, is Done; items 3 and 4 went back to building, so Q's topic is not.
        release = self.release_24_from_its_own_topic()
        self.assertTrue(self.record(24, "a" * 40, [])["recorded"])
        self.assertEqual(self.end_of(release, "t-24", "t-q"), (("combine", "shipped", "Shipped in release 24"), (),
                                                               (("t-24", "done", self.live(24)), ("t-q", "active", ""))))

    # ---- a record overtakes the acts it makes impossible: what it names shipped, as if it had come first (3.4, D25) ----

    def drop_unless_shipped(self, number):
        """A drop, or its refusal once a record names the item, since a shipped item stays where it shipped. Either way the
        record decides: the order checks below apply the record and the drop in every order, the drop refused after it."""
        version = self.sql("SELECT version FROM pipeline_items WHERE workspace_id='w1' AND number=?", (number,))[0][0]
        receipt = self.command("pipeline.item_move", {"section": "dropped", "underway_confirmed": True}, {"workspace_id": "w1", "number": number},
                               {"item_revision": version}, actor="owner")
        if receipt.get("status") == "committed":
            self.applied.add(number)
        else:
            self.rejected(receipt, "ITEM_SHIPPED")
            self.overtaken.add(number)

    def assert_one_end_overtaken(self, facts, final, expected, orders=None):
        """assert_one_end where a drop may come after the record naming its item: in some orders the drop applies and a
        record overtakes it, in the others it is refused, and every order ends the same."""
        self.applied, self.overtaken = set(), set()
        if orders is None:
            states = self.in_every_order(facts, final)
        else:
            before = Path(self.temp.name) / "before-the-facts.sqlite3"
            with closing(sqlite3.connect(str(self.path))) as db, closing(sqlite3.connect(str(before))) as copy:
                db.backup(copy)
            states = {}
            for order in orders:
                with closing(sqlite3.connect(str(before))) as copy, closing(sqlite3.connect(str(self.path))) as db:
                    copy.backup(db)
                for name in order:
                    facts[name]()
                states.setdefault(final(), []).append(" > ".join(order))
        self.assertEqual(list(states), [expected], "\n".join("%d orders end %r, e.g. %s" % (len(orders), state, orders[0])
                                                             for state, orders in states.items()))
        self.assertTrue(self.applied and self.overtaken, "some order drops before the record and some after it")

    def test_a_record_naming_an_item_dropped_from_its_piece_ships_that_piece_and_closes_its_topic(self):
        # Review case (a): the deploy takes a record's items from its commits' trailers, so a record can name an item
        # already dropped. Piece P built item 3 alone in t-p; item 3 is dropped, and release 5, recorded late, names it.
        # Item 3 shipped, so P has shipped and t-p is Done, as when the record came first and the drop was refused; the
        # drop used to end P `dropped` for good and leave t-p open while item 3 read as shipped, and the page showed it
        # in Dropped with the dropped glyph.
        piece = self.committed(self.start_of([self.add("Item 3", section="now", size="small")], "t-p"))["piece_id"]
        self.ship_naming([1, 2])
        self.assert_one_end_overtaken({"drop 3": lambda: self.drop_unless_shipped(3), "release 5 names 3": lambda: self.backfill(5, [3])},
                                      lambda: (self.end_of(piece, "t-p"), self.item_shipped(3)),
                                      ((("build", "shipped", "Shipped in release 5"), (), (("t-p", "done", self.live(5)),)), (5, "shipped", False)))

    def item_shipped(self, number):
        """How the page reads an item: the release it shipped in, its glyph, and whether Dropped lists it."""
        item = self.store.view("owner", "pipeline_item", {"workspace_id": "w1", "number": number})["item"]
        dropped = self.store.view("owner", "pipeline", {"workspace_id": "w1", "section": "dropped"})["items"]
        return item["shipped"] and item["shipped"].get("release"), item["glyph"], number in [row["number"] for row in dropped]

    def test_the_record_of_a_release_naming_an_item_dropped_from_it_keeps_that_item_in_it_and_closes_its_topic(self):
        # Review case (b): release 24 is combined from Q (item 4, t-q) and Q2 (item 3, t-q2) in t-24. Item 4 is dropped from
        # the release, and release 24's record names items 3 and 4: item 4 shipped in release 24, so it stays in that
        # release and Q's topic is Done, as when the record came first. t-q used to stay open with item 4 shipped.
        self.assertTrue(self.record(23, SHA, [1, 2])["recorded"])
        three, four = (self.add("Item %d" % n, section="now", size="small") for n in (3, 4))
        pieces = [self.approved([four], self.topic_of_w1("t-q")), self.approved([three], self.topic_of_w1("t-q2"))]
        release = self.committed(self.combine(pieces, release_number=24, topic_id=self.topic_of_w1("t-24")))["piece_id"]
        shipped = "Shipped in release 24"
        self.assert_one_end_overtaken({"drop 4": lambda: self.drop_unless_shipped(4),
                                       "release 24 names 3 and 4": lambda: self.assertTrue(self.record(24, "a" * 40, [3, 4])["recorded"])},
                                      lambda: self.end_of(release, "t-24", "t-q", "t-q2"),
                                      (("combine", "shipped", shipped), (3, 4), (("t-24", "done", self.live(24)), ("t-q", "done", self.live(24)), ("t-q2", "done", self.live(24)))))

    def test_the_record_of_a_release_emptied_by_drops_it_overtakes_ships_that_release(self):
        # Release 24 (items 3 and 4 from Q in t-q, put together in t-24) loses both items to drops, so it ended and never
        # held its number; release 24's record then names them. It ships release 24 as it would have before the drops: the
        # release is left `shipped` holding them, both topics are Done, and the next release is 25.
        release = self.release_24_from_its_own_topic()
        shipped = "Shipped in release 24"
        self.assert_one_end_overtaken({"drop 3": lambda: self.drop_unless_shipped(3), "drop 4": lambda: self.drop_unless_shipped(4),
                                       "release 24 names 3 and 4": lambda: self.assertTrue(self.record(24, "a" * 40, [3, 4])["recorded"])},
                                      lambda: (self.end_of(release, "t-24", "t-q"), self.live_view()["release_piece"], self.live_view()["candidate_release"]),
                                      ((("combine", "shipped", shipped), (3, 4), (("t-24", "done", self.live(24)), ("t-q", "done", self.live(24)))), None, 25))

    def test_the_record_of_the_next_release_ships_the_release_open_though_it_overtakes_a_drop_from_one_emptied_before(self):
        # Release 24's items 3 and 4 are both dropped, so it ended and passed its number on: item 5's piece is combined as
        # release 24 and deployed, and its record names item 5 and, from an older trailer, item 3. The release deployed is
        # the one it ships; the emptied release only learns where item 3 went, and Q's topic is Done. (Had the record come
        # before the drops, the combine would have made release 25, refused here as release 24: not the same facts.)
        release = self.release_24_from_its_own_topic()
        five = self.approved([self.add("Item 5", section="now", size="small")], self.topic_of_w1("t-five"))
        self.drop(3)
        self.drop(4)
        later = self.committed(self.combine([five], release_number=24, topic_id=self.topic_of_w1("t-25")))["piece_id"]
        self.assertTrue(self.record(24, "a" * 40, [3, 5])["recorded"])
        shipped = "Shipped in release 24"
        self.assertEqual((self.end_of(release, "t-24", "t-q"), self.end_of(later, "t-25", "t-five")),
                         ((("combine", "held", "Its items shipped in release 24 or were dropped"), (), (("t-24", "active", ""), ("t-q", "done", self.live(24)))),
                          (("combine", "shipped", shipped), (5,), (("t-25", "done", self.live(24)), ("t-five", "done", self.live(24))))))
        self.assertEqual((self.live_view()["release_piece"], self.live_view()["candidate_release"]), (None, 25))

    def test_a_release_emptied_by_drops_is_shipped_only_by_the_record_of_its_own_number(self):
        # Release 24 loses items 3 and 4 to drops; release 24 is then recorded naming neither (a hotfix, with no release
        # open), and release 25 names item 3. The emptied release would have been release 24, not 25, so release 25 does
        # not ship it: it says item 3 shipped in release 25 and item 4 was dropped, and Q's topic is Done.
        release = self.release_24_from_its_own_topic()
        self.drop(3)
        self.drop(4)
        self.assertTrue(self.record(24, "a" * 40, [])["recorded"])
        self.assertTrue(self.record(25, "e" * 40, [3])["recorded"])
        self.assertEqual(self.end_of(release, "t-24", "t-q"), (("combine", "held", "Its items shipped in release 25 or were dropped"), (),
                                                               (("t-24", "active", ""), ("t-q", "done", self.live(25)))))

    def test_an_older_record_naming_items_dropped_from_the_release_says_where_they_went(self):
        # Release 5, recorded late, names items 3 and 4, both dropped from release 24: they shipped in release 5, so the
        # emptied release says so and Q's topic is Done, as when the record came first and they left it `returned`.
        release = self.release_24_from_its_own_topic()
        self.assert_one_end_overtaken({"drop 3": lambda: self.drop_unless_shipped(3), "drop 4": lambda: self.drop_unless_shipped(4),
                                       "release 5 names 3 and 4": lambda: self.backfill(5, [3, 4])},
                                      lambda: self.end_of(release, "t-24", "t-q"),
                                      (("combine", "held", "Its last items shipped in release 5"), (),
                                       (("t-24", "active", ""), ("t-q", "done", self.live(5)))))

    def test_a_newer_record_naming_an_item_dropped_after_its_piece_shipped_is_the_release_it_shipped_in(self):
        # P builds items 3 and 4 in t-p; release 5 names item 3, item 4 is dropped, and release 7 names item 4. Every order
        # ends P "Shipped in release 7", the newest record naming one of its items, and t-p with it; the drop used to end P
        # with release 5 for good when it came before release 7.
        self.ship_naming([1, 2])
        piece = self.committed(self.start_of([self.add("Item %d" % n, section="now", size="small") for n in (3, 4)], "t-p"))["piece_id"]
        self.assert_one_end_overtaken({"release 5 names 3": lambda: self.backfill(5, [3]), "drop 4": lambda: self.drop_unless_shipped(4),
                                       "release 7 names 4": lambda: self.backfill(7, [4])},
                                      lambda: self.end_of(piece, "t-p"),
                                      (("build", "shipped", "Shipped in release 7"), (), (("t-p", "done", self.live(7)),)))

    def test_turning_releases_on_overtakes_a_drop_of_an_item_a_record_names(self):
        # Out of releases, release 24's record names item 4 of piece P (items 3 and 4, t-p), which is then dropped, as is
        # item 3. Turning releases on makes that record the outcome's, so item 4 shipped and P with it, whichever came first.
        self.ship_naming([1, 2])
        self.committed(self.on(ships_in_releases=False))
        numbers = [self.add("Item %d" % n, section="now", size="small") for n in (3, 4)]
        self.assertTrue(self.record(24, "a" * 40, [4], source="backfill")["recorded"])
        piece = self.committed(self.start_of(numbers, "t-p"))["piece_id"]
        self.assert_one_end_overtaken({"releases on": lambda: self.committed(self.on(ships_in_releases=True)),
                                       "drop 4": lambda: self.drop_unless_shipped(4), "drop 3": lambda: self.drop_unless_shipped(3)},
                                      lambda: self.end_of(piece, "t-p"),
                                      (("build", "shipped", "Shipped in release 24"), (), (("t-p", "done", self.live(24)),)))

    def test_turning_releases_back_on_never_takes_back_what_a_piece_shipped(self):
        # P's item 3 shipped in release 5, so P has shipped and t-p is Done. Out of releases item 3 reads as unshipped and is
        # dropped and put back; turning releases back on decides P's end again, which only a record overtaking a drop
        # changes, and never from shipped: P and t-p stay as they were.
        self.ship_naming([1, 2])
        piece = self.committed(self.start_of([self.add("Item 3", section="now", size="small")], "t-p"))["piece_id"]
        self.backfill(5, [3])
        self.committed(self.on(ships_in_releases=False))
        self.drop(3)
        version = self.sql("SELECT version FROM pipeline_items WHERE workspace_id='w1' AND number=3")[0][0]
        self.committed(self.command("pipeline.item_move", {"section": "now"}, {"workspace_id": "w1", "number": 3}, {"item_revision": version}, actor="owner"))
        self.committed(self.on(ships_in_releases=True))
        self.assertEqual(self.end_of(piece, "t-p"), (("build", "shipped", "Shipped in release 5"), (), (("t-p", "done", self.live(5)),)))

    def test_an_item_put_back_after_its_drop_is_new_work_whatever_ships_it(self):
        # Item 3 is dropped from P (t-p), put back and built again by P2 (t-p2), which release 5 ships. Only the drop the
        # record overtakes, the item's last, is undone: P stays dropped and t-p open, P2 and t-p2 have shipped.
        piece = self.committed(self.start_of([self.add("Item 3", section="now", size="small")], "t-p"))["piece_id"]
        self.ship_naming([1, 2])
        self.drop(3)
        version = self.sql("SELECT version FROM pipeline_items WHERE workspace_id='w1' AND number=3")[0][0]
        self.committed(self.command("pipeline.item_move", {"section": "now"}, {"workspace_id": "w1", "number": 3}, {"item_revision": version}, actor="owner"))
        again = self.committed(self.start_of([3], "t-p2"))["piece_id"]
        self.backfill(5, [3])
        self.assertEqual((self.end_of(piece, "t-p"), self.end_of(again, "t-p2")),
                         ((("build", "dropped", ""), (), (("t-p", "active", ""),)),
                          (("build", "shipped", "Shipped in release 5"), (), (("t-p2", "done", self.live(5)),))))

    def test_an_item_put_back_after_its_drop_from_a_release_ships_as_new_work(self):
        # Release 24 (items 3 and 4 from Q) loses both to drops; item 3 is put back and built by P2 in t-p2, and release
        # 24's record names it. The drop was taken back before the record, so nothing is overtaken: P2 has shipped, the
        # emptied release stays dropped and is not shipped as release 24, and Q's topic stays open.
        release = self.release_24_from_its_own_topic()
        self.drop(3)
        self.drop(4)
        version = self.sql("SELECT version FROM pipeline_items WHERE workspace_id='w1' AND number=3")[0][0]
        self.committed(self.command("pipeline.item_move", {"section": "now"}, {"workspace_id": "w1", "number": 3}, {"item_revision": version}, actor="owner"))
        again = self.committed(self.start_of([3], "t-p2"))["piece_id"]
        self.assertTrue(self.record(24, "a" * 40, [3])["recorded"])
        self.assertEqual((self.end_of(release, "t-24", "t-q"), self.end_of(again, "t-p2")),
                         ((("combine", "dropped", ""), (), (("t-24", "active", ""), ("t-q", "active", ""))),
                          (("build", "shipped", "Shipped in release 24"), (), (("t-p2", "done", self.live(24)),))))

    def unless_shipped(self, name, receipt):
        """An act a record makes impossible: applied before the record, refused after it (ITEM_SHIPPED)."""
        if receipt.get("status") == "committed":
            self.applied.add(name)
        else:
            self.rejected(receipt, "ITEM_SHIPPED")
            self.overtaken.add(name)

    def put_back_unless_shipped(self, number):
        version = self.sql("SELECT version FROM pipeline_items WHERE workspace_id='w1' AND number=?", (number,))[0][0]
        self.unless_shipped("put back %d" % number, self.command("pipeline.item_move", {"section": "now"}, {"workspace_id": "w1", "number": number},
                                                                  {"item_revision": version}, actor="owner"))

    def test_a_release_shipped_by_its_own_record_never_takes_back_an_item_another_record_shipped(self):
        # Review T1: release 24 holds items 3 and 4; item 4 is dropped and release 5, recorded late, names it, then release
        # 24's record names item 3. Item 4 shipped in release 5, so release 24 holds item 3 alone, whichever of the drop and
        # release 5 came first. The record of release 24 used to put item 4 back because some record named it.
        release = self.release_24_from_its_own_topic()
        facts = {"drop 4": lambda: self.drop_unless_shipped(4), "release 5 names 4": lambda: self.backfill(5, [4]),
                 "release 24 names 3": lambda: self.assertTrue(self.record(24, "a" * 40, [3])["recorded"])}
        shipped = "Shipped in release 24"
        self.assert_one_end_overtaken(facts, lambda: (self.end_of(release, "t-24", "t-q"), self.item_shipped(4)),
                                      ((("combine", "shipped", shipped), (3,), (("t-24", "done", self.live(24)), ("t-q", "done", self.live(24)))), (5, "shipped", False)),
                                      orders=[("drop 4", "release 5 names 4", "release 24 names 3"), ("release 5 names 4", "drop 4", "release 24 names 3")])

    def test_a_release_never_takes_back_an_item_a_finished_piece_keeps(self):
        # Release 23 (items 1 and 2), held by a failed check, sends both back to building in t-fix and ends. Releases are
        # turned off, the piece in t-fix finishes (a finished piece keeps its items), and releases are turned on again before
        # release 23's record names them. The finished piece keeps them, so release 23 is not shipped holding them: the
        # record is written, the emptied release says they shipped in release 23, and t1, whose work they were, is Done.
        self.recorded("d" * 40, units="failed")
        self.topic_of_w1("t-fix")
        piece = self.committed(self.command("pipeline.piece_start", {"numbers": [1, 2], "topic_id": "t-fix", "stage_id": "build", "from_release": True},
                                            {"workspace_id": "w1"}))["piece_id"]
        self.committed(self.on(ships_in_releases=False))
        self.committed(self.command("pipeline.piece_finish", {}, {"piece_id": piece}))
        self.committed(self.on(ships_in_releases=True))
        self.assertTrue(self.record(23, SHA, [1, 2])["recorded"])
        self.assertEqual((self.end_of(self.release, "t1"), self.members(piece)),
                         ((("checks", "held", "Its last items shipped in release 23"), (), (("t1", "done", self.live(23)),)), [(1, None), (2, None)]))

    def test_a_record_naming_none_of_an_emptied_releases_items_never_ships_it(self):
        # Review T2: release 24 (items 3 and 4) loses both to drops, release 5, recorded late, names item 3, and release 24
        # is then recorded as a hotfix naming neither. Only a record naming one of its items ships an emptied release, so it
        # stays held, saying where its items went, whichever of the drop of 3 and release 5 came first.
        release = self.release_24_from_its_own_topic()
        facts = {"drop 3": lambda: self.drop_unless_shipped(3), "drop 4": lambda: self.drop_unless_shipped(4),
                 "release 5 names 3": lambda: self.backfill(5, [3]), "release 24 names none": lambda: self.assertTrue(self.record(24, "a" * 40, [])["recorded"])}
        self.assert_one_end_overtaken(facts, lambda: (self.end_of(release, "t-24", "t-q"), self.live_view()["release_piece"], self.live_view()["candidate_release"]),
                                      ((("combine", "held", "Its items shipped in release 5 or were dropped"), (),
                                        (("t-24", "active", ""), ("t-q", "done", self.live(5)))), None, 25),
                                      orders=[("drop 3", "drop 4", "release 5 names 3", "release 24 names none"),
                                              ("release 5 names 3", "drop 3", "drop 4", "release 24 names none")])

    def test_the_record_of_a_release_whose_items_went_back_to_building_ships_that_release_holding_them(self):
        # Review T3: release 23 (items 1 and 2) is held by a failed check; both go back to building in t-fix, and release
        # 23's record (a went-live or kept record written late) names them. A return is refused after the record as a drop
        # is, so the record wins over it too: release 23 ships holding items 1 and 2, and t1 is Done, in either order.
        self.recorded("d" * 40, units="failed")
        self.applied, self.overtaken = set(), set()
        self.topic_of_w1("t-fix")
        facts = {"return 1 and 2": lambda: self.unless_shipped("return", self.command(
                     "pipeline.piece_start", {"numbers": [1, 2], "topic_id": "t-fix", "stage_id": "build", "from_release": True}, {"workspace_id": "w1"})),
                 "release 23 names 1 and 2": lambda: self.assertTrue(self.record(23, SHA, [1, 2])["recorded"])}
        shipped = "Shipped in release 23"
        states = self.in_every_order(facts, lambda: (self.end_of(self.release, "t1"), self.item_shipped(1), self.item_shipped(2),
                                                     self.live_view()["release_piece"], self.live_view()["candidate_release"]))
        self.assertEqual(list(states), [((("checks", "shipped", shipped), (1, 2), (("t1", "done", self.live(23)),)), (23, "shipped", False),
                                         (23, "shipped", False), None, 24)], states)
        self.assertEqual((self.applied, self.overtaken), ({"return"}, {"return"}))

    def test_an_item_dropped_and_put_back_but_never_built_again_ships_from_the_piece_it_was_dropped_from(self):
        # Review T4: piece P builds item 3 alone in t-p; item 3 is dropped (ending P) and put back in Now, as an Undo does,
        # and nothing builds it again before release 5, recorded late, names it. No piece took it since the drop, so the
        # record overtakes the drop: P has shipped and t-p is Done, as when the record came first.
        piece = self.committed(self.start_of([self.add("Item 3", section="now", size="small")], "t-p"))["piece_id"]
        self.ship_naming([1, 2])
        self.assert_one_end_overtaken({"drop 3": lambda: self.drop_unless_shipped(3), "put back 3": lambda: self.put_back_unless_shipped(3),
                                       "release 5 names 3": lambda: self.backfill(5, [3])},
                                      lambda: (self.end_of(piece, "t-p"), self.item_shipped(3)),
                                      ((("build", "shipped", "Shipped in release 5"), (), (("t-p", "done", self.live(5)),)), (5, "shipped", False)),
                                      orders=[("drop 3", "put back 3", "release 5 names 3"), ("release 5 names 3", "drop 3", "put back 3")])

    def test_a_topic_whose_only_piece_was_dropped_stays_open_whatever_ships_after(self):
        # A piece none of whose items shipped has not shipped: its topic is no one's to close (review follow-up M16).
        piece = self.committed(self.start_of([self.add("Item 3", section="now", size="small")], "t-d"))["piece_id"]
        self.drop(3)
        self.ship_naming([1, 2])
        self.assertEqual(self.end_of(piece, "t-d"), (("build", "dropped", ""), (), (("t-d", "active", ""),)))

    def test_a_topic_holding_the_open_release_stays_open_when_its_piece_of_work_ships(self):
        # P builds item 3 in t-p and release 24 is put together there too; release 5, recorded late, ships item 3, so P has
        # shipped, but t-p holds a release still under way (review follow-up M17).
        self.ship_naming([1, 2])
        piece = self.committed(self.start_of([self.add("Item 3", section="now", size="small")], "t-p"))["piece_id"]
        release = self.committed(self.combine([self.approved([self.add("Item 4", section="now", size="small")], self.topic_of_w1("t-q"))],
                                              topic_id="t-p"))["piece_id"]
        self.backfill(5, [3])
        self.assertEqual((self.end_of(piece, "t-p"), self.open_entry(release)),
                         ((("build", "shipped", "Shipped in release 5"), (), (("t-p", "active", ""),)), [("combine",)]))

    def test_a_persons_reopen_or_done_of_a_topic_the_pipeline_closed_stands_against_a_later_record(self):
        # P builds items 3 and 4 in t-p, Q builds 5 and 6 in t-q; 3 and 5 are dropped. Release 5, recorded late, names 4 and
        # 6, so both pieces have shipped and the pipeline holds both topics shipped, Done. The owner reopens t-p and says t-q is done
        # in their own words. Release 6, recorded late, names 3 and 5: the drops count for nothing, both pieces shipped in
        # release 6 and the pipeline holds both topics with it, yet each topic keeps the person's word (docs/pipeline.md,
        # "A topic the pipeline holds shipped"; review follow-up 1).
        self.ship_naming([1, 2])
        p = self.committed(self.start_of([self.add("Item %d" % n, section="now", size="small") for n in (3, 4)], "t-p"))["piece_id"]
        q = self.committed(self.start_of([self.add("Item %d" % n, section="now", size="small") for n in (5, 6)], "t-q"))["piece_id"]
        self.drop(3)
        self.drop(5)
        self.backfill(5, [4, 6])
        self.assertEqual((self.end_of(p, "t-p"), self.end_of(q, "t-q")),
                         ((("build", "shipped", "Shipped in release 5"), (), (("t-p", "done", self.live(5)),)),
                          (("build", "shipped", "Shipped in release 5"), (), (("t-q", "done", self.live(5)),))))
        for topic, args in (("t-p", {"state": "active"}), ("t-q", {"state": "done", "note": "Wrapped up"})):
            version = self.store.view("owner", "topic", {"topic_id": topic})["topic"]["version"]
            self.committed(self.command("topic.update", args, {"topic_id": topic}, {"topic_revision": version}, actor="owner"))
        self.backfill(6, [3, 5])
        self.assertEqual((self.entries(p)[-1], self.entries(q)[-1]),
                         (("build", "shipped", "Shipped in release 6"), ("build", "shipped", "Shipped in release 6")))
        self.assertEqual(dict(self.sql("SELECT topic_id,release FROM pipeline_done_topics WHERE workspace_id='w1'")), {"t1": 23, "t-p": 6, "t-q": 6})
        self.assertEqual(self.sql("SELECT id,state,state_note,state_by FROM topics WHERE id IN ('t-p','t-q') ORDER BY id"),
                         [("t-p", "active", "", "owner"), ("t-q", "done", "Wrapped up", "owner")])

    # ---- what is stored is the state derived from the facts, after every write (docs/pipeline.md, "The derived state") --

    # Each kind of write, and how often a random sequence tries it. Outcome w2 keeps a pipeline too, so every record is a
    # fact of both, and it takes the records as its own while it ships in releases, which only one outcome does at a time
    # (RELEASES_TAKEN); "ask" and "release move" enter stages that wait on the owner's word, and the acts that leave
    # them, or would end a piece there, are made by the owner or the coordinator at random.
    WRITES = {"record": 2, "drop": 3, "put back": 3, "move": 2, "undo": 2, "add": 3, "start": 4, "approve": 5, "ask": 6, "combine": 6,
              "release move": 4, "checks": 2, "return": 5, "finish": 6, "releases on": 1, "releases off": 2, "topic done": 1,
              "topic reopened": 2, "topic message": 1, "w2 start": 2, "w2 drop": 1, "w2 finish": 2, "w2 releases on": 3, "w2 releases off": 1}
    # Who acts where the owner's word may be needed.
    ACTORS = ("owner", "agent-a")

    def assert_stored_is_derived(self, said, workspace="w1"):
        """The member rows, each piece's end, the topics the pipeline holds and their states, read from the store, are
        pipeline_state.derive() of the outcome's facts computed again from nothing; and every stage that waits on the
        owner's word was left by the owner or by a record."""
        with closing(sqlite3.connect(str(self.path))) as db:
            db.row_factory = sqlite3.Row
            state = pipeline_state.derive(pipeline_state.read_facts(db, workspace))
            members = sorted(tuple(row) for row in db.execute("SELECT piece_id,number,left_ms,left_reason FROM pipeline_piece_members WHERE workspace_id=?",
                                                              (workspace,)))
            self.assertEqual(members, sorted(state.members), said)
            for piece, end in state.ends.items():
                last = db.execute("SELECT left_outcome,left_note,left_ms,left_by FROM pipeline_stage_entries WHERE piece_id=? ORDER BY seq DESC LIMIT 1",
                                  (piece,)).fetchone()
                self.assertEqual(tuple(last) if end is not None else last["left_ms"], end, "%s: the end of %s" % (said, piece))
            self.assertEqual(dict(db.execute("SELECT topic_id,release FROM pipeline_done_topics WHERE workspace_id=?", (workspace,)).fetchall()),
                             state.done_topics, said)
            # Read from the log itself, not derive(): a release ships only by a record written after it was combined.
            combined = {json.loads(row[1])["release"]: row[0] for row in db.execute("SELECT seq,payload FROM pipeline_facts WHERE workspace_id=? AND kind='combine'",
                                                                                    (workspace,))}
            recorded = {json.loads(row[1])["release"]: row[0] for row in db.execute("SELECT seq,payload FROM pipeline_facts WHERE workspace_id=? AND kind='record'",
                                                                                    (workspace,))}
            for piece, note in db.execute("SELECT p.id,e.left_note FROM pipeline_pieces p JOIN pipeline_stage_entries e ON e.piece_id=p.id "
                                          "WHERE p.workspace_id=? AND p.kind='release' AND e.left_outcome='shipped'", (workspace,)):
                number = int(note.rsplit(" ", 1)[1])
                if piece in combined:
                    self.assertLess(combined[piece], recorded[number], "%s: %s shipped in release %d, recorded before it was combined" % (said, piece, number))
            # A stage that waits on the owner's word was left by the owner, or by nobody at a record or at turning releases on (D24).
            for stage, piece, left_ms, left_by in db.execute(
                    "SELECT e.stage_id,e.piece_id,e.left_ms,e.left_by FROM pipeline_stage_entries e JOIN pipeline_stages s ON s.workspace_id=e.workspace_id "
                    "AND s.stage_id=e.stage_id WHERE e.workspace_id=? AND e.left_ms IS NOT NULL AND json_extract(s.gate,'$.owner')", (workspace,)):
                by_a_record = left_by is None and db.execute("SELECT 1 FROM pipeline_facts WHERE workspace_id=? AND ms=? AND (kind='record' OR "
                                                             "(kind='ships' AND json_extract(payload,'$.on')))", (workspace, left_ms)).fetchone()
                self.assertTrue(left_by == "owner" or by_a_record, "%s: %s left %s by %s" % (said, piece, stage, left_by))
            for topic in db.execute("SELECT t.* FROM topics t WHERE t.id IN (SELECT topic_id FROM pipeline_pieces WHERE workspace_id=?)", (workspace,)):
                nobodys = topic["state_by"] is None and topic["state_message_id"] is None
                # All the piece topics here are agent-created. Only legacy person-linked topics go to review.
                self.assertFalse(nobodys and topic["state"] == "review", "%s: %s went to review" % (said, topic["id"]))
                if topic["id"] in state.done_topics and nobodys:
                    # Core closes the Build topic with the date of the release that shipped the last of its work.
                    self.assertEqual((topic["state"], topic["state_note"]), ("done", self.live(state.done_topics[topic["id"]], db.execute(
                        "SELECT deployed_at FROM releases WHERE number=?", (state.done_topics[topic["id"]],)).fetchone()[0])), said)
                elif topic["id"] not in state.done_topics:
                    self.assertFalse(nobodys and topic["state"] == "done", "%s: %s is closed by Core with work left in it" % (said, topic["id"]))

    def words(self):
        """Every topic's (state, note, who said it, the message that reopened it), and the topics the pipeline holds."""
        return ({row[0]: tuple(row[1:]) for row in self.sql("SELECT id,state,state_note,state_by,state_message_id FROM topics")},
                {row[0] for row in self.sql("SELECT topic_id FROM pipeline_done_topics")})

    def assert_a_persons_word_stands(self, said, before, after):
        """A person's word on a topic (docs/pipeline.md, "A topic the pipeline holds shipped"): what they said is what the topic
        says until a new manual decision, message or piece reopens it. A manual Done survives shipment. A reopen
        stands while the pipeline goes on holding the topic (a record naming more of its work, review follow-up 1), lets
        it go, or never held it, and gives way only when the pipeline starts to hold the topic again."""
        (was, held_before), (now, held_after) = before, after
        for topic, expected in self.said.items():
            self.assertEqual(now[topic], expected, "%s: %s does not say what was said" % (said, topic))
        for topic, words in was.items():
            if topic in self.said or (words[2] is None and words[3] is None):
                continue
            if words[0] == "done" or topic in held_before or topic not in held_after:
                self.assertEqual(now[topic], words, "%s: %s lost a person's word" % (said, topic))

    def owner_question(self):
        return {"body": "@owner would you look?", "addressees": ["owner"], "intent": "ask",
                "divergence_reason": "The owner decides whether this stage can finish.",
                "ask_wait": {"root_id": None, "cover_revision": 0, "questions": [
                    {"actor_id": "owner", "text": "Would you look?", "options": ["Yes", "No"], "default": "Yes", "reason": None}]}}

    def write_at_random(self, rng, kind, topics, w2_topics):
        """One write of this kind with arguments chosen by rng; whether it was taken (a refusal is a write not taken).
        What a person said of a topic in it, and so what the topic must say afterwards, goes in self.said."""
        self.said = {}
        items = self.sql("SELECT number,section,version FROM pipeline_items WHERE workspace_id='w1' ORDER BY number")
        theirs = self.sql("SELECT number,section,version FROM pipeline_items WHERE workspace_id='w2' ORDER BY number")
        named = {n for (row,) in self.sql("SELECT items FROM releases") for n in json.loads(row)}
        pieces = self.sql("SELECT p.id,p.kind,e.stage_id,p.topic_id FROM pipeline_pieces p JOIN pipeline_stage_entries e ON e.piece_id=p.id AND e.left_ms IS NULL "
                          "WHERE p.workspace_id=? ORDER BY p.rowid", ("w2" if kind.startswith("w2 ") else "w1",))

        def taken(receipt):
            return receipt.get("status") == "committed"

        def move(number, version, args, workspace="w1", actor=None):
            return taken(self.command("pipeline.item_move", dict(args, underway_confirmed=True), {"workspace_id": workspace, "number": number},
                                      {"item_revision": version}, actor=actor or rng.choice(self.ACTORS)))

        def message(topic, ask):
            """An agent post reopens a manual Done and preserves a Build topic closed by Core."""
            topic_kind, *before = self.sql("SELECT kind,state,state_note,state_by,state_message_id FROM topics WHERE id=?", (topic,))[0]
            args = self.owner_question() if ask else {
                "body": "Still on it", "divergence_reason": "Separate work has started in this topic."}
            receipt = self.command("message.post", args, {"topic_id": topic}, actor="agent-a")
            if not taken(receipt):
                return None
            sent = receipt["result"]["message_id"]
            if ask and topic_kind == "conversation":
                # A release can ask in the Conversation, whose state follows its open asks.
                self.assertEqual(self.sql("SELECT actor_id FROM topic_waiting WHERE topic_id=?", (topic,)), [("owner",)])
                self.said[topic] = ("waiting", "", None, None)
            elif before[0] == "done" and (before[2] is not None or before[3] is not None):
                self.said[topic] = ("active", "Reopened by a new message", "agent-a", sent)
            else:
                self.said[topic] = tuple(before)
            return sent

        def enter(piece, stage, left_outcome, actor):
            args = {"stage_id": stage, "left_outcome": left_outcome}
            if stage in ("sign", "approve"):
                ask = message(piece[3], True)
                if ask is None:
                    return False
                args["ask_message_id"] = ask
            return taken(self.command("pipeline.stage_enter", args, {"piece_id": piece[0]}, actor=actor))
        if kind == "record":
            written = [row[0] for row in self.sql("SELECT number FROM releases")]
            draw = rng.random()
            # The next number, a gap past it, or an older one recorded late.
            number = (max(written) + 1 if draw < 0.5 else max(written) + rng.randint(2, 3) if draw < 0.65 else
                      rng.choice([n for n in range(1, 22) if n not in written] or [max(written) + 1]))
            free = sorted({row[0] for row in items + theirs if row[0] not in named})
            chosen = rng.sample(free, min(len(free), rng.randint(0, 3)))
            # Often one dropped item too: a record that overtakes a drop is where a closed piece and its topic change.
            dropped = [row[0] for row in items if row[1] == "dropped" and row[0] not in named and row[0] not in chosen]
            if dropped and rng.random() < 0.5:
                chosen.append(rng.choice(dropped))
            try:
                return self.record(number, "%040x" % rng.getrandbits(160), chosen, source="backfill")["recorded"]
            except Refusal:
                return False
        if kind in ("drop", "put back", "w2 drop"):
            rows = [row for row in (theirs if kind == "w2 drop" else items) if (row[1] == "dropped") == (kind == "put back")]
            # A drop mostly takes an item from a piece, which a later record can overtake.
            building = {row[0] for row in self.sql("SELECT number FROM pipeline_piece_members WHERE workspace_id=? AND left_ms IS NULL",
                                                   ("w2" if kind == "w2 drop" else "w1",))}
            rows = [row for row in rows if row[0] in building] if kind != "put back" and building & {row[0] for row in rows} and rng.random() < 0.7 else rows
            if not rows:
                return False
            row = rng.choice(rows)
            return move(row[0], row[2], {"section": "dropped"} if kind != "put back" else {"section": rng.choice(("now", "now", "next"))},
                        workspace="w2" if kind == "w2 drop" else "w1", actor="owner" if kind == "w2 drop" else None)
        if kind == "move":
            row, other = rng.choice(items), rng.choice(items)[0]
            return move(row[0], row[2], rng.choice(({"section": rng.choice(("now", "next", "later"))}, {"below": other}, {"above": other})))
        if kind == "undo":
            # The newest placement of an item, when it was a move.
            moved = self.sql("SELECT e.number,e.seq,i.version FROM pipeline_events e JOIN pipeline_items i ON i.workspace_id=e.workspace_id AND i.number=e.number "
                             "WHERE e.workspace_id='w1' AND e.kind='moved' AND e.seq=(SELECT max(seq) FROM pipeline_events WHERE workspace_id='w1' "
                             "AND number=e.number AND kind IN ('added','moved'))")
            if not moved:
                return False
            number, seq, version = rng.choice(moved)
            return move(number, version, {"undo_of": seq})
        if kind == "add":
            return bool(self.add("Item added later", section=rng.choice(("now", "now", "next")), size="small", actor=rng.choice(self.ACTORS)))
        if kind in ("start", "return", "w2 start"):
            if kind == "return":
                release = next((piece for piece in pieces if piece[1] == "release"), None)
                ready = [row[0] for row in self.sql("SELECT number FROM pipeline_piece_members WHERE piece_id=? AND left_ms IS NULL", (release[0],))] if release else []
                args = {"from_release": True}
            else:
                # Mostly items no piece holds, so work keeps flowing towards the owner's word; now and then any item in Now.
                held = {row[0] for row in self.sql("SELECT number FROM pipeline_piece_members WHERE workspace_id=? AND left_ms IS NULL",
                                                   ("w2" if kind == "w2 start" else "w1",))} if rng.random() < 0.8 else set()
                ready = [row[0] for row in (theirs if kind == "w2 start" else items) if row[1] == "now" and row[0] not in held]
                args = {}
            if not ready:
                return False
            numbers = rng.sample(ready, min(len(ready), rng.choice((1, 2, 2, 3))))
            topic = rng.choice(w2_topics if kind == "w2 start" else topics)
            was_done = self.sql("SELECT state FROM topics WHERE id=?", (topic,))[0][0] == "done"
            started = taken(self.command("pipeline.piece_start", dict(args, numbers=numbers, topic_id=topic, stage_id="build"),
                                         {"workspace_id": "w2" if kind == "w2 start" else "w1"}, actor=rng.choice(self.ACTORS)))
            if started and was_done:
                self.said[topic] = ("active", "", None, None)
            return started
        if kind == "approve":
            building = [piece for piece in pieces if piece[2] == "build"]
            if not building:
                return False
            part = rng.choice(building)
            self.freeze_source(part[0])
            return enter(part, "wait", "approved", "agent-a")
        if kind == "ask":
            # Into the last stage a piece goes through, which waits on the owner's word: only the owner leaves it.
            waiting = [piece for piece in pieces if piece[2] == "wait"]
            return bool(waiting) and enter(rng.choice(waiting), "sign", "approved", "agent-a")
        if kind == "combine":
            signed = [piece[0] for piece in pieces if piece[2] == "sign"]
            return bool(signed) and taken(self.command("pipeline.combine", {"piece_ids": rng.sample(signed, rng.randint(1, len(signed))),
                                                                            "topic_id": rng.choice(topics)}, {"workspace_id": "w1"},
                                                       actor=rng.choice(("owner", "owner", "owner", "agent-a"))))
        if kind == "release move":
            release = next((piece for piece in pieces if piece[1] == "release"), None)
            following = {"combine": "checks", "checks": "approve", "approve": "deploy"}
            if release is None or release[2] not in following:
                return False
            return enter(release, following[release[2]], "passed", "agent-a" if following[release[2]] == "approve" else rng.choice(self.ACTORS))
        if kind == "checks":
            try:
                return bool(self.recorded(rng.choice((SHA, "d" * 40)), units=rng.choice(("failed", "passed")),
                                          at="2026-11-07T05:%02d:%02d-08:00" % (rng.randrange(60), rng.randrange(60))))
            except Refusal:
                return False
        if kind in ("finish", "w2 finish"):
            open_work = [piece[0] for piece in pieces if piece[1] == "piece"]
            return bool(open_work) and taken(self.command("pipeline.piece_finish", {}, {"piece_id": rng.choice(open_work)},
                                                          actor="owner" if kind == "w2 finish" else rng.choice(self.ACTORS)))
        if kind in ("releases on", "releases off"):
            return taken(self.on(ships_in_releases=kind == "releases on"))
        if kind in ("w2 releases on", "w2 releases off"):
            version = self.store.view("owner", "pipeline", {"workspace_id": "w2", "limit": 1})["pipeline"]["version"]
            return taken(self.command("pipeline.configure", {"enabled": True, "ships_in_releases": kind == "w2 releases on"}, {"workspace_id": "w2"},
                                      {"pipeline_revision": version}))
        # Mostly a topic the pipeline holds shipped, where a person's word meets the pipeline's.
        held = [row[0] for row in self.sql("SELECT topic_id FROM pipeline_done_topics ORDER BY topic_id")]
        topic = rng.choice(held if held and rng.random() < 0.7 else topics + w2_topics)
        if kind == "topic message":
            return message(topic, False) is not None
        version = self.store.view("owner", "topic", {"topic_id": topic})["topic"]["version"]
        args = {"state": "done", "note": "Wrapped up"} if kind == "topic done" else {"state": "active"}
        if not taken(self.command("topic.update", args, target={"topic_id": topic}, expected={"topic_revision": version})):
            return False
        self.said[topic] = ("done", "Wrapped up", "owner", None) if kind == "topic done" else ("active", "", "owner", None)
        return True

    def test_after_every_write_what_is_stored_is_the_state_derived_from_the_facts(self):
        # A seeded property check: 60 sequences of 60 writes, each write of any kind with arguments chosen at random, from
        # release 23 (items 1 and 2) in checks with items 3 to 8 in Now, under stages where a piece's last stage and the
        # release's approval wait on the owner's word, beside outcome w2, which keeps a pipeline of its own items 1 to 8
        # in Now and ships in releases whenever w1 does not. After every write, taken or refused, the store holds exactly
        # the state derived again from each outcome's facts, and every topic keeps the word a person last said of it.
        self.with_stages_on_the_owners_word()
        conversation = self.store.view("owner", "conversation", {"workspace_id": "w1"})["conversation"]["topic_id"]
        topics = ["t1", conversation] + [self.topic_of_w1(topic) for topic in ("t-a", "t-b", "t-c", "t-d", "t-e", "t-f")]
        for n in range(3, 9):
            # agent-a placed the odd ones, so it can move and drop them; the owner placed the others.
            self.add("Item %d" % n, section="now", size="small", actor="agent-a" if n % 2 else "owner")
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Another", "purpose": "", "team": ["agent-a"]}))
        self.committed(self.command("pipeline.configure", {"enabled": True}, {"workspace_id": "w2"}, {"pipeline_revision": 0}))
        version = self.store.view("owner", "pipeline", {"workspace_id": "w2", "limit": 1})["pipeline"]["version"]
        self.committed(self.command("pipeline.stages_set", {"stages": [{"stage_id": "build", "name": "Build"}]}, {"workspace_id": "w2"},
                                    {"pipeline_revision": version}))
        theirs = [self.committed(self.command("pipeline.item_add", {"title": "Theirs %d" % n, "section": "now", "size": "small", "sources": [{"note": "a test"}]},
                                              {"workspace_id": "w2"}))["number"] for n in range(1, 9)]
        self.assertEqual(theirs, list(range(1, 9)), "w2 numbers its items as w1 does, so a record names both outcomes' items")
        w2_topics = [self.topic_of_w1(topic, workspace="w2") for topic in ("t-w2a", "t-w2b")]
        start = Path(self.temp.name) / "before-the-writes.sqlite3"
        with closing(sqlite3.connect(str(self.path))) as db, closing(sqlite3.connect(str(start))) as copy:
            db.backup(copy)
        # Conversation and busy topics can refuse starts. Also exercise release transitions from a frozen
        # piece awaiting the owner, before random drops and records can overtake it.
        self.assertTrue(self.record(23, "e" * 40, [1, 2])["recorded"])
        piece = self.approved([3, 4], "t-a")
        self.on_the_owners_word(piece, "t-a", "sign", left_outcome="approved")
        signed = Path(self.temp.name) / "before-combine.sqlite3"
        with closing(sqlite3.connect(str(self.path))) as db, closing(sqlite3.connect(str(signed))) as copy:
            db.backup(copy)
        taken = dict.fromkeys(self.WRITES, 0)
        kinds = [kind for kind, weight in self.WRITES.items() for _ in range(weight)]
        release_kinds = [kind for kind in kinds if kind in ("combine", "checks", "release move")]
        for seed in range(80):
            initial, choices, steps = (start, kinds, 60) if seed < 60 else (signed, release_kinds, 20)
            with closing(sqlite3.connect(str(initial))) as copy, closing(sqlite3.connect(str(self.path))) as db:
                copy.backup(db)
            rng = random.Random(seed)
            done = []
            for step in range(steps):
                kind = rng.choice(choices)
                before = self.words()
                if self.write_at_random(rng, kind, topics, w2_topics):
                    taken[kind] += 1
                    done.append(kind)
                said = "seed %d, write %d (%s), after %s" % (seed, step, kind, " > ".join(done))
                for workspace in ("w1", "w2"):
                    self.assert_stored_is_derived(said, workspace)
                self.assert_a_persons_word_stands(said, before, self.words())
        # Combining needs a piece through three stages and the owner's word while no release is open, so it is the rarest.
        self.assertEqual([kind for kind, count in taken.items() if count < (10 if kind == "combine" else 20)], [],
                         "every kind of write was taken: %r" % taken)

    def test_release_pieces_release_23_numbered_ship_by_the_next_release_one_at_a_time(self):
        # Release 23's combine stored a number, and could combine release 24 while 23 was open. Upgraded, the earlier is the
        # release; the record of 23 ships it and release 24's piece becomes the release, which the record of 24 ships.
        waiting = self.approved([self.add("Item 3", section="now", size="small")], self.topic_of_w1("t-24"))
        ms = self.sql("SELECT max(entered_ms) FROM pipeline_stage_entries")[0][0] + 1
        with sqlite3.connect(str(self.path)) as db:
            db.execute("UPDATE pipeline_pieces SET release_number=23 WHERE id=?", (self.release,))
            db.execute("UPDATE pipeline_stage_entries SET left_ms=?,left_outcome='combined',left_by='owner' WHERE piece_id=? AND left_ms IS NULL",
                       (ms, waiting))
            db.execute("UPDATE pipeline_piece_members SET left_ms=?,left_reason='combined' WHERE piece_id=?", (ms, waiting))
            db.execute("INSERT INTO pipeline_pieces VALUES ('p-release-24','w1','release','t-24',24,NULL,1)")
            db.execute("INSERT INTO pipeline_piece_members VALUES ('p-release-24','w1',3,NULL,NULL)")
            db.execute("INSERT INTO pipeline_stage_entries(piece_id,workspace_id,stage_id,round,entered_ms,entered_by) "
                       "VALUES ('p-release-24','w1','combine',1,?,'owner')", (ms,))
            # The combine as the upgrade to version 30 writes it into the outcome's facts.
            db.execute("INSERT INTO pipeline_facts(workspace_id,kind,ms,by,payload) VALUES ('w1','combine',?,'owner',?)",
                       (ms, json.dumps({"release": "p-release-24", "pieces": [waiting], "numbers": [3]})))
        self.assertEqual(self.live_view()["release_piece"], {"id": self.release, "release": 23, "stage": "checks", "round": 1})
        self.assertTrue(self.record(23, "d" * 40, [1, 2])["recorded"])
        self.assertEqual((self.entries(self.release)[-1], self.open_entry("p-release-24")),
                         (("checks", "shipped", "Shipped in release 23"), [("combine",)]))
        self.assertEqual(self.live_view()["release_piece"], {"id": "p-release-24", "release": 24, "stage": "combine", "round": 1})
        self.assertTrue(self.record(24, "e" * 40, [])["recorded"])
        self.assertEqual((self.entries("p-release-24")[-1], self.members("p-release-24"), self.live_view()["release_piece"]),
                         (("combine", "shipped", "Shipped in release 24"), [(3, "returned")], None))

    def test_a_release_combined_at_a_commit_already_recorded_is_still_being_put_together(self):
        # A record made before the release existed never ends it: release 23's own commit, given again at combine.
        self.ship_naming([1, 2])
        later = self.committed(self.combine([self.approved([self.add("Item 3", section="now", size="small")], self.topic_of_w1("t-c"))],
                                            commit_sha=SHA))
        self.assertEqual(self.live_view()["release_piece"], {"id": later["piece_id"], "release": 24, "stage": "combine", "round": 1})
        self.assertEqual(self.store.view("owner", "pipeline", {"workspace_id": "w1"})["facts"]["next_release"]["items"], [3])

    def combined_after_a_record_is_still_being_put_together(self, pieces, number, numbers):
        """The release combined after a record of the next number, written while none was open, is release number,
        holding these items, still in combine; its own record then ships it."""
        later = self.committed(self.combine(pieces))
        self.assertEqual((later["release_number"], self.live_view()["release_piece"]),
                         (number, {"id": later["piece_id"], "release": number, "stage": "combine", "round": 1}))
        self.assertEqual((self.open_entry(later["piece_id"]), self.members(later["piece_id"])), ([("combine",)], [(n, None) for n in numbers]))
        self.assertEqual(self.store.view("owner", "pipeline", {"workspace_id": "w1"})["facts"]["next_release"]["items"], list(numbers))
        self.assertTrue(self.record(number, "f" * 40, numbers)["recorded"])
        self.assertEqual((self.entries(later["piece_id"])[-1], self.live_view()["release_piece"]),
                         (("combine", "shipped", "Shipped in release %d" % number), None))

    def test_a_record_written_while_no_release_is_open_ships_no_release_combined_after_it(self):
        # A hotfix, or a deploy's record of the commit already live, written after release 23 shipped and before anything
        # was combined: the release combined next is release 25 and is being put together, never shipped by that record.
        self.ship_naming([1, 2])
        self.assertTrue(self.record(24, "1234" * 10, [], source="deploy")["recorded"])
        self.combined_after_a_record_is_still_being_put_together(
            [self.approved([self.add("Item 3", section="now", size="small")], self.topic_of_w1("t-q"))], 25, [3])

    def test_a_record_written_after_the_release_emptied_ships_no_release_combined_after_it(self):
        # Release 23's items all went back to building; release 23 is recorded naming none of them, so the emptied release
        # finds nothing to ship, and the rebuilt work combined after it is release 24, being put together.
        self.recorded("d" * 40, units="failed")
        rebuilt = self.approved((1, 2), self.topic_of_w1("t-fix"), from_release=True)
        self.assertEqual(self.live_view()["release_piece"], None)
        self.assertTrue(self.record(23, "e" * 40, [], source="deploy")["recorded"])
        self.combined_after_a_record_is_still_being_put_together([rebuilt], 24, [1, 2])

    def with_stages_on_the_owners_word(self):
        """Stage sign (a piece's) and stage approve (a release's) wait on the owner's word (D24)."""
        self.stages({"stage_id": "build", "name": "Build"}, {"stage_id": "wait", "name": "Wait"},
                    {"stage_id": "sign", "name": "Sign off", "gate": {"owner": True}},
                    {"stage_id": "combine", "name": "Combine", "scope": "release"},
                    {"stage_id": "checks", "name": "Browser checks", "scope": "release", "rounds": "together", "gate": {"checks": ["units", "browser-checks"]}},
                    {"stage_id": "approve", "name": "Approve", "scope": "release", "gate": {"owner": True}},
                    {"stage_id": "deploy", "name": "Deploy", "scope": "release"})

    def on_the_owners_word(self, piece, topic, stage, **args):
        """agent-a asks the owner in the piece's topic and moves it into stage, which only the owner leaves."""
        ask = self.committed(self.command("message.post", self.owner_question(),
                                          {"topic_id": topic}, actor="agent-a"))["message_id"]
        self.committed(self.command("pipeline.stage_enter", dict({"stage_id": stage, "ask_message_id": ask}, **args), {"piece_id": piece}, actor="agent-a"))
        self.rejected(self.command("pipeline.stage_enter", {"stage_id": "deploy" if stage == "approve" else "wait", "left_outcome": "passed"},
                                   {"piece_id": piece}, actor="agent-a"), "STAGE_GATED")

    def last_left(self, piece):
        return self.sql("SELECT stage_id,left_outcome,left_note,left_by FROM pipeline_stage_entries WHERE piece_id=? ORDER BY seq DESC LIMIT 1", (piece,))[0]

    def test_a_record_ships_what_it_names_from_a_stage_on_the_owners_word(self):
        # What a record names has shipped wherever it is (docs/pipeline.md): the record leaves a stage only the owner
        # leaves, by nobody, while every act of a member is still refused there.
        self.with_stages_on_the_owners_word()
        piece = self.committed(self.start_of([self.add("Item 3", section="now", size="small")], "t-sign"))["piece_id"]
        self.on_the_owners_word(piece, "t-sign", "sign", left_outcome="approved")
        self.assertTrue(self.record(5, "e" * 40, [3], source="backfill", at="2026-10-01T09:00:00-07:00")["recorded"])
        self.assertEqual(self.last_left(piece), ("sign", "shipped", "Shipped in release 5", None))
        # Release 23 waits for the owner's approval; the deploy's record of release 23 ships it from there.
        self.recorded("d" * 40)
        self.on_the_owners_word(self.release, "t1", "approve", left_outcome="passed")
        self.assertTrue(self.record(23, "d" * 40, [1, 2])["recorded"])
        self.assertEqual(self.last_left(self.release), ("approve", "shipped", "Shipped in release 23", None))
        self.assertEqual((self.live_view()["release_piece"], self.live_view()["candidate_release"]), (None, 24))

    def test_turning_releases_on_ships_what_the_records_name_from_a_stage_on_the_owners_word(self):
        # Records written while releases were off become the outcome's when the owner turns them on, and what they name
        # leaves a stage that waits on the owner by nobody: it is the record's act (docs/pipeline.md, "The end of a piece").
        self.with_stages_on_the_owners_word()
        self.ship_naming([1, 2])
        self.committed(self.on(ships_in_releases=False))
        piece = self.committed(self.start_of([self.add("Item 3", section="now", size="small")], "t-sign"))["piece_id"]
        self.on_the_owners_word(piece, "t-sign", "sign", left_outcome="approved")
        self.assertTrue(self.record(24, "e" * 40, [3], source="backfill")["recorded"])
        self.assertEqual(self.open_entry(piece), [("sign",)], "out of releases, the record is not the outcome's yet")
        self.committed(self.on(ships_in_releases=True))
        self.assertEqual(self.last_left(piece), ("sign", "shipped", "Shipped in release 24", None))

    def test_an_item_that_shipped_stays_in_its_release_and_is_never_built_again(self):
        # Release 23 ships items 1 and 2. Item 1 is still in Now (shipped is never stored on the item).
        self.ship_naming([1, 2])
        three = self.add("Item 3", section="now", size="small")
        self.rejected(self.command("pipeline.piece_start", {"numbers": [1, three], "topic_id": self.topic_of_w1("t-b"), "stage_id": "build"},
                                   {"workspace_id": "w1"}, actor="agent-a"), "ITEM_SHIPPED")
        self.assertEqual(self.members(self.release), [(1, None), (2, None)], "what shipped in release 23 stays in it")
        shipped = self.store.view("owner", "pipeline", {"workspace_id": "w1", "section": "shipped"})["groups"]
        self.assertEqual([(group["label"], [item["number"] for item in group["items"]]) for group in shipped][:1], [("Release 23", [1, 2])])
        # Item 3 alone is release 24, and while it is open nothing else is combined.
        later = self.committed(self.combine([self.approved([three], "t-b")]))
        self.assertEqual((later["release_number"], self.live_view()["release_piece"]["id"]), (24, later["piece_id"]))
        self.rejected(self.combine([self.approved([self.add("Item 4", section="now", size="small")], self.topic_of_w1("t-b2"))]), "RELEASE_OPEN")

    def test_a_release_being_put_together_keeps_its_pipeline_on_and_shipping_in_releases(self):
        # Whether an item is in the release is a fact of the release, so the settings it depends on cannot change under it.
        refused = self.on(ships_in_releases=False)
        self.rejected(refused, "RELEASE_OPEN")
        self.assertIn("Release 23 is still being put together", refused["error"]["message"])
        self.rejected(self.on(actor="agent-a", enabled=False), "RELEASE_OPEN")
        # Dropping an item leaves it (D25), and a member cannot start a piece for an item still in it.
        version = self.sql("SELECT version FROM pipeline_items WHERE workspace_id='w1' AND number=2")[0][0]
        self.committed(self.command("pipeline.item_move", {"section": "dropped", "underway_confirmed": True}, {"workspace_id": "w1", "number": 2},
                                    {"item_revision": version}, actor="owner"))
        self.assertEqual(self.members(self.release), [(1, None), (2, "dropped")])
        self.rejected(self.command("pipeline.piece_start", {"numbers": [1], "topic_id": self.topic_of_w1("t-t"), "stage_id": "build"},
                                   {"workspace_id": "w1"}, actor="agent-b"), "ITEM_IN_PIECE")
        # Once it has shipped, the owner stops shipping in releases, and what it shipped stays as it was.
        self.recorded("d" * 40)
        self.assertTrue(self.store.record_release({"release": 23, "commit": "d" * 40, "deployed_at": "2026-11-07T09:00:00-08:00", "items": [1],
                                                   "source": "deploy"})["recorded"])
        self.committed(self.on(ships_in_releases=False))
        # Out of releases, item 1 no longer reads as shipped and can be dropped, but it stays in the release it shipped in.
        version = self.sql("SELECT version FROM pipeline_items WHERE workspace_id='w1' AND number=1")[0][0]
        self.committed(self.command("pipeline.item_move", {"section": "dropped"}, {"workspace_id": "w1", "number": 1}, {"item_revision": version},
                                    actor="owner"))
        self.committed(self.on(ships_in_releases=True))
        self.assertEqual((self.members(self.release), self.live_view()["release_piece"]), ([(1, None), (2, "dropped")], None))

    def test_the_gate_reads_the_release_at_its_own_commit(self):
        # D18: a check the newest candidate did not read is not passed by an older candidate's reading at another commit.
        self.recorded("d" * 40)
        self.store.record_checks({"outcome": "w1", "commit": "e" * 40, "started_at": "2026-11-07T05:00:00-08:00",
                                  "finished_at": "2026-11-07T05:00:00-08:00", "tools": {"release-check": release_check.TOOL}, "steps": [], "note": "",
                                  "readings": [{"check_id": "units", "result": "passed", "value": 900, "words": "900"}]}, "agent-b")
        self.rejected(self.move_on(), "STAGE_GATED")
        self.recorded("f" * 40, at="2026-11-07T06:00:00-08:00")
        self.committed(self.move_on())

    def test_a_worse_check_holds_the_release_and_only_its_items_go_back(self):
        waiting = self.approved([self.add("Item 3", section="now", size="small")], self.topic_of_w1("t-two"))
        self.write_summary(failed=("native-live",))
        self.assertEqual(self.deploy(), "Browser checks got worse: a passing check now fails")
        self.assertEqual(self.sql("SELECT note FROM pipeline_stage_entries WHERE left_ms IS NULL AND piece_id=?", (self.release,)),
                         [("Held: Browser checks got worse.",)])
        self.assertEqual(self.candidate()["label"], "Release 23 candidate")
        # D35: an item that is not in the release does not go back from it.
        self.rejected(self.command("pipeline.piece_start", {"numbers": [3], "topic_id": "t-two", "stage_id": "build", "from_release": True},
                                   {"workspace_id": "w1"}), "RELEASE_NOT_HELD")
        self.assertEqual(self.open_entry(waiting), [("wait",)])
        [(topic,)] = self.sql("SELECT id FROM topics WHERE kind='topic' AND id NOT IN ('t1','t-two')")
        self.committed(self.command("pipeline.piece_start", {"numbers": [1], "topic_id": topic, "stage_id": "build", "from_release": True},
                                    {"workspace_id": "w1"}))

    def test_another_outcome_that_ships_in_releases_puts_its_own_release_together(self):
        # Releases are an outcome's: once w1's release 23 has shipped and w1 stops shipping in releases, w2 combines its own
        # release 24, and neither outcome reads the other's. (Release records name bare item numbers, so w2's items 1 and 2
        # read as the ones release 23 shipped: docs/pipeline.md, "Not yet"; w2 builds its item 3.)
        self.ship_naming([1, 2])
        self.committed(self.on(ships_in_releases=False))
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Another", "purpose": "", "team": ["agent-a", "agent-b"]}))
        self.committed(self.command("pipeline.configure", {"enabled": True, "ships_in_releases": True}, {"workspace_id": "w2"}, {"pipeline_revision": 0}))
        version = self.store.view("owner", "pipeline", {"workspace_id": "w2", "limit": 1})["pipeline"]["version"]
        self.committed(self.command("pipeline.stages_set", {"stages": [{"stage_id": "build", "name": "Build"}, {"stage_id": "wait", "name": "Wait"},
                                                                       {"stage_id": "combine", "name": "Combine", "scope": "release"}]},
                                    {"workspace_id": "w2"}, {"pipeline_revision": version}))
        numbers = [self.committed(self.command("pipeline.item_add", {"title": "Theirs %d" % n, "section": "now", "size": "small",
                                                                     "sources": [{"note": "a test"}]}, {"workspace_id": "w2"}))["number"] for n in range(3)]
        self.assertEqual(numbers, [1, 2, 3])
        self.topic_of_w1("t-w2", workspace="w2")
        theirs = self.committed(self.combine([self.approved(numbers[2:], "t-w2", workspace="w2")], workspace="w2", release_number=24))
        head = self.store.view("owner", "pipeline", {"workspace_id": "w2"})["facts"]["next_release"]
        self.assertEqual((head["piece_id"], head["release"], head["items"]), (theirs["piece_id"], 24, [3]))
        self.assertEqual(self.live_view("w2")["release_piece"], {"id": theirs["piece_id"], "release": 24, "stage": "combine", "round": 1})
        self.assertEqual((self.live_view()["release_piece"], self.members(self.release)), (None, [(1, None), (2, None)]), "w1 reads none")
        self.recorded("d" * 40)
        self.assertEqual(self.sql("SELECT count(*) FROM check_readings g JOIN check_runs u ON u.id=g.run_id WHERE u.commit_sha=? "
                                  "AND g.piece_id IS NOT NULL", ("d" * 40,)), [(0,)], "w1's run names no release")

    def test_a_trial_or_a_base_rerun_never_reads_for_a_release_piece(self):
        # D34: code with a suspect reverted is not the code being shipped, so its readings never gate the release.
        older = "d" * 40
        self.recorded(older, units="failed")
        readings = [{"check_id": "units", "result": "passed", "value": 900, "words": "900", "piece_id": self.release},
                    {"check_id": "browser-checks", "result": "passed", "value": 10, "words": "all", "piece_id": self.release}]
        trial = {"commit_sha": "e" * 40, "started_at": "2026-11-07T06:00:00-08:00", "finished_at": "2026-11-07T06:00:00-08:00", "tools": {},
                 "steps": [], "trial_of": older, "without": {"items": [1], "reverted": ["f" * 40]}}
        refused = self.command("check.report", {"run": trial, "readings": readings}, {"workspace_id": "w1"}, actor="agent-b")
        self.rejected(refused, "INVALID_ARGUMENT")
        self.assertIn("belong to no piece", refused["error"]["message"])
        base = dict(trial, commit_sha=HEAD, readings=readings)
        del base["trial_of"], base["without"]
        unpieced = [{key: value for key, value in reading.items() if key != "piece_id"} for reading in readings]
        refused = self.command("check.report", {"run": dict(trial, base=base), "readings": unpieced}, {"workspace_id": "w1"}, actor="agent-b")
        self.rejected(refused, "INVALID_ARGUMENT")
        self.assertIn("belong to no piece", refused["error"]["message"])
        with self.assertRaisesRegex(Exception, "belong to no piece"):
            self.store.record_checks({"outcome": "w1", "commit": "c" * 40, "started_at": "2026-11-07T06:30:00-08:00", "finished_at": "2026-11-07T06:30:00-08:00",
                                      "tools": {}, "steps": [], "note": "", "readings": [], "base": dict(base, commit=HEAD)}, "agent-b")
        self.rejected(self.move_on(), "STAGE_GATED")
        self.assertEqual(self.store.view("owner", "pipeline", {"workspace_id": "w1"})["release_piece"]["commit"], older)
        # The same trial without piece ids is recorded, as a trial.
        self.committed(self.command("check.report", {"run": dict(trial, base=dict(base, readings=unpieced)), "readings": unpieced},
                                    {"workspace_id": "w1"}, actor="agent-b"))
        self.rejected(self.move_on(), "STAGE_GATED")
        # Nor does a member's report of a reported check, nor a release check run that names a piece itself: here, one of
        # the live release's commit, which record_checks would never give the release's id.
        self.define({"check_id": "said", "group_name": "Checks", "position": 3, "name": "Said", "kind": "pass", "source": "reported"})
        report = {"commit_sha": "c" * 40, "started_at": "2026-11-07T07:00:00-08:00", "finished_at": "2026-11-07T07:00:00-08:00", "tools": {}, "steps": []}
        refused = self.command("check.report", {"run": report, "readings": [{"check_id": "said", "result": "passed", "words": "said", "piece_id": self.release}]},
                               {"workspace_id": "w1"}, actor="agent-b")
        self.rejected(refused, "INVALID_ARGUMENT")
        self.assertIn("belong to no release", refused["error"]["message"])
        with self.assertRaisesRegex(Exception, "leave piece_id out"):
            self.store.record_checks({"outcome": "w1", "commit": HEAD, "started_at": "2026-11-07T07:30:00-08:00", "finished_at": "2026-11-07T07:30:00-08:00",
                                      "tools": {}, "steps": [], "note": "", "readings": [dict(reading, piece_id=self.release) for reading in unpieced]}, "agent-b")
        self.rejected(self.move_on(), "STAGE_GATED")
        self.assertEqual(self.store.view("owner", "pipeline", {"workspace_id": "w1"})["release_piece"]["commit"], older)
