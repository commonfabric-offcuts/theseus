from __future__ import annotations

import json
import sqlite3
import unittest
from unittest.mock import patch

from aim_next import route_pins
from aim_next import store as storage
import test_pipeline_steering as pipeline_fixture
import test_store as fixture


FUTURE = 4_000_000_000_000
THREAD = "12345678-1234-4234-8234-000000000001"


class TeamCase(unittest.TestCase):
    setUp = fixture.StoreCase.setUp
    command = fixture.StoreCase.command
    sql = fixture.StoreCase.sql
    workspace = fixture.StoreCase.workspace
    create_topic = fixture.StoreCase.create_topic
    save_draft = fixture.StoreCase.save_draft
    prepare = fixture.StoreCase.prepare
    on = pipeline_fixture.PipelineCase.on
    stages = pipeline_fixture.PipelineCase.stages
    add = pipeline_fixture.PipelineCase.add
    build_topic = pipeline_fixture.PipelineCase.build_topic

    def committed(self, receipt):
        self.assertEqual(receipt["status"], "committed", receipt)
        return receipt["result"]

    def team(self, viewer="owner"):
        answer = self.store.view(viewer, "workspace_team", {"workspace_id": "w1"})
        self.assertIn("items", answer, answer)
        return {row["actor_id"]: row for row in answer["items"]}

    def timed_command(self, ms, kind, args, topic=None, actor="agent-a"):
        with patch("aim_next.delivery._now_ms", return_value=ms):
            return self.command(kind, args, {"topic_id": topic} if topic else None, actor=actor)

    def test_card_batches_can_omit_one_unavailable_agent(self):
        self.workspace()
        expected = ["agent-a", "agent-b", *[f"extra-{index}" for index in range(5)]]
        for agent in expected[2:]:
            self.sql("INSERT INTO actors(id,kind,name) VALUES (?,'agent',?)", (agent, agent))
            self.sql("INSERT INTO workspace_members VALUES ('w1',?)", (agent,))
        missing = ["agent-a", "missing", *expected[1:]]
        views = {
            "workspace_team_cards": {},
            "workspace_team_card_calendar": {"start_date": "2026-11-29", "time_zone": "UTC"},
            "workspace_team_card_outputs": {"time_zone": "UTC"},
        }
        self.sql("INSERT INTO actors(id,kind,name) VALUES ('other-team-agent','agent','Other Team agent')")
        self.private_workspace(["other-team-agent"])
        for view, options in views.items():
            with self.subTest(view=view):
                args = {"workspace_id": "w1", "actor_ids": missing, **options}
                refusal = self.store.view("owner", view, args)
                self.assertEqual(refusal["error"]["code"], "FORBIDDEN")
                for invalid in ("missing", "", "other-team-agent"):
                    shown = self.store.view("owner", view, dict(args, actor_ids=["agent-a", invalid, *expected[1:]],
                                                               allow_missing=True))
                    self.assertEqual([row["actor_id"] for row in shown["items"]], expected)
                private = self.store.view("owner", view, dict(args, workspace_id="hidden-outcome", allow_missing=True))
                self.assertEqual(private["error"]["code"], "FORBIDDEN")

    def test_only_open_outcome_organisers_get_the_add_affordance(self):
        self.workspace()
        args = {"workspace_id": "w1"}
        for actor, allowed in (("owner", True), ("agent-a", True), ("agent-b", False)):
            view = self.store.view(actor, "workspace_team", args)
            self.assertEqual(view["may_add_members"], allowed)
            self.assertEqual(view["workspace_revision"], 1)
        self.committed(self.command("outcome.end_set", {"state": "archived"}, args, {"workspace_revision": 1}))
        self.assertFalse(self.store.view("owner", "workspace_team", args)["may_add_members"])

    def end_hosted_seat(self, workspace, seat):
        ending = self.committed(self.command("workspace.hosted_seat_end", {},
                                            {"workspace_id": workspace, "seat_request_id": seat["id"]},
                                            {"seat_revision": seat["version"]}))["seat"]
        with self.store.runner_guard("fixture-host") as guard:
            token = self.store.acquire_runner(guard)["runner_token"]
            answer = self.store.hosted_seat_retire(guard, token, seat["id"], ending["version"], None)
        self.assertTrue(answer["retired"], answer)
        return answer["seat"]

    def test_ended_seat_cannot_gain_membership_but_can_leave_its_original_team(self):
        self.workspace()
        other = {"workspace_id": "elsewhere"}
        self.committed(self.command("workspace.create", {"id": "elsewhere", "title": "Elsewhere"}))
        added = self.committed(self.command("workspace.hosted_seat_add", {"name": "Hosted visitor", "role": "Read work."},
                                            {"workspace_id": "w1"}, {"workspace_revision": 1}))
        member = added["agent"]["id"]
        roster = {"workspace_id": "w1", "directory_count": True}
        active = self.store.view("owner", "workspace_team", roster)["directory_agents"]
        directory = self.store.view("owner", "actors", {"kind": "agent", "with_runtime": True})["items"]
        kinds = {row["id"]: row["runtime"] for row in directory}
        self.assertEqual(kinds[member], "hosted")
        self.assertEqual(kinds["agent-a"], "mac")
        self.assertNotIn("runtime", self.store.view("owner", "actors", {"kind": "agent"})["items"][0])
        self.assertEqual(self.end_hosted_seat("w1", added["seat"])["state"], "ended")
        self.assertEqual(self.store.view("owner", "workspace_team", roster)["directory_agents"], active - 1)
        self.assertEqual(self.sql("SELECT enabled FROM actors WHERE id=?", (member,)), [(1,)])

        refused = self.command("workspace.member_set", {"actor_id": member, "present": True},
                               other, {"workspace_revision": 1})
        self.assertEqual((refused["status"], refused.get("error", {}).get("code")),
                         ("rejected", "INVALID_RECIPIENT"), refused)
        outcome = self.store.view("owner", "workspace", other)["workspace"]
        self.assertEqual(outcome["version"], 1)
        self.assertEqual(self.sql("SELECT workspace_id FROM workspace_members WHERE actor_id=?", (member,)), [("w1",)])

        home = {"workspace_id": "w1"}
        version = self.store.view("owner", "workspace", home)["workspace"]["version"]
        same = self.command("workspace.member_set", {"actor_id": member, "present": True},
                            home, {"workspace_revision": version})
        self.assertEqual(self.committed(same)["version"], version)
        self.committed(self.command("workspace.member_set", {"actor_id": member, "present": False},
                                    home, {"workspace_revision": version}))
        self.assertEqual(self.sql("SELECT workspace_id FROM workspace_members WHERE actor_id=?", (member,)), [])

    def private_workspace(self, team=()):
        private = self.committed(self.command("workspace.create", {"id": "hidden-outcome", "title": "Hidden", "team": list(team)},
                                              actor="agent-a"))
        return private["conversation_id"]

    def test_last_write_ignores_refusal_untimed_whisper_and_unreadable_outcome(self):
        self.create_topic()
        self.assertIsNone(self.team()["agent-b"]["last_recorded_act"])
        visible = self.committed(self.timed_command(100, "message.post", {"body": "Visible work"}, "t1"))
        expected = {"recorded_ms": 100, "source": {"kind": "message", "id": visible["message_id"]}}
        self.assertEqual(self.team()["agent-a"]["last_recorded_act"], expected)
        asked = self.committed(self.timed_command(200, "message.post", {
            "body": "Between us", "whisper": True, "addressees": ["agent-a"]}, "t1", actor="owner"))
        self.committed(self.timed_command(300, "message.post", {
            "body": "Whisper answer", "whisper": True, "addressees": ["owner"], "reply_to": asked["message_id"],
            "reply_without_quote": "This concerns the whole synthetic message"}, "t1"))
        refused = self.timed_command(400, "workspace.create", {"id": "no", "title": "No", "team": ["missing"]})
        self.assertEqual((refused["status"], refused["recorded"]), ("rejected", True))
        private = self.private_workspace()
        hidden = self.committed(self.timed_command(500, "message.post", {"body": "Hidden work"}, private))
        self.assertEqual(self.team()["agent-a"]["last_recorded_act"], expected)
        self.assertNotIn(hidden["message_id"], json.dumps(self.team()))
        self.assertNotIn("hidden-outcome", json.dumps(self.team()))

        with patch("aim_next.delivery._now_ms", return_value=600):
            page = self.committed(self.command("memory.create", {
                "title": "Shared notes", "body": "Written", "attachments": [], "references": []},
                {"item_id": "page-a", "owner_scope": {"kind": "workspace", "id": "w1"}},
                {"item_revision": 0}, actor="agent-a"))
        self.assertEqual(self.team()["agent-a"]["last_recorded_act"],
                         {"recorded_ms": 600, "source": {"kind": "memory", "id": page["item_id"], "revision": 1}})

    def build_piece(self, topic):
        number = self.add("Index records", section="now", size="small")
        self.build_topic(topic)
        result = self.committed(self.command("pipeline.piece_start", {
            "numbers": [number], "topic_id": topic, "stage_id": "build"}, {"workspace_id": "w1"}))
        return result["piece_id"]

    def freeze_piece(self, piece, recorded_ms):
        version = self.sql("SELECT version FROM pipeline_pieces WHERE id=?", (piece,))[0][0]
        with patch("aim_next.delivery._now_ms", return_value=recorded_ms), \
                patch("aim_next.piece_freeze._now_ms", return_value=FUTURE):
            return self.committed(self.command("pipeline.freeze", {
                "base_commit": "a" * 40, "head_commit": "b" * 40, "files": ["aim_next/team.py"]},
                {"piece_id": piece}, {"piece_revision": version}, actor="agent-a"))

    def setup_frozen_piece(self):
        self.create_topic()
        self.committed(self.on())
        self.stages({"stage_id": "build", "name": "Build"})
        return self.build_piece("index-work")

    def test_freeze_names_the_piece_and_unchanged_freeze_does_not_count(self):
        piece = self.setup_frozen_piece()
        self.assertEqual(self.freeze_piece(piece, FUTURE)["piece_id"], piece)
        self.assertFalse(self.freeze_piece(piece, FUTURE + 1)["changed"])
        self.assertEqual(self.team()["agent-a"]["last_recorded_act"],
                         {"recorded_ms": FUTURE, "source": {"kind": "piece", "id": piece}})

    def test_legacy_freeze_requires_one_matching_durable_fact(self):
        first = self.setup_frozen_piece()
        second = self.build_piece("other-index-work")
        visible = self.committed(self.timed_command(FUTURE - 1, "message.post", {"body": "Visible work"}, "t1"))
        original = type(self.store)._command_pipeline_freeze

        def legacy(store, db, actor, envelope):
            result, affected = original(store, db, actor, envelope)
            result.pop("piece_id", None)
            return result, affected

        with patch.object(type(self.store), "_command_pipeline_freeze", legacy):
            self.freeze_piece(first, FUTURE)
            self.assertEqual(self.team()["agent-a"]["last_recorded_act"],
                             {"recorded_ms": FUTURE, "source": {"kind": "piece", "id": first}})
            self.freeze_piece(second, FUTURE + 1)
            self.assertEqual(self.team()["agent-a"]["last_recorded_act"],
                             {"recorded_ms": FUTURE - 1, "source": {"kind": "message", "id": visible["message_id"]}})

    def test_duplicate_check_report_is_not_a_new_write(self):
        self.workspace()
        workspace = {"workspace_id": "w1"}
        self.committed(self.command("target.propose", {"text": "All checks pass"}, workspace,
                                    {"target_revision": 0}, actor="owner"))
        args = {"run": {"started_at": 100, "finished_at": 200}, "readings": []}
        with patch("aim_next.delivery._now_ms", return_value=FUTURE):
            self.assertTrue(self.committed(self.command("check.report", args, workspace, actor="agent-a"))["recorded"])
        with patch("aim_next.delivery._now_ms", return_value=FUTURE + 1):
            self.assertFalse(self.committed(self.command("check.report", args, workspace, actor="agent-a"))["recorded"])
        self.assertEqual(self.team()["agent-a"]["last_recorded_act"],
                         {"recorded_ms": FUTURE, "source": {"kind": "workspace", "id": "w1"}})

    def test_existing_trial_with_a_new_baseline_records_activity_once(self):
        self.workspace()
        workspace = {"workspace_id": "w1"}
        self.committed(self.command("target.propose", {"text": "All checks pass"}, workspace,
                                    {"target_revision": 0}, actor="owner"))
        trial = {"commit_sha": "a" * 40, "started_at": 100, "finished_at": 200,
                 "trial_of": "b" * 40, "without": {"items": [1]}}
        baseline = {"commit_sha": "c" * 40, "started_at": 100, "finished_at": 200}

        def report(recorded_ms, run):
            with patch("aim_next.delivery._now_ms", return_value=recorded_ms):
                return self.committed(self.command("check.report", {"run": run, "readings": []},
                                                   workspace, actor="agent-a"))

        self.assertTrue(report(FUTURE, trial)["recorded"])
        old_trial_new_base = report(FUTURE + 1, dict(trial, base=baseline))
        self.assertFalse(old_trial_new_base["recorded"])
        self.assertEqual(self.sql("SELECT count(*) FROM check_runs WHERE base_for_commit=?", (trial["commit_sha"],)), [(1,)])
        expected = {"recorded_ms": FUTURE + 1, "source": {"kind": "workspace", "id": "w1"}}
        self.assertEqual(self.team()["agent-a"]["last_recorded_act"], expected)
        self.assertTrue(old_trial_new_base["base_recorded"])

        repeated = report(FUTURE + 2, dict(trial, base=baseline))
        self.assertFalse(repeated["recorded"])
        self.assertFalse(repeated["base_recorded"])
        self.assertEqual(self.team()["agent-a"]["last_recorded_act"], expected)

    def set_pin(self, actor, thread=THREAD, foreign=False):
        destination = {"kind": route_pins.HOSTED_KIND, "protocol_version": 1, "codex_home": str(self.path.parent.resolve()),
                       "thread_id": thread}
        binding = dict(self.pin, instance_id="test-instance", db_path=str(self.path.resolve()), actor_id=actor)
        if foreign:
            binding["authority_epoch"] = "foreign"
        self.sql("INSERT INTO metadata VALUES (?,?)",
                 (route_pins._key(binding), json.dumps({"v": 1, "binding": binding, "destination": destination})))

    def test_lifecycle_and_exact_pin_determine_kind(self):
        self.workspace()
        self.assertEqual(self.team()["owner"]["kind"], "person")
        self.set_pin("agent-a")
        self.set_pin("agent-b", foreign=True)
        self.assertEqual(self.team()["agent-a"]["kind"], "hosted")
        self.assertEqual(self.team()["agent-b"]["kind"], "mac")
        added = self.committed(self.command("workspace.hosted_seat_add", {"name": "New seat", "role": "Read work."},
                                            {"workspace_id": "w1"}, {"workspace_revision": 1}))
        member = added["agent"]["id"]
        self.assertEqual((self.team()[member]["kind"], self.team()[member]["seat_state"]), ("hosted", "pending"))
        self.sql("UPDATE hosted_seats SET end_state='ended',end_by='owner',end_ms=100,end_version=1 WHERE agent_id=?",
                 (member,))
        ended = self.team()[member]
        self.assertEqual((ended["kind"], ended["seat_state"], ended["now"]), ("hosted", "ended", None))
        self.assertNotIn(THREAD, json.dumps(self.team()))

    def hand(self, identity, topics, finished=None, captured=0, steered=None, handed_seq=None):
        self.sql("INSERT INTO wake_attempts(id,claim_token,runner_token,recipient_id,wake_generation,"
                 "captured_seq,handed_seq,started_ms,lease_until_ms) VALUES (?,?,?,'agent-a',1,?,?,40,70)",
                 (identity, identity, "runner", captured, handed_seq))
        self.sql("INSERT INTO hosted_turns(attempt_id,recipient_id,thread_id,turn_id,mode,client_id,"
                 "announced_seq,handed_ms,final_status,finished_ms) VALUES (?,'agent-a',?,?,?,?,0,50,?,?)",
                 (identity, THREAD, steered or identity, "steer" if steered else "start", identity,
                  "completed" if finished is not None else None, finished))
        for topic in topics:
            self.sql("INSERT INTO hosted_turn_topics VALUES (?,?)", (identity, topic))

    def test_current_thread_turns_require_reader_visible_provenance(self):
        self.create_topic()
        self.set_pin("agent-a")
        self.hand("old-turn", ["t1"], 60)
        self.hand("late-hand-after-clock-change", ["t1"], 58, steered="old-turn")
        self.assertEqual(self.team()["agent-a"]["now"], {"state": "idle", "since_ms": 60})
        self.hand("newer-turn", ["t1"], 55)
        self.assertEqual(self.team()["agent-a"]["now"], {"state": "idle", "since_ms": 55})
        private = self.private_workspace()
        self.hand("private-turn", [private])
        self.assertEqual(self.team()["agent-a"]["now"], {"state": "idle", "since_ms": 55})
        self.sql("DELETE FROM hosted_turn_topics WHERE attempt_id='private-turn'")
        self.sql("INSERT INTO hosted_turn_topics VALUES ('private-turn','t1')")
        self.assertEqual(self.team()["agent-a"]["now"], {"state": "working", "since_ms": 50})
        self.sql("DELETE FROM metadata WHERE key LIKE 'route_pin.v1:%'")
        self.set_pin("agent-a", thread="12345678-1234-4234-8234-000000000002")
        self.assertIsNone(self.team()["agent-a"]["now"])

    def test_hidden_refresh_in_a_mixed_hand_withholds_turn_status(self):
        self.create_topic()
        self.set_pin("agent-a")
        self.hand("idle-turn", ["t1"], 60)
        hidden = self.private_workspace(["agent-b"])
        posted = self.committed(self.timed_command(120, "message.post", {"body": "Hidden work"}, hidden))
        self.committed(self.command("message.refresh", {}, {"message_id": posted["message_id"]},
                                    {"message_revision": 1}, actor="agent-b"))
        seq, = self.sql("SELECT seq FROM deliveries WHERE recipient_id='agent-a' AND request_id IS NOT NULL")[0]
        self.hand("mixed-turn", ["t1"], captured=seq)
        self.assertEqual(self.team()["agent-a"]["now"], {"state": "idle", "since_ms": 60})

    def hidden_delivery(self):
        message = self.committed(self.timed_command(120, "message.post", {
            "body": "Private fixture delivery", "whisper": True, "addressees": ["agent-a"],
        }, "t1", actor="owner"))
        return self.sql("SELECT seq FROM deliveries WHERE message_id=? AND recipient_id='agent-a'",
                        (message["message_id"],))[0][0]

    def test_turn_delivery_range_keeps_its_existing_visibility_boundary(self):
        self.create_topic()
        self.set_pin("agent-a")
        self.hand("no-hidden-delivery", ["t1"], finished=60)
        self.assertEqual(self.team()["agent-a"]["now"], {"state": "idle", "since_ms": 60})

        hidden = self.hidden_delivery()
        for end, captured in ((70, hidden - 1), (80, hidden), (90, hidden + 1)):
            with self.subTest(captured=captured):
                self.hand(f"turn-ending-{end}", ["t1"], finished=end, captured=captured)
                self.assertEqual(self.team()["agent-a"]["now"], {"state": "idle", "since_ms": 70})
        self.hand("open-after-hidden-delivery", ["t1"], captured=hidden + 1, handed_seq=hidden)
        self.assertEqual(self.team()["agent-a"]["now"], {"state": "working", "since_ms": 50})

    def seed_legacy_turn_history(self):
        self.create_topic()
        self.set_pin("agent-a")
        self.hand("last-visible", ["t1"], finished=60)
        with sqlite3.connect(str(self.path)) as db:
            group, = db.execute("SELECT id FROM delivery_groups WHERE recipient_id='agent-a' "
                                "AND kind='subscription' AND topic_id='t1' AND active=1").fetchone()
            messages = [f"turn-history-{index}" for index in range(2500)]
            db.executemany("INSERT INTO messages(id,topic_id,author_id,body,attachments,quotes,addressees,operation_id) "
                           "VALUES (?,'t1','owner','Earlier visible message','[]','[]','[]',?)",
                           ((message, f"op-{message}") for message in messages))
            db.executemany("INSERT INTO deliveries(id,message_id,recipient_id,group_id,topic_id,state) "
                           "VALUES (?,?,'agent-a',?,'t1','acknowledged')",
                           ((f"d-{message}", message, group) for message in messages))
        hidden = self.hidden_delivery()
        for index in range(500):
            self.hand(f"legacy-{index}", ["t1"], finished=70 + index, captured=hidden)

    def test_last_visible_turn_does_not_rescan_deliveries_for_each_legacy_turn(self):
        self.seed_legacy_turn_history()
        connect = storage._connect
        ticks = 0

        def tick():
            nonlocal ticks
            ticks += 1
            return 0

        def measured_connect(*args, **kwargs):
            db, runtime = connect(*args, **kwargs)
            db.set_progress_handler(tick, 100)
            return db, runtime

        with patch.object(storage, "_connect", side_effect=measured_connect):
            now = self.team()["agent-a"]["now"]
        self.assertEqual(now, {"state": "idle", "since_ms": 60})
        self.assertGreater(ticks, 0)
        self.assertLess(ticks * 100, 600_000)

    def test_shared_cover_write_counts_but_unchanged_write_does_not(self):
        root = self.create_topic()
        args = {"nature": "Tracking", "stands": "Visible work is ready"}
        with patch("aim_next.delivery._now_ms", return_value=100):
            cover = self.committed(self.command("stack.cover", args, {"message_id": root["id"]},
                                               {"cover_revision": 0}, actor="agent-a"))
        expected = {"recorded_ms": 100, "source": root}
        self.assertEqual(self.team()["agent-a"]["last_recorded_act"], expected)
        with patch("aim_next.delivery._now_ms", return_value=200):
            result = self.committed(self.command("stack.cover", args, {"message_id": root["id"]},
                                                {"cover_revision": cover["cover_revision"]}, actor="agent-a"))
        self.assertFalse(result["changed"])
        self.assertEqual(self.team()["agent-a"]["last_recorded_act"], expected)

    def test_membership_admits_the_view_and_bounds_the_roster(self):
        self.workspace()
        self.committed(self.command("workspace.create", {"id": "other", "title": "Not shared"}, actor="agent-b"))
        denied = self.store.view("owner", "workspace_team", {"workspace_id": "other"})
        self.assertEqual(denied["error"]["code"], "FORBIDDEN")
        for position in range(126):
            identity = f"team-{position:03}"
            self.sql("INSERT INTO actors(id,kind,name) VALUES (?,'agent',?)", (identity, identity))
            self.sql("INSERT INTO workspace_members VALUES ('w1',?)", (identity,))
        rows = self.team()
        self.assertEqual(len(rows), 128)
        self.assertEqual(list(rows), sorted(rows))
