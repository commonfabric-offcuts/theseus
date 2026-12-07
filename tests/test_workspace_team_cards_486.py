import json
import sqlite3
import unittest
from unittest.mock import patch

from aim_next import Store
from aim_next.operation_records import record_operation
from aim_next.team import (CARD_HISTORY_OPERATIONS, CARD_HISTORY_POSTS, CARD_HISTORY_WINDOW,
                           CARD_PREVIEW_FLOOR, CARD_PREVIEW_RANGE, CARD_WINDOW_MS, RECENT_CARD_TOPICS)
import test_store as store_fixture
import test_tool_core as tool_fixture
import test_workspace_team_278 as team_fixture


NOW = 1_800_000_000_000


class CardReadCase(unittest.TestCase):
    setUp = store_fixture.StoreCase.setUp
    sql = store_fixture.StoreCase.sql
    command = store_fixture.StoreCase.command
    workspace = store_fixture.StoreCase.workspace
    create_topic = store_fixture.StoreCase.create_topic
    save_draft = store_fixture.StoreCase.save_draft
    prepare = store_fixture.StoreCase.prepare
    set_pin = team_fixture.TeamCase.set_pin
    hand = team_fixture.TeamCase.hand
    private_workspace = team_fixture.TeamCase.private_workspace
    timed_command = team_fixture.TeamCase.timed_command
    committed = team_fixture.TeamCase.committed

    def topic(self, topic_id):
        source = {"kind": "new_topic", "id": topic_id, "workspace_id": "w1"}
        draft = "draft-" + topic_id
        opening = {"workspace_id": "w1", "title": topic_id, "participants": ["agent-a", "agent-b"]}
        self.committed(self.save_draft(draft, source, topic_id, "Root", opening=opening))
        send = "send-" + topic_id
        self.committed(self.prepare(draft, topic_id, submission=topic_id, send_op=send))
        self.committed(self.command("topic.create_and_send", {"submission_id": topic_id}, {"topic_id": topic_id}, op=send))

    def view(self, name, args, now=NOW):
        with patch("aim_next.team._now_ms", return_value=now):
            return self.store.view("owner", name, {"workspace_id": "w1", **args})

    def post(self, topic, ms, body="Work", actor="agent-a"):
        return self.committed(self.timed_command(ms, "message.post", {"body": body}, topic, actor))

    def test_batches_recent_topics_with_latest_public_post_and_pages_back_without_duplicates(self):
        self.create_topic()
        for topic in ["t2", "t3", "t4", "boundary", "old"]:
            self.topic(topic)
        self.post("old", NOW - CARD_WINDOW_MS - 1)
        self.post("boundary", NOW - CARD_WINDOW_MS)
        self.post("t2", NOW - 4)
        self.post("t3", NOW - 3)
        self.post("t4", NOW - 2, actor="agent-b")
        latest = self.post("t1", NOW - 1, "> Quoted source\n\n@owner Visible first line\nSecond line")
        asked = self.committed(self.timed_command(NOW, "message.post", {
            "body": "An invisible whisper", "whisper": True, "addressees": ["agent-a"],
        }, "t1", "owner"))
        self.committed(self.timed_command(NOW, "message.post", {
            "body": "A private answer", "whisper": True, "addressees": ["owner"], "reply_to": asked["message_id"],
            "reply_without_quote": "This synthetic answer stays private.",
        }, "t1"))
        hidden = self.private_workspace()
        self.post(hidden, NOW - 1, "Hidden post")
        cards = self.view("workspace_team_cards", {"actor_ids": ["agent-b", "agent-a"]})["items"]
        self.assertEqual([item["actor_id"] for item in cards], ["agent-b", "agent-a"])
        self.assertEqual(len(cards[0]["topics"]), 1)
        recent = cards[1]["topics"]
        self.assertEqual([item["topic_id"] for item in recent], ["t1", "t3", "t2"])
        self.assertEqual(recent[0]["post"]["opening"], "Visible first line")
        self.assertEqual(recent[0]["post"]["id"], latest["message_id"])
        self.assertEqual(recent[0]["work"], self.store.view("owner", "topic", {"topic_id": "t1"})["topic"]["work"])
        all_topics = []
        args = {"actor_id": "agent-a", "limit": 2}
        while True:
            page = self.view("workspace_team_card_topics", args)
            self.assertNotIn("topic_count", page)
            all_topics.extend(item["topic_id"] for item in page["items"])
            if page["next_cursor"] is None:
                break
            if "cursor" not in args:
                self.post("old", NOW, "Post added after the history opened")
                self.post("old", NOW - 8, "Backdated post added after the history opened")
            args["cursor"] = page["next_cursor"]
        self.assertEqual(all_topics, ["t1", "t3", "t2", "boundary", "old"])

    def test_roster_scope_and_current_thread_visibility(self):
        self.create_topic()
        self.topic("t2")
        self.set_pin("agent-a")
        self.hand("open", ["t2", "t1"])
        response = self.view("workspace_team_cards", {"actor_ids": ["agent-a"]}, now=60)
        where = response["items"][0]["working_in"]
        self.assertEqual((where["topic_id"], where["more"]), ("t1", 1))
        self.assertNotIn(team_fixture.THREAD, json.dumps(response))
        private = self.private_workspace()
        self.hand("unreadable-steer", [private], steered="open")
        response = self.view("workspace_team_cards", {"actor_ids": ["agent-a"]}, now=60)
        self.assertIsNone(response["items"][0]["working_in"])
        self.hand("finished-visible", ["t2"], finished=59)
        state = self.view("workspace_team", {"card_locations": True}, now=60)
        agent = next(member for member in state["items"] if member["actor_id"] == "agent-a")
        self.assertEqual(agent["now"]["where"]["topic_id"], "t2")
        for subject in ("owner", "missing"):
            self.assertEqual(self.view("workspace_team_cards", {"actor_ids": [subject]})["error"]["code"], "FORBIDDEN")
        self.assertEqual(self.view("workspace_team_cards", {"actor_ids": ["agent-a", "agent-a"]})["error"]["code"],
                         "INVALID_ARGUMENT")
        self.assertEqual(self.view("workspace_team_card_topics", {"actor_id": "owner"})["error"]["code"], "FORBIDDEN")
        denied = self.store.view("owner", "workspace_team_cards", {"workspace_id": "hidden-outcome", "actor_ids": ["agent-a"]})
        self.assertEqual(denied["error"]["code"], "FORBIDDEN")

    def test_query_uses_actor_operation_window_and_message_key(self):
        scope = {"actor": "owner", "member": "agent-a", "since": 0, "now": NOW,
                 "offset": CARD_HISTORY_WINDOW - 1, "floor_ms": NOW - 1, "floor_order": 10}
        floor = "\n".join(row[-1] for row in self.sql("EXPLAIN QUERY PLAN " + CARD_PREVIEW_FLOOR, scope))
        plan = self.sql("EXPLAIN QUERY PLAN " + RECENT_CARD_TOPICS.format(position=CARD_PREVIEW_RANGE), scope)
        details = "\n".join(row[-1] for row in plan)
        self.assertIn("USING COVERING INDEX operations_actor_recorded (actor_id=? AND recorded_ms>? AND recorded_ms<?)", floor)
        self.assertIn("USING INDEX operations_actor_recorded (actor_id=? AND recorded_ms>? AND recorded_ms<?)", details)
        self.assertIn("USING INDEX sqlite_autoindex_messages_2 (author_id=? AND operation_id=?)", details)
        self.assertNotIn("SCAN m", details.replace("SCAN member", ""))
        self.assertNotIn("SCAN o", details)
        self.assertNotIn("hosted_turns", details)
        self.assertNotIn("TEMP B-TREE", details)
        tied = RECENT_CARD_TOPICS.format(position="o.recorded_ms=:floor_ms AND o.rowid>=:floor_order")
        details = "\n".join(row[-1] for row in self.sql("EXPLAIN QUERY PLAN " + tied, scope))
        self.assertIn("operations_actor_recorded (actor_id=? AND recorded_ms=? AND rowid>?)", details)
        self.assertNotIn("TEMP B-TREE", details)

    def test_preview_caps_a_tied_window_and_all_topics_reaches_the_older_results(self):
        self.create_topic()
        self.topic("second")
        self.topic("outside-preview")
        self.post("outside-preview", NOW - 1)
        second = self.post("second", NOW - 1)
        with sqlite3.connect(str(self.path)) as db:
            for n in range(CARD_HISTORY_WINDOW - 2):
                record_operation(db, "agent-a", f"fixture-activity-{n}", "fixture",
                                 "topic.read_through", {}, NOW - 1)
        latest = self.post("t1", NOW)
        cards = self.view("workspace_team_cards", {"actor_ids": ["agent-a"]})["items"]
        self.assertEqual([row["post"]["id"] for row in cards[0]["topics"]],
                         [latest["message_id"], second["message_id"]])

        request = {"actor_id": "agent-a"}
        first = self.view("workspace_team_card_topics", request)
        self.assertEqual([row["topic_id"] for row in first["items"]], ["t1", "second"])
        rest = self.view("workspace_team_card_topics", dict(request, cursor=first["next_cursor"]))
        self.assertEqual([row["topic_id"] for row in rest["items"]], ["outside-preview"])

    def test_tool_record_publication_is_a_card_topic(self):
        self.workspace()
        tools = tool_fixture.write_tools(self.path.parent / "tools-fixture")
        self.store = Store(self.path, "test-instance", expected_binding=self.binding, tools=tools)
        with patch("aim_next.delivery._now_ms", return_value=NOW - 1):
            recorded = self.committed(self.command("tool.record", {"run": tool_fixture.run(**tool_fixture.BACK)},
                                                   {"workspace_id": "w1"}, actor="agent-a"))
        topics = self.view("workspace_team_cards", {"actor_ids": ["agent-a"]})["items"][0]["topics"]
        self.assertEqual([item["topic_id"] for item in topics], [recorded["run"]["topic"]["topic_id"]])

    def test_history_and_preview_agree_when_the_recorded_clock_moves_back(self):
        self.create_topic()
        self.topic("t2")
        first = self.post("t1", NOW - 1, "Newest recorded time")
        self.post("t2", NOW - 2)
        self.post("t1", NOW - 3, "Posted after the clock moved back")
        preview = self.view("workspace_team_cards", {"actor_ids": ["agent-a"]})["items"][0]["topics"]
        history = self.view("workspace_team_card_topics", {"actor_id": "agent-a", "limit": 1})
        self.assertEqual(preview[0]["post"]["id"], first["message_id"])
        self.assertEqual(history["items"][0]["post"]["id"], first["message_id"])
        page = self.view("workspace_team_card_topics", {"actor_id": "agent-a", "cursor": history["next_cursor"]})
        self.assertEqual([item["topic_id"] for item in page["items"]], ["t2"])

    def test_history_can_continue_across_empty_windows_and_checks_the_reader_each_time(self):
        self.create_topic()
        self.topic("older")
        self.post("older", NOW - 4)
        self.post("t1", NOW - 3)
        hidden = self.private_workspace()
        self.post(hidden, NOW - 2, "Hidden title and body")
        self.post(hidden, NOW - 1, "Another hidden publication")
        name = "workspace_team_card_topics"
        scope = {"actor_id": "agent-a"}
        with patch("aim_next.team.CARD_HISTORY_WINDOW", 2):
            first = self.view(name, scope)
            self.assertEqual(first["items"], [])
            self.assertIsNotNone(first["next_cursor"])
            self.assertNotIn(hidden, json.dumps(first))
            cross_actor = self.view(name, {"actor_id": "agent-b", "cursor": first["next_cursor"]})
            self.assertEqual(cross_actor["error"]["code"], "RESYNC_REQUIRED")
            second = self.view(name, dict(scope, cursor=first["next_cursor"]))
            self.assertEqual([item["topic_id"] for item in second["items"]], ["t1", "older"])
            if second["next_cursor"] is not None:
                last = self.view(name, dict(scope, cursor=second["next_cursor"]))
                self.assertEqual(last["items"], [])
                self.assertIsNone(last["next_cursor"])

    def test_history_resumes_in_the_same_millisecond_and_finishes_untimed_posts(self):
        self.create_topic()
        self.topic("second")
        self.topic("legacy")

        def untimed(db, actor, operation, fingerprint, kind, receipt, _, *, writer=None):
            record_operation(db, actor, operation, fingerprint, kind, receipt, None, writer=writer)

        with patch("aim_next.store.record_operation", untimed):
            legacy = self.post("legacy", NOW - 10)
        self.post("second", NOW - 1, "Second topic")
        newest = self.post("t1", NOW - 1, "Latest operation at the same time")
        self.post("t1", NOW - 2, "An older duplicate")
        scope = {"actor_id": "agent-a", "limit": 1}
        items, pages = [], []
        with patch("aim_next.team.CARD_HISTORY_WINDOW", 2):
            for _ in range(6):
                page = self.view("workspace_team_card_topics", scope)
                items.extend(row["post"]["id"] for row in page["items"])
                pages.append(page)
                if page["next_cursor"] is None:
                    break
                scope["cursor"] = page["next_cursor"]
        self.assertEqual(len(items), 3)
        self.assertEqual([items[0], items[-1]], [newest["message_id"], legacy["message_id"]])
        self.assertIsNone(pages[-1]["next_cursor"])

    def test_history_retry_returns_the_same_rows_and_bookmarks_can_expire(self):
        self.create_topic()
        self.topic("two")
        self.topic("three")
        self.post("three", NOW - 3)
        self.post("two", NOW - 2)
        self.post("t1", NOW - 1)
        scope = {"actor_id": "agent-a", "limit": 1}
        name = "workspace_team_card_topics"
        first = self.view(name, scope)
        self.assertEqual(set(first["next_cursor"]), {"token"})
        continuation = dict(scope, cursor=first["next_cursor"])
        second = self.view(name, continuation)
        retry = self.view(name, continuation)
        self.assertEqual(second["items"], retry["items"])
        with patch("aim_next.team.CARD_HISTORY_CURSOR_LIMIT", 1):
            expired = self.view(name, scope)["next_cursor"]
            self.view(name, scope)
            refused = self.view(name, dict(scope, cursor=expired))
            self.assertEqual(refused["error"]["code"], "RESYNC_REQUIRED")

    def test_history_finishes_early_when_a_small_catalog_has_no_unseen_topics(self):
        self.create_topic()
        self.topic("unrelated")
        for offset in range(4):
            self.post("t1", NOW - offset)
        with patch("aim_next.team.CARD_HISTORY_WINDOW", 2):
            page = self.view("workspace_team_card_topics", {"actor_id": "agent-a"})
        self.assertEqual([row["topic_id"] for row in page["items"]], ["t1"])
        self.assertIsNone(page["next_cursor"])

    def test_history_plans_seek_the_operation_range_and_probe_messages_by_key(self):
        self.create_topic()
        scope = {"actor": "owner", "member": "agent-a", "limit": 257,
                 "before_ms": NOW - 2, "before_order": 900, "orders": "[1,2]"}
        for position in ("o.recorded_ms IS NOT NULL", "o.recorded_ms<:before_ms",
                         "o.recorded_ms=:before_ms AND o.rowid<:before_order",
                         "o.recorded_ms IS NULL AND o.rowid<:before_order"):
            plan = "\n".join(row[-1] for row in self.sql(
                "EXPLAIN QUERY PLAN " + CARD_HISTORY_OPERATIONS.format(position=position), scope))
            self.assertIn("operations_actor_recorded (actor_id=? AND recorded_ms", plan)
            self.assertNotIn("TEMP B-TREE", plan)
        plan = "\n".join(row[-1] for row in self.sql("EXPLAIN QUERY PLAN " + CARD_HISTORY_POSTS, scope))
        self.assertIn("sqlite_autoindex_messages_2 (author_id=? AND operation_id=?)", plan)

    def test_card_team_only_shows_an_opening_for_one_visible_waiting_ask(self):
        self.create_topic()
        def holds(card_locations):
            answer = self.view("workspace_team", {"card_locations": card_locations})
            return next(item for item in answer["items"] if item["actor_id"] == "agent-a")["holds"]["asks"]

        self.assertNotIn("opening", holds(True))
        ask = self.committed(self.command("message.post", {
            "body": "@agent-a Check the receipt. The longer background follows.",
            "intent": "ask", "addressees": ["agent-a"],
        }, {"topic_id": "t1"}))["message_id"]
        self.assertNotIn("opening", holds(False))
        self.assertEqual(holds(True)["opening"], "Check the receipt.")
        self.store.register_actor("teammate", "human", "Teammate")
        current = self.store.view("owner", "workspace", {"workspace_id": "w1"})["workspace"]["version"]
        self.committed(self.command("workspace.member_set", {"actor_id": "teammate", "present": True},
                                    {"workspace_id": "w1"}, {"workspace_revision": current}))
        self.assertEqual(self.sql("SELECT by FROM message_first_exposures WHERE message_id=?", (ask,)), [])
        viewed = self.store.view("teammate", "workspace_team", {"workspace_id": "w1", "card_locations": True})
        teammate_holds = next(item["holds"] for item in viewed["items"] if item["actor_id"] == "agent-a")
        self.assertEqual(teammate_holds["asks"]["source_ref"], {"kind": "message", "id": ask})
        self.assertEqual(self.sql("SELECT by FROM message_first_exposures WHERE message_id=?", (ask,)), [("teammate",)])
        private = self.private_workspace(["agent-b"])
        self.committed(self.command("message.post", {
            "body": "A separate hidden Ask.", "intent": "ask", "addressees": ["agent-a"],
        }, {"topic_id": private}, actor="agent-b"))
        self.assertEqual(holds(True)["count"], 1)
        self.assertEqual(holds(True)["opening"], "Check the receipt.")
        self.committed(self.command("message.post", {
            "body": "A second shared Ask.", "intent": "ask", "addressees": ["agent-a"],
        }, {"topic_id": "t1"}))
        self.assertEqual(holds(True)["count"], 2)
        self.assertNotIn("opening", holds(True))
