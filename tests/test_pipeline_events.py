from __future__ import annotations

import json
import sqlite3
from unittest.mock import patch

from aim_next.migrations import MigrationError, STEPS, migrate
from aim_next.operation_records import OPERATION_TIME_UP
from test_pipeline_steering import PipelineCase
from tests.historical_fixture import untimed_operation_fixture


class PipelineEventsCase(PipelineCase):
    def setUp(self):
        super().setUp()
        self.committed(self.on(ships_in_releases=True))
        self.stages({"stage_id": "build", "name": "Build"},
                    {"stage_id": "review", "name": "Review", "rounds": "together"},
                    {"stage_id": "wait", "name": "Wait"},
                    {"stage_id": "checks", "name": "Checks", "scope": "release"})
        self.build_topic("build-one")

    def read(self, *, actor="owner", **args):
        return self.store.view(actor, "pipeline_events", dict(workspace_id="w1", **args))

    def window(self, start=100, end=400, **args):
        return self.read(window={"from_ms": start, "until_ms": end}, **args)

    def start(self, *numbers, topic="build-one"):
        return self.committed(self.command("pipeline.piece_start", {
            "numbers": list(numbers), "topic_id": topic, "stage_id": "build", "size": "small",
        }, {"workspace_id": "w1"}))["piece_id"]

    def enter(self, piece, stage, outcome, round_number=1, actor="owner"):
        return self.committed(self.command("pipeline.stage_enter", {
            "stage_id": stage, "left_outcome": outcome, "round": round_number,
        }, {"piece_id": piece}, actor=actor))

    def test_event_and_tray_versions_cover_build_and_out_of_order_release_records(self):
        def trays(section):
            return self.store.view("owner", "pipeline", {"workspace_id": "w1", "section": section})

        def tray_versions(section):
            versions = trays(section)["relevant_versions"]
            return {key: versions[key] for key in ("pipeline", "pipeline_facts")}

        with patch("aim_next.pipeline._now_ms", return_value=100):
            number = self.add("Queued at the refresh", section="next")
        before = self.window()
        self.assertEqual(before["relevant_versions"], tray_versions("next"))
        with patch("aim_next.pipeline._now_ms", return_value=200):
            self.committed(self.move(number, section="now"))
            self.start(number)
            waiting = self.add("Shipped directly from Next", section="next")
            another = self.add("Shipped in an earlier release", section="next")
        current = self.read(cursor=before["cursor"])
        self.assertGreater(current["relevant_versions"]["pipeline"], before["relevant_versions"]["pipeline"])
        self.assertCountEqual([item["kind"] for item in current["items"]], ["filed", "filed", "build"])
        self.assertEqual(current["relevant_versions"], tray_versions("now"))

        for release, item in ((9, waiting), (2, another)):
            with patch("aim_next.store._now_ms", return_value=250):
                self.store.record_release({"release": release, "commit": str(release) * 40,
                                           "deployed_at": "2026-12-01T00:00:00+00:00", "items": [item], "source": "deploy"})
            shipped = self.read(cursor=current["cursor"])
            self.assertEqual(shipped["relevant_versions"]["pipeline"], current["relevant_versions"]["pipeline"])
            self.assertGreater(shipped["relevant_versions"]["pipeline_facts"], current["relevant_versions"]["pipeline_facts"])
            for section in ("now", "next", "later"):
                self.assertEqual(tray_versions(section), shipped["relevant_versions"])
            self.assertEqual([(item["kind"], item["release"]) for item in shipped["items"]], [("release", release)])
            current = shipped
        self.assertEqual(trays("next")["items"], [])

    def test_window_and_cursor_merge_placements_stage_rounds_and_release_members(self):
        with patch("aim_next.pipeline._now_ms", return_value=100):
            first = self.add("Earlier item", section="later")
            self.committed(self.move(first, section="next"))
            self.committed(self.move(first, section="now"))
            second = self.add("Second item", section="now")
            piece = self.start(first, second)
            self.enter(piece, "review", "passed")
        with patch("aim_next.pipeline._now_ms", return_value=200):
            self.enter(piece, "review", "sent back", 2)
            self.enter(piece, "wait", "approved")
        with patch("aim_next.store._now_ms", return_value=250):
            self.store.record_release({"release": 1, "commit": "a" * 40, "deployed_at": "2026-12-01T00:00:00+00:00",
                                       "items": [second, 99, first], "source": "deploy"})
        page = self.window(limit=1)
        items = list(page["items"])
        while page["has_more"]:
            page = self.read(cursor=page["cursor"], limit=1)
            self.assertEqual(len(page["items"]), 1)
            items.extend(page["items"])
        self.assertEqual([event["kind"] for event in items],
                         ["filed", "moved", "filed", "build", "review", "review", "wait", "release"])
        self.assertEqual([event["ms"] for event in items], [100, 100, 100, 100, 200, 200, 200, 250])
        self.assertEqual(len({event["id"] for event in items}), len(items))
        self.assertEqual([event["items"] for event in items], [
            [first], [first], [second], [first, second], [first, second], [first, second], [first, second], [second, first],
        ])
        self.assertEqual([(items[i]["outcome"], items[i]["round"]) for i in (4, 5)], [("held", 1), ("approved", 2)])
        self.assertEqual(items[-1]["release"], 1)
        self.assertEqual([event["kind"] for event in self.window(start=200, end=250)["items"]],
                         ["review", "review", "wait"])
        self.assertEqual(self.read(cursor=page["cursor"])["items"], [])

    def test_cursor_follows_new_records_including_an_old_review_entry_that_closes_later(self):
        with patch("aim_next.pipeline._now_ms", return_value=100):
            number = self.add("Review opens before the window", section="now")
            piece = self.start(number)
            self.enter(piece, "review", "passed")
        with patch("aim_next.pipeline._now_ms", return_value=150):
            first = self.add("Same millisecond")
            self.enter(piece, "wait", "approved")
        page = self.window(start=120, limit=2)
        self.assertEqual([(row["kind"], row["items"]) for row in page["items"]],
                         [("filed", [first]), ("review", [number])])
        with patch("aim_next.pipeline._now_ms", return_value=150):
            second = self.add("Also same millisecond")
        page = self.read(cursor=page["cursor"])
        self.assertEqual([(row["kind"], row["items"]) for row in page["items"]],
                         [("filed", [second]), ("wait", [number])])
        self.assertEqual(self.read(cursor=page["cursor"])["items"], [])

    def test_same_millisecond_drop_and_stage_transition_use_their_commit_order(self):
        self.build_topic("build-two")
        for drop_first, topic in ((True, "build-one"), (False, "build-two")):
            with self.subTest(drop_first=drop_first):
                with patch("aim_next.pipeline._now_ms", return_value=100):
                    stays = self.add("Stays underway", section="now")
                    drops = self.add("Drops from the piece", section="now")
                    piece = self.start(stays, drops, topic=topic)
                    self.enter(piece, "review", "passed")
                with patch("aim_next.pipeline._now_ms", return_value=200):
                    if drop_first:
                        self.committed(self.move(drops, section="dropped", underway_confirmed=True))
                    self.enter(piece, "wait", "approved", actor="agent-a")
                    before = self.window(start=200, end=201)
                    if not drop_first:
                        self.committed(self.move(drops, section="dropped", underway_confirmed=True))
                with patch("aim_next.pipeline._now_ms", return_value=201):
                    self.enter(piece, "build", "passed", actor="owner")
                    self.enter(piece, "review", "passed", actor="agent-a")
                events = [event for event in self.window(start=200, end=201)["items"] if event["piece_id"] == piece]
                expected = [stays] if drop_first else [stays, drops]
                self.assertEqual([(event["kind"], event["items"]) for event in events],
                                 [("review", expected), ("wait", expected)])
                self.assertEqual(events, [event for event in before["items"] if event["piece_id"] == piece])

    @patch("aim_next.delivery._now_ms", new=lambda: 150)
    def test_opt_in_writing_pages_without_repeating_a_dossier_or_exposing_a_whisper(self):
        with patch("aim_next.pipeline._now_ms", return_value=100):
            number = self.add("About the run")
        with patch("aim_next.conversation._now_ms", return_value=120):
            root = self.post("Public root", actor="owner", intent="tell", addressees=["agent-a"],
                             subjects=[{"kind": "item", "ref": number}])
        with patch("aim_next.conversation._now_ms", return_value=150):
            secret = self.post("Private passage", actor="owner", whisper=True, addressees=["agent-a"], reply_to=root)
            first = self.post("Public first reply", actor="owner", reply_to=root)
            self.post("Another public reply", actor="owner", reply_to=root)
        self.committed(self.command("workspace.create", {"id": "w2", "title": "Separate outcome", "team": []}))
        self.committed(self.memory("separate-page", actor="owner", scope={"kind": "workspace", "id": "w2"}))
        self.committed(self.memory("workspace-page", scope={"kind": "workspace", "id": "w1"}))
        self.committed(self.memory("topic-page"))
        self.committed(self.memory("deleted-page"))
        self.committed(self.command("memory.delete", {"deleted": True}, {"item_id": "deleted-page"},
                                    {"item_revision": 1}, actor="agent-a"))

        page = self.window(actor="agent-b", include_writing=True, limit=1)
        self.assertNotIn("error", page, page)
        rows = list(page["items"])
        while page["has_more"]:
            page = self.read(actor="agent-b", cursor=page["cursor"], limit=1)
            self.assertEqual(len(page["items"]), 1)
            rows.extend(page["items"])
        self.assertEqual([row["kind"] for row in rows], [
            "filed", "message", "message", "dossier", "message", "page", "page",
        ])
        self.assertEqual(len(set(row["id"] for row in rows)), len(rows))
        self.assertEqual((rows[1]["message_id"], rows[1]["by"], rows[1]["addressees"], rows[1]["items"]),
                         (root, "owner", ["agent-a"], [number]))
        self.assertEqual((rows[3]["root_id"], rows[3]["message_id"], rows[3]["ms"]), (root, first, 150))
        self.assertEqual([(row["item_id"], row["ms"]) for row in rows[-2:]],
                         [("workspace-page", None), ("topic-page", None)])
        self.assertNotIn(secret, str(rows))
        self.assertNotIn("Public root", str(rows))
        self.assertNotIn("separate-page", str(self.window(include_writing=True)))
        owner = self.window(include_writing=True)
        self.assertIn(secret, [row.get("message_id") for row in owner["items"] if row["kind"] == "message"])
        self.assertEqual([row["message_id"] for row in owner["items"] if row["kind"] == "dossier"], [first])

        self.committed(self.memory("second-poll"))
        latest = self.read(actor="agent-b", cursor=page["cursor"], limit=1)
        self.assertEqual([row["item_id"] for row in latest["items"]], ["second-poll"])
        legacy = self.window(actor="agent-b")
        self.assertEqual([row["kind"] for row in legacy["items"]], ["filed"])
        self.assertEqual(self.read(actor="agent-b", cursor=legacy["cursor"], include_writing=True)["error"]["code"],
                         "INVALID_ARGUMENT")
        self.assertEqual(self.read(cursor=latest["cursor"])["error"]["code"], "RESYNC_REQUIRED")
        self.assertEqual(self.window(include_writing=1)["error"]["code"], "INVALID_ARGUMENT")
        last = (1 << 63) - 1
        end = dict(latest["cursor"], after=[[last, 0], [last, 1], [last, 0], [last, 1], [last, 0]])
        self.assertEqual(self.read(actor="agent-b", cursor=end)["items"], [])

    def record_tool_turn(self, seat, finished, *hands, kinds=None):
        thread = f"hosted-{seat}"
        kinds = {"shell": 3, "theseus": 1} if kinds is None else kinds
        activity = json.dumps({"thread_id": thread, "status": "completed", "finished_ms": finished})
        with sqlite3.connect(str(self.path)) as db:
            db.execute("INSERT OR REPLACE INTO metadata VALUES (?,?)", ("hosted_activity.v1:" + seat, activity))
            for index, (topics, through, after) in enumerate(hands):
                attempt = f"{seat}-{finished}-{index}"
                tally = None if index else json.dumps({
                    "kinds": kinds, "theseus_verbs": {"reply": 1},
                })
                db.execute("INSERT INTO wake_attempts(id,claim_token,runner_token,recipient_id,wake_generation,"
                           "captured_seq,started_ms,lease_until_ms,handed_seq) VALUES (?,?,?,?,1,?,40,70,?)",
                           (attempt, attempt, "runner", seat, through, after))
                db.execute(
                    "INSERT INTO hosted_turns(attempt_id,recipient_id,thread_id,turn_id,mode,client_id,"
                    "announced_seq,handed_ms,final_status,finished_ms,tool_usage) VALUES (?,?,?,?,?,?,?,50,'completed',?,?)",
                    (attempt, seat, thread, str(finished), "steer" if index else "start", attempt, through, finished, tally),
                )
                db.executemany("INSERT INTO hosted_turn_topics VALUES (?,?)", [(attempt, topic) for topic in topics])

    def tool_turns(self, actor="owner"):
        return self.window(actor=actor, include_tool_usage=True)["tool_turns"]

    def test_scoped_tool_snapshot_uses_only_the_last_finished_turn_tally(self):
        self.record_tool_turn("agent-a", 70, (["t1"], 1, None))
        self.record_tool_turn("agent-a", 90, (["t1"], 1, None), (["build-one"], 2, 1))
        self.record_tool_turn("outsider", 90, (["t1"], 1, None))
        result = self.window(include_tool_usage=True)
        turn, = result["tool_turns"]
        self.assertEqual(turn, {"id": turn["id"], "by": "agent-a", "ms": 90, "kinds": {"shell": 3, "theseus": 1}})
        self.assertEqual(self.read(cursor=result["cursor"], include_tool_usage=True)["tool_turns"], [turn])
        self.assertNotIn("tool_turns", self.window())
        self.assertEqual(self.window(include_tool_usage=1)["error"]["code"], "INVALID_ARGUMENT")

    def test_tool_tally_withholds_work_for_a_shared_seat_in_another_outcome(self):
        self.committed(self.command("workspace.create", {
            "id": "w2", "title": "Other outcome", "team": ["agent-a"],
        }, actor="other-reader"))
        with sqlite3.connect(str(self.path)) as db:
            db.execute("INSERT INTO topics(id,workspace_id,title,creator_id,version) VALUES ('t2','w2','Other','other-reader',1)")
        self.assertEqual(self.store.view("owner", "topic", {"topic_id": "t2"})["error"]["code"], "FORBIDDEN")
        self.record_tool_turn("agent-a", 70, (["t1"], 1, None))
        before = self.window(include_tool_usage=True)
        self.assertEqual([turn["ms"] for turn in before["tool_turns"]], [70])

        self.record_tool_turn("agent-a", 75, (["t2"], 1, None))
        page = self.read(cursor=before["cursor"], include_tool_usage=True)
        self.assertEqual(page["tool_turns"], before["tool_turns"])
        self.record_tool_turn("agent-a", 80, (["t1"], 1, None), (["t2"], 2, 1))
        self.assertEqual(self.tool_turns(), before["tool_turns"])
        self.record_tool_turn("agent-a", 85, (["t1"], 1, None), ([], 2, 1))
        self.assertEqual(self.tool_turns(), before["tool_turns"])
        self.record_tool_turn("agent-a", 100, (["t1"], 1, None), kinds={"read": 3})
        before_clock_change, = self.tool_turns()
        self.assertEqual((before_clock_change["ms"], before_clock_change["kinds"]), (100, {"read": 3}))
        self.record_tool_turn("agent-a", 90, (["t1"], 1, None), kinds={"shell": 7})
        after_clock_change, = self.tool_turns()
        self.assertNotEqual(after_clock_change["id"], before_clock_change["id"])
        self.assertEqual((after_clock_change["ms"], after_clock_change["kinds"]), (90, {"shell": 7}))

    def test_tool_tally_withholds_a_hand_with_a_whisper_hidden_from_the_reader(self):
        self.record_tool_turn("agent-a", 70, (["t1"], 1, None))
        before = self.tool_turns(actor="agent-b")
        self.assertEqual([turn["ms"] for turn in before], [70])
        hidden = self.post("Private fixture words", actor="owner", whisper=True, addressees=["agent-a"])
        seq, = self.sql("SELECT seq FROM deliveries WHERE message_id=? AND recipient_id='agent-a'", (hidden,))[0]
        self.record_tool_turn("agent-a", 90, (["t1"], seq, None))
        self.assertEqual(self.tool_turns(actor="agent-b"), before)
        self.assertEqual([turn["ms"] for turn in self.tool_turns()], [90])

    def test_command_time_migration_keeps_old_receipts_and_protects_new_times(self):
        before, after = next(step[:2] for step in STEPS if step[2] is OPERATION_TIME_UP)
        untimed_operation_fixture(self.path)
        migrate(self.path, "test-instance", self.binding, before)
        old_receipts = self.sql("SELECT * FROM operations ORDER BY rowid")
        self.assertTrue(old_receipts)
        migrate(self.path, "test-instance", self.binding, after)
        migrated_receipts = [(*receipt, None) for receipt in old_receipts]
        self.assertEqual(self.sql("SELECT * FROM operations ORDER BY rowid"), migrated_receipts)
        # Exercise the current runtime only after applying any later steps.
        migrate(self.path, "test-instance", self.binding)
        self.assertEqual(self.sql("SELECT * FROM operations ORDER BY rowid"), [(*receipt, None) for receipt in migrated_receipts])
        self.assertEqual(self.window(include_commands=True)["items"], [])

        with patch("aim_next.delivery._now_ms", return_value=200):
            self.add("Command after migration", section="next")
        self.assertEqual(self.sql("SELECT recorded_ms FROM operations WHERE recorded_ms IS NOT NULL"), [(200,)])
        with self.assertRaises(MigrationError) as occupied:
            migrate(self.path, "test-instance", self.binding, before)
        self.assertEqual(occupied.exception.code, "RECORDS_WOULD_BE_LOST")
        self.assertEqual(self.sql("SELECT recorded_ms FROM operations WHERE recorded_ms IS NOT NULL"), [(200,)])

    def test_command_cursor_keeps_same_time_records_and_seat_scope_through_retries(self):
        create = {"id": "other-work", "title": "Added by owner", "team": []}
        with patch("aim_next.delivery._now_ms", return_value=220):
            first = self.command("workspace.create", create, op="owner-private-operation")
            self.committed(first)
            self.committed(self.command("workspace.create", {**create, "id": "outside-work"},
                                        actor="other-reader"))
        page = self.window(start=220, end=221, include_commands=True, limit=1)
        self.assertFalse(page["has_more"])
        self.assertEqual([{key: row[key] for key in ("kind", "by", "command_kind", "ms", "items")}
                          for row in page["items"]], [{
            "kind": "command", "by": "owner", "command_kind": "workspace.create", "ms": 220, "items": [],
        }])
        self.assertNotIn("owner-private-operation", str(page))
        self.assertNotIn("Added by owner", str(page))
        self.assertEqual(self.window(start=220, end=221)["items"], [])

        with patch("aim_next.delivery._now_ms", return_value=221):
            self.assertEqual(self.command("workspace.create", create, op="owner-private-operation"), first)
        self.assertEqual(self.sql("SELECT recorded_ms FROM operations WHERE id='owner-private-operation'"), [(220,)])
        before = self.sql("SELECT count(*) FROM operations")
        self.store.view("agent-a", "topic", {"topic_id": "t1"})
        self.store.view("agent-a", "deliveries", {})
        self.assertEqual(self.read(cursor=page["cursor"])["items"], [])
        self.assertEqual(self.sql("SELECT count(*) FROM operations"), before)

        with patch("aim_next.delivery._now_ms", return_value=220):
            self.committed(self.memory("later-at-the-same-time", actor="agent-a"))
            rejected = self.command("arbitrary confidential words", actor="agent-a")
            self.rejected(rejected, "UNKNOWN_COMMAND")
            self.assertTrue(rejected["recorded"])
        next_page = self.read(cursor=page["cursor"], limit=1)
        self.assertTrue(next_page["has_more"])
        self.assertEqual([(row["by"], row["command_kind"]) for row in next_page["items"]],
                         [("agent-a", "memory.create")])
        last = self.read(cursor=next_page["cursor"], limit=1)
        self.assertFalse(last["has_more"])
        self.assertEqual([row["command_kind"] for row in last["items"]], ["unknown"])
        self.assertNotIn("arbitrary confidential words", str(last))
        self.assertEqual(self.read(cursor=last["cursor"])["items"], [])
        self.assertEqual(self.read(cursor=last["cursor"], include_commands=False)["error"]["code"], "INVALID_ARGUMENT")
        self.assertEqual(self.window(actor="outsider", include_commands=True)["error"]["code"], "FORBIDDEN")
        self.assertEqual(self.window(include_commands=1)["error"]["code"], "INVALID_ARGUMENT")

    def test_command_cursor_keeps_late_inserts_after_the_clock_moves_backward(self):
        with patch("aim_next.delivery._now_ms", return_value=200):
            self.committed(self.memory("before-clock-change", actor="agent-a"))
        first = self.window(start=100, end=300, include_commands=True, limit=1)
        self.assertEqual([row["ms"] for row in first["items"]], [200])
        self.assertFalse(first["has_more"])

        with patch("aim_next.delivery._now_ms", return_value=190):
            self.committed(self.memory("after-clock-change", actor="agent-a"))
        resumed = self.read(cursor=first["cursor"], limit=1)
        self.assertEqual([row["ms"] for row in resumed["items"]], [190])
        self.assertFalse(resumed["has_more"])
        self.assertEqual(self.read(cursor=resumed["cursor"])["items"], [])
        self.assertEqual(self.window(start=100, end=300, include_commands=True)["items"],
                         first["items"] + resumed["items"])

    def test_commands_and_writing_can_share_a_cursor(self):
        with patch("aim_next.delivery._now_ms", return_value=220):
            with patch("aim_next.conversation._now_ms", return_value=220):
                message = self.post("Event fixture", actor="owner")
        page = self.window(start=220, end=221, include_commands=True, include_writing=True, limit=1)
        self.assertEqual([(row["kind"], row["message_id"]) for row in page["items"]], [("message", message)])
        self.assertTrue(page["has_more"])
        next_page = self.read(cursor=page["cursor"], limit=1)
        self.assertEqual([(row["kind"], row["command_kind"], row["ms"]) for row in next_page["items"]],
                         [("command", "message.post", 220)])
        self.assertFalse(next_page["has_more"])

    def test_cursor_opens_the_canonical_dossier_for_a_reply_to_a_joined_root(self):
        with patch("aim_next.pipeline._now_ms", return_value=100):
            number = self.add("Canonical dossier subject")
        with patch("aim_next.conversation._now_ms", return_value=120):
            joined = self.post("The earlier root", actor="owner")
            root = self.post("The destination root", actor="owner",
                             subjects=[{"kind": "item", "ref": number}])
        self.committed(self.command("stack.join", {"into": root}, {"message_id": joined}, {"join_revision": 0}))
        with patch("aim_next.conversation._now_ms", return_value=135):
            whisper = self.post("A whisper in this dossier", actor="owner", reply_to=joined,
                                whisper=True, addressees=["agent-a"])
        page = self.window(start=130, include_writing=True, limit=1)
        self.assertEqual([(row["kind"], row["message_id"]) for row in page["items"]], [("message", whisper)])
        self.assertFalse(page["has_more"])

        with patch("aim_next.conversation._now_ms", return_value=140):
            first = self.post("First public reply to the joined root", actor="owner", reply_to=joined)
            later = [
                self.post("Later public reply to the destination", actor="owner", reply_to=root)
                for _ in range(3)
            ]
        page = self.read(cursor=page["cursor"], limit=1)
        self.assertEqual([(row["kind"], row["message_id"]) for row in page["items"]], [("message", first)])
        self.assertTrue(page["has_more"])
        page = self.read(cursor=page["cursor"], limit=1)
        self.assertEqual(page["items"], [{
            "id": "dossier:" + root, "kind": "dossier", "by": "owner", "topic_id": "t1",
            "message_id": first, "root_id": root, "ms": 140, "items": [number],
        }])
        self.assertTrue(page["has_more"])
        for index, reply in enumerate(later):
            page = self.read(cursor=page["cursor"], limit=1)
            self.assertEqual([(row["kind"], row["message_id"]) for row in page["items"]], [("message", reply)])
            self.assertEqual(page["has_more"], index < len(later) - 1)
        self.assertEqual(self.read(cursor=page["cursor"], limit=1)["items"], [])

    def test_visibility_scope_and_input_bounds(self):
        source = self.post("Private fixture passage", actor="owner", whisper=True, addressees=["agent-b"])
        with patch("aim_next.pipeline._now_ms", return_value=100):
            self.add("Visible to this outcome", sources=[{"message_id": source}])
        page = self.window(actor="agent-a")
        self.assertEqual(len(page["items"]), 1)
        self.assertNotIn(source, str(page))
        self.assertNotIn("Private fixture passage", str(page))
        self.assertEqual(self.window(actor="outsider")["error"]["code"], "FORBIDDEN")
        self.assertEqual(self.read(cursor=page["cursor"])["error"]["code"], "RESYNC_REQUIRED")
        self.assertEqual(self.window(start=True)["error"]["code"], "INVALID_ARGUMENT")
        self.assertEqual(self.window(start=200, end=200)["error"]["code"], "INVALID_ARGUMENT")
        self.assertEqual(self.window(end=500_000_000)["error"]["code"], "INVALID_ARGUMENT")
        self.assertEqual(self.window(limit=101)["error"]["code"], "INVALID_ARGUMENT")
        self.assertEqual(self.read(actor="agent-a", cursor=dict(page["cursor"], after=[[100, 9], [0, 0], [0, 0]]))["error"]["code"],
                         "INVALID_ARGUMENT")
