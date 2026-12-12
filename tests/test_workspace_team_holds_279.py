from __future__ import annotations

import json
import unittest
from unittest.mock import patch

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

    def clear_inbox(self):
        self.create_topic()
        for delivery in self.pending():
            self.committed(self.command("delivery.ack", target={"delivery_id": delivery["id"]}, actor="agent-a"))

    def test_card_counts_match_the_dated_holds_after_subscription_changes(self):
        self.clear_inbox()
        self.post("Pending visible subscription")
        self.post("Private", whisper=True, addressees=["agent-a"])
        self.post("Direct delivery", intent="tell", addressees=["agent-a"])
        unsent = self.post("Pending subscription that will be unsent")
        hidden_topic = self.private_workspace(["agent-a", "agent-b"])
        self.post("Hidden subscription", topic=hidden_topic, actor="agent-b")
        args = {"workspace_id": "w1", "card_locations": True}

        def assert_queue_count(count):
            for delivery_age in (True, False):
                snapshot = self.store.view("owner", "workspace_team", dict(args, delivery_age=delivery_age))
                agent = next(row for row in snapshot["items"] if row["actor_id"] == "agent-a")
                holds = agent["holds"]["deliveries"]
                self.assertEqual(holds["count"], count, holds)
                self.assertEqual("oldest_ms" in holds, delivery_age)
                self.assertEqual("oldest_age_ms" in holds, delivery_age)

        assert_queue_count(3)
        self.committed(self.command("message.unsend", target={"message_id": unsent}))
        assert_queue_count(2)
        self.committed(self.command("participation.set", {"actor_id": "agent-a", "present": False},
                                    target={"topic_id": "t1"}))
        assert_queue_count(1)

    def test_opening_and_closing_edit_refreshes_the_team_queue(self):
        self.clear_inbox()
        args = {"workspace_id": "w1", "delivery_age": False}
        message = self.post("Pending visible subscription")

        def queue():
            result = self.store.view("owner", "workspace_team", args)
            agent = next(row for row in result["items"] if row["actor_id"] == "agent-a")
            return result["change_position"], agent["holds"]["deliveries"]["count"]

        before, count = queue()
        self.assertEqual(count, 1)
        holder = {"holder": "fixture"}
        target = {"message_id": message}
        self.committed(self.command("message.edit_open", holder, target))
        change = self.store.view("owner", "workspace_team_changes", {"workspace_id": "w1", "after": before})
        self.assertTrue(change["changed"], change)
        during, count = queue()
        self.assertEqual(count, 0)
        self.committed(self.command("message.edit_close", holder, target))
        change = self.store.view("owner", "workspace_team_changes", {"workspace_id": "w1", "after": during})
        self.assertTrue(change["changed"], change)
        self.assertEqual(queue()[1], 1)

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
        team = {"workspace_id": "w1"}
        position = self.store.view("owner", "workspace_team", team)["change_position"]
        with self.store.runner_guard("fixture") as guard:
            runner = self.store.acquire_runner(guard)["runner_token"]
            claim, = self.store.claim_wakes(guard, runner, ["agent-a"])["claims"]
            result = self.store.finish_wake(guard, runner, claim["claim_token"], "accepted")
            self.assertEqual(result["status"], "settled")
            self.assertTrue(self.member()["stale"])
            changed = self.store.view("owner", "workspace_team_changes", dict(team, after=position))
            self.assertTrue(changed["changed"], changed)
            self.assertEqual(changed["position"]["stale"], ["agent-a"])
        self.committed(self.command("message.post", {"body": "Acted"}, {"topic_id": "t1"}, actor="agent-a"))
        self.assertFalse(self.member()["stale"])

    def test_resolving_a_public_ask_in_another_readable_outcome_changes_the_team(self):
        self.workspace()
        self.store.register_actor("other-owner", "human", "Other owner")
        other = self.committed(self.command("workspace.create", {
            "id": "other-outcome", "title": "Other outcome", "team": ["owner", "agent-a"],
        }, actor="other-owner"))
        target = {"topic_id": other["conversation_id"]}
        ask = self.committed(self.command("message.post", {
            "body": "Please check the report.", "intent": "ask", "addressees": ["agent-a"],
        }, target, actor="other-owner"))["message_id"]
        delivery = self.sql("SELECT id FROM deliveries WHERE message_id=? AND recipient_id='agent-a'", (ask,))[0][0]
        self.committed(self.command("delivery.ack", {}, {"delivery_id": delivery}, actor="agent-a"))
        team = {"workspace_id": "w1"}
        result = lambda: self.store.view("owner", "workspace_team", dict(team, card_locations=True))
        before = result()["change_position"]
        self.assertEqual(self.member()["holds"]["asks"]["count"], 1)
        edited = self.committed(self.command("message.edit", {"body": "Please check the revised report."},
                                            {"message_id": ask}, {"message_revision": 1}, actor="other-owner"))
        self.assertEqual(edited["corrections"], 0)
        change = self.store.view("owner", "workspace_team_changes", dict(team, after=before))
        self.assertTrue(change["changed"], change)
        self.assertEqual(change["topics"], [])
        before = result()["change_position"]
        self.committed(self.command("message.resolve", {}, {"message_id": ask}, actor="other-owner"))
        self.assertEqual(self.member()["holds"]["asks"]["count"], 0)
        changed = self.store.view("owner", "workspace_team_changes", dict(team, after=before))
        self.assertTrue(changed["changed"], changed)
        self.assertEqual(changed["topics"], [])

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
