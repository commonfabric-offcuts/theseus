from __future__ import annotations

import json
import unittest
from contextlib import closing
from unittest.mock import patch

from aim_next import outcome_asks, store as storage

import test_build_topics as build_fixture
import test_pipeline_steering as pipeline_fixture
import test_workspace_team_278 as fixture


class TeamHoldsCase(unittest.TestCase):
    setUp = fixture.TeamCase.setUp
    command = fixture.TeamCase.command
    sql = fixture.TeamCase.sql
    workspace = fixture.TeamCase.workspace
    create_topic = fixture.TeamCase.create_topic
    save_draft = fixture.TeamCase.save_draft
    prepare = fixture.TeamCase.prepare
    team = fixture.TeamCase.team
    committed = fixture.TeamCase.committed
    private_workspace = fixture.TeamCase.private_workspace
    set_pin = fixture.TeamCase.set_pin
    hand = fixture.TeamCase.hand
    topic = build_fixture.BuildTopicsCase.topic
    on = pipeline_fixture.PipelineCase.on
    add = pipeline_fixture.PipelineCase.add
    stages = pipeline_fixture.PipelineCase.stages

    def member(self, identity="agent-a", viewer="owner"):
        return self.team(viewer)[identity]

    def pending(self, actor="agent-a"):
        return self.store.view(actor, "deliveries", {})["items"]

    def post(self, text, *, ms=100, actor="owner", topic="t1", **fields):
        with patch("aim_next.conversation._now_ms", return_value=ms):
            return self.committed(self.command("message.post", {"body": text, **fields},
                                                {"topic_id": topic}, actor=actor))["message_id"]

    def links(self, category, member="agent-a", viewer="owner", **args):
        entry = self.member(member, viewer)["holds"][category]
        answer = self.store.view(viewer, entry["view"], dict(entry["args"], **args))
        self.assertIn("items", answer, answer)
        return answer

    def test_deliveries_and_asks_exclude_whispers_and_private_outcomes_in_count_and_links(self):
        self.create_topic()
        for delivery in self.pending():
            self.committed(self.command("delivery.ack", target={"delivery_id": delivery["id"]}, actor="agent-a"))
        one = self.post("Please check date", ms=100, intent="ask", addressees=["agent-a"])
        two = self.post("Please check spelling", ms=150, intent="ask", addressees=["agent-a"])
        whisper = self.post("Private", ms=50, whisper=True, addressees=["agent-a"])
        hidden_topic = self.private_workspace(["agent-b"])
        hidden = self.post("Only our outcome can see this", ms=30, intent="ask", addressees=["agent-a"],
                           actor="agent-b", topic=hidden_topic)

        with patch("aim_next.team._now_ms", return_value=200):
            holds = self.member()["holds"]
        self.assertEqual((holds["deliveries"]["count"], holds["deliveries"]["oldest_ms"],
                          holds["deliveries"]["oldest_age_ms"]), (2, 100, 100))
        self.assertEqual(holds["asks"]["count"], 2)
        for category in ("deliveries", "asks"):
            first = self.links(category, limit=1)
            second = self.links(category, limit=1, cursor=first["next_cursor"])
            self.assertEqual([row["message_id"] for row in first["items"] + second["items"]], [one, two])
            self.assertIsNone(second["next_cursor"])
        self.assertNotIn(whisper, json.dumps(self.links("deliveries")))
        self.assertNotIn(hidden, json.dumps(self.links("asks")))

        self.committed(self.command("message.post", {"body": "Checked", "intent": "tell", "addressees": ["owner"],
            "reply_to": one, "reply_without_quote": "This answers the whole synthetic check"}, {"topic_id": "t1"}, actor="agent-a"))
        self.assertEqual(self.member()["holds"]["asks"]["count"], 1)
        self.assertEqual([row["message_id"] for row in self.links("asks")["items"]], [two])

    def test_team_batches_record_asks_per_read_and_ignores_entries_without_asks(self):
        self.create_topic()
        for text in ("Check the date", "Check the title", "Check the link"):
            self.post(text, intent="ask", addressees=["agent-a"])

        statements = []
        connect = storage._connect

        def traced_connect(*args, **kwargs):
            db, settings = connect(*args, **kwargs)
            db.set_trace_callback(statements.append)
            return db, settings

        def read():
            statements.clear()
            result = self.store.view("owner", "workspace_team", {"workspace_id": "w1"})
            receipts = [sql for sql in statements
                        if sql.startswith("SELECT 1 FROM outcome_target_revisions WHERE workspace_id=")]
            batches = [sql for sql in statements
                       if sql.startswith(("SELECT ask_message_id FROM pipeline_stage_entries",
                                          "SELECT ask_message_id FROM outcome_target_revisions"))]
            return result, len(batches), len(receipts)

        with patch.object(storage, "_connect", traced_connect), patch("aim_next.team._now_ms", return_value=200):
            first, batches, lookups = read()
            second = read()
            self.assertEqual((batches, lookups), (2, 0))
            self.assertEqual(second, (first, 2, 0))
            member = next(row for row in first["items"] if row["actor_id"] == "agent-a")
            self.assertEqual(member["holds"]["asks"]["count"], 3)

            # An entry without an Ask takes no space even with a zero receipt limit.
            self.committed(self.on())
            self.stages({"stage_id": "build", "name": "Build"})
            self.topic("builder-topic")
            number = self.add("A piece with an entry", section="now")
            self.committed(self.command("pipeline.piece_start",
                {"numbers": [number], "topic_id": "builder-topic", "stage_id": "build", "size": "small"},
                {"workspace_id": "w1"}, actor="agent-a"))
            expected = read()[0]
            with patch("aim_next.outcome_asks._RECORD_STAGE_LIMIT", 0):
                self.assertEqual(read(), (expected, 2, 0))

    def test_only_ask_rows_count_toward_each_limit_and_overflow_keeps_exact_answers(self):
        self.create_topic()
        self.committed(self.on())
        asks = [self.post(text, intent="ask", addressees=["agent-a"]) for text in
                ("Open stage", "Past stage", "Proposed target", "Past target", "Ordinary question")]
        with closing(storage._connect(self.path, write=True)[0]) as db, db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("INSERT INTO pipeline_pieces VALUES ('p','w1','piece','t1',NULL,NULL,1)")
            # One open Ask and one at the far end of the settled history range.
            db.execute(
                "WITH RECURSIVE h(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM h WHERE n<8194) "
                "INSERT INTO pipeline_stage_entries(piece_id,workspace_id,stage_id,round,entered_ms,entered_by,"
                "ask_message_id,left_ms,left_outcome) "
                "SELECT 'p','w1','build',n,n,'owner',CASE n WHEN 8194 THEN ? WHEN 1 THEN ? END,"
                "CASE WHEN n<8194 THEN n+1 END,CASE WHEN n<8194 THEN 'passed' END FROM h", asks[:2])
            db.execute("INSERT OR IGNORE INTO outcome_targets(workspace_id,version) VALUES ('w1',1)")
            db.execute(
                "WITH RECURSIVE h(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM h WHERE n<1026) "
                "INSERT INTO outcome_target_revisions(workspace_id,revision,text,proposed_by,proposed_ms,"
                "ask_message_id,outcome) SELECT 'w1',n,'Target','owner',n,"
                "CASE n WHEN 1026 THEN ? WHEN 1025 THEN ? END,CASE WHEN n<1026 THEN 'accepted' END FROM h",
                asks[2:4])

            def answers():
                return [outcome_asks.record_ask(db, mid, "w1", "t1") for mid in asks]

            expected = answers()  # Unbatched, one exact lookup per Ask.
            self.assertEqual(expected, [True, True, True, True, False])
            for stages, targets, lookups in ((8192, 1024, 0), (2, 2, 0), (1, 2, 5), (2, 1, 5)):
                with self.subTest(stages=stages, targets=targets), patch.multiple(
                        outcome_asks, _RECORD_STAGE_LIMIT=stages, _RECORD_TARGET_LIMIT=targets):
                    statements = []
                    db.set_trace_callback(statements.append)
                    with outcome_asks.record_asks_read(db):
                        self.assertEqual(answers(), expected)
                    db.set_trace_callback(None)
                    self.assertEqual(sum(sql.startswith("SELECT ask_message_id FROM ") for sql in statements), 2)
                    self.assertEqual(sum(sql.startswith("SELECT 1 FROM outcome_target_revisions ")
                                         for sql in statements), lookups)

    def clear_inbox(self):
        self.create_topic()
        for delivery in self.pending():
            self.committed(self.command("delivery.ack", target={"delivery_id": delivery["id"]}, actor="agent-a"))

    def test_public_refresh_delivery_links_to_its_source_and_becomes_stale_after_the_turn(self):
        self.clear_inbox()
        self.set_pin("agent-a")
        source = self.post("Written by the teammate", actor="agent-a", ms=50)
        with patch("aim_next.cover_refresh._now_ms", return_value=150):
            self.committed(self.command("message.refresh", {}, {"message_id": source}, {"message_revision": 1}))
        summary = self.member()["holds"]["deliveries"]
        self.assertEqual((summary["count"], summary["oldest_ms"]), (1, 150))
        link, = self.links("deliveries")["items"]
        self.assertEqual((link["message_id"], link["topic_id"], link["recorded_ms"]), (source, "t1", 150))
        self.assertNotIn("delivery_id", link)
        self.assertFalse(self.member()["stale"])

        self.complete_hosted_turn_without_an_act()

        self.assertEqual(self.sql(
            "SELECT t.topic_id FROM hosted_turn_topics t JOIN hosted_turns h ON h.attempt_id=t.attempt_id "
            "WHERE h.thread_id=? AND h.turn_id='fixture-turn'", (fixture.THREAD,)), [("t1",)])
        self.assertEqual(self.member()["holds"]["deliveries"]["count"], 1)
        self.assertTrue(self.member()["stale"])

    def test_private_only_wake_does_not_count_an_older_visible_delivery(self):
        self.clear_inbox()
        visible = self.post("Visible work from a previous wake", ms=50, intent="tell", addressees=["agent-a"])
        whisper = self.post("Private new work", ms=75, whisper=True, addressees=["agent-a"])
        after, = self.sql("SELECT seq FROM deliveries WHERE message_id=?", (visible,))[0]
        through, = self.sql("SELECT seq FROM deliveries WHERE message_id=?", (whisper,))[0]
        self.sql("UPDATE runner_state SET runner_token='fixture-runner' WHERE id=1")
        self.sql("INSERT INTO wake_attempts(id,claim_token,runner_token,recipient_id,wake_generation,"
                 "captured_seq,started_ms,lease_until_ms,handed_seq) "
                 "VALUES ('private','private','fixture-runner','agent-a',1,?,80,180,?)", (through, after))
        self.sql("INSERT INTO wake_results VALUES ('private','accepted',100)")
        self.sql("INSERT INTO wake_facts(recipient_id,unanswered_wakes,unanswered_since_ms) VALUES ('agent-a',1,80) "
                 "ON CONFLICT(recipient_id) DO UPDATE SET unanswered_wakes=1,unanswered_since_ms=80")
        self.assertEqual(self.member()["holds"]["deliveries"]["count"], 1)
        self.assertFalse(self.member()["stale"])

    def test_a_real_accepted_wake_becomes_stale_until_the_agent_acts(self):
        self.clear_inbox()
        self.post("Visible queue work", intent="tell", addressees=["agent-a"])
        with self.store.runner_guard("fixture") as guard:
            runner = self.store.acquire_runner(guard)["runner_token"]
            claim, = self.store.claim_wakes(guard, runner, ["agent-a"])["claims"]
            result = self.store.finish_wake(guard, runner, claim["claim_token"], "accepted")
            self.assertEqual(result["status"], "settled")
            self.assertTrue(self.member()["stale"])
        self.committed(self.command("message.post", {"body": "Acted"}, {"topic_id": "t1"}, actor="agent-a"))
        self.assertFalse(self.member()["stale"])

    def complete_hosted_turn_without_an_act(self):
        with self.store.runner_guard("fixture") as guard:
            runner = self.store.acquire_runner(guard)["runner_token"]
            claim, = self.store.claim_wakes(guard, runner, ["agent-a"])["claims"]
            client = "theseus:" + claim["attempt_id"]
            hand = {"thread_id": fixture.THREAD, "turn_id": "fixture-turn", "client_id": client,
                    "mode": "start", "announced_seq": claim["captured_seq"]}
            result = self.store.finish_wake(guard, runner, claim["claim_token"], "handed", turn=hand)
            self.assertEqual(result["status"], "settled")
            self.store.hosted_turn_seen(guard, runner, client)
            self.assertFalse(self.member()["stale"])
            ended = self.store.end_hosted_turn(guard, runner, fixture.THREAD, "fixture-turn", "completed")
            self.assertEqual(ended["status"], "ended")

    def test_a_completed_hosted_wake_without_an_act_is_stale(self):
        self.clear_inbox()
        self.set_pin("agent-a")
        self.post("Visible hosted work", intent="tell", addressees=["agent-a"])
        self.complete_hosted_turn_without_an_act()
        self.assertTrue(self.member()["stale"])
        self.committed(self.command("message.post", {"body": "Acted"}, {"topic_id": "t1"}, actor="agent-a"))
        self.assertFalse(self.member()["stale"])

    def test_delivery_released_from_edit_was_not_named_by_the_earlier_private_wake(self):
        self.clear_inbox()
        visible = self.post("Visible work to edit", ms=50, intent="tell", addressees=["agent-a"])
        self.committed(self.command("message.edit_open", {"holder": "fixture"}, {"message_id": visible}))
        self.post("Private work", ms=70, whisper=True, addressees=["agent-a"])
        with self.store.runner_guard("fixture") as guard:
            runner = self.store.acquire_runner(guard)["runner_token"]
            claim, = self.store.claim_wakes(guard, runner, ["agent-a"])["claims"]
            result = self.store.finish_wake(guard, runner, claim["claim_token"], "accepted")
            self.assertEqual(result["pending_count"], 1)
            self.assertFalse(self.member()["stale"])
            closed = self.committed(self.command("message.edit_close", {"holder": "fixture"}, {"message_id": visible}))
            self.assertTrue(closed["closed"])
            self.assertEqual(self.member()["holds"]["deliveries"]["count"], 1)
            self.assertFalse(self.member()["stale"])

    def test_build_holds_follow_the_open_stage_and_teams_and_prompt_respect_viewer(self):
        self.workspace()
        self.committed(self.on())
        self.stages({"stage_id": "build", "name": "Build"}, {"stage_id": "review", "name": "Review"})
        self.topic("builder-topic")
        number = self.add("Example work", section="now")
        piece = self.committed(self.command("pipeline.piece_start",
            {"numbers": [number], "topic_id": "builder-topic", "stage_id": "build", "size": "small"},
            {"workspace_id": "w1"}, actor="agent-a"))["piece_id"]
        self.assertEqual(self.member()["holds"]["pieces"]["count"], 1)
        self.assertEqual(self.links("pieces")["items"][0]["piece_id"], piece)
        self.set_pin("agent-a")
        self.topic("other-work")
        self.hand("working", ["other-work"])
        self.assertEqual(self.member()["now"], {"state": "working", "since_ms": 50})
        self.hand("continued", ["builder-topic"], steered="working")
        self.assertEqual(self.member()["now"], {"state": "working", "since_ms": 50, "item_number": number})
        self.committed(self.command("pipeline.stage_enter", {"stage_id": "review", "left_outcome": "passed"},
                                    {"piece_id": piece}, actor="agent-a"))
        self.assertEqual(self.member()["holds"]["pieces"]["count"], 0)
        self.assertEqual(self.links("pieces")["items"], [])

        self.topic("next-build")
        next_item = self.add("Second build", section="now")
        self.committed(self.command("pipeline.piece_start",
            {"numbers": [next_item], "topic_id": "next-build", "stage_id": "build", "size": "small"},
            {"workspace_id": "w1"}, actor="agent-a"))
        revision = self.store.view("owner", "topic", {"topic_id": "next-build"})["topic"]["version"]
        self.assertEqual(self.member()["holds"]["pieces"]["count"], 1)
        self.committed(self.command("topic.update", {"archived": True}, {"topic_id": "next-build"},
                                    {"topic_revision": revision}))
        self.assertEqual(self.member()["holds"]["pieces"]["count"], 0)
        self.assertEqual(self.links("pieces")["items"], [])

        self.private_workspace()
        self.assertEqual(self.member()["holds"]["teams"]["count"], 1)
        self.assertEqual(self.links("teams")["items"][0]["workspace_id"], "w1")
        self.assertEqual(self.member(viewer="agent-a")["holds"]["teams"]["count"], 2)
        version = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        added = self.committed(self.command("workspace.hosted_seat_add", {"name": "New agent", "role": "Private setup words"},
                                             {"workspace_id": "w1"}, {"workspace_revision": version}))["agent"]["id"]
        prompt = self.member(added)["prompt"]
        self.assertEqual((prompt["state"], prompt["version"]), ("saved", 1))
        self.assertIsNone(self.member(added, viewer="agent-b")["prompt"])
        self.assertNotIn("Private setup words", json.dumps(self.team()))

        denied = self.store.view("owner", "workspace_team_holds",
                                 {"workspace_id": "hidden-outcome", "actor_id": "agent-a", "category": "teams"})
        self.assertEqual(denied["error"]["code"], "FORBIDDEN")

    def test_hosted_prompt_state_stays_with_the_seat_owner_after_an_outcome_transfer(self):
        self.workspace()
        version = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        added = self.committed(self.command("workspace.hosted_seat_add", {"name": "New seat", "role": "Private setup"},
                                            {"workspace_id": "w1"}, {"workspace_revision": version}))["agent"]["id"]
        state = self.member(added)["prompt"]
        self.assertEqual((state["state"], state["version"], state["editor_name"]), ("saved", 1, "owner"))
        self.assertIsNone(self.member(added, viewer="agent-b")["prompt"])

        version = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        self.committed(self.command("workspace.owner_set", {"owner_id": "agent-b"},
                                    {"workspace_id": "w1"}, {"workspace_revision": version}))

        self.assertEqual(self.member(added)["prompt"], state)
        self.assertIsNone(self.member(added, viewer="agent-b")["prompt"])
