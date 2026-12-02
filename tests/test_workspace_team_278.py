from __future__ import annotations

import json
import unittest
from unittest.mock import patch

from aim_next import route_pins
import test_store as fixture


THREAD = "12345678-1234-4234-8234-000000000001"


class TeamCase(unittest.TestCase):
    setUp = fixture.StoreCase.setUp
    command = fixture.StoreCase.command
    sql = fixture.StoreCase.sql
    workspace = fixture.StoreCase.workspace
    create_topic = fixture.StoreCase.create_topic
    save_draft = fixture.StoreCase.save_draft
    prepare = fixture.StoreCase.prepare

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

    def test_only_open_outcome_organisers_get_the_add_affordance(self):
        self.workspace()
        args = {"workspace_id": "w1"}
        for actor, allowed in (("owner", True), ("agent-a", True), ("agent-b", False)):
            view = self.store.view(actor, "workspace_team", args)
            self.assertEqual(view["may_add_members"], allowed)
            self.assertEqual(view["workspace_revision"], 1)
        self.committed(self.command("outcome.end_set", {"state": "archived"}, args, {"workspace_revision": 1}))
        self.assertFalse(self.store.view("owner", "workspace_team", args)["may_add_members"])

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

    def hand(self, identity, topics, finished=None, captured=0, steered=None):
        self.sql("INSERT INTO wake_attempts(id,claim_token,runner_token,recipient_id,wake_generation,"
                 "captured_seq,started_ms,lease_until_ms) VALUES (?,?,?,'agent-a',1,?,40,70)",
                 (identity, identity, "runner", captured))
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

    def test_shared_cover_write_counts_but_unchanged_write_does_not(self):
        root = self.create_topic()
        args = {"stands": "Visible work is ready"}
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
